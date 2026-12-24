import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { normalizeArabic } from "@/server/imports/arabic-normalize";
import {
  buildComplaintWhere,
  parseComplaintQuery,
  type ComplaintQuery,
} from "@/server/complaints/complaint-query-service";
import {
  buildCurrentOperationalFacilityWhere,
  combineComplaintWhere,
  isFacilityEventEligible,
  loadFacilityOperationalRegistry,
} from "@/server/facilities/facility-operational-scope-service";
import { loadPatternAnalysisForFilters } from "@/server/analytics/pattern/pattern-report-integration-service";
import { encodeComplainantToken } from "@/server/complaints/complainant-token";
import { parsePositiveIntegerParam } from "./query-params";
import {
  buildRepeatComplainantDirectory,
  buildRepeatComplainantConclusions,
  buildFacilityScopedPeople,
  resolveMinComplaintsPerPerson,
  enrichFacilitiesWithPatternSignals,
  isTechnicalDuplicate,
  type RepeatComplainantDirectory,
  type RepeatComplainantDirectoryOptions,
  type RepeatDirectoryRecord,
  type RepeatPersonRow,
} from "@/lib/analytics/repeat-complainant-directory";

/** The only shape a person row is ever sent to the client in — the raw identifier stays server-side, replaced by an opaque drillthrough token. */
export type RepeatPersonRowForClient = Omit<RepeatPersonRow, "complainantIdentifierRaw"> & {
  complainantToken: string;
  /**
   * Only ever set on a FACILITY-SCOPED people-list row (see
   * repeat-complainant-people-service.ts) — the person's TRUE org-wide
   * facility count, distinct from `facilitiesCount` (which, on a
   * facility-scoped row, only ever reflects the ONE facility this
   * particular query was scoped to). Absent on org-wide rows (search,
   * the unified list, a person-detail fetch), where `facilitiesCount`
   * itself already IS the org-wide truth.
   */
  orgFacilitiesCount?: number;
};

export function toClientPersonRow(person: RepeatPersonRow): RepeatPersonRowForClient {
  const { complainantIdentifierRaw, ...rest } = person;
  return { ...rest, complainantToken: encodeComplainantToken(complainantIdentifierRaw) };
}

/**
 * ONE lean `findMany` (no N+1) — mirrors the exact select/eligibility
 * pattern already established by `pattern-period-series-service.ts` and
 * `operational-analytics-service.ts` (`parseComplaintQuery` + `buildComplaintWhere`
 * + current operational facility scope), so this feature never invents a
 * parallel filtering convention.
 */
const repeatSelect = {
  id: true,
  complaintDate: true,
  receivedAt: true,
  region: true,
  facility: true,
  classificationId: true,
  classification: { select: { nameAr: true } },
  complainantIdentifier: true,
  complainantName: true,
  isPotentialDuplicate: true,
  duplicateOfId: true,
} satisfies Prisma.ComplaintSelect;

type RepeatComplaintRow = Prisma.ComplaintGetPayload<{ select: typeof repeatSelect }>;

/**
 * `complaintDate` is the ONLY nullable half here — `receivedAt` is
 * `DateTime @default(now())` in `prisma/schema.prisma` (never null), so this
 * always resolves to a real `Date`, never `undefined`; TypeScript's own
 * inferred return type already proves it (no cast/assertion needed). A
 * `now()` fallback here would be actively wrong — it would fabricate a
 * complaint's date instead of reporting the value the import actually
 * recorded — so this is deliberately NOT defended against a "both null"
 * case that the schema doesn't allow. If `receivedAt` is ever made
 * nullable, this function's return type stops compiling as `Date` and must
 * be revisited then, not pre-emptively now.
 */
function effectiveDateOf(row: RepeatComplaintRow): Date {
  return row.complaintDate ?? row.receivedAt;
}

function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Shared by the summary and people services — the ONE place that queries complaints for this feature. */
export async function fetchScopedRecords(
  query: ComplaintQuery,
  now: Date
): Promise<{ records: RepeatDirectoryRecord[]; totalComplaintsInScope: number }> {
  const [facilityWhere, facilityRegistry] = await Promise.all([
    buildCurrentOperationalFacilityWhere(),
    loadFacilityOperationalRegistry(),
  ]);
  const where = combineComplaintWhere(buildComplaintWhere(query, now), facilityWhere);
  const rows = await db.complaint.findMany({ where, select: repeatSelect });

  const records: RepeatDirectoryRecord[] = [];
  for (const row of rows) {
    if (!row.id) continue;
    const effectiveDate = effectiveDateOf(row);
    if (!isFacilityEventEligible(facilityRegistry, row.facility, effectiveDate)) continue;
    records.push({
      complaintId: row.id,
      complainantIdentifier: row.complainantIdentifier,
      complainantName: row.complainantName,
      region: row.region,
      facility: row.facility?.trim() || "غير محدد",
      classificationId: row.classificationId,
      classificationLabel: row.classification?.nameAr ?? null,
      effectiveDate: toIsoDate(effectiveDate),
      isPotentialDuplicate: row.isPotentialDuplicate,
      duplicateOfId: row.duplicateOfId,
    });
  }

  // A technical import duplicate is never a real complaint — excluded from
  // the volume denominator too, same convention `buildRepeatComplainantDirectory`
  // itself already applies internally to facility-level totals.
  const totalComplaintsInScope = records.filter((r) => !isTechnicalDuplicate(r)).length;
  return { records, totalComplaintsInScope };
}

const presenceSelect = {
  complainantIdentifier: true,
  facility: true,
  complaintDate: true,
  receivedAt: true,
  isPotentialDuplicate: true,
  duplicateOfId: true,
} satisfies Prisma.ComplaintSelect;

/**
 * How many DISTINCT facilities does each of these people appear at,
 * ORG-WIDE, under the same filters (region/date/classification/...) minus
 * any facility restriction? Used ONLY to attach `orgFacilitiesCount` to an
 * already facility-scoped people page (spec §7 — the "ظهر في N سجون"
 * badge) — a single bounded batch query keyed by the page's own
 * identifiers, never one query per person (no N+1), and never returned to
 * the client itself (raw identifiers stay server-side, same as everywhere
 * else in this feature).
 */
export async function fetchOrgFacilityPresenceCounts(
  identifiers: readonly string[],
  query: ComplaintQuery,
  now: Date
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (identifiers.length === 0) return counts;

  const orgQuery: ComplaintQuery = { ...query, facility: undefined, facilityId: undefined };
  const [facilityWhere, facilityRegistry] = await Promise.all([
    buildCurrentOperationalFacilityWhere(),
    loadFacilityOperationalRegistry(),
  ]);
  const where: Prisma.ComplaintWhereInput = {
    ...combineComplaintWhere(buildComplaintWhere(orgQuery, now), facilityWhere),
    complainantIdentifier: { in: [...identifiers] },
  };
  const rows = await db.complaint.findMany({ where, select: presenceSelect });

  const facilitiesByIdentifier = new Map<string, Set<string>>();
  for (const row of rows) {
    if (!row.complainantIdentifier) continue;
    if (row.isPotentialDuplicate || row.duplicateOfId) continue;
    const effectiveDate = row.complaintDate ?? row.receivedAt;
    if (!isFacilityEventEligible(facilityRegistry, row.facility, effectiveDate)) continue;
    const facility = row.facility?.trim() || "غير محدد";
    const set = facilitiesByIdentifier.get(row.complainantIdentifier) ?? new Set<string>();
    set.add(facility);
    facilitiesByIdentifier.set(row.complainantIdentifier, set);
  }
  for (const [identifier, set] of facilitiesByIdentifier) counts.set(identifier, set.size);
  return counts;
}

export type RepeatComplainantSummary = {
  kpis: RepeatComplainantDirectory["kpis"];
  regions: RepeatComplainantDirectory["regions"];
  facilities: RepeatComplainantDirectory["facilities"];
  conclusions: string[];
};

/**
 * Shared by every repeat-complainant endpoint (summary, people, search,
 * export) — the ONE place `minComplaints`/`minDistinctTypes` are parsed, so
 * a malformed value (`minComplaints=abc`, `=NaN`, `=-1`, `=2.5`, ...) is
 * handled identically everywhere instead of risking `NaN` silently
 * poisoning `Math.max(2, NaN)` and dropping every repeated person (the
 * bug a raw `Number(...)` would reintroduce — see `query-params.ts`).
 */
export function parseRepeatDirectoryOptions(params: URLSearchParams): RepeatComplainantDirectoryOptions {
  return {
    // A "repeated" person is never < 2 complaints by definition (the UI's
    // own minComplaints input is floored at 2 too) — a manually-crafted
    // `minComplaints=1` in the URL must fall back to the engine's own
    // default (2), not be honored as 1.
    minComplaintsPerPerson: parsePositiveIntegerParam(params.get("minComplaints"), { min: 2, max: 1000 }),
    sameTypeOnly: params.get("sameTypeOnly") === "true",
    minDistinctTypes: parsePositiveIntegerParam(params.get("minDistinctTypes"), { min: 1, max: 100 }),
  };
}

/**
 * Shared by the summary endpoint and the PDF export: fetch + aggregate +
 * enrich with pattern-engine signals. `params` are the same query params
 * used everywhere in this feature (period/region/facility/classification +
 * the local minComplaints/sameTypeOnly/minDistinctTypes/topFacilities
 * filters), so "ما يظهر في PDF = نفس نطاق البيانات الظاهر في التحليل" holds
 * by construction — one code path, not two.
 */
type EnrichedDirectoryResult = {
  directory: RepeatComplainantDirectory;
  /** The SAME single-fetch records the directory itself was built from — kept around so a caller (the bulk PDF export) can ALSO derive facility-scoped people from them via `buildFacilityScopedPeople`, without a second DB query (spec: no N+1). */
  records: RepeatDirectoryRecord[];
  options: RepeatComplainantDirectoryOptions;
};

async function buildEnrichedDirectory(
  params: URLSearchParams,
  now: Date
): Promise<EnrichedDirectoryResult> {
  const query = parseComplaintQuery(params);
  const options = parseRepeatDirectoryOptions(params);
  const { records, totalComplaintsInScope } = await fetchScopedRecords(query, now);
  const directory = buildRepeatComplainantDirectory(records, totalComplaintsInScope, undefined, options);

  // Integration with the existing pattern-analysis engine (spec §16) — reused
  // verbatim, never recomputed. Scoped by the same region filter as the request.
  const fromParam = params.get("from");
  const toParam = params.get("to");
  let facilities = directory.facilities;
  if (fromParam && toParam) {
    const currentFrom = new Date(`${fromParam}T00:00:00.000Z`);
    const currentToExclusive = new Date(new Date(`${toParam}T00:00:00.000Z`).getTime() + 24 * 60 * 60 * 1000);
    if (!Number.isNaN(currentFrom.getTime()) && !Number.isNaN(currentToExclusive.getTime())) {
      const patternAnalysis = await loadPatternAnalysisForFilters(currentFrom, currentToExclusive, {
        region: query.region ?? query.regionId,
        facility: query.facility ?? query.facilityId,
        classificationId: query.classificationId,
        recordFilters: {
          department: query.department ?? query.departmentId, categoryId: query.categoryId,
          priority: query.priority, severity: query.severity, channel: query.channel, status: query.status,
        },
      });
      const highPriorityFacilities = new Set(
        patternAnalysis.findings
          .filter((f) => f.priorityScore >= 70)
          .map((f) => f.drilldownFilters.facility)
          .filter((v): v is string => typeof v === "string")
      );
      facilities = enrichFacilitiesWithPatternSignals(directory.facilities, patternAnalysis.findings, highPriorityFacilities);
    }
  }

  const topFacilities = parsePositiveIntegerParam(params.get("topFacilities"), { min: 1, max: 500 });
  if (topFacilities !== undefined) facilities = facilities.slice(0, topFacilities);

  return { directory: { ...directory, facilities }, records, options };
}

/**
 * Summary endpoint data: KPIs + facility/region rollups only — never the
 * full person list (spec: don't make the whole Analytics load wait on every
 * person's detail; those are fetched lazily per facility, see
 * `repeat-complainant-people-service.ts`).
 */
export async function getRepeatComplainantSummary(
  params: URLSearchParams,
  now: Date = new Date()
): Promise<RepeatComplainantSummary> {
  const { directory } = await buildEnrichedDirectory(params, now);
  return {
    kpis: directory.kpis,
    regions: directory.regions,
    facilities: directory.facilities,
    conclusions: buildRepeatComplainantConclusions(directory),
  };
}

/** A facility-scoped client person row, alongside the ONE facility summary row it belongs to — the unit the bulk PDF renders one people-table per. */
export type RepeatComplainantExportFacilitySection = {
  facility: RepeatComplainantDirectory["facilities"][number];
  people: RepeatPersonRowForClient[];
};

export type RepeatComplainantExportData = {
  kpis: RepeatComplainantDirectory["kpis"];
  regions: RepeatComplainantDirectory["regions"];
  facilities: RepeatComplainantDirectory["facilities"];
  conclusions: string[];
  /**
   * Every facility that has at least one repeated person, each carrying
   * ONLY that facility's own people with FACILITY-SCOPED numbers (spec §8)
   * — never the org-wide `people` list a single flat table would need.
   * Ordered region ASC, then facility `repeatedPeopleCount` DESC (facility
   * name ASC as a tie-breaker) — see `sortExportFacilitySections`.
   */
  facilitySections: RepeatComplainantExportFacilitySection[];
};

function sortExportFacilitySections(
  sections: readonly RepeatComplainantExportFacilitySection[]
): RepeatComplainantExportFacilitySection[] {
  return [...sections].sort((a, b) =>
    a.facility.region.localeCompare(b.facility.region, "ar")
    || b.facility.repeatedPeopleCount - a.facility.repeatedPeopleCount
    || a.facility.facility.localeCompare(b.facility.facility, "ar")
  );
}

/**
 * Only ever called from the bulk PDF export route. Builds every facility's
 * own people section from the SAME single `records` fetch the summary
 * directory itself is built from (`buildFacilityScopedPeople` — spec: no
 * N+1, one query total regardless of how many facilities are in scope).
 */
export async function getRepeatComplainantExportData(
  params: URLSearchParams,
  now: Date = new Date()
): Promise<RepeatComplainantExportData> {
  const { directory, records, options } = await buildEnrichedDirectory(params, now);
  const peopleByFacility = buildFacilityScopedPeople(records, resolveMinComplaintsPerPerson(options), options);

  const facilitySections: RepeatComplainantExportFacilitySection[] = [];
  for (const facilityRow of directory.facilities) {
    const people = peopleByFacility.get(facilityRow.facility);
    if (!people || people.length === 0) continue;
    facilitySections.push({
      facility: facilityRow,
      people: people.map((person): RepeatPersonRowForClient => {
        const { orgFacilitiesCount, ...personRow } = person;
        return { ...toClientPersonRow(personRow), orgFacilitiesCount };
      }),
    });
  }

  return {
    kpis: directory.kpis,
    regions: directory.regions,
    facilities: directory.facilities,
    conclusions: buildRepeatComplainantConclusions(directory),
    facilitySections: sortExportFacilitySections(facilitySections),
  };
}

const MAX_SEARCH_RESULTS = 50;

function searchKey(value: string): string {
  return normalizeArabic(value).toLocaleLowerCase("ar-SA");
}

/**
 * Org-wide person search by name/identifier/region/facility/classification
 * (spec §2), scoped by the same filters as the main directory. Deliberately
 * a POST body in the route layer (never a GET query string) — an identifier
 * or name typed into search must never land in the URL/browser history the
 * way a bookmarkable filter would.
 */
export async function searchRepeatComplainants(
  q: string,
  params: URLSearchParams,
  now: Date = new Date()
): Promise<RepeatPersonRowForClient[]> {
  const trimmed = q.trim();
  if (!trimmed) return [];
  const needle = searchKey(trimmed);

  const query = parseComplaintQuery(params);
  const options = parseRepeatDirectoryOptions(params);
  const { records, totalComplaintsInScope } = await fetchScopedRecords(query, now);
  const directory = buildRepeatComplainantDirectory(records, totalComplaintsInScope, undefined, options);

  const matches = directory.people.filter((person) => {
    if (person.complainantName && searchKey(person.complainantName).includes(needle)) return true;
    if (person.complainantIdentifierRaw.includes(trimmed)) return true;
    if (searchKey(person.region).includes(needle)) return true;
    if (searchKey(person.facility).includes(needle)) return true;
    return person.topComplaintTypes.some((t) => searchKey(t.label).includes(needle));
  });

  return matches.slice(0, MAX_SEARCH_RESULTS).map(toClientPersonRow);
}

import { FacilityStatus, type Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { displayRegionName, normalizeRegionName } from "@/lib/reports/region-normalization";
import { buildComplaintWhere, parseComplaintQuery } from "@/server/complaints/complaint-query-service";
import { loadFacilityOperationalRegistry, type OperationalFacility } from "@/server/facilities/facility-operational-scope-service";
import {
  assessEarlyWarnings, lastCompletedUtcDate, warningPeriods, EARLY_WARNING_CONFIG,
  type EarlyWarningSnapshot, type SiteSeries, type SiteClassification, type WarningScope,
} from "@/lib/analytics/early-warning";

export class WarningRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = "WarningRequestError"; }
}

const scopeSchema = z.object({
  end: z.iso.date(), days: z.enum(["7", "14", "30"]).default("14"),
  region: z.string().max(160).default(""), facilityId: z.string().max(100).default(""),
});
export function parseWarningScope(params: URLSearchParams, now: Date): WarningScope {
  const raw = Object.fromEntries(params);
  raw.end ??= lastCompletedUtcDate(now);
  const input = scopeSchema.safeParse(raw);
  if (!input.success || input.data.end < "2000-01-01" || input.data.end > lastCompletedUtcDate(now)) {
    throw new WarningRequestError(400, "اختر تاريخ نهاية مكتمل قبل اليوم، ومدة من 7 أو 14 أو 30 يوماً.");
  }
  return { ...input.data, days: Number(input.data.days) as WarningScope["days"] };
}
const periodCount = EARLY_WARNING_CONFIG.baselinePeriods + 1;
const makeCounts = () => new Array<number>(periodCount).fill(0);
const facilityRegion = (facility: OperationalFacility) => displayRegionName(normalizeRegionName(facility.region));
function isAvailable(facility: OperationalFacility, endExclusive: Date) {
  return facility.status === FacilityStatus.ACTIVE || (facility.closedAt !== null && facility.closedAt >= endExclusive);
}

type SiteBucket = { facility: OperationalFacility; totals: number[]; topics: Map<string, number[]> };
type AggregateRow = { facilityNormalizedName: string | null; classificationId: string | null; date: Date | null; count: number };
function addCount(buckets: Map<string, SiteBucket>, row: AggregateRow, start: number, duration: number) {
  if (!row.facilityNormalizedName || !row.date) return;
  const site = buckets.get(row.facilityNormalizedName);
  const i = Math.floor((row.date.getTime() - start) / duration);
  if (!site || i < 0 || i >= periodCount) return;
  site.totals[i]! += row.count;
  if (!row.classificationId) return; // Included in facility coverage and share denominator.
  let counts = site.topics.get(row.classificationId);
  if (!counts) { counts = makeCounts(); site.topics.set(row.classificationId, counts); }
  counts[i]! += row.count;
}

/** One aggregate query per effective-date source; no read of complaint text/person records. */
async function readBuckets(tx: Prisma.TransactionClient, buckets: Map<string, SiteBucket>, scope: WarningScope) {
  if (!buckets.size) return;
  const periods = warningPeriods(scope.end, scope.days);
  const start = Date.parse(periods[0]!.from);
  const duration = scope.days * 86_400_000;
  const base = buildComplaintWhere(parseComplaintQuery(new URLSearchParams({
    from: periods[0]!.from, to: scope.end, excludeTechnicalDuplicates: "true",
  })));
  const where: Prisma.ComplaintWhereInput = { AND: [base, { facilityNormalizedName: { in: [...buckets.keys()] } }] };
  const recorded = await tx.complaint.groupBy({
    by: ["facilityNormalizedName", "classificationId", "complaintDate"],
    where: { AND: [where, { complaintDate: { not: null } }] }, _count: { _all: true },
  });
  for (const row of recorded) addCount(buckets, { ...row, date: row.complaintDate, count: row._count._all }, start, duration);
  const fallback = await tx.complaint.groupBy({
    by: ["facilityNormalizedName", "classificationId", "receivedAt"],
    where: { AND: [where, { complaintDate: null }] }, _count: { _all: true },
  });
  for (const row of fallback) addCount(buckets, { ...row, date: row.receivedAt, count: row._count._all }, start, duration);
}

async function buildSiteSeries(tx: Prisma.TransactionClient, selected: OperationalFacility[], scope: WarningScope): Promise<SiteSeries[]> {
  const endExclusive = new Date(Date.parse(scope.end) + 86_400_000);
  const buckets = new Map<string, SiteBucket>();
  for (const facility of selected) {
    if (isAvailable(facility, endExclusive)) buckets.set(facility.normalizedName, { facility, totals: makeCounts(), topics: new Map() });
  }
  await readBuckets(tx, buckets, scope);
  const classifications = await tx.classification.findMany({
    select: { id: true, nameAr: true, isActive: true, isDeleted: true, category: { select: { nameAr: true, isActive: true, isDeleted: true } } },
  });
  const lookup = new Map(classifications.map(row => [row.id, row]));
  return selected.map(facility => {
    const bucket = buckets.get(facility.normalizedName);
    const topics: SiteClassification[] = [];
    for (const [classificationId, counts] of bucket?.topics ?? []) {
      const classification = lookup.get(classificationId);
      if (!classification) continue;
      topics.push({
        classificationId, classification: classification.nameAr, category: classification.category.nameAr, counts,
        monitorable: facility.status === FacilityStatus.ACTIVE && classification.isActive && !classification.isDeleted &&
          classification.category.isActive && !classification.category.isDeleted,
      });
    }
    return { id: facility.id, name: facility.name, region: facilityRegion(facility), available: Boolean(bucket), totals: bucket?.totals ?? makeCounts(), classifications: topics };
  });
}

export async function loadEarlyWarningSnapshot(params: URLSearchParams, now = new Date()): Promise<EarlyWarningSnapshot> {
  const scope = parseWarningScope(params, now);
  return await db.$transaction(async tx => {
    const registry = await loadFacilityOperationalRegistry(tx);
    const options = registry.facilities.map(facility => ({ id: facility.id, name: facility.name, region: facilityRegion(facility) }))
      .sort((a, b) => a.region.localeCompare(b.region, "ar") || a.name.localeCompare(b.name, "ar") || a.id.localeCompare(b.id));
    const selected = registry.facilities.filter(facility => (!scope.region || facilityRegion(facility) === scope.region) &&
      (!scope.facilityId || facility.id === scope.facilityId));
    const series = await buildSiteSeries(tx, selected, scope);
    return { scope, periods: warningPeriods(scope.end, scope.days), asOf: now.toISOString(), options, ...assessEarlyWarnings(series) };
  }, { timeout: 20_000 });
}

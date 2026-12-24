import { FacilityStatus, type Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { categoricalKey } from "@/lib/analytics/operational-categorical-key";
import { displayRegionName, normalizeRegionName } from "@/lib/reports/region-normalization";
import { changePeriods, summarizeChangeDrivers, type ChangeDriversSnapshot, type DriverCell } from "@/lib/analytics/change-drivers";
import { type WarningPeriod, type WarningScope } from "@/lib/analytics/early-warning";
import { buildComplaintWhere, parseComplaintQuery } from "@/server/complaints/complaint-query-service";
import { loadFacilityOperationalRegistry, type OperationalFacility } from "@/server/facilities/facility-operational-scope-service";
import { parseWarningScope } from "@/server/analytics/early-warning/early-warning-service";

const regionName = (region: string | null) => displayRegionName(normalizeRegionName(region));
function siteLabel(site: OperationalFacility) { return { id: site.id, name: site.name, region: regionName(site.region) }; }

async function readPeriod(tx: Prisma.TransactionClient, period: WarningPeriod, facilityKey?: string) {
  const where = buildComplaintWhere(parseComplaintQuery(new URLSearchParams({
    from: period.from, to: period.to, excludeTechnicalDuplicates: "true",
  })));
  if (facilityKey) where.facilityNormalizedName = facilityKey;
  return await tx.complaint.groupBy({
    by: ["region", "facilityNormalizedName", "classificationId", "wingCode"],
    where, _count: { _all: true },
  });
}
type Group = Awaited<ReturnType<typeof readPeriod>>[number];
type Context = {
  scope: WarningScope; registered: ReadonlyMap<string, OperationalFacility>;
  names: ReadonlyMap<string, string>; regions: Set<string>; cells: Map<string, DriverCell>;
};
function isUnavailable(site: OperationalFacility | undefined, end: string) {
  return !!site && site.status !== FacilityStatus.ACTIVE &&
    (site.closedAt === null || site.closedAt.getTime() < Date.parse(end) + 86_400_000);
}
function addGroup(context: Context, group: Group, period: "previous" | "current") {
  const { scope, registered, names, regions, cells } = context;
  const site = registered.get(group.facilityNormalizedName ?? "");
  const region = regionName(site ? site.region : group.region);
  regions.add(region);
  if (scope.region && scope.region !== region) return;
  if (scope.facilityId && scope.facilityId !== site?.id) return;
  const wing = categoricalKey(group.wingCode);
  const key = JSON.stringify([region, site?.id ?? null, group.classificationId, wing]);
  let cell = cells.get(key);
  if (!cell) {
    cell = { region, facility: site ? siteLabel(site) : null, classificationId: group.classificationId,
      classification: group.classificationId ? names.get(group.classificationId) ?? "تصنيف غير متاح" : "بلا تصنيف",
      wing, previous: 0, current: 0, unavailable: isUnavailable(site, scope.end) };
    cells.set(key, cell);
  }
  cell[period] += group._count._all;
}

export async function loadChangeDriversSnapshot(params: URLSearchParams, now = new Date()): Promise<ChangeDriversSnapshot> {
  const scope = parseWarningScope(params, now);
  const periods = changePeriods(scope);
  return await db.$transaction(async tx => {
    const registry = await loadFacilityOperationalRegistry(tx);
    const options = registry.facilities.map(siteLabel).sort((a, b) => a.region.localeCompare(b.region, "ar") || a.name.localeCompare(b.name, "ar") || a.id.localeCompare(b.id));
    const selected = scope.facilityId ? registry.facilities.find(site => site.id === scope.facilityId) : undefined;
    const names = new Map((await tx.classification.findMany({ select: { id: true, nameAr: true } })).map(row => [row.id, row.nameAr]));
    const context: Context = { scope, registered: registry.byNormalizedName, names, regions: new Set(options.map(site => site.region)), cells: new Map() };
    // Invalid explicit facility cannot widen scope. For regional queries the registry
    // region takes precedence over the import's raw spelling, including residual rows.
    if (!scope.facilityId || selected) {
      for (const group of await readPeriod(tx, periods[0], selected?.normalizedName)) addGroup(context, group, "previous");
      for (const group of await readPeriod(tx, periods[1], selected?.normalizedName)) addGroup(context, group, "current");
    }
    return { scope, periods, options, regions: [...context.regions].sort((a, b) => a.localeCompare(b, "ar")),
      asOf: now.toISOString(), ...summarizeChangeDrivers([...context.cells.values()]) };
  }, { timeout: 20_000 });
}

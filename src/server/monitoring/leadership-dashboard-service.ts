import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { displayRegionName, normalizeRegionName } from "@/lib/reports/region-normalization";
import { summarizeLeadershipCases, type LeadershipCase, type LeadershipDashboard, type LeadershipFilters } from "@/lib/monitoring/leadership-dashboard";
import { monitoringInclude, MonitoringError, serializeMonitoringCase } from "./monitoring-service";
import { monitoringPeriods } from "./monitoring-measurement";
import { measureMonitoringBatch } from "./monitoring-batch-measurement";

const filtersSchema = z.object({
  region: z.string().max(160).default(""), facilityId: z.string().max(100).default(""),
  periodDays: z.enum(["", "7", "14", "30"]).default(""),
  archived: z.enum(["true", "false"]).default("false").transform(v => v === "true"),
});
const MAX_CASES = 1000;
export class LeadershipScopeError extends MonitoringError {
  constructor(readonly options: LeadershipDashboard["options"]) {
    super("SCOPE_TOO_LARGE", "نطاق القياس يتجاوز ألف متابعة. اختر منطقة أو سجناً أو مدة قياس.", 422);
  }
}

function facilityPredicate(filters: LeadershipFilters, options: LeadershipDashboard["options"]): Prisma.MonitoringCaseWhereInput {
  const ids = options.filter(f =>
    (!filters.region || f.region === filters.region) && (!filters.facilityId || f.id === filters.facilityId)
  ).map(f => f.id);
  return filters.region || filters.facilityId ? { facilityId: { in: ids } } : {};
}

export async function loadLeadershipDashboard(params: URLSearchParams, now = new Date()): Promise<LeadershipDashboard> {
  const filters = filtersSchema.parse(Object.fromEntries(params));
  const archivedAt = filters.archived ? { not: null } : null;
  return await db.$transaction(async tx => {
    const bases = await tx.facility.findMany({
      where: { monitoringCases: { some: { archivedAt } } },
      select: { id: true, name: true, region: true },
    });
    const options = bases.map(f => ({ ...f, region: displayRegionName(normalizeRegionName(f.region)) }))
      .sort((a, b) => a.region.localeCompare(b.region, "ar") || a.name.localeCompare(b.name, "ar") || a.id.localeCompare(b.id));
    const where: Prisma.MonitoringCaseWhereInput = {
      archivedAt, ...facilityPredicate(filters, options),
      ...(filters.periodDays ? { periodDays: Number(filters.periodDays) } : {}),
    };
    const rows = await tx.monitoringCase.findMany({
      where, include: monitoringInclude, orderBy: { id: "asc" }, take: MAX_CASES + 1,
    });
    if (rows.length > MAX_CASES) {
      throw new LeadershipScopeError(options);
    }
    const measurements = rows.map(row => {
      const record = serializeMonitoringCase(row);
      return { record, periods: monitoringPeriods(record, row.facility, now) };
    });
    const impacts = await measureMonitoringBatch(tx, measurements);
    const cases: LeadershipCase[] = measurements.map(({ record }, i) => {
      const impact = impacts[i]!;
      return {
        id: record.id, title: record.title, facilityId: record.facilityId, facilityName: record.facility.name,
        region: displayRegionName(normalizeRegionName(record.facility.region)), classification: record.classification.nameAr,
        category: record.classification.category.nameAr, interventionDate: record.interventionDate, periodDays: record.periodDays,
        status: impact.status, baselineAverage: impact.baselineAverage, latestCount: impact.latestCount,
        changePercent: impact.changePercent, completedAfter: impact.completedAfter,
      };
    });
    return { asOf: now.toISOString(), filters, options, ...summarizeLeadershipCases(cases) };
  }, { timeout: 20_000 });
}

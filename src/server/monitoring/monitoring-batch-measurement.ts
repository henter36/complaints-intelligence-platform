import type { Prisma } from "@prisma/client";
import { dayText, evaluateImpact, type ImpactPeriod, type ImpactResult } from "@/lib/monitoring/impact-analysis";
import type { MonitoringCase } from "@/lib/monitoring/monitoring-contract";
import { monitoringComplaintWhere } from "./monitoring-measurement";

type Measurement = { record: MonitoringCase; periods: ImpactPeriod[] };
type Scope = { key: string; record: MonitoringCase; from: string; to: string };
type DayCounts = Map<string, Map<string, number>>;

// Stable tuple identity; don't collapse separate classifications or facilities.
const scopeKey = (facility: string, classification: string) => JSON.stringify([facility, classification]);
function measurementKey(record: MonitoringCase): string {
  const predicate = monitoringComplaintWhere(record);
  return scopeKey(String(predicate.facilityNormalizedName), record.classificationId);
}

function collectScopes(measurements: Measurement[]): Scope[] {
  const scopes = new Map<string, Scope>();
  for (const { record, periods } of measurements) {
    const eligible = periods.filter(p => p.coverage === "MEASURABLE");
    if (!eligible.length) continue;
    const key = measurementKey(record);
    const from = eligible[0]!.from;
    const to = eligible.at(-1)!.to;
    const existing = scopes.get(key);
    if (!existing) scopes.set(key, { key, record, from, to });
    else {
      if (from < existing.from) existing.from = from;
      if (to > existing.to) existing.to = to;
    }
  }
  return [...scopes.values()];
}

function accumulate(counts: DayCounts, facility: string | null, classification: string | null, date: Date | null, count: number) {
  if (!facility || !classification || !date) return;
  const key = scopeKey(facility, classification);
  let days = counts.get(key);
  if (!days) { days = new Map(); counts.set(key, days); }
  const day = dayText(date);
  days.set(day, (days.get(day) ?? 0) + count);
}

/** Reuse the complaint query predicate on each scope's envelope; query only grouped date/count values.
 * Separate recorded/fallback dates so receivedAt cannot split non-null complaint dates.
 * At most two queries per 25 distinct scopes, not nine queries per case. */
async function readScopeBatch(tx: Prisma.TransactionClient, scopes: Scope[], counts: DayCounts) {
  const where = { OR: scopes.map(s => monitoringComplaintWhere(s.record, s)) };
  const recorded = await tx.complaint.groupBy({
    by: ["facilityNormalizedName", "classificationId", "complaintDate"],
    where: { AND: [where, { complaintDate: { not: null } }] }, _count: { _all: true },
  });
  for (const row of recorded) accumulate(counts, row.facilityNormalizedName, row.classificationId, row.complaintDate, row._count._all);
  const fallback = await tx.complaint.groupBy({
    by: ["facilityNormalizedName", "classificationId", "receivedAt"],
    where: { AND: [where, { complaintDate: null }] }, _count: { _all: true },
  });
  for (const row of fallback) accumulate(counts, row.facilityNormalizedName, row.classificationId, row.receivedAt, row._count._all);
}

function periodCount(days: Map<string, number> | undefined, period: ImpactPeriod): number {
  let total = 0;
  const end = Date.parse(period.to);
  for (let day = Date.parse(period.from); day <= end; day += 86_400_000) total += days?.get(dayText(new Date(day))) ?? 0;
  return total;
}

const SCOPE_BATCH_SIZE = 25;
export async function measureMonitoringBatch(tx: Prisma.TransactionClient, measurements: Measurement[]): Promise<ImpactResult[]> {
  const scopes = collectScopes(measurements);
  const counts: DayCounts = new Map();
  for (let i = 0; i < scopes.length; i += SCOPE_BATCH_SIZE) {
    await readScopeBatch(tx, scopes.slice(i, i + SCOPE_BATCH_SIZE), counts);
  }
  return measurements.map(({ record, periods }) => {
    const days = counts.get(measurementKey(record));
    return evaluateImpact(periods.map(period => period.coverage === "MEASURABLE"
      ? { ...period, count: periodCount(days, period) } : period));
  });
}

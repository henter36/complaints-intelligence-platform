import { UNSPECIFIED_REGION_LABEL } from "@/lib/reports/region-normalization";
import type { ImpactResult, ImpactStatus, PeriodDays } from "./impact-analysis";

export type Outcome = "decline" | "relapse" | "increase" | "unchanged" | "pending";
export const OUTCOME_LABELS: Record<Outcome, string> = {
  decline: "انخفاض مستمر", relapse: "عودة للارتفاع", increase: "ارتفاع ملحوظ",
  unchanged: "لا تغير واضح", pending: "لم تنضج نتيجة القياس",
};
export const OUTCOMES: Outcome[] = ["decline", "relapse", "increase", "unchanged", "pending"];
const statusOutcome: Record<ImpactStatus, Outcome> = {
  SUSTAINED_DECLINE: "decline", RELAPSE: "relapse", INCREASE: "increase", NO_CLEAR_CHANGE: "unchanged",
  AWAITING_INTERVENTION: "pending", INSUFFICIENT_BASELINE: "pending", AWAITING_MEASUREMENT: "pending",
  LOW_VOLUME: "pending", EARLY_SIGNAL: "pending",
};

export type LeadershipCase = Pick<ImpactResult, "status" | "baselineAverage" | "latestCount" | "changePercent" | "completedAfter"> & {
  id: string; title: string; facilityId: string; facilityName: string; region: string;
  classification: string; category: string; interventionDate: string | null; periodDays: PeriodDays;
};
export type OutcomeCounts = Record<Outcome, number> & { total: number; attention: number; judged: number };
export type LeadershipGroup = OutcomeCounts & { key: string; label: string; region: string | null };
export type LeadershipFilters = { region: string; facilityId: string; periodDays: string; archived: boolean };
export type LeadershipFacility = { id: string; name: string; region: string };
export type LeadershipDashboard = {
  asOf: string; filters: LeadershipFilters; options: LeadershipFacility[];
  totals: OutcomeCounts; facilityCount: number; regionCount: number;
  regions: LeadershipGroup[]; facilities: LeadershipGroup[]; cases: LeadershipCase[];
};

export function outcomeOf(status: ImpactStatus): Outcome { return statusOutcome[status]; }

export function countOutcomes(rows: LeadershipCase[]): OutcomeCounts {
  const result: OutcomeCounts = { total: rows.length, decline: 0, relapse: 0, increase: 0, unchanged: 0, pending: 0, attention: 0, judged: 0 };
  for (const row of rows) result[outcomeOf(row.status)]++;
  result.attention = result.relapse + result.increase + result.unchanged;
  result.judged = result.total - result.pending;
  return result;
}

const priority: Record<Outcome, number> = { relapse: 0, increase: 1, unchanged: 2, pending: 3, decline: 4 };
export function sortLeadershipCases(rows: LeadershipCase[]): LeadershipCase[] {
  return rows.toSorted((a, b) =>
    priority[outcomeOf(a.status)] - priority[outcomeOf(b.status)] ||
    (b.changePercent ?? -Number.MAX_SAFE_INTEGER) - (a.changePercent ?? -Number.MAX_SAFE_INTEGER) ||
    a.region.localeCompare(b.region, "ar") || a.facilityName.localeCompare(b.facilityName, "ar") ||
    a.title.localeCompare(b.title, "ar") || a.id.localeCompare(b.id));
}

function groupCases(rows: LeadershipCase[], dimension: "region" | "facility"): LeadershipGroup[] {
  const groups = new Map<string, LeadershipCase[]>();
  for (const row of rows) {
    const key = dimension === "region" ? row.region : row.facilityId;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return Array.from(groups, ([key, group]) => ({
    key, label: dimension === "region" ? key : group[0]!.facilityName,
    region: dimension === "region" ? null : group[0]!.region,
    ...countOutcomes(group),
  })).sort((a, b) => b.attention - a.attention || b.relapse - a.relapse || b.increase - a.increase ||
    b.total - a.total || a.label.localeCompare(b.label, "ar") || a.key.localeCompare(b.key));
}

export function summarizeLeadershipCases(rows: LeadershipCase[]) {
  const regions = groupCases(rows, "region");
  const facilities = groupCases(rows, "facility");
  return {
    totals: countOutcomes(rows), regions, facilities,
    facilityCount: facilities.length, regionCount: regions.filter(group => group.key !== UNSPECIFIED_REGION_LABEL).length, cases: sortLeadershipCases(rows),
  };
}

/** Counts of monitored cases, not a comparison of whole-prison complaint rates. */
export function rankByDecline(groups: LeadershipGroup[]): LeadershipGroup[] {
  return groups.filter(group => group.decline > 0).sort((a, b) =>
    b.decline - a.decline || b.decline / b.judged - a.decline / a.judged ||
    a.label.localeCompare(b.label, "ar") || a.key.localeCompare(b.key));
}

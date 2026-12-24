import { describe, expect, it } from "vitest";
import { countOutcomes, outcomeOf, rankByDecline, summarizeLeadershipCases, type LeadershipCase } from "./leadership-dashboard";
import type { ImpactStatus } from "./impact-analysis";

const fixture = (id: string, status: ImpactStatus, facilityId = "f1", region = "الرياض"): LeadershipCase => ({
  id, status, facilityId, region, facilityName: facilityId, title: id, classification: "تصنيف", category: "فئة",
  interventionDate: "2024-06-01", periodDays: 7, baselineAverage: 12, latestCount: 4,
  changePercent: -66.7, completedAfter: 3,
});

describe("leadership dashboard", () => {
  it.each([
    ["SUSTAINED_DECLINE", "decline"], ["RELAPSE", "relapse"], ["INCREASE", "increase"],
    ["NO_CLEAR_CHANGE", "unchanged"], ["AWAITING_INTERVENTION", "pending"],
    ["INSUFFICIENT_BASELINE", "pending"], ["AWAITING_MEASUREMENT", "pending"],
    ["LOW_VOLUME", "pending"], ["EARLY_SIGNAL", "pending"],
  ] as const)("maps %s to %s", (status, outcome) => expect(outcomeOf(status)).toBe(outcome));

  it("reconciles all counts without adding complaint counts or collapsing distinct cases in one scope", () => {
    const rows = [
      fixture("1", "SUSTAINED_DECLINE"), fixture("2", "SUSTAINED_DECLINE"),
      fixture("3", "RELAPSE", "f2"), fixture("4", "INCREASE", "f2"),
      fixture("5", "LOW_VOLUME", "f2"), fixture("6", "NO_CLEAR_CHANGE", "f3", "مكة"),
    ];
    const snapshot = summarizeLeadershipCases(rows);
    expect(snapshot.totals).toEqual({ total: 6, decline: 2, relapse: 1, increase: 1, unchanged: 1, pending: 1, attention: 3, judged: 5 });
    expect(snapshot.regions.map(r => [r.key, r.total, r.attention])).toEqual([["الرياض", 5, 2], ["مكة", 1, 1]]);
    expect(snapshot.facilities.map(r => r.key)).toEqual(["f2", "f3", "f1"]);
    expect(rankByDecline(snapshot.facilities).map(r => r.key)).toEqual(["f1"]);
    expect(snapshot.cases.map(row => row.id)).toEqual(["3", "4", "6", "5", "1", "2"]);
    expect(snapshot.regions.reduce((n, r) => n + r.total, 0)).toBe(snapshot.totals.total);
    expect(snapshot.facilities.reduce((n, r) => n + r.total, 0)).toBe(6);
    expect(snapshot).toMatchObject({ facilityCount: 3, regionCount: 2 });
  });
  it("retains unspecified-region cases without counting the bucket as a geographic region", () => {
    const snapshot = summarizeLeadershipCases([fixture("1", "LOW_VOLUME", "f1", "غير محدد")]);
    expect(snapshot).toMatchObject({ facilityCount: 1, regionCount: 0, regions: [{ label: "غير محدد", total: 1, pending: 1 }] });
  });
  it("handles an empty scope without inventing a result or denominator", () => {
    expect(summarizeLeadershipCases([])).toMatchObject({ cases: [], regions: [], facilities: [], totals: countOutcomes([]), facilityCount: 0, regionCount: 0 });
    expect(countOutcomes([])).toMatchObject({ total: 0, judged: 0, attention: 0, pending: 0 });
  });
});

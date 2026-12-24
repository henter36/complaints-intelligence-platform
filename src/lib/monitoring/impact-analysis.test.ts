import { describe, expect, it } from "vitest";
import { buildImpactPeriods, evaluateImpact, type ImpactPeriod } from "./impact-analysis";

const base = {
  interventionDate: "2024-03-01", periodDays: 7 as const,
  coverageFrom: "2024-02-09", coverageThrough: "2024-04-12",
  today: "2024-04-13", facilityAvailable: true, facilityClosedAt: null,
};

function counted(before: number[], after: Array<number | null>): ImpactPeriod[] {
  const periods = buildImpactPeriods(base);
  return periods.map(period => ({
    ...period, count: period.side === "before" ? before[period.number - 1] ?? null : after[period.number - 1] ?? null,
  }));
}

describe("equal-window descriptive impact analysis", () => {
  it("excludes intervention day and handles leap day and inclusive bounds", () => {
    const periods = buildImpactPeriods(base);
    expect(periods).toHaveLength(9);
    expect(periods[0]).toMatchObject({ from: "2024-02-09", to: "2024-02-15" });
    expect(periods[2]).toMatchObject({ from: "2024-02-23", to: "2024-02-29" });
    expect(periods[3]).toMatchObject({ from: "2024-03-02", to: "2024-03-08" });
    expect(periods.at(-1)).toMatchObject({ to: "2024-04-12", coverage: "MEASURABLE" });
  });

  it("keeps elapsed, uncovered, and unavailable periods explicitly distinct", () => {
    const periods = buildImpactPeriods({ ...base, coverageFrom: "2024-02-16", today: "2024-03-09" });
    expect(periods[0].coverage).toBe("NOT_CONFIRMED");
    expect(periods[3].coverage).toBe("MEASURABLE");
    expect(periods[4].coverage).toBe("NOT_ELAPSED");
    expect(buildImpactPeriods({ ...base, facilityClosedAt: "2024-03-08T12:00:00Z" })[3].coverage).toBe("FACILITY_UNAVAILABLE");
    expect(buildImpactPeriods({ ...base, facilityAvailable: false }).every(p => p.coverage === "FACILITY_UNAVAILABLE")).toBe(true);
  });

  it("does not mistake missing data for zero or skip a gap in the post series", () => {
    const uncovered = buildImpactPeriods({ ...base, coverageFrom: null, coverageThrough: null });
    expect(evaluateImpact(uncovered)).toMatchObject({ status: "INSUFFICIENT_BASELINE", baselineAverage: null, latestCount: null });
    expect(evaluateImpact(counted([12, 12, 12], [6, null, 3]))).toMatchObject({ status: "EARLY_SIGNAL", completedAfter: 1, latestCount: 6 });
  });

  it.each([
    { before: [12, 12, 12], after: [8, 7, 6], status: "SUSTAINED_DECLINE", changePercent: -50 },
    { before: [12, 12, 12], after: [8, 7, 6, 12], status: "RELAPSE", changePercent: 0 },
    { before: [12, 12, 12], after: [12, 13, 16], status: "INCREASE", changePercent: 33.3 },
    { before: [12, 12, 12], after: [12, 12, 12], status: "NO_CLEAR_CHANGE", changePercent: 0 },
    { before: [1, 1, 1], after: [0, 0, 0], status: "LOW_VOLUME", changePercent: -100 },
    { before: [0, 0, 0], after: [0, 0, 0], status: "LOW_VOLUME", changePercent: null },
    { before: [12, 12, 12], after: [0, 0, 0], status: "SUSTAINED_DECLINE", changePercent: -100 },
  ])("classifies $status only from confirmed counts", ({ before, after, status, changePercent }) => {
    expect(evaluateImpact(counted(before, after))).toMatchObject({ status, changePercent });
  });

  it("never classifies a baseline with a missing measurement, even if other periods decline", () => {
    const periods = counted([12, 12], [6, 5, 4]);
    expect(evaluateImpact(periods)).toMatchObject({ status: "INSUFFICIENT_BASELINE", baselineAverage: null, changePercent: null });
    expect(evaluateImpact([]).status).toBe("AWAITING_INTERVENTION");
  });
});

import { describe, expect, it } from "vitest";
import { assessEarlyWarnings, lastCompletedUtcDate, warningDrillthrough, warningPeriods, type SiteSeries } from "./early-warning";

function site(counts: number[], id = "one", totals = counts.map(c => c + 40), available = true): SiteSeries {
  return { id, name: "سجن " + id, region: "الرياض", totals, available, classifications: [{
    classificationId: "topic", classification: "الرعاية الصحية", category: "خدمات", monitorable: available, counts,
  }] };
}

describe("early warning across comparable windows", () => {
  it("uses consecutive inclusive UTC periods and excludes the current day", () => {
    expect(lastCompletedUtcDate(new Date("2024-03-01T08:00:00Z"))).toBe("2024-02-29");
    expect(warningPeriods("2024-03-01", 7)).toEqual([
      { from: "2024-01-20", to: "2024-01-26" }, { from: "2024-01-27", to: "2024-02-02" },
      { from: "2024-02-03", to: "2024-02-09" }, { from: "2024-02-10", to: "2024-02-16" },
      { from: "2024-02-17", to: "2024-02-23" }, { from: "2024-02-24", to: "2024-03-01" },
    ]);
    expect(warningPeriods("2024-06-30", 30)).toHaveLength(6);
  });

  it.each([
    { counts: [0, 0, 0, 1, 1, 5], signal: "EMERGING", median: 0 },
    { counts: [5, 5, 6, 5, 6, 10], signal: "SURGE", median: 5 },
    { counts: [4, 4, 4, 4, 8, 11], signal: "ACCELERATING", median: 4 },
  ])("identifies $signal, with the evidence", ({ counts, signal, median }) => {
    const { alerts } = assessEarlyWarnings([site(counts)]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ counts, current: counts.at(-1), baselineMedian: median });
    expect(alerts[0]?.signals).toContain(signal);
    expect(alerts[0]?.changePercent === null).toBe(median < 5);
  });

  it.each([
    [1, 1, 1, 1, 1, 3],
    [10, 10, 10, 10, 10, 10],
    [3, 7, 3, 7, 3, 5],
    [4, 4, 4, 4, 9, 9],
  ])("does not signal small, stable or insufficiently rising counts (%s, %s, %s, %s, %s, %s)", (...counts) => {
    expect(assessEarlyWarnings([site(counts)]).alerts).toEqual([]);
  });

  it("distinguishes a composition-only change from cross-site volume spread", () => {
    const rows = ["one", "two", "three"].map(id => site([1, 5, 9, 5, 9, 9], id, [60, 60, 60, 60, 60, 12]));
    const result = assessEarlyWarnings(rows);
    expect(result.alerts).toHaveLength(3);
    expect(result.alerts[0]).toMatchObject({ signals: ["COMPOSITION_SHIFT"], currentShare: 75, baselineShare: 9.7, shareChangePoints: 65.3 });
    expect(result.spread).toEqual([]);
  });

  it("consolidates volume and share signals; ranks by absolute change; builds distinct-site spread and exact drillthrough", () => {
    const result = assessEarlyWarnings([
      site([0, 0, 0, 1, 1, 6], "one", [40, 40, 40, 40, 40, 12]),
      site([8, 8, 8, 8, 8, 20], "two"), site([5, 5, 5, 5, 5, 11], "three"),
    ]);
    expect(result.alerts.map(a => a.id)).toEqual(["two", "three", "one"]);
    expect(result.alerts[2]?.signals).toEqual(["EMERGING", "COMPOSITION_SHIFT"]);
    expect(result.spread[0]).toMatchObject({ classificationId: "topic", currentTotal: 37 });
    expect(result.spread[0]?.sites).toHaveLength(3);
    expect(warningDrillthrough(result.alerts[0]!, { from: "2024-06-24", to: "2024-06-30" })).toEqual({
      facility: "سجن two", classificationId: "topic", from: "2024-06-24", to: "2024-06-30", excludeTechnicalDuplicates: "true",
    });
  });

  it("keeps absent activity and unavailable sites outside analysis instead of interpreting them as improvement or spikes", () => {
    const result = assessEarlyWarnings([
      site([0, 0, 0, 0, 0, 20], "missing", [0, 10, 10, 10, 10, 20]),
      site([0, 0, 0, 0, 0, 20], "closed", [10, 10, 10, 10, 10, 20], false),
      site([0, 0, 0, 0, 0, 20], "valid"),
    ]);
    expect(result).toMatchObject({ totalSites: 3, assessedSites: 1, affectedSites: 1 });
    expect(result.alerts.map(a => a.id)).toEqual(["valid"]);
    expect(result.coverage.map(c => c.status)).toEqual(["NO_ACTIVITY", "SITE_UNAVAILABLE", "OBSERVED"]);
    expect(result.coverage[0]?.unobserved).toEqual([0]);
  });
});

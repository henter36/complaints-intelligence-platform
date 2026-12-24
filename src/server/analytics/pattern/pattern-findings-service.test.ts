import { describe, expect, it } from "vitest";
import type { HalfOpenDateRange } from "@/lib/reports/period-range";
import {
  computePatternFindings,
  computePatternFindingsWithOperationalPracticeSource,
  computePeriodChangeDigest,
} from "./pattern-findings-service";
import type { PatternSeries, PatternSeriesRecord } from "./pattern-period-series-service";
import { evaluateBestPracticeCandidacy } from "@/lib/analytics/best-practice-candidate";

const DAY_MS = 24 * 60 * 60 * 1000;

function buildPeriods(count: number): HalfOpenDateRange[] {
  const base = new Date("2026-01-01T00:00:00.000Z").getTime();
  const periods: HalfOpenDateRange[] = [];
  for (let i = 0; i < count; i++) {
    periods.push({
      from: new Date(base + i * 30 * DAY_MS),
      toExclusive: new Date(base + (i + 1) * 30 * DAY_MS),
    });
  }
  return periods;
}

function genCountRecords(
  facility: string,
  classificationId: string,
  classificationLabel: string,
  counts: number[],
  idPrefix: string
): PatternSeriesRecord[] {
  const records: PatternSeriesRecord[] = [];
  counts.forEach((count, periodIndex) => {
    for (let j = 0; j < count; j++) {
      records.push({
        complaintId: `${idPrefix}-${periodIndex}-${j}`,
        periodIndex,
        facility,
        classificationId,
        classificationLabel,
        subject: classificationLabel,
        // Shared per period/cell by default so a cell with several complaints
        // in one period isn't mistaken for many distinct complainants; tests
        // that need real repeats or mass-complaint spread override this.
        complainantIdentifier: `${idPrefix}-id-p${periodIndex}`,
        wingCode: null,
        isPotentialDuplicate: false,
        duplicateOfId: null,
      });
    }
  });
  return records;
}

function buildFixtureSeries(): PatternSeries {
  const periods = buildPeriods(7);
  const records: PatternSeriesRecord[] = [];

  // سجن أ — التغذية: continued rise, chronic (streak 5), with a repeating complainant.
  const food = genCountRecords("سجن أ", "cls-food", "التغذية", [3, 3, 8, 8, 8, 8, 8], "food");
  // Make one complainant repeat across five periods (same topic, same facility) — enough
  // volume to clear detectRepeatComplainants' own minimum-signal threshold.
  for (const periodIndex of [2, 3, 4, 5, 6]) {
    const target = food.find((r) => r.periodIndex === periodIndex && r.complaintId.endsWith("-0"));
    if (target) target.complainantIdentifier = "REPEAT-1";
  }
  // One record with a missing complainant identifier — must not crash and must not count as a repeat.
  const missingIdRecord = food.find((r) => r.periodIndex === 6 && r.complaintId.endsWith("-1"));
  if (missingIdRecord) missingIdRecord.complainantIdentifier = null;
  records.push(...food);

  // Technical import duplicate at سجن أ / التغذية — must not inflate the count.
  records.push({
    complaintId: "food-dup-1",
    periodIndex: 6,
    facility: "سجن أ",
    classificationId: "cls-food",
    classificationLabel: "التغذية",
    subject: "التغذية",
    complainantIdentifier: "REPEAT-1",
    wingCode: null,
    isPotentialDuplicate: true,
    duplicateOfId: "food-6-0",
  });

  // سجن أ — الاتصال: emerging (absent, then a real spike) — makes سجن أ a multi-issue facility.
  records.push(...genCountRecords("سجن أ", "cls-contact", "الاتصال", [0, 0, 0, 0, 0, 0, 7], "contact"));

  // سجن أ / سجن ب / سجن د — الرعاية الصحية: simultaneous material rise -> cross-facility spread.
  records.push(...genCountRecords("سجن أ", "cls-health", "الرعاية الصحية", [5, 5, 5, 5, 5, 5, 10], "healthA"));
  records.push(...genCountRecords("سجن ب", "cls-health", "الرعاية الصحية", [5, 5, 5, 5, 5, 5, 10], "healthB"));
  records.push(...genCountRecords("سجن د", "cls-health", "الرعاية الصحية", [5, 5, 5, 5, 5, 5, 10], "healthD"));

  // سجن ب — سلوك الموظفين: sustained, multi-period improvement.
  records.push(...genCountRecords("سجن ب", "cls-behavior", "سلوك الموظفين", [20, 15, 10, 8, 6, 5, 4], "behavior"));

  // سجن ج — النظافة: mass complaint — many distinct complainants in the current period only.
  const clean = genCountRecords("سجن ج", "cls-clean", "النظافة", [0, 0, 0, 0, 0, 0, 6], "clean");
  clean.forEach((r, i) => { r.complainantIdentifier = `clean-distinct-${i}`; });
  records.push(...clean);

  // سجن هـ — composition shift: total stable, one classification falls, another rises and becomes top.
  records.push(...genCountRecords("سجن هـ", "cls-x", "س1", [40, 40, 40, 40, 40, 40, 15], "x"));
  records.push(...genCountRecords("سجن هـ", "cls-y", "س2", [18, 18, 18, 18, 18, 18, 45], "y"));

  return { periods, records };
}

describe("computePatternFindings", () => {
  const findings = computePatternFindings(buildFixtureSeries());

  it("flags a chronic issue with the actual (duplicate-excluded) volume", () => {
    const chronic = findings.find((f) => f.type === "CHRONIC_ISSUE" && f.entityName.includes("التغذية"));
    expect(chronic).toBeDefined();
    expect(chronic!.currentValue).toBe(8); // not 9 — the technical duplicate must not count
    expect(chronic!.explanation).toContain("مشكلة مزمنة بسبب");
  });

  it("flags an emerging trend as TREND_PATTERN, not chronic (too short a streak)", () => {
    const trend = findings.find((f) => f.type === "TREND_PATTERN" && f.entityName.includes("الاتصال"));
    expect(trend).toBeDefined();
    expect(findings.some((f) => f.type === "CHRONIC_ISSUE" && f.entityName.includes("الاتصال"))).toBe(false);
  });

  it("flags a sustained, multi-period improvement", () => {
    const improvement = findings.find((f) => f.type === "SUSTAINED_IMPROVEMENT");
    expect(improvement).toBeDefined();
    expect(improvement!.currentValue).toBeLessThan(improvement!.previousValue!);
  });

  it("flags a mass complaint (many distinct complainants) separately from repeat complainants", () => {
    const mass = findings.find((f) => f.type === "MASS_COMPLAINT");
    expect(mass).toBeDefined();
    expect(mass!.supportingMetrics.distinctComplainants).toBe(6);
  });

  it("flags the repeating complainant at سجن أ, excluding the missing-identifier record", () => {
    const repeat = findings.find((f) => f.type === "REPEAT_COMPLAINANT" && f.entityName === "سجن أ");
    expect(repeat).toBeDefined();
    expect(repeat!.supportingMetrics.repeatComplainantCount).toBe(1);
  });

  it("rolls up the simultaneous rise across three facilities into one cross-facility finding", () => {
    const spread = findings.find((f) => f.type === "CROSS_FACILITY_SPREAD");
    expect(spread).toBeDefined();
    expect(spread!.supportingMetrics.affectedFacilityCount).toBe(3);
  });

  it("flags سجن أ as a multi-issue facility (two simultaneous negative classifications)", () => {
    const multi = findings.find((f) => f.type === "MULTI_ISSUE_FACILITY" && f.entityName === "سجن أ");
    expect(multi).toBeDefined();
    expect(multi!.currentValue).toBeGreaterThanOrEqual(2);
  });

  it("detects the composition shift at سجن هـ while its total stays flat", () => {
    const shift = findings.find((f) => f.type === "COMPOSITION_SHIFT");
    expect(shift).toBeDefined();
    expect(shift!.supportingMetrics.becameTopClassification).toBe(true);
  });

  it("every finding is traceable to real drilldown filters", () => {
    for (const finding of findings) {
      expect(Object.keys(finding.drilldownFilters).length).toBeGreaterThan(0);
    }
  });
});

describe("computePatternFindings — data quality", () => {
  it("returns nothing when the window is shorter than the minimum required periods", () => {
    const shortSeries: PatternSeries = {
      periods: buildPeriods(2),
      records: genCountRecords("سجن أ", "cls-food", "التغذية", [8, 8], "short"),
    };
    expect(computePatternFindings(shortSeries)).toEqual([]);
  });
});

describe("computePatternFindingsWithOperationalPracticeSource — uncapped classification source for the operational-practices selector (governance review)", () => {
  it("a real chronic classification ranked 11th (just outside MAX_FINDINGS_PER_TYPE=10) stays visible to operationalPracticeFindings even though it is cut from the capped display findings", () => {
    const periods = buildPeriods(7);
    const records: PatternSeriesRecord[] = [];
    // 10 facilities, classification A — each independently a strong, real chronic finding.
    for (let i = 1; i <= 10; i++) {
      records.push(...genCountRecords(`سجن A${i}`, "cls-A", "تصنيف أ", [5, 5, 20, 20, 20, 20, 20], `a${i}`));
    }
    // An 11th, deliberately weaker (lower volume/change) real chronic signal
    // for a DIFFERENT classification at a different facility — verified
    // (below) to score lower than every "A" instance on priorityScore, so
    // it is the one the display cap actually drops.
    records.push(...genCountRecords("سجن B1", "cls-B", "تصنيف ب", [4, 4, 5, 5, 5, 5, 5], "b1"));

    const series: PatternSeries = { periods, records };
    const { findings, operationalPracticeFindings } = computePatternFindingsWithOperationalPracticeSource(series);

    const chronicDisplay = findings.filter((f) => f.type === "CHRONIC_ISSUE");
    const chronicUncapped = operationalPracticeFindings.filter((f) => f.type === "CHRONIC_ISSUE");

    // Precondition: the fixture actually produced 11 real chronic findings
    // (otherwise this test would pass vacuously without exercising the cap).
    expect(chronicUncapped).toHaveLength(11);
    expect(chronicUncapped.some((f) => f.entityId === "cls-A")).toBe(true);
    expect(chronicUncapped.some((f) => f.entityId === "cls-B")).toBe(true);

    // Display findings stay capped exactly as before — never widened.
    expect(chronicDisplay.length).toBeLessThanOrEqual(10);
    expect(chronicDisplay.some((f) => f.entityId === "cls-B")).toBe(false);

    // computePatternFindings() itself (the pre-existing public API every
    // other consumer calls) must produce the exact same capped set of ids —
    // compared by id/type rather than deep-equal, since each is an
    // independent engine run and only firstDetectedAt/lastDetectedAt (wall
    // clock, not analysis output) can legitimately differ between them.
    expect(computePatternFindings(series).map((f) => f.id).sort()).toEqual(findings.map((f) => f.id).sort());
  });

  it("never returns more display findings than computePatternFindings itself would (analytics/report display is never widened)", () => {
    const series = buildFixtureSeries();
    const { findings } = computePatternFindingsWithOperationalPracticeSource(series);
    expect(findings.map((f) => f.id).sort()).toEqual(computePatternFindings(series).map((f) => f.id).sort());
  });
});

describe("computePeriodChangeDigest", () => {
  it("reports the emerging contact-classification issue as new", () => {
    const digest = computePeriodChangeDigest(buildFixtureSeries());
    expect(digest.newProblems.some((p) => p.classificationLabel === "الاتصال" && p.facility === "سجن أ")).toBe(true);
  });
});

describe("computePatternFindings — SUSTAINED_IMPROVEMENT previousValue (regression)", () => {
  it("uses the real peak-before-decline, not the pre-window period, even when they coincidentally match currentValue", () => {
    // 7 periods fetched; the classifier only evaluates periods[1..6]. period[0]
    // (the pre-window period) happens to equal the current value here — using
    // it as "previousValue" would report a misleading zero decrease even
    // though periods[1..6] show a real, sustained, multi-period decline.
    const series: PatternSeries = {
      periods: buildPeriods(7),
      records: genCountRecords("سجن و", "cls-relapse-safe", "الصيانة", [4, 20, 15, 10, 8, 6, 4], "safe"),
    };
    const findings = computePatternFindings(series);
    const improvement = findings.find((f) => f.type === "SUSTAINED_IMPROVEMENT");
    expect(improvement).toBeDefined();
    expect(improvement!.previousValue).toBe(20);
    expect(improvement!.difference).toBe(4 - 20);
    expect(improvement!.currentValue).toBeLessThan(improvement!.previousValue!);
    expect(improvement!.explanation).toContain("من 20 إلى 4");
  });

  it("100, 25, 23, 21, 20: reports the decline as 25→20 (the verified streak's own start), never 100→20", () => {
    // 5 periods fetched; period[0]=100 is the pre-window value the classifier
    // never evaluates (classifyTrend only sees periods[1..4] = [25,23,21,20],
    // a genuine 4-period monotonic decline). Attributing the drop to 100→20
    // would fabricate a decrease of 80 instead of the real 5.
    const series: PatternSeries = {
      periods: buildPeriods(5),
      records: genCountRecords("سجن ز", "cls-old-peak", "الوصول إلى الطبيب", [100, 25, 23, 21, 20], "oldpeak"),
    };
    const findings = computePatternFindings(series);
    const improvement = findings.find((f) => f.type === "SUSTAINED_IMPROVEMENT");
    expect(improvement).toBeDefined();
    expect(improvement!.previousValue).toBe(25);
    expect(improvement!.currentValue).toBe(20);
    expect(improvement!.difference).toBe(-5);
    expect(improvement!.supportingMetrics.streakPeriods).toBe(4);

    // End-to-end: the best-practice-candidate layer must trust this exact
    // baseline too — a candidate here is a marginal, borderline case (decrease
    // exactly meets the minimum), never a dramatic "73→32-style" win.
    const candidacy = evaluateBestPracticeCandidacy(improvement!, "سجن ز");
    expect(candidacy?.startValue).toBe(25);
    expect(candidacy?.decrease).toBe(5);
    expect(candidacy?.status).toBe("BEST_PRACTICE_CANDIDATE");
    expect(candidacy?.reasonLabel).not.toBe("تحسن قوي ومستدام");
  });

  it("an older, higher peak further back (before an intervening relapse) is excluded — the streak's own start (the relapse peak) is used instead", () => {
    // Full window: [999(pre-window), 30(old peak), 10(dip), 25(relapse peak),
    // 18, 12]. The classified window is [30,10,25,18,12]. The verified
    // decline is only 25→18→12 (3 periods) — 30 came before an intervening
    // rise back up to 25, so it is NOT part of the current streak and must
    // never be used as the baseline.
    const series: PatternSeries = {
      periods: buildPeriods(6),
      records: genCountRecords("سجن ح", "cls-relapse-then-decline", "الطرود", [999, 30, 10, 25, 18, 12], "relapsepeak"),
    };
    const findings = computePatternFindings(series);
    const improvement = findings.find((f) => f.type === "SUSTAINED_IMPROVEMENT");
    expect(improvement).toBeDefined();
    expect(improvement!.previousValue).toBe(25);
    expect(improvement!.currentValue).toBe(12);
    expect(improvement!.supportingMetrics.streakPeriods).toBe(3);

    const candidacy = evaluateBestPracticeCandidacy(improvement!, "سجن ح");
    expect(candidacy?.startValue).toBe(25);
    expect(candidacy?.decrease).toBe(13);
  });

  it("a sharp drop followed by a plateau is never reported as SUSTAINED_IMPROVEMENT (no continuing decline to attribute a baseline to)", () => {
    // Classified window [50,20,20,20,20]: a real drop happened once, then the
    // last 4 periods are flat — no trailing monotonic decline, so the engine
    // correctly classifies this as NO_MEANINGFUL_IMPROVEMENT (a still-elevated,
    // unresolved problem), not an improvement worth candidacy at all.
    const series: PatternSeries = {
      periods: buildPeriods(6),
      records: genCountRecords("سجن ط", "cls-plateau", "الوكالات", [5, 50, 20, 20, 20, 20], "plateau"),
    };
    const findings = computePatternFindings(series);
    expect(findings.some((f) => f.type === "SUSTAINED_IMPROVEMENT" && f.entityName.includes("الوكالات"))).toBe(false);
  });
});

describe("pattern correctness regression", () => {
  it("does not count the extra comparison period in the current repeat denominator", () => {
    const records = genCountRecords("سجن أ", "cls", "التغذية", [20, 5, 5, 5, 5, 5, 5], "repeat");
    records.forEach((row) => { row.complainantIdentifier = "same-person"; });
    const findings = computePatternFindings({ periods: buildPeriods(7), records });
    const repeat = findings.find((finding) => finding.type === "REPEAT_COMPLAINANT");
    expect(repeat?.supportingMetrics.repeatSharePercent).toBe(100);
    expect(repeat?.currentValue).toBe(30);
    const chronic = findings.find((finding) => finding.type === "CHRONIC_ISSUE");
    expect(chronic?.supportingMetrics.repeatRatePercent).toBe(100);
  });

  it("reports newly spreading classifications using the previous-period baseline", () => {
    const records = ["A", "B", "C"].flatMap((facility) =>
      genCountRecords(facility, "health", "الرعاية الصحية", [5, 5, 5, 5, 5, 5, 10], facility)
    );
    const digest = computePeriodChangeDigest({ periods: buildPeriods(7), records });
    expect(digest.newlySpreadingClassifications).toEqual(["الرعاية الصحية"]);
  });
});

describe("period snapshots and evidence coverage", () => {
  it("uses the same real priority bands in both windows", () => {
    const series = {
      periods: buildPeriods(7),
      records: genCountRecords("A", "health", "الرعاية الصحية", [5, 5, 5, 5, 5, 5, 20], "s"),
    };
    const digest = computePeriodChangeDigest(series);
    expect(digest.worsenedProblems).toEqual([expect.objectContaining({ facility: "A", classificationId: "health", from: "LOW", to: "MEDIUM" })]);
  });

  it("retains an ongoing improvement outside the newly-improved digest", () => {
    const series = {
      periods: buildPeriods(7),
      records: genCountRecords("A", "health", "الرعاية الصحية", [40, 35, 30, 25, 20, 15, 10], "s"),
    };
    const digest = computePeriodChangeDigest(series);
    expect(digest.improvedFacilities).toEqual([]);
    expect(digest.sustainedImprovements).toEqual([expect.objectContaining({ facility: "A", classificationId: "health" })]);
  });

  it("does not confirm sustained improvement when a facility has no activity in the final period", () => {
    const series = {
      periods: buildPeriods(7),
      records: genCountRecords("A", "health", "الرعاية الصحية", [30, 30, 25, 20, 15, 10, 0], "s"),
    };
    const findings = computePatternFindings(series);
    expect(findings.some((finding) => finding.type === "SUSTAINED_IMPROVEMENT")).toBe(false);
    expect(findings.some((finding) => finding.type === "DATA_QUALITY" && finding.supportingMetrics.coverageUnverified === true)).toBe(true);
    expect(computePeriodChangeDigest(series).sustainedImprovements).toEqual([]);
  });

  it("retains a classification decline to zero when other complaints show activity at the facility", () => {
    const series = {
      periods: buildPeriods(7),
      records: [
        ...genCountRecords("A", "health", "الرعاية الصحية", [30, 30, 25, 20, 15, 10, 0], "s"),
        ...genCountRecords("A", "other", "التغذية", [1, 1, 1, 1, 1, 1, 1], "other"),
      ],
    };
    expect(computePatternFindings(series)).toContainEqual(expect.objectContaining({
      type: "SUSTAINED_IMPROVEMENT", entityId: "health", currentValue: 0, changeRate: -100,
    }));
  });
});

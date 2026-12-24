import {
  AnalyticalFindingSchema,
  type AnalyticalFinding,
  type AnalyticalSeverity,
} from "@/lib/analytics/analytical-finding";
import {
  PATTERN_ANALYSIS_CONFIG,
  type PatternAnalysisConfig,
} from "@/lib/analytics/pattern-analysis-config";
import { classifyTrend, isNegativeTrend, type PeriodUnit, type TrendPattern } from "@/lib/analytics/multi-period-trend";
import { evaluateComparison } from "@/lib/analytics/comparison-evaluation";
import { evaluateChronicIssue } from "@/lib/analytics/chronic-issue-detection";
import { computePriorityScore, type PriorityBand } from "@/lib/analytics/priority-score";
import {
  analyzeClassificationConcentration,
  analyzeWingConcentration,
  type ClassificationConcentrationResult,
} from "@/lib/analytics/concentration-analysis";
import {
  detectCompositionShift,
  detectCrossFacilitySpread,
  detectMultiIssueFacilities,
  type CompositionShiftInput,
  type CompositionShiftResult,
  type FacilityClassificationChange,
  type FacilityClassificationSignal,
} from "@/lib/analytics/cross-facility-patterns";
import {
  detectMassComplaints,
  detectRepeatComplainants,
  type ComplainantRecord,
} from "@/lib/analytics/repeat-complainant";
import {
  buildPeriodChangeDigest,
  buildPatternSnapshotKey,
  UNCLASSIFIED_PATTERN_SNAPSHOT_KEY,
  type PatternSnapshot,
  type PeriodChangeDigest,
  type PatternSpreadSnapshot,
} from "@/lib/analytics/period-change-digest";
import type { PatternSeries, PatternSeriesRecord } from "./pattern-period-series-service";

const DETECTOR_VERSION = "pattern-v2";
const UNCLASSIFIED_KEY = UNCLASSIFIED_PATTERN_SNAPSHOT_KEY;
const UNCLASSIFIED_LABEL = "غير مصنف";
const MAX_FINDINGS_PER_TYPE = 10;
const MAX_EVIDENCE_IDS = 20;

function nowIso(): string {
  return new Date().toISOString();
}

function clampScore(score: number): number {
  return Math.min(100, Math.max(0, Math.round(score)));
}

function buildFinding(data: AnalyticalFinding): AnalyticalFinding {
  return AnalyticalFindingSchema.parse(data);
}

function bandToSeverity(band: PriorityBand): AnalyticalSeverity {
  if (band === "HIGH") return "HIGH";
  if (band === "MEDIUM") return "MEDIUM";
  return "LOW";
}

/** Delegates to the shared buildPatternSnapshotKey so this module's PatternSnapshot.key can never drift from what finding-brief-conclusions.ts (or any other lookup) expects. */
function cellKey(facility: string, classificationKey: string): string {
  return buildPatternSnapshotKey(facility, classificationKey === UNCLASSIFIED_KEY ? null : classificationKey);
}

function isTechnicalDuplicate(record: PatternSeriesRecord): boolean {
  return record.isPotentialDuplicate || Boolean(record.duplicateOfId);
}

function classificationKeyOf(record: PatternSeriesRecord): { key: string; label: string } {
  if (record.classificationId) return { key: record.classificationId, label: record.classificationLabel ?? record.classificationId };
  return { key: UNCLASSIFIED_KEY, label: UNCLASSIFIED_LABEL };
}

// ---------------------------------------------------------------------------
// Single-pass aggregation
// ---------------------------------------------------------------------------

type CellAggregate = {
  total: number;
  byWing: Map<string, number>;
  withWingData: number;
  complaintIds: string[];
};

type ComplainantStat = { periods: Set<number>; count: number };

type ClassificationAggregate = {
  label: string;
  /** periodIndex -> per-period aggregate (volume, wing breakdown, evidence ids). */
  periods: Map<number, CellAggregate>;
  /** complainantIdentifier -> stats across the current measurement window for this exact facility×classification. */
  complainants: Map<string, ComplainantStat>;
};

type FacilityMap = Map<string, Map<string, ClassificationAggregate>>;

function buildAggregation(records: readonly PatternSeriesRecord[], windowStartIndex = 0): FacilityMap {
  const byFacility: FacilityMap = new Map();

  for (const record of records) {
    if (isTechnicalDuplicate(record)) continue;
    const { key: classKey, label } = classificationKeyOf(record);

    const classMap = byFacility.get(record.facility) ?? new Map<string, ClassificationAggregate>();
    byFacility.set(record.facility, classMap);

    const agg = classMap.get(classKey) ?? { label, periods: new Map<number, CellAggregate>(), complainants: new Map<string, ComplainantStat>() };
    classMap.set(classKey, agg);

    const cell = agg.periods.get(record.periodIndex) ?? { total: 0, byWing: new Map<string, number>(), withWingData: 0, complaintIds: [] };
    cell.total += 1;
    if (record.wingCode) {
      cell.byWing.set(record.wingCode, (cell.byWing.get(record.wingCode) ?? 0) + 1);
      cell.withWingData += 1;
    }
    if (cell.complaintIds.length < MAX_EVIDENCE_IDS) cell.complaintIds.push(record.complaintId);
    agg.periods.set(record.periodIndex, cell);

    if (record.periodIndex >= windowStartIndex && record.complainantIdentifier?.trim()) {
      const stat = agg.complainants.get(record.complainantIdentifier) ?? { periods: new Set<number>(), count: 0 };
      stat.periods.add(record.periodIndex);
      stat.count += 1;
      agg.complainants.set(record.complainantIdentifier, stat);
    }
  }

  return byFacility;
}

function countsFor(agg: ClassificationAggregate, totalPeriods: number): number[] {
  const counts: number[] = [];
  for (let i = 0; i < totalPeriods; i++) counts.push(agg.periods.get(i)?.total ?? 0);
  return counts;
}

function facilityTotalsByPeriod(byFacility: FacilityMap, totalPeriods: number): Map<string, number[]> {
  const result = new Map<string, number[]>();
  for (const [facility, classMap] of byFacility) {
    const totals = new Array<number>(totalPeriods).fill(0);
    for (const agg of classMap.values()) {
      for (let i = 0; i < totalPeriods; i++) totals[i] += agg.periods.get(i)?.total ?? 0;
    }
    result.set(facility, totals);
  }
  return result;
}

function classificationOrgTotalsByPeriod(byFacility: FacilityMap, totalPeriods: number): Map<string, number[]> {
  const result = new Map<string, number[]>();
  for (const classMap of byFacility.values()) {
    for (const [classKey, agg] of classMap) {
      const totals = result.get(classKey) ?? new Array<number>(totalPeriods).fill(0);
      for (let i = 0; i < totalPeriods; i++) totals[i] += agg.periods.get(i)?.total ?? 0;
      result.set(classKey, totals);
    }
  }
  return result;
}

function orgTotalsByPeriod(facilityTotals: Map<string, number[]>, totalPeriods: number): number[] {
  const totals = new Array<number>(totalPeriods).fill(0);
  for (const values of facilityTotals.values()) {
    for (let i = 0; i < totalPeriods; i++) totals[i] += values[i];
  }
  return totals;
}

/** Repeat stats scoped to the same measurement window as the denominator. */
function cellComplainantStats(agg: ClassificationAggregate): {
  repeatComplaints: number;
  distinctComplainants: number;
} {
  let repeatComplaints = 0;
  for (const stat of agg.complainants.values()) {
    if (stat.periods.size >= 2) repeatComplaints += stat.count;
  }
  return { repeatComplaints, distinctComplainants: agg.complainants.size };
}

function periodFilters(series: PatternSeries): Record<string, string> {
  const current = series.periods[series.periods.length - 1];
  if (!current) return {};
  return {
    from: current.from.toISOString().slice(0, 10),
    to: new Date(current.toExclusive.getTime() - 1).toISOString().slice(0, 10),
  };
}

/**
 * Describes every period in the fetched window as plain ISO date strings —
 * the exact series that produced every per-cell finding. Exposed once per
 * request (not duplicated per finding) so a UI timeline can zip this against
 * a finding's `periodCounts` without any additional query (spec §5).
 */
export function describePatternSeriesPeriods(series: PatternSeries): { from: string; to: string }[] {
  return series.periods.map((period) => ({
    from: period.from.toISOString().slice(0, 10),
    to: new Date(period.toExclusive.getTime() - 1).toISOString().slice(0, 10),
  }));
}

function trendPatternArabicLabel(pattern: TrendPattern): string {
  switch (pattern) {
    case "ESCALATING": return "تصاعد مستمر";
    case "EMERGING": return "مشكلة ناشئة";
    case "RELAPSE_AFTER_IMPROVEMENT": return "عودة المشكلة بعد تحسن";
    case "VOLATILE": return "نمط متذبذب دون تحسن مستقر";
    case "NO_MEANINGFUL_IMPROVEMENT": return "استمرار دون تحسن ملموس";
    case "CONTINUED_RISE": return "استمرار الارتفاع";
    default: return "نمط ملحوظ";
  }
}

type CellWork = {
  facility: string;
  classKey: string;
  label: string;
  counts: number[];
  trendCurrent: ReturnType<typeof classifyTrend>;
  concentration: ClassificationConcentrationResult | null;
  cell: CellAggregate | undefined;
  currentCount: number;
  facilityTotalCurrent: number;
  repeatRatePercent: number;
  distinctComplainants: number;
  unobservedPeriods: number;
};

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export type PatternFindingsComputation = {
  /** Display-only cap; the scoped consumer applies it after filtering. */
  findings: AnalyticalFinding[];
  /** Complete, uncapped results, used server-side for filtering and accurate totals. */
  allFindings: AnalyticalFinding[];
  operationalPracticeFindings: AnalyticalFinding[];
  snapshots: PatternSnapshot[];
  spreading: PatternSpreadSnapshot[];
};

const CAPPED_TYPES = new Set<AnalyticalFinding["type"]>([
  "CHRONIC_ISSUE", "TREND_PATTERN", "SUSTAINED_IMPROVEMENT", "REPEAT_COMPLAINANT",
  "MASS_COMPLAINT", "CROSS_FACILITY_SPREAD", "MULTI_ISSUE_FACILITY",
]);

function compareFindingsForDisplay(a: AnalyticalFinding, b: AnalyticalFinding): number {
  const score = b.priorityScore - a.priorityScore;
  if (score !== 0) return score;
  if (a.type !== b.type) return a.type.localeCompare(b.type);
  if (a.type === "SUSTAINED_IMPROVEMENT") {
    const decrease = (b.previousValue ?? 0) - b.currentValue - ((a.previousValue ?? 0) - a.currentValue);
    if (decrease !== 0) return decrease;
  }
  return a.id.localeCompare(b.id);
}

export function capPatternFindings(findings: readonly AnalyticalFinding[]): AnalyticalFinding[] {
  const counts = new Map<AnalyticalFinding["type"], number>();
  return findings.toSorted(compareFindingsForDisplay).filter((finding) => {
    if (!CAPPED_TYPES.has(finding.type)) return true;
    const count = counts.get(finding.type) ?? 0;
    counts.set(finding.type, count + 1);
    return count < MAX_FINDINGS_PER_TYPE;
  });
}

export function computePatternFindings(
  series: PatternSeries,
  config: PatternAnalysisConfig = PATTERN_ANALYSIS_CONFIG,
  periodUnit: PeriodUnit = "فترة"
): AnalyticalFinding[] {
  return computeWindowFindings(series, config, periodUnit, 1).findings;
}

function createWindowContext(series: PatternSeries, config: PatternAnalysisConfig, periodUnit: PeriodUnit, windowStartIndex: number) {
  const totalPeriods = series.periods.length;
  const windowPeriods = totalPeriods - windowStartIndex;
  const detectedAt = nowIso();
  const filters = periodFilters(series);
  const byFacility = buildAggregation(series.records, windowStartIndex);
  const facilityTotals = facilityTotalsByPeriod(byFacility, totalPeriods);
  const classificationOrgTotals = classificationOrgTotalsByPeriod(byFacility, totalPeriods);
  const orgTotals = orgTotalsByPeriod(facilityTotals, totalPeriods);

  const currentIdx = totalPeriods - 1;
  const previousIdx = totalPeriods - 2;

  return { series, config, periodUnit, windowStartIndex, totalPeriods, windowPeriods,
    detectedAt, filters, byFacility, facilityTotals, classificationOrgTotals, orgTotals, currentIdx, previousIdx };
}
type WindowContext = ReturnType<typeof createWindowContext>;
type CompositionItem = { label: string; currentCount: number; previousCount: number };
type CellCollection = {
  cellWork: CellWork[];
  coverageFindings: AnalyticalFinding[];
  currentSnapshots: PatternSnapshot[];
  crossFacilityChangesCurrent: FacilityClassificationChange[];
  compositionInputsByFacility: Map<string, CompositionItem[]>;
  multiIssueSignals: FacilityClassificationSignal[];
};

function classificationIdFilter(classKey: string): Record<string, string> {
  return classKey === UNCLASSIFIED_KEY ? {} : { classificationId: classKey };
}

function prepareCellWork(ctx: WindowContext, collection: CellCollection, facility: string, classKey: string,
  agg: ClassificationAggregate, facilityTotalSeries: number[]): CellWork | null {
  const { totalPeriods, windowStartIndex, config, periodUnit, currentIdx, previousIdx,
    filters, detectedAt, classificationOrgTotals, orgTotals } = ctx;
  const { label } = agg;
  const classificationId = classKey === UNCLASSIFIED_KEY ? null : classKey;
  const counts = countsFor(agg, totalPeriods);
  const trendCurrent = classifyTrend(counts.slice(windowStartIndex), config, periodUnit);
  const unobservedPeriods = facilityTotalSeries.slice(windowStartIndex).filter((total) => total === 0).length;
  const declineUnobserved = trendCurrent.pattern === "SUSTAINED_IMPROVEMENT"
    && facilityTotalSeries.slice(-trendCurrent.streakPeriods).includes(0);
  // Complaint records establish activity, not complete reporting. An
  // entirely silent facility-period cannot prove a zero complaint count.
  // Block positive performance conclusions, but never erase observed risks.
  if (facilityTotalSeries[currentIdx] === 0 || declineUnobserved) {
    collection.currentSnapshots.push({
      key: cellKey(facility, classKey), facility, classificationId,
      classificationLabel: label, pattern: "INSUFFICIENT_DATA", priorityBand: "LOW",
    });
    if (trendCurrent.pattern === "SUSTAINED_IMPROVEMENT" || (counts[previousIdx] ?? 0) >= config.minComplaintsForSignal) {
      collection.coverageFindings.push(buildFinding({
        id: `pattern_coverage:${facility}:${classKey}:${filters.from ?? ""}`,
        type: "DATA_QUALITY", entityType: "CLASSIFICATION",
        entityId: classificationId,
        entityName: `${facility} — ${label}`,
        currentValue: counts[currentIdx], previousValue: counts[previousIdx] ?? null,
        difference: null, changeRate: null, severity: "MEDIUM", priorityScore: 0, confidence: "LOW",
        detectionSource: "QUANTITATIVE",
        explanation: `لا يمكن تأكيد تحسن ${label} في ${facility}: توجد فترات دون أي سجلات شكاوى للموقع ضمن نطاق التحليل، ولم يُثبت اكتمال التوريد.`,
        supportingMetrics: { unobservedPeriods, coverageUnverified: true },
        evidenceComplaintIds: [], evidenceSpans: [],
        limitations: ["غياب السجلات لا يثبت غياب الشكاوى أو انقطاع التوريد."],
        drilldownFilters: { facility, ...classificationIdFilter(classKey), ...filters },
        firstDetectedAt: detectedAt, lastDetectedAt: detectedAt, detectorVersion: DETECTOR_VERSION,
      }));
    }
    return null;
  }
  if (trendCurrent.pattern === "INSUFFICIENT_DATA") return null;

  const facilityTotalCurrent = facilityTotalSeries[currentIdx];
  const currentCount = counts[currentIdx];

  const concentration = analyzeClassificationConcentration(
    {
      facility,
      classificationLabel: label,
      facilityClassificationCount: currentCount,
      facilityTotal: facilityTotalCurrent,
      orgWideClassificationCountExcludingFacility:
        (classificationOrgTotals.get(classKey)?.[currentIdx] ?? 0) - currentCount,
      orgWideTotalExcludingFacility: (orgTotals[currentIdx] ?? 0) - facilityTotalCurrent,
    },
    config
  );

  const { repeatComplaints, distinctComplainants } = cellComplainantStats(agg);
  const currentWindowTotal = counts.slice(windowStartIndex).reduce((sum, v) => sum + v, 0);
  const repeatRatePercent = currentWindowTotal > 0 ? (repeatComplaints / currentWindowTotal) * 100 : 0;

  return {
    facility,
    classKey,
    label,
    counts,
    trendCurrent,
    concentration,
    cell: agg.periods.get(currentIdx),
    currentCount,
    facilityTotalCurrent,
    repeatRatePercent,
    distinctComplainants,
    unobservedPeriods,
  };
}

function collectWindowCells(ctx: WindowContext): CellCollection {
  const collection: CellCollection = {
    cellWork: [], coverageFindings: [], currentSnapshots: [], crossFacilityChangesCurrent: [],
    compositionInputsByFacility: new Map(), multiIssueSignals: [],
  };
  const { byFacility, facilityTotals, totalPeriods, previousIdx } = ctx;
  for (const [facility, classMap] of byFacility) {
    const facilityTotalSeries = facilityTotals.get(facility) ?? new Array<number>(totalPeriods).fill(0);
    const compositionList: CompositionItem[] = [];
    for (const [classKey, agg] of classMap) {
      const work = prepareCellWork(ctx, collection, facility, classKey, agg, facilityTotalSeries);
      if (!work) continue;
      const { label, currentCount, trendCurrent, concentration } = work;
      const previousCount = work.counts[previousIdx] ?? 0;
      collection.cellWork.push(work);
      if (facilityTotalSeries[previousIdx] > 0) {
        collection.crossFacilityChangesCurrent.push({ facility, classificationId: classKey, classificationLabel: label, currentCount, previousCount });
      }
      compositionList.push({ label, currentCount, previousCount });
      collection.multiIssueSignals.push({
        facility, classificationLabel: label, isNegativeTrend: isNegativeTrend(trendCurrent.pattern),
        streakPeriods: trendCurrent.streakPeriods, sharePercent: concentration?.facilitySharePercent ?? 0,
      });
    }
    collection.compositionInputsByFacility.set(facility, compositionList);
  }
  return collection;
}

function collectCompositionShifts(ctx: WindowContext, compositionInputsByFacility: CellCollection["compositionInputsByFacility"]) {
  const { facilityTotals, currentIdx, previousIdx, config } = ctx;
  const compositionShifts: CompositionShiftResult[] = [];
  for (const [facility, classifications] of compositionInputsByFacility) {
    const facilityTotalSeries = facilityTotals.get(facility) ?? [];
    const input: CompositionShiftInput = {
      facility,
      facilityTotalCurrent: facilityTotalSeries[currentIdx] ?? 0,
      facilityTotalPrevious: facilityTotalSeries[previousIdx] ?? 0,
      classifications,
    };
    const shift = detectCompositionShift(input, config);
    if (shift) compositionShifts.push(shift);
  }

  return compositionShifts;
}

function buildClassificationFinding(ctx: WindowContext, work: CellWork,
  spread: ReturnType<typeof detectCrossFacilitySpread>[number] | undefined,
  multiIssue: ReturnType<typeof detectMultiIssueFacilities>[number] | undefined,
  currentSnapshots: PatternSnapshot[]): AnalyticalFinding | null {
  const { config, windowPeriods, previousIdx, filters, detectedAt } = ctx;
  const { facility, classKey, label, counts, trendCurrent, concentration, cell, currentCount, repeatRatePercent, distinctComplainants, unobservedPeriods } = work;
  const key = cellKey(facility, classKey);
  const classificationId = classKey === UNCLASSIFIED_KEY ? null : classKey;

  const chronic = evaluateChronicIssue(
    { trend: trendCurrent, repeatRatePercent, distinctComplainants, concentrationDeltaPercent: concentration?.deltaPercent ?? 0 },
    config
  );

  const priority = computePriorityScore(
    {
      currentValue: currentCount,
      changeRatePercent: trendCurrent.overallChangePercent,
      hasSufficientVolume: currentCount >= config.minComplaintsForSignal,
      streakPeriods: trendCurrent.streakPeriods,
      windowPeriods,
      repeatRatePercent,
      distinctComplainants,
      concentrationDeltaPercent: concentration?.deltaPercent ?? 0,
      affectedClassificationsCount: multiIssue?.affectedClassificationCount ?? 0,
      isRelapse: trendCurrent.pattern === "RELAPSE_AFTER_IMPROVEMENT",
      crossFacilityAffectedCount: spread?.affectedFacilityCount ?? 0,
    },
    config
  );

  const priorityBand = isNegativeTrend(trendCurrent.pattern) ? priority.band : "LOW";
  currentSnapshots.push({
    key, facility, classificationId,
    classificationLabel: label, pattern: trendCurrent.pattern, priorityBand,
  });

  const evidenceComplaintIds = cell?.complaintIds ?? [];
  const drilldownFilters: Record<string, string> = {
    facility,
    ...classificationIdFilter(classKey),
    ...filters,
  };
  const previousCount = counts[previousIdx] ?? 0;
  const coverageLimitations = unobservedPeriods > 0 ? ["بعض الفترات لا تتضمن سجلات للموقع؛ اكتمال التوريد غير مؤكد."] : [];

  const chronicConfidence = currentCount >= config.minComplaintsForSignal * 2 && unobservedPeriods === 0 ? "HIGH" : "MEDIUM";
  const signalConfidence = currentCount >= config.minComplaintsForSignal ? "MEDIUM" : "LOW";
  const trendLimitations = currentCount < config.minComplaintsForSignal
    ? [...coverageLimitations, "الحجم الحالي أقل من الحد الأدنى المعتمد للإشارة؛ يعرض للمتابعة فقط."]
    : coverageLimitations;
  if (chronic.isChronic) {
    return buildFinding({
      id: `chronic_issue:${facility}:${classKey}:${filters.from ?? ""}`,
      type: "CHRONIC_ISSUE",
      entityType: "CLASSIFICATION",
      entityId: classificationId,
      entityName: `${facility} — ${label}`,
      currentValue: currentCount,
      previousValue: previousCount,
      difference: currentCount - previousCount,
      changeRate: trendCurrent.overallChangePercent,
      severity: bandToSeverity(priority.band),
      priorityScore: priority.score,
      confidence: chronicConfidence,
      detectionSource: "QUANTITATIVE",
      explanation: `${chronic.explanation} (${facility} — ${label}، ${trendCurrent.durationLabel}، ${currentCount} شكوى في الفترة الحالية).`,
      supportingMetrics: {
        currentCount,
        pattern: trendCurrent.pattern,
        streakPeriods: trendCurrent.streakPeriods,
        repeatRatePercent: Math.round(repeatRatePercent * 10) / 10,
        distinctComplainants,
        facilitySharePercent: concentration?.facilitySharePercent ?? null,
        orgAverageSharePercent: concentration?.orgAverageSharePercent ?? null,
        periodCounts: JSON.stringify(counts),
        chronicReasons: JSON.stringify(chronic.reasons),
        priorityReasons: JSON.stringify(priority.reasons),
      },
      evidenceComplaintIds,
      evidenceSpans: [],
      limitations: coverageLimitations,
      drilldownFilters,
      firstDetectedAt: detectedAt,
      lastDetectedAt: detectedAt,
      detectorVersion: DETECTOR_VERSION,
    });
  }
  if (isNegativeTrend(trendCurrent.pattern)) {
    return buildFinding({
      id: `trend_pattern:${facility}:${classKey}:${filters.from ?? ""}`,
      type: "TREND_PATTERN",
      entityType: "CLASSIFICATION",
      entityId: classificationId,
      entityName: `${facility} — ${label}`,
      currentValue: currentCount,
      previousValue: previousCount,
      difference: currentCount - previousCount,
      changeRate: trendCurrent.overallChangePercent,
      severity: bandToSeverity(priority.band),
      priorityScore: priority.score,
      confidence: signalConfidence,
      detectionSource: "QUANTITATIVE",
      explanation: `${trendPatternArabicLabel(trendCurrent.pattern)} في ${label} بـ${facility}: ${trendCurrent.durationLabel}.`,
      supportingMetrics: {
        currentCount,
        pattern: trendCurrent.pattern,
        streakPeriods: trendCurrent.streakPeriods,
        periodCounts: JSON.stringify(counts),
        priorityReasons: JSON.stringify(priority.reasons),
      },
      evidenceComplaintIds,
      evidenceSpans: [],
      limitations: trendLimitations,
      drilldownFilters,
      firstDetectedAt: detectedAt,
      lastDetectedAt: detectedAt,
      detectorVersion: DETECTOR_VERSION,
    });
  }
  if (trendCurrent.pattern === "SUSTAINED_IMPROVEMENT") {
    // The verified decline only covers the trailing `streakPeriods`
    // elements of the current window — counts[0] is one period BEFORE that
    // window even starts and isn't part of what was actually classified as
    // declining. Using it as "the start" could understate (or, in the
    // edge case where it happens to equal currentCount, zero out) a real
    // improvement. The genuine peak-before-decline is the first element of
    // the verified streak.
    const improvementStartValue = counts[counts.length - trendCurrent.streakPeriods] ?? counts[0] ?? 0;
    return buildFinding({
      id: `sustained_improvement:${facility}:${classKey}:${filters.from ?? ""}`,
      type: "SUSTAINED_IMPROVEMENT",
      entityType: "CLASSIFICATION",
      entityId: classificationId,
      entityName: `${facility} — ${label}`,
      currentValue: currentCount,
      previousValue: improvementStartValue,
      difference: currentCount - improvementStartValue,
      changeRate: evaluateComparison(currentCount, improvementStartValue, true).changeRate,
      severity: "LOW",
      priorityScore: 0,
      confidence: signalConfidence,
      detectionSource: "QUANTITATIVE",
      explanation: `تحسن مستدام في ${label} بـ${facility}: من ${improvementStartValue} إلى ${currentCount} (${trendCurrent.durationLabel}).`,
      supportingMetrics: {
        startValue: improvementStartValue,
        currentValue: currentCount,
        overallWindowChangePercent: trendCurrent.overallChangePercent,
        pattern: trendCurrent.pattern,
        streakPeriods: trendCurrent.streakPeriods,
        periodCounts: JSON.stringify(counts),
      },
      evidenceComplaintIds,
      evidenceSpans: [],
      limitations: coverageLimitations,
      drilldownFilters,
      firstDetectedAt: detectedAt,
      lastDetectedAt: detectedAt,
      detectorVersion: DETECTOR_VERSION,
    });
  }
  return null;
}


function appendWingFindings(ctx: WindowContext, cellWork: CellWork[], findings: AnalyticalFinding[]) {
  const { config, filters, detectedAt } = ctx;
  // ---- Wing concentration ----
  for (const work of cellWork) {
    if (!work.cell) continue;
    const wingResult = analyzeWingConcentration(
      {
        facility: work.facility,
        classificationLabel: work.label,
        wingCounts: [...work.cell.byWing.entries()].map(([wingCode, count]) => ({ wingCode, count })),
        totalWithWingData: work.cell.withWingData,
        totalComplaints: work.cell.total,
      },
      config
    );
    if (!wingResult?.isConcentrated) continue;
    findings.push(
      buildFinding({
        id: `wing_concentration:${work.facility}:${work.classKey}:${filters.from ?? ""}`,
        type: "WING_CONCENTRATION",
        entityType: "CLASSIFICATION",
        entityId: work.classKey === UNCLASSIFIED_KEY ? null : work.classKey,
        entityName: `${work.facility} — ${work.label}`,
        currentValue: work.cell.total,
        previousValue: null,
        difference: null,
        changeRate: null,
        severity: "MEDIUM",
        priorityScore: clampScore(wingResult.combinedSharePercent - 40),
        confidence: "MEDIUM",
        detectionSource: "QUANTITATIVE",
        explanation: `تتركز ${Math.round(wingResult.combinedSharePercent)}% من شكاوى ${work.label} في ${work.facility} داخل ${wingResult.topWings.length === 1 ? "جناح واحد" : "جناحين"} (${wingResult.topWings.map((w) => w.wingCode).join("، ")}).`,
        supportingMetrics: {
          combinedSharePercent: wingResult.combinedSharePercent,
          dataCompletenessRate: wingResult.dataCompletenessRate,
        },
        evidenceComplaintIds: work.cell.complaintIds,
        evidenceSpans: [],
        limitations: [],
        drilldownFilters: {
          facility: work.facility,
          ...(work.classKey !== UNCLASSIFIED_KEY ? { classificationId: work.classKey } : {}),
          ...filters,
        },
        firstDetectedAt: detectedAt,
        lastDetectedAt: detectedAt,
        detectorVersion: DETECTOR_VERSION,
      })
    );
  }

}

function appendRepeatFindings(ctx: WindowContext, findings: AnalyticalFinding[]) {
  const { series, config, windowStartIndex, facilityTotals } = ctx;
  const complainantRecords: ComplainantRecord[] = series.records
    .filter((r) => !isTechnicalDuplicate(r))
    .map((r) => {
      const { key, label } = classificationKeyOf(r);
      return {
        complaintId: r.complaintId,
        complainantIdentifier: r.complainantIdentifier,
        facility: r.facility,
        classificationId: key === UNCLASSIFIED_KEY ? null : key,
        classificationName: key === UNCLASSIFIED_KEY ? null : label,
        subject: r.subject,
        periodIndex: r.periodIndex,
        isPotentialDuplicate: r.isPotentialDuplicate,
        duplicateOfId: r.duplicateOfId,
      };
    });

  const windowFacilityTotals = new Map<string, number>();
  for (const [facility, totals] of facilityTotals) {
    windowFacilityTotals.set(facility, totals.slice(windowStartIndex).reduce((sum, v) => sum + v, 0));
  }

  const repeatSummaries = detectRepeatComplainants(complainantRecords.filter((record) => record.periodIndex >= windowStartIndex), windowFacilityTotals, config);
  const massComplaints = detectMassComplaints(complainantRecords, config);

  appendRepeatSummaries(ctx, repeatSummaries, findings);
  appendMassComplaintFindings(ctx, massComplaints, findings);
}

function appendRepeatSummaries(ctx: WindowContext, repeatSummaries: ReturnType<typeof detectRepeatComplainants>, findings: AnalyticalFinding[]) {
  const { series, config, windowStartIndex, filters, detectedAt } = ctx;
  for (const summary of repeatSummaries) {
    const topTopic = summary.topTopics[0];
    findings.push(
      buildFinding({
        id: `repeat_complainant:${summary.facility}:${filters.from ?? ""}`,
        type: "REPEAT_COMPLAINANT",
        entityType: "FACILITY",
        entityId: null,
        entityName: summary.facility,
        currentValue: summary.totalRepeatedComplaints,
        previousValue: null,
        difference: null,
        changeRate: null,
        severity: summary.repeatSharePercent >= 20 ? "HIGH" : "MEDIUM",
        priorityScore: clampScore(summary.repeatSharePercent * 2),
        confidence: summary.totalRepeatedComplaints >= config.minComplaintsForSignal ? "HIGH" : "MEDIUM",
        detectionSource: "QUANTITATIVE",
        explanation: `رُصد تكرار الشكوى لدى ${summary.repeatComplainantCount} من أصحاب الشكاوى في ${summary.facility}، بإجمالي ${summary.totalRepeatedComplaints} شكوى متكررة عبر حتى ${summary.maxPeriodsSpanned} فترات${summary.topTopics[0] ? `، أبرزها: ${summary.topTopics[0].label}` : ""}.`,
        supportingMetrics: {
          repeatComplainantCount: summary.repeatComplainantCount,
          totalRepeatedComplaints: summary.totalRepeatedComplaints,
          topRepeatTopicLabel: topTopic?.label ?? null,
          topRepeatTopicIsClassified: topTopic?.topicKey.startsWith("c:") ?? false,
          topRepeatTopicComplaintCount: topTopic?.count ?? null,
          topRepeatTopicComplainantCount: topTopic?.distinctComplainants ?? null,
          repeatSharePercent: summary.repeatSharePercent,
          maxComplaintsBySinglePerson: summary.maxComplaintsBySinglePerson,
          maxPeriodsSpanned: summary.maxPeriodsSpanned,
          // Anonymized — no raw complainant identifiers, per spec §1/§7's privacy rule.
          repeatEntries: JSON.stringify(
            summary.topEntries.map((e) => ({
              anonymizedComplainant: e.anonymizedComplainant,
              topicLabel: e.topicLabel,
              complaintCount: e.complaintCount,
              periodsSpanned: e.periodsSpanned,
            }))
          ),
        },
        evidenceComplaintIds: summary.topEntries.flatMap((e) => e.complaintIds).slice(0, MAX_EVIDENCE_IDS),
        evidenceSpans: [],
        limitations: ["الشكاوى المكررة تقنياً الناتجة عن الاستيراد مستبعدة من هذا التحليل."],
        drilldownFilters: { facility: summary.facility, ...filters, from: series.periods[windowStartIndex].from.toISOString().slice(0, 10) },
        firstDetectedAt: detectedAt,
        lastDetectedAt: detectedAt,
        detectorVersion: DETECTOR_VERSION,
      })
    );
  }

}

function appendMassComplaintFindings(ctx: WindowContext, massComplaints: ReturnType<typeof detectMassComplaints>, findings: AnalyticalFinding[]) {
  const { config, currentIdx, filters, detectedAt } = ctx;
  for (const mass of massComplaints) {
    if (mass.periodIndex !== currentIdx) continue;
    findings.push(
      buildFinding({
        id: `mass_complaint:${mass.facility}:${mass.topicKey}:${filters.from ?? ""}`,
        type: "MASS_COMPLAINT",
        entityType: "FACILITY",
        entityId: null,
        entityName: `${mass.facility} — ${mass.topicLabel}`,
        currentValue: mass.totalComplaints,
        previousValue: mass.previousPeriodDistinctComplainants,
        difference: null,
        changeRate: null,
        severity: mass.distinctComplainants >= config.massComplaintMinDistinctComplainants * 2 ? "HIGH" : "MEDIUM",
        priorityScore: clampScore(mass.distinctComplainants * 5),
        confidence: "HIGH",
        detectionSource: "QUANTITATIVE",
        explanation: `تقدّم ${mass.distinctComplainants} من أصحاب الشكاوى المختلفين بشكوى حول "${mass.topicLabel}" في ${mass.facility} خلال الفترة الحالية (إجمالي ${mass.totalComplaints} شكوى).`,
        supportingMetrics: {
          topicLabel: mass.topicLabel,
          topicKey: mass.topicKey,
          topicIsClassified: mass.topicKey.startsWith("c:"),
          distinctComplainants: mass.distinctComplainants,
          totalComplaints: mass.totalComplaints,
          previousPeriodDistinctComplainants: mass.previousPeriodDistinctComplainants,
        },
        evidenceComplaintIds: [],
        evidenceSpans: [],
        limitations: [],
        drilldownFilters: { facility: mass.facility, ...filters },
        firstDetectedAt: detectedAt,
        lastDetectedAt: detectedAt,
        detectorVersion: DETECTOR_VERSION,
      })
    );
  }

}

function appendSpreadFindings(ctx: WindowContext, crossFacilitySpread: ReturnType<typeof detectCrossFacilitySpread>, findings: AnalyticalFinding[]) {
  const { config, filters, detectedAt } = ctx;
  // ---- Cross-facility spread ----
  for (const spread of crossFacilitySpread) {
    findings.push(
      buildFinding({
        id: `cross_facility_spread:${spread.classificationId ?? spread.classificationLabel}:${filters.from ?? ""}`,
        type: "CROSS_FACILITY_SPREAD",
        entityType: "CLASSIFICATION",
        entityId: spread.classificationId === UNCLASSIFIED_KEY ? null : spread.classificationId ?? null,
        entityName: spread.classificationLabel,
        currentValue: spread.totalComplaints,
        previousValue: spread.totalComplaints - spread.changeFromPrevious,
        difference: spread.changeFromPrevious,
        changeRate: spread.changeRatePercent,
        severity: spread.affectedFacilityCount >= config.crossFacilityMinAffectedFacilities * 2 ? "HIGH" : "MEDIUM",
        priorityScore: clampScore(spread.affectedFacilityCount * 15),
        confidence: "HIGH",
        detectionSource: "QUANTITATIVE",
        explanation: `ارتفعت شكاوى "${spread.classificationLabel}" في ${spread.affectedFacilityCount} مواقع في آن واحد، بإجمالي ${spread.totalComplaints} شكوى؛ أبرز المواقع المساهمة: ${spread.topContributingFacilities.map((f) => f.facility).join("، ")}.`,
        supportingMetrics: {
          affectedFacilityCount: spread.affectedFacilityCount,
          totalComplaints: spread.totalComplaints,
          changeFromPrevious: spread.changeFromPrevious,
          topContributingFacilities: JSON.stringify(spread.topContributingFacilities.map((f) => f.facility)),
          affectedFacilities: JSON.stringify(spread.affectedFacilities),
        },
        evidenceComplaintIds: [],
        evidenceSpans: [],
        limitations: [],
        drilldownFilters: { ...filters, ...(spread.classificationId && spread.classificationId !== UNCLASSIFIED_KEY ? { classificationId: spread.classificationId } : {}) },
        firstDetectedAt: detectedAt,
        lastDetectedAt: detectedAt,
        detectorVersion: DETECTOR_VERSION,
      })
    );
  }

}

function appendCompositionFindings(ctx: WindowContext, compositionShifts: CompositionShiftResult[], findings: AnalyticalFinding[]) {
  const { filters, detectedAt } = ctx;
  // ---- Composition shift ----
  for (const shift of compositionShifts) {
    findings.push(
      buildFinding({
        id: `composition_shift:${shift.facility}:${filters.from ?? ""}`,
        type: "COMPOSITION_SHIFT",
        entityType: "FACILITY",
        entityId: null,
        entityName: shift.facility,
        currentValue: shift.risingChange,
        previousValue: null,
        difference: shift.risingChange,
        changeRate: null,
        severity: shift.becameTopClassification ? "HIGH" : "MEDIUM",
        priorityScore: clampScore(Math.abs(shift.risingChange) * 3),
        confidence: "MEDIUM",
        detectionSource: "QUANTITATIVE",
        explanation: `في ${shift.facility}، ارتفعت شكاوى "${shift.risingClassification}" بينما انخفضت شكاوى "${shift.fallingClassification}" رغم استقرار إجمالي الشكاوى${shift.becameTopClassification ? "، وأصبح التصنيف الأول في الموقع" : ""}.`,
        supportingMetrics: {
          risingClassification: shift.risingClassification,
          risingChange: shift.risingChange,
          fallingClassification: shift.fallingClassification,
          fallingChange: shift.fallingChange,
          becameTopClassification: shift.becameTopClassification,
        },
        evidenceComplaintIds: [],
        evidenceSpans: [],
        limitations: [],
        drilldownFilters: { facility: shift.facility, ...filters },
        firstDetectedAt: detectedAt,
        lastDetectedAt: detectedAt,
        detectorVersion: DETECTOR_VERSION,
      })
    );
  }

}

function appendMultiIssueFindings(ctx: WindowContext, multiIssueFacilities: ReturnType<typeof detectMultiIssueFacilities>, findings: AnalyticalFinding[]) {
  const { config, filters, detectedAt } = ctx;
  // ---- Multi-issue facility ----
  for (const multi of multiIssueFacilities) {
    findings.push(
      buildFinding({
        id: `multi_issue_facility:${multi.facility}:${filters.from ?? ""}`,
        type: "MULTI_ISSUE_FACILITY",
        entityType: "FACILITY",
        entityId: null,
        entityName: multi.facility,
        currentValue: multi.affectedClassificationCount,
        previousValue: null,
        difference: null,
        changeRate: null,
        severity: multi.affectedClassificationCount >= config.minAffectedClassificationsForMultiIssue * 2 ? "HIGH" : "MEDIUM",
        priorityScore: clampScore(multi.affectedClassificationCount * 20),
        confidence: "HIGH",
        detectionSource: "QUANTITATIVE",
        explanation: `يواجه ${multi.facility} ${multi.affectedClassificationCount} تصنيفات مرتفعة في آن واحد: ${multi.classifications.map((c) => c.label).join("، ")}.`,
        supportingMetrics: {
          affectedClassificationCount: multi.affectedClassificationCount,
          affectedClassifications: JSON.stringify(multi.classifications.map((c) => c.label)),
        },
        evidenceComplaintIds: [],
        evidenceSpans: [],
        limitations: [],
        drilldownFilters: { facility: multi.facility, ...filters },
        firstDetectedAt: detectedAt,
        lastDetectedAt: detectedAt,
        detectorVersion: DETECTOR_VERSION,
      })
    );
  }

}

function computeWindowFindings(
  series: PatternSeries,
  config: PatternAnalysisConfig,
  periodUnit: PeriodUnit,
  windowStartIndex: number
): PatternFindingsComputation {
  if (series.periods.length - windowStartIndex < config.minPeriodsForContinuity) {
    return { findings: [], allFindings: [], operationalPracticeFindings: [], snapshots: [], spreading: [] };
  }
  const ctx = createWindowContext(series, config, periodUnit, windowStartIndex);
  const collection = collectWindowCells(ctx);
  const { cellWork, currentSnapshots, coverageFindings } = collection;
  const crossFacilitySpread = detectCrossFacilitySpread(collection.crossFacilityChangesCurrent, config);
  const spreadByClassification = new Map(crossFacilitySpread.map((item) => [item.classificationId ?? item.classificationLabel, item]));
  const compositionShifts = collectCompositionShifts(ctx, collection.compositionInputsByFacility);
  const multiIssueFacilities = detectMultiIssueFacilities(collection.multiIssueSignals, config);
  const multiIssueByFacility = new Map(multiIssueFacilities.map((item) => [item.facility, item]));
  const operationalPracticeFindings = cellWork.flatMap((work) => {
    const finding = buildClassificationFinding(ctx, work, spreadByClassification.get(work.classKey),
      multiIssueByFacility.get(work.facility), currentSnapshots);
    return finding ? [finding] : [];
  }).toSorted(compareFindingsForDisplay);
  const findings = [...operationalPracticeFindings, ...coverageFindings];
  appendWingFindings(ctx, cellWork, findings);
  appendRepeatFindings(ctx, findings);
  appendSpreadFindings(ctx, crossFacilitySpread, findings);
  appendCompositionFindings(ctx, compositionShifts, findings);
  appendMultiIssueFindings(ctx, multiIssueFacilities, findings);
  const allFindings = findings.toSorted(compareFindingsForDisplay);
  return {
    findings: capPatternFindings(allFindings),
    allFindings,
    operationalPracticeFindings,
    snapshots: currentSnapshots,
    spreading: crossFacilitySpread.map((spread) => ({
      classificationId: spread.classificationId === UNCLASSIFIED_KEY ? null : spread.classificationId ?? null,
      classificationLabel: spread.classificationLabel,
      facilities: spread.affectedFacilities,
    })),
  };
}

export function computePatternFindingsWithOperationalPracticeSource(
  series: PatternSeries,
  config: PatternAnalysisConfig = PATTERN_ANALYSIS_CONFIG,
  periodUnit: PeriodUnit = "فترة"
): PatternFindingsComputation {
  return computeWindowFindings(series, config, periodUnit, 1);
}

/**
 * Per-facility total complaints in the CURRENT period, using the exact same
 * aggregation (`buildAggregation` + `facilityTotalsByPeriod`) that
 * `computePatternFindings` already runs internally to build every
 * facility-scoped and classification-scoped finding. Exposed as its own
 * entry point (spec §1) so report/UI consumers never fall back to a
 * separately-computed snapshot number that can legitimately disagree with
 * the scope that actually produced a finding (different facility-name
 * normalization, eligibility, or duplicate handling) — the exact
 * "شكاوى الفترة = 0 مع أولوية مرتفعة" contradiction the spec calls out.
 */
export function computeFacilityCurrentPeriodTotals(
  series: PatternSeries,
  config: PatternAnalysisConfig = PATTERN_ANALYSIS_CONFIG
): Record<string, number> {
  const totalPeriods = series.periods.length;
  if (totalPeriods < config.minPeriodsForContinuity + 1) return {};
  const byFacility = buildAggregation(series.records);
  const facilityTotals = facilityTotalsByPeriod(byFacility, totalPeriods);
  const currentIdx = totalPeriods - 1;
  const result: Record<string, number> = {};
  for (const [facility, totals] of facilityTotals) {
    result[facility] = totals[currentIdx] ?? 0;
  }
  return result;
}

/** Both snapshots use the same detectors and scoring, over equal-duration windows. */
export function computePeriodChangeDigest(
  series: PatternSeries,
  config: PatternAnalysisConfig = PATTERN_ANALYSIS_CONFIG,
  periodUnit: PeriodUnit = "فترة",
  current = computeWindowFindings(series, config, periodUnit, 1)
): PeriodChangeDigest {
  const previousSeries: PatternSeries = {
    periods: series.periods.slice(0, -1),
    records: series.records.filter((record) => record.periodIndex < series.periods.length - 1),
  };
  const previous = computeWindowFindings(previousSeries, config, periodUnit, 0);
  return buildPeriodChangeDigest(current.snapshots, previous.snapshots, current.spreading, previous.spreading);
}

import type { AnalyticalFinding } from "@/lib/analytics/analytical-finding";
import type { PeriodChangeDigest } from "@/lib/analytics/period-change-digest";
import { PATTERN_ANALYSIS_CONFIG, type PatternAnalysisConfig } from "@/lib/analytics/pattern-analysis-config";
import {
  filterFindingsByScope,
  filterPeriodChangeDigestByScope,
  isEmptyScope,
  type PatternAnalysisScope as DisplayScope,
} from "@/lib/analytics/finding-scope-filter";
import { loadFacilityOperationalRegistry } from "@/server/facilities/facility-operational-scope-service";
import { loadPatternSeries, patternRecordFilterParams, type PatternRecordFilters } from "./pattern-period-series-service";
import {
  capPatternFindings,
  computeFacilityCurrentPeriodTotals,
  computePatternFindingsWithOperationalPracticeSource,
  computePeriodChangeDigest,
  describePatternSeriesPeriods,
} from "./pattern-findings-service";

export type PatternAnalysisScope = DisplayScope & { recordFilters?: PatternRecordFilters };

export type PatternAnalysisReportData = {
  findings: AnalyticalFinding[];
  periodChangeDigest: PeriodChangeDigest;
  periods: { from: string; to: string }[];
  /** Per-facility current-period total, same aggregation that produced `findings` (spec §1). */
  facilityCurrentPeriodTotals: Record<string, number>;
  /**
   * Uncapped CLASSIFICATION-scoped CHRONIC_ISSUE/TREND_PATTERN/
   * SUSTAINED_IMPROVEMENT findings, scoped exactly like `findings` (same
   * facility/region/filters) — used ONLY by the operational-practices
   * topic selector, never rendered or exposed as its own API field. A real
   * classification ranked just outside `findings`'s MAX_FINDINGS_PER_TYPE
   * cap must still be visible here.
   */
  operationalPracticeFindings?: AnalyticalFinding[];
  /** Server-side complete scoped results. Never serialize this field as a report/API display list. */
  allFindings?: AnalyticalFinding[];
};

async function buildFacilityRegionLookup(): Promise<Map<string, string>> {
  const registry = await loadFacilityOperationalRegistry();
  const lookup = new Map<string, string>();
  for (const facility of registry.facilities) {
    if (facility.region) lookup.set(facility.name, facility.region);
  }
  return lookup;
}

/**
 * THE single entry point for the multi-period pattern-analysis engine used
 * by every consumer — the Analytics API, the brief/full report PDFs, and the
 * XLSX export (spec §11: one source of truth per period+filters). The
 * underlying computation always runs at full organization scope (§12's
 * "comparison baseline" — concentration and cross-facility spread need the
 * whole org to mean anything). Organizational/display scope is applied after
 * scoring, while recordFilters constrain the common source cohort.
 */
export async function loadPatternAnalysisForFilters(
  currentFrom: Date,
  currentToExclusive: Date,
  scope: PatternAnalysisScope = {},
  config: PatternAnalysisConfig = PATTERN_ANALYSIS_CONFIG
): Promise<PatternAnalysisReportData> {
  const series = await loadPatternSeries(currentFrom, currentToExclusive, config.analysisWindowPeriods + 1, { recordFilters: scope.recordFilters });
  const computation = computePatternFindingsWithOperationalPracticeSource(series, config);
  const digest = computePeriodChangeDigest(series, config, "فترة", computation);
  const periods = describePatternSeriesPeriods(series);
  const totalsSeries = scope.classificationId
    ? { ...series, records: series.records.filter((record) => record.classificationId === scope.classificationId) }
    : series;
  const facilityCurrentPeriodTotals = computeFacilityCurrentPeriodTotals(totalsSeries, config);

  const facilityRegionLookup = scope.region ? await buildFacilityRegionLookup() : new Map<string, string>();
  for (const record of series.records) {
    if (record.region && !facilityRegionLookup.has(record.facility)) facilityRegionLookup.set(record.facility, record.region);
  }
  const recordFilters = patternRecordFilterParams(scope.recordFilters);
  const attachScope = (finding: AnalyticalFinding): AnalyticalFinding => ({
    ...finding,
    drilldownFilters: { ...recordFilters, ...(scope.region ? { region: scope.region } : {}), ...finding.drilldownFilters },
  });
  const allFindings = filterFindingsByScope(computation.allFindings, scope, facilityRegionLookup).map(attachScope);
  return {
    findings: capPatternFindings(allFindings),
    allFindings,
    periodChangeDigest: isEmptyScope(scope) ? digest : filterPeriodChangeDigestByScope(digest, scope, facilityRegionLookup),
    periods,
    facilityCurrentPeriodTotals,
    operationalPracticeFindings: filterFindingsByScope(computation.operationalPracticeFindings, scope, facilityRegionLookup).map(attachScope),
  };
}

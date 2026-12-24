import type { AnalyticalFinding } from "./analytical-finding";
import type { PatternSnapshot, PeriodChangeDigest } from "./period-change-digest";

/**
 * Report/page-level scope for the pattern-analysis engine's OUTPUT — never
 * the computation itself. Concentration and cross-facility spread need the
 * full organization as their comparison baseline even when a report is
 * scoped to one facility (spec §12: "analysis scope" vs "comparison
 * baseline" must never be conflated). Scoping here only decides which
 * already-computed findings are worth showing for this report/page.
 */
export type PatternAnalysisScope = {
  facility?: string | null;
  region?: string | null;
  classificationId?: string | null;
};

export function isEmptyScope(scope: PatternAnalysisScope): boolean {
  return !scope.facility && !scope.region && !scope.classificationId;
}

function stringField(record: Record<string, string | number | boolean | null>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}

function facilityMatchesScope(
  facility: string | null,
  scope: PatternAnalysisScope,
  facilityRegionLookup: ReadonlyMap<string, string>
): boolean {
  if (scope.facility && facility !== scope.facility) return false;
  if (scope.region) {
    if (!facility) return false;
    return facilityRegionLookup.get(facility) === scope.region;
  }
  return true;
}

/**
 * A CROSS_FACILITY_SPREAD finding has no single `facility` in its
 * drilldownFilters by design (it spans several) — it carries a
 * `topContributingFacilities` list (JSON-encoded) in supportingMetrics
 * instead. It matches a facility/region scope when that facility is among
 * the ones actually listed.
 */
function crossFacilitySpreadMatchesScope(
  finding: AnalyticalFinding,
  scope: PatternAnalysisScope,
  facilityRegionLookup: ReadonlyMap<string, string>
): boolean {
  if (!scope.facility && !scope.region) return true;
  const raw = finding.supportingMetrics.affectedFacilities ?? finding.supportingMetrics.topContributingFacilities;
  if (typeof raw !== "string") return false; // no verified scope match
  let facilities: string[];
  try {
    facilities = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!Array.isArray(facilities)) return false;
  return facilities.some((facility) => facilityMatchesScope(facility, scope, facilityRegionLookup));
}

export function filterFindingsByScope(
  findings: readonly AnalyticalFinding[],
  scope: PatternAnalysisScope,
  facilityRegionLookup: ReadonlyMap<string, string> = new Map()
): AnalyticalFinding[] {
  if (isEmptyScope(scope)) return [...findings];

  return findings.filter((finding) => {
    if (scope.classificationId) {
      const classificationId = stringField(finding.drilldownFilters, "classificationId");
      // Findings with no classification dimension at all (e.g. REPEAT_COMPLAINANT
      // rolls up a whole facility) are excluded once a classification scope is set —
      // they can't be verified against it.
      if (classificationId !== scope.classificationId) return false;
    }

    if (finding.type === "CROSS_FACILITY_SPREAD") {
      return crossFacilitySpreadMatchesScope(finding, scope, facilityRegionLookup);
    }

    const facility = stringField(finding.drilldownFilters, "facility");
    return facilityMatchesScope(facility, scope, facilityRegionLookup);
  });
}

/** Match stable classification IDs, not mutable display labels. */
export function filterByFacilityField<T extends { facility: string; classificationId?: string | null }>(
  items: readonly T[],
  scope: PatternAnalysisScope,
  facilityRegionLookup: ReadonlyMap<string, string> = new Map()
): T[] {
  return items.filter((item) =>
    (!scope.classificationId || item.classificationId === scope.classificationId)
    && facilityMatchesScope(item.facility, scope, facilityRegionLookup)
  );
}

export function filterDigestSnapshotsByScope(
  snapshots: readonly PatternSnapshot[],
  scope: PatternAnalysisScope,
  facilityRegionLookup: ReadonlyMap<string, string> = new Map()
): PatternSnapshot[] {
  return filterByFacilityField(snapshots, scope, facilityRegionLookup);
}

export function filterPeriodChangeDigestByScope(
  digest: PeriodChangeDigest,
  scope: PatternAnalysisScope,
  facilityRegionLookup: ReadonlyMap<string, string> = new Map()
): PeriodChangeDigest {
  if (isEmptyScope(scope)) return digest;
  // Legacy fixtures/serialized digests did not carry spread identities. Do not
  // attribute an unverifiable classification to a selected classification.
  const spread = digest.newlySpreadingDetails?.filter((item) =>
    (!scope.classificationId || item.classificationId === scope.classificationId)
    && item.facilities.some((facility) => facilityMatchesScope(facility, scope, facilityRegionLookup))
  );
  const fallbackSpread = scope.classificationId ? [] : digest.newlySpreadingClassifications;
  return {
    newProblems: filterDigestSnapshotsByScope(digest.newProblems, scope, facilityRegionLookup),
    continuingProblems: filterDigestSnapshotsByScope(digest.continuingProblems, scope, facilityRegionLookup),
    worsenedProblems: filterByFacilityField(digest.worsenedProblems, scope, facilityRegionLookup),
    relapsedProblems: filterDigestSnapshotsByScope(digest.relapsedProblems, scope, facilityRegionLookup),
    improvedFacilities: filterDigestSnapshotsByScope(digest.improvedFacilities, scope, facilityRegionLookup),
    sustainedImprovements: digest.sustainedImprovements && filterDigestSnapshotsByScope(digest.sustainedImprovements, scope, facilityRegionLookup),
    exitedPriorityList: filterDigestSnapshotsByScope(digest.exitedPriorityList, scope, facilityRegionLookup),
    newlySpreadingClassifications: spread
      ? spread.map((item) => item.classificationLabel)
      : fallbackSpread,
    newlySpreadingDetails: spread,
  };
}

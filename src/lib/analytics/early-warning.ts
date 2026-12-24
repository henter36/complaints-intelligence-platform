/** Descriptive short-window warnings, calibrated separately from chronic/trend findings. */
export const EARLY_WARNING_CONFIG = {
  baselinePeriods: 5,
  windowDays: [7, 14, 30],
  minCurrentCount: 5,
  minAbsoluteRise: 4,
  minRelativeRise: 0.5,
  madMultiplier: 3,
  emergingMaxPriorCount: 1,
  acceleratingMinLatestRise: 2,
  minShareChangePoints: 15,
  minShareCurrentTotal: 10,
  minShareBaselineTotal: 30,
  minPercentBaseline: 5,
  minSpreadSites: 3,
  maxPdfAlerts: 1000,
} as const;

export type WarningWindowDays = typeof EARLY_WARNING_CONFIG.windowDays[number];
export type WarningSignal = "EMERGING" | "SURGE" | "ACCELERATING" | "COMPOSITION_SHIFT";
export const WARNING_LABELS: Record<WarningSignal, string> = {
  EMERGING: "موضوع ناشئ",
  SURGE: "ارتفاع غير معتاد",
  ACCELERATING: "تصاعد حديث عبر فترتين",
  COMPOSITION_SHIFT: "تغير في تركيبة الشكاوى",
};
export type WarningPeriod = { from: string; to: string };
export type WarningSite = { id: string; name: string; region: string };
export type WarningScope = { end: string; days: WarningWindowDays; region: string; facilityId: string };
export type SiteClassification = {
  classificationId: string; classification: string; category: string; monitorable: boolean; counts: number[];
};
export type SiteSeries = WarningSite & { available: boolean; totals: number[]; classifications: SiteClassification[] };
export type WarningCoverage = WarningSite & {
  status: "OBSERVED" | "NO_ACTIVITY" | "SITE_UNAVAILABLE";
  /** Indices into snapshot.periods; absence is not evidence of zero complaints. */
  unobserved: number[];
  totals: number[];
};
export type EarlyWarning = WarningSite & {
  classificationId: string; classification: string; category: string; monitorable: boolean;
  signals: WarningSignal[]; counts: number[]; baselineMedian: number; current: number; previous: number;
  absoluteRise: number; changePercent: number | null; currentShare: number;
  baselineShare: number; shareChangePoints: number; surgeThreshold: number; recentThreshold: number;
};
export type SpreadSignal = {
  classificationId: string; classification: string; category: string;
  sites: { id: string; name: string; region: string; current: number }[]; currentTotal: number;
};
export type EarlyWarningSnapshot = {
  scope: WarningScope; periods: WarningPeriod[]; options: WarningSite[]; asOf: string;
  assessedSites: number; totalSites: number; affectedSites: number;
  coverage: WarningCoverage[]; alerts: EarlyWarning[]; spread: SpreadSignal[];
};

const DAY_MS = 86_400_000;
const day = (date: Date) => date.toISOString().slice(0, 10);
export function lastCompletedUtcDate(now = new Date()): string {
  return day(new Date(Date.parse(day(now)) - DAY_MS));
}

/** All six inclusive UTC windows end on a completed day, newest last. */
export function warningPeriods(end: string, days: WarningWindowDays): WarningPeriod[] {
  const finalExclusive = Date.parse(end) + DAY_MS;
  return Array.from({ length: EARLY_WARNING_CONFIG.baselinePeriods + 1 }, (_, i) => {
    const to = finalExclusive - (EARLY_WARNING_CONFIG.baselinePeriods - i) * days * DAY_MS;
    return { from: day(new Date(to - days * DAY_MS)), to: day(new Date(to - DAY_MS)) };
  });
}
const sum = (values: readonly number[]) => values.reduce((total, count) => total + count, 0);
const rounded = (n: number) => Math.round(n * 10) / 10;
function median(values: readonly number[]): number {
  const ordered = values.toSorted((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle]! : (ordered[middle - 1]! + ordered[middle]!) / 2;
}
function threshold(values: number[]): number {
  const center = median(values);
  const mad = median(values.map(value => Math.abs(value - center)));
  return Math.ceil(Math.max(
    EARLY_WARNING_CONFIG.minCurrentCount, center + EARLY_WARNING_CONFIG.minAbsoluteRise,
    center * (1 + EARLY_WARNING_CONFIG.minRelativeRise), center + EARLY_WARNING_CONFIG.madMultiplier * mad,
  ));
}

function volumeSignal(prior: number[], current: number, previous: number, surgeThreshold: number, recentThreshold: number): WarningSignal | null {
  const c = EARLY_WARNING_CONFIG;
  if (prior.every(value => value <= c.emergingMaxPriorCount) && current >= c.minCurrentCount) return "EMERGING";
  if (previous >= recentThreshold && current >= recentThreshold && current - previous >= c.acceleratingMinLatestRise) return "ACCELERATING";
  if (current >= surgeThreshold && (previous < surgeThreshold || current - previous >= c.minAbsoluteRise)) return "SURGE";
  return null;
}

function compositionMetrics(counts: number[], totals: number[]) {
  const baselineTotal = sum(totals.slice(0, -1));
  const currentTotal = totals.at(-1)!;
  const baselineShare = sum(counts.slice(0, -1)) / baselineTotal * 100;
  const currentShare = counts.at(-1)! / currentTotal * 100;
  return { baselineTotal, currentTotal, baselineShare, currentShare, shareChangePoints: currentShare - baselineShare };
}
function compositionSignal(metrics: ReturnType<typeof compositionMetrics>, current: number, center: number): boolean {
  const c = EARLY_WARNING_CONFIG;
  return metrics.baselineTotal >= c.minShareBaselineTotal && metrics.currentTotal >= c.minShareCurrentTotal &&
    current - center >= c.minAbsoluteRise && metrics.shareChangePoints >= c.minShareChangePoints;
}

function evaluateCell(site: SiteSeries, classification: SiteClassification): EarlyWarning | null {
  const { counts } = classification;
  const current = counts.at(-1)!;
  if (current < EARLY_WARNING_CONFIG.minCurrentCount) return null;
  const prior = counts.slice(0, -1);
  const previous = prior.at(-1)!;
  const center = median(prior);
  const surgeThreshold = threshold(prior);
  const recentThreshold = threshold(prior.slice(0, -1));
  const volume = volumeSignal(prior, current, previous, surgeThreshold, recentThreshold);
  const shares = compositionMetrics(counts, site.totals);
  const signals: WarningSignal[] = volume ? [volume] : [];
  if (compositionSignal(shares, current, center)) signals.push("COMPOSITION_SHIFT");
  if (!signals.length) return null;
  return {
    id: site.id, name: site.name, region: site.region,
    classificationId: classification.classificationId, classification: classification.classification,
    category: classification.category, monitorable: classification.monitorable,
    signals, counts, current, previous, baselineMedian: center, absoluteRise: current - center,
    changePercent: center >= EARLY_WARNING_CONFIG.minPercentBaseline ? rounded((current - center) / center * 100) : null,
    currentShare: rounded(shares.currentShare), baselineShare: rounded(shares.baselineShare),
    shareChangePoints: rounded(shares.shareChangePoints), surgeThreshold, recentThreshold,
  };
}

function assessCoverage(site: SiteSeries): WarningCoverage {
  const unobserved = site.totals.flatMap((total, i) => total === 0 ? [i] : []);
  let status: WarningCoverage["status"] = "OBSERVED";
  if (!site.available) status = "SITE_UNAVAILABLE";
  else if (unobserved.length) status = "NO_ACTIVITY";
  return { id: site.id, name: site.name, region: site.region, status, unobserved, totals: site.totals };
}

function buildSpread(alerts: EarlyWarning[]): SpreadSignal[] {
  const byClassification = new Map<string, EarlyWarning[]>();
  for (const alert of alerts) {
    // A share-only change is not evidence that absolute volume is spreading.
    if (!alert.signals.some(signal => signal !== "COMPOSITION_SHIFT")) continue;
    const group = byClassification.get(alert.classificationId);
    if (group) group.push(alert);
    else byClassification.set(alert.classificationId, [alert]);
  }
  return [...byClassification.entries()].flatMap(([classificationId, group]) => {
    if (group.length < EARLY_WARNING_CONFIG.minSpreadSites) return [];
    const first = group[0]!;
    return [{
      classificationId, classification: first.classification, category: first.category,
      sites: group.map(({ id, name, region, current }) => ({ id, name, region, current })),
      currentTotal: sum(group.map(alert => alert.current)),
    }];
  }).sort((a, b) => b.sites.length - a.sites.length || b.currentTotal - a.currentTotal || a.classificationId.localeCompare(b.classificationId));
}

export function assessEarlyWarnings(sites: SiteSeries[]) {
  const coverage = sites.map(assessCoverage);
  const alerts = sites.flatMap((site, i) => coverage[i]?.status === "OBSERVED"
    ? site.classifications.flatMap(classification => {
      const alert = evaluateCell(site, classification);
      return alert ? [alert] : [];
    }) : []).sort((a, b) => b.absoluteRise - a.absoluteRise || b.current - a.current ||
      a.name.localeCompare(b.name, "ar") || a.classificationId.localeCompare(b.classificationId) || a.id.localeCompare(b.id));
  return {
    totalSites: sites.length, assessedSites: coverage.filter(site => site.status === "OBSERVED").length,
    affectedSites: new Set(alerts.map(alert => alert.id)).size,
    coverage, alerts, spread: buildSpread(alerts),
  };
}

export function warningDrillthrough(alert: Pick<EarlyWarning, "name" | "classificationId">, period: WarningPeriod): Record<string, string> {
  return { facility: alert.name, classificationId: alert.classificationId, from: period.from, to: period.to, excludeTechnicalDuplicates: "true" };
}

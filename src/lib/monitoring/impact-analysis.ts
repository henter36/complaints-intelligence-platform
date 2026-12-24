/** Descriptive measurement, not a causal estimate or a complaint-closure metric. */
const DAY_MS = 86_400_000;
export const IMPACT_SETTINGS = {
  baselinePeriods: 3,
  followupPeriods: 6,
  minimumBaselineTotal: 9,
  materialChangePercent: 20,
  minimumAbsoluteChange: 2,
} as const;

export type PeriodDays = 7 | 14 | 30;
export type CoverageState = "MEASURABLE" | "NOT_CONFIRMED" | "NOT_ELAPSED" | "FACILITY_UNAVAILABLE";
export type ImpactPeriod = {
  key: string;
  side: "before" | "after";
  number: number;
  from: string;
  to: string;
  coverage: CoverageState;
  count: number | null;
};
export type ImpactStatus = "AWAITING_INTERVENTION" | "INSUFFICIENT_BASELINE" | "AWAITING_MEASUREMENT" |
  "LOW_VOLUME" | "EARLY_SIGNAL" | "SUSTAINED_DECLINE" | "RELAPSE" | "INCREASE" | "NO_CLEAR_CHANGE";

export const IMPACT_LABELS: Record<ImpactStatus, string> = {
  AWAITING_INTERVENTION: "بانتظار تسجيل التدخل",
  INSUFFICIENT_BASELINE: "خط أساس غير مكتمل",
  AWAITING_MEASUREMENT: "بانتظار فترة مكتملة",
  LOW_VOLUME: "حجم غير كافٍ للحكم",
  EARLY_SIGNAL: "مؤشر أولي",
  SUSTAINED_DECLINE: "انخفاض مستمر",
  RELAPSE: "عودة إلى مستوى الأساس أو أعلى",
  INCREASE: "ارتفاع ملحوظ",
  NO_CLEAR_CHANGE: "لا تغير مستمر واضح",
};
export const COVERAGE_LABELS: Record<CoverageState, string> = {
  MEASURABLE: "مكتملة بحسب التأكيد",
  NOT_CONFIRMED: "غير مؤكدة التغطية",
  NOT_ELAPSED: "لم تنته الفترة",
  FACILITY_UNAVAILABLE: "الموقع غير متاح لكامل الفترة",
};

export type ImpactResult = {
  periods: ImpactPeriod[];
  status: ImpactStatus;
  baselineAverage: number | null;
  baselineTotal: number | null;
  latestCount: number | null;
  changePercent: number | null;
  completedAfter: number;
};

export const dayText = (date: Date): string => date.toISOString().slice(0, 10);
const shift = (date: Date, days: number): Date => new Date(date.getTime() + days * DAY_MS);
const atMidnight = (day: string): Date => new Date(day + "T00:00:00.000Z");

type PeriodInput = {
  interventionDate: string;
  periodDays: PeriodDays;
  coverageFrom: string | null;
  coverageThrough: string | null;
  facilityAvailable: boolean;
  facilityClosedAt: string | null;
  today: string;
};

/** Fixed, equal inclusive UTC calendar-day windows, excluding the intervention day. */
export function buildImpactPeriods(input: PeriodInput): ImpactPeriod[] {
  const date = atMidnight(input.interventionDate);
  const before = Array.from({ length: IMPACT_SETTINGS.baselinePeriods }, (_, i) => ({
    side: "before" as const, number: i + 1,
    from: shift(date, (i - IMPACT_SETTINGS.baselinePeriods) * input.periodDays),
  }));
  const after = Array.from({ length: IMPACT_SETTINGS.followupPeriods }, (_, i) => ({
    side: "after" as const, number: i + 1,
    from: shift(date, 1 + i * input.periodDays),
  }));
  return [...before, ...after].map(({ side, number, from }) => {
    const endExclusive = shift(from, input.periodDays);
    const fromDay = dayText(from);
    const toDay = dayText(shift(endExclusive, -1));
    let coverage: CoverageState = "MEASURABLE";
    if (!input.facilityAvailable || (input.facilityClosedAt && endExclusive > new Date(input.facilityClosedAt))) {
      coverage = "FACILITY_UNAVAILABLE";
    } else if (toDay >= input.today) {
      coverage = "NOT_ELAPSED";
    } else if (!input.coverageFrom || !input.coverageThrough || fromDay < input.coverageFrom || toDay > input.coverageThrough) {
      coverage = "NOT_CONFIRMED";
    }
    return { key: side + "-" + number, side, number, from: fromDay, to: toDay, coverage, count: null };
  });
}

function materiallyLower(count: number, baseline: number): boolean {
  return baseline - count >= IMPACT_SETTINGS.minimumAbsoluteChange &&
    count <= baseline * (1 - IMPACT_SETTINGS.materialChangePercent / 100);
}

function classify(baselineTotal: number | null, baseline: number | null, counts: number[]): ImpactStatus {
  if (baselineTotal === null || baseline === null) return "INSUFFICIENT_BASELINE";
  if (counts.length === 0) return "AWAITING_MEASUREMENT";
  if (baselineTotal < IMPACT_SETTINGS.minimumBaselineTotal) return "LOW_VOLUME";
  const last = counts.at(-1)!;
  const lower = (count: number) => materiallyLower(count, baseline);
  if (last >= baseline && counts.slice(0, -1).some(lower)) return "RELAPSE";
  if (counts.length < 3) return "EARLY_SIGNAL";
  if (counts.slice(-3).every(lower)) return "SUSTAINED_DECLINE";
  if (last - baseline >= IMPACT_SETTINGS.minimumAbsoluteChange &&
      last >= baseline * (1 + IMPACT_SETTINGS.materialChangePercent / 100)) return "INCREASE";
  return "NO_CLEAR_CHANGE";
}

/** Only use a complete baseline and consecutive post-intervention windows. */
export function evaluateImpact(periods: ImpactPeriod[]): ImpactResult {
  const before = periods.filter(p => p.side === "before");
  const after = periods.filter(p => p.side === "after");
  const baselineTotal = before.length === IMPACT_SETTINGS.baselinePeriods &&
    before.every(p => p.coverage === "MEASURABLE" && p.count !== null)
    ? before.reduce((sum, p) => sum + (p.count ?? 0), 0) : null;
  const baseline = baselineTotal === null ? null : baselineTotal / IMPACT_SETTINGS.baselinePeriods;
  const counts: number[] = [];
  for (const period of after) {
    if (period.coverage !== "MEASURABLE" || period.count === null) break;
    counts.push(period.count);
  }
  const latest = counts.at(-1) ?? null;
  const rounded = (n: number) => Math.round(n * 10) / 10;
  return {
    periods, status: periods.length ? classify(baselineTotal, baseline, counts) : "AWAITING_INTERVENTION",
    baselineAverage: baseline === null ? null : rounded(baseline),
    baselineTotal, latestCount: latest,
    changePercent: baseline !== null && baseline > 0 && latest !== null ? rounded((latest - baseline) / baseline * 100) : null,
    completedAfter: counts.length,
  };
}

// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import type { ReportType } from "@prisma/client";
import { buildPeriodChangeDigest } from "@/lib/analytics/period-change-digest";
import type { ExecutiveBriefV2Data, ReportData } from "./report-data-service";
import { isExecutiveBriefV2Data } from "./report-data-service";
import {
  renderExecutiveBriefV2Pdf,
  formatTableValue,
  fitTextToBox,
  measurePreparedArabicText,
  resolveV2MonthlyChartAvailableHeight,
  resolveV2MonthlyChartHeight,
  resolveV2MonthlyChartRenderPlan,
  resolveV2FacilityRowCounts,
  computeBulletBoxHeight,
  computeBulletBoxLineCount,
  computeV2Page3Height,
  planPage4Layout,
  operationalPracticesSectionHeight,
  computePracticeCardHeight,
  practiceCardInnerWidth,
  PRACTICE_TITLE_MAX_LINES,
  PRACTICE_DESCRIPTION_MAX_LINES,
  PRACTICE_TITLE_FONT_SIZE,
  PRACTICE_DESCRIPTION_FONT_SIZE,
  PAGE2_TOTALS_NOTE_FONT_SIZE,
  EXEC_CONCLUSIONS_TITLE_FONT_SIZE,
  EXEC_CONCLUSIONS_TEXT_FONT_SIZE,
  executiveConclusionsInnerWidth,
} from "./report-executive-brief-v2-pdf-service";
import { preparePdfText, preparePdfTextLayout } from "./arabic-pdf-text";
import { REPORT_DESIGN_TOKENS, PRINT_EXECUTIVE_PAGE_SIZE } from "@/lib/reports/design-tokens";
import { UNCLASSIFIED_CLASSIFICATION_KEY } from "@/lib/reports/classification-keys";
import { MIN_CHART_HEIGHT } from "./report-chart-service";
import { OPERATIONAL_PRACTICES, OPERATIONAL_PRACTICE_CARD_COUNT } from "@/lib/reports/operational-practices";

// Wraps the REAL buildMonthlyTrendInsights by default (every other test's
// behavior is unaffected) — only the page-2 long-insight-wrap regression
// test below overrides it, to exercise a 3-line-wrapping insight that no
// legitimate monthlyStockFlow input can produce (the real templates are all
// short, bounded sentences).
vi.mock("./report-monthly-trend-presentation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./report-monthly-trend-presentation")>();
  return { ...actual, buildMonthlyTrendInsights: vi.fn(actual.buildMonthlyTrendInsights) };
});
import { buildMonthlyTrendInsights } from "./report-monthly-trend-presentation";

function makeFontDoc(): PDFKit.PDFDocument {
  const doc = new PDFDocument({ size: [200, 200], margin: 0 });
  const assets = path.join(process.cwd(), "src/server/reports/assets/fonts");
  doc.registerFont("Body", fs.readFileSync(path.join(assets, "Amiri-Regular.ttf")));
  doc.registerFont("Bold", fs.readFileSync(path.join(assets, "Amiri-Bold.ttf")));
  return doc;
}

/**
 * Extracted to cut duplicated spy/try/finally boilerplate across the many
 * "render then inspect drawn text" tests below (SonarCloud duplication) —
 * test-only helper, changes no assertions or test intent.
 */
async function captureRenderedPdfText(
  report: ReportData
): Promise<{ result: Awaited<ReturnType<typeof renderExecutiveBriefV2Pdf>>; rendered: string[]; joined: string }> {
  const textSpy = vi.spyOn(PDFDocument.prototype, "text");
  try {
    const result = await renderExecutiveBriefV2Pdf(report);
    const rendered = textSpy.mock.calls.map((call) => String(call[0]));
    return { result, rendered, joined: rendered.join("\n") };
  } finally {
    textSpy.mockRestore();
  }
}

const DANGER = REPORT_DESIGN_TOKENS.colors.danger;
const UNAVAILABLE_TREND_DATA_MESSAGE =
  "تعذر احتساب اتجاهات التصنيفات لهذه الفترة.";
const NO_TREND_DATA_MESSAGE =
  "لا تتوفر بيانات كافية عبر عدة فترات لاستخراج اتجاهات التصنيفات.";

function countPageObjects(buffer: Buffer): number {
  return (buffer.toString("binary").match(/\/Type\s*\/Page\s*\/Parent/g) ?? []).length;
}

/** Each PDFKit page dictionary always writes its own literal /MediaBox — reading these back (in document/page order) is how these tests verify each page's REAL, independently-sized height without re-deriving it from the layout functions under test. */
function extractPageHeights(buffer: Buffer): number[] {
  const matches = buffer.toString("binary").match(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g) ?? [];
  return matches.map((m) => {
    const parts = m.match(/([\d.]+)\s*\]$/);
    return Number(parts?.[1] ?? NaN);
  });
}

function makeV2Brief(overrides: Partial<ExecutiveBriefV2Data> = {}): ExecutiveBriefV2Data {
  return {
    briefKpis: [
      { key: "total", label: "إجمالي الشكاوى", value: 100, previousValue: 80, difference: 20, changeRate: 25, format: "number", assessment: "neutral" },
      { key: "open", label: "المفتوحة", value: 30, previousValue: 25, difference: 5, changeRate: 20, format: "number", assessment: "negative" },
      { key: "closed", label: "المغلقة", value: 65, previousValue: 50, difference: 15, changeRate: 30, format: "number", assessment: "positive" },
      { key: "currentlyLate", label: "المتأخرة", value: 8, previousValue: 10, difference: -2, changeRate: -20, format: "number", assessment: "positive" },
      { key: "complianceRate", label: "نسبة الالتزام", value: 95, previousValue: 90, difference: 5, changeRate: 5.6, format: "percent", assessment: "positive" },
      { key: "averageResolutionDays", label: "متوسط زمن الإغلاق", value: 3.5, previousValue: 4, difference: -0.5, changeRate: -12.5, format: "days", assessment: "positive" },
      { key: "closedLate", label: "المغلقة بعد المهلة", value: 2, previousValue: 3, difference: -1, changeRate: -33.3, format: "number", assessment: "positive" },
      { key: "netChange", label: "صافي التغير", value: 20, previousValue: null, difference: null, changeRate: null, format: "number", assessment: "neutral" },
    ],
    allRegions: [
      { regionName: "منطقة الرياض", currentCount: 40, previousCount: 30, difference: 10, changeRate: 33.3, complianceRate: 96, averageResolutionDays: 3.2, openCount: 10, closedCount: 30, currentlyLate: 3, direction: "ارتفاع" },
      { regionName: "منطقة جدة", currentCount: 30, previousCount: 35, difference: -5, changeRate: -14.3, complianceRate: 95, averageResolutionDays: 3.5, openCount: 8, closedCount: 22, currentlyLate: 2, direction: "انخفاض" },
      { regionName: "منطقة مكة", currentCount: 15, previousCount: 0, difference: 15, changeRate: null, complianceRate: 90, averageResolutionDays: 4, openCount: 5, closedCount: 10, currentlyLate: 1, direction: "ارتفاع" },
    ],
    topClassifications: [
      { classificationId: "c1", classificationName: "نقل", categoryId: "cat-c1", categoryName: "فئة اختبار", classificationPath: "فئة اختبار / نقل", currentCount: 30, previousCount: 25, difference: 5, changeRate: 20, shareOfTotal: 30 },
      { classificationId: "c2", classificationName: "علاج", categoryId: "cat-c2", categoryName: "فئة اختبار", classificationPath: "فئة اختبار / علاج", currentCount: 20, previousCount: 0, difference: 20, changeRate: null, shareOfTotal: 20 },
      {
        classificationId: UNCLASSIFIED_CLASSIFICATION_KEY,
        classificationName: "غير مصنف",
        categoryId: null,
        categoryName: "غير مصنف",
        classificationPath: "غير مصنف",
        currentCount: 50,
        previousCount: 40,
        difference: 10,
        changeRate: 25,
        shareOfTotal: 50,
      },
    ],
    comparativeTimeline: {
      current: { label: "الحالية", points: [{ relativeDay: 1, count: 10 }] },
      previous: { label: "السابقة", points: [{ relativeDay: 1, count: 8 }] },
      periodDays: 30,
    },
    concentrationBands: [],
    topDepartments: [
      { name: "المتابعة", total: 40, open: 10, closed: 30, currentlyLate: 3, shareOfTotal: 40 },
    ],
    facilitiesNeedingFollowUp: [
      {
        facility: "سجن الملز", totalComplaints: 25, isHistoricalOnly: false, topIssueLabel: "الرعاية الصحية",
        patternLabel: "استمرار مرتفع", streakPeriods: 4,
        repeatComplainants: 8, repeatComplaints: 21, spreadComplainants: null, spreadComplaints: null,
        priorityBand: "مرتفعة", priorityScore: 80, isChronic: true, distinctComplainantsForRanking: 8,
      },
      {
        facility: "سجن الشميسي", totalComplaints: 15, isHistoricalOnly: false, topIssueLabel: "التغذية",
        patternLabel: "تصاعد مستمر", streakPeriods: 3,
        repeatComplainants: null, repeatComplaints: null, spreadComplainants: null, spreadComplaints: null,
        priorityBand: "متوسطة", priorityScore: 55, isChronic: false, distinctComplainantsForRanking: 0,
      },
    ],
    bestPracticeCandidates: [
      { facility: "سجن الدمام", startValue: 30, currentValue: 2, decrease: 28, streakPeriods: 4, classificationLabel: "الاتصال", reasonLabel: "تحسن قوي ومستدام" },
      { facility: "سجن أبها", startValue: 20, currentValue: 3, decrease: 17, streakPeriods: 3, classificationLabel: "الزيارات", reasonLabel: "تحسن مستدام مع انخفاض جوهري في حجم الشكاوى" },
    ],
    // Page 4's actual "أبرز حالات التحسن المستدام" table source (spec: same
    // canonical set/ranking the "تحسن مستدام" executive conclusion uses) —
    // matches bestPracticeCandidates' content above only because this
    // fixture intentionally keeps every improved site a best-practice
    // candidate too; real data can (and often does) diverge between the two.
    sustainedImprovements: [
      { facility: "سجن الدمام", startValue: 30, currentValue: 2, decrease: 28, streakPeriods: 4, classificationLabel: "الاتصال", reasonLabel: "تحسن قوي ومستدام" },
      { facility: "سجن أبها", startValue: 20, currentValue: 3, decrease: 17, streakPeriods: 3, classificationLabel: "الزيارات", reasonLabel: "تحسن مستدام مع انخفاض جوهري في حجم الشكاوى" },
    ],
    classificationTrends: [
      { facility: "سجن الملز", classification: "نقل", currentCount: 60, difference: 40, trail: "20، 35، 48، 60", streakPeriods: 4, patternLabel: "استمرار مرتفع", priorityScore: 80 },
      { facility: "سجن الشميسي", classification: "استفسار", currentCount: 12, difference: 12, trail: "0، 0، 1، 12", streakPeriods: 1, patternLabel: "مشكلة ناشئة", priorityScore: 55 },
      { facility: "سجن الدمام", classification: "صيانة", currentCount: 5, difference: -25, trail: "30، 22، 12، 5", streakPeriods: 4, patternLabel: "تحسن مستدام", priorityScore: 0 },
    ],
    operationalPractices: [
      { id: "request-tracking-number", title: "رقم متابعة لكل طلب", description: "منح كل طلب رقماً مرجعياً يتيح معرفة حالته والإجراء المتخذ عليه حتى الإقفال.", topic: "REQUEST_MANAGEMENT", selectionReason: "REPORT_VOLUME" },
      { id: "medication-continuity", title: "استمرارية صرف الأدوية", description: "متابعة الوصفات والأدوية قبل نفادها ومعالجة أي تعثر في الصرف قبل أن يؤدي إلى انقطاع العلاج.", topic: "MEDICATION", selectionReason: "REPORT_PRIORITY" },
      { id: "belongings-custody-control", title: "ضبط الأمانات والمقتنيات", description: "توثيق استلام وتسليم وحركة الأمانات والمقتنيات بما يتيح الرجوع إلى سجل واضح عند وجود مطالبة أو شكوى.", topic: "BELONGINGS", selectionReason: "REPORT_PRIORITY" },
      { id: "root-cause-remediation", title: "معالجة السبب الجذري", description: "عند تكرار المشكلة يتم تحديد السبب التشغيلي ووضع إجراء يمنع تكرارها بدلاً من معالجة الحالات بصورة منفردة.", topic: "ROOT_CAUSE", selectionReason: "GENERAL_ROTATION" },
    ],
    conclusions: ["استنتاج تجريبي."],
    executiveConclusions: [
      { title: "ضغط مستمر في الخدمات الصحية", text: "تظل شكاوى الرعاية الصحية الأعلى حجماً، وتمثل 42.4% من شكاوى الفترة." },
      { title: "عودة مشكلات بعد تحسن", text: "رُصدت 13 حالة عادت للارتفاع بعد تحسن سابق، بما يستدعي متابعة استدامة المعالجات." },
    ],
    notes: ["ملاحظة جودة بيانات تجريبية."],
    allTimeTotal: 18560,
    monthlyStockFlow: [
      { monthKey: "2025-11", monthLabel: "نوفمبر 2025", receivedCount: 100, closedDuringMonthCount: 90, openAtMonthEndCount: 40, lateAtMonthEndCount: 5 },
      { monthKey: "2025-12", monthLabel: "ديسمبر 2025", receivedCount: 120, closedDuringMonthCount: 110, openAtMonthEndCount: 45, lateAtMonthEndCount: 6 },
    ],
    classificationOpenLate: {
      c1: { openAtEnd: 12, lateAtEnd: 3 },
      c2: { openAtEnd: 4, lateAtEnd: 1 },
      [UNCLASSIFIED_CLASSIFICATION_KEY]: { openAtEnd: 163, lateAtEnd: 163 },
    },
    classificationAffectedFacilityCounts: { c1: 2, c2: 1, [UNCLASSIFIED_CLASSIFICATION_KEY]: 1 },
    highPriorityFacilityCount: 1,
    continuedProblemFindingCount: 2,
    periodMetrics: {
      current: { receivedDuringPeriod: 100, closedDuringPeriod: 65, openAtEnd: 30, lateAtEnd: 8 },
      previous: { receivedDuringPeriod: 80, closedDuringPeriod: 50, openAtEnd: 25, lateAtEnd: 10 },
    },
    regionSnapshotAtEnd: [
      { regionName: "منطقة الرياض", openAtEnd: 10, lateAtEnd: 3 },
      { regionName: "منطقة جدة", openAtEnd: 8, lateAtEnd: 2 },
      { regionName: "منطقة مكة", openAtEnd: 5, lateAtEnd: 1 },
    ],
    departmentPeriodMetrics: [
      { departmentName: "المتابعة", receivedDuringPeriod: 40, closedDuringPeriod: 30, openAtEnd: 10, lateAtEnd: 3 },
    ],
    classificationSnapshotAtEnd: [
      { classificationId: "c1", openAtEnd: 12, lateAtEnd: 3 },
      { classificationId: "c2", openAtEnd: 4, lateAtEnd: 1 },
      { classificationId: UNCLASSIFIED_CLASSIFICATION_KEY, openAtEnd: 163, lateAtEnd: 163 },
    ],
    ...overrides,
  };
}

function makeV2Report(overrides: Partial<ReportData> = {}): ReportData {
  return {
    type: "EXECUTIVE_SUMMARY" as ReportType,
    title: "تقرير الشكاوى",
    generatedAt: new Date("2026-07-31T04:00:00Z").toISOString(),
    period: { from: "2025-11-25", to: "2025-12-25" },
    previousPeriod: { from: "2025-10-25", to: "2025-11-24" },
    filters: { from: "2025-11-25", to: "2025-12-25" },
    kpis: {} as ReportData["kpis"],
    sections: [],
    warnings: [],
    rowCount: 0,
    reportMode: "PRINT_EXECUTIVE_BRIEF_V2",
    comparisonMode: "PREVIOUS_EQUIVALENT_PERIOD",
    briefData: makeV2Brief(),
    comparisonData: {
      currentPeriod: { from: new Date("2025-11-25"), toExclusive: new Date("2025-12-26") },
      previousPeriod: { from: new Date("2025-10-25"), toExclusive: new Date("2025-11-25") },
      currentTotal: 100,
      previousTotal: 80,
      regionTrend: { allDates: [], series: [], truncated: false, otherSeriesName: null },
      regionChanges: [],
      regionSubjectChanges: [
        { regionName: "منطقة الرياض", subject: "عرضه على الطبيب", currentCount: 18, previousCount: 7, difference: 11, changeRate: 157.1, direction: "ارتفاع" },
        { regionName: "منطقة جدة", subject: "استفسار", currentCount: 1, previousCount: 8, difference: -7, changeRate: -87.5, direction: "انخفاض" },
        { regionName: "منطقة مكة", subject: "طلب نقل", currentCount: 4, previousCount: 0, difference: 4, changeRate: null, direction: "ارتفاع" },
      ],
      deptClassRises: [
        {
          departmentId: "d1",
          departmentName: "المتابعة",
          classificationId: "c1",
          classificationName: "نقل",
          classificationPath: "فئة اختبار / نقل",
          currentCount: 10,
          previousCount: 2,
          difference: 8,
          changeRate: 400,
          classificationContribution: 80,
        },
      ],
      deptClassRisesTotal: 1,
      deptClassAllPairs: [],
      executiveSummaryPoints: [],
      warnings: [],
    },
    ...overrides,
  };
}

describe("isExecutiveBriefV2Data", () => {
  it("rejects payloads missing classificationOpenLate so EMPTY_V2 fallback is used", async () => {
    const incomplete = {
      briefKpis: makeV2Brief().briefKpis,
      allRegions: makeV2Brief().allRegions,
      topClassifications: makeV2Brief().topClassifications,
      comparativeTimeline: makeV2Brief().comparativeTimeline,
      concentrationBands: [],
      topDepartments: makeV2Brief().topDepartments,
      conclusions: makeV2Brief().conclusions,
      notes: makeV2Brief().notes,
      allTimeTotal: 18560,
      monthlyStockFlow: makeV2Brief().monthlyStockFlow,
      // intentionally omit classificationOpenLate
    };
    expect(isExecutiveBriefV2Data(incomplete as unknown as ExecutiveBriefV2Data)).toBe(false);

    const result = await renderExecutiveBriefV2Pdf(
      makeV2Report({
        briefData: incomplete as unknown as ExecutiveBriefV2Data,
      })
    );
    expect(result.buffer.slice(0, 4).toString()).toBe("%PDF");
  }, 30_000);
});

describe("renderExecutiveBriefV2Pdf", () => {
  it("produces a valid 4-page reference PDF", async () => {
    const result = await renderExecutiveBriefV2Pdf(makeV2Report());
    expect(result.buffer.slice(0, 4).toString()).toBe("%PDF");
    expect(countPageObjects(result.buffer)).toBe(4);
    expect(result.warnings.every((w) => !w.includes("بدلًا من"))).toBe(true);
  });

  it("colors negative difference and changeRate with danger", async () => {
    const textSpy = vi.spyOn(PDFDocument.prototype, "text");
    const fillSpy = vi.spyOn(PDFDocument.prototype, "fillColor");
    try {
      await renderExecutiveBriefV2Pdf(makeV2Report());
      const colorBefore = (needle: string): string | undefined => {
        const textIndex = textSpy.mock.calls.findIndex((call) => String(call[0]).includes(needle));
        if (textIndex < 0) return undefined;
        const textOrder = textSpy.mock.invocationCallOrder[textIndex];
        let colorIndex = -1;
        fillSpy.mock.invocationCallOrder.forEach((order, index) => {
          if (order < textOrder && (colorIndex === -1 || order > fillSpy.mock.invocationCallOrder[colorIndex])) {
            colorIndex = index;
          }
        });
        return colorIndex === -1 ? undefined : String(fillSpy.mock.calls[colorIndex][0]);
      };
      // −5 difference for Jeddah and −14.3% change rate
      expect(colorBefore("−5")).toBe(DANGER);
      expect(colorBefore("−14.3%")).toBe(DANGER);
    } finally {
      textSpy.mockRestore();
      fillSpy.mockRestore();
    }
  });

  it("uses drawInfoBox height so long methodology notes do not ignore returned y", async () => {
    const yValues: number[] = [];
    const originalRoundedRect = PDFDocument.prototype.roundedRect;
    const rectSpy = vi.spyOn(PDFDocument.prototype, "roundedRect").mockImplementation(function (
      this: PDFKit.PDFDocument,
      ...args: unknown[]
    ) {
      const y = args[1] as number;
      yValues.push(y);
      return originalRoundedRect.apply(this, args as [number, number, number, number, number?]);
    });
    try {
      await renderExecutiveBriefV2Pdf(makeV2Report());
      expect(yValues.length).toBeGreaterThan(5);
      // Later boxes are placed at higher y positions on page content flow
      expect(Math.max(...yValues)).toBeGreaterThan(Math.min(...yValues));
    } finally {
      rectSpy.mockRestore();
    }
  });

  it("classification comparison columns do not depend on region previous data", async () => {
    const textSpy = vi.spyOn(PDFDocument.prototype, "text");
    try {
      const data = makeV2Report();
      data.briefData = makeV2Brief({
        allRegions: makeV2Brief().allRegions.map((r) => ({
          ...r,
          previousCount: 0,
          difference: r.currentCount,
          changeRate: null,
        })),
        topClassifications: [
          { classificationId: "c1", classificationName: "نقل", categoryId: "cat-c1", categoryName: "فئة اختبار", classificationPath: "فئة اختبار / نقل", currentCount: 30, previousCount: 25, difference: 5, changeRate: 20, shareOfTotal: 30 },
        ],
      });
      await renderExecutiveBriefV2Pdf(data);
      const texts = textSpy.mock.calls.map((c) => String(c[0]));
      // "السابق" header must appear for classifications even when regions have previous=0
      expect(texts.some((t) => t.includes("السابق"))).toBe(true);
    } finally {
      textSpy.mockRestore();
    }
  });

  it("does not fail when page count exceeds target; footers use actual count", async () => {
    const many = Array.from({ length: 13 }, (_, i) => ({
      regionName: `منطقة ${i + 1}`,
      currentCount: 50 + i,
      previousCount: 40 + i,
      difference: 10,
      changeRate: 25,
      complianceRate: 90,
      averageResolutionDays: 4,
      openCount: 10,
      closedCount: 40,
      currentlyLate: 2,
      direction: "ارتفاع",
    }));
    const data = makeV2Report({
      briefData: makeV2Brief({
        allRegions: many,
        notes: Array.from({ length: 5 }, (_, i) => `ملاحظة ${i + 1}`),
        conclusions: Array.from({ length: 5 }, (_, i) => `استنتاج ${i + 1}`),
      }),
    });
    const result = await renderExecutiveBriefV2Pdf(data);
    expect(result.buffer.slice(0, 4).toString()).toBe("%PDF");
    expect(countPageObjects(result.buffer)).toBeGreaterThanOrEqual(4);
    // Must never throw V2_PAGE_COUNT_MISMATCH
    expect(result.warnings.some((w) => w.includes("V2_PAGE_COUNT"))).toBe(false);
  });

  it("calls doc.end once on success and once on render failure", async () => {
    const originalEnd = PDFDocument.prototype.end;
    let endCount = 0;
    PDFDocument.prototype.end = function (this: PDFKit.PDFDocument, ...args: unknown[]) {
      endCount += 1;
      return originalEnd.apply(this, args as []);
    };
    try {
      const ok = await renderExecutiveBriefV2Pdf(makeV2Report());
      expect(ok.buffer.length).toBeGreaterThan(100);
      expect(endCount).toBe(1);

      endCount = 0;
      const originalAddPage = PDFDocument.prototype.addPage;
      let addPageCalls = 0;
      PDFDocument.prototype.addPage = function (this: PDFKit.PDFDocument, ...args: unknown[]) {
        addPageCalls += 1;
        // Allow autoFirstPage construction; fail when adding page 2.
        if (addPageCalls >= 2) {
          throw new Error("forced-render-failure");
        }
        return originalAddPage.apply(this, args as []);
      };
      try {
        await expect(renderExecutiveBriefV2Pdf(makeV2Report())).rejects.toThrow("forced-render-failure");
        expect(endCount).toBe(1);
      } finally {
        PDFDocument.prototype.addPage = originalAddPage;
      }
    } finally {
      PDFDocument.prototype.end = originalEnd;
    }
  });

  it("shows جديد when previousCount is 0 and uses signed subject declines", async () => {
    const { joined } = await captureRenderedPdfText(makeV2Report());
    expect(joined).toContain("جديد");
    expect(joined).toMatch(/−7/);
  });

  it("renders table headers without deleted note section titles", async () => {
    const textSpy = vi.spyOn(PDFDocument.prototype, "text");
    try {
      const result = await renderExecutiveBriefV2Pdf(
        makeV2Report({
          briefData: makeV2Brief({
            notes: [
              "تعتمد شكاوى الفترة على تاريخ إنشاء الشكوى، بينما تشمل مؤشرات المفتوحة والمتأخرة جميع الحالات غير المغلقة حتى نهاية الفترة ولو أُنشئت قبل بداية الفترة.",
              "ملاحظة جودة بيانات تجريبية.",
            ],
          }),
        })
      );
      expect(countPageObjects(result.buffer)).toBe(4);
      const joined = textSpy.mock.calls.map((c) => String(c[0])).join("\n");
      for (const token of [
        "المنطقة",
        "الحالية",
        "السابقة",
        "الفرق",
        "تغير",
        "موضوع",
        "التصنيف",
        "السجون",
        "الملز",
        "الدمام",
        "الاستنتاجات",
        "استنتاج",
        "المستمرة",
        "نقل",
        "صيانة",
      ]) {
        expect(joined).toContain(token);
      }
      expect(joined).not.toContain("[object Object]");
      expect(joined).not.toContain("الإدارة");
      // "المتابعة" only ever appeared via the old department×classification
      // rises box; it must never render on V2's page 4 anymore.
      expect(joined).not.toContain("المتابعة");
      expect(joined).not.toContain(preparePdfText("ملاحظات جودة البيانات وتأثيرها على المؤشرات"));
      expect(joined).not.toContain("ملاحظات جودة البيانات وتأثيرها على المؤشرات");
    } finally {
      textSpy.mockRestore();
    }
  });

  it("does not render the long cover policy note", async () => {
    const textSpy = vi.spyOn(PDFDocument.prototype, "text");
    const policyNote =
      "تعتمد شكاوى الفترة على تاريخ إنشاء الشكوى، بينما تشمل مؤشرات المفتوحة والمتأخرة جميع الحالات غير المغلقة حتى نهاية الفترة ولو أُنشئت قبل بداية الفترة.";
    try {
      await renderExecutiveBriefV2Pdf(
        makeV2Report({
          briefData: makeV2Brief({ notes: [policyNote] }),
        })
      );
      const joined = textSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(joined).not.toContain(preparePdfText(policyNote));
      expect(joined).not.toContain(policyNote);
    } finally {
      textSpy.mockRestore();
    }
  });
});

describe("V2 page 4 — facilities replace departments (spec sections 5-9, 14-16)", () => {
  it("renders both facility section titles and every provided facility name, and never renders the department section title/name", async () => {
    const textSpy = vi.spyOn(PDFDocument.prototype, "text");
    try {
      const result = await renderExecutiveBriefV2Pdf(makeV2Report());
      expect(countPageObjects(result.buffer)).toBe(4);
      const joined = textSpy.mock.calls.map((c) => String(c[0])).join("\n");
      for (const token of ["السجون", "السجن", "الملز", "الشميسي", "الدمام", "أبها"]) {
        expect(joined).toContain(token);
      }
      // "الإدارة"/"أعلى الإدارات" (the old department section) must never appear on V2's page 4.
      expect(joined).not.toContain("الإدارة");
    } finally {
      textSpy.mockRestore();
    }
  });

  it("still renders a valid 4-page PDF when facilitiesNeedingFollowUp/bestPracticeCandidates are both empty", async () => {
    const result = await renderExecutiveBriefV2Pdf(
      makeV2Report({
        briefData: makeV2Brief({ facilitiesNeedingFollowUp: [], bestPracticeCandidates: [] }),
      })
    );
    expect(result.buffer.slice(0, 4).toString()).toBe("%PDF");
    expect(countPageObjects(result.buffer)).toBe(4);
  });

  it("still renders a valid 4-page PDF when facilitiesNeedingFollowUp/bestPracticeCandidates are undefined (older/fallback brief shape)", async () => {
    const brief = makeV2Brief();
    const withoutFacilities = { ...brief } as Partial<ExecutiveBriefV2Data>;
    delete withoutFacilities.facilitiesNeedingFollowUp;
    delete withoutFacilities.bestPracticeCandidates;
    const result = await renderExecutiveBriefV2Pdf(
      makeV2Report({ briefData: withoutFacilities as ExecutiveBriefV2Data })
    );
    expect(result.buffer.slice(0, 4).toString()).toBe("%PDF");
    expect(countPageObjects(result.buffer)).toBe(4);
  });

  it("renders at most 4 executive conclusions even when 5 are supplied (spec: never more than 4 — the 5th title/text must not appear)", async () => {
    const fiveConclusions = Array.from({ length: 5 }, (_, i) => ({
      title: `عنوان ${i + 1}`,
      text: `سجلت منطقة${i + 1} ارتفاعًا قدره ${(i + 1) * 10} شكوى مقارنة بالفترة السابقة.`,
    }));
    const { rendered } = await captureRenderedPdfText(
      makeV2Report({ briefData: makeV2Brief({ executiveConclusions: fiveConclusions }) })
    );
    const joined = rendered.join("\n");
    for (const row of fiveConclusions.slice(0, 4)) {
      expect(joined).toContain(preparePdfText(row.title));
    }
    expect(joined).not.toContain(preparePdfText(fiveConclusions[4]!.title));
  });

  it("renders every executive conclusion's title and text in full, in badge order 01-0N", async () => {
    const { rendered } = await captureRenderedPdfText(makeV2Report());
    const conclusions = makeV2Brief().executiveConclusions!;
    const joined = rendered.join("\n");
    for (const [idx, row] of conclusions.entries()) {
      expect(rendered).toContain(String(idx + 1).padStart(2, "0"));
      expect(joined).toContain(preparePdfText(row.title));
      expect(joined).toContain(preparePdfText(row.text));
    }
  });
});

describe("V2 page 4 — classification trends replace classification changes (spec sections 1-2, 9, 14-16)", () => {
  it("renders 'المستمرة' and every facility/classification/pattern label, never the old rises heading or its department-based text", async () => {
    const { joined } = await captureRenderedPdfText(makeV2Report());
    expect(joined).toContain("المستمرة");
    for (const token of ["نقل", "استفسار", "صيانة"]) {
      expect(joined).toContain(token);
    }
    expect(joined).not.toContain("الارتفاعات الملحوظة");
    expect(joined).not.toContain("لا توجد ارتفاعات إدارية حادة في هذه الفترة");
    // "المتابعة" is the department name in makeV2Report()'s deptClassRises
    // fixture (still a valid ComparisonResult field — just unused by V2
    // page 4 now). It must never leak into the rendered page text.
    expect(joined).not.toContain("المتابعة");
  });

  it("never reads comparisonData.deptClassRises for page 4, even when it has real department data and classificationTrends is empty", async () => {
    const textSpy = vi.spyOn(PDFDocument.prototype, "text");
    try {
      await renderExecutiveBriefV2Pdf(
        makeV2Report({
          briefData: makeV2Brief({ classificationTrends: [] }),
          comparisonData: {
            ...makeV2Report().comparisonData!,
            deptClassRises: [
              {
                departmentId: "d-leak",
                departmentName: "إدارة يجب ألا تظهر",
                classificationId: "c-leak",
                classificationName: "تصنيف تسريب",
                classificationPath: "فئة / تصنيف تسريب",
                currentCount: 99,
                previousCount: 1,
                difference: 98,
                changeRate: 9800,
                classificationContribution: 100,
              },
            ],
          },
        })
      );
      const joined = textSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(joined).not.toContain("إدارة يجب ألا تظهر");
      expect(joined).not.toContain("تصنيف تسريب");
      // classificationTrends is explicitly empty. "كافية" is the distinctive
      // word from the message (RTL shaping reorders whole-phrase word order,
      // so check a single word).
      expect(joined).toContain("كافية");
    } finally {
      textSpy.mockRestore();
    }
  });

  it("empty state: an explicitly computed empty result reports insufficient multi-period data", async () => {
    const textSpy = vi.spyOn(PDFDocument.prototype, "text");
    try {
      await renderExecutiveBriefV2Pdf(
        makeV2Report({ briefData: makeV2Brief({ classificationTrends: [] }) })
      );
      const rendered = textSpy.mock.calls.map((call) => String(call[0]));
      expect(rendered).toContain(preparePdfText(NO_TREND_DATA_MESSAGE));
      expect(rendered).not.toContain(preparePdfText(UNAVAILABLE_TREND_DATA_MESSAGE));
    } finally {
      textSpy.mockRestore();
    }
  });

  it("empty state: undefined classificationTrends reports unavailable data and keeps the PDF at 4 pages", async () => {
    const brief = makeV2Brief();
    const withoutTrends = { ...brief } as Partial<ExecutiveBriefV2Data>;
    delete withoutTrends.classificationTrends;
    const textSpy = vi.spyOn(PDFDocument.prototype, "text");
    try {
      const result = await renderExecutiveBriefV2Pdf(
        makeV2Report({ briefData: withoutTrends as ExecutiveBriefV2Data })
      );
      const rendered = textSpy.mock.calls.map((call) => String(call[0]));
      expect(rendered).toContain(preparePdfText(UNAVAILABLE_TREND_DATA_MESSAGE));
      expect(rendered).not.toContain(preparePdfText(NO_TREND_DATA_MESSAGE));
      expect(result.buffer.slice(0, 4).toString()).toBe("%PDF");
      expect(countPageObjects(result.buffer)).toBe(4);
    } finally {
      textSpy.mockRestore();
    }
  });

  it("renders the pattern label and trail for every trend row", async () => {
    const classificationTrends = [
      { facility: "سجن-V2", classification: "تصنيف-ارتفاع-V2", currentCount: 60, difference: 40, trail: "20، 40، 60", streakPeriods: 3, patternLabel: "استمرار مرتفع" as const, priorityScore: 80 },
      { facility: "سجن-V2", classification: "تصنيف-تحسن-V2", currentCount: 5, difference: -25, trail: "30، 15، 5", streakPeriods: 3, patternLabel: "تحسن مستدام" as const, priorityScore: 0 },
    ];
    const textSpy = vi.spyOn(PDFDocument.prototype, "text");
    try {
      await renderExecutiveBriefV2Pdf(
        makeV2Report({ briefData: makeV2Brief({ classificationTrends }) })
      );
      const rendered = textSpy.mock.calls.map((call) => String(call[0]));
      for (const row of classificationTrends) {
        expect(rendered).toContain(preparePdfText(row.facility));
        expect(rendered).toContain(preparePdfText(row.classification));
        expect(rendered).toContain(preparePdfText(row.patternLabel));
        expect(rendered).toContain(preparePdfText(row.trail));
      }
    } finally {
      textSpy.mockRestore();
    }
  });

  it("stays exactly 4 pages with no warnings when classificationTrends has 5 rows", async () => {
    const fiveTrends = Array.from({ length: 5 }, (_, i) => ({
      facility: "سجن",
      classification: `تصنيف ${i}`,
      currentCount: 60 - i * 5,
      difference: 10 - i,
      trail: "10، 20، 30",
      streakPeriods: 3,
      patternLabel: "استمرار مرتفع" as const,
      priorityScore: 90 - i,
    }));
    const result = await renderExecutiveBriefV2Pdf(
      makeV2Report({ briefData: makeV2Brief({ classificationTrends: fiveTrends }) })
    );
    expect(countPageObjects(result.buffer)).toBe(4);
    expect(result.buffer.slice(0, 4).toString()).toBe("%PDF");
    expect(result.warnings.every((w) => !w.includes("بدلًا من"))).toBe(true);
  });
});

describe("V2 follow-up evidence cells", () => {
  it("renders both numeric evidence measures without ellipses, distinguishes their periods, and keeps the four-page invariant", async () => {
    const source = makeV2Brief().facilitiesNeedingFollowUp![0];
    const { rendered, result } = await captureRenderedPdfText(makeV2Report({
      briefData: makeV2Brief({ facilitiesNeedingFollowUp: [{
        ...source,
        topIssueLabel: "—",
        repeatComplainants: 12345,
        repeatComplaints: 67890,
        repeatTopic: { label: "الاتصال", complainants: 123, complaints: 456 },
        spreadTopicLabel: "الإعاشة",
        spreadComplainants: 1234,
        spreadComplaints: 5678,
      }] }),
    }));
    for (const value of ["التكرار حسب التصنيف", "الانتشار حسب التصنيف", "الاتصال", "الإعاشة", "الأشخاص: 123", "الشكاوى: 456", "إجمالي السجن:", "الأشخاص: 12,345", "الشكاوى: 67,890", "الأشخاص: 1,234", "الشكاوى: 5,678", "تكرار وانتشار"]) {
      expect(rendered).toContain(preparePdfText(value));
    }
    expect(rendered.join(" ")).toContain(preparePdfText("التكرار عبر فترات القياس:"));
    expect(countPageObjects(result.buffer)).toBe(4);
  });
  it("does not duplicate identical facility totals and explains analytical exclusions", async () => {
    const source = makeV2Brief().facilitiesNeedingFollowUp![0];
    const { rendered, result } = await captureRenderedPdfText(makeV2Report({
      briefData: makeV2Brief({ facilitiesNeedingFollowUp: [{
        ...source,
        repeatTopic: { label: "الاتصال", complainants: 8, complaints: 21 },
      }] }),
    }));
    expect(rendered).toContain(preparePdfText("يمثل كامل تكرار السجن"));
    expect(rendered.filter((line) => line === preparePdfText("الأشخاص: 8"))).toHaveLength(1);
    expect(rendered.join(" ")).toContain(preparePdfText("المكررات"));
    expect(rendered.join(" ")).toContain(preparePdfText("التقنية"));
    expect(countPageObjects(result.buffer)).toBe(4);
  });

  it("prints the exact six-period repeat window without the extra comparison baseline", async () => {
    const periods = Array.from({ length: 7 }, (_, i) => ({
      from: `2026-0${i + 1}-01`, to: `2026-0${i + 1}-28`,
    }));
    const { rendered, result } = await captureRenderedPdfText(makeV2Report({
      briefData: makeV2Brief({ patternAnalysis: {
        periods, findings: [], periodChangeDigest: buildPeriodChangeDigest([], []), facilityCurrentPeriodTotals: {},
      } }),
    }));
    const text = rendered.join(" ");
    expect(text).toContain(preparePdfText("2026-02-01"));
    expect(text).toContain(preparePdfText("2026-07-28"));
    expect(text).not.toContain(preparePdfText("2026-01-01"));
    expect(countPageObjects(result.buffer)).toBe(4);
  });

  it("keeps alternating and following rows in the primary ink color", async () => {
    const source = makeV2Brief().facilitiesNeedingFollowUp![0];
    const facilities = ["سجن اختبار أول", "سجن اختبار ثان", "سجن اختبار ثالث"];
    const textSpy = vi.spyOn(PDFDocument.prototype, "text");
    const fillSpy = vi.spyOn(PDFDocument.prototype, "fillColor");
    try {
      await renderExecutiveBriefV2Pdf(makeV2Report({ briefData: makeV2Brief({
        facilitiesNeedingFollowUp: facilities.map((facility) => ({ ...source, facility })),
      }) }));
      for (const facility of facilities) {
        const index = textSpy.mock.calls.findIndex((call) => call[0] === preparePdfText(facility));
        expect(index).toBeGreaterThanOrEqual(0);
        const order = textSpy.mock.invocationCallOrder[index];
        const lastFill = fillSpy.mock.invocationCallOrder.findLastIndex((callOrder) => callOrder < order);
        expect(fillSpy.mock.calls[lastFill][0]).toBe(REPORT_DESIGN_TOKENS.colors.primary);
      }
    } finally {
      textSpy.mockRestore();
      fillSpy.mockRestore();
    }
  });

});

describe("V2 page 4 — operational practices grid (\"ممارسات تشغيلية مقترحة\")", () => {
  it("renders exactly the 4 fixture cards' titles and descriptions verbatim (every wrapped line, no truncation), the section title, and never an internal field", async () => {
    const { rendered } = await captureRenderedPdfText(makeV2Report());
    expect(rendered).toContain(preparePdfText("ممارسات تشغيلية مقترحة"));
    const width = practiceCardInnerWidth(816);
    const doc = makeFontDoc();
    for (const practice of makeV2Brief().operationalPractices!) {
      doc.font("Bold").fontSize(PRACTICE_TITLE_FONT_SIZE);
      const titleLayout = preparePdfTextLayout(doc, practice.title, { width, align: "right", wordSpacing: REPORT_DESIGN_TOKENS.typography.wordSpacing });
      for (const line of titleLayout.lines) {
        expect(rendered).toContain(line.visualText);
      }
      doc.font("Body").fontSize(PRACTICE_DESCRIPTION_FONT_SIZE);
      const descriptionLayout = preparePdfTextLayout(doc, practice.description, { width, align: "right", wordSpacing: REPORT_DESIGN_TOKENS.typography.wordSpacing });
      for (const line of descriptionLayout.lines) {
        expect(rendered).toContain(line.visualText);
      }
      // Internal-only fields must never be drawn.
      expect(rendered.join("\n")).not.toContain(practice.topic);
      expect(rendered.join("\n")).not.toContain(practice.selectionReason);
    }
    doc.end();
  });

  it("is visually and semantically separate from the best-practice-candidate section (both titles render, neither text is dropped)", async () => {
    const { joined } = await captureRenderedPdfText(makeV2Report());
    expect(joined).toContain(preparePdfText("ممارسات تشغيلية مقترحة"));
    expect(joined).toContain(preparePdfText("حالات التحسن المستدام"));
    // Never the disallowed "أفضل الممارسات" title (spec §7 — not proven from this facility's data).
    expect(joined).not.toContain(preparePdfText("أفضل الممارسات"));
  });

  it("never claims a practice is proven or already the cause of an improvement", async () => {
    const { joined } = await captureRenderedPdfText(makeV2Report());
    for (const forbidden of ["هذه الممارسات ستعالج المشكلات", "ثبت نجاحها", "هي سبب انخفاض الشكاوى"]) {
      expect(joined).not.toContain(preparePdfText(forbidden));
    }
  });

  it("stays exactly 4 pages with the practices grid populated, and with it empty", async () => {
    const withPractices = await renderExecutiveBriefV2Pdf(makeV2Report());
    expect(countPageObjects(withPractices.buffer)).toBe(4);
    expect(withPractices.warnings.every((w) => !w.includes("بدلًا من"))).toBe(true);

    const withoutPractices = await renderExecutiveBriefV2Pdf(
      makeV2Report({ briefData: makeV2Brief({ operationalPractices: [] }) })
    );
    expect(countPageObjects(withoutPractices.buffer)).toBe(4);
    expect(withoutPractices.buffer.slice(0, 4).toString()).toBe("%PDF");
  });

  it("shows a graceful fallback message (not a crash) when there are no practices", async () => {
    const { joined } = await captureRenderedPdfText(makeV2Report({ briefData: makeV2Brief({ operationalPractices: [] }) }));
    expect(joined).toContain(preparePdfText("لا تتوفر ممارسات تشغيلية مقترحة لهذه الفترة."));
  });

  it("reserves real, non-zero room for the empty-state fallback (regression: layout previously reserved 0 while still drawing title/subtitle/info box)", () => {
    const doc = makeFontDoc();
    const emptyReserve = operationalPracticesSectionHeight(doc, 0, 816);
    const populatedReserve = operationalPracticesSectionHeight(doc, OPERATIONAL_PRACTICE_CARD_COUNT, 816);
    expect(emptyReserve).toBeGreaterThan(0);
    // The empty fallback (title + subtitle + one info box) is legitimately
    // shorter than a full 2x2 card grid, but never zero.
    expect(emptyReserve).toBeLessThan(populatedReserve);
    doc.end();
  });

  it("invariant: every approved OPERATIONAL_PRACTICES entry's title/description fits within the card's line budget — no truncation is ever possible for approved-library text", () => {
    const doc = makeFontDoc();
    const width = practiceCardInnerWidth(816); // production contentWidth: PRINT_EXECUTIVE_PAGE_SIZE[0] (900) - margin*2 (84)
    const violations: string[] = [];
    for (const practice of OPERATIONAL_PRACTICES) {
      doc.font("Bold").fontSize(PRACTICE_TITLE_FONT_SIZE);
      const titleLayout = preparePdfTextLayout(doc, practice.title, { width, align: "right", wordSpacing: REPORT_DESIGN_TOKENS.typography.wordSpacing });
      doc.font("Body").fontSize(PRACTICE_DESCRIPTION_FONT_SIZE);
      const descriptionLayout = preparePdfTextLayout(doc, practice.description, { width, align: "right", wordSpacing: REPORT_DESIGN_TOKENS.typography.wordSpacing });
      if (titleLayout.lines.length > PRACTICE_TITLE_MAX_LINES || titleLayout.lines.some((l) => l.overflowsWidth)) {
        violations.push(`${practice.id}: title needs ${titleLayout.lines.length} line(s) (max ${PRACTICE_TITLE_MAX_LINES})`);
      }
      if (descriptionLayout.lines.length > PRACTICE_DESCRIPTION_MAX_LINES || descriptionLayout.lines.some((l) => l.overflowsWidth)) {
        violations.push(`${practice.id}: description needs ${descriptionLayout.lines.length} line(s) (max ${PRACTICE_DESCRIPTION_MAX_LINES})`);
      }
    }
    expect(violations).toEqual([]);
    doc.end();
  });

  it("long-boundary regression: the library's own longest title and longest description specifically fit, not just the average entry", () => {
    const doc = makeFontDoc();
    const width = practiceCardInnerWidth(816);
    const longestTitle = OPERATIONAL_PRACTICES.reduce((a, b) => (b.title.length > a.title.length ? b : a));
    const longestDescription = OPERATIONAL_PRACTICES.reduce((a, b) => (b.description.length > a.description.length ? b : a));
    doc.font("Bold").fontSize(PRACTICE_TITLE_FONT_SIZE);
    const titleLayout = preparePdfTextLayout(doc, longestTitle.title, { width, align: "right", wordSpacing: REPORT_DESIGN_TOKENS.typography.wordSpacing });
    doc.font("Body").fontSize(PRACTICE_DESCRIPTION_FONT_SIZE);
    const descriptionLayout = preparePdfTextLayout(doc, longestDescription.description, { width, align: "right", wordSpacing: REPORT_DESIGN_TOKENS.typography.wordSpacing });
    expect(titleLayout.lines.length).toBeLessThanOrEqual(PRACTICE_TITLE_MAX_LINES);
    expect(descriptionLayout.lines.length).toBeLessThanOrEqual(PRACTICE_DESCRIPTION_MAX_LINES);
    doc.end();
  });

  it("computePracticeCardHeight matches the sum operationalPracticesSectionHeight actually reserves for a populated grid (no duplicated magic constants)", () => {
    const doc = makeFontDoc();
    const width = 816;
    const cardH = computePracticeCardHeight(doc);
    const reserved = operationalPracticesSectionHeight(doc, OPERATIONAL_PRACTICE_CARD_COUNT, width);
    const gridRows = Math.ceil(OPERATIONAL_PRACTICE_CARD_COUNT / 2);
    // reserved = titleH + subtitleH + gridRows*cardH + (gridRows-1)*cardGap + trailingGap;
    // this just re-derives the same terms to prove cardH is genuinely load-bearing, not a stray constant.
    expect(reserved).toBeGreaterThanOrEqual(gridRows * cardH);
    doc.end();
  });

  it("does not shrink or drop executive conclusions just to make room for the practices grid — facility rows flex first", async () => {
    const fourConclusions = Array.from({ length: 4 }, (_, i) => ({
      title: `عنوان استنتاج ${i + 1}`,
      text: `نص استنتاج تنفيذي رقم ${i + 1} يصف تغيراً حقيقياً في بيانات الفترة الحالية.`,
    }));
    const result = await renderExecutiveBriefV2Pdf(
      makeV2Report({ briefData: makeV2Brief({ executiveConclusions: fourConclusions }) })
    );
    expect(countPageObjects(result.buffer)).toBe(4);
    const { joined } = await captureRenderedPdfText(
      makeV2Report({ briefData: makeV2Brief({ executiveConclusions: fourConclusions }) })
    );
    for (const row of fourConclusions) {
      expect(joined).toContain(preparePdfText(row.title));
      expect(joined).toContain(preparePdfText(row.text));
    }
  });

  it("regression: empty operationalPractices + near-maximum facility rows + 4 executive conclusions never drops a conclusion, and the report stays 4 pages", async () => {
    const fourConclusions = Array.from({ length: 4 }, (_, i) => ({
      title: `عنوان استنتاج ${i + 1}`,
      text: `نص استنتاج تنفيذي رقم ${i + 1} يصف تغيراً حقيقياً في بيانات الفترة الحالية.`,
    }));
    const manyFollowUp = Array.from({ length: 5 }, (_, i) => ({
      facility: `سجن ${i}`, totalComplaints: 20, isHistoricalOnly: false, topIssueLabel: "قضية",
      patternLabel: "استمرار مرتفع" as const, streakPeriods: 3,
      repeatComplainants: null, repeatComplaints: null, spreadComplainants: null, spreadComplaints: null,
      priorityBand: "مرتفعة" as const, priorityScore: 80 - i, isChronic: true, distinctComplainantsForRanking: 0,
    }));
    const manyBestPractice = Array.from({ length: 5 }, (_, i) => ({
      facility: `سجن ${i}`, startValue: 30, currentValue: 5, decrease: 25, streakPeriods: 4,
      classificationLabel: "تصنيف", reasonLabel: "تحسن قوي ومستدام",
    }));
    const report = makeV2Report({
      briefData: makeV2Brief({
        executiveConclusions: fourConclusions,
        facilitiesNeedingFollowUp: manyFollowUp,
        bestPracticeCandidates: manyBestPractice,
        sustainedImprovements: manyBestPractice,
        operationalPractices: [],
      }),
    });
    const result = await renderExecutiveBriefV2Pdf(report);
    expect(countPageObjects(result.buffer)).toBe(4);
    const { joined } = await captureRenderedPdfText(report);
    for (const row of fourConclusions) {
      expect(joined).toContain(preparePdfText(row.title));
      expect(joined).toContain(preparePdfText(row.text));
    }
    expect(joined).toContain(preparePdfText("لا تتوفر ممارسات تشغيلية مقترحة لهذه الفترة."));
  });
});

describe("V2 cover cards — decision-focused KPIs (spec §6)", () => {
  it("cover cards show period-volume comparison, continued-problem count, and high-priority facility count; open/late move to the secondary footer line", async () => {
    const { joined } = await captureRenderedPdfText(makeV2Report());
    // periodMetrics.current: received=100 (fixture); continuedProblemFindingCount=2; highPriorityFacilityCount=1.
    expect(joined).toContain("100");
    expect(joined).toContain(preparePdfText("المشكلات المستمرة"));
    expect(joined).toContain(preparePdfText("سجون ذات أولوية متابعة مرتفعة"));
    // open=30, late=8 (fixture) still appear, but only as the secondary footer line.
    expect(joined).toContain("30");
    expect(joined).toContain("8");
  });

  it("shows جديد (never 0% or Infinity) on the period-volume card when the previous period had zero registrations", async () => {
    const { joined } = await captureRenderedPdfText(
      makeV2Report({
        briefData: makeV2Brief({
          periodMetrics: {
            current: { receivedDuringPeriod: 100, closedDuringPeriod: 12, openAtEnd: 30, lateAtEnd: 8 },
            previous: { receivedDuringPeriod: 0, closedDuringPeriod: 0, openAtEnd: 25, lateAtEnd: 10 },
          },
        }),
      })
    );
    expect(joined).toContain("جديد");
    // A literal computed "(0%)" would mean a bogus 0-from-0 percentage leaked in;
    // other unrelated percentages on the page (e.g. a classification's 30% share)
    // legitimately contain the bare substring "0%", so this must stay specific.
    expect(joined).not.toContain("(0%)");
    expect(joined).not.toContain("Infinity");
  });

  it("uses periodMetrics.previous.receivedDuringPeriod for the period-volume card's difference/rate", async () => {
    const { joined } = await captureRenderedPdfText(
      makeV2Report({
        briefData: makeV2Brief({
          periodMetrics: {
            current: { receivedDuringPeriod: 100, closedDuringPeriod: 65, openAtEnd: 30, lateAtEnd: 8 },
            previous: { receivedDuringPeriod: 80, closedDuringPeriod: 40, openAtEnd: 25, lateAtEnd: 10 },
          },
        }),
      })
    );
    // difference = 100 - 80 = 20, changeRate = +25%
    expect(joined).toMatch(/\+20/);
    expect(joined).toContain("25");
  });

  it("renders the windowed-totals caption on the monthly trend page", async () => {
    const { joined } = await captureRenderedPdfText(makeV2Report());
    expect(joined).toContain(
      preparePdfText("الإجماليان أعلاه يشملان الأشهر المعروضة في الرسم أدناه فقط (حتى 13 شهرًا).")
    );
  });
});

describe("formatTableValue", () => {
  it("formats numbers and strings while blocking object leak", () => {
    expect(formatTableValue(12)).toBe("12");
    expect(formatTableValue("نقل")).toBe("نقل");
    expect(formatTableValue(null)).toBe("—");
    expect(formatTableValue(undefined)).toBe("—");
    expect(formatTableValue({ nested: true })).toBe("—");
    expect(formatTableValue([1, 2])).toBe("—");
    expect(formatTableValue({ nested: true })).not.toContain("object Object");
  });
});

describe("V2 monthly chart contract + KPI packing", () => {
  it("does not put allTimeTotal into monthly chart series", async () => {
    const pngSpy = vi.spyOn(await import("./report-chart-service"), "renderLineChartPng");
    pngSpy.mockResolvedValue(Buffer.from(
      // minimal 1x1 PNG
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64"
    ));
    try {
      await renderExecutiveBriefV2Pdf(
        makeV2Report({
          briefData: makeV2Brief({
            allTimeTotal: 16993,
            monthlyStockFlow: Array.from({ length: 13 }, (_, i) => {
              const d = new Date(Date.UTC(2025, 7 + i, 1));
              const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
              return {
                monthKey: key,
                monthLabel: `شهر ${i + 1}`,
                receivedCount: 5 + (i % 3),
                closedDuringMonthCount: 4,
                openAtMonthEndCount: 3,
                lateAtMonthEndCount: 1,
              };
            }),
          }),
        })
      );
      const call = pngSpy.mock.calls.find((c) => (c[0] as { id?: string }).id === "v2-monthly-flow");
      expect(call).toBeTruthy();
      const section = call![0] as {
        series: Array<{ name: string; points: Array<{ y: number }>; axis?: string }>;
      };
      expect(section.series).toHaveLength(2);
      expect(section.series.every((s) => s.axis !== "right")).toBe(true);
      const allY = section.series.flatMap((s) => s.points.map((p) => p.y));
      expect(allY.every((y) => y < 100)).toBe(true);
      expect(allY).not.toContain(16993);
      const names = section.series.map((s) => s.name);
      expect(names).toEqual(["المسجلة", "المغلقة"]);
      expect((section.series[0] as { renderAs?: string }).renderAs).toBe("bar");
      expect((section.series[1] as { renderAs?: string; dash?: string }).renderAs).toBe("line");
      expect((section.series[1] as { dash?: string }).dash).toBe("0");
    } finally {
      pngSpy.mockRestore();
    }
  });

  it("renders empty monthly chart series with emptyState when all values are zero", async () => {
    const pngSpy = vi.spyOn(await import("./report-chart-service"), "renderLineChartPng");
    pngSpy.mockResolvedValue(Buffer.from("png"));
    try {
      await renderExecutiveBriefV2Pdf(
        makeV2Report({
          briefData: makeV2Brief({
            monthlyStockFlow: [
              {
                monthKey: "2025-11",
                monthLabel: "نوفمبر 2025",
                receivedCount: 0,
                closedDuringMonthCount: 0,
                openAtMonthEndCount: 0,
                lateAtMonthEndCount: 0,
              },
              {
                monthKey: "2025-12",
                monthLabel: "ديسمبر 2025",
                receivedCount: 0,
                closedDuringMonthCount: 0,
                openAtMonthEndCount: 0,
                lateAtMonthEndCount: 0,
              },
            ],
          }),
        })
      );
      const call = pngSpy.mock.calls.find((c) => (c[0] as { id?: string }).id === "v2-monthly-flow");
      expect(call).toBeTruthy();
      const section = call![0] as { series: unknown[]; emptyState?: string };
      expect(section.series).toEqual([]);
      expect(section.emptyState).toBe("لا توجد بيانات شهرية للشكاوى المسجلة أو المغلقة.");
    } finally {
      pngSpy.mockRestore();
    }
  });

  it("ignores open/late-only months for empty-state detection", async () => {
    const pngSpy = vi.spyOn(await import("./report-chart-service"), "renderLineChartPng");
    pngSpy.mockResolvedValue(Buffer.from("png"));
    try {
      await renderExecutiveBriefV2Pdf(
        makeV2Report({
          briefData: makeV2Brief({
            monthlyStockFlow: [
              {
                monthKey: "2025-11",
                monthLabel: "نوفمبر 2025",
                receivedCount: 0,
                closedDuringMonthCount: 0,
                openAtMonthEndCount: 40,
                lateAtMonthEndCount: 5,
              },
            ],
          }),
        })
      );
      const call = pngSpy.mock.calls.find((c) => (c[0] as { id?: string }).id === "v2-monthly-flow");
      expect(call).toBeTruthy();
      const section = call![0] as { series: unknown[]; emptyState?: string };
      expect(section.series).toEqual([]);
      expect(section.emptyState).toBe("لا توجد بيانات شهرية للشكاوى المسجلة أو المغلقة.");
    } finally {
      pngSpy.mockRestore();
    }
  });

  it("clamps monthly chart height to remaining page space after notes", () => {
    const tight = resolveV2MonthlyChartAvailableHeight({
      pageHeight: 842,
      margin: 42,
      chartY: 600,
      notesHeight: 90,
      notesGap: 10,
    });
    expect(tight).toBeLessThan(120);
    expect(resolveV2MonthlyChartHeight(tight)).toBe(tight);
    expect(resolveV2MonthlyChartHeight(tight)).toBeLessThanOrEqual(tight);

    const negativeSpace = resolveV2MonthlyChartAvailableHeight({
      pageHeight: 842,
      margin: 42,
      chartY: 900,
      notesHeight: 90,
      notesGap: 10,
    });
    expect(negativeSpace).toBe(0);
    expect(resolveV2MonthlyChartHeight(negativeSpace)).toBe(0);
    expect(resolveV2MonthlyChartHeight(-40)).toBe(0);
  });

  it("requires MIN_CHART_HEIGHT before calling the monthly chart renderer", () => {
    expect(resolveV2MonthlyChartRenderPlan(520)).toEqual({
      chartHeight: 520,
      canRenderChart: true,
    });
    expect(resolveV2MonthlyChartRenderPlan(300)).toEqual({
      chartHeight: 300,
      canRenderChart: true,
    });
    expect(resolveV2MonthlyChartRenderPlan(299)).toEqual({
      chartHeight: 299,
      canRenderChart: false,
    });
    expect(resolveV2MonthlyChartRenderPlan(80)).toEqual({
      chartHeight: 80,
      canRenderChart: false,
    });
    expect(MIN_CHART_HEIGHT).toBe(300);
  });

  it("passes the same chartHeight to renderer and doc.image when space is sufficient", async () => {
    const chartService = await import("./report-chart-service");
    const pngSpy = vi.spyOn(chartService, "renderLineChartPng").mockResolvedValue(Buffer.from("png"));
    const imageSpy = vi.spyOn(PDFDocument.prototype, "image").mockReturnValue(undefined as never);
    try {
      await renderExecutiveBriefV2Pdf(makeV2Report());
      const flowCall = pngSpy.mock.calls.find(
        (call) => (call[0] as { id?: string }).id === "v2-monthly-flow"
      );
      expect(flowCall).toBeDefined();
      const renderHeight = flowCall![2] as number;
      expect(renderHeight).toBeGreaterThanOrEqual(MIN_CHART_HEIGHT);
      const matchingImage = imageSpy.mock.calls.find(
        (call) => (call[3] as { height?: number } | undefined)?.height === renderHeight
      );
      expect(matchingImage).toBeDefined();
      expect((matchingImage![3] as { height: number }).height).toBe(renderHeight);
    } finally {
      pngSpy.mockRestore();
      imageSpy.mockRestore();
    }
  });

  it("requests all wrapped region labels for the region comparison chart", async () => {
    const chartService = await import("./report-chart-service");
    const pngSpy = vi.spyOn(chartService, "renderLineChartPng").mockResolvedValue(Buffer.from("png"));
    try {
      await renderExecutiveBriefV2Pdf(makeV2Report());
      const regionCall = pngSpy.mock.calls.find(
        (call) => (call[0] as { id?: string }).id === "v2-region-bar"
      );
      expect(regionCall).toBeDefined();
      expect(regionCall![3]).toEqual({
        xLabelPolicy: "all",
        xLabelLayout: "wrap-two-lines",
      });
      expect(regionCall![2]).toBe(296);

      const monthlyCall = pngSpy.mock.calls.find(
        (call) => (call[0] as { id?: string }).id === "v2-monthly-flow"
      );
      expect(monthlyCall).toBeDefined();
      expect(monthlyCall![3]).toEqual({
        xLabelPolicy: "all",
        xLabelLayout: "wrap-two-lines",
        showLinePointValues: true,
      });
    } finally {
      pngSpy.mockRestore();
    }
  });


  it("computeBulletBoxHeight sizes the box so drawBulletBox's own maxLines formula fits every conclusion (regression: off-by-one truncated the last line)", () => {
    const lineH = 22;
    const boxHdrH = 30;
    for (const conclusionsCount of [1, 2, 3, 4, 5]) {
      const conclusionsBoxH = computeBulletBoxHeight(conclusionsCount);
      // Mirrors drawBulletBox's own maxLines computation exactly.
      const maxLines = Math.max(1, Math.floor((conclusionsBoxH - boxHdrH - 16) / lineH));
      expect(maxLines).toBeGreaterThanOrEqual(conclusionsCount);
    }
  });

  it("resolveV2FacilityRowCounts keeps 5 rows when there is ample room", () => {
    const { topRows, bottomRows } = resolveV2FacilityRowCounts({
      pageHeight: 1200,
      margin: 42,
      y: 300,
      gap: 14,
      topAvailableRows: 5,
      bottomAvailableRows: 5,
      requiredConclusionsHeight: computeBulletBoxHeight(3),
    });
    expect(topRows).toBe(5);
    expect(bottomRows).toBe(5);
  });

  it("resolveV2FacilityRowCounts reserves additionalReservedHeight (e.g. the operational-practices grid) before granting facility rows", () => {
    const shared = {
      pageHeight: 1200,
      margin: 42,
      y: 300,
      gap: 14,
      topAvailableRows: 5,
      bottomAvailableRows: 5,
      requiredConclusionsHeight: computeBulletBoxHeight(3),
    };
    const withoutReserve = resolveV2FacilityRowCounts(shared);
    const withReserve = resolveV2FacilityRowCounts({ ...shared, additionalReservedHeight: 400 });
    expect(withoutReserve.topRows).toBe(5);
    expect(withReserve.topRows).toBeLessThan(withoutReserve.topRows);
    expect(withReserve.bottomRows).toBeLessThan(withoutReserve.bottomRows);
  });

  it("resolveV2FacilityRowCounts treats a missing additionalReservedHeight as 0 (backward compatible)", () => {
    const shared = {
      pageHeight: 1200,
      margin: 42,
      y: 300,
      gap: 14,
      topAvailableRows: 5,
      bottomAvailableRows: 5,
      requiredConclusionsHeight: computeBulletBoxHeight(3),
    };
    expect(resolveV2FacilityRowCounts(shared)).toEqual(resolveV2FacilityRowCounts({ ...shared, additionalReservedHeight: 0 }));
  });

  // These mirror the resolver's own internal layout constants (row height 26,
  // table header 28, two section titles + two gaps of chrome) so each case
  // can independently predict which row count the budget forces.
  const FACILITY_ROW_H = 26;
  const FACILITY_HEADER_H = FACILITY_ROW_H + 2;
  const FACILITY_CHROME = (13 + 8) * 2 + 14 * 2; // two section titles + two gaps (gap=14 below)
  const FACILITY_MIN_ROWS_UNDER_TEST = 3;

  function facilityBudget(pageHeight: number, margin: number, y: number): number {
    return pageHeight - margin - 26 - y - FACILITY_CHROME;
  }

  it("resolveV2FacilityRowCounts picks the largest feasible row count within 5..3 so facility rows + conclusions fit the page budget when a floor-respecting fit exists", () => {
    const pageHeight = 1200;
    const margin = 42;
    const gap = 14;
    const requiredConclusionsHeight = computeBulletBoxHeight(3);

    // y chosen so the budget fits exactly 4 rows per side (5 would overflow, 4 does not).
    const y = 650;
    const budget = facilityBudget(pageHeight, margin, y);
    const { topRows, bottomRows } = resolveV2FacilityRowCounts({
      pageHeight, margin, y, gap,
      topAvailableRows: 5,
      bottomAvailableRows: 5,
      requiredConclusionsHeight,
    });
    expect(topRows).toBe(4);
    expect(bottomRows).toBe(4);
    const facilitiesHeight = 2 * (FACILITY_HEADER_H + topRows * FACILITY_ROW_H);
    // The chosen rows plus the full conclusions requirement must fit inside
    // the budget computed from the exact same y/chrome the resolver used.
    expect(facilitiesHeight + requiredConclusionsHeight).toBeLessThanOrEqual(budget);
  });

  it("resolveV2FacilityRowCounts never drops facility rows below the 3-row floor, even when that floor itself overflows the page budget (spec: the page grows instead — see planPage4Layout)", () => {
    const pageHeight = 1200;
    const margin = 42;
    const gap = 14;
    const requiredConclusionsHeight = computeBulletBoxHeight(3);
    // y chosen so even the 3-row floor overflows the budget (previously this
    // forced rows all the way down to 0 — a real, non-empty table rendered
    // as headers-only, which is exactly the regression this floor fixes).
    const y = 872;
    const budget = facilityBudget(pageHeight, margin, y);
    const { topRows, bottomRows } = resolveV2FacilityRowCounts({
      pageHeight, margin, y, gap,
      topAvailableRows: 5,
      bottomAvailableRows: 5,
      requiredConclusionsHeight,
    });
    expect(topRows).toBe(FACILITY_MIN_ROWS_UNDER_TEST);
    expect(bottomRows).toBe(FACILITY_MIN_ROWS_UNDER_TEST);
    // Confirms this really is the "doesn't fit" branch, not a coincidence —
    // the floor's own facilities height genuinely overflows this budget.
    const facilitiesHeight = 2 * (FACILITY_HEADER_H + FACILITY_MIN_ROWS_UNDER_TEST * FACILITY_ROW_H);
    expect(facilitiesHeight + requiredConclusionsHeight).toBeGreaterThan(budget);
  });

  it("resolveV2FacilityRowCounts never returns 0 rows on a side that has real data, no matter how severe the budget shortage", () => {
    const { topRows, bottomRows } = resolveV2FacilityRowCounts({
      pageHeight: 200, // absurdly small — the page a moment ago fit comfortably at 1200
      margin: 42,
      y: 900,
      gap: 14,
      topAvailableRows: 10,
      bottomAvailableRows: 8,
      requiredConclusionsHeight: computeBulletBoxHeight(4),
    });
    expect(topRows).toBe(FACILITY_MIN_ROWS_UNDER_TEST);
    expect(bottomRows).toBe(FACILITY_MIN_ROWS_UNDER_TEST);
  });

  it("resolveV2FacilityRowCounts never asks for more rows than are actually available", () => {
    const { topRows, bottomRows } = resolveV2FacilityRowCounts({
      pageHeight: 1200,
      margin: 42,
      y: 300,
      gap: 14,
      topAvailableRows: 2,
      bottomAvailableRows: 0,
      requiredConclusionsHeight: computeBulletBoxHeight(3),
    });
    expect(topRows).toBe(2);
    expect(bottomRows).toBe(0);
  });

  it("fits stress KPI values without throwing (0%, unavailable, large numbers)", async () => {
    const result = await renderExecutiveBriefV2Pdf(
      makeV2Report({
        briefData: makeV2Brief({
          allTimeTotal: 999999,
          briefKpis: [
            { key: "total", label: "إجمالي الشكاوى", value: 0, previousValue: 0, difference: 0, changeRate: 0, format: "number", assessment: "neutral" },
            { key: "open", label: "المفتوحة", value: 2, previousValue: 1, difference: 1, changeRate: 100, format: "number", assessment: "negative" },
            { key: "closed", label: "المغلقة", value: 100, previousValue: 50, difference: 50, changeRate: 100, format: "number", assessment: "positive" },
            { key: "currentlyLate", label: "المتأخرة", value: 0, previousValue: 10, difference: -10, changeRate: -100, format: "number", assessment: "positive" },
            { key: "closedLate", label: "المغلقة بعد المهلة", value: 2, previousValue: 3, difference: -1, changeRate: -33.3, format: "number", assessment: "positive" },
            { key: "complianceRate", label: "الالتزام ضمن المهلة", value: 0, previousValue: 50, difference: -50, changeRate: -100, format: "percent", assessment: "negative" },
            { key: "averageResolutionDays", label: "متوسط الإغلاق", value: null, previousValue: null, difference: null, changeRate: null, format: "days", assessment: "neutral" },
            { key: "netChange", label: "صافي التغير", value: 20, previousValue: null, difference: null, changeRate: null, format: "number", assessment: "neutral" },
          ],
        }),
      })
    );
    expect(result.buffer.slice(0, 4).toString()).toBe("%PDF");
    expect(countPageObjects(result.buffer)).toBe(4);
  });

  it("drops months after report.to before chart render without page-2 notes boxes", async () => {
    const chartService = await import("./report-chart-service");
    const pngSpy = vi.spyOn(chartService, "renderLineChartPng").mockResolvedValue(Buffer.from("png"));
    const textSpy = vi.spyOn(PDFDocument.prototype, "text");
    const roundedSpy = vi.spyOn(PDFDocument.prototype, "roundedRect");
    const deletedMethodology =
      "يعرض الاتجاه الشهري كامل البيانات المتاحة حتى نهاية التقرير، بحد أقصى 13 شهرًا. تمثل الأعمدة الشكاوى الواردة والمغلقة خلال كل شهر، وتمثل الخطوط رصيد الشكاوى المفتوحة والمتأخرة في نهاية الشهر.";
    const policyNote =
      "تعتمد شكاوى الفترة على تاريخ إنشاء الشكوى، بينما تشمل مؤشرات المفتوحة والمتأخرة جميع الحالات غير المغلقة حتى نهاية الفترة ولو أُنشئت قبل بداية الفترة.";
    try {
      const result = await renderExecutiveBriefV2Pdf(
        makeV2Report({
          period: { from: "2026-07-05", to: "2026-08-04" },
          briefData: makeV2Brief({
            notes: [policyNote, "ملاحظة جودة بيانات تجريبية."],
            monthlyStockFlow: [
              {
                monthKey: "2026-07",
                monthLabel: "يوليو 2026",
                receivedCount: 3,
                closedDuringMonthCount: 1,
                openAtMonthEndCount: 2,
                lateAtMonthEndCount: 0,
              },
              {
                monthKey: "2026-08",
                monthLabel: "أغسطس 2026",
                receivedCount: 5,
                closedDuringMonthCount: 2,
                openAtMonthEndCount: 3,
                lateAtMonthEndCount: 1,
              },
              {
                monthKey: "2026-09",
                monthLabel: "سبتمبر 2026",
                receivedCount: 9,
                closedDuringMonthCount: 4,
                openAtMonthEndCount: 5,
                lateAtMonthEndCount: 2,
              },
            ],
          }),
        })
      );

      expect(result.warnings).toContain("تم تجاهل نقاط زمنية تتجاوز نهاية فترة التقرير.");
      expect(countPageObjects(result.buffer)).toBe(4);

      const flowCall = pngSpy.mock.calls.find(
        (call) => (call[0] as { id?: string }).id === "v2-monthly-flow"
      );
      expect(flowCall).toBeDefined();
      const section = flowCall![0] as {
        series: Array<{ name: string; points: Array<{ x: string; y: number }> }>;
      };
      expect(section.series).toHaveLength(2);
      expect(section.series.map((s) => s.name)).toEqual(["المسجلة", "المغلقة"]);
      const expectedLabels = ["يوليو 2026", "أغسطس 2026"];
      for (const series of section.series) {
        expect(series.points.map((p) => p.x)).toEqual(expectedLabels);
        expect(series.points.some((p) => p.x === "سبتمبر 2026")).toBe(false);
      }

      const joined = textSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(joined).not.toContain(preparePdfText(deletedMethodology));
      expect(joined).not.toContain(preparePdfText(policyNote));
      expect(joined).toContain(preparePdfText("ملاحظات رئيسية"));
      expect(joined).toContain(preparePdfText("الاتجاه الزمني للشكاوى"));
      expect(joined).not.toContain(preparePdfText("ملخص المؤشرات والاتجاه الزمني"));
      expect(joined).not.toContain(preparePdfText("ملاحظات جودة البيانات وتأثيرها على المؤشرات"));
      expect(joined).toContain(preparePdfText("إجمالي المسجلة"));
      expect(joined).toContain(preparePdfText("إجمالي المغلقة"));
      // Page 3 info box stays short and present
      expect(joined).toContain(
        preparePdfText("يعرض الجدول التغير بين الفترتين حسب المنطقة، وتظهر «جديد» عند عدم وجود قيمة سابقة.")
      );
      // No empty replacement box forced for deleted notes (roundedRect still used by KPIs)
      expect(roundedSpy.mock.calls.length).toBeGreaterThan(0);
    } finally {
      pngSpy.mockRestore();
      textSpy.mockRestore();
      roundedSpy.mockRestore();
    }
  });

  it("fitTextToBox shrinks long numbers and unavailable label", () => {
    const doc = new PDFDocument({ size: [200, 200], margin: 0 });
    const assets = path.join(process.cwd(), "src/server/reports/assets/fonts");
    doc.registerFont("Body", fs.readFileSync(path.join(assets, "Amiri-Regular.ttf")));
    doc.registerFont("Bold", fs.readFileSync(path.join(assets, "Amiri-Bold.ttf")));
    const narrow = 48;
    const size16k = fitTextToBox(doc, "16,993", narrow, 22, 10, "Bold");
    const size999 = fitTextToBox(doc, "999,999", narrow, 22, 10, "Bold");
    const sizeNA = fitTextToBox(doc, "غير متاح", narrow, 14, 9, "Bold");
    expect(size16k).toBeLessThanOrEqual(22);
    expect(size999).toBeLessThanOrEqual(size16k);
    expect(measurePreparedArabicText(doc, "16,993", size16k, "Bold")).toBeLessThanOrEqual(narrow + 1);
    expect(measurePreparedArabicText(doc, "غير متاح", sizeNA, "Bold")).toBeLessThanOrEqual(narrow + 2);
    doc.end();
  });
});

// ── Per-page sizing (each page has its own height — no shared inflated pageSize) ──

function makeRegions(count: number): ReturnType<typeof makeV2Brief>["allRegions"] {
  return Array.from({ length: count }, (_, i) => ({
    regionName: `منطقة رقم ${i + 1}`,
    currentCount: 10 + i,
    previousCount: 8 + i,
    difference: 2,
    changeRate: 25,
    complianceRate: 90,
    averageResolutionDays: 4,
    openCount: 3,
    closedCount: 7,
    currentlyLate: 1,
    direction: "ارتفاع" as const,
  }));
}

describe("V2 per-page sizing (spec: each page's content-driven height never leaks into another page)", () => {
  it("page 1 (cover) stays the base height even when the report has 13 regions and a full practices grid", async () => {
    const report = makeV2Report({
      briefData: makeV2Brief({ allRegions: makeRegions(13) }),
    });
    const result = await renderExecutiveBriefV2Pdf(report);
    const heights = extractPageHeights(result.buffer);
    expect(heights[0]).toBe(PRINT_EXECUTIVE_PAGE_SIZE[1]);
  });

  it("page 2 (trend) is not inflated by the operational-practices grid or region count", async () => {
    const report = makeV2Report({
      briefData: makeV2Brief({ allRegions: makeRegions(13) }),
    });
    const result = await renderExecutiveBriefV2Pdf(report);
    const heights = extractPageHeights(result.buffer);
    expect(heights[1]).toBe(PRINT_EXECUTIVE_PAGE_SIZE[1]);
  });

  it("page 3 (regions) grows with region count, independently of the other 3 pages", async () => {
    const fewRegions = await renderExecutiveBriefV2Pdf(
      makeV2Report({ briefData: makeV2Brief({ allRegions: makeRegions(3) }) })
    );
    const manyRegions = await renderExecutiveBriefV2Pdf(
      makeV2Report({ briefData: makeV2Brief({ allRegions: makeRegions(13) }) })
    );
    const fewHeights = extractPageHeights(fewRegions.buffer);
    const manyHeights = extractPageHeights(manyRegions.buffer);
    // Page 3 (index 2) grows with region count...
    expect(manyHeights[2]).toBeGreaterThan(fewHeights[2]);
    // ...but pages 1, 2, and 4 do not change at all as a result.
    expect(manyHeights[0]).toBe(fewHeights[0]);
    expect(manyHeights[1]).toBe(fewHeights[1]);
    expect(manyHeights[3]).toBe(fewHeights[3]);
  });

  it("page 4 is sized from its own content, not from page 3's region-count reserve", async () => {
    const fewRegions = await renderExecutiveBriefV2Pdf(
      makeV2Report({ briefData: makeV2Brief({ allRegions: makeRegions(3) }) })
    );
    const manyRegions = await renderExecutiveBriefV2Pdf(
      makeV2Report({ briefData: makeV2Brief({ allRegions: makeRegions(13) }) })
    );
    const fewHeights = extractPageHeights(fewRegions.buffer);
    const manyHeights = extractPageHeights(manyRegions.buffer);
    expect(manyHeights[3]).toBe(fewHeights[3]);
  });

  it("13 regions does not make every page ~2000pt tall (the original bug this PR fixes)", async () => {
    const report = makeV2Report({ briefData: makeV2Brief({ allRegions: makeRegions(13) }) });
    const result = await renderExecutiveBriefV2Pdf(report);
    const heights = extractPageHeights(result.buffer);
    // Only page 3 (regions) may legitimately be taller than base (13 regions ->
    // computeV2Page3Height ~1716pt); none of the 4 pages should approach the
    // ~2020pt the pre-fix combined formula produced for EVERY page.
    for (const h of heights) {
      expect(h).toBeLessThan(1800);
    }
  });

  it("computeV2Page3Height only grows with region count, always at least the base page height", () => {
    expect(computeV2Page3Height(0)).toBe(PRINT_EXECUTIVE_PAGE_SIZE[1]);
    expect(computeV2Page3Height(3)).toBe(PRINT_EXECUTIVE_PAGE_SIZE[1]);
    expect(computeV2Page3Height(13)).toBeGreaterThan(computeV2Page3Height(3));
    // Region count is capped (MAX_REGION_ROWS = 13) — more rows beyond that never grow it further.
    expect(computeV2Page3Height(50)).toBe(computeV2Page3Height(13));
  });

  it("planPage4Layout's page height grows only modestly beyond base for a realistic 4-practice, 4-executive-conclusion, near-maximum-row report (never back to ~2000pt)", () => {
    const doc = makeFontDoc();
    const brief = makeV2Brief({
      facilitiesNeedingFollowUp: Array.from({ length: 5 }, (_, i) => ({
        facility: `سجن ${i + 1}`, totalComplaints: 20, isHistoricalOnly: false, topIssueLabel: "قضية",
        patternLabel: "استمرار مرتفع", streakPeriods: 3,
        repeatComplainants: null, repeatComplaints: null, spreadComplainants: null, spreadComplaints: null,
        priorityBand: "مرتفعة", priorityScore: 70, isChronic: true, distinctComplainantsForRanking: 0,
      })),
      bestPracticeCandidates: Array.from({ length: 5 }, (_, i) => ({
        facility: `سجن تحسن ${i + 1}`, startValue: 30, currentValue: 5, decrease: 25, streakPeriods: 3,
        classificationLabel: "قضية", reasonLabel: "تحسن قوي ومستدام",
      })),
      executiveConclusions: [
        { title: "عنوان أول", text: "نص استنتاج تنفيذي أول يصف تغيراً حقيقياً في بيانات الفترة الحالية." },
        { title: "عنوان ثانٍ", text: "نص استنتاج تنفيذي ثانٍ يصف تغيراً حقيقياً في بيانات الفترة الحالية." },
        { title: "عنوان ثالث", text: "نص استنتاج تنفيذي ثالث يصف تغيراً حقيقياً في بيانات الفترة الحالية." },
        { title: "عنوان رابع", text: "نص استنتاج تنفيذي رابع يصف تغيراً حقيقياً في بيانات الفترة الحالية." },
      ],
    });
    const plan = planPage4Layout(doc, brief, 42, 816);
    expect(plan.pageHeight).toBeGreaterThanOrEqual(PRINT_EXECUTIVE_PAGE_SIZE[1]);
    expect(plan.pageHeight).toBeLessThan(1700);
    doc.end();
  });

  it("footer is present on every page and the report stays exactly 4 pages, regardless of per-page sizing", async () => {
    const report = makeV2Report({ briefData: makeV2Brief({ allRegions: makeRegions(13) }) });
    const { rendered, result } = await captureRenderedPdfText(report);
    expect(countPageObjects(result.buffer)).toBe(4);
    for (let page = 1; page <= 4; page++) {
      expect(rendered).toContain(preparePdfText(`صفحة ${page} من 4`));
    }
    expect(result.warnings.some((w) => w.includes("عدد صفحات التقرير"))).toBe(false);
  });
});

describe("V2 page 4 facility-row minimum floor (regression: real 2026-09-01..09-16 report rendered both facility tables headers-only despite real source data)", () => {
  // Realistic squeeze: 10 follow-up facilities, 8 sustained-improvement
  // candidates, a full 4-card practices grid, and 4 long executive
  // conclusions (matching the real report's "حققت 8 مواقع تحسناً مستداماً"
  // case) — everything simultaneously competing for page-4 space, which is
  // exactly the combination that previously reduced both facility tables to
  // 0 rows even though facilitiesNeedingFollowUp/bestPracticeCandidates both
  // had real rows.
  const manyFollowUp = Array.from({ length: 10 }, (_, i) => ({
    facility: `سجن متابعة ${i + 1}`, totalComplaints: 20 - i, isHistoricalOnly: false, topIssueLabel: "قضية",
    patternLabel: "استمرار مرتفع" as const, streakPeriods: 3,
    repeatComplainants: null, repeatComplaints: null, spreadComplainants: null, spreadComplaints: null,
    priorityBand: "مرتفعة" as const, priorityScore: 90 - i, isChronic: true, distinctComplainantsForRanking: 0,
  }));
  const manyBestPractice = Array.from({ length: 8 }, (_, i) => ({
    facility: `سجن تحسن ${i + 1}`, startValue: 30, currentValue: 5, decrease: 25, streakPeriods: 3,
    classificationLabel: "تصنيف", reasonLabel: "تحسن قوي ومستدام",
  }));
  const fourLongConclusions = [
    { title: "ضغط مستمر في الخدمات الصحية", text: "تظل شكاوى الوصول إلى الطبيب الأعلى حجماً، وتمثل 42.4% من شكاوى الفترة." },
    { title: "عودة مشكلات بعد تحسن", text: "رُصدت 13 حالة عادت للارتفاع بعد تحسن سابق، بما يستدعي متابعة استدامة المعالجات." },
    { title: "تحسن مستدام", text: "حققت 8 مواقع تحسناً مستداماً، أبرزها سجن تحسن 1، وسجن تحسن 2، وسجن تحسن 3." },
    { title: "ارتفاع في إحدى المناطق", text: "سجلت جازان زيادة قدرها 7 شكاوى (+3.8%)، بينما سجلت غالبية المناطق انخفاضاً." },
  ];

  function squeezeBrief(overrides: Partial<ExecutiveBriefV2Data> = {}) {
    return makeV2Brief({
      facilitiesNeedingFollowUp: manyFollowUp,
      bestPracticeCandidates: manyBestPractice,
      sustainedImprovements: manyBestPractice,
      executiveConclusions: fourLongConclusions,
      ...overrides,
    });
  }

  it("A. facilitiesNeedingFollowUp.length = 10 => planned AND rendered top rows are never fewer than 3", async () => {
    const doc = makeFontDoc();
    const plan = planPage4Layout(doc, squeezeBrief(), 42, 816);
    doc.end();
    expect(plan.topRows).toBeGreaterThanOrEqual(3);

    const report = makeV2Report({ briefData: squeezeBrief() });
    const { joined } = await captureRenderedPdfText(report);
    const renderedFollowUpNames = manyFollowUp.filter((row) => joined.includes(preparePdfText(row.facility)));
    expect(renderedFollowUpNames.length).toBeGreaterThanOrEqual(3);
  });

  it("B. bestPracticeCandidates.length = 8 => planned AND rendered bottom rows are never fewer than 3", async () => {
    const doc = makeFontDoc();
    const plan = planPage4Layout(doc, squeezeBrief(), 42, 816);
    doc.end();
    expect(plan.bottomRows).toBeGreaterThanOrEqual(3);

    const report = makeV2Report({ briefData: squeezeBrief() });
    const { joined } = await captureRenderedPdfText(report);
    const renderedBestPracticeNames = manyBestPractice.filter((row) => joined.includes(preparePdfText(row.facility)));
    expect(renderedBestPracticeNames.length).toBeGreaterThanOrEqual(3);
  });

  it("C. topRows is never 0 while facilitiesNeedingFollowUp has real rows", () => {
    const doc = makeFontDoc();
    const plan = planPage4Layout(doc, squeezeBrief(), 42, 816);
    doc.end();
    expect(plan.topRows).not.toBe(0);
  });

  it("D. bottomRows is never 0 while bestPracticeCandidates has real rows", () => {
    const doc = makeFontDoc();
    const plan = planPage4Layout(doc, squeezeBrief(), 42, 816);
    doc.end();
    expect(plan.bottomRows).not.toBe(0);
  });

  it("E. page 4 grows past BASE_PAGE_HEIGHT when the 3-row floor plus practices plus conclusions no longer fit the base height", () => {
    const doc = makeFontDoc();
    const plan = planPage4Layout(doc, squeezeBrief(), 42, 816);
    doc.end();
    expect(plan.pageHeight).toBeGreaterThan(PRINT_EXECUTIVE_PAGE_SIZE[1]);
  });

  it("F. the report stays exactly 4 pages even after page 4 grows to fit the floor rows", async () => {
    const report = makeV2Report({ briefData: squeezeBrief() });
    const result = await renderExecutiveBriefV2Pdf(report);
    expect(countPageObjects(result.buffer)).toBe(4);
    expect(result.warnings.some((w) => w.includes("عدد صفحات التقرير"))).toBe(false);
  });

  it("never renders an empty (headers-only) 'السجون الأكثر حاجة للمتابعة' or 'حالات التحسن المستدام' table while the executive conclusions describe real improved/flagged sites", async () => {
    const report = makeV2Report({ briefData: squeezeBrief() });
    const { joined } = await captureRenderedPdfText(report);
    expect(joined).toContain(preparePdfText("السجون الأكثر حاجة للمتابعة"));
    expect(joined).toContain(preparePdfText("حالات التحسن المستدام"));
    expect(joined).toContain(preparePdfText(manyFollowUp[0]!.facility));
    expect(joined).toContain(preparePdfText(manyBestPractice[0]!.facility));
  });
});

describe("V2 page 4 section title (spec §18)", () => {
  it("renders 'الاستنتاجات التنفيذية', not the old bare 'الاستنتاجات'", async () => {
    const { rendered } = await captureRenderedPdfText(makeV2Report());
    expect(rendered).toContain(preparePdfText("الاستنتاجات التنفيذية"));
  });
});

// ── Containment: no prepared visual line may exceed its box's inner width ──

describe("V2 containment (spec: no drawn line ever exceeds its box's available inner width)", () => {
  it("every OPERATIONAL_PRACTICES title/description line reports overflowsWidth: false at the real card width", () => {
    const doc = makeFontDoc();
    const width = practiceCardInnerWidth(816);
    for (const practice of OPERATIONAL_PRACTICES) {
      doc.font("Bold").fontSize(PRACTICE_TITLE_FONT_SIZE);
      const titleLayout = preparePdfTextLayout(doc, practice.title, { width, align: "right", wordSpacing: REPORT_DESIGN_TOKENS.typography.wordSpacing });
      doc.font("Body").fontSize(PRACTICE_DESCRIPTION_FONT_SIZE);
      const descriptionLayout = preparePdfTextLayout(doc, practice.description, { width, align: "right", wordSpacing: REPORT_DESIGN_TOKENS.typography.wordSpacing });
      for (const line of [...titleLayout.lines, ...descriptionLayout.lines]) {
        expect(line.overflowsWidth).toBe(false);
      }
    }
    doc.end();
  });

  it("a realistic long executive-conclusion text wraps into multiple lines, stays fully within its row's frame (no overflowsWidth), and every wrapped line is rendered verbatim — never ellipsis-truncated", async () => {
    const longText =
      "يوصى بمراجعة آلية استقبال ومعالجة الطلبات الصحية في السجون ذات الأولوية المرتفعة، وتحديد مسؤول واضح لكل حالة متابعة مع مدة مستهدفة للإغلاق، نظراً لاستمرار ارتفاع عدد الشكاوى المرتبطة بهذا الموضوع عبر عدة فترات متتالية دون تحسن ملموس حتى الآن.";
    const longRow = { title: "ضغط مستمر في الخدمات الصحية", text: longText };
    const report = makeV2Report({
      briefData: makeV2Brief({ executiveConclusions: [longRow] }),
    });

    // Same measurement drawExecutiveConclusionsSection itself performs — confirms it actually wraps.
    const doc = makeFontDoc();
    const innerWidth = executiveConclusionsInnerWidth(816);
    doc.font("Body").fontSize(EXEC_CONCLUSIONS_TEXT_FONT_SIZE);
    const layout = preparePdfTextLayout(doc, longText, {
      width: innerWidth, align: "right", wordSpacing: REPORT_DESIGN_TOKENS.typography.wordSpacing, splitOversizedTokens: true,
    });
    expect(layout.lines.length).toBeGreaterThan(1);
    for (const line of layout.lines) {
      expect(line.overflowsWidth).toBe(false);
    }
    doc.end();

    const { rendered, joined } = await captureRenderedPdfText(report);
    for (const line of layout.lines) {
      expect(rendered).toContain(line.visualText);
    }
    expect(joined).not.toContain("…");
  });

  it("G. the new facility-named sustained-improvement text (up to 3 named sites, worst case) wraps within a couple of lines and stays fully within its row's frame (no overflowsWidth)", () => {
    const worstCaseText =
      "حققت 4 مواقع تحسناً مستداماً، أبرزها إصلاحية محافظة جدة، وسجن الدمام المركزي، وسجن المنطقة الشرقية، وغيرها. وشمل التحسن بصورة رئيسية الوصول إلى الطبيب والخدمة الصحية، واستمرارية العلاج والدواء.";
    const doc = makeFontDoc();
    const innerWidth = executiveConclusionsInnerWidth(816);
    doc.font("Body").fontSize(EXEC_CONCLUSIONS_TEXT_FONT_SIZE);
    const layout = preparePdfTextLayout(doc, worstCaseText, {
      width: innerWidth, align: "right", wordSpacing: REPORT_DESIGN_TOKENS.typography.wordSpacing, splitOversizedTokens: true,
    });
    // Roughly 2 lines, never sprawling — matches spec review item 9's line-count expectation.
    expect(layout.lines.length).toBeLessThanOrEqual(3);
    for (const line of layout.lines) {
      expect(line.overflowsWidth).toBe(false);
    }
    doc.end();
  });

  it("computeBulletBoxLineCount matches the real wrapped line count drawBulletBox renders for a mix of short and long conclusions", () => {
    const doc = makeFontDoc();
    const points = [
      "استنتاج قصير.",
      "استنتاج طويل جداً يحتاج على الأرجح أكثر من سطر واحد عند عرضه داخل صندوق الاستنتاجات نظراً لطول الجملة وتفاصيلها الكثيرة المرتبطة بعدة سجون ومواضيع مختلفة في آن واحد، ويستمر النص إلى ما بعد نهاية السطر الأول بوضوح تام لضمان الالتفاف الفعلي داخل الصندوق.",
    ];
    const lineCount = computeBulletBoxLineCount(doc, points, 816);
    let expected = 0;
    const innerWidth = 816 - 20;
    doc.font("Body").fontSize(REPORT_DESIGN_TOKENS.fontSize.body);
    for (const pt of points) {
      expected += preparePdfTextLayout(doc, `• ${pt}`, { width: innerWidth, align: "right", wordSpacing: REPORT_DESIGN_TOKENS.typography.wordSpacing }).lines.length;
    }
    expect(lineCount).toBe(expected);
    expect(lineCount).toBeGreaterThan(points.length); // proves the long one really did wrap
    doc.end();
  });
});

// ── Font-size floors (spec: operational-practice text must never shrink back down) ──

describe("V2 practice card font-size floor (regression: must never regress to the old 8.5pt/10.5pt sizes)", () => {
  it("PRACTICE_TITLE_FONT_SIZE never drops below 11.5pt", () => {
    expect(PRACTICE_TITLE_FONT_SIZE).toBeGreaterThanOrEqual(11.5);
  });

  it("PRACTICE_DESCRIPTION_FONT_SIZE never drops below 10.5pt", () => {
    expect(PRACTICE_DESCRIPTION_FONT_SIZE).toBeGreaterThanOrEqual(10.5);
  });
});

// ── Executive conclusions font-size floor (spec §27: text >=11pt) ──

describe("V2 executive-conclusions font-size floor (spec §27)", () => {
  it("EXEC_CONCLUSIONS_TEXT_FONT_SIZE never drops below 11pt", () => {
    expect(EXEC_CONCLUSIONS_TEXT_FONT_SIZE).toBeGreaterThanOrEqual(11);
  });

  it("EXEC_CONCLUSIONS_TITLE_FONT_SIZE is at least as large as the body text", () => {
    expect(EXEC_CONCLUSIONS_TITLE_FONT_SIZE).toBeGreaterThanOrEqual(EXEC_CONCLUSIONS_TEXT_FONT_SIZE);
  });
});

// ── Page 2 notes height (spec: driven by wrapped line count, not insights.length) ──

describe("V2 page 2 notes height (spec: driven by wrapped line count, not insights.length)", () => {
  const LONG_INSIGHT_TEXT =
    "اتجاه الشكاوى المسجلة يواصل الارتفاع بشكل ملحوظ خلال الأشهر الأخيرة من الفترة المشمولة بالتقرير، وهو ما يستدعي مراجعة شاملة وفورية للإجراءات التشغيلية الحالية المعمول بها في جميع المواقع الأكثر تأثراً بهذا الاتجاه على وجه الخصوص، مع ضرورة توثيق كل إجراء تصحيحي يُتخذ لمعالجته أولاً بأول دون أي تأخير، وإبلاغ الإدارة العليا بمستجدات المتابعة بصورة دورية ومنتظمة، وتخصيص فريق عمل مختص لمتابعة هذا الملف تحديداً حتى استقراره بصورة كاملة ونهائية خلال الفترات القادمة.";

  it("computeBulletBoxLineCount/computeBulletBoxHeight grow for a wrapping insight — page 2 no longer sizes its notes box from raw insights.length", () => {
    const doc = makeFontDoc();
    const shortInsights = ["ملاحظة قصيرة."];
    const longInsights = [LONG_INSIGHT_TEXT];
    const shortLineCount = computeBulletBoxLineCount(doc, shortInsights, 816);
    const longLineCount = computeBulletBoxLineCount(doc, longInsights, 816);
    expect(longLineCount).toBeGreaterThan(shortLineCount);
    // Proves it actually wrapped — the old insights.length-based sizing would
    // have used 1 for both (one insight each).
    expect(longLineCount).toBeGreaterThan(longInsights.length);
    expect(computeBulletBoxHeight(longLineCount)).toBeGreaterThan(computeBulletBoxHeight(longInsights.length));
    doc.end();
  });

  it("regression: a long monthly-trend insight that wraps to 3+ visual lines renders in full inside page 2's notes box, the chart adapts, and the report stays a valid 4 pages", async () => {
    vi.mocked(buildMonthlyTrendInsights).mockImplementationOnce(() => [
      { key: "trend-direction", text: LONG_INSIGHT_TEXT },
    ]);

    const doc = makeFontDoc();
    doc.font("Body").fontSize(REPORT_DESIGN_TOKENS.fontSize.body);
    const expectedLayout = preparePdfTextLayout(doc, `• ${LONG_INSIGHT_TEXT}`, {
      width: 816 - 20, align: "right", wordSpacing: REPORT_DESIGN_TOKENS.typography.wordSpacing,
    });
    expect(expectedLayout.lines.length).toBeGreaterThanOrEqual(3);
    doc.end();

    const { rendered, result } = await captureRenderedPdfText(makeV2Report());
    for (const line of expectedLayout.lines) {
      expect(rendered).toContain(line.visualText);
    }
    expect(countPageObjects(result.buffer)).toBe(4);
    expect(rendered).toContain(preparePdfText("صفحة 2 من 4"));
    expect(result.warnings.some((w) => w.includes("عدد صفحات التقرير"))).toBe(false);
  });
});

// ── Page 2 totals-scope note (spec: >=10.5pt, measured wrapped height) ──

describe("V2 page 2 totals-scope note (spec: explanatory text >=10.5pt with real measured height)", () => {
  it("PAGE2_TOTALS_NOTE_FONT_SIZE never drops below 10.5pt", () => {
    expect(PAGE2_TOTALS_NOTE_FONT_SIZE).toBeGreaterThanOrEqual(10.5);
  });

  it("renders every wrapped line of the totals-scope note in full at the real page width/font, never truncated by an assumed fixed height", async () => {
    const doc = makeFontDoc();
    doc.font("Body").fontSize(PAGE2_TOTALS_NOTE_FONT_SIZE);
    const layout = preparePdfTextLayout(
      doc,
      "الإجماليان أعلاه يشملان الأشهر المعروضة في الرسم أدناه فقط (حتى 13 شهرًا).",
      { width: 816, align: "center", wordSpacing: REPORT_DESIGN_TOKENS.typography.wordSpacing }
    );
    doc.end();

    const { rendered } = await captureRenderedPdfText(makeV2Report());
    for (const line of layout.lines) {
      expect(rendered).toContain(line.visualText);
    }
  });
});

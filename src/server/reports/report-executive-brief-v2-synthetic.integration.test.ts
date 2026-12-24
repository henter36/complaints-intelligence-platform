// @vitest-environment node
// Always-on V2 acceptance regression. Only generated data in a migrated temporary SQLite DB.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ComplaintStatus, PrismaClient, ReportType } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runPrismaMigrateDeploy } from "../../../scripts/lib/prisma-cli-runner";
import { normalizeFacilityName } from "../facilities/facility-name";
import { buildReportData, isExecutiveBriefV2Data } from "./report-data-service";
import { renderExecutiveBriefV2Pdf } from "./report-executive-brief-v2-pdf-service";
import type { ReportRequest } from "./report-definition-service";

const holder = vi.hoisted(() => ({ client: null as PrismaClient | null }));
vi.mock("@/lib/db", () => ({
  db: {
    get complaint() { return holder.client!.complaint; },
    get classification() { return holder.client!.classification; },
    get complaintStatusHistory() { return holder.client!.complaintStatusHistory; },
    $queryRaw(...args: Parameters<PrismaClient["$queryRaw"]>) {
      return holder.client!.$queryRaw(...args);
    },
  },
}));

const DAY = 86_400_000;
const NOW = new Date("2026-08-05T12:00:00.000Z");
const CURRENT_START = new Date("2026-07-26T00:00:00.000Z").getTime();
const REQUEST: ReportRequest = {
  type: ReportType.EXECUTIVE_SUMMARY,
  filters: { from: "2026-07-26", to: "2026-08-02" },
  options: {
    includeComparison: true, includeCharts: true,
    includeDetailedRows: false, includeSensitiveFields: false,
    reportMode: "PRINT_EXECUTIVE_BRIEF_V2", comparisonMode: "PREVIOUS_EQUIVALENT_PERIOD",
  },
};

const FIXTURES = [
  { facility: "سجن اصطناعي متحسن", region: "منطقة الرياض", topic: "الرعاية الصحية التجريبية", counts: [16,17,18,19,20,21,25,22,18,14,10,6,4] },
  { facility: "سجن اصطناعي متصاعد", region: "منطقة مكة المكرمة", topic: "الإعاشة التجريبية", counts: [3,4,5,7,8,10,12,14,17,20,23,26,30] },
  { facility: "سجن اصطناعي مستقر", region: "المنطقة الشرقية", topic: "الإعاشة التجريبية", counts: Array<number>(13).fill(12) },
];

async function seedSyntheticComplaints(client: PrismaClient): Promise<void> {
  const category = await client.category.create({ data: { nameAr: "فئة اختبار اصطناعية", nameEn: "Synthetic category", isActive: true } });
  const topics = [...new Set(FIXTURES.map((fixture) => fixture.topic))];
  const classifications = await Promise.all(topics.map((nameAr) => client.classification.create({
    data: { categoryId: category.id, nameAr, nameEn: nameAr, isActive: true },
  })));
  const classificationIds = new Map(classifications.map((classification) => [classification.nameAr, classification.id]));

  for (const [facilityIndex, fixture] of FIXTURES.entries()) {
    const rows = fixture.counts.flatMap((count, period) => Array.from({ length: count }, (_, index) => {
      const date = new Date(CURRENT_START - (fixture.counts.length - 1 - period) * 8 * DAY + (index % 6) * DAY);
      return {
        externalId: `SYN-${facilityIndex}-${period}-${index}`,
        subject: "شكوى اصطناعية لاختبار التقرير",
        region: fixture.region, facility: fixture.facility,
        facilityNormalizedName: normalizeFacilityName(fixture.facility),
        categoryId: category.id, classificationId: classificationIds.get(fixture.topic)!,
        department: "قسم اصطناعي",
        complainantIdentifier: `SYN-${facilityIndex}-${index % 5}`,
        complainantName: "اسم اصطناعي",
        complaintDate: index % 7 === 0 ? null : date,
        receivedAt: date, status: ComplaintStatus.OPEN,
      };
    }));
    await client.complaint.createMany({ data: rows });
  }
}

let tempDir: string | undefined;
let report: Awaited<ReturnType<typeof buildReportData>>;
let pdf: Awaited<ReturnType<typeof renderExecutiveBriefV2Pdf>>;

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "cip-v2-synthetic-"));
  const url = `file:${join(tempDir, "synthetic.db")}`;
  runPrismaMigrateDeploy(url);
  holder.client = new PrismaClient({ datasources: { db: { url } } });
  await seedSyntheticComplaints(holder.client);
  report = await buildReportData(REQUEST, "run", NOW);
  pdf = await renderExecutiveBriefV2Pdf(report);
}, 60_000);

afterAll(async () => {
  try {
    await holder.client?.$disconnect();
  } finally {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
});

function briefData(data = report) {
  if (!data.briefData || !isExecutiveBriefV2Data(data.briefData)) throw new Error("Expected V2 report data");
  return data.briefData;
}

describe("PRINT_EXECUTIVE_BRIEF_V2 synthetic SQLite end-to-end", () => {
  it("reconciles both periods across the comparison, period metrics and region sum", () => {
    const brief = briefData();
    expect(report.comparisonData?.currentTotal).toBe(46);
    expect(report.comparisonData?.previousTotal).toBe(44);
    expect(brief.periodMetrics?.current.receivedDuringPeriod).toBe(46);
    expect(brief.periodMetrics?.previous?.receivedDuringPeriod).toBe(44);
    expect(brief.allRegions.reduce((sum, region) => sum + region.currentCount, 0)).toBe(46);
  });

  it("preserves repeat and spread figures separately and genuine sustained improvement", () => {
    const brief = briefData();
    const rising = brief.facilitiesNeedingFollowUp?.find((row) => row.facility === FIXTURES[1].facility);
    expect(rising).toMatchObject({ totalComplaints: 30, repeatComplainants: 5, spreadComplainants: 5, spreadComplaints: 30 });
    expect(rising!.repeatComplaints).toBeGreaterThan(30);
    expect(brief.sustainedImprovements).toEqual(expect.arrayContaining([
      expect.objectContaining({ facility: FIXTURES[0].facility, startValue: 22, currentValue: 4, decrease: 18 }),
    ]));
    const improving = brief.facilitiesNeedingFollowUp?.find((row) => row.facility === FIXTURES[0].facility);
    expect(improving).toMatchObject({ totalComplaints: 4, repeatComplainants: 5 });
    expect(improving!.repeatComplaints).toBeGreaterThan(4);
  });

  it("renders a valid four-page PDF from the actual data service, including a region-filtered report", async () => {
    const scoped = await buildReportData({ ...REQUEST, filters: { ...REQUEST.filters, region: FIXTURES[0].region } }, "run", NOW);
    expect(scoped.comparisonData?.currentTotal).toBe(4);
    expect(briefData(scoped).facilitiesNeedingFollowUp?.map((row) => row.facility)).toEqual([FIXTURES[0].facility]);
    const scopedPdf = await renderExecutiveBriefV2Pdf(scoped);
    for (const result of [pdf, scopedPdf]) {
      expect(result.buffer.subarray(0, 4).toString()).toBe("%PDF");
      expect((result.buffer.toString("binary").match(/\/Type\s*\/Page\s*\/Parent/g) ?? []).length).toBe(4);
      expect(result.warnings.some((warning) => warning.includes("عدد صفحات التقرير"))).toBe(false);
    }
  }, 60_000);
});

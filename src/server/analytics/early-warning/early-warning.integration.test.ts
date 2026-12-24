// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient, FacilityStatus } from "@prisma/client";
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { runPrismaMigrateDeploy } from "../../../../scripts/lib/prisma-cli-runner";
import { normalizeFacilityName } from "@/server/facilities/facility-name";
import { listComplaints } from "@/server/complaints/complaint-query-service";
import { warningDrillthrough, warningPeriods } from "@/lib/analytics/early-warning";
import { loadEarlyWarningSnapshot, parseWarningScope } from "./early-warning-service";
import { renderEarlyWarningPdf } from "./early-warning-pdf";

const holder = vi.hoisted(() => ({ client: null as PrismaClient | null }));
vi.mock("@/lib/db", () => ({
  db: {
    get complaint() { return holder.client!.complaint; },
    get $transaction() { return holder.client!.$transaction.bind(holder.client!); },
  },
}));

const now = new Date("2024-07-03T11:00:00Z");
const periods = warningPeriods("2024-06-30", 7);
const query = (extra: Record<string, string> = {}) => new URLSearchParams({ end: "2024-06-30", days: "7", ...extra });
let dir: string;
let topicId: string;
let firstId: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "cip-early-warning-"));
  const url = `file:${join(dir, "test.db")}`;
  runPrismaMigrateDeploy(url);
  const db = new PrismaClient({ datasources: { db: { url } } });
  holder.client = db;
  const category = await db.category.create({ data: { nameAr: "خدمات اختبارية" } });
  const topic = await db.classification.create({ data: { nameAr: "الرعاية الصحية", categoryId: category.id } });
  topicId = topic.id;
  const sites = await Promise.all(["ألف", "باء", "جيم", "دال", "هاء"].map((suffix, i) => {
    const name = "سجن اختبار " + suffix;
    return db.facility.create({ data: { name, normalizedName: normalizeFacilityName(name)!,
      region: i === 2 ? "مكة" : "الرياض", ...(i === 4 ? { status: FacilityStatus.CLOSED, closedAt: new Date("2024-06-28T10:00:00Z") } : {}) } });
  }));
  firstId = sites[0]!.id;
  const rows = sites.flatMap((site, s) => periods.flatMap((period, p) => {
    if (s === 3 && p === 1) return [];
    const date = new Date(period.to + "T23:59:59.999Z");
    const count = p === 5 ? 8 : 1;
    return Array.from({ length: count + 12 }, (_, i) => ({
      externalId: `synthetic-${s}-${p}-${i}`, subject: "اختبار اصطناعي", facility: site.name + " ",
      facilityNormalizedName: site.normalizedName, region: "منطقة مصدر غير معيارية",
      classificationId: i < count ? topic.id : null,
      complaintDate: i === 0 ? null : date,
      receivedAt: i === 0 ? date : new Date("2024-07-02T10:00:00Z"),
      isRepeated: i === 1,
    }));
  }));
  const base = rows[0]!;
  const current = new Date("2024-06-30T23:59:59.999Z");
  await db.complaint.createMany({ data: [
    ...rows,
    { ...base, externalId: "technical", complaintDate: current, receivedAt: current, isPotentialDuplicate: true },
    { ...base, externalId: "linked", complaintDate: current, receivedAt: current, duplicateOfId: "synthetic-0-5-0" },
    { ...base, externalId: "deleted", complaintDate: current, receivedAt: current, isDeleted: true },
    { ...base, externalId: "outside-effective-date", complaintDate: new Date("2024-07-01"), receivedAt: current },
    { ...base, externalId: "unregistered", complaintDate: current, receivedAt: current, facility: "غير مسجل", facilityNormalizedName: "unknown-site" },
  ] });
}, 60_000);

afterAll(async () => {
  await holder.client?.$disconnect();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("early warnings on migrated SQLite", () => {
  it("reconciles alerts, every period of the explorer, scope, spread, missing data and a real PDF", async () => {
    const data = await loadEarlyWarningSnapshot(query(), now);
    expect(data).toMatchObject({ totalSites: 5, assessedSites: 3, affectedSites: 3 });
    expect(data.alerts).toHaveLength(3);
    expect(data.spread[0]).toMatchObject({ classificationId: topicId, currentTotal: 24 });
    expect(data.spread[0]?.sites).toHaveLength(3);
    const alert = data.alerts.find(a => a.id === firstId)!;
    expect(alert).toMatchObject({ counts: [1, 1, 1, 1, 1, 8], current: 8, region: "منطقة الرياض", baselineMedian: 1, currentShare: 40 });
    for (const [index, period] of periods.entries()) {
      const result = await listComplaints(new URLSearchParams(warningDrillthrough(alert, period)));
      expect(result.pagination.total).toBe(alert.counts[index]);
    }
    expect(data.coverage.filter(c => c.status !== "OBSERVED").map(c => c.status).sort((a, b) => a.localeCompare(b))).toEqual(["NO_ACTIVITY", "SITE_UNAVAILABLE"]);
    const scoped = await loadEarlyWarningSnapshot(query({ region: "منطقة الرياض", facilityId: firstId }), now);
    expect(scoped.alerts).toEqual([alert]);
    expect(scoped.spread).toEqual([]);
    const pdf = await renderEarlyWarningPdf(data);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(4000);
    if (process.env.EARLY_WARNING_PDF_REVIEW_PATH) writeFileSync(process.env.EARLY_WARNING_PDF_REVIEW_PATH, pdf);
    // The exact same input, database and time produce the same findings for UI and export.
    expect(await loadEarlyWarningSnapshot(query(), now)).toEqual(data);
  });

  it("rejects future, partial-day, invalid and unequal windows", () => {
    for (const params of [query({ end: "2024-07-03" }), query({ end: "2024-02-31" }), query({ days: "15" })]) {
      expect(() => parseWarningScope(params, now)).toThrow("اختر تاريخ");
    }
    expect(parseWarningScope(new URLSearchParams(), now)).toMatchObject({ end: "2024-07-02", days: 14 });
  });

  it("handles a large classified dataset without changing the warning from stable background volume", async () => {
    const db = holder.client!;
    const first = await db.facility.findUniqueOrThrow({ where: { id: firstId } });
    await db.complaint.createMany({ data: Array.from({ length: 10_000 }, (_, i) => {
      const date = new Date(periods[i % 6]!.from + "T08:00:00Z");
      return { externalId: "volume-" + i, subject: "اختبار الحجم", facility: first.name, facilityNormalizedName: first.normalizedName, complaintDate: date, receivedAt: date };
    }) });
    const start = performance.now();
    const snapshot = await loadEarlyWarningSnapshot(query({ facilityId: firstId }), now);
    expect(snapshot.alerts[0]).toMatchObject({ counts: [1, 1, 1, 1, 1, 8] });
    expect(performance.now() - start).toBeLessThan(15_000);
  }, 30_000);
});

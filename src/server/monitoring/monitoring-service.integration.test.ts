// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient, FacilityStatus, ComplaintStatus } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runPrismaMigrateDeploy } from "../../../scripts/lib/prisma-cli-runner";
import { normalizeFacilityName } from "@/server/facilities/facility-name";
import { listComplaints } from "@/server/complaints/complaint-query-service";
import { seed } from "../../../prisma/seed";
import {
  createMonitoringCase, getMonitoringDetail, listMonitoringCases, updateMonitoringCase, getMonitoringOptions,
} from "./monitoring-service";
import { renderMonitoringPdf } from "./monitoring-pdf";

const holder = vi.hoisted(() => ({ client: null as PrismaClient | null }));
vi.mock("@/lib/db", () => ({
  db: {
    get complaint() { return holder.client!.complaint; },
    get monitoringCase() { return holder.client!.monitoringCase; },
    get facility() { return holder.client!.facility; },
    get classification() { return holder.client!.classification; },
    get $transaction() { return holder.client!.$transaction.bind(holder.client!); },
  },
}));

let dir: string;
let facilityId: string;
let classificationId: string;
const NOW = new Date("2024-07-13T00:00:00Z");
const facility = "سجن اختبار المتابعة";
const classification = "تصنيف اختبار";
const input = () => ({
  title: "متابعة اختبار اصطناعي", facilityId, classificationId,
  intervention: "تدخل اختباري", interventionDate: "2024-06-01",
  reference: "TEST-1", notes: "ملاحظات اصطناعية", periodDays: 7,
  coverageFrom: "2024-05-11", coverageThrough: "2024-06-29",
});

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "cip-monitoring-"));
  const url = `file:${join(dir, "test.db")}`;
  runPrismaMigrateDeploy(url);
  const db = new PrismaClient({ datasources: { db: { url } } });
  holder.client = db;
  const [unit, other, category] = await Promise.all([
    db.facility.create({ data: { name: facility, normalizedName: normalizeFacilityName(facility)!, region: "الرياض" } }),
    db.facility.create({ data: { name: "سجن آخر", normalizedName: normalizeFacilityName("سجن آخر")!, region: "الرياض" } }),
    db.category.create({ data: { nameAr: "فئة اختبار" } }),
  ]);
  facilityId = unit.id;
  const [topic, otherTopic] = await Promise.all([
    db.classification.create({ data: { nameAr: classification, categoryId: category.id } }),
    db.classification.create({ data: { nameAr: "تصنيف آخر", categoryId: category.id } }),
  ]);
  classificationId = topic.id;
  const days = ["2024-05-11", "2024-05-18", "2024-05-25", "2024-06-02", "2024-06-09", "2024-06-16", "2024-06-23"];
  const counts = [12, 12, 12, 6, 5, 4, 13];
  const base = { subject: "اصطناعية", facility, facilityNormalizedName: unit.normalizedName, region: "الرياض", classificationId };
  const rows = days.flatMap((day, index) => Array.from({ length: counts[index]! }, (_, i) => ({
    ...base, externalId: `test-${index}-${i}`,
    complaintDate: i === 0 ? null : new Date(day + "T00:00:00Z"),
    receivedAt: new Date(i === 0 ? day + "T23:59:59Z" : "2024-07-12T00:00:00Z"),
    status: i === 1 ? ComplaintStatus.CLOSED : ComplaintStatus.OPEN,
  })));
  const d = new Date("2024-06-02T00:00:00Z");
  await db.complaint.createMany({ data: [
    ...rows,
    { ...base, externalId: "intervention-day", receivedAt: new Date("2024-06-01T00:00:00Z"), complaintDate: null },
    { ...base, externalId: "deleted", receivedAt: d, complaintDate: d, isDeleted: true },
    { ...base, externalId: "other-scope", facility: other.name, facilityNormalizedName: other.normalizedName, receivedAt: d, complaintDate: d },
    { ...base, externalId: "other-class", classificationId: otherTopic.id, receivedAt: d, complaintDate: d },
  ] });
}, 60_000);

afterAll(async () => {
  await holder.client?.$disconnect();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("monitoring, migrated SQLite", () => {
  it("reconciles period counts with drillthrough and creates a real PDF", async () => {
    const record = await createMonitoringCase(input(), "tester");
    const detail = await getMonitoringDetail(record.id, NOW);
    expect(detail.impact).toMatchObject({ status: "RELAPSE", baselineAverage: 12, latestCount: 13, completedAfter: 4 });
    expect(detail.impact.periods.map(p => p.count)).toEqual([12, 12, 12, 6, 5, 4, 13, null, null]);
    for (const period of detail.impact.periods.filter(p => p.count !== null)) {
      const result = await listComplaints(new URLSearchParams({ facility, classificationId, from: period.from, to: period.to }));
      expect(result.pagination.total).toBe(period.count);
    }
    const pdf = await renderMonitoringPdf(detail);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(4000);
    // Compact fixture should not gain a blank page from footer drawing.
    expect(pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
    if (process.env.MONITORING_PDF_REVIEW_PATH) writeFileSync(process.env.MONITORING_PDF_REVIEW_PATH, pdf);
  });

  it("requires confirmed coverage, guards scope and stale updates, and archives without changing complaints", async () => {
    const db = holder.client!;
    const total = await db.complaint.count();
    const { facilityId: _facility, classificationId: _classification, ...fields } = input();
    const record = await createMonitoringCase({ ...input(), coverageFrom: null, coverageThrough: null }, "tester");
    expect((await getMonitoringDetail(record.id, NOW)).impact.status).toBe("INSUFFICIENT_BASELINE");
    await expect(createMonitoringCase({ ...input(), facilityId: "not-a-facility" }, "tester")).rejects.toMatchObject({ code: "INVALID_SCOPE" });
    await expect(createMonitoringCase({ ...input(), intervention: null }, "tester")).rejects.toMatchObject({ code: "INTERVENTION_INCOMPLETE" });
    await expect(createMonitoringCase({ ...input(), coverageThrough: "2999-01-01" }, "tester")).rejects.toMatchObject({ code: "INVALID_COVERAGE" });
    const next = await updateMonitoringCase(record.id, { ...fields, version: record.version, archived: true, coverageThrough: "2024-07-06" }, "tester");
    expect(next).toMatchObject({ archived: true, version: 2 });
    expect((await getMonitoringDetail(record.id, NOW)).impact.periods[7]).toMatchObject({ count: 0, coverage: "MEASURABLE" });
    await expect(updateMonitoringCase(record.id, { ...fields, version: record.version, archived: false }, "tester")).rejects.toMatchObject({ status: 409 });
    expect((await listMonitoringCases(new URLSearchParams({ archived: "true", facilityId }))).records.map(r => r.id)).toContain(record.id);
    expect((await listMonitoringCases(new URLSearchParams())).records.map(r => r.id)).not.toContain(record.id);
    expect(await db.auditLog.count({ where: { entityId: record.id, entityType: "MonitoringCase" } })).toBe(2);
    await expect(seed(db)).rejects.toThrow("monitoring records exist");
    expect(await db.complaint.count()).toBe(total);
  });

  it("never measures a partial facility-closure period and excludes inactive scope from options", async () => {
    const db = holder.client!;
    const record = await createMonitoringCase(input(), "tester");
    await db.facility.update({ where: { id: facilityId }, data: { status: FacilityStatus.CLOSED, closedAt: new Date("2024-06-07T09:00:00Z") } });
    try {
      const impact = (await getMonitoringDetail(record.id, NOW)).impact;
      expect(impact.periods[3]).toMatchObject({ coverage: "FACILITY_UNAVAILABLE", count: null });
      expect(impact.status).toBe("AWAITING_MEASUREMENT");
      expect((await getMonitoringOptions()).facilities.map(f => f.id)).not.toContain(facilityId);
    } finally {
      await db.facility.update({ where: { id: facilityId }, data: { status: FacilityStatus.ACTIVE, closedAt: null } });
    }
  });
});

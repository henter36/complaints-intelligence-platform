// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient, FacilityStatus } from "@prisma/client";
import { beforeAll, afterAll, expect, it, vi } from "vitest";
import { runPrismaMigrateDeploy } from "../../../../scripts/lib/prisma-cli-runner";
import { normalizeFacilityName } from "@/server/facilities/facility-name";
import { listComplaints } from "@/server/complaints/complaint-query-service";
import { driverDrillthrough, type DriverNode } from "@/lib/analytics/change-drivers";
import { loadChangeDriversSnapshot } from "./change-drivers-service";
import { renderChangeDriversPdf } from "./change-drivers-pdf";

const holder = vi.hoisted(() => ({ client: null as PrismaClient | null }));
vi.mock("@/lib/db", () => ({
  db: {
    get complaint() { return holder.client!.complaint; },
    get $transaction() { return holder.client!.$transaction.bind(holder.client!); },
  },
}));
const NOW = new Date("2025-07-03T00:00:00Z");
const query = (more: Record<string, string> = {}) => new URLSearchParams({ end: "2025-06-30", days: "7", ...more });
let dir: string;
let facilityId: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "cip-drivers-"));
  const url = `file:${join(dir, "test.db")}`;
  runPrismaMigrateDeploy(url);
  const db = new PrismaClient({ datasources: { db: { url } } });
  holder.client = db;
  const name = "سجن اختبار المساهمات";
  const site = await db.facility.create({ data: { name, normalizedName: normalizeFacilityName(name)!, region: "الرياض" } });
  facilityId = site.id;
  const closed = await db.facility.create({ data: { name: "سجن مغلق للاختبار", normalizedName: normalizeFacilityName("سجن مغلق للاختبار")!,
    region: "مكة", status: FacilityStatus.CLOSED, closedAt: new Date("2025-06-24T05:00:00Z") } });
  const category = await db.category.create({ data: { nameAr: "صحة اختبارية" } });
  const topic = await db.classification.create({ data: { nameAr: "مواعيد", categoryId: category.id } });
  const previous = new Date("2025-06-23T23:59:59.999Z"), current = new Date("2025-06-30T23:59:59.999Z");
  const base = { subject: "اصطناعية", facility: name + " ", facilityNormalizedName: site.normalizedName, region: "مكة", classificationId: topic.id };
  const rows = [
    ...Array.from({ length: 8 }, (_, i) => ({ ...base, externalId: "down-" + i, complaintDate: previous, receivedAt: current, wingCode: " 2 " })),
    ...Array.from({ length: 8 }, (_, i) => ({ ...base, externalId: "up-" + i, complaintDate: i === 0 ? null : current, receivedAt: current, wingCode: "1", isRepeated: i === 0 })),
    { ...base, externalId: "unc", complaintDate: current, receivedAt: current, classificationId: null, wingCode: "\t " },
    { ...base, externalId: "closed", complaintDate: previous, receivedAt: current, facility: closed.name, facilityNormalizedName: closed.normalizedName, region: "مكة" },
    { ...base, externalId: "unknown", complaintDate: current, receivedAt: current, facility: "غير مسجل", facilityNormalizedName: "unknown", region: "منطقة الرياض", classificationId: null },
    { ...base, externalId: "technical", complaintDate: current, receivedAt: current, isPotentialDuplicate: true },
    { ...base, externalId: "linked", complaintDate: current, receivedAt: current, duplicateOfId: "up-1" },
    { ...base, externalId: "deleted", complaintDate: current, receivedAt: current, isDeleted: true },
    { ...base, externalId: "out", complaintDate: new Date("2025-07-01"), receivedAt: current },
  ];
  await db.complaint.createMany({ data: rows });
}, 60_000);

afterAll(async () => {
  await holder.client?.$disconnect();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function descendants(nodes: DriverNode[]): DriverNode[] { return nodes.flatMap(node => [node, ...descendants(node.children)]); }

it("reconciles both periods, known and residual sites, every actionable node and PDF", async () => {
  const data = await loadChangeDriversSnapshot(query(), NOW);
  expect(data.totals).toEqual({ previous: 9, current: 10, delta: 1, increase: 10, decrease: 9 });
  expect(data.unregistered.current).toBe(1);
  expect(data.unclassified.current).toBe(2);
  expect(data.unspecifiedWing.current).toBe(2);
  for (const [index, period] of data.periods.entries()) {
    const all = await listComplaints(new URLSearchParams({ ...period, excludeTechnicalDuplicates: "true" }));
    expect(all.pagination.total).toBe(index ? data.totals.current : data.totals.previous);
    for (const node of descendants(data.tree)) {
      const drill = driverDrillthrough(node, period);
      if (drill) {
        const rows = await listComplaints(new URLSearchParams(drill));
        expect(rows.pagination.total).toBe(index ? node.current : node.previous);
      }
    }
  }
  const riyadh = await loadChangeDriversSnapshot(query({ region: "منطقة الرياض" }), NOW);
  expect(riyadh.totals).toMatchObject({ previous: 8, current: 10 });
  const selected = await loadChangeDriversSnapshot(query({ facilityId }), NOW);
  expect(selected.totals).toMatchObject({ previous: 8, current: 9, increase: 9, decrease: 8 });
  expect(descendants(data.tree).some(node => node.unavailable)).toBe(true);
  expect((await loadChangeDriversSnapshot(query({ facilityId: "not-found" }), NOW)).totals.current).toBe(0);
  const pdf = await renderChangeDriversPdf(data);
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  if (process.env.DRIVERS_REVIEW_PDF) writeFileSync(process.env.DRIVERS_REVIEW_PDF, pdf);
  expect(await loadChangeDriversSnapshot(query(), NOW)).toEqual(data);
}, 30_000);

it("counts a large stable background without inflating net change", async () => {
  const db = holder.client!;
  const site = await db.facility.findUniqueOrThrow({ where: { id: facilityId } });
  await db.complaint.createMany({ data: Array.from({ length: 10_000 }, (_, i) => {
    const date = new Date(i % 2 ? "2025-06-23T10:00:00Z" : "2025-06-30T10:00:00Z");
    return { externalId: "volume-" + i, subject: "اصطناعية", facility: site.name, facilityNormalizedName: site.normalizedName,
      complaintDate: date, receivedAt: date, wingCode: "اختبار الحجم" };
  }) });
  const start = performance.now();
  const data = await loadChangeDriversSnapshot(query({ facilityId }), NOW);
  expect(data.totals).toEqual({ previous: 5008, current: 5009, delta: 1, increase: 9, decrease: 8 });
  expect(performance.now() - start).toBeLessThan(15_000);
}, 30_000);

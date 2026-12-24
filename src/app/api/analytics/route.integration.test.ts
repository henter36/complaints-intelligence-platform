// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { runPrismaMigrateDeploy } from "../../../../scripts/lib/prisma-cli-runner";
import { isAnalyticsData } from "@/lib/analytics/analytics-api-contract";
import { GET } from "./route";

const holder = vi.hoisted(() => ({ client: null as PrismaClient | null }));
vi.mock("@/lib/db", () => ({
  db: {
    get complaint() { return holder.client!.complaint; },
    get facility() { return holder.client!.facility; },
  },
}));
vi.mock("@/server/auth/auth-guard", () => ({
  requireAdminApiSession: vi.fn().mockResolvedValue({ id: "test-admin" }),
  mapAuthError: vi.fn().mockReturnValue(null),
}));

let dir: string;
let classificationId: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "cip-analytics-contract-"));
  const url = `file:${join(dir, "test.db")}`;
  runPrismaMigrateDeploy(url);
  const client = new PrismaClient({ datasources: { db: { url } } });
  holder.client = client;
  const category = await client.category.create({ data: { nameAr: "فئة اختبار" } });
  const classification = await client.classification.create({ data: { nameAr: "تصنيف اختبار", categoryId: category.id } });
  classificationId = classification.id;
  const date = new Date("2026-07-02T10:00:00Z");
  const base = { subject: "شكوى اصطناعية", receivedAt: date, complaintDate: date, facility: "سجن اختبار" };
  await client.complaint.createMany({ data: [
    { ...base, externalId: "synthetic-1", region: "الرياض", department: "إدارة أ", categoryId: category.id, classificationId },
    { ...base, externalId: "synthetic-2", region: "منطقة الرياض", department: "إدارة ب", categoryId: category.id, classificationId },
    { ...base, externalId: "synthetic-3", region: "الرياض", department: "إدارة أ", classificationId: null },
    { ...base, externalId: "synthetic-4", region: null, department: null, classificationId: null },
  ] });
}, 60_000);

afterAll(async () => {
  await holder.client?.$disconnect();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

it.each(["", "?from=2026-07-01&to=2026-07-07"])("accepts the actual JSON response with classified and unclassified complaints (%s)", async (query) => {
  const response = await GET(new NextRequest(`http://localhost/api/analytics${query}`));
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(isAnalyticsData(body)).toBe(true);
  if (!isAnalyticsData(body)) throw new Error("Analytics response violates its client contract");
  expect(body.totalCount).toBe(4);
  expect(body.crossTabs.classificationByRegion).toEqual(expect.arrayContaining([
    { classificationId, classification: "فئة اختبار / تصنيف اختبار", group: "منطقة الرياض", count: 2 },
    { classificationId: null, classification: "غير مصنف", group: "منطقة الرياض", count: 1 },
    { classificationId: null, classification: "غير مصنف", group: "غير محدد", count: 1 },
  ]));
  expect(body.crossTabs.classificationByDepartment).toEqual(expect.arrayContaining([
    { classificationId: null, classification: "غير مصنف", group: "إدارة أ", count: 1 },
    { classificationId: null, classification: "غير مصنف", group: "غير محدد", count: 1 },
  ]));
  for (const rows of [body.crossTabs.classificationByRegion, body.crossTabs.classificationByDepartment]) {
    expect(rows.reduce((sum, row) => sum + row.count, 0)).toBe(body.totalCount);
  }
});

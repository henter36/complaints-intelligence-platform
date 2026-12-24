// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ComplaintPriority, ComplaintStatus, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runPrismaMigrateDeploy } from "../../../scripts/lib/prisma-cli-runner";
import { listComplaints, parseComplaintQuery } from "./complaint-query-service";
import { getComplaintKpis } from "./complaint-kpi-service";
import { buildComparisonResult } from "@/server/reports/report-comparison";
import { getOperationalAnalytics } from "@/server/analytics/operational/operational-analytics-service";
import { fetchScopedRecords } from "@/server/analytics/repeat-complainants/repeat-complainant-analytics-service";

const holder = vi.hoisted(() => ({ client: null as PrismaClient | null }));
vi.mock("@/lib/db", () => ({
  db: {
    get complaint() { return holder.client!.complaint; },
    get classification() { return holder.client!.classification; },
    get facility() { return holder.client!.facility; },
  },
}));

const NOW = new Date("2026-07-09T00:00:00.000Z");
const filters = { from: "2026-07-01", to: "2026-07-07", region: "الرياض" };
const currentParams = () => new URLSearchParams(filters);
const originalDatabaseUrl = process.env.DATABASE_URL;
let tempDir: string | null = null;

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "cip-effective-date-"));
  const url = `file:${join(tempDir, "test.db")}`;
  runPrismaMigrateDeploy(url);
  holder.client = new PrismaClient({ datasources: { db: { url } } });
  const base = {
    subject: "شكوى اصطناعية",
    region: "الرياض",
    facility: "سجن اختبار",
    facilityNormalizedName: "سجن اختبار",
    complainantIdentifier: "TEST-1",
    status: ComplaintStatus.OPEN,
    priority: ComplaintPriority.MEDIUM,
    severity: ComplaintPriority.MEDIUM,
  };
  const at = (value: string) => new Date(value);
  await holder.client.complaint.createMany({ data: [
    { ...base, externalId: "dated-current", complaintDate: at("2026-07-01T00:00:00Z"), receivedAt: at("2026-06-15T00:00:00Z") },
    { ...base, externalId: "fallback-current", complaintDate: null, receivedAt: at("2026-07-07T23:59:59.999Z") },
    { ...base, externalId: "fallback-next", complaintDate: null, receivedAt: at("2026-07-08T00:00:00Z") },
    { ...base, externalId: "dated-previous", complaintDate: at("2026-06-30T00:00:00Z"), receivedAt: at("2026-07-04T00:00:00Z") },
    { ...base, externalId: "fallback-previous", complaintDate: null, receivedAt: at("2026-06-30T23:59:59.999Z") },
    { ...base, externalId: "deleted", complaintDate: null, receivedAt: at("2026-07-01T00:00:00Z"), isDeleted: true },
    { ...base, externalId: "other-region", region: "مكة", complaintDate: null, receivedAt: at("2026-07-01T00:00:00Z") },
  ] });
}, 60_000);

afterAll(async () => {
  try {
    await holder.client?.$disconnect();
  } finally {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  }
});

describe("effective complaint date — real SQLite reconciliation", () => {
  it("matches the report comparison and list/KPI/operational/repeat cohorts", async () => {
    const params = currentParams();
    const [report, list, kpis, operational, repeat] = await Promise.all([
      buildComparisonResult(filters, NOW),
      listComplaints(params, { now: NOW }),
      getComplaintKpis(params, NOW),
      getOperationalAnalytics(params, { now: NOW }),
      fetchScopedRecords(parseComplaintQuery(params), NOW),
    ]);
    expect(report.currentTotal).toBe(2);
    expect(report.previousTotal).toBe(2);
    expect(list.pagination.total).toBe(2);
    expect(list.items.map((r) => r.externalId).sort((a, b) => (a ?? "").localeCompare(b ?? "")))
      .toEqual(["dated-current", "fallback-current"]);
    expect(kpis.volume.total).toBe(2);
    expect(kpis.trend.previousTotal).toBe(2);
    expect(operational.totalInScope).toBe(2);
    expect(repeat.totalComplaintsInScope).toBe(2);
    expect(repeat.records.map((row) => row.effectiveDate).sort((a, b) => a.localeCompare(b)))
      .toEqual(["2026-07-01", "2026-07-07"]);
  });

  it.each([
    ["from=2026-07-08", ["fallback-next"]],
    ["to=2026-06-30", ["dated-previous", "fallback-previous"]],
  ])("preserves one-sided dates and the region filter: %s", async (dateQuery, ids) => {
    const params = new URLSearchParams(dateQuery);
    params.set("region", filters.region);
    const result = await listComplaints(params, { now: NOW });
    expect(result.items.map((r) => r.externalId).sort((a, b) => (a ?? "").localeCompare(b ?? ""))).toEqual(ids);
  });
});

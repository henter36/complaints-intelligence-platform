import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ComplaintPriority, ComplaintStatus, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runPrismaMigrateDeploy } from "../../../../scripts/lib/prisma-cli-runner";
import type {
  OperationalBucketMetrics,
  SourceStatusDistribution,
  ActionStatusDistribution,
  WingOperationalMetrics,
} from "./operational-analytics-types";
import { OPERATIONAL_UNSPECIFIED } from "./operational-analytics-types";

const dbHolder = vi.hoisted(() => ({
  client: null as PrismaClient | null,
}));

vi.mock("@/lib/db", () => ({
  db: {
    get complaint() {
      if (!dbHolder.client) throw new Error("test prisma not ready");
      return dbHolder.client.complaint;
    },
    get classification() {
      if (!dbHolder.client) throw new Error("test prisma not ready");
      return dbHolder.client.classification;
    },
  },
}));

import {
  buildAggregatedDataQualityCounts,
  countActionStatusClosureMismatch,
  countSourceStatusInternalMismatch,
  loadClosedWithoutClosedAtCount,
} from "./operational-data-quality-aggregate-service";
import { getOperationalAnalytics } from "./operational-analytics-service";
import { listComplaints, parseComplaintQuery } from "@/server/complaints/complaint-query-service";
import { fetchScopedRecords } from "@/server/analytics/repeat-complainants/repeat-complainant-analytics-service";
import { getComplaintKpis } from "@/server/complaints/complaint-kpi-service";

let prisma: PrismaClient | null = null;
let tempDir: string | null = null;

const NOW = new Date("2026-08-07T12:00:00.000Z");

// ---------------------------------------------------------------------------
// Pure-function unit tests (no DB) — whitespace parity, mismatch logic.
// ---------------------------------------------------------------------------

function bucket(overrides: Partial<OperationalBucketMetrics> & { key: string }): OperationalBucketMetrics {
  return {
    label: overrides.key,
    count: 0,
    percentage: 0,
    open: 0,
    closed: 0,
    currentlyLate: 0,
    averageResolutionDays: null,
    previousCount: null,
    change: null,
    drillDownFilters: {},
    ...overrides,
  };
}

describe("countSourceStatusInternalMismatch", () => {
  it("counts open rows under a closed-looking label and closed rows under an open-looking label", () => {
    const items = [
      bucket({ key: "مغلقة", open: 5, closed: 2 }), // looksClosed -> +open (5)
      bucket({ key: "مفتوح", open: 1, closed: 3 }), // looksOpen -> +closed (3)
      bucket({ key: "قيد المعالجة", open: 4, closed: 4 }), // neither pattern -> +0
    ];
    expect(countSourceStatusInternalMismatch(items)).toBe(5 + 3);
  });

  it("adds both open and closed when a label matches both patterns (not an else-if)", () => {
    // Contrived: a label containing both an open- and a closed-looking substring.
    const items = [bucket({ key: "مغلق مبدئي", open: 2, closed: 7 })];
    expect(countSourceStatusInternalMismatch(items)).toBe(2 + 7);
  });

  it("skips the OPERATIONAL_UNSPECIFIED bucket", () => {
    const items = [bucket({ key: OPERATIONAL_UNSPECIFIED, open: 100, closed: 100 })];
    expect(countSourceStatusInternalMismatch(items)).toBe(0);
  });

  it("is case-insensitive and whitespace-tolerant (ASCII pattern half)", () => {
    const items = [
      bucket({ key: " closed ", open: 3, closed: 0 }),
      bucket({ key: " CLOSED ", open: 4, closed: 0 }),
      bucket({ key: " progress ", open: 0, closed: 6 }),
    ];
    expect(countSourceStatusInternalMismatch(items)).toBe(3 + 4 + 6);
  });
});

describe("countActionStatusClosureMismatch", () => {
  it("returns the closed count for the exact 'جديد' key", () => {
    const items = [bucket({ key: "جديد", closed: 9, open: 1 }), bucket({ key: "منتهية", closed: 3 })];
    expect(countActionStatusClosureMismatch(items)).toBe(9);
  });

  it("returns 0 when no item has the 'جديد' key", () => {
    expect(countActionStatusClosureMismatch([bucket({ key: "منتهية", closed: 3 })])).toBe(0);
  });
});

describe("buildAggregatedDataQualityCounts", () => {
  it("derives all 7 non-freshness counts from already-resolved aggregates without any additional I/O", () => {
    const sourceOrigin: OperationalBucketMetrics[] = [
      bucket({ key: OPERATIONAL_UNSPECIFIED, count: 4 }),
      bucket({ key: "قناة", count: 10 }),
    ];
    const sourceStatus: SourceStatusDistribution = {
      items: [bucket({ key: "مغلقة", open: 2, closed: 0 }), bucket({ key: "مفتوح", open: 0, closed: 5 })],
      total: 14,
      unspecifiedCount: 3,
    };
    const sourceActionStatus: ActionStatusDistribution = {
      items: [bucket({ key: "جديد", closed: 6 })],
      total: 14,
      unspecifiedCount: 1,
    };
    const wing: WingOperationalMetrics = { items: [], unspecifiedCount: 2, total: 14 };

    const result = buildAggregatedDataQualityCounts({
      sourceOrigin,
      sourceStatus,
      sourceActionStatus,
      wing,
      closedWithoutClosedAt: 7,
    });

    expect(result).toEqual({
      missingSourceOrigin: 4,
      missingSourceStatus: 3,
      missingSourceActionStatus: 1,
      missingWingCode: 2,
      closedWithoutClosedAt: 7,
      sourceStatusVsInternalMismatch: 2 + 5,
      actionStatusVsClosureMismatch: 6,
    });
  });

  it("defaults missingSourceOrigin to 0 when no unspecified bucket exists", () => {
    const result = buildAggregatedDataQualityCounts({
      sourceOrigin: [bucket({ key: "قناة", count: 10 })],
      sourceStatus: { items: [], total: 10, unspecifiedCount: 0 },
      sourceActionStatus: { items: [], total: 10, unspecifiedCount: 0 },
      wing: { items: [], unspecifiedCount: 0, total: 10 },
      closedWithoutClosedAt: 0,
    });
    expect(result.missingSourceOrigin).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Integration tests against a real temp SQLite DB.
// ---------------------------------------------------------------------------

const DEPT = "قسم اختبار جودة البيانات";
const ORIGIN_TRIO_CHANNEL = "قناة-فحص-الثلاثة";
const REGION = "منطقة-فحص-4";
const MISSING_REGION = "منطقة-غير-موجودة";

const NEUTRAL = {
  status: ComplaintStatus.OPEN,
  sourceOrigin: "قناة عادية",
  sourceStatus: "قيد المعالجة", // matches neither CLOSED nor OPEN pattern
  sourceActionStatus: "قيد التنفيذ", // not "جديد"
  wingCode: "W9",
  closedAt: null as Date | null,
};

type SeedRow = {
  externalId: string;
  status: ComplaintStatus;
  sourceOrigin: string | null;
  sourceStatus: string | null;
  sourceActionStatus: string | null;
  wingCode: string | null;
  closedAt: Date | null;
  channel?: string;
};

const rows: SeedRow[] = [
  // A. missing_source_origin: null / "" / whitespace-only (3)
  { externalId: "dq-origin-null", ...NEUTRAL, sourceOrigin: null, channel: ORIGIN_TRIO_CHANNEL },
  { externalId: "dq-origin-empty", ...NEUTRAL, sourceOrigin: "", channel: ORIGIN_TRIO_CHANNEL },
  { externalId: "dq-origin-ws", ...NEUTRAL, sourceOrigin: "   ", channel: ORIGIN_TRIO_CHANNEL },

  // B. missing_source_status: null / whitespace (2)
  { externalId: "dq-status-null", ...NEUTRAL, sourceStatus: null },
  { externalId: "dq-status-ws", ...NEUTRAL, sourceStatus: "   " },

  // C. missing_source_action_status: null / whitespace (2)
  { externalId: "dq-action-status-null", ...NEUTRAL, sourceActionStatus: null },
  { externalId: "dq-action-status-ws", ...NEUTRAL, sourceActionStatus: "   " },

  // D. missing_wing_code (1)
  { externalId: "dq-wing-null", ...NEUTRAL, wingCode: null },

  // E. source_status_vs_internal_mismatch (4 -> exactly matches the task's own worked example)
  { externalId: "dq-mismatch-1", ...NEUTRAL, status: ComplaintStatus.OPEN, sourceStatus: "مغلقة" },
  { externalId: "dq-mismatch-2", ...NEUTRAL, status: ComplaintStatus.OPEN, sourceStatus: " closed " },
  {
    externalId: "dq-mismatch-3",
    ...NEUTRAL,
    status: ComplaintStatus.CLOSED,
    sourceStatus: "مفتوح",
    closedAt: NOW,
  },
  {
    externalId: "dq-mismatch-4",
    ...NEUTRAL,
    status: ComplaintStatus.CLOSED,
    sourceStatus: " progress ",
    closedAt: NOW,
  },

  // F. action_status_vs_closure_mismatch (2)
  {
    externalId: "dq-action-mismatch-1",
    ...NEUTRAL,
    status: ComplaintStatus.CLOSED,
    sourceActionStatus: "جديد",
    closedAt: NOW,
  },
  {
    externalId: "dq-action-mismatch-2",
    ...NEUTRAL,
    status: ComplaintStatus.RESOLVED,
    sourceActionStatus: " جديد ",
    closedAt: NOW,
  },

  // G. closed_without_closed_at: CLOSED/RESOLVED/CANCELLED all with closedAt=null;
  // only CLOSED and RESOLVED count — CANCELLED must not.
  { externalId: "dq-closed-no-at-1", ...NEUTRAL, status: ComplaintStatus.CLOSED, closedAt: null },
  { externalId: "dq-closed-no-at-2", ...NEUTRAL, status: ComplaintStatus.RESOLVED, closedAt: null },
  { externalId: "dq-closed-no-at-3", ...NEUTRAL, status: ComplaintStatus.CANCELLED, closedAt: null },

  // Isolation target for the "1 row" percentage-edge-case scope.
  { externalId: "dq-percent-one", ...NEUTRAL },
];

const EXPECTED = {
  missingSourceOrigin: 3,
  missingSourceStatus: 2,
  missingSourceActionStatus: 2,
  missingWingCode: 1,
  sourceStatusVsInternalMismatch: 4,
  actionStatusVsClosureMismatch: 2,
  closedWithoutClosedAt: 2,
  totalInScope: rows.length,
};

async function seed(client: PrismaClient) {
  const category = await client.category.create({ data: { nameAr: "تصنيف جودة البيانات", isActive: true } });
  const classification = await client.classification.create({
    data: { categoryId: category.id, nameAr: "مواعيد", isActive: true },
  });

  await client.complaint.createMany({
    data: rows.map((row) => ({
      subject: "شكوى اختبار جودة البيانات",
      priority: ComplaintPriority.MEDIUM,
      severity: ComplaintPriority.MEDIUM,
      isDeleted: false,
      classificationId: classification.id,
      receivedAt: new Date("2026-07-01T08:00:00.000Z"),
      department: DEPT,
      region: REGION,
      ...row,
      channel: row.channel ?? "قناة-عادية-فحص",
    })),
  });
}

const TRIM_DEPT = "قسم اختبار تطابق الفلاتر";
const TRIM_REGION = "منطقة اختبار التطابق";

async function seedTrimCases(client: PrismaClient): Promise<void> {
  const base = {
    ...NEUTRAL,
    department: TRIM_DEPT,
    region: TRIM_REGION,
    receivedAt: new Date("2026-07-01T08:00:00.000Z"),
    subject: "شكوى اختبار اصطناعية",
    sourceOrigin: "قناة",
    sourceStatus: "مفتوح",
    sourceActionStatus: "جديد",
    wingCode: "W1",
  };
  await client.complaint.createMany({ data: [
    { ...base, externalId: "trim-exact" },
    { ...base, externalId: "trim-padded", sourceOrigin: "\u00a0قناة\u2003", sourceStatus: "\tمفتوح\n", sourceActionStatus: "\ufeffجديد ", wingCode: "\u2003W1\u00a0" },
    { ...base, externalId: "trim-null", sourceOrigin: null, sourceStatus: null, sourceActionStatus: null, wingCode: null },
    { ...base, externalId: "trim-empty", sourceOrigin: "", sourceStatus: "", sourceActionStatus: "", wingCode: "" },
    { ...base, externalId: "trim-unicode-empty", sourceOrigin: "\u00a0\u2003", sourceStatus: "\ufeff", sourceActionStatus: "\t\n", wingCode: " \u2003 " },
    { ...base, externalId: "trim-internal-space", sourceOrigin: "قن اة" },
    { ...base, externalId: "trim-zero-width", sourceOrigin: "\u200b" },
    { ...base, externalId: "trim-literal-wildcards", sourceOrigin: " A%_\\B " },
    { ...base, externalId: "trim-wildcard-lookalike", sourceOrigin: "AXYB" },
    { ...base, externalId: "trim-other-field", wingCode: "W2" },
    { ...base, externalId: "trim-other-region", region: "منطقة أخرى" },
    { ...base, externalId: "trim-deleted", isDeleted: true },
    { ...base, externalId: "trim-previous", receivedAt: new Date("2026-06-30T08:00:00.000Z"), sourceOrigin: " قناة " },
  ] });
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "cip-dataquality-agg-"));
  const dbPath = join(tempDir, "test.db");
  const databaseUrl = `file:${dbPath}`;
  runPrismaMigrateDeploy(databaseUrl);
  prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  dbHolder.client = prisma;
  await seed(prisma);
  await seedTrimCases(prisma);
}, 120_000);

afterAll(async () => {
  await prisma?.$disconnect();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

function deptParams(extra?: Record<string, string>): URLSearchParams {
  return new URLSearchParams({ department: DEPT, ...extra });
}

describe("loadClosedWithoutClosedAtCount", () => {
  it("counts CLOSED/RESOLVED rows missing closedAt, excluding CANCELLED", async () => {
    const { buildComplaintWhere, parseComplaintQuery } = await import(
      "@/server/complaints/complaint-query-service"
    );
    const where = buildComplaintWhere(parseComplaintQuery(deptParams()), NOW);
    const count = await loadClosedWithoutClosedAtCount(where);
    expect(count).toBe(EXPECTED.closedWithoutClosedAt);
  });
});

describe("getOperationalAnalytics — data quality parity (Issue #63 phase 4)", () => {
  it("matches explicit expected counts for every migrated aggregated signal, not just cross-field wiring", async () => {
    const summary = await getOperationalAnalytics(deptParams(), { now: NOW });
    const byId = new Map(summary.dataQuality.map((s) => [s.id, s]));

    expect(summary.totalInScope).toBe(EXPECTED.totalInScope);
    expect(byId.get("missing_source_origin")?.count).toBe(EXPECTED.missingSourceOrigin);
    expect(byId.get("missing_source_status")?.count).toBe(EXPECTED.missingSourceStatus);
    expect(byId.get("missing_source_action_status")?.count).toBe(EXPECTED.missingSourceActionStatus);
    expect(byId.get("missing_wing_code")?.count).toBe(EXPECTED.missingWingCode);
    expect(byId.get("closed_without_closed_at")?.count).toBe(EXPECTED.closedWithoutClosedAt);
    expect(byId.get("source_status_vs_internal_mismatch")?.count).toBe(
      EXPECTED.sourceStatusVsInternalMismatch
    );
    expect(byId.get("action_status_vs_closure_mismatch")?.count).toBe(
      EXPECTED.actionStatusVsClosureMismatch
    );
  });

  it("drill-down counts match all representable categorical data-quality signals, including padded values", async () => {
    const summary = await getOperationalAnalytics(deptParams(), { now: NOW });
    const supportedSignals = [
      "missing_wing_code",
      "closed_without_closed_at",
      "missing_source_origin",
      "missing_source_status",
      "missing_source_action_status",
      "action_status_vs_closure_mismatch",
    ] as const;
    for (const id of supportedSignals) {
      const signal = summary.dataQuality.find((entry) => entry.id === id)!;
      const drill = deptParams(signal.drillDownFilters);
      const list = await listComplaints(drill, { now: NOW });
      expect(list.pagination.total, id).toBe(signal.count);
    }
  });

  it("source_status_vs_internal_mismatch has no representable drill-down filter (documented, not invented in this PR)", async () => {
    const summary = await getOperationalAnalytics(deptParams(), { now: NOW });
    const signal = summary.dataQuality.find((s) => s.id === "source_status_vs_internal_mismatch")!;
    expect(signal.drillDownFilters).toEqual({});
  });

  it("percentage edge cases: 0 rows, 1 row, 3 rows", async () => {
    const zero = await getOperationalAnalytics(
      new URLSearchParams({ department: DEPT, region: MISSING_REGION }),
      { now: NOW }
    );
    expect(zero.totalInScope).toBe(0);
    for (const signal of zero.dataQuality) {
      expect(signal.percentage, signal.id).toBe(0);
    }

    const one = await getOperationalAnalytics(
      new URLSearchParams({ department: DEPT, externalId: "dq-percent-one" }),
      { now: NOW }
    );
    expect(one.totalInScope).toBe(1);

    const three = await getOperationalAnalytics(deptParams({ channel: ORIGIN_TRIO_CHANNEL }), {
      now: NOW,
    });
    expect(three.totalInScope).toBe(3);
    const missingOriginPct = three.dataQuality.find((s) => s.id === "missing_source_origin")!.percentage;
    expect(missingOriginPct).toBe(100); // all 3 rows in this scope are missing sourceOrigin
  });

  it("base filter parity: aggregated counts stay within `where`, combining several filters", async () => {
    const params = deptParams({ region: REGION, status: "OPEN", channel: ORIGIN_TRIO_CHANNEL });
    const summary = await getOperationalAnalytics(params, { now: NOW });
    const list = await listComplaints(params, { now: NOW });
    expect(summary.totalInScope).toBe(list.pagination.total);
    expect(summary.totalInScope).toBe(3); // the 3 missing-origin rows: OPEN, this region, this channel
    expect(summary.dataQuality.find((s) => s.id === "missing_source_origin")?.count).toBe(3);
  });
});

describe("getOperationalAnalytics — data quality query count (actual SQL events)", () => {
  async function countRealQueries(params: URLSearchParams) {
    // Serialize the measured queries through a single SQLite connection.
    // Parallel connection setup and event emission must not vary by runner load.
    const measuredClient = new PrismaClient({
      datasources: { db: { url: `file:${join(tempDir!, "test.db")}?connection_limit=1` } },
      log: [{ emit: "event", level: "query" }],
    });
    await measuredClient.$connect();
    const queries: string[] = [];
    measuredClient.$on("query", event => queries.push(event.query));
    const previousClient = dbHolder.client;
    dbHolder.client = measuredClient;
    let total: number;
    try {
      total = (await getOperationalAnalytics(params, { now: NOW })).totalInScope;
    } finally {
      dbHolder.client = previousClient;
      // Read the event count AFTER disconnect, not from the return expression
      // before finally: the last query event can arrive during engine shutdown.
      await measuredClient.$disconnect();
    }
    return { count: queries.length, total };
  }

  it("issues exactly 24 real SQL queries for 10 rows and 1000 rows with equivalent classification coverage", async () => {
    const client = dbHolder.client!;
    const classification = await client.classification.findFirstOrThrow();
    const smallDepartment = "قسم قياس صغير";
    const largeDepartment = "قسم قياس كبير";
    await client.complaint.createMany({ data: Array.from({ length: 1010 }, (_, index) => ({
      ...NEUTRAL, externalId: "dq-volume-" + index, subject: "شكوى اختبار اصطناعية",
      department: index < 10 ? smallDepartment : largeDepartment,
      classificationId: classification.id, receivedAt: NOW,
    })) });
    const small = await countRealQueries(deptParams({ department: smallDepartment }));
    const large = await countRealQueries(deptParams({ department: largeDepartment }));
    expect(small).toEqual({ total: 10, count: 24 });
    expect(large).toEqual({ total: 1000, count: 24 });
  });
});

describe("categorical scope parity on real SQLite", () => {
  function trimParams(extra: Record<string, string> = {}) {
    return new URLSearchParams({ department: TRIM_DEPT, region: TRIM_REGION, from: "2026-07-01", to: "2026-07-01", ...extra });
  }

  it.each(["sourceOrigin", "sourceStatus", "sourceActionStatus", "wingCode"])("matches null, empty and Unicode-whitespace-only %s values", async (field) => {
    const list = await listComplaints(trimParams({ [field]: OPERATIONAL_UNSPECIFIED }), { now: NOW });
    expect(list.items.map((item) => item.externalId).sort((a, b) => (a ?? "").localeCompare(b ?? ""))).toEqual(["trim-empty", "trim-null", "trim-unicode-empty"]);
  });

  it("intersects padded categorical values with each other, date/region scopes, pagination and deletions", async () => {
    const params = trimParams({ sourceOrigin: "قناة", sourceStatus: "مفتوح", sourceActionStatus: "جديد", wingCode: "W1" });
    const result = await listComplaints(params, { now: NOW });
    expect(result.items.map((item) => item.externalId).sort((a, b) => (a ?? "").localeCompare(b ?? ""))).toEqual(["trim-exact", "trim-padded"]);
    params.set("pageSize", "1");
    const first = await listComplaints(params, { now: NOW });
    params.set("page", "2");
    const second = await listComplaints(params, { now: NOW });
    expect(first.pagination.total).toBe(2);
    expect(second.pagination.total).toBe(2);
    expect([first.items[0].externalId, second.items[0].externalId].sort((a, b) => (a ?? "").localeCompare(b ?? ""))).toEqual(["trim-exact", "trim-padded"]);
    const kpis = await getComplaintKpis(params, NOW);
    expect(kpis.volume.total).toBe(2);
    expect(kpis.trend.previousTotal).toBe(1);
    const operational = await getOperationalAnalytics(params, { now: NOW });
    expect(operational.totalInScope).toBe(2);
    const repeat = await fetchScopedRecords(parseComplaintQuery(params), NOW);
    expect(repeat.totalComplaintsInScope).toBe(2);
  });

  it("matches a nonexistent key to nothing, and never turns internal spaces or U+200B into a different bucket", async () => {
    const absent = await listComplaints(trimParams({ sourceOrigin: "قناة غير موجودة" }));
    expect(absent.pagination.total).toBe(0);
    const internal = await listComplaints(trimParams({ sourceOrigin: "قن اة" }));
    expect(internal.items.map((item) => item.externalId)).toEqual(["trim-internal-space"]);
    const zeroWidth = await listComplaints(trimParams({ sourceOrigin: "\u200b" }));
    expect(zeroWidth.items.map((item) => item.externalId)).toEqual(["trim-zero-width"]);
    const wildcards = await listComplaints(trimParams({ sourceOrigin: "A%_\\B" }));
    expect(wildcards.items.map((item) => item.externalId)).toEqual(["trim-literal-wildcards"]);
  });
});

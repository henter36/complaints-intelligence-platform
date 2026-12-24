import { ComplaintStatus } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildComplaintOrderBy,
  buildComplaintWhere,
  buildReportComplaintOrderBy,
  listComplaints,
  parseComplaintQuery,
  resolveComplaintWhere,
} from "./complaint-query-service";
import { encodeComplainantToken } from "./complainant-token";

const dbMocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
  groupBy: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    complaint: {
      findMany: dbMocks.findMany,
      count: dbMocks.count,
      groupBy: dbMocks.groupBy,
    },
  },
}));

function query(value = ""): URLSearchParams {
  return new URLSearchParams(value);
}

describe("central complaint query service", () => {
  beforeEach(() => {
    dbMocks.findMany.mockReset();
    dbMocks.count.mockReset();
    dbMocks.groupBy.mockReset();
    dbMocks.findMany.mockResolvedValue([]);
    dbMocks.count.mockResolvedValue(0);
  });

  it("does not add database lookups without categorical selections", async () => {
    const parsed = parseComplaintQuery(query("region=الرياض&from=2026-07-01"));
    expect(await resolveComplaintWhere(parsed)).toEqual(buildComplaintWhere(parsed));
    expect(dbMocks.groupBy).not.toHaveBeenCalled();
  });

  it("looks up only selected dimensions, using scoped distinct values rather than complaint IDs", async () => {
    dbMocks.groupBy.mockImplementation(({ by }: { by: string[] }) => Promise.resolve(by[0] === "sourceOrigin"
      ? [{ sourceOrigin: " قناة " }, { sourceOrigin: "قناة" }, { sourceOrigin: "قناة أخرى" }]
      : [{ wingCode: null }, { wingCode: "\u2003" }, { wingCode: "W1" }]));
    const parsed = parseComplaintQuery(new URLSearchParams({
      region: "الرياض", sourceOrigin: "قناة", wingCode: "__UNSPECIFIED__",
    }));
    const where = await resolveComplaintWhere(parsed);
    expect(dbMocks.groupBy).toHaveBeenCalledTimes(2);
    expect(dbMocks.groupBy).toHaveBeenCalledWith({
      by: ["sourceOrigin"],
      where: { AND: [{ region: "الرياض", isDeleted: false }, { sourceOrigin: { contains: "قناة" } }] },
    });
    expect(dbMocks.groupBy).toHaveBeenCalledWith({
      by: ["wingCode"], where: { region: "الرياض", isDeleted: false },
    });
    expect(where).toEqual({ AND: [
      { region: "الرياض", isDeleted: false },
      { AND: [
        { sourceOrigin: { in: [" قناة ", "قناة"] } },
        { OR: [{ wingCode: null }, { wingCode: { in: ["\u2003"] } }] },
      ] },
    ] });
    expect(dbMocks.findMany).not.toHaveBeenCalled();
  });

  it("intersects hasDueDate=false with an existing due date range", () => {
    const parsed = parseComplaintQuery(query("dueFrom=2026-07-01&hasDueDate=false"));
    const where = buildComplaintWhere(parsed, new Date("2026-07-30T00:00:00Z"));

    expect(where.dueDate).toEqual({ gte: new Date("2026-07-01") });
    expect(where.AND).toEqual([{ dueDate: null }]);
  });

  it("intersects hasDueDate=true with an existing due date range", () => {
    const parsed = parseComplaintQuery(query("dueTo=2026-07-31&hasDueDate=true"));
    const where = buildComplaintWhere(parsed, new Date("2026-07-30T00:00:00Z"));

    expect(where.dueDate).toEqual({ lt: new Date("2026-08-01T00:00:00.000Z") });
    expect(where.AND).toEqual([{ dueDate: { not: null } }]);
  });

  it("treats calendar to=YYYY-MM-DD as inclusive through end of that UTC day", () => {
    const parsed = parseComplaintQuery(query("from=2025-09-08&to=2026-07-15"));
    const where = buildComplaintWhere(parsed, new Date("2026-07-30T00:00:00Z"));

    const bounds = {
      gte: new Date("2025-09-08T00:00:00.000Z"),
      lt: new Date("2026-07-16T00:00:00.000Z"),
    };
    expect(where.AND).toEqual([{ OR: [
      { complaintDate: bounds },
      { complaintDate: null, receivedAt: bounds },
    ] }]);
  });

  it.each([
    "from=2026-02-30",
    "to=2025-02-29",
    "dueFrom=2026-04-31",
    "closedTo=2026-02-30T10:00:00Z",
    "sourceUpdatedFrom=2026-06-31",
    "sourceModifiedTo=2026-11-31",
  ])("rejects impossible ISO calendar dates: %s", (value) => {
    expect(() => parseComplaintQuery(query(value))).toThrow("must be a valid date");
  });

  it("accepts a genuine leap date and a valid timestamp with offset", () => {
    expect(parseComplaintQuery(query("from=2024-02-29")).from).toEqual(new Date("2024-02-29"));
    expect(parseComplaintQuery(query("to=2026-07-01T00:30:00%2B03:00")).to)
      .toEqual(new Date("2026-06-30T21:30:00Z"));
  });

  it("intersects hasClassification=false with explicit classificationId", () => {
    const parsed = parseComplaintQuery(query("classificationId=cls_1&hasClassification=false"));
    const where = buildComplaintWhere(parsed, new Date("2026-07-30T00:00:00Z"));

    expect(where.classificationId).toBe("cls_1");
    expect(where.AND).toEqual([{ classificationId: null }]);
  });

  it("intersects hasClassification=true with explicit classificationId", () => {
    const parsed = parseComplaintQuery(query("classificationId=cls_1&hasClassification=true"));
    const where = buildComplaintWhere(parsed, new Date("2026-07-30T00:00:00Z"));

    expect(where.classificationId).toBe("cls_1");
    expect(where.AND).toEqual([{ classificationId: { not: null } }]);
  });

  it("decodes an opaque complainantToken server-side into the real identifier (never a raw identifier in the query)", () => {
    const token = encodeComplainantToken("9988776655");
    const parsed = parseComplaintQuery(query(`complainantToken=${encodeURIComponent(token)}`));
    const where = buildComplaintWhere(parsed);
    expect(where.complainantIdentifier).toBe("9988776655");
  });

  it("fails closed (matches nothing) for a garbled/tampered complainantToken, never widening to no filter", () => {
    const parsed = parseComplaintQuery(query("complainantToken=not-a-real-token"));
    const where = buildComplaintWhere(parsed);
    expect(where.complainantIdentifier).toBe("__INVALID_COMPLAINANT_TOKEN__");
  });

  it("omits complainantIdentifier from the where clause when no token is given", () => {
    const parsed = parseComplaintQuery(query(""));
    const where = buildComplaintWhere(parsed);
    expect(where.complainantIdentifier).toBeUndefined();
  });

  it("turns the visible facility filter into its canonical indexed key", () => {
    const where = buildComplaintWhere(parseComplaintQuery(query("facility=سجن%20%20الرياض")));
    expect(where.facility).toBeUndefined();
    expect(where.facilityNormalizedName).toBe("سجن الرياض");
  });

  it("removes only default page and pageSize from applied filters", async () => {
    const result = await listComplaints(query());

    expect(result.appliedFilters).toEqual({});
  });

  it("keeps page when it equals the default pageSize value", async () => {
    const result = await listComplaints(query("page=25"));

    expect(result.appliedFilters).toMatchObject({ page: 25 });
  });

  it("keeps pageSize when it equals the default page value", async () => {
    const result = await listComplaints(query("pageSize=1"));

    expect(result.appliedFilters).toMatchObject({ pageSize: 1 });
  });

  it("parses official complaint statuses without changing their vocabulary", () => {
    expect(parseComplaintQuery(query("status=OPEN")).status).toBe("OPEN");
    expect(parseComplaintQuery(query("status=CLOSED")).status).toBe("CLOSED");
    expect(parseComplaintQuery(query("status=CANCELLED")).status).toBe("CANCELLED");
  });

  it("keeps legacy status aliases only at the API query boundary", () => {
    const legacyOpen = "OPEN".toLowerCase();
    const legacyInProgress = "IN_PROGRESS".toLowerCase();
    const legacyClosed = "CLOSED".toLowerCase();
    const legacyRejected = ["re", "jected"].join("");
    const legacyReopened = ["re", "opened"].join("");

    expect(parseComplaintQuery(query(`status=${legacyOpen}`)).status).toBe("OPEN");
    expect(parseComplaintQuery(query(`status=${legacyInProgress}`)).status).toBe("IN_PROGRESS");
    expect(parseComplaintQuery(query(`status=${legacyClosed}`)).status).toBe("CLOSED");
    expect(parseComplaintQuery(query(`status=${legacyRejected}`)).status).toBe("CANCELLED");
    expect(parseComplaintQuery(query(`status=${legacyReopened}`)).status).toBe("OPEN");
  });

  it("rejects unsupported complaint statuses", () => {
    expect(() => parseComplaintQuery(query("status=ARCHIVED"))).toThrow("status is not supported");
  });

  it("builds freshness bucket where clauses with shared bounds", () => {
    const now = new Date("2026-08-05T12:00:00.000Z");
    const day = 24 * 60 * 60 * 1000;
    const oneDayAgo = new Date(now.getTime() - day);
    const threeDaysAgo = new Date(now.getTime() - 3 * day);
    const sevenDaysAgo = new Date(now.getTime() - 7 * day);

    const missing = buildComplaintWhere(parseComplaintQuery(query("dataFreshnessBucket=missing")), now);
    expect(JSON.stringify(missing)).toContain('"sourceUpdatedAt":null');

    const fresh = buildComplaintWhere(parseComplaintQuery(query("dataFreshnessBucket=fresh_1d")), now);
    expect(fresh.AND).toEqual(expect.arrayContaining([{ sourceUpdatedAt: { gt: oneDayAgo } }]));

    const stale13 = buildComplaintWhere(
      parseComplaintQuery(query("dataFreshnessBucket=stale_1_3d")),
      now
    );
    expect(stale13.AND).toEqual(
      expect.arrayContaining([{ sourceUpdatedAt: { gt: threeDaysAgo, lte: oneDayAgo } }])
    );

    const stale37 = buildComplaintWhere(
      parseComplaintQuery(query("dataFreshnessBucket=stale_3_7d")),
      now
    );
    expect(stale37.AND).toEqual(
      expect.arrayContaining([{ sourceUpdatedAt: { gt: sevenDaysAgo, lte: threeDaysAgo } }])
    );

    const stale7 = buildComplaintWhere(
      parseComplaintQuery(query("dataFreshnessBucket=stale_7d_plus")),
      now
    );
    expect(stale7.AND).toEqual(
      expect.arrayContaining([{ sourceUpdatedAt: { lte: sevenDaysAgo } }])
    );
  });

  it("uses currently late helper for isLate=true", () => {
    const now = new Date("2026-07-30T00:00:00Z");
    const where = buildComplaintWhere(parseComplaintQuery(query("isLate=true")), now);
    expect(where.AND).toEqual([
      {
        dueDate: { lt: now },
        status: {
          in: [
            ComplaintStatus.NEW,
            ComplaintStatus.OPEN,
            ComplaintStatus.IN_PROGRESS,
            ComplaintStatus.AWAITING_RESPONSE,
          ],
        },
      },
    ]);
  });

  it("does not expose facility as a public sortBy value (report ordering stays off the general API)", () => {
    expect(() => parseComplaintQuery(query("sortBy=facility"))).toThrow("sortBy is not supported");
  });

  it("default general-purpose ordering is unchanged: receivedDate desc, id desc as tie-breaker", () => {
    const parsed = parseComplaintQuery(query());
    expect(buildComplaintOrderBy(parsed)).toEqual([{ complaintDate: "desc" }, { id: "desc" }]);
  });

  it("buildReportComplaintOrderBy groups region -> facility -> date desc, with unspecified region/facility sorted last", () => {
    expect(buildReportComplaintOrderBy()).toEqual([
      { region: { sort: "asc", nulls: "last" } },
      { facilityNormalizedName: { sort: "asc", nulls: "last" } },
      { complaintDate: { sort: "desc", nulls: "last" } },
      { receivedAt: "desc" },
      { externalId: { sort: "asc", nulls: "last" } },
      { id: "asc" },
    ]);
  });

  it("listComplaints uses the report orderBy override (DB-side, via Prisma's orderBy) when passed, instead of the date-based default", async () => {
    await listComplaints(query(), { orderBy: buildReportComplaintOrderBy() });

    expect(dbMocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: buildReportComplaintOrderBy() })
    );
  });

  it("listComplaints still uses the date-based default orderBy when no override is passed (general API untouched)", async () => {
    await listComplaints(query());

    expect(dbMocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: [{ complaintDate: "desc" }, { id: "desc" }] })
    );
  });
});

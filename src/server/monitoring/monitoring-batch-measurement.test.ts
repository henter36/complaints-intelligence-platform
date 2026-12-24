// @vitest-environment node
import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import type { MonitoringCase } from "@/lib/monitoring/monitoring-contract";
import { type ImpactPeriod } from "@/lib/monitoring/impact-analysis";
import { measureMonitoringBatch } from "./monitoring-batch-measurement";

const record = (i: number): MonitoringCase => ({
  id: String(i), facilityId: "f" + i, classificationId: "c", facility: { name: "سجن " + i, region: null },
  classification: { nameAr: "تصنيف", category: { nameAr: "فئة" } }, title: "تجربة", intervention: "تدخل",
  interventionDate: "2024-06-01", reference: null, notes: null, periodDays: 7,
  coverageFrom: "2024-05-11", coverageThrough: "2024-06-22", version: 1, archived: false, updatedAt: "",
});
const period: ImpactPeriod = { key: "before-1", side: "before", number: 1, from: "2024-05-11", to: "2024-05-17", count: null, coverage: "MEASURABLE" };

describe("batched monitoring queries", () => {
  it("bounds query count by unique scopes instead of cases or periods; never queries unmeasurable cases", async () => {
    const groupBy = vi.fn().mockResolvedValue([]);
    const tx = { complaint: { groupBy } } as unknown as Prisma.TransactionClient;
    const measurements = Array.from({ length: 51 }, (_, i) => ({ record: record(i), periods: [period] }));
    measurements.push(...Array.from({ length: 40 }, () => ({ record: record(1), periods: [period] })));
    measurements.push({ record: record(100), periods: [{ ...period, coverage: "NOT_CONFIRMED" }] });
    const results = await measureMonitoringBatch(tx, measurements);
    expect(groupBy).toHaveBeenCalledTimes(6);
    expect(results).toHaveLength(92);
    expect(results[0]?.periods[0]?.count).toBe(0);
    expect(results.at(-1)?.periods[0]?.count).toBeNull();
  });
});

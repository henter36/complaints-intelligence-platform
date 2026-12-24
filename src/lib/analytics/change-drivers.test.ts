import { describe, expect, it } from "vitest";
import { OPERATIONAL_UNSPECIFIED } from "./operational-categorical-key";
import { changePeriods, driverDrillthrough, driverShare, summarizeChangeDrivers, type DriverCell, type DriverNode } from "./change-drivers";

const facility = { id: "a", name: "سجن أ", region: "الرياض" };
function cell(previous: number, current: number, wing: string, overrides: Partial<DriverCell> = {}): DriverCell {
  return { region: "الرياض", facility, classificationId: "health", classification: "الصحة", wing, previous, current, unavailable: false, ...overrides };
}
function reconcile(nodes: DriverNode[]) {
  for (const node of nodes) {
    expect(node.delta).toBe(node.current - node.previous);
    expect(node.delta).toBe(node.increase - node.decrease);
    if (node.children.length) {
      for (const key of ["previous", "current", "delta", "increase", "decrease"] as const) {
        expect(node.children.reduce((sum, child) => sum + child[key], 0)).toBe(node[key]);
      }
      reconcile(node.children);
    }
  }
}
describe("change driver reconciliation", () => {
  it("makes offsetting growth visible when the net is zero and reconciles every level", () => {
    const result = summarizeChangeDrivers([cell(2, 12, "1"), cell(13, 3, "2")]);
    expect(result.totals).toEqual({ previous: 15, current: 15, delta: 0, increase: 10, decrease: 10 });
    expect(result.classifications[0]).toMatchObject(result.totals);
    reconcile(result.tree);
    expect(result.tree[0]?.children[0]?.children[0]?.children).toHaveLength(2);
  });
  it("retains overlapping residuals without double-counting the headline", () => {
    const result = summarizeChangeDrivers([
      cell(0, 4, OPERATIONAL_UNSPECIFIED, { facility: null, classificationId: null, classification: "بلا تصنيف" }),
      cell(6, 2, OPERATIONAL_UNSPECIFIED, { classificationId: null, classification: "بلا تصنيف" }),
    ]);
    expect(result.totals).toEqual({ previous: 6, current: 6, delta: 0, increase: 4, decrease: 4 });
    expect(result.unregistered.current).toBe(4);
    expect(result.unclassified.current).toBe(6);
    expect(result.unspecifiedWing.current).toBe(6);
    reconcile(result.tree);
  });
  it("drills into exact known site and null class/wing, never an approximate residual", () => {
    const result = summarizeChangeDrivers([
      cell(0, 4, OPERATIONAL_UNSPECIFIED, { classificationId: null, classification: "بلا تصنيف" }),
      cell(0, 1, "1", { facility: null }),
    ]);
    const known = result.tree[0]!.children[0]!;
    const wing = known.children[0]!.children[0]!;
    const period = { from: "2025-06-24", to: "2025-06-30" };
    expect(driverDrillthrough(wing, period)).toEqual({ facility: facility.name, hasClassification: "false", wingCode: OPERATIONAL_UNSPECIFIED,
      ...period, excludeTechnicalDuplicates: "true" });
    expect(driverDrillthrough(result.tree[0]!.children[1]!, period)).toBeNull();
    expect(driverShare(2, 0)).toBeNull();
    expect(driverShare(2, 5)).toBe(40);
    expect(changePeriods({ end: "2025-06-30", days: 7 })).toEqual([{ from: "2025-06-17", to: "2025-06-23" }, period]);
  });
});

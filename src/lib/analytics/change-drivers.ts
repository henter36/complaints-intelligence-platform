import { warningPeriods, type WarningScope, type WarningSite, type WarningPeriod } from "./early-warning";
import { OPERATIONAL_UNSPECIFIED } from "./operational-categorical-key";

export const MAX_DRIVER_PDF_CELLS = 1000;
export type DriverLevel = "region" | "facility" | "classification" | "wing";
export type DriverCell = {
  region: string; facility: WarningSite | null; classificationId: string | null; classification: string;
  wing: string; previous: number; current: number; unavailable: boolean;
};
export type DriverTotals = { previous: number; current: number; delta: number; increase: number; decrease: number };
export type DriverNode = DriverTotals & {
  key: string; level: DriverLevel; label: string; facilityName?: string;
  classificationId?: string | null; wing?: string; unavailable?: boolean; children: DriverNode[];
};
export type ChangeDriversSnapshot = {
  scope: WarningScope; options: WarningSite[]; regions: string[]; periods: [WarningPeriod, WarningPeriod]; asOf: string;
  totals: DriverTotals; unregistered: DriverTotals; unclassified: DriverTotals; unspecifiedWing: DriverTotals;
  tree: DriverNode[]; classifications: DriverNode[]; cells: number;
};

export function changePeriods(scope: Pick<WarningScope, "end" | "days">): [WarningPeriod, WarningPeriod] {
  const periods = warningPeriods(scope.end, scope.days);
  return [periods.at(-2)!, periods.at(-1)!];
}
function emptyTotals(): DriverTotals { return { previous: 0, current: 0, delta: 0, increase: 0, decrease: 0 }; }
function addTotals(totals: DriverTotals, cell: DriverCell) {
  const delta = cell.current - cell.previous;
  totals.previous += cell.previous;
  totals.current += cell.current;
  totals.delta += delta;
  totals.increase += Math.max(0, delta);
  totals.decrease += Math.max(0, -delta);
}
type NodeMeta = Pick<DriverNode, "key" | "label" | "level" | "facilityName" | "classificationId" | "wing" | "unavailable">;
type MutableNode = NodeMeta & DriverTotals & { children: Map<string, MutableNode> };
function addNode(nodes: Map<string, MutableNode>, meta: NodeMeta, cell: DriverCell): MutableNode {
  let node = nodes.get(meta.key);
  if (!node) { node = { ...meta, ...emptyTotals(), children: new Map() }; nodes.set(meta.key, node); }
  addTotals(node, cell);
  return node;
}
function compareDrivers(a: DriverNode, b: DriverNode): number {
  return Math.abs(b.delta) - Math.abs(a.delta) || b.increase - a.increase || b.current - a.current ||
    a.label.localeCompare(b.label, "ar") || a.key.localeCompare(b.key);
}
export function rankDriverFacilities(tree: DriverNode[]): DriverNode[] {
  return tree.flatMap(region => region.children.map(site => ({
    ...site, key: JSON.stringify([region.key, site.key]), label: region.label + " / " + site.label, children: [],
  }))).sort(compareDrivers);
}
function finalize(nodes: Map<string, MutableNode>): DriverNode[] {
  return [...nodes.values()].map(node => ({ ...node, children: finalize(node.children) }))
    .sort(compareDrivers);
}
function addHierarchy(root: Map<string, MutableNode>, cell: DriverCell) {
  const region = addNode(root, { key: cell.region, label: cell.region, level: "region" }, cell);
  const facilityName = cell.facility?.name;
  const site = addNode(region.children, {
    key: cell.facility?.id ?? "__unregistered__", label: facilityName ?? "سجلات بلا سجن مسجل",
    level: "facility", facilityName, unavailable: cell.unavailable,
  }, cell);
  const classification = addNode(site.children, {
    key: cell.classificationId ?? "__unclassified__", label: cell.classification, level: "classification",
    facilityName, classificationId: cell.classificationId,
  }, cell);
  addNode(classification.children, {
    key: cell.wing, label: cell.wing === OPERATIONAL_UNSPECIFIED ? "جناح غير محدد" : cell.wing, level: "wing",
    facilityName, classificationId: cell.classificationId, wing: cell.wing,
  }, cell);
}

/** Atomic scope = canonical region × registered facility (or residual) × classification × wing. */
export function summarizeChangeDrivers(cells: DriverCell[]) {
  const totals = emptyTotals(), unregistered = emptyTotals(), unclassified = emptyTotals(), unspecifiedWing = emptyTotals();
  const tree = new Map<string, MutableNode>(), classifications = new Map<string, MutableNode>();
  for (const cell of cells) {
    addTotals(totals, cell);
    if (!cell.facility) addTotals(unregistered, cell);
    if (!cell.classificationId) addTotals(unclassified, cell);
    if (cell.wing === OPERATIONAL_UNSPECIFIED) addTotals(unspecifiedWing, cell);
    addHierarchy(tree, cell);
    addNode(classifications, { key: cell.classificationId ?? "__unclassified__", label: cell.classification, level: "classification" }, cell);
  }
  return { totals, unregistered, unclassified, unspecifiedWing, tree: finalize(tree), classifications: finalize(classifications), cells: cells.length };
}

export function driverDrillthrough(node: DriverNode, period: WarningPeriod): Record<string, string> | null {
  if (!node.facilityName) return null; // No approximate drillthrough across unresolved identities or region aliases.
  const query: Record<string, string> = { facility: node.facilityName, from: period.from, to: period.to, excludeTechnicalDuplicates: "true" };
  if (node.classificationId === null) query.hasClassification = "false";
  else if (node.classificationId) query.classificationId = node.classificationId;
  if (node.wing) query.wingCode = node.wing;
  return query;
}
export function driverShare(part: number, total: number): number | null {
  return total > 0 ? Math.round(part / total * 1000) / 10 : null;
}

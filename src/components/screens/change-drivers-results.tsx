"use client";

import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { driverDrillthrough, driverShare, rankDriverFacilities, type ChangeDriversSnapshot, type DriverNode, type DriverTotals } from "@/lib/analytics/change-drivers";
import type { WarningPeriod } from "@/lib/analytics/early-warning";

type Open = (query: Record<string, string>) => void;
const signed = (value: number) => value > 0 ? "+" + value : String(value);
function color(value: number): string {
  if (value > 0) return "text-red-700 dark:text-red-300";
  if (value < 0) return "text-emerald-700 dark:text-emerald-300";
  return "text-muted-foreground";
}
const PAGE_SIZE = 12;

function Summary({ totals }: Readonly<{ totals: DriverTotals }>) {
  const metrics = [
    { label: "الفترة السابقة", value: totals.previous, tone: "" }, { label: "الفترة الحالية", value: totals.current, tone: "" },
    { label: "زيادات المجموعات", value: totals.increase, tone: color(1) }, { label: "انخفاضات المجموعات", value: totals.decrease, tone: color(-1) },
    { label: "صافي التغير", value: signed(totals.delta), tone: color(totals.delta) },
  ];
  const peak = Math.max(1, totals.increase, totals.decrease);
  return <Card><CardContent className="p-4 space-y-4">
    <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">{metrics.map(metric => <div key={metric.label} className="rounded-lg bg-muted/40 p-3">
      <p className="text-xs text-muted-foreground">{metric.label}</p><p className={"text-2xl font-semibold tabular-nums mt-1 " + metric.tone}>{metric.value}</p>
    </div>)}</div>
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2" aria-label="الزيادات والانخفاضات المتقابلة">
      <div className="h-4 rounded bg-muted flex justify-end"><div className="rounded bg-red-600" style={{ width: totals.increase / peak * 100 + "%" }} /></div>
      <div className="text-xs font-medium">صافي {signed(totals.delta)}</div>
      <div className="h-4 rounded bg-muted flex"><div className="rounded bg-emerald-600" style={{ width: totals.decrease / peak * 100 + "%" }} /></div>
    </div>
    <p className="text-sm text-muted-foreground">{totals.previous} + {totals.increase} − {totals.decrease} = {totals.current}. الزيادات والانخفاضات تحسب على مستوى السجن × التصنيف × الجناح؛ لا تجمع مستويات الشجرة معًا.</p>
  </CardContent></Card>;
}

function EvidenceButtons({ node, periods, onOpen }: Readonly<{ node: DriverNode; periods: WarningPeriod[]; onOpen?: Open }>) {
  if (!onOpen) return null;
  const previous = driverDrillthrough(node, periods[0]!);
  const current = driverDrillthrough(node, periods[1]!);
  if (!previous || !current) return null;
  return <div className="flex flex-wrap gap-1.5">
    <Button size="sm" variant="outline" onClick={() => onOpen(previous)}>السابقة ({node.previous})</Button>
    <Button size="sm" variant="outline" onClick={() => onOpen(current)}>الحالية ({node.current})</Button>
  </div>;
}

function DriverItem({ node, totals, periods, onOpen }: Readonly<{ node: DriverNode; totals: DriverTotals; periods: WarningPeriod[]; onOpen?: Open }>) {
  const [expanded, setExpanded] = useState(false);
  const upShare = driverShare(node.increase, totals.increase);
  const downShare = driverShare(node.decrease, totals.decrease);
  return <div className="rounded-lg border p-3 space-y-3">
    <div className="flex justify-between gap-3 items-start">
      <div className="min-w-0"><p className="font-medium text-sm break-words">{node.label}</p>
        {node.unavailable && <p className="text-xs text-amber-700 dark:text-amber-300 mt-1">الموقع غير متاح لكامل النطاق؛ لا يُفسّر الانخفاض كتحسن.</p>}
        {node.level === "facility" && (node.previous === 0 || node.current === 0) && <p className="text-xs text-muted-foreground mt-1">لا سجلات في إحدى الفترتين؛ تحقق من اكتمال التوريد.</p>}
      </div>
      <p className={"text-lg font-semibold tabular-nums " + color(node.delta)}>{signed(node.delta)}</p>
    </div>
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
      <div><p className="text-muted-foreground">السابقة ← الحالية</p><p className="font-medium">{node.previous} ← {node.current}</p></div>
      <div><p className="text-muted-foreground">زيادات</p><p className="font-medium text-red-700 dark:text-red-300">+{node.increase} {upShare === null ? "" : "(" + upShare + "%)"}</p></div>
      <div><p className="text-muted-foreground">انخفاضات</p><p className="font-medium text-emerald-700 dark:text-emerald-300">−{node.decrease} {downShare === null ? "" : "(" + downShare + "%)"}</p></div>
      <div className="flex justify-end">{node.children.length > 0 && <Button size="sm" variant="ghost" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? "إخفاء التفصيل" : "عرض التفصيل"}</Button>}</div>
    </div>
    <EvidenceButtons node={node} periods={periods} onOpen={onOpen} />
    {expanded && <div className="border-s-2 ps-3"><DriverList nodes={node.children} totals={node} periods={periods} onOpen={onOpen} /></div>}
  </div>;
}
function DriverList({ nodes, totals, periods, onOpen }: Readonly<{ nodes: DriverNode[]; totals: DriverTotals; periods: WarningPeriod[]; onOpen?: Open }>) {
  const [page, setPage] = useState(1);
  const [direction, setDirection] = useState("all");
  const filtered = nodes.filter(node => direction === "all" || (direction === "up" ? node.delta > 0 : node.delta < 0));
  const pages = Math.ceil(filtered.length / PAGE_SIZE);
  return <div className="space-y-2">
    <div className="flex items-center justify-between gap-2 text-xs"><span>{filtered.length} مجموعة</span>
      <label>الاتجاه <select className="rounded border bg-background p-1" value={direction} onChange={e => { setDirection(e.target.value); setPage(1); }}>
        <option value="all">الكل</option><option value="up">صافي ارتفاع</option><option value="down">صافي انخفاض</option>
      </select></label>
    </div>
    {filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(node => <DriverItem key={node.key} node={node} totals={totals} periods={periods} onOpen={onOpen} />)}
    {pages > 1 && <div className="flex items-center justify-between"><Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>السابق</Button><span className="text-xs">{page} / {pages}</span><Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>التالي</Button></div>}
  </div>;
}
export function ChangeDriversResults({ data, onOpen }: Readonly<{ data: ChangeDriversSnapshot; onOpen?: Open }>) {
  return <div className="space-y-4">
    <Summary totals={data.totals} />
    <Card><CardHeader><CardTitle className="text-base">اكتمال الإسناد</CardTitle></CardHeader><CardContent className="text-sm space-y-2">
      <p>بلا سجن مسجل: {data.unregistered.previous} ← {data.unregistered.current} | بلا تصنيف: {data.unclassified.previous} ← {data.unclassified.current} | بلا جناح: {data.unspecifiedWing.previous} ← {data.unspecifiedWing.current}</p>
      <p className="text-xs text-muted-foreground">هذه المجموعات متداخلة ولا تجمع، وتدخل في الإجمالي. عدم وجود سجلات لا يثبت عدم وجود شكاوى. التحليل يوضح المساهمة العددية لا السبب الجذري أو أثر المعالجة.</p>
    </CardContent></Card>
    {!data.cells ? <p className="p-4 border rounded text-sm text-muted-foreground">لا توجد سجلات في النطاق المختار؛ لا يمكن استنتاج غياب المشكلات.</p> :
      <><Card><CardHeader><CardTitle className="text-base">تفكيك التغير: المنطقة ← السجن ← التصنيف ← الجناح</CardTitle><p className="text-xs text-muted-foreground">مرتبة حسب القيمة المطلقة لصافي التغير. النسب من إجمالي الزيادات أو الانخفاضات للمستوى الأب.</p></CardHeader><CardContent>
        <DriverList nodes={data.tree} totals={data.totals} periods={data.periods} onOpen={onOpen} />
      </CardContent></Card>
      <Card><CardHeader><CardTitle className="text-base">ترتيب السجون عبر كامل النطاق</CardTitle></CardHeader><CardContent>
        <DriverList nodes={rankDriverFacilities(data.tree)} totals={data.totals} periods={data.periods} onOpen={onOpen} />
      </CardContent></Card>
      <Card><CardHeader><CardTitle className="text-base">مساهمات التصنيفات عبر كامل النطاق</CardTitle></CardHeader><CardContent>
        <DriverList nodes={data.classifications} totals={data.totals} periods={data.periods} />
      </CardContent></Card></>}
  </div>;
}

"use client";

import { useState } from "react";
import { ArrowDownLeft, FileSearch } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { IMPACT_LABELS, IMPACT_SETTINGS } from "@/lib/monitoring/impact-analysis";
import { OUTCOMES, OUTCOME_LABELS, outcomeOf, rankByDecline, type LeadershipCase, type LeadershipGroup, type Outcome } from "@/lib/monitoring/leadership-dashboard";

export const outcomeColors: Record<Outcome, string> = {
  decline: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  relapse: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  increase: "bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300",
  unchanged: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  pending: "bg-muted text-muted-foreground",
};
const head = "p-2.5 text-right whitespace-nowrap font-medium text-xs text-muted-foreground";
const cell = "p-2.5 text-sm tabular-nums whitespace-nowrap";
const PAGE_SIZE = 25;
const labelNumber = (value: number | null) => value === null ? "—" : value.toLocaleString("ar-SA");

function Pager({ page, count, onChange }: Readonly<{ page: number; count: number; onChange: (page: number) => void }>) {
  const pages = Math.ceil(count / PAGE_SIZE);
  if (pages <= 1) return null;
  return <div className="flex items-center justify-between gap-2 mt-3 text-sm">
    <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onChange(page - 1)}>السابق</Button>
    <span>{page} / {pages}</span>
    <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => onChange(page + 1)}>التالي</Button>
  </div>;
}

function GroupRows({ rows, onOpen }: Readonly<{ rows: LeadershipGroup[]; onOpen: (key: string) => void }>) {
  return <div className="overflow-x-auto">
    <table className="w-full text-right">
      <thead className="bg-muted/50"><tr>
        <th className={head} scope="col">الموقع</th><th className={head} scope="col">المتابعات</th>
        <th className={head} scope="col">تحتاج متابعة</th>
        {OUTCOMES.map(outcome => <th key={outcome} scope="col" className={head}>{OUTCOME_LABELS[outcome]}</th>)}
      </tr></thead>
      <tbody>{rows.map(row => <tr key={row.key} className="border-b last:border-0">
        <td className="p-2.5 min-w-40">
          <button type="button" className="text-primary font-medium text-sm text-right hover:underline" onClick={() => onOpen(row.key)}>
            {row.label} <ArrowDownLeft className="inline size-3" />
          </button>
          {row.region && <p className="text-xs text-muted-foreground">{row.region}</p>}
        </td>
        <td className={cell}>{row.total}</td><td className={cell}><span className="font-semibold">{row.attention}</span></td>
        {OUTCOMES.map(outcome => <td key={outcome} className={cell}>
          <span className={row[outcome] > 0 ? "rounded px-2 py-1 " + outcomeColors[outcome] : "text-muted-foreground"}>{row[outcome]}</span>
        </td>)}
      </tr>)}</tbody>
    </table>
    {!rows.length && <p className="p-4 text-sm text-muted-foreground">لا توجد متابعات في هذه القائمة.</p>}
  </div>;
}

export function LeadershipGroupTable({ title, rows, facilities = false, onOpen }: Readonly<{
  title: string; rows: LeadershipGroup[]; facilities?: boolean; onOpen: (key: string) => void;
}>) {
  const [declineOnly, setDeclineOnly] = useState(false);
  const [page, setPage] = useState(1);
  const displayed = declineOnly ? rankByDecline(rows) : rows;
  return <Card>
    <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
      <CardTitle className="text-base">{title}</CardTitle>
      {facilities && <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={declineOnly ? "outline" : "default"} aria-pressed={!declineOnly} onClick={() => { setDeclineOnly(false); setPage(1); }}>الحاجة للمتابعة</Button>
        <Button size="sm" variant={declineOnly ? "default" : "outline"} aria-pressed={declineOnly} onClick={() => { setDeclineOnly(true); setPage(1); }}>الانخفاض المستمر</Button>
      </div>}
    </CardHeader>
    <CardContent>
      <GroupRows rows={displayed.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)} onOpen={onOpen} />
      <Pager page={page} count={displayed.length} onChange={setPage} />
      <p className="text-xs text-muted-foreground mt-3">الترتيب بحسب عدد المتابعات، وليس مقياساً لأداء السجن ككل. اضغط على الموقع لتضييق النطاق.</p>
    </CardContent>
  </Card>;
}

function CaseRows({ rows, onOpen }: Readonly<{ rows: LeadershipCase[]; onOpen: (id: string) => void }>) {
  return <div className="overflow-x-auto">
    <table className="w-full text-right">
      <thead className="bg-muted/50"><tr>
        {["المتابعة", "السجن والتصنيف", "التدخل / المدة", "نتيجة القياس", "متوسط الأساس", "آخر فترة", "التغير", "الفترات", "التفاصيل"].map(text => <th key={text} scope="col" className={head}>{text}</th>)}
      </tr></thead>
      <tbody>{rows.map(row => <tr key={row.id} className="border-b last:border-0">
        <td className="p-2.5 text-sm min-w-36 max-w-64 break-words font-medium">{row.title}</td>
        <td className="p-2.5 text-sm min-w-36"><p>{row.facilityName}</p><p className="text-xs text-muted-foreground">{row.region} · {row.category} / {row.classification}</p></td>
        <td className={cell}><p>{row.interventionDate ?? "—"}</p><p className="text-xs text-muted-foreground">{row.periodDays} يوماً</p></td>
        <td className="p-2.5"><Badge className={outcomeColors[outcomeOf(row.status)]} variant="secondary">{IMPACT_LABELS[row.status]}</Badge></td>
        <td className={cell}>{labelNumber(row.baselineAverage)}</td><td className={cell}>{labelNumber(row.latestCount)}</td>
        <td className={cell} dir="ltr">{row.changePercent === null ? "—" : row.changePercent + "%"}</td>
        <td className={cell}>{row.completedAfter} / {IMPACT_SETTINGS.followupPeriods}</td>
        <td className="p-2.5"><Button size="sm" variant="outline" onClick={() => onOpen(row.id)}><FileSearch className="size-4" /> عرض القياس</Button></td>
      </tr>)}</tbody>
    </table>
    {!rows.length && <p className="p-4 text-sm text-muted-foreground">لا توجد متابعات بهذه النتيجة.</p>}
  </div>;
}

export function LeadershipCaseTable({ rows, onOpen }: Readonly<{ rows: LeadershipCase[]; onOpen: (id: string) => void }>) {
  const [outcome, setOutcome] = useState("all");
  const [page, setPage] = useState(1);
  const displayed = outcome === "all" ? rows : rows.filter(row => outcomeOf(row.status) === outcome);
  return <Card>
    <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
      <CardTitle className="text-base">تفاصيل المتابعات ({displayed.length})</CardTitle>
      <label className="flex items-center gap-2 text-sm"><span>النتيجة</span>
        <select className="rounded-md border bg-background px-3 py-2 text-sm" value={outcome} onChange={e => { setOutcome(e.target.value); setPage(1); }}>
          <option value="all">جميع النتائج</option>
          {OUTCOMES.map(value => <option key={value} value={value}>{OUTCOME_LABELS[value]}</option>)}
        </select>
      </label>
    </CardHeader>
    <CardContent>
      <CaseRows rows={displayed.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)} onOpen={onOpen} />
      <Pager page={page} count={displayed.length} onChange={setPage} />
    </CardContent>
  </Card>;
}

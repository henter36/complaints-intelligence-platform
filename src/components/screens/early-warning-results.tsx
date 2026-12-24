"use client";

import { useState } from "react";
import { ArrowUpRight, FileSearch, ClipboardPlus, AlertTriangle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useMonitoringNavigation } from "@/components/shared/monitoring-navigation-context";
import {
  WARNING_LABELS, warningDrillthrough, type EarlyWarning, type EarlyWarningSnapshot,
  type WarningSignal, type WarningPeriod,
} from "@/lib/analytics/early-warning";

const PAGE_SIZE = 15;
type Drilldown = (query: Record<string, string>) => void;
const signalClass: Record<WarningSignal, string> = {
  EMERGING: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  SURGE: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  ACCELERATING: "bg-orange-100 text-orange-900 dark:bg-orange-950 dark:text-orange-200",
  COMPOSITION_SHIFT: "bg-violet-100 text-violet-900 dark:bg-violet-950 dark:text-violet-200",
};
const signed = (n: number) => (n > 0 ? "+" : "") + n;

function Pager({ page, total, setPage }: Readonly<{ page: number; total: number; setPage: (n: number) => void }>) {
  const pages = Math.ceil(total / PAGE_SIZE);
  if (pages < 2) return null;
  return <div className="flex items-center justify-between gap-2 text-sm">
    <Button size="sm" variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>السابق</Button>
    <span>{page} / {pages}</span>
    <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>التالي</Button>
  </div>;
}

function CoverageDetails({ data }: Readonly<{ data: EarlyWarningSnapshot }>) {
  const unavailable = data.coverage.filter(site => site.status !== "OBSERVED");
  const [page, setPage] = useState(1);
  if (!unavailable.length) return null;
  return <Card className="border-amber-300 dark:border-amber-900">
    <CardHeader><CardTitle className="flex items-center gap-2 text-base"><AlertTriangle className="size-4 text-amber-600" /> مواقع لم تدخل التقييم ({unavailable.length})</CardTitle></CardHeader>
    <CardContent className="space-y-3">
      <p className="text-xs text-muted-foreground">غياب سجلات الشكاوى في فترة لا يثبت انعدامها أو انقطاع التوريد؛ لا يصدر تنبيه مبني على خط أساس غير قابل للمقارنة.</p>
      <details>
        <summary className="cursor-pointer font-medium text-sm">عرض المواقع والفترات غير المرصودة</summary>
        <div className="overflow-x-auto mt-3">
          <table className="w-full text-sm text-right">
            <thead className="bg-muted/60"><tr><th className="p-2.5" scope="col">المنطقة / السجن</th><th className="p-2.5" scope="col">السبب / الفترات</th></tr></thead>
            <tbody>{unavailable.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(site => <tr key={site.id} className="border-b">
              <td className="p-2.5">{site.region} / {site.name}</td>
              <td className="p-2.5">{site.status === "SITE_UNAVAILABLE" ? "الموقع غير متاح لكامل نطاق القياس" : site.unobserved.map(index => {
                const period = data.periods[index]!;
                return period.from + " – " + period.to;
              }).join("، ")}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <Pager page={page} total={unavailable.length} setPage={setPage} />
      </details>
    </CardContent>
  </Card>;
}

function SpreadDetails({ data, onOpen }: Readonly<{ data: EarlyWarningSnapshot; onOpen?: Drilldown }>) {
  if (!data.spread.length) return null;
  const current = data.periods.at(-1)!;
  return <Card>
    <CardHeader><CardTitle className="text-base">انتشار إشارات الارتفاع بين السجون</CardTitle></CardHeader>
    <CardContent className="space-y-3">
      <p className="text-xs text-muted-foreground">تصنيفات ظهرت فيها إشارة ارتفاع حجمي في ثلاثة سجون أو أكثر داخل النطاق المختار؛ ليس دليلاً على انتقال سبب المشكلة بينها.</p>
      {data.spread.map(spread => <details key={spread.classificationId} className="rounded-md border p-3">
        <summary className="cursor-pointer text-sm font-medium">
          {spread.category} / {spread.classification} — {spread.sites.length} سجون، {spread.currentTotal} شكوى في الفترة الحالية
        </summary>
        <ul className="mt-3 grid gap-2 sm:grid-cols-2">{spread.sites.map(site => <li key={site.id} className="rounded border bg-muted/30 flex items-center justify-between gap-2 p-2 text-sm">
          <span>{site.region} / {site.name} ({site.current})</span>
          {onOpen && <Button size="sm" variant="ghost" onClick={() => onOpen(warningDrillthrough({ name: site.name, classificationId: spread.classificationId }, current))}>عرض الشكاوى</Button>}
        </li>)}</ul>
      </details>)}
    </CardContent>
  </Card>;
}

function WarningTimeline({ alert, periods, onOpen }: Readonly<{ alert: EarlyWarning; periods: WarningPeriod[]; onOpen?: Drilldown }>) {
  const peak = Math.max(1, ...alert.counts);
  return <details className="mt-3">
    <summary className="cursor-pointer text-sm text-primary font-medium">مسار الفترات والأدلة</summary>
    <div className="space-y-2 mt-3">
      {periods.map((period, i) => <div key={period.from} className="grid grid-cols-[minmax(116px,1fr)_1fr_auto] gap-2 items-center text-xs">
        <span dir="ltr">{period.from} – {period.to}</span>
        <div className="flex items-center gap-2">
          <div className="h-2 rounded-full bg-muted flex-1" aria-hidden="true">
            <div className={"h-2 rounded-full " + (i === periods.length - 1 ? "bg-rose-600" : "bg-slate-400")} style={{ width: `${alert.counts[i]! / peak * 100}%` }} />
          </div><span className="tabular-nums">{alert.counts[i]}</span>
        </div>
        {onOpen && <Button size="sm" variant="ghost" aria-label={`عرض شكاوى ${period.from} إلى ${period.to}`} onClick={() => onOpen(warningDrillthrough(alert, period))}>عرض</Button>}
      </div>)}
      <p className="text-xs text-muted-foreground">حد الارتفاع عن خط الأساس: {alert.surgeThreshold} شكوى. حد التصاعد لفترتين: {alert.recentThreshold} شكوى في كل منهما.</p>
      {alert.signals.includes("COMPOSITION_SHIFT") && <p className="text-xs text-muted-foreground">حصة التصنيف: {alert.baselineShare}% في الأساس مقابل {alert.currentShare}% حالياً؛ فرق {signed(alert.shareChangePoints)} نقطة مئوية.</p>}
    </div>
  </details>;
}

function WarningCard({ alert, periods, onOpen }: Readonly<{ alert: EarlyWarning; periods: WarningPeriod[]; onOpen?: Drilldown }>) {
  const navigateToMonitoring = useMonitoringNavigation();
  return <Card className="border-s-4 border-s-amber-500">
    <CardHeader className="pb-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0"><p className="text-xs text-muted-foreground">{alert.region} / {alert.name}</p>
          <CardTitle className="text-base mt-1">{alert.category} / {alert.classification}</CardTitle></div>
        <div className="flex flex-wrap gap-1.5">{alert.signals.map(signal => <Badge key={signal} variant="secondary" className={signalClass[signal]}>{WARNING_LABELS[signal]}</Badge>)}</div>
      </div>
    </CardHeader>
    <CardContent>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
        {[{ label: "الفترة الحالية", value: alert.current }, { label: "الفترة السابقة", value: alert.previous },
          { label: "وسيط الأساس", value: alert.baselineMedian }, { label: "الزيادة عن الوسيط", value: signed(alert.absoluteRise) }].map(metric =>
          <div key={metric.label} className="rounded-md bg-muted/40 p-2.5"><p className="text-xs text-muted-foreground">{metric.label}</p><p className="text-xl font-semibold tabular-nums mt-1">{metric.value}</p></div>)}
      </div>
      <p className="text-xs text-muted-foreground mt-3">التغير النسبي: {alert.changePercent === null ? "غير معروض لانخفاض الأساس" : signed(alert.changePercent) + "%"}</p>
      <WarningTimeline alert={alert} periods={periods} onOpen={onOpen} />
      <div className="mt-3 flex gap-2 flex-wrap">
        {onOpen && <Button size="sm" variant="outline" onClick={() => onOpen(warningDrillthrough(alert, periods.at(-1)!))}><FileSearch className="size-4" /> شكاوى الفترة الحالية</Button>}
        {navigateToMonitoring && alert.monitorable && <Button size="sm" variant="outline" onClick={() => navigateToMonitoring({ facility: alert.name, classificationId: alert.classificationId })}><ClipboardPlus className="size-4" /> تسجيل متابعة</Button>}
      </div>
    </CardContent>
  </Card>;
}

function WarningList({ data, onOpen }: Readonly<{ data: EarlyWarningSnapshot; onOpen?: Drilldown }>) {
  const [kind, setKind] = useState("");
  const [page, setPage] = useState(1);
  const filtered = kind ? data.alerts.filter(alert => alert.signals.includes(kind as WarningSignal)) : data.alerts;
  return <section className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-base font-semibold flex items-center gap-2"><ArrowUpRight className="size-4" /> الإنذارات حسب مقدار الارتفاع ({filtered.length})</h2>
      <label className="flex items-center gap-2 text-sm"><span>نوع الإشارة</span>
        <select className="rounded-md border bg-background px-3 py-2" value={kind} onChange={e => { setKind(e.target.value); setPage(1); }}>
          <option value="">جميع الإشارات</option>
          {Object.entries(WARNING_LABELS).map(([signal, label]) => <option key={signal} value={signal}>{label}</option>)}
        </select>
      </label>
    </div>
    {!filtered.length && <p className="rounded-md border p-4 text-sm text-muted-foreground">لا توجد إشارات مستوفية للشروط في المواقع القابلة للتقييم ضمن هذا النطاق.</p>}
    <div className="grid gap-3 xl:grid-cols-2">
      {filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(alert => <WarningCard key={alert.id + ":" + alert.classificationId} alert={alert} periods={data.periods} onOpen={onOpen} />)}
    </div>
    <Pager page={page} total={filtered.length} setPage={setPage} />
  </section>;
}

export function EarlyWarningResults({ data, onOpen }: Readonly<{ data: EarlyWarningSnapshot; onOpen?: Drilldown }>) {
  const stats = [
    { label: "إنذارات مرصودة", value: data.alerts.length, color: "text-rose-700 dark:text-rose-300" },
    { label: "السجون ذات الإشارات", value: data.affectedSites, color: "text-amber-700 dark:text-amber-300" },
    { label: "تصنيفات منتشرة", value: data.spread.length, color: "text-violet-700 dark:text-violet-300" },
    { label: "مواقع لم تدخل التقييم", value: data.totalSites - data.assessedSites, color: "text-muted-foreground" },
  ];
  return <div className="space-y-4">
    <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">{stats.map(stat => <Card key={stat.label}><CardContent className="p-4">
      <p className="text-xs text-muted-foreground">{stat.label}</p><p className={"text-3xl font-semibold mt-2 tabular-nums " + stat.color}>{stat.value}</p>
    </CardContent></Card>)}</div>
    <p className="text-sm text-muted-foreground">رُصد نشاط في جميع الفترات لدى {data.assessedSites} من {data.totalSites} موقعاً مسجلاً. وجود سجلات لا يثبت اكتمال التوريد. النتائج إشارات وصفية للتحقق وليست توقعاً مؤكداً أو إثباتاً لوجود خلل.</p>
    <CoverageDetails data={data} />
    <SpreadDetails data={data} onOpen={onOpen} />
    {data.assessedSites ? <WarningList data={data} onOpen={onOpen} /> : <p className="rounded-md border p-4 text-sm text-muted-foreground">لا يوجد موقع قابل للتقييم في هذا النطاق. غيّر تاريخ النهاية أو المدة أو الموقع؛ لا يمكن استنتاج غياب المشكلات.</p>}
  </div>;
}

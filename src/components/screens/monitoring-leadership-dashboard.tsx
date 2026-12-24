"use client";

import { useEffect, useState } from "react";
import { BarChart3, Download, RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { OUTCOMES, OUTCOME_LABELS, type LeadershipDashboard, type LeadershipFilters, type LeadershipFacility, type OutcomeCounts } from "@/lib/monitoring/leadership-dashboard";
import { LeadershipCaseTable, LeadershipGroupTable, outcomeColors } from "./monitoring-leadership-tables";

const selectClass = "rounded-md border bg-background px-3 py-2 text-sm w-full";
const defaults: LeadershipFilters = { region: "", facilityId: "", periodDays: "", archived: false };
const urlKeys = { region: "monitorRegion", facilityId: "monitorFacilityId", periodDays: "monitorPeriodDays", archived: "monitorArchived" } as const;
function initialFilters(): LeadershipFilters {
  if (typeof window === "undefined") return defaults;
  const params = new URLSearchParams(window.location.search);
  const periodDays = params.get(urlKeys.periodDays) ?? "";
  return {
    region: params.get(urlKeys.region) ?? "", facilityId: params.get(urlKeys.facilityId) ?? "",
    periodDays: ["7", "14", "30"].includes(periodDays) ? periodDays : "",
    archived: params.get(urlKeys.archived) === "true",
  };
}
function persistFilters(filters: LeadershipFilters) {
  const params = new URLSearchParams(window.location.search);
  for (const key of Object.keys(urlKeys) as (keyof typeof urlKeys)[]) {
    if (filters[key]) params.set(urlKeys[key], String(filters[key]));
    else params.delete(urlKeys[key]);
  }
  window.history.replaceState(null, "", `/?${params}`);
}
function requestParams(filters: LeadershipFilters): string {
  return new URLSearchParams({ ...filters, archived: String(filters.archived) }).toString();
}

function OutcomeSummary({ totals }: Readonly<{ totals: OutcomeCounts }>) {
  return <Card>
    <CardContent className="p-4 space-y-3">
      <div className="flex flex-wrap justify-between gap-2 text-sm">
        <h2 className="font-semibold">توزيع نتائج المتابعات</h2>
        <span className="text-muted-foreground">ذات نتيجة مصنفة: {totals.judged} من {totals.total}</span>
      </div>
      <div className="h-4 rounded-full overflow-hidden flex bg-muted" aria-hidden="true">
        {OUTCOMES.map(outcome => <div key={outcome} className={outcomeColors[outcome].split(" ")[0]} style={{ width: totals.total ? `${totals[outcome] / totals.total * 100}%` : "0%" }} />)}
      </div>
      <div className="flex flex-wrap gap-2">{OUTCOMES.map(outcome => <span key={outcome} className={"rounded px-2.5 py-1 text-xs " + outcomeColors[outcome]}>{OUTCOME_LABELS[outcome]}: {totals[outcome]}</span>)}</div>
    </CardContent>
  </Card>;
}
function LeadershipSummary({ data }: Readonly<{ data: LeadershipDashboard }>) {
  const stats = [
    { label: "إجمالي المتابعات", value: data.totals.total, color: "", subtitle: `${data.facilityCount} سجن · ${data.regionCount} منطقة` },
    { label: "انخفاض مستمر", value: data.totals.decline, color: "text-emerald-700 dark:text-emerald-300", subtitle: "ثلاث فترات لاحقة متصلة على الأقل" },
    { label: "تحتاج متابعة", value: data.totals.attention, color: "text-rose-700 dark:text-rose-300", subtitle: "عودة أو ارتفاع أو لا تغير واضح" },
    { label: "لم تنضج نتيجة القياس", value: data.totals.pending, color: "text-muted-foreground", subtitle: "تغطية أو حجم أو مدة غير كافية" },
  ];
  return <>
    <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">{stats.map(stat => <Card key={stat.label}><CardContent className="p-4">
      <p className="text-sm text-muted-foreground">{stat.label}</p><p className={"text-3xl font-semibold tabular-nums mt-2 " + stat.color}>{stat.value}</p><p className="text-xs text-muted-foreground mt-1">{stat.subtitle}</p>
    </CardContent></Card>)}</div>
    <OutcomeSummary totals={data.totals} />
  </>;
}

export function MonitoringLeadershipDashboard({ onOpen }: Readonly<{ onOpen: (id: string, archived: boolean) => void }>) {
  const [filters, setFilters] = useState(initialFilters);
  const [data, setData] = useState<LeadershipDashboard | null>(null);
  const [options, setOptions] = useState<LeadershipFacility[]>([]);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const query = requestParams(filters);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`/api/monitoring/dashboard?${query}`, { signal: controller.signal, cache: "no-store" });
        const result = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) {
          if (Array.isArray(result.options)) setOptions(result.options);
          setError(result.error?.message ?? "تعذر تحميل قياس المتابعات."); return;
        }
        if (!Array.isArray(result.options) || !Array.isArray(result.cases)) { setError("استجابة القياس غير صالحة."); return; }
        setData(result); setOptions(result.options); setError("");
      } catch {
        if (!controller.signal.aborted) setError("تعذر الاتصال بالخادم.");
      }
    })();
    return () => controller.abort();
  }, [query, refresh]);
  function apply(next: LeadershipFilters) {
    persistFilters(next); setFilters(next); setData(null); setError(""); setRefresh(r => r + 1);
  }
  const regions = [...new Set(options.map(f => f.region))].sort((a, b) => a.localeCompare(b, "ar"));
  const facilities = options.filter(f => !filters.region || f.region === filters.region);
  const selectRegion = (region: string) => apply({ ...filters, region, facilityId: "" });
  return <div className="space-y-4" dir="rtl">
    <PageHeader title="لوحة قياس أثر المعالجات" description="النتائج المرصودة للمتابعات الرقابية حسب المنطقة والسجن، دون افتراض أثر سببي للتدخل." icon={<BarChart3 className="size-6" />}
      actions={<><Button variant="outline" onClick={() => apply(filters)}><RefreshCw className="size-4" /> تحديث</Button>
        {data && <Button asChild><a href={`/api/monitoring/dashboard/pdf?${query}`} download><Download className="size-4" /> تصدير كامل النطاق PDF</a></Button>}</>} />
    <Card><CardContent className="p-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <label className="text-xs text-muted-foreground space-y-1"><span>المنطقة</span>
        <select className={selectClass} value={filters.region} onChange={e => selectRegion(e.target.value)}>
          <option value="">جميع المناطق</option>{regions.map(region => <option key={region} value={region}>{region}</option>)}
        </select>
      </label>
      <label className="text-xs text-muted-foreground space-y-1"><span>السجن</span>
        <select className={selectClass} value={filters.facilityId} onChange={e => apply({ ...filters, facilityId: e.target.value })}>
          <option value="">جميع السجون</option>{facilities.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
      </label>
      <label className="text-xs text-muted-foreground space-y-1"><span>مدة القياس</span>
        <select className={selectClass} value={filters.periodDays} onChange={e => apply({ ...filters, periodDays: e.target.value })}>
          <option value="">جميع المدد</option>{["7", "14", "30"].map(days => <option key={days} value={days}>{days} يوماً</option>)}
        </select>
      </label>
      <label className="text-xs text-muted-foreground space-y-1"><span>نوع المتابعات</span>
        <select className={selectClass} value={String(filters.archived)} onChange={e => { setOptions([]); apply({ ...filters, archived: e.target.value === "true", region: "", facilityId: "" }); }}>
          <option value="false">الحالية</option><option value="true">المؤرشفة</option>
        </select>
      </label>
    </CardContent></Card>
    {error && <p role="alert" className="text-destructive text-sm">{error}</p>}
    {!data && !error && <output className="block text-muted-foreground p-4">جارٍ احتساب نتائج النطاق...</output>}
    {data && <div key={query + refresh} className="space-y-4">
      <LeadershipSummary data={data} />
      <p className="text-xs text-muted-foreground">البيانات محسوبة حتى {data.asOf.slice(0, 10)} (UTC). كل وحدة هي متابعة واحدة، وقد تتداخل المتابعات في نطاق الشكاوى. لا تجمع أعداد الشكاوى عبرها ولا تقيس حجم شكاوى السجن بالكامل.</p>
      {data.totals.total === 0 && <p className="rounded border p-5 text-sm text-muted-foreground">لا توجد متابعات في النطاق المختار. استخدم سجل المتابعات لإضافة متابعة جديدة.</p>}
      {data.totals.total > 0 && <>
        <LeadershipGroupTable title="النتائج حسب المنطقة" rows={data.regions} onOpen={selectRegion} />
        <LeadershipGroupTable title="السجون حسب نتائج المتابعات" rows={data.facilities} facilities onOpen={facilityId => apply({ ...filters, facilityId })} />
        <LeadershipCaseTable rows={data.cases} onOpen={id => onOpen(id, filters.archived)} />
      </>}
    </div>}
  </div>;
}

"use client";

import { useEffect, useState } from "react";
import { BellRing, Download, RefreshCw } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EarlyWarningResults } from "./early-warning-results";
import { EARLY_WARNING_CONFIG, lastCompletedUtcDate, type EarlyWarningSnapshot, type WarningScope, type WarningSite } from "@/lib/analytics/early-warning";

const selectClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";
function initialScope(): WarningScope {
  const fallback: WarningScope = { end: lastCompletedUtcDate(), days: 14, region: "", facilityId: "" };
  if (typeof window === "undefined") return fallback;
  const params = new URLSearchParams(window.location.search);
  const days = Number(params.get("ewDays"));
  return {
    end: params.get("ewEnd") ?? fallback.end, days: EARLY_WARNING_CONFIG.windowDays.find(value => value === days) ?? fallback.days,
    region: params.get("ewRegion") ?? "", facilityId: params.get("ewFacility") ?? "",
  };
}
function persistScope(scope: WarningScope) {
  const params = new URLSearchParams(window.location.search);
  params.set("analysisTab", "early-warning");
  params.set("ewEnd", scope.end); params.set("ewDays", String(scope.days));
  if (scope.region) params.set("ewRegion", scope.region); else params.delete("ewRegion");
  if (scope.facilityId) params.set("ewFacility", scope.facilityId); else params.delete("ewFacility");
  window.history.replaceState(null, "", `/?${params}`);
}
function scopeQuery(scope: WarningScope) { return new URLSearchParams({ ...scope, days: String(scope.days) }).toString(); }

export function EarlyWarningPanel({ onNavigateToExplorer }: Readonly<{ onNavigateToExplorer?: (query: Record<string, string>) => void }>) {
  const [scope, setScope] = useState(initialScope);
  const [data, setData] = useState<EarlyWarningSnapshot | null>(null);
  const [options, setOptions] = useState<WarningSite[]>([]);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const query = scopeQuery(scope);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`/api/analytics/early-warning?${query}`, { signal: controller.signal, cache: "no-store" });
        const result = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) { setError(result.error?.message ?? "تعذر احتساب الإنذارات."); return; }
        if (!Array.isArray(result.alerts) || !Array.isArray(result.coverage) || !Array.isArray(result.options) ||
            !Array.isArray(result.spread) || !Array.isArray(result.periods)) { setError("استجابة الإنذارات غير صالحة."); return; }
        setData(result); setOptions(result.options); setError("");
      } catch {
        if (!controller.signal.aborted) setError("تعذر الاتصال بالخادم.");
      }
    })();
    return () => controller.abort();
  }, [query, refresh]);
  function apply(next: WarningScope) {
    persistScope(next); setScope(next); setData(null); setError(""); setRefresh(r => r + 1);
  }
  const regions = [...new Set(options.map(site => site.region))].sort((a, b) => a.localeCompare(b, "ar"));
  const facilities = options.filter(site => !scope.region || site.region === scope.region);
  return <div className="space-y-4" dir="rtl">
    <div className="flex flex-wrap justify-between items-center gap-3">
      <div><h2 className="font-semibold text-lg flex items-center gap-2"><BellRing className="size-5" /> الإنذار المبكر للمشكلات الناشئة</h2>
        <p className="text-xs text-muted-foreground mt-1">نطاق قياس مستقل عن مرشحات التحليلات العامة؛ يقارن الشكاوى المسجلة في الفترة الأخيرة بخمس فترات سابقة متساوية.</p></div>
      <div className="flex gap-2 flex-wrap">
        <Button variant="outline" onClick={() => apply(scope)}><RefreshCw className="size-4" /> تحديث</Button>
        {data && data.alerts.length <= EARLY_WARNING_CONFIG.maxPdfAlerts && <Button asChild><a href={`/api/analytics/early-warning/pdf?${query}`} download><Download className="size-4" /> تصدير كامل النطاق PDF</a></Button>}
      </div>
    </div>
    <Card><CardContent className="p-4 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
      <label className="text-xs text-muted-foreground space-y-1"><span>نهاية الفترة</span>
        <input type="date" className={selectClass} value={scope.end} min="2000-01-01" max={lastCompletedUtcDate()} onChange={e => { if (e.target.value) apply({ ...scope, end: e.target.value }); }} />
      </label>
      <label className="text-xs text-muted-foreground space-y-1"><span>مدة كل فترة</span>
        <select value={scope.days} className={selectClass} onChange={e => {
          const days = EARLY_WARNING_CONFIG.windowDays.find(value => value === Number(e.target.value));
          if (days) apply({ ...scope, days });
        }}>
          {EARLY_WARNING_CONFIG.windowDays.map(days => <option key={days} value={days}>{days} يوماً</option>)}
        </select>
      </label>
      <label className="text-xs text-muted-foreground space-y-1"><span>المنطقة</span>
        <select value={scope.region} className={selectClass} onChange={e => apply({ ...scope, region: e.target.value, facilityId: "" })}>
          <option value="">جميع المناطق</option>{regions.map(region => <option key={region} value={region}>{region}</option>)}
        </select>
      </label>
      <label className="text-xs text-muted-foreground space-y-1"><span>السجن</span>
        <select value={scope.facilityId} className={selectClass} onChange={e => apply({ ...scope, facilityId: e.target.value })}>
          <option value="">جميع السجون</option>{facilities.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
        </select>
      </label>
    </CardContent></Card>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!data && !error && <output className="block text-sm text-muted-foreground p-4">جارٍ احتساب الإشارات من الشكاوى المسجلة...</output>}
    {data && <div key={query + refresh} className="space-y-4">
      <p className="text-xs text-muted-foreground">الفترة الحالية: {data.periods.at(-1)?.from} إلى {data.periods.at(-1)?.to} — تستبعد سجلات التكرار التقني. أُعيد الاحتساب من البيانات الحالية يوم {data.asOf.slice(0, 10)} (UTC).</p>
      {data.alerts.length > EARLY_WARNING_CONFIG.maxPdfAlerts && <p className="text-sm text-muted-foreground">عدد الإنذارات يتجاوز حد التصدير؛ اختر منطقة أو سجناً لتصدير نطاق أصغر.</p>}
      <EarlyWarningResults data={data} onOpen={onNavigateToExplorer} />
    </div>}
  </div>;
}

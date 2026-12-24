"use client";

import { useEffect, useState } from "react";
import { BellRing, Download, RefreshCw } from "lucide-react";
import { ShortWindowScope, initialScope, persistScope, scopeQuery } from "./short-window-scope";
import { Button } from "@/components/ui/button";
import { EarlyWarningResults } from "./early-warning-results";
import { EARLY_WARNING_CONFIG, type EarlyWarningSnapshot, type WarningScope, type WarningSite } from "@/lib/analytics/early-warning";

export function EarlyWarningPanel({ onNavigateToExplorer }: Readonly<{ onNavigateToExplorer?: (query: Record<string, string>) => void }>) {
  const [scope, setScope] = useState(() => initialScope("ew"));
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
    persistScope(next, "ew"); setScope(next); setData(null); setError(""); setRefresh(r => r + 1);
  }
  const regions = [...new Set(options.map(site => site.region))].sort((a, b) => a.localeCompare(b, "ar"));
  return <div className="space-y-4" dir="rtl">
    <div className="flex flex-wrap justify-between items-center gap-3">
      <div><h2 className="font-semibold text-lg flex items-center gap-2"><BellRing className="size-5" /> الإنذار المبكر للمشكلات الناشئة</h2>
        <p className="text-xs text-muted-foreground mt-1">نطاق قياس مستقل عن مرشحات التحليلات العامة؛ يقارن الشكاوى المسجلة في الفترة الأخيرة بخمس فترات سابقة متساوية.</p></div>
      <div className="flex gap-2 flex-wrap">
        <Button variant="outline" onClick={() => apply(scope)}><RefreshCw className="size-4" /> تحديث</Button>
        {data && data.alerts.length <= EARLY_WARNING_CONFIG.maxPdfAlerts && <Button asChild><a href={`/api/analytics/early-warning/pdf?${query}`} download><Download className="size-4" /> تصدير كامل النطاق PDF</a></Button>}
      </div>
    </div>
    <ShortWindowScope scope={scope} options={options} regions={regions} apply={apply} />
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!data && !error && <output className="block text-sm text-muted-foreground p-4">جارٍ احتساب الإشارات من الشكاوى المسجلة...</output>}
    {data && <div key={query + refresh} className="space-y-4">
      <p className="text-xs text-muted-foreground">الفترة الحالية: {data.periods.at(-1)?.from} إلى {data.periods.at(-1)?.to} — تستبعد سجلات التكرار التقني. أُعيد الاحتساب من البيانات الحالية يوم {data.asOf.slice(0, 10)} (UTC).</p>
      {data.alerts.length > EARLY_WARNING_CONFIG.maxPdfAlerts && <p className="text-sm text-muted-foreground">عدد الإنذارات يتجاوز حد التصدير؛ اختر منطقة أو سجناً لتصدير نطاق أصغر.</p>}
      <EarlyWarningResults data={data} onOpen={onNavigateToExplorer} />
    </div>}
  </div>;
}

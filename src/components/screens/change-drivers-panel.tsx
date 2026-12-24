"use client";

import { useEffect, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ShortWindowScope, initialScope, persistScope, scopeQuery } from "./short-window-scope";
import { ChangeDriversResults } from "./change-drivers-results";
import { type ChangeDriversSnapshot, MAX_DRIVER_PDF_CELLS } from "@/lib/analytics/change-drivers";
import type { WarningSite, WarningScope } from "@/lib/analytics/early-warning";

export function ChangeDriversPanel({ onNavigateToExplorer }: Readonly<{ onNavigateToExplorer?: (query: Record<string, string>) => void }>) {
  const [scope, setScope] = useState(() => initialScope("cd"));
  const [data, setData] = useState<ChangeDriversSnapshot | null>(null);
  const [options, setOptions] = useState<WarningSite[]>([]);
  const [regions, setRegions] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const query = scopeQuery(scope);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch("/api/analytics/change-drivers?" + query, { signal: controller.signal, cache: "no-store" });
        const result = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) { setError(result.error?.message ?? "تعذر احتساب التغير."); return; }
        if (!result.totals || !Array.isArray(result.tree) || !Array.isArray(result.classifications) || !Array.isArray(result.options) || !Array.isArray(result.regions) || result.periods?.length !== 2) {
          setError("استجابة التحليل غير مكتملة."); return;
        }
        setData(result); setOptions(result.options); setRegions(result.regions);
      } catch {
        if (!controller.signal.aborted) setError("تعذر الاتصال بالخادم.");
      }
    })();
    return () => controller.abort();
  }, [query, revision]);
  function apply(next: WarningScope) {
    persistScope(next, "cd"); setScope(next); setData(null); setError(""); setRevision(value => value + 1);
  }
  return <div className="space-y-4" dir="rtl">
    <div className="flex flex-wrap justify-between items-center gap-3">
      <div><h2 className="text-lg font-semibold">ما الذي ساهم في تغير الشكاوى؟</h2><p className="text-xs text-muted-foreground">نطاق مستقل؛ فترتان متتاليتان متساويتان، تستبعدان التكرار التقني.</p></div>
      <div className="flex gap-2"><Button variant="outline" onClick={() => apply(scope)}><RefreshCw className="size-4" /> تحديث</Button>
        {data && data.cells <= MAX_DRIVER_PDF_CELLS && <Button asChild><a href={"/api/analytics/change-drivers/pdf?" + query} download><Download className="size-4" /> تصدير PDF</a></Button>}
      </div>
    </div>
    <ShortWindowScope scope={scope} options={options} regions={regions} apply={apply} />
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!data && !error && <output className="block p-4 text-sm text-muted-foreground">جارٍ احتساب مساهمات التغير...</output>}
    {data && <div key={query + revision} className="space-y-4">
      <p className="text-xs text-muted-foreground">السابقة: {data.periods[0].from} إلى {data.periods[0].to} | الحالية: {data.periods[1].from} إلى {data.periods[1].to} (UTC).</p>
      {data.cells > MAX_DRIVER_PDF_CELLS && <p className="text-sm text-muted-foreground">عدد مجموعات التفاصيل يتجاوز حد التقرير؛ اختر منطقة أو سجناً لتصدير نطاق أصغر.</p>}
      <ChangeDriversResults data={data} onOpen={onNavigateToExplorer} />
    </div>}
  </div>;
}

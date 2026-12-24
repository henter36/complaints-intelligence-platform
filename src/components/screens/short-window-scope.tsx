"use client";
import { Card, CardContent } from "@/components/ui/card";
import { EARLY_WARNING_CONFIG, lastCompletedUtcDate, type WarningScope, type WarningSite } from "@/lib/analytics/early-warning";

const selectClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";
export function initialScope(prefix: "ew" | "cd"): WarningScope {
  const fallback: WarningScope = { end: lastCompletedUtcDate(), days: 14, region: "", facilityId: "" };
  if (typeof window === "undefined") return fallback;
  const params = new URLSearchParams(window.location.search);
  const days = Number(params.get(prefix + "Days"));
  return {
    end: params.get(prefix + "End") ?? fallback.end, days: EARLY_WARNING_CONFIG.windowDays.find(value => value === days) ?? fallback.days,
    region: params.get(prefix + "Region") ?? "", facilityId: params.get(prefix + "Facility") ?? "",
  };
}
export function persistScope(scope: WarningScope, prefix: "ew" | "cd") {
  const params = new URLSearchParams(window.location.search);
  params.set("analysisTab", prefix === "ew" ? "early-warning" : "change-drivers");
  params.set(prefix + "End", scope.end); params.set(prefix + "Days", String(scope.days));
  if (scope.region) params.set(prefix + "Region", scope.region); else params.delete(prefix + "Region");
  if (scope.facilityId) params.set(prefix + "Facility", scope.facilityId); else params.delete(prefix + "Facility");
  window.history.replaceState(null, "", `/?${params}`);
}
export function scopeQuery(scope: WarningScope) { return new URLSearchParams({ ...scope, days: String(scope.days) }).toString(); }

export function ShortWindowScope({ scope, options, regions, apply }: Readonly<{
  scope: WarningScope; options: WarningSite[]; regions: string[]; apply: (scope: WarningScope) => void;
}>) {
  const facilities = options.filter(site => !scope.region || site.region === scope.region);
  return <Card><CardContent className="p-4 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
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
    </CardContent></Card>;
}

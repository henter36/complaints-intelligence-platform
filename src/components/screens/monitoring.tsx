"use client";

import { useEffect, useState } from "react";
import { ClipboardList, Plus, RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { MonitoringCaseForm, type MonitoringPrefill } from "./monitoring-case-form";
import { MonitoringLeadershipDashboard } from "./monitoring-leadership-dashboard";
import { MonitoringImpactPanel } from "./monitoring-impact-panel";
import type { MonitoringCase, MonitoringDetail, MonitoringList, MonitoringOptions } from "@/lib/monitoring/monitoring-contract";

type ListResponse = MonitoringList & { options: MonitoringOptions };

function initialPrefill(): MonitoringPrefill | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  if (params.has("caseId")) return null;
  const facility = params.get("facility");
  const classificationId = params.get("classificationId");
  return facility && classificationId ? { facility, classificationId } : null;
}
const selectClass = "rounded-md border bg-background px-3 py-2 text-sm w-full";
function initialCaseId(): string | null {
  return typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("caseId");
}
function replaceCaseInUrl(id: string | null, archived?: boolean) {
  const params = new URLSearchParams(window.location.search);
  params.delete("facility");
  params.delete("classificationId");
  if (id) params.set("caseId", id);
  else params.delete("caseId");
  if (archived === true) params.set("monitorCaseArchived", "true");
  if (archived === false) params.delete("monitorCaseArchived");
  window.history.replaceState(null, "", `/?${params}`);
}

function MonitoringRegistry({ onNavigateToExplorer }: Readonly<{ onNavigateToExplorer: (query: Record<string, string>) => void }>) {
  const [prefill, setPrefill] = useState(initialPrefill);
  const [list, setList] = useState<ListResponse | null>(null);
  const [options, setOptions] = useState<MonitoringOptions | null>(null);
  const [page, setPage] = useState(1);
  const [facility, setFacility] = useState("");
  const [archived, setArchived] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("monitorCaseArchived") === "true");
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<string | null>(initialCaseId);
  const [detail, setDetail] = useState<MonitoringDetail | null>(null);
  const [form, setForm] = useState<{ record: MonitoringCase | null } | null>(null);
  const [listError, setListError] = useState("");
  const [detailError, setDetailError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ page: String(page), archived: String(archived) });
    if (facility) params.set("facilityId", facility);
    void (async () => {
      try {
        const response = await fetch(`/api/monitoring?${params}`, { signal: controller.signal, cache: "no-store" });
        const result = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) { setListError(result.error?.message ?? "تعذر تحميل المتابعات."); return; }
        setList(result);
        setOptions(result.options);
        setListError("");
      } catch {
        if (!controller.signal.aborted) setListError("تعذر الاتصال بالخادم.");
      }
    })();
    return () => controller.abort();
  }, [page, facility, archived, refresh]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`/api/monitoring/${encodeURIComponent(selected)}`, { signal: controller.signal, cache: "no-store" });
        const result = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) { setDetailError(result.error?.message ?? "تعذر تحميل القياس."); return; }
        setDetail(result);
        setDetailError("");
      } catch {
        if (!controller.signal.aborted) setDetailError("تعذر الاتصال بالخادم.");
      }
    })();
    return () => controller.abort();
  }, [selected, refresh]);

  function reload() {
    setList(null); setDetail(null); setListError(""); setDetailError(""); setRefresh(r => r + 1);
  }
  function resetList() { replaceCaseInUrl(null); setList(null); setPage(1); setSelected(null); setDetail(null); setDetailError(""); setListError(""); }
  function select(id: string) {
    if (selected === id) return;
    replaceCaseInUrl(id, archived); setSelected(id); setDetail(null); setDetailError("");
  }
  function saved(record: MonitoringCase) {
    replaceCaseInUrl(record.id, record.archived); setForm(null); setPrefill(null); setArchived(record.archived); setFacility(""); setPage(1); setSelected(record.id); reload();
  }
  const current = detail?.record.id === selected ? detail : null;
  const openForm = form ?? (prefill && options ? { record: null } : null);

  return (
    <div dir="rtl" className="space-y-4">
      <PageHeader title="المتابعة وقياس الأثر" description="سجل التوجيهات، تابع المشكلات، وقارن عدد الشكاوى قبل التدخل وبعده." icon={<ClipboardList className="size-6" />}
        actions={<><Button variant="outline" onClick={reload}><RefreshCw className="size-4" /> تحديث</Button><Button disabled={!options} onClick={() => setForm({ record: null })}><Plus className="size-4" /> إضافة متابعة</Button></>} />
      <div className="grid gap-4 lg:grid-cols-[minmax(260px,340px)_1fr]">
        <Card className="self-start">
          <CardContent className="p-4 space-y-3">
            <div className="flex items-center justify-between"><h2 className="font-semibold">سجل المتابعات</h2><Badge variant="secondary">{list?.total ?? "—"}</Badge></div>
            <label className="block text-xs text-muted-foreground" htmlFor="monitor-filter-facility">السجن</label>
            <select id="monitor-filter-facility" className={selectClass} value={facility} onChange={e => { resetList(); setFacility(e.target.value); }}>
              <option value="">جميع السجون</option>
              {options?.facilities.map(f => <option key={f.id} value={f.id}>{f.region ? f.region + " — " : ""}{f.name}</option>)}
            </select>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={archived} onChange={e => { resetList(); setArchived(e.target.checked); }} /><span>عرض المؤرشفة</span></label>
            {listError && <p role="alert" className="text-destructive text-sm">{listError}</p>}
            {!list && !listError && <output className="block text-sm text-muted-foreground">جارٍ التحميل...</output>}
            {list?.records.length === 0 && <p className="text-sm text-muted-foreground py-4">لا توجد متابعات في هذا النطاق.</p>}
            {list?.records.map(record => (
              <button type="button" key={record.id} aria-pressed={selected === record.id}
                className={`block w-full rounded-lg border p-3 text-right hover:bg-muted/60 ${selected === record.id ? "border-primary bg-muted" : ""}`} onClick={() => select(record.id)}>
                <p className="text-sm font-semibold break-words">{record.title}</p>
                <p className="text-xs text-muted-foreground mt-1">{record.facility.name} · {record.classification.nameAr}</p>
                <p className="text-xs mt-2">{record.interventionDate ? `تدخل: ${record.interventionDate}` : "بانتظار التدخل"}</p>
              </button>
            ))}
            {list && list.total > list.pageSize && <div className="flex items-center justify-between text-sm">
              <Button size="sm" variant="outline" disabled={page === 1} onClick={() => { setList(null); setPage(p => p - 1); }}>السابق</Button>
              <span>{page} / {Math.ceil(list.total / list.pageSize)}</span>
              <Button size="sm" variant="outline" disabled={page * list.pageSize >= list.total} onClick={() => { setList(null); setPage(p => p + 1); }}>التالي</Button>
            </div>}
          </CardContent>
        </Card>
        {current ? <MonitoringImpactPanel detail={current} onEdit={() => setForm({ record: current.record })} onNavigateToExplorer={onNavigateToExplorer} /> :
          <Card><CardContent className="flex flex-col items-center justify-center min-h-60 gap-3 text-muted-foreground">
            <ClipboardList className="size-12 opacity-40" />
            {detailError ? <p role="alert" className="text-destructive">{detailError}</p> : <p>{selected ? "جارٍ تحميل القياس..." : "اختر متابعة من السجل لعرض القياس"}</p>}
          </CardContent></Card>}
      </div>
      {openForm && options && <MonitoringCaseForm key={openForm.record?.id ?? "new"} record={openForm.record} options={options} prefill={prefill ?? undefined}
        onClose={() => {
          if (prefill) { replaceCaseInUrl(selected); }
          setForm(null);
          setPrefill(null);
        }} onSaved={saved} />}
    </div>
  );
}

function initialView(): "dashboard" | "registry" {
  if (typeof window === "undefined") return "dashboard";
  const params = new URLSearchParams(window.location.search);
  if (params.has("caseId") || params.get("monitorView") === "registry" || initialPrefill()) return "registry";
  return "dashboard";
}

export function Monitoring({ onNavigateToExplorer }: Readonly<{ onNavigateToExplorer: (query: Record<string, string>) => void }>) {
  const [view, setView] = useState(initialView);
  function switchView(next: "dashboard" | "registry", id?: string, archived = false) {
    const params = new URLSearchParams(window.location.search);
    params.set("monitorView", next);
    params.delete("facility"); params.delete("classificationId");
    if (id) params.set("caseId", id);
    else params.delete("caseId");
    if (archived) params.set("monitorCaseArchived", "true");
    else params.delete("monitorCaseArchived");
    window.history.pushState(null, "", `/?${params}`);
    setView(next);
  }
  return <div className="space-y-4" dir="rtl">
    <nav aria-label="أقسام المتابعة" className="flex flex-wrap gap-2">
      <Button variant={view === "dashboard" ? "default" : "outline"} aria-pressed={view === "dashboard"} onClick={() => { if (view !== "dashboard") switchView("dashboard"); }}>لوحة قياس الأثر</Button>
      <Button variant={view === "registry" ? "default" : "outline"} aria-pressed={view === "registry"} onClick={() => { if (view !== "registry") switchView("registry"); }}>سجل المتابعات</Button>
    </nav>
    {view === "dashboard" ? <MonitoringLeadershipDashboard onOpen={(id, archived) => switchView("registry", id, archived)} /> : <MonitoringRegistry onNavigateToExplorer={onNavigateToExplorer} />}
  </div>;
}

"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { MonitoringCase, MonitoringOptions } from "@/lib/monitoring/monitoring-contract";

export type MonitoringPrefill = { facility?: string; classificationId?: string };
const selectClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";
type Props = {
  record: MonitoringCase | null;
  options: MonitoringOptions;
  prefill?: MonitoringPrefill;
  onClose: () => void;
  onSaved: (record: MonitoringCase) => void;
};

export function MonitoringCaseForm({ record, options, prefill, onClose, onSaved }: Readonly<Props>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const facility = options.facilities.find(f => f.name === prefill?.facility);
  const initialClassification = options.classifications.find(c => c.id === prefill?.classificationId);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (name: string) => {
      const field = form.get(name);
      return typeof field === "string" ? field.trim() : "";
    };
    const optional = (name: string) => value(name) || null;
    const fields = {
      title: value("title"), intervention: optional("intervention"), interventionDate: optional("interventionDate"),
      reference: optional("reference"), notes: optional("notes"), periodDays: Number(value("periodDays")),
      coverageFrom: optional("coverageFrom"), coverageThrough: optional("coverageThrough"),
    };
    if ((fields.coverageFrom || fields.coverageThrough) && form.get("confirmed") !== "on") {
      setError("أكد اكتمال التغطية لجميع أيام النطاق المدخل قبل الحفظ.");
      return;
    }
    const payload = record ? { ...fields, version: record.version, archived: form.get("archived") === "on" }
      : { ...fields, facilityId: value("facilityId"), classificationId: value("classificationId") };
    setBusy(true);
    setError("");
    try {
      const response = await fetch(record ? `/api/monitoring/${encodeURIComponent(record.id)}` : "/api/monitoring", {
        method: record ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error?.message ?? "تعذر حفظ المتابعة.");
        return;
      }
      onSaved(result.record);
    } catch {
      setError("تعذر الاتصال بالخادم.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <DialogContent dir="rtl" className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{record ? "تعديل المتابعة" : "إضافة متابعة رقابية"}</DialogTitle>
          <DialogDescription>القياس لجميع الشكاوى ضمن السجن والتصنيف المحددين، دون الاعتماد على الإغلاق.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="monitor-title">عنوان المتابعة</Label>
            <Input id="monitor-title" name="title" required maxLength={180} defaultValue={record?.title} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              {record ? <p className="text-sm font-medium">السجن</p> : <Label htmlFor="monitor-facility">السجن</Label>}
              {record ? <p className="rounded-md border p-2 text-sm">{record.facility.name}</p> :
                <select id="monitor-facility" className={selectClass} required name="facilityId" defaultValue={facility?.id ?? ""}>
                  <option value="">اختر السجن</option>
                  {options.facilities.map(f => <option key={f.id} value={f.id}>{f.region ? f.region + " — " : ""}{f.name}</option>)}
                </select>}
            </div>
            <div className="space-y-1">
              {record ? <p className="text-sm font-medium">التصنيف</p> : <Label htmlFor="monitor-classification">التصنيف</Label>}
              {record ? <p className="rounded-md border p-2 text-sm">{record.classification.nameAr}</p> :
                <select id="monitor-classification" className={selectClass} name="classificationId" required defaultValue={initialClassification?.id ?? ""}>
                  <option value="">اختر التصنيف</option>
                  {options.classifications.map(c => <option key={c.id} value={c.id}>{c.category.nameAr} — {c.nameAr}</option>)}
                </select>}
            </div>
          </div>
          <div className="rounded-lg border p-3 space-y-3">
            <p className="font-medium text-sm">التوجيه أو المعالجة الفعلية (اختياري)</p>
            <div className="space-y-1">
              <Label htmlFor="monitor-intervention">وصف التدخل</Label>
              <Textarea id="monitor-intervention" name="intervention" maxLength={1200} defaultValue={record?.intervention ?? ""} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="monitor-date">تاريخ التدخل</Label>
                <Input type="date" name="interventionDate" id="monitor-date" defaultValue={record?.interventionDate ?? ""} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="monitor-period">مدة كل فترة</Label>
                <select className={selectClass} id="monitor-period" name="periodDays" defaultValue={record?.periodDays ?? 14}>
                  <option value={7}>7 أيام</option><option value={14}>14 يوماً</option><option value={30}>30 يوماً</option>
                </select>
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="monitor-ref">رقم المرجع أو التوجيه</Label>
              <Input id="monitor-ref" name="reference" maxLength={120} defaultValue={record?.reference ?? ""} />
            </div>
          </div>
          <div className="rounded-lg border bg-muted/30 p-3 space-y-3">
            <p className="font-medium text-sm">تغطية البيانات المؤكدة</p>
            <p className="text-xs text-muted-foreground">تأكد من توفر جميع أيام القياس، بما فيها الأيام دون شكاوى. اترك الحقلين فارغين عند عدم التأكد.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="monitor-coverage-from">التغطية من</Label>
                <Input id="monitor-coverage-from" type="date" name="coverageFrom" defaultValue={record?.coverageFrom ?? ""} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="monitor-coverage-to">التغطية حتى</Label>
                <Input id="monitor-coverage-to" type="date" name="coverageThrough" defaultValue={record?.coverageThrough ?? ""} />
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="confirmed" />
              <span>أؤكد اكتمال البيانات لكل النطاق المذكور عند الحفظ</span>
            </label>
          </div>
          <div className="space-y-1">
            <Label htmlFor="monitor-notes">ملاحظات ونتائج الزيارات</Label>
            <Textarea id="monitor-notes" name="notes" maxLength={1600} defaultValue={record?.notes ?? ""} />
          </div>
          {record && <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="archived" defaultChecked={record.archived} /><span>أرشفة المتابعة (لا تحذف الشكاوى أو البيانات)</span></label>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex gap-2 justify-end">
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>إلغاء</Button>
            <Button type="submit" disabled={busy}>{busy ? "جارٍ الحفظ" : "حفظ المتابعة"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

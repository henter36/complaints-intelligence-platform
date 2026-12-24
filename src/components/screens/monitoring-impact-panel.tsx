"use client";

import { Download, Pencil, FileSearch } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { COVERAGE_LABELS, IMPACT_LABELS, IMPACT_SETTINGS, type ImpactPeriod, type ImpactStatus } from "@/lib/monitoring/impact-analysis";
import type { MonitoringDetail } from "@/lib/monitoring/monitoring-contract";

function numberLabel(value: number | null) { return value === null ? "—" : value.toLocaleString("ar-SA"); }

function statusColor(status: ImpactStatus): string {
  if (status === "SUSTAINED_DECLINE") return "bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-100";
  if (status === "RELAPSE" || status === "INCREASE") return "bg-rose-100 text-rose-800 dark:bg-rose-900 dark:text-rose-100";
  return "";
}
function percentLabel(value: number | null): string {
  if (value === null) return "—";
  const prefix = value > 0 ? "+" : "";
  return prefix + value + "%";
}

type Props = {
  detail: MonitoringDetail;
  onEdit: () => void;
  onNavigateToExplorer: (query: Record<string, string>) => void;
};

function PeriodTable({ periods, onOpen }: Readonly<{ periods: ImpactPeriod[]; onOpen: (period: ImpactPeriod) => void }>) {
  const max = Math.max(1, ...periods.map(p => p.count ?? 0));
  return (
    <div className="overflow-auto">
      <table className="w-full text-sm text-right">
        <thead className="border-b text-muted-foreground">
          <tr><th className="p-2">الفترة</th><th className="p-2">التاريخ</th><th className="p-2">العدد</th><th className="p-2">التفاصيل</th></tr>
        </thead>
        <tbody>
          {periods.map(period => (
            <tr key={period.key} className="border-b last:border-b-0">
              <td className="p-2 whitespace-nowrap">{period.side === "before" ? "قبل" : "بعد"} {period.number}</td>
              <td className="p-2 whitespace-nowrap" dir="ltr">{period.from} – {period.to}</td>
              <td className="p-2 min-w-36">
                {period.count === null ? <span className="text-xs text-muted-foreground">{COVERAGE_LABELS[period.coverage]}</span> :
                  <div className="flex items-center gap-2">
                    <span className="tabular-nums font-semibold">{numberLabel(period.count)}</span>
                    <div className="h-2 flex-1 rounded-full bg-muted">
                      <div className={`h-2 rounded-full ${period.side === "before" ? "bg-slate-400" : "bg-teal-600"}`} style={{ width: `${period.count / max * 100}%` }} />
                    </div>
                  </div>}
              </td>
              <td className="p-2">{period.count !== null && <Button size="sm" variant="ghost" onClick={() => onOpen(period)} aria-label={`عرض شكاوى ${period.side === "before" ? "قبل" : "بعد"} ${period.number}`}><FileSearch className="size-4" /> عرض</Button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function MonitoringImpactPanel({ detail, onEdit, onNavigateToExplorer }: Readonly<Props>) {
  const { record, impact } = detail;
  const statusClass = statusColor(impact.status);
  const stats = [
    { label: "متوسط الأساس", value: numberLabel(impact.baselineAverage) },
    { label: "آخر فترة متصلة", value: numberLabel(impact.latestCount) },
    { label: "التغير من الأساس", value: percentLabel(impact.changePercent) },
    { label: "الفترات المكتملة المتصلة", value: `${impact.completedAfter} / ${IMPACT_SETTINGS.followupPeriods}` },
  ];
  return (
    <div className="space-y-4 min-w-0">
      <Card>
        <CardHeader className="space-y-2">
          <div className="flex flex-wrap justify-between items-start gap-2">
            <div>
              <CardTitle className="text-xl break-words">{record.title}</CardTitle>
              <p className="mt-1 text-sm text-muted-foreground">{record.facility.region ?? "غير محددة"} / {record.facility.name}</p>
              <p className="text-sm text-muted-foreground">{record.classification.category.nameAr} / {record.classification.nameAr}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={onEdit}><Pencil className="size-4" /> تعديل</Button>
              <Button size="sm" variant="outline" asChild><a href={`/api/monitoring/${encodeURIComponent(record.id)}/pdf`} download><Download className="size-4" /> PDF</a></Button>
            </div>
          </div>
          <div className="flex items-center flex-wrap gap-2">
            <Badge variant="secondary" className={statusClass}>{IMPACT_LABELS[impact.status]}</Badge>
            {record.archived && <Badge variant="outline">مؤرشفة</Badge>}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="grid gap-3 sm:grid-cols-2">
            <div><dt className="text-xs text-muted-foreground">تاريخ التدخل</dt><dd className="font-medium">{record.interventionDate ?? "لم يسجل"}</dd></div>
            <div><dt className="text-xs text-muted-foreground">مدة كل فترة</dt><dd className="font-medium">{record.periodDays} يوماً</dd></div>
            <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">التدخل</dt><dd className="whitespace-pre-wrap break-words">{record.intervention ?? "لم يسجل بعد"}</dd></div>
            {record.reference && <div><dt className="text-xs text-muted-foreground">المرجع</dt><dd className="break-words">{record.reference}</dd></div>}
            {record.notes && <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">ملاحظات المتابعة</dt><dd className="whitespace-pre-wrap break-words">{record.notes}</dd></div>}
            <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">التغطية المؤكدة</dt><dd>{record.coverageFrom && record.coverageThrough ? `${record.coverageFrom} إلى ${record.coverageThrough}` : "غير مؤكدة"}</dd></div>
          </dl>
        </CardContent>
      </Card>
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
        {stats.map(stat => <Card key={stat.label}><CardContent className="p-4"><p className="text-xs text-muted-foreground">{stat.label}</p><p className="text-2xl font-semibold tabular-nums mt-2">{stat.value}</p></CardContent></Card>)}
      </div>
      <Card>
        <CardHeader><CardTitle className="text-base">المسار الزمني قبل التدخل وبعده</CardTitle></CardHeader>
        <CardContent>
          {impact.periods.length ? <PeriodTable periods={impact.periods} onOpen={period => onNavigateToExplorer({
            facility: record.facility.name, classificationId: record.classificationId, from: period.from, to: period.to,
          })} /> : <p className="text-sm text-muted-foreground">سجّل وصف التدخل وتاريخه لبدء القياس.</p>}
          <p className="mt-4 text-xs text-muted-foreground">المقارنة وصفية وليست إثباتاً لنجاح التدخل. تستبعد يوم التدخل وتستخدم بيانات الشكاوى الحالية؛ لا تعتبر الفترات غير المؤكدة صفراً. يعتمد تقييم الاتجاه على أساس كامل وفترات لاحقة متصلة.</p>
        </CardContent>
      </Card>
    </div>
  );
}

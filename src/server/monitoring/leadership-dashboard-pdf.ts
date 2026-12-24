import { IMPACT_LABELS, IMPACT_SETTINGS } from "@/lib/monitoring/impact-analysis";
import { OUTCOMES, OUTCOME_LABELS, rankByDecline, type LeadershipDashboard, type LeadershipGroup } from "@/lib/monitoring/leadership-dashboard";

import { paragraph, ReportTable, renderLandscapeTablePdf, type LandscapeDoc as Doc, type LandscapeColumn as Column } from "@/server/reports/landscape-table-pdf";

function groupTable(doc: Doc, title: string, rows: LeadershipGroup[], facility: boolean) {
  const columns: Column[] = [
    { label: facility ? "المنطقة / السجن" : "المنطقة", weight: 25 },
    { label: "الإجمالي", weight: 8 }, { label: "تحتاج متابعة", weight: 11 },
    ...OUTCOMES.map(outcome => ({ label: OUTCOME_LABELS[outcome], weight: 12 })),
  ];
  new ReportTable(doc, columns, title).render(rows.map(row => [
    row.region ? row.region + "\n" + row.label : row.label, String(row.total), String(row.attention),
    ...OUTCOMES.map(outcome => String(row[outcome])),
  ]), "لا توجد متابعات في هذه القائمة.");
}

function detailTable(doc: Doc, data: LeadershipDashboard) {
  const columns = [
    { label: "المنطقة / السجن", weight: 124 }, { label: "التصنيف", weight: 110 },
    { label: "عنوان المتابعة", weight: 146 }, { label: "التدخل / المدة", weight: 91 },
    { label: "النتيجة", weight: 108 }, { label: "الأساس / الأخيرة", weight: 102 },
    { label: "التغير / الفترات", weight: 92 },
  ];
  new ReportTable(doc, columns, "تفاصيل المتابعات").render(data.cases.map(row => [
    row.region + "\n" + row.facilityName, row.category + "\n" + row.classification, row.title,
    (row.interventionDate ?? "—") + "\n" + row.periodDays + " يوماً",
    IMPACT_LABELS[row.status], String(row.baselineAverage ?? "—") + "\n" + String(row.latestCount ?? "—"),
    (row.changePercent === null ? "—" : row.changePercent + "%") + "\n" + row.completedAfter + " / " + IMPACT_SETTINGS.followupPeriods,
  ]), "لا توجد متابعات في هذه القائمة.");
}

export function renderLeadershipDashboardPdf(data: LeadershipDashboard): Promise<Buffer> {
  return renderLandscapeTablePdf("لوحة قياس أثر المعالجات", doc => {
    const facility = data.options.find(f => f.id === data.filters.facilityId)?.name;
    paragraph(doc, `النطاق: ${data.filters.region || "جميع المناطق"} / ${facility ?? (data.filters.facilityId || "جميع السجون")} — مدة القياس: ${data.filters.periodDays || "جميع المدد"} — ${data.filters.archived ? "المؤرشفة" : "الحالية"}`);
    paragraph(doc, `تاريخ الاحتساب: ${data.asOf.slice(0, 10)} (UTC) — المتابعات: ${data.totals.total} — السجون: ${data.facilityCount} — المناطق: ${data.regionCount}`, true);
    paragraph(doc, `انخفاض مستمر: ${data.totals.decline} — تحتاج متابعة: ${data.totals.attention} — لم تنضج نتيجة القياس: ${data.totals.pending}`);
    paragraph(doc, "الترتيب بأعداد المتابعات وليس أداء السجن ككل. قد تتداخل المتابعات؛ لا تجمع شكاواها. النتائج وصفية وليست إثباتاً لسببية التدخل.");
    groupTable(doc, "النتائج حسب المنطقة", data.regions, false);
    groupTable(doc, "السجون مرتبة بحسب الحاجة للمتابعة", data.facilities, true);
    groupTable(doc, "السجون ذات الانخفاض المستمر (أعلى 10 بحسب عدد المتابعات)", rankByDecline(data.facilities).slice(0, 10), true);
    detailTable(doc, data);
    paragraph(doc, "تحتاج متابعة: عودة للارتفاع أو ارتفاع ملحوظ أو لا تغير واضح. النتائج غير الناضجة تشمل عدم تسجيل التدخل، أو نقص التغطية أو الحجم أو الفترات. التغير يقارن آخر فترة متصلة بمتوسط ثلاث فترات أساس كاملة.");
  });
}

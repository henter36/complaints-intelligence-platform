import { EARLY_WARNING_CONFIG, WARNING_LABELS, type EarlyWarningSnapshot } from "@/lib/analytics/early-warning";
import { paragraph, ReportTable, renderLandscapeTablePdf, type LandscapeDoc } from "@/server/reports/landscape-table-pdf";
import { WarningRequestError } from "./early-warning-service";

function alertTable(doc: LandscapeDoc, data: EarlyWarningSnapshot) {
  const columns = [
    { label: "المنطقة / السجن", weight: 120 }, { label: "التصنيف", weight: 110 },
    { label: "الإشارات", weight: 120 }, { label: "سجل الفترات 1 إلى 6", weight: 128 },
    { label: "وسيط الأساس / الحد", weight: 90 }, { label: "الزيادة / التغير النسبي", weight: 91 },
    { label: "الحصة السابقة / الحالية", weight: 100 },
  ];
  new ReportTable(doc, columns, "الإنذارات مرتبة حسب الزيادة العددية").render(data.alerts.map(alert => [
    alert.region + "\n" + alert.name, alert.category + "\n" + alert.classification,
    alert.signals.map(signal => WARNING_LABELS[signal]).join("\n"),
    alert.counts.map((value, i) => (i + 1) + ": " + value).join(" | "),
    String(alert.baselineMedian) + "\n" + "حد القفزة: " + alert.surgeThreshold + "\nحد التصاعد: " + alert.recentThreshold,
    String(alert.absoluteRise) + "\n" + (alert.changePercent === null ? "أساس منخفض" : alert.changePercent + "%"),
    alert.baselineShare + "% / " + alert.currentShare + "%",
  ]), data.assessedSites ? "لا توجد إنذارات مستوفية للشروط في المواقع القابلة للتقييم." : "لا يوجد موقع قابل للتقييم؛ لا يمكن استنتاج غياب المشكلات.");
}

function spreadTable(doc: LandscapeDoc, data: EarlyWarningSnapshot) {
  const columns = [{ label: "التصنيف", weight: 25 }, { label: "السجون", weight: 10 },
    { label: "شكاوى الفترة الحالية", weight: 15 }, { label: "المواقع", weight: 50 }];
  new ReportTable(doc, columns, "انتشار إشارات الارتفاع داخل النطاق").render(data.spread.map(spread => [
    spread.category + "\n" + spread.classification, String(spread.sites.length), String(spread.currentTotal),
    spread.sites.map(site => site.region + " / " + site.name + " (" + site.current + ")").join("\n"),
  ]));
}

function coverageTable(doc: LandscapeDoc, data: EarlyWarningSnapshot) {
  const rows = data.coverage.filter(site => site.status !== "OBSERVED");
  const columns = [{ label: "المنطقة / السجن", weight: 30 }, { label: "سبب الاستبعاد", weight: 35 }, { label: "أرقام الفترات غير المرصودة", weight: 35 }];
  new ReportTable(doc, columns, "المواقع التي لم تدخل التقييم").render(rows.map(site => [
    site.region + "\n" + site.name,
    site.status === "SITE_UNAVAILABLE" ? "الموقع غير متاح لكامل نطاق القياس" : "لم ترصد سجلات شكاوى في بعض الفترات",
    site.status === "SITE_UNAVAILABLE" ? "—" : site.unobserved.map(i => i + 1).join("، "),
  ]));
}

export function renderEarlyWarningPdf(data: EarlyWarningSnapshot): Promise<Buffer> {
  if (data.alerts.length > EARLY_WARNING_CONFIG.maxPdfAlerts) {
    throw new WarningRequestError(422, "عدد الإنذارات يتجاوز حد التصدير. اختر منطقة أو سجناً.");
  }
  return renderLandscapeTablePdf("الإنذار المبكر للمشكلات الناشئة", doc => {
    const facility = data.options.find(site => site.id === data.scope.facilityId)?.name;
    paragraph(doc, `النطاق: ${data.scope.region || "جميع المناطق"} / ${facility ?? (data.scope.facilityId || "جميع السجون")} — مدة الفترة: ${data.scope.days} يوماً — تاريخ الاحتساب: ${data.asOf.slice(0, 10)} (UTC)`);
    paragraph(doc, `الإنذارات: ${data.alerts.length} — السجون ذات الإشارات: ${data.affectedSites} — تصنيفات منتشرة: ${data.spread.length} — مواقع لم تدخل التقييم: ${data.totalSites - data.assessedSites}`, true);
    paragraph(doc, `رُصد نشاط في الفترات الست لدى ${data.assessedSites} من ${data.totalSites} موقعاً مسجلاً. وجود سجلات لا يثبت اكتمال التوريد. التكرار التقني مستبعد، ولا يعد التنبيه إثباتاً للخلل أو توقعاً مؤكداً.`);
    const ranges = data.periods.map((period, i) => (i + 1) + ": من " + period.from + " إلى " + period.to);
    paragraph(doc, "الفترات من الأقدم إلى الأحدث: " + ranges.join(" | "));
    alertTable(doc, data);
    spreadTable(doc, data);
    coverageTable(doc, data);
    paragraph(doc, "الزيادة تقارن العدد الحالي بوسيط خمس فترات؛ حد الارتفاع يراعي التباين التاريخي والحجم الحقيقي. تغير التركيبة يقارن حصة التصنيف في الفترة الحالية بحصته المجمعة في الأساس مع اشتراط زيادة عددية. الانتشار هو تزامن إشارات حجمية في عدة سجون، لا إثبات لانتقال السبب.");
  });
}

import { MAX_DRIVER_PDF_CELLS, rankDriverFacilities, type ChangeDriversSnapshot, type DriverNode, type DriverTotals } from "@/lib/analytics/change-drivers";
import { paragraph, ReportTable, renderLandscapeTablePdf, type LandscapeDoc } from "@/server/reports/landscape-table-pdf";
import { WarningRequestError } from "@/server/analytics/early-warning/early-warning-service";

function values(totals: DriverTotals) {
  return [String(totals.previous), String(totals.current), "+" + totals.increase, "−" + totals.decrease,
    totals.delta > 0 ? "+" + totals.delta : String(totals.delta)];
}
function summaryTable(doc: LandscapeDoc, title: string, rows: DriverNode[]) {
  const columns = [{ label: "المجموعة", weight: 40 }, { label: "السابقة", weight: 12 }, { label: "الحالية", weight: 12 },
    { label: "الزيادات", weight: 12 }, { label: "الانخفاضات", weight: 12 }, { label: "الصافي", weight: 12 }];
  new ReportTable(doc, columns, title).render(rows.map(node => [node.label + (node.unavailable ? "\nغير متاح لكامل النطاق" : ""), ...values(node)]));
}
function leafRows(data: ChangeDriversSnapshot) {
  return data.tree.flatMap(region => region.children.flatMap(site => site.children.flatMap(classification =>
    classification.children.map(wing => [
      region.label, site.label + (site.unavailable ? "\nغير متاح لكامل النطاق" : ""), classification.label, wing.label, ...values(wing),
    ]))));
}
export function renderChangeDriversPdf(data: ChangeDriversSnapshot): Promise<Buffer> {
  if (data.cells > MAX_DRIVER_PDF_CELLS) throw new WarningRequestError(422, "عدد مجموعات التفاصيل يتجاوز حد التقرير. اختر نطاقاً أصغر.");
  return renderLandscapeTablePdf("مساهمات التغير في الشكاوى", doc => {
    const site = data.options.find(option => option.id === data.scope.facilityId);
    paragraph(doc, `النطاق: ${data.scope.region || "جميع المناطق"} / ${site?.name ?? (data.scope.facilityId || "جميع السجون")} — تاريخ الاحتساب: ${data.asOf.slice(0, 10)} (UTC)`);
    paragraph(doc, `السابقة: من ${data.periods[0].from} إلى ${data.periods[0].to} — الحالية: من ${data.periods[1].from} إلى ${data.periods[1].to}`);
    paragraph(doc, `السابقة: ${data.totals.previous} — الزيادات: ${data.totals.increase} — الانخفاضات: ${data.totals.decrease} — الحالية: ${data.totals.current} — صافي التغير: ${data.totals.delta}`, true);
    paragraph(doc, "الزيادات والانخفاضات مجموع فروق السجن × التصنيف × الجناح. لا تجمع مستويات التقرير معًا. التكرار التقني مستبعد؛ المساهمة العددية لا تثبت السبب الجذري.");
    paragraph(doc, `بلا سجن مسجل: ${data.unregistered.previous} / ${data.unregistered.current} — بلا تصنيف: ${data.unclassified.previous} / ${data.unclassified.current} — بلا جناح: ${data.unspecifiedWing.previous} / ${data.unspecifiedWing.current}. الأعداد متداخلة وتدخل في الإجمالي.`);
    summaryTable(doc, "المناطق", data.tree);
    summaryTable(doc, "السجون عبر النطاق", rankDriverFacilities(data.tree));
    summaryTable(doc, "التصنيفات عبر النطاق", data.classifications);
    const columns = [{ label: "المنطقة", weight: 100 }, { label: "السجن", weight: 135 }, { label: "التصنيف", weight: 140 },
      { label: "الجناح", weight: 80 }, { label: "السابقة", weight: 55 }, { label: "الحالية", weight: 55 },
      { label: "الزيادات", weight: 55 }, { label: "الانخفاضات", weight: 60 }, { label: "الصافي", weight: 50 }];
    new ReportTable(doc, columns, "التفصيل الكامل حسب المنطقة والسجن والتصنيف والجناح").render(leafRows(data));
    paragraph(doc, "غياب السجلات في فترة لا يثبت انعدام الشكاوى أو التحسن؛ يجب التحقق من التوريد وإتاحة الموقع قبل اتخاذ قرار.");
  });
}

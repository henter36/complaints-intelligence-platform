import fs from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import { preparePdfTextLayout, preparePdfText } from "@/server/reports/arabic-pdf-text";
import { COVERAGE_LABELS, IMPACT_LABELS, IMPACT_SETTINGS, type ImpactPeriod } from "@/lib/monitoring/impact-analysis";
import type { MonitoringDetail } from "@/lib/monitoring/monitoring-contract";

const FONT_DIR = path.join(process.cwd(), "src/server/reports/assets/fonts");
const MARGIN = 42;
const INK = "#0E473D";
const MUTED = "#52655F";

function writeLine(doc: PDFKit.PDFDocument, text: string, bold = false) {
  const width = doc.page.width - 2 * MARGIN;
  doc.font(bold ? "Bold" : "Body").fontSize(bold ? 13 : 11).fillColor(bold ? INK : MUTED);
  const layout = preparePdfTextLayout(doc, text, { width, splitOversizedTokens: true });
  for (const line of layout.lines) {
    if (doc.y + 23 > doc.page.height - MARGIN - 22) doc.addPage();
    const y = doc.y;
    const x = MARGIN + Math.max(0, width - doc.widthOfString(line.visualText));
    doc.text(line.visualText, x, y, { lineBreak: false });
    doc.y = y + 19;
  }
  doc.y += 3;
}

function drawPeriodTable(doc: PDFKit.PDFDocument, periods: ImpactPeriod[]) {
  if (!periods.length) return;
  const widths = [66, 88, 88, 55, doc.page.width - 2 * MARGIN - 297];
  const rowHeight = 24;
  function row(cells: string[], header: boolean, alternate = false) {
    const y = doc.y;
    if (header || alternate) doc.rect(MARGIN, y, doc.page.width - 2 * MARGIN, rowHeight).fill(header ? INK : "#F1F5F4");
    let x = doc.page.width - MARGIN;
    doc.font(header ? "Bold" : "Body").fontSize(10).fillColor(header ? "#FFFFFF" : INK);
    cells.forEach((cell, i) => {
      const width = widths[i]!;
      x -= width;
      doc.text(preparePdfText(cell), x + 4, y + 5, { width: width - 8, align: "center", lineBreak: false });
    });
    doc.y = y + rowHeight;
  }
  const header = () => row(["الفترة", "من", "إلى", "الشكاوى", "التغطية"], true);
  const ensure = (space: number) => {
    if (doc.y + space > doc.page.height - MARGIN - 22) { doc.addPage(); return true; }
    return false;
  };
  ensure(rowHeight * 2);
  header();
  periods.forEach((period, index) => {
    if (ensure(rowHeight)) header();
    row([
      (period.side === "before" ? "قبل " : "بعد ") + period.number,
      period.from, period.to,
      period.count === null ? "—" : String(period.count),
      COVERAGE_LABELS[period.coverage],
    ], false, index % 2 === 0);
  });
  doc.y += 12;
}

export async function renderMonitoringPdf(detail: MonitoringDetail): Promise<Buffer> {
  const { record, impact } = detail;
  const doc = new PDFDocument({
    size: "A4", margin: MARGIN, bufferPages: true,
    info: { Title: "المتابعة وقياس الأثر", Author: "نظام الشكاوى" },
  });
  doc.registerFont("Body", fs.readFileSync(path.join(FONT_DIR, "Amiri-Regular.ttf")));
  doc.registerFont("Bold", fs.readFileSync(path.join(FONT_DIR, "Amiri-Bold.ttf")));
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.once("end", () => resolve(Buffer.concat(chunks)));
    doc.once("error", reject);
  });
  doc.rect(0, 0, doc.page.width, 64).fill(INK);
  doc.font("Bold").fontSize(19).fillColor("#FFFFFF").text(preparePdfText("المتابعة وقياس الأثر"),
    MARGIN, 19, { width: doc.page.width - 2 * MARGIN, align: "right" });
  doc.y = 80;
  writeLine(doc, record.title, true);
  writeLine(doc, `السجن: ${record.facility.name} — المنطقة: ${record.facility.region ?? "غير محددة"}`);
  writeLine(doc, `التصنيف: ${record.classification.category.nameAr} / ${record.classification.nameAr}`);
  writeLine(doc, `التدخل: ${record.intervention ?? "لم يسجل بعد"}`);
  writeLine(doc, `تاريخ التدخل: ${record.interventionDate ?? "—"} — مدة الفترة: ${record.periodDays} يوماً`);
  if (record.reference) writeLine(doc, `المرجع: ${record.reference}`);
  if (record.notes) writeLine(doc, `ملاحظات المتابعة: ${record.notes}`);
  writeLine(doc, `التغطية المؤكدة: ${record.coverageFrom ?? "—"} إلى ${record.coverageThrough ?? "—"}`);
  writeLine(doc, `النتيجة: ${IMPACT_LABELS[impact.status]}`, true);
  writeLine(doc, `متوسط الأساس: ${impact.baselineAverage ?? "غير متاح"} — آخر فترة متصلة: ${impact.latestCount ?? "غير متاح"}`);
  writeLine(doc, `التغير من متوسط الأساس: ${impact.changePercent === null ? "غير متاح" : impact.changePercent + "%"} — الفترات المتصلة: ${impact.completedAfter} من ${IMPACT_SETTINGS.followupPeriods}`);
  drawPeriodTable(doc, impact.periods);
  writeLine(doc, "قياس وصفي من بيانات الشكاوى الحالية؛ لا يثبت علاقة سببية. تاريخ التدخل مستبعد، والفترات غير المؤكدة لا تعامل كصفر.");
  writeLine(doc, "قد تختلف الأعداد عند تحديث البيانات أو التصنيفات. تأكيد التغطية مسؤولية المراجع.");
  const pages = doc.bufferedPageRange();
  for (let i = pages.start; i < pages.start + pages.count; i++) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font("Body").fontSize(9).fillColor(MUTED).text(preparePdfText(`صفحة ${i + 1} من ${pages.count}`),
      MARGIN, doc.page.height - 28, { width: doc.page.width - 2 * MARGIN, align: "center", lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
  doc.end();
  return done;
}

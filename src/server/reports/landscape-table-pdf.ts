import fs from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import { preparePdfTextLayout, preparePdfText } from "@/server/reports/arabic-pdf-text";

const MARGIN = 32;
const INK = "#0E473D";
const MUTED = "#52655F";
const LINE_HEIGHT = 17;
const PADDING = 5;
const FONT_DIR = path.join(process.cwd(), "src/server/reports/assets/fonts");
export type LandscapeDoc = PDFKit.PDFDocument;
export type LandscapeColumn = { label: string; weight: number };
const bottom = (doc: LandscapeDoc) => doc.page.height - MARGIN - 18;
const availableWidth = (doc: LandscapeDoc) => doc.page.width - 2 * MARGIN;

function textLine(doc: LandscapeDoc, visual: string, x: number, y: number, width: number) {
  doc.text(visual, x + Math.max(0, width - doc.widthOfString(visual)), y, { lineBreak: false });
}
export function paragraph(doc: LandscapeDoc, text: string, bold = false) {
  doc.font(bold ? "Bold" : "Body").fontSize(bold ? 15 : 11).fillColor(bold ? INK : MUTED);
  const width = availableWidth(doc);
  const lines = preparePdfTextLayout(doc, text, { width, splitOversizedTokens: true }).lines;
  for (const { visualText } of lines) {
    if (doc.y + 22 > bottom(doc)) doc.addPage();
    const y = doc.y;
    textLine(doc, visualText, MARGIN, y, width);
    doc.y = y + 20;
  }
  doc.y += 4;
}

/** Draw wrapped cells with explicit row height, including rows taller than one page. */
export class ReportTable {
  private readonly widths: number[];
  constructor(private readonly doc: LandscapeDoc, private readonly columns: LandscapeColumn[], private readonly title: string) {
    const total = columns.reduce((sum, col) => sum + col.weight, 0);
    this.widths = columns.map(col => availableWidth(doc) * col.weight / total);
  }

  private layout(cells: string[], header: boolean): string[][] {
    this.doc.font(header ? "Bold" : "Body").fontSize(11);
    return cells.map((cell, i) => preparePdfTextLayout(this.doc, cell, {
      width: this.widths[i]! - 2 * PADDING, splitOversizedTokens: true,
    }).lines.map(line => line.visualText));
  }

  private size(lines: string[][]): number { return Math.max(1, ...lines.map(cell => cell.length)); }

  private draw(lines: string[][], offset: number, count: number, header: boolean, alternate: boolean) {
    const doc = this.doc;
    const y = doc.y;
    const height = count * LINE_HEIGHT + 2 * PADDING;
    if (header || alternate) doc.rect(MARGIN, y, availableWidth(doc), height).fill(header ? INK : "#F1F5F4");
    doc.font(header ? "Bold" : "Body").fontSize(11).fillColor(header ? "#FFFFFF" : INK);
    let x = doc.page.width - MARGIN;
    for (const [i, cell] of lines.entries()) {
      const width = this.widths[i]!;
      x -= width;
      cell.slice(offset, offset + count).forEach((line, j) => textLine(doc, line, x + PADDING, y + PADDING + j * LINE_HEIGHT, width - 2 * PADDING));
    }
    doc.y = y + height;
  }

  private header() {
    const lines = this.layout(this.columns.map(col => col.label), true);
    this.draw(lines, 0, this.size(lines), true, false);
  }

  private capacity() { return Math.floor((bottom(this.doc) - this.doc.y - 2 * PADDING) / LINE_HEIGHT); }
  private nextPage() { this.doc.addPage(); paragraph(this.doc, this.title + " (تابع)", true); this.header(); }

  private dataRow(cells: string[], alternate: boolean, first: boolean) {
    const lines = this.layout(cells, false);
    const size = this.size(lines);
    // Prefer keeping ordinary rows intact. Exception: a row taller than a full page.
    if (!first && this.capacity() < size) this.nextPage();
    let offset = 0;
    while (offset < size) {
      const count = Math.min(size - offset, this.capacity());
      this.draw(lines, offset, count, false, alternate);
      offset += count;
      if (offset < size) this.nextPage();
    }
  }

  render(rows: string[][], emptyMessage = "لا توجد بيانات في هذه القائمة.") {
    const required = rows.length ? 24 + (this.size(this.layout(this.columns.map(col => col.label), true)) +
      this.size(this.layout(rows[0]!, false))) * LINE_HEIGHT + 4 * PADDING : 50;
    const pageSpace = bottom(this.doc) - MARGIN;
    if (bottom(this.doc) - this.doc.y < Math.min(required, pageSpace)) this.doc.addPage();
    paragraph(this.doc, this.title, true);
    if (!rows.length) { paragraph(this.doc, emptyMessage); return; }
    this.header();
    rows.forEach((row, i) => this.dataRow(row, i % 2 === 0, i === 0));
    this.doc.y += 12;
  }
}

function pageNumbers(doc: LandscapeDoc) {
  const pages = doc.bufferedPageRange();
  for (let i = pages.start; i < pages.start + pages.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    doc.font("Body").fontSize(9).fillColor(MUTED).text(preparePdfText(`صفحة ${i + 1} من ${pages.count}`),
      MARGIN, doc.page.height - 25, { width: availableWidth(doc), align: "center", lineBreak: false });
    doc.page.margins.bottom = MARGIN;
  }
}

export async function renderLandscapeTablePdf(title: string, draw: (doc: LandscapeDoc) => void): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: MARGIN, bufferPages: true,
    info: { Title: title, Author: "نظام الشكاوى" } });
  doc.registerFont("Body", fs.readFileSync(path.join(FONT_DIR, "Amiri-Regular.ttf")));
  doc.registerFont("Bold", fs.readFileSync(path.join(FONT_DIR, "Amiri-Bold.ttf")));
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.once("end", () => resolve(Buffer.concat(chunks)));
    doc.once("error", reject);
  });
  doc.rect(0, 0, doc.page.width, 58).fill(INK);
  doc.font("Bold").fontSize(19).fillColor("#FFFFFF");
  textLine(doc, preparePdfText(title), MARGIN, 17, availableWidth(doc));
  doc.y = 72;
  draw(doc);
  pageNumbers(doc);
  doc.end();
  return await done;
}

// @vitest-environment node
import { PassThrough, Readable } from "node:stream";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

describe("Excel dependency compatibility", () => {
  it("round-trips Arabic text and a leading-zero identifier through the streaming writer and reader", async () => {
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on("data", (chunk: Buffer) => chunks.push(chunk));
    const writer = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: output });
    const worksheet = writer.addWorksheet("الشكاوى");
    worksheet.addRow(["الموقع", "الهوية"]).commit();
    worksheet.addRow(["سجن اختبار", "0012345678"]).commit();
    worksheet.commit();
    await writer.commit();
    const archive = Buffer.concat(chunks);
    expect(archive.length).toBeGreaterThan(0);
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([archive]), {
      sharedStrings: "cache", styles: "ignore", hyperlinks: "ignore", worksheets: "emit",
    });
    const values: unknown[][] = [];
    for await (const sheet of reader) {
      for await (const row of sheet) {
        values.push(Array.from(row.values as unknown[]).slice(1));
      }
    }
    expect(values).toEqual([["الموقع", "الهوية"], ["سجن اختبار", "0012345678"]]);
  });
});

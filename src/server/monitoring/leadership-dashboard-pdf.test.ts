// @vitest-environment node
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { summarizeLeadershipCases, type LeadershipCase, type LeadershipDashboard } from "@/lib/monitoring/leadership-dashboard";
import { renderLeadershipDashboardPdf } from "./leadership-dashboard-pdf";

describe("leadership PDF pagination", () => {
  it("renders a bounded multi-page PDF for long Arabic labels and titles", async () => {
    const rows: LeadershipCase[] = Array.from({ length: 28 }, (_, i) => ({
      id: String(i), title: ("متابعة طويلة لتقييم جودة التغطية الفعلية للبيانات " + i + " ").repeat(4).slice(0, 180),
      facilityId: "f" + i, facilityName: ("سجن الاختبار الاصطناعي لنص عربي طويل " + i + " ").repeat(2),
      region: i % 2 === 0 ? "منطقة الرياض" : "منطقة مكة المكرمة",
      classification: "الرعاية الصحية والمواعيد الطبية الخارجية والداخلية وإعادة الجدولة",
      category: "الرعاية الصحية والتأهيل", interventionDate: "2024-06-01", periodDays: 7,
      status: i % 2 === 0 ? "SUSTAINED_DECLINE" : "RELAPSE", baselineAverage: 12,
      latestCount: i % 2 === 0 ? 4 : 13, changePercent: i % 2 === 0 ? -66.7 : 8.3, completedAfter: 4,
    }));
    const data: LeadershipDashboard = {
      ...summarizeLeadershipCases(rows), asOf: "2024-07-13T00:00:00Z",
      filters: { region: "", facilityId: "", archived: false, periodDays: "7" },
      options: rows.map(row => ({ id: row.facilityId, name: row.facilityName, region: row.region })),
    };
    const pdf = await renderLeadershipDashboardPdf(data);
    const contents = pdf.toString("latin1");
    expect(contents.startsWith("%PDF-")).toBe(true);
    const pageCount = contents.match(/\/Type\s*\/Page\b/g)?.length ?? 0;
    expect(pageCount).toBeGreaterThan(3);
    expect(pageCount).toBeLessThan(20);
    if (process.env.LEADERSHIP_LONG_PDF_REVIEW_PATH) writeFileSync(process.env.LEADERSHIP_LONG_PDF_REVIEW_PATH, pdf);
  });
});

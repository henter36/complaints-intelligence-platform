import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Monitoring } from "./monitoring";
import { summarizeLeadershipCases } from "@/lib/monitoring/leadership-dashboard";
import type { MonitoringCase, MonitoringDetail } from "@/lib/monitoring/monitoring-contract";

const record: MonitoringCase = {
  id: "case-1", title: "متابعة تجريبية", facilityId: "f1", classificationId: "c1",
  facility: { name: "سجن أ", region: "الرياض" },
  classification: { nameAr: "الرعاية", category: { nameAr: "الصحة" } },
  intervention: "تدخل تجريبي", interventionDate: "2024-06-01", periodDays: 7,
  reference: null, notes: null, coverageFrom: "2024-05-11", coverageThrough: "2024-06-22",
  version: 1, archived: false, updatedAt: "2024-06-23T00:00:00Z",
};
const list = {
  records: [record], total: 1, page: 1, pageSize: 30,
  options: {
    facilities: [{ id: "f1", ...record.facility }],
    classifications: [{ id: "c1", ...record.classification }],
  },
};
const detail: MonitoringDetail = {
  record,
  impact: {
    periods: [
      { key: "before-1", side: "before", number: 1, from: "2024-05-11", to: "2024-05-17", coverage: "MEASURABLE", count: 12 },
      { key: "after-1", side: "after", number: 1, from: "2024-06-02", to: "2024-06-08", coverage: "MEASURABLE", count: 6 },
      { key: "after-2", side: "after", number: 2, from: "2024-06-09", to: "2024-06-15", coverage: "NOT_CONFIRMED", count: null },
    ],
    status: "EARLY_SIGNAL", baselineAverage: 12, baselineTotal: 36, latestCount: 6, changePercent: -50, completedAfter: 1,
  },
};
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("monitoring screen", () => {
  it("shows selected scope, missing coverage, PDF and precise drillthrough", async () => {
    window.history.replaceState(null, "", "/?screen=monitoring&monitorView=registry");
    const fetchMock = vi.fn(async (url: string) => json(url.includes("/case-1") ? detail : list));
    vi.stubGlobal("fetch", fetchMock);
    const navigate = vi.fn();
    const user = userEvent.setup();
    render(<Monitoring onNavigateToExplorer={navigate} />);
    await user.click(await screen.findByRole("button", { name: /متابعة تجريبية/ }));
    expect(await screen.findByText("مؤشر أولي")).toBeInTheDocument();
    expect(screen.getByText("غير مؤكدة التغطية")).toBeInTheDocument();
    expect(new URLSearchParams(window.location.search).get("caseId")).toBe(record.id);
    expect(screen.getByRole("link", { name: "PDF" })).toHaveAttribute("href", "/api/monitoring/case-1/pdf");
    await user.click(screen.getByRole("button", { name: "عرض شكاوى بعد 1" }));
    expect(navigate).toHaveBeenCalledWith({ facility: "سجن أ", classificationId: "c1", from: "2024-06-02", to: "2024-06-08" });
    expect(screen.queryByRole("button", { name: "عرض شكاوى بعد 2" })).not.toBeInTheDocument();
  });

  it("opens the exact case from the default leadership dashboard", async () => {
    const dashboard = {
      ...summarizeLeadershipCases([{
        id: record.id, title: record.title, facilityId: record.facilityId, facilityName: record.facility.name,
        region: "الرياض", category: "الصحة", classification: "الرعاية", interventionDate: record.interventionDate,
        periodDays: record.periodDays, status: detail.impact.status, baselineAverage: detail.impact.baselineAverage,
        latestCount: detail.impact.latestCount, changePercent: detail.impact.changePercent, completedAfter: detail.impact.completedAfter,
      }]), options: list.options.facilities, asOf: "2024-07-01T00:00:00Z",
    };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes("/dashboard?")) return json(dashboard);
      return json(url.includes("/case-1") ? detail : list);
    }));
    render(<Monitoring onNavigateToExplorer={vi.fn()} />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "عرض القياس" }));
    expect(await screen.findByText("مؤشر أولي")).toBeInTheDocument();
    expect(new URLSearchParams(window.location.search).get("caseId")).toBe(record.id);
  });

  it("prefills a finding's facility and classification without creating until confirmed", async () => {
    window.history.replaceState(null, "", "/?screen=monitoring&facility=" + encodeURIComponent("سجن أ") + "&classificationId=c1");
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") return json({ record }, 201);
      return json(url.includes("/case-1") ? detail : list);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<Monitoring onNavigateToExplorer={vi.fn()} />);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("السجن")).toHaveValue("f1");
    expect(within(dialog).getByLabelText("التصنيف")).toHaveValue("c1");
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    await user.type(within(dialog).getByLabelText("عنوان المتابعة"), "متابعة تجريبية");
    await user.click(within(dialog).getByRole("button", { name: "حفظ المتابعة" }));
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({ facilityId: "f1", classificationId: "c1", interventionDate: null, coverageFrom: null, title: "متابعة تجريبية" });
    expect(await screen.findByText("مؤشر أولي")).toBeInTheDocument();
    expect(new URLSearchParams(window.location.search).get("caseId")).toBe(record.id);
    expect(new URLSearchParams(window.location.search).has("facility")).toBe(false);
  });
});

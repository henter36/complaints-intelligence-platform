import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MonitoringLeadershipDashboard } from "./monitoring-leadership-dashboard";
import { summarizeLeadershipCases, type LeadershipCase } from "@/lib/monitoring/leadership-dashboard";

const base: LeadershipCase = {
  id: "case1", title: "متابعة صحية", facilityId: "f1", facilityName: "سجن أ",
  region: "الرياض", classification: "الرعاية", category: "الصحة", interventionDate: "2024-06-01",
  periodDays: 7, status: "SUSTAINED_DECLINE", baselineAverage: 12, latestCount: 4, changePercent: -66.7, completedAfter: 3,
};
const cases = [base, { ...base, id: "case2", facilityId: "f2", facilityName: "سجن ب", title: "متابعة أخرى", region: "مكة", status: "RELAPSE" as const }];
const options = cases.map(row => ({ id: row.facilityId, name: row.facilityName, region: row.region }));
const fakeResponse = (url: string) => {
  const params = new URL(url, "http://localhost").searchParams;
  const filters = { region: params.get("region") ?? "", facilityId: params.get("facilityId") ?? "", periodDays: params.get("periodDays") ?? "", archived: params.get("archived") === "true" };
  const selected = cases.filter(row => (!filters.region || filters.region === row.region) && (!filters.facilityId || filters.facilityId === row.facilityId));
  return new Response(JSON.stringify({ ...summarizeLeadershipCases(selected), filters, options, asOf: "2024-07-13T00:00:00Z" }));
};
afterEach(() => { vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

describe("monitoring leadership dashboard", () => {
  it("filters region by clicking the row, exports the same scope and opens the case", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => fakeResponse(url)));
    const user = userEvent.setup();
    const open = vi.fn();
    render(<MonitoringLeadershipDashboard onOpen={open} />);
    await screen.findByText("متابعة صحية");
    await user.click(screen.getByRole("button", { name: "الرياض" }));
    await screen.findByText("متابعة صحية");
    expect(screen.queryByText("متابعة أخرى")).not.toBeInTheDocument();
    const pdf = screen.getByRole("link", { name: "تصدير كامل النطاق PDF" });
    expect(new URL(pdf.getAttribute("href")!, "http://localhost").searchParams.get("region")).toBe("الرياض");
    expect(new URLSearchParams(window.location.search).get("monitorRegion")).toBe("الرياض");
    await user.click(screen.getByRole("button", { name: "عرض القياس" }));
    expect(open).toHaveBeenCalledWith("case1", false);
    await user.selectOptions(screen.getByLabelText("النتيجة"), "relapse");
    expect(screen.getByText("لا توجد متابعات بهذه النتيجة.")).toBeInTheDocument();
  });

  it("preserves filtering options on a scope-too-large response, and permits narrowing", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("facilityId=f1") ? fakeResponse(url) :
      new Response(JSON.stringify({ error: { message: "ضيّق النطاق" }, options }), { status: 422 })));
    const user = userEvent.setup();
    render(<MonitoringLeadershipDashboard onOpen={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("ضيّق النطاق");
    expect(screen.queryByRole("link", { name: /PDF/ })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("السجن"), "f1");
    expect(await screen.findByText("متابعة صحية")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

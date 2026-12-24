import { afterEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EarlyWarningPanel } from "./early-warning-panel";
import { MonitoringNavigationContext } from "@/components/shared/monitoring-navigation-context";
import { assessEarlyWarnings, warningPeriods, type EarlyWarningSnapshot } from "@/lib/analytics/early-warning";

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("uses the saved window, exports the same scope, opens exact complaint evidence and prefills monitoring", async () => {
  window.history.replaceState(null, "", "/?screen=analytics&analysisTab=early-warning&ewEnd=2024-06-30&ewDays=7");
  const end = "2024-06-30";
  const options = [{ id: "one", name: "سجن اختبار", region: "الرياض" }];
  const fixture: EarlyWarningSnapshot = {
    scope: { end, days: 7, region: "", facilityId: "" }, options, asOf: "2024-07-03T00:00:00Z", periods: warningPeriods(end, 7),
    ...assessEarlyWarnings([{ ...options[0]!, available: true, totals: [10, 10, 10, 10, 10, 30], classifications: [
      { classificationId: "topic", classification: "المواعيد الصحية", category: "صحة", monitorable: true, counts: [1, 1, 1, 1, 1, 8] },
    ] }]),
  };
  const fetcher = vi.fn(async () => Response.json(fixture));
  vi.stubGlobal("fetch", fetcher);
  const explorer = vi.fn();
  const monitoring = vi.fn();
  render(<MonitoringNavigationContext.Provider value={monitoring}><EarlyWarningPanel onNavigateToExplorer={explorer} /></MonitoringNavigationContext.Provider>);
  expect(await screen.findByText("صحة / المواعيد الصحية")).toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("end=2024-06-30&days=7"), expect.anything());
  expect(screen.getByRole("link", { name: "تصدير كامل النطاق PDF" })).toHaveAttribute("href", "/api/analytics/early-warning/pdf?end=2024-06-30&days=7&region=&facilityId=");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "شكاوى الفترة الحالية" }));
  expect(explorer).toHaveBeenCalledWith({ facility: "سجن اختبار", classificationId: "topic", from: "2024-06-24", to: "2024-06-30", excludeTechnicalDuplicates: "true" });
  await user.click(screen.getByRole("button", { name: "تسجيل متابعة" }));
  expect(monitoring).toHaveBeenCalledWith({ facility: "سجن اختبار", classificationId: "topic" });
  await user.selectOptions(screen.getByLabelText("المنطقة"), "الرياض");
  expect(await screen.findByText("صحة / المواعيد الصحية")).toBeInTheDocument();
  expect(new URLSearchParams(location.search).get("ewRegion")).toBe("الرياض");
  expect(fetcher).toHaveBeenLastCalledWith(expect.stringContaining("region=" + encodeURIComponent("الرياض")), expect.anything());
});

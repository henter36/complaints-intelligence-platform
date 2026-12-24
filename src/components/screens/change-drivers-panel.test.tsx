import { afterEach, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChangeDriversPanel } from "./change-drivers-panel";
import { changePeriods, summarizeChangeDrivers, type ChangeDriversSnapshot } from "@/lib/analytics/change-drivers";

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("preserves scope, reveals offsetting changes, and drills down through region and site", async () => {
  window.history.replaceState(null, "", "/?screen=analytics&analysisTab=change-drivers&cdEnd=2025-06-30&cdDays=7");
  const site = { id: "one", name: "سجن اختبار", region: "الرياض" };
  const scope = { end: "2025-06-30", days: 7 as const, region: "", facilityId: "" };
  const fixture: ChangeDriversSnapshot = { scope, periods: changePeriods(scope), options: [site], regions: ["الرياض"], asOf: "2025-07-02",
    ...summarizeChangeDrivers([{ region: site.region, facility: site, classificationId: "medical", classification: "الصحة", wing: "1", previous: 2, current: 6, unavailable: false },
      { region: site.region, facility: site, classificationId: "medical", classification: "الصحة", wing: "2", previous: 6, current: 2, unavailable: false }]) };
  const fetcher = vi.fn(async () => Response.json(fixture));
  vi.stubGlobal("fetch", fetcher);
  const open = vi.fn();
  render(<ChangeDriversPanel onNavigateToExplorer={open} />);
  expect(await screen.findByText(/8 \+ 4 − 4 = 8/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "تصدير PDF" })).toHaveAttribute("href", "/api/analytics/change-drivers/pdf?end=2025-06-30&days=7&region=&facilityId=");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "عرض التفصيل" }));
  expect(screen.getByText("سجن اختبار", { selector: "p" })).toBeInTheDocument();
  await user.click(within(screen.getByText("سجن اختبار", { selector: "p" }).closest(".rounded-lg")!).getByRole("button", { name: "الحالية (8)" }));
  expect(open).toHaveBeenCalledWith({ facility: site.name, from: "2025-06-24", to: "2025-06-30", excludeTechnicalDuplicates: "true" });
  await user.selectOptions(screen.getByLabelText("المنطقة"), "الرياض");
  expect(await screen.findByText(/8 \+ 4 − 4 = 8/)).toBeInTheDocument();
  expect(new URLSearchParams(location.search).get("cdRegion")).toBe("الرياض");
});

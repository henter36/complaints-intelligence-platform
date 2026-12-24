import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession } from "@/server/auth/auth-guard";
import { loadLeadershipDashboard } from "@/server/monitoring/leadership-dashboard-service";
import { renderLeadershipDashboardPdf } from "@/server/monitoring/leadership-dashboard-pdf";
import { monitoringErrorResponse } from "@/server/monitoring/monitoring-http";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    await requireAdminApiSession(request);
    const pdf = await renderLeadershipDashboardPdf(await loadLeadershipDashboard(request.nextUrl.searchParams));
    return new NextResponse(new Uint8Array(pdf), { headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'attachment; filename="monitoring-leadership.pdf"',
      "Cache-Control": "no-store",
    } });
  } catch (error) {
    return monitoringErrorResponse(error);
  }
}

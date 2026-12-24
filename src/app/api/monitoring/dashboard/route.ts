import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession } from "@/server/auth/auth-guard";
import { LeadershipScopeError, loadLeadershipDashboard } from "@/server/monitoring/leadership-dashboard-service";
import { monitoringErrorResponse } from "@/server/monitoring/monitoring-http";

export async function GET(request: NextRequest) {
  try {
    await requireAdminApiSession(request);
    return NextResponse.json(await loadLeadershipDashboard(request.nextUrl.searchParams), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof LeadershipScopeError) return NextResponse.json({ error: { code: error.code, message: error.message }, options: error.options }, { status: error.status });
    return monitoringErrorResponse(error);
  }
}

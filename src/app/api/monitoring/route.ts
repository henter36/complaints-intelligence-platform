import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession } from "@/server/auth/auth-guard";
import { createMonitoringCase, getMonitoringOptions, listMonitoringCases } from "@/server/monitoring/monitoring-service";
import { monitoringErrorResponse } from "@/server/monitoring/monitoring-http";

export async function GET(request: NextRequest) {
  try {
    await requireAdminApiSession(request);
    const [list, options] = await Promise.all([
      listMonitoringCases(request.nextUrl.searchParams), getMonitoringOptions(),
    ]);
    return NextResponse.json({ ...list, options });
  } catch (error) {
    return monitoringErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await requireAdminApiSession(request);
    const record = await createMonitoringCase(await request.json().catch(() => null), session.username);
    return NextResponse.json({ record }, { status: 201 });
  } catch (error) {
    return monitoringErrorResponse(error);
  }
}

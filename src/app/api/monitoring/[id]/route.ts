import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession } from "@/server/auth/auth-guard";
import { getMonitoringDetail, updateMonitoringCase } from "@/server/monitoring/monitoring-service";
import { monitoringErrorResponse } from "@/server/monitoring/monitoring-http";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, context: Context) {
  try {
    await requireAdminApiSession(request);
    const { id } = await context.params;
    return NextResponse.json(await getMonitoringDetail(id));
  } catch (error) {
    return monitoringErrorResponse(error);
  }
}

export async function PATCH(request: NextRequest, context: Context) {
  try {
    const session = await requireAdminApiSession(request);
    const { id } = await context.params;
    const record = await updateMonitoringCase(id, await request.json().catch(() => null), session.username);
    return NextResponse.json({ record });
  } catch (error) {
    return monitoringErrorResponse(error);
  }
}

import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession } from "@/server/auth/auth-guard";
import { getMonitoringDetail } from "@/server/monitoring/monitoring-service";
import { renderMonitoringPdf } from "@/server/monitoring/monitoring-pdf";
import { monitoringErrorResponse } from "@/server/monitoring/monitoring-http";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, context: Context) {
  try {
    await requireAdminApiSession(request);
    const { id } = await context.params;
    const pdf = await renderMonitoringPdf(await getMonitoringDetail(id));
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": 'attachment; filename="monitoring-impact.pdf"',
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return monitoringErrorResponse(error);
  }
}

import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession } from "@/server/auth/auth-guard";
import { loadChangeDriversSnapshot } from "@/server/analytics/change-drivers/change-drivers-service";
import { renderChangeDriversPdf } from "@/server/analytics/change-drivers/change-drivers-pdf";
import { earlyWarningError } from "@/server/analytics/early-warning/early-warning-http";

export const runtime = "nodejs";
export async function GET(request: NextRequest) {
  try {
    await requireAdminApiSession(request);
    const pdf = await renderChangeDriversPdf(await loadChangeDriversSnapshot(request.nextUrl.searchParams));
    return new NextResponse(new Uint8Array(pdf), { headers: {
      "Content-Type": "application/pdf", "Content-Disposition": 'attachment; filename="change-drivers.pdf"', "Cache-Control": "no-store",
    } });
  } catch (error) {
    return earlyWarningError(error, "drivers");
  }
}

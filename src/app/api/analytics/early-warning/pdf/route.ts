import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession } from "@/server/auth/auth-guard";
import { loadEarlyWarningSnapshot } from "@/server/analytics/early-warning/early-warning-service";
import { renderEarlyWarningPdf } from "@/server/analytics/early-warning/early-warning-pdf";
import { earlyWarningError } from "@/server/analytics/early-warning/early-warning-http";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    await requireAdminApiSession(request);
    const pdf = await renderEarlyWarningPdf(await loadEarlyWarningSnapshot(request.nextUrl.searchParams));
    return new NextResponse(new Uint8Array(pdf), { headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'attachment; filename="early-warning.pdf"',
      "Cache-Control": "no-store",
    } });
  } catch (error) {
    return earlyWarningError(error);
  }
}

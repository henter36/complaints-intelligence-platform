import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession } from "@/server/auth/auth-guard";
import { loadChangeDriversSnapshot } from "@/server/analytics/change-drivers/change-drivers-service";
import { earlyWarningError } from "@/server/analytics/early-warning/early-warning-http";

export async function GET(request: NextRequest) {
  try {
    await requireAdminApiSession(request);
    return NextResponse.json(await loadChangeDriversSnapshot(request.nextUrl.searchParams), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return earlyWarningError(error, "drivers");
  }
}

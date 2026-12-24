import { NextResponse } from "next/server";
import { mapAuthError } from "@/server/auth/auth-guard";
import { WarningRequestError } from "./early-warning-service";

export function earlyWarningError(error: unknown, analysis: "warning" | "drivers" = "warning") {
  const auth = mapAuthError(error);
  if (auth) return auth;
  const drivers = analysis === "drivers";
  if (error instanceof WarningRequestError) {
    return NextResponse.json({ error: { code: drivers ? "INVALID_DRIVER_SCOPE" : "INVALID_WARNING_SCOPE", message: error.message } }, { status: error.status });
  }
  console.error(drivers ? "Change drivers query failed:" : "Early warning query failed:", error instanceof Error ? error.name : "unknown");
  return NextResponse.json({ error: { code: drivers ? "CHANGE_DRIVERS_QUERY_FAILED" : "WARNING_QUERY_FAILED", message: drivers ? "تعذر احتساب مساهمات التغير." : "تعذر احتساب الإنذارات المبكرة." } }, { status: 500 });
}

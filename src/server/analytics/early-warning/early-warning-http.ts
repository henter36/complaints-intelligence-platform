import { NextResponse } from "next/server";
import { mapAuthError } from "@/server/auth/auth-guard";
import { WarningRequestError } from "./early-warning-service";

export function earlyWarningError(error: unknown) {
  const auth = mapAuthError(error);
  if (auth) return auth;
  if (error instanceof WarningRequestError) {
    return NextResponse.json({ error: { code: "INVALID_WARNING_SCOPE", message: error.message } }, { status: error.status });
  }
  console.error("Early warning query failed:", error instanceof Error ? error.name : "unknown");
  return NextResponse.json({ error: { code: "WARNING_QUERY_FAILED", message: "تعذر احتساب الإنذارات المبكرة." } }, { status: 500 });
}

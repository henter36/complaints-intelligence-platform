import { NextResponse } from "next/server";
import { z } from "zod";
import { mapAuthError } from "@/server/auth/auth-guard";
import { MonitoringError } from "./monitoring-service";

export function monitoringErrorResponse(error: unknown): NextResponse {
  const auth = mapAuthError(error);
  if (auth) return auth;
  if (error instanceof MonitoringError) {
    return NextResponse.json({ error: { code: error.code, message: error.message } }, { status: error.status });
  }
  if (error instanceof z.ZodError) {
    return NextResponse.json({ error: { code: "INVALID_INPUT", message: "تحقق من الحقول المطلوبة وأطوالها والتواريخ." } }, { status: 400 });
  }
  // Do not log free-text case payloads.
  console.error("Monitoring request failed.");
  return NextResponse.json({ error: { code: "MONITORING_FAILED", message: "تعذر إتمام طلب المتابعة." } }, { status: 500 });
}

import type { NextResponse } from "next/server";
import { jsonError } from "../http.ts";
import { PrivacyError } from "./service.ts";

export function privacyErrorResponse(error: unknown): NextResponse {
  if (error instanceof PrivacyError) {
    return jsonError(error.status, error.message, error.extra);
  }
  throw error;
}

import type { NextResponse } from "next/server";
import { jsonError } from "../http.ts";
import { PrivacyError } from "./service.ts";

export async function privacyErrorResponse(error: unknown): Promise<NextResponse> {
  if (error instanceof PrivacyError) {
    return await jsonError(error.status, error.message, error.extra);
  }
  throw error;
}

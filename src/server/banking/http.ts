import { NextResponse } from "next/server";
import { jsonError } from "@/server/http";
import { SecretBoxError } from "@/server/secretBox";
import { BankingError } from "./provider.ts";

/** Map banking domain errors to honest HTTP responses; rethrow the rest. */
export async function bankingErrorResponse(error: unknown): Promise<NextResponse> {
  if (error instanceof BankingError || error instanceof SecretBoxError) {
    return await jsonError(error.status, error.message, { code: error.code });
  }
  throw error;
}

export function appBaseUrl(request: Request): string {
  const configured = process.env.APP_BASE_URL;
  if (configured) return configured.replace(/\/$/, "");
  return new URL(request.url).origin;
}

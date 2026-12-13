import type { NextResponse } from "next/server";
import { jsonError } from "../http.ts";
import { BillingError } from "./service.ts";
import { BillingNotConfiguredError, StripeApiError } from "./stripe.ts";

export async function billingErrorResponse(error: unknown): Promise<NextResponse> {
  if (error instanceof BillingNotConfiguredError) {
    return await jsonError(503, error.message, { billingConfigured: false });
  }
  if (error instanceof BillingError) return await jsonError(error.status, error.message);
  if (error instanceof StripeApiError) return await jsonError(error.status, error.message);
  throw error;
}

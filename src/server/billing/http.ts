import type { NextResponse } from "next/server";
import { jsonError } from "../http.ts";
import { BillingError } from "./service.ts";
import { BillingNotConfiguredError, StripeApiError } from "./stripe.ts";

export function billingErrorResponse(error: unknown): NextResponse {
  if (error instanceof BillingNotConfiguredError) {
    return jsonError(503, error.message, { billingConfigured: false });
  }
  if (error instanceof BillingError) return jsonError(error.status, error.message);
  if (error instanceof StripeApiError) return jsonError(error.status, error.message);
  throw error;
}

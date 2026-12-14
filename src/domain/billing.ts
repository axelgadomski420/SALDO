import { createHmac, timingSafeEqual } from "node:crypto";
import type { OrganizationKind } from "./organizations.ts";
import { planById, type Plan, type PlanId } from "./pricing.ts";

/**
 * Billing domain (P0-8): fixed PRO pricing, subscription access states,
 * trial/grace evaluation and Stripe webhook signature verification.
 *
 * Pricing (owner decision 2026-12-14, MASTER BUILD PROMPT 3.0):
 * PRIVATE 99 zł, JDG 149 zł, COMPANY 499 zł, FOUNDATION 499 zł BRUTTO
 * monthly — charged tax-inclusive via Stripe Tax. The Polish
 * standard 23% rate splits net/VAT for display; binding amounts come
 * from the Stripe invoice.
 */

export const PLAN_KIND_BY_ORGANIZATION: Record<OrganizationKind, PlanId> = {
  personal: "personal-pro",
  jdg: "jdg-pro",
  company: "spolka-pro",
  ngo: "ngo-pro",
};

export function planForOrganizationKind(kind: OrganizationKind): Plan {
  return planById(PLAN_KIND_BY_ORGANIZATION[kind]);
}

export type BillingPlanKind = OrganizationKind;

/** Polish standard VAT rate, percent. Display/estimate only (see header). */
export const PL_VAT_RATE_PERCENT = 23;

export function vatMinorForNet(netMinor: number, ratePercent = PL_VAT_RATE_PERCENT): number {
  return Math.round((netMinor * ratePercent) / 100);
}

export function grossMinorForNet(netMinor: number, ratePercent = PL_VAT_RATE_PERCENT): number {
  return netMinor + vatMinorForNet(netMinor, ratePercent);
}

/** Net inside a gross amount; VAT is the remainder, exact in grosze. */
export function netMinorForGross(grossMinor: number, ratePercent = PL_VAT_RATE_PERCENT): number {
  return Math.round((grossMinor * 100) / (100 + ratePercent));
}

export function vatMinorForGross(grossMinor: number, ratePercent = PL_VAT_RATE_PERCENT): number {
  return grossMinor - netMinorForGross(grossMinor, ratePercent);
}

export type SubscriptionStatus =
  | "trialing"
  | "active"
  | "past_due"
  | "canceled"
  | "incomplete"
  | "incomplete_expired"
  | "unpaid"
  | "paused";

export const SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = [
  "trialing",
  "active",
  "past_due",
  "canceled",
  "incomplete",
  "incomplete_expired",
  "unpaid",
  "paused",
];

export function isSubscriptionStatus(value: unknown): value is SubscriptionStatus {
  return (
    typeof value === "string" &&
    (SUBSCRIPTION_STATUSES as readonly string[]).includes(value)
  );
}

export interface BillingConfig {
  readonly stripeConfigured: boolean;
  readonly webhookConfigured: boolean;
  /** Trial length in days; 0 disables the trial. Owner decision pending. */
  readonly trialDays: number;
  readonly trialRequiresPaymentMethod: boolean;
  /** Days of full access after a failed payment before read-only. */
  readonly graceDays: number;
  readonly enforcement: "on" | "off";
  /** True when BILLING_ENFORCEMENT=off is honoured (non-production only). */
  readonly enforcementBypassed: boolean;
  readonly automaticTax: boolean;
  readonly blikEnabled: boolean;
}

function parseDays(raw: string | undefined, fallback: number, max: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > max) return fallback;
  return parsed;
}

export function billingConfig(
  env: NodeJS.ProcessEnv = process.env,
): BillingConfig {
  const enforcementOff = env.BILLING_ENFORCEMENT?.trim().toLowerCase() === "off";
  const production = env.NODE_ENV === "production";
  return {
    stripeConfigured: Boolean(env.STRIPE_SECRET_KEY?.trim()),
    webhookConfigured: Boolean(env.STRIPE_WEBHOOK_SECRET?.trim()),
    // Provisional defaults — trial length, card requirement and grace are
    // product-owner decisions; the mechanism reads them from env so the
    // decision needs no code change (docs/BILLING.md).
    trialDays: parseDays(env.BILLING_TRIAL_DAYS, 14, 730),
    trialRequiresPaymentMethod:
      env.BILLING_TRIAL_REQUIRES_PAYMENT_METHOD?.trim().toLowerCase() === "true",
    graceDays: parseDays(env.BILLING_GRACE_DAYS, 7, 90),
    enforcement: enforcementOff && !production ? "off" : "on",
    enforcementBypassed: enforcementOff && !production,
    automaticTax: env.STRIPE_AUTOMATIC_TAX?.trim().toLowerCase() !== "false",
    blikEnabled: env.STRIPE_ENABLE_BLIK?.trim().toLowerCase() === "true",
  };
}

export interface SubscriptionSnapshot {
  readonly status: SubscriptionStatus;
  readonly currentPeriodEnd: Date | null;
  readonly trialEnd: Date | null;
  readonly cancelAtPeriodEnd: boolean;
  readonly pastDueSince: Date | null;
}

export type BillingAccessState =
  | "bypassed"
  | "trial"
  | "active"
  | "grace"
  | "read-only"
  | "none";

export interface BillingAccess {
  readonly state: BillingAccessState;
  /** Writes allowed. Reads/exports are always allowed (GDPR). */
  readonly writable: boolean;
  readonly trialEnd: Date | null;
  readonly graceEnd: Date | null;
  readonly reasonPl: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Access evaluation. The trial clock starts when the organization is
 * created (no card, no Stripe object needed); checkout converts it to a
 * Stripe subscription whose trial_end matches the remaining trial.
 * past_due keeps full access for the grace period, then read-only.
 * Data is never deleted for non-payment.
 */
export function evaluateBillingAccess(input: {
  readonly config: BillingConfig;
  readonly organizationCreatedAt: Date;
  readonly subscription: SubscriptionSnapshot | null;
  readonly now?: Date;
}): BillingAccess {
  const now = input.now ?? new Date();
  const { config, subscription } = input;
  const localTrialEnd =
    config.trialDays > 0
      ? new Date(input.organizationCreatedAt.getTime() + config.trialDays * DAY_MS)
      : null;

  if (config.enforcement === "off") {
    return {
      state: "bypassed",
      writable: true,
      trialEnd: subscription?.trialEnd ?? localTrialEnd,
      graceEnd: null,
      reasonPl:
        "Bramkowanie płatności wyłączone (BILLING_ENFORCEMENT=off, tylko poza produkcją).",
    };
  }

  if (subscription) {
    switch (subscription.status) {
      case "active":
        return {
          state: "active",
          writable: true,
          trialEnd: subscription.trialEnd,
          graceEnd: null,
          reasonPl: subscription.cancelAtPeriodEnd
            ? "Subskrypcja aktywna; anulowanie zaplanowane na koniec okresu."
            : "Subskrypcja aktywna.",
        };
      case "trialing": {
        const end = subscription.trialEnd ?? localTrialEnd;
        if (end && now < end) {
          return {
            state: "trial",
            writable: true,
            trialEnd: end,
            graceEnd: null,
            reasonPl: "Okres próbny subskrypcji Stripe.",
          };
        }
        return {
          state: "read-only",
          writable: false,
          trialEnd: end,
          graceEnd: null,
          reasonPl: "Okres próbny się zakończył. Aktywuj subskrypcję w rozliczeniach.",
        };
      }
      case "past_due": {
        const since = subscription.pastDueSince ?? subscription.currentPeriodEnd ?? now;
        const graceEnd = new Date(since.getTime() + config.graceDays * DAY_MS);
        if (now < graceEnd) {
          return {
            state: "grace",
            writable: true,
            trialEnd: subscription.trialEnd,
            graceEnd,
            reasonPl:
              "Płatność nie powiodła się. Pełny dostęp działa jeszcze w okresie łaski — zaktualizuj metodę płatności.",
          };
        }
        return {
          state: "read-only",
          writable: false,
          trialEnd: subscription.trialEnd,
          graceEnd,
          reasonPl:
            "Płatność zaległa i okres łaski minął. Dostęp jest tylko do odczytu i eksportu; dane nie są kasowane.",
        };
      }
      case "incomplete":
        return {
          state: "read-only",
          writable: false,
          trialEnd: subscription.trialEnd,
          graceEnd: null,
          reasonPl: "Płatność początkowa nie została dokończona. Dokończ ją w rozliczeniach.",
        };
      default:
        return {
          state: "read-only",
          writable: false,
          trialEnd: subscription.trialEnd,
          graceEnd: null,
          reasonPl:
            "Subskrypcja nie jest aktywna. Dostęp jest tylko do odczytu i eksportu; dane nie są kasowane.",
        };
    }
  }

  if (localTrialEnd && now < localTrialEnd) {
    return {
      state: "trial",
      writable: true,
      trialEnd: localTrialEnd,
      graceEnd: null,
      reasonPl: "Okres próbny od utworzenia organizacji.",
    };
  }
  return {
    state: localTrialEnd ? "read-only" : "none",
    writable: false,
    trialEnd: localTrialEnd,
    graceEnd: null,
    reasonPl: localTrialEnd
      ? "Okres próbny się zakończył i nie ma aktywnej subskrypcji. Aktywuj ją w rozliczeniach."
      : "Brak aktywnej subskrypcji. Aktywuj ją w rozliczeniach.",
  };
}

/** Permissions that mutate organization data and therefore need billing. */
export function permissionRequiresBilling(permission: string): boolean {
  if (permission.startsWith("billing:")) return false;
  // GDPR export/deletion/consent rights survive read-only billing.
  if (permission.startsWith("privacy:")) return false;
  if (permission.endsWith(":read")) return false;
  return true;
}

/* ---------------- Stripe webhook signature ---------------- */

/**
 * Stripe-Signature verification per official docs: header
 * `t=<unix>,v1=<hex>[,v1=<hex>...]`, signed payload `${t}.${rawBody}`,
 * HMAC-SHA256 with the endpoint secret, constant-time comparison and a
 * 5-minute timestamp tolerance (replay protection). Multiple v1 values
 * occur while a secret is being rolled; any match accepts.
 */
export const STRIPE_WEBHOOK_TOLERANCE_SECONDS = 300;

export type WebhookVerification =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

export function verifyStripeWebhookSignature(input: {
  readonly rawBody: string;
  readonly signatureHeader: string | null;
  readonly secret: string;
  readonly nowSeconds?: number;
  readonly toleranceSeconds?: number;
}): WebhookVerification {
  const header = input.signatureHeader;
  if (!header) return { ok: false, reason: "Brak nagłówka Stripe-Signature." };
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t") {
      const parsed = Number(value);
      if (Number.isInteger(parsed) && parsed > 0) timestamp = parsed;
    } else if (key === "v1") {
      signatures.push(value);
    }
  }
  if (timestamp === null || signatures.length === 0) {
    return { ok: false, reason: "Nieprawidłowy format nagłówka Stripe-Signature." };
  }
  const tolerance = input.toleranceSeconds ?? STRIPE_WEBHOOK_TOLERANCE_SECONDS;
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (tolerance > 0 && Math.abs(now - timestamp) > tolerance) {
    return { ok: false, reason: "Znacznik czasu webhooka poza tolerancją." };
  }
  const expected = createHmac("sha256", input.secret)
    .update(`${timestamp}.${input.rawBody}`)
    .digest();
  const matched = signatures.some((signature) => {
    if (!/^[0-9a-fA-F]{64}$/.test(signature)) return false;
    const candidate = Buffer.from(signature, "hex");
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  });
  return matched
    ? { ok: true }
    : { ok: false, reason: "Podpis webhooka nie zgadza się." };
}

export function signStripeWebhookForTest(
  rawBody: string,
  secret: string,
  timestampSeconds: number,
): string {
  const signature = createHmac("sha256", secret)
    .update(`${timestampSeconds}.${rawBody}`)
    .digest("hex");
  return `t=${timestampSeconds},v1=${signature}`;
}

/**
 * Deterministic Stripe idempotency key for checkout (audit BILL-01):
 * parallel/duplicate checkout calls for the same organization and plan
 * on the same UTC day reuse one Checkout Session instead of creating
 * two live subscriptions. A fresh attempt the next day gets a new key.
 */
export function checkoutIdempotencyKey(
  organizationId: string,
  planId: string,
  priceVersion: string,
  now: Date = new Date(),
): string {
  const day = now.toISOString().slice(0, 10);
  return `saldo-checkout-${organizationId}-${planId}-${priceVersion}-${day}`;
}

/**
 * BILL-02 out-of-order webhook guard. Stripe does not guarantee
 * delivery order, so an event older than the last applied event for
 * the same object must not regress its state. Equal timestamps are
 * allowed (second granularity) except that a terminal status is
 * never resurrected by an event that is not strictly newer.
 */
export function stripeEventIsStale(input: {
  lastAppliedAt: Date | null;
  eventCreated: Date;
  currentStatus?: string | null;
  incomingStatus?: string | null;
  terminalStatuses?: readonly string[];
}): boolean {
  if (!input.lastAppliedAt) return false;
  if (input.eventCreated.getTime() < input.lastAppliedAt.getTime()) {
    return true;
  }
  const terminal = input.terminalStatuses ?? ["canceled", "paid"];
  if (
    input.eventCreated.getTime() === input.lastAppliedAt.getTime() &&
    input.currentStatus &&
    terminal.includes(input.currentStatus) &&
    input.incomingStatus &&
    input.incomingStatus !== input.currentStatus
  ) {
    return true;
  }
  return false;
}

/**
 * BILL-02 refined rule (2026-12-14): the watermark guards *snapshots*,
 * not *facts*.
 *
 * Stripe does not guarantee delivery order and events can arrive hours
 * or days late (retries, endpoint downtime). The original watermark
 * rule compared the invoice-event timestamp against the *subscription*
 * watermark, so a payment failure that happened 8 days ago was dropped
 * just because a subscription snapshot had been applied in the
 * meantime — the subscription wrongly stayed `active`.
 *
 * The rule now has two layers:
 *
 * 1. Snapshot objects (subscription upserts, invoice upserts) keep the
 *    per-object watermark above: an older event never regresses the
 *    stored snapshot of *that same object*, and a terminal status
 *    (`canceled`, invoice `paid`) is never resurrected by an event
 *    that is not strictly newer for that object.
 * 2. Subscription status transitions driven by invoice events are
 *    decided from the *current state of the invoice and the
 *    subscription* plus the transition graph — never from a date
 *    comparison against the subscription watermark:
 *    - `invoice.payment_failed` moves active/trialing/past_due →
 *      past_due whenever the failure is still an unresolved fact:
 *      the invoice event itself was applied (not stale for the
 *      invoice) and the invoice is not paid. A failure event for an
 *      invoice that was later paid is stale for the invoice (layer 1)
 *      and changes nothing. Terminal subscription statuses
 *      (canceled, incomplete_expired, unpaid, incomplete, paused)
 *      are never moved by an invoice event.
 *    - `invoice.paid` moves past_due → active only when the paid
 *      invoice is the stored state and no *other* invoice for the
 *      subscription remains an unresolved failure issued at or after
 *      the paid one — a delayed payment for an old invoice must not
 *      silently clear a newer failure.
 *
 * `past_due_since` keeps the failure event's own timestamp: the grace
 * period runs from when the payment actually failed, not from when
 * the webhook finally arrived. Watermarks only ever move forward
 * (greatest), so a late event never rewinds them.
 */
export function subscriptionStatusAfterInvoiceEvent(input: {
  readonly currentStatus: SubscriptionStatus | null;
  readonly eventType: "invoice.payment_failed" | "invoice.paid";
  /** False when the invoice snapshot guard rejected the event as stale. */
  readonly invoiceEventApplied: boolean;
  /** Stored invoice status after the event was processed. */
  readonly invoiceStatus: string | null;
  /** Only for invoice.paid: another invoice still failed, issued >= paid. */
  readonly hasUnresolvedNewerFailure?: boolean;
}): SubscriptionStatus | null {
  if (input.currentStatus === null) return null;
  if (input.eventType === "invoice.payment_failed") {
    if (!input.invoiceEventApplied) return null;
    if (input.invoiceStatus === null || input.invoiceStatus === "paid") {
      return null;
    }
    return input.currentStatus === "active" ||
      input.currentStatus === "trialing" ||
      input.currentStatus === "past_due"
      ? "past_due"
      : null;
  }
  // invoice.paid
  if (input.invoiceStatus !== "paid") return null;
  if (input.hasUnresolvedNewerFailure) return null;
  return input.currentStatus === "past_due" ? "active" : null;
}

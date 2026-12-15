import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  billingConfig,
  checkoutIdempotencyKey,
  evaluateBillingAccess,
  grossMinorForNet,
  isSubscriptionStatus,
  planForOrganizationKind,
  subscriptionStatusAfterInvoiceEvent,
  vatMinorForNet,
  type BillingAccess,
  type BillingConfig,
  type SubscriptionSnapshot,
  type SubscriptionStatus,
} from "../../domain/billing.ts";
import type { OrganizationKind } from "../../domain/organizations.ts";
import { stripePriceForPlan, type Plan } from "../../domain/pricing.ts";
import { appendAudit } from "../audit.ts";
import { recordStripeDispute } from "./disputes.ts";
import { sendAuthEmail } from "../auth/email.ts";
import { logEvent } from "../logger.ts";
import {
  BillingNotConfiguredError,
  createStripeClient,
  requireStripeConfig,
  type StripeClient,
} from "./stripe.ts";

/**
 * Billing service (P0-8): subscription state, Checkout/Portal sessions,
 * cancellation and Stripe webhook application. Amounts always come from
 * the price list in code (src/domain/pricing.ts): all four profiles
 * (PRIVATE 99 zł, JDG 149 zł, COMPANY i FOUNDATION 499 zł brutto) charge the gross
 * amount with tax_behavior=inclusive.
 * Historical subscriptions keep their stored price snapshot: webhook
 * upserts never overwrite it with the current price list.
 */

export class BillingError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "BillingError";
    this.status = status;
  }
}

interface OrganizationRow {
  id: string;
  kind: OrganizationKind;
  legal_name: string;
  nip: string | null;
  created_at: Date | string;
}

interface SubscriptionRow {
  status: SubscriptionStatus;
  plan_kind: OrganizationKind;
  plan_id: string;
  stripe_subscription_id: string | null;
  price_net_minor: number;
  price_gross_minor: number | null;
  current_period_end: Date | string | null;
  trial_end: Date | string | null;
  cancel_at_period_end: boolean;
  past_due_since: Date | string | null;
}

async function loadOrganization(
  db: Pool | PoolClient,
  organizationId: string,
): Promise<OrganizationRow | null> {
  const { rows } = await db.query(
    `select id, kind, legal_name, nip, created_at
       from organizations where id = $1`,
    [organizationId],
  );
  return (rows[0] as OrganizationRow | undefined) ?? null;
}

async function loadSubscription(
  db: Pool | PoolClient,
  organizationId: string,
): Promise<SubscriptionRow | null> {
  const { rows } = await db.query(
    `select status, plan_kind, plan_id, stripe_subscription_id,
            price_net_minor, price_gross_minor, current_period_end,
            trial_end, cancel_at_period_end, past_due_since
       from subscriptions where organization_id = $1`,
    [organizationId],
  );
  return (rows[0] as SubscriptionRow | undefined) ?? null;
}

function toSnapshot(row: SubscriptionRow | null): SubscriptionSnapshot | null {
  if (!row) return null;
  return {
    status: row.status,
    currentPeriodEnd: row.current_period_end ? new Date(row.current_period_end) : null,
    trialEnd: row.trial_end ? new Date(row.trial_end) : null,
    cancelAtPeriodEnd: row.cancel_at_period_end,
    pastDueSince: row.past_due_since ? new Date(row.past_due_since) : null,
  };
}

/** Access verdict for the write gate; null when the organization is unknown. */
export async function billingAccessForOrganization(
  pool: Pool,
  organizationId: string,
  config: BillingConfig = billingConfig(),
): Promise<BillingAccess | null> {
  const organization = await loadOrganization(pool, organizationId);
  if (!organization) return null;
  const subscription = await loadSubscription(pool, organizationId).catch(
    () => null,
  );
  return evaluateBillingAccess({
    config,
    organizationCreatedAt: new Date(organization.created_at),
    subscription: toSnapshot(subscription),
  });
}

export async function getBillingStatus(pool: Pool, organizationId: string) {
  const config = billingConfig();
  const organization = await loadOrganization(pool, organizationId);
  if (!organization) throw new BillingError(404, "Nie znaleziono organizacji.");
  const plan = planForOrganizationKind(organization.kind);
  const subscription = await loadSubscription(pool, organizationId);
  const access = evaluateBillingAccess({
    config,
    organizationCreatedAt: new Date(organization.created_at),
    subscription: toSnapshot(subscription),
  });
  const { rows: invoiceRows } = await pool.query(
    `select stripe_invoice_id, number, status, net_minor, vat_minor,
            gross_minor, amount_paid_minor, hosted_invoice_url,
            invoice_pdf_url, issued_at, paid_at
       from billing_invoices
      where organization_id = $1
      order by created_at desc limit 24`,
    [organizationId],
  );
  const netMinor = plan.monthlyNet.minor;
  return {
    configured: config.stripeConfigured,
    webhookConfigured: config.webhookConfigured,
    enforcement: config.enforcement,
    enforcementBypassed: config.enforcementBypassed,
    trialDays: config.trialDays,
    trialRequiresPaymentMethod: config.trialRequiresPaymentMethod,
    graceDays: config.graceDays,
    blikEnabled: config.blikEnabled,
    plan: {
      id: plan.id,
      name: plan.name,
      kind: organization.kind,
      netMinor,
      vatMinor: plan.monthlyVat.minor,
      grossMinor: plan.monthlyGross.minor,
      priceBasis: plan.priceBasis,
      priceMinor: plan.monthlyPrice.minor,
      priceVersion: plan.priceVersion,
      currency: "PLN",
      vatNote:
        plan.priceBasis === "gross"
          ? "Cena brutto miesięcznie, z VAT. Rozliczenie: netto i VAT wg stawki 23% wliczone w cenę brutto."
          : "Cena netto; VAT doliczany przy płatności (stawka wg sytuacji podatkowej klienta, dla Polski standardowo 23%).",
    },
    access: {
      state: access.state,
      writable: access.writable,
      trialEnd: access.trialEnd?.toISOString() ?? null,
      graceEnd: access.graceEnd?.toISOString() ?? null,
      reason: access.reasonPl,
    },
    subscription: subscription
      ? {
          status: subscription.status,
          planId: subscription.plan_id,
          currentPeriodEnd: subscription.current_period_end
            ? new Date(subscription.current_period_end).toISOString()
            : null,
          trialEnd: subscription.trial_end
            ? new Date(subscription.trial_end).toISOString()
            : null,
          cancelAtPeriodEnd: subscription.cancel_at_period_end,
          pastDueSince: subscription.past_due_since
            ? new Date(subscription.past_due_since).toISOString()
            : null,
        }
      : null,
    invoices: (
      invoiceRows as Record<string, unknown>[]
    ).map((row) => ({
      stripeInvoiceId: row.stripe_invoice_id,
      number: row.number,
      status: row.status,
      netMinor: row.net_minor,
      vatMinor: row.vat_minor,
      grossMinor: row.gross_minor,
      amountPaidMinor: row.amount_paid_minor,
      hostedInvoiceUrl: row.hosted_invoice_url,
      invoicePdfUrl: row.invoice_pdf_url,
      issuedAt: row.issued_at ? new Date(row.issued_at as string).toISOString() : null,
      paidAt: row.paid_at ? new Date(row.paid_at as string).toISOString() : null,
    })),
  };
}

function priceIdEnv(kind: OrganizationKind, env: NodeJS.ProcessEnv): string | null {
  const key =
    kind === "personal"
      ? "STRIPE_PRICE_PERSONAL_PRO"
      : kind === "jdg"
        ? "STRIPE_PRICE_JDG_PRO"
        : kind === "company"
          ? "STRIPE_PRICE_SPOLKA_PRO"
          : "STRIPE_PRICE_NGO_PRO";
  return env[key]?.trim() || null;
}

async function ensureStripeCustomer(
  pool: Pool,
  organization: OrganizationRow,
  actorEmail: string,
  stripe: StripeClient,
): Promise<string> {
  const { rows } = await pool.query(
    "select stripe_customer_id from billing_customers where organization_id = $1",
    [organization.id],
  );
  const existing = (rows[0] as { stripe_customer_id: string } | undefined)
    ?.stripe_customer_id;
  if (existing) return existing;
  const customer = await stripe.post<{ id: string }>(
    "/v1/customers",
    {
      email: actorEmail,
      name: organization.legal_name,
      metadata: {
        saldo_organization_id: organization.id,
        saldo_organization_kind: organization.kind,
        ...(organization.nip ? { saldo_nip: organization.nip } : {}),
      },
    },
    `saldo-customer-${organization.id}`,
  );
  await pool.query(
    `insert into billing_customers (organization_id, stripe_customer_id)
     values ($1, $2)
     on conflict (organization_id) do update
       set stripe_customer_id = excluded.stripe_customer_id, updated_at = now()`,
    [organization.id, customer.id],
  );
  return customer.id;
}

/**
 * Verify a configured Stripe Price against the fixed price list. A price
 * that disagrees with the owner's pricing must never reach Checkout.
 */
async function verifiedPriceId(
  stripe: StripeClient,
  kind: OrganizationKind,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const priceId = priceIdEnv(kind, env);
  if (!priceId) return null;
  const plan = planForOrganizationKind(kind);
  const price = await stripe.get<Record<string, unknown>>(
    `/v1/prices/${encodeURIComponent(priceId)}`,
  );
  const recurring = (price.recurring ?? {}) as Record<string, unknown>;
  const problems: string[] = [];
  const expected = stripePriceForPlan(plan);
  if (price.unit_amount !== expected.unitAmountMinor) problems.push("kwota");
  if (price.currency !== "pln") problems.push("waluta");
  if (recurring.interval !== "month") problems.push("okres");
  if (
    typeof price.tax_behavior === "string" &&
    price.tax_behavior !== "unspecified" &&
    price.tax_behavior !== expected.taxBehavior
  ) {
    problems.push("tax_behavior");
  }
  if (problems.length > 0) {
    throw new BillingError(
      500,
      `Skonfigurowana cena Stripe dla planu ${plan.name} nie zgadza się z cennikiem SALDO (${problems.join(", ")}). Popraw cenę w Stripe albo usuń STRIPE_PRICE_* z konfiguracji.`,
    );
  }
  return priceId;
}

export async function createCheckoutSession(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    actorEmail: string;
    baseUrl: string;
  },
  env: NodeJS.ProcessEnv = process.env,
  stripe: StripeClient = createStripeClient(requireStripeConfig(env)),
): Promise<{ url: string }> {
  const config = billingConfig(env);
  const organization = await loadOrganization(pool, input.organizationId);
  if (!organization) throw new BillingError(404, "Nie znaleziono organizacji.");
  const plan = planForOrganizationKind(organization.kind);
  const existing = await loadSubscription(pool, organization.id);
  if (existing && (existing.status === "active" || existing.status === "trialing")) {
    throw new BillingError(
      409,
      "Organizacja ma już aktywną subskrypcję. Zarządzaj nią w portalu klienta Stripe.",
    );
  }
  const customerId = await ensureStripeCustomer(
    pool,
    organization,
    input.actorEmail,
    stripe,
  );
  const priceId = await verifiedPriceId(stripe, organization.kind, env);
  const lineItem = priceId
    ? { price: priceId, quantity: 1 }
    : {
        quantity: 1,
        price_data: {
          currency: "pln",
          unit_amount: stripePriceForPlan(plan).unitAmountMinor,
          tax_behavior: stripePriceForPlan(plan).taxBehavior,
          recurring: { interval: "month" },
          product_data: {
            name: plan.name,
            metadata: { saldo_plan_id: plan.id },
          },
        },
      };

  // Remaining local trial becomes the Stripe trial, so checkout during
  // the trial never double-counts free days.
  const access = evaluateBillingAccess({
    config,
    organizationCreatedAt: new Date(organization.created_at),
    subscription: toSnapshot(existing),
  });
  const trialEndSeconds =
    access.state === "trial" && access.trialEnd
      ? Math.floor(access.trialEnd.getTime() / 1000)
      : null;

  const session = await stripe.post<{ id: string; url: string }>(
    "/v1/checkout/sessions",
    {
      mode: "subscription",
      customer: customerId,
      client_reference_id: organization.id,
      locale: "pl",
      line_items: [lineItem],
      payment_method_types: config.blikEnabled ? ["card", "blik"] : ["card"],
      ...(config.automaticTax ? { automatic_tax: { enabled: true } } : {}),
      tax_id_collection: { enabled: true },
      customer_update: { address: "auto", name: "auto" },
      ...(trialEndSeconds
        ? {
            subscription_data: {
              trial_end: trialEndSeconds,
              metadata: {
                saldo_organization_id: organization.id,
                saldo_plan_id: plan.id,
              },
            },
            ...(config.trialRequiresPaymentMethod
              ? {}
              : {
                  payment_method_collection: "if_required",
                  subscription_data: {
                    trial_end: trialEndSeconds,
                    trial_settings: {
                      end_behavior: { missing_payment_method: "cancel" },
                    },
                    metadata: {
                      saldo_organization_id: organization.id,
                      saldo_plan_id: plan.id,
                    },
                  },
                }),
          }
        : {
            subscription_data: {
              metadata: {
                saldo_organization_id: organization.id,
                saldo_plan_id: plan.id,
              },
            },
          }),
      metadata: {
        saldo_organization_id: organization.id,
        saldo_plan_id: plan.id,
      },
      success_url: `${input.baseUrl}/billing?checkout=success`,
      cancel_url: `${input.baseUrl}/billing?checkout=cancelled`,
    },
    checkoutIdempotencyKey(organization.id, plan.id, plan.priceVersion),
  );

  const client = await pool.connect();
  try {
    await client.query("begin");
    await appendAudit(client, {
      organizationId: organization.id,
      actor: input.actorUserId,
      action: "billing.checkout_started",
      subject: session.id,
      occurredAt: new Date().toISOString(),
      details: {
        planId: plan.id,
        priceBasis: plan.priceBasis,
        priceVersion: plan.priceVersion,
        netMinor: String(plan.monthlyNet.minor),
        grossMinor: String(plan.monthlyGross.minor),
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  return { url: session.url };
}

export async function createPortalSession(
  pool: Pool,
  input: { organizationId: string; baseUrl: string },
  env: NodeJS.ProcessEnv = process.env,
  stripe: StripeClient = createStripeClient(requireStripeConfig(env)),
): Promise<{ url: string }> {
  const { rows } = await pool.query(
    "select stripe_customer_id from billing_customers where organization_id = $1",
    [input.organizationId],
  );
  const customerId = (rows[0] as { stripe_customer_id: string } | undefined)
    ?.stripe_customer_id;
  if (!customerId) {
    throw new BillingError(
      409,
      "Organizacja nie ma jeszcze klienta Stripe. Najpierw aktywuj subskrypcję.",
    );
  }
  const session = await stripe.post<{ url: string }>(
    "/v1/billing_portal/sessions",
    { customer: customerId, return_url: `${input.baseUrl}/billing` },
    `saldo-portal-${input.organizationId}-${randomUUID()}`,
  );
  return { url: session.url };
}

async function updateCancelAtPeriodEnd(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; cancel: boolean },
  env: NodeJS.ProcessEnv,
  stripe: StripeClient,
): Promise<{ cancelAtPeriodEnd: boolean }> {
  const subscription = await loadSubscription(pool, input.organizationId);
  if (!subscription?.stripe_subscription_id) {
    throw new BillingError(409, "Organizacja nie ma subskrypcji Stripe.");
  }
  await stripe.post(
    `/v1/subscriptions/${encodeURIComponent(subscription.stripe_subscription_id)}`,
    { cancel_at_period_end: input.cancel },
    `saldo-cancel-${subscription.stripe_subscription_id}-${input.cancel}-${randomUUID()}`,
  );
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update subscriptions set cancel_at_period_end = $2, updated_at = now()
        where organization_id = $1`,
      [input.organizationId, input.cancel],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: input.cancel
        ? "billing.cancellation_scheduled"
        : "billing.cancellation_revoked",
      subject: subscription.stripe_subscription_id,
      occurredAt: new Date().toISOString(),
      details: {},
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  return { cancelAtPeriodEnd: input.cancel };
}

export function cancelSubscriptionAtPeriodEnd(
  pool: Pool,
  input: { organizationId: string; actorUserId: string },
  env: NodeJS.ProcessEnv = process.env,
  stripe: StripeClient = createStripeClient(requireStripeConfig(env)),
) {
  return updateCancelAtPeriodEnd(pool, { ...input, cancel: true }, env, stripe);
}

export function reactivateSubscription(
  pool: Pool,
  input: { organizationId: string; actorUserId: string },
  env: NodeJS.ProcessEnv = process.env,
  stripe: StripeClient = createStripeClient(requireStripeConfig(env)),
) {
  return updateCancelAtPeriodEnd(pool, { ...input, cancel: false }, env, stripe);
}

/**
 * Plan follows organization kind (JDG/company/NGO). Changing to a plan of
 * another kind is rejected; the same plan is a no-op confirmation. There
 * is deliberately no cross-kind "upgrade" — that would misprice the
 * organization against the fixed price list.
 */
/**
 * Immediate subscription cancellation for organization deletion (P0-9).
 * Returns what happened; a Stripe subscription that exists while Stripe
 * is unconfigured is reported, never silently assumed cancelled.
 */
export async function cancelSubscriptionImmediately(
  pool: Pool,
  organizationId: string,
  env: NodeJS.ProcessEnv = process.env,
  stripe?: StripeClient,
): Promise<{ status: "cancelled" | "none" | "not_configured"; subscriptionId: string | null }> {
  const subscription = await loadSubscription(pool, organizationId);
  if (!subscription?.stripe_subscription_id) {
    return { status: "none", subscriptionId: null };
  }
  const client = stripe ?? (() => {
    try {
      return createStripeClient(requireStripeConfig(env));
    } catch {
      return null;
    }
  })();
  if (!client) {
    return { status: "not_configured", subscriptionId: subscription.stripe_subscription_id };
  }
  await client.delete(
    `/v1/subscriptions/${encodeURIComponent(subscription.stripe_subscription_id)}`,
  );
  await pool.query(
    `update subscriptions
        set status = 'canceled', canceled_at = now(),
            cancel_at_period_end = false, updated_at = now()
      where organization_id = $1`,
    [organizationId],
  );
  return { status: "cancelled", subscriptionId: subscription.stripe_subscription_id };
}

export async function changePlan(
  pool: Pool,
  input: { organizationId: string; requestedKind: unknown },
): Promise<{ planId: string; changed: boolean }> {
  const organization = await loadOrganization(pool, input.organizationId);
  if (!organization) throw new BillingError(404, "Nie znaleziono organizacji.");
  if (input.requestedKind !== organization.kind) {
    throw new BillingError(
      400,
      "Plan wynika z rodzaju organizacji i nie może być zmieniony na plan innego rodzaju. Skontaktuj się z obsługą, jeśli rodzaj organizacji jest błędny.",
    );
  }
  return { planId: planForOrganizationKind(organization.kind).id, changed: false };
}

/* ---------------- Webhook application ---------------- */

type StripeObject = Record<string, unknown>;

function asObject(value: unknown): StripeObject {
  return typeof value === "object" && value !== null
    ? (value as StripeObject)
    : {};
}

function unixToDate(value: unknown): Date | null {
  return typeof value === "number" && value > 0 ? new Date(value * 1000) : null;
}

function subscriptionPeriodEnd(sub: StripeObject): Date | null {
  const direct = unixToDate(sub.current_period_end);
  if (direct) return direct;
  const items = asObject(sub.items).data;
  if (Array.isArray(items) && items.length > 0) {
    return unixToDate(asObject(items[0]).current_period_end);
  }
  return null;
}

function subscriptionPeriodStart(sub: StripeObject): Date | null {
  const direct = unixToDate(sub.current_period_start);
  if (direct) return direct;
  const items = asObject(sub.items).data;
  if (Array.isArray(items) && items.length > 0) {
    return unixToDate(asObject(items[0]).current_period_start);
  }
  return null;
}

async function organizationIdForStripeRefs(
  client: PoolClient,
  refs: { metadataOrgId?: string | null; customerId?: string | null; subscriptionId?: string | null },
): Promise<string | null> {
  if (refs.metadataOrgId) {
    const { rows } = await client.query(
      "select id from organizations where id = $1",
      [refs.metadataOrgId],
    );
    if (rows[0]) return refs.metadataOrgId;
  }
  if (refs.subscriptionId) {
    const { rows } = await client.query(
      "select organization_id from subscriptions where stripe_subscription_id = $1",
      [refs.subscriptionId],
    );
    const row = rows[0] as { organization_id: string } | undefined;
    if (row) return row.organization_id;
  }
  if (refs.customerId) {
    const { rows } = await client.query(
      "select organization_id from billing_customers where stripe_customer_id = $1",
      [refs.customerId],
    );
    const row = rows[0] as { organization_id: string } | undefined;
    if (row) return row.organization_id;
  }
  return null;
}


interface PriceSnapshot {
  netMinor: number;
  grossMinor: number;
  basis: "gross" | "net";
  version: string;
  stripePriceId: string | null;
  /** True when amounts came from the Stripe object itself. */
  fromStripe: boolean;
}

function planPriceSnapshot(plan: Plan): PriceSnapshot {
  return {
    netMinor: plan.monthlyNet.minor,
    grossMinor: plan.monthlyGross.minor,
    basis: plan.priceBasis,
    version: plan.priceVersion,
    stripePriceId: null,
    fromStripe: false,
  };
}

/**
 * Price snapshot from a Stripe subscription object. Historical
 * subscriptions keep the price they were created with: when Stripe
 * reports the item price, that is the snapshot; the current price list
 * is only a fallback for a brand-new record. Webhook upserts therefore
 * never silently migrate an active subscription to new pricing —
 * migration is an explicit process (docs/BILLING.md).
 */
function stripePriceSnapshot(sub: StripeObject, plan: Plan): PriceSnapshot {
  const items = asObject(sub.items).data;
  const first = Array.isArray(items) ? asObject(items[0]) : {};
  const price = asObject(first.price);
  const unitAmount = typeof price.unit_amount === "number" ? price.unit_amount : null;
  if (unitAmount === null) return planPriceSnapshot(plan);
  const inclusive = price.tax_behavior === "inclusive";
  const netMinor = inclusive
    ? Math.round((unitAmount * 100) / 123)
    : unitAmount;
  const grossMinor = inclusive ? unitAmount : grossMinorForNet(unitAmount);
  return {
    netMinor,
    grossMinor,
    basis: inclusive ? "gross" : "net",
    version: plan.priceVersion,
    stripePriceId: typeof price.id === "string" ? price.id : null,
    fromStripe: true,
  };
}

async function upsertSubscriptionFromStripe(
  client: PoolClient,
  organizationId: string,
  sub: StripeObject,
  eventCreated: Date,
): Promise<void> {
  const organization = await loadOrganization(client, organizationId);
  if (!organization) return;
  const plan = planForOrganizationKind(organization.kind);
  const status = isSubscriptionStatus(sub.status) ? sub.status : "incomplete";
  const stripeSubscriptionId = typeof sub.id === "string" ? sub.id : null;
  const customerId = typeof sub.customer === "string" ? sub.customer : null;
  if (customerId) {
    await client.query(
      `insert into billing_customers (organization_id, stripe_customer_id)
       values ($1, $2)
       on conflict (organization_id) do update
         set stripe_customer_id = excluded.stripe_customer_id, updated_at = now()`,
      [organizationId, customerId],
    );
  }
  const snapshot = stripePriceSnapshot(sub, plan);
  await client.query(
    `insert into subscriptions (
       organization_id, plan_kind, plan_id, status, stripe_subscription_id,
       price_net_minor, price_gross_minor, price_basis, price_version,
       stripe_price_id, current_period_start,
       current_period_end, trial_end, cancel_at_period_end, canceled_at,
       past_due_since, last_stripe_event_at)
     values ($1, $2, $3, $4, $5, $6, $7, $14, $15, $16, $8, $9, $10, $11, $12,
             case when $4 = 'past_due' then $13::timestamptz else null end,
             $13::timestamptz)
     on conflict (organization_id) do update set
       plan_kind = excluded.plan_kind,
       plan_id = excluded.plan_id,
       status = excluded.status,
       stripe_subscription_id = coalesce(
         excluded.stripe_subscription_id, subscriptions.stripe_subscription_id),
       -- Historical price snapshot is preserved unless Stripe itself
       -- reports the subscription item price (explicit migration).
       price_net_minor = case when $17::boolean
         then excluded.price_net_minor else subscriptions.price_net_minor end,
       price_gross_minor = case when $17::boolean
         then excluded.price_gross_minor else subscriptions.price_gross_minor end,
       price_basis = case when $17::boolean
         then excluded.price_basis else subscriptions.price_basis end,
       price_version = case when $17::boolean
         then excluded.price_version else subscriptions.price_version end,
       stripe_price_id = coalesce(
         excluded.stripe_price_id, subscriptions.stripe_price_id),
       current_period_start = excluded.current_period_start,
       current_period_end = excluded.current_period_end,
       trial_end = excluded.trial_end,
       cancel_at_period_end = excluded.cancel_at_period_end,
       canceled_at = excluded.canceled_at,
       past_due_since = case
         when excluded.status = 'past_due'
           then coalesce(subscriptions.past_due_since, excluded.past_due_since)
         when excluded.status in ('active', 'trialing') then null
         else subscriptions.past_due_since end,
       last_stripe_event_at = greatest(
         coalesce(subscriptions.last_stripe_event_at,
                  excluded.last_stripe_event_at),
         excluded.last_stripe_event_at),
       updated_at = now()
     -- BILL-02 (snapshot layer): an out-of-order older event never
     -- regresses this object's snapshot; a canceled subscription is
     -- not resurrected by an event that is not strictly newer than
     -- the last applied one. Invoice-driven status transitions do
     -- NOT use this watermark — see subscriptionStatusAfterInvoiceEvent
     -- in src/domain/billing.ts.
     where subscriptions.last_stripe_event_at is null
        or subscriptions.last_stripe_event_at < excluded.last_stripe_event_at
        or (subscriptions.last_stripe_event_at = excluded.last_stripe_event_at
            and not (subscriptions.status = 'canceled'
                     and excluded.status <> 'canceled'))`,
    [
      organizationId,
      organization.kind,
      plan.id,
      status,
      stripeSubscriptionId,
      snapshot.netMinor,
      snapshot.grossMinor,
      subscriptionPeriodStart(sub),
      subscriptionPeriodEnd(sub),
      unixToDate(sub.trial_end),
      sub.cancel_at_period_end === true,
      unixToDate(sub.canceled_at),
      eventCreated,
      snapshot.basis,
      snapshot.version,
      snapshot.stripePriceId,
      snapshot.fromStripe,
    ],
  );
}

interface BillingInvoiceApplyResult {
  /** False when the per-invoice watermark rejected the event as stale. */
  readonly applied: boolean;
  /** Stored invoice status after processing (null when unknown). */
  readonly status: string | null;
  readonly issuedAt: Date | null;
}

async function upsertBillingInvoice(
  client: PoolClient,
  organizationId: string,
  invoice: StripeObject,
  eventType: string,
  eventCreated: Date,
): Promise<BillingInvoiceApplyResult> {
  const stripeInvoiceId = typeof invoice.id === "string" ? invoice.id : null;
  if (!stripeInvoiceId) return { applied: false, status: null, issuedAt: null };
  const parentSub = asObject(asObject(invoice.parent).subscription_details)
    .subscription;
  const subscriptionId =
    typeof invoice.subscription === "string"
      ? invoice.subscription
      : typeof parentSub === "string"
        ? parentSub
        : null;
  const total = typeof invoice.total === "number" ? invoice.total : null;
  // Stripe subtotal already contains inclusive tax (gross price list);
  // the net is subtotal_excluding_tax when present.
  const subtotal =
    typeof invoice.subtotal_excluding_tax === "number"
      ? invoice.subtotal_excluding_tax
      : typeof invoice.subtotal === "number"
        ? invoice.subtotal
        : null;
  let vat: number | null =
    typeof invoice.tax === "number" ? invoice.tax : null;
  if (vat === null && Array.isArray(invoice.total_taxes)) {
    vat = (invoice.total_taxes as unknown[]).reduce<number>(
      (sum, entry) =>
        sum + (typeof asObject(entry).amount === "number"
          ? (asObject(entry).amount as number)
          : 0),
      0,
    );
  }
  if (vat === null && total !== null && subtotal !== null) vat = total - subtotal;
  const status =
    eventType === "invoice.paid"
      ? "paid"
      : eventType === "invoice.payment_failed"
        ? "payment_failed"
        : typeof invoice.status === "string"
          ? invoice.status
          : "open";
  const upserted = await client.query(
    `insert into billing_invoices (
       organization_id, stripe_invoice_id, stripe_subscription_id, number,
       status, currency, net_minor, vat_minor, gross_minor,
       amount_paid_minor, hosted_invoice_url, invoice_pdf_url,
       period_start, period_end, issued_at, paid_at,
       last_stripe_event_at)
     values ($1, $2, $3, $4, $5, upper(coalesce($6, 'pln')), $7, $8, $9,
             $10, $11, $12, $13, $14, $15, $16, $17)
     on conflict (stripe_invoice_id) do update set
       status = excluded.status,
       number = coalesce(excluded.number, billing_invoices.number),
       net_minor = coalesce(excluded.net_minor, billing_invoices.net_minor),
       vat_minor = coalesce(excluded.vat_minor, billing_invoices.vat_minor),
       gross_minor = coalesce(excluded.gross_minor, billing_invoices.gross_minor),
       amount_paid_minor = coalesce(
         excluded.amount_paid_minor, billing_invoices.amount_paid_minor),
       hosted_invoice_url = coalesce(
         excluded.hosted_invoice_url, billing_invoices.hosted_invoice_url),
       invoice_pdf_url = coalesce(
         excluded.invoice_pdf_url, billing_invoices.invoice_pdf_url),
       paid_at = coalesce(excluded.paid_at, billing_invoices.paid_at),
       last_stripe_event_at = greatest(
         coalesce(billing_invoices.last_stripe_event_at,
                  excluded.last_stripe_event_at),
         excluded.last_stripe_event_at),
       updated_at = now()
     where billing_invoices.last_stripe_event_at is null
        or billing_invoices.last_stripe_event_at < excluded.last_stripe_event_at
        or (billing_invoices.last_stripe_event_at = excluded.last_stripe_event_at
            and not (billing_invoices.status = 'paid'
                     and excluded.status <> 'paid'))
     returning status, issued_at`,
    [
      organizationId,
      stripeInvoiceId,
      subscriptionId,
      typeof invoice.number === "string" ? invoice.number : null,
      status,
      typeof invoice.currency === "string" ? invoice.currency : "pln",
      subtotal,
      vat,
      total,
      typeof invoice.amount_paid === "number" ? invoice.amount_paid : null,
      typeof invoice.hosted_invoice_url === "string"
        ? invoice.hosted_invoice_url
        : null,
      typeof invoice.invoice_pdf === "string" ? invoice.invoice_pdf : null,
      unixToDate(invoice.period_start),
      unixToDate(invoice.period_end),
      unixToDate(invoice.created) ?? eventCreated,
      eventType === "invoice.paid" ? eventCreated : null,
      eventCreated,
    ],
  );
  const appliedRow = upserted.rows[0] as
    | { status: string; issued_at: Date | string | null }
    | undefined;
  if (appliedRow) {
    return {
      applied: true,
      status: appliedRow.status,
      issuedAt: appliedRow.issued_at ? new Date(appliedRow.issued_at) : null,
    };
  }
  // The per-invoice watermark rejected the event as stale: report the
  // stored state so callers can decide from facts, not from the event.
  const { rows } = await client.query(
    `select status, issued_at from billing_invoices
      where stripe_invoice_id = $1`,
    [stripeInvoiceId],
  );
  const stored = rows[0] as
    | { status: string; issued_at: Date | string | null }
    | undefined;
  return {
    applied: false,
    status: stored?.status ?? null,
    issuedAt: stored?.issued_at ? new Date(stored.issued_at) : null,
  };
}

async function notifyPaymentFailed(
  pool: Pool,
  organizationId: string,
  graceDays: number,
): Promise<void> {
  const { rows } = await pool.query(
    `select u.email, o.legal_name
       from memberships m
       join users u on u.id = m.user_id
       join organizations o on o.id = m.organization_id
      where m.organization_id = $1 and m.role in ('owner', 'admin')`,
    [organizationId],
  );
  for (const row of rows as { email: string; legal_name: string }[]) {
    const delivery = await sendAuthEmail({
      to: row.email,
      subject: `SALDO: płatność za subskrypcję ${row.legal_name} nie powiodła się`,
      text: [
        "Płatność za subskrypcję SALDO nie powiodła się.",
        "",
        `Pełny dostęp działa jeszcze przez okres łaski (${graceDays} dni od nieudanej płatności). Potem dostęp będzie tylko do odczytu i eksportu — dane nie zostaną skasowane.`,
        "Zaktualizuj metodę płatności w SALDO w sekcji Rozliczenia (portal klienta Stripe).",
        "",
        "SALDO — Autonomous Financial Intelligence",
      ].join("\n"),
    });
    if (delivery.status === "not_configured" || delivery.status === "failed") {
      logEvent("warn", "billing_dunning_email_not_delivered", {
        organizationId,
        deliveryStatus: delivery.status,
      });
    }
  }
}

export interface WebhookApplyResult {
  readonly duplicate: boolean;
  readonly organizationId: string | null;
  readonly type: string;
}

/**
 * Apply one verified Stripe event. Idempotency: the event id is inserted
 * first inside the transaction; a duplicate delivery changes nothing.
 * Unknown event types are recorded and acknowledged.
 */
export async function applyStripeWebhookEvent(
  pool: Pool,
  event: StripeObject,
): Promise<WebhookApplyResult> {
  const eventId = typeof event.id === "string" ? event.id : null;
  const type = typeof event.type === "string" ? event.type : "unknown";
  if (!eventId) throw new BillingError(400, "Zdarzenie Stripe bez identyfikatora.");
  const eventCreated = unixToDate(event.created) ?? new Date();
  const object = asObject(asObject(event.data).object);
  const metadata = asObject(object.metadata);
  const subscriptionMetadata = asObject(asObject(object.subscription_data).metadata);

  const client = await pool.connect();
  let organizationId: string | null = null;
  let duplicate = false;
  let paymentFailedApplied = false;
  try {
    await client.query("begin");
    const inserted = await client.query(
      `insert into billing_events (stripe_event_id, type, payload)
       values ($1, $2, $3)
       on conflict (stripe_event_id) do nothing
       returning stripe_event_id`,
      [eventId, type, JSON.stringify(event)],
    );
    if (inserted.rows.length === 0) {
      duplicate = true;
      await client.query("commit");
      return { duplicate, organizationId: null, type };
    }

    const metadataOrgId =
      (typeof metadata.saldo_organization_id === "string"
        ? metadata.saldo_organization_id
        : null) ??
      (typeof subscriptionMetadata.saldo_organization_id === "string"
        ? subscriptionMetadata.saldo_organization_id
        : null) ??
      (typeof object.client_reference_id === "string"
        ? object.client_reference_id
        : null);
    const customerId = typeof object.customer === "string" ? object.customer : null;
    const objectSubscriptionId =
      type.startsWith("customer.subscription.") && typeof object.id === "string"
        ? object.id
        : typeof object.subscription === "string"
          ? object.subscription
          : null;
    organizationId = await organizationIdForStripeRefs(client, {
      metadataOrgId,
      customerId,
      subscriptionId: objectSubscriptionId,
    });

    if (organizationId) {
      await client.query(
        "update billing_events set organization_id = $2 where stripe_event_id = $1",
        [eventId, organizationId],
      );
      if (type === "checkout.session.completed") {
        if (customerId) {
          await client.query(
            `insert into billing_customers (organization_id, stripe_customer_id)
             values ($1, $2)
             on conflict (organization_id) do update
               set stripe_customer_id = excluded.stripe_customer_id,
                   updated_at = now()`,
            [organizationId, customerId],
          );
        }
        if (typeof object.subscription === "string") {
          // Status arrives authoritatively with subscription events; record
          // the link now so invoice events can resolve the organization.
          const organization = await loadOrganization(client, organizationId);
          if (organization) {
            const plan = planForOrganizationKind(organization.kind);
            await client.query(
              `insert into subscriptions (
                 organization_id, plan_kind, plan_id, status,
                 stripe_subscription_id, price_net_minor, price_gross_minor,
                 price_basis, price_version)
               values ($1, $2, $3, 'incomplete', $4, $5, $6, $7, $8)
               on conflict (organization_id) do update set
                 stripe_subscription_id = excluded.stripe_subscription_id,
                 updated_at = now()
               where subscriptions.last_stripe_event_at is null
                  or subscriptions.last_stripe_event_at <= $9::timestamptz`,
              [
                organizationId,
                organization.kind,
                plan.id,
                object.subscription,
                plan.monthlyNet.minor,
                plan.monthlyGross.minor,
                plan.priceBasis,
                plan.priceVersion,
                eventCreated,
              ],
            );
          }
        }
      } else if (type.startsWith("customer.subscription.")) {
        await upsertSubscriptionFromStripe(client, organizationId, object, eventCreated);
      } else if (type.startsWith("invoice.")) {
        // BILL-02 refined: invoice-driven subscription transitions are
        // decided by subscriptionStatusAfterInvoiceEvent from the
        // stored invoice/subscription state and the transition graph,
        // never by comparing the event date with the subscription
        // watermark (a payment failure from 8 days ago must still land
        // even if a subscription snapshot was applied in the meantime).
        const invoiceResult = await upsertBillingInvoice(
          client, organizationId, object, type, eventCreated,
        );
        if (
          type === "invoice.payment_failed" ||
          type === "invoice.paid"
        ) {
          const current = await loadSubscription(client, organizationId);
          let hasUnresolvedNewerFailure = false;
          if (type === "invoice.paid") {
            const failedInvoiceId =
              typeof object.id === "string" ? object.id : null;
            const { rows } = await client.query(
              `select 1 from billing_invoices
                where organization_id = $1
                  and status = 'payment_failed'
                  and stripe_invoice_id <> $2
                  and issued_at >= coalesce($3::timestamptz, $4::timestamptz)
                limit 1`,
              [
                organizationId,
                failedInvoiceId ?? "",
                invoiceResult.issuedAt,
                eventCreated,
              ],
            );
            hasUnresolvedNewerFailure = rows.length > 0;
          }
          const target = subscriptionStatusAfterInvoiceEvent({
            currentStatus: current?.status ?? null,
            eventType: type,
            invoiceEventApplied: invoiceResult.applied,
            invoiceStatus: invoiceResult.status,
            hasUnresolvedNewerFailure,
          });
          if (target === "past_due") {
            paymentFailedApplied = true;
            await client.query(
              `update subscriptions
                  set status = 'past_due',
                      past_due_since = coalesce(past_due_since, $2),
                      last_stripe_event_at = greatest(
                        coalesce(last_stripe_event_at, $2), $2),
                      updated_at = now()
                where organization_id = $1
                  and status in ('active', 'trialing', 'past_due')`,
              [organizationId, eventCreated],
            );
          } else if (target === "active") {
            await client.query(
              `update subscriptions
                  set status = 'active', past_due_since = null,
                      last_stripe_event_at = greatest(
                        coalesce(last_stripe_event_at, $2), $2),
                      updated_at = now()
                where organization_id = $1 and status = 'past_due'`,
              [organizationId, eventCreated],
            );
          }
        }
      }
      await appendAudit(client, {
        organizationId,
        actor: "stripe-webhook",
        action: `billing.${type}`,
        subject: eventId,
        occurredAt: eventCreated.toISOString(),
        details: {},
      });
    }
    if (type.startsWith("charge.dispute.")) {
      // Rejestr sporów jest platformowy (migracja 0059): powstaje
      // także wtedy, gdy organizacji nie da się ustalić ze zdarzenia
      // — organization_id zostaje wtedy puste, nigdy zgadywane.
      await recordStripeDispute(client, {
        eventType: type,
        eventCreated,
        object: object as Record<string, unknown>,
        organizationId,
      });
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  if (
    !duplicate &&
    organizationId &&
    type === "invoice.payment_failed" &&
    paymentFailedApplied
  ) {
    await notifyPaymentFailed(pool, organizationId, billingConfig().graceDays).catch(
      () => {
        logEvent("warn", "billing_dunning_email_failed", { organizationId });
      },
    );
  }
  return { duplicate, organizationId, type };
}

/** Briefing alert for past_due / read-only billing states. */
export async function loadBillingAlert(
  pool: Pool,
  organizationId: string,
): Promise<{ severity: "warning" | "critical"; text: string } | null> {
  const access = await billingAccessForOrganization(pool, organizationId).catch(
    () => null,
  );
  if (!access) return null;
  if (access.state === "grace") {
    return {
      severity: "warning",
      text: `[Rozliczenia] Płatność za SALDO nie powiodła się; okres łaski do ${access.graceEnd?.toISOString().slice(0, 10) ?? "—"}. Zaktualizuj metodę płatności w sekcji Rozliczenia.`,
    };
  }
  if (access.state === "read-only" || access.state === "none") {
    return {
      severity: "critical",
      text: "[Rozliczenia] Subskrypcja SALDO nie jest aktywna — dostęp tylko do odczytu i eksportu. Aktywuj ją w sekcji Rozliczenia; dane nie są kasowane.",
    };
  }
  return null;
}

export { BillingNotConfiguredError };

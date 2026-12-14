import assert from "node:assert/strict";
import { test } from "node:test";

import {
  billingConfig,
  evaluateBillingAccess,
  grossMinorForNet,
  netMinorForGross,
  permissionRequiresBilling,
  planForOrganizationKind,
  signStripeWebhookForTest,
  vatMinorForGross,
  vatMinorForNet,
  verifyStripeWebhookSignature,
  type SubscriptionSnapshot,
} from "../src/domain/billing.ts";
import { can } from "../src/domain/organizations.ts";
import { PLANS, stripePriceForPlan } from "../src/domain/pricing.ts";
import {
  createStripeClient,
  encodeStripeParams,
  requireStripeConfig,
  BillingNotConfiguredError,
} from "../src/server/billing/stripe.ts";
import { rateLimitRulesFor } from "../src/server/security/rateLimit.ts";
// @ts-expect-error plain JS test helper
import { createFakeStripe } from "./helpers/fake-stripe.mjs";

const DAY = 24 * 3600_000;

test("PRO pricing 3.0: all four profiles gross 99/149/499/499", () => {
  assert.deepEqual(
    PLANS.map((p) => [p.id, p.priceBasis, p.monthlyNet.minor, p.monthlyGross.minor]),
    [
      ["personal-pro", "gross", 8049, 9900],
      ["jdg-pro", "gross", 12114, 14900],
      ["spolka-pro", "gross", 40569, 49900],
      ["ngo-pro", "gross", 40569, 49900],
    ],
  );
  assert.equal(planForOrganizationKind("personal").id, "personal-pro");
  assert.equal(planForOrganizationKind("jdg").id, "jdg-pro");
  assert.equal(planForOrganizationKind("company").id, "spolka-pro");
  assert.equal(planForOrganizationKind("ngo").id, "ngo-pro");
  assert.equal(netMinorForGross(9900), 8049);
  assert.equal(vatMinorForGross(9900), 1851);
  assert.equal(netMinorForGross(14900), 12114);
  assert.equal(vatMinorForGross(14900), 2786);
  assert.equal(netMinorForGross(49900), 40569);
  assert.equal(vatMinorForGross(49900), 9331);
  // Stripe charging: all profiles gross, tax-inclusive.
  assert.deepEqual(stripePriceForPlan(planForOrganizationKind("personal")), {
    unitAmountMinor: 9900,
    taxBehavior: "inclusive",
  });
  assert.deepEqual(stripePriceForPlan(planForOrganizationKind("company")), {
    unitAmountMinor: 49900,
    taxBehavior: "inclusive",
  });
  assert.deepEqual(stripePriceForPlan(planForOrganizationKind("jdg")), {
    unitAmountMinor: 14900,
    taxBehavior: "inclusive",
  });
  assert.deepEqual(stripePriceForPlan(planForOrganizationKind("ngo")), {
    unitAmountMinor: 49900,
    taxBehavior: "inclusive",
  });
});

test("billing config: defaults marked, bypass only outside production", () => {
  const dev = billingConfig({ NODE_ENV: "development", BILLING_ENFORCEMENT: "off" });
  assert.equal(dev.enforcement, "off");
  assert.equal(dev.enforcementBypassed, true);
  assert.equal(dev.trialDays, 14);
  assert.equal(dev.graceDays, 7);
  const prod = billingConfig({ NODE_ENV: "production", BILLING_ENFORCEMENT: "off" });
  assert.equal(prod.enforcement, "on", "production cannot bypass billing");
  assert.equal(prod.enforcementBypassed, false);
  const custom = billingConfig({
    BILLING_TRIAL_DAYS: "0",
    BILLING_TRIAL_REQUIRES_PAYMENT_METHOD: "true",
    BILLING_GRACE_DAYS: "3",
    STRIPE_ENABLE_BLIK: "true",
  });
  assert.equal(custom.trialDays, 0);
  assert.equal(custom.trialRequiresPaymentMethod, true);
  assert.equal(custom.graceDays, 3);
  assert.equal(custom.blikEnabled, true);
  assert.equal(billingConfig({ BILLING_TRIAL_DAYS: "99999" }).trialDays, 14);
});

test("access states: trial, active, grace, read-only, bypass", () => {
  const config = billingConfig({});
  const created = new Date("2026-12-01T00:00:00Z");
  const at = (days: number) => new Date(created.getTime() + days * DAY);
  const evaluate = (
    subscription: SubscriptionSnapshot | null,
    now: Date,
    cfg = config,
  ) =>
    evaluateBillingAccess({
      config: cfg,
      organizationCreatedAt: created,
      subscription,
      now,
    });

  assert.equal(evaluate(null, at(1)).state, "trial");
  assert.equal(evaluate(null, at(1)).writable, true);
  assert.equal(evaluate(null, at(15)).state, "read-only");
  assert.equal(evaluate(null, at(15)).writable, false);

  const sub = (patch: Partial<SubscriptionSnapshot>): SubscriptionSnapshot => ({
    status: "active",
    currentPeriodEnd: at(40),
    trialEnd: null,
    cancelAtPeriodEnd: false,
    pastDueSince: null,
    ...patch,
  });
  assert.equal(evaluate(sub({}), at(20)).state, "active");
  assert.equal(
    evaluate(sub({ cancelAtPeriodEnd: true }), at(20)).writable,
    true,
    "cancel at period end keeps access until period end",
  );
  assert.equal(
    evaluate(sub({ status: "trialing", trialEnd: at(14) }), at(10)).state,
    "trial",
  );
  const pastDue = sub({ status: "past_due", pastDueSince: at(30) });
  assert.equal(evaluate(pastDue, at(33)).state, "grace");
  assert.equal(evaluate(pastDue, at(33)).writable, true);
  assert.equal(evaluate(pastDue, at(38)).state, "read-only");
  assert.equal(evaluate(sub({ status: "canceled" }), at(20)).writable, false);
  assert.equal(evaluate(sub({ status: "unpaid" }), at(20)).writable, false);
  assert.equal(evaluate(sub({ status: "incomplete" }), at(20)).writable, false);

  const bypass = billingConfig({ NODE_ENV: "test", BILLING_ENFORCEMENT: "off" });
  assert.equal(evaluate(null, at(365), bypass).state, "bypassed");
  assert.equal(evaluate(null, at(365), bypass).writable, true);
});

test("write permissions require billing; reads and billing itself do not", () => {
  assert.equal(permissionRequiresBilling("documents:write"), true);
  assert.equal(permissionRequiresBilling("ledger:post"), true);
  assert.equal(permissionRequiresBilling("agents:run"), true);
  assert.equal(permissionRequiresBilling("documents:read"), false);
  assert.equal(permissionRequiresBilling("reports:read"), false);
  assert.equal(permissionRequiresBilling("billing:manage"), false);
  assert.equal(can("owner", "billing:manage"), true);
  assert.equal(can("admin", "billing:manage"), true);
  assert.equal(can("accountant", "billing:read"), true);
  assert.equal(can("accountant", "billing:manage"), false);
  assert.equal(can("viewer", "billing:read"), false);
});

test("webhook signature: valid, tampered, stale, rolled secret", () => {
  const secret = "whsec_test_secret";
  const body = JSON.stringify({ id: "evt_1", type: "invoice.paid" });
  const now = 1_800_000_000;
  const header = signStripeWebhookForTest(body, secret, now);
  assert.equal(
    verifyStripeWebhookSignature({
      rawBody: body, signatureHeader: header, secret, nowSeconds: now,
    }).ok,
    true,
  );
  assert.equal(
    verifyStripeWebhookSignature({
      rawBody: `${body} `, signatureHeader: header, secret, nowSeconds: now,
    }).ok,
    false,
    "tampered body rejected",
  );
  assert.equal(
    verifyStripeWebhookSignature({
      rawBody: body, signatureHeader: header, secret, nowSeconds: now + 301,
    }).ok,
    false,
    "stale timestamp rejected (replay)",
  );
  assert.equal(
    verifyStripeWebhookSignature({
      rawBody: body, signatureHeader: header, secret: "whsec_other", nowSeconds: now,
    }).ok,
    false,
  );
  assert.equal(
    verifyStripeWebhookSignature({
      rawBody: body, signatureHeader: null, secret, nowSeconds: now,
    }).ok,
    false,
  );
  // Secret roll: two v1 values, second one matches.
  const rolled = `t=${now},v1=${"0".repeat(64)},${header.split(",")[1]}`;
  assert.equal(
    verifyStripeWebhookSignature({
      rawBody: body, signatureHeader: rolled, secret, nowSeconds: now,
    }).ok,
    true,
  );
});

test("stripe params form encoding and missing config honesty", () => {
  const encoded = encodeStripeParams({
    mode: "subscription",
    line_items: [{ price_data: { unit_amount: 15900, recurring: { interval: "month" } }, quantity: 1 }],
    automatic_tax: { enabled: true },
    skip: null,
  }).toString();
  const params = new URLSearchParams(encoded);
  assert.equal(params.get("line_items[0][price_data][unit_amount]"), "15900");
  assert.equal(params.get("line_items[0][price_data][recurring][interval]"), "month");
  assert.equal(params.get("automatic_tax[enabled]"), "true");
  assert.equal(params.has("skip"), false);
  assert.throws(() => requireStripeConfig({}), BillingNotConfiguredError);
});

test("stripe client against fake protocol: auth, idempotency, checkout", async () => {
  const fake = createFakeStripe({ secretKey: "sk_test_fake" });
  const baseUrl = await fake.listen(0);
  try {
    const stripe = createStripeClient({ secretKey: "sk_test_fake", baseUrl });
    const customer = await stripe.post<{ id: string }>(
      "/v1/customers",
      { email: "a@example.invalid", metadata: { saldo_organization_id: "org-1" } },
      "key-customer-1",
    );
    const replay = await stripe.post<{ id: string }>(
      "/v1/customers",
      { email: "a@example.invalid", metadata: { saldo_organization_id: "org-1" } },
      "key-customer-1",
    );
    assert.equal(replay.id, customer.id, "idempotency key replays response");
    assert.equal(fake.state.customers.size, 1);

    const session = await stripe.post<{ id: string; url: string; subscription: string }>(
      "/v1/checkout/sessions",
      {
        mode: "subscription",
        customer: customer.id,
        line_items: [{
          quantity: 1,
          price_data: {
            currency: "pln", unit_amount: 15900, tax_behavior: "exclusive",
            recurring: { interval: "month" },
            product_data: { name: "SALDO JDG" },
          },
        }],
      },
      "key-checkout-1",
    );
    assert.ok(session.url.startsWith("https://checkout.stripe.com/"));
    const subscription = fake.state.subscriptions.get(session.subscription);
    assert.equal(subscription.status, "active");
    const invoice = [...fake.state.invoices.values()][0];
    assert.equal(invoice.subtotal, 15900);
    assert.equal(invoice.tax, 3657);
    assert.equal(invoice.total, 19557);

    // Gross price list (tax_behavior=inclusive): VAT is contained in
    // the charged amount, never added on top — JDG 149,00 brutto =
    // 121,14 netto + 27,86 VAT.
    const grossSession = await stripe.post<{ id: string; subscription: string }>(
      "/v1/checkout/sessions",
      {
        mode: "subscription",
        customer: customer.id,
        line_items: [{
          quantity: 1,
          price_data: {
            currency: "pln", unit_amount: 14900, tax_behavior: "inclusive",
            recurring: { interval: "month" },
            product_data: { name: "SALDO JDG" },
          },
        }],
      },
      "key-checkout-inclusive",
    );
    const grossSubscription = fake.state.subscriptions.get(grossSession.subscription);
    assert.equal(
      grossSubscription.items.data[0].price.tax_behavior,
      "inclusive",
    );
    const grossInvoice = [...fake.state.invoices.values()]
      .find((entry) => entry.subscription === grossSession.subscription);
    assert.equal(grossInvoice.subtotal, 14900);
    assert.equal(grossInvoice.subtotal_excluding_tax, 12114);
    assert.equal(grossInvoice.tax, 2786);
    assert.equal(grossInvoice.total, 14900);

    const badClient = createStripeClient({ secretKey: "sk_test_wrong", baseUrl });
    await assert.rejects(
      badClient.post("/v1/customers", { email: "b@example.invalid" }, "key-bad"),
      /Stripe odrzucił/,
    );
  } finally {
    await fake.close();
  }
});

test("rate limits cover billing and webhook probing", () => {
  assert.ok(rateLimitRulesFor("/api/billing/webhook", "POST").length > 0);
  assert.ok(rateLimitRulesFor("/api/billing/checkout", "POST").length > 0);
  assert.equal(rateLimitRulesFor("/api/billing", "GET").length, 0);
});

test("BILL-02 refined: invoice-driven transitions follow state, not event date", async () => {
  const { subscriptionStatusAfterInvoiceEvent } = await import(
    "../src/domain/billing.ts"
  );
  const failed = "invoice.payment_failed" as const;
  const paid = "invoice.paid" as const;
  // Delayed payment_failed (created 8 days before a newer subscription
  // snapshot was applied): the failure is still an unresolved fact, so
  // it must land — this is the fake-Stripe e2e regression.
  assert.equal(
    subscriptionStatusAfterInvoiceEvent({
      currentStatus: "active", eventType: failed,
      invoiceEventApplied: true, invoiceStatus: "payment_failed",
    }),
    "past_due",
  );
  assert.equal(
    subscriptionStatusAfterInvoiceEvent({
      currentStatus: "trialing", eventType: failed,
      invoiceEventApplied: true, invoiceStatus: "open",
    }),
    "past_due",
  );
  // Duplicate failure while already past_due: stays past_due.
  assert.equal(
    subscriptionStatusAfterInvoiceEvent({
      currentStatus: "past_due", eventType: failed,
      invoiceEventApplied: true, invoiceStatus: "payment_failed",
    }),
    "past_due",
  );
  // Stale failure for an invoice that was later paid: invoice snapshot
  // guard rejected it, so nothing changes.
  assert.equal(
    subscriptionStatusAfterInvoiceEvent({
      currentStatus: "active", eventType: failed,
      invoiceEventApplied: false, invoiceStatus: "paid",
    }),
    null,
  );
  // Applied failure event but the invoice is in fact paid: no move.
  assert.equal(
    subscriptionStatusAfterInvoiceEvent({
      currentStatus: "active", eventType: failed,
      invoiceEventApplied: true, invoiceStatus: "paid",
    }),
    null,
  );
  // Terminal / not-yet-live statuses are never moved by invoice events.
  for (const status of ["canceled", "incomplete_expired", "unpaid", "incomplete", "paused"] as const) {
    assert.equal(
      subscriptionStatusAfterInvoiceEvent({
        currentStatus: status, eventType: failed,
        invoiceEventApplied: true, invoiceStatus: "payment_failed",
      }),
      null,
      `payment_failed must not move ${status}`,
    );
  }
  // Paid invoice restores past_due -> active.
  assert.equal(
    subscriptionStatusAfterInvoiceEvent({
      currentStatus: "past_due", eventType: paid,
      invoiceEventApplied: true, invoiceStatus: "paid",
      hasUnresolvedNewerFailure: false,
    }),
    "active",
  );
  // A delayed payment for an old invoice must not clear a newer failure.
  assert.equal(
    subscriptionStatusAfterInvoiceEvent({
      currentStatus: "past_due", eventType: paid,
      invoiceEventApplied: true, invoiceStatus: "paid",
      hasUnresolvedNewerFailure: true,
    }),
    null,
  );
  // Stale paid event (invoice stored as payment_failed): no restore.
  assert.equal(
    subscriptionStatusAfterInvoiceEvent({
      currentStatus: "past_due", eventType: paid,
      invoiceEventApplied: false, invoiceStatus: "payment_failed",
      hasUnresolvedNewerFailure: false,
    }),
    null,
  );
  // Paid never resurrects a canceled subscription.
  assert.equal(
    subscriptionStatusAfterInvoiceEvent({
      currentStatus: "canceled", eventType: paid,
      invoiceEventApplied: true, invoiceStatus: "paid",
      hasUnresolvedNewerFailure: false,
    }),
    null,
  );
  // No subscription row: nothing to transition.
  assert.equal(
    subscriptionStatusAfterInvoiceEvent({
      currentStatus: null, eventType: failed,
      invoiceEventApplied: true, invoiceStatus: "payment_failed",
    }),
    null,
  );
});

test("audit BILL-01: checkout idempotency key is deterministic per org/plan/day", async () => {
  const { checkoutIdempotencyKey } = await import("../src/domain/billing.ts");
  const a = checkoutIdempotencyKey("org-1", "jdg-pro", "2026-12-14-v3", new Date("2026-12-14T10:00:00Z"));
  const b = checkoutIdempotencyKey("org-1", "jdg-pro", "2026-12-14-v3", new Date("2026-12-14T22:00:00Z"));
  const nextDay = checkoutIdempotencyKey("org-1", "jdg-pro", "2026-12-14-v3", new Date("2026-12-15T10:00:00Z"));
  assert.equal(a, b);
  assert.notEqual(a, nextDay);
});

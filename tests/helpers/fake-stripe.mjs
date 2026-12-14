/**
 * Fake Stripe protocol server for tests — NOT a product mock. It speaks
 * the form-encoded v1 Billing API subset SALDO uses (customers, prices,
 * checkout sessions, billing portal sessions, subscription update),
 * enforces Bearer auth and Idempotency-Key replay like Stripe, and keeps
 * the created objects so e2e can craft signed webhooks about them.
 * Production still needs a real Stripe account; nothing here can take a
 * real payment.
 */
import { createServer } from "node:http";

function parseForm(body) {
  const params = new URLSearchParams(body);
  const out = {};
  for (const [key, value] of params.entries()) {
    const parts = key.replace(/\]/g, "").split("[");
    let cursor = out;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const part = parts[i];
      const nextIsIndex = /^\d+$/.test(parts[i + 1]);
      if (cursor[part] === undefined) cursor[part] = nextIsIndex ? [] : {};
      cursor = cursor[part];
    }
    cursor[parts[parts.length - 1]] = value;
  }
  return out;
}

export function createFakeStripe({ secretKey = "sk_test_fake", prices = {} } = {}) {
  const state = {
    customers: new Map(),
    checkoutSessions: new Map(),
    subscriptions: new Map(),
    invoices: new Map(),
    portalSessions: [],
    requests: [],
  };
  const idempotentResponses = new Map();
  let counter = 0;
  const nextId = (prefix) => `${prefix}_fake${(++counter).toString().padStart(6, "0")}`;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fake-stripe.local");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString("utf8");
    const send = (status, payload) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };

    // Test-only introspection (fake server only, never in the app).
    if (url.pathname === "/__test__/state" && req.method === "GET") {
      return send(200, {
        customers: [...state.customers.values()],
        checkoutSessions: [...state.checkoutSessions.values()],
        subscriptions: [...state.subscriptions.values()],
        invoices: [...state.invoices.values()],
        requests: state.requests,
      });
    }

    if (req.headers.authorization !== `Bearer ${secretKey}`) {
      return send(401, {
        error: { message: "Invalid API Key provided", code: "api_key_invalid" },
      });
    }
    const idempotencyKey = req.headers["idempotency-key"];
    const replayKey = idempotencyKey
      ? `${req.method} ${url.pathname} ${idempotencyKey}`
      : null;
    if (replayKey && idempotentResponses.has(replayKey)) {
      const saved = idempotentResponses.get(replayKey);
      return send(saved.status, saved.payload);
    }
    const respond = (status, payload) => {
      if (replayKey && req.method === "POST") {
        idempotentResponses.set(replayKey, { status, payload });
      }
      return send(status, payload);
    };

    const params = req.method === "POST" ? parseForm(rawBody) : {};
    state.requests.push({ method: req.method, path: url.pathname, params });

    if (req.method === "POST" && url.pathname === "/v1/customers") {
      const customer = {
        id: nextId("cus"),
        object: "customer",
        email: params.email ?? null,
        name: params.name ?? null,
        metadata: params.metadata ?? {},
      };
      state.customers.set(customer.id, customer);
      return respond(200, customer);
    }

    const priceMatch = /^\/v1\/prices\/(.+)$/.exec(url.pathname);
    if (req.method === "GET" && priceMatch) {
      const price = prices[decodeURIComponent(priceMatch[1])];
      if (!price) {
        return send(404, {
          error: { message: "No such price", code: "resource_missing" },
        });
      }
      return send(200, { id: decodeURIComponent(priceMatch[1]), object: "price", ...price });
    }

    if (req.method === "POST" && url.pathname === "/v1/checkout/sessions") {
      if (params.mode !== "subscription") {
        return respond(400, {
          error: { message: "mode must be subscription", code: "parameter_invalid" },
        });
      }
      const lineItem = params.line_items?.[0] ?? {};
      const unitAmount = lineItem.price_data
        ? Number(lineItem.price_data.unit_amount)
        : (prices[lineItem.price]?.unit_amount ?? null);
      // tax_behavior decides whether unit_amount already contains the
      // 23% VAT (inclusive, gross price list) or VAT is added on top
      // (exclusive), mirroring real Stripe invoice math.
      const taxBehavior = lineItem.price_data?.tax_behavior
        ?? prices[lineItem.price]?.tax_behavior
        ?? "exclusive";
      const now = Math.floor(Date.now() / 1000);
      const trialEnd = params.subscription_data?.trial_end
        ? Number(params.subscription_data.trial_end)
        : null;
      const subscription = {
        id: nextId("sub"),
        object: "subscription",
        customer: params.customer,
        status: trialEnd && trialEnd > now ? "trialing" : "active",
        cancel_at_period_end: false,
        trial_end: trialEnd,
        current_period_start: now,
        current_period_end: trialEnd && trialEnd > now ? trialEnd : now + 30 * 86400,
        metadata: params.subscription_data?.metadata ?? params.metadata ?? {},
        items: {
          data: [
            {
              id: nextId("si"),
              price: {
                id: lineItem.price ?? nextId("price"),
                unit_amount: unitAmount,
                tax_behavior: taxBehavior,
              },
              current_period_start: now,
              current_period_end: trialEnd && trialEnd > now ? trialEnd : now + 30 * 86400,
            },
          ],
        },
      };
      state.subscriptions.set(subscription.id, subscription);
      const inclusive = taxBehavior === "inclusive";
      const netAmount = unitAmount === null
        ? null
        : inclusive
          ? Math.round((unitAmount * 100) / 123)
          : unitAmount;
      const vat = unitAmount === null
        ? null
        : inclusive
          ? unitAmount - netAmount
          : Math.round(unitAmount * 0.23);
      const trialing = subscription.status === "trialing";
      const invoice = {
        id: nextId("in"),
        object: "invoice",
        customer: params.customer,
        subscription: subscription.id,
        number: `FAKE/${counter}`,
        status: trialing ? "paid" : "open",
        currency: "pln",
        // Stripe: subtotal is before exclusive tax but already contains
        // inclusive tax; subtotal_excluding_tax is always the net.
        subtotal: trialing ? 0 : unitAmount,
        subtotal_excluding_tax: trialing ? 0 : netAmount,
        tax: trialing ? 0 : vat,
        total: trialing || unitAmount === null
          ? 0
          : inclusive
            ? unitAmount
            : unitAmount + vat,
        amount_paid: 0,
        hosted_invoice_url: `https://invoice.stripe.com/fake/${counter}`,
        invoice_pdf: `https://invoice.stripe.com/fake/${counter}.pdf`,
        period_start: now,
        period_end: subscription.current_period_end,
        created: now,
      };
      state.invoices.set(invoice.id, invoice);
      const session = {
        id: nextId("cs"),
        object: "checkout.session",
        mode: "subscription",
        customer: params.customer,
        subscription: subscription.id,
        client_reference_id: params.client_reference_id ?? null,
        metadata: params.metadata ?? {},
        url: `https://checkout.stripe.com/fake/${counter}`,
        params,
      };
      state.checkoutSessions.set(session.id, session);
      return respond(200, session);
    }

    if (req.method === "POST" && url.pathname === "/v1/billing_portal/sessions") {
      if (!state.customers.has(params.customer)) {
        return respond(404, {
          error: { message: "No such customer", code: "resource_missing" },
        });
      }
      const session = {
        id: nextId("bps"),
        object: "billing_portal.session",
        customer: params.customer,
        url: `https://billing.stripe.com/fake/${counter}`,
      };
      state.portalSessions.push(session);
      return respond(200, session);
    }

    const subMatch = /^\/v1\/subscriptions\/(.+)$/.exec(url.pathname);
    if (req.method === "DELETE" && subMatch) {
      const subscription = state.subscriptions.get(decodeURIComponent(subMatch[1]));
      if (!subscription) {
        return respond(404, {
          error: { message: "No such subscription", code: "resource_missing" },
        });
      }
      subscription.status = "canceled";
      subscription.canceled_at = Math.floor(Date.now() / 1000);
      return respond(200, subscription);
    }
    if (req.method === "POST" && subMatch) {
      const subscription = state.subscriptions.get(decodeURIComponent(subMatch[1]));
      if (!subscription) {
        return respond(404, {
          error: { message: "No such subscription", code: "resource_missing" },
        });
      }
      if (params.cancel_at_period_end !== undefined) {
        subscription.cancel_at_period_end = params.cancel_at_period_end === "true";
      }
      return respond(200, subscription);
    }

    return send(404, {
      error: { message: `Unrecognized request URL ${url.pathname}`, code: "resource_missing" },
    });
  });

  return {
    server,
    state,
    listen(port = 0) {
      return new Promise((resolve) => {
        server.listen(port, "127.0.0.1", () => {
          resolve(`http://127.0.0.1:${server.address().port}`);
        });
      });
    },
    close() {
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

// Standalone mode for e2e: node tests/helpers/fake-stripe.mjs [port]
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const port = Number(process.argv[2] ?? 0);
  const fake = createFakeStripe({
    secretKey: process.env.FAKE_STRIPE_SECRET_KEY ?? "sk_test_fake",
  });
  const url = await fake.listen(port);
  console.log(`fake-stripe listening at ${url}`);
}

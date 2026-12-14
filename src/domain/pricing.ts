import { money, type Money } from "./money.ts";

/**
 * SALDO PRO pricing. Owner decision 2026-12-14 (MASTER AUDIT &
 * TRANSFORMATION) supersedes the previous company price:
 *  - SALDO PRO osoba prywatna: 149 zł BRUTTO / month
 *  - SALDO PRO spółka z o.o.: 499 zł BRUTTO / month
 * Plans not covered by that decision keep their previous basis until the
 * owner confirms otherwise (documented in docs/MASTER_AUDIT.md):
 *  - SALDO JDG PRO: 159 zł NETTO / month (decision pending)
 *  - SALDO NGO PRO: 499 zł NETTO / month (decision pending)
 *
 * Gross-priced plans are presented and charged gross: Stripe price_data
 * carries the gross amount with tax_behavior=inclusive, so Stripe Tax
 * splits net/VAT inside the gross. Net-priced plans keep
 * tax_behavior=exclusive. Net/VAT splits below use the Polish standard
 * 23% rate and are exact in grosze:
 *  149,00 brutto = 121,14 netto + 27,86 VAT
 *  499,00 brutto = 405,69 netto + 93,31 VAT
 * Historical subscriptions keep their price snapshot; a price change
 * never silently rewrites an active subscription (see
 * docs/BILLING.md "Migracja cen").
 */
export type PlanId = "personal-pro" | "jdg-pro" | "spolka-pro" | "ngo-pro";

/** Whether the plan's headline price is gross (VAT included) or net. */
export type PriceBasis = "gross" | "net";

export interface Plan {
  readonly id: PlanId;
  readonly name: string;
  readonly audience: string;
  readonly priceBasis: PriceBasis;
  /** Headline monthly price in the plan's basis. */
  readonly monthlyPrice: Money;
  /** Net monthly amount at the Polish standard 23% VAT rate. */
  readonly monthlyNet: Money;
  /** VAT monthly amount at 23% (gross − net, exact in grosze). */
  readonly monthlyVat: Money;
  /** Gross monthly amount at 23%. */
  readonly monthlyGross: Money;
  /** Price-list version; bumped on every owner pricing decision. */
  readonly priceVersion: string;
}

export const PRICE_LIST_VERSION = "2026-12-14";

function grossPlan(
  id: PlanId,
  name: string,
  audience: string,
  grossMinor: number,
  netMinor: number,
): Plan {
  return {
    id,
    name,
    audience,
    priceBasis: "gross",
    monthlyPrice: money(grossMinor),
    monthlyNet: money(netMinor),
    monthlyVat: money(grossMinor - netMinor),
    monthlyGross: money(grossMinor),
    priceVersion: PRICE_LIST_VERSION,
  };
}

function netPlan(
  id: PlanId,
  name: string,
  audience: string,
  netMinor: number,
): Plan {
  const vatMinor = Math.round((netMinor * 23) / 100);
  return {
    id,
    name,
    audience,
    priceBasis: "net",
    monthlyPrice: money(netMinor),
    monthlyNet: money(netMinor),
    monthlyVat: money(vatMinor),
    monthlyGross: money(netMinor + vatMinor),
    priceVersion: PRICE_LIST_VERSION,
  };
}

export const PLANS: readonly Plan[] = [
  grossPlan(
    "personal-pro",
    "SALDO PRO — osoba prywatna",
    "Osoba prywatna: podatki, ZUS, sprawy urzędowe i codzienne",
    149_00,
    121_14,
  ),
  netPlan(
    "jdg-pro",
    "SALDO JDG PRO",
    "Jednoosobowa działalność gospodarcza",
    159_00,
  ),
  grossPlan(
    "spolka-pro",
    "SALDO PRO — spółka z o.o.",
    "Spółka z o.o.: pełna księgowość, kadry, prawo i administracja",
    499_00,
    405_69,
  ),
  netPlan(
    "ngo-pro",
    "SALDO NGO PRO",
    "Fundacje i stowarzyszenia",
    499_00,
  ),
];

export function planById(id: PlanId): Plan {
  const plan = PLANS.find((p) => p.id === id);
  if (!plan) throw new Error(`Unknown plan: ${id}`);
  return plan;
}

/**
 * Stripe charging parameters for a plan: gross plans charge the gross
 * amount tax-inclusive, net plans charge net tax-exclusive. This is the
 * single place that decides unit_amount/tax_behavior, so Checkout,
 * configured Price verification and webhooks cannot diverge.
 */
export function stripePriceForPlan(plan: Plan): {
  unitAmountMinor: number;
  taxBehavior: "inclusive" | "exclusive";
} {
  return plan.priceBasis === "gross"
    ? { unitAmountMinor: plan.monthlyGross.minor, taxBehavior: "inclusive" }
    : { unitAmountMinor: plan.monthlyNet.minor, taxBehavior: "exclusive" };
}

import { money, type Money } from "./money.ts";
import type { OrganizationKind } from "./organizations.ts";

/**
 * SALDO pricing. Latest owner decision 2026-12-14 (MASTER BUILD
 * PROMPT 3.0, Część IV) supersedes every earlier price list. One
 * product, four full-PRO profiles, gross monthly prices:
 *  - SALDO PRIVATE (personal):    99 zł BRUTTO / month
 *  - SALDO JDG (jdg):            149 zł BRUTTO / month
 *  - SALDO COMPANY (company):    499 zł BRUTTO / month
 *  - SALDO FOUNDATION (ngo):     499 zł BRUTTO / month
 * No free or stripped plan. Earlier prices are historical only and
 * recorded as superseded decisions in docs/knowledge/DECISION_LOG.md;
 * they must not reappear in UI, API, Stripe config or current docs
 * (guarded by a scanner test).
 *
 * All plans are presented and charged gross: Stripe price_data carries
 * the gross amount with tax_behavior=inclusive, so Stripe Tax splits
 * net/VAT inside the gross. Net/VAT splits use the Polish standard
 * 23% rate and are exact in grosze:
 *   99,00 brutto =  80,49 netto + 18,51 VAT
 *  149,00 brutto = 121,14 netto + 27,86 VAT
 *  499,00 brutto = 405,69 netto + 93,31 VAT
 * Historical subscriptions keep their price snapshot; a price change
 * never silently rewrites an active subscription (see
 * docs/BILLING.md "Migracja cen"). Plan ids are preserved from the
 * previous price list so existing subscriptions keep their identity.
 */
export type PlanId = "personal-pro" | "jdg-pro" | "spolka-pro" | "ngo-pro";

/** Product profile (MASTER BUILD PROMPT 3.0): one product, four profiles. */
export type ProfileId = "PRIVATE" | "JDG" | "COMPANY" | "FOUNDATION";

/** Whether the plan's headline price is gross (VAT included) or net. */
export type PriceBasis = "gross" | "net";

export interface Plan {
  readonly id: PlanId;
  readonly profile: ProfileId;
  readonly organizationKind: OrganizationKind;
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

export const PRICE_LIST_VERSION = "2026-12-14-v3";

function grossPlan(
  id: PlanId,
  profile: ProfileId,
  organizationKind: OrganizationKind,
  name: string,
  audience: string,
  grossMinor: number,
  netMinor: number,
): Plan {
  return {
    id,
    profile,
    organizationKind,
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

export const PLANS: readonly Plan[] = [
  grossPlan(
    "personal-pro",
    "PRIVATE",
    "personal",
    "SALDO PRIVATE",
    "Osoba prywatna: podatki, ZUS, sprawy urzędowe i codzienne",
    99_00,
    80_49,
  ),
  grossPlan(
    "jdg-pro",
    "JDG",
    "jdg",
    "SALDO JDG",
    "Jednoosobowa działalność gospodarcza",
    149_00,
    121_14,
  ),
  grossPlan(
    "spolka-pro",
    "COMPANY",
    "company",
    "SALDO COMPANY",
    "Spółka z o.o.: pełna księgowość, kadry, prawo i administracja",
    499_00,
    405_69,
  ),
  grossPlan(
    "ngo-pro",
    "FOUNDATION",
    "ngo",
    "SALDO FOUNDATION",
    "Fundacje i stowarzyszenia: granty, darowizny, sprawozdawczość",
    499_00,
    405_69,
  ),
];

export function planById(id: PlanId): Plan {
  const plan = PLANS.find((p) => p.id === id);
  if (!plan) throw new Error(`Unknown plan: ${id}`);
  return plan;
}

export function planByProfile(profile: ProfileId): Plan {
  const plan = PLANS.find((p) => p.profile === profile);
  if (!plan) throw new Error(`Unknown profile: ${profile}`);
  return plan;
}

/**
 * Stripe charging parameters for a plan: all current plans charge the
 * gross amount tax-inclusive. This is the single place that decides
 * unit_amount/tax_behavior, so Checkout, configured Price verification
 * and webhooks cannot diverge.
 */
export function stripePriceForPlan(plan: Plan): {
  unitAmountMinor: number;
  taxBehavior: "inclusive" | "exclusive";
} {
  return plan.priceBasis === "gross"
    ? { unitAmountMinor: plan.monthlyGross.minor, taxBehavior: "inclusive" }
    : { unitAmountMinor: plan.monthlyNet.minor, taxBehavior: "exclusive" };
}

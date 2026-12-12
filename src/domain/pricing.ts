import { money, type Money } from "./money.ts";

/**
 * Fixed PRO pricing (net, per month). These values change only by an explicit
 * decision of the product owner — never as a side effect of a code change.
 */
export type PlanId = "jdg-pro" | "spolka-pro" | "ngo-pro";

export interface Plan {
  readonly id: PlanId;
  readonly name: string;
  readonly audience: string;
  readonly monthlyNet: Money;
}

export const PLANS: readonly Plan[] = [
  {
    id: "jdg-pro",
    name: "SALDO JDG PRO",
    audience: "Jednoosobowa działalność gospodarcza",
    monthlyNet: money(159_00),
  },
  {
    id: "spolka-pro",
    name: "SALDO SPÓŁKA PRO",
    audience: "Spółki i pełna księgowość",
    monthlyNet: money(699_00),
  },
  {
    id: "ngo-pro",
    name: "SALDO NGO PRO",
    audience: "Fundacje i stowarzyszenia",
    monthlyNet: money(499_00),
  },
];

export function planById(id: PlanId): Plan {
  const plan = PLANS.find((p) => p.id === id);
  if (!plan) throw new Error(`Unknown plan: ${id}`);
  return plan;
}

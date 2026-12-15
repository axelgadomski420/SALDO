/**
 * Performance budget (Premium Masterpiece) — enforced, not declared.
 *
 * perf-budget.json at the repo root caps the First Load JS of the
 * main routes (sum of the route's JS files from the Next build
 * manifest, in KiB). scripts/perf-budget.mjs measures a production
 * build against the same file and fails the harness on a breach;
 * this module holds the pure math both sides share conceptually and
 * the unit tests pin. Raising a cap is a deliberate, documented act —
 * never a silent edit to make a red build green.
 */

export interface PerfBudgetConfig {
  /** Route path (e.g. "/command") → max First Load JS in KiB. */
  routes: Record<string, number>;
}

export interface PerfBudgetResult {
  route: string;
  measuredKb: number;
  maxKb: number;
  ok: boolean;
}

/** Sum JS file sizes (bytes) into KiB, rounded to one decimal. */
export function routeLoadKb(fileSizesBytes: readonly number[]): number {
  const total = fileSizesBytes.reduce((sum, size) => sum + size, 0);
  return Math.round((total / 1024) * 10) / 10;
}

export function checkPerfBudget(
  measuredKbByRoute: Readonly<Record<string, number>>,
  config: PerfBudgetConfig,
): PerfBudgetResult[] {
  return Object.entries(config.routes).map(([route, maxKb]) => {
    const measuredKb = measuredKbByRoute[route] ?? 0;
    return { route, measuredKb, maxKb, ok: measuredKb <= maxKb };
  });
}

export function perfBudgetViolations(
  results: readonly PerfBudgetResult[],
): PerfBudgetResult[] {
  return results.filter((result) => !result.ok);
}

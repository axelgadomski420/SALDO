import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildDayBrief,
  pickLeadApproval,
  DAY_BRIEF_RULE_ORDER,
  type DayBriefInput,
} from "../src/domain/dayBrief.ts";
import {
  normalizeSearchQuery,
  escapeLikePattern,
  SEARCH_RESULTS_PER_CATEGORY,
} from "../src/domain/search.ts";
import {
  offlineKindRejection,
  validateOfflineMutation,
} from "../src/domain/pwa.ts";
import {
  checkPerfBudget,
  perfBudgetViolations,
  routeLoadKb,
  type PerfBudgetConfig,
} from "../src/domain/perfBudget.ts";

/* ------------------------- Dzień w SALDO ------------------------- */

const baseInput: DayBriefInput = {
  today: "2026-12-15",
  statutoryDeadlines: [],
  approvals: [],
  forecast: null,
  overdue: { count: 0, totalOpenMinor: 0 },
};

test("day brief: empty inputs produce an empty brief (no invented items)", () => {
  assert.deepEqual(buildDayBrief(baseInput), []);
});

test("day brief: rule order is statutory > approval > liquidity > overdue", () => {
  const items = buildDayBrief({
    today: "2026-12-15",
    statutoryDeadlines: [
      { id: "d1", title: "ZUS DRA", dueDate: "2026-12-20", caseNumber: "S-1" },
    ],
    approvals: [
      {
        id: "a1", source: "posting", title: "Dekretacja 12/2026",
        state: "awaiting", href: "/accounting", createdAt: "2026-12-14T10:00:00Z",
      },
    ],
    forecast: {
      startingKnown: true, firstNegativeDate: "2027-01-05",
      baseMinMinor: -120_00, freeCashMinor: 500_00,
    },
    overdue: { count: 3, totalOpenMinor: 45_000_00 },
  });
  assert.deepEqual(
    items.map((item) => item.kind),
    [...DAY_BRIEF_RULE_ORDER],
  );
  assert.deepEqual(items.map((item) => item.ruleRank), [1, 2, 3, 4]);
  assert.equal(items[3].amountMinor, 45_000_00);
});

test("day brief: nearest statutory deadline wins; non-statutory never appears", () => {
  const items = buildDayBrief({
    ...baseInput,
    statutoryDeadlines: [
      { id: "d2", title: "Późniejszy", dueDate: "2027-01-20", caseNumber: "S-2" },
      { id: "d1", title: "Bliższy", dueDate: "2026-12-16", caseNumber: "S-1" },
    ],
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].date, "2026-12-16");
  assert.match(items[0].detailPl, /jutro/);
});

test("day brief: lead approval prefers PCAFE, then the oldest", () => {
  const lead = pickLeadApproval([
    {
      id: "new-posting", source: "posting", title: "Dekretacja",
      state: "awaiting", href: "/accounting", createdAt: "2026-12-15T08:00:00Z",
    },
    {
      id: "pcafe-op", source: "pcafe", title: "Pakiet płatności",
      state: "awaiting", href: "/autonomy", createdAt: "2026-12-15T09:00:00Z",
    },
    {
      id: "old-posting", source: "posting", title: "Starsza dekretacja",
      state: "awaiting", href: "/accounting", createdAt: "2026-12-10T08:00:00Z",
    },
  ]);
  assert.equal(lead?.id, "pcafe-op");
  const leadNoPcafe = pickLeadApproval([
    {
      id: "new-posting", source: "posting", title: "Dekretacja",
      state: "awaiting", href: "/accounting", createdAt: "2026-12-15T08:00:00Z",
    },
    {
      id: "old-posting", source: "posting", title: "Starsza dekretacja",
      state: "awaiting", href: "/accounting", createdAt: "2026-12-10T08:00:00Z",
    },
  ]);
  assert.equal(leadNoPcafe?.id, "old-posting");
});

test("day brief: healthy or unknown forecast produces no liquidity item", () => {
  const healthy = buildDayBrief({
    ...baseInput,
    forecast: {
      startingKnown: true, firstNegativeDate: null,
      baseMinMinor: 100_00, freeCashMinor: 900_00,
    },
  });
  assert.equal(healthy.length, 0);
  const unknown = buildDayBrief({
    ...baseInput,
    forecast: {
      startingKnown: false, firstNegativeDate: "2027-01-01",
      baseMinMinor: -5_00, freeCashMinor: null,
    },
  });
  assert.equal(unknown.length, 0);
});

test("day brief: overdue item only with a real open balance", () => {
  assert.equal(
    buildDayBrief({ ...baseInput, overdue: { count: 2, totalOpenMinor: 0 } })
      .length,
    0,
  );
  const items = buildDayBrief({
    ...baseInput,
    overdue: { count: 2, totalOpenMinor: 123_45 },
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].amountMinor, 123_45);
});

/* --------------------------- Search ------------------------------ */

test("search: query normalization enforces the 2-char minimum", () => {
  assert.equal(normalizeSearchQuery("  a "), null);
  assert.equal(normalizeSearchQuery(""), null);
  assert.equal(normalizeSearchQuery(42), null);
  assert.equal(normalizeSearchQuery("  faktura   VAT "), "faktura VAT");
  assert.equal(normalizeSearchQuery("x".repeat(500))?.length, 100);
});

test("search: LIKE pattern escapes wildcards so % and _ stay literal", () => {
  assert.equal(escapeLikePattern("50%_\\"), "50\\%\\_\\\\");
  assert.ok(SEARCH_RESULTS_PER_CATEGORY > 0);
});

/* ------------------------- Offline queue -------------------------- */

const validMutation = {
  id: "abcd1234",
  kind: "note",
  text: "Notatka testowa",
  createdAt: "2026-12-15T10:00:00Z",
};

test("offline: task kind is accepted as a safe queue item", () => {
  const parsed = validateOfflineMutation({ ...validMutation, kind: "task" });
  assert.equal(parsed.kind, "task");
  assert.equal(offlineKindRejection("task"), null);
});

test("offline: financial kinds are rejected with the explicit ban message", () => {
  for (const kind of ["payment", "posting", "ksef-submit", "transfer"]) {
    const rejection = offlineKindRejection(kind);
    assert.ok(rejection && rejection.includes("nie działają offline"));
    assert.throws(
      () => validateOfflineMutation({ ...validMutation, kind }),
      /nie działają offline/,
    );
  }
});

test("offline: unknown kinds are rejected with the allowed list", () => {
  assert.throws(
    () => validateOfflineMutation({ ...validMutation, kind: "magic" }),
    /dozwolone/,
  );
});

/* ------------------------- Perf budget ---------------------------- */

test("perf budget: route load sums file bytes into KiB", () => {
  assert.equal(routeLoadKb([1024, 2048]), 3);
  assert.equal(routeLoadKb([]), 0);
});

test("perf budget: violations are exactly the routes over their cap", () => {
  const config: PerfBudgetConfig = {
    routes: { "/": 120, "/command": 130 },
  };
  const results = checkPerfBudget({ "/": 119.5, "/command": 131 }, config);
  assert.deepEqual(
    perfBudgetViolations(results).map((r) => r.route),
    ["/command"],
  );
});

test("perf budget: repo config covers the main routes with sane caps", () => {
  const config = JSON.parse(
    readFileSync(new URL("../perf-budget.json", import.meta.url), "utf8"),
  ) as PerfBudgetConfig;
  for (const route of ["/", "/command", "/invoices", "/documents", "/banking", "/financing"]) {
    const cap = config.routes[route];
    assert.ok(typeof cap === "number", `missing cap for ${route}`);
    assert.ok(cap >= 50 && cap <= 400, `cap for ${route} out of sane range`);
  }
});

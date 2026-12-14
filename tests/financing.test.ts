import assert from "node:assert/strict";
import { test } from "node:test";

import {
  FACTORING_TARIFFS,
  LOAN_TARIFFS,
  calculateFactoring,
  calculateFactoringOffer,
  calculateLoanOffer,
  dailyPpmOf,
  factoringSuggestion,
  percentBpsOf,
  tariffFreshness,
  type FactoringTariff,
} from "../src/domain/financing.ts";

const AS_OF = "2026-12-15";
const tariff = (id: string): FactoringTariff =>
  FACTORING_TARIFFS.find((t) => t.providerId === id) as FactoringTariff;

test("financing: BigInt percent math is exact to the grosz", () => {
  assert.equal(percentBpsOf(1_000_000, 200), 20_000); // 2% z 10 000 zł
  assert.equal(percentBpsOf(333, 210), 7); // 2,1% z 3,33 zł = 6,993 gr → 7
  assert.equal(percentBpsOf(1, 95), 0); // 0,95% z 1 gr → 0
  assert.equal(dailyPpmOf(1_000_000, 1200, 30), 36_000); // 0,12%/dzień × 30 z 10 000 zł
  assert.equal(dailyPpmOf(1_000_000, 370, 30), 11_100); // 0,037%/dzień × 30
});

test("financing: tariff freshness window — stale tariff is never computed", () => {
  assert.equal(tariffFreshness("2026-12-14", AS_OF), "verified");
  assert.equal(tariffFreshness("2026-01-01", AS_OF), "stale");
  assert.equal(tariffFreshness("bad-date", AS_OF), "stale");
  const stale: FactoringTariff = {
    ...tariff("mbank"),
    source: { ...tariff("mbank").source, verifiedAt: "2025-01-01" },
  };
  const offer = calculateFactoringOffer(stale, {
    grossMinor: 1_000_000,
    termDays: 30,
    asOf: AS_OF,
  });
  assert.equal(offer.status, "to_confirm");
  assert.equal(offer.costMinor, null);
});

test("financing: mBank flat 2% for 14–30 days, exact cost and payout", () => {
  const offer = calculateFactoringOffer(tariff("mbank"), {
    grossMinor: 1_000_000, // 10 000 zł
    termDays: 30,
    asOf: AS_OF,
  });
  assert.equal(offer.status, "computed");
  assert.equal(offer.costMinor, 20_000); // 200,00 zł
  assert.equal(offer.payoutMinor, 980_000);
});

test("financing: mBank rejects a term outside the published 14–30 day window", () => {
  const offer = calculateFactoringOffer(tariff("mbank"), {
    grossMinor: 1_000_000,
    termDays: 45,
    asOf: AS_OF,
  });
  assert.equal(offer.status, "rejected");
  assert.equal(offer.costMinor, null);
  assert.ok(offer.conditions.some((c) => c.severity === "blocker" && !c.met));
});

test("financing: ING first invoice is free, second costs 2.1%", () => {
  const first = calculateFactoringOffer(tariff("ing"), {
    grossMinor: 500_000,
    termDays: 30,
    firstInvoice: true,
    asOf: AS_OF,
  });
  assert.equal(first.status, "computed");
  assert.equal(first.costMinor, 0);
  const second = calculateFactoringOffer(tariff("ing"), {
    grossMinor: 500_000,
    termDays: 30,
    asOf: AS_OF,
  });
  assert.equal(second.costMinor, 10_500); // 105,00 zł
});

test("financing: invoice below the NFG minimum is rejected with a reason, not hidden", () => {
  const offer = calculateFactoringOffer(tariff("nfg"), {
    grossMinor: 10_000, // 100 zł < 200 zł minimum
    termDays: 30,
    asOf: AS_OF,
  });
  assert.equal(offer.status, "rejected");
  assert.ok(
    offer.conditions.some(
      (c) => c.severity === "blocker" && !c.met && c.label.includes("Minimalna kwota"),
    ),
  );
});

test("financing: NFG charges per started 30-day period at the minimum rate", () => {
  const offer = calculateFactoringOffer(tariff("nfg"), {
    grossMinor: 1_000_000,
    termDays: 45, // 2 okresy
    asOf: AS_OF,
  });
  assert.equal(offer.status, "estimate_minimum");
  assert.equal(offer.costMinor, 49_800); // 2 × 2,49% z 10 000 zł = 498,00 zł
  assert.equal(offer.advanceMinor, 1_000_000); // do 100%
  assert.equal(offer.payoutMinor, 950_200);
});

test("financing: SMEO cost includes daily commission, daily interest and the monthly limit fee", () => {
  const offer = calculateFactoringOffer(tariff("smeo"), {
    grossMinor: 1_000_000, // 10 000 zł
    termDays: 30,
    asOf: AS_OF,
  });
  assert.equal(offer.status, "computed");
  // prowizja 360,00 + odsetki 111,00 + opłata za limit 99,00 = 570,00 zł
  assert.equal(offer.costMinor, 57_000);
  const fee = offer.costBreakdown.find((c) => c.label.includes("utrzymanie limitu"));
  assert.equal(fee?.minor, 9_900);
  // 45 dni = 2 rozpoczęte miesiące opłaty za limit
  const longer = calculateFactoringOffer(tariff("smeo"), {
    grossMinor: 1_000_000,
    termDays: 45,
    asOf: AS_OF,
  });
  const fee45 = longer.costBreakdown.find((c) => c.label.includes("utrzymanie limitu"));
  assert.equal(fee45?.minor, 19_800);
});

test("financing: PragmaGO is an explicit minimum-rate estimate, never a firm price", () => {
  const offer = calculateFactoringOffer(tariff("pragmago"), {
    grossMinor: 2_000_000, // 20 000 zł
    termDays: 60,
    asOf: AS_OF,
  });
  assert.equal(offer.status, "estimate_minimum");
  assert.equal(offer.costMinor, 38_000); // 2 mies. × 0,95% z 20 000 zł
  assert.ok(offer.statusNote?.includes("indywidualnie"));
});

test("financing: ranking puts computed offers first by cost, rejected last", () => {
  const offers = calculateFactoring({
    grossMinor: 1_000_000,
    termDays: 30,
    asOf: AS_OF,
  });
  assert.equal(offers[0].providerId, "mbank"); // 200 zł — najtaniej policzone
  const statuses = offers.map((o) => o.status);
  assert.ok(
    statuses.lastIndexOf("computed") < statuses.indexOf("estimate_minimum"),
    "policzone oferty zawsze przed szacunkami",
  );
  const withRejection = calculateFactoring({
    grossMinor: 1_000_000,
    termDays: 45,
    asOf: AS_OF,
  });
  // mBank (14–30 dni) i ING (do 30 dni) odrzucają termin 45 dni — na końcu rankingu
  assert.equal(withRejection[withRejection.length - 1].status, "rejected");
  assert.equal(
    withRejection.find((o) => o.providerId === "mbank")?.status,
    "rejected",
  );
});

test("financing: PragmaCash schedule is deterministic and sums to the grosz", () => {
  const pragmacash = LOAN_TARIFFS.find((t) => t.providerId === "pragmacash");
  assert.ok(pragmacash);
  const offer = calculateLoanOffer(pragmacash, {
    amountMinor: 1_000_000, // 10 000 zł
    months: 6,
    asOf: AS_OF,
  });
  assert.equal(offer.status, "estimate_minimum");
  assert.equal(offer.totalCostMinor, 198_000); // 3,3% × 6 mies. z 10 000 zł = 1 980 zł
  assert.equal(offer.totalRepaymentMinor, 1_198_000);
  const principalSum = offer.schedule.reduce((a, i) => a + i.principalMinor, 0);
  const paymentSum = offer.schedule.reduce((a, i) => a + i.paymentMinor, 0);
  assert.equal(principalSum, 1_000_000);
  assert.equal(paymentSum, 1_198_000);
  assert.equal(offer.schedule[offer.schedule.length - 1].balanceAfterMinor, 0);
});

test("financing: SMEO loan has no invented price — individual status only", () => {
  const smeo = LOAN_TARIFFS.find((t) => t.providerId === "smeo-loan");
  assert.ok(smeo);
  const offer = calculateLoanOffer(smeo, {
    amountMinor: 500_000,
    months: 12,
    asOf: AS_OF,
  });
  assert.equal(offer.status, "individual");
  assert.equal(offer.totalCostMinor, null);
  assert.deepEqual(offer.schedule, []);
});

test("financing: loan above the published limit is rejected", () => {
  const pragmacash = LOAN_TARIFFS.find((t) => t.providerId === "pragmacash");
  assert.ok(pragmacash);
  const offer = calculateLoanOffer(pragmacash, {
    amountMinor: 30_000_000, // 300 000 zł > limit 250 000 zł
    months: 6,
    asOf: AS_OF,
  });
  assert.equal(offer.status, "rejected");
});

test("financing: suggestion rule fires only at 14+ days overdue with open balance", () => {
  assert.equal(
    factoringSuggestion({ overdueCount: 1, overdueOpenMinor: 100, maxOverdueDays: 13 }).suggested,
    false,
  );
  const hit = factoringSuggestion({
    overdueCount: 2,
    overdueOpenMinor: 500_000,
    maxOverdueDays: 14,
  });
  assert.equal(hit.suggested, true);
  assert.ok(hit.reason?.includes("przeterminowanych"));
  assert.equal(
    factoringSuggestion({ overdueCount: 0, overdueOpenMinor: 0, maxOverdueDays: 0 }).suggested,
    false,
  );
});

test("financing: every tariff carries a source, a verification date and an https redirect", () => {
  for (const t of [...FACTORING_TARIFFS, ...LOAN_TARIFFS]) {
    assert.ok(t.source.name.length > 10, t.providerId);
    assert.match(t.source.verifiedAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(t.redirectUrl.startsWith("https://"), t.providerId);
    assert.ok(t.source.url.startsWith("https://"), t.providerId);
  }
});

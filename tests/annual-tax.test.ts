import assert from "node:assert/strict";
import test from "node:test";
import {
  allocateLosses,
  annualDeadline,
  computeCit8,
  computePit,
  formVersion,
  renderAnnualXml,
  roundToZloty,
  type AnnualAdjustment,
} from "../src/domain/tax/annual.ts";

const adj = (
  kind: AnnualAdjustment["kind"],
  amountMinor: number,
  category = "other",
): AnnualAdjustment => ({
  kind,
  category,
  amountMinor,
  justification: "test",
  evidenceId: "EV-2025-TEST",
});

test("CIT-8: NKUP, dochód zwolniony, strata 50%, zaliczki i dopłata", () => {
  const result = computeCit8({
    year: 2025,
    bookRevenueMinor: 1_000_000_00,
    bookCostsMinor: 700_000_00,
    adjustments: [
      adj("nkup", 50_000_00, "representation"),
      adj("exempt-income", 20_000_00, "ngo-statutory"),
    ],
    losses: [
      {
        lossYear: 2023,
        source: "other",
        amountMinor: 100_000_00,
        deductedMinor: 0,
        oneOffUsed: false,
      },
    ],
    advancesPaidMinor: 40_000_00,
    smallTaxpayerDeclared: false,
    startingActivity: false,
    previousYearRevenueInclVatMinor: null,
  });
  // tax costs 650k, income 350k, exempt 20k -> 330k,
  // loss cap 50% of 100k = 50k -> base 280k, tax 19% = 53,200
  assert.equal(result.summary.costsMinor, 650_000_00);
  assert.equal(result.summary.incomeMinor, 350_000_00);
  assert.equal(result.summary.baseMinor, 280_000_00);
  assert.equal(result.summary.rateBps, 1900);
  assert.equal(result.summary.taxMinor, 53_200_00);
  assert.equal(result.summary.payableMinor, 13_200_00);
  assert.equal(result.summary.overpaymentMinor, 0);
  assert.equal(result.lossAllocations[0]?.deductedMinor, 50_000_00);
  const p107 = result.positions.find((p) => p.code === "P_107");
  assert.equal(p107?.amountMinor, 50_000_00);
  assert.equal(result.attachment.kind, "CIT-8/O");
});

test("CIT-8: stawka 9% tylko mały podatnik w limitach", () => {
  const base = {
    year: 2025,
    bookRevenueMinor: 500_000_00,
    bookCostsMinor: 300_000_00,
    adjustments: [],
    losses: [],
    advancesPaidMinor: 0,
    startingActivity: false,
  };
  const small = computeCit8({
    ...base,
    smallTaxpayerDeclared: true,
    previousYearRevenueInclVatMinor: 600_000_00,
  });
  assert.equal(small.summary.rateBps, 900);
  assert.equal(small.summary.taxMinor, 18_000_00);
  assert.equal(
    small.positions.find((p) => p.code === "P_140")?.amountMinor,
    200_000_00,
  );
  const overLimit = computeCit8({
    ...base,
    smallTaxpayerDeclared: true,
    previousYearRevenueInclVatMinor: 9_000_000_00,
  });
  assert.equal(overLimit.summary.rateBps, 1900);
  const undeclared = computeCit8({
    ...base,
    smallTaxpayerDeclared: false,
    previousYearRevenueInclVatMinor: 600_000_00,
  });
  assert.equal(undeclared.summary.rateBps, 1900);
});

test("straty: 5 lat, 50%, jednorazowo do 5 mln, wygasanie", () => {
  const losses = [
    {
      lossYear: 2020,
      source: "other" as const,
      amountMinor: 200_000_00,
      deductedMinor: 50_000_00,
      oneOffUsed: false,
    },
  ];
  const in2025 = allocateLosses(losses, {
    year: 2025,
    source: "other",
    incomeMinor: 1_000_000_00,
  });
  assert.equal(in2025.totalMinor, 100_000_00); // 50% of original
  assert.equal(in2025.expiring.length, 1);
  const in2026 = allocateLosses(losses, {
    year: 2026,
    source: "other",
    incomeMinor: 1_000_000_00,
  });
  assert.equal(in2026.totalMinor, 0); // expired
  const oneOff = allocateLosses(
    [{ ...losses[0], lossYear: 2024, deductedMinor: 0 }],
    { year: 2025, source: "other", incomeMinor: 10_000_000_00, oneOff: true },
  );
  assert.equal(oneOff.totalMinor, 200_000_00);
  const wrongSource = allocateLosses(losses, {
    year: 2025,
    source: "capital",
    incomeMinor: 1_000_000_00,
  });
  assert.equal(wrongSource.totalMinor, 0);
});

test("PIT-36L: liniowy 19%, ZUS, limit zdrowotnej, PIT/B", () => {
  const result = computePit({
    form: "pit-36l",
    year: 2025,
    revenueMinor: 300_000_00,
    costsMinor: 100_000_00,
    adjustments: [adj("zus-social", 20_000_00), adj("zus-health", 20_000_00)],
    losses: [],
    advancesPaidMinor: 30_000_00,
  });
  // income 200k - 20k social - 12,900 health cap = 167,100; 19% = 31,749
  assert.equal(result.summary.baseMinor, 167_100_00);
  assert.equal(result.summary.taxMinor, 31_749_00);
  assert.equal(result.summary.payableMinor, 1_749_00);
  assert.equal(result.positions.find((p) => p.code === "P_28")?.amountMinor, 300_000_00);
  assert.equal(result.attachment.kind, "PIT/B");
  assert.equal(
    result.attachment.positions.find((p) => p.code === "P_24")?.amountMinor,
    200_000_00,
  );
});

test("PIT-36: skala 12/32% z kwotą zmniejszającą", () => {
  const result = computePit({
    form: "pit-36",
    year: 2025,
    revenueMinor: 200_000_00,
    costsMinor: 50_000_00,
    adjustments: [],
    losses: [],
    advancesPaidMinor: 0,
  });
  // base 150k: 120k*12% + 30k*32% - 3,600 = 14,400+9,600-3,600=20,400
  assert.equal(result.summary.taxMinor, 20_400_00);
  assert.equal(result.positions.find((p) => p.code === "P_87")?.amountMinor, 200_000_00);
});

test("PIT-28: stawki per przychód, odliczenia proporcjonalne", () => {
  const result = computePit({
    form: "pit-28",
    year: 2025,
    revenueMinor: 300_000_00,
    costsMinor: 0,
    adjustments: [
      adj("revenue-rate", 200_000_00, "1200"),
      adj("revenue-rate", 100_000_00, "850"),
      adj("zus-social", 30_000_00),
      adj("zus-health", 20_000_00),
    ],
    losses: [],
    advancesPaidMinor: 25_000_00,
  });
  // deductions 30k + 10k = 40k; 12% row base 200k-26,666.66=173,333.34
  // -> rounded 173,333 *12% = 20,799.96; 8.5% row base 86,666.67
  // -> 86,667*8.5% = 7,366.695; total 28,166.655 -> 28,167
  assert.equal(result.summary.taxMinor, 28_167_00);
  assert.equal(result.summary.payableMinor, 3_167_00);
  assert.equal(result.positions.length, 6);
});

test("XML e-Deklaracji: nagłówek, pozycje P_*, załącznik, korekta", () => {
  const computation = computeCit8({
    year: 2025,
    bookRevenueMinor: 100_000_00,
    bookCostsMinor: 40_000_00,
    adjustments: [adj("exempt-income", 10_000_00)],
    losses: [],
    advancesPaidMinor: 5_000_00,
    smallTaxpayerDeclared: false,
    startingActivity: false,
    previousYearRevenueInclVatMinor: null,
  });
  const xml = renderAnnualXml(computation, {
    legalName: "Przykład Sp. z o.o.",
    nip: "526-000-00-00",
    taxOfficeCode: "1435",
    correction: true,
  });
  assert.match(xml, /kodSystemowy="CIT-8 \(34\)"/);
  assert.match(xml, /<CelZlozenia>2<\/CelZlozenia>/);
  assert.match(xml, /<NIP>5260000000<\/NIP>/);
  assert.match(xml, /<P_53>100000\.00<\/P_53>/);
  assert.match(xml, /<P_148>9500<\/P_148>/);
  assert.match(xml, /Zalacznik nazwa="CIT-8\/O"/);
  assert.match(xml, /nie walidowano XSD/);
});

test("wersje formularzy, terminy i zaokrąglenia", () => {
  assert.equal(formVersion("cit-8", 2025), "CIT-8 (34)");
  assert.equal(formVersion("cit-8", 2026), "CIT-8 (35)");
  assert.equal(formVersion("pit-36", 2025), "PIT-36 (32)");
  assert.equal(formVersion("pit-36l", 2025), "PIT-36L (21)");
  assert.equal(formVersion("pit-28", 2025), "PIT-28 (27)");
  assert.equal(annualDeadline("cit-8", 2025), "2026-03-31");
  assert.equal(annualDeadline("pit-36l", 2025), "2026-04-30");
  assert.equal(roundToZloty(100_49), 100_00);
  assert.equal(roundToZloty(100_50), 101_00);
});

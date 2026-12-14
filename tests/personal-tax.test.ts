import assert from "node:assert/strict";
import test from "node:test";
import {
  buildLetter,
  buildPersonalPitXml,
  calculatePersonalPit,
  childReliefMinor,
  parsePit11Text,
  scaleTaxMinor,
  PERSONAL_PIT_PARAMS,
} from "../src/domain/personal-tax.ts";

const zl = (value: number) => Math.round(value * 100);

test("skala PIT: kwota wolna i próg 120 tys.", () => {
  const p = PERSONAL_PIT_PARAMS[2025]!;
  assert.equal(scaleTaxMinor(zl(30_000), p), 0);
  assert.equal(scaleTaxMinor(zl(120_000), p), zl(10_800));
  assert.equal(scaleTaxMinor(zl(220_000), p), zl(10_800 + 32_000));
});

test("PIT-37 dwóch pracodawców z ulgą na dziecko: nadpłata", () => {
  const result = calculatePersonalPit({
    year: 2025,
    sources: [
      { kind: "employment", payerName: "A", revenueMinor: zl(60_000), costsMinor: zl(3_000), socialMinor: zl(8_226), healthMinor: zl(4_660), advancesMinor: zl(3_600) },
      { kind: "employment", payerName: "B", revenueMinor: zl(24_000), costsMinor: zl(1_500), socialMinor: zl(3_290), healthMinor: zl(1_864), advancesMinor: zl(1_440) },
    ],
    reliefs: [{ kind: "children", childrenMonths: [12] }],
  });
  assert.equal(result.ok, true);
  // KUP capped at 4 500 (multi-job), base = 84 000-4 500-11 516 = 67 984
  assert.equal(result.taxBaseMinor, zl(67_984));
  // tax before child = 12%*67 984 - 3 600 = 4 558,08 -> 4 558
  assert.equal(result.taxBeforeChildMinor, zl(4_558));
  // F-11C: one child and dochód 67 984 zł > 56 000 zł statutory limit
  // for a single filer (art. 27f ust. 1 i 2a) — the relief is
  // hard-blocked, not merely warned about. The pre-F-11C expectation
  // (relief 1 112,04 zł granted) contradicted the Act.
  assert.equal(result.childReliefBlocked, true);
  assert.equal(result.childReliefMinor, 0);
  assert.equal(result.taxMinor, zl(4_558));
  assert.ok(result.overpaymentMinor > 0);
});

test("F-11C: ulga na jedno dziecko w limicie dochodu przysługuje", () => {
  const result = calculatePersonalPit({
    year: 2025,
    sources: [
      { kind: "employment", payerName: "A", revenueMinor: zl(50_000), costsMinor: zl(3_000), socialMinor: zl(6_855), healthMinor: zl(3_883), advancesMinor: zl(2_400) },
    ],
    reliefs: [{ kind: "children", childrenMonths: [12] }],
  });
  // dochód = 50 000 - 3 000 (KUP cap 3 000) - 6 855 = 40 145 <= 56 000
  assert.equal(result.childReliefBlocked, false);
  assert.equal(result.childReliefMinor, 111_204);
});

test("małżonkowie: optymalizacja wspólnego rozliczenia", () => {
  const result = calculatePersonalPit({
    year: 2025,
    filingMode: "joint",
    sources: [{ kind: "employment", revenueMinor: zl(240_000), costsMinor: zl(3_000), advancesMinor: 0 }],
    spouse: { sources: [{ kind: "employment", revenueMinor: zl(20_000), costsMinor: zl(3_000), advancesMinor: 0 }] },
  });
  assert.ok(result.comparison);
  assert.ok(result.comparison!.jointTaxMinor < result.comparison!.separateTaxMinor);
  assert.equal(result.comparison!.recommended, "joint");
  assert.equal(result.taxBeforeChildMinor, result.comparison!.jointTaxMinor);
});

test("samotny rodzic: podwójny podatek od połowy podstawy", () => {
  const result = calculatePersonalPit({
    year: 2026,
    filingMode: "single_parent",
    sources: [{ kind: "employment", revenueMinor: zl(200_000), costsMinor: zl(3_000) }],
    reliefs: [{ kind: "children", childrenMonths: [12, 12] }],
  });
  const p = PERSONAL_PIT_PARAMS[2026]!;
  assert.equal(result.taxBeforeChildMinor, scaleTaxMinor(zl(98_500), p) * 2);
  assert.equal(childReliefMinor([12, 12, 12, 12], p), 111_204 * 2 + 200_004 + 270_000);
});

test("ulgi: darowizny 6%, internet 2 lata, IKZE limit", () => {
  const result = calculatePersonalPit({
    year: 2025,
    sources: [{ kind: "employment", revenueMinor: zl(100_000), costsMinor: zl(3_000) }],
    reliefs: [
      { kind: "donations", amountMinor: zl(20_000) },
      { kind: "internet", amountMinor: zl(1_200), internetYearsUsed: 2 },
      { kind: "ikze", amountMinor: zl(20_000) },
    ],
  });
  assert.equal(result.deductionDetail.donations, zl(5_820));
  assert.equal(result.deductionDetail.internet, 0);
  assert.equal(result.deductionDetail.ikze, 1_040_760);
  assert.ok(result.warnings.length >= 2);
});

test("PIT-38: strata z lat ubiegłych limit 50%", () => {
  const result = calculatePersonalPit({
    year: 2025,
    sources: [{ kind: "capital", revenueMinor: zl(50_000), costsMinor: zl(10_000), capitalLossCarryMinor: zl(30_000) }],
  });
  // income 40k, deductible max(15k, min(30k,5mln))=30k one-off -> base 10k
  assert.equal(result.capitalTaxMinor, zl(1_900));
});

test("PIT-39: ulga mieszkaniowa proporcjonalna i zwolnienie po 5 latach", () => {
  const partial = calculatePersonalPit({
    year: 2025,
    sources: [{
      kind: "real_estate", revenueMinor: zl(500_000), costsMinor: zl(300_000),
      acquisitionDate: "2022-05-01", saleDate: "2025-06-01",
      housingSpendMinor: zl(250_000),
    }],
  });
  // income 200k, half exempt -> tax 19% of 100k
  assert.equal(partial.realEstateTaxMinor, zl(19_000));
  const exempt = calculatePersonalPit({
    year: 2025,
    sources: [{
      kind: "real_estate", revenueMinor: zl(500_000), costsMinor: zl(300_000),
      acquisitionDate: "2018-05-01", saleDate: "2025-06-01",
    }],
  });
  assert.equal(exempt.realEstateTaxMinor, 0);
});

test("rok bez parametrów: jawny brak, bez ekstrapolacji", () => {
  const result = calculatePersonalPit({
    year: 2028,
    sources: [{ kind: "employment", revenueMinor: zl(50_000) }],
  });
  assert.equal(result.ok, false);
  assert.equal(result.missingRulesYear, 2028);
});

test("PIT-11 parser, pismo i XML", () => {
  const parsed = parsePit11Text(
    "Płatnik: Firma Testowa Sp. z o.o.\nPrzychód 60 000,00 Koszty uzyskania 3 000,00 " +
    "Składki na ubezpieczenia społeczne 8 226,00 Składka na ubezpieczenie zdrowotne 4 660,00 Zaliczka pobrana 3 600,00",
  );
  assert.equal(parsed.revenueMinor, zl(60_000));
  assert.equal(parsed.advancesMinor, zl(3_600));
  assert.equal(parsed.confidence, "high");
  const letter = buildLetter({
    kind: "active_regret", taxpayerName: "Jan Kowalski",
    taxOffice: "Urząd Skarbowy w Warszawie", year: 2025,
    amountMinor: zl(1_000), justification: "Błąd w zeznaniu, korekta złożona.",
  });
  assert.match(letter.body, /art\. 16/);
  const result = calculatePersonalPit({
    year: 2025,
    sources: [{ kind: "employment", revenueMinor: zl(60_000), costsMinor: zl(3_000), advancesMinor: zl(5_000) }],
  });
  const xml = buildPersonalPitXml({
    form: "PIT-37", year: 2025, taxpayerName: "Jan Kowalski",
    taxOfficeCode: null, correction: true, result,
  });
  assert.match(xml, /<CelZlozenia>2<\/CelZlozenia>/);
  assert.match(xml, /Nadplata/);
});

test("audit F-11A: samotny rodzic ze współmałżonkiem nadal podwójna połowa podstawy", () => {
  const result = calculatePersonalPit({
    year: 2026,
    filingMode: "single_parent",
    sources: [{ kind: "employment", revenueMinor: zl(200_000), costsMinor: zl(3_000) }],
    spouse: { sources: [{ kind: "employment", revenueMinor: zl(50_000), costsMinor: zl(3_000) }] },
    reliefs: [{ kind: "children", childrenMonths: [12, 12] }],
  });
  const p = PERSONAL_PIT_PARAMS[2026]!;
  assert.equal(result.taxBeforeChildMinor, scaleTaxMinor(zl(98_500), p) * 2);
  assert.equal(result.comparison, undefined);
  assert.ok(result.warnings.some((w) => w.includes("samotnego rodzica")));
});

test("audit F-11B: ryczałt najmu 8,5% do 100 tys. i 12,5% od nadwyżki", () => {
  const result = calculatePersonalPit({
    year: 2026,
    sources: [
      { kind: "rental_ryczalt", revenueMinor: zl(80_000) },
      { kind: "rental_ryczalt", revenueMinor: zl(60_000) },
    ],
  });
  // 100 000*8,5% + 40 000*12,5% = 8 500 + 5 000
  assert.equal(result.ryczaltTaxMinor, zl(13_500));
  const below = calculatePersonalPit({
    year: 2026,
    sources: [{ kind: "rental_ryczalt", revenueMinor: zl(60_000) }],
  });
  assert.equal(below.ryczaltTaxMinor, zl(5_100));
});

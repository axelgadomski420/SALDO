import assert from "node:assert/strict";
import { test } from "node:test";

import { runAgentRules, type AgentExtras } from "../src/domain/agents.ts";
import { forecastCashflow } from "../src/domain/forecast.ts";
import { can } from "../src/domain/organizations.ts";
import {
  adjustDueDate,
  easterSunday,
  generateObligations,
  parsePeriod,
  polishHolidays,
} from "../src/domain/tax/calendar.ts";
import {
  calculateCit,
  calculatePit,
  calculateVat,
  calculateZus,
  effectiveZusVariant,
  parseFaPurchaseInvoice,
  roundToFullZloty,
  zusReliefTimeline,
  type IncomeData,
} from "../src/domain/tax/calculations.ts";
import {
  defaultTaxSettings,
  healthMinimumMinor,
  taxYearRules,
  type TaxSettings,
} from "../src/domain/tax/rules.ts";
import { buildTwin, type TwinInput } from "../src/domain/twin.ts";

function settings(partial: Partial<TaxSettings> = {}): TaxSettings {
  return {
    ...defaultTaxSettings("jdg", "kpir"),
    configured: true,
    ...partial,
  };
}

function income(partial: Partial<IncomeData> = {}): IncomeData {
  return {
    revenueYtdMinor: 0,
    revenuePeriodMinor: 0,
    documentedCostsYtdMinor: 0,
    bankCostsYtdMinor: 0,
    unextractedDocuments: 0,
    unmatchedInflowsMinor: 0,
    salesCount: 0,
    purchaseCount: 0,
    ...partial,
  };
}

test("rules are versioned per year with legal sources; unknown years are null", () => {
  const r2025 = taxYearRules(2025);
  const r2026 = taxYearRules(2026);
  assert.ok(r2025 && r2026);
  assert.equal(r2025.pit.scaleThresholdMinor, 120_000_00);
  assert.equal(r2026.pit.taxFreeAmountMinor, 30_000_00);
  assert.equal(r2025.zus.fullSocialBaseMinor, 5_203_80);
  assert.equal(r2026.zus.fullSocialBaseMinor, 5_652_00);
  assert.equal(r2026.zus.preferentialSocialBaseMinor, 1_441_80);
  assert.equal(r2026.cit.smallTaxpayerPreviousYearLimitMinor, 8_517_000_00);
  for (const rule of [...r2025.rules, ...r2026.rules]) {
    assert.ok(rule.id && rule.version && rule.legalBasis && rule.sourceUrl.startsWith("https://"));
    assert.equal(rule.verifiedAt, "2026-12-12");
  }
  assert.equal(taxYearRules(2028), null);
  assert.equal(taxYearRules(2024), null);
});

test("2027 rules registered from announced sources; unannounced parameters stay explicit nulls", () => {
  const r2027 = taxYearRules(2027);
  assert.ok(r2027);
  // ZUS bases: M.P. 2026 poz. 1098 (10 033 zł) and Dz.U. 2026 poz. 1213 (4 950 zł).
  assert.equal(r2027.zus.minimumWageMinor, 4_950_00);
  assert.equal(r2027.zus.fullSocialBaseMinor, 6_019_80);
  assert.equal(r2027.zus.preferentialSocialBaseMinor, 1_485_00);
  // PIT/CIT/ryczałt rates unchanged after the presidential veto of 27.11.2026.
  assert.equal(r2027.pit.scaleThresholdMinor, 120_000_00);
  assert.equal(r2027.pit.scaleLowerRateBps, 1200);
  assert.equal(r2027.pit.scaleUpperRateBps, 3200);
  assert.equal(r2027.pit.taxFreeAmountMinor, 30_000_00);
  assert.equal(r2027.pit.flatRateBps, 1900);
  assert.equal(r2027.cit.standardRateBps, 1900);
  assert.equal(r2027.cit.reducedRateBps, 900);
  assert.deepEqual(r2027.ryczalt.ratesBps, r2026RatesBps());
  // EUR limits at the NBP rate of 1.10.2026 (4,3770 zł, table 191/A/NBP/2026).
  assert.equal(r2027.cit.smallTaxpayerPreviousYearLimitMinor, 8_754_000_00);
  assert.equal(r2027.ryczalt.previousYearRevenueLimitMinor, 8_754_000_00);
  // Not yet announced at verification (2026-12-22): explicit nulls.
  assert.equal(r2027.cit.reducedRateRevenueLimitMinor, null);
  assert.equal(r2027.zus.health.ryczaltTierAmountsMinor, null);
  for (const rule of r2027.rules) {
    assert.ok(rule.id && rule.version && rule.legalBasis && rule.sourceUrl.startsWith("https://"));
    assert.equal(rule.verifiedAt, "2026-12-22");
    assert.equal(rule.version, "2026.12.22");
  }
  const scaleRule = r2027.rules.find((r) => r.id === "pl.pit.scale.2027");
  assert.ok(scaleRule?.scope.includes("zawetowana"));
  const socialRule = r2027.rules.find((r) => r.id === "pl.zus.social.2027");
  assert.ok(socialRule?.legalBasis.includes("M.P. 2026 poz. 1098"));
  assert.ok(socialRule?.legalBasis.includes("Dz.U. 2026 poz. 1213"));
});

function r2026RatesBps(): readonly number[] {
  return taxYearRules(2026)?.ryczalt.ratesBps ?? [];
}

test("health minimum follows the Feb–Jan contribution year", () => {
  assert.equal(healthMinimumMinor("2025-01"), 286_34);
  assert.equal(healthMinimumMinor("2025-02"), 314_96);
  assert.equal(healthMinimumMinor("2026-01"), 314_96);
  assert.equal(healthMinimumMinor("2026-02"), 432_54);
  assert.equal(healthMinimumMinor("2027-01"), 432_54);
  assert.equal(healthMinimumMinor("2027-02"), 445_50); // ogłoszone: 9% x 4 950 zł (Dz.U. 2026 poz. 1213)
});

test("rounding to full złoty: below 50 gr down, 50 gr and above up", () => {
  assert.equal(roundToFullZloty(100_49), 100_00);
  assert.equal(roundToFullZloty(100_50), 101_00);
  assert.equal(roundToFullZloty(0), 0);
  assert.equal(roundToFullZloty(-100_50), -101_00);
});

test("Easter computus and Polish holidays incl. Wigilia from 2025", () => {
  assert.equal(easterSunday(2025), "2025-04-20");
  assert.equal(easterSunday(2026), "2026-04-05");
  const h2026 = polishHolidays(2026);
  assert.equal(h2026.get("2026-04-06"), "Poniedziałek Wielkanocny");
  assert.equal(h2026.get("2026-06-04"), "Boże Ciało"); // Easter + 60 days
  assert.equal(h2026.get("2026-12-24"), "Wigilia Bożego Narodzenia");
  assert.equal(polishHolidays(2024).has("2024-12-24"), false);
});

test("due dates shift over weekends and holidays", () => {
  // 25 Dec 2026 (Fri) + 26 Dec (Sat) + 27 Dec (Sun) → Mon 28 Dec.
  assert.equal(adjustDueDate("2026-12-25"), "2026-12-28");
  // 25 Apr 2026 is a Saturday → Mon 27 Apr.
  assert.equal(adjustDueDate("2026-04-25"), "2026-04-27");
  // Boże Ciało 2026-06-04 (Thu) → Fri 5 Jun.
  assert.equal(adjustDueDate("2026-06-04"), "2026-06-05");
  // Ordinary working day stays.
  assert.equal(adjustDueDate("2026-12-21"), "2026-12-21");
});

test("calendar: monthly VAT/PIT/ZUS, annual PIT and health settlement", () => {
  const drafts = generateObligations({
    organizationKind: "jdg",
    settings: settings(),
    asOf: "2026-12-12",
    months: 12,
  });
  const find = (kind: string, period: string) =>
    drafts.find((d) => d.kind === kind && d.period === period);
  // VAT Nov 2026 due 25 Dec → shifted to 28 Dec (holidays + Sunday).
  assert.equal(find("vat-jpk", "2026-11")?.dueDate, "2026-12-28");
  assert.equal(find("vat-jpk", "2026-12")?.dueDate, "2027-01-25");
  // PIT advance Nov due 20 Dec 2026 (Sunday) → 21 Dec.
  assert.equal(find("pit-advance", "2026-11")?.dueDate, "2026-12-21");
  // ZUS Nov due 20 Dec → 21 Dec; Dec due 20 Jan 2027.
  assert.equal(find("zus", "2026-11")?.dueDate, "2026-12-21");
  assert.equal(find("zus", "2026-12")?.dueDate, "2027-01-20");
  // Annual PIT-36 for 2026 due 30 Apr 2027; health settlement 20 May 2027.
  assert.equal(find("pit-annual", "2026")?.dueDate, "2027-04-30");
  assert.equal(find("zus-health-annual", "2026")?.dueDate, "2027-05-20");
  // Idempotent: same input, same drafts; unique (kind, period).
  const again = generateObligations({
    organizationKind: "jdg",
    settings: settings(),
    asOf: "2026-12-12",
    months: 12,
  });
  assert.deepEqual(drafts, again);
  assert.equal(
    new Set(drafts.map((d) => `${d.kind}:${d.period}`)).size,
    drafts.length,
  );
});

test("calendar: quarterly VAT evidence monthly + declaration quarterly; company CIT/ZUS employer", () => {
  const quarterly = generateObligations({
    organizationKind: "jdg",
    settings: settings({ vatPeriod: "quarterly", incomeTaxPeriod: "quarterly" }),
    asOf: "2026-12-12",
  });
  assert.ok(quarterly.some((d) => d.kind === "vat-jpk-evidence" && d.period === "2026-11"));
  const declaration = quarterly.find(
    (d) => d.kind === "vat-jpk" && d.period === "2026-Q4",
  );
  assert.equal(declaration?.dueDate, "2027-01-25");
  assert.ok(quarterly.some((d) => d.kind === "pit-advance" && d.period === "2026-Q4"));

  const company = generateObligations({
    organizationKind: "company",
    settings: {
      ...defaultTaxSettings("company", "full-accounting"),
      configured: true,
      zusEmployer: true,
    },
    asOf: "2026-12-12",
  });
  assert.ok(company.some((d) => d.kind === "cit-advance" && d.period === "2026-11"));
  assert.equal(
    company.find((d) => d.kind === "cit-annual" && d.period === "2026")?.dueDate,
    "2027-03-31",
  );
  // Legal persons pay ZUS by the 15th: Nov 2026 → 15 Dec 2026.
  assert.equal(
    company.find((d) => d.kind === "zus" && d.period === "2026-11")?.dueDate,
    "2026-12-15",
  );
  // Without employees there is no employer ZUS obligation.
  const noEmployees = generateObligations({
    organizationKind: "ngo",
    settings: { ...defaultTaxSettings("ngo", "full-accounting"), configured: true },
    asOf: "2026-12-12",
  });
  assert.ok(!noEmployees.some((d) => d.kind === "zus"));
});

test("period parsing", () => {
  assert.equal(parsePeriod("2026-02")?.endDate, "2026-02-28");
  assert.equal(parsePeriod("2026-Q4")?.startDate, "2026-10-01");
  assert.equal(parsePeriod("2026-Q4")?.monthsElapsed, 12);
  assert.equal(parsePeriod("2026-13"), null);
  assert.equal(parsePeriod("2026-Q5"), null);
});

const FA_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/">
  <Naglowek><KodFormularza>FA</KodFormularza></Naglowek>
  <Podmiot1><DaneIdentyfikacyjne><NIP>5261040828</NIP><Nazwa>Dostawca Testowy Sp. z o.o.</Nazwa></DaneIdentyfikacyjne></Podmiot1>
  <Podmiot2><DaneIdentyfikacyjne><NIP>1234567883</NIP><Nazwa>Nabywca Testowy</Nazwa></DaneIdentyfikacyjne></Podmiot2>
  <Fa>
    <KodWaluty>PLN</KodWaluty>
    <P_1>2026-12-02</P_1>
    <P_2>FV/2026/77</P_2>
    <P_6>2026-12-01</P_6>
    <P_13_1>1000.00</P_13_1><P_14_1>230.00</P_14_1>
    <P_13_2>100.00</P_13_2><P_14_2>8.00</P_14_2>
    <P_13_7>50.00</P_13_7>
    <P_15>1388.00</P_15>
  </Fa>
</Faktura>`;

test("FA XML parser extracts seller, buyer, dates and reconciled amounts", () => {
  const parsed = parseFaPurchaseInvoice(FA_XML);
  assert.ok(parsed.ok);
  assert.equal(parsed.value.sellerName, "Dostawca Testowy Sp. z o.o.");
  assert.equal(parsed.value.sellerNip, "5261040828");
  assert.equal(parsed.value.buyerNip, "1234567883");
  assert.equal(parsed.value.invoiceNumber, "FV/2026/77");
  assert.equal(parsed.value.issueDate, "2026-12-02");
  assert.equal(parsed.value.saleDate, "2026-12-01");
  assert.equal(parsed.value.netMinor, 115_000);
  assert.equal(parsed.value.vatMinor, 23_800);
  assert.equal(parsed.value.grossMinor, 138_800);
  assert.equal(parsed.value.vatBreakdown.P_14_1, 23_000);

  // Namespace-prefixed variant and entity decoding.
  const prefixed = parseFaPurchaseInvoice(
    FA_XML.replace(/<(\/?)([A-Za-z])/g, "<$1tns:$2").replace(
      "Dostawca Testowy Sp. z o.o.",
      "Dostawca &amp; Syn",
    ),
  );
  assert.ok(prefixed.ok);
  assert.equal(prefixed.value.sellerName, "Dostawca & Syn");

  // Unreconciled amounts fail honestly instead of guessing.
  const broken = parseFaPurchaseInvoice(FA_XML.replace("1388.00", "9999.00"));
  assert.equal(broken.ok, false);
  assert.equal(parseFaPurchaseInvoice("<html></html>").ok, false);
});

test("VAT calculation: output − input, excess, incomplete data flagged", () => {
  const calc = calculateVat({
    period: "2026-12",
    sales: [
      { invoiceId: "s1", number: "FV/1", netMinor: 250_00, vatMinor: 50_00, status: "accepted" },
    ],
    purchases: [
      {
        documentId: "d1", evidenceId: "EV-2026-AAAA", invoiceNumber: "FV/2026/77",
        sellerName: "Dostawca", netMinor: 115_000, vatMinor: 23_800, grossMinor: 138_800,
      },
    ],
    unextractedDocuments: [],
    settingsConfigured: true,
  });
  // 50,00 − 238,00 = −188,00 → excess to refund/carry, nothing to pay.
  assert.equal(calc.amountMinor, 0);
  assert.equal(calc.excessMinor, 188_00);
  assert.equal(calc.completeness.complete, true);
  assert.ok(calc.evidence.some((e) => e.evidenceId === "EV-2026-AAAA"));
  assert.ok(calc.rules.length >= 2);
  assert.equal(calc.estimate, true);

  const payable = calculateVat({
    period: "2026-12",
    sales: [
      { invoiceId: "s1", number: "FV/1", netMinor: 1000_00, vatMinor: 230_49, status: "sent" },
    ],
    purchases: [],
    unextractedDocuments: [{ id: "d9", evidenceId: "EV-2026-BBBB" }],
    settingsConfigured: true,
  });
  assert.equal(payable.amountMinor, 230_00); // rounded to full złoty
  assert.equal(payable.completeness.complete, false);
  assert.ok(payable.completeness.warnings.some((w) => w.includes("bez ekstrakcji") || w.includes("nie ma ekstrakcji")));
});

test("PIT scale: tax-free amount, proportional reduction, 32% above threshold", () => {
  // December, income 30 000 zł → 12% = 3 600 − 3 600 = 0.
  const free = calculatePit({
    period: "2026-12",
    settings: settings(),
    data: income({ revenueYtdMinor: 30_000_00 }),
    priorAdvancesMinor: 0,
    evidence: [],
  });
  assert.equal(free.amountMinor, 0);

  // January, income 10 000 zł → 1 200 − 300 (1/12 of 3 600) = 900 zł.
  const january = calculatePit({
    period: "2026-01",
    settings: settings(),
    data: income({ revenueYtdMinor: 10_000_00 }),
    priorAdvancesMinor: 0,
    evidence: [],
  });
  assert.equal(january.amountMinor, 900_00);

  // December, income 200 000 zł → 14 400 + 32%×80 000 − 3 600 = 36 400 zł.
  const above = calculatePit({
    period: "2026-12",
    settings: settings(),
    data: income({ revenueYtdMinor: 250_000_00, documentedCostsYtdMinor: 50_000_00 }),
    priorAdvancesMinor: 10_000_00,
    evidence: [],
  });
  assert.equal(above.amountMinor, 26_400_00);
  assert.ok(above.rules.some((r) => r.id === "pl.pit.scale.2026"));

  // Unknown prior advances are flagged, never silently assumed complete.
  const unknownPrior = calculatePit({
    period: "2026-12",
    settings: settings(),
    data: income({ revenueYtdMinor: 100_000_00 }),
    priorAdvancesMinor: null,
    evidence: [],
  });
  assert.equal(unknownPrior.completeness.complete, false);
});

test("PIT flat 19% and ryczałt with chosen rate; missing rate is honest null", () => {
  const flat = calculatePit({
    period: "2026-06",
    settings: settings({ incomeTaxForm: "pit-flat" }),
    data: income({ revenueYtdMinor: 100_000_00, documentedCostsYtdMinor: 20_000_00 }),
    priorAdvancesMinor: 0,
    evidence: [],
  });
  assert.equal(flat.amountMinor, 15_200_00); // 19% × 80 000

  const ryczalt = calculatePit({
    period: "2026-12",
    settings: settings({ incomeTaxForm: "ryczalt", ryczaltRateBps: 850 }),
    data: income({ revenuePeriodMinor: 10_000_00, revenueYtdMinor: 90_000_00 }),
    priorAdvancesMinor: null,
    evidence: [],
  });
  assert.equal(ryczalt.amountMinor, 850_00);

  const noRate = calculatePit({
    period: "2026-12",
    settings: settings({ incomeTaxForm: "ryczalt", ryczaltRateBps: null }),
    data: income({ revenuePeriodMinor: 10_000_00 }),
    priorAdvancesMinor: null,
    evidence: [],
  });
  assert.equal(noRate.amountMinor, null);
  assert.equal(noRate.completeness.complete, false);
});

test("CIT 9% vs 19% and revenue-limit warning", () => {
  const companySettings: TaxSettings = {
    ...defaultTaxSettings("company", "full-accounting"),
    configured: true,
    citSmallTaxpayer: true,
  };
  const reduced = calculateCit({
    period: "2026-12",
    settings: companySettings,
    data: income({ revenueYtdMinor: 200_000_00, documentedCostsYtdMinor: 100_000_00 }),
    priorAdvancesMinor: 0,
    evidence: [],
  });
  assert.equal(reduced.amountMinor, 9_000_00);

  const standard = calculateCit({
    period: "2026-12",
    settings: { ...companySettings, citSmallTaxpayer: false },
    data: income({ revenueYtdMinor: 200_000_00, documentedCostsYtdMinor: 100_000_00 }),
    priorAdvancesMinor: 0,
    evidence: [],
  });
  assert.equal(standard.amountMinor, 19_000_00);

  const overLimit = calculateCit({
    period: "2026-12",
    settings: companySettings,
    data: income({ revenueYtdMinor: 9_000_000_00 }),
    priorAdvancesMinor: 0,
    evidence: [],
  });
  assert.ok(overLimit.completeness.warnings.some((w) => w.includes("limit dla stawki 9%")));
});

test("ZUS variants 2026: full, preferential, startup relief, health rules", () => {
  const full = calculateZus({
    period: "2026-12",
    settings: settings(),
    previousMonthIncomeMinor: 0,
    revenueYtdMinor: 0,
    dataWarnings: [],
  });
  // Social 1 926,76 + health minimum 432,54 = 2 359,30 zł.
  assert.equal(full.amountMinor, 192_676 + 43_254);
  assert.equal(full.zusVariant, "full");

  const preferential = calculateZus({
    period: "2026-12",
    settings: settings({ zusVariant: "preferential", businessStartDate: "2026-01-01" }),
    previousMonthIncomeMinor: 10_000_00,
    revenueYtdMinor: 0,
    dataWarnings: [],
  });
  // Social 456,18 + health 9% × 10 000 = 900,00.
  assert.equal(preferential.amountMinor, 45_618 + 90_000);

  const startup = calculateZus({
    period: "2026-03",
    settings: settings({ zusVariant: "startup-relief", businessStartDate: "2026-01-15" }),
    previousMonthIncomeMinor: 0,
    revenueYtdMinor: 0,
    dataWarnings: [],
  });
  assert.equal(startup.amountMinor, 43_254); // health only
  assert.equal(startup.zusVariant, "startup-relief");

  // Ryczałt health tiers 2026.
  const tier = (revenue: number) =>
    calculateZus({
      period: "2026-12",
      settings: settings({
        incomeTaxForm: "ryczalt",
        ryczaltRateBps: 850,
        zusVariant: "startup-relief",
        businessStartDate: "2026-08-01",
      }),
      previousMonthIncomeMinor: null,
      revenueYtdMinor: revenue,
      dataWarnings: [],
    }).amountMinor;
  assert.equal(tier(50_000_00), 49_835);
  assert.equal(tier(100_000_00), 83_058);
  assert.equal(tier(400_000_00), 149_504);

  // 2025 full social total 1 773,96 + health minimum Feb 2025 314,96.
  const zus2025 = calculateZus({
    period: "2025-03",
    settings: settings(),
    previousMonthIncomeMinor: 0,
    revenueYtdMinor: 0,
    dataWarnings: [],
  });
  assert.equal(zus2025.amountMinor, 177_396 + 31_496);

  // Unsupported year: honest null.
  const future = calculateZus({
    period: "2028-03",
    settings: settings(),
    previousMonthIncomeMinor: 0,
    revenueYtdMinor: 0,
    dataWarnings: [],
  });
  assert.equal(future.amountMinor, null);
  assert.ok(future.completeness.warnings.some((w) => w.includes("2028")));
});

test("ZUS 2027: full 2 052,15 zł social, preferential 469,85 zł, health minimum Jan/Feb split", () => {
  // January 2027 still belongs to the 2026 contribution year:
  // social 2 052,15 + health minimum 432,54 = 2 484,69 zł.
  const january = calculateZus({
    period: "2027-01",
    settings: settings(),
    previousMonthIncomeMinor: 0,
    revenueYtdMinor: 0,
    dataWarnings: [],
  });
  assert.equal(january.amountMinor, 205_215 + 43_254);
  assert.equal(january.zusVariant, "full");
  const socialLine = january.breakdown.find((l) => l.label === "Składki społeczne razem");
  assert.equal(socialLine?.amountMinor, 205_215);

  // From February 2027 the health minimum is 445,50 zł (9% × 4 950 zł).
  const february = calculateZus({
    period: "2027-02",
    settings: settings(),
    previousMonthIncomeMinor: 0,
    revenueYtdMinor: 0,
    dataWarnings: [],
  });
  assert.equal(february.amountMinor, 205_215 + 44_550);

  // Preferential 2027: social 469,85 zł + health 9% of 10 000 zł income.
  const preferential = calculateZus({
    period: "2027-02",
    settings: settings({ zusVariant: "preferential", businessStartDate: "2026-06-01" }),
    previousMonthIncomeMinor: 10_000_00,
    revenueYtdMinor: 0,
    dataWarnings: [],
  });
  assert.equal(preferential.amountMinor, 46_985 + 90_000);
  const prefSocial = preferential.breakdown.find((l) => l.label === "Składki społeczne razem");
  assert.equal(prefSocial?.amountMinor, 46_985);

  // Ryczałt health 2027: amounts not announced yet — explicit gap,
  // never the 2026 amounts extrapolated.
  const ryczalt = calculateZus({
    period: "2027-02",
    settings: settings({
      incomeTaxForm: "ryczalt",
      ryczaltRateBps: 850,
      zusVariant: "startup-relief",
      businessStartDate: "2026-11-01",
    }),
    previousMonthIncomeMinor: null,
    revenueYtdMinor: 50_000_00,
    dataWarnings: [],
  });
  assert.equal(ryczalt.amountMinor, null);
  assert.ok(
    ryczalt.completeness.warnings.some((w) => w.includes("nie zostały jeszcze ogłoszone")),
  );
});

test("PIT and CIT advances for 2027 use the post-veto rates", () => {
  const pit = calculatePit({
    period: "2027-01",
    settings: settings(),
    data: income({ revenueYtdMinor: 200_000_00, revenuePeriodMinor: 200_000_00, salesCount: 3, purchaseCount: 0 }),
    priorAdvancesMinor: 0,
    evidence: [],
  });
  // Scale: 12% × 120 000 + 32% × 80 000 − 300 (1/12 of 3 600) = 39 700 zł.
  assert.equal(pit.amountMinor, 39_700_00);
  assert.ok(pit.rules.some((r) => r.id === "pl.pit.scale.2027"));

  const cit = calculateCit({
    period: "2027-01",
    settings: { ...defaultTaxSettings("company", "full-accounting"), configured: true },
    data: income({ revenueYtdMinor: 100_000_00, revenuePeriodMinor: 100_000_00, salesCount: 2, purchaseCount: 0 }),
    priorAdvancesMinor: 0,
    evidence: [],
  });
  assert.equal(cit.amountMinor, 19_000_00);
  assert.ok(cit.rules.some((r) => r.id === "pl.cit.rates.2027"));

  // CIT 9% in 2027: the current-year revenue limit is not announced
  // yet, so the calculation warns instead of confirming the limit.
  const cit9 = calculateCit({
    period: "2027-01",
    settings: {
      ...defaultTaxSettings("company", "full-accounting"),
      configured: true,
      citSmallTaxpayer: true,
    },
    data: income({ revenueYtdMinor: 100_000_00, revenuePeriodMinor: 100_000_00, salesCount: 2, purchaseCount: 0 }),
    priorAdvancesMinor: 0,
    evidence: [],
  });
  assert.equal(cit9.amountMinor, 9_000_00);
  assert.ok(
    cit9.completeness.warnings.some((w) => w.includes("nie został jeszcze ogłoszony")),
  );
});

test("obligations for Jan–Feb 2027 carry 2027 ZUS amounts (forecast inputs, no missing-rules gap)", () => {
  const drafts = generateObligations({
    organizationKind: "jdg",
    settings: settings(),
    asOf: "2026-12-22",
    months: 4,
  });
  const zusJan = drafts.find((d) => d.kind === "zus" && d.period === "2027-01");
  const zusFeb = drafts.find((d) => d.kind === "zus" && d.period === "2027-02");
  assert.ok(zusJan && zusFeb);
  assert.equal(zusJan.dueDate, "2027-02-22"); // 20 Feb 2027 is a Saturday → Monday 22 Feb
  assert.equal(zusFeb.dueDate, "2027-03-22"); // 20 Mar 2027 is a Saturday → Monday 22 Mar
  // The ZUS amounts behind those obligations come from the 2027 rules:
  // full variant, no income data → social + health minimum per month.
  const janCalc = calculateZus({
    period: "2027-01",
    settings: settings(),
    previousMonthIncomeMinor: null,
    revenueYtdMinor: null,
    dataWarnings: [],
  });
  const febCalc = calculateZus({
    period: "2027-02",
    settings: settings(),
    previousMonthIncomeMinor: null,
    revenueYtdMinor: null,
    dataWarnings: [],
  });
  assert.equal(janCalc.amountMinor, 205_215 + 43_254);
  assert.equal(febCalc.amountMinor, 205_215 + 44_550);
  assert.ok(janCalc.rules.some((r) => r.id === "pl.zus.social.2027"));
  assert.ok(febCalc.rules.some((r) => r.id === "pl.zus.health.2027"));
});

test("ZUS relief timeline and expiry transitions", () => {
  // Start mid-month: relief counts from next month, 6 full months.
  assert.deepEqual(zusReliefTimeline("2026-01-15"), {
    startupReliefEndMonth: "2026-07",
    preferentialEndMonth: "2028-07",
  });
  // Start on the 1st: that month is the first of six.
  assert.equal(zusReliefTimeline("2026-01-01").startupReliefEndMonth, "2026-06");

  const expired = effectiveZusVariant(
    settings({ zusVariant: "startup-relief", businessStartDate: "2026-01-15" }),
    "2026-09",
  );
  assert.equal(expired.variant, "preferential");
  assert.ok(expired.warnings.length > 0);
  // Preference runs to the end of its final month, not its first day.
  assert.equal(expired.preferenceEndDate, "2028-07-31");

  const fullAfter = effectiveZusVariant(
    settings({ zusVariant: "preferential", businessStartDate: "2023-01-01" }),
    "2026-12",
  );
  assert.equal(fullAfter.variant, "full");
});

test("tax permissions by role", () => {
  assert.equal(can("owner", "tax:manage"), true);
  assert.equal(can("accountant", "tax:manage"), true);
  assert.equal(can("viewer", "tax:read"), true);
  assert.equal(can("viewer", "tax:manage"), false);
  assert.equal(can("agent", "tax:read"), true);
  assert.equal(can("agent", "tax:manage"), false);
});

test("TAX agent: overdue, due-soon with amount, missing data, preference end", () => {
  const input: TwinInput = {
    organizationId: "org-1",
    asOf: "2026-12-12",
    accounts: [
      { id: "a1", name: "Konto", currency: "PLN", balanceMinor: 100_00, balanceUpdatedAt: null },
    ],
    transactions: [],
    invoices: [],
    documents: [],
    integrations: {
      ksefConnected: true, ksefLastSyncAt: "2026-12-11T00:00:00Z",
      bankingActiveConnections: 1, bankingLastSyncAt: "2026-12-11T00:00:00Z",
    },
  };
  const twin = buildTwin(input);
  const forecast = forecastCashflow({
    asOf: input.asOf, days: 90, startingMinor: 100_00,
    receivables: [], recurringCharges: [], vatDue: null,
  });
  const extras: AgentExtras = {
    transactions: [],
    problematicInvoices: [],
    pendingDocumentsOld: [],
    rejectedDocuments: [],
    tax: {
      settingsConfigured: false,
      obligations: [
        {
          id: "ob-1", kind: "vat-jpk", period: "2026-10",
          title: "JPK_V7M i zapłata VAT za 2026-10", dueDate: "2026-11-25",
          status: "overdue", estimatedAmountMinor: 500_00, amountComplete: true,
        },
        {
          id: "ob-2", kind: "zus", period: "2026-11",
          title: "Składki ZUS za 2026-11", dueDate: "2026-12-21",
          status: "due", estimatedAmountMinor: 235_930, amountComplete: false,
        },
        {
          id: "ob-3", kind: "pit-advance", period: "2026-11",
          title: "Zaliczka PIT za 2026-11", dueDate: "2026-12-21",
          status: "done", estimatedAmountMinor: 100_00, amountComplete: true,
        },
      ],
      warnings: ["2 dokument(ów) bez ekstrakcji — VAT naliczony może być wyższy."],
      zusVariant: "preferential",
      zusPreferenceEndDate: "2027-01-01",
    },
  };
  const findings = runAgentRules("tax", twin, forecast, extras);
  const types = findings.map((f) => f.type);
  assert.ok(types.includes("tax-settings-missing"));
  assert.ok(types.includes("obligation-overdue"));
  assert.ok(types.includes("obligation-due-soon"));
  assert.ok(types.includes("tax-data-incomplete"));
  assert.ok(types.includes("zus-preference-ending"));
  assert.equal(
    findings.find((f) => f.type === "obligation-overdue")?.severity,
    "critical",
  );
  // Cash 100 zł < ZUS estimate → warning, not info.
  assert.equal(
    findings.find((f) => f.type === "obligation-due-soon")?.severity,
    "warning",
  );
  assert.ok(findings.every((f) => f.agentId === "tax" && f.dedupeKey));
});

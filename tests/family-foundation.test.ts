import assert from "node:assert/strict";
import { test } from "node:test";

import {
  FOUNDING_FUND_MIN_MINOR,
  assessRevenueScope,
  calculateBenefitTax,
  checkFoundingFund,
  familyFoundationCitRateBps,
  nextAuditDueDate,
  planBenefitScenarios,
  taxDueDateForBenefit,
  validateAssetInput,
  validateBeneficiaryInput,
  validateDuesInput,
} from "../src/domain/family-foundation.ts";

/**
 * Przykłady policzone ręcznie ze stawek ustawowych:
 * CIT 15% wartości świadczenia (art. 24q ust. 1 ustawy o CIT);
 * PIT: część proporcji — 0% (grupa zero/fundator, art. 21 ust. 1
 * pkt 157 ustawy o PIT) albo 10% (grupy I/II), reszta 15%
 * (art. 30 ust. 1 pkt 17 ustawy o PIT).
 */

test("FR: grupa zero, proporcja 100% — CIT 15 000 zł, PIT 0", () => {
  const result = calculateBenefitTax({
    amountMinor: 10_000_000, // 100 000 zł
    taxGroup: "zero",
    proportionBps: 10000,
    benefitDate: "2026-03-15",
    kind: "benefit",
  });
  assert.ok(result);
  assert.equal(result.citMinor, 1_500_000);
  assert.equal(result.pitPreferredMinor, 10_000_000);
  assert.equal(result.pitMinor, 0);
  assert.equal(result.totalOutflowMinor, 11_500_000);
  assert.equal(result.taxDueDate, "2026-04-20");
});

test("FR: grupa I, proporcja 80% — PIT 11 000 zł od 100 000 zł", () => {
  const result = calculateBenefitTax({
    amountMinor: 10_000_000,
    taxGroup: "one",
    proportionBps: 8000,
    benefitDate: "2026-05-10",
    kind: "benefit",
  });
  assert.ok(result);
  // część preferencyjna 80 000 zł × 10% = 8 000 zł; reszta 20 000 zł × 15% = 3 000 zł
  assert.equal(result.pitPreferredMinor, 8_000_000);
  assert.equal(result.pitStandardMinor, 2_000_000);
  assert.equal(result.pitMinor, 1_100_000);
  assert.equal(result.citMinor, 1_500_000);
});

test("FR: osoba obca — PIT 15% całości, proporcja bez znaczenia", () => {
  const result = calculateBenefitTax({
    amountMinor: 5_000_000, // 50 000 zł
    taxGroup: "other",
    proportionBps: 10000,
    benefitDate: "2026-01-20",
    kind: "benefit",
  });
  assert.ok(result);
  assert.equal(result.pitPreferredMinor, 0);
  assert.equal(result.pitMinor, 750_000);
  assert.equal(result.citMinor, 750_000);
});

test("FR: grupa zero, proporcja 60% — reszta 15%", () => {
  const result = calculateBenefitTax({
    amountMinor: 20_000_000, // 200 000 zł
    taxGroup: "zero",
    proportionBps: 6000,
    benefitDate: "2026-11-30",
    kind: "dissolution",
  });
  assert.ok(result);
  // 120 000 zł zwolnione; 80 000 zł × 15% = 12 000 zł PIT; CIT 30 000 zł
  assert.equal(result.pitMinor, 1_200_000);
  assert.equal(result.citMinor, 3_000_000);
  assert.equal(result.taxDueDate, "2026-12-20");
});

test("FR: zaokrąglenia co do grosza", () => {
  const result = calculateBenefitTax({
    amountMinor: 33333, // 333,33 zł
    taxGroup: "one",
    proportionBps: 3333,
    benefitDate: "2026-06-15",
    kind: "benefit",
  });
  assert.ok(result);
  // proporcja: 33333 × 0,3333 = 111,098889 zł → 111,10 zł = 11110 gr
  assert.equal(result.pitPreferredMinor, 11110);
  // PIT: 11110 × 10% = 1111; reszta 22223 × 15% = 3333,45 → 3333; razem 4444
  assert.equal(result.pitMinor, 4444);
  // CIT: 33333 × 15% = 4999,95 → 5000
  assert.equal(result.citMinor, 5000);
});

test("FR: fundator jak grupa zero; ukryty zysk tą samą stawką CIT", () => {
  const founder = calculateBenefitTax({
    amountMinor: 1_000_000,
    taxGroup: "founder",
    proportionBps: 10000,
    benefitDate: "2026-02-01",
    kind: "benefit",
  });
  assert.ok(founder);
  assert.equal(founder.pitMinor, 0);
  const hidden = calculateBenefitTax({
    amountMinor: 1_000_000,
    taxGroup: "other",
    proportionBps: 0,
    benefitDate: "2026-02-01",
    kind: "hidden_profit",
  });
  assert.ok(hidden);
  assert.equal(hidden.citMinor, 150_000);
});

test("FR: brak reguł dla 2027 — jawny brak, nie ekstrapolacja", () => {
  assert.equal(familyFoundationCitRateBps("2026-12-31"), 1500);
  assert.equal(familyFoundationCitRateBps("2027-01-01"), null);
  const result = calculateBenefitTax({
    amountMinor: 10_000_000,
    taxGroup: "zero",
    proportionBps: 10000,
    benefitDate: "2027-02-01",
    kind: "benefit",
  });
  assert.equal(result, null);
});

test("FR: termin wpłaty — 20. dzień następnego miesiąca, także przez rok", () => {
  assert.equal(taxDueDateForBenefit("2026-03-15"), "2026-04-20");
  assert.equal(taxDueDateForBenefit("2026-12-05"), "2027-01-20");
});

test("FR: audyt co 4 lata; coroczny przy badaniu ustawowym", () => {
  assert.equal(
    nextAuditDueDate({
      registrationDate: "2023-06-01",
      lastAuditDate: null,
      statutoryAuditRequired: false,
    }),
    "2027-06-01",
  );
  assert.equal(
    nextAuditDueDate({
      registrationDate: "2023-06-01",
      lastAuditDate: "2025-05-10",
      statutoryAuditRequired: false,
    }),
    "2029-05-10",
  );
  assert.equal(
    nextAuditDueDate({
      registrationDate: "2023-06-01",
      lastAuditDate: null,
      statutoryAuditRequired: true,
    }),
    "2024-06-01",
  );
});

test("FR: fundusz założycielski min. 100 000 zł tylko z mienia na fundusz", () => {
  const check = checkFoundingFund([
    { valueMinor: 6_000_000, coversFoundingFund: true },
    { valueMinor: 9_000_000, coversFoundingFund: false },
    { valueMinor: 4_000_000, coversFoundingFund: true },
  ]);
  assert.equal(check.contributedMinor, 10_000_000);
  assert.equal(check.requiredMinor, FOUNDING_FUND_MIN_MINOR);
  assert.equal(check.met, true);
  const short = checkFoundingFund([{ valueMinor: 100, coversFoundingFund: true }]);
  assert.equal(short.met, false);
  assert.equal(short.missingMinor, FOUNDING_FUND_MIN_MINOR - 100);
});

test("FR: katalog art. 5 — najem dozwolony, handel spoza katalogu z ostrzeżeniem 25%", () => {
  assert.equal(assessRevenueScope("rental").permitted, true);
  assert.equal(assessRevenueScope("securities").permitted, true);
  const out = assessRevenueScope("retail_trade");
  assert.equal(out.permitted, false);
  assert.match(out.warningPl ?? "", /25%/);
  assert.match(out.legalBasis, /art\. 5/);
  assert.equal(assessRevenueScope(null).permitted, false);
});

test("FR: scenariusze planowania — proporcja i rok bez reguł", () => {
  const scenarios = planBenefitScenarios({
    amountMinor: 10_000_000,
    taxGroup: "one",
    proportionBps: 5000,
    benefitDate: "2026-04-01",
    kind: "benefit",
  });
  const keys = scenarios.map((s) => s.key);
  assert.deepEqual(keys, ["as_is", "full_proportion", "next_year"]);
  const asIs = scenarios[0].result;
  const full = scenarios[1].result;
  assert.ok(asIs && full);
  // proporcja 50%: 50 000×10% + 50 000×15% = 12 500 zł; 100%: 100 000×10% = 10 000 zł
  assert.equal(asIs.pitMinor, 1_250_000);
  assert.equal(full.pitMinor, 1_000_000);
  assert.equal(scenarios[2].result, null);
  assert.match(scenarios[2].notePl, /nieogłoszonego prawa|Dzienniku Ustaw/);
});

test("FR: walidacje beneficjenta, mienia i składek", () => {
  assert.equal(
    validateBeneficiaryInput({
      fullName: "Anna Kowalska",
      taxGroup: "zero",
      proportionBps: 10000,
    }).ok,
    true,
  );
  assert.equal(
    validateBeneficiaryInput({ fullName: "A", taxGroup: "zero" }).ok,
    false,
  );
  assert.equal(
    validateBeneficiaryInput({
      fullName: "Anna Kowalska",
      taxGroup: "nine",
      proportionBps: 0,
    }).ok,
    false,
  );
  assert.equal(
    validateAssetInput({
      name: "Udziały w spółce",
      kind: "shares",
      valueMinor: 10_000_000,
      contributedBy: "Jan Kowalski",
      contributionDate: "2023-06-01",
    }).ok,
    true,
  );
  assert.equal(
    validateDuesInput({
      memberName: "Piotr Nowak",
      periodYear: 2026,
      amountMinor: 12000,
      paidDate: null,
    }).ok,
    true,
  );
  assert.equal(
    validateDuesInput({ memberName: "Piotr Nowak", periodYear: 2026, amountMinor: 0 }).ok,
    false,
  );
});

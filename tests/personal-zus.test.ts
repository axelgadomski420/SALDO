import assert from "node:assert/strict";
import test from "node:test";
import {
  allowanceEstimate,
  appealDeadline,
  benefitEligibility,
  buildZusLetter,
  compareRetirementAges,
  estimatePension,
  lifeExpectancyMonths,
  parseDecisionText,
  pensionNetMinor,
  requiredDisabilityTenureYears,
  summarizeInsuranceHistory,
  valorizeCapital,
} from "../src/domain/personal-zus.ts";

test("dzielnik GUS 2026: 60 lat 268,9 i 65 lat 222,7 miesiąca", () => {
  assert.equal(lifeExpectancyMonths(60), 268.9);
  assert.equal(lifeExpectancyMonths(65), 222.7);
  assert.equal(lifeExpectancyMonths(70), 180.6);
  assert.equal(lifeExpectancyMonths(60, 6), 264.2);
  assert.equal(lifeExpectancyMonths(40), null);
});

test("waloryzacja kapitału składa się rocznie", () => {
  // 100 000 zł, 2 lata po 109,81%
  assert.equal(valorizeCapital(10_000_000, 2, 10981), 12_058_236);
  assert.equal(valorizeCapital(10_000_000, 0, 10981), 10_000_000);
});

test("emerytura: kapitał 500 tys. zł w wieku 65 daje 2 245,17 zł brutto", () => {
  const result = estimatePension({
    sex: "male",
    currentAgeYears: 65,
    retireAgeYears: 65,
    accountCapitalMinor: 50_000_000,
    initialCapitalMinor: 0,
    subaccountMinor: 0,
    futureMonthlyGrossMinor: 0,
    valorizationBps: 10400,
    tenureYearsNow: 30,
  });
  assert.equal(result.ok, true);
  assert.equal(result.estimate, true);
  assert.equal(result.divisorMonths, 222.7);
  assert.equal(result.grossMinor, 224_517);
  assert.equal(result.minimumApplied, false);
  assert.ok(result.netMinor < result.grossMinor);
  assert.ok(result.assumptions.some((a) => a.includes("nie obietnica")));
});

test("gwarancja najniższej emerytury tylko ze stażem 20/25 lat", () => {
  const base = {
    sex: "female" as const,
    currentAgeYears: 60,
    retireAgeYears: 60,
    accountCapitalMinor: 10_000_000,
    initialCapitalMinor: 0,
    subaccountMinor: 0,
    futureMonthlyGrossMinor: 0,
    valorizationBps: 10400,
  };
  const withTenure = estimatePension({ ...base, tenureYearsNow: 20 });
  assert.equal(withTenure.minimumApplied, true);
  assert.equal(withTenure.grossMinor, 197_849);
  const without = estimatePension({ ...base, tenureYearsNow: 10 });
  assert.equal(without.minimumApplied, false);
  assert.ok(without.grossMinor < 197_849);
  assert.ok(without.warnings.some((w) => w.includes("art. 87")));
});

test("scenariusze: dłuższa praca i późniejsze przejście podnoszą emeryturę", () => {
  const comparison = compareRetirementAges({
    sex: "female",
    currentAgeYears: 50,
    accountCapitalMinor: 30_000_000,
    initialCapitalMinor: 5_000_000,
    subaccountMinor: 2_000_000,
    futureMonthlyGrossMinor: 800_000,
    valorizationBps: 10400,
    tenureYearsNow: 25,
  });
  assert.deepEqual(comparison.map((c) => c.retireAgeYears), [60, 61, 62, 65]);
  for (let i = 1; i < comparison.length; i += 1) {
    assert.ok(comparison[i].grossMinor > comparison[i - 1].grossMinor);
    assert.ok(
      comparison[i].futureContributionsMinor >
        comparison[i - 1].futureContributionsMinor,
    );
  }
  // Przerwa w składkach (0 zł) daje niższą emeryturę niż kontynuacja.
  const stopped = estimatePension({
    sex: "female", currentAgeYears: 50, retireAgeYears: 60,
    accountCapitalMinor: 30_000_000, initialCapitalMinor: 5_000_000,
    subaccountMinor: 2_000_000, futureMonthlyGrossMinor: 0,
    valorizationBps: 10400, tenureYearsNow: 25,
  });
  assert.ok(stopped.grossMinor < comparison[0].grossMinor);
});

test("netto emerytury minimalnej: 1 978,49 brutto to 1 800,43 netto", () => {
  assert.equal(pensionNetMinor(197_849), 180_043);
});

test("historia ubezpieczenia: luki, braki dokumentów, limit nieskładkowych", () => {
  const history = summarizeInsuranceHistory(
    [
      { kind: "employment", startDate: "1995-01-01", endDate: "1998-12-31", payerName: "Zakład A", hasDocument: false },
      { kind: "employment", startDate: "2001-01-01", endDate: "2020-12-31", payerName: "Firma B", hasDocument: true },
      { kind: "childcare", startDate: "2021-01-01", endDate: "2023-12-31", hasDocument: true },
    ],
    "2026-12-14",
  );
  assert.equal(history.gaps.length, 1);
  assert.ok(history.gaps[0].months > 20);
  assert.equal(history.missingDocuments.length, 1);
  assert.ok(history.warnings.some((w) => w.includes("kapitał początkowy")));
  assert.ok(history.totalTenureYears > 20);
});

test("kwalifikowalność świadczeń i kalkulator zasiłku", () => {
  assert.equal(
    benefitEligibility({ kind: "sickness", sicknessInsuranceMonths: 0 }).eligible,
    "unlikely",
  );
  assert.equal(
    benefitEligibility({ kind: "sickness", sicknessInsuranceMonths: 12 }).eligible,
    "likely",
  );
  assert.equal(
    benefitEligibility({ kind: "sickness", sicknessInsuranceMonths: 2, voluntarySickness: true }).eligible,
    "unlikely",
  );
  assert.equal(
    benefitEligibility({ kind: "child800", childAgeYears: 17 }).eligible,
    "likely",
  );
  assert.equal(
    benefitEligibility({ kind: "child800", childAgeYears: 18 }).eligible,
    "unlikely",
  );
  assert.equal(requiredDisabilityTenureYears(19), 1);
  assert.equal(requiredDisabilityTenureYears(24), 3);
  assert.equal(requiredDisabilityTenureYears(45), 5);
  assert.equal(
    benefitEligibility({ kind: "disability_pension", ageAtDisability: 45, tenureYears: 4 }).eligible,
    "unlikely",
  );
  const allowance = allowanceEstimate({
    kind: "sickness", averageMonthlyGrossMinor: 1_000_000, days: 30,
  });
  assert.equal(allowance.baseMinor, 862_900);
  assert.equal(allowance.rateBps, 8000);
  assert.ok(allowance.totalMinor > 0);
});

test("termin odwołania: miesiąc od doręczenia, przesunięcie z weekendu", () => {
  // 2026-11-14 (sobota) + miesiąc = 2026-12-14 (poniedziałek)
  assert.equal(appealDeadline("2026-11-14"), "2026-12-14");
  // doręczenie 2026-10-31 -> 2026-11-30 (poniedziałek)
  assert.equal(appealDeadline("2026-10-31"), "2026-11-30");
  // doręczenie 2026-01-31 -> clamp 2026-02-28 (sobota) -> 2026-03-02
  assert.equal(appealDeadline("2026-01-31"), "2026-03-02");
});

test("analiza decyzji i pismo odwołania z terminem", () => {
  const analysis = parseDecisionText(
    "DECYZJA z dnia 2026-11-02, znak: ZUS-123/2026. Odmawiam przyznania emerytury. " +
    "Od decyzji przysługuje odwołanie do sądu okręgowego — sądu pracy i ubezpieczeń społecznych.",
  );
  assert.equal(analysis.kind, "refusal");
  assert.equal(analysis.reference, "ZUS-123/2026");
  assert.equal(analysis.decisionDate, "2026-11-02");
  assert.equal(analysis.hasAppealInstruction, true);

  const letter = buildZusLetter("appeal", {
    personName: "Jan Kowalski",
    justification: "ZUS nie uwzględnił okresu zatrudnienia 1995–1998.",
    decisionReference: "ZUS-123/2026",
    decisionDate: "2026-11-02",
    deliveryDate: "2026-11-14",
  });
  assert.match(letter.body, /2026-12-14/);
  assert.match(letter.legalBasis, /477\^9/);
  assert.match(letter.officialPath, /nie składa odwołania/);

  const emp = buildZusLetter("pension_emp", { personName: "Anna Nowak" });
  assert.equal(emp.form, "EMP");
  assert.match(emp.officialPath, /nie udaje potwierdzenia/);
});

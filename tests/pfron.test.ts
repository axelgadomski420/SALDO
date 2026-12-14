import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  calculateWageSubsidy,
  calculateWnugRefund,
  certificateAlertStage,
  pfronParams,
  wnDFilingDeadline,
} from "../src/domain/pfron.ts";
import { generateObligations } from "../src/domain/tax/calendar.ts";
import { calculatePersonalPit } from "../src/domain/personal-tax.ts";

const baseInput = {
  year: 2026,
  degree: "significant" as const,
  specialCondition: false,
  fteBps: 10_000,
  employmentDays: 30,
  daysInMonth: 30,
  wageCostsMinor: 900_000,
  businessActivity: true,
  salaryPaidToAccount: true,
};

describe("PFRON art. 26a — stawki zweryfikowane w ustawie", () => {
  it("parametry 2025/2026 zgodne z art. 26a ust. 1 i 1b; rok bez reguł = null", () => {
    for (const year of [2025, 2026]) {
      const p = pfronParams(year);
      assert.ok(p);
      assert.equal(p.baseMinor.significant, 276_000);
      assert.equal(p.baseMinor.moderate, 155_000);
      assert.equal(p.baseMinor.mild, 57_500);
      assert.equal(p.specialIncreaseMinor.significant, 138_000);
      assert.equal(p.specialIncreaseMinor.moderate, 103_500);
      assert.equal(p.specialIncreaseMinor.mild, 69_000);
    }
    assert.equal(pfronParams(2030), null);
    assert.equal(calculateWageSubsidy({ ...baseInput, year: 2030 }), null);
  });

  it("pełny etat, znaczny stopień: 2760 zł, limit 75% kosztów nie wiąże", () => {
    const r = calculateWageSubsidy(baseInput);
    assert.ok(r);
    assert.equal(r.eligible, true);
    assert.equal(r.subsidyMinor, 276_000);
    assert.equal(r.ruleVersion, "PFRON-26A-2026.1");
  });

  it("schorzenie specjalne: umiarkowany 1550 + 1035 = 2585 zł", () => {
    const r = calculateWageSubsidy({
      ...baseInput, degree: "moderate", specialCondition: true,
    });
    assert.ok(r);
    assert.equal(r.fullRateMinor, 258_500);
    assert.equal(r.subsidyMinor, 258_500);
  });

  it("proporcja etatu i okresu: lekki, 1/2 etatu, pół miesiąca", () => {
    const r = calculateWageSubsidy({
      ...baseInput, degree: "mild", fteBps: 5_000,
      employmentDays: 15, daysInMonth: 30,
    });
    assert.ok(r);
    // 575 zł * 0,5 * 15/30 = 143,75 zł
    assert.equal(r.proportionalMinor, 14_375);
    assert.equal(r.subsidyMinor, 14_375);
  });

  it("limit 75% kosztów płacy u przedsiębiorcy wiąże przed proporcją", () => {
    const r = calculateWageSubsidy({
      ...baseInput, wageCostsMinor: 200_000,
    });
    assert.ok(r);
    assert.equal(r.capBps, 7_500);
    assert.equal(r.capMinor, 150_000);
    assert.equal(r.subsidyMinor, 150_000);
  });

  it("limit 90% u pracodawcy niewykonującego działalności gospodarczej", () => {
    const r = calculateWageSubsidy({
      ...baseInput, wageCostsMinor: 200_000, businessActivity: false,
    });
    assert.ok(r);
    assert.equal(r.capBps, 9_000);
    assert.equal(r.capMinor, 180_000);
    assert.equal(r.subsidyMinor, 180_000);
  });

  it("brak wypłaty na rachunek = brak dofinansowania (ust. 1a1 pkt 2)", () => {
    const r = calculateWageSubsidy({ ...baseInput, salaryPaidToAccount: false });
    assert.ok(r);
    assert.equal(r.eligible, false);
    assert.equal(r.subsidyMinor, 0);
    assert.match(r.blockers[0], /1a1 pkt 2/);
  });

  it("emerytura blokuje umiarkowany, nie blokuje znacznego (ust. 1a1 pkt 1)", () => {
    const moderate = calculateWageSubsidy({
      ...baseInput, degree: "moderate", hasPensionRight: true,
    });
    assert.equal(moderate?.subsidyMinor, 0);
    const significant = calculateWageSubsidy({
      ...baseInput, hasPensionRight: true,
    });
    assert.equal(significant?.subsidyMinor, 276_000);
  });

  it("wskaźnik <6% przy ≥25 etatów blokuje (ust. 1a); ≥6% przepuszcza", () => {
    const blocked = calculateWageSubsidy({
      ...baseInput, employerFteTotal: 30,
      disabledEmploymentIndicatorBps: 300,
    });
    assert.equal(blocked?.subsidyMinor, 0);
    const ok = calculateWageSubsidy({
      ...baseInput, employerFteTotal: 30,
      disabledEmploymentIndicatorBps: 600,
    });
    assert.equal(ok?.subsidyMinor, 276_000);
    const small = calculateWageSubsidy({
      ...baseInput, employerFteTotal: 10,
      disabledEmploymentIndicatorBps: 0,
    });
    assert.equal(small?.subsidyMinor, 276_000);
  });
});

describe("PFRON Wn-U-G — art. 25a", () => {
  it("refundacja 100/60/30% składek emerytalno-rentowych wg stopnia", () => {
    const contributions = 200_000;
    assert.equal(
      calculateWnugRefund({ year: 2026, degree: "significant", pensionContributionsMinor: contributions, paidInFullAndOnTime: true })?.refundMinor,
      200_000,
    );
    assert.equal(
      calculateWnugRefund({ year: 2026, degree: "moderate", pensionContributionsMinor: contributions, paidInFullAndOnTime: true })?.refundMinor,
      120_000,
    );
    assert.equal(
      calculateWnugRefund({ year: 2026, degree: "mild", pensionContributionsMinor: contributions, paidInFullAndOnTime: true })?.refundMinor,
      60_000,
    );
  });

  it("składki po terminie = brak refundacji", () => {
    const r = calculateWnugRefund({
      year: 2026, degree: "significant",
      pensionContributionsMinor: 200_000, paidInFullAndOnTime: false,
    });
    assert.equal(r?.refundMinor, 0);
    assert.equal(r?.eligible, false);
  });
});

describe("PFRON — alerty ważności orzeczeń i termin Wn-D", () => {
  it("etapy 30/14/3 dni i po terminie", () => {
    assert.deepEqual(certificateAlertStage("2027-01-31", "2027-01-01"), { daysLeft: 30, stage: 30 });
    assert.deepEqual(certificateAlertStage("2027-01-20", "2027-01-10"), { daysLeft: 10, stage: 14 });
    assert.deepEqual(certificateAlertStage("2027-01-12", "2027-01-10"), { daysLeft: 2, stage: 3 });
    assert.deepEqual(certificateAlertStage("2027-01-09", "2027-01-10"), { daysLeft: -1, stage: 3 });
    assert.equal(certificateAlertStage("2027-03-01", "2027-01-10"), null);
    assert.equal(certificateAlertStage(null, "2027-01-10"), null);
  });

  it("termin Wn-D: 25. dzień następnego miesiąca", () => {
    assert.equal(wnDFilingDeadline("2026-11"), "2026-12-25");
    assert.equal(wnDFilingDeadline("2026-12"), "2027-01-25");
  });

  it("kalendarz obowiązków dokłada pfron-wn-d tylko przy fladze, ze statusem ustawowym i przesunięciem", async () => {
    const { defaultTaxSettings } = await import("../src/domain/tax/rules.ts");
    const settings = { ...defaultTaxSettings("jdg", "skala"), vatPayer: false, zusEmployer: false };
    const withPfron = generateObligations({
      organizationKind: "jdg", settings, asOf: "2026-12-14", pfronSubsidy: true,
    });
    const pfron = withPfron.filter((d) => d.kind === "pfron-wn-d");
    assert.ok(pfron.length > 0);
    const december = pfron.find((d) => d.period === "2026-11");
    assert.ok(december);
    // 25.12.2026 to święto — termin przesuwa się na dzień roboczy.
    assert.equal(december.statutoryDueDate, "2026-12-25");
    assert.ok(december.dueDate > december.statutoryDueDate);
    const without = generateObligations({
      organizationKind: "jdg", settings, asOf: "2026-12-14",
    });
    assert.equal(without.filter((d) => d.kind === "pfron-wn-d").length, 0);
  });
});

describe("F-11C — wyjątek jedynaka z niepełnosprawnością (art. 27f ust. 2e)", () => {
  const sources = [{
    kind: "employment" as const, revenueMinor: 12_000_000,
    costsMinor: 300_000, socialMinor: 1_645_200, advancesMinor: 800_000,
  }];
  it("dochód ponad limit blokuje ulgę na jedno dziecko bez wyjątku", () => {
    const r = calculatePersonalPit({
      year: 2026, sources,
      reliefs: [{ kind: "children", childrenMonths: [12] }],
    });
    assert.equal(r.childReliefBlocked, true);
    assert.equal(r.childReliefMinor, 0);
  });
  it("flaga onlyChildDisabled wyłącza limit — ulga przysługuje", () => {
    const r = calculatePersonalPit({
      year: 2026, sources,
      reliefs: [{ kind: "children", childrenMonths: [12], onlyChildDisabled: true }],
    });
    assert.equal(r.childReliefBlocked, false);
    assert.ok(r.childReliefMinor > 0);
  });
});

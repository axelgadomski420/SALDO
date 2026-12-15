import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addMonths,
  canCompleteStage,
  citLiquidationScope,
  creditorTimeline,
  distributionCheck,
  finalPitDeadline,
  requiredOrgKind,
  resumeStocktakeRequired,
  retentionUntil,
  stageDefs,
  stocktakeTotals,
  suspensionEligibility,
  suspensionPeriodCheck,
  vatLiquidationSettlement,
  type StocktakeLine,
} from "../src/domain/lifecycle.ts";

test("zawieszenie: pracownicy na umowę o pracę blokują, urlopy dopuszczone nie", () => {
  const blocked = suspensionEligibility({
    employeesOnEmploymentContracts: 2,
    employeesAllOnProtectedLeave: false,
  });
  assert.equal(blocked.status, "blocked");
  assert.match(blocked.reasons[0], /art\. 22/);
  const okLeave = suspensionEligibility({
    employeesOnEmploymentContracts: 2,
    employeesAllOnProtectedLeave: true,
  });
  assert.equal(okLeave.status, "eligible");
  const okNone = suspensionEligibility({
    employeesOnEmploymentContracts: 0,
    employeesAllOnProtectedLeave: false,
  });
  assert.equal(okNone.status, "eligible");
});

test("zawieszenie: okres krótszy niż 30 dni zablokowany; wyjątek lutowy działa", () => {
  const short = suspensionPeriodCheck({ startDate: "2026-03-10", endDate: "2026-03-25" });
  assert.equal(short.status, "blocked");
  assert.equal(short.days, 15);
  const ok = suspensionPeriodCheck({ startDate: "2026-03-01", endDate: "2026-04-15" });
  assert.equal(ok.status, "ok");
  const february = suspensionPeriodCheck({ startDate: "2027-02-01", endDate: "2027-03-01" });
  assert.equal(february.status, "ok");
  assert.equal(february.days, 28);
  const indefinite = suspensionPeriodCheck({ startDate: "2026-03-01", endDate: null });
  assert.equal(indefinite.status, "ok");
});

test("remanent przy wznowieniu: przełom roku albo zmiana stanu towarów", () => {
  const yearCross = resumeStocktakeRequired({
    startDate: "2026-11-01", resumeDate: "2027-02-01", stockChangedDeclared: false,
  });
  assert.equal(yearCross.required, true);
  const changed = resumeStocktakeRequired({
    startDate: "2026-03-01", resumeDate: "2026-05-01", stockChangedDeclared: true,
  });
  assert.equal(changed.required, true);
  const plain = resumeStocktakeRequired({
    startDate: "2026-03-01", resumeDate: "2026-05-01", stockChangedDeclared: false,
  });
  assert.equal(plain.required, false);
});

const lines: StocktakeLine[] = [
  { productId: "p1", sku: "A", productName: "Towar A", warehouseName: "M1", quantityMilli: 2000, valueMinor: 100_00, vatRate: "23" },
  { productId: "p2", sku: "B", productName: "Towar B", warehouseName: "M1", quantityMilli: 1000, valueMinor: 333_33, vatRate: "23" },
  { productId: "p3", sku: "C", productName: "Materiał C", warehouseName: "M2", quantityMilli: 5000, valueMinor: 50_00, vatRate: "8" },
];

test("remanent z magazynu: suma co do grosza i podział na stawki", () => {
  const totals = stocktakeTotals(lines);
  assert.equal(totals.totalValueMinor, 483_33);
  assert.equal(totals.lineCount, 3);
  assert.deepEqual(totals.byVatRate, [
    { vatRate: "23", valueMinor: 433_33 },
    { vatRate: "8", valueMinor: 50_00 },
  ]);
});

test("VAT likwidacyjny art. 14: co do grosza, wyłączenia bez prawa do odliczenia", () => {
  const settlement = vatLiquidationSettlement([
    { ...lines[0], vatDeductionRight: true },
    { ...lines[1], vatDeductionRight: true },
    { ...lines[2], vatDeductionRight: false },
  ]);
  // 433,33 zł × 23% = 99,6659 → per wiersz: 100,00×23% = 23,00; 333,33×23% = 76,67 (7666,59 → 7667 gr)
  assert.equal(settlement.vatDueMinor, 2300 + 7667);
  assert.equal(settlement.taxedValueMinor, 433_33);
  assert.equal(settlement.excludedValueMinor, 50_00);
  assert.match(settlement.legalBasis, /art\. 14/);
});

test("terminy wierzycieli: KRS 7 dni, zgłoszenia 3 mies., podział 6 mies. — typ ustawowy ze źródłem", () => {
  const timeline = creditorTimeline({ resolutionDate: "2026-01-10", announcementDate: "2026-01-20" });
  assert.equal(timeline.krsOpeningBy, "2026-01-17");
  assert.equal(timeline.claimsBy, "2026-04-20");
  assert.equal(timeline.distributionNotBefore, "2026-07-20");
  assert.match(timeline.legalBasis, /art\. 279 KSH/);
  assert.match(timeline.legalBasis, /art\. 286/);
  const noAnnouncement = creditorTimeline({ resolutionDate: "2026-01-10", announcementDate: null });
  assert.equal(noAnnouncement.claimsBy, null);
  assert.equal(noAnnouncement.distributionNotBefore, null);
});

test("podział majątku: suma udziałów co do grosza i blokada przed 6 miesiącami", () => {
  const early = distributionCheck({
    announcementDate: "2026-01-20",
    distributionDate: "2026-06-01",
    distributableMinor: 100_00,
    shares: [{ shareholder: "A", amountMinor: 100_00 }],
  });
  assert.equal(early.status, "blocked");
  assert.match(early.reasons.join(" "), /6 miesięcy/);
  const mismatch = distributionCheck({
    announcementDate: "2026-01-20",
    distributionDate: "2026-08-01",
    distributableMinor: 100_00,
    shares: [
      { shareholder: "A", amountMinor: 60_00 },
      { shareholder: "B", amountMinor: 39_99 },
    ],
  });
  assert.equal(mismatch.status, "blocked");
  const ok = distributionCheck({
    announcementDate: "2026-01-20",
    distributionDate: "2026-07-20",
    distributableMinor: 100_00,
    shares: [
      { shareholder: "A", amountMinor: 60_00 },
      { shareholder: "B", amountMinor: 40_00 },
    ],
  });
  assert.equal(ok.status, "ok");
  assert.equal(ok.totalSharesMinor, 100_00);
});

test("bramka etapu: bez wymaganego dokumentu etap jest zablokowany", () => {
  const blocked = canCompleteStage({
    stageKey: "stocktake-assets",
    requiredArtifacts: ["stocktake", "asset-list"],
    requiredFiling: null,
    artifactKindsPresent: ["stocktake"],
    filings: [],
  });
  assert.equal(blocked.status, "blocked");
  assert.match(blocked.reasons.join(" "), /asset-list/);
  const ok = canCompleteStage({
    stageKey: "stocktake-assets",
    requiredArtifacts: ["stocktake", "asset-list"],
    requiredFiling: null,
    artifactKindsPresent: ["stocktake", "asset-list"],
    filings: [],
  });
  assert.equal(ok.status, "ok");
});

test("bramka etapu: złożenie bez dowodu (prepared) nie odblokowuje etapu", () => {
  const blocked = canCompleteStage({
    stageKey: "ceidg-filing",
    requiredArtifacts: [],
    requiredFiling: "ceidg-suspension",
    artifactKindsPresent: [],
    filings: [{ filingKind: "ceidg-suspension", status: "prepared" }],
  });
  assert.equal(blocked.status, "blocked");
  const ok = canCompleteStage({
    stageKey: "ceidg-filing",
    requiredArtifacts: [],
    requiredFiling: "ceidg-suspension",
    artifactKindsPresent: [],
    filings: [{ filingKind: "ceidg-suspension", status: "submitted_confirmed" }],
  });
  assert.equal(ok.status, "ok");
});

test("ostatni PIT: 30 kwietnia następnego roku; retencja 5 lat; CIT likwidacyjny = jawny brak zakresu", () => {
  assert.equal(finalPitDeadline("2026-09-30").dueDate, "2027-04-30");
  assert.equal(retentionUntil("2026-09-30").retentionUntil, "2031-12-31");
  assert.equal(citLiquidationScope().status, "no_scope");
});

test("definicje etapów: każdy rodzaj ma etapy z bramkami; mapowanie typów organizacji", () => {
  for (const kind of ["jdg_suspension", "jdg_closure", "company_liquidation", "foundation_dissolution"] as const) {
    const defs = stageDefs(kind, kind === "foundation_dissolution" ? "family_foundation" : null);
    assert.ok(defs.length >= 4, kind);
    for (const d of defs) {
      assert.ok(d.titlePl.length > 0 && d.titleEn.length > 0, `${kind}/${d.key}`);
    }
  }
  assert.equal(requiredOrgKind("jdg_closure"), "jdg");
  assert.equal(requiredOrgKind("company_liquidation"), "company");
  assert.equal(requiredOrgKind("foundation_dissolution"), "ngo");
  assert.equal(addMonths("2026-01-31", 3), "2026-04-30");
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  generateUsClearanceRequest,
  generateZusClearanceRequest,
  type CertificateRequestInput,
} from "../src/domain/filings/certificates.ts";
import {
  assessMalyZusPlus,
  assessUlgaNaStart,
  assessWakacjeSkladkowe,
  type MalyZusPlusInput,
  type WakacjeInput,
} from "../src/domain/filings/zus-reliefs.ts";
import { prepareCrbrFiling, type CrbrInput } from "../src/domain/filings/crbr.ts";
import {
  generateOrdIn,
  generateZusReliefApplication,
  type OrdInInput,
  type ZusReliefInput,
} from "../src/domain/filings/relief-applications.ts";
import { addMonthsDate } from "../src/domain/filings/dates.ts";

/* ------------------------------ zaświadczenia ----------------------------- */

const certInput = (patch: Partial<CertificateRequestInput> = {}): CertificateRequestInput => ({
  applicant: {
    name: "Firma Testowa sp. z o.o.",
    nip: "5261040828",
    regon: "123456789",
    addressLine: "ul. Testowa 1, 00-001 Warszawa",
    city: "Warszawa",
  },
  addresseeName: "Zakład Ubezpieczeń Społecznych, Oddział w Warszawie",
  addresseeCity: "Warszawa",
  purposePl: "do wniosku o dofinansowanie",
  requestDate: "2026-03-02",
  includeArrearsState: false,
  ...patch,
});

test("Zaświadczenie ZUS: pismo z podstawą art. 218 KPA, bez opłaty, termin 7 dni", () => {
  const letter = generateZusClearanceRequest(certInput());
  assert.equal(letter.validation.ok, true);
  assert.match(letter.letterText ?? "", /NIEZALEGANIU W OPŁACANIU SKŁADEK/);
  assert.match(letter.letterText ?? "", /art\. 218/);
  assert.equal(letter.feeMinor, 0);
  assert.equal(letter.expectedIssue.date, "2026-03-09");
  assert.equal(letter.expectedIssue.kind, "statutory");
});

test("Zaświadczenie US: art. 306a Ordynacji, opłata 21 zł, wariant ze stanem zaległości", () => {
  const letter = generateUsClearanceRequest(certInput({ includeArrearsState: true }));
  assert.equal(letter.feeMinor, 2100);
  assert.match(letter.letterText ?? "", /art\. 306a/);
  assert.match(letter.letterText ?? "", /stwierdzającego stan zaległości/);
  const bad = generateUsClearanceRequest(
    certInput({ applicant: { ...certInput().applicant, nip: "1234567890" } }),
  );
  assert.equal(bad.validation.ok, false);
  assert.equal(bad.letterText, null);
});

/* ------------------------------ wakacje ZUS ------------------------------- */

const wakacjeInput = (patch: Partial<WakacjeInput> = {}): WakacjeInput => ({
  isCeidgEntrepreneur: true,
  insuredCountPrecedingMonth: 3,
  annualRevenueEurMinor: 50_000_000,
  worksForFormerEmployer: false,
  alreadyUsedThisYear: false,
  reliefMonth: "2026-08",
  applicationMonth: "2026-07",
  monthlySocialContributionsMinor: 150_000,
  ...patch,
});

test("Wakacje składkowe: warunki spełnione, oszczędność = składki społeczne", () => {
  const a = assessWakacjeSkladkowe(wakacjeInput());
  assert.equal(a.eligible, true);
  assert.equal(a.savingsMinor, 150_000);
  assert.equal(a.applicationDeadline, "2026-07-31");
});

test("Wakacje składkowe: nazwane powody odmowy", () => {
  const tooMany = assessWakacjeSkladkowe(wakacjeInput({ insuredCountPrecedingMonth: 10 }));
  assert.equal(tooMany.eligible, false);
  assert.match(tooMany.failedConditionsPl.join(" "), /9/);
  const wrongMonth = assessWakacjeSkladkowe(wakacjeInput({ applicationMonth: "2026-08" }));
  assert.equal(wrongMonth.eligible, false);
  const used = assessWakacjeSkladkowe(wakacjeInput({ alreadyUsedThisYear: true }));
  assert.equal(used.eligible, false);
  const revenue = assessWakacjeSkladkowe(wakacjeInput({ annualRevenueEurMinor: 200_000_100 }));
  assert.equal(revenue.eligible, false);
});

/* ------------------------------ ulga na start ----------------------------- */

test("Ulga na start: 6 pełnych miesięcy od pierwszego dnia miesiąca", () => {
  const a = assessUlgaNaStart({
    monthsSincePreviousBusiness: null,
    worksForFormerEmployer: false,
    startDate: "2026-03-01",
  });
  assert.equal(a.eligible, true);
  assert.equal(a.periodFrom, "2026-03-01");
  assert.equal(a.periodTo, "2026-08-31");
  assert.equal(a.afterReliefDate, "2026-09-01");
});

test("Ulga na start: start w trakcie miesiąca przesuwa okres; przerwa <60 mies. blokuje", () => {
  const mid = assessUlgaNaStart({
    monthsSincePreviousBusiness: 72,
    worksForFormerEmployer: false,
    startDate: "2026-03-15",
  });
  assert.equal(mid.periodFrom, "2026-04-01");
  assert.equal(mid.periodTo, "2026-09-30");
  const tooShort = assessUlgaNaStart({
    monthsSincePreviousBusiness: 59,
    worksForFormerEmployer: false,
    startDate: "2026-03-01",
  });
  assert.equal(tooShort.eligible, false);
  assert.equal(tooShort.periodFrom, null);
});

/* ------------------------------ mały ZUS plus ----------------------------- */

const malyZusInput = (patch: Partial<MalyZusPlusInput> = {}): MalyZusPlusInput => ({
  year: 2026,
  previousYearRevenueMinor: 10_000_000, // 100 000 zł
  previousYearIncomeMinor: 6_000_000, // 60 000 zł
  daysActivePreviousYear: 365,
  monthsUsedInLast60: 12,
  isFirstYearOfBusiness: false,
  currentlyOnStartOrPreferential: false,
  worksForFormerEmployer: false,
  taxCardWithVatExemption: false,
  ...patch,
});

test("Mały ZUS plus: podstawa = 50% przeciętnego miesięcznego dochodu", () => {
  const a = assessMalyZusPlus(malyZusInput());
  assert.equal(a.eligible, true);
  // dochód 60 000 zł / 365 dni x 30 = 4 931,50 zł; 50% = 2 465,75 zł
  assert.equal(a.contributionBaseMinor, 246_575);
  assert.equal(a.baseClampedTo, null);
});

test("Mały ZUS plus: ograniczenie od dołu do 30% płacy minimalnej 2026", () => {
  const a = assessMalyZusPlus(malyZusInput({ previousYearIncomeMinor: 600_000 }));
  assert.equal(a.eligible, true);
  // 30% x 4 806 zł = 1 441,80 zł
  assert.equal(a.contributionBaseMinor, 144_180);
  assert.equal(a.baseClampedTo, "minimum");
});

test("Mały ZUS plus: warunki brzegowe", () => {
  assert.equal(assessMalyZusPlus(malyZusInput({ previousYearRevenueMinor: 12_000_000 })).eligible, true);
  assert.equal(assessMalyZusPlus(malyZusInput({ previousYearRevenueMinor: 12_000_100 })).eligible, false);
  assert.equal(assessMalyZusPlus(malyZusInput({ daysActivePreviousYear: 59 })).eligible, false);
  assert.equal(assessMalyZusPlus(malyZusInput({ monthsUsedInLast60: 36 })).eligible, false);
  assert.equal(assessMalyZusPlus(malyZusInput({ isFirstYearOfBusiness: true })).eligible, false);
  const noParams = assessMalyZusPlus(malyZusInput({ year: 2030 }));
  assert.equal(noParams.eligible, false);
  assert.match(noParams.failedConditionsPl.join(" "), /2030/);
});

/* ---------------------------------- CRBR ---------------------------------- */

const crbrInput = (patch: Partial<CrbrInput> = {}): CrbrInput => ({
  kind: "initial",
  entity: {
    name: "Firma Testowa sp. z o.o.",
    legalFormPl: "spółka z ograniczoną odpowiedzialnością",
    seatAddressLine: "ul. Testowa 1, 00-001 Warszawa",
    krs: "0000123456",
    nip: "5261040828",
  },
  owners: [
    {
      firstName: "Jan",
      lastName: "Kowalski",
      citizenship: "polskie",
      countryOfResidence: "Polska",
      pesel: "44051401359",
      birthDate: null,
      shareBps: 6000,
      votesBps: 6000,
      controlKinds: [],
      rightsDescriptionPl: "wspólnik — 60% udziałów i głosów",
    },
    {
      firstName: "Anna",
      lastName: "Nowak",
      citizenship: "polskie",
      countryOfResidence: "Polska",
      pesel: null,
      birthDate: "1990-01-01",
      shareBps: 4000,
      votesBps: 4000,
      controlKinds: [],
      rightsDescriptionPl: "wspólnik — 40% udziałów i głosów",
    },
  ],
  triggerDate: "2026-03-02",
  filedByName: "Jan Kowalski, prezes zarządu",
  ...patch,
});

test("CRBR: udziałowcy >25% są beneficjentami; termin 14 dni od wpisu", () => {
  const filing = prepareCrbrFiling(crbrInput());
  assert.equal(filing.validation.ok, true);
  assert.equal(filing.determination.filter((d) => d.isBeneficialOwner).length, 2);
  assert.equal(filing.deadline.date, "2026-03-16");
  assert.equal(filing.deadline.kind, "statutory");
  assert.match(filing.summaryText ?? "", /Jan Kowalski/);
});

test("CRBR: równo 25% nie wystarcza; brak beneficjenta bez fallbacku kierowniczego", () => {
  const at25 = prepareCrbrFiling(
    crbrInput({
      owners: [
        { ...crbrInput().owners[0], shareBps: 2500, votesBps: 2500 },
        { ...crbrInput().owners[1], shareBps: 2500, votesBps: 2500 },
        { ...crbrInput().owners[0], firstName: "Piotr", shareBps: 2500, votesBps: 2500 },
        { ...crbrInput().owners[1], firstName: "Ewa", shareBps: 2500, votesBps: 2500 },
      ],
    }),
  );
  assert.equal(at25.determination.some((d) => d.isBeneficialOwner), false);
  assert.equal(at25.validation.ok, false);
  const withFallback = prepareCrbrFiling(
    crbrInput({
      owners: [
        {
          ...crbrInput().owners[0],
          shareBps: 2000,
          votesBps: 2000,
          controlKinds: ["senior-official"],
          rightsDescriptionPl: "prezes zarządu",
        },
      ],
    }),
  );
  assert.equal(withFallback.validation.ok, true);
  assert.match(withFallback.summaryText ?? "", /prezes zarządu/);
});

test("CRBR: walidacja KRS i PESEL/daty urodzenia", () => {
  const badKrs = prepareCrbrFiling(crbrInput({ entity: { ...crbrInput().entity, krs: "123" } }));
  assert.equal(badKrs.validation.ok, false);
  const noId = prepareCrbrFiling(
    crbrInput({ owners: [{ ...crbrInput().owners[0], pesel: null, birthDate: null }] }),
  );
  assert.equal(noId.validation.ok, false);
});

/* --------------------------- ulgi w spłacie i ORD-IN --------------------------- */

const reliefInput = (patch: Partial<ZusReliefInput> = {}): ZusReliefInput => ({
  kind: "instalments",
  payerName: "Firma Testowa sp. z o.o.",
  payerNip: "5261040828",
  payerAddressLine: "ul. Testowa 1, 00-001 Warszawa",
  city: "Warszawa",
  requestDate: "2026-03-02",
  arrearsMinor: 900_000,
  periodsPl: "2026-09 – 2026-11",
  instalmentCount: 12,
  proposedDate: null,
  justificationPl: "przejściowa utrata płynności po zerwaniu kontraktu przez głównego odbiorcę",
  ...patch,
});

test("Ulga w spłacie ZUS: układ ratalny wymaga liczby rat; pismo z art. 29", () => {
  const letter = generateZusReliefApplication(reliefInput());
  assert.equal(letter.validation.ok, true);
  assert.match(letter.letterText ?? "", /ROZŁOŻENIE NA RATY/);
  assert.match(letter.letterText ?? "", /art\. 29/);
  const noCount = generateZusReliefApplication(reliefInput({ instalmentCount: null }));
  assert.equal(noCount.validation.ok, false);
  const deferral = generateZusReliefApplication(
    reliefInput({ kind: "deferral", proposedDate: "2026-06-30", instalmentCount: null }),
  );
  assert.equal(deferral.validation.ok, true);
  assert.match(deferral.notePl, /opłatę prolongacyjną/);
});

const ordinInput = (patch: Partial<OrdInInput> = {}): OrdInInput => ({
  applicantName: "Firma Testowa sp. z o.o.",
  applicantNip: "5261040828",
  applicantAddressLine: "ul. Testowa 1, 00-001 Warszawa",
  city: "Warszawa",
  requestDate: "2026-03-02",
  factualStatePl: "Spółka świadczy usługi programistyczne dla klientów z UE.",
  questionPl: "Czy usługi podlegają opodatkowaniu w Polsce?",
  ownPositionPl: "Zdaniem wnioskodawcy miejscem opodatkowania jest siedziba usługobiorcy.",
  caseCount: 1,
  ...patch,
});

test("ORD-IN: opłata 40 zł od stanu faktycznego, termin 3 miesiące, wymagane stanowisko", () => {
  const letter = generateOrdIn(ordinInput({ caseCount: 2 }));
  assert.equal(letter.validation.ok, true);
  assert.equal(letter.feeMinor, 8000);
  assert.equal(letter.expectedIssue.date, "2026-06-02");
  assert.match(letter.letterText ?? "", /Własne stanowisko/);
  const noPosition = generateOrdIn(ordinInput({ ownPositionPl: "" }));
  assert.equal(noPosition.validation.ok, false);
});

/* ---------------------------------- daty ---------------------------------- */

test("addMonthsDate: klamrowanie końca miesiąca", () => {
  assert.equal(addMonthsDate("2026-01-31", 1), "2026-02-28");
  assert.equal(addMonthsDate("2026-03-02", 6), "2026-09-02");
  assert.equal(addMonthsDate("2026-12-15", 1), "2027-01-15");
});

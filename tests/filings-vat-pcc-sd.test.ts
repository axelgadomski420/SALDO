import assert from "node:assert/strict";
import { test } from "node:test";

import {
  generateVatR,
  validateVatR,
  vatRDeadline,
  vatRSummaryPl,
  type VatRInput,
} from "../src/domain/filings/vat-r.ts";
import {
  computePcc,
  computeSd,
  generatePcc3,
  generateSd3,
  generateSdZ2,
  sdTaxForExcess,
  type PccInput,
  type SdInput,
} from "../src/domain/filings/pcc-sd.ts";
import type { AddressData } from "../src/domain/filings/common.ts";

const address: AddressData = {
  countryCode: "PL",
  voivodeship: "lubelskie",
  county: "Kraśnik",
  commune: "Kraśnik",
  postalCode: "23-200",
  city: "Kraśnik",
  street: "Testowa",
  houseNumber: "5",
  flatNumber: null,
};

const vatRInput = (patch: Partial<VatRInput> = {}): VatRInput => ({
  kind: "registration",
  changeDate: null,
  taxpayer: {
    nip: "5261040828",
    naturalPerson: true,
    fullName: null,
    firstName: "Jan",
    lastName: "Kowalski",
    pesel: "44051401359",
    birthDate: "1944-05-14",
    regon: null,
    address,
  },
  taxOfficeCode: "0610",
  status: "active",
  activityStartDate: "2026-03-01",
  previousYearSalesMinor: null,
  euTransactions: false,
  oss: { union: false, nonUnion: false, importScheme: false },
  declarationPeriod: "monthly",
  firstActivityDate: "2026-03-05",
  ...patch,
});

test("VAT-R: zgłoszenie czynnego podatnika, termin przed pierwszą czynnością", () => {
  const filing = generateVatR(vatRInput());
  assert.equal(filing.validation.ok, true);
  assert.match(filing.xml ?? "", /VAT-R/);
  assert.equal(filing.deadline?.date, "2026-03-04");
  assert.match(vatRSummaryPl(vatRInput()), /podatnik VAT czynny/);
});

test("VAT-R: zwolnienie podmiotowe powyżej limitu 200 000 zł jest błędem", () => {
  const result = validateVatR(
    vatRInput({ status: "exempt-subjective", previousYearSalesMinor: 200_001_00 }),
  );
  assert.equal(result.ok, false);
  const atLimit = validateVatR(
    vatRInput({ status: "exempt-subjective", previousYearSalesMinor: 200_000_00 }),
  );
  assert.equal(atLimit.ok, true);
});

test("VAT-R: aktualizacja wymaga daty zmiany; termin 7 dni", () => {
  const noDate = validateVatR(vatRInput({ kind: "update", changeDate: null }));
  assert.equal(noDate.ok, false);
  const deadline = vatRDeadline(vatRInput({ kind: "update", changeDate: "2026-03-10" }));
  assert.equal(deadline.date, "2026-03-17");
});

test("VAT-R: IOSS bez rejestracji UE jest niespójny; zły kod pocztowy", () => {
  const ioss = validateVatR(
    vatRInput({ oss: { union: false, nonUnion: false, importScheme: true } }),
  );
  assert.equal(ioss.ok, false);
  const postal = validateVatR(
    vatRInput({ taxpayer: { ...vatRInput().taxpayer, address: { ...address, postalCode: "23200" } } }),
  );
  assert.equal(postal.ok, false);
});

/* ---------------------------------- PCC ---------------------------------- */

const pccInput = (patch: Partial<PccInput> = {}): PccInput => ({
  activityId: "sprzedaz-ruchomosci",
  marketValueMinor: 5_000_000, // 50 000 zł
  activityDate: "2026-03-02",
  taxpayerNip: null,
  taxpayerPesel: "44051401359",
  taxpayerName: "Jan Kowalski",
  taxOfficeCode: "0610",
  purpose: 1,
  familyLoan: false,
  familyLoansPriorMinor: 0,
  ...patch,
});

test("PCC: kupno samochodu 2% od wartości rynkowej, termin 14 dni", () => {
  const c = computePcc(pccInput());
  assert.ok(c);
  assert.equal(c.taxMinor, 100_000); // 1 000 zł
  assert.equal(c.exempt, false);
  assert.equal(c.deadlineDate, "2026-03-16");
  const filing = generatePcc3(pccInput());
  assert.equal(filing.validation.ok, true);
  assert.match(filing.xml ?? "", /<P_Podatek>1000<\/P_Podatek>/);
});

test("PCC: ruchomość do 1 000 zł zwolniona (art. 9 pkt 6)", () => {
  const c = computePcc(pccInput({ marketValueMinor: 100_000 }));
  assert.equal(c?.exempt, true);
  assert.equal(c?.taxMinor, 0);
  const above = computePcc(pccInput({ marketValueMinor: 100_100 }));
  assert.equal(above?.exempt, false);
});

test("PCC: pożyczka rodzinna — zwolnienie do limitu, podatek od nadwyżki", () => {
  const within = computePcc(
    pccInput({ activityId: "pozyczka", marketValueMinor: 3_000_000, familyLoan: true }),
  );
  assert.equal(within?.exempt, true);
  assert.equal(within?.taxMinor, 0);
  // wcześniejsze pożyczki 30 000 zł + nowa 10 000 zł: nadwyżka 3 880 zł x 0,5% = 19,40 -> 19 zł
  const above = computePcc(
    pccInput({
      activityId: "pozyczka",
      marketValueMinor: 1_000_000,
      familyLoan: true,
      familyLoansPriorMinor: 3_000_000,
    }),
  );
  assert.equal(above?.exempt, false);
  assert.equal(above?.baseMinor, 388_000);
  assert.equal(above?.taxMinor, 1_900);
  // pożyczka spoza rodziny: pełne 0,5%
  const stranger = computePcc(pccInput({ activityId: "pozyczka", marketValueMinor: 1_000_000 }));
  assert.equal(stranger?.taxMinor, 5_000);
});

test("PCC: hipoteka o wysokości nieustalonej — opłata stała 19 zł", () => {
  const c = computePcc(pccInput({ activityId: "hipoteka-nieustalona", marketValueMinor: 1 }));
  assert.equal(c?.taxMinor, 1_900);
});

test("PCC: nieznana czynność i brak identyfikatora podatnika", () => {
  assert.equal(computePcc(pccInput({ activityId: "nie-ma" })), null);
  const filing = generatePcc3(pccInput({ taxpayerPesel: null, taxpayerNip: null }));
  assert.equal(filing.validation.ok, false);
  assert.equal(filing.xml, null);
});

/* ----------------------------------- SD ----------------------------------- */

const sdInput = (patch: Partial<SdInput> = {}): SdInput => ({
  group: 1,
  valueMinor: 5_000_000, // 50 000 zł
  priorFromSamePersonMinor: 0,
  priorTaxPaidMinor: 0,
  acquisitionDate: "2026-03-02",
  acquirerName: "Jan Kowalski",
  acquirerPesel: "44051401359",
  acquirerNip: null,
  taxOfficeCode: "0610",
  closestFamily: false,
  moneyDocumentedByTransfer: false,
  isMoneyGift: false,
  ...patch,
});

test("SD: skala grupy I — 355 zł + 5% nadwyżki ponad 11 833 zł", () => {
  // nadwyżka ponad kwotę wolną: 50 000 - 36 120 = 13 880 zł
  // podatek: 355 + 5% x (13 880 - 11 833) = 355 + 102,35 = 457,35 -> 457 zł
  const c = computeSd(sdInput());
  assert.equal(c.excessMinor, 1_388_000);
  assert.equal(c.taxMinor, 45_700);
  assert.equal(sdTaxForExcess(1, 0), 0);
  assert.equal(sdTaxForExcess(3, 1_183_300), 142_000); // 12% x 11 833 = 1 419,96 -> 1 420 zł
});

test("SD: nabycie do kwoty wolnej bez podatku; kumulacja 5 lat od tej samej osoby", () => {
  const free = computeSd(sdInput({ valueMinor: 3_612_000 }));
  assert.equal(free.taxMinor, 0);
  // wcześniej 30 000 zł + teraz 10 000 zł: łącznie 40 000, nadwyżka 3 880, 3% = 116,40 -> 116 zł
  const cumulated = computeSd(
    sdInput({ valueMinor: 1_000_000, priorFromSamePersonMinor: 3_000_000 }),
  );
  assert.equal(cumulated.combinedValueMinor, 4_000_000);
  assert.equal(cumulated.taxMinor, 11_600);
});

test("SD: zwolnienie art. 4a tylko z warunkami; darowizna pieniężna bez przelewu bez zwolnienia", () => {
  const exempt = computeSd(sdInput({ closestFamily: true, valueMinor: 50_000_000 }));
  assert.equal(exempt.art4aExempt, true);
  assert.equal(exempt.taxMinor, 0);
  const moneyNoProof = computeSd(
    sdInput({ closestFamily: true, isMoneyGift: true, moneyDocumentedByTransfer: false }),
  );
  assert.equal(moneyNoProof.art4aExempt, false);
  assert.ok(moneyNoProof.taxMinor > 0);
  const moneyProof = computeSd(
    sdInput({ closestFamily: true, isMoneyGift: true, moneyDocumentedByTransfer: true }),
  );
  assert.equal(moneyProof.art4aExempt, true);
});

test("SD: terminy SD-Z2 (6 mies.) i SD-3 (1 mies.) oraz dokumenty", () => {
  const c = computeSd(sdInput());
  assert.equal(c.sdZ2Deadline, "2026-09-02");
  assert.equal(c.sd3Deadline, "2026-04-02");
  const z2 = generateSdZ2(sdInput({ closestFamily: true }));
  assert.equal(z2.validation.ok, true);
  assert.match(z2.xml ?? "", /SD-Z2/);
  assert.equal(z2.deadline?.date, "2026-09-02");
  const s3 = generateSd3(sdInput());
  assert.equal(s3.deadline?.date, "2026-04-02");
  assert.match(s3.xml ?? "", /<P_Podatek>457<\/P_Podatek>/);
});

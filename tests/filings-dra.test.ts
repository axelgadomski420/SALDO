import assert from "node:assert/strict";
import { test } from "node:test";

import {
  aggregateDra,
  draDeadline,
  draIdentifier,
  generateDra,
  validateDra,
  type DraInput,
  type DraInsuredInput,
} from "../src/domain/filings/zus-dra.ts";

const insured = (patch: Partial<DraInsuredInput> = {}): DraInsuredInput => ({
  lastName: "Kowalski",
  firstName: "Jan",
  pesel: "44051401359",
  nip: null,
  birthDate: "1944-05-14",
  titleCode: "011000",
  workingTimeFraction: "1/1",
  pensionDisabilityBaseMinor: 800_000,
  pensionEmployeeMinor: 78_080,
  pensionEmployerMinor: 78_080,
  disabilityEmployeeMinor: 12_000,
  disabilityEmployerMinor: 52_000,
  sicknessBaseMinor: 800_000,
  sicknessMinor: 19_600,
  accidentBaseMinor: 800_000,
  accidentMinor: 13_360,
  healthBaseMinor: 689_720,
  healthMinor: 62_075,
  benefits: [],
  healthOnly: false,
  ...patch,
});

const draInput = (patch: Partial<DraInput> = {}): DraInput => ({
  payer: {
    nip: "5261040828",
    naturalPerson: false,
    fullName: "Firma Testowa sp. z o.o.",
    firstName: null,
    lastName: null,
    pesel: null,
    birthDate: null,
    regon: "123456789",
    shortName: "Firma Testowa",
    documentType: null,
    documentNumber: null,
  },
  year: 2026,
  month: 1,
  declarationNumber: 1,
  paymentTerm: 3,
  accidentRateBps: 167,
  insured: [insured()],
  selfOnly: null,
  controlTotalMinor: null,
  labourFundMinor: 16_908,
  fgspMinor: 690,
  filledAt: "2026-02-10",
  ...patch,
});

test("DRA: agregacja sum z raportów imiennych", () => {
  const totals = aggregateDra(draInput({ insured: [insured(), insured()] }));
  assert.equal(totals.insuredCount, 2);
  assert.equal(totals.pensionMinor, 2 * (78_080 + 78_080));
  assert.equal(totals.disabilityMinor, 2 * (12_000 + 52_000));
  assert.equal(totals.socialTotalMinor, 2 * (156_160 + 64_000 + 19_600 + 13_360));
  assert.equal(totals.healthMinor, 2 * 62_075);
  assert.equal(
    totals.grandTotalMinor,
    totals.socialTotalMinor + totals.healthMinor + 16_908 + 690,
  );
});

test("DRA: identyfikator deklaracji pierwotnej i korekty", () => {
  assert.equal(draIdentifier(1, 2026, 1), "01012026");
  assert.equal(draIdentifier(2, 2026, 1), "02012026");
  assert.equal(draIdentifier(1, 2026, 12), "01122026");
});

test("DRA: termin ustawowy 20. dzień następnego miesiąca", () => {
  // 20.02.2026 to piątek — bez przesunięcia.
  assert.equal(draDeadline(2026, 1, 3), "2026-02-20");
  // termin 5. dla okresu grudniowego: 05.01.2027 (wtorek).
  assert.equal(draDeadline(2026, 12, 1), "2027-01-05");
});

test("DRA: XML zawiera DRA, RCA i sumy; korekta ma numer 2", () => {
  const filing = generateDra(draInput());
  assert.equal(filing.validation.ok, true);
  assert.ok(filing.xml);
  assert.match(filing.xml, /<KEDU wersja_schemy="5\.0">/);
  assert.match(filing.xml, /<ZUSDRA>/);
  assert.match(filing.xml, /<ZUSRCA>/);
  assert.match(filing.xml, /01012026/);
  assert.equal(filing.deadline?.kind, "statutory");

  const correction = generateDra(draInput({ declarationNumber: 2 }));
  assert.match(correction.xml ?? "", /02012026/);
  assert.match(correction.notePl, /Korekta/);
});

test("DRA: osoba tylko zdrowotna trafia do RZA, nie RCA; świadczenia do RSA", () => {
  const filing = generateDra(
    draInput({
      insured: [
        insured({
          healthOnly: true,
          benefits: [
            { code: "311", periodFrom: "2026-01-05", periodTo: "2026-01-09", days: 5, amountMinor: 20_000 },
          ],
        }),
      ],
    }),
  );
  assert.equal(filing.validation.ok, true);
  assert.match(filing.xml ?? "", /<ZUSRZA>/);
  assert.match(filing.xml ?? "", /<ZUSRSA>/);
  assert.doesNotMatch(filing.xml ?? "", /<ZUSRCA>/);
});

test("DRA: niezgodna suma kontrolna blokuje dokument", () => {
  const totals = aggregateDra(draInput());
  const filing = generateDra(draInput({ controlTotalMinor: totals.grandTotalMinor + 100 }));
  assert.equal(filing.validation.ok, false);
  assert.equal(filing.xml, null);
  const ok = generateDra(draInput({ controlTotalMinor: totals.grandTotalMinor }));
  assert.equal(ok.validation.ok, true);
});

test("DRA: walidacja PESEL, kodu tytułu i pustej listy ubezpieczonych", () => {
  const badPesel = validateDra(draInput({ insured: [insured({ pesel: "12345678901" })] }));
  assert.equal(badPesel.ok, false);
  const badTitle = validateDra(draInput({ insured: [insured({ titleCode: "0110" })] }));
  assert.equal(badTitle.ok, false);
  const empty = validateDra(draInput({ insured: [] }));
  assert.equal(empty.ok, false);
  const badBenefit = validateDra(
    draInput({
      insured: [
        insured({
          benefits: [
            { code: "311", periodFrom: "2026-01-10", periodTo: "2026-01-05", days: 1, amountMinor: 100 },
          ],
        }),
      ],
    }),
  );
  assert.equal(badBenefit.ok, false);
});

test("DRA: płatnik tylko za siebie — blok XI deklaracji dochodu", () => {
  const filing = generateDra(
    draInput({
      insured: [],
      selfOnly: {
        titleCode: "051000",
        incomeBaseMinor: 520_000,
        healthBaseMinor: 520_000,
        declaredIncomeMinor: null,
      },
    }),
  );
  assert.equal(filing.validation.ok, true);
  assert.match(filing.xml ?? "", /<XI>/);
});

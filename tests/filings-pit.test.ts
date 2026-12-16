import assert from "node:assert/strict";
import { test } from "node:test";

import {
  generatePit11,
  generatePit4r,
  pit11RowIncomeMinor,
  pit4rMatchesPit11,
  pit4rTotalMinor,
  validatePit11,
  validatePit4r,
  type Pit11Input,
  type Pit4rInput,
} from "../src/domain/filings/pit-payer.ts";
import type { AddressData } from "../src/domain/filings/common.ts";

const address: AddressData = {
  countryCode: "PL",
  voivodeship: "mazowieckie",
  county: "Warszawa",
  commune: "Warszawa",
  postalCode: "00-001",
  city: "Warszawa",
  street: "Testowa",
  houseNumber: "1",
  flatNumber: null,
};

const pit11Input = (patch: Partial<Pit11Input> = {}): Pit11Input => ({
  payer: {
    nip: "5261040828",
    naturalPerson: false,
    fullName: "Firma Testowa sp. z o.o.",
    firstName: null,
    lastName: null,
    pesel: null,
    birthDate: null,
    regon: "123456789",
    address,
  },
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
    taxOfficeName: "Urząd Skarbowy Warszawa",
  },
  year: 2026,
  purpose: 1,
  taxOfficeCode: "1471",
  rows: [
    {
      source: "employment",
      revenueMinor: 9_600_000,
      kupMinor: 300_000,
      exemptRevenueMinor: 0,
      advanceMinor: 816_000,
    },
  ],
  socialDeductibleMinor: 1_200_000,
  healthDeductibleMinor: 0,
  youthExemptionUsed: false,
  ...patch,
});

test("PIT-11: dochód liczony jako przychód minus KUP, kwoty w pełnych złotych", () => {
  const row = pit11Input().rows[0];
  assert.equal(pit11RowIncomeMinor(row), 9_300_000);
  const filing = generatePit11(pit11Input());
  assert.equal(filing.validation.ok, true);
  assert.match(filing.xml ?? "", /<P_29>96000<\/P_29>/);
  assert.match(filing.xml ?? "", /<P_31>93000<\/P_31>/);
  assert.match(filing.xml ?? "", /<P_33>8160<\/P_33>/);
  assert.match(filing.xml ?? "", /<P_70>12000<\/P_70>/);
  assert.equal(filing.deadline?.date, "2027-02-01"); // 31.01.2027 to niedziela -> poniedziałek
  assert.equal(filing.schema.variant, 29);
});

test("PIT-11: zaokrąglenie do pełnych złotych wg art. 63 Ordynacji", () => {
  const filing = generatePit11(
    pit11Input({
      rows: [
        {
          source: "activity",
          revenueMinor: 100_050, // 1000,50 zł -> 1001 zł
          kupMinor: 20_000,
          exemptRevenueMinor: 0,
          advanceMinor: 5_049, // 50,49 zł -> 50 zł
        },
      ],
    }),
  );
  assert.equal(filing.validation.ok, true);
  assert.match(filing.xml ?? "", /<P_53>1001<\/P_53>/);
  assert.match(filing.xml ?? "", /<P_57>50<\/P_57>/);
});

test("PIT-11: walidacja — KUP powyżej przychodu, duplikat źródła, zły PESEL", () => {
  const kup = validatePit11(
    pit11Input({
      rows: [
        { source: "employment", revenueMinor: 100, kupMinor: 200, exemptRevenueMinor: 0, advanceMinor: 0 },
      ],
    }),
  );
  assert.equal(kup.ok, false);
  const dup = validatePit11(
    pit11Input({
      rows: [
        { source: "employment", revenueMinor: 100, kupMinor: 0, exemptRevenueMinor: 0, advanceMinor: 0 },
        { source: "employment", revenueMinor: 100, kupMinor: 0, exemptRevenueMinor: 0, advanceMinor: 0 },
      ],
    }),
  );
  assert.equal(dup.ok, false);
  const pesel = validatePit11(
    pit11Input({
      taxpayer: { ...pit11Input().taxpayer, pesel: "44051401358" },
    }),
  );
  assert.equal(pesel.ok, false);
  const empty = generatePit11(pit11Input({ rows: [] }));
  assert.equal(empty.xml, null);
});

const pit4rInput = (patch: Partial<Pit4rInput> = {}): Pit4rInput => ({
  payer: { ...pit11Input().payer },
  year: 2026,
  purpose: 1,
  taxOfficeCode: "1471",
  months: [
    { month: 1, taxpayerCount: 3, advancesMinor: 100_000, payerRemunerationMinor: 600 },
    { month: 2, taxpayerCount: 3, advancesMinor: 100_000, payerRemunerationMinor: 600 },
  ],
  ...patch,
});

test("PIT-4R: suma roczna po odjęciu wynagrodzenia płatnika", () => {
  assert.equal(pit4rTotalMinor(pit4rInput()), 2 * 99_400);
  const filing = generatePit4r(pit4rInput());
  assert.equal(filing.validation.ok, true);
  assert.match(filing.xml ?? "", /<P_31>994<\/P_31>/);
  assert.match(filing.xml ?? "", /<P_76>1988<\/P_76>/);
  assert.equal(filing.deadline?.date, "2027-02-01");
});

test("PIT-4R: walidacja — wynagrodzenie powyżej zaliczek, duplikat miesiąca", () => {
  const bad = validatePit4r(
    pit4rInput({
      months: [{ month: 1, taxpayerCount: 1, advancesMinor: 100, payerRemunerationMinor: 200 }],
    }),
  );
  assert.equal(bad.ok, false);
  const dup = validatePit4r(
    pit4rInput({
      months: [
        { month: 1, taxpayerCount: 1, advancesMinor: 100, payerRemunerationMinor: 0 },
        { month: 1, taxpayerCount: 1, advancesMinor: 100, payerRemunerationMinor: 0 },
      ],
    }),
  );
  assert.equal(dup.ok, false);
});

test("PIT-4R vs PIT-11: zgodność sum zaliczek", () => {
  const pit4r = pit4rInput();
  assert.equal(pit4rMatchesPit11(pit4r, [120_000, 80_000]), true);
  assert.equal(pit4rMatchesPit11(pit4r, [120_000, 79_000]), false);
});

import assert from "node:assert/strict";
import test from "node:test";

import { validatePaymentPackage } from "../src/domain/autonomy.ts";
import {
  buildKsefPaymentMarking,
  crc8Hex,
  isValidCollectiveIdentifier,
  isValidKsefNumber,
  ksefIdentifierSellerNip,
  type KsefMarkedInvoice,
} from "../src/domain/ksefPayments.ts";
import { KsefClient } from "../src/server/ksef/client.ts";

// Test identifiers: structurally real (valid NIP segments and CRC-8
// checksums computed with the MF algorithm), generated for tests only.
const SELLER = "8567346215";
const OTHER_SELLER = "5261040828";
const KN1 = "8567346215-20270115-0100001AF629-6A";
const KN2 = "8567346215-20270120-0200002BC730-39";
const KN3 = "8567346215-20270202-0300003CD841-82";
const KN4 = "8567346215-20270210-0400004DE952-30";
const IZ1 = "8567346215-IZ202701-65ED02180000-DD";
const OTHER_KN = "5261040828-20270115-0100001AF629-13";
// The Ministry of Finance's own published examples.
const MF_KSEF_NUMBER = "5265877635-20250826-0100001AF629-AF";
const MF_COLLECTIVE = "1111111111-IZ202607-65ED02180000-E7";

function invoice(
  overrides: Partial<KsefMarkedInvoice> = {},
): KsefMarkedInvoice {
  return {
    number: "FV/2027/1",
    sellerNip: SELLER,
    ksefNumber: KN1,
    source: "ksef",
    ...overrides,
  };
}

test("identifier formats and CRC-8 checksums follow the MF specification", () => {
  assert.equal(isValidKsefNumber(MF_KSEF_NUMBER), true);
  assert.equal(isValidCollectiveIdentifier(MF_COLLECTIVE), true);
  assert.equal(isValidKsefNumber(KN1), true);
  assert.equal(isValidCollectiveIdentifier(IZ1), true);
  // Tampered checksum, wrong shape and swapped kinds are rejected.
  assert.equal(isValidKsefNumber("8567346215-20270115-0100001AF629-6B"), false);
  assert.equal(isValidCollectiveIdentifier("8567346215-IZ202701-65ED02180000-DE"), false);
  assert.equal(isValidKsefNumber(IZ1), false);
  assert.equal(isValidCollectiveIdentifier(KN1), false);
  assert.equal(isValidKsefNumber("FV/2027/1"), false);
  assert.equal(isValidKsefNumber(""), false);
  assert.equal(ksefIdentifierSellerNip(KN1), SELLER);
  assert.equal(ksefIdentifierSellerNip(IZ1), SELLER);
  assert.equal(ksefIdentifierSellerNip("garbage"), null);
  // CRC-8 of the MF collective-identifier example body.
  assert.equal(crc8Hex("1111111111-IZ202607-65ED02180000"), "E7");
});

test("single KSeF invoice: title is its KSeF number (art. 108g)", () => {
  const result = buildKsefPaymentMarking({
    paymentDate: "2027-01-15",
    kind: "standard",
    invoices: [invoice()],
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.markingRequired, true);
  assert.equal(result.identifierKind, "ksef-number");
  assert.equal(result.identifier, KN1);
  assert.equal(result.title, KN1);
  assert.equal(result.mppInvoiceField, null);
});

test("single KSeF invoice in MPP: KSeF number fills the invoice-number field", () => {
  const result = buildKsefPaymentMarking({
    paymentDate: "2027-01-15",
    kind: "mpp",
    invoices: [invoice()],
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.mppInvoiceField, KN1);
  assert.equal(result.title, KN1);
});

test("several invoices of one seller: consecutive KSeF numbers fit the title", () => {
  const two = buildKsefPaymentMarking({
    paymentDate: "2027-02-01",
    kind: "standard",
    invoices: [
      invoice(),
      invoice({ number: "FV/2027/2", ksefNumber: KN2 }),
    ],
  });
  assert.equal(two.ok, true);
  if (!two.ok) return;
  assert.equal(two.identifierKind, "ksef-number-list");
  assert.equal(two.title, `${KN1}, ${KN2}`);

  const three = buildKsefPaymentMarking({
    paymentDate: "2027-02-01",
    kind: "standard",
    invoices: [
      invoice(),
      invoice({ number: "FV/2027/2", ksefNumber: KN2 }),
      invoice({ number: "FV/2027/3", ksefNumber: KN3 }),
    ],
  });
  assert.equal(three.ok, true);
  if (!three.ok) return;
  assert.equal(three.title, `${KN1}, ${KN2}, ${KN3}`);
  assert.ok(three.title.length <= 140);
});

test("four invoices without a collective identifier are blocked; with one they pass", () => {
  const invoices = [
    invoice(),
    invoice({ number: "FV/2027/2", ksefNumber: KN2 }),
    invoice({ number: "FV/2027/3", ksefNumber: KN3 }),
    invoice({ number: "FV/2027/4", ksefNumber: KN4 }),
  ];
  const blocked = buildKsefPaymentMarking({
    paymentDate: "2027-02-10",
    kind: "standard",
    invoices,
  });
  assert.equal(blocked.ok, false);
  if (blocked.ok) return;
  assert.match(blocked.errors.join(" "), /identyfikator zbiorczy/);
  assert.match(blocked.errors.join(" "), /FV\/2027\/4/);

  const withIz = buildKsefPaymentMarking({
    paymentDate: "2027-02-10",
    kind: "standard",
    invoices,
    collectiveIdentifier: IZ1,
  });
  assert.equal(withIz.ok, true);
  if (!withIz.ok) return;
  assert.equal(withIz.identifierKind, "collective-identifier");
  assert.equal(withIz.title, IZ1);
});

test("collective MPP requires the collective identifier (art. 108a ust. 3c pkt 2)", () => {
  const invoices = [
    invoice(),
    invoice({ number: "FV/2027/2", ksefNumber: KN2 }),
  ];
  const blocked = buildKsefPaymentMarking({
    paymentDate: "2027-02-01",
    kind: "mpp",
    invoices,
  });
  assert.equal(blocked.ok, false);
  if (blocked.ok) return;
  assert.match(blocked.errors.join(" "), /MPP/);
  assert.match(blocked.errors.join(" "), /FV\/2027\/1/);
  assert.match(blocked.errors.join(" "), /FV\/2027\/2/);

  const withIz = buildKsefPaymentMarking({
    paymentDate: "2027-02-01",
    kind: "mpp",
    invoices,
    collectiveIdentifier: IZ1,
  });
  assert.equal(withIz.ok, true);
  if (!withIz.ok) return;
  assert.equal(withIz.mppInvoiceField, IZ1);
  assert.equal(withIz.title, IZ1);
});

test("missing KSeF number blocks the package and names the invoice", () => {
  const missing = buildKsefPaymentMarking({
    paymentDate: "2027-01-20",
    kind: "standard",
    invoices: [invoice({ ksefNumber: null })],
  });
  assert.equal(missing.ok, false);
  if (missing.ok) return;
  assert.match(missing.errors.join(" "), /Faktura FV\/2027\/1: brak numeru KSeF/);

  const offline = buildKsefPaymentMarking({
    paymentDate: "2027-01-20",
    kind: "standard",
    invoices: [invoice({ source: "offline", ksefNumber: null })],
  });
  assert.equal(offline.ok, false);
  if (offline.ok) return;
  assert.match(offline.errors.join(" "), /faktura offline nie ma jeszcze numeru KSeF/);
  assert.match(offline.errors.join(" "), /FV\/2027\/1/);
});

test("invalid or foreign identifiers block the package", () => {
  const badChecksum = buildKsefPaymentMarking({
    paymentDate: "2027-01-20",
    kind: "standard",
    invoices: [invoice({ ksefNumber: "8567346215-20270115-0100001AF629-00" })],
  });
  assert.equal(badChecksum.ok, false);

  const foreignNumber = buildKsefPaymentMarking({
    paymentDate: "2027-01-20",
    kind: "standard",
    invoices: [invoice({ ksefNumber: OTHER_KN })],
  });
  assert.equal(foreignNumber.ok, false);
  if (foreignNumber.ok) return;
  assert.match(foreignNumber.errors.join(" "), /innego sprzedawcę/);

  const mixedSellers = buildKsefPaymentMarking({
    paymentDate: "2027-01-20",
    kind: "standard",
    invoices: [
      invoice(),
      invoice({
        number: "FV/2027/9",
        sellerNip: OTHER_SELLER,
        ksefNumber: OTHER_KN,
      }),
    ],
  });
  assert.equal(mixedSellers.ok, false);
  if (mixedSellers.ok) return;
  assert.match(mixedSellers.errors.join(" "), /różnych sprzedawców/);

  const foreignIzBody = `${OTHER_SELLER}-IZ202701-65ED02180000`;
  const foreignIz = `${foreignIzBody}-${crc8Hex(foreignIzBody)}`;
  const wrongIz = buildKsefPaymentMarking({
    paymentDate: "2027-02-01",
    kind: "standard",
    invoices: [
      invoice(),
      invoice({ number: "FV/2027/2", ksefNumber: KN2 }),
    ],
    collectiveIdentifier: foreignIz,
  });
  assert.equal(wrongIz.ok, false);
  if (wrongIz.ok) return;
  assert.match(wrongIz.errors.join(" "), /został nadany dla sprzedawcy/);
});

test("before 2027 marking is voluntary: complete data is used, gaps do not block", () => {
  const complete = buildKsefPaymentMarking({
    paymentDate: "2026-12-30",
    kind: "standard",
    invoices: [invoice()],
  });
  assert.equal(complete.ok, true);
  if (!complete.ok) return;
  assert.equal(complete.markingRequired, false);
  assert.equal(complete.title, KN1);

  const incomplete = buildKsefPaymentMarking({
    paymentDate: "2026-12-30",
    kind: "standard",
    invoices: [invoice({ ksefNumber: null })],
  });
  assert.equal(incomplete.ok, true);
  if (!incomplete.ok) return;
  assert.equal(incomplete.title, "");
  assert.match(incomplete.notes.join(" "), /dobrowolne/);
});

test("unknown payment date fails closed for KSeF invoices; outside invoices need no marking", () => {
  const unknownDate = buildKsefPaymentMarking({
    paymentDate: null,
    kind: "standard",
    invoices: [invoice({ ksefNumber: null })],
  });
  assert.equal(unknownDate.ok, false);

  const outside = buildKsefPaymentMarking({
    paymentDate: "2027-03-01",
    kind: "standard",
    invoices: [invoice({ source: "outside", ksefNumber: null })],
  });
  assert.equal(outside.ok, true);
  if (!outside.ok) return;
  assert.equal(outside.markingRequired, false);
  assert.equal(outside.identifierKind, "invoice-numbers");
});

test("payment package validation generates the KSeF title and blocks incomplete packages", () => {
  const base = {
    recipientName: "Dostawca Sp. z o.o.",
    recipientNip: SELLER,
    iban: "PL61 1090 1014 0000 0712 1981 2874",
    amountMinor: 12345,
  };
  const ok = validatePaymentPackage({
    ...base,
    title: "",
    paymentDate: "2027-01-15",
    invoices: [
      { number: "FV/2027/1", sellerNip: SELLER, ksefNumber: KN1, source: "ksef" },
    ],
  });
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.equal(ok.value.title, KN1);
  assert.equal(ok.value.ksefIdentifier, KN1);
  assert.equal(ok.value.ksefIdentifierKind, "ksef-number");
  assert.equal(ok.value.paymentKind, "standard");

  const blocked = validatePaymentPackage({
    ...base,
    title: "Zapłata",
    paymentDate: "2027-01-15",
    invoices: [
      { number: "FV/2027/1", sellerNip: SELLER, ksefNumber: null, source: "ksef" },
    ],
  });
  assert.equal(blocked.ok, false);
  if (blocked.ok) return;
  assert.match(blocked.errors.ksef ?? "", /Faktura FV\/2027\/1: brak numeru KSeF/);

  const blockedMpp = validatePaymentPackage({
    ...base,
    title: "Zapłata",
    paymentKind: "mpp",
    paymentDate: "2027-02-01",
    invoices: [
      { number: "FV/2027/1", sellerNip: SELLER, ksefNumber: KN1, source: "ksef" },
      { number: "FV/2027/2", sellerNip: SELLER, ksefNumber: KN2, source: "ksef" },
    ],
  });
  assert.equal(blockedMpp.ok, false);
  if (blockedMpp.ok) return;
  assert.match(blockedMpp.errors.ksef ?? "", /identyfikatora zbiorczego/);

  const mppWithIz = validatePaymentPackage({
    ...base,
    title: "",
    paymentKind: "mpp",
    paymentDate: "2027-02-01",
    collectiveIdentifier: IZ1,
    invoices: [
      { number: "FV/2027/1", sellerNip: SELLER, ksefNumber: KN1, source: "ksef" },
      { number: "FV/2027/2", sellerNip: SELLER, ksefNumber: KN2, source: "ksef" },
    ],
  });
  assert.equal(mppWithIz.ok, true);
  if (!mppWithIz.ok) return;
  assert.equal(mppWithIz.value.title, IZ1);
  assert.equal(mppWithIz.value.mppInvoiceField, IZ1);

  // Packages without invoice data keep the previous behaviour.
  const classic = validatePaymentPackage({
    ...base,
    title: "Zapłata za FV/2026/1",
  });
  assert.equal(classic.ok, true);
  if (!classic.ok) return;
  assert.equal(classic.value.title, "Zapłata za FV/2026/1");
  assert.equal(classic.value.ksefIdentifier, null);
});

test("KSeF client generates and decodes collective identifiers", async () => {
  const calls: { url: string; body: unknown }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      body: init.body ? JSON.parse(init.body as string) : null,
    });
    if (url.endsWith("/collective-identifiers")) {
      return new Response(
        JSON.stringify({ collectiveIdentifierNumber: IZ1 }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({
        continuationToken: null,
        invoices: [
          { collectiveIdentifierNumber: IZ1, ksefNumber: KN1 },
          { collectiveIdentifierNumber: IZ1, ksefNumber: KN2 },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
  const client = new KsefClient({ environment: "test", fetchFn });

  const generated = await client.generateCollectiveIdentifier("token", [
    { ksefNumber: KN1, payment: { amount: 100, currency: "PLN" } },
    { ksefNumber: KN2 },
  ]);
  assert.equal(generated.collectiveIdentifierNumber, IZ1);
  assert.equal(
    calls[0].url,
    "https://api-test.ksef.mf.gov.pl/v2/collective-identifiers",
  );
  assert.deepEqual(calls[0].body, {
    invoices: [
      { ksefNumber: KN1, payment: { amount: 100, currency: "PLN" } },
      { ksefNumber: KN2 },
    ],
  });

  const decoded = await client.getCollectiveIdentifierInvoices("token", [IZ1]);
  assert.deepEqual(
    decoded.invoices.map((entry) => entry.ksefNumber),
    [KN1, KN2],
  );
  assert.match(calls[1].url, /\/collective-identifiers\/invoices/);
  assert.deepEqual(calls[1].body, { collectiveIdentifierNumbers: [IZ1] });
});

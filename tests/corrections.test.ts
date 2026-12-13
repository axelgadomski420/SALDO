import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AUTONOMY_ACTIONS,
  EXECUTABLE_ACTIONS,
  simulateImpact,
} from "../src/domain/autonomy.ts";
import {
  computeCorrection,
  correctionSettlementDate,
  generateCorrectionFa3Xml,
  sendDecision,
  validateCorrectionLines,
  type InvoiceLineInput,
  type SalesInvoiceInput,
} from "../src/domain/invoices.ts";
import {
  linesBalanced,
  purchaseCorrectionProposal,
  salesCorrectionProposal,
} from "../src/domain/posting.ts";
import { parseFaPurchaseInvoice } from "../src/domain/tax/calculations.ts";

const before: InvoiceLineInput[] = [
  { name: "Towar A", unit: "szt.", quantityMilli: 2000, unitNetMinor: 100000, vatRate: "23" },
  { name: "Usługa B", unit: "szt.", quantityMilli: 1000, unitNetMinor: 50000, vatRate: "8" },
];

test("correction in minus: signed differences per rate, not after-state", () => {
  const after: InvoiceLineInput[] = [
    { name: "Towar A", unit: "szt.", quantityMilli: 1000, unitNetMinor: 100000, vatRate: "23" },
    { name: "Usługa B", unit: "szt.", quantityMilli: 1000, unitNetMinor: 50000, vatRate: "8" },
  ];
  const computed = computeCorrection(before, after);
  assert.equal(computed.direction, "in_minus");
  assert.equal(computed.netMinor, -100000);
  assert.equal(computed.vatMinor, -23000);
  assert.equal(computed.grossMinor, -123000);
  assert.deepEqual(computed.summaries, [
    { vatRate: "23", netMinor: -100000, vatMinor: -23000 },
  ]);
});

test("correction to zero carries negative differences equal to the original", () => {
  const after = before.map((line) => ({ ...line, quantityMilli: 0 }));
  const computed = computeCorrection(before, after);
  assert.equal(computed.after.grossMinor, 0);
  assert.equal(computed.grossMinor, -computed.before.grossMinor);
  assert.equal(computed.direction, "in_minus");
});

test("correction in plus and rate change produce mixed signed summaries", () => {
  const after: InvoiceLineInput[] = [
    { name: "Towar A", unit: "szt.", quantityMilli: 2000, unitNetMinor: 100000, vatRate: "8" },
    { name: "Usługa B", unit: "szt.", quantityMilli: 2000, unitNetMinor: 50000, vatRate: "8" },
  ];
  const computed = computeCorrection(before, after);
  // 23% group disappears (-2000 net / -460 VAT), 8% grows.
  const byRate = new Map(computed.summaries.map((s) => [s.vatRate, s]));
  assert.equal(byRate.get("23")?.netMinor, -200000);
  assert.equal(byRate.get("23")?.vatMinor, -46000);
  assert.equal(byRate.get("8")?.netMinor, 250000);
  assert.equal(computed.direction, "mixed");
});

test("formal correction has zero difference", () => {
  const computed = computeCorrection(before, before);
  assert.equal(computed.direction, "formal");
  assert.equal(computed.grossMinor, 0);
  assert.deepEqual(computed.summaries, []);
});

test("validateCorrectionLines allows zero, rejects negatives", () => {
  const ok = validateCorrectionLines([
    { name: "A", unit: "szt.", quantityMilli: 0, unitNetMinor: 100, vatRate: "23" },
  ]);
  assert.equal(ok.ok, true);
  const bad = validateCorrectionLines([
    { name: "A", unit: "szt.", quantityMilli: -1000, unitNetMinor: 100, vatRate: "23" },
  ]);
  assert.equal(bad.ok, false);
});

const invoiceInput: SalesInvoiceInput & { number: string } = {
  number: "KOR/2026/1",
  sellerName: "SALDO Test Sp. z o.o.",
  sellerNip: "5261040828",
  sellerAddressLine1: "ul. Przykładowa 1",
  sellerAddressLine2: "00-001 Warszawa",
  buyerName: "Nabywca Sp. z o.o.",
  buyerNip: "1234567883",
  buyerAddressLine1: "ul. Kupiecka 5",
  buyerAddressLine2: null,
  issueDate: "2026-12-20",
  saleDate: "2026-12-10",
  paymentDueDate: null,
  currency: "PLN",
  fxRateMicro: null,
  exemptionBasis: null,
  lines: [
    { name: "Towar A", unit: "szt.", quantityMilli: 1000, unitNetMinor: 100000, vatRate: "23" },
    { name: "Usługa B", unit: "szt.", quantityMilli: 1000, unitNetMinor: 50000, vatRate: "8" },
  ],
};

test("FA(3) KOR XML: RodzajFaktury, DaneFaKorygowanej, differences, StanPrzed", () => {
  const xml = generateCorrectionFa3Xml(
    invoiceInput,
    {
      reason: "Zwrot 1 szt. towaru A",
      typKorekty: 2,
      correctedNumber: "FV/2026/7",
      correctedIssueDate: "2026-12-12",
      correctedKsefNumber: "5261040828-20261212-ABCDEF-123456-78",
      beforeLines: before,
    },
    new Date("2026-12-20T10:00:00Z"),
  );
  assert.match(xml, /<RodzajFaktury>KOR<\/RodzajFaktury>/);
  assert.match(xml, /<PrzyczynaKorekty>Zwrot 1 szt\. towaru A<\/PrzyczynaKorekty>/);
  assert.match(xml, /<TypKorekty>2<\/TypKorekty>/);
  assert.match(xml, /<DataWystFaKorygowanej>2026-12-12<\/DataWystFaKorygowanej>/);
  assert.match(xml, /<NrFaKorygowanej>FV\/2026\/7<\/NrFaKorygowanej>/);
  assert.match(xml, /<NrKSeF>1<\/NrKSeF>/);
  assert.match(
    xml,
    /<NrKSeFFaKorygowanej>5261040828-20261212-ABCDEF-123456-78<\/NrKSeFFaKorygowanej>/,
  );
  assert.doesNotMatch(xml, /NrKSeFN/);
  // Differences: P_13_1 -1000.00, P_14_1 -230.00, P_15 -1230.00
  assert.match(xml, /<P_13_1>-1000\.00<\/P_13_1>/);
  assert.match(xml, /<P_14_1>-230\.00<\/P_14_1>/);
  assert.match(xml, /<P_15>-1230\.00<\/P_15>/);
  // 8% unchanged: no P_13_2 summary
  assert.doesNotMatch(xml, /P_13_2/);
  // Before rows carry StanPrzed, after rows do not
  assert.equal((xml.match(/<StanPrzed>1<\/StanPrzed>/g) ?? []).length, 2);
  assert.equal((xml.match(/<FaWiersz>/g) ?? []).length, 4);
});

test("FA(3) KOR XML for an original outside KSeF uses NrKSeFN", () => {
  const xml = generateCorrectionFa3Xml(
    invoiceInput,
    {
      reason: "Opust",
      typKorekty: 2,
      correctedNumber: "FV/2025/99",
      correctedIssueDate: "2025-11-03",
      correctedKsefNumber: null,
      beforeLines: before,
    },
    new Date("2026-12-20T10:00:00Z"),
  );
  assert.match(xml, /<NrKSeFN>1<\/NrKSeFN>/);
  assert.doesNotMatch(xml, /NrKSeFFaKorygowanej/);
});

test("formal correction XML omits P_13/P_14 and P_15 is 0.00, Podmiot2K present", () => {
  const xml = generateCorrectionFa3Xml(
    { ...invoiceInput, lines: before, buyerName: "Nabywca Poprawny Sp. z o.o." },
    {
      reason: "Błędna nazwa nabywcy",
      typKorekty: 2,
      correctedNumber: "FV/2026/7",
      correctedIssueDate: "2026-12-12",
      correctedKsefNumber: "5261040828-20261212-ABCDEF-123456-78",
      beforeLines: before,
      buyerBefore: {
        name: "Nabywca Sp. z o.o.",
        nip: "1234567883",
        addressLine1: "ul. Kupiecka 5",
        addressLine2: null,
      },
    },
    new Date("2026-12-20T10:00:00Z"),
  );
  assert.doesNotMatch(xml, /<P_13_/);
  assert.match(xml, /<P_15>0\.00<\/P_15>/);
  assert.match(xml, /<Podmiot2K>/);
  assert.match(xml, /<IDNabywcy>SALDO-KOR<\/IDNabywcy>/);
  assert.doesNotMatch(xml, /<FaWiersz>/);
});

test("VAT settlement date: in minus KSeF vs offline, in plus cause", () => {
  const base = {
    typKorekty: 2 as const,
    issueDate: "2026-12-20",
    originalTaxPointDate: "2026-11-10",
    causeDate: null,
    buyerConfirmationDate: null,
  };
  assert.equal(
    correctionSettlementDate({ ...base, direction: "in_minus", path: "ksef" }),
    "2026-12-20",
  );
  // Offline in minus without buyer confirmation: not settleable yet.
  assert.equal(
    correctionSettlementDate({ ...base, direction: "in_minus", path: "offline" }),
    null,
  );
  assert.equal(
    correctionSettlementDate({
      ...base,
      direction: "in_minus",
      path: "offline",
      buyerConfirmationDate: "2027-01-05",
    }),
    "2027-01-05",
  );
  // In plus, cause existed at original sale (TypKorekty=1): back to
  // the original tax point.
  assert.equal(
    correctionSettlementDate({
      ...base,
      direction: "in_plus",
      typKorekty: 1,
      path: "ksef",
    }),
    "2026-11-10",
  );
  assert.equal(
    correctionSettlementDate({
      ...base,
      direction: "in_plus",
      typKorekty: 3,
      causeDate: "2026-12-01",
      path: "ksef",
    }),
    "2026-12-01",
  );
});

test("offline-issued correction is never resent to KSeF", () => {
  const decision = sendDecision("issued_offline");
  assert.equal(decision.action, "blocked");
});

const purchaseKorXml = `<?xml version="1.0" encoding="UTF-8"?>
<Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/">
<Naglowek><KodFormularza kodSystemowy="FA (3)" wersjaSchemy="1-0E">FA</KodFormularza><WariantFormularza>3</WariantFormularza><DataWytworzeniaFa>2026-12-20T10:00:00Z</DataWytworzeniaFa><SystemInfo>Test</SystemInfo></Naglowek>
<Podmiot1><DaneIdentyfikacyjne><NIP>7791011327</NIP><Nazwa>Dostawca Sp. z o.o.</Nazwa></DaneIdentyfikacyjne><Adres><KodKraju>PL</KodKraju><AdresL1>ul. Dostawcza 1</AdresL1></Adres></Podmiot1>
<Podmiot2><DaneIdentyfikacyjne><NIP>5261040828</NIP><Nazwa>SALDO Test Sp. z o.o.</Nazwa></DaneIdentyfikacyjne><JST>2</JST><GV>2</GV></Podmiot2>
<Fa><KodWaluty>PLN</KodWaluty><P_1>2026-12-20</P_1><P_2>KOR/2026/3</P_2>
<P_13_1>-1000.00</P_13_1><P_14_1>-230.00</P_14_1><P_15>-1230.00</P_15>
<Adnotacje><P_16>2</P_16><P_17>2</P_17><P_18>2</P_18><P_18A>2</P_18A><Zwolnienie><P_19N>1</P_19N></Zwolnienie><NoweSrodkiTransportu><P_22N>1</P_22N></NoweSrodkiTransportu><P_23>2</P_23><PMarzy><P_PMarzyN>1</P_PMarzyN></PMarzy></Adnotacje>
<RodzajFaktury>KOR</RodzajFaktury><PrzyczynaKorekty>Zwrot towaru</PrzyczynaKorekty><TypKorekty>2</TypKorekty>
<DaneFaKorygowanej><DataWystFaKorygowanej>2026-11-15</DataWystFaKorygowanej><NrFaKorygowanej>FV/2026/11/5</NrFaKorygowanej><NrKSeF>1</NrKSeF><NrKSeFFaKorygowanej>7791011327-20261115-ABCDEF-123456-78</NrKSeFFaKorygowanej></DaneFaKorygowanej>
</Fa></Faktura>`;

test("purchase KOR XML is recognized with corrected-invoice linkage", () => {
  const parsed = parseFaPurchaseInvoice(purchaseKorXml);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.value.isCorrection, true);
  assert.equal(parsed.value.invoiceKind, "KOR");
  assert.equal(parsed.value.netMinor, -100000);
  assert.equal(parsed.value.vatMinor, -23000);
  assert.equal(parsed.value.grossMinor, -123000);
  assert.equal(parsed.value.correctionReason, "Zwrot towaru");
  assert.equal(parsed.value.correctionType, 2);
  assert.equal(parsed.value.correctedInvoiceNumber, "FV/2026/11/5");
  assert.equal(parsed.value.correctedIssueDate, "2026-11-15");
  assert.equal(
    parsed.value.correctedKsefNumber,
    "7791011327-20261115-ABCDEF-123456-78",
  );
  assert.equal(parsed.value.correctedCount, 1);
});

test("ordinary purchase invoice is not a correction", () => {
  const parsed = parseFaPurchaseInvoice(
    purchaseKorXml
      .replace("<RodzajFaktury>KOR</RodzajFaktury>", "<RodzajFaktury>VAT</RodzajFaktury>")
      .replaceAll("-1000.00", "1000.00")
      .replaceAll("-230.00", "230.00")
      .replaceAll("-1230.00", "1230.00"),
  );
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.value.isCorrection, false);
});

test("correction posting proposals flip sides for in minus and balance", () => {
  const sales = salesCorrectionProposal({
    invoiceId: "inv-1",
    number: "KOR/2026/1",
    correctedNumber: "FV/2026/7",
    buyerName: "Nabywca",
    buyerNip: "1234567883",
    entryDate: "2026-12-20",
    netMinor: -100000,
    vatMinor: -23000,
    grossMinor: -123000,
    direction: "in_minus",
    status: "accepted",
    xmlDocumentId: null,
    xmlEvidenceId: null,
  });
  assert.equal(sales.sourceType, "sales-correction");
  assert.equal(sales.period, "2026-12");
  assert.equal(linesBalanced(sales.lines), true);
  // Receivables credited (reduction), revenue/VAT debited.
  const byAccount = new Map(sales.lines.map((l) => [l.accountCode, l]));
  assert.equal(byAccount.get("200")?.creditMinor, 123000);

  const purchase = purchaseCorrectionProposal({
    documentId: "doc-1",
    evidenceId: "EV-2026-AAAA-BBBB-CCCC-DDDD",
    invoiceNumber: "KOR/2026/3",
    correctedInvoiceNumber: "FV/2026/11/5",
    sellerName: "Dostawca",
    sellerNip: "7791011327",
    date: "2026-12-20",
    netMinor: -100000,
    vatMinor: -23000,
    grossMinor: -123000,
  });
  assert.equal(purchase.sourceType, "purchase-correction");
  assert.equal(linesBalanced(purchase.lines), true);
  const purchaseByAccount = new Map(purchase.lines.map((l) => [l.accountCode, l]));
  assert.equal(purchaseByAccount.get("201")?.debitMinor, 123000);
});

test("PCAFE: send-correction-ksef is a mandate action with signed simulation", () => {
  assert.ok((AUTONOMY_ACTIONS as readonly string[]).includes("send-correction-ksef"));
  assert.ok(EXECUTABLE_ACTIONS.includes("send-correction-ksef"));
  const simulation = simulateImpact({
    action: "send-correction-ksef",
    amountMinor: 123000,
    signedAmountMinor: -123000,
    freeCashMinor: 500000,
  });
  assert.equal(simulation.receivablesDeltaMinor, -123000);
  assert.equal(simulation.cashDeltaMinor, 0);
});

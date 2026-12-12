import assert from "node:assert/strict";
import { createDecipheriv, randomBytes } from "node:crypto";
import { test } from "node:test";

import {
  computeInvoice,
  formatMinor,
  generateFa3Xml,
  parsePlnToMinor,
  parseQuantityMilli,
  sendDecision,
  statusFromKsefCode,
  validateInvoiceInput,
  type SalesInvoiceInput,
} from "../src/domain/invoices.ts";
import { encryptInvoiceForSession } from "../src/server/ksef/client.ts";

const validInput = {
  sellerName: "SALDO Test Sp. z o.o.",
  sellerNip: "5261040828",
  sellerAddressLine1: "ul. Przykładowa 1",
  sellerAddressLine2: "00-001 Warszawa",
  buyerName: "Nabywca & Syn <Test>",
  buyerNip: "1234567883",
  buyerAddressLine1: "ul. Kupiecka 5",
  buyerAddressLine2: "30-002 Kraków",
  issueDate: "2026-12-12",
  saleDate: "2026-12-10",
  exemptionBasis: "art. 113 ust. 1 ustawy o VAT",
  lines: [
    {
      name: "Usługa konsultingowa",
      unit: "godz.",
      quantityMilli: 1500,
      unitNetMinor: 10000,
      vatRate: "23",
    },
    {
      name: "Szkolenie zwolnione",
      unit: null,
      quantityMilli: 1000,
      unitNetMinor: 5000,
      vatRate: "zw",
    },
    {
      name: "Produkt 8%",
      unit: "szt.",
      quantityMilli: 333,
      unitNetMinor: 999,
      vatRate: "8",
    },
  ],
};

test("VAT computation rounds half-up in grosze, per line and per rate", () => {
  const totals = computeInvoice([
    // 1.5 × 100.00 = 150.00 net, VAT 34.50
    { name: "a", unit: null, quantityMilli: 1500, unitNetMinor: 10000, vatRate: "23" },
    // 0.333 × 9.99 = 3.32667 → 3.33 net; VAT 8% of 3.33 = 0.2664 → 0.27
    { name: "b", unit: null, quantityMilli: 333, unitNetMinor: 999, vatRate: "8" },
    // 1 × 0.01 at 23%: VAT 0.0023 → 0.00
    { name: "c", unit: null, quantityMilli: 1000, unitNetMinor: 1, vatRate: "23" },
    { name: "d", unit: null, quantityMilli: 2000, unitNetMinor: 2500, vatRate: "zw" },
    { name: "e", unit: null, quantityMilli: 1000, unitNetMinor: 1000, vatRate: "0" },
  ]);
  assert.equal(totals.lines[0].netMinor, 15000);
  assert.equal(totals.lines[0].vatMinor, 3450);
  assert.equal(totals.lines[1].netMinor, 333);
  assert.equal(totals.lines[1].vatMinor, 27);
  assert.equal(totals.lines[2].vatMinor, 0);
  const byRate = new Map(totals.summaries.map((s) => [s.vatRate, s]));
  assert.deepEqual(byRate.get("23"), { vatRate: "23", netMinor: 15001, vatMinor: 3450 });
  assert.deepEqual(byRate.get("8"), { vatRate: "8", netMinor: 333, vatMinor: 27 });
  assert.deepEqual(byRate.get("0"), { vatRate: "0", netMinor: 1000, vatMinor: 0 });
  assert.deepEqual(byRate.get("zw"), { vatRate: "zw", netMinor: 5000, vatMinor: 0 });
  assert.equal(totals.grossMinor, totals.netMinor + totals.vatMinor);
});

test("decimal parsing never uses floats", () => {
  assert.equal(parseQuantityMilli("1,5"), 1500);
  assert.equal(parseQuantityMilli("2.250"), 2250);
  assert.equal(parseQuantityMilli("0"), null);
  assert.equal(parseQuantityMilli("1.0001"), null);
  assert.equal(parsePlnToMinor("123,4"), 12340);
  assert.equal(parsePlnToMinor("0.01"), 1);
  assert.equal(parsePlnToMinor("-5"), null);
  assert.equal(formatMinor(12340), "123.40");
  assert.equal(formatMinor(5), "0.05");
});

test("invoice validation enforces NIP checksum, lines and exemption basis", () => {
  const ok = validateInvoiceInput(validInput);
  assert.equal(ok.ok, true);

  const badBuyer = validateInvoiceInput({ ...validInput, buyerNip: "1234567890" });
  assert.equal(badBuyer.ok, false);
  if (!badBuyer.ok) assert.ok(badBuyer.errors.buyerNip);

  const consumer = validateInvoiceInput({ ...validInput, buyerNip: "" });
  assert.equal(consumer.ok, true);
  if (consumer.ok) assert.equal(consumer.value.buyerNip, null);

  const noBasis = validateInvoiceInput({ ...validInput, exemptionBasis: "" });
  assert.equal(noBasis.ok, false);
  if (!noBasis.ok) assert.ok(noBasis.errors.exemptionBasis);

  const empty = validateInvoiceInput({ ...validInput, lines: [] });
  assert.equal(empty.ok, false);

  const badDate = validateInvoiceInput({ ...validInput, issueDate: "2026-02-30" });
  assert.equal(badDate.ok, false);
});

test("FA(3) XML has schema order, summaries, escaping and mandatory blocks", () => {
  const validation = validateInvoiceInput(validInput);
  assert.equal(validation.ok, true);
  if (!validation.ok) return;
  const invoice: SalesInvoiceInput & { number: string } = {
    ...validation.value,
    number: "FV/2026/1",
  };
  const xml = generateFa3Xml(invoice, new Date("2026-12-12T10:00:00Z"));

  assert.ok(xml.includes('<Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/">'));
  assert.ok(xml.includes('<KodFormularza kodSystemowy="FA (3)" wersjaSchemy="1-0E">FA</KodFormularza>'));
  assert.ok(xml.includes("<WariantFormularza>3</WariantFormularza>"));
  // Escaping of buyer name.
  assert.ok(xml.includes("Nabywca &amp; Syn &lt;Test&gt;"));
  // Mandatory FA(3) buyer markers and annotations.
  assert.ok(xml.includes("<JST>2</JST><GV>2</GV>"));
  assert.ok(xml.includes("<P_16>2</P_16>"));
  assert.ok(xml.includes("<P_19>1</P_19><P_19A>art. 113 ust. 1 ustawy o VAT</P_19A>"));
  assert.ok(xml.includes("<P_PMarzyN>1</P_PMarzyN>"));
  // Summaries: 23% net 150.00 VAT 34.50; 8% net 3.33 VAT 0.27; zw 50.00.
  assert.ok(xml.includes("<P_13_1>150.00</P_13_1><P_14_1>34.50</P_14_1>"));
  assert.ok(xml.includes("<P_13_2>3.33</P_13_2><P_14_2>0.27</P_14_2>"));
  assert.ok(xml.includes("<P_13_7>50.00</P_13_7>"));
  // P_15 = 150.00+34.50 + 3.33+0.27 + 50.00 = 238.10
  assert.ok(xml.includes("<P_15>238.10</P_15>"));
  assert.ok(xml.includes("<P_6>2026-12-10</P_6>"));
  assert.ok(xml.includes("<P_12>zw</P_12>"));
  // Sequence: Naglowek < Podmiot1 < Podmiot2 < Fa; P_15 before Adnotacje.
  const order = ["<Naglowek>", "<Podmiot1>", "<Podmiot2>", "<Fa>", "<P_15>", "<Adnotacje>", "<RodzajFaktury>", "<FaWiersz>"];
  const positions = order.map((tag) => xml.indexOf(tag));
  assert.deepEqual([...positions].sort((a, b) => a - b), positions);
});

test("FA(3) XML for a consumer uses BrakID and 0 KR for domestic zero rate", () => {
  const validation = validateInvoiceInput({
    ...validInput,
    buyerNip: "",
    exemptionBasis: "",
    lines: [
      { name: "Eksport krajowy 0", unit: null, quantityMilli: 1000, unitNetMinor: 1000, vatRate: "0" },
    ],
  });
  assert.equal(validation.ok, true);
  if (!validation.ok) return;
  const xml = generateFa3Xml(
    { ...validation.value, number: "FV/2026/2" },
    new Date("2026-12-12T10:00:00Z"),
  );
  assert.ok(xml.includes("<BrakID>1</BrakID>"));
  assert.ok(xml.includes("<P_13_6_1>10.00</P_13_6_1>"));
  assert.ok(xml.includes("<P_12>0 KR</P_12>"));
  assert.ok(xml.includes("<P_19N>1</P_19N>"));
});

test("send decision never resubmits accepted, in-flight or ambiguous invoices", () => {
  assert.equal(sendDecision("draft").action, "send");
  assert.equal(sendDecision("error").action, "send");
  assert.equal(sendDecision("accepted").action, "already-accepted");
  assert.equal(sendDecision("sending").action, "in-flight");
  assert.equal(sendDecision("sent").action, "in-flight");
  assert.equal(sendDecision("needs_reconciliation").action, "blocked");
  assert.equal(sendDecision("rejected").action, "blocked");
});

test("KSeF status codes map to SALDO statuses", () => {
  assert.equal(statusFromKsefCode(200), "accepted");
  assert.equal(statusFromKsefCode(100), "sent");
  assert.equal(statusFromKsefCode(150), "sent");
  assert.equal(statusFromKsefCode(430), "rejected");
  assert.equal(statusFromKsefCode(440), "needs_reconciliation");
  assert.equal(statusFromKsefCode(500), "needs_reconciliation");
  assert.equal(statusFromKsefCode(550), "needs_reconciliation");
});

test("session encryption is AES-256-CBC with correct hashes and sizes", () => {
  const key = randomBytes(32);
  const iv = randomBytes(16);
  const xml = new TextEncoder().encode("<Faktura>test</Faktura>");
  const payload = encryptInvoiceForSession(xml, key, iv);
  assert.equal(payload.invoiceSize, xml.length);
  const encrypted = Buffer.from(payload.encryptedInvoiceContent, "base64");
  assert.equal(payload.encryptedInvoiceSize, encrypted.length);
  assert.equal(encrypted.length % 16, 0);
  const decipher = createDecipheriv("aes-256-cbc", key, iv);
  const decrypted = Buffer.concat([
    decipher.update(encrypted),
    decipher.final(),
  ]);
  assert.equal(decrypted.toString("utf8"), "<Faktura>test</Faktura>");
  assert.throws(() => encryptInvoiceForSession(xml, randomBytes(16), iv));
});

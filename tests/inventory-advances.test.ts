import assert from "node:assert/strict";
import { test } from "node:test";

import { chartTemplate, CORE_ACCOUNTS } from "../src/domain/accounting.ts";
import {
  averageIssue,
  fifoConsume,
  isLowStock,
  parseProductsCsv,
  quantityValueMinor,
  validateProductInput,
} from "../src/domain/inventory.ts";
import {
  allocateAdvance,
  computeInvoice,
  generateAdvanceFa3Xml,
  generateCorrectionFa3Xml,
  generateSettlementFa3Xml,
  settlementIncrement,
  vatFromGrossMinor,
  type SalesInvoiceInput,
} from "../src/domain/invoices.ts";
import { can } from "../src/domain/organizations.ts";
import {
  linesBalanced,
  purchaseAdvanceProposal,
  purchaseSettlementProposal,
  salesAdvanceProposal,
  salesSettlementProposal,
  stockMovementProposal,
} from "../src/domain/posting.ts";
import { parseFaPurchaseInvoice } from "../src/domain/tax/calculations.ts";

test("FIFO: oldest layers first, last unit takes whole layer value, shortage explicit", () => {
  const layers = [
    { id: "a", receivedOn: "2026-01-05", quantityRemainingMilli: 10000, unitCostMinor: 1000 },
    { id: "b", receivedOn: "2026-02-05", quantityRemainingMilli: 10000, unitCostMinor: 1200 },
  ];
  const issue = fifoConsume(layers, 15000);
  assert.equal(issue.valueMinor, 10000 + 6000);
  assert.equal(issue.shortageMilli, 0);
  assert.equal(issue.remaining[0].quantityRemainingMilli, 0);
  assert.equal(issue.remaining[1].quantityRemainingMilli, 5000);

  // Fractional quantity rounding: 0.333 kg at 10.00 zł = 3.33 zł.
  assert.equal(quantityValueMinor(333, 1000), 333);
  assert.equal(quantityValueMinor(1, 1500), 2); // 1.5 gr rounds half up

  const over = fifoConsume(layers, 25000);
  assert.equal(over.valueMinor, 10000 + 12000);
  assert.equal(over.shortageMilli, 5000);
});

test("weighted average: proportional issue, whole balance takes whole value", () => {
  const balance = { quantityMilli: 20000, valueMinor: 22000 }; // avg 11.00
  assert.deepEqual(averageIssue(balance, 5000, 0), { valueMinor: 5500, shortageMilli: 0 });
  assert.deepEqual(averageIssue(balance, 20000, 0), { valueMinor: 22000, shortageMilli: 0 });
  const over = averageIssue(balance, 25000, 0);
  assert.equal(over.shortageMilli, 5000);
  assert.equal(over.valueMinor, 22000 + 5500);
  assert.deepEqual(averageIssue({ quantityMilli: 0, valueMinor: 0 }, 3000, 900), {
    valueMinor: 2700,
    shortageMilli: 3000,
  });
});

test("product validation and CSV import parsing (PL headers, errors per line)", () => {
  const ok = validateProductInput({
    sku: " SKU-1 ", name: "Towar", unit: "szt.", vatRate: "23",
    salePriceNetMinor: 5000, gtuCode: "GTU_06", reorderLevelMilli: 2000,
  });
  assert.ok(ok.ok);
  assert.equal(ok.value.sku, "SKU-1");
  const bad = validateProductInput({
    sku: "", name: "", unit: "", vatRate: "17",
    salePriceNetMinor: -1, gtuCode: "GTU_99", reorderLevelMilli: -5,
  });
  assert.equal(bad.ok, false);

  const parsed = parseProductsCsv(
    "sku;nazwa;jednostka;vat;cena_netto;gtu;poziom_alarmowy\n" +
      "A-1;Towar A;szt.;23;50,00;;5\n" +
      "A-2;Towar B;kg;8;12.34;GTU_01;\n" +
      "A-1;Duplikat;szt.;23;1,00;;\n" +
      ";Bez SKU;szt.;23;1,00;;\n",
  );
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].salePriceNetMinor, 5000);
  assert.equal(parsed.rows[0].reorderLevelMilli, 5000);
  assert.equal(parsed.rows[1].salePriceNetMinor, 1234);
  assert.equal(parsed.errors.length, 2);

  assert.equal(isLowStock(5000, 5000), true);
  assert.equal(isLowStock(5001, 5000), false);
  assert.equal(isLowStock(0, 0), true);
  assert.equal(isLowStock(1, 0), false);
});

test("advance allocation: VAT from gross, proportional multi-rate, completing exact", () => {
  // 123.00 gross at 23% -> VAT 23.00, net 100.00 (art. 106f ust. 1 pkt 3).
  assert.equal(vatFromGrossMinor(12300, "23"), 2300);
  assert.equal(vatFromGrossMinor(10800, "8"), 800);
  assert.equal(vatFromGrossMinor(10000, "zw"), 0);

  const order = computeInvoice([
    { name: "A", unit: "szt.", quantityMilli: 10000, unitNetMinor: 10000, vatRate: "23" },
    { name: "B", unit: "szt.", quantityMilli: 10000, unitNetMinor: 5000, vatRate: "8" },
  ]);
  // Order gross: 1230.00 + 540.00 = 1770.00. Advance 885.00 = 50%.
  const first = allocateAdvance({
    orderSummaries: order.summaries,
    priorSummaries: [],
    advanceGrossMinor: 88500,
  });
  assert.ok(!("error" in first));
  assert.equal(first.completesOrder, false);
  assert.equal(first.netMinor + first.vatMinor, 88500);
  const byRate = new Map(first.summaries.map((s) => [s.vatRate, s]));
  assert.equal(byRate.get("23")!.netMinor + byRate.get("23")!.vatMinor, 61500);
  assert.equal(byRate.get("8")!.netMinor + byRate.get("8")!.vatMinor, 27000);

  // Completing advance: exactly order minus prior per rate.
  const second = allocateAdvance({
    orderSummaries: order.summaries,
    priorSummaries: first.summaries,
    advanceGrossMinor: 88500,
  });
  assert.ok(!("error" in second));
  assert.equal(second.completesOrder, true);
  assert.equal(first.netMinor + second.netMinor, order.netMinor);
  assert.equal(first.vatMinor + second.vatMinor, order.vatMinor);

  // Over-order advance is rejected, never clamped silently.
  const over = allocateAdvance({
    orderSummaries: order.summaries,
    priorSummaries: [],
    advanceGrossMinor: 177001,
  });
  assert.ok("error" in over);
});

test("settlement increment: remainder only, zero after 100% advance, refund negative", () => {
  const order = computeInvoice([
    { name: "A", unit: "szt.", quantityMilli: 10000, unitNetMinor: 10000, vatRate: "23" },
  ]);
  const advance = allocateAdvance({
    orderSummaries: order.summaries,
    priorSummaries: [],
    advanceGrossMinor: 61500, // 50%
  });
  assert.ok(!("error" in advance));
  const roz = settlementIncrement({
    finalSummaries: order.summaries,
    priorSummaries: advance.summaries,
  });
  assert.equal(roz.grossMinor, 61500);
  assert.equal(advance.vatMinor + roz.vatMinor, order.vatMinor);

  const full = allocateAdvance({
    orderSummaries: order.summaries,
    priorSummaries: [],
    advanceGrossMinor: 123000,
  });
  assert.ok(!("error" in full));
  const zero = settlementIncrement({
    finalSummaries: order.summaries,
    priorSummaries: full.summaries,
  });
  assert.equal(zero.grossMinor, 0);
  assert.equal(zero.summaries.length, 0);

  // Final delivery smaller than advances -> negative increment (refund).
  const smaller = computeInvoice([
    { name: "A", unit: "szt.", quantityMilli: 4000, unitNetMinor: 10000, vatRate: "23" },
  ]);
  const refund = settlementIncrement({
    finalSummaries: smaller.summaries,
    priorSummaries: advance.summaries,
  });
  assert.ok(refund.grossMinor < 0);
});

const seller = {
  sellerName: "SALDO Test Sp. z o.o.",
  sellerNip: "5261040828",
  sellerAddressLine1: "ul. Testowa 1",
  sellerAddressLine2: "00-001 Warszawa",
  buyerName: "Klient A",
  buyerNip: "1234567883",
  buyerAddressLine1: "ul. Kliencka 2",
  buyerAddressLine2: "00-002 Warszawa",
  exemptionBasis: null,
  currency: "PLN" as const,
};
const orderLines = [
  { name: "Towar A", unit: "szt.", quantityMilli: 10000, unitNetMinor: 10000, vatRate: "23" as const, gtuCode: "GTU_06" },
];

test("ZAL XML: RodzajFaktury, Zamowienie last, no FaWiersz, P_6 receipt date", () => {
  const order = computeInvoice(orderLines);
  const advance = allocateAdvance({
    orderSummaries: order.summaries,
    priorSummaries: [],
    advanceGrossMinor: 61500,
  });
  assert.ok(!("error" in advance));
  const invoice: SalesInvoiceInput & { number: string } = {
    ...seller,
    number: "ZAL/2026/1",
    issueDate: "2026-03-10",
    saleDate: "2026-03-08",
    paymentDueDate: null,
    lines: orderLines,
  };
  const xml = generateAdvanceFa3Xml(
    invoice,
    {
      kind: "advance",
      summaries: advance.summaries,
      p15Minor: 61500,
      orderLines,
      orderGrossMinor: order.grossMinor,
      priorAdvanceRefs: [],
    },
    new Date("2026-03-10T10:00:00Z"),
  );
  assert.match(xml, /<RodzajFaktury>ZAL<\/RodzajFaktury>/);
  assert.match(xml, /<P_6>2026-03-08<\/P_6>/);
  assert.match(xml, /<P_13_1>500\.00<\/P_13_1>/);
  assert.match(xml, /<P_14_1>115\.00<\/P_14_1>/);
  assert.match(xml, /<P_15>615\.00<\/P_15>/);
  assert.ok(!xml.includes("<FaWiersz>"));
  assert.match(xml, /<Zamowienie><WartoscZamowienia>1230\.00<\/WartoscZamowienia>/);
  assert.match(xml, /<P_7Z>Towar A<\/P_7Z>/);
  assert.match(xml, /<P_11NettoZ>1000\.00<\/P_11NettoZ>/);
  assert.match(xml, /<P_11VatZ>230\.00<\/P_11VatZ>/);
  assert.match(xml, /<P_12Z>23<\/P_12Z>/);
  assert.match(xml, /<GTUZ>GTU_06<\/GTUZ>/);
  // Zamowienie is the last Fa element.
  assert.ok(xml.indexOf("<Zamowienie>") > xml.indexOf("<RodzajFaktury>"));
  assert.ok(xml.trimEnd().endsWith("</Fa></Faktura>") || xml.includes("</Zamowienie></Fa>"));
});

test("ROZ XML: full FaWiersz, remainder summaries, FakturaZaliczkowa refs; zero ROZ", () => {
  const order = computeInvoice(orderLines);
  const advance = allocateAdvance({
    orderSummaries: order.summaries,
    priorSummaries: [],
    advanceGrossMinor: 61500,
  });
  assert.ok(!("error" in advance));
  const roz = settlementIncrement({
    finalSummaries: order.summaries,
    priorSummaries: advance.summaries,
  });
  const invoice: SalesInvoiceInput & { number: string } = {
    ...seller,
    number: "ROZ/2026/1",
    issueDate: "2026-04-05",
    saleDate: "2026-04-03",
    paymentDueDate: "2026-04-19",
    lines: orderLines,
  };
  const xml = generateSettlementFa3Xml(
    invoice,
    {
      kind: "settlement",
      summaries: roz.summaries,
      p15Minor: roz.grossMinor,
      orderLines: [],
      orderGrossMinor: order.grossMinor,
      priorAdvanceRefs: [{ number: "ZAL/2026/1", ksefNumber: "5261040828-20260310-ABC-01" }],
    },
    new Date("2026-04-05T10:00:00Z"),
  );
  assert.match(xml, /<RodzajFaktury>ROZ<\/RodzajFaktury>/);
  assert.match(xml, /<P_13_1>500\.00<\/P_13_1>/);
  assert.match(xml, /<P_15>615\.00<\/P_15>/);
  assert.match(xml, /<FaWiersz>/);
  assert.match(xml, /<P_11>1000\.00<\/P_11>/);
  assert.ok(!xml.includes("<Zamowienie>"));
  assert.match(
    xml,
    /<FakturaZaliczkowa><NrKSeFFaZaliczkowej>5261040828-20260310-ABC-01<\/NrKSeFFaZaliczkowej><\/FakturaZaliczkowa>/,
  );
  assert.ok(xml.indexOf("<FakturaZaliczkowa>") < xml.indexOf("<FaWiersz>"));

  const zeroXml = generateSettlementFa3Xml(
    invoice,
    {
      kind: "settlement",
      summaries: [],
      p15Minor: 0,
      orderLines: [],
      orderGrossMinor: order.grossMinor,
      priorAdvanceRefs: [{ number: "ZAL/2026/1", ksefNumber: null }],
    },
    new Date("2026-04-05T10:00:00Z"),
  );
  assert.match(zeroXml, /<P_15>0\.00<\/P_15>/);
  assert.ok(!zeroXml.includes("<P_13_1>"));
  assert.match(zeroXml, /<NrKSeFZN>1<\/NrKSeFZN><NrFaZaliczkowej>ZAL\/2026\/1<\/NrFaZaliczkowej>/);
});

test("KOR_ZAL XML: StanPrzedZ, signed difference, P_15ZK, WartoscZamowienia after", () => {
  const invoice: SalesInvoiceInput & { number: string } = {
    ...seller,
    number: "KOR/2026/1",
    issueDate: "2026-03-20",
    saleDate: null,
    paymentDueDate: null,
    lines: orderLines,
  };
  const xml = generateCorrectionFa3Xml(
    invoice,
    {
      reason: "Zwrot części zaliczki",
      typKorekty: 2,
      correctedNumber: "ZAL/2026/1",
      correctedIssueDate: "2026-03-10",
      correctedKsefNumber: "5261040828-20260310-ABC-01",
      beforeLines: orderLines,
      targetKind: "advance",
      summariesOverride: [{ vatRate: "23", netMinor: -10000, vatMinor: -2300 }],
      p15OverrideMinor: -12300,
      p15BeforeMinor: 61500,
      orderBeforeLines: orderLines,
      orderAfterLines: orderLines,
      orderGrossAfterMinor: 123000,
    },
    new Date("2026-03-20T10:00:00Z"),
  );
  assert.match(xml, /<RodzajFaktury>KOR_ZAL<\/RodzajFaktury>/);
  assert.match(xml, /<P_13_1>-100\.00<\/P_13_1>/);
  assert.match(xml, /<P_15>-123\.00<\/P_15>/);
  assert.match(xml, /<P_15ZK>615\.00<\/P_15ZK>/);
  assert.match(xml, /<StanPrzedZ>1<\/StanPrzedZ>/);
  assert.match(xml, /<WartoscZamowienia>1230\.00<\/WartoscZamowienia>/);
  assert.ok(!xml.includes("<FaWiersz>"));
});

test("posting proposals: advance/settlement/COGS balanced, MM and zero produce none", () => {
  const zal = salesAdvanceProposal({
    invoiceId: "i1", number: "ZAL/2026/1", buyerName: "Klient A", buyerNip: null,
    receivedDate: "2026-03-08", netMinor: 50000, vatMinor: 11500, grossMinor: 61500,
    xmlDocumentId: null, xmlEvidenceId: null,
  });
  assert.ok(linesBalanced(zal.lines));
  assert.ok(zal.lines.some((l) => l.accountCode === CORE_ACCOUNTS.advancesReceived && l.creditMinor === 50000));

  const roz = salesSettlementProposal({
    invoiceId: "i2", number: "ROZ/2026/1", buyerName: "Klient A", buyerNip: null,
    saleDate: "2026-04-03", fullNetMinor: 100000, priorAdvanceNetMinor: 50000,
    vatMinor: 11500, amountDueMinor: 61500, xmlDocumentId: null, xmlEvidenceId: null,
  });
  assert.ok(linesBalanced(roz.lines));
  assert.ok(roz.lines.some((l) => l.accountCode === CORE_ACCOUNTS.revenue && l.creditMinor === 100000));

  const pzal = purchaseAdvanceProposal({
    documentId: "d1", evidenceId: "EV-1", invoiceNumber: "ZAL/9", sellerName: "Dostawca",
    sellerNip: null, date: "2026-03-08", netMinor: 50000, vatMinor: 11500, grossMinor: 61500,
  });
  assert.ok(linesBalanced(pzal.lines));
  const proz = purchaseSettlementProposal({
    documentId: "d2", evidenceId: "EV-2", invoiceNumber: "ROZ/9", sellerName: "Dostawca",
    sellerNip: null, date: "2026-04-03", fullNetMinor: 100000, priorAdvanceNetMinor: 50000,
    vatMinor: 11500, amountDueMinor: 61500, costAccountCode: CORE_ACCOUNTS.purchaseSettlement,
  });
  assert.ok(linesBalanced(proz.lines));

  const wz = stockMovementProposal({
    movementId: "m1", documentNumber: "WZ/2026/1", movementType: "WZ",
    productName: "Towar A", warehouseName: "Główny", occurredOn: "2026-04-03",
    valueMinor: -60000, valuationMethod: "fifo",
    evidenceDocumentId: null, evidenceId: null,
  });
  assert.ok(wz);
  assert.ok(linesBalanced(wz.lines));
  assert.ok(wz.lines.some((l) => l.accountCode === CORE_ACCOUNTS.cogs && l.debitMinor === 60000));
  assert.equal(
    stockMovementProposal({
      movementId: "m2", documentNumber: "MM/2026/1", movementType: "MM",
      productName: "Towar A", warehouseName: "Główny", occurredOn: "2026-04-03",
      valueMinor: -60000, valuationMethod: "fifo",
      evidenceDocumentId: null, evidenceId: null,
    }),
    null,
  );
});

test("chart of accounts: advances/goods/COGS accounts in full and simplified charts", () => {
  for (const chart of [chartTemplate("company", "full-accounting"), chartTemplate("jdg", "kpir")]) {
    const codes = new Set(chart.map((a) => a.code));
    for (const code of ["241", "242", "300", "330", "731"]) {
      assert.ok(codes.has(code), `konto ${code}`);
    }
  }
  assert.equal(chartTemplate("jdg", "kpir").length, 30);
});

test("inventory permissions: manage for owner/admin/accountant, read-only viewer/agent", () => {
  for (const role of ["owner", "admin", "accountant"] as const) {
    assert.equal(can(role, "inventory:manage"), true, role);
    assert.equal(can(role, "inventory:read"), true, role);
  }
  for (const role of ["viewer", "agent"] as const) {
    assert.equal(can(role, "inventory:manage"), false, role);
    assert.equal(can(role, "inventory:read"), true, role);
  }
});

test("purchase parser: ZAL/ROZ types, full amounts from FaWiersz, zero ROZ parses", () => {
  const order = computeInvoice(orderLines);
  const advance = allocateAdvance({
    orderSummaries: order.summaries, priorSummaries: [], advanceGrossMinor: 61500,
  });
  assert.ok(!("error" in advance));
  const zalXml = generateAdvanceFa3Xml(
    { ...seller, number: "ZAL/2026/1", issueDate: "2026-03-10", saleDate: "2026-03-08", paymentDueDate: null, lines: orderLines },
    { kind: "advance", summaries: advance.summaries, p15Minor: 61500, orderLines, orderGrossMinor: order.grossMinor, priorAdvanceRefs: [] },
    new Date("2026-03-10T10:00:00Z"),
  );
  const zal = parseFaPurchaseInvoice(zalXml);
  assert.ok(zal.ok);
  assert.equal(zal.value.invoiceKind, "ZAL");
  assert.equal(zal.value.netMinor, 50000);
  assert.equal(zal.value.vatMinor, 11500);
  assert.equal(zal.value.grossMinor, 61500);

  const rozXml = generateSettlementFa3Xml(
    { ...seller, number: "ROZ/2026/1", issueDate: "2026-04-05", saleDate: "2026-04-03", paymentDueDate: null, lines: orderLines },
    {
      kind: "settlement",
      summaries: [{ vatRate: "23", netMinor: 50000, vatMinor: 11500 }],
      p15Minor: 61500, orderLines: [], orderGrossMinor: order.grossMinor,
      priorAdvanceRefs: [{ number: "ZAL/2026/1", ksefNumber: null }],
    },
    new Date("2026-04-05T10:00:00Z"),
  );
  const roz = parseFaPurchaseInvoice(rozXml);
  assert.ok(roz.ok);
  assert.equal(roz.value.invoiceKind, "ROZ");
  assert.equal(roz.value.netMinor, 50000); // increment
  assert.equal(roz.value.fullNetMinor, 100000); // full delivery
  assert.equal(roz.value.fullVatMinor, 23000);
  assert.equal(roz.value.fullGrossMinor, 123000);

  const zeroXml = generateSettlementFa3Xml(
    { ...seller, number: "ROZ/2026/2", issueDate: "2026-04-05", saleDate: "2026-04-03", paymentDueDate: null, lines: orderLines },
    {
      kind: "settlement", summaries: [], p15Minor: 0, orderLines: [],
      orderGrossMinor: order.grossMinor,
      priorAdvanceRefs: [{ number: "ZAL/2026/1", ksefNumber: null }],
    },
    new Date("2026-04-05T10:00:00Z"),
  );
  const zero = parseFaPurchaseInvoice(zeroXml);
  assert.ok(zero.ok);
  assert.equal(zero.value.invoiceKind, "ROZ");
  assert.equal(zero.value.netMinor, 0);
  assert.equal(zero.value.grossMinor, 0);
  assert.equal(zero.value.fullNetMinor, 100000);
});

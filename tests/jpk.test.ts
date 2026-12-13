import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildDeclaration,
  generateJpkXml,
  jpkAmount,
  purchaseControlMinor,
  salesControlMinor,
  validateJpkStructure,
  type JpkInput,
  type JpkPurchaseRow,
  type JpkSalesRow,
} from "../src/domain/jpk.ts";

const salesRow = (patch: Partial<JpkSalesRow> = {}): JpkSalesRow => ({
  counterpartyCountry: null,
  counterpartyTaxId: "5261040828",
  counterpartyName: "Klient Testowy sp. z o.o.",
  documentNumber: "FV/2026/1",
  issueDate: "2026-02-10",
  saleDate: null,
  ksefNumber: "5261040828-20260210-ABCDEF123456-AB",
  ksefMarker: null,
  documentCode: null,
  gtuCodes: ["GTU_06"],
  procedureCodes: ["TP"],
  amounts: { K_19: 100050, K_20: 23012, K_17: 10000, K_18: 800 },
  ...patch,
});

const purchaseRow = (patch: Partial<JpkPurchaseRow> = {}): JpkPurchaseRow => ({
  counterpartyCountry: null,
  counterpartyTaxId: "7791011327",
  counterpartyName: "Dostawca Testowy",
  documentNumber: "ZAK/2026/7",
  issueDate: "2026-02-05",
  receiptDate: "2026-02-06",
  ksefNumber: null,
  ksefMarker: "BFK",
  documentCode: null,
  imp: false,
  amounts: { K_40: 0, K_41: 0, K_42: 50000, K_43: 11500 },
  ...patch,
});

const input = (patch: Partial<JpkInput> = {}): JpkInput => ({
  kind: "monthly",
  year: 2026,
  month: 2,
  taxOfficeCode: "1471",
  correction: false,
  generatedAt: "2026-03-10T10:00:00+00:00",
  taxpayer: {
    nip: "5261040828",
    naturalPerson: false,
    fullName: "SALDO Test sp. z o.o.",
    firstName: null,
    lastName: null,
    birthDate: null,
    email: "podatki@example.pl",
    phone: null,
  },
  sales: [salesRow()],
  purchases: [purchaseRow()],
  declarationSales: [salesRow()],
  declarationPurchases: [purchaseRow()],
  declaration: {
    previousExcessMinor: 0,
    refundMinor: 0,
    refundTerm: null,
    correctionReason: null,
  },
  ...patch,
});

test("jpk amount formatting is grosze-exact", () => {
  assert.equal(jpkAmount(0), "0.00");
  assert.equal(jpkAmount(100050), "1000.50");
  assert.equal(jpkAmount(-12345), "-123.45");
});

test("JPK_V7M(3) XML: header, podmiot, records, markers, control sums", () => {
  const result = generateJpkXml(input());
  const xml = result.xml;
  assert.match(xml, /xmlns:tns="http:\/\/crd\.gov\.pl\/wzor\/2025\/12\/19\/14090\/"/);
  assert.match(xml, /kodSystemowy="JPK_V7M \(3\)" wersjaSchemy="1-0E">JPK_VAT</);
  assert.match(xml, /<tns:WariantFormularza>3<\/tns:WariantFormularza>/);
  assert.match(xml, /<tns:CelZlozenia poz="P_7">1<\/tns:CelZlozenia>/);
  assert.match(xml, /<tns:KodUrzedu>1471<\/tns:KodUrzedu>/);
  assert.match(xml, /<tns:Podmiot1 rola="Podatnik"><tns:OsobaNiefizyczna>/);
  assert.match(xml, /kodSystemowy="VAT-7 \(23\)"/);
  assert.match(xml, /<tns:WariantFormularzaDekl>23<\/tns:WariantFormularzaDekl>/);
  assert.match(xml, /<tns:NrKSeF>5261040828-20260210-ABCDEF123456-AB<\/tns:NrKSeF>/);
  assert.match(xml, /<tns:GTU_06>1<\/tns:GTU_06>/);
  assert.match(xml, /<tns:TP>1<\/tns:TP>/);
  assert.match(xml, /<tns:K_19>1000\.50<\/tns:K_19>/);
  assert.match(xml, /<tns:K_20>230\.12<\/tns:K_20>/);
  assert.match(xml, /<tns:BFK>1<\/tns:BFK>/);
  assert.match(xml, /<tns:DataWplywu>2026-02-06<\/tns:DataWplywu>/);
  assert.equal(result.salesControlMinor, 23012 + 800);
  assert.equal(result.purchaseControlMinor, 11500);
  assert.match(xml, /<tns:LiczbaWierszySprzedazy>1<\/tns:LiczbaWierszySprzedazy>/);
  assert.match(xml, /<tns:PodatekNalezny>238\.12<\/tns:PodatekNalezny>/);
  assert.match(xml, /<tns:PodatekNaliczony>115\.00<\/tns:PodatekNaliczony>/);
  assert.deepEqual(validateJpkStructure(xml, "monthly", true), []);
});

test("declaration rounds to full złoty and computes payable", () => {
  const declaration = buildDeclaration([salesRow()], [purchaseRow()], {
    previousExcessMinor: 0,
    refundMinor: 0,
    refundTerm: null,
    correctionReason: null,
  });
  // K_19 1000.50 -> 1001 (art. 63: >=50 gr up), K_20 230.12 -> 230.
  assert.equal(declaration.fields.P_19, 1001);
  assert.equal(declaration.fields.P_20, 230);
  assert.equal(declaration.fields.P_17, 100);
  assert.equal(declaration.fields.P_18, 8);
  assert.equal(declaration.fields.P_38, 238);
  assert.equal(declaration.fields.P_43, 115);
  assert.equal(declaration.fields.P_48, 115);
  assert.equal(declaration.fields.P_51, 123);
  assert.equal(declaration.fields.P_53, 0);
  assert.equal(declaration.payableMinor, 12300);
});

test("excess, previous excess P_39, refund P_54 and carry P_62", () => {
  const declaration = buildDeclaration(
    [salesRow({ amounts: { K_19: 10000, K_20: 2300 } })],
    [purchaseRow({ amounts: { K_40: 0, K_41: 0, K_42: 100000, K_43: 23000 } })],
    {
      previousExcessMinor: 5000,
      refundMinor: 10000,
      refundTerm: "P_560",
      correctionReason: null,
    },
  );
  assert.equal(declaration.fields.P_39, 50);
  assert.equal(declaration.fields.P_48, 50 + 230);
  assert.equal(declaration.fields.P_51, 0);
  assert.equal(declaration.fields.P_53, 280 - 23);
  assert.equal(declaration.fields.P_54, 100);
  assert.equal(declaration.fields.P_62, 257 - 100);
  assert.equal(declaration.refundTerm, "P_560");
});

test("FP rows are excluded from control sum and declaration", () => {
  const fp = salesRow({
    documentNumber: "FP/2026/1",
    documentCode: "FP",
    amounts: { K_19: 10000, K_20: 2300 },
  });
  assert.equal(salesControlMinor([salesRow(), fp]), 23812);
  const declaration = buildDeclaration([fp], [], {
    previousExcessMinor: 0,
    refundMinor: 0,
    refundTerm: null,
    correctionReason: null,
  });
  assert.equal(declaration.fields.P_38, 0);
  assert.equal(purchaseControlMinor([purchaseRow()]), 11500);
});

test("JPK_V7K: evidence-only first month, declaration in third month", () => {
  const first = generateJpkXml(
    input({
      kind: "quarterly",
      month: 1,
      declarationSales: null,
      declarationPurchases: null,
      declaration: null,
    }),
  );
  assert.match(first.xml, /14089\//);
  assert.match(first.xml, /kodSystemowy="JPK_V7K \(3\)"/);
  assert.doesNotMatch(first.xml, /<tns:Deklaracja>/);
  assert.equal(first.declaration, null);
  assert.deepEqual(validateJpkStructure(first.xml, "quarterly", false), []);

  const third = generateJpkXml(input({ kind: "quarterly", month: 3 }));
  assert.match(third.xml, /kodSystemowy="VAT-7K \(17\)"/);
  assert.match(third.xml, /<tns:WariantFormularzaDekl>17<\/tns:WariantFormularzaDekl>/);
  assert.match(third.xml, /<tns:Kwartal>1<\/tns:Kwartal>/);
  assert.deepEqual(validateJpkStructure(third.xml, "quarterly", true), []);
});

test("correction sets CelZlozenia=2 and P_ORDZU", () => {
  const result = generateJpkXml(
    input({
      correction: true,
      declaration: {
        previousExcessMinor: 0,
        refundMinor: 0,
        refundTerm: null,
        correctionReason: "Błędna kwota faktury zakupu.",
      },
    }),
  );
  assert.match(result.xml, /<tns:CelZlozenia poz="P_7">2<\/tns:CelZlozenia>/);
  assert.match(result.xml, /<tns:P_ORDZU>Błędna kwota faktury zakupu\.<\/tns:P_ORDZU>/);
});

test("natural person taxpayer and XML escaping", () => {
  const result = generateJpkXml(
    input({
      taxpayer: {
        nip: "5261040828",
        naturalPerson: true,
        fullName: null,
        firstName: "Jan",
        lastName: "Kowalski & Syn",
        birthDate: "1980-01-15",
        email: "jan@example.pl",
        phone: "600100200",
      },
      sales: [salesRow({ counterpartyName: "A & B <Test>" })],
    }),
  );
  assert.match(result.xml, /<tns:OsobaFizyczna>/);
  assert.match(result.xml, /<tns:ImiePierwsze>Jan<\/tns:ImiePierwsze>/);
  assert.match(result.xml, /Kowalski &amp; Syn/);
  assert.match(result.xml, /A &amp; B &lt;Test&gt;/);
  assert.match(result.xml, /<tns:DataUrodzenia>1980-01-15<\/tns:DataUrodzenia>/);
});

test("structural validation catches broken files", () => {
  const good = generateJpkXml(input()).xml;
  const noMarker = good.replace(/<tns:BFK>1<\/tns:BFK>/, "");
  assert.ok(
    validateJpkStructure(noMarker, "monthly", true).some(
      (issue) => issue.code === "ksef-marker",
    ),
  );
  const wrongCount = good.replace(
    "<tns:LiczbaWierszySprzedazy>1</tns:LiczbaWierszySprzedazy>",
    "<tns:LiczbaWierszySprzedazy>2</tns:LiczbaWierszySprzedazy>",
  );
  assert.ok(
    validateJpkStructure(wrongCount, "monthly", true).some(
      (issue) => issue.code === "sales-count",
    ),
  );
  assert.ok(validateJpkStructure(good, "quarterly", true).length > 0);
});

test("empty records produce zero control sums", () => {
  const result = generateJpkXml(
    input({ sales: [], purchases: [], declarationSales: [], declarationPurchases: [] }),
  );
  assert.match(result.xml, /<tns:LiczbaWierszySprzedazy>0<\/tns:LiczbaWierszySprzedazy>/);
  assert.match(result.xml, /<tns:PodatekNalezny>0\.00<\/tns:PodatekNalezny>/);
  assert.match(result.xml, /<tns:P_51>0<\/tns:P_51>/);
  assert.deepEqual(validateJpkStructure(result.xml, "monthly", true), []);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  applyFieldPatches,
  emptyFields,
  extractionStatusFor,
  extractInvoiceFromText,
  mergeAiFields,
  parseAiExtraction,
  parsePolishDate,
  purchaseInvoiceIdentity,
} from "../src/domain/extraction.ts";
import { mistralOcrText } from "../src/server/documents/ocr.ts";
import { extractPdfText } from "../src/server/documents/pdfText.ts";

// All fixtures are invented test data.
const INVOICE_TEXT = `Faktura VAT nr FV/2026/11/42
Data wystawienia: 12.11.2026
Data sprzedaży: 10.11.2026
Termin płatności: 26.11.2026
Sprzedawca:
Dostawca Testowy Sp. z o.o.
ul. Przykładowa 5, 00-001 Warszawa
NIP: 526-104-08-28
Nabywca:
Firma Testowa
NIP: 1234567883
Usługa testowa 1 szt 1 000,00 23% 230,00 1 230,00
Razem netto: 1 000,00 zł
Razem VAT: 230,00 zł
Do zapłaty: 1 230,00 zł
Rachunek: PL61 1090 1014 0000 0712 1981 2874`;

test("deterministic extraction reads a labelled Polish invoice", () => {
  const { fields, issues } = extractInvoiceFromText(INVOICE_TEXT, "1234567883");
  assert.deepEqual(issues, []);
  assert.equal(fields.invoiceNumber?.value, "FV/2026/11/42");
  assert.equal(fields.issueDate?.value, "2026-11-12");
  assert.equal(fields.saleDate?.value, "2026-11-10");
  assert.equal(fields.paymentDueDate?.value, "2026-11-26");
  assert.equal(fields.sellerName?.value, "Dostawca Testowy Sp. z o.o.");
  assert.equal(fields.sellerNip?.value, "5261040828");
  assert.equal(fields.sellerNip?.confidence, "high");
  assert.equal(fields.buyerNip?.value, "1234567883");
  assert.equal(fields.netMinor?.value, 100000);
  assert.equal(fields.vatMinor?.value, 23000);
  assert.equal(fields.grossMinor?.value, 123000);
  assert.deepEqual(fields.vatRates?.value, ["23"]);
  assert.equal(fields.bankAccount?.value, "PL61109010140000071219812874");
  assert.equal(fields.currency?.value, "PLN");
  assert.equal(extractionStatusFor({ fields, issues }), "extracted");
});

test("summary row and amount formats PL/EN are parsed without floats", () => {
  const text = `Faktura nr 7/2026
Data wystawienia: 2026-11-03
Sprzedawca: Hurtownia Testowa
NIP 5261040828
Razem 2.000,00 460,00 2.460,00
Stawka VAT 23%`;
  const { fields } = extractInvoiceFromText(text, null);
  assert.equal(fields.netMinor?.value, 200000);
  assert.equal(fields.vatMinor?.value, 46000);
  assert.equal(fields.grossMinor?.value, 246000);
  assert.equal(fields.netMinor?.confidence, "medium");
});

test("inconsistent amounts and invalid NIP go to review, never silently pass", () => {
  const text = `Faktura VAT nr X/1
Data wystawienia: 01.11.2026
Sprzedawca: Ktoś
NIP: 5261040829
Razem netto: 100,00 zł
Razem VAT: 23,00 zł
Do zapłaty: 999,00 zł`;
  const result = extractInvoiceFromText(text, null);
  assert.equal(result.fields.sellerNip, null);
  assert.ok(result.issues.some((issue) => issue.includes("sumą kontrolną")));
  assert.ok(result.issues.some((issue) => issue.includes("nie uzgadniają")));
  assert.equal(extractionStatusFor(result), "needs_review");
});

test("missing required fields are named and block the extracted status", () => {
  const result = extractInvoiceFromText("Paragon fiskalny\nRazem 49,99 zł", null);
  assert.equal(extractionStatusFor(result), "needs_review");
  assert.ok(result.issues.some((issue) => issue.includes("numeru faktury")));
  assert.ok(result.issues.some((issue) => issue.includes("NIP sprzedawcy")));
});

test("own sales invoice is flagged instead of becoming a purchase", () => {
  const { issues } = extractInvoiceFromText(INVOICE_TEXT, "5261040828");
  assert.ok(issues.some((issue) => issue.includes("fakturę sprzedażową")));
});

test("Polish dates parse in all common formats and reject impossible ones", () => {
  assert.equal(parsePolishDate("03.11.2026"), "2026-11-03");
  assert.equal(parsePolishDate("3-11-2026"), "2026-11-03");
  assert.equal(parsePolishDate("2026-11-03"), "2026-11-03");
  assert.equal(parsePolishDate("31.02.2026"), null);
  assert.equal(parsePolishDate("2026-13-01"), null);
});

test("AI fields only fill gaps and are capped at medium confidence", () => {
  const base = extractInvoiceFromText(
    "Faktura VAT nr FV/1\nData wystawienia: 12.11.2026",
    null,
  ).fields;
  const ai = parseAiExtraction(
    JSON.stringify({
      invoiceNumber: "INNA/9",
      sellerNip: "5261040828",
      netMinor: 100000,
      vatMinor: "230,00",
      grossMinor: 123000,
      issueDate: "2026-11-12",
    }),
  );
  const merged = mergeAiFields(base, ai.fields);
  assert.equal(merged.invoiceNumber?.value, "FV/1", "deterministic wins");
  assert.equal(merged.sellerNip?.value, "5261040828");
  assert.equal(merged.sellerNip?.confidence, "medium");
  assert.equal(merged.sellerNip?.origin, "ai");
  assert.equal(merged.vatMinor?.value, 23000);
});

test("AI answer with invalid NIP/IBAN drops those fields with issues", () => {
  const ai = parseAiExtraction(
    "```json\n" +
      JSON.stringify({
        sellerNip: "5261040829",
        bankAccount: "PL00109010140000071219812874",
        netMinor: 100.5,
      }) +
      "\n```",
  );
  assert.equal(ai.fields.sellerNip, null);
  assert.equal(ai.fields.bankAccount, null);
  assert.equal(ai.fields.netMinor, null, "float grosze are rejected");
  assert.ok(ai.issues.length >= 2);
  assert.deepEqual(parseAiExtraction("nie json").fields, emptyFields());
});

test("human corrections validate like extracted data and mark origin", () => {
  const base = extractInvoiceFromText(INVOICE_TEXT, "1234567883").fields;
  const { fields, errors } = applyFieldPatches(base, [
    { key: "grossMinor", value: "1 476,00" },
    { key: "sellerNip", value: "5261040829" },
    { key: "issueDate", value: "13.11.2026" },
  ]);
  assert.equal(fields.grossMinor?.value, 147600);
  assert.equal(fields.grossMinor?.origin, "human");
  assert.equal(fields.issueDate?.value, "2026-11-13");
  assert.equal(fields.sellerNip?.value, "5261040828", "invalid patch not applied");
  assert.equal(errors.length, 1);
});

test("duplicate identity normalizes seller NIP and invoice number", () => {
  assert.equal(
    purchaseInvoiceIdentity("526-104-08-28", " fv/2026/1 "),
    purchaseInvoiceIdentity("5261040828", "FV/2026/1"),
  );
  assert.equal(purchaseInvoiceIdentity(null, "FV/1"), null);
  assert.notEqual(
    purchaseInvoiceIdentity("5261040828", "FV/2026/1"),
    purchaseInvoiceIdentity("5261040828", "FV/2026/2"),
  );
});

/** Minimal one-page PDF with a real text layer (test fixture generator). */
export function makeTextPdf(lines: readonly string[]): Uint8Array {
  const escape = (line: string) =>
    line.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const content = [
    "BT /F1 11 Tf 50 800 Td",
    ...lines.map((line, index) =>
      index === 0 ? `(${escape(line)}) Tj` : `0 -16 Td (${escape(line)}) Tj`,
    ),
    "ET",
  ].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

test("PDF text layer is extracted locally and feeds invoice extraction", async () => {
  const pdf = makeTextPdf([
    "Faktura VAT nr FV/2026/11/42",
    "Data wystawienia: 12.11.2026",
    "Sprzedawca: Dostawca Testowy Sp. z o.o.",
    "NIP: 5261040828",
    "Nabywca: Firma Testowa",
    "NIP: 1234567883",
    "Razem netto: 1 000,00",
    "Razem VAT: 230,00",
    "Do zaplaty: 1 230,00",
  ]);
  const text = await extractPdfText(pdf);
  assert.match(text, /FV\/2026\/11\/42/);
  const { fields, issues } = extractInvoiceFromText(text, "1234567883");
  assert.deepEqual(issues, []);
  assert.equal(fields.grossMinor?.value, 123000);
  assert.equal(fields.sellerNip?.value, "5261040828");
});

test("Mistral OCR adapter is off without key or data-policy approval", async () => {
  const savedKey = process.env.MISTRAL_API_KEY;
  const savedApproved = process.env.AI_DATA_POLICY_APPROVED_MODELS;
  try {
    delete process.env.MISTRAL_API_KEY;
    process.env.AI_DATA_POLICY_APPROVED_MODELS =
      "mistral:mistral-ocr-latest=confidential-financial";
    assert.equal(
      await mistralOcrText(new Uint8Array([1]), "application/pdf"),
      null,
      "no key means no OCR call",
    );
    process.env.MISTRAL_API_KEY = "test-key";
    process.env.AI_DATA_POLICY_APPROVED_MODELS = "";
    assert.equal(
      await mistralOcrText(new Uint8Array([1]), "application/pdf"),
      null,
      "unapproved data policy means no OCR call",
    );
  } finally {
    if (savedKey === undefined) delete process.env.MISTRAL_API_KEY;
    else process.env.MISTRAL_API_KEY = savedKey;
    if (savedApproved === undefined) {
      delete process.env.AI_DATA_POLICY_APPROVED_MODELS;
    } else {
      process.env.AI_DATA_POLICY_APPROVED_MODELS = savedApproved;
    }
  }
});

test("Mistral OCR adapter posts the official contract and joins pages", async () => {
  const savedKey = process.env.MISTRAL_API_KEY;
  const savedApproved = process.env.AI_DATA_POLICY_APPROVED_MODELS;
  process.env.MISTRAL_API_KEY = "test-key";
  process.env.AI_DATA_POLICY_APPROVED_MODELS =
      "mistral:mistral-ocr-latest=confidential-financial";
  try {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    const fetchMock = (async (url: string, init: RequestInit) => {
      seenUrl = String(url);
      seenBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          pages: [{ markdown: "Faktura VAT nr FV/1" }, { markdown: "Razem 123,00" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    const text = await mistralOcrText(
      new TextEncoder().encode("%PDF-test"),
      "application/pdf",
      fetchMock,
    );
    assert.match(seenUrl, /\/ocr$/);
    assert.equal(seenBody.model, "mistral-ocr-latest");
    const document = seenBody.document as { type: string; document_url: string };
    assert.equal(document.type, "document_url");
    assert.match(document.document_url, /^data:application\/pdf;base64,/);
    assert.equal(text, "Faktura VAT nr FV/1\nRazem 123,00");
  } finally {
    if (savedKey === undefined) delete process.env.MISTRAL_API_KEY;
    else process.env.MISTRAL_API_KEY = savedKey;
    if (savedApproved === undefined) {
      delete process.env.AI_DATA_POLICY_APPROVED_MODELS;
    } else {
      process.env.AI_DATA_POLICY_APPROVED_MODELS = savedApproved;
    }
  }
});

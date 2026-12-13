import assert from "node:assert/strict";
import { test } from "node:test";
import { detectDocumentType } from "../src/domain/documents.ts";
import { sendDecision } from "../src/domain/invoices.ts";
import {
  evaluateChecklist,
  resolveImportMapping,
  WIZARD_STEP_INFO,
  onboardingMetrics,
  parseAmountMinor,
  parseCsv,
  parseImportDate,
  validateImportRows,
  WIZARD_STEPS,
  type OnboardingFacts,
} from "../src/domain/onboarding.ts";
import { can } from "../src/domain/organizations.ts";
import { buildTwin } from "../src/domain/twin.ts";

const NO_FACTS: OnboardingFacts = {
  profileComplete: false,
  emailVerified: false,
  mfaEnabled: false,
  taxSettingsConfigured: false,
  ksefConnected: false,
  bankConnectedOrStatementImported: false,
  documentsCount: 0,
  salesInvoicesCount: 0,
  purchaseInvoicesCount: 0,
  transactionsCount: 0,
  approvedPostingsCount: 0,
  agentRunsCount: 0,
  briefingsCount: 0,
  membersCount: 1,
  pendingInvitationsCount: 0,
  billingWritable: false,
};

test("checklist is detected from real state, never ticked by hand", () => {
  const empty = evaluateChecklist(NO_FACTS);
  assert.equal(empty.doneCount, 0);
  assert.equal(empty.percentComplete, 0);
  assert.equal(empty.nextRecommended?.id, "profile");
  assert.equal(empty.complete, false);

  const partial = evaluateChecklist(
    {
      ...NO_FACTS,
      profileComplete: true,
      documentsCount: 2,
      transactionsCount: 10,
      briefingsCount: 1,
    },
  );
  assert.equal(partial.doneCount, 4);
  assert.equal(partial.percentComplete, Math.round((4 / 14) * 100));
  assert.equal(partial.nextRecommended?.id, "email-verified");
});

test("skipping is explicit and never inflates progress", () => {
  const result = evaluateChecklist(
    { ...NO_FACTS, profileComplete: true },
    new Set(["email-verified", "mfa", "ksef"]),
  );
  assert.equal(result.doneCount, 1);
  assert.equal(result.percentComplete, Math.round((1 / 14) * 100));
  assert.equal(result.nextRecommended?.id, "tax-settings");
  const mfa = result.items.find((item) => item.id === "mfa");
  assert.equal(mfa?.status, "skipped");
});

test("wizard profile step cannot be skipped and consequences are stated", () => {
  const profile = WIZARD_STEP_INFO.find((step) => step.id === "profile");
  assert.equal(profile?.skippable, false);
  for (const step of WIZARD_STEP_INFO) {
    assert.ok(step.skipConsequence.length > 20, step.id);
  }
});

test("onboarding permissions follow roles", () => {
  assert.ok(can("owner", "onboarding:manage"));
  assert.ok(can("admin", "import:write"));
  assert.ok(can("accountant", "import:write"));
  assert.ok(!can("accountant", "onboarding:manage"));
  assert.ok(can("viewer", "onboarding:read"));
  assert.ok(!can("viewer", "import:write"));
});

const TEMPLATE =
  "numer;data wystawienia;kontrahent;nip;netto;vat;brutto\n" +
  "FV/2026/1;2026-01-05;Klient Sp. z o.o.;5261040828;1 000,00;230,00;1 230,00\n" +
  "FV/2026/2;06.01.2026;Drugi Klient;;500,00;40,00;540,00";

test("csv parser handles BOM, semicolons, quotes and line numbers", () => {
  const parsed = parseCsv(
    "\ufeffnumer;kontrahent;netto\r\n\"FV;1\";\"Firma \"\"X\"\"\";100,00\r\nFV/2;Y;200,00",
  );
  assert.equal(parsed.delimiter, ";");
  assert.deepEqual(parsed.headers, ["numer", "kontrahent", "netto"]);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].line, 2);
  assert.equal(parsed.rows[0].cells[0], "FV;1");
  assert.equal(parsed.rows[0].cells[1], 'Firma "X"');
  assert.equal(parsed.rows[1].line, 3);
});

test("header aliases map Polish columns; explicit mapping wins", () => {
  const parsed = parseCsv(TEMPLATE);
  const auto = resolveImportMapping(parsed.headers);
  assert.equal(auto.number, 0);
  assert.equal(auto.counterpartyNip, 3);

  const weird = parseCsv("Doc No;When;Who;Total\nFV/1;2026-01-01;X;123,00");
  const mapped = resolveImportMapping(weird.headers, {
    number: "Doc No",
    issueDate: "When",
    counterpartyName: "Who",
    gross: "Total",
  });
  assert.equal(mapped.number, 0);
  assert.equal(mapped.net, undefined);
});

test("amounts parse to integer grosze without floats", () => {
  assert.equal(parseAmountMinor("1 234,56"), 123456);
  assert.equal(parseAmountMinor("1.234,56"), 123456);
  assert.equal(parseAmountMinor("1234.56"), 123456);
  assert.equal(parseAmountMinor("1234"), 123400);
  assert.equal(parseAmountMinor("1.234"), 123400);
  assert.equal(parseAmountMinor("-50,00 zł"), -5000);
  assert.equal(parseAmountMinor("abc"), null);
  assert.equal(parseAmountMinor(""), null);
});

test("dates accept Polish and ISO formats and reject impossible days", () => {
  assert.equal(parseImportDate("2026-01-05"), "2026-01-05");
  assert.equal(parseImportDate("05.01.2026"), "2026-01-05");
  assert.equal(parseImportDate("5/1/2026"), "2026-01-05");
  assert.equal(parseImportDate("31.02.2026"), null);
  assert.equal(parseImportDate("2026-13-01"), null);
});

test("valid rows import with derived VAT rate and exact grosze", () => {
  const result = validateImportRows(parseCsv(TEMPLATE), "sales");
  assert.equal(result.errors.length, 0);
  assert.equal(result.valid.length, 2);
  assert.equal(result.valid[0].vatRate, "23");
  assert.equal(result.valid[0].grossMinor, 123000);
  assert.equal(result.valid[1].vatRate, "8");
  assert.equal(result.valid[1].counterpartyNip, null);
});

test("third amount is derived from two given amounts", () => {
  const csv =
    "numer;data wystawienia;kontrahent;netto;brutto\n" +
    "FV/1;2026-01-05;Klient;1000,00;1230,00";
  const result = validateImportRows(parseCsv(csv), "sales");
  assert.equal(result.valid[0].vatMinor, 23000);
  assert.equal(result.valid[0].vatRate, "23");
});

test("row errors are reported per line: NIP, amounts, currency, dates", () => {
  const csv =
    "numer;data wystawienia;kontrahent;nip;netto;vat;brutto;waluta\n" +
    "FV/1;2026-01-05;Zły NIP;1234567890;100,00;23,00;123,00;PLN\n" +
    "FV/2;32.01.2026;Zła data;;100,00;23,00;123,00;PLN\n" +
    "FV/3;2026-01-05;Złe kwoty;;100,00;23,00;999,00;PLN\n" +
    "FV/4;2026-01-05;Funt;;100,00;23,00;123,00;GBP\n" +
    "FV/5;2026-01-05;; ;100,00;23,00;123,00;PLN";
  const result = validateImportRows(parseCsv(csv), "sales");
  assert.equal(result.valid.length, 0);
  assert.equal(result.errors.length, 5);
  assert.deepEqual(
    result.errors.map((e) => e.line),
    [2, 3, 4, 5, 6],
  );
  assert.match(result.errors[0].errors.join(" "), /NIP/);
  assert.match(result.errors[3].errors.join(" "), /PLN/);
});

test("sales corrections are rejected; purchase corrections allowed", () => {
  const csv =
    "numer;data wystawienia;kontrahent;netto;vat;brutto\n" +
    "KOR/1;2026-01-05;Kontrahent;-100,00;-23,00;-123,00";
  const sales = validateImportRows(parseCsv(csv), "sales");
  assert.equal(sales.valid.length, 0);
  assert.match(sales.errors[0].errors.join(" "), /korekt/i);
  const purchase = validateImportRows(parseCsv(csv), "purchase");
  assert.equal(purchase.valid.length, 1);
  assert.equal(purchase.valid[0].grossMinor, -12300);
});

test("unknown VAT rate without explicit column is an error, zw works", () => {
  const bad =
    "numer;data wystawienia;kontrahent;netto;vat;brutto\n" +
    "FV/1;2026-01-05;Klient;100,00;17,00;117,00";
  const badResult = validateImportRows(parseCsv(bad), "sales");
  assert.equal(badResult.valid.length, 0);
  assert.match(badResult.errors[0].errors.join(" "), /stawki VAT/);

  const exempt =
    "numer;data wystawienia;kontrahent;netto;vat;brutto;stawka vat\n" +
    "FV/1;2026-01-05;Klient;100,00;0,00;100,00;zw";
  const exemptResult = validateImportRows(parseCsv(exempt), "sales");
  assert.equal(exemptResult.valid[0].vatRate, "zw");
});

test("duplicates inside the file are detected, purchase key includes seller", () => {
  const csv =
    "numer;data wystawienia;kontrahent;nip;netto;vat;brutto\n" +
    "FV/1;2026-01-05;Dostawca A;5261040828;100,00;23,00;123,00\n" +
    "FV/1;2026-01-06;Dostawca B;8567346215;200,00;46,00;246,00\n" +
    "fv/1;2026-01-07;Dostawca A;5261040828;100,00;23,00;123,00";
  const result = validateImportRows(parseCsv(csv), "purchase");
  assert.equal(result.valid.length, 2);
  assert.equal(result.duplicatesInFile.length, 1);
  assert.equal(result.duplicatesInFile[0].line, 4);
});

test("invoice CSV is detected as a document, arbitrary text is not", () => {
  assert.equal(detectDocumentType(Buffer.from(TEMPLATE, "utf8"))?.type, "csv");
  assert.equal(
    detectDocumentType(Buffer.from("zwykły tekst bez struktury", "utf8")),
    null,
  );
});

test("imported historical invoice can never be sent to KSeF", () => {
  const decision = sendDecision("imported");
  assert.equal(decision.action, "blocked");
  assert.match(
    decision.action === "blocked" ? decision.reason : "",
    /historyczn/i,
  );
});

test("declared opening balance is labelled as declared in the twin", () => {
  const twin = buildTwin({
    organizationId: "org-1",
    asOf: "2026-01-10",
    accounts: [
      {
        id: "declared-1",
        name: "Saldo początkowe (deklarowane)",
        currency: "PLN",
        balanceMinor: 500000,
        balanceUpdatedAt: "2026-01-01",
        declared: true,
      },
    ],
    transactions: [],
    invoices: [],
    documents: [],
    integrations: {
      ksefConnected: false,
      ksefLastSyncAt: null,
      bankingActiveConnections: 0,
      bankingLastSyncAt: null,
    },
  });
  assert.equal(twin.cash.totalMinor, 500000);
  assert.equal(twin.cash.provenance.confidence, "medium");
  assert.match(twin.cash.provenance.note, /deklarowane/i);
});

test("onboarding metrics measure time to first value", () => {
  const metrics = onboardingMetrics({
    organizationCreatedAt: "2026-01-01T10:00:00Z",
    firstDocumentAt: "2026-01-01T10:30:00Z",
    firstPostingAt: null,
    firstBriefingAt: "2026-01-02T10:00:00Z",
  });
  assert.equal(metrics.minutesToFirstDocument, 30);
  assert.equal(metrics.minutesToFirstPosting, null);
  assert.equal(metrics.minutesToFirstBriefing, 1440);
});

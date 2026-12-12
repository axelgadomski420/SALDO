import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";

import {
  categorizeTransaction,
  extractFaInvoiceSummary,
  isValidIban,
  maskIban,
  parseAmountMinor,
  parseCsvStatement,
  parseMt940,
  scoreInvoiceMatch,
  transactionDedupeCanonical,
  type ParsedTransaction,
} from "../src/domain/banking.ts";
import { detectDocumentType } from "../src/domain/documents.ts";
import { SaltEdgeProvider } from "../src/server/banking/saltedge.ts";

// All statement fixtures below are invented test data.
const OWN_IBAN = "PL61109010140000071219812874";
const COUNTERPARTY_IBAN = "DE89370400440532013000";

test("IBAN mod-97 validation and masking", () => {
  assert.equal(isValidIban(OWN_IBAN), true);
  assert.equal(isValidIban("PL61 1090 1014 0000 0712 1981 2874"), true);
  assert.equal(isValidIban(COUNTERPARTY_IBAN), true);
  assert.equal(isValidIban("PL62109010140000071219812874"), false);
  assert.equal(isValidIban("PL6110901014000007121981287"), false);
  assert.equal(isValidIban("nie-iban"), false);
  assert.equal(maskIban(OWN_IBAN), "PL61 •••• •••• 2874");
});

test("amount parsing: Polish and English formats, no floats", () => {
  assert.equal(parseAmountMinor("1 234,56"), 123456);
  assert.equal(parseAmountMinor("1.234,56"), 123456);
  assert.equal(parseAmountMinor("1,234.56"), 123456);
  assert.equal(parseAmountMinor("-123,45"), -12345);
  assert.equal(parseAmountMinor("(123.45)"), -12345);
  assert.equal(parseAmountMinor("1,234"), 123400);
  assert.equal(parseAmountMinor("1.234"), 123400);
  assert.equal(parseAmountMinor("0,07"), 7);
  assert.equal(parseAmountMinor("12,3456"), null);
  assert.equal(parseAmountMinor("abc"), null);
  assert.equal(parseAmountMinor(""), null);
});

const MT940_FIXTURE = `:20:STARTUMS
:25:${OWN_IBAN}
:28C:00001/001
:60F:C260101PLN10000,00
:61:2601020102C1230,00NTRFFV2026-1//BANKREF1
:86:020~20Zapłata za fakturę~21FV/2026/1~32ACME Sp. z o.o.~38${COUNTERPARTY_IBAN}
:61:260103D500,00NTRFNONREF//BANKREF2
:86:020~20Składki ZUS za 12/2025~32Zakład Ubezpieczeń Społecznych
:62F:C260103PLN10730,00
-`;

test("MT940 parser: balances, structured :86:, signs, references", () => {
  const statement = parseMt940(MT940_FIXTURE);
  assert.equal(statement.accountIban, OWN_IBAN);
  assert.equal(statement.currency, "PLN");
  assert.equal(statement.openingBalanceMinor, 1_000_000);
  assert.equal(statement.closingBalanceMinor, 1_073_000);
  assert.equal(statement.errors.length, 0);
  assert.equal(statement.transactions.length, 2);
  const [credit, debit] = statement.transactions;
  assert.equal(credit.amountMinor, 123000);
  assert.equal(credit.bookingDate, "2026-01-02");
  assert.equal(credit.counterpartyName, "ACME Sp. z o.o.");
  assert.equal(credit.counterpartyAccount, COUNTERPARTY_IBAN);
  assert.match(credit.title, /FV\/2026\/1/);
  assert.equal(credit.externalId, "BANKREF1");
  assert.equal(debit.amountMinor, -50000);
  assert.equal(
    categorizeTransaction(debit, [OWN_IBAN]),
    "zus",
  );
});

test("MT940 parser reports malformed entries instead of aborting", () => {
  const statement = parseMt940(
    `:25:${OWN_IBAN}\n:60F:C260101PLN0,00\n:61:GARBAGE\n:62F:C260101PLN0,00\n`,
  );
  assert.equal(statement.transactions.length, 0);
  assert.equal(statement.errors.length, 1);
});

const CSV_PL_FIXTURE = [
  "Data operacji;Kwota;Kontrahent;Tytuł;Waluta",
  "2026-01-02;1 230,00;ACME Sp. z o.o.;Zapłata FV/2026/1;PLN",
  "03.01.2026;-500,00;Zakład Ubezpieczeń Społecznych;Składki ZUS;PLN",
  "zła-data;-10,00;X;Y;PLN",
].join("\n");

test("CSV parser: Polish format, semicolons, row errors", () => {
  const statement = parseCsvStatement(CSV_PL_FIXTURE);
  assert.equal(statement.transactions.length, 2);
  assert.equal(statement.transactions[0].amountMinor, 123000);
  assert.equal(statement.transactions[1].amountMinor, -50000);
  assert.equal(statement.transactions[1].bookingDate, "2026-01-03");
  assert.equal(statement.errors.length, 1);
  assert.equal(statement.errors[0].line, 4);
});

test("CSV parser: English amounts and debit/credit columns", () => {
  const statement = parseCsvStatement(
    [
      "Date,Debit,Credit,Counterparty,Description",
      '2026-01-02,,"1,230.00",ACME,Payment FV/2026/1',
      "2026-01-03,25.50,,Bank,Account fee",
    ].join("\n"),
  );
  assert.equal(statement.transactions.length, 2);
  assert.equal(statement.transactions[0].amountMinor, 123000);
  assert.equal(statement.transactions[1].amountMinor, -2550);
});

test("statement files are recognised by the document pipeline", () => {
  const encoder = new TextEncoder();
  assert.equal(
    detectDocumentType(encoder.encode(MT940_FIXTURE))?.type,
    "mt940",
  );
  assert.equal(
    detectDocumentType(encoder.encode(CSV_PL_FIXTURE))?.type,
    "csv",
  );
  assert.equal(
    detectDocumentType(encoder.encode("zwykły tekst bez struktury")),
    null,
  );
});

test("deterministic categorisation rules", () => {
  const tx = (title: string, name = ""): ParsedTransaction => ({
    bookingDate: "2026-01-02",
    valueDate: null,
    amountMinor: -10000,
    currency: "PLN",
    counterpartyName: name || null,
    counterpartyAccount: null,
    title,
    externalId: null,
  });
  assert.equal(categorizeTransaction(tx("Składki", "ZUS")), "zus");
  assert.equal(
    categorizeTransaction(tx("Podatek VAT-7 za 12/2025", "Urząd Skarbowy")),
    "tax_office",
  );
  assert.equal(
    categorizeTransaction(tx("Wynagrodzenie za styczeń", "Jan Kowalski")),
    "payroll",
  );
  assert.equal(
    categorizeTransaction(tx("Prowizja za przelew", "Bank")),
    "bank_fees",
  );
  assert.equal(
    categorizeTransaction({
      ...tx("Przelew"),
      counterpartyAccount: OWN_IBAN,
    }, [OWN_IBAN]),
    "own_transfer",
  );
  assert.equal(categorizeTransaction(tx("Faktura za hosting", "ACME")), "other");
});

test("match scoring requires direction and exact gross amount", () => {
  const credit: ParsedTransaction = {
    bookingDate: "2026-01-10",
    valueDate: null,
    amountMinor: 123000,
    currency: "PLN",
    counterpartyName: "ACME Sp. z o.o.",
    counterpartyAccount: null,
    title: "Zapłata za FV/2026/1",
    externalId: null,
  };
  const sales = {
    kind: "sales_invoice" as const,
    grossMinor: 123000,
    number: "FV/2026/1",
    counterpartyName: "ACME Sp. z o.o.",
    date: "2026-01-02",
  };
  const scored = scoreInvoiceMatch(credit, sales);
  assert.ok(scored.score >= 85, `score ${scored.score}`);
  assert.equal(
    scoreInvoiceMatch(credit, { ...sales, grossMinor: 123001 }).score,
    0,
  );
  assert.equal(
    scoreInvoiceMatch({ ...credit, amountMinor: -123000 }, sales).score,
    0,
  );
  const amountOnly = scoreInvoiceMatch(
    { ...credit, title: "przelew", counterpartyName: null },
    sales,
  );
  assert.equal(amountOnly.score, 50);
});

test("dedupe canonical form is stable across re-imports", () => {
  const statement = parseMt940(MT940_FIXTURE);
  const again = parseMt940(MT940_FIXTURE);
  assert.equal(
    transactionDedupeCanonical("acct", statement.transactions[0]),
    transactionDedupeCanonical("acct", again.transactions[0]),
  );
  assert.notEqual(
    transactionDedupeCanonical("acct", statement.transactions[0]),
    transactionDedupeCanonical("acct", statement.transactions[1]),
  );
});

test("FA invoice summary extraction for purchase matching", () => {
  const xml = `<?xml version="1.0"?><Faktura><Podmiot1><DaneIdentyfikacyjne><Nazwa>Dostawca SA</Nazwa></DaneIdentyfikacyjne></Podmiot1><Fa><P_1>2026-01-02</P_1><P_2>FV/9/2026</P_2><P_15>1230.00</P_15></Fa></Faktura>`;
  const summary = extractFaInvoiceSummary(xml);
  assert.equal(summary.number, "FV/9/2026");
  assert.equal(summary.grossMinor, 123000);
  assert.equal(summary.sellerName, "Dostawca SA");
  assert.equal(summary.issueDate, "2026-01-02");
});

/* ------------------------- Salt Edge adapter ------------------------- */

function mockFetch(
  handler: (url: string, init: RequestInit) => unknown,
  calls: { url: string; init: RequestInit }[],
): typeof fetch {
  return (async (url: string | URL | Request, init: RequestInit = {}) => {
    const href = String(url);
    calls.push({ url: href, init });
    const body = handler(href, init);
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
}

test("Salt Edge: customer, consent URL and signed requests", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const calls: { url: string; init: RequestInit }[] = [];
  const provider = new SaltEdgeProvider(
    {
      appId: "app-id-test",
      secret: "secret-test",
      privateKeyPem: privateKey.export({
        type: "pkcs8",
        format: "pem",
      }) as string,
      baseUrl: "https://www.saltedge.com/api/v6",
    },
    mockFetch((url) => {
      if (url.endsWith("/customers")) {
        return { data: { customer_id: "111" } };
      }
      if (url.endsWith("/connections/connect")) {
        return {
          data: {
            connect_url: "https://www.saltedge.com/connect?token=test",
            expires_at: "2026-01-02T00:00:00Z",
          },
        };
      }
      throw new Error(`unexpected ${url}`);
    }, calls),
  );

  const customerId = await provider.createCustomer("saldo-org-test");
  assert.equal(customerId, "111");
  const consent = await provider.startConsent({
    customerId,
    returnTo: "https://saldo.example/banking?state=abc",
    state: "abc",
  });
  assert.match(consent.connectUrl, /saltedge\.com\/connect/);

  const connectCall = calls[1];
  const headers = connectCall.init.headers as Record<string, string>;
  assert.equal(headers["App-id"], "app-id-test");
  assert.ok(headers.Signature, "request must be signed for live clients");
  assert.ok(headers["Expires-at"]);
  const body = JSON.parse(String(connectCall.init.body)) as {
    data: {
      customer_id: string;
      consent: { scopes: string[]; period_days: number };
      attempt: { fetch_scopes: string[]; return_to: string };
    };
  };
  assert.deepEqual(body.data.consent.scopes, ["accounts", "transactions"]);
  assert.deepEqual(body.data.attempt.fetch_scopes, [
    "accounts",
    "balance",
    "transactions",
  ]);
});

test("Salt Edge: accounts and transactions mapping with pagination", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const provider = new SaltEdgeProvider(
    {
      appId: "app",
      secret: "secret",
      privateKeyPem: null,
      baseUrl: "https://www.saltedge.com/api/v6",
    },
    mockFetch((url) => {
      if (url.includes("/accounts?")) {
        return {
          data: [
            {
              id: "222",
              name: "Rachunek firmowy",
              nature: "account",
              balance: 10730.0,
              currency_code: "PLN",
              extra: { iban: OWN_IBAN, available_amount: 10730.0 },
            },
          ],
          meta: { next_id: null },
        };
      }
      if (url.includes("/transactions?") && !url.includes("from_id")) {
        return {
          data: [
            {
              id: "333",
              account_id: "222",
              made_on: "2026-01-02",
              amount: 1230.0,
              currency_code: "PLN",
              description: "Zapłata FV/2026/1",
              extra: { payer: "ACME Sp. z o.o." },
            },
          ],
          meta: { next_id: "333" },
        };
      }
      if (url.includes("/transactions?")) {
        return {
          data: [
            {
              id: "334",
              account_id: "222",
              made_on: "2026-01-03",
              amount: -500.0,
              currency_code: "PLN",
              description: "Składki ZUS",
              extra: {},
            },
          ],
          meta: { next_id: null },
        };
      }
      throw new Error(`unexpected ${url}`);
    }, calls),
  );

  const accounts = await provider.listAccounts("999");
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].iban, OWN_IBAN);
  assert.equal(accounts[0].balanceMinor, 1_073_000);

  const transactions = await provider.listTransactions("999", "222");
  assert.equal(transactions.length, 2);
  assert.equal(transactions[0].amountMinor, 123000);
  assert.equal(transactions[0].counterpartyName, "ACME Sp. z o.o.");
  assert.equal(transactions[1].amountMinor, -50000);
});

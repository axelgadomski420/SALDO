import assert from "node:assert/strict";
import { generateKeyPairSync, createSign } from "node:crypto";
import { test } from "node:test";

import { AGENTS, bankingFindings, type AgentExtras } from "../src/domain/agents.ts";
import {
  bankFeeTrend,
  categorizeWithRules,
  consentAlertLevel,
  crossSourceDedupeCanonical,
  detectTransactionAnomalies,
  foldForMatch,
  type AnomalyTransaction,
  type CategoryRule,
} from "../src/domain/banking.ts";
import {
  loopStats,
  proposeCategoryRules,
  shadowCompareCategoryRule,
  weeklyLoopLines,
} from "../src/domain/learning.ts";
import {
  KontomatikProvider,
  parseKontomatikCommand,
  parseKontomatikImport,
  parseKontomatikSession,
} from "../src/server/banking/kontomatik.ts";
import { verifySaltEdgeCallback } from "../src/server/banking/saltedge.ts";
import { AUTONOMY_ACTIONS, EXECUTABLE_ACTIONS } from "../src/domain/autonomy.ts";
import { OPERATOR_TASK_KINDS } from "../src/domain/operator.ts";

/* Fixture in the documented Kontomatik Owner Data Model shape. */
const KONTOMATIK_XML = `<?xml version="1.0" encoding="utf-8"?>
<reply status="200 OK">
  <command id="653643" state="successful" name="DefaultImportCommand" target="Alior" institution="Alior">
    <result>
      <accounts>
        <account>
          <name>eKONTO firmowe</name>
          <iban>PL32114020040000320250132522</iban>
          <currencyBalance>1467.39</currencyBalance>
          <currencyFundsAvailable>1407.39</currencyFundsAvailable>
          <currencyName>PLN</currencyName>
          <moneyTransactions>
            <moneyTransaction>
              <transactionOn>2026-12-10</transactionOn>
              <bookedOn>2026-12-11</bookedOn>
              <currencyAmount>-250.50</currencyAmount>
              <title>Zapłata za FV/2026/12/001</title>
              <party>Dostawca Sp. z o.o.</party>
              <partyIban>PL48105000021572771618714189</partyIban>
              <kind>PRZELEW WYCHODZĄCY</kind>
              <status>DONE</status>
            </moneyTransaction>
            <moneyTransaction>
              <transactionOn>2026-12-12</transactionOn>
              <bookedOn>2026-12-12</bookedOn>
              <currencyAmount>3000.00</currencyAmount>
              <title>Wynagrodzenie &amp; premia</title>
              <party>Klient S.A.</party>
              <kind>PRZELEW PRZYCHODZĄCY</kind>
            </moneyTransaction>
            <moneyTransaction>
              <currencyAmount>not-a-number</currencyAmount>
              <title>Uszkodzony wpis</title>
            </moneyTransaction>
          </moneyTransactions>
        </account>
        <account>
          <name>Konto EUR</name>
          <iban>PL61109010140000071219812874</iban>
          <currencyBalance>500.00</currencyBalance>
          <currencyFundsAvailable>500.00</currencyFundsAvailable>
          <currencyName>EUR</currencyName>
          <moneyTransactions></moneyTransactions>
        </account>
      </accounts>
    </result>
  </command>
</reply>`;

test("kontomatik fixture: accounts, grosze, party, foreign currency, broken rows skipped", () => {
  const imported = parseKontomatikImport(KONTOMATIK_XML);
  assert.equal(imported.accounts.length, 2);
  assert.equal(imported.accounts[0].balanceMinor, 146739);
  assert.equal(imported.accounts[0].availableBalanceMinor, 140739);
  assert.equal(imported.accounts[1].currency, "EUR");
  assert.equal(imported.transactions.length, 2);
  const [outflow, inflow] = imported.transactions;
  assert.equal(outflow.amountMinor, -25050);
  assert.equal(outflow.bookingDate, "2026-12-11");
  assert.equal(outflow.valueDate, "2026-12-10");
  assert.equal(outflow.counterpartyName, "Dostawca Sp. z o.o.");
  assert.equal(inflow.amountMinor, 300000);
  assert.equal(inflow.title, "Wynagrodzenie & premia");
  // Stable derived external ids make re-imports idempotent.
  const again = parseKontomatikImport(KONTOMATIK_XML);
  assert.equal(again.transactions[0].externalId, outflow.externalId);
});

test("kontomatik command/session parsers", () => {
  assert.deepEqual(parseKontomatikCommand(KONTOMATIK_XML), {
    commandId: "653643",
    state: "successful",
    target: "Alior",
  });
  const session = parseKontomatikSession(
    '<reply><session id="3868" signature="abc123"/></reply>',
  );
  assert.deepEqual(session, { sessionId: "3868", sessionIdSignature: "abc123" });
});

test("kontomatik adapter: redirection consent + import polling with fixture fetch", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const target = String(url);
    if (target.endsWith("/v1/signin/redirection")) {
      return new Response(
        JSON.stringify({
          redirectionId: "red-1",
          redirectionLink: "https://signin.kontomatik.com/redirection/red-1",
        }),
        { status: 200 },
      );
    }
    if (target.includes("/v1/signin/redirection-status")) {
      return new Response(
        JSON.stringify({
          status: "successful",
          params: {
            sessionId: "537400032",
            sessionIdSignature: "sig",
            multipleAccessId: "ma-token-1",
            target: "Alior",
            officialName: "Alior Bank",
          },
        }),
        { status: 200 },
      );
    }
    if (target.endsWith("/v1/command/default-import.xml")) {
      return new Response(
        '<reply><command id="42" state="setup" name="DefaultImportCommand"/></reply>',
        { status: 202 },
      );
    }
    if (target.endsWith("/v1/command/42.xml")) {
      return new Response(KONTOMATIK_XML, { status: 200 });
    }
    throw new Error(`unexpected ${target}`);
  }) as typeof fetch;
  const provider = new KontomatikProvider(
    { apiKey: "test-key", clientId: "test-client", baseUrl: "https://test.api.kontomatik.com" },
    fetchFn,
    async () => undefined,
  );
  const customerId = await provider.createCustomer("saldo-org-1");
  const consent = await provider.startConsent({
    customerId,
    returnTo: "https://saldo.example/banking?organizationId=1&state=xyz",
    state: "xyz",
  });
  assert.match(consent.connectUrl, /signin\.kontomatik\.com/);
  const redirectionBody = JSON.parse(String(calls[0].init?.body)) as {
    psd2: { accessMode: string };
    ownerExternalId: string;
  };
  assert.equal(redirectionBody.psd2.accessMode, "MULTIPLE");
  assert.equal(redirectionBody.ownerExternalId, "saldo-org-1");
  assert.equal(
    (calls[0].init?.headers as Record<string, string>)["X-Api-Key"],
    "test-key",
  );

  const result = await provider.completeConsentFlow({
    customerId,
    callbackParams: { redirectionId: "red-1" },
  });
  assert.equal(result.connection.status, "active");
  assert.equal(result.connection.providerName, "Alior Bank");
  assert.equal(result.connection.secret, "ma-token-1");
  assert.equal(result.consentExpiryEstimated, true);
  assert.equal(result.accounts.length, 2);
  assert.equal(result.transactions.length, 2);
  // External id must not leak the multiple-access token.
  assert.ok(!result.connection.externalId.includes("ma-token-1"));
});

test("cross-source dedupe: same transaction from provider and statement collapses", () => {
  const fromProvider = {
    bookingDate: "2026-12-11",
    valueDate: null,
    amountMinor: -25050,
    currency: "PLN",
    counterpartyName: "Dostawca Sp. z o.o.",
    counterpartyAccount: null,
    title: "Zapłata za FV/2026/12/001",
    externalId: "saltedge-999",
  };
  const fromStatement = {
    ...fromProvider,
    counterpartyName: "DOSTAWCA SP. Z O.O.",
    title: "zapłata za fv/2026/12/001",
    externalId: null,
  };
  assert.equal(
    crossSourceDedupeCanonical("account-key", fromProvider),
    crossSourceDedupeCanonical("account-key", fromStatement),
  );
  assert.notEqual(
    crossSourceDedupeCanonical("account-key", fromProvider),
    crossSourceDedupeCanonical("account-key", {
      ...fromProvider,
      amountMinor: -25051,
    }),
  );
});

test("learned rules: counterparty rule applies, statutory built-ins win, shadow counted only", () => {
  const rules: CategoryRule[] = [
    {
      id: "r1",
      matchKind: "counterparty_name",
      matchValue: foldForMatch("Dostawca Sp. z o.o."),
      category: "bank_fees",
      status: "active",
    },
    {
      id: "r2",
      matchKind: "title_contains",
      matchValue: "abonament",
      category: "payroll",
      status: "shadow",
    },
  ];
  const tx = {
    amountMinor: -10000,
    counterpartyName: "Dostawca Sp. z o.o.",
    counterpartyAccount: null,
    title: "Abonament miesięczny",
  };
  const decision = categorizeWithRules(tx, [], rules);
  assert.equal(decision.category, "bank_fees");
  assert.equal(decision.source, "learned-rule");
  assert.deepEqual(decision.shadowRuleIds, ["r2"]);

  const zusTx = {
    amountMinor: -150000,
    counterpartyName: "Dostawca Sp. z o.o.",
    counterpartyAccount: null,
    title: "Składki ZUS za listopad",
  };
  const zusDecision = categorizeWithRules(zusTx, [], rules);
  assert.equal(zusDecision.category, "zus");
  assert.equal(zusDecision.source, "builtin");
});

test("consent alert ladder: 30/14/3/expired/unknown", () => {
  const now = new Date("2026-12-14T12:00:00Z");
  const inDays = (days: number) =>
    new Date(now.getTime() + days * 86_400_000).toISOString();
  assert.equal(consentAlertLevel(inDays(90), now).level, "ok");
  assert.equal(consentAlertLevel(inDays(30), now).level, "notice");
  assert.equal(consentAlertLevel(inDays(14), now).level, "warning");
  assert.equal(consentAlertLevel(inDays(3), now).level, "critical");
  assert.equal(consentAlertLevel(inDays(-1), now).level, "expired");
  assert.equal(consentAlertLevel(null, now).level, "unknown");
});

function anomalyTx(
  overrides: Partial<AnomalyTransaction>,
): AnomalyTransaction {
  return {
    id: "tx",
    accountId: "acc",
    bookingDate: "2026-12-01",
    amountMinor: -10000,
    currency: "PLN",
    counterpartyName: "Kontrahent",
    title: "Płatność",
    category: "other",
    ...overrides,
  };
}

test("anomalies: amount vs history, new payee, duplicate payment", () => {
  const history = [1, 2, 3, 4].map((i) =>
    anomalyTx({
      id: `h${i}`,
      bookingDate: `2026-11-0${i}`,
      amountMinor: -100000,
      counterpartyName: "Stały Dostawca",
    }),
  );
  const recent = [
    anomalyTx({
      id: "big",
      bookingDate: "2026-12-10",
      amountMinor: -450000,
      counterpartyName: "Stały Dostawca",
    }),
    anomalyTx({
      id: "new",
      bookingDate: "2026-12-11",
      amountMinor: -600000,
      counterpartyName: "Nowy Odbiorca",
    }),
    anomalyTx({
      id: "dup1",
      bookingDate: "2026-12-08",
      amountMinor: -12345,
      counterpartyName: "Inny",
    }),
    anomalyTx({
      id: "dup2",
      bookingDate: "2026-12-10",
      amountMinor: -12345,
      counterpartyName: "Inny",
    }),
  ];
  const anomalies = detectTransactionAnomalies({ recent, history });
  const kinds = anomalies.map((a) => `${a.kind}:${a.transactionId}`).sort();
  assert.deepEqual(kinds, [
    "amount-vs-history:big",
    "duplicate-payment:dup2",
    "new-payee:new",
  ]);
});

test("bank fee trend: rising only beyond +50% and 50 zł", () => {
  const fees = (date: string, amount: number) =>
    anomalyTx({
      id: `${date}-${amount}`,
      bookingDate: date,
      amountMinor: -amount,
      category: "bank_fees",
      counterpartyName: "Bank",
    });
  const rising = bankFeeTrend({
    transactions: [fees("2026-11-01", 10000), fees("2026-12-10", 20000)],
    asOf: "2026-12-14",
  });
  assert.equal(rising.rising, true);
  const noise = bankFeeTrend({
    transactions: [fees("2026-11-01", 1000), fees("2026-12-10", 2000)],
    asOf: "2026-12-14",
  });
  assert.equal(noise.rising, false);
});

test("rule proposals: evidence threshold, contradictions block, shadow comparison", () => {
  const correction = (name: string, to: string) => ({
    counterpartyName: name,
    title: "Płatność",
    fromCategory: "other",
    toCategory: to,
    createdAt: "2026-12-01T00:00:00Z",
  });
  const history = [
    { counterpartyName: "Dostawca", title: "Płatność", category: "bank_fees", categorySource: "user" },
    { counterpartyName: "Dostawca", title: "Płatność", category: "bank_fees", categorySource: "user" },
    { counterpartyName: "Dostawca", title: "Płatność", category: "other", categorySource: "builtin" },
  ];
  // Below threshold: no proposal.
  assert.equal(
    proposeCategoryRules({
      corrections: [correction("Dostawca", "bank_fees"), correction("Dostawca", "bank_fees")],
      history,
      existingRuleKeys: new Set(),
    }).length,
    0,
  );
  // At threshold: proposal with shadow verdict.
  const drafts = proposeCategoryRules({
    corrections: [
      correction("Dostawca", "bank_fees"),
      correction("Dostawca", "bank_fees"),
      correction("Dostawca", "bank_fees"),
    ],
    history,
    existingRuleKeys: new Set(),
  });
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].evidenceCount, 3);
  assert.equal(drafts[0].shadow.wouldMatch, 3);
  assert.equal(drafts[0].shadow.wouldAgree, 2);
  // Contradictory correction blocks.
  assert.equal(
    proposeCategoryRules({
      corrections: [
        correction("Dostawca", "bank_fees"),
        correction("Dostawca", "bank_fees"),
        correction("Dostawca", "bank_fees"),
        correction("Dostawca", "payroll"),
      ],
      history,
      existingRuleKeys: new Set(),
    }).length,
    0,
  );
  // Shadow: overriding a user-set category is risky.
  const risky = shadowCompareCategoryRule({
    matchValue: "dostawca",
    matchKind: "counterparty_name",
    category: "payroll",
    history,
  });
  assert.equal(risky.verdict, "risky");
});

test("loop stats: drift only with enough sample, weekly lines label small samples", () => {
  const drift = loopStats({
    loop: "matching",
    current: { sample: 10, successes: 5 },
    prior: { sample: 10, successes: 9 },
    note: "test",
  });
  assert.equal(drift.drift, true);
  const small = loopStats({
    loop: "matching",
    current: { sample: 2, successes: 0 },
    prior: { sample: 10, successes: 9 },
    note: "test",
  });
  assert.equal(small.drift, false);
  assert.equal(small.smallSample, true);
  const lines = weeklyLoopLines([drift]);
  assert.match(lines[0], /ALERT DRYFU/);
});

test("collective: BANKING in 21-agent collective and emits findings", () => {
  assert.equal(AGENTS.length, 21);
  assert.ok(AGENTS.some((agent) => agent.id === "banking"));
  const extras: AgentExtras = {
    transactions: [],
    problematicInvoices: [],
    pendingDocumentsOld: [],
    rejectedDocuments: [],
    banking: {
      connections: [
        {
          id: "c1",
          provider: "kontomatik",
          providerName: "Alior Bank",
          status: "active",
          consentExpiresAt: "2026-12-17T00:00:00Z",
          consentDaysLeft: 3,
          consentLevel: "critical",
          lastSyncAt: "2026-12-13T00:00:00Z",
          lastError: null,
          syncFailures: 0,
        },
      ],
      anomalies: [
        {
          kind: "duplicate-payment",
          transactionId: "t1",
          counterpartyName: "Dostawca",
          amountMinor: -12345,
          currency: "PLN",
          bookingDate: "2026-12-10",
          detail: "Identyczna płatność wystąpiła już wcześniej.",
          severity: "critical",
        },
      ],
      bankFees: { last30Minor: 20000, prior30Minor: 10000, rising: true },
      inactiveAccounts: [],
      foreignCurrencyAccounts: 1,
      highConfidenceMatches: [
        { id: "m1", score: 92, amountMinor: 30000, currency: "PLN", label: "FV/1" },
      ],
    },
  };
  const findings = bankingFindings(extras);
  const types = findings.map((f) => f.type).sort();
  assert.deepEqual(types, [
    "banking-anomaly-duplicate-payment",
    "banking-consent-expiring",
    "banking-fees-rising",
    "banking-matches-ready",
  ]);
  assert.ok(findings.every((f) => f.agentId === "banking"));
});

test("mandate action confirm-bank-match is executable; payments stay forbidden", () => {
  assert.ok((AUTONOMY_ACTIONS as readonly string[]).includes("confirm-bank-match"));
  assert.ok(EXECUTABLE_ACTIONS.includes("confirm-bank-match"));
  assert.ok(!(AUTONOMY_ACTIONS as readonly string[]).includes("execute-payment"));
  assert.ok((OPERATOR_TASK_KINDS as readonly string[]).includes("banking-sync"));
});

test("salt edge callback signature verification", () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const publicPem = publicKey.export({ type: "spki", format: "pem" }) as string;
  const body = JSON.stringify({ data: { connection_id: "123" } });
  const url = "https://saldo.example/api/banking/webhooks/saltedge/success";
  const signature = createSign("RSA-SHA256")
    .update(`${url}|${body}`)
    .sign(privateKey, "base64");
  assert.equal(
    verifySaltEdgeCallback({ callbackUrl: url, body, signature, publicKeyPem: publicPem }),
    true,
  );
  assert.equal(
    verifySaltEdgeCallback({ callbackUrl: url, body: body + "x", signature, publicKeyPem: publicPem }),
    false,
  );
  assert.equal(
    verifySaltEdgeCallback({ callbackUrl: url, body, signature, publicKeyPem: null }),
    false,
  );
});

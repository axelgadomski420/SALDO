import assert from "node:assert/strict";
import { test } from "node:test";

import { buildBriefing, renderBriefingHtml, renderBriefingMarkdown } from "../src/domain/briefing.ts";
import { forecastCashflow } from "../src/domain/forecast.ts";
import { enPhrases, plPhrases } from "../src/domain/i18n-phrases.ts";
import { plUiPhrases } from "../src/domain/i18n-phrases-ui.ts";
import { enUiPhrases } from "../src/domain/i18n-phrases-ui-en.ts";
import { legalDocumentLocalized } from "../src/domain/legalDocuments.ts";
import {
  localizeDeep,
  phraseFor,
  translatePhrase,
} from "../src/domain/phrase.ts";
import { buildTwin } from "../src/domain/twin.ts";
// @ts-expect-error plain-JS scanner shared with scripts/i18n-scan.mjs CLI
import { scanUi } from "../scripts/i18n-scan.mjs";

test("i18n coverage: no hard-coded Polish UI strings outside ph()/t()", () => {
  const findings = scanUi(process.cwd()) as {
    file: string;
    line: number;
    text: string;
  }[];
  assert.deepEqual(
    findings.map((f) => `${f.file}:${f.line} ${f.text}`),
    [],
  );
});

test("phrase dictionaries are complete with matching placeholders", () => {
  for (const [pl, en] of [
    [plPhrases, enPhrases],
    [plUiPhrases, enUiPhrases],
  ] as const) {
    assert.deepEqual(Object.keys(en).sort(), Object.keys(pl).sort());
    for (const key of Object.keys(pl) as (keyof typeof pl)[]) {
      assert.ok(en[key].trim().length > 0, `empty EN for ${key}`);
      assert.deepEqual(
        [...en[key].matchAll(/\{\d+\}/g)].map((m) => m[0]).sort(),
        [...key.matchAll(/\{\d+\}/g)].map((m) => m[0]).sort(),
        `placeholder mismatch for ${key}`,
      );
    }
  }
  assert.ok(Object.keys(plUiPhrases).length > 1400);
  assert.ok(Object.keys(plPhrases).length > 3300);
});

test("phraseFor and translatePhrase handle templates and user data", () => {
  assert.equal(
    phraseFor("en", "Saldo gotówki bez zmian: {0}.", "5 000,00 zł"),
    "Cash balance unchanged: 5 000,00 zł.",
  );
  assert.equal(
    translatePhrase("en", "Saldo gotówki bez zmian: 5 000,00 zł."),
    "Cash balance unchanged: 5 000,00 zł.",
  );
  assert.equal(translatePhrase("pl", "Saldo gotówki bez zmian: 1 zł."), "Saldo gotówki bez zmian: 1 zł.");
  // User data that matches no template is untouched.
  assert.equal(translatePhrase("en", "Firma Żółwik i Syn sp. z o.o."), "Firma Żółwik i Syn sp. z o.o.");
});

test("localizeDeep translates labels but not identifiers or user data", () => {
  const payload = {
    id: "123e4567-e89b-12d3-a456-426614174000",
    status: "open",
    legalName: "Żółwik i Syn",
    title: "Duże transakcje bez dopasowania",
    recommendation: "Przejrzyj propozycje dopasowań w bankowości lub dołącz brakujące dokumenty.",
    items: [{ text: "Saldo gotówki bez zmian: 1,00 zł." }],
  };
  const localized = localizeDeep(payload, "en");
  assert.equal(localized.id, payload.id);
  assert.equal(localized.status, "open");
  assert.equal(localized.legalName, "Żółwik i Syn");
  assert.match(localized.title, /[A-Za-z]/);
  assert.doesNotMatch(localized.title, /[ąćęłńóśźż]/i);
  assert.doesNotMatch(localized.recommendation, /[ąćęłńóśźż]/i);
  assert.equal(localized.items[0].text, "Cash balance unchanged: 1,00 zł.");
  assert.equal(localizeDeep(payload, "pl"), payload);
});

test("briefing generated in English has English sections and items", () => {
  const twin = buildTwin({
    organizationId: "org-1",
    asOf: "2026-12-12",
    accounts: [
      {
        id: "acc-1",
        name: "Konto firmowe",
        currency: "PLN",
        balanceMinor: 500_000,
        balanceUpdatedAt: "2026-12-12T08:00:00Z",
      },
    ],
    transactions: [],
    invoices: [
      {
        id: "inv-1",
        number: "FV/2026/1",
        buyerName: "Klient A",
        buyerNip: null,
        issueDate: "2026-11-01",
        paymentDueDate: "2026-11-15",
        grossMinor: 123_000,
        vatMinor: 23_000,
        status: "accepted",
        paidMinor: 0,
      },
    ],
    documents: [],
    integrations: {
      ksefConnected: true,
      ksefLastSyncAt: "2026-12-11T10:00:00Z",
      bankingActiveConnections: 1,
      bankingLastSyncAt: "2026-12-11T10:00:00Z",
    },
    tax: {
      period: "2026-12",
      vatOutputMinor: 23_000,
      vatInputMinor: 0,
      vatPayableMinor: 23_000,
      vatExcessMinor: 0,
      vatDueDate: "2027-01-25",
      complete: true,
      warnings: [],
      nextObligation: null,
    },
  });
  const briefing = buildBriefing({
    organizationName: "Test Company",
    date: "2026-12-12",
    timezone: "Europe/Warsaw",
    language: "en",
    twin,
    forecast: forecastCashflow({
      asOf: "2026-12-12",
      days: 90,
      startingMinor: twin.cash.totalMinor,
      receivables: [],
      recurringCharges: [],
      vatDue: { amountMinor: 23_000, dueDate: "2027-01-25" },
    }),
    previous: null,
    activity: {
      lines: ["Agent CFO zakończył analizę: 1 nowych ustaleń."],
      newDocuments: 2,
      newInvoices: 1,
      newTransactions: 3,
    },
    findings: [
      {
        agentId: "guardian",
        severity: "critical",
        title: "Duże transakcje bez dopasowania",
        recommendation: "Przejrzyj propozycje dopasowań w bankowości lub dołącz brakujące dokumenty.",
        status: "open",
      },
    ],
    obligations: [
      {
        title: "ZUS — składki",
        period: "2026-11",
        dueDate: "2026-12-21",
        status: "upcoming",
        estimatedAmountMinor: 192_676,
      },
    ],
    reviewQueueCount: 2,
    needsReconciliationCount: 1,
    risingCosts: [{ category: "other", currentMinor: 200_000, previousMinor: 100_000 }],
  });
  assert.deepEqual(
    briefing.sections.map((s) => s.title),
    ["What changed", "What may happen", "Actions taken by SALDO", "Needs attention", "Opportunities"],
  );
  const allText = [
    briefing.headline,
    ...briefing.sections.flatMap((s) => s.items.map((i) => i.text)),
  ].join("\n");
  assert.doesNotMatch(allText, /[ąćęńóśźż]/i, allText);
  assert.match(renderBriefingMarkdown(briefing), /What changed/);
  const html = renderBriefingHtml(briefing);
  assert.match(html, /lang="en"/);
  assert.doesNotMatch(html, /[ąćęńóśźż]/i);
});

test("legal documents: English is informational, Polish binding", () => {
  const en = legalDocumentLocalized("regulamin", "en");
  assert.ok(en);
  assert.match(en.draftNotice, /Polish version.*binding/i);
  assert.doesNotMatch(en.title, /[ąćęłńóśźż]/i);
  const pl = legalDocumentLocalized("regulamin", "pl");
  assert.ok(pl);
  assert.match(pl.draftNotice, /SZKIC DO WERYFIKACJI PRAWNIKA/);
});

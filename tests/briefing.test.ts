import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildBriefing,
  DEFAULT_BRIEFING_SETTINGS,
  escapeHtml,
  isBriefingDue,
  localDateInTimezone,
  localTimeInTimezone,
  renderBriefingHtml,
  renderBriefingMarkdown,
  validateBriefingSettings,
  verifyCronSecret,
  type BriefingInput,
} from "../src/domain/briefing.ts";
import { forecastCashflow } from "../src/domain/forecast.ts";
import { can } from "../src/domain/organizations.ts";
import { buildTwin, type TwinInput } from "../src/domain/twin.ts";

const AS_OF = "2026-12-12";

function twinInput(partial: Partial<TwinInput> = {}): TwinInput {
  return {
    organizationId: "org-1",
    asOf: AS_OF,
    accounts: [
      {
        id: "acc-1",
        name: "Konto firmowe",
        currency: "PLN",
        balanceMinor: 500_000,
        balanceUpdatedAt: "2026-12-12T08:00:00Z",
      },
    ],
    transactions: [
      {
        id: "tx-1", bookingDate: "2026-12-01", amountMinor: 300_000,
        category: "other", counterpartyName: "Klient A", title: "",
        matchStatus: "unmatched",
      },
      {
        id: "tx-2", bookingDate: "2026-12-05", amountMinor: -150_000,
        category: "zus", counterpartyName: "ZUS", title: "",
        matchStatus: "unmatched",
      },
    ],
    invoices: [
      {
        id: "inv-1", number: "FV/2026/1", buyerName: "Klient <A>",
        buyerNip: null, issueDate: "2026-11-01",
        paymentDueDate: "2026-11-15", grossMinor: 123_000,
        vatMinor: 23_000, status: "accepted", paidMinor: 0,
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
    ...partial,
  };
}

function briefingInput(partial: Partial<BriefingInput> = {}): BriefingInput {
  const twin = buildTwin(twinInput());
  return {
    organizationName: "Testowa <Firma> & Syn",
    date: AS_OF,
    timezone: "Europe/Warsaw",
    twin,
    forecast: forecastCashflow({
      asOf: AS_OF,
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
        title: "Duża niedopasowana transakcja",
        recommendation: "Sprawdź transakcję.",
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
    risingCosts: [
      { category: "other", currentMinor: 200_000, previousMinor: 100_000 },
    ],
    ...partial,
  };
}

test("briefing has all five sections with rule-based headline", () => {
  const briefing = buildBriefing(briefingInput());
  assert.deepEqual(
    briefing.sections.map((s) => s.id),
    ["changes", "future", "actions", "attention", "opportunities"],
  );
  // Critical finding drives the headline.
  assert.match(briefing.headline, /krytyczne wymaga uwagi/);
  const future = briefing.sections[1].items.map((i) => i.text).join("\n");
  assert.match(future, /ZUS — składki/);
  assert.match(future, /szacunkowo/);
  assert.match(future, /Przeterminowane należności/);
  const attention = briefing.sections[3].items.map((i) => i.text).join("\n");
  assert.match(attention, /Kolejka weryfikacji dokumentów: 2/);
  assert.match(attention, /do uzgodnienia/);
  const opportunities = briefing.sections[4].items.map((i) => i.text).join("\n");
  assert.match(opportunities, /Przypomnienia o płatności/);
  assert.match(opportunities, /\+100%/);
});

test("diff against previous briefing summary", () => {
  const briefing = buildBriefing(
    briefingInput({
      previous: {
        cashMinor: 400_000,
        openReceivablesMinor: 100_000,
        overdueReceivablesMinor: 100_000,
        healthScore: 50,
      },
    }),
  );
  const changes = briefing.sections[0].items.map((i) => i.text).join("\n");
  assert.match(changes, /Saldo gotówki \+1.?000,00\s+zł/);
  assert.match(changes, /Otwarte należności/);
  assert.match(changes, /W ostatnich 24 h przybyło: 2 nowych dokumentów/);
});

test("first briefing and empty organization are honest about missing data", () => {
  const first = buildBriefing(briefingInput());
  assert.match(first.sections[0].items[0].text, /pierwszy briefing/);

  const emptyTwin = buildTwin(
    twinInput({ accounts: [], transactions: [], invoices: [], documents: [] }),
  );
  const empty = buildBriefing(
    briefingInput({
      twin: emptyTwin,
      findings: [],
      obligations: [],
      reviewQueueCount: 0,
      needsReconciliationCount: 0,
      risingCosts: [],
      activity: { lines: [], newDocuments: 0, newInvoices: 0, newTransactions: 0 },
    }),
  );
  assert.match(empty.headline, /Brak danych o firmie/);
  assert.match(empty.sections[0].items[0].text, /Brak danych/);
  assert.match(empty.sections[1].items[0].text, /Brak danych do prognozy/);
});

test("markdown and HTML renderers escape and format Polish amounts", () => {
  const briefing = buildBriefing(briefingInput());
  const markdown = renderBriefingMarkdown(briefing);
  assert.match(markdown, /# SALDO Daily Briefing/);
  assert.match(markdown, /## Co się zmieniło/);
  assert.match(markdown, /szacunkami/);
  const html = renderBriefingHtml(briefing);
  assert.match(html, /Testowa &lt;Firma&gt; &amp; Syn/);
  assert.doesNotMatch(html, /<Firma>/);
  assert.equal(escapeHtml(`<a href="x">'`), "&lt;a href=&quot;x&quot;&gt;&#39;");
});

test("local date/time in timezone and cron due selection", () => {
  // 2026-12-12T23:30Z is already 2026-12-13 00:30 in Warsaw (CET, UTC+1).
  const instant = new Date("2026-12-12T23:30:00Z");
  assert.equal(localDateInTimezone(instant, "Europe/Warsaw"), "2026-12-13");
  assert.equal(localTimeInTimezone(instant, "Europe/Warsaw"), "00:30");
  assert.equal(localDateInTimezone(instant, "UTC"), "2026-12-12");

  const settings = { ...DEFAULT_BRIEFING_SETTINGS, localTime: "07:00" };
  const morning = new Date("2026-12-12T06:30:00Z"); // 07:30 Warsaw
  assert.equal(isBriefingDue(settings, morning, new Set()), true);
  // Idempotent: today's briefing already exists.
  assert.equal(
    isBriefingDue(settings, morning, new Set(["2026-12-12"])),
    false,
  );
  const early = new Date("2026-12-12T05:30:00Z"); // 06:30 Warsaw
  assert.equal(isBriefingDue(settings, early, new Set()), false);
  assert.equal(
    isBriefingDue({ ...settings, enabled: false }, morning, new Set()),
    false,
  );
});

test("settings validation and cron secret verification", () => {
  assert.equal(validateBriefingSettings({}).ok, true);
  assert.equal(validateBriefingSettings({ localTime: "25:00" }).ok, false);
  assert.equal(validateBriefingSettings({ timezone: "Mars/Olympus" }).ok, false);
  assert.equal(validateBriefingSettings({ channels: ["sms"] }).ok, false);
  const withEmail = validateBriefingSettings({ channels: ["email"] });
  assert.equal(withEmail.ok, true);
  if (withEmail.ok) assert.deepEqual(withEmail.value.channels, ["in_app", "email"]);

  assert.equal(verifyCronSecret("secret", undefined), "not-configured");
  assert.equal(verifyCronSecret(null, "secret"), "mismatch");
  assert.equal(verifyCronSecret("wrong", "secret"), "mismatch");
  assert.equal(verifyCronSecret("secret", "secret"), "ok");
});

test("briefing permissions: manage is owner/admin only", () => {
  assert.equal(can("owner", "briefing:manage"), true);
  assert.equal(can("admin", "briefing:manage"), true);
  assert.equal(can("accountant", "briefing:manage"), false);
  assert.equal(can("accountant", "briefing:read"), true);
  assert.equal(can("viewer", "briefing:read"), true);
  assert.equal(can("viewer", "briefing:manage"), false);
});

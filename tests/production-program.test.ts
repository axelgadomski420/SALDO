import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  DISPUTE_DEADLINE_KIND,
  DISPUTE_STEP_TEMPLATES,
  canSubmitEvidence,
  disputeEvidenceDue,
  disputeOutcome,
  isDisputeActionable,
  isDisputeClosedByStripe,
} from "../src/domain/billingDisputes.ts";
import {
  CHAT_QUICK_COMMANDS,
  classifyChatCommand,
  composeReadAnswer,
  pickFocusItem,
  type ChatReadFigures,
} from "../src/domain/chat.ts";
import {
  OWNERSHIP_TRANSFER_TTL_DAYS,
  canInitiateOwnershipTransfer,
  effectiveTransferStatus,
  evaluateTransferDecision,
  validateTransferTarget,
} from "../src/domain/ownershipTransfer.ts";
import { PLANS } from "../src/domain/pricing.ts";

/* ---- Spory płatnicze (Część A pkt 4) ---- */

test("spory: procedura ma uporządkowane kroki, a termin dowodowy jest urzędowy", () => {
  assert.ok(DISPUTE_STEP_TEMPLATES.length >= 5);
  const orders = DISPUTE_STEP_TEMPLATES.map((s) => s.sortOrder);
  assert.deepEqual(orders, [...orders].sort((a, b) => a - b));
  // Termin dowodowy pochodzi od Stripe (instytucji), nigdy nie jest
  // ustawowy ani przewidywany przez AI.
  assert.equal(DISPUTE_DEADLINE_KIND, "official");
});

test("spory: termin dowodowy liczony z due_by Stripe; brak pola = brak terminu", () => {
  const due = disputeEvidenceDue(1_767_225_600);
  assert.ok(due);
  assert.equal(due?.dueDate, "2026-01-01");
  assert.equal(disputeEvidenceDue(undefined), null);
  assert.equal(disputeEvidenceDue(null), null);
  assert.equal(disputeEvidenceDue("2026-01-02"), null);
});

test("spory: statusy Stripe rozróżniają akcję, zamknięcie i wynik", () => {
  assert.equal(isDisputeActionable("needs_response"), true);
  assert.equal(isDisputeActionable("warning_needs_response"), true);
  assert.equal(isDisputeActionable("under_review"), false);
  assert.equal(isDisputeClosedByStripe("won"), true);
  assert.equal(isDisputeClosedByStripe("needs_response"), false);
  assert.equal(disputeOutcome("won"), "won");
  assert.equal(disputeOutcome("lost"), "lost");
  assert.equal(disputeOutcome("under_review"), null);
});

test("spory: wysyłka dowodów wymaga przyjęcia, zabezpieczenia i zebrania dowodów", () => {
  assert.equal(canSubmitEvidence(["acknowledge", "secure-records"]), false);
  assert.equal(
    canSubmitEvidence(["acknowledge", "secure-records", "gather-evidence"]),
    true,
  );
  assert.equal(canSubmitEvidence([]), false);
});

/* ---- Transfer własności (Część A pkt 5) ---- */

test("transfer: inicjuje tylko właściciel; cel walidowany; TTL 7 dni", () => {
  assert.equal(canInitiateOwnershipTransfer("owner"), true);
  assert.equal(canInitiateOwnershipTransfer("admin"), false);
  assert.equal(canInitiateOwnershipTransfer("viewer"), false);
  assert.equal(OWNERSHIP_TRANSFER_TTL_DAYS, 7);
  assert.equal(
    validateTransferTarget({
      initiatorEmail: "ja@example.com",
      targetEmail: "Nowy@Example.com ",
    }).ok,
    true,
  );
  assert.equal(
    validateTransferTarget({
      initiatorEmail: "ja@example.com",
      targetEmail: "JA@example.com",
    }).ok,
    false,
  );
  assert.equal(
    validateTransferTarget({
      initiatorEmail: "ja@example.com",
      targetEmail: "nie-email",
    }).ok,
    false,
  );
});

test("transfer: decyzja wymaga adresata, statusu pending i terminu", () => {
  const now = new Date("2026-12-15T10:00:00Z");
  const pending = {
    status: "pending" as const,
    toEmail: "nowy@example.com",
    expiresAt: "2026-12-20T10:00:00.000Z",
  };
  assert.equal(
    evaluateTransferDecision({
      transfer: pending,
      actorEmail: "nowy@example.com",
      now,
    }).ok,
    true,
  );
  assert.equal(
    evaluateTransferDecision({
      transfer: pending,
      actorEmail: "inny@example.com",
      now,
    }).ok,
    false,
  );
  assert.equal(
    evaluateTransferDecision({
      transfer: { ...pending, status: "accepted" as const },
      actorEmail: "nowy@example.com",
      now,
    }).ok,
    false,
  );
  assert.equal(
    evaluateTransferDecision({
      transfer: { ...pending, expiresAt: "2026-12-14T10:00:00.000Z" },
      actorEmail: "nowy@example.com",
      now,
    }).ok,
    false,
  );
  assert.equal(
    effectiveTransferStatus(
      { ...pending, expiresAt: "2026-12-14T10:00:00.000Z" },
      now,
    ),
    "expired",
  );
  assert.equal(
    effectiveTransferStatus({ ...pending, status: "accepted" as const }, now),
    "accepted",
  );
});

/* ---- Czat i Spokój (Część B) ---- */

const FIGURES: ChatReadFigures = {
  approvals: [
    { title: "Propozycja mózgu", source: "core_brain", state: "pending" },
    { title: "Księgowanie OCR", source: "operator", state: "pending" },
    { title: "Wysyłka KSeF", source: "operator", state: "pending" },
  ],
  overdue: { count: 2, totalOpenMinor: 173_00 },
  deadlines: [
    { title: "VAT-7", dueDate: "2026-12-20", kind: "statutory", caseNumber: "SPR-2" },
  ],
  forecast: {
    startingKnown: true,
    freeCashMinor: 500_00,
    baseEndingMinor: 420_00,
    firstNegativeDate: null,
  },
  cases: [{ number: "SPR-1", title: "Kontrola ZUS", status: "open" }],
  focus: null,
};

test("czat: klasyfikacja rozróżnia zapytania od poleceń akcji", () => {
  const approvals = classifyChatCommand("co czeka na akceptację?");
  assert.equal(approvals.kind, "read");
  assert.equal(approvals.kind === "read" && approvals.query, "approvals");
  const overdue = classifyChatCommand("Pokaż zaległości");
  assert.equal(overdue.kind === "read" && overdue.query, "overdue");
  const deadlines = classifyChatCommand("jakie mam terminy?");
  assert.equal(deadlines.kind === "read" && deadlines.query, "deadlines");
  const forecast = classifyChatCommand("jak wygląda płynność?");
  assert.equal(forecast.kind === "read" && forecast.query, "forecast");
  const focus = classifyChatCommand("co dziś najważniejsze?");
  assert.equal(focus.kind === "read" && focus.query, "focus");
  assert.equal(classifyChatCommand("wystaw fakturę dla ACME za usługę").kind, "action");
  assert.equal(classifyChatCommand("zamknij miesiąc").kind, "action");
  assert.equal(classifyChatCommand("ładna dziś pogoda").kind, "unknown");
});

test("czat: odpowiedź odczytowa powstaje z liczb figur, nie z szablonu bez danych", () => {
  const overdue = composeReadAnswer("overdue", FIGURES);
  assert.ok(overdue.includes("2")); // liczba pozycji z figur
  assert.ok(overdue.includes("173,00")); // suma z figur (Intl: NBSP przed zł)
  const approvals = composeReadAnswer("approvals", FIGURES);
  assert.ok(approvals.includes("3"));
  assert.ok(approvals.includes("Propozycja mózgu"));
  const empty = composeReadAnswer("overdue", {
    ...FIGURES,
    overdue: { count: 0, totalOpenMinor: 0 },
  });
  assert.ok(empty.includes("Brak przeterminowanych"));
  const deadlines = composeReadAnswer("deadlines", FIGURES);
  assert.ok(deadlines.includes("statutory"));
  const forecast = composeReadAnswer("forecast", FIGURES);
  assert.ok(forecast.includes("500,00"));
  const noForecast = composeReadAnswer("forecast", { ...FIGURES, forecast: null });
  assert.ok(noForecast.includes("salda początkowego"));
});

test("czat: przyciski-skróty prowadzą do pytań, nie do odpowiedzi", () => {
  assert.ok(CHAT_QUICK_COMMANDS.length >= 4);
  for (const command of CHAT_QUICK_COMMANDS) {
    assert.equal(classifyChatCommand(command.text).kind, "read");
  }
});

test("Spokój: fokus to dokładnie pierwsza pozycja briefu dnia albo nic", () => {
  const items = [{ kind: "a" }, { kind: "b" }] as never[];
  assert.equal(pickFocusItem(items), items[0]);
  assert.equal(pickFocusItem([]), null);
});

/* ---- Landing bez fikcji (Część A pkt 1) ---- */

test("landing: ceny wyłącznie z PLANS i zero wymyślonych opinii/statystyk", () => {
  const source = readFileSync(
    new URL("../src/app/page.tsx", import.meta.url),
    "utf8",
  ).replace(/\/\*[\s\S]*?\*\//g, "");
  assert.ok(source.includes("PLANS"), "landing korzysta z rejestru cen");
  assert.ok(
    !/\b\d{2,3}\s?zł/.test(source.replace(/PLANS/g, "")),
    "brak twardo wpisanych cen poza PLANS",
  );
  const fiction = [
    /opini[ae]/i, /recenzj/i, /polecaj/i, /zaufało/i,
    /klientów z nami/i, /oszczędza \d/i, /gwiazdek/i,
  ];
  for (const pattern of fiction) {
    assert.ok(!pattern.test(source), `landing bez fikcji: ${pattern}`);
  }
  // Rejestr cen: cztery profile PRO z cenami właściciela.
  assert.deepEqual(
    PLANS.map((plan) => plan.monthlyGross.minor).sort((a, b) => a - b),
    [9900, 14900, 49900, 49900],
  );
});

test("status: strona statusu czyta prawdziwe kontrole zdrowia", () => {
  const source = readFileSync(
    new URL("../src/app/status/page.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(source.includes("checkReadiness"));
  assert.ok(!/99[.,]\d+\s?%/.test(source), "brak wymyślonego uptime");
});

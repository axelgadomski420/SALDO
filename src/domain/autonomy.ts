/**
 * SALDO AUTONOMOUS (Etap IV) — mandates and the full PCAFE protocol.
 *
 * Hard boundaries from the master prompt, enforced here in code, not
 * just documented:
 *  - never independent loans, free disposal of money, bypassing
 *    safeguards, or hiding operations;
 *  - autonomous execution exists ONLY for reversible/internal actions
 *    and KSeF invoice sending inside an explicit owner mandate:
 *    booking a posting proposal that meets mandate criteria, sending a
 *    sales invoice to KSeF when configured and within limits, and a
 *    receivable reminder e-mail only when the mandate explicitly covers
 *    it and SMTP is configured;
 *  - bank payments are NEVER executed: SALDO only prepares a payment
 *    package (transfer proposal with data) for a human to accept and
 *    pay in their own bank. There is no payment API in this stage.
 *
 * Every operation runs Plan → Check → Approve → Fetch/execute →
 * Evaluate. Approval is automatic only inside a mandate that passes
 * every limit; anything outside waits for a human. Execution requires a
 * one-time token bound to the hash of the checked package, so changing
 * any parameter after approval invalidates the token. The owner can
 * pause all autonomy (kill switch) or revoke a mandate immediately.
 *
 * Money is integer grosze. All functions here are pure and
 * deterministic; the server layer persists state and performs effects.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { isValidEmail, isValidNip, normalizeNip } from "./organizations.ts";
import {
  buildKsefPaymentMarking,
  type KsefIdentifierKind,
  type KsefInvoiceSource,
  type KsefMarkedInvoice,
  type KsefPaymentKind,
} from "./ksefPayments.ts";

export const AUTONOMY_ACTIONS = [
  "post-proposal",
  "send-invoice-ksef",
  "send-correction-ksef",
  "send-receivable-reminder",
  "prepare-payment-package",
  "confirm-bank-match",
] as const;

export type AutonomyAction = (typeof AUTONOMY_ACTIONS)[number];

export const AUTONOMY_ACTION_LABELS: Record<AutonomyAction, string> = {
  "post-proposal": "Księgowanie propozycji dekretacji",
  "send-invoice-ksef": "Wysyłka faktury sprzedażowej do KSeF",
  "send-correction-ksef": "Wysyłka faktury korygującej (KOR) do KSeF",
  "send-receivable-reminder": "Przypomnienie o należności (e-mail)",
  "prepare-payment-package":
    "Przygotowanie pakietu płatności (bez wykonania przelewu)",
  "confirm-bank-match":
    "Potwierdzenie dopasowania transakcja–faktura o wysokiej pewności",
};

/** Actions that may execute autonomously inside a mandate. */
export const EXECUTABLE_ACTIONS: readonly AutonomyAction[] = [
  "post-proposal",
  "send-invoice-ksef",
  "send-correction-ksef",
  "send-receivable-reminder",
  "confirm-bank-match",
];

/**
 * Actions that must never be autonomous, in any mandate, ever. They are
 * rejected by name so an agent or API caller gets an explicit refusal
 * instead of a silent no-op.
 */
export const FORBIDDEN_AUTONOMY_ACTIONS: readonly string[] = [
  "execute-payment",
  "payment",
  "bank-transfer",
  "take-loan",
  "sign-contract",
  "change-contract",
  "grant-mandate",
  "change-permissions",
  "change-tax-rules",
  "delete-data",
];

export function isAutonomyAction(raw: unknown): raw is AutonomyAction {
  return (
    typeof raw === "string" &&
    (AUTONOMY_ACTIONS as readonly string[]).includes(raw)
  );
}

export type MandateStatus = "active" | "paused" | "revoked";

export interface MandateWindow {
  /** Local hours in Europe/Warsaw, [fromHour, toHour). */
  readonly fromHour: number;
  readonly toHour: number;
  /** ISO weekdays 1 (Mon) .. 7 (Sun). Empty = every day. */
  readonly days: readonly number[];
}

export interface Mandate {
  readonly id: string;
  readonly name: string;
  readonly actions: readonly AutonomyAction[];
  readonly singleLimitMinor: number;
  readonly monthlyLimitMinor: number;
  /** Normalized NIPs; empty allow-list = every counterparty allowed. */
  readonly counterpartyAllow: readonly string[];
  readonly counterpartyDeny: readonly string[];
  readonly window: MandateWindow;
  readonly minConfidence: number;
  readonly validFrom: string;
  readonly validTo: string | null;
  readonly status: MandateStatus;
  readonly suspendReason: string | null;
}

export interface AutonomySettings {
  /** Master switch; false = no autonomous approval or execution. */
  readonly enabled: boolean;
  readonly pausedUntil: string | null;
  readonly pauseReason: string | null;
}

export const DEFAULT_AUTONOMY_SETTINGS: AutonomySettings = {
  enabled: false,
  pausedUntil: null,
  pauseReason: null,
};

export function autonomyPaused(
  settings: AutonomySettings,
  now: Date,
): { paused: boolean; reason: string | null } {
  if (!settings.enabled) {
    return {
      paused: true,
      reason:
        "Autonomia jest wyłączona (kill switch). Właściciel może ją włączyć na ekranie Autonomia.",
    };
  }
  if (settings.pausedUntil && new Date(settings.pausedUntil) > now) {
    return {
      paused: true,
      reason: `Autonomia wstrzymana do ${settings.pausedUntil}${settings.pauseReason ? `: ${settings.pauseReason}` : ""}.`,
    };
  }
  return { paused: false, reason: null };
}

/* ------------------------- Mandate validation ------------------------ */

export interface MandateInput {
  readonly name: string;
  readonly actions: readonly AutonomyAction[];
  readonly singleLimitMinor: number;
  readonly monthlyLimitMinor: number;
  readonly counterpartyAllow: readonly string[];
  readonly counterpartyDeny: readonly string[];
  readonly window: MandateWindow;
  readonly minConfidence: number;
  readonly validFrom: string;
  readonly validTo: string | null;
}

export type MandateValidation =
  | { readonly ok: true; readonly value: MandateInput }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

function nipList(raw: unknown): { values: string[]; invalid: string[] } {
  if (!Array.isArray(raw)) return { values: [], invalid: [] };
  const values: string[] = [];
  const invalid: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !item.trim()) continue;
    const nip = normalizeNip(item);
    if (isValidNip(nip)) {
      if (!values.includes(nip)) values.push(nip);
    } else {
      invalid.push(item.trim());
    }
  }
  return { values, invalid };
}

export function validateMandateInput(input: {
  name?: unknown;
  actions?: unknown;
  singleLimitMinor?: unknown;
  monthlyLimitMinor?: unknown;
  counterpartyAllow?: unknown;
  counterpartyDeny?: unknown;
  window?: unknown;
  minConfidence?: unknown;
  validFrom?: unknown;
  validTo?: unknown;
}): MandateValidation {
  const errors: Record<string, string> = {};
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < 3) errors.name = "Podaj nazwę mandatu (min. 3 znaki).";
  if (name.length > 120) errors.name = "Nazwa mandatu może mieć najwyżej 120 znaków.";

  const rawActions = Array.isArray(input.actions) ? input.actions : [];
  const actions: AutonomyAction[] = [];
  for (const raw of rawActions) {
    if (typeof raw === "string" && FORBIDDEN_AUTONOMY_ACTIONS.includes(raw)) {
      errors.actions =
        `Akcja „${raw}” nigdy nie może być autonomiczna (granica Etapu IV: brak samodzielnych płatności, kredytów i zmian umów). ` +
        "Płatności SALDO wyłącznie przygotowuje jako pakiet do akceptacji człowieka.";
      break;
    }
    if (isAutonomyAction(raw) && !actions.includes(raw)) actions.push(raw);
  }
  if (!errors.actions && actions.length === 0) {
    errors.actions = `Wybierz co najmniej jedną akcję mandatu: ${AUTONOMY_ACTIONS.join(", ")}.`;
  }

  const single = Number(input.singleLimitMinor);
  const monthly = Number(input.monthlyLimitMinor);
  if (!Number.isInteger(single) || single <= 0) {
    errors.singleLimitMinor =
      "Limit pojedynczej operacji musi być dodatnią kwotą w groszach.";
  }
  if (!Number.isInteger(monthly) || monthly <= 0) {
    errors.monthlyLimitMinor =
      "Limit miesięczny musi być dodatnią kwotą w groszach.";
  }
  if (
    !errors.singleLimitMinor &&
    !errors.monthlyLimitMinor &&
    monthly < single
  ) {
    errors.monthlyLimitMinor =
      "Limit miesięczny nie może być mniejszy od limitu pojedynczej operacji.";
  }

  const allow = nipList(input.counterpartyAllow);
  const deny = nipList(input.counterpartyDeny);
  if (allow.invalid.length > 0) {
    errors.counterpartyAllow = `Nieprawidłowe NIP-y na liście dozwolonej: ${allow.invalid.join(", ")}.`;
  }
  if (deny.invalid.length > 0) {
    errors.counterpartyDeny = `Nieprawidłowe NIP-y na liście zablokowanej: ${deny.invalid.join(", ")}.`;
  }
  const overlap = allow.values.filter((nip) => deny.values.includes(nip));
  if (overlap.length > 0) {
    errors.counterpartyDeny = `NIP nie może być jednocześnie dozwolony i zablokowany: ${overlap.join(", ")}.`;
  }

  const rawWindow =
    typeof input.window === "object" && input.window !== null
      ? (input.window as Record<string, unknown>)
      : {};
  const fromHour = Number(rawWindow.fromHour ?? 0);
  const toHour = Number(rawWindow.toHour ?? 24);
  const days = Array.isArray(rawWindow.days)
    ? [...new Set(rawWindow.days.map(Number).filter((d) => d >= 1 && d <= 7))]
    : [];
  if (
    !Number.isInteger(fromHour) ||
    !Number.isInteger(toHour) ||
    fromHour < 0 ||
    toHour > 24 ||
    fromHour >= toHour
  ) {
    errors.window =
      "Okno godzin musi spełniać 0 ≤ od < do ≤ 24 (czas Europe/Warsaw).";
  }

  const minConfidence = Number(input.minConfidence ?? 0.8);
  if (
    !Number.isFinite(minConfidence) ||
    minConfidence < 0 ||
    minConfidence > 1
  ) {
    errors.minConfidence = "Wymagana pewność musi być liczbą 0–1.";
  }

  const validFrom =
    typeof input.validFrom === "string" && input.validFrom
      ? input.validFrom
      : new Date().toISOString();
  const validTo =
    typeof input.validTo === "string" && input.validTo ? input.validTo : null;
  if (Number.isNaN(Date.parse(validFrom))) {
    errors.validFrom = "Data początku ważności jest nieprawidłowa.";
  }
  if (validTo !== null && Number.isNaN(Date.parse(validTo))) {
    errors.validTo = "Data końca ważności jest nieprawidłowa.";
  }
  if (
    !errors.validFrom &&
    !errors.validTo &&
    validTo !== null &&
    Date.parse(validTo) <= Date.parse(validFrom)
  ) {
    errors.validTo = "Koniec ważności musi być po początku ważności.";
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name,
      actions,
      singleLimitMinor: single,
      monthlyLimitMinor: monthly,
      counterpartyAllow: allow.values,
      counterpartyDeny: deny.values,
      window: { fromHour, toHour, days },
      minConfidence,
      validFrom: new Date(validFrom).toISOString(),
      validTo: validTo ? new Date(validTo).toISOString() : null,
    },
  };
}

/* ------------------------ Mandate evaluation ------------------------- */

export interface OperationContext {
  readonly action: AutonomyAction;
  readonly amountMinor: number;
  readonly counterpartyNip: string | null;
  readonly confidence: number;
  /** Amount already reserved/consumed under this mandate this month. */
  readonly monthlyUsedMinor: number;
  readonly now: Date;
}

export type MandateVerdict =
  | { readonly decision: "auto"; readonly reasons: readonly string[] }
  | { readonly decision: "human"; readonly reasons: readonly string[] }
  | { readonly decision: "blocked"; readonly reasons: readonly string[] };

/** Warsaw wall-clock hour and ISO weekday for the mandate window. */
export function warsawHourAndWeekday(now: Date): {
  hour: number;
  weekday: number;
} {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Warsaw",
    hour: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  }).formatToParts(now);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  const weekdays: Record<string, number> = {
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
    Sun: 7,
  };
  return {
    hour: Number(map.hour) % 24,
    weekday: weekdays[map.weekday] ?? 1,
  };
}

/**
 * Decide whether an operation may be approved automatically under a
 * mandate. "blocked" = the mandate forbids it outright (revoked, deny
 * list, action outside scope, expired) — a human may still approve the
 * operation outside the mandate, but never through it. "human" = the
 * mandate exists but a limit/criterion is exceeded, so a person must
 * decide. Payment packages are never auto-executed: preparing one is
 * the whole operation and its acceptance is always human.
 */
export function evaluateMandate(
  mandate: Mandate,
  settings: AutonomySettings,
  ctx: OperationContext,
): MandateVerdict {
  const blocked: string[] = [];
  const human: string[] = [];

  const pause = autonomyPaused(settings, ctx.now);
  if (pause.paused) blocked.push(pause.reason as string);

  if (mandate.status === "revoked") {
    blocked.push(`Mandat „${mandate.name}” został odwołany.`);
  } else if (mandate.status === "paused") {
    blocked.push(
      `Mandat „${mandate.name}” jest wstrzymany${mandate.suspendReason ? `: ${mandate.suspendReason}` : ""}.`,
    );
  }
  if (!mandate.actions.includes(ctx.action)) {
    blocked.push(
      `Akcja „${AUTONOMY_ACTION_LABELS[ctx.action]}” nie jest w zakresie mandatu „${mandate.name}”.`,
    );
  }
  if (ctx.now < new Date(mandate.validFrom)) {
    blocked.push(`Mandat „${mandate.name}” jeszcze nie obowiązuje.`);
  }
  if (mandate.validTo && ctx.now > new Date(mandate.validTo)) {
    blocked.push(`Mandat „${mandate.name}” wygasł ${mandate.validTo}.`);
  }

  const nip = ctx.counterpartyNip ? normalizeNip(ctx.counterpartyNip) : null;
  if (nip && mandate.counterpartyDeny.includes(nip)) {
    blocked.push(
      `Kontrahent NIP ${nip} jest na liście zablokowanej mandatu.`,
    );
  }
  if (blocked.length > 0) return { decision: "blocked", reasons: blocked };

  if (ctx.action === "prepare-payment-package") {
    human.push(
      "Pakiet płatności zawsze akceptuje człowiek; SALDO nie wykonuje przelewów.",
    );
  }
  if (ctx.amountMinor > mandate.singleLimitMinor) {
    human.push(
      `Kwota operacji przekracza limit pojedynczy mandatu (${mandate.singleLimitMinor} gr).`,
    );
  }
  if (ctx.monthlyUsedMinor + ctx.amountMinor > mandate.monthlyLimitMinor) {
    human.push(
      `Operacja przekroczyłaby limit miesięczny mandatu (zużyto ${ctx.monthlyUsedMinor} gr z ${mandate.monthlyLimitMinor} gr).`,
    );
  }
  if (
    mandate.counterpartyAllow.length > 0 &&
    (!nip || !mandate.counterpartyAllow.includes(nip))
  ) {
    human.push(
      "Kontrahent nie jest na liście dozwolonej mandatu — wymagana decyzja człowieka.",
    );
  }
  if (ctx.confidence < mandate.minConfidence) {
    human.push(
      `Pewność ${ctx.confidence.toFixed(2)} jest poniżej wymaganej przez mandat (${mandate.minConfidence.toFixed(2)}).`,
    );
  }
  const { hour, weekday } = warsawHourAndWeekday(ctx.now);
  if (hour < mandate.window.fromHour || hour >= mandate.window.toHour) {
    human.push(
      `Poza oknem godzin mandatu (${mandate.window.fromHour}:00–${mandate.window.toHour}:00 Europe/Warsaw).`,
    );
  }
  if (
    mandate.window.days.length > 0 &&
    !mandate.window.days.includes(weekday)
  ) {
    human.push("Dzień tygodnia poza oknem mandatu.");
  }

  if (human.length > 0) return { decision: "human", reasons: human };
  return {
    decision: "auto",
    reasons: [
      `Operacja mieści się w mandacie „${mandate.name}”: akcja w zakresie, limity, kontrahent, pewność i okno godzin spełnione.`,
    ],
  };
}

/* --------------------------- PCAFE states ---------------------------- */

export type PcafeStatus =
  | "planned"
  | "checked"
  | "awaiting_approval"
  | "approved"
  | "executing"
  | "evaluated"
  | "failed"
  | "blocked"
  | "rejected"
  | "needs_reconciliation"
  | "cancelled";

export const PCAFE_TRANSITIONS: Record<PcafeStatus, readonly PcafeStatus[]> =
  {
    planned: ["checked", "blocked", "cancelled"],
    checked: ["awaiting_approval", "approved", "blocked", "cancelled"],
    awaiting_approval: ["approved", "rejected", "cancelled", "blocked"],
    approved: ["executing", "cancelled", "blocked"],
    executing: ["evaluated", "failed", "needs_reconciliation"],
    evaluated: [],
    failed: [],
    // Blocked (e.g. integration unconfigured) may return to planned for
    // full re-validation once the cause is fixed — never straight to
    // approved/executing (audit F-17).
    blocked: ["planned", "cancelled"],
    rejected: [],
    needs_reconciliation: ["evaluated", "failed"],
    cancelled: [],
  };

export function canTransition(from: PcafeStatus, to: PcafeStatus): boolean {
  return PCAFE_TRANSITIONS[from].includes(to);
}

/* ------------------------- Package hash/token ------------------------ */

/** Canonical JSON: sorted keys at every depth, stable across processes. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(",")}}`;
}

export function packageHash(pkg: unknown): string {
  return createHash("sha256").update(canonicalJson(pkg)).digest("hex");
}

export const EXECUTION_TOKEN_TTL_MS = 5 * 60 * 1000;

/**
 * One-time execution token. The plaintext is returned once to the
 * executor path; only its SHA-256 hash is stored, bound to the package
 * hash and a 5-minute TTL. Changing any checked parameter changes the
 * package hash and therefore invalidates the token.
 */
export function issueExecutionToken(
  pkgHash: string,
  now: Date = new Date(),
): { token: string; tokenHash: string; expiresAt: string } {
  const token = randomBytes(32).toString("base64url");
  return {
    token,
    tokenHash: executionTokenHash(token, pkgHash),
    expiresAt: new Date(now.getTime() + EXECUTION_TOKEN_TTL_MS).toISOString(),
  };
}

export function executionTokenHash(token: string, pkgHash: string): string {
  return createHash("sha256").update(`${pkgHash}.${token}`).digest("hex");
}

export function verifyExecutionToken(input: {
  token: string;
  pkgHash: string;
  storedHash: string | null;
  expiresAt: string | null;
  usedAt: string | null;
  now?: Date;
}): { ok: true } | { ok: false; error: string } {
  if (!input.storedHash || !input.expiresAt) {
    return { ok: false, error: "Operacja nie ma tokenu wykonania." };
  }
  if (input.usedAt) {
    return { ok: false, error: "Token wykonania został już użyty." };
  }
  const now = input.now ?? new Date();
  if (new Date(input.expiresAt) <= now) {
    return {
      ok: false,
      error: "Token wykonania wygasł (TTL 5 minut) — operacja wymaga ponownej kontroli i akceptacji.",
    };
  }
  const candidate = Buffer.from(
    executionTokenHash(input.token, input.pkgHash),
    "hex",
  );
  const stored = Buffer.from(input.storedHash, "hex");
  if (
    candidate.length !== stored.length ||
    !timingSafeEqual(candidate, stored)
  ) {
    return {
      ok: false,
      error:
        "Token wykonania nie pasuje do pakietu operacji (parametry mogły się zmienić po akceptacji).",
    };
  }
  return { ok: true };
}

/* --------------------------- GUARDIAN check -------------------------- */

export interface GuardianControl {
  readonly id: string;
  readonly ok: boolean;
  readonly severity: "block" | "warn" | "info";
  readonly note: string;
}

export interface GuardianVerdict {
  readonly verdict: "pass" | "warn" | "block";
  readonly controls: readonly GuardianControl[];
}

export interface GuardianInput {
  readonly action: AutonomyAction;
  readonly amountMinor: number;
  readonly confidence: number;
  readonly evidenceCount: number;
  readonly evidenceComplete: boolean;
  readonly duplicateActiveOperation: boolean;
  readonly subjectAlreadyDone: boolean;
  readonly grantFirewallViolation: boolean;
  readonly freeCashMinor: number | null;
  readonly mandateDecision: "auto" | "human" | "blocked" | "none";
  readonly integrationConfigured: boolean | null;
}

/**
 * GUARDIAN verification of a PCAFE package. A block means the operation
 * must not execute at all (duplicate, already-done subject, missing
 * evidence, Grant Firewall violation, unconfigured integration). A warn
 * means a human should look before approving. Deterministic rules only.
 */
export function guardianCheck(input: GuardianInput): GuardianVerdict {
  const controls: GuardianControl[] = [];
  const add = (
    id: string,
    ok: boolean,
    severity: GuardianControl["severity"],
    note: string,
  ) => controls.push({ id, ok, severity, note });

  add(
    "evidence",
    input.evidenceCount > 0 && input.evidenceComplete,
    "block",
    input.evidenceCount === 0
      ? "Brak pakietu dowodów — operacja bez dowodów nie może się wykonać."
      : input.evidenceComplete
        ? `Pakiet dowodów kompletny (${input.evidenceCount} pozycji z Evidence ID/źródłem).`
        : "Pakiet dowodów niekompletny (brakujące źródła lub Evidence ID).",
  );
  add(
    "duplicate",
    !input.duplicateActiveOperation,
    "block",
    input.duplicateActiveOperation
      ? "Aktywna operacja PCAFE dla tego samego podmiotu już istnieje — duplikat zablokowany."
      : "Brak aktywnej operacji dla tego samego podmiotu.",
  );
  add(
    "subject-state",
    !input.subjectAlreadyDone,
    "block",
    input.subjectAlreadyDone
      ? "Podmiot operacji jest już wykonany (np. propozycja zaksięgowana, faktura przyjęta przez KSeF) — ponowne wykonanie zablokowane."
      : "Podmiot operacji oczekuje wykonania.",
  );
  add(
    "grant-firewall",
    !input.grantFirewallViolation,
    "block",
    input.grantFirewallViolation
      ? "Operacja naruszyłaby Grant Firewall (środki zastrzeżone na projekty grantowe)."
      : "Grant Firewall nienaruszony.",
  );
  if (input.integrationConfigured !== null) {
    add(
      "integration",
      input.integrationConfigured,
      "block",
      input.integrationConfigured
        ? "Integracja wymagana przez akcję jest skonfigurowana."
        : "Integracja wymagana przez akcję nie jest skonfigurowana (KSeF/SMTP) — wykonanie niemożliwe, bez atrap.",
    );
  }
  add(
    "amount",
    input.amountMinor > 0,
    "block",
    input.amountMinor > 0
      ? "Kwota operacji dodatnia, w groszach."
      : "Kwota operacji musi być dodatnia.",
  );
  add(
    "confidence",
    input.confidence >= 0.5,
    "warn",
    input.confidence >= 0.5
      ? `Pewność danych ${input.confidence.toFixed(2)}.`
      : `Niska pewność danych (${input.confidence.toFixed(2)}) — zalecana decyzja człowieka.`,
  );
  if (
    input.action === "prepare-payment-package" &&
    input.freeCashMinor !== null
  ) {
    add(
      "liquidity",
      input.freeCashMinor >= input.amountMinor,
      "warn",
      input.freeCashMinor >= input.amountMinor
        ? "Gotówka swobodna pokrywa kwotę pakietu płatności."
        : "Gotówka swobodna jest niższa od kwoty pakietu płatności — człowiek powinien zweryfikować płynność przed przelewem.",
    );
  }
  add(
    "mandate",
    input.mandateDecision !== "blocked",
    "info",
    input.mandateDecision === "auto"
      ? "Mandat pozwala na automatyczną akceptację."
      : input.mandateDecision === "human"
        ? "Mandat wymaga decyzji człowieka dla tej operacji."
        : input.mandateDecision === "blocked"
          ? "Mandat blokuje automatykę; możliwa wyłącznie decyzja człowieka poza mandatem."
          : "Brak mandatu — operacja wyłącznie za akceptacją człowieka.",
  );

  const verdict = controls.some((c) => !c.ok && c.severity === "block")
    ? "block"
    : controls.some((c) => !c.ok && c.severity === "warn")
      ? "warn"
      : "pass";
  return { verdict, controls };
}

/* ----------------------------- Simulation ---------------------------- */

export interface ImpactSimulation {
  readonly cashDeltaMinor: number;
  readonly receivablesDeltaMinor: number;
  readonly payablesDeltaMinor: number;
  readonly freeCashAfterMinor: number | null;
  readonly notes: readonly string[];
}

/**
 * Deterministic what-if on the twin aggregates. Booking a proposal and
 * sending an invoice do not move cash by themselves; a payment package
 * would, once a human pays it — the simulation says so explicitly.
 */
export function simulateImpact(input: {
  action: AutonomyAction;
  amountMinor: number;
  /** Signed amount for corrections (in minus is negative). */
  signedAmountMinor?: number;
  freeCashMinor: number | null;
  proposalSourceType?: string | null;
}): ImpactSimulation {
  const notes: string[] = [];
  let cashDeltaMinor = 0;
  let receivablesDeltaMinor = 0;
  let payablesDeltaMinor = 0;
  switch (input.action) {
    case "post-proposal":
      notes.push(
        "Księgowanie nie porusza gotówki; zmienia księgi, rejestry i rozrachunki zgodnie z liniami Wn/Ma propozycji.",
      );
      if (input.proposalSourceType === "sales-invoice") {
        receivablesDeltaMinor = input.amountMinor;
      } else if (input.proposalSourceType === "sales-correction") {
        receivablesDeltaMinor = input.signedAmountMinor ?? input.amountMinor;
      } else if (input.proposalSourceType === "purchase-invoice") {
        payablesDeltaMinor = input.amountMinor;
      } else if (input.proposalSourceType === "purchase-correction") {
        payablesDeltaMinor = input.signedAmountMinor ?? input.amountMinor;
      }
      break;
    case "send-invoice-ksef":
      receivablesDeltaMinor = input.amountMinor;
      notes.push(
        "Wysyłka do KSeF tworzy należność brutto; gotówka zmieni się dopiero po zapłacie kontrahenta.",
      );
      break;
    case "send-correction-ksef":
      receivablesDeltaMinor = input.signedAmountMinor ?? input.amountMinor;
      notes.push(
        "Wysyłka korekty KOR zmienia należność o różnicę brutto ze znakiem (in minus obniża należność); limit mandatu liczony od wartości bezwzględnej różnicy.",
      );
      break;
    case "send-receivable-reminder":
      notes.push(
        "Przypomnienie nie zmienia sald; może przyspieszyć spływ należności (bez gwarancji).",
      );
      break;
    case "confirm-bank-match":
      notes.push(
        "Potwierdzenie dopasowania nie porusza gotówki ani nie księguje; łączy istniejącą transakcję bankową z fakturą i aktualizuje rozrachunki. Odwracalne decyzją człowieka.",
      );
      break;
    case "prepare-payment-package":
      cashDeltaMinor = -input.amountMinor;
      payablesDeltaMinor = -input.amountMinor;
      notes.push(
        "Symulacja po ewentualnym przelewie człowieka: gotówka i zobowiązanie spadają o kwotę pakietu. SALDO przelewu nie wykonuje.",
      );
      break;
  }
  return {
    cashDeltaMinor,
    receivablesDeltaMinor,
    payablesDeltaMinor,
    freeCashAfterMinor:
      input.freeCashMinor === null
        ? null
        : input.freeCashMinor + cashDeltaMinor,
    notes,
  };
}

/* -------------------------- Payment package -------------------------- */

export function normalizeIban(raw: string): string {
  return raw.replace(/[\s-]/g, "").toUpperCase();
}

/** IBAN mod-97 validation (ISO 13616), generic across countries. */
export function isValidIban(raw: string): boolean {
  const iban = normalizeIban(raw);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const digits =
      ch >= "A" && ch <= "Z" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of digits) {
      remainder = (remainder * 10 + Number(d)) % 97;
    }
  }
  return remainder === 1;
}

export function maskIban(raw: string): string {
  const iban = normalizeIban(raw);
  if (iban.length <= 8) return "••••";
  return `${iban.slice(0, 4)} •••• •••• ${iban.slice(-4)}`;
}

export interface PaymentPackageInput {
  readonly recipientName: string;
  readonly recipientNip: string | null;
  readonly iban: string;
  readonly amountMinor: number;
  readonly title: string;
  readonly dueDate: string | null;
  /** Ordinary transfer or split payment (MPP). */
  readonly paymentKind: KsefPaymentKind;
  /** Date the human will pay (YYYY-MM-DD); art. 108g keys on it. */
  readonly paymentDate: string | null;
  /** Invoices this package pays for, when it is built from invoices.
   *  Their real KSeF data drives the deterministic transfer title. */
  readonly invoices: readonly KsefMarkedInvoice[] | null;
  /** KSeF identifier stated in the payment, when one applies. */
  readonly ksefIdentifier: string | null;
  readonly ksefIdentifierKind: KsefIdentifierKind | null;
  /** For MPP packages: value of the split-payment message's
   *  invoice-number field (art. 108a ust. 3 pkt 3 / ust. 3c). */
  readonly mppInvoiceField: string | null;
  readonly ksefNotes: readonly string[];
}

export type PaymentPackageValidation =
  | { readonly ok: true; readonly value: PaymentPackageInput }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

function parseKsefMarkedInvoices(
  raw: unknown,
): { invoices: KsefMarkedInvoice[] | null; error: string | null } {
  if (raw === undefined || raw === null) return { invoices: null, error: null };
  if (!Array.isArray(raw)) {
    return {
      invoices: null,
      error: "Lista faktur pakietu musi być tablicą.",
    };
  }
  const invoices: KsefMarkedInvoice[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) {
      return {
        invoices: null,
        error: "Każda faktura pakietu musi być obiektem z numerem i źródłem.",
      };
    }
    const record = item as Record<string, unknown>;
    const source = record.source;
    if (source !== "ksef" && source !== "offline" && source !== "outside") {
      return {
        invoices: null,
        error:
          "Źródło faktury pakietu musi być jednym z: ksef, offline, outside.",
      };
    }
    invoices.push({
      number: typeof record.number === "string" ? record.number.trim() : "",
      sellerNip:
        typeof record.sellerNip === "string" && record.sellerNip.trim()
          ? record.sellerNip.trim()
          : null,
      ksefNumber:
        typeof record.ksefNumber === "string" && record.ksefNumber.trim()
          ? record.ksefNumber.trim()
          : null,
      source: source as KsefInvoiceSource,
    });
  }
  return { invoices, error: null };
}

export function validatePaymentPackage(input: {
  recipientName?: unknown;
  recipientNip?: unknown;
  iban?: unknown;
  amountMinor?: unknown;
  title?: unknown;
  dueDate?: unknown;
  paymentKind?: unknown;
  paymentDate?: unknown;
  invoices?: unknown;
  collectiveIdentifier?: unknown;
}): PaymentPackageValidation {
  const errors: Record<string, string> = {};
  const recipientName =
    typeof input.recipientName === "string" ? input.recipientName.trim() : "";
  if (recipientName.length < 2) {
    errors.recipientName = "Podaj nazwę odbiorcy przelewu.";
  }
  const nipRaw =
    typeof input.recipientNip === "string" && input.recipientNip.trim()
      ? normalizeNip(input.recipientNip)
      : null;
  if (nipRaw && !isValidNip(nipRaw)) {
    errors.recipientNip = "NIP odbiorcy jest nieprawidłowy.";
  }
  const iban = typeof input.iban === "string" ? normalizeIban(input.iban) : "";
  if (!isValidIban(iban)) {
    errors.iban = "Numer IBAN jest nieprawidłowy (suma kontrolna mod-97).";
  }
  const amountMinor = Number(input.amountMinor);
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
    errors.amountMinor = "Kwota pakietu musi być dodatnią kwotą w groszach.";
  }
  const dueDate =
    typeof input.dueDate === "string" && input.dueDate ? input.dueDate : null;
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    errors.dueDate = "Termin płatności podaj jako YYYY-MM-DD.";
  }
  const paymentKind: KsefPaymentKind =
    input.paymentKind === "mpp" ? "mpp" : "standard";
  const paymentDate =
    typeof input.paymentDate === "string" && input.paymentDate
      ? input.paymentDate
      : null;
  if (paymentDate && !/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) {
    errors.paymentDate = "Datę płatności podaj jako YYYY-MM-DD.";
  }

  // KSeF marking (art. 108g / art. 108a ustawy o VAT): when the package
  // is built from invoices, the transfer title is generated
  // deterministically from their real KSeF identifiers — never typed
  // by hand and never guessed. An incomplete package fails validation
  // here, at preparation time, so it can never reach human acceptance.
  const parsed = parseKsefMarkedInvoices(input.invoices);
  if (parsed.error) errors.ksef = parsed.error;
  const invoices = parsed.invoices;
  let title = typeof input.title === "string" ? input.title.trim() : "";
  let ksefIdentifier: string | null = null;
  let ksefIdentifierKind: KsefIdentifierKind | null = null;
  let mppInvoiceField: string | null = null;
  let ksefNotes: readonly string[] = [];
  if (invoices && invoices.length > 0 && !errors.paymentDate) {
    const marking = buildKsefPaymentMarking({
      paymentDate: paymentDate ?? dueDate,
      kind: paymentKind,
      invoices,
      collectiveIdentifier:
        typeof input.collectiveIdentifier === "string"
          ? input.collectiveIdentifier
          : null,
    });
    if (!marking.ok) {
      errors.ksef = marking.errors.join(" ");
    } else {
      ksefIdentifier = marking.identifier;
      ksefIdentifierKind = marking.identifierKind;
      mppInvoiceField = marking.mppInvoiceField;
      ksefNotes = marking.notes;
      if (marking.title) title = marking.title;
    }
  }
  if (title.length < 3) errors.title = "Podaj tytuł przelewu (min. 3 znaki).";
  if (title.length > 140) errors.title = "Tytuł przelewu może mieć najwyżej 140 znaków.";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      recipientName,
      recipientNip: nipRaw,
      iban,
      amountMinor,
      title,
      dueDate,
      paymentKind,
      paymentDate,
      invoices,
      ksefIdentifier,
      ksefIdentifierKind,
      mppInvoiceField,
      ksefNotes,
    },
  };
}

export function validateReminderRecipient(email: unknown): string | null {
  return typeof email === "string" && isValidEmail(email)
    ? email.trim().toLowerCase()
    : null;
}

/** Monthly usage period key, Europe/Warsaw calendar month. */
export function usagePeriod(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  return `${map.year}-${map.month}`;
}

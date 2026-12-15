/**
 * LUMEN+ domain (migracja 0058, docs/LUMEN_PLUS.md).
 *
 * Pure, deterministic logic for the notification centre rules, the
 * daily digest, the acceptance-queue focus mode, office chase reply
 * templates, the month-package manifest, the team showcase masking
 * and the critical-alert voice escalation policy.
 *
 * Honesty rules shared by everything here:
 *  - a digest is built only from notifications that already exist —
 *    no new source of truth is invented;
 *  - focus mode reorders the approval queue, it never filters it:
 *    every item that waits in the full queue waits in focus mode too;
 *  - the voice channel does not exist until the CORE voice bridge
 *    (CF-14) is live: the status is reported, never faked, and the
 *    escalation falls back to push/SMS through the normal pipeline.
 */
import type { ApprovalItem, NotificationPriority } from "./command.ts";
import { PRIORITY_RANK } from "./command.ts";

/* ------------------------- Notification categories ------------------ */

export type NotificationCategory =
  | "statutory_deadline"
  | "approval"
  | "security"
  | "finding"
  | "digest"
  | "general";

export const NOTIFICATION_CATEGORIES: readonly NotificationCategory[] = [
  "statutory_deadline",
  "approval",
  "security",
  "finding",
  "digest",
  "general",
];

export const NOTIFICATION_CATEGORY_LABELS_PL: Record<NotificationCategory, string> = {
  statutory_deadline: "Termin ustawowy",
  approval: "Zatwierdzenia",
  security: "Bezpieczeństwo",
  finding: "Ustalenia agentów",
  digest: "Podsumowanie",
  general: "Ogólne",
};

/** Categories that break quiet hours by default (user-configurable). */
export const DEFAULT_BREAK_QUIET_CATEGORIES: readonly NotificationCategory[] = [
  "security",
  "statutory_deadline",
];

export function isNotificationCategory(value: unknown): value is NotificationCategory {
  return (
    typeof value === "string" &&
    (NOTIFICATION_CATEGORIES as readonly string[]).includes(value)
  );
}

/** Map a case-deadline kind onto a notification category. */
export function categoryForDeadlineKind(kind: string): NotificationCategory {
  return kind === "statutory" ? "statutory_deadline" : "general";
}

export function categoryBreaksQuiet(
  category: NotificationCategory,
  breakCategories: readonly string[],
): boolean {
  return breakCategories.includes(category);
}

/* ------------------------------- Digest ----------------------------- */

export interface DigestSourceItem {
  readonly id: string;
  readonly category: NotificationCategory;
  readonly priority: NotificationPriority;
  readonly title: string;
  readonly body: string;
  readonly href: string | null;
  readonly createdAt: string;
}

export interface DigestSummary {
  readonly itemCount: number;
  readonly byCategory: Record<NotificationCategory, number>;
  readonly byPriority: Record<NotificationPriority, number>;
  /** Critical first, then high, then the rest; newest first inside a rank. */
  readonly items: readonly DigestSourceItem[];
}

/**
 * Build the daily digest summary from existing notifications only.
 * Sorting is total and deterministic: priority rank desc, then
 * createdAt desc, then id — the same input always yields the same
 * digest, so a rebuilt digest never reshuffles.
 */
export function buildDigestSummary(
  items: readonly DigestSourceItem[],
): DigestSummary {
  const byCategory: Record<NotificationCategory, number> = {
    statutory_deadline: 0,
    approval: 0,
    security: 0,
    finding: 0,
    digest: 0,
    general: 0,
  };
  const byPriority: Record<NotificationPriority, number> = {
    low: 0,
    normal: 0,
    high: 0,
    critical: 0,
  };
  for (const item of items) {
    byCategory[item.category] += 1;
    byPriority[item.priority] += 1;
  }
  const sorted = [...items].sort((a, b) => {
    const rank = PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority];
    if (rank !== 0) return rank;
    const time = b.createdAt.localeCompare(a.createdAt);
    if (time !== 0) return time;
    return a.id.localeCompare(b.id);
  });
  return { itemCount: items.length, byCategory, byPriority, items: sorted };
}

/** One-line digest title, honest about the count it summarises. */
export function digestTitlePl(count: number): string {
  if (count === 0) return "Podsumowanie dnia: brak nowych powiadomień";
  if (count === 1) return "Podsumowanie dnia: 1 powiadomienie";
  if (count < 5) return `Podsumowanie dnia: ${count} powiadomienia`;
  return `Podsumowanie dnia: ${count} powiadomień`;
}

/* ---------------------------- Focus mode ---------------------------- */

/**
 * Focus mode order for the approval queue: decisions first
 * (awaiting consent, then needs-user), then prepared work, then
 * suggestions and in-progress items; inside one state the longest
 * waiting item comes first. NOTHING is filtered out — the result
 * always has exactly the input's items (pinned by tests).
 */
const FOCUS_STATE_RANK: Record<ApprovalItem["state"], number> = {
  awaiting_consent: 0,
  needs_user: 1,
  prepared: 2,
  suggestion: 3,
  in_progress: 4,
  confirmed: 5,
  error: 6,
};

export function focusQueueOrder(
  items: readonly ApprovalItem[],
): readonly ApprovalItem[] {
  return [...items].sort((a, b) => {
    const rank = FOCUS_STATE_RANK[a.state] - FOCUS_STATE_RANK[b.state];
    if (rank !== 0) return rank;
    const time = a.createdAt.localeCompare(b.createdAt);
    if (time !== 0) return time;
    return a.id.localeCompare(b.id);
  });
}

/* ------------------------- Chase reply templates -------------------- */

export interface ChaseTemplateFields {
  readonly clientName: string;
  readonly period: string;
  readonly itemLabel: string;
  readonly officeName: string;
}

export const CHASE_TEMPLATE_TOKENS = [
  "{klient}",
  "{okres}",
  "{pozycja}",
  "{biuro}",
] as const;

/**
 * Substitute the known fields of a chase case into a template.
 * Unknown tokens stay visible on purpose — a template with a typo'd
 * token must look broken to the human before sending, never silently
 * send a half-empty text.
 */
export function renderChaseTemplate(
  body: string,
  fields: ChaseTemplateFields,
): string {
  const values: Record<string, string> = {
    "{klient}": fields.clientName,
    "{okres}": fields.period,
    "{pozycja}": fields.itemLabel,
    "{biuro}": fields.officeName,
  };
  return body.replace(/\{[a-z]+\}/g, (token) => values[token] ?? token);
}

export interface BuiltinChaseTemplate {
  readonly id: string;
  readonly name: string;
  readonly language: "pl" | "en";
  readonly subject: string;
  readonly body: string;
}

export const BUILTIN_CHASE_TEMPLATES: readonly BuiltinChaseTemplate[] = [
  {
    id: "builtin:pl-polite",
    name: "Uprzejme przypomnienie",
    language: "pl",
    subject: "Braki w dokumentach za {okres}: {pozycja}",
    body: [
      "Dzień dobry,",
      "",
      "uprzejmie przypominamy, że do rozliczenia okresu {okres} dla {klient} brakuje: {pozycja}.",
      "Prosimy o uzupełnienie dokumentów w SALDO albo przekazanie ich ustaloną drogą.",
      "",
      "Pozdrawiamy,",
      "{biuro}",
    ].join("\n"),
  },
  {
    id: "builtin:pl-urgent",
    name: "Pilne przypomnienie (termin)",
    language: "pl",
    subject: "PILNE: braki w dokumentach za {okres}: {pozycja}",
    body: [
      "Dzień dobry,",
      "",
      "to kolejne przypomnienie: bez pozycji „{pozycja}” nie zamkniemy rozliczenia {klient} za okres {okres} w terminie.",
      "Prosimy o pilne uzupełnienie dokumentów w SALDO albo przekazanie ich ustaloną drogą.",
      "",
      "Pozdrawiamy,",
      "{biuro}",
    ].join("\n"),
  },
  {
    id: "builtin:pl-closing",
    name: "Prośba o komplet przed zamknięciem miesiąca",
    language: "pl",
    subject: "Zamknięcie miesiąca {okres}: brakuje {pozycja}",
    body: [
      "Dzień dobry,",
      "",
      "przygotowujemy zamknięcie miesiąca {okres} dla {klient}. Do kompletu brakuje: {pozycja}.",
      "Po otrzymaniu dokumentów zamkniemy miesiąc bez dodatkowych pytań.",
      "",
      "Pozdrawiamy,",
      "{biuro}",
    ].join("\n"),
  },
  {
    id: "builtin:en-polite",
    name: "Polite reminder",
    language: "en",
    subject: "Missing documents for {okres}: {pozycja}",
    body: [
      "Hello,",
      "",
      "a kind reminder that the following is still missing for the {okres} settlement of {klient}: {pozycja}.",
      "Please upload the documents in SALDO or send them through the agreed channel.",
      "",
      "Kind regards,",
      "{biuro}",
    ].join("\n"),
  },
  {
    id: "builtin:en-urgent",
    name: "Urgent reminder (deadline)",
    language: "en",
    subject: "URGENT: missing documents for {okres}: {pozycja}",
    body: [
      "Hello,",
      "",
      "this is a further reminder: without “{pozycja}” we cannot close the {okres} settlement of {klient} on time.",
      "Please upload the documents in SALDO or send them through the agreed channel as soon as possible.",
      "",
      "Kind regards,",
      "{biuro}",
    ].join("\n"),
  },
];

/* --------------------------- Month package -------------------------- */

export interface MonthPackageEntry {
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export interface MonthPackageManifest {
  readonly format: "saldo-month-package/1";
  readonly organizationId: string;
  readonly organizationName: string;
  readonly period: string;
  readonly generatedAt: string;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly files: readonly MonthPackageEntry[];
}

/**
 * The manifest is the package's table of contents: every file with
 * its size and SHA-256, plus totals the recipient can recompute.
 * Entries are sorted by path so the manifest is stable.
 */
export function buildMonthManifest(input: {
  organizationId: string;
  organizationName: string;
  period: string;
  generatedAt: string;
  entries: readonly MonthPackageEntry[];
}): MonthPackageManifest {
  const files = [...input.entries].sort((a, b) =>
    a.path.localeCompare(b.path),
  );
  return {
    format: "saldo-month-package/1",
    organizationId: input.organizationId,
    organizationName: input.organizationName,
    period: input.period,
    generatedAt: input.generatedAt,
    fileCount: files.length,
    totalBytes: files.reduce((sum, entry) => sum + entry.sizeBytes, 0),
    files,
  };
}

/** Safe ZIP entry name: no traversal, no absolute paths, no backslashes. */
export function safePackagePath(raw: string): string {
  const cleaned = raw
    .replace(/\\/g, "/")
    .split("/")
    .filter((part) => part !== "" && part !== "." && part !== "..")
    .join("/");
  return cleaned || "plik";
}

/* ------------------------------ Team -------------------------------- */

/**
 * Presentation mode masks money amounts in free text (finding titles
 * can embed amounts). Counts and roles stay visible; every amount
 * becomes a bullet mask so a client presentation never leaks figures
 * the internal view would show.
 */
export function maskAmountsForPresentation(text: string): string {
  return text
    .replace(/\d[\d\s.]*,\d{2}\s*(zł|PLN|EUR|USD)?/gi, "•••")
    .replace(/\b\d{1,3}(\s\d{3})+\b/g, "•••");
}

/** Monday 00:00 Europe/Warsaw of the week containing `date`, as YYYY-MM-DD. */
export function warsawWeekStart(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  }).formatToParts(date);
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const year = Number(get("year"));
  const month = Number(get("month"));
  const day = Number(get("day"));
  const weekday = get("weekday");
  const order = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const back = Math.max(0, order.indexOf(weekday));
  const monday = new Date(Date.UTC(year, month - 1, day - back));
  return monday.toISOString().slice(0, 10);
}

/* ------------------------- Voice escalation ------------------------- */

export type EscalationTriggerKind =
  | "statutory_deadline"
  | "pcafe_wait"
  | "security";

export interface EscalationPolicy {
  readonly enabled: boolean;
  /** Statutory deadline closer than this many hours escalates. */
  readonly statutoryHours: number;
  /** PCAFE approval waiting longer than this escalates. */
  readonly pcafeWaitHours: number;
  readonly securityEnabled: boolean;
  /** Max escalation attempts per trigger per day. */
  readonly maxAttempts: number;
  readonly callQuietFromHour: number;
  readonly callQuietToHour: number;
}

export const DEFAULT_ESCALATION_POLICY: EscalationPolicy = {
  enabled: true,
  statutoryHours: 24,
  pcafeWaitHours: 8,
  securityEnabled: true,
  maxAttempts: 3,
  callQuietFromHour: 22,
  callQuietToHour: 7,
};

/**
 * The CORE voice bridge (CF-14, SIP/RTP) is not live, so no voice
 * call can be placed from SALDO today — regardless of configuration.
 * This constant is the single place that flips when the bridge ships;
 * until then every escalation reports the channel as not configured
 * and falls back. Never set it by hand to fake a working channel.
 */
export const CORE_VOICE_BRIDGE_AVAILABLE = false;

export type VoiceChannelCode =
  | "ready"
  | "not_configured"
  | "bridge_unavailable";

export interface VoiceChannelStatus {
  readonly code: VoiceChannelCode;
  readonly labelPl: string;
}

export function voiceChannelStatus(input: {
  coreConfigured: boolean;
}): VoiceChannelStatus {
  if (CORE_VOICE_BRIDGE_AVAILABLE && input.coreConfigured) {
    return { code: "ready", labelPl: "Kanał głosowy CORE gotowy." };
  }
  if (!input.coreConfigured) {
    return {
      code: "not_configured",
      labelPl:
        "Kanał głosowy nieskonfigurowany: integracja CORE nie jest skonfigurowana, połączenia nie są wykonywane.",
    };
  }
  return {
    code: "bridge_unavailable",
    labelPl:
      "Kanał głosowy nieskonfigurowany: CORE jest połączone, ale mostek głosowy (CF-14) nie działa — połączenia nie są wykonywane.",
  };
}

export interface EscalationCandidate {
  readonly kind: EscalationTriggerKind;
  readonly subjectRef: string;
  /** Hours until the deadline (statutory) — negative when overdue. */
  readonly hoursUntil?: number;
  /** Hours the approval has been waiting (pcafe_wait). */
  readonly waitingHours?: number;
  readonly attemptsToday: number;
}

export interface EscalationDecision {
  readonly kind: EscalationTriggerKind;
  readonly subjectRef: string;
  readonly escalate: boolean;
  readonly reasonPl: string;
  /** True when the fallback (push/SMS via the notification pipeline) runs. */
  readonly sendFallback: boolean;
  readonly status:
    | "fallback_sent"
    | "voice_not_configured"
    | "suppressed_quiet"
    | "attempts_exhausted"
    | "skipped";
}

function inCallQuietHours(hourWarsaw: number, policy: EscalationPolicy): boolean {
  const from = policy.callQuietFromHour;
  const to = policy.callQuietToHour;
  if (from === to) return false;
  return from < to
    ? hourWarsaw >= from && hourWarsaw < to
    : hourWarsaw >= from || hourWarsaw < to;
}

/**
 * Decide one candidate. The voice call itself is never placed while
 * the bridge is down (see CORE_VOICE_BRIDGE_AVAILABLE): an escalated
 * trigger records voice_not_configured and runs the push/SMS fallback.
 * Security triggers break the call quiet hours; the other triggers
 * wait for the morning. Attempts are capped per day by the policy.
 */
export function evaluateEscalation(input: {
  candidate: EscalationCandidate;
  policy: EscalationPolicy;
  hourWarsaw: number;
  voice: VoiceChannelStatus;
}): EscalationDecision {
  const { candidate, policy } = input;
  const base = { kind: candidate.kind, subjectRef: candidate.subjectRef };
  if (!policy.enabled) {
    return {
      ...base,
      escalate: false,
      sendFallback: false,
      status: "skipped",
      reasonPl: "Polityka eskalacji jest wyłączona dla tej organizacji.",
    };
  }
  const triggered =
    candidate.kind === "statutory_deadline"
      ? candidate.hoursUntil !== undefined &&
        candidate.hoursUntil <= policy.statutoryHours
      : candidate.kind === "pcafe_wait"
        ? candidate.waitingHours !== undefined &&
          candidate.waitingHours >= policy.pcafeWaitHours
        : policy.securityEnabled;
  if (!triggered) {
    return {
      ...base,
      escalate: false,
      sendFallback: false,
      status: "skipped",
      reasonPl: "Warunek eskalacji nie jest spełniony.",
    };
  }
  if (candidate.attemptsToday >= policy.maxAttempts) {
    return {
      ...base,
      escalate: false,
      sendFallback: false,
      status: "attempts_exhausted",
      reasonPl: `Osiągnięto dzienny limit prób eskalacji (${policy.maxAttempts}).`,
    };
  }
  if (
    candidate.kind !== "security" &&
    inCallQuietHours(input.hourWarsaw, policy)
  ) {
    return {
      ...base,
      escalate: false,
      sendFallback: false,
      status: "suppressed_quiet",
      reasonPl:
        "Cisza nocna dla połączeń — eskalacja wstrzymana do rana (zdarzenia bezpieczeństwa przebijają ciszę).",
    };
  }
  return {
    ...base,
    escalate: true,
    sendFallback: true,
    status:
      input.voice.code === "ready" ? "fallback_sent" : "voice_not_configured",
    reasonPl:
      input.voice.code === "ready"
        ? "Eskalacja uruchomiona kanałem głosowym CORE."
        : `${input.voice.labelPl} Uruchomiono fallback: powiadomienie push/SMS.`,
  };
}

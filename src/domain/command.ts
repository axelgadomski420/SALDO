/**
 * SALDO COMMAND CENTER domain (Etap B, prompt 3.0).
 *
 * Deterministic intent recognition: keyword evidence, never an LLM
 * decision. A recognized command becomes a SUGGESTION that a human
 * approves before any case/task exists; nothing executes from chat.
 * Autonomy levels gate what agents may do; the kill switch overrides
 * every level. Operation states distinguish suggestion / prepared /
 * awaiting consent / in progress / confirmed / error / needs user —
 * a prepared document is never presented as executed.
 */
import { classifyDocumentText, detectDates } from "./cases.ts";
import type { CaseCategory, InstitutionKind } from "./cases.ts";
import type { OrganizationKind } from "./organizations.ts";

/* ------------------------- Intent recognition ------------------------ */

export type CommandIntent =
  | "tax"
  | "zus"
  | "complaint"
  | "housing"
  | "invoice"
  | "payment"
  | "grant"
  | "payroll"
  | "contract"
  | "document"
  | "other";

export interface IntentRule {
  readonly intent: CommandIntent;
  readonly category: CaseCategory;
  readonly institution: string | null;
  readonly institutionKind: InstitutionKind | null;
  readonly keywords: readonly string[];
  readonly titlePl: string;
}

export const INTENT_RULES: readonly IntentRule[] = [
  {
    intent: "zus",
    category: "zus",
    institution: "ZUS",
    institutionKind: "zus",
    keywords: ["zus", "emerytur", "rent", "zasił", "zasil", "składk", "skladk", "ubezpiecz"],
    titlePl: "Sprawa ZUS",
  },
  {
    intent: "tax",
    category: "taxes",
    institution: "Urząd Skarbowy",
    institutionKind: "tax-office",
    keywords: ["pit", "podatek", "podatk", "urząd skarbowy", "urzad skarbowy", "vat", "jpk", "ksef", "nadpłat", "nadplat", "czynny żal"],
    titlePl: "Sprawa podatkowa",
  },
  {
    intent: "complaint",
    category: "consumer",
    institution: null,
    institutionKind: "other",
    keywords: ["reklam", "odstąp", "odstap", "zwrot towaru", "wad", "uszkodzon", "nie działa", "nie dziala", "operator", "telekom"],
    titlePl: "Reklamacja",
  },
  {
    intent: "housing",
    category: "housing",
    institution: null,
    institutionKind: "other",
    keywords: ["najem", "najmu", "kaucji", "kaucja", "czynsz", "wynajmując", "wynajmujac", "mieszkani", "lokator"],
    titlePl: "Sprawa mieszkaniowa",
  },
  {
    intent: "invoice",
    category: "company",
    institution: null,
    institutionKind: "other",
    keywords: ["faktur", "wystaw", "korektę faktury", "korekte faktury"],
    titlePl: "Faktura",
  },
  {
    intent: "payment",
    category: "company",
    institution: null,
    institutionKind: "bank",
    keywords: ["zapłat", "zaplat", "przelew", "płatność", "platnosc", "przypomnien", "windyk", "zaległ", "zalegl"],
    titlePl: "Płatność / przypomnienie",
  },
  {
    intent: "grant",
    category: "company",
    institution: null,
    institutionKind: "other",
    keywords: ["grant", "dotacj", "konkurs", "nabór", "nabor", "fundacj"],
    titlePl: "Grant / dotacja",
  },
  {
    intent: "payroll",
    category: "company",
    institution: null,
    institutionKind: "employer",
    keywords: ["płac", "plac", "wynagrodzen", "pracownik", "umowa o pracę", "umowa o prace", "kadry"],
    titlePl: "Kadry i płace",
  },
  {
    intent: "contract",
    category: "other",
    institution: null,
    institutionKind: "other",
    keywords: ["umow", "aneks", "wypowiedzen", "pełnomocnictw", "pelnomocnictw", "podpis"],
    titlePl: "Umowa",
  },
  {
    intent: "document",
    category: "administration",
    institution: null,
    institutionKind: "municipality",
    keywords: ["wniosek", "zaświadczen", "zaswiadczen", "meldunek", "urząd", "urzad", "gmin", "decyzj", "odwołan", "odwolan"],
    titlePl: "Sprawa urzędowa",
  },
];

export interface IntentRecognition {
  readonly intent: CommandIntent;
  readonly category: CaseCategory;
  readonly institution: string | null;
  readonly institutionKind: InstitutionKind | null;
  readonly confidence: number; // 0..100, deterministic from evidence count
  readonly evidence: readonly string[];
  readonly suggestedTitle: string;
  readonly detectedDates: readonly string[];
  /** AI explanation is never part of recognition; always unverified. */
  readonly aiVerified: false;
}

function normalize(text: string): string {
  return text.toLowerCase();
}

/**
 * Recognize a command/document text. Document classification (cases
 * module) contributes institution evidence; keyword rules contribute
 * intent evidence. Confidence grows with independent evidence and is
 * capped below certainty — a human always approves the proposal.
 */
export function recognizeIntent(rawText: string): IntentRecognition {
  const text = normalize(rawText ?? "");
  const classification = classifyDocumentText(rawText ?? "");
  let best: { rule: IntentRule; hits: string[] } | null = null;
  for (const rule of INTENT_RULES) {
    const hits = rule.keywords.filter((keyword) => text.includes(keyword));
    if (hits.length > 0 && (!best || hits.length > best.hits.length)) {
      best = { rule, hits };
    }
  }
  const dates = detectDates(rawText ?? "");
  if (!best) {
    return {
      intent: "other",
      category: classification.category,
      institution: classification.institution,
      institutionKind: classification.institutionKind,
      confidence: classification.evidence.length > 0 ? 40 : 10,
      evidence: [...classification.evidence],
      suggestedTitle: "Sprawa do wyjaśnienia",
      detectedDates: dates,
      aiVerified: false,
    };
  }
  const evidence = [
    ...best.hits.map((hit) => `słowo kluczowe: ${hit}`),
    ...classification.evidence,
  ];
  const confidence = Math.min(
    95,
    45 + best.hits.length * 15 + (classification.institution ? 10 : 0),
  );
  return {
    intent: best.rule.intent,
    category: best.rule.category,
    institution: classification.institution ?? best.rule.institution,
    institutionKind: classification.institutionKind ?? best.rule.institutionKind,
    confidence,
    evidence,
    suggestedTitle: best.rule.titlePl,
    detectedDates: dates,
    aiVerified: false,
  };
}

/* ------------------------- Operation states -------------------------- */

export type OperationState =
  | "suggestion"
  | "prepared"
  | "awaiting_consent"
  | "in_progress"
  | "confirmed"
  | "error"
  | "needs_user";

export const OPERATION_STATE_LABELS_PL: Record<OperationState, string> = {
  suggestion: "Sugestia",
  prepared: "Przygotowane",
  awaiting_consent: "Oczekuje zgody",
  in_progress: "W toku",
  confirmed: "Potwierdzone",
  error: "Błąd",
  needs_user: "Wymaga Twojej decyzji",
};

/** Map internal statuses from every queue onto the seven honest states. */
export function operationStateFor(source: string, status: string): OperationState {
  const key = `${source}:${status}`;
  const map: Record<string, OperationState> = {
    "command:suggested": "suggestion",
    "command:awaiting_approval": "awaiting_consent",
    "command:confirmed": "confirmed",
    "command:rejected": "error",
    "pcafe:planned": "prepared",
    "pcafe:checked": "prepared",
    "pcafe:awaiting_approval": "awaiting_consent",
    "pcafe:approved": "in_progress",
    "pcafe:executing": "in_progress",
    "pcafe:evaluated": "confirmed",
    "pcafe:failed": "error",
    "pcafe:blocked": "needs_user",
    "pcafe:rejected": "error",
    "pcafe:needs_reconciliation": "needs_user",
    "pcafe:cancelled": "error",
    "posting:proposed": "awaiting_consent",
    "posting:approved": "in_progress",
    "posting:posted": "confirmed",
    "posting:rejected": "error",
    "match:proposed": "awaiting_consent",
    "match:confirmed": "confirmed",
    "match:rejected": "error",
    "learning:propose": "suggestion",
    "learning:review": "suggestion",
    "learning:test": "prepared",
    "learning:approve": "awaiting_consent",
    "learning:deploy": "in_progress",
    "learning:monitor": "in_progress",
    "learning:done": "confirmed",
    "learning:rejected": "error",
    "learning:rollback": "error",
    "rule:proposed": "suggestion",
    "rule:shadow": "prepared",
    "rule:accepted": "confirmed",
    "rule:rejected": "error",
    "operator:queued": "prepared",
    "operator:running": "in_progress",
    "operator:done": "confirmed",
    "operator:failed": "error",
    "operator:blocked": "needs_user",
    "operator:cancelled": "error",
    "mailbox:draft": "prepared",
    "mailbox:prepared": "prepared",
    "mailbox:sent": "confirmed",
    "mailbox:delivered": "confirmed",
    "mailbox:manual_sent": "confirmed",
    "mailbox:failed": "error",
    "core:awaiting_approval": "awaiting_consent",
    "core:confirmed": "confirmed",
    "core:rejected": "error",
  };
  return map[key] ?? "needs_user";
}

/* ------------------------- Autonomy levels --------------------------- */

export type AutonomyLevel = 0 | 1 | 2 | 3 | 4 | 5;

export interface AutonomyLevelInfo {
  readonly level: AutonomyLevel;
  readonly name: string;
  readonly descriptionPl: string;
  readonly consequencePl: string;
}

export const AUTONOMY_LEVELS: readonly AutonomyLevelInfo[] = [
  { level: 0, name: "OBSERVE", descriptionPl: "SALDO tylko obserwuje i raportuje stan.", consequencePl: "Żadne propozycje ani przygotowania dokumentów." },
  { level: 1, name: "ADVISE", descriptionPl: "SALDO doradza i zgłasza ustalenia agentów.", consequencePl: "Sugestie bez przygotowanych dokumentów." },
  { level: 2, name: "PREPARE", descriptionPl: "SALDO przygotowuje sprawy, pisma i propozycje.", consequencePl: "Każde wykonanie wymaga Twojej zgody." },
  { level: 3, name: "APPROVAL", descriptionPl: "SALDO przygotowuje operacje PCAFE do zatwierdzenia.", consequencePl: "Wykonanie tylko po zatwierdzeniu każdej operacji." },
  { level: 4, name: "DELEGATED EXECUTION", descriptionPl: "Wykonanie w granicach mandatów właściciela z limitami.", consequencePl: "Mandat, GUARDIAN i kill switch nadal obowiązują; płatności nigdy automatycznie." },
  { level: 5, name: "MONITOR & OPTIMIZE", descriptionPl: "Monitoring skutków i propozycje optymalizacji w cyklu uczenia.", consequencePl: "Optymalizacje tylko przez propozycje z testami i akceptacją." },
];

export type AutonomyActionKind =
  | "observe"
  | "advise"
  | "prepare"
  | "approve-execute"
  | "delegated-execute"
  | "optimize";

const ACTION_MIN_LEVEL: Record<AutonomyActionKind, AutonomyLevel> = {
  observe: 0,
  advise: 1,
  prepare: 2,
  "approve-execute": 3,
  "delegated-execute": 4,
  optimize: 5,
};

/**
 * Gate: kill switch (enabled=false) blocks everything except observe.
 * Delegated execution additionally requires an active mandate — the
 * level alone never grants execution rights.
 */
export function autonomyGate(input: {
  level: number;
  enabled: boolean;
  action: AutonomyActionKind;
  hasActiveMandate?: boolean;
}): { allowed: boolean; reasonPl: string } {
  if (input.action === "observe") {
    return { allowed: true, reasonPl: "Obserwacja zawsze dozwolona." };
  }
  if (!input.enabled) {
    return {
      allowed: false,
      reasonPl: "Kill switch jest włączony — autonomia wstrzymana przez właściciela.",
    };
  }
  const level = Math.max(0, Math.min(5, Math.floor(input.level))) as AutonomyLevel;
  if (level < ACTION_MIN_LEVEL[input.action]) {
    return {
      allowed: false,
      reasonPl: `Poziom autonomii ${level} nie pozwala na tę czynność (wymagany ${ACTION_MIN_LEVEL[input.action]}).`,
    };
  }
  if (input.action === "delegated-execute" && !input.hasActiveMandate) {
    return {
      allowed: false,
      reasonPl: "Wykonanie delegowane wymaga aktywnego mandatu właściciela.",
    };
  }
  return { allowed: true, reasonPl: "Dozwolone w granicach poziomu i mandatów." };
}

/* --------------------------- Notifications --------------------------- */

export type NotificationPriority = "low" | "normal" | "high" | "critical";
export type NotificationChannel = "in_app" | "email" | "push" | "sms";

export const PRIORITY_RANK: Record<NotificationPriority, number> = {
  low: 0,
  normal: 1,
  high: 2,
  critical: 3,
};

export interface NotificationPreferences {
  readonly inApp: boolean;
  readonly email: boolean;
  readonly push: boolean;
  readonly sms: boolean;
  readonly quietFromHour: number; // Europe/Warsaw, inclusive
  readonly quietToHour: number; // exclusive; may wrap midnight
  readonly cooldownMinutes: number;
  readonly minPriority: NotificationPriority;
  /** Daily digest instead of serial external alerts (LUMEN+, 0058). */
  readonly digestEnabled: boolean;
  readonly digestHour: number; // Europe/Warsaw
  /** Categories that break quiet hours (LUMEN+, 0058). */
  readonly breakQuietCategories: readonly string[];
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  inApp: true,
  email: false,
  push: false,
  sms: false,
  quietFromHour: 22,
  quietToHour: 7,
  cooldownMinutes: 60,
  minPriority: "normal",
  digestEnabled: false,
  digestHour: 8,
  breakQuietCategories: ["security", "statutory_deadline"],
};

export function inQuietHours(hourWarsaw: number, prefs: NotificationPreferences): boolean {
  const { quietFromHour: from, quietToHour: to } = prefs;
  if (from === to) return false;
  return from < to
    ? hourWarsaw >= from && hourWarsaw < to
    : hourWarsaw >= from || hourWarsaw < to;
}

export interface NotificationDecision {
  readonly deliver: boolean;
  readonly suppressedReasonPl: string | null;
  readonly channels: readonly {
    channel: NotificationChannel;
    status: "deliver" | "skipped_preference" | "not_configured" | "quiet_hours";
  }[];
}

/**
 * Decide delivery honestly: SMS delivers only when the JustSend
 * adapter is configured (Etap D) — otherwise not_configured, never
 * reported as sent. Consent + phone are checked again at send time.
 * Quiet hours defer non-critical channels; critical alerts always
 * reach in-app.
 */
export function notificationDecision(input: {
  priority: NotificationPriority;
  prefs: NotificationPreferences;
  hourWarsaw: number;
  lastSameDedupeMinutesAgo: number | null;
  emailConfigured: boolean;
  pushConfigured: boolean;
  smsConfigured?: boolean;
  /**
   * LUMEN+: the caller resolved the signal's category against the
   * user's break-quiet list — a breaking category delivers on the
   * enabled channels even inside quiet hours (critical always did).
   */
  categoryBreaksQuiet?: boolean;
}): NotificationDecision {
  const { prefs } = input;
  if (PRIORITY_RANK[input.priority] < PRIORITY_RANK[prefs.minPriority]) {
    return {
      deliver: false,
      suppressedReasonPl: "Priorytet poniżej ustawionego minimum.",
      channels: [],
    };
  }
  if (
    input.lastSameDedupeMinutesAgo !== null &&
    input.lastSameDedupeMinutesAgo < prefs.cooldownMinutes &&
    input.priority !== "critical"
  ) {
    return {
      deliver: false,
      suppressedReasonPl: "Cooldown: takie powiadomienie już wysłano niedawno.",
      channels: [],
    };
  }
  const quiet = inQuietHours(input.hourWarsaw, prefs);
  const defer =
    quiet && input.priority !== "critical" && !input.categoryBreaksQuiet;
  const channels: NotificationDecision["channels"][number][] = [
    {
      channel: "in_app",
      status: prefs.inApp ? "deliver" : "skipped_preference",
    },
    {
      channel: "email",
      status: !prefs.email
        ? "skipped_preference"
        : !input.emailConfigured
          ? "not_configured"
          : defer
            ? "quiet_hours"
            : "deliver",
    },
    {
      channel: "push",
      status: !prefs.push
        ? "skipped_preference"
        : !input.pushConfigured
          ? "not_configured"
          : defer
            ? "quiet_hours"
            : "deliver",
    },
    {
      channel: "sms",
      status: !prefs.sms
        ? "skipped_preference"
        : !input.smsConfigured
          ? "not_configured"
          : defer
            ? "quiet_hours"
            : "deliver",
    },
  ];
  return { deliver: true, suppressedReasonPl: null, channels };
}

/* ------------------------- Profile dashboards ------------------------ */

export type ProfileId = "PRIVATE" | "JDG" | "COMPANY" | "FOUNDATION";

export function profileOfKind(kind: OrganizationKind): ProfileId {
  switch (kind) {
    case "personal":
      return "PRIVATE";
    case "jdg":
      return "JDG";
    case "company":
      return "COMPANY";
    case "ngo":
      return "FOUNDATION";
  }
}

export interface DashboardSection {
  readonly id: string;
  readonly titlePl: string;
  readonly href: string;
  readonly emptyNextStepPl: string;
}

export const PROFILE_DASHBOARDS: Record<ProfileId, readonly DashboardSection[]> = {
  PRIVATE: [
    { id: "cases", titlePl: "Moje sprawy", href: "/cases", emptyNextStepPl: "Opisz problem własnymi słowami albo wgraj pismo — SALDO zaproponuje sprawę." },
    { id: "pit", titlePl: "PIT osoby prywatnej", href: "/personal/tax", emptyNextStepPl: "Dodaj PIT-11 od pracodawcy, aby rozpocząć rozliczenie." },
    { id: "zus", titlePl: "ZUS i emerytura", href: "/personal/zus", emptyNextStepPl: "Uzupełnij historię ubezpieczenia z dokumentów." },
    { id: "deadlines", titlePl: "Terminy", href: "/cases", emptyNextStepPl: "Terminy pojawią się po utworzeniu pierwszej sprawy." },
    { id: "budget", titlePl: "Budżet i płynność", href: "/future", emptyNextStepPl: "Podłącz bank albo wgraj wyciąg, aby zobaczyć prognozę." },
  ],
  JDG: [
    { id: "twin", titlePl: "Digital Twin i płynność", href: "/future", emptyNextStepPl: "Wgraj wyciąg bankowy albo podłącz bank (AIS)." },
    { id: "taxes", titlePl: "Podatki i JPK", href: "/taxes", emptyNextStepPl: "Ustaw formę opodatkowania w onboardingu." },
    { id: "receivables", titlePl: "Należności i windykacja", href: "/collections", emptyNextStepPl: "Wystaw pierwszą fakturę sprzedaży." },
    { id: "invoices", titlePl: "Faktury i KSeF", href: "/invoices", emptyNextStepPl: "Połącz KSeF tokenem albo wystaw fakturę ręcznie." },
    { id: "cases", titlePl: "Sprawy", href: "/cases", emptyNextStepPl: "Opisz sprawę urzędową w COMMAND CENTER." },
  ],
  COMPANY: [
    { id: "ledger", titlePl: "Księgi i dekretacja", href: "/accounting", emptyNextStepPl: "Wgraj dokumenty, aby SALDO zaproponowało dekretacje." },
    { id: "cit", titlePl: "CIT i deklaracje roczne", href: "/taxes/annual", emptyNextStepPl: "Zamknij okresy księgowe roku." },
    { id: "board", titlePl: "Obowiązki zarządu i compliance", href: "/scout-legal", emptyNextStepPl: "Sprawdź kalendarz obowiązków spółki." },
    { id: "payroll", titlePl: "Kadry i płace", href: "/payroll", emptyNextStepPl: "Dodaj pierwszego pracownika." },
    { id: "statements", titlePl: "Sprawozdania finansowe", href: "/statements", emptyNextStepPl: "Zaksięguj rok, aby przygotować sprawozdanie." },
  ],
  FOUNDATION: [
    { id: "grants", titlePl: "Granty i projekty", href: "/ngo", emptyNextStepPl: "Dodaj pierwszy projekt grantowy z budżetem." },
    { id: "firewall", titlePl: "Grant Firewall", href: "/ngo", emptyNextStepPl: "Oznacz środki ograniczone, aby oddzielić je od wolnej gotówki." },
    { id: "family-foundation", titlePl: "Fundacja rodzinna, podtypy i składki", href: "/foundation", emptyNextStepPl: "Wybierz podtyp organizacji i dodaj beneficjentów albo składki członkowskie." },
    { id: "ledger", titlePl: "Księgowość fundacji", href: "/accounting", emptyNextStepPl: "Wgraj dokumenty kosztowe projektów." },
    { id: "reporting", titlePl: "Sprawozdawczość", href: "/statements", emptyNextStepPl: "Przygotuj sprawozdanie wariantu NGO." },
    { id: "cases", titlePl: "Sprawy", href: "/cases", emptyNextStepPl: "Opisz sprawę w COMMAND CENTER." },
  ],
};

/* ------------------------- Approval aggregation ---------------------- */

export interface ApprovalItem {
  readonly source: string;
  readonly id: string;
  readonly title: string;
  readonly state: OperationState;
  readonly createdAt: string;
  readonly href: string;
}

export function summarizeApprovals(items: readonly ApprovalItem[]): {
  total: number;
  byState: Record<OperationState, number>;
  bySource: Record<string, number>;
} {
  const byState: Record<OperationState, number> = {
    suggestion: 0,
    prepared: 0,
    awaiting_consent: 0,
    in_progress: 0,
    confirmed: 0,
    error: 0,
    needs_user: 0,
  };
  const bySource: Record<string, number> = {};
  for (const item of items) {
    byState[item.state] += 1;
    bySource[item.source] = (bySource[item.source] ?? 0) + 1;
  }
  return { total: items.length, byState, bySource };
}

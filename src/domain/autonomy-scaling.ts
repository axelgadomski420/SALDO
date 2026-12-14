/**
 * SALDO AUTONOMY SCALING — wykrywanie sygnałów (detection), delegowane
 * wykonanie w ramach mandatu, paginacja kursorowa, cache TTL, metryki
 * latencji, backpressure i priorytety kolejki OPERATORA.
 *
 * Czysta, deterministyczna domena: kwoty to integer minor units
 * (grosze), daty to "YYYY-MM-DD", brak danych daje null + notatkę,
 * nigdy zgadywaną liczbę. Warstwa aplikacji dostarcza dane z bazy
 * (mandates, autonomy_settings, operator_tasks, pcafe_operations)
 * i wykonuje efekty; tutaj zapadają wyłącznie decyzje.
 *
 * Granice bezpieczeństwa (jak w autonomy.ts):
 *  - delegowane wykonanie bez człowieka dotyczy TYLKO akcji z listy
 *    SAFE_DELEGATED_ACTIONS (odwracalnych/wewnętrznych); wysyłka do
 *    KSeF, przypomnienia e-mail i przelewy nigdy nie są delegowane;
 *  - kill switch (autonomy_settings.enabled), pauza, poziom autonomii
 *    poniżej 4, nieaktywny mandat albo brak auto_execute w mandacie
 *    blokują wykonanie — każda blokada ma powód po polsku;
 *  - kwoty równe limitowi są dozwolone, przekroczenie o grosz blokuje;
 *  - termin przewidywany (predicted) nigdy nie jest nazywany ustawowym.
 */

export const DETECTION_KINDS = [
  "deadline",
  "contract-expiry",
  "term-expiry",
  "anomaly",
  "liquidity-gap",
  "approval",
  "finding",
] as const;
export type DetectionKind = (typeof DETECTION_KINDS)[number];

export const DETECTION_PRIORITIES = [
  "low",
  "normal",
  "high",
  "critical",
] as const;
export type DetectionPriority = (typeof DETECTION_PRIORITIES)[number];

export interface DetectionSignal {
  readonly kind: DetectionKind;
  readonly dedupeKey: string;
  readonly priority: DetectionPriority;
  readonly title: string;
  readonly body: string;
  readonly href: string;
  readonly evidence: readonly string[];
}

/** Typ terminu sprawy (jak DeadlineKind w cases.ts). */
export type DeadlineSignalKind =
  | "statutory"
  | "official"
  | "contractual"
  | "internal"
  | "predicted";

const DEADLINE_KIND_LABEL_PL: Record<DeadlineSignalKind, string> = {
  statutory: "ustawowy",
  official: "urzędowy",
  contractual: "umowny",
  internal: "wewnętrzny",
  // Celowo bez słowa "ustawowy": termin przewidywany nim nie jest.
  predicted: "przewidywany (wymaga potwierdzenia)",
};

/** Dni między datami "YYYY-MM-DD" (to - from); null dla złej daty. */
export function daysBetween(from: string, to: string): number | null {
  const a = parseDateOnly(from);
  const b = parseDateOnly(to);
  if (a === null || b === null) return null;
  return Math.round((b - a) / 86_400_000);
}

function parseDateOnly(raw: string): number | null {
  if (typeof raw !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const ms = Date.UTC(year, month - 1, day);
  const d = new Date(ms);
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return ms;
}

/** Kwota w groszach -> "1 234,56 zł" (deterministycznie, bez Intl). */
export function formatMinorPl(amountMinor: number): string {
  const sign = amountMinor < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(amountMinor));
  const zlote = Math.floor(abs / 100);
  const grosze = abs % 100;
  const grouped = String(zlote).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${sign}${grouped},${String(grosze).padStart(2, "0")} zł`;
}

function daysPhrasePl(days: number): string {
  if (days < 0) {
    const n = -days;
    return n === 1 ? "termin minął wczoraj" : `termin minął ${n} dni temu`;
  }
  if (days === 0) return "termin mija dziś";
  if (days === 1) return "termin mija jutro";
  return `termin za ${days} dni`;
}

// ---------------------------------------------------------------------------
// Sygnały wykrywania
// ---------------------------------------------------------------------------

export interface DeadlineSignalInput {
  readonly id: string;
  readonly title: string;
  readonly dueDate: string;
  readonly kind: DeadlineSignalKind;
  readonly number?: string | null;
  readonly today: string;
}

/**
 * Sygnał terminu sprawy: po terminie albo w ciągu 7 dni.
 * Po terminie critical, do 2 dni high, inaczej normal.
 */
export function deadlineSignal(
  input: DeadlineSignalInput,
): DetectionSignal | null {
  const days = daysBetween(input.today, input.dueDate);
  if (days === null || days > 7) return null;
  const priority: DetectionPriority =
    days < 0 ? "critical" : days <= 2 ? "high" : "normal";
  const numberPart = input.number ? ` (${input.number})` : "";
  return {
    kind: "deadline",
    dedupeKey: `deadline:${input.id}:${input.dueDate}`,
    priority,
    title: `Termin: ${input.title}${numberPart}`,
    body:
      `${input.title}${numberPart} — ${daysPhrasePl(days)} ` +
      `(${input.dueDate}). Typ terminu: ${DEADLINE_KIND_LABEL_PL[input.kind]}.`,
    href: "/cases",
    evidence: [
      `deadline:${input.id}`,
      `due:${input.dueDate}`,
      `kind:${input.kind}`,
      ...(input.number ? [`number:${input.number}`] : []),
    ],
  };
}

export interface ContractExpirySignalInput {
  readonly id: string;
  readonly title: string;
  readonly endDate: string | null;
  readonly noticeDeadline: string | null;
  readonly today: string;
}

/**
 * Sygnał wygaśnięcia umowy: wcześniejsza z dat (termin wypowiedzenia,
 * koniec umowy) w ciągu 30 dni albo już minęła.
 */
export function contractExpirySignal(
  input: ContractExpirySignalInput,
): DetectionSignal | null {
  const candidates: { date: string; label: string; tag: string }[] = [];
  if (input.noticeDeadline) {
    candidates.push({
      date: input.noticeDeadline,
      label: "termin wypowiedzenia",
      tag: "notice",
    });
  }
  if (input.endDate) {
    candidates.push({ date: input.endDate, label: "koniec umowy", tag: "end" });
  }
  let best: { date: string; label: string; tag: string; days: number } | null =
    null;
  for (const c of candidates) {
    const days = daysBetween(input.today, c.date);
    if (days === null) continue;
    if (best === null || days < best.days) best = { ...c, days };
  }
  if (best === null || best.days > 30) return null;
  const priority: DetectionPriority =
    best.days < 0 ? "critical" : best.days <= 7 ? "high" : "normal";
  return {
    kind: "contract-expiry",
    dedupeKey: `contract:${input.id}:${best.tag}:${best.date}`,
    priority,
    title: `Umowa: ${input.title}`,
    body:
      `${input.title} — ${best.label} ${best.date} ` +
      `(${daysPhrasePl(best.days)}). Sprawdź wypowiedzenie lub odnowienie.`,
    href: "/contracts",
    evidence: [
      `contract:${input.id}`,
      `${best.tag}:${best.date}`,
      ...(input.endDate ? [`end:${input.endDate}`] : []),
      ...(input.noticeDeadline ? [`notice:${input.noticeDeadline}`] : []),
    ],
  };
}

export interface TermExpirySignalInput {
  readonly id: string;
  readonly personName: string;
  readonly bodyName: string;
  readonly termEnd: string;
  readonly today: string;
}

/** Sygnał końca kadencji (organ spółki/fundacji): do 90 dni lub po terminie. */
export function termExpirySignal(
  input: TermExpirySignalInput,
): DetectionSignal | null {
  const days = daysBetween(input.today, input.termEnd);
  if (days === null || days > 90) return null;
  const priority: DetectionPriority =
    days < 0 ? "critical" : days <= 30 ? "high" : "normal";
  return {
    kind: "term-expiry",
    dedupeKey: `term:${input.id}:${input.termEnd}`,
    priority,
    title: `Kadencja: ${input.personName} (${input.bodyName})`,
    body:
      `Kadencja ${input.personName} w organie ${input.bodyName} kończy się ` +
      `${input.termEnd} (${daysPhrasePl(days)}). Zaplanuj powołanie lub ` +
      `przedłużenie i zgłoszenie do KRS.`,
    href: "/governance",
    evidence: [
      `governance-member:${input.id}`,
      `term-end:${input.termEnd}`,
      `body:${input.bodyName}`,
    ],
  };
}

export interface LiquidityGapSignalInput {
  readonly gapDate: string;
  /** Głębokość luki w groszach (dodatnia = brakująca kwota). */
  readonly depthMinor: number;
  readonly daysToGap: number;
  readonly today: string;
}

/**
 * Sygnał luki płynności z prognozy. Brak luki (depthMinor <= 0) to brak
 * sygnału; horyzont prognozy wybiera wołający. Do 14 dni critical,
 * inaczej high. Dedupe per dzień luki.
 */
export function liquidityGapSignal(
  input: LiquidityGapSignalInput,
): DetectionSignal | null {
  if (!Number.isFinite(input.depthMinor) || input.depthMinor <= 0) return null;
  if (parseDateOnly(input.gapDate) === null) return null;
  const priority: DetectionPriority =
    input.daysToGap <= 14 ? "critical" : "high";
  const when =
    input.daysToGap < 0
      ? "luka już występuje"
      : input.daysToGap === 0
        ? "luka dziś"
        : `luka za ${input.daysToGap} dni`;
  return {
    kind: "liquidity-gap",
    dedupeKey: `liquidity-gap:${input.gapDate}`,
    priority,
    title: `Luka płynności ${input.gapDate}: ${formatMinorPl(input.depthMinor)}`,
    body:
      `Prognoza pokazuje lukę płynności ${formatMinorPl(input.depthMinor)} ` +
      `na ${input.gapDate} (${when}). To prognoza, nie fakt — zweryfikuj ` +
      `zobowiązania i wpływy.`,
    href: "/future",
    evidence: [
      `gap-date:${input.gapDate}`,
      `depth-minor:${Math.trunc(input.depthMinor)}`,
      `days-to-gap:${input.daysToGap}`,
    ],
  };
}

export type AnomalySeverity = "info" | "warning" | "critical";

export interface AnomalySignalInput {
  readonly id: string;
  readonly title: string;
  readonly severity: AnomalySeverity;
  readonly body?: string;
  readonly href?: string;
  readonly evidence?: readonly string[];
}

/** Sygnał anomalii/ustalenia agenta: critical -> critical, warning -> high. */
export function anomalySignal(input: AnomalySignalInput): DetectionSignal {
  const priority: DetectionPriority =
    input.severity === "critical"
      ? "critical"
      : input.severity === "warning"
        ? "high"
        : "normal";
  return {
    kind: "anomaly",
    dedupeKey: `anomaly:${input.id}`,
    priority,
    title: input.title,
    body: input.body ?? input.title,
    href: input.href ?? "/agents",
    evidence: input.evidence ?? [`finding:${input.id}`, `severity:${input.severity}`],
  };
}

export interface ApprovalSignalInput {
  readonly id: string;
  readonly title: string;
  readonly amountMinor?: number | null;
  readonly href?: string;
}

/** Sygnał oczekującej akceptacji człowieka (kolejka zatwierdzeń). */
export function approvalSignal(input: ApprovalSignalInput): DetectionSignal {
  const amountPart =
    input.amountMinor != null
      ? ` Kwota: ${formatMinorPl(input.amountMinor)}.`
      : "";
  return {
    kind: "approval",
    dedupeKey: `approval:${input.id}`,
    priority: "normal",
    title: `Do akceptacji: ${input.title}`,
    body: `${input.title} czeka na Twoją akceptację.${amountPart}`,
    href: input.href ?? "/autonomy",
    evidence: [
      `approval:${input.id}`,
      ...(input.amountMinor != null
        ? [`amount-minor:${Math.trunc(input.amountMinor)}`]
        : []),
    ],
  };
}

// ---------------------------------------------------------------------------
// Delegowane wykonanie w ramach mandatu
// ---------------------------------------------------------------------------

/**
 * Akcje, które wolno wykonać delegowanie (bez akceptacji człowieka przy
 * każdej operacji), o ile mandat ma auto_execute i mieszczą się w
 * limitach. Tylko odwracalne/wewnętrzne: księgowanie propozycji,
 * potwierdzenie dopasowania bankowego, przygotowanie pakietu płatności
 * (pakiet nadal akceptuje i płaci człowiek w swoim banku).
 */
export const SAFE_DELEGATED_ACTIONS = [
  "post-proposal",
  "confirm-bank-match",
  "prepare-payment-package",
] as const;
export type SafeDelegatedAction = (typeof SAFE_DELEGATED_ACTIONS)[number];

export function isSafeDelegatedAction(
  action: string,
): action is SafeDelegatedAction {
  return (SAFE_DELEGATED_ACTIONS as readonly string[]).includes(action);
}

export interface DelegatedGateInput {
  /** Poziom autonomii 0-5 (autonomy_settings.autonomy_level). */
  readonly level: number;
  /** autonomy_settings.enabled — kill switch włączony = autonomia działa. */
  readonly killSwitchEnabled: boolean;
  /** Pauza autonomii (paused_until w przyszłości / ręczne wstrzymanie). */
  readonly paused: boolean;
  /** mandates.status: 'active' | 'paused' | 'revoked'. */
  readonly mandateStatus: string;
  /** mandates.auto_execute — właściciel zezwolił na wykonanie delegowane. */
  readonly autoExecute: boolean;
  readonly action: string;
  readonly amountMinor: number;
  readonly singleLimitMinor: number;
  readonly dailyUsedMinor: number;
  /** mandates.daily_limit_minor; null = brak limitu dziennego. */
  readonly dailyLimitMinor: number | null;
  readonly monthlyUsedMinor: number;
  readonly monthlyLimitMinor: number;
  readonly executionsToday: number;
  /** mandates.daily_execution_limit; null = brak limitu liczby wykonań. */
  readonly dailyExecutionLimit: number | null;
}

export interface DelegatedGateResult {
  readonly allowed: boolean;
  /** Powody blokady po polsku; puste, gdy allowed. */
  readonly reasons: string[];
}

/**
 * Bramka delegowanego wykonania. Zbiera WSZYSTKIE blokady (nie kończy na
 * pierwszej), żeby UI mogło pokazać pełną listę. Kwoty równe limitowi
 * są dozwolone; przekroczenie o 1 grosz blokuje.
 */
export function delegatedGate(input: DelegatedGateInput): DelegatedGateResult {
  const reasons: string[] = [];

  if (!input.killSwitchEnabled) {
    reasons.push("Autonomia jest wyłączona (kill switch).");
  }
  if (input.paused) {
    reasons.push("Autonomia jest wstrzymana (pauza).");
  }
  if (!Number.isInteger(input.level) || input.level < 0 || input.level > 5) {
    reasons.push(`Nieprawidłowy poziom autonomii: ${input.level}.`);
  } else if (input.level < 4) {
    reasons.push(
      `Poziom autonomii ${input.level} jest za niski do wykonania ` +
        `delegowanego (wymagany co najmniej 4).`,
    );
  }
  if (input.mandateStatus !== "active") {
    reasons.push(`Mandat nie jest aktywny (status: ${input.mandateStatus}).`);
  }
  if (!input.autoExecute) {
    reasons.push(
      "Mandat nie ma włączonego wykonania delegowanego (auto_execute).",
    );
  }
  if (!isSafeDelegatedAction(input.action)) {
    reasons.push(
      `Akcja „${input.action}” nie jest na liście akcji delegowanych ` +
        `(${SAFE_DELEGATED_ACTIONS.join(", ")}).`,
    );
  }
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
    reasons.push("Kwota operacji musi być dodatnią liczbą groszy.");
  } else {
    if (input.amountMinor > input.singleLimitMinor) {
      reasons.push(
        `Kwota ${formatMinorPl(input.amountMinor)} przekracza limit ` +
          `jednorazowy mandatu ${formatMinorPl(input.singleLimitMinor)}.`,
      );
    }
    if (
      input.dailyLimitMinor !== null &&
      input.dailyUsedMinor + input.amountMinor > input.dailyLimitMinor
    ) {
      reasons.push(
        `Operacja przekroczyłaby limit dzienny mandatu ` +
          `${formatMinorPl(input.dailyLimitMinor)} (wykorzystano dziś ` +
          `${formatMinorPl(input.dailyUsedMinor)}).`,
      );
    }
    if (input.monthlyUsedMinor + input.amountMinor > input.monthlyLimitMinor) {
      reasons.push(
        `Operacja przekroczyłaby limit miesięczny mandatu ` +
          `${formatMinorPl(input.monthlyLimitMinor)} (wykorzystano w tym ` +
          `miesiącu ${formatMinorPl(input.monthlyUsedMinor)}).`,
      );
    }
  }
  if (
    input.dailyExecutionLimit !== null &&
    input.executionsToday >= input.dailyExecutionLimit
  ) {
    reasons.push(
      `Wyczerpano dzienny limit liczby wykonań delegowanych ` +
        `(${input.executionsToday}/${input.dailyExecutionLimit}).`,
    );
  }

  return { allowed: reasons.length === 0, reasons };
}

// ---------------------------------------------------------------------------
// Skuteczność autonomii
// ---------------------------------------------------------------------------

export interface AutonomyEffectivenessInput {
  readonly executed: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly blocked: number;
  readonly rejected: number;
}

export interface AutonomyEffectiveness {
  /** Procent udanych wykonań (1 miejsce po przecinku); null bez wykonań. */
  readonly scorePercent: number | null;
  readonly total: number;
  readonly note: string;
}

/**
 * Skuteczność = udane / wykonane. Zablokowane i odrzucone operacje nie
 * wchodzą do mianownika (nie były wykonaniami), ale są w notatce.
 * Brak wykonań daje null — nie zgadujemy skuteczności.
 */
export function autonomyEffectiveness(
  input: AutonomyEffectivenessInput,
): AutonomyEffectiveness {
  const executed = Math.max(0, Math.trunc(input.executed));
  if (executed === 0) {
    return {
      scorePercent: null,
      total: 0,
      note:
        "Brak wykonanych operacji autonomicznych — skuteczności nie da " +
        "się jeszcze ocenić.",
    };
  }
  const succeeded = Math.min(executed, Math.max(0, Math.trunc(input.succeeded)));
  const scorePercent = Math.round((succeeded / executed) * 1000) / 10;
  return {
    scorePercent,
    total: executed,
    note:
      `Udane ${succeeded} z ${executed} wykonanych operacji; ` +
      `nieudane ${Math.max(0, Math.trunc(input.failed))}, ` +
      `zablokowane ${Math.max(0, Math.trunc(input.blocked))}, ` +
      `odrzucone ${Math.max(0, Math.trunc(input.rejected))} ` +
      `(zablokowane i odrzucone nie liczą się do skuteczności).`,
  };
}

// ---------------------------------------------------------------------------
// Paginacja kursorowa
// ---------------------------------------------------------------------------

export interface Cursor {
  readonly createdAt: string;
  readonly id: string;
}

/** Kursor strony listy: base64url z JSON {createdAt, id}. */
export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(
    JSON.stringify({ createdAt: cursor.createdAt, id: cursor.id }),
    "utf8",
  ).toString("base64url");
}

/** Dekoduje kursor; śmieci dają null (wołający zaczyna od pierwszej strony). */
export function decodeCursor(raw: unknown): Cursor | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 512) {
    return null;
  }
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { createdAt, id } = parsed as Record<string, unknown>;
  if (typeof createdAt !== "string" || typeof id !== "string") return null;
  if (id.length === 0 || id.length > 128) return null;
  if (Number.isNaN(Date.parse(createdAt))) return null;
  return { createdAt, id };
}

/** Rozmiar strony: domyślnie 25, maksymalnie 100, minimum 1. */
export function clampPageSize(
  raw: unknown,
  defaultSize = 25,
  maxSize = 100,
): number {
  const fallback = Math.min(Math.max(1, Math.trunc(defaultSize)), maxSize);
  const n =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== ""
        ? Number(raw)
        : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(maxSize, Math.max(1, Math.trunc(n)));
}

// ---------------------------------------------------------------------------
// Cache TTL
// ---------------------------------------------------------------------------

export interface TtlCacheStats {
  readonly hits: number;
  readonly misses: number;
  readonly size: number;
}

/**
 * Prosty cache w pamięci z czasem życia wpisu. Zegar wstrzykiwalny
 * (nowFn) dla testów deterministycznych. Wygasły wpis to miss i jest
 * usuwany przy odczycie.
 */
export class TtlCache<T> {
  readonly #ttlMs: number;
  readonly #nowFn: () => number;
  readonly #entries = new Map<string, { value: T; expiresAt: number }>();
  #hits = 0;
  #misses = 0;

  constructor(ttlMs: number, nowFn: () => number = Date.now) {
    this.#ttlMs = Math.max(0, ttlMs);
    this.#nowFn = nowFn;
  }

  get(key: string): T | undefined {
    const entry = this.#entries.get(key);
    if (entry === undefined || entry.expiresAt <= this.#nowFn()) {
      if (entry !== undefined) this.#entries.delete(key);
      this.#misses += 1;
      return undefined;
    }
    this.#hits += 1;
    return entry.value;
  }

  set(key: string, value: T): void {
    this.#entries.set(key, { value, expiresAt: this.#nowFn() + this.#ttlMs });
  }

  /** Bez argumentu czyści całość; z prefiksem tylko klucze o tym prefiksie. */
  invalidate(prefix?: string): void {
    if (prefix === undefined) {
      this.#entries.clear();
      return;
    }
    for (const key of [...this.#entries.keys()]) {
      if (key.startsWith(prefix)) this.#entries.delete(key);
    }
  }

  get stats(): TtlCacheStats {
    const now = this.#nowFn();
    for (const [key, entry] of [...this.#entries]) {
      if (entry.expiresAt <= now) this.#entries.delete(key);
    }
    return { hits: this.#hits, misses: this.#misses, size: this.#entries.size };
  }
}

// ---------------------------------------------------------------------------
// Latencje
// ---------------------------------------------------------------------------

/**
 * Percentyl p (0-100) metodą interpolacji liniowej (jak numpy 'linear').
 * Pusta lista albo brak liczb skończonych daje null.
 */
export function percentile(
  values: readonly number[],
  p: number,
): number | null {
  const sorted = values
    .filter((v) => Number.isFinite(v))
    .sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const clamped = Math.min(100, Math.max(0, p));
  if (sorted.length === 1) return sorted[0];
  const rank = (clamped / 100) * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return sorted[low];
  return sorted[low] + (sorted[high] - sorted[low]) * (rank - low);
}

export interface LatencySummary {
  readonly count: number;
  readonly minMs: number | null;
  readonly p50Ms: number | null;
  readonly p95Ms: number | null;
  readonly p99Ms: number | null;
  readonly maxMs: number | null;
  readonly meanMs: number | null;
}

/** Podsumowanie latencji w ms; pusta lista daje count 0 i same null. */
export function summarizeLatencies(
  values: readonly number[],
): LatencySummary {
  const clean = values.filter((v) => Number.isFinite(v) && v >= 0);
  if (clean.length === 0) {
    return {
      count: 0,
      minMs: null,
      p50Ms: null,
      p95Ms: null,
      p99Ms: null,
      maxMs: null,
      meanMs: null,
    };
  }
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const sum = clean.reduce((acc, v) => acc + v, 0);
  return {
    count: clean.length,
    minMs: round2(Math.min(...clean)),
    p50Ms: round2(percentile(clean, 50) ?? 0),
    p95Ms: round2(percentile(clean, 95) ?? 0),
    p99Ms: round2(percentile(clean, 99) ?? 0),
    maxMs: round2(Math.max(...clean)),
    meanMs: round2(sum / clean.length),
  };
}

// ---------------------------------------------------------------------------
// Backpressure i kolejka OPERATORA
// ---------------------------------------------------------------------------

export type BackpressureAction = "run" | "wait" | "shed";

export interface BackpressureInput {
  readonly queueDepth: number;
  readonly running: number;
  readonly concurrency: number;
  readonly maxQueue: number;
  /** Priorytet nowego zadania; domyślnie 'normal'. */
  readonly priority?: DetectionPriority;
}

export interface BackpressureDecision {
  readonly accept: boolean;
  readonly action: BackpressureAction;
  readonly reason: string;
}

/**
 * Decyzja przyjęcia zadania do kolejki OPERATORA:
 *  - wolny slot wykonawczy -> run;
 *  - sloty zajęte, kolejka ma miejsce -> wait;
 *  - kolejka pełna -> shed dla priorytetów low/normal; high/critical
 *    nadal czekają (nie odrzucamy zadań krytycznych).
 */
export function backpressureDecision(
  input: BackpressureInput,
): BackpressureDecision {
  const concurrency = Math.max(1, Math.trunc(input.concurrency));
  const maxQueue = Math.max(0, Math.trunc(input.maxQueue));
  const running = Math.max(0, Math.trunc(input.running));
  const queueDepth = Math.max(0, Math.trunc(input.queueDepth));
  const priority = input.priority ?? "normal";

  if (running < concurrency) {
    return {
      accept: true,
      action: "run",
      reason: `Wolny slot wykonawczy (${running}/${concurrency} w toku).`,
    };
  }
  if (queueDepth < maxQueue) {
    return {
      accept: true,
      action: "wait",
      reason:
        `Wszystkie sloty zajęte (${running}/${concurrency}); zadanie ` +
        `czeka w kolejce (${queueDepth}/${maxQueue}).`,
    };
  }
  if (priority === "high" || priority === "critical") {
    return {
      accept: true,
      action: "wait",
      reason:
        `Kolejka pełna (${queueDepth}/${maxQueue}), ale priorytet ` +
        `${priority} nie jest odrzucany — zadanie czeka.`,
    };
  }
  return {
    accept: false,
    action: "shed",
    reason:
      `Kolejka pełna (${queueDepth}/${maxQueue}); zadanie o priorytecie ` +
      `${priority} odrzucone (backpressure).`,
  };
}

/**
 * Priorytet zadania OPERATORA 0-100 (wyższy = wcześniej). Wykonanie
 * PCAFE i alerty terminów przed synchronizacjami i briefingiem;
 * pozostałe rodzaje 10-30, nieznany rodzaj 10.
 */
export function priorityForOperatorKind(kind: string): number {
  switch (kind) {
    case "pcafe-execute":
      return 90;
    case "case-alerts":
      return 80;
    case "collections-run":
      return 70;
    case "refresh-findings":
    case "internal-reminders":
      return 60;
    case "banking-sync":
    case "ksef-sync":
      return 50;
    case "generate-briefing":
      return 40;
    case "generate-posting-proposals":
    case "depreciation-monthly":
    case "ecommerce-sync":
    case "ecommerce-stock-sync":
    case "backup-database":
      return 30;
    case "monthly-report":
    case "evaluate-forecasts":
    case "ceo-cycle":
    case "learning-review":
    case "verify-storage":
    case "export-data":
      return 20;
    case "refresh-fx":
    case "purge-deleted":
      return 10;
    default:
      return 10;
  }
}

export interface QueueItem {
  readonly priority: number;
  readonly scheduledFor: string | Date;
  readonly createdAt: string | Date;
}

function timeValue(raw: string | Date): number {
  const ms = raw instanceof Date ? raw.getTime() : Date.parse(raw);
  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
}

/**
 * Kolejność kolejki: priorytet malejąco, potem scheduledFor rosnąco,
 * potem createdAt rosnąco (FIFO w obrębie tego samego terminu).
 */
export function compareQueueItems(a: QueueItem, b: QueueItem): number {
  if (a.priority !== b.priority) return b.priority - a.priority;
  const scheduled = timeValue(a.scheduledFor) - timeValue(b.scheduledFor);
  if (scheduled !== 0) return scheduled;
  return timeValue(a.createdAt) - timeValue(b.createdAt);
}

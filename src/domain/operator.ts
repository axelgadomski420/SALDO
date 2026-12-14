/**
 * SALDO OPERATOR (Etap III): the collective's hands for SAFE internal
 * work only. Every task kind here is reversible and has no financial or
 * legal effect: refreshing findings, generating posting PROPOSALS (a
 * human still approves booking), briefings, monthly reports, forecast
 * evaluation, NBP rate refresh, read-only KSeF purchase sync, internal
 * reminders, a LEARNING review and a CEO cycle (decision packages for a
 * human). Etap IV adds exactly one effectful kind, "pcafe-execute": it
 * executes a PCAFE operation that is already approved (automatically
 * inside an owner mandate or by a human) and carries a valid one-time
 * execution token bound to the checked package. Direct payment,
 * invoice-sending or booking kinds are still rejected by name — the
 * only path to those effects is a PCAFE operation on /autonomy.
 */

export const OPERATOR_TASK_KINDS = [
  "refresh-findings",
  "generate-posting-proposals",
  "generate-briefing",
  "monthly-report",
  "evaluate-forecasts",
  "refresh-fx",
  "ksef-sync",
  "internal-reminders",
  "learning-review",
  "ceo-cycle",
  "backup-database",
  "verify-storage",
  "export-data",
  "purge-deleted",
  "pcafe-execute",
  "depreciation-monthly",
  "ecommerce-sync",
  "ecommerce-stock-sync",
  "collections-run",
  "banking-sync",
  "case-alerts",
] as const;

export type OperatorTaskKind = (typeof OPERATOR_TASK_KINDS)[number];

export const OPERATOR_TASK_LABELS: Record<OperatorTaskKind, string> = {
  "refresh-findings": "Odświeżenie ustaleń agentów analitycznych",
  "generate-posting-proposals": "Generowanie propozycji dekretacji (księgowanie nadal wymaga człowieka)",
  "generate-briefing": "Generowanie Daily Briefingu",
  "monthly-report": "Generowanie raportu miesięcznego",
  "evaluate-forecasts": "Ocena dojrzałych prognoz płynności",
  "refresh-fx": "Odświeżenie kursów NBP (tabela A)",
  "ksef-sync": "Synchronizacja zakupów KSeF (tylko odczyt)",
  "internal-reminders": "Przypomnienia wewnętrzne (bez wysyłki na zewnątrz)",
  "learning-review": "Przegląd LEARNING: karty skuteczności i propozycje strojenia",
  "ceo-cycle": "Cykl CEO: priorytety i pakiety decyzyjne dla człowieka",
  "backup-database":
    "Kopia zapasowa bazy danych do magazynu backupów (manifest + retencja)",
  "verify-storage":
    "Weryfikacja integralności dokumentów w magazynie (próbka checksumów)",
  "export-data":
    "Generowanie pakietu eksportu danych RODO (ZIP z manifestem, link jednorazowy 24 h)",
  "purge-deleted":
    "Purge danych po karencji usunięcia konta/organizacji (legal hold respektowany)",
  "pcafe-execute":
    "Wykonanie zatwierdzonej operacji PCAFE z jednorazowym tokenem (mandat Etapu IV albo akceptacja człowieka)",
  "depreciation-monthly":
    "Miesięczne odpisy amortyzacyjne środków trwałych i propozycje dekretacji (księgowanie nadal wymaga człowieka albo mandatu)",
  "ecommerce-sync":
    "Pobieranie zamówień ze sklepów Allegro/Shopify/WooCommerce (polling; bez poświadczeń zadanie zablokowane jawnie)",
  "ecommerce-stock-sync":
    "Synchronizacja stanów magazynowych do platform sklepowych z kolejki (idempotencja, konflikty jawne)",
  "collections-run":
    "Skan wymagalnych kroków sekwencji windykacyjnych — tworzy wyłącznie operacje PCAFE przypomnień (mandat albo człowiek), sam nie wysyła e-maili",
  "banking-sync":
    "Synchronizacja połączeń bankowych read-only (Salt Edge/Kontomatik) wg harmonogramu i limitów PSD2; wygasła zgoda jest zgłaszana, nigdy obchodzona",
  "case-alerts":
    "Alerty terminów spraw (ALERT ENGINE): in-app zawsze, e-mail SMTP i push PWA gdy skonfigurowane; termin przewidywany nigdy jako ustawowy, zatrzymana automatyzacja respektowana",
};

/** Kinds that must never run without a Stage IV mandate. */
export const MANDATE_ONLY_KINDS: readonly string[] = [
  "payment",
  "execute-payment",
  "send-invoice",
  "ksef-send-invoice",
  "post-journal",
  "book-posting",
  "send-email",
  "email-counterparty",
  "send-reminder-email",
  "sign-contract",
  "take-loan",
];

export type OperatorKindVerdict =
  | { readonly ok: true; readonly kind: OperatorTaskKind }
  | { readonly ok: false; readonly error: string };

export function validateOperatorTaskKind(raw: unknown): OperatorKindVerdict {
  if (typeof raw !== "string" || !raw) {
    return { ok: false, error: "Podaj rodzaj zadania OPERATORA (kind)." };
  }
  if ((OPERATOR_TASK_KINDS as readonly string[]).includes(raw)) {
    return { ok: true, kind: raw as OperatorTaskKind };
  }
  if (MANDATE_ONLY_KINDS.includes(raw)) {
    return {
      ok: false,
      error: `Zadanie „${raw}” nie może być zakolejkowane bezpośrednio: operacje ze skutkiem finansowym lub prawnym wykonuje wyłącznie protokół PCAFE (mandat właściciela albo akceptacja człowieka, kontrola GUARDIAN, jednorazowy token) na ekranie Autonomia. Płatności bankowych SALDO nie wykonuje wcale — przygotowuje pakiet do akceptacji człowieka.`,
    };
  }
  return {
    ok: false,
    error: `Nieznany rodzaj zadania „${raw}”. Dozwolone: ${OPERATOR_TASK_KINDS.join(", ")}.`,
  };
}

export type OperatorTaskStatus =
  | "queued"
  | "running"
  | "done"
  | "failed"
  | "blocked"
  | "cancelled";

export const OPERATOR_MAX_ATTEMPTS = 3;

/** Exponential backoff between retries, capped at one hour. */
export function operatorBackoffSeconds(attempt: number): number {
  const safe = Math.max(1, Math.floor(attempt));
  return Math.min(3600, 60 * 2 ** (safe - 1));
}

export type OperatorCadence = "daily" | "weekly" | "monthly";

export function isOperatorCadence(raw: unknown): raw is OperatorCadence {
  return raw === "daily" || raw === "weekly" || raw === "monthly";
}

/**
 * Next run of a recurring schedule at `hour`:00 Europe/Warsaw strictly
 * after `from`. Daily = next day, weekly = +7 days (same weekday),
 * monthly = same day-of-month next month (clamped to month length).
 * Computed on the Warsaw wall clock so DST does not drift the hour.
 */
export function nextScheduleRun(
  cadence: OperatorCadence,
  hour: number,
  from: Date,
): Date {
  const safeHour = Math.min(23, Math.max(0, Math.floor(hour)));
  const parts = warsawParts(from);
  let { year, month, day } = parts;
  // Candidate today at the schedule hour; if already past, step forward.
  let candidate = warsawWallToUtc(year, month, day, safeHour);
  if (candidate.getTime() <= from.getTime()) {
    ({ year, month, day } = advance(cadence, year, month, day));
    candidate = warsawWallToUtc(year, month, day, safeHour);
  }
  return candidate;
}

function advance(
  cadence: OperatorCadence,
  year: number,
  month: number,
  day: number,
): { year: number; month: number; day: number } {
  if (cadence === "monthly") {
    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear = month === 12 ? year + 1 : year;
    const lastDay = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
    return { year: nextYear, month: nextMonth, day: Math.min(day, lastDay) };
  }
  const step = cadence === "weekly" ? 7 : 1;
  const date = new Date(Date.UTC(year, month - 1, day + step));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function warsawParts(date: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
} {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  });
  const map: Record<string, number> = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== "literal") map[part.type] = Number(part.value);
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour % 24,
  };
}

/** UTC instant of a Europe/Warsaw wall-clock time (iterative offset fix). */
function warsawWallToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
): Date {
  let utc = Date.UTC(year, month - 1, day, hour, 0, 0);
  for (let i = 0; i < 3; i += 1) {
    const parts = warsawParts(new Date(utc));
    const seen = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour);
    const wanted = Date.UTC(year, month - 1, day, hour);
    const diff = wanted - seen;
    if (diff === 0) break;
    utc += diff;
  }
  return new Date(utc);
}

export interface OperatorStep {
  readonly phase: "plan" | "check" | "act" | "verify" | "evidence";
  readonly ok: boolean;
  readonly note: string;
  readonly at: string;
}

/** PCAFE-lite step record; every operator run leaves this trail. */
export function operatorStep(
  phase: OperatorStep["phase"],
  ok: boolean,
  note: string,
  at: Date = new Date(),
): OperatorStep {
  return { phase, ok, note, at: at.toISOString() };
}

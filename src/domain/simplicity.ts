/**
 * PRZEGLĄD UPRASZCZAJĄCY UI (migracja 0060, docs/SIMPLICITY_REVIEW.md).
 *
 * Zasada właściciela: „mało na widoku, dużo w aplikacji; klient nie
 * zastanawia się nad niczym; bez wpisywania i zaznaczania; proste,
 * łatwe i potężne”. Ten moduł trzyma dwie deterministyczne części:
 *
 *  1. Katalog kluczy widoków, których rozwinięcie („Pokaż więcej”)
 *     jest zapamiętywane per użytkownik — zamknięta lista, walidowana
 *     po stronie serwera, żeby klient nie mógł zapisać dowolnego
 *     klucza.
 *  2. Sugestie autofill formularza faktury liczone WYŁĄCZNIE z danych,
 *     które SALDO już ma: termin płatności z karty kontrahenta w CRM
 *     (dane jawne) albo mediana terminów z wcześniejszych faktur tego
 *     nabywcy; waluta jako dominująca waluta z historii. Każda
 *     sugestia niesie źródło i liczbę obserwacji — UI pokazuje je przy
 *     polu, a wartość pozostaje w pełni edytowalna. Brak danych =
 *     brak sugestii (null), nigdy zgadywanie.
 */

export const VIEW_PREFERENCE_KEYS = [
  "invoices.create-form",
  "invoices.corrections-chain",
  "documents.verification-help",
  "command.dashboard",
  "command.work",
  "command.autonomy-details",
  "command.agent-history",
  "command.notifications",
  "crm.counterparty-form",
  "crm.card-details",
  "crm.pipeline",
  "crm.tasks",
  "inventory.settings",
  "inventory.product-form",
  "inventory.warehouse-form",
  "inventory.movement-form",
  "inventory.movements",
  "inventory.order-forms",
  "payroll.employee-form",
  "payroll.contract-form",
  "payroll.absences",
  "payroll.declarations",
] as const;

export type ViewPreferenceKey = (typeof VIEW_PREFERENCE_KEYS)[number];

export function isViewPreferenceKey(value: unknown): value is ViewPreferenceKey {
  return (
    typeof value === "string" &&
    (VIEW_PREFERENCE_KEYS as readonly string[]).includes(value)
  );
}

/** Jeden wiersz historii faktur nabywcy — wejście sugestii autofill. */
export interface InvoiceHistoryRow {
  readonly issueDate: string;
  readonly paymentDueDate: string | null;
  readonly currency: string;
}

export interface InvoiceDefaultsSuggestion {
  /** Termin płatności w dniach od daty wystawienia; null = brak danych. */
  readonly paymentTermDays: number | null;
  /** Skąd termin: karta CRM (jawna) albo historia faktur (mediana). */
  readonly paymentTermSource: "crm" | "history" | null;
  /** Waluta dominująca w historii; null = brak historii. */
  readonly currency: string | null;
  /** Ile faktur z terminem płatności weszło do mediany. */
  readonly termSampleCount: number;
  /** Ile faktur weszło do wyboru waluty. */
  readonly currencySampleCount: number;
}

function daysBetween(fromIso: string, toIso: string): number | null {
  const from = Date.parse(`${fromIso}T00:00:00Z`);
  const to = Date.parse(`${toIso}T00:00:00Z`);
  if (Number.isNaN(from) || Number.isNaN(to)) return null;
  return Math.round((to - from) / 86_400_000);
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function dominantCurrency(rows: readonly InvoiceHistoryRow[]): string | null {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.currency) counts.set(row.currency, (counts.get(row.currency) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [currency, count] of counts) {
    if (count > bestCount) {
      best = currency;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Sugestie autofill dla formularza faktury sprzedażowej.
 *
 * Kolejność źródeł terminu płatności (od najbardziej jawnego):
 *  1. termin z karty kontrahenta w CRM (payment_terms_days) — dane
 *     wpisane świadomie przez użytkownika, wygrywają zawsze;
 *  2. mediana (payment_due_date − issue_date) z wcześniejszych faktur
 *     tego nabywcy — tylko z faktur, które termin mają; ujemne i
 *     skrajne (> 365 dni) odrzucane jako szum.
 * Waluta: dominująca waluta historii nabywcy.
 */
export function suggestInvoiceDefaults(input: {
  readonly crmPaymentTermsDays: number | null;
  readonly history: readonly InvoiceHistoryRow[];
}): InvoiceDefaultsSuggestion {
  const terms: number[] = [];
  for (const row of input.history) {
    if (!row.paymentDueDate) continue;
    const days = daysBetween(row.issueDate, row.paymentDueDate);
    if (days === null || days < 0 || days > 365) continue;
    terms.push(days);
  }
  const historyTerm = median(terms);
  const crmTerm =
    input.crmPaymentTermsDays !== null &&
    Number.isInteger(input.crmPaymentTermsDays) &&
    input.crmPaymentTermsDays >= 0 &&
    input.crmPaymentTermsDays <= 365
      ? input.crmPaymentTermsDays
      : null;
  return {
    paymentTermDays: crmTerm ?? historyTerm,
    paymentTermSource: crmTerm !== null ? "crm" : historyTerm !== null ? "history" : null,
    currency: dominantCurrency(input.history),
    termSampleCount: terms.length,
    currencySampleCount: input.history.length,
  };
}

/** Data płatności = data wystawienia + termin w dniach (ISO, UTC). */
export function dueDateFromTerm(issueDateIso: string, termDays: number): string | null {
  const base = Date.parse(`${issueDateIso}T00:00:00Z`);
  if (Number.isNaN(base) || !Number.isInteger(termDays) || termDays < 0) return null;
  return new Date(base + termDays * 86_400_000).toISOString().slice(0, 10);
}

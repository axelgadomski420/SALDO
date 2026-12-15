/**
 * Spory płatnicze Stripe (chargebacki) — procedura operatora SALDO
 * (PROGRAM PRODUKCYJNY, migracja 0059, docs/PRODUCTION_PROGRAM.md).
 *
 * Spór dotyczy obciążenia karty klienta za subskrypcję SALDO, więc
 * właścicielem procedury jest operator platformy (panel admina), nie
 * klient. Ten moduł jest czysty i deterministyczny: kroki procedury,
 * mapowanie statusów Stripe oraz reguły terminu dowodowego.
 *
 * Termin na złożenie dowodów wyznacza Stripe w imieniu banku
 * wydającego kartę (evidence_details.due_by). W typologii terminów
 * SALDO jest to termin URZĘDOWY (official) — wyznaczony przez podmiot
 * zewnętrzny w konkretnej sprawie. Nie jest to termin ustawowy
 * (statutory), bo nie wynika wprost z ustawy, ani przewidywany
 * (predicted), bo pochodzi z danych Stripe, a nie z estymacji.
 */
import type { DeadlineKind } from "./cases.ts";

export const DISPUTE_DEADLINE_KIND: DeadlineKind = "official";

export type DisputeInternalStatus =
  | "new"
  | "in_preparation"
  | "evidence_submitted"
  | "closed";

export const DISPUTE_INTERNAL_STATUSES: readonly DisputeInternalStatus[] = [
  "new",
  "in_preparation",
  "evidence_submitted",
  "closed",
];

export interface DisputeStepTemplate {
  readonly key: string;
  readonly titlePl: string;
  readonly sortOrder: number;
}

/**
 * Kroki procedury obsługi sporu — kolejność jest częścią procedury:
 * najpierw przyjęcie i zabezpieczenie danych, potem dowody, dopiero
 * na końcu odpowiedź do Stripe przed terminem urzędowym.
 */
export const DISPUTE_STEP_TEMPLATES: readonly DisputeStepTemplate[] = [
  {
    key: "acknowledge",
    titlePl: "Przyjmij spór do obsługi i przypisz właściciela sprawy po stronie operatora",
    sortOrder: 0,
  },
  {
    key: "secure-records",
    titlePl: "Zabezpiecz zapisy: fakturę subskrypcji, zdarzenia rozliczeniowe i dziennik audytu organizacji",
    sortOrder: 1,
  },
  {
    key: "gather-evidence",
    titlePl: "Zbierz dowody: zaakceptowany regulamin i cennik, potwierdzenie świadczenia usługi, korespondencję z klientem",
    sortOrder: 2,
  },
  {
    key: "submit-evidence",
    titlePl: "Złóż dowody w Stripe przed terminem urzędowym (evidence due by) i zapisz potwierdzenie złożenia",
    sortOrder: 3,
  },
  {
    key: "monitor-outcome",
    titlePl: "Monitoruj rozstrzygnięcie banku (won/lost) — decyzja banku jest ostateczna",
    sortOrder: 4,
  },
  {
    key: "close-out",
    titlePl: "Zamknij sprawę: przy rozstrzygnięciu lost zaktualizuj rozliczenie subskrypcji i zapisz wynik w rejestrze",
    sortOrder: 5,
  },
] as const;

/** Statusy Stripe, przy których spór wymaga działania operatora. */
const ACTIONABLE_STRIPE_STATUSES: ReadonlySet<string> = new Set([
  "warning_needs_response",
  "needs_response",
]);

const CLOSED_STRIPE_STATUSES: ReadonlySet<string> = new Set([
  "warning_closed",
  "charge_refunded",
  "won",
  "lost",
]);

export function isDisputeActionable(stripeStatus: string): boolean {
  return ACTIONABLE_STRIPE_STATUSES.has(stripeStatus);
}

export function isDisputeClosedByStripe(stripeStatus: string): boolean {
  return CLOSED_STRIPE_STATUSES.has(stripeStatus);
}

/** Wynik sporu z jego statusu Stripe; null, dopóki bank nie rozstrzygnął. */
export function disputeOutcome(stripeStatus: string): "won" | "lost" | null {
  if (stripeStatus === "won") return "won";
  if (stripeStatus === "lost") return "lost";
  return null;
}

/**
 * Termin dowodowy ze zdarzenia Stripe: evidence_details.due_by to
 * znacznik unix (sekundy). Brak pola = brak terminu (null), nigdy
 * data wymyślona ani wyliczona z daty utworzenia sporu.
 */
export function disputeEvidenceDue(
  dueByUnixSeconds: unknown,
): { dueByIso: string; dueDate: string } | null {
  if (typeof dueByUnixSeconds !== "number" || !Number.isFinite(dueByUnixSeconds)) {
    return null;
  }
  const date = new Date(dueByUnixSeconds * 1000);
  if (Number.isNaN(date.getTime())) return null;
  return {
    dueByIso: date.toISOString(),
    dueDate: date.toISOString().slice(0, 10),
  };
}

/**
 * Czy procedura może przejść do kroku składania dowodów: kroki
 * porządkowe (przyjęcie, zabezpieczenie, zebranie) muszą być
 * odhaczone. Czysta reguła — panel i testy opierają się na niej.
 */
export function canSubmitEvidence(doneStepKeys: readonly string[]): boolean {
  return ["acknowledge", "secure-records", "gather-evidence"].every((key) =>
    doneStepKeys.includes(key),
  );
}

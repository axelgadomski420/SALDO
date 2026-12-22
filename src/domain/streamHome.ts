/**
 * Ekran Spokój (/home) — czyste reguły dopracowania strumienia
 * (przyrost „jak w Purre", 2026-12-22; bramka CORE niedostępna —
 * patrz BRAMKA-CORE-SALDO.md w katalogu przyrostu, zbudowano wyłącznie
 * bezpieczne dopracowanie na istniejących API).
 *
 * Dwie funkcje:
 *  1. „Powrót do miejsca" (wzór z Purre R2): klucze sessionStorage dla
 *     szkicu wiadomości i pozycji przewijania strumienia, osobno dla
 *     każdej organizacji, z walidacją odczytu — zepsuty wpis jest
 *     ignorowany, nigdy nie wywraca ekranu.
 *  2. Pasek świeżości: z raportu /api/health (dla zalogowanego pełny
 *     raport komponentów) wybiera komponenty w stanie degraded/down
 *     i mapuje je na uczciwe, ludzkie komunikaty. Pasek NIGDY nie
 *     powstaje z zgadywania: brak raportu albo status ok = brak paska.
 *     Komunikaty mówią tylko to, co health naprawdę wie (komponent
 *     nie działa na bieżąco / brak udanej kopii) — bez obietnic i bez
 *     liczb, których raport nie niesie.
 */

export type StreamHomePart = "draft" | "scroll";

/** Klucz sessionStorage dla stanu strumienia jednej organizacji. */
export function streamHomeStorageKey(
  organizationId: string,
  part: StreamHomePart,
): string {
  return `saldo:home:${part}:${organizationId}`;
}

/** Walidacja zapisanej pozycji przewijania: dodatnia liczba pikseli. */
export function parseStoredScroll(raw: string | null): number | null {
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.floor(value);
}

export interface HealthComponentLike {
  readonly status?: string;
  readonly detail?: string;
}

export interface HealthReportLike {
  readonly status?: string;
  readonly components?: {
    readonly scheduler?: HealthComponentLike;
    readonly backup?: HealthComponentLike;
  };
}

/**
 * Komunikaty paska świeżości (klucze fraz UI — polski tekst źródłowy).
 * Kolejność stała: scheduler przed backupem (backup jest skutkiem
 * dispatchera, więc przyczyna idzie pierwsza).
 */
export function freshnessNotes(report: HealthReportLike | null): string[] {
  if (!report || report.status === "ok" || !report.components) return [];
  const notes: string[] = [];
  const scheduler = report.components.scheduler;
  if (scheduler && scheduler.status !== "ok") {
    notes.push(
      "Harmonogram zadań nie działa na bieżąco — dane na tym ekranie mogą nie uwzględniać najnowszych przebiegów.",
    );
  }
  const backup = report.components.backup;
  if (backup && backup.status !== "ok") {
    notes.push(
      "Brak aktualnej kopii zapasowej bazy — szczegółowy stan usług znajdziesz na stronie statusu.",
    );
  }
  return notes;
}

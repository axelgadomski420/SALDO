/**
 * Runtime guards closing audit findings F-03, F-05 and F-18
 * (docs/PRODUCTION_GAPS_AUDIT.md):
 *
 * F-03 — AI budget reservation math: a call may start only when
 *   monthSpent + activeReservations + estimate fits the monthly limit.
 *   Reservations are taken BEFORE the provider call and settled with
 *   the actual cost (or released), so parallel calls cannot jointly
 *   overspend the budget the way the old post-hoc check allowed.
 *
 * F-05 — agent contract enforcement: runWithContract executes work
 *   under the contract's timeout and retry policy. A timeout is an
 *   explicit ContractTimeoutError after the configured attempts are
 *   exhausted — never a silent hang.
 *
 * F-18 — operator task reaper decision: a task stuck in `running`
 *   past its lease is requeued while attempts remain, otherwise it
 *   lands in dead-letter (`failed`) with the reason recorded.
 */

import type { AgentContract } from "./brain.ts";

/* ------------------------------ F-03 ------------------------------ */

export interface BudgetReservationCheck {
  readonly ok: boolean;
  readonly reason: string | null;
  /** spent + active reservations + this estimate, micro-USD. */
  readonly projectedMicroUsd: number;
}

export function checkWithReservations(input: {
  monthlyLimitMicroUsd: number | null;
  monthSpentMicroUsd: number;
  activeReservedMicroUsd: number;
  estimateMicroUsd: number;
}): BudgetReservationCheck {
  const projected =
    input.monthSpentMicroUsd +
    input.activeReservedMicroUsd +
    input.estimateMicroUsd;
  if (
    input.monthlyLimitMicroUsd !== null &&
    projected > input.monthlyLimitMicroUsd
  ) {
    return {
      ok: false,
      reason:
        "Budżet AI na ten miesiąc zostałby przekroczony wraz z aktywnymi rezerwacjami kosztów (F-03).",
      projectedMicroUsd: projected,
    };
  }
  return { ok: true, reason: null, projectedMicroUsd: projected };
}

/** Reservation TTL: long enough for the slowest provider call chain. */
export const AI_RESERVATION_TTL_MS = 10 * 60 * 1000;

/* ------------------------------ F-05 ------------------------------ */

export class ContractTimeoutError extends Error {
  readonly agentId: string;
  readonly timeoutMs: number;
  readonly attempts: number;
  constructor(agentId: string, timeoutMs: number, attempts: number) {
    super(
      `Agent ${agentId}: przekroczono limit czasu kontraktu (${timeoutMs} ms) po ${attempts} próbach.`,
    );
    this.name = "ContractTimeoutError";
    this.agentId = agentId;
    this.timeoutMs = timeoutMs;
    this.attempts = attempts;
  }
}

export interface ContractRunOutcome<T> {
  readonly value: T;
  readonly attempts: number;
  readonly durationMs: number;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function withTimeout<T>(
  work: () => Promise<T> | T,
  timeoutMs: number,
  agentId: string,
  attempt: number,
  maxAttempts: number,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new ContractTimeoutError(agentId, timeoutMs, attempt));
    }, timeoutMs);
    Promise.resolve()
      .then(work)
      .then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    void maxAttempts;
  });
}

/**
 * Execute `work` under an agent contract: each attempt is capped at
 * contract.timeoutMs; failures (including timeouts) are retried up to
 * contract.retry.maxAttempts with contract.retry.backoffMs between
 * attempts. The final error propagates — a timeout surfaces as
 * ContractTimeoutError carrying the total attempt count.
 */
export async function runWithContract<T>(
  contract: AgentContract,
  work: (attempt: number) => Promise<T> | T,
  options?: { sleepImpl?: (ms: number) => Promise<void> },
): Promise<ContractRunOutcome<T>> {
  const sleepImpl = options?.sleepImpl ?? sleep;
  const started = Date.now();
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= contract.retry.maxAttempts; attempt += 1) {
    try {
      const value = await withTimeout(
        () => work(attempt),
        contract.timeoutMs,
        contract.agentId,
        attempt,
        contract.retry.maxAttempts,
      );
      return { value, attempts: attempt, durationMs: Date.now() - started };
    } catch (error) {
      lastError = error;
      if (attempt < contract.retry.maxAttempts) {
        await sleepImpl(contract.retry.backoffMs);
      }
    }
  }
  if (lastError instanceof ContractTimeoutError) {
    throw new ContractTimeoutError(
      contract.agentId,
      contract.timeoutMs,
      contract.retry.maxAttempts,
    );
  }
  throw lastError;
}

/* ------------------------------ F-18 ------------------------------ */

/** Lease for a claimed operator task; past it the task is reapable. */
export const OPERATOR_TASK_LEASE_MS = 15 * 60 * 1000;

export type ReapDecision =
  | { readonly action: "leave" }
  | { readonly action: "requeue"; readonly reason: string }
  | { readonly action: "dead-letter"; readonly reason: string };

export function decideReap(input: {
  status: string;
  claimedAt: string | null;
  attempts: number;
  maxAttempts: number;
  now: Date;
  leaseMs?: number;
}): ReapDecision {
  if (input.status !== "running" || !input.claimedAt) {
    return { action: "leave" };
  }
  const leaseMs = input.leaseMs ?? OPERATOR_TASK_LEASE_MS;
  const age = input.now.getTime() - new Date(input.claimedAt).getTime();
  if (age < leaseMs) return { action: "leave" };
  const reason = `Zadanie w stanie running od ${new Date(input.claimedAt).toISOString()} — przekroczony lease ${Math.round(leaseMs / 60000)} min (reaper F-18).`;
  return input.attempts < input.maxAttempts
    ? { action: "requeue", reason }
    : { action: "dead-letter", reason };
}

/* --------------------------- SEC-06 (AV) --------------------------- */

/** Parse a ClamAV clamd INSTREAM response line. */
export function parseClamAvResponse(
  line: string,
): { status: "clean" | "infected" | "error"; detail: string } {
  const trimmed = line.trim();
  if (trimmed.endsWith(": OK")) return { status: "clean", detail: trimmed };
  const found = trimmed.match(/: (.+) FOUND$/);
  if (found) return { status: "infected", detail: found[1] };
  return { status: "error", detail: trimmed || "empty response" };
}

export type AvPolicy = "block" | "accept_flagged";

/**
 * What happens to an upload for a given scanner state. Infected is
 * always quarantined; an unscanned file is stored only when the
 * operator explicitly accepted that policy, and even then it is
 * flagged `accepted_unscanned` — never presented as scanned-clean.
 */
export function avUploadDecision(input: {
  scanStatus: "not_configured" | "clean" | "infected" | "error";
  unscannedPolicy: AvPolicy;
}): { store: boolean; documentAvStatus: string; reason: string | null } {
  switch (input.scanStatus) {
    case "clean":
      return { store: true, documentAvStatus: "clean", reason: null };
    case "infected":
      return {
        store: false,
        documentAvStatus: "infected",
        reason: "Skaner antywirusowy wykrył zagrożenie w pliku — plik odrzucony i poddany kwarantannie.",
      };
    case "not_configured":
    case "error":
      return input.unscannedPolicy === "accept_flagged"
        ? {
            store: true,
            documentAvStatus: "accepted_unscanned",
            reason: null,
          }
        : {
            store: false,
            documentAvStatus: input.scanStatus,
            reason:
              "Skaner antywirusowy niedostępny, a polityka operatora blokuje nieskanowane pliki (AV_UNSCANNED_POLICY=block).",
          };
  }
}

/**
 * Przekazanie własności organizacji (PROGRAM PRODUKCYJNY, migracja
 * 0059, docs/PRODUCTION_PROGRAM.md).
 *
 * Procedura wymaga akceptacji OBU stron i jest świadomie odrębna od
 * zaproszeń członkowskich: zaproszenie nigdy nie nadaje roli owner,
 * a zmiana ról przy transferze jest atomowa — dotychczasowy
 * właściciel przechodzi na rolę admin, nowy właściciel otrzymuje
 * rolę owner, więc organizacja ma zawsze dokładnie jednego
 * właściciela. Reguły poniżej są czyste; warstwa serwerowa dokłada
 * bazę, token i audyt.
 */
import { isValidEmail, type Role } from "./organizations.ts";

export type OwnershipTransferStatus =
  | "pending"
  | "accepted"
  | "rejected"
  | "cancelled"
  | "expired";

export const OWNERSHIP_TRANSFER_TTL_DAYS = 7;

export interface OwnershipTransferCandidate {
  readonly status: OwnershipTransferStatus;
  readonly toEmail: string;
  readonly expiresAt: string; // ISO timestamp
}

export type TransferDecision =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

/** Inicjować transfer może wyłącznie aktualny właściciel organizacji. */
export function canInitiateOwnershipTransfer(role: Role): boolean {
  return role === "owner";
}

/**
 * Walidacja adresu osoby przejmującej: poprawny e-mail i inny niż
 * adres inicjatora (transfer do samego siebie nie ma sensu i mógłby
 * służyć obejściu ochrony ostatniego właściciela).
 */
export function validateTransferTarget(input: {
  initiatorEmail: string;
  targetEmail: string;
}): TransferDecision {
  const target = input.targetEmail.trim().toLowerCase();
  if (!isValidEmail(target)) {
    return { ok: false, reason: "Podaj poprawny adres e-mail osoby przejmującej." };
  }
  if (target === input.initiatorEmail.trim().toLowerCase()) {
    return {
      ok: false,
      reason: "Nie możesz przekazać własności samemu sobie.",
    };
  }
  return { ok: true };
}

/**
 * Czy wskazana osoba może rozstrzygnąć oczekujący transfer: tylko
 * adresat (zgodność adresu e-mail konta z adresem transferu), tylko
 * w stanie pending i tylko przed upływem terminu. Rozstrzygnięcie po
 * terminie zwraca jawny powód wygaśnięcia, a nie cichą odmowę.
 */
export function evaluateTransferDecision(input: {
  transfer: OwnershipTransferCandidate;
  actorEmail: string;
  now: Date;
}): TransferDecision {
  const { transfer } = input;
  if (transfer.status === "expired") {
    return { ok: false, reason: "Ten transfer własności wygasł." };
  }
  if (transfer.status !== "pending") {
    return { ok: false, reason: "Ten transfer własności został już rozstrzygnięty." };
  }
  if (Date.parse(transfer.expiresAt) <= input.now.getTime()) {
    return { ok: false, reason: "Ten transfer własności wygasł." };
  }
  if (transfer.toEmail.trim().toLowerCase() !== input.actorEmail.trim().toLowerCase()) {
    return {
      ok: false,
      reason: "Ten transfer własności jest adresowany do innego konta.",
    };
  }
  return { ok: true };
}

/** Stan po czasie: pending po terminie jest traktowane jak expired. */
export function effectiveTransferStatus(
  transfer: OwnershipTransferCandidate,
  now: Date,
): OwnershipTransferStatus {
  if (
    transfer.status === "pending" &&
    Date.parse(transfer.expiresAt) <= now.getTime()
  ) {
    return "expired";
  }
  return transfer.status;
}

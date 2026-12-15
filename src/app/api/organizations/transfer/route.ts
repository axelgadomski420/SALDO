import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { currentUser } from "@/server/currentUser";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import {
  OwnershipTransferError,
  decideOwnershipTransfer,
  listTransfersAddressedToMe,
} from "@/server/organizations/transfer";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Rozstrzygnięcie transferu własności przez adresata (PROGRAM
 * PRODUKCYJNY, migracja 0059).
 * GET  — transfery adresowane do zalogowanego użytkownika.
 * POST — { token, decision: accept|reject }: konto adresata musi
 *        mieć adres e-mail zgodny z adresem transferu (serwis).
 */
export const GET = withApiErrors(async function GET() {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const user = await currentUser(pool);
  if (!user) return await jsonError(401, "Nie jesteś zalogowany.");
  const transfers = await listTransfersAddressedToMe(pool, user.id);
  return NextResponse.json(await localizePayload({ transfers }));
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const user = await currentUser(pool);
  if (!user) return await jsonError(401, "Nie jesteś zalogowany.");
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane żądania.");
  try {
    const result = await decideOwnershipTransfer(pool, user.id, body);
    return NextResponse.json(await localizePayload(result));
  } catch (error) {
    if (error instanceof OwnershipTransferError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});

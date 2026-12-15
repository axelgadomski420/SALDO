import { NextResponse } from "next/server";
import {
  OwnershipTransferError,
  cancelOwnershipTransfer,
  createOwnershipTransfer,
  listOwnershipTransfers,
} from "@/server/organizations/transfer";
import { jsonError, localizePayload, readJsonBody } from "@/server/http";
import { memberContext } from "../memberContext";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Transfer własności organizacji (PROGRAM PRODUKCYJNY, migracja 0059).
 * GET  — transfery tej organizacji (widoczne dla członków; inicjować
 *        i anulować może wyłącznie właściciel — egzekwuje serwis).
 * POST — { email } inicjuje transfer (zwraca token JEDEN raz, do
 *        przekazania adresatowi bezpiecznym kanałem), albo
 *        { action: "cancel", transferId } anuluje oczekujący.
 */
export const GET = withApiErrors(async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const ctx = await memberContext(context.params);
  if (!ctx.ok) return ctx.response;
  try {
    const transfers = await listOwnershipTransfers(
      ctx.pool,
      ctx.organizationId,
      ctx.actor.userId,
    );
    return NextResponse.json(await localizePayload({ transfers }));
  } catch (error) {
    if (error instanceof OwnershipTransferError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});

export const POST = withApiErrors(async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const ctx = await memberContext(context.params);
  if (!ctx.ok) return ctx.response;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane żądania.");
  try {
    if (body.action === "cancel") {
      const transfer = await cancelOwnershipTransfer(
        ctx.pool,
        ctx.organizationId,
        ctx.actor.userId,
        typeof body.transferId === "string" ? body.transferId : "",
      );
      return NextResponse.json(await localizePayload({ transfer }));
    }
    const result = await createOwnershipTransfer(
      ctx.pool,
      ctx.organizationId,
      ctx.actor.userId,
      body,
    );
    return NextResponse.json(await localizePayload(result), { status: 201 });
  } catch (error) {
    if (error instanceof OwnershipTransferError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});

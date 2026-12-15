import { createHash, randomBytes } from "node:crypto";

import type { Pool } from "pg";

import {
  OWNERSHIP_TRANSFER_TTL_DAYS,
  canInitiateOwnershipTransfer,
  effectiveTransferStatus,
  evaluateTransferDecision,
  validateTransferTarget,
  type OwnershipTransferStatus,
} from "@/domain/ownershipTransfer";
import { appendAudit } from "@/server/audit";
import { actorInOrganization } from "@/server/auth/members";

/**
 * Przekazanie własności organizacji (PROGRAM PRODUKCYJNY, migracja
 * 0059). Akceptacja obu stron: właściciel inicjuje transfer do
 * wskazanego adresu e-mail, adresat akceptuje albo odrzuca własnym,
 * zalogowanym kontem (adres konta musi zgadzać się z adresem
 * transferu). Token akceptacji jest jednorazowy; w bazie trzymamy
 * wyłącznie jego skrót SHA-256.
 *
 * Akceptacja jest atomowa: adresat dostaje rolę owner (dopisanie
 * członkostwa, gdy go nie miał), dotychczasowy właściciel przechodzi
 * na rolę admin — organizacja ma zawsze dokładnie jednego ownera.
 * Każda operacja jest audytowana po obu stronach.
 */

export class OwnershipTransferError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

interface TransferRow {
  id: string;
  organization_id: string;
  from_user_id: string;
  to_user_id: string | null;
  to_email: string;
  status: OwnershipTransferStatus;
  expires_at: Date | string;
  decided_at: Date | string | null;
  created_at: Date | string;
}

const iso = (v: Date | string | null): string | null =>
  v === null ? null : v instanceof Date ? v.toISOString() : String(v);

function transferDto(row: TransferRow) {
  const status = effectiveTransferStatus(
    {
      status: row.status,
      toEmail: row.to_email,
      expiresAt: iso(row.expires_at) ?? "",
    },
    new Date(),
  );
  return {
    id: row.id,
    organizationId: row.organization_id,
    fromUserId: row.from_user_id,
    toEmail: row.to_email,
    status,
    expiresAt: iso(row.expires_at),
    decidedAt: iso(row.decided_at),
    createdAt: iso(row.created_at),
  };
}

export async function createOwnershipTransfer(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: { email?: unknown },
) {
  if (!UUID.test(organizationId)) {
    throw new OwnershipTransferError(400, "Nieprawidłowa organizacja.");
  }
  const actor = await actorInOrganization(pool, actorUserId, organizationId);
  if (!actor) throw new OwnershipTransferError(404, "Organizacja nie istnieje.");
  if (!canInitiateOwnershipTransfer(actor.role)) {
    throw new OwnershipTransferError(
      403,
      "Własność organizacji może przekazać wyłącznie jej właściciel.",
    );
  }
  const targetEmail = typeof input.email === "string" ? input.email.trim() : "";
  const validation = validateTransferTarget({
    initiatorEmail: actor.email,
    targetEmail,
  });
  if (!validation.ok) {
    throw new OwnershipTransferError(400, validation.reason);
  }
  const normalizedEmail = targetEmail.toLowerCase();
  const { rows: pending } = await pool.query(
    `select id from organization_ownership_transfers
      where organization_id = $1 and status = 'pending'
        and expires_at > now()`,
    [organizationId],
  );
  if (pending.length > 0) {
    throw new OwnershipTransferError(
      409,
      "Dla tej organizacji oczekuje już transfer własności — anuluj go albo poczekaj na rozstrzygnięcie.",
    );
  }
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(
    Date.now() + OWNERSHIP_TRANSFER_TTL_DAYS * 86_400_000,
  );
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into organization_ownership_transfers
         (organization_id, from_user_id, to_email, token_hash, expires_at)
       values ($1, $2, $3, $4, $5)
       returning *`,
      [organizationId, actorUserId, normalizedEmail, hashToken(token), expiresAt.toISOString()],
    );
    await appendAudit(client, {
      organizationId,
      actor: actorUserId,
      action: "organization.ownership_transfer_created",
      subject: rows[0].id as string,
      occurredAt: new Date().toISOString(),
      details: { toEmail: normalizedEmail },
    });
    await client.query("commit");
    return { transfer: transferDto(rows[0] as TransferRow), token };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function listOwnershipTransfers(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
) {
  const actor = await actorInOrganization(pool, actorUserId, organizationId);
  if (!actor) throw new OwnershipTransferError(404, "Organizacja nie istnieje.");
  const { rows } = await pool.query(
    `select * from organization_ownership_transfers
      where organization_id = $1
      order by created_at desc limit 20`,
    [organizationId],
  );
  return (rows as TransferRow[]).map(transferDto);
}

/** Transfery adresowane do zalogowanego użytkownika (po adresie konta). */
export async function listTransfersAddressedToMe(pool: Pool, actorUserId: string) {
  const { rows: userRows } = await pool.query(
    "select email from users where id = $1",
    [actorUserId],
  );
  const email = (userRows[0] as { email: string } | undefined)?.email;
  if (!email) return [];
  const { rows } = await pool.query(
    `select t.*, o.legal_name as organization_name
       from organization_ownership_transfers t
       join organizations o on o.id = t.organization_id
      where lower(t.to_email) = lower($1)
      order by t.created_at desc limit 20`,
    [email],
  );
  return (rows as (TransferRow & { organization_name: string })[]).map((row) => ({
    ...transferDto(row),
    organizationName: row.organization_name,
  }));
}

export async function cancelOwnershipTransfer(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  transferId: string,
) {
  const actor = await actorInOrganization(pool, actorUserId, organizationId);
  if (!actor) throw new OwnershipTransferError(404, "Organizacja nie istnieje.");
  if (!canInitiateOwnershipTransfer(actor.role)) {
    throw new OwnershipTransferError(
      403,
      "Transfer własności może anulować wyłącznie właściciel organizacji.",
    );
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update organization_ownership_transfers
          set status = 'cancelled', decided_at = now(), updated_at = now()
        where id = $1 and organization_id = $2 and status = 'pending'
        returning *`,
      [transferId, organizationId],
    );
    if (!rows[0]) {
      throw new OwnershipTransferError(404, "Oczekujący transfer nie istnieje.");
    }
    await appendAudit(client, {
      organizationId,
      actor: actorUserId,
      action: "organization.ownership_transfer_cancelled",
      subject: transferId,
      occurredAt: new Date().toISOString(),
      details: {},
    });
    await client.query("commit");
    return transferDto(rows[0] as TransferRow);
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Rozstrzygnięcie transferu przez adresata (accept | reject).
 * Token wskazuje transfer; konto adresata musi mieć ten sam adres
 * e-mail. Akceptacja zamienia role atomowo w jednej transakcji.
 */
export async function decideOwnershipTransfer(
  pool: Pool,
  actorUserId: string,
  input: { token?: unknown; transferId?: unknown; decision?: unknown },
) {
  const decision =
    input.decision === "accept"
      ? "accept"
      : input.decision === "reject"
        ? "reject"
        : null;
  if (!decision) throw new OwnershipTransferError(400, "Decyzja: accept albo reject.");
  const { rows: userRows } = await pool.query(
    "select email from users where id = $1",
    [actorUserId],
  );
  const actorEmail = (userRows[0] as { email: string } | undefined)?.email;
  if (!actorEmail) throw new OwnershipTransferError(401, "Brak zalogowanego użytkownika.");
  // Dwie drogi wskazania transferu: token z linku przekazanego
  // adresatowi albo identyfikator z listy transferów adresowanych
  // do zalogowanego użytkownika. W obu przypadkach serwis wymaga
  // zgodności adresu konta z adresem transferu — samo posiadanie
  // identyfikatora niczego nie rozstrzyga.
  const token = typeof input.token === "string" ? input.token : "";
  const transferId = typeof input.transferId === "string" ? input.transferId : "";
  let transfer: TransferRow | undefined;
  if (token) {
    const { rows } = await pool.query(
      `select * from organization_ownership_transfers where token_hash = $1`,
      [hashToken(token)],
    );
    transfer = rows[0] as TransferRow | undefined;
  } else if (transferId && UUID.test(transferId)) {
    const { rows } = await pool.query(
      `select * from organization_ownership_transfers where id = $1`,
      [transferId],
    );
    transfer = rows[0] as TransferRow | undefined;
  } else {
    throw new OwnershipTransferError(400, "Brak tokenu albo identyfikatora transferu.");
  }
  if (!transfer) throw new OwnershipTransferError(404, "Transfer własności nie istnieje.");
  const evaluation = evaluateTransferDecision({
    transfer: {
      status: transfer.status,
      toEmail: transfer.to_email,
      expiresAt: iso(transfer.expires_at) ?? "",
    },
    actorEmail,
    now: new Date(),
  });
  if (!evaluation.ok) {
    throw new OwnershipTransferError(403, evaluation.reason);
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    // Blokada wiersza transferu: równoległe rozstrzygnięcie jest
    // rozstrzygane dokładnie raz.
    const { rows: locked } = await client.query(
      `select * from organization_ownership_transfers
        where id = $1 for update`,
      [transfer.id],
    );
    const current = locked[0] as TransferRow;
    if (current.status !== "pending") {
      throw new OwnershipTransferError(409, "Ten transfer własności został już rozstrzygnięty.");
    }
    if (decision === "reject") {
      await client.query(
        `update organization_ownership_transfers
            set status = 'rejected', to_user_id = $2, decided_at = now(),
                updated_at = now()
          where id = $1`,
        [transfer.id, actorUserId],
      );
      await appendAudit(client, {
        organizationId: transfer.organization_id,
        actor: actorUserId,
        action: "organization.ownership_transfer_rejected",
        subject: transfer.id,
        occurredAt: new Date().toISOString(),
        details: {},
      });
      await client.query("commit");
      return { status: "rejected" as const, organizationId: transfer.organization_id };
    }
    // Akceptacja: adresat staje się właścicielem, dotychczasowy
    // właściciel przechodzi na admina — dokładnie jeden owner.
    await client.query(
      `insert into memberships (organization_id, user_id, role)
       values ($1, $2, 'owner')
       on conflict (organization_id, user_id)
       do update set role = 'owner'`,
      [transfer.organization_id, actorUserId],
    );
    await client.query(
      `update memberships set role = 'admin'
        where organization_id = $1 and user_id = $2 and role = 'owner'`,
      [transfer.organization_id, transfer.from_user_id],
    );
    await client.query(
      `update organization_ownership_transfers
          set status = 'accepted', to_user_id = $2, decided_at = now(),
              updated_at = now()
        where id = $1`,
      [transfer.id, actorUserId],
    );
    await appendAudit(client, {
      organizationId: transfer.organization_id,
      actor: actorUserId,
      action: "organization.ownership_transfer_accepted",
      subject: transfer.id,
      occurredAt: new Date().toISOString(),
      details: { fromUserId: transfer.from_user_id },
    });
    await appendAudit(client, {
      organizationId: transfer.organization_id,
      actor: transfer.from_user_id,
      action: "organization.ownership_transferred_out",
      subject: transfer.id,
      occurredAt: new Date().toISOString(),
      details: { toUserId: actorUserId },
    });
    await client.query("commit");
    return { status: "accepted" as const, organizationId: transfer.organization_id };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import {
  appendAuditEvent,
  type AuditEvent,
  type AuditEventInput,
} from "@/domain/audit";

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/**
 * Append an audit event inside the caller's transaction. An advisory lock
 * per organization serializes chain extension, so concurrent writers cannot
 * fork the hash chain or collide on sequence.
 */
export async function appendAudit(
  client: PoolClient,
  input: AuditEventInput,
): Promise<AuditEvent> {
  await client.query("select pg_advisory_xact_lock(hashtext($1))", [
    `audit:${input.organizationId}`,
  ]);
  const { rows } = await client.query(
    `select sequence, hash from audit_events
      where organization_id = $1
      order by sequence desc
      limit 1`,
    [input.organizationId],
  );
  const previous = rows[0] as { sequence: string; hash: string } | undefined;
  const chain = previous
    ? [
        {
          ...input,
          sequence: Number(previous.sequence),
          previousHash: "",
          hash: previous.hash,
        } satisfies AuditEvent,
      ]
    : [];
  const event = appendAuditEvent(chain, input, sha256);
  await client.query(
    `insert into audit_events
       (organization_id, sequence, actor, action, subject, details,
        previous_hash, hash, occurred_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      event.organizationId,
      event.sequence,
      event.actor,
      event.action,
      event.subject,
      JSON.stringify(event.details ?? {}),
      event.previousHash,
      event.hash,
      event.occurredAt,
    ],
  );
  return event;
}

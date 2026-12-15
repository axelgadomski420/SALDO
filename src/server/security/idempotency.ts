import { createHash } from "node:crypto";
import type { Pool } from "pg";

/**
 * Claim-first idempotency for critical session mutations (audit
 * IDEM-01). The claim row is inserted BEFORE execution, so two
 * concurrent requests with the same key cannot both execute: the
 * second sees in_progress (409, retry), a later repeat replays the
 * stored response, and the same key with a different payload is a
 * 409 conflict. A claim older than the stale window may be reclaimed
 * (the original process presumably died mid-execution).
 */

export class IdempotencyConflictError extends Error {
  readonly status = 409;
  readonly code = "error.idempotencyConflict";
  constructor(message: string) {
    super(message);
    this.name = "IdempotencyConflictError";
  }
}

export function stableRequestHash(value: unknown): string {
  const canonical = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(canonical);
    if (typeof input === "object" && input !== null) {
      return Object.fromEntries(
        Object.entries(input as Record<string, unknown>)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, entry]) => [key, canonical(entry)]),
      );
    }
    return input;
  };
  return createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
}

const STALE_CLAIM_MS = 10 * 60_000;

export interface IdempotentMutationResult<T> {
  status: number;
  body: T;
  replayed: boolean;
}

export async function withIdempotentMutation<T>(
  pool: Pool,
  input: {
    organizationId: string;
    userId: string;
    scope: string;
    idempotencyKey: string | null;
    requestHash: string;
    execute: () => Promise<{ status: number; body: T }>;
  },
): Promise<IdempotentMutationResult<T>> {
  if (!input.idempotencyKey) {
    const result = await input.execute();
    return { ...result, replayed: false };
  }
  const claim = await pool.query(
    `insert into mutation_idempotency
       (organization_id, user_id, scope, idempotency_key, request_hash)
     values ($1, $2, $3, $4, $5)
     on conflict (organization_id, user_id, scope, idempotency_key)
       do nothing
     returning id`,
    [
      input.organizationId,
      input.userId,
      input.scope,
      input.idempotencyKey,
      input.requestHash,
    ],
  );
  if (claim.rows.length === 0) {
    const { rows } = await pool.query(
      `select id, request_hash, status, response_status, response_body,
              claimed_at
         from mutation_idempotency
        where organization_id = $1 and user_id = $2 and scope = $3
          and idempotency_key = $4`,
      [
        input.organizationId,
        input.userId,
        input.scope,
        input.idempotencyKey,
      ],
    );
    const existing = rows[0] as Record<string, unknown> | undefined;
    if (!existing) {
      throw new IdempotencyConflictError(
        "Żądanie o tym kluczu idempotencji jest w trakcie przetwarzania. Spróbuj ponownie za chwilę.",
      );
    }
    if (existing.request_hash !== input.requestHash) {
      throw new IdempotencyConflictError(
        "Idempotency-Key został już użyty z inną treścią żądania.",
      );
    }
    if (existing.status === "completed") {
      return {
        status: Number(existing.response_status),
        body: existing.response_body as T,
        replayed: true,
      };
    }
    const claimedAt = new Date(existing.claimed_at as string).getTime();
    if (Date.now() - claimedAt < STALE_CLAIM_MS) {
      throw new IdempotencyConflictError(
        "Żądanie o tym kluczu idempotencji jest w trakcie przetwarzania. Spróbuj ponownie za chwilę.",
      );
    }
    // Stale claim: reclaim atomically; losing the race means another
    // retry already took it.
    // Próg przejęcia liczony po stronie aplikacji (chwila UTC) —
    // przenośne między PostgreSQL a D1 (port D1, docs/D1_PORT.md);
    // wcześniej: now() - ($2::int * interval '1 millisecond').
    const staleBefore = new Date(Date.now() - STALE_CLAIM_MS).toISOString();
    const reclaimed = await pool.query(
      `update mutation_idempotency
          set claimed_at = now()
        where id = $1 and status = 'in_progress'
          and claimed_at < $2
        returning id`,
      [existing.id, staleBefore],
    );
    if (reclaimed.rows.length === 0) {
      throw new IdempotencyConflictError(
        "Żądanie o tym kluczu idempotencji jest w trakcie przetwarzania. Spróbuj ponownie za chwilę.",
      );
    }
  }
  try {
    const result = await input.execute();
    await pool.query(
      `update mutation_idempotency
          set status = 'completed', response_status = $5,
              response_body = $6::jsonb, completed_at = now()
        where organization_id = $1 and user_id = $2 and scope = $3
          and idempotency_key = $4`,
      [
        input.organizationId,
        input.userId,
        input.scope,
        input.idempotencyKey,
        result.status,
        JSON.stringify(result.body),
      ],
    );
    return { ...result, replayed: false };
  } catch (error) {
    // Execution failed before producing a result: release the claim
    // so a retry with the same key can proceed. Critical executors
    // here are transactional, so a failure means nothing persisted.
    await pool
      .query(
        `delete from mutation_idempotency
          where organization_id = $1 and user_id = $2 and scope = $3
            and idempotency_key = $4 and status = 'in_progress'`,
        [
          input.organizationId,
          input.userId,
          input.scope,
          input.idempotencyKey,
        ],
      )
      .catch(() => undefined);
    throw error;
  }
}

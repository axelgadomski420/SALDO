import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import {
  WEBHOOK_MAX_ATTEMPTS,
  apiKeyHashMatches,
  generateApiKey,
  generateWebhookSecret,
  hasScope,
  parseApiKey,
  signWebhook,
  validateIpAllowlist,
  validateScopes,
  validateWebhookEvents,
  validateWebhookUrl,
  webhookNextAttempt,
  type ApiScope,
  type WebhookEvent,
} from "@/domain/publicApi";
import { appendAudit } from "@/server/audit";
import { verifySecondFactor } from "@/server/auth/account";
import { requestMetadata } from "@/server/auth/audit";
import { clientIp } from "@/server/security/headers";
import { PostgresRateLimitStore } from "@/server/security/rateLimit";
import { safeFetchHttps } from "@/server/security/safeFetch";
import { decryptSecret, encryptSecret, secretBoxKey } from "@/server/secretBox";

export class PublicApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string = "error.publicApi",
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

function webhookSecretKey(): Buffer {
  return secretBoxKey(
    "AUTH_SECRET_KEY",
    process.env.AUTH_SECRET_KEY,
    "Szyfrowanie sekretów webhooków nie jest skonfigurowane (brak AUTH_SECRET_KEY).",
  );
}

export interface ApiKeyRecord {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  ipAllowlist: string[];
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

function keyView(row: Record<string, unknown>): ApiKeyRecord {
  return {
    id: row.id as string,
    name: row.name as string,
    prefix: row.prefix as string,
    scopes: row.scopes as string[],
    ipAllowlist: (row.ip_allowlist as string[]) ?? [],
    expiresAt: row.expires_at ? new Date(row.expires_at as string).toISOString() : null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at as string).toISOString() : null,
    lastUsedAt: row.last_used_at ? new Date(row.last_used_at as string).toISOString() : null,
    createdAt: new Date(row.created_at as string).toISOString(),
  };
}

export async function listApiKeys(pool: Pool, organizationId: string): Promise<ApiKeyRecord[]> {
  const { rows } = await pool.query(
    `select * from api_keys where organization_id = $1 order by created_at desc`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map(keyView);
}

/**
 * Create an API key. Caller (route) already enforced owner/admin role;
 * here MFA is mandatory — a session alone must not mint credentials.
 */
export async function createApiKey(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; body: Record<string, unknown>; request: Request },
): Promise<{ key: ApiKeyRecord; secret: string }> {
  const name = typeof input.body.name === "string" ? input.body.name.trim() : "";
  if (name.length < 2 || name.length > 120) {
    throw new PublicApiError(400, "Podaj nazwę klucza API (2–120 znaków).");
  }
  const scopes = validateScopes(input.body.scopes);
  if (!scopes.ok) throw new PublicApiError(400, scopes.error);
  const allowlist = validateIpAllowlist(input.body.ipAllowlist);
  if (!allowlist.ok) throw new PublicApiError(400, allowlist.error);
  let expiresAt: Date | null = null;
  if (input.body.expiresAt !== undefined && input.body.expiresAt !== null && input.body.expiresAt !== "") {
    expiresAt = new Date(String(input.body.expiresAt));
    if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
      throw new PublicApiError(400, "Data wygaśnięcia klucza musi być w przyszłości.");
    }
  }
  const code = typeof input.body.code === "string" ? input.body.code : "";
  const factor = code
    ? await verifySecondFactor(pool, input.actorUserId, code, requestMetadata(input.request))
    : null;
  if (!factor) {
    throw new PublicApiError(
      401,
      "Utworzenie klucza API wymaga aktywnego MFA i poprawnego kodu jednorazowego.",
      "error.mfaRequired",
    );
  }
  const generated = generateApiKey();
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into api_keys
         (organization_id, name, prefix, secret_hash, scopes, ip_allowlist,
          expires_at, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
      [
        input.organizationId, name, generated.prefix, generated.secretHash,
        scopes.scopes, allowlist.ips,
        expiresAt ? expiresAt.toISOString() : null, input.actorUserId,
      ],
    );
    const row = rows[0] as Record<string, unknown>;
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "api_key.created",
      subject: row.id as string,
      occurredAt: new Date().toISOString(),
      details: { name, prefix: generated.prefix, scopes: scopes.scopes.join(",") },
    });
    await client.query("commit");
    return { key: keyView(row), secret: generated.key };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function revokeApiKey(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; keyId: string },
): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update api_keys set revoked_at = now()
        where id = $1 and organization_id = $2 and revoked_at is null
        returning id, prefix`,
      [input.keyId, input.organizationId],
    );
    if (rows.length === 0) {
      await client.query("rollback");
      return false;
    }
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "api_key.revoked",
      subject: input.keyId,
      occurredAt: new Date().toISOString(),
      details: { prefix: (rows[0] as { prefix: string }).prefix },
    });
    await client.query("commit");
    return true;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export interface ApiKeyAuth {
  keyId: string;
  organizationId: string;
  scopes: string[];
  prefix: string;
  createdBy: string | null;
}

export const API_KEY_RATE_LIMIT = { limit: 600, windowMs: 60_000 } as const;

/**
 * Authenticate a v1 request: Bearer key, scope, expiry/revocation, IP
 * allowlist and per-key rate limit. Write uses are audited by callers.
 */
export async function authenticateApiKey(
  pool: Pool,
  request: Request,
  requiredScope: ApiScope,
): Promise<ApiKeyAuth> {
  const header = request.headers.get("authorization") ?? "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7) : "";
  const parsed = parseApiKey(bearer);
  if (!parsed) {
    throw new PublicApiError(401, "Brak lub nieprawidłowy klucz API (Authorization: Bearer saldo_live_…).", "error.apiKeyInvalid");
  }
  const { rows } = await pool.query(
    `select * from api_keys where prefix = $1`,
    [parsed.prefix],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row || !apiKeyHashMatches(parsed.key, row.secret_hash as string)) {
    throw new PublicApiError(401, "Klucz API jest nieprawidłowy.", "error.apiKeyInvalid");
  }
  if (row.revoked_at) {
    throw new PublicApiError(401, "Klucz API został odwołany.", "error.apiKeyRevoked");
  }
  if (row.expires_at && new Date(row.expires_at as string).getTime() <= Date.now()) {
    throw new PublicApiError(401, "Klucz API wygasł.", "error.apiKeyExpired");
  }
  const allowlist = (row.ip_allowlist as string[]) ?? [];
  if (allowlist.length > 0) {
    const ip = clientIp(
      request.headers.get("x-forwarded-for"),
      request.headers.get("x-real-ip"),
      process.env.TRUST_PROXY === "true",
    );
    if (!allowlist.includes(ip)) {
      throw new PublicApiError(403, "Adres IP nie jest na liście dozwolonych dla tego klucza API.", "error.apiKeyIpForbidden");
    }
  }
  const scopes = row.scopes as string[];
  if (!hasScope(scopes, requiredScope)) {
    throw new PublicApiError(403, `Klucz API nie ma zakresu ${requiredScope}.`, "error.apiKeyScope");
  }
  // SEC-05: per-key limit in PostgreSQL, shared across instances.
  const verdict = await new PostgresRateLimitStore(pool).hit(
    `api-key:${row.id as string}`,
    API_KEY_RATE_LIMIT.limit,
    API_KEY_RATE_LIMIT.windowMs,
  );
  if (!verdict.allowed) {
    throw new PublicApiError(429, "Przekroczono limit zapytań klucza API.", "error.rateLimited", {
      retryAfterSeconds: verdict.retryAfterSeconds,
    });
  }
  await pool
    .query(`update api_keys set last_used_at = now() where id = $1`, [row.id])
    .catch(() => undefined);
  return {
    keyId: row.id as string,
    organizationId: row.organization_id as string,
    scopes,
    prefix: row.prefix as string,
    createdBy: (row.created_by as string | null) ?? null,
  };
}

/** Audit a write performed through the public API. */
export async function auditApiWrite(
  pool: Pool,
  auth: ApiKeyAuth,
  action: string,
  subject: string,
  details: Record<string, string> = {},
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await appendAudit(client, {
      organizationId: auth.organizationId,
      actor: `api-key:${auth.prefix}`,
      action,
      subject,
      occurredAt: new Date().toISOString(),
      details,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export interface IdempotentResult {
  status: number;
  body: Record<string, unknown>;
  replayed: boolean;
}

/**
 * Idempotency-Key handling for v1 writes (audit IDEM-01, claim-first):
 * the claim row is inserted BEFORE execution, so concurrent repeats
 * cannot both execute. Same key + same hash replays the stored
 * response; same key + different payload is a 409; a repeat while
 * the first request is still running is a 409 to retry.
 */
export async function withIdempotency(
  pool: Pool,
  input: {
    auth: ApiKeyAuth;
    idempotencyKey: string | null;
    method: string;
    path: string;
    requestHash: string;
    execute: () => Promise<{ status: number; body: Record<string, unknown> }>;
  },
): Promise<IdempotentResult> {
  if (!input.idempotencyKey) {
    const result = await input.execute();
    return { ...result, replayed: false };
  }
  const claim = await pool.query(
    `insert into api_idempotency
       (organization_id, api_key_id, idempotency_key, method, path,
        request_hash, status)
     values ($1,$2,$3,$4,$5,$6,'in_progress')
     on conflict (organization_id, api_key_id, idempotency_key, method, path)
       do nothing
     returning id`,
    [
      input.auth.organizationId, input.auth.keyId, input.idempotencyKey,
      input.method, input.path, input.requestHash,
    ],
  );
  if (claim.rows.length === 0) {
    const { rows } = await pool.query(
      `select id, request_hash, status, response_status, response_body,
              claimed_at
         from api_idempotency
        where organization_id = $1 and api_key_id = $2
          and idempotency_key = $3 and method = $4 and path = $5`,
      [input.auth.organizationId, input.auth.keyId, input.idempotencyKey, input.method, input.path],
    );
    const existing = rows[0] as Record<string, unknown> | undefined;
    if (existing && existing.request_hash !== input.requestHash) {
      throw new PublicApiError(
        409,
        "Idempotency-Key został już użyty z inną treścią żądania.",
        "error.idempotencyConflict",
      );
    }
    if (existing?.status === "completed") {
      return {
        status: Number(existing.response_status),
        body: existing.response_body as Record<string, unknown>,
        replayed: true,
      };
    }
    const claimedAt = existing
      ? new Date(existing.claimed_at as string).getTime()
      : 0;
    if (!existing || Date.now() - claimedAt < 10 * 60_000) {
      throw new PublicApiError(
        409,
        "Żądanie o tym kluczu idempotencji jest w trakcie przetwarzania. Spróbuj ponownie za chwilę.",
        "error.idempotencyInProgress",
      );
    }
    const reclaimed = await pool.query(
      `update api_idempotency set claimed_at = now()
        where id = $1 and status = 'in_progress'
          and claimed_at < now() - interval '10 minutes'
        returning id`,
      [existing.id],
    );
    if (reclaimed.rows.length === 0) {
      throw new PublicApiError(
        409,
        "Żądanie o tym kluczu idempotencji jest w trakcie przetwarzania. Spróbuj ponownie za chwilę.",
        "error.idempotencyInProgress",
      );
    }
  }
  try {
    const result = await input.execute();
    await pool.query(
      `update api_idempotency
          set status = 'completed', response_status = $6,
              response_body = $7::jsonb
        where organization_id = $1 and api_key_id = $2
          and idempotency_key = $3 and method = $4 and path = $5`,
      [
        input.auth.organizationId, input.auth.keyId, input.idempotencyKey,
        input.method, input.path, result.status,
        JSON.stringify(result.body),
      ],
    );
    return { ...result, replayed: false };
  } catch (error) {
    await pool
      .query(
        `delete from api_idempotency
          where organization_id = $1 and api_key_id = $2
            and idempotency_key = $3 and method = $4 and path = $5
            and status = 'in_progress'`,
        [input.auth.organizationId, input.auth.keyId, input.idempotencyKey, input.method, input.path],
      )
      .catch(() => undefined);
    throw error;
  }
}

/* ---------------- Webhooks ---------------- */

export interface WebhookEndpointRecord {
  id: string;
  url: string;
  events: string[];
  enabled: boolean;
  createdAt: string;
}

function endpointView(row: Record<string, unknown>): WebhookEndpointRecord {
  return {
    id: row.id as string,
    url: row.url as string,
    events: row.events as string[],
    enabled: row.enabled as boolean,
    createdAt: new Date(row.created_at as string).toISOString(),
  };
}

export async function listWebhookEndpoints(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select * from webhook_endpoints where organization_id = $1 order by created_at desc`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map(endpointView);
}

export async function createWebhookEndpoint(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; body: Record<string, unknown> },
): Promise<{ endpoint: WebhookEndpointRecord; secret: string }> {
  const rawUrl = typeof input.body.url === "string" ? input.body.url : "";
  const loopbackTest =
    process.env.SALDO_WEBHOOK_ALLOW_LOOPBACK_TEST === "true" &&
    /^http:\/\/127\.0\.0\.1(:\d+)?\//.test(rawUrl);
  const url = loopbackTest
    ? { ok: true as const, url: rawUrl }
    : validateWebhookUrl(input.body.url);
  if (!url.ok) throw new PublicApiError(400, url.error, "error.webhookUrl");
  const events = validateWebhookEvents(input.body.events);
  if (!events.ok) throw new PublicApiError(400, events.error);
  const secret = generateWebhookSecret();
  const encrypted = encryptSecret(secret, webhookSecretKey());
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into webhook_endpoints
         (organization_id, url, secret_encrypted, events, created_by)
       values ($1,$2,$3,$4,$5) returning *`,
      [input.organizationId, url.url, encrypted, events.events, input.actorUserId],
    );
    const row = rows[0] as Record<string, unknown>;
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "webhook.created",
      subject: row.id as string,
      occurredAt: new Date().toISOString(),
      details: { url: url.url, events: events.events.join(",") },
    });
    await client.query("commit");
    return { endpoint: endpointView(row), secret };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function deleteWebhookEndpoint(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; endpointId: string },
): Promise<boolean> {
  const { rows } = await pool.query(
    `delete from webhook_endpoints where id = $1 and organization_id = $2 returning id`,
    [input.endpointId, input.organizationId],
  );
  if (rows.length === 0) return false;
  await auditApiWrite(
    pool,
    { keyId: "", organizationId: input.organizationId, scopes: [], prefix: "settings", createdBy: input.actorUserId },
    "webhook.deleted",
    input.endpointId,
    { actor: input.actorUserId },
  ).catch(() => undefined);
  return true;
}

export async function listWebhookDeliveries(pool: Pool, organizationId: string, limit = 50) {
  const { rows } = await pool.query(
    `select d.id, d.endpoint_id, d.event_id, d.event_type, d.status,
            d.attempts, d.next_attempt_at, d.last_status_code, d.last_error,
            d.created_at, d.delivered_at, e.url
       from webhook_deliveries d
       join webhook_endpoints e on e.id = d.endpoint_id
      where d.organization_id = $1
      order by d.created_at desc limit $2`,
    [organizationId, limit],
  );
  return rows as Record<string, unknown>[];
}

/**
 * Queue an event for every enabled endpoint subscribed to it and try
 * the first delivery immediately. Failures are recorded and retried by
 * the scheduler job with backoff; after the last attempt the delivery
 * is dead-lettered. Emission never throws into the business flow.
 */
export async function emitWebhookEvent(
  pool: Pool,
  input: {
    organizationId: string;
    type: WebhookEvent;
    data: Record<string, unknown>;
  },
): Promise<{ queued: number }> {
  try {
    const { rows } = await pool.query(
      `select id from webhook_endpoints
        where organization_id = $1 and enabled = true and $2 = any(events)`,
      [input.organizationId, input.type],
    );
    const eventId = randomUUID();
    const payload = {
      id: eventId,
      type: input.type,
      createdAt: new Date().toISOString(),
      organizationId: input.organizationId,
      data: input.data,
    };
    let queued = 0;
    for (const row of rows as { id: string }[]) {
      const inserted = await pool.query(
        `insert into webhook_deliveries
           (organization_id, endpoint_id, event_id, event_type, payload)
         values ($1,$2,$3,$4,$5)
         on conflict (endpoint_id, event_id) do nothing
         returning id`,
        [input.organizationId, row.id, eventId, input.type, JSON.stringify(payload)],
      );
      if (inserted.rows.length === 1) {
        queued += 1;
        await deliverWebhook(pool, (inserted.rows[0] as { id: string }).id).catch(
          () => undefined,
        );
      }
    }
    return { queued };
  } catch {
    return { queued: 0 };
  }
}

export async function deliverWebhook(pool: Pool, deliveryId: string): Promise<string> {
  const { rows } = await pool.query(
    `select d.*, e.url, e.secret_encrypted, e.enabled
       from webhook_deliveries d
       join webhook_endpoints e on e.id = d.endpoint_id
      where d.id = $1`,
    [deliveryId],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return "missing";
  if (row.status === "delivered" || row.status === "dead") return row.status as string;
  const attempts = Number(row.attempts) + 1;
  const body = JSON.stringify(row.payload);
  let statusCode: number | null = null;
  let error: string | null = null;
  try {
    const url = new URL(row.url as string);
    const verdict = validateWebhookUrl(
      process.env.SALDO_WEBHOOK_ALLOW_LOOPBACK_TEST === "true" &&
        url.hostname === "127.0.0.1"
        ? "https://example.com/"
        : row.url,
    );
    if (!verdict.ok) throw new Error(verdict.error);
    const secret = decryptSecret(
      row.secret_encrypted as string,
      webhookSecretKey(),
      "Nie udało się odszyfrować sekretu webhooka. Sprawdź AUTH_SECRET_KEY.",
    );
    const timestamp = Math.floor(Date.now() / 1000);
    const response = await safeFetchHttps(url, {
      method: "POST",
      timeoutMs: 10_000,
      maxResponseBytes: 64 * 1024,
      allowLoopbackTest:
        process.env.SALDO_WEBHOOK_ALLOW_LOOPBACK_TEST === "true",
      headers: {
        "content-type": "application/json",
        "saldo-event-id": row.event_id as string,
        "saldo-event-type": row.event_type as string,
        "saldo-signature": signWebhook(secret, timestamp, body),
      },
      body,
    });
    statusCode = response.status;
    if (statusCode < 200 || statusCode >= 300) {
      error = `HTTP ${statusCode}`;
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : "Delivery failed.";
  }
  if (error === null) {
    await pool.query(
      `update webhook_deliveries
          set status = 'delivered', attempts = $2, last_status_code = $3,
              last_error = null, delivered_at = now()
        where id = $1`,
      [deliveryId, attempts, statusCode],
    );
    return "delivered";
  }
  const next = attempts >= WEBHOOK_MAX_ATTEMPTS ? null : webhookNextAttempt(attempts, new Date());
  await pool.query(
    `update webhook_deliveries
        set status = $2, attempts = $3, last_status_code = $4,
            last_error = $5, next_attempt_at = coalesce($6, next_attempt_at)
      where id = $1`,
    [
      deliveryId,
      next ? "failed" : "dead",
      attempts,
      statusCode,
      error.slice(0, 500),
      next ? next.toISOString() : null,
    ],
  );
  return next ? "failed" : "dead";
}

/** Scheduler sweep: deliver due retries (bounded batch). */
export async function processDueWebhookDeliveries(
  pool: Pool,
  limit = 50,
): Promise<{ processed: number; delivered: number; dead: number }> {
  const { rows } = await pool.query(
    `select id from webhook_deliveries
      where status in ('pending', 'failed') and next_attempt_at <= now()
      order by next_attempt_at asc limit $1`,
    [limit],
  );
  let delivered = 0;
  let dead = 0;
  for (const row of rows as { id: string }[]) {
    const result = await deliverWebhook(pool, row.id).catch(() => "failed");
    if (result === "delivered") delivered += 1;
    if (result === "dead") dead += 1;
  }
  return { processed: rows.length, delivered, dead };
}

export async function pingWebhookEndpoint(
  pool: Pool,
  input: { organizationId: string; endpointId: string },
): Promise<boolean> {
  const { rows } = await pool.query(
    `select id from webhook_endpoints where id = $1 and organization_id = $2`,
    [input.endpointId, input.organizationId],
  );
  if (rows.length === 0) return false;
  const eventId = randomUUID();
  const payload = {
    id: eventId,
    type: "ping",
    createdAt: new Date().toISOString(),
    organizationId: input.organizationId,
    data: { message: "SALDO webhook test ping" },
  };
  const inserted = await pool.query(
    `insert into webhook_deliveries
       (organization_id, endpoint_id, event_id, event_type, payload)
     values ($1,$2,$3,'ping',$4) returning id`,
    [input.organizationId, input.endpointId, eventId, JSON.stringify(payload)],
  );
  await deliverWebhook(pool, (inserted.rows[0] as { id: string }).id).catch(
    () => undefined,
  );
  return true;
}

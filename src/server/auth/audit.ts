import type { Pool, PoolClient } from "pg";
import { clientIp } from "../security/headers.ts";

type Queryable = Pool | PoolClient;

export interface RequestMetadata {
  readonly ipAddress: string | null;
  readonly userAgent: string | null;
}

/**
 * IP/UA for session listing and auth audit. Forwarded headers are honoured
 * only behind a trusted proxy (TRUST_PROXY=true), same rule as rate
 * limiting; otherwise the IP is honestly unknown instead of spoofable.
 */
export function requestMetadata(request: Request): RequestMetadata {
  const trustProxy = process.env.TRUST_PROXY === "true";
  const ip = clientIp(
    request.headers.get("x-forwarded-for"),
    request.headers.get("x-real-ip"),
    trustProxy,
  );
  const userAgent = request.headers.get("user-agent")?.slice(0, 300) ?? null;
  return {
    ipAddress: ip === "direct" ? null : ip.slice(0, 100),
    userAgent,
  };
}

/**
 * Append an account-security audit event. Details must never contain
 * tokens, codes, passwords or links — identifiers and outcomes only.
 */
export async function appendAuthAudit(
  db: Queryable,
  input: {
    userId?: string | null;
    organizationId?: string | null;
    actorUserId?: string | null;
    action: string;
    subject: string;
    details?: Record<string, unknown>;
    metadata?: RequestMetadata;
  },
): Promise<void> {
  await db.query(
    `insert into auth_audit_events
       (user_id, organization_id, actor_user_id, action, subject, details,
        ip_address, user_agent)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      input.userId ?? null,
      input.organizationId ?? null,
      input.actorUserId ?? input.userId ?? null,
      input.action,
      input.subject,
      JSON.stringify(input.details ?? {}),
      input.metadata?.ipAddress ?? null,
      input.metadata?.userAgent ?? null,
    ],
  );
}

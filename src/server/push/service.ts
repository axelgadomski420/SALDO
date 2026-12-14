import {
  base64UrlDecode,
  encryptPushPayload,
  validatePushSubscription,
  vapidAuthorization,
} from "./webpush.ts";

/**
 * Web Push delivery on top of ./webpush.ts.
 *
 * Configuration comes only from the operator's environment
 * (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT, see
 * scripts/generate-vapid.mjs). Without it every send is an honest no-op
 * returning { configured: false } — keys are never generated or guessed
 * at runtime, and no network call is made.
 *
 * Subscriptions live in push_subscriptions (migration 0023):
 * id, user_id, endpoint (unique), p256dh, auth, user_agent,
 * created_at, last_seen_at. Endpoints the push service reports as gone
 * (404/410) are deleted so dead subscriptions do not accumulate.
 */

/** Minimal pool shape so tests can pass a fake; pg Pool satisfies it. */
export interface PushPool {
  query(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[] }>;
}

export type PushConfig =
  | {
      configured: true;
      publicKey: string;
      privateKey: string;
      subject: string;
    }
  | { configured: false; reason: string };

export function pushConfig(
  env: Record<string, string | undefined> = process.env,
): PushConfig {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  const subject = env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject) {
    return {
      configured: false,
      reason:
        "Brak konfiguracji Web Push: ustaw VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY i VAPID_SUBJECT (scripts/generate-vapid.mjs).",
    };
  }

  let publicBytes: Buffer;
  let privateBytes: Buffer;
  try {
    publicBytes = base64UrlDecode(publicKey);
    privateBytes = base64UrlDecode(privateKey);
  } catch {
    return {
      configured: false,
      reason: "Klucze VAPID nie są poprawnym base64url.",
    };
  }
  if (publicBytes.length !== 65 || publicBytes[0] !== 0x04) {
    return {
      configured: false,
      reason:
        "VAPID_PUBLIC_KEY musi być 65-bajtowym punktem P-256 w base64url.",
    };
  }
  if (privateBytes.length !== 32) {
    return {
      configured: false,
      reason: "VAPID_PRIVATE_KEY musi mieć 32 bajty w base64url.",
    };
  }
  const subjectOk =
    (subject.startsWith("mailto:") && subject.includes("@")) ||
    subject.startsWith("https://");
  if (!subjectOk) {
    return {
      configured: false,
      reason: "VAPID_SUBJECT musi być adresem mailto: albo URL https:.",
    };
  }

  return { configured: true, publicKey, privateKey, subject };
}

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  /** Critical notifications use Urgency: high instead of normal. */
  critical?: boolean;
  /** Explicit Urgency header; takes precedence over `critical`. */
  urgency?: "normal" | "high";
}

export interface PushSendResult {
  configured: boolean;
  sent: number;
  failed: number;
  removed: number;
}

export interface PushDeps {
  fetchFn?: typeof fetch;
  env?: Record<string, string | undefined>;
  now?: number;
}

const NOT_CONFIGURED: PushSendResult = {
  configured: false,
  sent: 0,
  failed: 0,
  removed: 0,
};

/** Push services cap the encrypted body at ~4 KB; keep JSON near 3 KB. */
const MAX_PAYLOAD_BYTES = 3072;

function serializePayload(payload: PushPayload): string {
  const build = (body: string) =>
    JSON.stringify({
      title: payload.title,
      body,
      ...(payload.url ? { url: payload.url } : {}),
      ...(payload.tag ? { tag: payload.tag } : {}),
    });
  let body = payload.body;
  let json = build(body);
  while (Buffer.byteLength(json, "utf8") > MAX_PAYLOAD_BYTES && body.length > 0) {
    // Trim proportionally, then re-check; keeps multibyte text intact.
    const excess = Buffer.byteLength(json, "utf8") - MAX_PAYLOAD_BYTES;
    body = body.slice(0, Math.max(0, body.length - excess - 1));
    json = build(body);
  }
  return json;
}

interface SubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export async function sendPushToUser(
  pool: PushPool,
  userId: string,
  payload: PushPayload,
  deps: PushDeps = {},
): Promise<PushSendResult> {
  const config = pushConfig(deps.env ?? process.env);
  if (!config.configured) return { ...NOT_CONFIGURED };

  const { rows } = await pool.query(
    `select id, endpoint, p256dh, auth
       from push_subscriptions
      where user_id = $1`,
    [userId],
  );
  const subscriptions = rows as unknown as SubscriptionRow[];
  const fetchFn = deps.fetchFn ?? fetch;
  const plaintext = serializePayload(payload);

  const result: PushSendResult = {
    configured: true,
    sent: 0,
    failed: 0,
    removed: 0,
  };

  for (const subscription of subscriptions) {
    try {
      const valid = validatePushSubscription(subscription, {
        allowLoopback:
          (deps.env ?? process.env).SALDO_PUSH_ALLOW_LOOPBACK === "true",
      });
      const { body } = encryptPushPayload({
        payload: plaintext,
        p256dh: valid.p256dh,
        auth: valid.auth,
      });
      const response = await fetchFn(valid.endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        headers: {
          Authorization: vapidAuthorization({
            endpoint: valid.endpoint,
            subject: config.subject,
            publicKey: config.publicKey,
            privateKey: config.privateKey,
            now: deps.now,
          }),
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          "Content-Length": String(body.length),
          TTL: "86400",
          Urgency: payload.urgency ?? (payload.critical ? "high" : "normal"),
        },
        body: new Uint8Array(body),
      });
      if (response.status === 404 || response.status === 410) {
        // Subscription is gone for good — remove it and move on.
        await pool.query(`delete from push_subscriptions where id = $1`, [
          subscription.id,
        ]);
        result.removed += 1;
      } else if (response.status >= 200 && response.status < 300) {
        result.sent += 1;
      } else {
        result.failed += 1;
      }
    } catch {
      // Invalid stored subscription or a network error: count it, never
      // let one dead endpoint break delivery to the rest.
      result.failed += 1;
    }
  }
  return result;
}

async function sendToUsers(
  pool: PushPool,
  userIds: string[],
  payload: PushPayload,
  deps: PushDeps,
): Promise<PushSendResult> {
  const total: PushSendResult = {
    configured: true,
    sent: 0,
    failed: 0,
    removed: 0,
  };
  for (const userId of userIds) {
    const result = await sendPushToUser(pool, userId, payload, deps);
    total.sent += result.sent;
    total.failed += result.failed;
    total.removed += result.removed;
  }
  return total;
}

export async function sendPushToOrganization(
  pool: PushPool,
  organizationId: string,
  payload: PushPayload,
  roles: string[] = ["owner", "admin"],
  deps: PushDeps = {},
): Promise<PushSendResult> {
  const config = pushConfig(deps.env ?? process.env);
  if (!config.configured) return { ...NOT_CONFIGURED };

  const { rows } = await pool.query(
    `select user_id
       from memberships
      where organization_id = $1 and role::text = any($2)`,
    [organizationId, roles],
  );
  const userIds = rows.map((row) => String(row.user_id));
  return sendToUsers(pool, userIds, payload, deps);
}

export async function sendPushToPlatformAdmins(
  pool: PushPool,
  payload: PushPayload,
  deps: PushDeps = {},
): Promise<PushSendResult> {
  const env = deps.env ?? process.env;
  const config = pushConfig(env);
  if (!config.configured) return { ...NOT_CONFIGURED };

  const emails = (env.PLATFORM_ADMIN_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter((email) => email.length > 0);
  if (emails.length === 0) {
    return { configured: true, sent: 0, failed: 0, removed: 0 };
  }

  const { rows } = await pool.query(
    `select id from users where lower(email::text) = any($1)`,
    [emails],
  );
  const userIds = rows.map((row) => String(row.id));
  return sendToUsers(pool, userIds, payload, deps);
}

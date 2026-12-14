import { NextResponse } from "next/server";
import { currentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { pushConfig } from "@/server/push/service";
import { validatePushSubscription } from "@/server/push/webpush";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Web Push subscriptions for the signed-in user, per device.
 * GET reports honest configuration state (no VAPID keys = not
 * configured, never a fake success) and this user's subscription
 * count. POST stores a browser subscription created only after the
 * user's explicit Notification consent; DELETE removes it.
 * The endpoint is a capability URL: it is never echoed back in full.
 */
export const GET = withApiErrors(async function GET() {
  const config = pushConfig();
  const pool = getPool();
  let subscriptions = 0;
  if (pool) {
    const user = await currentUser(pool).catch(() => null);
    if (user) {
      const { rows } = await pool.query(
        "select count(*)::int as count from push_subscriptions where user_id = $1",
        [user.id],
      );
      subscriptions = (rows[0] as { count: number }).count;
    }
  }
  return NextResponse.json(
    await localizePayload({
      configured: config.configured,
      publicKey: config.configured ? config.publicKey : null,
      subscriptions,
    }),
  );
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const user = await currentUser(pool).catch(() => null);
  if (!user) {
    return await jsonError(401, "Zaloguj się, aby zarządzać powiadomieniami.", {
      code: "auth.required",
    });
  }
  const config = pushConfig();
  if (!config.configured) {
    return await jsonError(503, "Powiadomienia push nie są skonfigurowane.", {
      code: "push.notConfigured",
    });
  }
  const body = await readJsonBody(request);
  let subscription;
  try {
    subscription = validatePushSubscription(body, {
      allowLoopback: process.env.SALDO_PUSH_ALLOW_LOOPBACK === "true",
    });
  } catch {
    return await jsonError(400, "Nieprawidłowa subskrypcja powiadomień.", {
      code: "push.invalidSubscription",
    });
  }
  // Ownership: an endpoint already registered to another user is never
  // reassigned (audit SEC-01) — the conflict update only fires for the
  // same owner, and a foreign endpoint yields 409 below.
  const { rows: savedRows } = await pool.query(
    `insert into push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
     values ($1, $2, $3, $4, $5)
     on conflict (endpoint) do update
       set p256dh = excluded.p256dh,
           auth = excluded.auth,
           user_agent = excluded.user_agent,
           last_seen_at = now()
       where push_subscriptions.user_id = excluded.user_id
     returning id`,
    [
      user.id,
      subscription.endpoint,
      subscription.p256dh,
      subscription.auth,
      request.headers.get("user-agent")?.slice(0, 300) ?? null,
    ],
  );
  if (savedRows.length === 0) {
    return await jsonError(409, "Ten endpoint powiadomień należy do innego użytkownika.", {
      code: "push.endpointOwnedByAnotherUser",
    });
  }
  return NextResponse.json(
    await localizePayload({ saved: true, message: "Subskrypcja powiadomień zapisana." }),
    { status: 201 },
  );
});

export const DELETE = withApiErrors(async function DELETE(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const user = await currentUser(pool).catch(() => null);
  if (!user) {
    return await jsonError(401, "Zaloguj się, aby zarządzać powiadomieniami.", {
      code: "auth.required",
    });
  }
  const body = await readJsonBody(request);
  const endpoint =
    typeof body?.endpoint === "string" ? body.endpoint : null;
  if (!endpoint) {
    return await jsonError(400, "Nieprawidłowa subskrypcja powiadomień.", {
      code: "push.invalidSubscription",
    });
  }
  const { rowCount } = await pool.query(
    "delete from push_subscriptions where user_id = $1 and endpoint = $2",
    [user.id, endpoint],
  );
  return NextResponse.json(
    await localizePayload({
      removed: (rowCount ?? 0) > 0,
      message: "Subskrypcja powiadomień usunięta.",
    }),
  );
});

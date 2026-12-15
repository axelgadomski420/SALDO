import { NextResponse } from "next/server";
import {
  MAX_OFFLINE_QUEUE,
  offlineSyncOutcome,
  validateOfflineMutation,
  type OfflineMutation,
} from "@/domain/pwa";
import { currentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Sync the browser offline queue. Only safe items exist (note /
 * document-draft title / task) — never financial writes; the domain
 * validator rejects financial kinds with an explicit message. Each item is
 * idempotent by (user, clientMutationId): a replay is a duplicate, a
 * replay with different content is an explicit conflict the client
 * keeps flagged; the server copy is never silently overwritten.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const user = await currentUser(pool).catch(() => null);
  if (!user) {
    return await jsonError(401, "Zaloguj się, aby zarządzać powiadomieniami.", {
      code: "auth.required",
    });
  }
  const body = await readJsonBody(request);
  const rawItems = Array.isArray(body?.items) ? body.items : null;
  if (!rawItems || rawItems.length > MAX_OFFLINE_QUEUE) {
    return await jsonError(400, "Pozycja kolejki offline jest nieprawidłowa.", {
      code: "offline.invalidItem",
    });
  }
  const items: OfflineMutation[] = [];
  for (const raw of rawItems) {
    try {
      items.push(validateOfflineMutation(raw));
    } catch {
      return await jsonError(
        400,
        "Pozycja kolejki offline jest nieprawidłowa.",
        { code: "offline.invalidItem" },
      );
    }
  }

  const results: { id: string; outcome: string }[] = [];
  for (const item of items) {
    const { rows } = await pool.query(
      `select kind, body from offline_queue_items
        where user_id = $1 and client_mutation_id = $2`,
      [user.id, item.id],
    );
    const existing = rows[0] as
      | { kind: OfflineMutation["kind"]; body: string }
      | undefined;
    const outcome = offlineSyncOutcome(
      existing ? { kind: existing.kind, text: existing.body } : null,
      item,
    );
    if (outcome === "created") {
      await pool.query(
        `insert into offline_queue_items
           (user_id, client_mutation_id, kind, body, client_created_at)
         values ($1, $2, $3, $4, $5)
         on conflict (user_id, client_mutation_id) do nothing`,
        [user.id, item.id, item.kind, item.text, item.createdAt],
      );
    }
    results.push({ id: item.id, outcome });
  }
  return NextResponse.json(
    await localizePayload({
      results,
      message: "Kolejka offline zsynchronizowana.",
    }),
  );
});

/** The user's synced offline items, newest first (for /settings/app). */
export const GET = withApiErrors(async function GET() {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const user = await currentUser(pool).catch(() => null);
  if (!user) {
    return await jsonError(401, "Zaloguj się, aby zarządzać powiadomieniami.", {
      code: "auth.required",
    });
  }
  const { rows } = await pool.query(
    `select client_mutation_id as id, kind, body as text,
            client_created_at as "createdAt", synced_at as "syncedAt"
       from offline_queue_items
      where user_id = $1
      order by synced_at desc
      limit 50`,
    [user.id],
  );
  return NextResponse.json(await localizePayload({ items: rows }));
});

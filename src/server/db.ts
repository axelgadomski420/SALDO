import { Pool } from "pg";
import { D1Pool } from "./db/d1pool";
import type { D1DatabaseLike } from "./db/d1binding";

/**
 * Dostęp do bazy — dwa backendy, jeden kontrakt `pg` Pool (docs/D1_PORT.md):
 *
 *  - PostgreSQL (Node/self-hosted): DATABASE_URL albo binding Hyperdrive;
 *  - Cloudflare D1 (produkcja Workers): SALDO_DB_BACKEND=d1 i binding D1
 *    o nazwie DB w kontekście Cloudflare — adapter D1Pool mówi tym samym
 *    interfejsem co pg (query/connect/begin/commit), więc serwisy nie
 *    rozróżniają backendu.
 *
 * Bez żadnego backendu API odpowiada uczciwym 503 — nigdy nie udaje, że
 * konto albo organizacja powstały.
 */
let pool: Pool | undefined;
let d1Pool: D1Pool | undefined;
let testD1Database: D1DatabaseLike | null = null;

/**
 * Wstrzyknięcie wiązania D1 spoza Workera (testy adaptera i usług na D1,
 * runner migracji). Na produkcji Workers wiązanie pochodzi z kontekstu
 * Cloudflare i ta funkcja nie jest używana.
 */
export function __setD1DatabaseForTests(db: D1DatabaseLike | null): void {
  testD1Database = db;
  d1Pool = undefined;
}

/** Czy skonfigurowany jest backend D1 (env albo wstrzyknięte wiązanie). */
export function d1BackendSelected(): boolean {
  return (
    testD1Database != null ||
    process.env.SALDO_DB_BACKEND === "d1" ||
    d1BindingFromContext() != null
  );
}

function d1BindingFromContext(): D1DatabaseLike | null {
  try {
    const ctx = (
      globalThis as unknown as Record<symbol, unknown>
    )[Symbol.for("__cloudflare-context__")] as
      | { env?: { DB?: D1DatabaseLike } }
      | undefined;
    return ctx?.env?.DB ?? null;
  } catch {
    return null;
  }
}

function getD1Pool(): D1Pool | null {
  const binding = testD1Database ?? d1BindingFromContext();
  if (!binding) return null;
  d1Pool ??= new D1Pool(binding);
  return d1Pool;
}

/**
 * Cloudflare Workers (OpenNext): the Hyperdrive binding is not a plain
 * env var — it rides on the Cloudflare context that the OpenNext worker
 * entrypoint stores under `Symbol.for("__cloudflare-context__")`.
 * Read it import-free so the Node build and the test harness (where the
 * symbol is simply absent) are completely unaffected. On Node,
 * DATABASE_URL stays the only source, exactly as before.
 */
function hyperdriveConnectionString(): string | undefined {
  try {
    const ctx = (
      globalThis as unknown as Record<symbol, unknown>
    )[Symbol.for("__cloudflare-context__")] as
      | { env?: { HYPERDRIVE?: { connectionString?: string } } }
      | undefined;
    return ctx?.env?.HYPERDRIVE?.connectionString;
  } catch {
    return undefined;
  }
}

export function getPool(): Pool | null {
  if (d1BackendSelected()) {
    const d1 = getD1Pool();
    if (d1) return d1 as unknown as Pool;
    // SALDO_DB_BACKEND=d1 bez wiązania: uczciwy brak bazy (503), nigdy
    // cichy fallback na nieistniejący PostgreSQL.
    if (process.env.SALDO_DB_BACKEND === "d1") return null;
  }
  const connectionString =
    process.env.DATABASE_URL ?? hyperdriveConnectionString();
  if (!connectionString) return null;
  pool ??= new Pool({ connectionString, max: 10 });
  return pool;
}

/**
 * RLS preparation step (docs/SECURITY.md plan): run `fn` in a
 * transaction that carries the tenant context as the
 * `app.organization_id` GUC (`SET LOCAL`, so it dies with the
 * transaction and can never leak across pooled connections). RLS
 * policies are NOT enabled yet — the application still connects as
 * the table owner, so this context is currently informational and
 * prepares call sites for the planned switch to a non-owner role
 * with `using (organization_id = current_setting('app.organization_id'))`
 * policies. New tenant-scoped transactional code should use this
 * helper so the later policy rollout needs no call-site changes.
 */
export async function withOrganizationContext<T>(
  pool: Pool,
  organizationId: string,
  fn: (client: import("pg").PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.organization_id', $1, true)", [
      organizationId,
    ]);
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "23505"
  );
}

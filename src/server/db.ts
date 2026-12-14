import { Pool } from "pg";

/**
 * PostgreSQL access. Without DATABASE_URL the API answers an honest 503 —
 * it never pretends an account or organization was created.
 */
let pool: Pool | undefined;

export function getPool(): Pool | null {
  const connectionString = process.env.DATABASE_URL;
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

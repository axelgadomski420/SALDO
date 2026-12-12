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

export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "23505"
  );
}

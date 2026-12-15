/**
 * Minimalny interfejs wiązania Cloudflare D1, którego używa adapter
 * (docs/D1_PORT.md) — dokładnie ten kształt, który wystawia Workers
 * (prepare/bind/all/run/batch), dzięki czemu ten sam kod adaptera działa
 * na prawdziwym D1 i na lokalnym odpowiedniku opartym o node:sqlite
 * (testy, runner migracji, rozwój bez konta Cloudflare).
 */

export interface D1Meta {
  changes: number;
  last_row_id: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  meta: D1Meta;
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result<Record<string, unknown>>>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}

export interface D1DatabaseLike {
  prepare(sql: string): D1PreparedStatementLike;
  batch(
    statements: D1PreparedStatementLike[],
  ): Promise<D1Result<Record<string, unknown>>[]>;
  exec(sql: string): Promise<{ count: number }>;
}

/** Wartość JS → wartość wiązana w SQLite/D1 (jedna konwencja wszędzie). */
export function toBindValue(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return JSON.stringify(value);
  if (typeof value === "object") {
    if (value instanceof Uint8Array) return value;
    return JSON.stringify(value);
  }
  return value;
}

/**
 * Lokalne wiązanie D1 na node:sqlite (DatabaseSync). Służy wyłącznie
 * poza Workers: testy adaptera i usług oraz runner migracji D1.
 * Import node:sqlite jest leniwy, żeby bundle Workera nigdy go nie ciągnął.
 */
export async function createLocalD1Database(
  filename = ":memory:",
): Promise<D1DatabaseLike & { close(): void }> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA foreign_keys = ON");

  class LocalStatement implements D1PreparedStatementLike {
    private values: unknown[] = [];
    private readonly sql: string;
    constructor(sql: string) {
      this.sql = sql;
    }
    bind(...values: unknown[]): D1PreparedStatementLike {
      this.values = values.map(toBindValue);
      return this;
    }
    private runSync(): { rows: Record<string, unknown>[]; changes: number; lastRowId: number } {
      const stmt = db.prepare(this.sql);
      const trimmed = this.sql.trimStart().toLowerCase();
      const isQuery =
        trimmed.startsWith("select") ||
        trimmed.startsWith("with") ||
        trimmed.startsWith("pragma") ||
        /\breturning\b/.test(trimmed);
      if (isQuery) {
        const rows = stmt.all(...(this.values as never[])).map((r) => ({ ...(r as object) }));
        const changesRow = db.prepare("select changes() as c").get() as { c: number };
        const lastRow = db.prepare("select last_insert_rowid() as id").get() as { id: number };
        return { rows, changes: Number(changesRow.c), lastRowId: Number(lastRow.id) };
      }
      const info = stmt.run(...(this.values as never[]));
      return { rows: [], changes: Number(info.changes), lastRowId: Number(info.lastInsertRowid) };
    }
    async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
      const { rows, changes, lastRowId } = this.runSync();
      return { results: rows as T[], meta: { changes, last_row_id: lastRowId } };
    }
    async run(): Promise<D1Result<Record<string, unknown>>> {
      const { rows, changes, lastRowId } = this.runSync();
      return { results: rows, meta: { changes, last_row_id: lastRowId } };
    }
    async first<T = Record<string, unknown>>(): Promise<T | null> {
      const { results } = await this.all<T>();
      return results[0] ?? null;
    }
    /** Na potrzeby batch(): wykonaj synchronicznie w bieżącej transakcji. */
    runInBatch(): D1Result<Record<string, unknown>> {
      const { rows, changes, lastRowId } = this.runSync();
      return { results: rows, meta: { changes, last_row_id: lastRowId } };
    }
  }

  return {
    prepare(sql: string) {
      return new LocalStatement(sql);
    },
    async batch(statements) {
      // D1 batch() jest atomowy — lokalnie odtwarzamy to transakcją SQLite.
      db.exec("BEGIN");
      try {
        const results: D1Result<Record<string, unknown>>[] = [];
        for (const st of statements) {
          results.push((st as LocalStatement).runInBatch());
        }
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    async exec(sql: string) {
      db.exec(sql);
      return { count: 0 };
    },
    close() {
      db.close();
    },
  };
}

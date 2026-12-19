/**
 * Adapter D1 o kształcie pg Pool/PoolClient (docs/D1_PORT.md).
 *
 * Cały kod SALDO mówi do bazy przez getPool() i interfejs `pg`
 * (query(sql, params) → { rows, rowCount }, connect() → client z
 * begin/commit/rollback). Ten adapter implementuje ten sam kontrakt na
 * Cloudflare D1, więc 127 plików z zapytaniami działa bez zmian:
 *
 *  - SQL przechodzi przez translator dialektu (dialect.ts);
 *  - wyniki są rzutowane na typy sterownika pg wg schema-meta.json
 *    (int8→string, bool→boolean, jsonb→obiekt, timestamptz→Date,
 *    text[]→tablica), żeby konsumenci widzieli dokładnie to, co na PG;
 *  - błędy SQLite mapują się na kody PG (UNIQUE→23505 itd.), więc
 *    isUniqueViolation() i logika retry działają identycznie.
 *
 * TRANSAKCJE — D1 nie ma transakcji interaktywnych. Model adaptera:
 *  - jeden mutex na bazę serializuje transakcje (D1 i tak ma jednego
 *    piszącego; mutex zastępuje też pg_advisory_xact_lock i FOR UPDATE,
 *    które translator usuwa);
 *  - INSERT-y bez RETURNING są buforowane i przy commit wykonywane
 *    jednym atomowym batch() — wzorzec „czytaj → zdecyduj → zapisz"
 *    (dominujący w kodzie) zachowuje więc atomowość zapisów;
 *  - odczyty w transakcji najpierw opróżniają bufor (read-your-writes);
 *  - zapisy z RETURNING oraz UPDATE/DELETE (decyzje po rowCount)
 *    wykonują się natychmiast — po nich rollback nie cofa już zapisanej
 *    części (transakcja jest „naznaczona"); przepływy pieniężne są
 *    chronione więzami UNIQUE i wzorcem retry, jak na PG, a każdy taki
 *    przepływ jest spisany w docs/D1_PORT.md.
 */
import {
  ARRAY_TOKEN,
  translatePgToSqlite,
  type BindingSpec,
} from "./dialect";
import { toBindValue, type D1DatabaseLike } from "./d1binding";
import schemaMeta from "./schema-meta.json" with { type: "json" };

export interface QueryResultLike<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
  command: string;
}

const COLUMN_TYPES: Record<string, string> = (
  schemaMeta as { columns: Record<string, string> }
).columns;

function convertValue(type: string | undefined, value: unknown): unknown {
  if (value === null || value === undefined || type === undefined) return value;
  switch (type) {
    case "bool":
      return value === true || value === 1 || value === "1";
    case "int8":
      return typeof value === "string" ? value : String(value);
    case "jsonb":
    case "json": {
      if (typeof value !== "string") return value;
      const t = value.trimStart();
      if (!t.startsWith("{") && !t.startsWith("[")) return value;
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }
    case "textarray": {
      if (typeof value !== "string") return value;
      try {
        const parsed: unknown = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : value;
      } catch {
        return value;
      }
    }
    case "timestamptz":
    case "timestamp":
      return typeof value === "string" ? new Date(value) : value;
    case "numeric":
      return typeof value === "string" ? value : String(value);
    case "float8":
    case "float4":
      return typeof value === "number" ? value : Number(value);
    default:
      return value;
  }
}

export function convertRow<T extends Record<string, unknown>>(row: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    const type = COLUMN_TYPES[key];
    if (type === undefined && typeof value === "string") {
      // Kolumna spoza schematu = alias/wyrażenie. Agregaty JSON
      // (json_group_array po translatorze) zwracają tekst, a kod — jak
      // przy sterowniku pg — oczekuje tablicy/obiektu: parsujemy
      // wyłącznie poprawny JSON zaczynający się od [ albo {.
      const trimmed = value.trimStart();
      if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
        try {
          const parsed: unknown = JSON.parse(value);
          if (parsed !== null && typeof parsed === "object") {
            out[key] = parsed;
            continue;
          }
        } catch {
          // nie JSON — zostaje tekst
        }
      }
      out[key] = value;
      continue;
    }
    out[key] = convertValue(type, value);
  }
  return out as T;
}

/** Błąd SQLite → błąd z kodem PG (23505 itd.), jak sterownik pg. */
export function mapError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const mapped = new Error(message) as Error & { code?: string; cause?: unknown };
  if (/UNIQUE constraint failed/i.test(message)) mapped.code = "23505";
  else if (/FOREIGN KEY constraint failed/i.test(message)) mapped.code = "23503";
  else if (/CHECK constraint failed/i.test(message)) mapped.code = "23514";
  else if (/NOT NULL constraint failed/i.test(message)) mapped.code = "23502";
  mapped.cause = error;
  return mapped;
}

class Mutex {
  private locked = false;
  private waiters: (() => void)[] = [];
  tryAcquire(): (() => void) | null {
    if (this.locked) return null;
    this.locked = true;
    return () => this.release();
  }
  async acquire(): Promise<() => void> {
    const immediate = this.tryAcquire();
    if (immediate) return immediate;
    return new Promise((resolve) => {
      this.waiters.push(() => {
        const release = this.tryAcquire();
        if (release) resolve(release);
      });
    });
  }
  private release(): void {
    this.locked = false;
    const next = this.waiters.shift();
    next?.();
  }
}

interface PreparedCall {
  sql: string;
  values: unknown[];
  command: string;
}

function resolveBindings(
  sql: string,
  bindings: BindingSpec[],
  params: unknown[],
): PreparedCall {
  let finalSql = sql;
  const values: unknown[] = [];
  for (const spec of bindings) {
    if (spec.kind === "param") {
      values.push(toBindValue(params[spec.index]));
    } else {
      const raw = params[spec.index];
      const array = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
      const tokenAt = finalSql.indexOf(ARRAY_TOKEN);
      if (tokenAt < 0) throw new Error("Brak tokenu tablicy w przetłumaczonym SQL.");
      const placeholders = array.length === 0 ? "NULL" : array.map(() => "?").join(", ");
      finalSql =
        finalSql.slice(0, tokenAt) + placeholders + finalSql.slice(tokenAt + ARRAY_TOKEN.length);
      for (const item of array) values.push(toBindValue(item));
    }
  }
  const command = /^\s*([a-z]+)/i.exec(finalSql)?.[1]?.toUpperCase() ?? "";
  return { sql: finalSql, values, command };
}

const ADVISORY_XACT_RE =
  /^select\s+pg_advisory_xact_lock\s*\(/i;
const ADVISORY_TRY_RE =
  /^select\s+pg_try_advisory_lock\s*\(\s*hashtext\s*\(\s*\$1\s*\)\s*\)(?:\s+as\s+([a-z_][a-z0-9_]*))?/i;
const ADVISORY_LOCK_RE = /^select\s+pg_advisory_lock\s*\(/i;
const ADVISORY_UNLOCK_RE = /^select\s+pg_advisory_unlock\s*\(/i;
const SET_CONFIG_RE =
  /^select\s+set_config\s*\(\s*'([^']+)'\s*,\s*\$1\s*,\s*(?:true|false)\s*\)/i;

type SpecialKind =
  | { kind: "begin" }
  | { kind: "commit" }
  | { kind: "rollback" }
  | { kind: "advisory-xact" }
  | { kind: "advisory-try"; alias: string }
  | { kind: "advisory-lock" }
  | { kind: "advisory-unlock" }
  | { kind: "set-config"; name: string };

function classifySpecial(sql: string): SpecialKind | null {
  const trimmed = sql.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "begin" || lower === "begin transaction" || lower === "start transaction") {
    return { kind: "begin" };
  }
  if (lower === "commit" || lower === "commit transaction") return { kind: "commit" };
  if (lower === "rollback" || lower === "rollback transaction") return { kind: "rollback" };
  if (ADVISORY_XACT_RE.test(trimmed)) return { kind: "advisory-xact" };
  const tryMatch = ADVISORY_TRY_RE.exec(trimmed);
  if (tryMatch) return { kind: "advisory-try", alias: tryMatch[1] ?? "pg_try_advisory_lock" };
  if (ADVISORY_LOCK_RE.test(trimmed)) return { kind: "advisory-lock" };
  if (ADVISORY_UNLOCK_RE.test(trimmed)) return { kind: "advisory-unlock" };
  const sc = SET_CONFIG_RE.exec(trimmed);
  if (sc) return { kind: "set-config", name: sc[1] };
  return null;
}

function firstKeyword(sql: string): string {
  return /^\s*([a-z]+)/i.exec(sql)?.[1]?.toLowerCase() ?? "";
}

export class D1Pool {
  private readonly mutex = new Mutex();
  private readonly db: D1DatabaseLike;

  constructor(db: D1DatabaseLike) {
    this.db = db;
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<QueryResultLike<T>> {
    const special = classifySpecial(sql);
    if (special) {
      // Polecenia transakcyjne poza klientem nie mają sensu; adapter
      // odpowiada pustym wynikiem zamiast udawać sesję.
      if (special.kind === "advisory-try") {
        const release = this.mutex.tryAcquire();
        const locked = release != null;
        release?.();
        return {
          rows: [{ [special.alias]: locked }] as T[],
          rowCount: 1,
          command: "SELECT",
        };
      }
      return { rows: [], rowCount: 0, command: "" };
    }
    return this.execute<T>(sql, params);
  }

  async execute<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<QueryResultLike<T>> {
    const translated = translatePgToSqlite(sql);
    const call = resolveBindings(translated.sql, translated.bindings, params);
    try {
      const stmt = this.db.prepare(call.sql).bind(...call.values);
      const { results, meta } = await stmt.all();
      const rows = (results as Record<string, unknown>[]).map((r) => convertRow(r)) as T[];
      const isSelect = ["SELECT", "WITH", "PRAGMA"].includes(call.command);
      return {
        rows,
        rowCount: isSelect ? rows.length : meta.changes,
        command: call.command,
      };
    } catch (error) {
      throw mapError(error);
    }
  }

  /**
   * Surowy odczyt SQLite z pominięciem translatora dialektu PG i
   * rzutowania typów pg: zwraca wartości dokładnie tak, jak leżą w D1
   * (liczby, tekst, NULL, blob). Dla kodu, który MUSI widzieć fizyczną
   * zawartość bazy — eksport logiczny backupu D1 (backup/service.ts).
   * SQL podawany tutaj jest już dialektem SQLite.
   */
  async rawAll(
    sql: string,
    params: unknown[] = [],
  ): Promise<Record<string, unknown>[]> {
    try {
      const stmt = this.db.prepare(sql).bind(...params.map(toBindValue));
      const { results } = await stmt.all();
      return results as Record<string, unknown>[];
    } catch (error) {
      throw mapError(error);
    }
  }

  /** Surowy zapis SQLite (patrz rawAll) — zwraca liczbę zmienionych wierszy. */
  async rawRun(sql: string, params: unknown[] = []): Promise<number> {
    try {
      const stmt = this.db.prepare(sql).bind(...params.map(toBindValue));
      const { meta } = await stmt.run();
      return meta.changes;
    } catch (error) {
      throw mapError(error);
    }
  }

  async connect(): Promise<D1Client> {
    return new D1Client(this.db, this.mutex, (sql, params) => this.execute(sql, params));
  }

  async end(): Promise<void> {
    // D1 nie ma połączeń do zamykania.
  }
}

type ExecuteFn = <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[],
) => Promise<QueryResultLike<T>>;

export class D1Client {
  private inTransaction = false;
  private buffer: PreparedCall[] = [];
  private tainted = false;
  private releaseTx: (() => void) | null = null;
  private releaseAdvisory: (() => void) | null = null;
  private released = false;
  /** Kontekst dzierżawcy z set_config('app.organization_id', …) — jak w db.ts: informacyjny. */
  organizationId: string | null = null;

  private readonly db: D1DatabaseLike;
  private readonly mutex: Mutex;
  private readonly executeFn: ExecuteFn;

  constructor(db: D1DatabaseLike, mutex: Mutex, executeFn: ExecuteFn) {
    this.db = db;
    this.mutex = mutex;
    this.executeFn = executeFn;
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<QueryResultLike<T>> {
    if (this.released) throw new Error("Klient D1 został już zwolniony (release).");
    const special = classifySpecial(sql);
    if (special) return this.handleSpecial<T>(special, params);

    if (!this.inTransaction) return this.executeFn<T>(sql, params);

    const translated = translatePgToSqlite(sql);
    const call = resolveBindings(translated.sql, translated.bindings, params);
    const keyword = firstKeyword(call.sql);
    const isRead = ["select", "with", "pragma", "explain"].includes(keyword);
    const hasReturning = /\breturning\b/i.test(call.sql);

    if (isRead) {
      await this.flushBuffer();
      return this.executeFn<T>(sql, params);
    }
    if (keyword === "insert" && !hasReturning) {
      this.buffer.push(call);
      return { rows: [], rowCount: 0, command: "INSERT" };
    }
    // UPDATE/DELETE/DDL oraz INSERT … RETURNING: decyzje kodu zależą od
    // wyniku/rowCount, więc wykonujemy od razu (transakcja naznaczona).
    await this.flushBuffer();
    this.tainted = true;
    return this.executeFn<T>(sql, params);
  }

  private async flushBuffer(): Promise<void> {
    if (this.buffer.length === 0) return;
    const calls = this.buffer;
    this.buffer = [];
    try {
      const statements = calls.map((c) => this.db.prepare(c.sql).bind(...c.values));
      await this.db.batch(statements);
    } catch (error) {
      throw mapError(error);
    }
  }

  private async handleSpecial<T>(
    special: SpecialKind,
    params: unknown[],
  ): Promise<QueryResultLike<T>> {
    switch (special.kind) {
      case "begin": {
        if (this.inTransaction) return { rows: [], rowCount: 0, command: "BEGIN" };
        this.releaseTx = await this.mutex.acquire();
        this.inTransaction = true;
        this.buffer = [];
        this.tainted = false;
        return { rows: [], rowCount: 0, command: "BEGIN" };
      }
      case "commit": {
        if (!this.inTransaction) return { rows: [], rowCount: 0, command: "COMMIT" };
        try {
          await this.flushBuffer();
        } finally {
          this.endTransaction();
        }
        return { rows: [], rowCount: 0, command: "COMMIT" };
      }
      case "rollback": {
        if (!this.inTransaction) return { rows: [], rowCount: 0, command: "ROLLBACK" };
        this.buffer = [];
        if (this.tainted) {
          // Część zapisów poszła już natychmiastowo (RETURNING/UPDATE) —
          // D1 nie ma jak ich cofnąć. Przepływy pieniężne chronią więzy
          // UNIQUE i pętle retry; patrz docs/D1_PORT.md.
          console.warn(
            "[saldo-d1] rollback transakcji z natychmiastowymi zapisami — część zapisów mogła pozostać (model D1, docs/D1_PORT.md).",
          );
        }
        this.endTransaction();
        return { rows: [], rowCount: 0, command: "ROLLBACK" };
      }
      case "advisory-xact":
        // W transakcji serializuje mutex; poza nią lock transakcyjny nie
        // istnieje — odpowiadamy jak PG (jeden wiersz, wartość pusta).
        return {
          rows: [{ pg_advisory_xact_lock: "" }] as T[],
          rowCount: 1,
          command: "SELECT",
        };
      case "advisory-lock": {
        if (!this.releaseAdvisory) {
          this.releaseAdvisory = await this.mutex.acquire();
        }
        return { rows: [{ pg_advisory_lock: "" }] as T[], rowCount: 1, command: "SELECT" };
      }
      case "advisory-try": {
        if (this.releaseAdvisory) {
          return { rows: [{ [special.alias]: true }] as T[], rowCount: 1, command: "SELECT" };
        }
        const release = this.mutex.tryAcquire();
        if (release) this.releaseAdvisory = release;
        return {
          rows: [{ [special.alias]: release != null }] as T[],
          rowCount: 1,
          command: "SELECT",
        };
      }
      case "advisory-unlock": {
        this.releaseAdvisory?.();
        this.releaseAdvisory = null;
        return { rows: [{ pg_advisory_unlock: true }] as T[], rowCount: 1, command: "SELECT" };
      }
      case "set-config": {
        if (special.name === "app.organization_id") {
          this.organizationId = params[0] != null ? String(params[0]) : null;
        }
        return { rows: [{ set_config: "" }] as T[], rowCount: 1, command: "SELECT" };
      }
    }
  }

  private endTransaction(): void {
    this.inTransaction = false;
    this.tainted = false;
    this.buffer = [];
    this.releaseTx?.();
    this.releaseTx = null;
  }

  release(): void {
    if (this.released) return;
    this.released = true;
    if (this.inTransaction) {
      // Jak pg: zwolnienie klienta z otwartą transakcją = rollback
      // części buforowanej; mutex wraca do puli.
      this.buffer = [];
      this.endTransaction();
    }
    this.releaseAdvisory?.();
    this.releaseAdvisory = null;
  }
}

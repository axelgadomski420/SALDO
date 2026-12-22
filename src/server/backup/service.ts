import { spawn } from "node:child_process";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Pool } from "pg";
import {
  backupObjectKeys,
  buildBackupManifest,
  databaseNameFromUrl,
  evaluateBackupAlert,
  parseBackupManifest,
  retentionFromEnv,
  selectRetention,
  type BackupAlert,
  type BackupEntry,
  type BackupManifest,
} from "../../domain/backup.ts";
import { getDocumentStorage } from "../documents/storage.ts";
import {
  S3Client,
  StorageConfigError,
  s3ConfigFromEnv,
} from "../storage/s3.ts";

/**
 * Database backup (P0-3): pg_dump custom format (PostgreSQL) albo —
 * na produkcji Workers, gdzie nie ma DATABASE_URL ani pg_dump —
 * logiczny eksport SQL bazy D1 przez adapter D1Pool (sekcja „D1 logical
 * export / restore" poniżej) → optional client-side AES-256-GCM
 * encryption → object storage (separate bucket/prefix) with a JSON
 * manifest carrying checksums and the schema migration version →
 * grandfather-father-son retention pruning. Every run is recorded in
 * backup_runs so the briefing can alert on a stale or failed backup
 * instead of the failure staying silent.
 */

export class BackupError extends Error {
  /** Configuration problem: retrying cannot help until a human fixes it. */
  readonly blocked: boolean;
  constructor(message: string, blocked = false) {
    super(message);
    this.blocked = blocked;
  }
}

export interface BackupTarget {
  readonly kind: "s3" | "local";
  readonly description: string;
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Buffer>;
  head(key: string): Promise<{ sizeBytes: number } | null>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<{ key: string; sizeBytes: number }[]>;
}

class LocalBackupTarget implements BackupTarget {
  readonly kind = "local" as const;
  readonly description: string;
  private readonly root: string;
  constructor(root: string) {
    this.root = path.resolve(root);
    this.description = `katalog lokalny ${this.root}`;
  }
  private resolveKey(key: string): string {
    const resolved = path.resolve(this.root, key);
    if (!resolved.startsWith(this.root + path.sep)) {
      throw new BackupError(`Klucz backupu poza katalogiem: ${key}`);
    }
    return resolved;
  }
  async put(key: string, bytes: Uint8Array): Promise<void> {
    const target = this.resolveKey(key);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  async get(key: string): Promise<Buffer> {
    return readFile(this.resolveKey(key));
  }
  async head(key: string): Promise<{ sizeBytes: number } | null> {
    try {
      const info = await stat(this.resolveKey(key));
      return { sizeBytes: info.size };
    } catch {
      return null;
    }
  }
  async delete(key: string): Promise<void> {
    await rm(this.resolveKey(key), { force: true });
  }
  async list(prefix: string): Promise<{ key: string; sizeBytes: number }[]> {
    const objects: { key: string; sizeBytes: number }[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.isFile()) {
          const info = await stat(full);
          objects.push({
            key: path.relative(this.root, full).split(path.sep).join("/"),
            sizeBytes: info.size,
          });
        }
      }
    };
    await walk(this.root);
    return objects.filter((o) => o.key.startsWith(prefix));
  }
}

class S3BackupTarget implements BackupTarget {
  readonly kind = "s3" as const;
  readonly description: string;
  private readonly client: S3Client;
  constructor(client: S3Client) {
    this.client = client;
    this.description = `bucket S3 ${client.bucket}`;
  }
  async put(key: string, bytes: Uint8Array): Promise<void> {
    await this.client.put(key, bytes);
  }
  async get(key: string): Promise<Buffer> {
    return this.client.get(key);
  }
  async head(key: string): Promise<{ sizeBytes: number } | null> {
    const head = await this.client.head(key);
    return head ? { sizeBytes: head.sizeBytes } : null;
  }
  async delete(key: string): Promise<void> {
    await this.client.delete(key);
  }
  async list(prefix: string): Promise<{ key: string; sizeBytes: number }[]> {
    return this.client.list(prefix);
  }
}

/**
 * Backup destination: BACKUP_TARGET=s3|local. Default: S3 when a backup
 * or document bucket is configured, otherwise an explicit local
 * directory (dev/staging only — the run result and manifest always name
 * the target, so a local backup is never mistaken for an off-site one).
 */
export function resolveBackupTarget(
  env: NodeJS.ProcessEnv = process.env,
): BackupTarget {
  const raw = (env.BACKUP_TARGET ?? "").trim().toLowerCase();
  if (raw && raw !== "s3" && raw !== "local") {
    throw new BackupError(
      `BACKUP_TARGET ma nieznaną wartość „${raw}” (dozwolone: s3, local).`,
      true,
    );
  }
  const wantS3 =
    raw === "s3" ||
    (raw === "" && Boolean(env.BACKUP_S3_BUCKET || env.S3_BUCKET));
  if (wantS3) {
    try {
      return new S3BackupTarget(new S3Client(s3ConfigFromEnv(env, "BACKUP_S3")));
    } catch (error) {
      if (error instanceof StorageConfigError) {
        throw new BackupError(error.message, true);
      }
      throw error;
    }
  }
  return new LocalBackupTarget(env.BACKUP_LOCAL_DIR ?? ".data/backups");
}

/* --------------------------- encryption ------------------------------ */

const ENCRYPTION_MAGIC = Buffer.from("SALDOBK1", "utf8");

export function backupEncryptionKey(
  env: NodeJS.ProcessEnv = process.env,
): Buffer | null {
  const raw = env.BACKUP_ENCRYPTION_KEY?.trim();
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new BackupError(
      "BACKUP_ENCRYPTION_KEY musi być kluczem 32-bajtowym zakodowanym w base64 (openssl rand -base64 32).",
      true,
    );
  }
  return key;
}

/** AES-256-GCM file format: magic | iv(12) | authTag(16) | ciphertext. */
export function encryptBackup(plaintext: Uint8Array, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext),
    cipher.final(),
  ]);
  return Buffer.concat([ENCRYPTION_MAGIC, iv, cipher.getAuthTag(), ciphertext]);
}

export function decryptBackup(stored: Uint8Array, key: Buffer): Buffer {
  const bytes = Buffer.from(stored);
  if (
    bytes.length < ENCRYPTION_MAGIC.length + 12 + 16 ||
    !bytes.subarray(0, ENCRYPTION_MAGIC.length).equals(ENCRYPTION_MAGIC)
  ) {
    throw new BackupError(
      "Zaszyfrowany backup ma nieznany format — odtworzenie wstrzymane.",
    );
  }
  const iv = bytes.subarray(8, 20);
  const tag = bytes.subarray(20, 36);
  const ciphertext = bytes.subarray(36);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new BackupError(
      "Nie udało się odszyfrować backupu (zły BACKUP_ENCRYPTION_KEY albo uszkodzony obiekt) — odtworzenie wstrzymane.",
    );
  }
}

/* ------------------------------ pg_dump ------------------------------ */

function pgConnectionArgs(databaseUrl: string): {
  args: string[];
  env: Record<string, string>;
  databaseName: string;
} {
  const url = new URL(databaseUrl);
  const databaseName = databaseNameFromUrl(databaseUrl);
  const args = [
    "--host",
    decodeURIComponent(url.hostname),
    "--port",
    url.port || "5432",
    "--username",
    decodeURIComponent(url.username),
    "--dbname",
    databaseName,
  ];
  const env: Record<string, string> = {};
  if (url.password) env.PGPASSWORD = decodeURIComponent(url.password);
  const sslMode = url.searchParams.get("sslmode");
  if (sslMode) env.PGSSLMODE = sslMode;
  return { args, env, databaseName };
}

function runCommand(
  command: string,
  args: string[],
  env: Record<string, string>,
  missingHint: string,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        reject(new BackupError(missingHint, true));
      } else {
        reject(new BackupError(`${command} nie uruchomił się: ${error.message}`));
      }
    });
    child.on("close", (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else {
        reject(
          new BackupError(
            `${command} zakończył się kodem ${code}: ${stderr.trim().slice(0, 500)}`,
          ),
        );
      }
    });
  });
}

export async function pgDumpToBuffer(input: {
  databaseUrl: string;
  pgDumpPath?: string;
}): Promise<Buffer> {
  const dir = await mkdtemp(path.join(tmpdir(), "saldo-backup-"));
  const file = path.join(dir, "dump.custom");
  try {
    const { args, env } = pgConnectionArgs(input.databaseUrl);
    await runCommand(
      input.pgDumpPath ?? process.env.PG_DUMP_PATH ?? "pg_dump",
      [
        "--format=custom",
        "--compress=9",
        "--no-owner",
        "--no-privileges",
        "--file",
        file,
        ...args,
      ],
      env,
      "Brak binarki pg_dump w środowisku aplikacji. Zainstaluj postgresql-client w wersji zgodnej z serwerem albo wskaż PG_DUMP_PATH (runbook docs/BACKUP_RESTORE.md).",
    );
    return await readFile(file);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function pgRestoreFromBuffer(input: {
  databaseUrl: string;
  dump: Uint8Array;
  pgRestorePath?: string;
}): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "saldo-restore-"));
  const file = path.join(dir, "dump.custom");
  try {
    await writeFile(file, input.dump);
    const { args, env } = pgConnectionArgs(input.databaseUrl);
    await runCommand(
      input.pgRestorePath ?? process.env.PG_RESTORE_PATH ?? "pg_restore",
      [
        "--clean",
        "--if-exists",
        "--no-owner",
        "--no-privileges",
        "--single-transaction",
        ...args,
        file,
      ],
      env,
      "Brak binarki pg_restore w środowisku. Zainstaluj postgresql-client albo wskaż PG_RESTORE_PATH.",
    );
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/* --------------------- D1 logical export / restore ------------------ */

/**
 * Produkcja SALDO działa na Cloudflare D1 (SALDO_DB_BACKEND=d1) i NIE ma
 * DATABASE_URL ani binarki pg_dump — ścieżka PostgreSQL powyżej jest tam
 * martwa. Dla D1 backup jest EKSPORTEM LOGICZNYM przez adapter D1Pool:
 * jeden plik SQL (format `saldo-d1-sql-v1`):
 *
 *   -- nagłówek z metadanymi (format, czas, wersja migracji, liczba tabel)
 *   PRAGMA foreign_keys=OFF;
 *   CREATE TABLE …;            (definicje z sqlite_master, w kolejności nazw)
 *   INSERT INTO "t" VALUES …;  (wiersze stronicowane po rowid)
 *   CREATE INDEX / TRIGGER / VIEW …;   (obiekty wtórne po danych)
 *   PRAGMA foreign_keys=ON;
 *
 * Wartości pochodzą z surowego odczytu (D1Pool.rawAll — bez translatora
 * dialektu i bez rzutowania typów pg), więc literały w dumpie są wierną
 * kopią fizycznej zawartości D1. Odtworzenie: restoreD1Backup() albo
 * scripts/restore-d1.mjs. Znane granice formatu: brak transakcji wokół
 * całego eksportu (D1 i tak serializuje zapisy jednym pisarzem; dump
 * jest spójny per tabela, nie globalnie), limity wierszy poniżej.
 */

/** Interfejs surowego dostępu D1, który wystawia D1Pool. */
export interface D1RawPool {
  rawAll(
    sql: string,
    params?: unknown[],
  ): Promise<Record<string, unknown>[]>;
  rawRun(sql: string, params?: unknown[]): Promise<number>;
}

export function isD1RawPool(pool: unknown): pool is D1RawPool {
  // Wykrywanie strukturalne (nie instanceof): ten moduł celowo NIE
  // importuje D1Pool, żeby graf importów skryptów CLI (scripts/*.mjs,
  // plain Node bez loadera aliasów) został bez zmian — D1Pool poznaje
  // się po surowym interfejsie rawAll/rawRun, który wystawia tylko on.
  return (
    typeof pool === "object" &&
    pool !== null &&
    typeof (pool as { rawAll?: unknown }).rawAll === "function" &&
    typeof (pool as { rawRun?: unknown }).rawRun === "function"
  );
}

const D1_PAGE_SIZE = 500;
export const D1_BACKUP_FORMAT_HEADER = "saldo-d1-sql-v1";

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** Wartość z D1 → literał SQL zgodny ze składnią SQLite. */
export function sqliteLiteral(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new BackupError(
        `Wartość liczbowa ${value} nie ma reprezentacji w dumpie SQL — backup D1 przerwany.`,
      );
    }
    return String(value);
  }
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "string") return `'${value.replace(/'/g, "''")}'`;
  if (value instanceof Date) return sqliteLiteral(value.toISOString());
  if (value instanceof Uint8Array) {
    return `X'${Buffer.from(value).toString("hex")}'`;
  }
  if (value instanceof ArrayBuffer) {
    return `X'${Buffer.from(new Uint8Array(value)).toString("hex")}'`;
  }
  // Obiekt/tablica nie powinna wystąpić w surowym odczycie D1 (kolumny
  // JSON leżą tam jako tekst); gdyby wystąpiła, zapisujemy jej JSON —
  // dokładnie tak adapter D1 wiąże obiekty przy zapisie.
  return sqliteLiteral(JSON.stringify(value));
}

export interface D1TableInfo {
  readonly name: string;
  readonly rowCount: number;
}

export interface D1ExportResult {
  readonly dump: Buffer;
  readonly migrationVersion: number | null;
  readonly tableCount: number;
  readonly totalRows: number;
  readonly tables: readonly D1TableInfo[];
}

// Tabele systemowe D1 są poza eksportem: `sqlite_%` (wnętrze SQLite)
// oraz `_cf_%` — wewnętrzna tabela Cloudflare `_cf_KV` istnieje w KAŻDEJ
// bazie D1, a binding Workers odmawia jej odczytu błędem
// `D1_ERROR: not authorized: SQLITE_AUTH`. Bez filtra `_cf_` eksport
// padał na pierwszej alfabetycznie tabeli (produkcja, 2026-12-22:
// backup job kończył się SQLITE_AUTH po ~0,4 s, zero udanych kopii).
const D1_TABLES_SQL = `select name, sql from sqlite_master
   where type = 'table'
     and name not like 'sqlite_%'
     and substr(name, 1, 4) <> '_cf_'
     and substr(name, 1, 7) <> 'deploy_'
   order by name`;

async function d1MigrationVersion(pool: D1RawPool): Promise<number | null> {
  const rows = await pool
    .rawAll("select max(version) as v from saldo_d1_migrations")
    .catch(() => [] as Record<string, unknown>[]);
  const v = rows[0]?.v;
  return typeof v === "number" ? v : v == null ? null : Number(v);
}

/** Liczby wierszy wszystkich tabel objętych eksportem D1 (te same filtry). */
export async function d1TableCounts(
  pool: D1RawPool,
): Promise<D1TableInfo[]> {
  const tables = await pool.rawAll(D1_TABLES_SQL);
  const out: D1TableInfo[] = [];
  for (const table of tables) {
    const name = String(table.name);
    const counted = await pool.rawAll(
      `select count(*) as n from ${quoteIdent(name)}`,
    );
    out.push({ name, rowCount: Number(counted[0]?.n ?? 0) });
  }
  return out;
}

export async function exportD1Dump(
  pool: D1RawPool,
  input: {
    now?: Date;
    env?: NodeJS.ProcessEnv;
    /** Nadpisania limitów bezpieczeństwa (testy); domyślnie z env/stałe. */
    maxRowsPerTable?: number;
  } = {},
): Promise<D1ExportResult> {
  const env = input.env ?? process.env;
  const maxRowsPerTable =
    input.maxRowsPerTable ??
    (Number(env.BACKUP_D1_MAX_ROWS_PER_TABLE) > 0
      ? Math.floor(Number(env.BACKUP_D1_MAX_ROWS_PER_TABLE))
      : 500_000);
  const now = input.now ?? new Date();
  const migrationVersion = await d1MigrationVersion(pool);
  const tables = await pool.rawAll(D1_TABLES_SQL);
  const secondary = await pool.rawAll(
    `select type, name, sql from sqlite_master
      where type in ('index', 'trigger', 'view')
        and sql is not null
        and substr(name, 1, 4) <> '_cf_'
        and substr(tbl_name, 1, 4) <> '_cf_'
        and substr(name, 1, 7) <> 'deploy_'
      order by type, name`,
  );

  const lines: string[] = [];
  const tableInfos: D1TableInfo[] = [];
  let totalRows = 0;
  const body: string[] = [];
  for (const table of tables) {
    const name = String(table.name);
    const definition = String(table.sql);
    const counted = await pool.rawAll(
      `select count(*) as n from ${quoteIdent(name)}`,
    );
    const rowCount = Number(counted[0]?.n ?? 0);
    if (rowCount > maxRowsPerTable) {
      throw new BackupError(
        `Tabela ${name} ma ${rowCount} wierszy — ponad limit bezpieczeństwa eksportu D1 (${maxRowsPerTable}). ` +
          "Podnieś BACKUP_D1_MAX_ROWS_PER_TABLE albo przejdź na eksport strumieniowy przed kolejnym backupem.",
        true,
      );
    }
    tableInfos.push({ name, rowCount });
    totalRows += rowCount;
    body.push(`-- tabela ${name}: ${rowCount} wierszy`);
    body.push(`${definition};`);
    // Stronicowanie po rowid; tabela WITHOUT ROWID pada na zapytaniu
    // o rowid — wtedy uczciwy fallback bez kolejności (cała tabela
    // i tak mieści się pod limitem wierszy).
    let offset = 0;
    for (;;) {
      let rows: Record<string, unknown>[];
      try {
        rows = await pool.rawAll(
          `select * from ${quoteIdent(name)} order by rowid limit ? offset ?`,
          [D1_PAGE_SIZE, offset],
        );
      } catch {
        rows = await pool.rawAll(
          `select * from ${quoteIdent(name)} limit ? offset ?`,
          [D1_PAGE_SIZE, offset],
        );
      }
      for (const row of rows) {
        const values = Object.values(row).map(sqliteLiteral).join(", ");
        body.push(`INSERT INTO ${quoteIdent(name)} VALUES (${values});`);
      }
      if (rows.length < D1_PAGE_SIZE) break;
      offset += D1_PAGE_SIZE;
    }
  }
  for (const object of secondary) {
    body.push(`${String(object.sql)};`);
  }

  lines.push(
    "-- SALDO — logiczny backup bazy D1 (Cloudflare)",
    `-- format: ${D1_BACKUP_FORMAT_HEADER}`,
    `-- created_at: ${now.toISOString()}`,
    `-- migration_version: ${migrationVersion ?? "unknown"}`,
    `-- tables: ${tables.length}`,
    `-- rows: ${totalRows}`,
    "PRAGMA foreign_keys=OFF;",
    ...body,
    "PRAGMA foreign_keys=ON;",
    "",
  );
  return {
    dump: Buffer.from(lines.join("\n"), "utf8"),
    migrationVersion,
    tableCount: tables.length,
    totalRows,
    tables: tableInfos,
  };
}

/**
 * Dzieli plik SQL na instrukcje z poszanowaniem literałów '…'
 * ('' = ucieczka) i komentarzy -- … — odpowiednik splitStatements
 * z scripts/migrate-d1.mjs, współdzielony przez restore i testy.
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      const start = i;
      i += 1;
      while (i < sql.length) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      current += sql.slice(start, i);
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      const eol = sql.indexOf("\n", i);
      i = eol < 0 ? sql.length : eol;
      continue;
    }
    if (ch === ";") {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = "";
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  const trimmed = current.trim();
  if (trimmed) statements.push(trimmed);
  return statements;
}

export interface D1RestoreResult {
  readonly statementsApplied: number;
  readonly tableCount: number;
  readonly totalRows: number;
  readonly tables: readonly D1TableInfo[];
}

/**
 * Odtwarza dump D1 (format saldo-d1-sql-v1) do bazy wskazanej przez
 * pool. Baza docelowa musi być PUSTA (żadnej tabeli użytkownika), chyba
 * że wywołujący świadomie poda force — odtworzenie nadpisuje dane i nie
 * ma tu transakcji obejmującej cały dump: błąd w połowie zostawia bazę
 * częściowo odtworzoną, dlatego runbook każe odtwarzać na świeżą bazę
 * i dopiero zweryfikowaną przełączać.
 */
export async function restoreD1Backup(
  pool: D1RawPool,
  dump: Uint8Array | string,
  input: { force?: boolean } = {},
): Promise<D1RestoreResult> {
  const text =
    typeof dump === "string" ? dump : Buffer.from(dump).toString("utf8");
  if (!text.includes(D1_BACKUP_FORMAT_HEADER)) {
    throw new BackupError(
      "Plik nie jest logicznym backupem D1 SALDO (brak nagłówka saldo-d1-sql-v1) — odtworzenie wstrzymane.",
      true,
    );
  }
  const existing = await pool.rawAll(
    `select count(*) as n from sqlite_master
      where type = 'table' and name not like 'sqlite_%'
        and substr(name, 1, 4) <> '_cf_'`,
  );
  const existingCount = Number(existing[0]?.n ?? 0);
  if (existingCount > 0 && !input.force) {
    throw new BackupError(
      `Baza docelowa zawiera już ${existingCount} tabel. Odtworzenie wymaga świeżej bazy albo świadomej flagi force (nadpisanie).`,
      true,
    );
  }
  const statements = splitSqlStatements(text);
  let applied = 0;
  for (const statement of statements) {
    await pool.rawRun(statement);
    applied += 1;
  }
  const tables = await d1TableCounts(pool);
  return {
    statementsApplied: applied,
    tableCount: tables.length,
    totalRows: tables.reduce((sum, t) => sum + t.rowCount, 0),
    tables,
  };
}

/* ------------------------------- backup ------------------------------ */

export interface BackupRunResult {
  readonly runId: string;
  readonly target: string;
  readonly targetKind: "s3" | "local";
  /** Format archiwum: pg_dump custom (PostgreSQL) albo logiczny SQL (D1). */
  readonly format: "postgresql-custom" | "sqlite-sql";
  readonly dumpKey: string;
  readonly manifestKey: string;
  readonly dumpSizeBytes: number;
  readonly storedSizeBytes: number;
  readonly encrypted: boolean;
  readonly migrationVersion: number | null;
  readonly tableCount: number | null;
  readonly pruned: number;
  readonly kept: number;
}

async function databaseFacts(
  pool: Pool | null,
  databaseUrl: string,
): Promise<{ migrationVersion: number | null; tableCount: number | null }> {
  const query = async (
    run: (sql: string) => Promise<{ rows: Record<string, unknown>[] }>,
  ) => {
    const migrations = await run(
      "select max(version)::int as v from schema_migrations",
    ).catch(() => ({ rows: [{ v: null }] }));
    const tables = await run(
      "select count(*)::int as n from information_schema.tables where table_schema='public' and table_type='BASE TABLE'",
    );
    return {
      migrationVersion:
        (migrations.rows[0]?.v as number | null | undefined) ?? null,
      tableCount: (tables.rows[0]?.n as number | undefined) ?? null,
    };
  };
  if (pool) return query((sql) => pool.query(sql));
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    return await query((sql) => client.query(sql));
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function recordRunStart(
  pool: Pool | null,
  runId: string,
  trigger: string,
  targetKind: string,
): Promise<void> {
  if (!pool) return;
  await pool
    .query(
      `insert into backup_runs (id, status, trigger, target_kind)
       values ($1, 'running', $2, $3)`,
      [runId, trigger, targetKind],
    )
    .catch(() => undefined);
}

async function recordRunFinish(
  pool: Pool | null,
  runId: string,
  outcome:
    | { status: "done"; result: BackupRunResult; manifest: BackupManifest }
    | { status: "failed"; error: string },
): Promise<void> {
  if (!pool) return;
  if (outcome.status === "done") {
    await pool
      .query(
        `update backup_runs set status='done', finished_at=now(),
           dump_key=$2, manifest_key=$3, size_bytes=$4, sha256=$5,
           migration_version=$6, encrypted=$7
         where id=$1`,
        [
          runId,
          outcome.result.dumpKey,
          outcome.result.manifestKey,
          outcome.result.storedSizeBytes,
          outcome.manifest.storedSha256,
          outcome.result.migrationVersion,
          outcome.result.encrypted,
        ],
      )
      .catch(() => undefined);
  } else {
    await pool
      .query(
        `update backup_runs set status='failed', finished_at=now(), error=$2
         where id=$1`,
        [runId, outcome.error.slice(0, 1000)],
      )
      .catch(() => undefined);
  }
}

const sha256Hex = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

export async function runDatabaseBackup(input: {
  pool?: Pool | null;
  databaseUrl?: string;
  trigger: string;
  env?: NodeJS.ProcessEnv;
  now?: Date;
  target?: BackupTarget;
}): Promise<BackupRunResult> {
  const env = input.env ?? process.env;
  const databaseUrl = input.databaseUrl ?? env.DATABASE_URL;
  const pool = input.pool ?? null;
  // Backend D1 (produkcja Workers): brak DATABASE_URL jest tam NORMĄ —
  // wykrywamy go tak, jak getPool() w src/server/db.ts (env
  // SALDO_DB_BACKEND=d1 albo sam adapter D1Pool jako pool).
  const useD1 =
    !databaseUrl &&
    pool !== null &&
    (env.SALDO_DB_BACKEND === "d1" || isD1RawPool(pool));
  if (!databaseUrl && !useD1) {
    throw new BackupError(
      "Brak DATABASE_URL — backup bazy nie ma czego kopiować.",
      true,
    );
  }
  const target = input.target ?? resolveBackupTarget(env);
  const runId = randomUUID();
  const now = input.now ?? new Date();
  await recordRunStart(pool, runId, input.trigger, target.kind);
  try {
    let facts: { migrationVersion: number | null; tableCount: number | null };
    let dump: Buffer;
    let databaseName: string;
    let dumpFormat: BackupManifest["dumpFormat"];
    if (useD1) {
      const exported = await exportD1Dump(pool as unknown as D1RawPool, {
        now,
        env,
      });
      dump = exported.dump;
      facts = {
        migrationVersion: exported.migrationVersion,
        tableCount: exported.tableCount,
      };
      databaseName = env.BACKUP_D1_DATABASE_NAME ?? "saldo-d1";
      dumpFormat = "sqlite-sql";
    } else {
      const url = databaseUrl as string;
      facts = await databaseFacts(pool, url);
      dump = await pgDumpToBuffer({ databaseUrl: url });
      databaseName = databaseNameFromUrl(url);
      dumpFormat = "postgresql-custom";
    }
    const key = backupEncryptionKey(env);
    const stored = key ? encryptBackup(dump, key) : dump;
    const prefix = (env.BACKUP_PREFIX ?? "database").replace(/^\/+|\/+$/g, "");
    const { dumpKey, manifestKey } = backupObjectKeys(
      now,
      runId,
      key !== null,
      prefix || "database",
    );
    const manifest = buildBackupManifest({
      createdAt: now.toISOString(),
      databaseName,
      dumpFormat,
      migrationVersion: facts.migrationVersion,
      tableCount: facts.tableCount,
      dumpKey,
      dumpSha256: sha256Hex(dump),
      dumpSizeBytes: dump.byteLength,
      encrypted: key !== null,
      storedSha256: sha256Hex(stored),
      storedSizeBytes: stored.byteLength,
      trigger: input.trigger,
    });
    await target.put(dumpKey, stored);
    const head = await target.head(dumpKey);
    if (!head || head.sizeBytes !== stored.byteLength) {
      throw new BackupError(
        `Weryfikacja zapisu backupu nie powiodła się: obiekt ${dumpKey} ma rozmiar ${head?.sizeBytes ?? "brak"}, oczekiwano ${stored.byteLength}.`,
      );
    }
    await target.put(
      manifestKey,
      Buffer.from(JSON.stringify(manifest, null, 2), "utf8"),
    );

    // Retention pruning over manifests in the same prefix.
    const listed = await target.list(`${prefix || "database"}/`);
    const entries: BackupEntry[] = [];
    for (const object of listed) {
      if (!object.key.endsWith(".manifest.json")) continue;
      try {
        const parsed = parseBackupManifest(
          (await target.get(object.key)).toString("utf8"),
        );
        entries.push({
          manifestKey: object.key,
          dumpKey: parsed.dumpKey,
          createdAt: new Date(parsed.createdAt),
        });
      } catch {
        // A corrupt manifest is left untouched and visible, never pruned
        // blindly — an operator decides.
      }
    }
    const { keep, delete: toDelete } = selectRetention(
      entries,
      retentionFromEnv(env),
    );
    for (const entry of toDelete) {
      await target.delete(entry.dumpKey).catch(() => undefined);
      await target.delete(entry.manifestKey).catch(() => undefined);
    }

    const result: BackupRunResult = {
      runId,
      target: target.description,
      targetKind: target.kind,
      format: dumpFormat,
      dumpKey,
      manifestKey,
      dumpSizeBytes: dump.byteLength,
      storedSizeBytes: stored.byteLength,
      encrypted: key !== null,
      migrationVersion: facts.migrationVersion,
      tableCount: facts.tableCount,
      pruned: toDelete.length,
      kept: keep.length,
    };
    await recordRunFinish(pool, runId, {
      status: "done",
      result,
      manifest,
    });
    return result;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Nieznany błąd backupu.";
    await recordRunFinish(pool, runId, {
      status: "failed",
      error: message,
    });
    throw error instanceof BackupError ? error : new BackupError(message);
  }
}

/** Latest backup state for the briefing alert (global, not per tenant). */
export async function loadBackupAlert(
  pool: Pool,
  now: Date = new Date(),
): Promise<BackupAlert | null> {
  const { rows } = await pool.query(
    `select status, error, finished_at,
            (select max(finished_at) from backup_runs where status='done')
              as last_success_at
       from backup_runs
      order by started_at desc
      limit 1`,
  );
  const row = rows[0] as
    | {
        status: string;
        error: string | null;
        last_success_at: string | Date | null;
      }
    | undefined;
  return evaluateBackupAlert({
    lastSuccessAt: row?.last_success_at
      ? new Date(row.last_success_at)
      : null,
    lastRunStatus: row?.status ?? null,
    lastRunError: row?.error ?? null,
    now,
  });
}

/* ------------------------- storage verification ---------------------- */

export interface StorageVerificationResult {
  readonly checked: number;
  readonly ok: number;
  readonly failures: readonly {
    documentId: string;
    evidenceId: string;
    reason: string;
  }[];
}

/**
 * Sample-verify document integrity: bytes in storage vs SHA-256 and
 * size recorded in the database. Read-only; failures are reported, the
 * documents are never modified.
 */
export async function verifyStorageSample(
  pool: Pool,
  input: { organizationId: string; sampleSize?: number },
): Promise<StorageVerificationResult> {
  const sampleSize = Math.min(
    200,
    Math.max(1, Math.floor(input.sampleSize ?? 20)),
  );
  const { rows } = await pool.query(
    `select id, evidence_id, storage_key, sha256, size_bytes
       from documents
      where organization_id = $1
      order by received_at desc
      limit $2`,
    [input.organizationId, sampleSize],
  );
  const storage = getDocumentStorage();
  const failures: StorageVerificationResult["failures"][number][] = [];
  let ok = 0;
  for (const row of rows as Record<string, unknown>[]) {
    const documentId = row.id as string;
    const evidenceId = row.evidence_id as string;
    try {
      const bytes = await storage.get(row.storage_key as string);
      const actualSha = sha256Hex(bytes);
      if (actualSha !== (row.sha256 as string).trim()) {
        failures.push({
          documentId,
          evidenceId,
          reason: `sha256 w magazynie (${actualSha.slice(0, 12)}…) różni się od bazy (${(row.sha256 as string).trim().slice(0, 12)}…)`,
        });
      } else if (
        row.size_bytes !== null &&
        Number(row.size_bytes) !== bytes.byteLength
      ) {
        failures.push({
          documentId,
          evidenceId,
          reason: `rozmiar w magazynie ${bytes.byteLength} B różni się od bazy ${row.size_bytes} B`,
        });
      } else {
        ok += 1;
      }
    } catch (error) {
      failures.push({
        documentId,
        evidenceId,
        reason:
          error instanceof Error
            ? error.message.slice(0, 200)
            : "nieznany błąd odczytu z magazynu",
      });
    }
  }
  return { checked: (rows as unknown[]).length, ok, failures };
}

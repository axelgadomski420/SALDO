#!/usr/bin/env node
/**
 * SALDO database migration runner (docs/MIGRATIONS.md).
 *
 *   npm run db:migrate                 apply pending migrations
 *   npm run db:migrate -- --dry-run    print the plan, write nothing
 *   npm run db:migrate -- --baseline   stamp 0001 on a database that was
 *                                      created from the old db/schema.sql
 *                                      (tables exist, no schema_migrations
 *                                      rows), then apply the rest
 *   npm run db:migrate:status          applied vs pending
 *   npm run db:migrate:verify          checksums + unknown applied versions
 *
 * Guarantees:
 *   - advisory lock: two runners never apply migrations concurrently;
 *   - one transaction per migration (unless the file starts with
 *     `-- saldo:no-transaction`, for DDL such as CREATE INDEX CONCURRENTLY);
 *   - sha256 checksum of every applied file is recorded and re-verified on
 *     every run — editing an applied migration is a hard refusal;
 *   - a database that already has SALDO tables but no migration history is
 *     refused without the explicit --baseline flag.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

export const MIGRATIONS_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "db",
  "migrations",
);
const LOCK_KEY = "saldo_schema_migrations";
const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export class MigrationError extends Error {}

export function checksumOf(sql) {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

export async function loadMigrations(dir = MIGRATIONS_DIR) {
  const entries = await readdir(dir);
  const migrations = [];
  const seen = new Map();
  for (const entry of entries.sort()) {
    if (!entry.endsWith(".sql")) continue;
    const match = FILE_PATTERN.exec(entry);
    if (!match) {
      throw new MigrationError(
        `Nieprawidłowa nazwa pliku migracji: ${entry} (oczekiwano NNNN_nazwa.sql).`,
      );
    }
    const version = Number(match[1]);
    if (seen.has(version)) {
      throw new MigrationError(
        `Zduplikowana wersja migracji ${match[1]}: ${seen.get(version)} i ${entry}.`,
      );
    }
    seen.set(version, entry);
    const sql = await readFile(path.join(dir, entry), "utf8");
    migrations.push({
      version,
      name: match[2],
      file: entry,
      sql,
      checksum: checksumOf(sql),
      transactional: !/^\s*--\s*saldo:no-transaction\b/m.test(sql.slice(0, 512)),
    });
  }
  migrations.sort((a, b) => a.version - b.version);
  if (migrations.length === 0) {
    throw new MigrationError(`Brak plików migracji w ${dir}.`);
  }
  return migrations;
}

/**
 * Pure planning: given applied rows ({version, name, checksum}) and the
 * migration files, decide what is pending and what is broken. Throws on
 * checksum mismatch or an applied version whose file disappeared.
 */
export function planMigrations(applied, migrations) {
  const byVersion = new Map(migrations.map((m) => [m.version, m]));
  for (const row of applied) {
    const file = byVersion.get(row.version);
    if (!file) {
      throw new MigrationError(
        `Migracja ${String(row.version).padStart(4, "0")}_${row.name} jest zastosowana w bazie, ale jej plik zniknął z repozytorium. Przywróć plik — historia migracji jest niezmienna.`,
      );
    }
    if (file.checksum !== row.checksum) {
      throw new MigrationError(
        `Checksum migracji ${file.file} nie zgadza się z zastosowaną wersją (plik: ${file.checksum.slice(0, 12)}…, baza: ${String(row.checksum).slice(0, 12)}…). Zastosowanych migracji nie wolno edytować — dodaj nową migrację korygującą.`,
      );
    }
  }
  const appliedVersions = new Set(applied.map((r) => r.version));
  return {
    applied: migrations.filter((m) => appliedVersions.has(m.version)),
    pending: migrations.filter((m) => !appliedVersions.has(m.version)),
  };
}

async function readApplied(client) {
  const { rows: reg } = await client.query(
    "select to_regclass('public.schema_migrations') as reg",
  );
  if (!reg[0].reg) return null;
  const { rows } = await client.query(
    "select version, name, checksum from schema_migrations order by version",
  );
  return rows;
}

async function hasSaldoTables(client) {
  const { rows } = await client.query(
    "select to_regclass('public.organizations') as reg",
  );
  return rows[0].reg !== null;
}

const CREATE_TABLE = `create table if not exists schema_migrations (
  version integer primary key,
  name text not null,
  checksum char(64) not null,
  applied_at timestamptz not null default now(),
  execution_ms integer not null
)`;

/**
 * Apply pending migrations on an already-connected pg client.
 * Returns { appliedNow: [...files], stampedBaseline: boolean, pending }.
 */
export async function runMigrations(client, options = {}) {
  const {
    migrationsDir = MIGRATIONS_DIR,
    dryRun = false,
    baseline = false,
    log = () => {},
  } = options;
  const migrations = await loadMigrations(migrationsDir);

  await client.query("select pg_advisory_lock(hashtext($1))", [LOCK_KEY]);
  try {
    let applied = await readApplied(client);
    const tablesExist = await hasSaldoTables(client);
    let stampedBaseline = false;

    if ((applied === null || applied.length === 0) && tablesExist) {
      if (!baseline) {
        throw new MigrationError(
          "Baza zawiera już tabele SALDO, ale nie ma historii migracji. " +
            "Jeśli powstała ze starego db/schema.sql, uruchom raz: " +
            "npm run db:migrate -- --baseline (oznaczy 0001 jako zastosowaną " +
            "bez wykonywania i zastosuje pozostałe migracje).",
        );
      }
      const first = migrations[0];
      log(
        `baseline: oznaczam ${first.file} jako zastosowaną (bez wykonywania)`,
      );
      if (!dryRun) {
        await client.query(CREATE_TABLE);
        await client.query(
          "insert into schema_migrations (version, name, checksum, execution_ms) values ($1, $2, $3, 0)",
          [first.version, first.name, first.checksum],
        );
      }
      stampedBaseline = true;
      applied = [
        { version: first.version, name: first.name, checksum: first.checksum },
      ];
    }

    const plan = planMigrations(applied ?? [], migrations);
    if (dryRun) {
      for (const m of plan.pending) log(`dry-run: zastosowałbym ${m.file}`);
      if (plan.pending.length === 0) log("dry-run: brak oczekujących migracji");
      return { appliedNow: [], stampedBaseline, pending: plan.pending };
    }

    await client.query(CREATE_TABLE);
    const appliedNow = [];
    for (const migration of plan.pending) {
      const started = Date.now();
      if (migration.transactional) await client.query("begin");
      try {
        await client.query(migration.sql);
        const executionMs = Date.now() - started;
        await client.query(
          "insert into schema_migrations (version, name, checksum, execution_ms) values ($1, $2, $3, $4)",
          [migration.version, migration.name, migration.checksum, executionMs],
        );
        if (migration.transactional) await client.query("commit");
        log(`zastosowano ${migration.file} (${executionMs} ms)`);
        appliedNow.push(migration.file);
      } catch (error) {
        if (migration.transactional) {
          await client.query("rollback").catch(() => {});
        }
        throw new MigrationError(
          `Migracja ${migration.file} nie powiodła się i została wycofana: ${error.message}`,
        );
      }
    }
    if (appliedNow.length === 0) log("brak oczekujących migracji — baza aktualna");
    return { appliedNow, stampedBaseline, pending: [] };
  } finally {
    await client
      .query("select pg_advisory_unlock(hashtext($1))", [LOCK_KEY])
      .catch(() => {});
  }
}

export async function migrationStatus(client, options = {}) {
  const migrations = await loadMigrations(options.migrationsDir ?? MIGRATIONS_DIR);
  const applied = (await readApplied(client)) ?? [];
  const plan = planMigrations(applied, migrations);
  return {
    applied: plan.applied.map((m) => m.file),
    pending: plan.pending.map((m) => m.file),
    currentVersion:
      plan.applied.length > 0
        ? plan.applied[plan.applied.length - 1].version
        : null,
  };
}

async function main(argv) {
  const command = argv.find((a) => !a.startsWith("--")) ?? "apply";
  const dryRun = argv.includes("--dry-run");
  const baseline = argv.includes("--baseline");
  if (!["apply", "status", "verify"].includes(command)) {
    console.error(`Nieznana komenda: ${command} (apply | status | verify)`);
    process.exitCode = 2;
    return;
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error(
      "Brak DATABASE_URL. Ustaw adres bazy, np. DATABASE_URL=postgres://… npm run db:migrate",
    );
    process.exitCode = 2;
    return;
  }
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    if (command === "apply") {
      await runMigrations(client, {
        dryRun,
        baseline,
        log: (line) => console.log(line),
      });
    } else {
      const status = await migrationStatus(client);
      if (command === "verify") {
        console.log(
          `verify OK: ${status.applied.length} zastosowanych, ${status.pending.length} oczekujących, wersja schematu: ${status.currentVersion ?? "brak"}`,
        );
      } else {
        for (const file of status.applied) console.log(`applied  ${file}`);
        for (const file of status.pending) console.log(`pending  ${file}`);
        console.log(
          `wersja schematu: ${status.currentVersion ?? "brak (nie zastosowano żadnej migracji)"}`,
        );
      }
    }
  } finally {
    await client.end().catch(() => {});
  }
}

const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof MigrationError ? error.message : error);
    process.exitCode = 1;
  });
}

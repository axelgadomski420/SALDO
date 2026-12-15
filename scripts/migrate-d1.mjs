#!/usr/bin/env node
/**
 * Runner migracji Cloudflare D1 dla SALDO (docs/D1_PORT.md).
 *
 *   node scripts/migrate-d1.mjs apply --local <plik.sqlite>   lokalna baza
 *   node scripts/migrate-d1.mjs status --local <plik.sqlite>
 *   node scripts/migrate-d1.mjs apply --remote               przez wrangler
 *     (wymaga: wrangler d1 create saldo + database_id w wrangler.jsonc)
 *
 * Migracje żyją w db/d1/ (schemat bazowy generuje scripts/gen-d1-schema.mjs
 * ze zmigrowanego PostgreSQL). Runner zapisuje zastosowane wersje w tabeli
 * saldo_d1_migrations z sumą SHA-256 pliku — jak runner PG, edycja
 * zastosowanej migracji jest twardą odmową.
 *
 * Baza produkcyjna startuje PUSTA: żadnych kont szkoleniowych ani danych
 * demo (decyzja właściciela 2026-12-15) — konta tworzy rejestracja.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS_DIR = path.join(ROOT, "db", "d1");
const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export function checksumOf(sql) {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

export async function loadD1Migrations(dir = MIGRATIONS_DIR) {
  const entries = (await readdir(dir)).sort();
  const migrations = [];
  for (const entry of entries) {
    if (!entry.endsWith(".sql")) continue;
    const match = FILE_PATTERN.exec(entry);
    if (!match) throw new Error(`Nieprawidłowa nazwa migracji D1: ${entry}`);
    const sql = await readFile(path.join(dir, entry), "utf8");
    migrations.push({
      version: Number(match[1]),
      name: match[2],
      file: entry,
      sql,
      checksum: checksumOf(sql),
    });
  }
  if (migrations.length === 0) throw new Error(`Brak migracji D1 w ${dir}.`);
  return migrations;
}

/** Dzieli plik SQL na instrukcje (literały '...' są bezpieczne). */
export function splitStatements(sql) {
  const statements = [];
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

const TRACKING_DDL = `CREATE TABLE IF NOT EXISTS saldo_d1_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
)`;

/**
 * Stosuje migracje na wiązaniu D1 (interfejs z src/server/db/d1binding.ts).
 * Każda migracja idzie jednym batch() — atomowo, jak transakcja w PG.
 */
export async function applyD1Migrations(db, migrations) {
  await db.exec(TRACKING_DDL);
  const { results } = await db
    .prepare("select version, checksum from saldo_d1_migrations order by version")
    .all();
  const applied = new Map(results.map((r) => [Number(r.version), String(r.checksum)]));
  const done = [];
  for (const migration of migrations) {
    const existing = applied.get(migration.version);
    if (existing) {
      if (existing !== migration.checksum) {
        throw new Error(
          `Migracja D1 ${migration.file} zmieniła się po zastosowaniu (checksum) — odmowa.`,
        );
      }
      continue;
    }
    const statements = splitStatements(migration.sql).filter(
      (s) => !/^pragma\b/i.test(s),
    );
    const batch = statements.map((s) => db.prepare(s));
    batch.push(
      db
        .prepare(
          "insert into saldo_d1_migrations (version, name, checksum) values (?, ?, ?)",
        )
        .bind(migration.version, migration.name, migration.checksum),
    );
    await db.batch(batch);
    done.push(migration.file);
  }
  return done;
}

async function main() {
  const [command, mode, target] = process.argv.slice(2);
  if (!command || !mode) {
    console.error(
      "Użycie: migrate-d1.mjs <apply|status> <--local plik.sqlite | --remote>",
    );
    process.exit(1);
  }
  const migrations = await loadD1Migrations();

  if (mode === "--local") {
    if (!target) throw new Error("--local wymaga ścieżki pliku bazy.");
    const { DatabaseSync } = await import("node:sqlite");
    const raw = new DatabaseSync(target);
    raw.exec("PRAGMA foreign_keys = ON");
    // Minimalne wiązanie o kształcie D1 na node:sqlite (jak
    // src/server/db/d1binding.ts, ale bez zależności od TS).
    const makeStatement = (sql, values = []) => ({
      bind(...v) {
        return makeStatement(sql, v);
      },
      async all() {
        const stmt = raw.prepare(sql);
        const rows = stmt.all(...values).map((r) => ({ ...r }));
        return { results: rows, meta: { changes: 0, last_row_id: 0 } };
      },
      runSync() {
        raw.prepare(sql).run(...values);
      },
    });
    const db = {
      prepare: (sql) => makeStatement(sql),
      async batch(statements) {
        raw.exec("BEGIN");
        try {
          for (const st of statements) st.runSync();
          raw.exec("COMMIT");
        } catch (error) {
          raw.exec("ROLLBACK");
          throw error;
        }
        return [];
      },
      async exec(sql) {
        raw.exec(sql);
        return { count: 0 };
      },
      close: () => raw.close(),
    };
    try {
      if (command === "apply") {
        const done = await applyD1Migrations(db, migrations);
        console.log(
          done.length
            ? `Zastosowano migracje D1: ${done.join(", ")}`
            : "Migracje D1 aktualne — nic do zastosowania.",
        );
      } else {
        const { results } = await db
          .prepare("select version, name from saldo_d1_migrations order by version")
          .all()
          .catch(() => ({ results: [] }));
        const appliedVersions = new Set(results.map((r) => Number(r.version)));
        for (const m of migrations) {
          console.log(
            `${appliedVersions.has(m.version) ? "zastosowana" : "oczekująca "} ${m.file}`,
          );
        }
      }
    } finally {
      db.close();
    }
    return;
  }

  if (mode === "--remote") {
    // Zdalnie: pliki SQL idą przez `wrangler d1 execute --remote --file`,
    // a tabela śledząca jest tworzona pierwszym wywołaniem.
    for (const migration of migrations) {
      const check = spawnSync(
        "npx",
        [
          "wrangler", "d1", "execute", "saldo", "--remote",
          "--command", `select version from saldo_d1_migrations where version = ${migration.version}`,
          "--json",
        ],
        { cwd: ROOT, encoding: "utf8" },
      );
      const alreadyApplied =
        check.status === 0 && check.stdout.includes(`"version": ${migration.version}`);
      if (alreadyApplied) {
        console.log(`Migracja D1 już zastosowana: ${migration.file}`);
        continue;
      }
      const createTracking = spawnSync(
        "npx",
        ["wrangler", "d1", "execute", "saldo", "--remote", "--command", TRACKING_DDL],
        { cwd: ROOT, encoding: "utf8" },
      );
      if (createTracking.status !== 0) {
        throw new Error(
          `wrangler d1 execute (tabela śledząca) nie powiodło się: ${createTracking.stderr || createTracking.stdout}`,
        );
      }
      const apply = spawnSync(
        "npx",
        [
          "wrangler", "d1", "execute", "saldo", "--remote",
          "--file", path.join("db", "d1", migration.file),
        ],
        { cwd: ROOT, encoding: "utf8" },
      );
      if (apply.status !== 0) {
        throw new Error(
          `wrangler d1 execute (${migration.file}) nie powiodło się: ${apply.stderr || apply.stdout}`,
        );
      }
      const stamp = spawnSync(
        "npx",
        [
          "wrangler", "d1", "execute", "saldo", "--remote",
          "--command",
          `insert into saldo_d1_migrations (version, name, checksum) values (${migration.version}, '${migration.name}', '${migration.checksum}')`,
        ],
        { cwd: ROOT, encoding: "utf8" },
      );
      if (stamp.status !== 0) {
        throw new Error(
          `wrangler d1 execute (zapis wersji ${migration.file}) nie powiodło się: ${stamp.stderr || stamp.stdout}`,
        );
      }
      console.log(`Zastosowano migrację D1: ${migration.file}`);
    }
    return;
  }

  throw new Error(`Nieznany tryb: ${mode}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

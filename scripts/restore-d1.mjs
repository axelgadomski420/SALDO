#!/usr/bin/env node
/**
 * SALDO — odtworzenie logicznego backupu D1 (format saldo-d1-sql-v1)
 * do lokalnej bazy SQLite o kształcie D1. Runbook: docs/BACKUP_RESTORE.md.
 *
 *   node scripts/restore-d1.mjs --dump <plik.sql> --local <świeża-baza.sqlite> [--force]
 *
 * Gdy plik jest zaszyfrowany (magia SALDOBK1), skrypt odszyfrowuje go
 * kluczem BACKUP_ENCRYPTION_KEY z env. Baza docelowa musi być pusta
 * (świeży plik), chyba że operator świadomie poda --force. Po
 * odtworzeniu skrypt wypisuje liczby wierszy per tabela do weryfikacji
 * względem raportu backupu.
 *
 * Zdalne odtworzenie na prawdziwe D1: wgraj ten sam plik SQL przez
 * `wrangler d1 execute saldo --remote --file <plik.sql>` na NOWĄ bazę
 * i porównaj liczby tabel/wierszy z raportem poniżej (runbook).
 */
import { readFile } from "node:fs/promises";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";

// D1Pool importuje współpracowników bezrozszerzeniowo (styl Next) —
// plain Node potrzebuje tego samego hooka resolve, którego używają
// testy usług (tests/helpers/ts-path-alias.mjs). Importy modułów src
// idą więc dynamicznie, po rejestracji.
register("../tests/helpers/ts-path-alias.mjs", import.meta.url);
const { D1Pool } = await import("../src/server/db/d1pool.ts");
const { backupEncryptionKey, decryptBackup, restoreD1Backup } = await import(
  "../src/server/backup/service.ts"
);

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const dumpPath = arg("--dump");
const targetPath = arg("--local");
if (!dumpPath || !targetPath) {
  console.error(
    "Użycie: node scripts/restore-d1.mjs --dump <plik.sql> --local <baza.sqlite> [--force]",
  );
  process.exit(2);
}

/** Minimalne wiązanie D1 na node:sqlite (jak scripts/migrate-d1.mjs). */
function localD1(filename) {
  const raw = new DatabaseSync(filename);
  raw.exec("PRAGMA foreign_keys = ON");
  const makeStatement = (sql, values = []) => ({
    bind(...v) {
      return makeStatement(sql, v);
    },
    async all() {
      const stmt = raw.prepare(sql);
      const trimmed = sql.trimStart().toLowerCase();
      const isQuery =
        trimmed.startsWith("select") ||
        trimmed.startsWith("with") ||
        trimmed.startsWith("pragma") ||
        /\breturning\b/.test(trimmed);
      if (isQuery) {
        const rows = stmt.all(...values).map((r) => ({ ...r }));
        return { results: rows, meta: { changes: 0, last_row_id: 0 } };
      }
      const info = stmt.run(...values);
      return {
        results: [],
        meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) },
      };
    },
    async run() {
      return this.all();
    },
    async first() {
      const { results } = await this.all();
      return results[0] ?? null;
    },
  });
  return {
    prepare: (sql) => makeStatement(sql),
    async batch(statements) {
      raw.exec("BEGIN");
      try {
        const out = [];
        for (const st of statements) out.push(await st.run());
        raw.exec("COMMIT");
        return out;
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    },
    async exec(sql) {
      raw.exec(sql);
      return { count: 0 };
    },
    close: () => raw.close(),
  };
}

try {
  let dump = await readFile(dumpPath);
  if (dump.subarray(0, 8).toString("utf8") === "SALDOBK1") {
    const key = backupEncryptionKey(process.env);
    if (!key) {
      throw new Error(
        "Backup jest zaszyfrowany, a brak BACKUP_ENCRYPTION_KEY w env — odtworzenie wstrzymane.",
      );
    }
    dump = decryptBackup(dump, key);
    console.log("Odszyfrowano backup kluczem BACKUP_ENCRYPTION_KEY.");
  }
  const db = localD1(targetPath);
  try {
    const pool = new D1Pool(db);
    const result = await restoreD1Backup(pool, dump, {
      force: process.argv.includes("--force"),
    });
    console.log(
      `Odtworzono backup D1 do ${targetPath}: ${result.statementsApplied} instrukcji, ` +
        `${result.tableCount} tabel, ${result.totalRows} wierszy.`,
    );
    for (const table of result.tables) {
      console.log(`  ${table.name}: ${table.rowCount}`);
    }
  } finally {
    db.close();
  }
} catch (error) {
  console.error(`Odtworzenie D1 NIE powiodło się: ${error.message}`);
  process.exit(1);
}

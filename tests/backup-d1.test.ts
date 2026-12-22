import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

register("./helpers/ts-path-alias.mjs", import.meta.url);

/**
 * Backup świadomy D1 (docs/BACKUP_RESTORE.md): eksport logiczny przez
 * D1Pool → zapis do celu lokalnego z manifestem → odtworzenie do ŚWIEŻEJ
 * bazy → porównanie liczby tabel, liczb wierszy i checksum zawartości.
 * Baza źródłowa powstaje z prawdziwych migracji db/d1 (runner
 * scripts/migrate-d1.mjs), jak na produkcji.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
const { createLocalD1Database } = await import("../src/server/db/d1binding.ts");
const { D1Pool } = await import("../src/server/db/d1pool.ts");
const backup = await import("../src/server/backup/service.ts");
const { loadD1Migrations, applyD1Migrations } = await import(
  // @ts-expect-error plain-JS runner migracji D1
  "../scripts/migrate-d1.mjs"
);

type AnyPool = any;

async function migratedDb() {
  const db = await createLocalD1Database();
  const migrations = await loadD1Migrations();
  await applyD1Migrations(db, migrations);
  return db;
}

function normalize(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    return { blobHex: Buffer.from(value).toString("hex") };
  }
  if (value instanceof ArrayBuffer) {
    return { blobHex: Buffer.from(new Uint8Array(value)).toString("hex") };
  }
  if (typeof value === "bigint") return value.toString();
  return value;
}

/** Checksum zawartości tabeli: sha256 po wierszach w kolejności rowid. */
async function tableChecksum(pool: AnyPool, table: string): Promise<string> {
  const rows = await pool.rawAll(
    `select * from "${table.replace(/"/g, '""')}" order by rowid`,
  );
  const hash = createHash("sha256");
  for (const row of rows) {
    hash.update(
      JSON.stringify(Object.values(row as Record<string, unknown>).map(normalize)),
    );
    hash.update("\n");
  }
  return hash.digest("hex");
}

test("backup D1: eksport → zapis z manifestem → odtworzenie do świeżej bazy odtwarza zawartość", async () => {
  const sourceDb = await migratedDb();
  const source = new D1Pool(sourceDb) as AnyPool;
  try {
    // Przykładowe dane: tekst z apostrofem i polskimi znakami, NULL,
    // liczba, blob — czyli przypadki brzegowe escapowania literałów.
    await source.rawRun(
      "insert into users (id, email, display_name) values (?, ?, ?)",
      ["u-backup-1", "anna.o'brien@example.pl", "Anna Łódź — test 'cytat'"],
    );
    await source.rawRun(
      "insert into users (id, email, display_name) values (?, ?, ?)",
      ["u-backup-2", "drugi@example.pl", "Drugi Użytkownik"],
    );
    await source.rawRun(
      "insert into organizations (id, kind, legal_name, tax_regime, nip) values (?, ?, ?, ?, ?)",
      ["o-backup-1", "company", "Firma Testowa sp. z o.o.", "general", null],
    );
    await source.rawRun(
      "insert into backup_runs (id, status, trigger, target_kind) values (?, 'done', 'test', 'local')",
      ["historyczna-kopia"],
    );
    // Tabela stagingowa deploy_* NIE może trafić do backupu.
    await sourceDb.exec(
      "CREATE TABLE deploy_staging_probe (id INTEGER); INSERT INTO deploy_staging_probe VALUES (1);",
    );

    const countsBefore = await backup.d1TableCounts(source);
    assert.ok(countsBefore.length > 50, "migracje D1 tworzą pełny schemat");
    assert.ok(!countsBefore.some((t: any) => t.name.startsWith("deploy_")));
    const tableTotal = countsBefore.length;

    const targetDir = await mkdtemp(path.join(tmpdir(), "saldo-backup-d1-"));
    try {
      const result = await backup.runDatabaseBackup({
        pool: source,
        trigger: "test",
        env: {
          SALDO_DB_BACKEND: "d1",
          BACKUP_TARGET: "local",
          BACKUP_LOCAL_DIR: targetDir,
        } as NodeJS.ProcessEnv,
      });
      assert.equal(result.format, "sqlite-sql");
      assert.equal(result.targetKind, "local");
      const expectedVersion = Math.max(
        ...(await loadD1Migrations()).map((m: any) => m.version),
      );
      assert.equal(result.migrationVersion, expectedVersion);
      assert.equal(result.tableCount, tableTotal);
      assert.ok(result.dumpSizeBytes > 1000);

      // Manifest na dysku: format sqlite-sql, checksumy spójne.
      const manifest = JSON.parse(
        await readFile(path.join(targetDir, result.manifestKey), "utf8"),
      );
      assert.equal(manifest.dumpFormat, "sqlite-sql");
      assert.equal(manifest.databaseName, "saldo-d1");
      assert.equal(manifest.tableCount, tableTotal);

      // Liczby wierszy źródła PO przebiegu: sam przebieg dopisuje wiersz
      // 'running' do backup_runs PRZED eksportem, więc dump zawiera go
      // w stanie z chwili eksportu — liczby wierszy muszą się zgadzać
      // z tym stanem, a nie ze stanem sprzed przebiegu.
      const countsSource = await backup.d1TableCounts(source);

      const dumpText = await readFile(
        path.join(targetDir, result.dumpKey),
        "utf8",
      );
      assert.match(dumpText, /saldo-d1-sql-v1/);
      assert.ok(!dumpText.includes("deploy_staging_probe"));
      assert.ok(dumpText.includes("Anna Łódź"));

      // Przebieg zapisany w backup_runs źródła jako done.
      const runs = await source.rawAll(
        "select status, dump_key from backup_runs where id = ?",
        [result.runId],
      );
      assert.equal(runs.length, 1);
      assert.equal(runs[0].status, "done");

      // Odtworzenie do ŚWIEŻEJ bazy i porównanie.
      const targetDb = await createLocalD1Database();
      const target = new D1Pool(targetDb) as AnyPool;
      try {
        const restored = await backup.restoreD1Backup(target, dumpText);
        assert.equal(restored.tableCount, tableTotal);
        const countsAfter = await backup.d1TableCounts(target);
        assert.deepEqual(countsAfter, countsSource);
        assert.equal(
          restored.totalRows,
          countsSource.reduce((s: number, t: any) => s + t.rowCount, 0),
        );
        // Checksumy treści: bez backup_runs — jej wiersz przebiegu ma
        // w dumpie status 'running' (stan z eksportu), a w źródle 'done'.
        for (const table of ["users", "organizations"]) {
          assert.equal(
            await tableChecksum(target, table),
            await tableChecksum(source, table),
            `checksum tabeli ${table}`,
          );
        }
        const user = await target.rawAll(
          "select display_name from users where id = 'u-backup-1'",
        );
        assert.equal(user[0].display_name, "Anna Łódź — test 'cytat'");
        // Ponowne odtworzenie na niepustą bazę bez force = twarda odmowa.
        await assert.rejects(
          () => backup.restoreD1Backup(target, dumpText),
          /zawiera już .* tabel/,
        );
      } finally {
        targetDb.close();
      }
    } finally {
      await rm(targetDir, { recursive: true, force: true });
    }
  } finally {
    sourceDb.close();
  }
});

test("backup D1: wewnętrzna tabela Cloudflare _cf_KV jest poza eksportem i nie blokuje odtworzenia", async () => {
  // Każda prawdziwa baza D1 zawiera `_cf_KV` (WITHOUT ROWID), a binding
  // Workers odmawia jej odczytu: D1_ERROR SQLITE_AUTH. Eksport padał na
  // niej jako pierwszej alfabetycznie tabeli (produkcja 2026-12-22).
  // Tu odtwarzamy jej obecność; eksport ma ją pominąć, a odtworzenie do
  // bazy, która ma TYLKO _cf_KV, nie może żądać flagi force.
  const sourceDb = await migratedDb();
  const source = new D1Pool(sourceDb) as AnyPool;
  try {
    await sourceDb.exec(
      "CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB) WITHOUT ROWID; INSERT INTO _cf_KV VALUES ('k', x'01');",
    );
    const counts = await backup.d1TableCounts(source);
    assert.ok(!counts.some((t: any) => t.name.startsWith("_cf_")));

    const targetDir = await mkdtemp(path.join(tmpdir(), "saldo-backup-cfkv-"));
    try {
      const result = await backup.runDatabaseBackup({
        pool: source,
        trigger: "test",
        env: {
          SALDO_DB_BACKEND: "d1",
          BACKUP_TARGET: "local",
          BACKUP_LOCAL_DIR: targetDir,
        } as NodeJS.ProcessEnv,
      });
      const dumpText = await readFile(
        path.join(targetDir, result.dumpKey),
        "utf8",
      );
      assert.ok(!dumpText.includes("_cf_KV"));

      const targetDb = await createLocalD1Database();
      const target = new D1Pool(targetDb) as AnyPool;
      try {
        await targetDb.exec(
          "CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB) WITHOUT ROWID;",
        );
        const restored = await backup.restoreD1Backup(target, dumpText);
        assert.equal(restored.tableCount, counts.length);
      } finally {
        targetDb.close();
      }
    } finally {
      await rm(targetDir, { recursive: true, force: true });
    }
  } finally {
    sourceDb.close();
  }
});

test("backup D1: brak DATABASE_URL bez adaptera D1 nadal jest uczciwym błędem blocked", async () => {
  await assert.rejects(
    () =>
      backup.runDatabaseBackup({
        pool: null,
        trigger: "test",
        env: {} as NodeJS.ProcessEnv,
      }),
    /Brak DATABASE_URL/,
  );
});

test("backup D1: sqliteLiteral escapuje tekst, blob i liczby", () => {
  assert.equal(backup.sqliteLiteral("o'brien"), "'o''brien'");
  assert.equal(backup.sqliteLiteral(null), "NULL");
  assert.equal(backup.sqliteLiteral(42.5), "42.5");
  assert.equal(
    backup.sqliteLiteral(new Uint8Array([0xde, 0xad])),
    "X'dead'",
  );
  assert.throws(() => backup.sqliteLiteral(Number.NaN), /reprezentacji/);
});

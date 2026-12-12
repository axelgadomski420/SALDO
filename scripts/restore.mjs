#!/usr/bin/env node
/**
 * SALDO database restore (P0-3) — runbook: docs/BACKUP_RESTORE.md.
 *
 *   node scripts/restore.mjs --manifest <manifestKey> \
 *     --target-url postgres://…/saldo_restore \
 *     --confirm-database saldo_restore
 *
 * Downloads the manifest + dump from the backup target
 * (BACKUP_TARGET / BACKUP_S3_* / BACKUP_LOCAL_DIR), verifies both
 * SHA-256 checksums, decrypts when needed (BACKUP_ENCRYPTION_KEY) and
 * runs pg_restore --clean --single-transaction. Safety gates:
 *  - --confirm-database must name the target database exactly;
 *  - restoring over DATABASE_URL (production) additionally requires
 *    --allow-production;
 *  - a non-empty target requires --force-overwrite.
 * After restore it reports the schema migration version and row counts
 * so the operator can verify before switching traffic.
 */
import { createHash } from "node:crypto";
import {
  assertRestoreTarget,
  parseBackupManifest,
} from "../src/domain/backup.ts";
import {
  backupEncryptionKey,
  decryptBackup,
  pgRestoreFromBuffer,
  resolveBackupTarget,
} from "../src/server/backup/service.ts";

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
const flag = (name) => process.argv.includes(name);

const manifestKey = arg("--manifest");
const targetUrl = arg("--target-url") ?? process.env.RESTORE_DATABASE_URL;
if (!manifestKey || !targetUrl) {
  console.error(
    "Użycie: node scripts/restore.mjs --manifest <klucz manifestu> --target-url <url bazy docelowej> --confirm-database <nazwa bazy> [--force-overwrite] [--allow-production]",
  );
  process.exit(2);
}

const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");

try {
  const targetName = assertRestoreTarget({
    targetUrl,
    productionUrl: process.env.DATABASE_URL ?? null,
    confirmDatabase: arg("--confirm-database"),
    allowProduction: flag("--allow-production"),
  });

  const target = resolveBackupTarget(process.env);
  const manifest = parseBackupManifest(
    (await target.get(manifestKey)).toString("utf8"),
  );
  console.log(
    `Manifest: baza ${manifest.databaseName}, utworzony ${manifest.createdAt}, ` +
      `migracja ${manifest.migrationVersion ?? "?"}, tabel ${manifest.tableCount ?? "?"}, ` +
      `zaszyfrowany: ${manifest.encrypted ? "tak" : "nie"}`,
  );

  const stored = await target.get(manifest.dumpKey);
  if (sha256Hex(stored) !== manifest.storedSha256) {
    throw new Error(
      "Checksum pobranego obiektu nie zgadza się z manifestem — obiekt uszkodzony albo podmieniony. Odtworzenie wstrzymane.",
    );
  }
  let dump = stored;
  if (manifest.encrypted) {
    const key = backupEncryptionKey(process.env);
    if (!key) {
      throw new Error(
        "Backup jest zaszyfrowany, a brak BACKUP_ENCRYPTION_KEY. Klucz musi pochodzić z menedżera sekretów operatora (docs/BACKUP_RESTORE.md).",
      );
    }
    dump = decryptBackup(stored, key);
  }
  if (sha256Hex(dump) !== manifest.dumpSha256) {
    throw new Error(
      "Checksum archiwum pg_dump nie zgadza się z manifestem — odtworzenie wstrzymane.",
    );
  }
  console.log("Checksumy zweryfikowane (obiekt i archiwum).");

  const { default: pg } = await import("pg");
  const probe = new pg.Client({ connectionString: targetUrl });
  await probe.connect();
  try {
    const { rows } = await probe.query(
      "select count(*)::int as n from information_schema.tables where table_schema='public' and table_type='BASE TABLE'",
    );
    if (rows[0].n > 0 && !flag("--force-overwrite")) {
      throw new Error(
        `Baza docelowa „${targetName}” zawiera już ${rows[0].n} tabel. Odtworzenie je nadpisze (pg_restore --clean). Dodaj --force-overwrite, jeśli to świadoma decyzja.`,
      );
    }
  } finally {
    await probe.end().catch(() => undefined);
  }

  await pgRestoreFromBuffer({ databaseUrl: targetUrl, dump });
  console.log(`pg_restore zakończony na bazie „${targetName}”.`);

  const verify = new pg.Client({ connectionString: targetUrl });
  await verify.connect();
  try {
    const migrations = await verify
      .query("select max(version)::int as v from schema_migrations")
      .catch(() => ({ rows: [{ v: null }] }));
    const counts = await verify.query(
      `select (select count(*)::int from organizations) as organizations,
              (select count(*)::int from documents) as documents,
              (select count(*)::int from users) as users`,
    );
    console.log(
      `Weryfikacja po odtworzeniu: migracja ${migrations.rows[0].v ?? "brak"}, ` +
        `organizacji ${counts.rows[0].organizations}, dokumentów ${counts.rows[0].documents}, użytkowników ${counts.rows[0].users}.`,
    );
    console.log(
      "Następny krok: npm run db:migrate (dociągnięcie nowszych migracji) i smoke test aplikacji na odtworzonej bazie.",
    );
  } finally {
    await verify.end().catch(() => undefined);
  }
} catch (error) {
  console.error(`Odtworzenie NIE powiodło się: ${error.message}`);
  process.exit(1);
}

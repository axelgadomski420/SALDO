#!/usr/bin/env node
/**
 * SALDO database backup (P0-3).
 *
 *   DATABASE_URL=postgres://… npm run backup
 *
 * pg_dump custom format → optional AES-256-GCM (BACKUP_ENCRYPTION_KEY)
 * → backup target (BACKUP_TARGET=s3|local; S3 via BACKUP_S3_* / S3_*)
 * with a JSON manifest (checksums, migration version) and
 * daily/weekly/monthly retention pruning. See docs/BACKUP_RESTORE.md.
 * Requires pg_dump (postgresql-client) matching the server major
 * version, or PG_DUMP_PATH pointing at the binary.
 */
import { runDatabaseBackup } from "../src/server/backup/service.ts";

try {
  const result = await runDatabaseBackup({ trigger: "script" });
  console.log(
    `Backup OK: ${result.dumpKey} → ${result.target} ` +
      `(${result.storedSizeBytes} B${result.encrypted ? ", AES-256-GCM" : ""}, ` +
      `migracja ${result.migrationVersion ?? "?"}, tabel ${result.tableCount ?? "?"}, ` +
      `retencja: zachowano ${result.kept}, usunięto ${result.pruned})`,
  );
  console.log(`Manifest: ${result.manifestKey}`);
} catch (error) {
  console.error(`Backup NIE powiódł się: ${error.message}`);
  process.exit(1);
}

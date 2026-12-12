#!/usr/bin/env node
/**
 * Migrate document files from the local storage directory to S3 (P0-4).
 *
 *   S3_BUCKET=… S3_ACCESS_KEY_ID=… S3_SECRET_ACCESS_KEY=… \
 *   DOCUMENT_STORAGE_DIR=.data/documents \
 *   node scripts/migrate-documents-to-s3.mjs [--dry-run]
 *
 * Copies every local object under its existing tenant-scoped key,
 * verifying SHA-256 before and after the upload (the S3 read path
 * verifies the stored checksum again). Objects already present in S3
 * with a matching checksum are skipped, so the script is idempotent
 * and resumable. Local files are never deleted — remove them manually
 * after switching STORAGE_BACKEND=s3 and verifying the application.
 * Exit code is non-zero when any object failed.
 */
import { createHash } from "node:crypto";
import { LocalDocumentStorage } from "../src/server/documents/storage.ts";
import { S3Client, s3ConfigFromEnv } from "../src/server/storage/s3.ts";

const dryRun = process.argv.includes("--dry-run");
const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");

try {
  const local = new LocalDocumentStorage(process.env.DOCUMENT_STORAGE_DIR);
  const s3 = new S3Client(s3ConfigFromEnv(process.env, "S3"));
  const objects = await local.list();
  console.log(
    `Lokalnych obiektów: ${objects.length}${dryRun ? " (dry-run, bez zapisu)" : ""}`,
  );
  let copied = 0;
  let skipped = 0;
  const failures = [];
  for (const object of objects) {
    try {
      const bytes = await local.get(object.key);
      const sha256 = sha256Hex(bytes);
      const existing = await s3.head(object.key);
      if (existing && existing.sha256 === sha256) {
        skipped += 1;
        continue;
      }
      if (existing && existing.sha256 && existing.sha256 !== sha256) {
        failures.push(
          `${object.key}: obiekt istnieje w S3 z innym checksumem — nie nadpisano`,
        );
        continue;
      }
      if (!dryRun) {
        await s3.put(object.key, bytes);
        const verified = await s3.get(object.key);
        if (sha256Hex(verified) !== sha256) {
          failures.push(`${object.key}: checksum po zapisie niezgodny`);
          continue;
        }
      }
      copied += 1;
    } catch (error) {
      failures.push(`${object.key}: ${error.message}`);
    }
  }
  console.log(
    `Raport migracji: skopiowano ${copied}, pominięto (już w S3) ${skipped}, błędów ${failures.length}.`,
  );
  for (const failure of failures) console.error(`  BŁĄD ${failure}`);
  if (failures.length > 0) process.exit(1);
  console.log(
    dryRun
      ? "Dry-run czysty. Uruchom bez --dry-run, aby wykonać migrację."
      : "Migracja czysta. Ustaw STORAGE_BACKEND=s3, zrestartuj aplikację i zweryfikuj dokumenty przed usunięciem lokalnych plików.",
  );
} catch (error) {
  console.error(`Migracja dokumentów NIE powiodła się: ${error.message}`);
  process.exit(1);
}

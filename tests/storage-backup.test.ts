import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assertRestoreTarget,
  backupObjectKeys,
  buildBackupManifest,
  evaluateBackupAlert,
  parseBackupManifest,
  retentionFromEnv,
  selectRetention,
  type BackupEntry,
} from "../src/domain/backup.ts";
import { validateOperatorTaskKind } from "../src/domain/operator.ts";
import {
  decryptBackup,
  encryptBackup,
  resolveBackupTarget,
} from "../src/server/backup/service.ts";
import {
  LocalDocumentStorage,
  S3DocumentStorage,
  createDocumentStorage,
  storageBackendFromEnv,
} from "../src/server/documents/storage.ts";
import { S3Client, s3ConfigFromEnv } from "../src/server/storage/s3.ts";
import { sha256Hex, signRequest } from "../src/server/storage/sigv4.ts";
// @ts-expect-error plain-JS protocol fake for tests
import { createFakeS3 } from "./helpers/fake-s3.mjs";

const text = (value: string) => Buffer.from(value, "utf8");

test("sigv4: official AWS IAM test vector", () => {
  // AWS documentation example: ListUsers, 20150830T123600Z.
  const signed = signRequest({
    method: "GET",
    url: new URL(
      "https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08",
    ),
    headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
    payloadHash: sha256Hex(""),
    region: "us-east-1",
    service: "iam",
    credentials: {
      accessKeyId: "AKIDEXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
    },
    now: new Date("2015-08-30T12:36:00Z"),
  });
  assert.equal(
    signed.signature,
    "5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7",
  );
});

async function withFakeS3<T>(
  run: (endpoint: string, fake: ReturnType<typeof createFakeS3>) => Promise<T>,
): Promise<T> {
  const fake = createFakeS3({
    accessKeyId: "test-access",
    secretAccessKey: "test-secret",
  });
  const endpoint = await fake.listen();
  try {
    return await run(endpoint, fake);
  } finally {
    await fake.close();
  }
}

function fakeClient(endpoint: string, bucket = "saldo-docs"): S3Client {
  return new S3Client({
    bucket,
    region: "eu-central-1",
    credentials: { accessKeyId: "test-access", secretAccessKey: "test-secret" },
    endpoint,
    forcePathStyle: true,
  });
}

test("s3 client: put/get/head/list/delete roundtrip against protocol fake", async () => {
  await withFakeS3(async (endpoint) => {
    const client = fakeClient(endpoint);
    const key = "organizations/abc/documents/ab/abcdef.pdf";
    assert.equal(await client.exists(key), false);
    const { sha256 } = await client.put(key, text("%PDF-1.7 treść"));
    assert.equal(sha256, sha256Hex(text("%PDF-1.7 treść")));
    assert.equal(await client.exists(key), true);
    const head = await client.head(key);
    assert.equal(head?.sha256, sha256);
    assert.equal((await client.get(key)).toString("utf8"), "%PDF-1.7 treść");
    const listed = await client.list("organizations/abc/");
    assert.deepEqual(listed.map((o) => o.key), [key]);
    await client.delete(key);
    assert.equal(await client.exists(key), false);
    await assert.rejects(() => client.get(key), /NoSuchKey/);
  });
});

test("s3 client: bad secret is rejected by signature verification", async () => {
  await withFakeS3(async (endpoint) => {
    const bad = new S3Client({
      bucket: "saldo-docs",
      region: "eu-central-1",
      credentials: { accessKeyId: "test-access", secretAccessKey: "wrong" },
      endpoint,
      forcePathStyle: true,
    });
    await assert.rejects(
      () => bad.put("organizations/x/documents/y.pdf", text("x")),
      /SignatureDoesNotMatch/,
    );
  });
});

test("s3 client: corrupted object fails checksum verification on read", async () => {
  await withFakeS3(async (endpoint, fake) => {
    const client = fakeClient(endpoint);
    await client.put("organizations/abc/documents/aa/x.pdf", text("oryginał"));
    fake.corrupt("saldo-docs", "organizations/abc/documents/aa/x.pdf");
    await assert.rejects(
      () => client.get("organizations/abc/documents/aa/x.pdf"),
      /Integralność obiektu S3 naruszona/,
    );
  });
});

test("s3 client: presigned URL works and TTL is clamped to 15 minutes", async () => {
  await withFakeS3(async (endpoint) => {
    const client = fakeClient(endpoint);
    await client.put("organizations/abc/documents/aa/x.pdf", text("dane"));
    const url = client.presignedGetUrl(
      "organizations/abc/documents/aa/x.pdf",
      86_400,
    );
    assert.match(url, /X-Amz-Expires=900/);
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "dane");
    const tampered = url.replace("x.pdf", "y.pdf");
    assert.equal((await fetch(tampered)).status, 403);
  });
});

test("s3 document storage: tenant keys, idempotent put, traversal rejected", async () => {
  await withFakeS3(async (endpoint) => {
    const storage = new S3DocumentStorage(fakeClient(endpoint));
    const key = "organizations/abc/documents/ab/hash.pdf";
    assert.equal(await storage.put(key, text("a")), true);
    assert.equal(await storage.put(key, text("a")), false);
    assert.equal((await storage.get(key)).toString(), "a");
    await assert.rejects(() => storage.put("../escape.pdf", text("x")));
    await assert.rejects(() => storage.get("organizations//x.pdf"));
    assert.match(storage.presignedGetUrl(key), /X-Amz-Signature=/);
  });
});

test("storage backend selection: s3 without config fails loudly, never local fallback", () => {
  assert.equal(storageBackendFromEnv({}), "local");
  assert.equal(storageBackendFromEnv({ STORAGE_BACKEND: "s3" }), "s3");
  assert.throws(
    () => storageBackendFromEnv({ STORAGE_BACKEND: "ftp" }),
    /nieznaną wartość/,
  );
  assert.throws(
    () => createDocumentStorage({ STORAGE_BACKEND: "s3" }),
    /brakuje zmiennych S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY/,
  );
  const s3 = createDocumentStorage({
    STORAGE_BACKEND: "s3",
    S3_BUCKET: "b",
    S3_ACCESS_KEY_ID: "k",
    S3_SECRET_ACCESS_KEY: "s",
    S3_ENDPOINT: "http://127.0.0.1:9000",
  });
  assert.ok(s3 instanceof S3DocumentStorage);
});

test("s3 config: backup namespace falls back to document settings", () => {
  const config = s3ConfigFromEnv(
    {
      S3_BUCKET: "docs",
      S3_ACCESS_KEY_ID: "k",
      S3_SECRET_ACCESS_KEY: "s",
      BACKUP_S3_BUCKET: "backups",
      BACKUP_S3_PREFIX: "/database/",
    },
    "BACKUP_S3",
  );
  assert.equal(config.bucket, "backups");
  assert.equal(config.prefix, "database");
  assert.equal(config.region, "eu-central-1");
});

test("local storage: head/list support the extended interface", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "saldo-storage-test-"));
  try {
    const storage = new LocalDocumentStorage(root);
    await storage.put("organizations/a/documents/x.pdf", text("12345"));
    assert.equal((await storage.head("organizations/a/documents/x.pdf"))?.sizeBytes, 5);
    assert.deepEqual(
      (await storage.list("organizations/a/")).map((o) => o.key),
      ["organizations/a/documents/x.pdf"],
    );
    assert.throws(() => storage.presignedGetUrl("x"), /tylko dla magazynu S3/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("backup manifest: build/parse roundtrip and rejection of junk", () => {
  const manifest = buildBackupManifest({
    createdAt: "2026-12-12T22:00:00.000Z",
    databaseName: "saldo",
    migrationVersion: 3,
    tableCount: 54,
    dumpKey: "database/2026/12/12/saldo-x.dump",
    dumpSha256: "a".repeat(64),
    dumpSizeBytes: 123,
    encrypted: false,
    storedSha256: "a".repeat(64),
    storedSizeBytes: 123,
    trigger: "test",
  });
  assert.deepEqual(parseBackupManifest(JSON.stringify(manifest)), manifest);
  assert.throws(() => parseBackupManifest("{}"), /nieznany format/);
  assert.throws(() => parseBackupManifest("nie-json"), /poprawnym JSON/);
  const keys = backupObjectKeys(
    new Date("2026-12-12T22:00:00Z"),
    "12345678-aaaa-bbbb-cccc-dddddddddddd",
    true,
  );
  assert.match(keys.dumpKey, /^database\/2026\/12\/12\/saldo-.*\.dump\.enc$/);
  assert.match(keys.manifestKey, /\.manifest\.json$/);
});

test("backup retention: daily/weekly/monthly union, newest always kept", () => {
  const entries: BackupEntry[] = [];
  // 40 consecutive days ending 2026-12-12.
  for (let i = 0; i < 40; i += 1) {
    const date = new Date(Date.UTC(2026, 11, 12) - i * 86_400_000);
    entries.push({
      manifestKey: `m-${i}`,
      dumpKey: `d-${i}`,
      createdAt: date,
    });
  }
  const { keep, delete: remove } = selectRetention(entries, {
    daily: 7,
    weekly: 4,
    monthly: 6,
  });
  assert.ok(keep.some((e) => e.manifestKey === "m-0"));
  assert.ok(keep.length >= 7 && keep.length <= 7 + 4 + 6);
  assert.equal(keep.length + remove.length, 40);
  // Zeroed policy still keeps the newest copy.
  const zero = selectRetention(entries, { daily: 0, weekly: 0, monthly: 0 });
  assert.deepEqual(zero.keep.map((e) => e.manifestKey), ["m-0"]);
  assert.deepEqual(
    retentionFromEnv({ BACKUP_RETENTION_DAILY: "14" }),
    { daily: 14, weekly: 4, monthly: 6 },
  );
  // Several backups on the same day are all kept inside the daily
  // window — pruning never eats a same-day copy.
  const sameDay: BackupEntry[] = [0, 1, 2].map((i) => ({
    manifestKey: `same-${i}`,
    dumpKey: `same-d-${i}`,
    createdAt: new Date(Date.UTC(2026, 11, 12, 2 + i)),
  }));
  assert.equal(
    selectRetention(sameDay, { daily: 7, weekly: 4, monthly: 6 }).keep.length,
    3,
  );
});

test("backup alert: never / failed / stale / fresh", () => {
  const now = new Date("2026-12-12T22:00:00Z");
  assert.equal(
    evaluateBackupAlert({
      lastSuccessAt: null,
      lastRunStatus: null,
      lastRunError: null,
      now,
    })?.severity,
    "critical",
  );
  assert.match(
    evaluateBackupAlert({
      lastSuccessAt: new Date(now.getTime() - 3_600_000),
      lastRunStatus: "failed",
      lastRunError: "brak pg_dump",
      now,
    })?.text ?? "",
    /nie powiodła się.*brak pg_dump/,
  );
  assert.equal(
    evaluateBackupAlert({
      lastSuccessAt: new Date(now.getTime() - 30 * 3_600_000),
      lastRunStatus: "done",
      lastRunError: null,
      now,
    })?.severity,
    "warning",
  );
  assert.equal(
    evaluateBackupAlert({
      lastSuccessAt: new Date(now.getTime() - 3_600_000),
      lastRunStatus: "done",
      lastRunError: null,
      now,
    }),
    null,
  );
});

test("restore safety: confirmation and production gates", () => {
  const target = "postgres://u:p@db.example:5432/saldo_restore";
  assert.throws(
    () => assertRestoreTarget({ targetUrl: target }),
    /--confirm-database saldo_restore/,
  );
  assert.throws(
    () =>
      assertRestoreTarget({ targetUrl: target, confirmDatabase: "inna" }),
    /nie zgadza się/,
  );
  assert.equal(
    assertRestoreTarget({ targetUrl: target, confirmDatabase: "saldo_restore" }),
    "saldo_restore",
  );
  const production = "postgres://u:p@db.example:5432/saldo";
  assert.throws(
    () =>
      assertRestoreTarget({
        targetUrl: production,
        productionUrl: production,
        confirmDatabase: "saldo",
      }),
    /--allow-production/,
  );
  assert.equal(
    assertRestoreTarget({
      targetUrl: production,
      productionUrl: production,
      confirmDatabase: "saldo",
      allowProduction: true,
    }),
    "saldo",
  );
});

test("backup encryption: AES-256-GCM roundtrip, wrong key rejected", () => {
  const key = randomBytes(32);
  const encrypted = encryptBackup(text("pg_dump bytes"), key);
  assert.notEqual(encrypted.toString("utf8"), "pg_dump bytes");
  assert.equal(decryptBackup(encrypted, key).toString(), "pg_dump bytes");
  assert.throws(
    () => decryptBackup(encrypted, randomBytes(32)),
    /Nie udało się odszyfrować/,
  );
  assert.throws(() => decryptBackup(text("plain"), key), /nieznany format/);
});

test("backup target resolution: explicit local, s3 default with bucket, loud errors", () => {
  assert.equal(resolveBackupTarget({ BACKUP_TARGET: "local" }).kind, "local");
  assert.equal(
    resolveBackupTarget({
      S3_BUCKET: "b",
      S3_ACCESS_KEY_ID: "k",
      S3_SECRET_ACCESS_KEY: "s",
    }).kind,
    "s3",
  );
  assert.throws(
    () => resolveBackupTarget({ BACKUP_TARGET: "s3" }),
    /brakuje zmiennych/,
  );
  assert.throws(
    () => resolveBackupTarget({ BACKUP_TARGET: "ftp" }),
    /nieznaną wartość/,
  );
});

test("operator: backup-database and verify-storage are allow-listed", () => {
  assert.equal(validateOperatorTaskKind("backup-database").ok, true);
  assert.equal(validateOperatorTaskKind("verify-storage").ok, true);
  assert.equal(validateOperatorTaskKind("payment").ok, false);
});

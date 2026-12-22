import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { Pool } from "pg";

// @ts-expect-error plain .mjs module without type declarations
import { migrationStatus, runMigrations } from "../scripts/migrate.mjs";
import {
  DocStoreIntegrityError,
  docStoreShadowEnabled,
  reconstructVersion,
  shadowStoreDocument,
  verifyOrgJournal,
} from "../src/server/documents/docStoreShadow.ts";
import { LocalDocumentStorage } from "../src/server/documents/storage.ts";

/**
 * BRAMKA 1 CORE dla magazynu treści E1 (werdykt bramki 3, PROGRESS.md):
 * test integracyjny magazynu doc_store na PRAWDZIWYM PostgreSQL.
 *
 * Do tej pory magazyn był testowany wyłącznie na fałszywej puli
 * (tests/doc-store.test.ts — FakePool w pamięci), więc zgodność SQL-a
 * cienia z prawdziwym schematem po migracjach 0001–0064 nie była
 * udowodniona niczym. Ten plik zamyka tę lukę:
 *   1) migracje 0001–0064 aplikowane są prawdziwym runnerem SALDO
 *      (scripts/migrate.mjs: transakcja per migracja, checksumy,
 *      schema_migrations) na czystą, testową bazę PostgreSQL;
 *   2) zapis w cieniu idzie przez prawdziwe tabele doc_store_* na PG
 *      (żadnego mocka bazy) i prawdziwy LocalDocumentStorage na dysku;
 *   3) sprawdzane są: dedup wewnątrz organizacji, mała delta małej
 *      edycji, idempotencja duplikatu, izolacja między organizacjami,
 *      uczciwy status brak_tresci, weryfikacja łańcucha dziennika
 *      oraz wykrycie podmienionego bajtu kawałka przy odtworzeniu.
 *
 * Suita jest POMIJANA, gdy SALDO_DOC_STORE_TEST_DATABASE_URL nie jest
 * ustawione — domyślny `npm test` (bez bazy) zostaje zielony i uczciwie
 * raportuje pominięcie, tak jak tests/services-db.test.ts.
 *
 * Uruchomienie (baza testowa, lokalny PostgreSQL, 0 zł):
 *   SALDO_DOC_STORE_TEST_DATABASE_URL=postgres://saldo_test:saldo_test@127.0.0.1:54329/saldo_doc_store_test \
 *     node --experimental-transform-types --test tests/doc-store-pg.test.ts
 *
 * UWAGA: baza wskazana URL-em jest bazą TESTOWĄ — migracje aplikują się
 * na nią wprost, a wiersze testowe zostają w niej po przebiegu.
 */

const DB_URL = process.env.SALDO_DOC_STORE_TEST_DATABASE_URL;
const skipReason = DB_URL
  ? false
  : "SALDO_DOC_STORE_TEST_DATABASE_URL unset — doc-store PG integration tests skipped";
const opts = { skip: skipReason as string | false };

const enc = new TextEncoder();
const runId = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}`;

let pool: Pool;
let storage: LocalDocumentStorage;
let storageDir: string;
let orgA: string;
let orgB: string;
let docA1: string;
let docA2: string;
let docB1: string;
let docNoText: string;
let versionA1: string;
let versionA2: string;

/** Ten sam generator tekstu co w tests/doc-store.test.ts (deterministyczny). */
function sampleText(paragraphs: number, seed = 0): string {
  const templates = [
    (i: number) =>
      `Postanowienie numer ${i + 1 + seed}: strona zobowiązuje się do zapłaty kwoty ` +
      `${1000 + i * 37 + seed} zł w terminie ${7 + (i % 28)} dni od dnia podpisania, ` +
      `pod rygorem odpowiedzialności określonej w przepisach ogólnych.`,
    (i: number) =>
      `W razie opóźnienia w wykonaniu świadczenia, o którym mowa w punkcie ${i + 1}, ` +
      `druga strona może żądać kary umownej w wysokości ${2 + (i % 9)}% wartości ` +
      `zamówienia za każdy rozpoczęty tydzień zwłoki, nie więcej jednak niż połowę ` +
      `wynagrodzenia należnego za całość prac objętych niniejszym zapisem.`,
    (i: number) =>
      `Załącznik ${i + 1} określa szczegółowy wykaz towarów i usług, ich ceny jednostkowe ` +
      `oraz harmonogram dostaw na kolejne miesiące obowiązywania umowy; wykaz ten ` +
      `stanowi integralną część dokumentu i wiąże strony od dnia jego podpisania ` +
      `przez osoby uprawnione do reprezentacji.`,
    (i: number) =>
      `Strony zgodnie oświadczają, że adresy wskazane w komparycji uznaje się za ` +
      `właściwe do doręczeń, a korespondencję wysłaną na taki adres uważa się za ` +
      `skutecznie doręczoną z upływem ${10 + (i % 20)} dni od nadania, choćby adresat ` +
      `nie podjął przesyłki w terminie wyznaczonym przez operatora pocztowego.`,
    (i: number) =>
      `Niniejszy zapis ${i + 1} wchodzi w życie z dniem zawarcia i zastępuje wszelkie ` +
      `wcześniejsze ustalenia stron w tym przedmiocie, w tym korespondencję ` +
      `elektroniczną wymienianą przed podpisaniem dokumentu przez przedstawicieli ` +
      `obu podmiotów w okresie negocjacji trwających od początku kwartału.`,
  ];
  const parts: string[] = [];
  for (let i = 0; i < paragraphs; i += 1) {
    parts.push(`## Sekcja ${i + 1}\n\n${templates[i % templates.length]!(i)}`);
  }
  return parts.join("\n\n");
}

async function makeOrg(legalName: string): Promise<string> {
  const { rows } = await pool.query(
    `insert into organizations (kind, tax_regime, legal_name, nip, address_line1)
     values ('company'::organization_kind, 'full-accounting'::tax_regime, $1, null, 'ul. Testowa 1')
     returning id`,
    [legalName],
  );
  return String(rows[0]!.id);
}

async function makeDocument(
  organizationId: string,
  evidenceId: string,
  shaSeed: string,
): Promise<string> {
  // sha256 w documents to hash ORYGINAŁU pliku (kolumna char(64));
  // dla testu magazynu wystarczy deterministyczny, unikalny hash.
  const { createHash } = await import("node:crypto");
  const sha = createHash("sha256").update(shaSeed).digest("hex");
  const { rows } = await pool.query(
    `insert into documents
       (organization_id, evidence_id, kind, storage_key, sha256, source)
     values ($1, $2, 'unclassified', $3, $4, 'upload')
     returning id`,
    [organizationId, evidenceId, `test/${runId}/${evidenceId}`, sha],
  );
  return String(rows[0]!.id);
}

before(async () => {
  if (!DB_URL) return;
  pool = new Pool({ connectionString: DB_URL });
  storageDir = await mkdtemp(path.join(tmpdir(), "doc-store-pg-"));
  storage = new LocalDocumentStorage(storageDir);

  // Krok 1 bramki: PRAWDZIWE migracje 0001–0064 prawdziwym runnerem.
  const client = await pool.connect();
  try {
    // Świeża baza: appliedNow = 64; ponowny przebieg na tej samej bazie
    // testowej: appliedNow = 0 (migracje już są) — oba stany poprawne,
    // twardy dowód liczby migracji jest w pierwszym teście poniżej.
    await runMigrations(client, { log: () => {} });
  } finally {
    client.release();
  }

  orgA = await makeOrg(`DocStore PG Test A ${runId}`);
  orgB = await makeOrg(`DocStore PG Test B ${runId}`);
  docA1 = await makeDocument(orgA, `PG-A1-${runId}`, `a1-${runId}`);
  docA2 = await makeDocument(orgA, `PG-A2-${runId}`, `a2-${runId}`);
  docB1 = await makeDocument(orgB, `PG-B1-${runId}`, `b1-${runId}`);
  docNoText = await makeDocument(orgA, `PG-NT-${runId}`, `nt-${runId}`);
});

after(async () => {
  if (pool) await pool.end();
  if (storageDir) await rm(storageDir, { recursive: true, force: true });
});

test("pg: migrations 0001-0065 applied by the real runner, doc_store tables exist", opts, async () => {
  const { rows } = await pool.query(
    "select version, name from schema_migrations order by version",
  );
  assert.equal(rows.length, 65, `oczekiwano 65 migracji, jest ${rows.length}`);
  assert.equal(Number(rows[0]!.version), 1);
  assert.equal(Number(rows[rows.length - 1]!.version), 65);
  assert.equal(String(rows[rows.length - 1]!.name), "document_template_drafts");

  const tables = await pool.query(
    `select table_name from information_schema.tables
      where table_schema = 'public' and table_name like 'doc_store_%'
      order by table_name`,
  );
  assert.deepEqual(
    tables.rows.map((r) => String(r.table_name)),
    [
      "doc_store_chunk_refs",
      "doc_store_chunks",
      "doc_store_journal",
      "doc_store_org_keys",
      "doc_store_versions",
    ],
  );
  // Weryfikacja checksumów runnera: verify-path planu nie zgłasza rozjazdu.
  const status = await migrationStatus(pool as never);
  assert.equal(status.pending.length, 0);
  assert.equal(status.currentVersion, 65);
});

test("pg: shadow store writes chunks to PG + storage and reconstructs bit-for-bit", opts, async () => {
  const text = sampleText(60);
  const outcome = await shadowStoreDocument(pool as never, storage, {
    organizationId: orgA,
    documentId: docA1,
    canonical: { text, source: "raw:xml" },
  });
  assert.equal(outcome.status, "stored");
  versionA1 = outcome.versionId!;

  const version = await pool.query(
    `select status, canonical_sha256, chunk_count, new_chunk_count, new_bytes
       from doc_store_versions where id = $1`,
    [versionA1],
  );
  assert.equal(String(version.rows[0]!.status), "shadow_ok");
  assert.ok(Number(version.rows[0]!.chunk_count) > 5);
  assert.equal(
    Number(version.rows[0]!.new_chunk_count),
    Number(version.rows[0]!.chunk_count),
    "pierwszy dokument organizacji: wszystkie kawałki są nowe",
  );

  const chunks = await pool.query(
    `select count(*)::int as n, coalesce(sum(refcount),0)::int as refs
       from doc_store_chunks where organization_id = $1`,
    [orgA],
  );
  assert.equal(Number(chunks.rows[0]!.n), Number(version.rows[0]!.chunk_count));
  assert.ok(Number(chunks.rows[0]!.refs) >= Number(version.rows[0]!.chunk_count));

  const objects = await storage.list(`chunks/${orgA}/`);
  assert.equal(objects.length, Number(version.rows[0]!.chunk_count));

  const rebuilt = await reconstructVersion(pool as never, storage, orgA, versionA1);
  assert.equal(rebuilt.toString("utf8"), text);
  assert.equal(await verifyOrgJournal(pool as never, orgA), true);
});

test("pg: duplicate shadow of the same document content is idempotent", opts, async () => {
  const beforeCount = await pool.query(
    "select count(*)::int as n from doc_store_versions where document_id = $1",
    [docA1],
  );
  const again = await shadowStoreDocument(pool as never, storage, {
    organizationId: orgA,
    documentId: docA1,
    canonical: { text: sampleText(60), source: "raw:xml" },
  });
  assert.equal(again.status, "duplicate");
  assert.equal(again.versionId, versionA1);
  const afterCount = await pool.query(
    "select count(*)::int as n from doc_store_versions where document_id = $1",
    [docA1],
  );
  assert.equal(Number(afterCount.rows[0]!.n), Number(beforeCount.rows[0]!.n));
});

test("pg: small edit of a second document is a small delta (dedup inside the org)", opts, async () => {
  const textA = sampleText(60);
  const textB = textA.replace("kwoty 1000 zł", "kwoty 1001 zł");
  const outcome = await shadowStoreDocument(pool as never, storage, {
    organizationId: orgA,
    documentId: docA2,
    canonical: { text: textB, source: "raw:xml" },
  });
  assert.equal(outcome.status, "stored");
  versionA2 = outcome.versionId!;

  const { rows } = await pool.query(
    `select chunk_count, new_chunk_count, new_bytes, canonical_size
       from doc_store_versions where id = $1`,
    [versionA2],
  );
  const v = rows[0]!;
  assert.ok(
    Number(v.new_chunk_count) <= 2,
    `mała edycja dodała ${v.new_chunk_count} kawałków (oczekiwano ≤2)`,
  );
  assert.ok(
    Number(v.new_bytes) / Number(v.canonical_size) < 0.05,
    `delta ${v.new_bytes}/${v.canonical_size} powinna być < 5% treści`,
  );
  const rebuilt = await reconstructVersion(pool as never, storage, orgA, versionA2);
  assert.equal(rebuilt.toString("utf8"), textB);
});

test("pg: dedup never crosses the organization boundary on real PG", opts, async () => {
  const text = sampleText(60);
  const outcome = await shadowStoreDocument(pool as never, storage, {
    organizationId: orgB,
    documentId: docB1,
    canonical: { text, source: "raw:xml" },
  });
  assert.equal(outcome.status, "stored");
  const { rows } = await pool.query(
    "select chunk_count, new_chunk_count from doc_store_versions where id = $1",
    [outcome.versionId],
  );
  assert.equal(
    Number(rows[0]!.new_chunk_count),
    Number(rows[0]!.chunk_count),
    "ta sama treść w innej organizacji = komplet nowych kawałków",
  );
  const objectsA = await storage.list(`chunks/${orgA}/`);
  const objectsB = await storage.list(`chunks/${orgB}/`);
  assert.ok(objectsB.length > 0);
  assert.notEqual(objectsA[0]!.key.split("/")[1], objectsB[0]!.key.split("/")[1]);
});

test("pg: document without a text layer gets honest brak_tresci, no chunks", opts, async () => {
  const outcome = await shadowStoreDocument(pool as never, storage, {
    organizationId: orgA,
    documentId: docNoText,
    canonical: null,
  });
  assert.equal(outcome.status, "brak_tresci");
  const { rows } = await pool.query(
    "select status, chunk_count from doc_store_versions where id = $1",
    [outcome.versionId],
  );
  assert.equal(String(rows[0]!.status), "brak_tresci");
  assert.equal(Number(rows[0]!.chunk_count), 0);
  await assert.rejects(
    () => reconstructVersion(pool as never, storage, orgA, outcome.versionId!),
    DocStoreIntegrityError,
  );
});

test("pg: a single tampered byte in a stored chunk is detected on reconstruct", opts, async () => {
  const [first] = await storage.list(`chunks/${orgA}/`);
  assert.ok(first, "magazyn organizacji A ma obiekty kawałków");
  const filePath = path.join(storageDir, first!.key);
  const original = await readFile(filePath);
  const tampered = Buffer.from(original);
  tampered[0] = tampered[0]! ^ 0xff;
  await writeFile(filePath, tampered);
  try {
    await assert.rejects(
      () => reconstructVersion(pool as never, storage, orgA, versionA1),
      DocStoreIntegrityError,
    );
  } finally {
    await writeFile(filePath, original);
  }
  // Po przywróceniu bajtu odtworzenie znów przechodzi — wykrycie dotyczy
  // treści, nie trwałego uszkodzenia testu.
  const rebuilt = await reconstructVersion(pool as never, storage, orgA, versionA1);
  assert.equal(rebuilt.toString("utf8"), sampleText(60));
});

test("pg: journal chain tampering in the database is detected", opts, async () => {
  assert.equal(await verifyOrgJournal(pool as never, orgB), true);
  await pool.query(
    `update doc_store_journal set details = '{"chunkCount": 999}'::jsonb
      where organization_id = $1 and sequence = 1`,
    [orgB],
  );
  assert.equal(await verifyOrgJournal(pool as never, orgB), false);
});

test("pg: shadow flag stays OFF by default (gate: no pilot without CORE gates 2-3)", opts, () => {
  assert.equal(docStoreShadowEnabled({}, orgA), false);
  assert.equal(docStoreShadowEnabled({ DOC_STORE_SHADOW: "off" }, orgA), false);
  assert.equal(enc.encode("").length, 0); // strażnik: test nie zależy od env procesu
});

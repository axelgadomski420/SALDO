import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  CDC_MAX_BYTES,
  applyDelta,
  buildVersionPlan,
  chunkBySections,
  chunkFastCdc,
  chunkStorageKey,
  diffChunkLists,
  merkleRoot,
  sectionRanges,
  sha256Hex,
  appendJournalEntry,
  verifyJournalChain,
  type JournalEntry,
} from "../src/domain/docStore.ts";
import {
  DocStoreIntegrityError,
  canonicalContentFor,
  docStoreShadowEnabled,
  maybeShadowDocument,
  reconstructVersion,
  shadowStoreDocument,
  verifyOrgJournal,
  type DocStorePool,
} from "../src/server/documents/docStoreShadow.ts";
import { LocalDocumentStorage } from "../src/server/documents/storage.ts";

const enc = new TextEncoder();
const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const DOC_1 = "33333333-3333-4333-8333-333333333333";
const DOC_2 = "44444444-4444-4444-8444-444444444444";

/**
 * Deterministyczny tekst „dokumentu" o zadanej skali. Akapity rotują
 * między pięcioma różnymi szablonami zdaniowymi o różnych długościach —
 * tekst ściśle periodyczny (ten sam akapit w kółko) jest nierealistyczny
 * i przy okazji patalogiczny dla CDC (cykliczny hash rzadko trafia
 * w maskę cięcia), co pomiar E0 na prawdziwych dokumentach obnażył.
 */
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

/* ------------------------- chunking ------------------------- */

test("fastcdc: determinism, bounds and lossless join", () => {
  const bytes = enc.encode(sampleText(120));
  const first = chunkFastCdc(bytes);
  const second = chunkFastCdc(bytes);
  assert.deepEqual(
    first.map((c) => sha256Hex(c)),
    second.map((c) => sha256Hex(c)),
  );
  assert.ok(first.length > 10);
  for (const chunk of first) {
    assert.ok(chunk.length >= 1 && chunk.length <= CDC_MAX_BYTES);
  }
  assert.equal(
    Buffer.concat(first.map((c) => Buffer.from(c))).toString("utf8"),
    Buffer.from(bytes).toString("utf8"),
  );
  assert.deepEqual(chunkFastCdc(new Uint8Array(0)), []);
});

test("fastcdc: a single small edit stays a small delta", () => {
  const text = sampleText(200);
  const mid = Math.floor(text.length / 2);
  const edited =
    text.slice(0, mid) +
    text.slice(mid).replace(/\d+/, (d) => String(Number(d) + 7));
  const before = new Map(
    chunkFastCdc(enc.encode(text)).map((c) => [sha256Hex(c), c.length]),
  );
  let newBytes = 0;
  for (const chunk of chunkFastCdc(enc.encode(edited))) {
    if (!before.has(sha256Hex(chunk))) newBytes += chunk.length;
  }
  assert.ok(
    newBytes / edited.length < 0.05,
    `delta ${newBytes}/${edited.length} powinna być < 5%`,
  );
});

test("sections: anchors survive and ranges partition the document", () => {
  const canonical =
    "---\ntytul: Test\n---\n<!-- chunk:s0001 -->\n# A\n\nTreść A.\n" +
    "<!-- chunk:s0002 -->\n# B\n\nTreść B dłuższa, z liczbą 42 i postanowieniem.";
  const sections = chunkBySections(canonical);
  assert.deepEqual(
    sections.map((s) => s.anchor),
    ["s0000", "s0001", "s0002"],
  );
  const ranges = sectionRanges(canonical);
  assert.equal(ranges[0]!.startByte, 0);
  assert.equal(
    ranges[ranges.length - 1]!.endByte,
    enc.encode(canonical).length,
  );
  for (let i = 1; i < ranges.length; i += 1) {
    assert.equal(ranges[i]!.startByte, ranges[i - 1]!.endByte);
  }
});

test("version plan: hybrid C — fastcdc chunks, anchors as manifest metadata", () => {
  const canonical = sampleText(80);
  const plan = buildVersionPlan(canonical);
  assert.equal(plan.manifest.method, "fastcdc-hybrid-c");
  assert.equal(plan.manifest.smallDocument, false);
  assert.ok(plan.chunks.length > 5);
  assert.equal(plan.manifest.anchors.length, 80);
  // Kotwice pokrywają wszystkie kawałki w kolejności.
  assert.equal(plan.manifest.anchors[0]!.fromChunk, 0);
  assert.equal(
    plan.manifest.anchors[plan.manifest.anchors.length - 1]!.toChunk,
    plan.chunks.length - 1,
  );
  assert.equal(
    plan.canonicalSha256,
    sha256Hex(enc.encode(canonical)),
  );
  // Mały dokument = jeden kawałek (reguła < 4096 B z pomiaru E0).
  const small = buildVersionPlan("Krótki dokument XML.");
  assert.equal(small.chunks.length, 1);
  assert.equal(small.manifest.smallDocument, true);
});

test("delta: diff + apply round-trips and reports only new hashes", () => {
  const prev = ["a", "b", "c", "d", "e"].map((x) => sha256Hex(enc.encode(x)));
  const next = [prev[0], prev[1], sha256Hex(enc.encode("x")), prev[3], prev[4]];
  const { ops, newHashes } = diffChunkLists(prev, next as string[]);
  assert.deepEqual(applyDelta(prev, ops), next);
  assert.deepEqual(newHashes, [sha256Hex(enc.encode("x"))]);
});

test("merkle root commits to the whole ordered list", () => {
  const hashes = ["a", "b", "c"].map((x) => sha256Hex(enc.encode(x)));
  assert.equal(merkleRoot([hashes[0]!]), hashes[0]);
  assert.notEqual(merkleRoot(hashes), merkleRoot([hashes[1]!, hashes[0]!, hashes[2]!]));
  assert.notEqual(
    merkleRoot(hashes),
    merkleRoot([hashes[0]!, hashes[1]!, sha256Hex(enc.encode("z"))]),
  );
  assert.equal(merkleRoot([]), sha256Hex(new Uint8Array(0)));
});

test("chunk storage key is org-scoped by construction", () => {
  const hash = sha256Hex(enc.encode("treść"));
  const keyA = chunkStorageKey(ORG_A, hash);
  const keyB = chunkStorageKey(ORG_B, hash);
  assert.match(keyA, new RegExp(`^chunks/${ORG_A}/`));
  assert.notEqual(keyA, keyB);
  assert.throws(() => chunkStorageKey("nie-uuid", hash));
  assert.throws(() => chunkStorageKey(ORG_A, "za-krotki"));
});

/* ------------------------- journal ------------------------- */

test("journal chain verifies and detects tampering", () => {
  const e1 = appendJournalEntry(null, {
    event: "doc_store.version_shadowed",
    documentId: DOC_1,
    versionId: null,
    detail: { chunkCount: 3 },
  });
  const e2 = appendJournalEntry(e1, {
    event: "doc_store.brak_tresci",
    documentId: DOC_2,
    versionId: null,
    detail: { reason: "brak warstwy tekstowej" },
  });
  assert.equal(e1.sequence, 1);
  assert.equal(e2.sequence, 2);
  assert.equal(e2.previousHash, e1.hash);
  assert.equal(verifyJournalChain([e1, e2]), true);
  const tampered: JournalEntry = {
    ...e2,
    detail: { reason: "podmieniony powód" },
  };
  assert.equal(verifyJournalChain([e1, tampered]), false);
  assert.equal(verifyJournalChain([e2, e1]), false);
});

/* ------------------------- fake pool ------------------------- */

interface FakeChunkRow {
  organization_id: string;
  sha256: string;
  size_raw: number;
  size_stored: number;
  storage_key: string;
  refcount: number;
}
interface FakeVersionRow {
  id: string;
  organization_id: string;
  document_id: string;
  version_no: number;
  status: string;
  canonical_sha256: string | null;
  canonical_size: number | null;
  chunk_count: number;
  new_chunk_count: number;
  new_bytes: number;
  merkle_root: string | null;
  manifest: string;
}
interface FakeRefRow {
  version_id: string;
  ordinal: number;
  sha256: string;
  size_bytes: number;
}
interface FakeJournalRow {
  organization_id: string;
  sequence: number;
  event: string;
  document_id: string | null;
  version_id: string | null;
  detail: string;
  previous_hash: string;
  hash: string;
}

const norm = (sql: string) => sql.replace(/\s+/g, " ").trim();

function makeFakePool() {
  const chunks = new Map<string, FakeChunkRow>();
  const versions: FakeVersionRow[] = [];
  const refs: FakeRefRow[] = [];
  const journal: FakeJournalRow[] = [];
  const pool: DocStorePool = {
    async query(sql, params = []) {
      const q = norm(sql);
      const p = params as unknown[];
      if (q.startsWith("select id from doc_store_versions") && q.includes("status = 'brak_tresci'")) {
        return {
          rows: versions
            .filter((v) => v.document_id === p[0] && v.status === "brak_tresci")
            .map((v) => ({ id: v.id })),
        };
      }
      if (q.startsWith("select id from doc_store_versions") && q.includes("canonical_sha256 = $2")) {
        return {
          rows: versions
            .filter((v) => v.document_id === p[0] && v.canonical_sha256 === p[1])
            .map((v) => ({ id: v.id })),
        };
      }
      if (q.startsWith("select coalesce(max(version_no), 0) + 1 as next_no")) {
        const max = versions
          .filter((v) => v.document_id === p[0])
          .reduce((acc, v) => Math.max(acc, v.version_no), 0);
        return { rows: [{ next_no: max + 1 }] };
      }
      if (q.startsWith("select sha256 from doc_store_chunks")) {
        const wanted = new Set(p[1] as string[]);
        return {
          rows: [...chunks.values()]
            .filter((c) => c.organization_id === p[0] && wanted.has(c.sha256))
            .map((c) => ({ sha256: c.sha256 })),
        };
      }
      if (q.startsWith("insert into doc_store_chunks")) {
        const key = `${p[0]}|${p[1]}`;
        if (!chunks.has(key)) {
          chunks.set(key, {
            organization_id: String(p[0]),
            sha256: String(p[1]),
            size_raw: Number(p[2]),
            size_stored: Number(p[2]),
            storage_key: String(p[3]),
            refcount: 0,
          });
        }
        return { rows: [] };
      }
      if (q.startsWith("update doc_store_chunks set refcount")) {
        const row = chunks.get(`${p[0]}|${p[2]}`);
        assert.ok(row, "refcount update for missing chunk");
        row.refcount += Number(p[1]);
        return { rows: [] };
      }
      if (q.startsWith("insert into doc_store_versions") && q.includes("canonical_sha256")) {
        versions.push({
          id: String(p[0]),
          organization_id: String(p[1]),
          document_id: String(p[2]),
          version_no: Number(p[3]),
          status: "shadow_ok",
          canonical_sha256: String(p[4]),
          canonical_size: Number(p[5]),
          chunk_count: Number(p[6]),
          new_chunk_count: Number(p[7]),
          new_bytes: Number(p[8]),
          merkle_root: String(p[9]),
          manifest: String(p[10]),
        });
        return { rows: [] };
      }
      if (q.startsWith("insert into doc_store_versions")) {
        versions.push({
          id: String(p[0]),
          organization_id: String(p[1]),
          document_id: String(p[2]),
          version_no: Number(p[3]),
          status: "brak_tresci",
          canonical_sha256: null,
          canonical_size: null,
          chunk_count: 0,
          new_chunk_count: 0,
          new_bytes: 0,
          merkle_root: null,
          manifest: "{}",
        });
        return { rows: [] };
      }
      if (q.startsWith("insert into doc_store_chunk_refs")) {
        const versionId = String(p[0]);
        for (let i = 1; i + 2 < p.length; i += 3) {
          refs.push({
            version_id: versionId,
            ordinal: Number(p[i]),
            sha256: String(p[i + 1]),
            size_bytes: Number(p[i + 2]),
          });
        }
        return { rows: [] };
      }
      if (q.startsWith("select sequence, hash from doc_store_journal")) {
        const mine = journal
          .filter((j) => j.organization_id === p[0])
          .sort((a, b) => b.sequence - a.sequence);
        return {
          rows: mine.length
            ? [{ sequence: mine[0]!.sequence, hash: mine[0]!.hash }]
            : [],
        };
      }
      if (q.startsWith("insert into doc_store_journal")) {
        journal.push({
          organization_id: String(p[0]),
          sequence: Number(p[1]),
          event: String(p[2]),
          document_id: p[3] ? String(p[3]) : null,
          version_id: p[4] ? String(p[4]) : null,
          detail: String(p[5]),
          previous_hash: String(p[6]),
          hash: String(p[7]),
        });
        return { rows: [] };
      }
      if (q.startsWith("select canonical_sha256, merkle_root, status from doc_store_versions")) {
        const v = versions.find(
          (row) => row.id === p[0] && row.organization_id === p[1],
        );
        return {
          rows: v
            ? [
                {
                  canonical_sha256: v.canonical_sha256,
                  merkle_root: v.merkle_root,
                  status: v.status,
                },
              ]
            : [],
        };
      }
      if (q.startsWith("select sha256, size_bytes from doc_store_chunk_refs")) {
        return {
          rows: refs
            .filter((r) => r.version_id === p[0])
            .sort((a, b) => a.ordinal - b.ordinal)
            .map((r) => ({ sha256: r.sha256, size_bytes: r.size_bytes })),
        };
      }
      if (q.startsWith("select sequence, event, document_id, version_id, details, previous_hash, hash from doc_store_journal")) {
        return {
          rows: journal
            .filter((j) => j.organization_id === p[0])
            .sort((a, b) => a.sequence - b.sequence)
            .map((j) => ({
              sequence: j.sequence,
              event: j.event,
              document_id: j.document_id,
              version_id: j.version_id,
              details: j.detail,
              previous_hash: j.previous_hash,
              hash: j.hash,
            })),
        };
      }
      throw new Error(`FakePool: nieobsłużone zapytanie: ${q.slice(0, 120)}`);
    },
  };
  return { pool, chunks, versions, refs, journal };
}

/* ------------------------- shadow flow ------------------------- */

test("shadow: store, dedupe across documents, reconstruct bit-for-bit", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "doc-store-"));
  try {
    const storage = new LocalDocumentStorage(dir);
    const fake = makeFakePool();
    const textA = sampleText(60);
    const outcomeA = await shadowStoreDocument(fake.pool, storage, {
      organizationId: ORG_A,
      documentId: DOC_1,
      canonical: { text: textA, source: "raw:xml" },
    });
    assert.equal(outcomeA.status, "stored");
    const objectsAfterA = (await storage.list(`chunks/${ORG_A}/`)).length;
    assert.ok(objectsAfterA > 5, `oczekiwano >5 obiektów, jest ${objectsAfterA}`);

    // Ten sam dokument jeszcze raz: idempotencja po hashu treści.
    const again = await shadowStoreDocument(fake.pool, storage, {
      organizationId: ORG_A,
      documentId: DOC_1,
      canonical: { text: textA, source: "raw:xml" },
    });
    assert.equal(again.status, "duplicate");
    assert.equal(fake.versions.length, 1);

    // Drugi dokument z tej samej rodziny (mała edycja): prawie same
    // znane kawałki — deduplikacja wewnątrz organizacji działa.
    const textB = textA.replace("kwoty 1000 zł", "kwoty 1001 zł");
    const outcomeB = await shadowStoreDocument(fake.pool, storage, {
      organizationId: ORG_A,
      documentId: DOC_2,
      canonical: { text: textB, source: "raw:xml" },
    });
    assert.equal(outcomeB.status, "stored");
    const versionB = fake.versions.find((v) => v.id === outcomeB.versionId)!;
    assert.ok(
      versionB.new_chunk_count <= 2,
      `dokument B powinien dodać ≤2 kawałki, dodał ${versionB.new_chunk_count}`,
    );
    assert.equal(
      (await storage.list(`chunks/${ORG_A}/`)).length,
      objectsAfterA + versionB.new_chunk_count,
    );

    // Odtworzenie bit w bit dla obu dokumentów.
    const rebuiltA = await reconstructVersion(
      fake.pool, storage, ORG_A, outcomeA.versionId!,
    );
    assert.equal(rebuiltA.toString("utf8"), textA);
    const rebuiltB = await reconstructVersion(
      fake.pool, storage, ORG_A, outcomeB.versionId!,
    );
    assert.equal(rebuiltB.toString("utf8"), textB);

    // Dziennik organizacji przechodzi weryfikację łańcucha.
    assert.equal(await verifyOrgJournal(fake.pool, ORG_A), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("shadow: sabotage of a stored chunk is detected on read", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "doc-store-"));
  try {
    const storage = new LocalDocumentStorage(dir);
    const fake = makeFakePool();
    const outcome = await shadowStoreDocument(fake.pool, storage, {
      organizationId: ORG_A,
      documentId: DOC_1,
      canonical: { text: sampleText(40), source: "raw:xml" },
    });
    assert.equal(outcome.status, "stored");
    const [first] = await storage.list(`chunks/${ORG_A}/`);
    const filePath = path.join(dir, first!.key);
    const original = await readFile(filePath);
    original[0] = original[0]! ^ 0xff;
    await writeFile(filePath, original);
    await assert.rejects(
      () => reconstructVersion(fake.pool, storage, ORG_A, outcome.versionId!),
      DocStoreIntegrityError,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("shadow: dedupe never crosses the organization boundary", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "doc-store-"));
  try {
    const storage = new LocalDocumentStorage(dir);
    const fake = makeFakePool();
    const text = sampleText(30);
    const a = await shadowStoreDocument(fake.pool, storage, {
      organizationId: ORG_A,
      documentId: DOC_1,
      canonical: { text, source: "raw:xml" },
    });
    const b = await shadowStoreDocument(fake.pool, storage, {
      organizationId: ORG_B,
      documentId: DOC_2,
      canonical: { text, source: "raw:xml" },
    });
    assert.equal(a.status, "stored");
    assert.equal(b.status, "stored");
    const versionB = fake.versions.find((v) => v.id === b.versionId)!;
    // Ta sama treść w innej organizacji = komplet nowych kawałków.
    assert.equal(versionB.new_chunk_count, versionB.chunk_count);
    const objectsA = (await storage.list(`chunks/${ORG_A}/`)).length;
    const objectsB = (await storage.list(`chunks/${ORG_B}/`)).length;
    assert.equal(objectsA, objectsB);
    assert.ok(objectsA > 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("shadow: document without a text layer is named, not faked", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "doc-store-"));
  try {
    const storage = new LocalDocumentStorage(dir);
    const fake = makeFakePool();
    const first = await shadowStoreDocument(fake.pool, storage, {
      organizationId: ORG_A,
      documentId: DOC_1,
      canonical: null,
    });
    assert.equal(first.status, "brak_tresci");
    const second = await shadowStoreDocument(fake.pool, storage, {
      organizationId: ORG_A,
      documentId: DOC_1,
      canonical: null,
    });
    assert.equal(second.status, "brak_tresci");
    assert.equal(fake.versions.length, 1);
    assert.equal((await storage.list(`chunks/${ORG_A}/`)).length, 0);
    await assert.rejects(
      () => reconstructVersion(fake.pool, storage, ORG_A, first.versionId!),
      DocStoreIntegrityError,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("shadow flag: off by default, org allowlist, wildcard", () => {
  const org = ORG_A;
  assert.equal(docStoreShadowEnabled({}, org), false);
  assert.equal(docStoreShadowEnabled({ DOC_STORE_SHADOW: "on" }, org), false);
  assert.equal(
    docStoreShadowEnabled(
      { DOC_STORE_SHADOW: "on", DOC_STORE_SHADOW_ORGS: ORG_B },
      org,
    ),
    false,
  );
  assert.equal(
    docStoreShadowEnabled(
      { DOC_STORE_SHADOW: "on", DOC_STORE_SHADOW_ORGS: ` ${ORG_B}, ${org} ` },
      org,
    ),
    true,
  );
  assert.equal(
    docStoreShadowEnabled(
      { DOC_STORE_SHADOW: "on", DOC_STORE_SHADOW_ORGS: "*" },
      org,
    ),
    true,
  );
});

test("maybeShadowDocument: disabled flag writes nothing, enabled stores", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "doc-store-"));
  try {
    const storage = new LocalDocumentStorage(dir);
    const fake = makeFakePool();
    const xml = enc.encode(
      `<?xml version="1.0"?><Faktura><Numer>FV/1</Numer></Faktura>`,
    );
    const detected = { type: "xml", mimeType: "application/xml", extension: "xml" } as const;
    await maybeShadowDocument(
      fake.pool,
      storage,
      { organizationId: ORG_A, documentId: DOC_1, bytes: xml, detected },
      {},
    );
    assert.equal(fake.versions.length, 0);
    await maybeShadowDocument(
      fake.pool,
      storage,
      { organizationId: ORG_A, documentId: DOC_1, bytes: xml, detected },
      { DOC_STORE_SHADOW: "on", DOC_STORE_SHADOW_ORGS: ORG_A },
    );
    assert.equal(fake.versions.length, 1);
    assert.equal(fake.versions[0]!.status, "shadow_ok");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("shadow enablement is announced in logs once per org (gate 3)", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "doc-store-"));
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    const storage = new LocalDocumentStorage(dir);
    const fake = makeFakePool();
    const xml = enc.encode(`<Faktura><Numer>FV/2</Numer></Faktura>`);
    const detected = { type: "xml", mimeType: "application/xml", extension: "xml" } as const;
    const env = { DOC_STORE_SHADOW: "on", DOC_STORE_SHADOW_ORGS: ORG_B };
    await maybeShadowDocument(
      fake.pool, storage,
      { organizationId: ORG_B, documentId: DOC_1, bytes: xml, detected },
      env,
    );
    await maybeShadowDocument(
      fake.pool, storage,
      { organizationId: ORG_B, documentId: DOC_2, bytes: xml, detected },
      env,
    );
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, new RegExp(ORG_B));
    // Flaga wyłączona = zero ogłoszeń i zero zapisów (organizacja C).
    const ORG_C = "55555555-5555-4555-8555-555555555555";
    await maybeShadowDocument(
      fake.pool, storage,
      { organizationId: ORG_C, documentId: DOC_1, bytes: xml, detected },
      {},
    );
    assert.equal(warnings.length, 1);
  } finally {
    console.warn = originalWarn;
    await rm(dir, { recursive: true, force: true });
  }
});

test("canonical content: xml/csv pass through, images are honestly null", async () => {
  const xml = await canonicalContentFor(enc.encode("<Faktura/>"), {
    type: "xml",
    mimeType: "application/xml",
    extension: "xml",
  });
  assert.equal(xml?.source, "raw:xml");
  const jpeg = await canonicalContentFor(
    new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]),
    { type: "jpeg", mimeType: "image/jpeg", extension: "jpg" },
  );
  assert.equal(jpeg, null);
  const brokenPdf = await canonicalContentFor(enc.encode("%PDF-1.4 śmieci"), {
    type: "pdf",
    mimeType: "application/pdf",
    extension: "pdf",
  });
  assert.equal(brokenPdf, null);
});

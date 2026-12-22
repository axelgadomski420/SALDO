/**
 * MAGAZYN TREŚCI — etap E1: zapis w trybie CIENIA (shadow).
 *
 * Cień dokłada warstwę treści do istniejącego przyjęcia dokumentu:
 * po udanym zapisie w `documents` (jedynym źródle prawdy) ten moduł —
 * wyłącznie przy włączonej fladze i dla organizacji pilotażowych —
 * liczy treść kanoniczną dokumentu, tnie ją na kawałki (hybryda C:
 * FastCDC + kotwice sekcji w manifeście, werdykt CORE bramka 2),
 * zapisuje nowe kawałki do magazynu obiektów pod prefiksem
 * `chunks/<org_id>/` w TYM SAMYM buckecie co dokumenty i dopisuje
 * rekord wersji oraz wpis dziennika (łańcuch hashy per organizacja).
 *
 * Własności, na których stoi bezpieczeństwo tego etapu:
 *  - cień NIGDY nie blokuje ani nie wywraca przyjęcia dokumentu:
 *    wołany jest po zapisie, a jego błędy kończą się statusem 'error'
 *    w dzienniku cienia, nie wyjątkiem w potoku przyjęcia;
 *  - wpis dziennika `version_shadowed` jest znacznikiem kompletności
 *    wersji: wersja bez wpisu jest z definicji niekompletna i żaden
 *    czytelnik (E2+) nie ma prawa jej użyć;
 *  - deduplikacja działa tylko wewnątrz organizacji — klucz fizyczny
 *    kawałka zawiera id organizacji (domain/docStore.chunkStorageKey);
 *  - hash kawałka liczony jest na treści kanonicznej PRZED kompresją,
 *    dlatego kolumny compression/dict_version mogą zmienić się później
 *    bez migracji adresów. W E1 kawałki zapisywane są bez kompresji
 *    (compression='none'): współczynnik 3,81× z pomiarem słownikowym
 *    E0 dotyczy formatu docelowego, a słownik produkcyjny jest osobnym,
 *    wersjonowanym artefaktem wdrożenia — cień nie udaje, że go ma.
 */
import { randomUUID } from "node:crypto";
// Importy względne (nie "@/"): ten moduł jest ładowany zarówno przez
// potok produkcyjny, jak i bezpośrednio przez testy node --test,
// które nie rozwiązują aliasu tsconfig — tak samo robią storage.ts
// i pdfText.ts w tym katalogu.
import {
  appendJournalEntry,
  buildVersionPlan,
  chunkStorageKey,
  merkleRoot,
  sha256Hex,
  verifyJournalChain,
  type JournalEntry,
} from "../../domain/docStore.ts";
import type { DetectedDocumentType } from "../../domain/documents.ts";
import type { DocumentStorage } from "./storage.ts";
import { extractPdfText } from "./pdfText.ts";

/** Minimalny kontrakt bazy, który spełnia pg.Pool i adapter D1 SALDO. */
export interface DocStorePool {
  query(
    sql: string,
    params?: readonly unknown[],
  ): Promise<{ rows: Record<string, unknown>[] }>;
}

export class DocStoreIntegrityError extends Error {}

/* ------------------------------------------------------------------ */
/* Flaga                                                               */
/* ------------------------------------------------------------------ */

/**
 * Cień jest domyślnie WYŁĄCZONY. Włączenie: DOC_STORE_SHADOW=on oraz
 * organizacja na liście DOC_STORE_SHADOW_ORGS (lista po przecinkach
 * albo `*`). Wycofanie etapu = zdjęcie flagi; tabele i prefiks
 * `chunks/` zostają wtedy martwe i nieszkodliwe (plan, rozdz. 5).
 */
export function docStoreShadowEnabled(
  env: NodeJS.ProcessEnv,
  organizationId: string,
): boolean {
  if ((env.DOC_STORE_SHADOW ?? "").trim().toLowerCase() !== "on") return false;
  const orgs = (env.DOC_STORE_SHADOW_ORGS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  return orgs.includes("*") || orgs.includes(organizationId);
}

/* ------------------------------------------------------------------ */
/* Treść kanoniczna                                                    */
/* ------------------------------------------------------------------ */

export interface CanonicalContent {
  readonly text: string;
  /** Skąd treść pochodzi: raw:xml | raw:csv | raw:mt940 | pdf-text. */
  readonly source: string;
}

/**
 * Treść kanoniczna z tego, co SALDO już potrafi przeczytać — bez
 * udawania: dokument bez warstwy tekstowej (skan, obraz) zwraca null
 * i dostaje w magazynie status `brak_tresci` (OCR to osobny etap
 * planu, E2b). Normalizacja jest celowo minimalna (końce linii LF):
 * hash treści ma być stabilny, a czyszczenie konwertera to E2.
 */
export async function canonicalContentFor(
  bytes: Uint8Array,
  detected: DetectedDocumentType,
): Promise<CanonicalContent | null> {
  if (
    detected.type === "xml" ||
    detected.type === "csv" ||
    detected.type === "mt940"
  ) {
    const text = new TextDecoder("utf-8")
      .decode(bytes)
      .replace(/\r\n?/g, "\n");
    return text.trim() ? { text, source: `raw:${detected.type}` } : null;
  }
  if (detected.type === "pdf") {
    try {
      const text = (await extractPdfText(bytes)).replace(/\r\n?/g, "\n");
      return text.trim().length >= 20 ? { text, source: "pdf-text" } : null;
    } catch {
      return null;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Dziennik                                                            */
/* ------------------------------------------------------------------ */

async function appendJournal(
  pool: DocStorePool,
  organizationId: string,
  input: {
    event: string;
    documentId: string | null;
    versionId: string | null;
    detail: Record<string, string | number | boolean | null>;
  },
): Promise<void> {
  // Łańcuch jest per organizacja; wyścig dwóch zapisów rozstrzyga
  // więz UNIQUE(organization_id, sequence) — przegrany ponawia próbę
  // na świeżym ogonie (maks. 3 razy), jak przy audit_events.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { rows } = await pool.query(
      `select sequence, hash from doc_store_journal
        where organization_id = $1 order by sequence desc limit 1`,
      [organizationId],
    );
    const tail = rows[0]
      ? {
          sequence: Number(rows[0].sequence),
          hash: String(rows[0].hash),
        }
      : null;
    const entry = appendJournalEntry(tail, input);
    try {
      await pool.query(
        `insert into doc_store_journal
           (organization_id, sequence, event, document_id, version_id,
            details, previous_hash, hash)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          organizationId,
          entry.sequence,
          entry.event,
          entry.documentId,
          entry.versionId,
          JSON.stringify(entry.detail),
          entry.previousHash,
          entry.hash,
        ],
      );
      return;
    } catch (error) {
      if (attempt === 2) throw error;
    }
  }
}

/** Weryfikacja łańcucha dziennika jednej organizacji (audyt E2+). */
export async function verifyOrgJournal(
  pool: DocStorePool,
  organizationId: string,
): Promise<boolean> {
  const { rows } = await pool.query(
    `select sequence, event, document_id, version_id, details,
            previous_hash, hash
       from doc_store_journal
      where organization_id = $1 order by sequence asc`,
    [organizationId],
  );
  const chain: JournalEntry[] = rows.map((row) => ({
    sequence: Number(row.sequence),
    event: String(row.event),
    documentId: row.document_id ? String(row.document_id) : null,
    versionId: row.version_id ? String(row.version_id) : null,
    detail: (typeof row.details === "string"
      ? JSON.parse(row.details)
      : row.details) as JournalEntry["detail"],
    previousHash: String(row.previous_hash),
    hash: String(row.hash),
  }));
  return verifyJournalChain(chain);
}

/* ------------------------------------------------------------------ */
/* Zapis cienia                                                        */
/* ------------------------------------------------------------------ */

export type ShadowStatus =
  | "stored"
  | "duplicate"
  | "brak_tresci"
  | "error";

export interface ShadowOutcome {
  readonly status: ShadowStatus;
  readonly versionId?: string;
  readonly detail?: string;
}

export interface ShadowInput {
  readonly organizationId: string;
  readonly documentId: string;
  /** null = dokument bez warstwy tekstowej (status brak_tresci). */
  readonly canonical: CanonicalContent | null;
}

/**
 * Zapisuje wersję treści dokumentu do magazynu cienia. Nie rzuca:
 * każdy błąd wewnętrzny kończy się statusem 'error' (i próbą wpisu
 * do dziennika), bo cień nie ma prawa wywrócić przyjęcia dokumentu.
 */
export async function shadowStoreDocument(
  pool: DocStorePool,
  storage: DocumentStorage,
  input: ShadowInput,
): Promise<ShadowOutcome> {
  const { organizationId, documentId } = input;
  try {
    if (!input.canonical) {
      const { rows } = await pool.query(
        `select id from doc_store_versions
          where document_id = $1 and status = 'brak_tresci' limit 1`,
        [documentId],
      );
      if (rows.length > 0) return { status: "brak_tresci" };
      const versionId = randomUUID();
      const versionNo = await nextVersionNo(pool, documentId);
      await pool.query(
        `insert into doc_store_versions
           (id, organization_id, document_id, version_no, status)
         values ($1, $2, $3, $4, 'brak_tresci')`,
        [versionId, organizationId, documentId, versionNo],
      );
      await appendJournal(pool, organizationId, {
        event: "doc_store.brak_tresci",
        documentId,
        versionId,
        detail: { reason: "brak warstwy tekstowej" },
      });
      return { status: "brak_tresci", versionId };
    }

    const plan = buildVersionPlan(input.canonical.text);
    const existing = await pool.query(
      `select id from doc_store_versions
        where document_id = $1 and canonical_sha256 = $2 limit 1`,
      [documentId, plan.canonicalSha256],
    );
    if (existing.rows.length > 0) {
      return { status: "duplicate", versionId: String(existing.rows[0]!.id) };
    }

    // Unikalne kawałki tej wersji i ich krotności (refcount liczy
    // odwołania, nie dokumenty).
    const occurrences = new Map<string, { size: number; count: number }>();
    for (const ref of plan.refs) {
      const entry = occurrences.get(ref.sha256);
      if (entry) entry.count += 1;
      else occurrences.set(ref.sha256, { size: ref.sizeBytes, count: 1 });
    }
    const hashes = [...occurrences.keys()];
    const present = new Set<string>();
    if (hashes.length > 0) {
      const { rows } = await pool.query(
        `select sha256 from doc_store_chunks
          where organization_id = $1 and sha256 = any($2::text[])`,
        [organizationId, hashes],
      );
      for (const row of rows) present.add(String(row.sha256));
    }

    const chunkByHash = new Map<string, Uint8Array>();
    plan.chunks.forEach((chunk, index) => {
      chunkByHash.set(plan.refs[index]!.sha256, chunk);
    });

    let newChunkCount = 0;
    let newBytes = 0;
    for (const [hash, info] of occurrences) {
      if (!present.has(hash)) {
        // Najpierw obiekt, potem wiersz: osierocony obiekt jest
        // nieszkodliwy (sprząta go GC z E4), a wiersz bez obiektu
        // byłby fałszywym dowodem istnienia kawałka.
        const key = chunkStorageKey(organizationId, hash);
        await storage.put(key, chunkByHash.get(hash)!);
        await pool.query(
          `insert into doc_store_chunks
             (organization_id, sha256, size_raw, size_stored, storage_key,
              refcount, compression)
           values ($1, $2, $3, $3, $4, 0, 'none')
           on conflict (organization_id, sha256) do nothing`,
          [organizationId, hash, info.size, key],
        );
        newChunkCount += 1;
        newBytes += info.size;
      }
      await pool.query(
        `update doc_store_chunks set refcount = refcount + $2
          where organization_id = $1 and sha256 = $3`,
        [organizationId, info.count, hash],
      );
    }

    const versionId = randomUUID();
    const versionNo = await nextVersionNo(pool, documentId);
    await pool.query(
      `insert into doc_store_versions
         (id, organization_id, document_id, version_no, status,
          canonical_sha256, canonical_size, chunk_count, new_chunk_count,
          new_bytes, merkle_root, manifest)
       values ($1, $2, $3, $4, 'shadow_ok', $5, $6, $7, $8, $9, $10, $11)`,
      [
        versionId,
        organizationId,
        documentId,
        versionNo,
        plan.canonicalSha256,
        plan.canonicalBytes.length,
        plan.refs.length,
        newChunkCount,
        newBytes,
        plan.merkleRoot,
        JSON.stringify({
          format: "doc-store-manifest/1",
          canonicalSource: input.canonical.source,
          ...plan.manifest,
        }),
      ],
    );
    // Odwołania do kawałków w kolejności dokumentu.
    const refParams: unknown[] = [versionId];
    const refTuples: string[] = [];
    plan.refs.forEach((ref, ordinal) => {
      refTuples.push(`($1, $${refParams.length + 1}, $${refParams.length + 2}, $${refParams.length + 3})`);
      refParams.push(ordinal, ref.sha256, ref.sizeBytes);
    });
    await pool.query(
      `insert into doc_store_chunk_refs (version_id, ordinal, sha256, size_bytes)
       values ${refTuples.join(", ")}`,
      refParams,
    );
    // Wpis dziennika NA KOŃCU: to on jest znacznikiem kompletności wersji.
    await appendJournal(pool, organizationId, {
      event: "doc_store.version_shadowed",
      documentId,
      versionId,
      detail: {
        canonicalSha256: plan.canonicalSha256,
        chunkCount: plan.refs.length,
        newChunkCount,
        newBytes,
      },
    });
    return { status: "stored", versionId };
  } catch (error) {
    return {
      status: "error",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

async function nextVersionNo(
  pool: DocStorePool,
  documentId: string,
): Promise<number> {
  const { rows } = await pool.query(
    `select coalesce(max(version_no), 0) + 1 as next_no
       from doc_store_versions where document_id = $1`,
    [documentId],
  );
  return Number(rows[0]?.next_no ?? 1);
}

/* ------------------------------------------------------------------ */
/* Odtworzenie z weryfikacją (testy E1, czytelnicy od E2)              */
/* ------------------------------------------------------------------ */

/**
 * Składa treść kanoniczną wersji z kawałków i weryfikuje WSZYSTKO:
 * hash każdego kawałka (podmiana obiektu w magazynie jest wykrywana
 * przy odczycie), rozmiar, hash całości i korzeń Merklego z rekordu
 * wersji. Jakakolwiek niezgodność = DocStoreIntegrityError, nigdy
 * cicho zwrócona zła treść.
 */
export async function reconstructVersion(
  pool: DocStorePool,
  storage: DocumentStorage,
  organizationId: string,
  versionId: string,
): Promise<Buffer> {
  const { rows } = await pool.query(
    `select canonical_sha256, merkle_root, status from doc_store_versions
      where id = $1 and organization_id = $2`,
    [versionId, organizationId],
  );
  const version = rows[0];
  if (!version) {
    throw new DocStoreIntegrityError("Wersja magazynu nie istnieje.");
  }
  if (version.status !== "shadow_ok") {
    throw new DocStoreIntegrityError(
      `Wersja magazynu ma status ${String(version.status)} — brak treści do odtworzenia.`,
    );
  }
  const { rows: refs } = await pool.query(
    `select sha256, size_bytes from doc_store_chunk_refs
      where version_id = $1 order by ordinal asc`,
    [versionId],
  );
  const parts: Buffer[] = [];
  const hashes: string[] = [];
  for (const ref of refs) {
    const hash = String(ref.sha256);
    const bytes = await storage.get(chunkStorageKey(organizationId, hash));
    if (bytes.length !== Number(ref.size_bytes)) {
      throw new DocStoreIntegrityError(
        `Kawałek ${hash} ma inny rozmiar niż w manifeście wersji — magazyn uszkodzony lub podmieniony.`,
      );
    }
    const actual = sha256Hex(bytes);
    if (actual !== hash) {
      throw new DocStoreIntegrityError(
        `Hash kawałka ${hash} nie zgadza się z jego treścią (odczytano ${actual}) — magazyn uszkodzony lub podmieniony.`,
      );
    }
    hashes.push(hash);
    parts.push(bytes);
  }
  const canonical = Buffer.concat(parts);
  if (sha256Hex(canonical) !== String(version.canonical_sha256)) {
    throw new DocStoreIntegrityError(
      "Hash odtworzonej treści nie zgadza się z rekordem wersji.",
    );
  }
  if (merkleRoot(hashes) !== String(version.merkle_root)) {
    throw new DocStoreIntegrityError(
      "Korzeń Merklego odtworzonej wersji nie zgadza się z rekordem wersji.",
    );
  }
  return canonical;
}

/* ------------------------------------------------------------------ */
/* Hak potoku przyjęcia                                                */
/* ------------------------------------------------------------------ */

/**
 * Organizacje, dla których w tym procesie już ogłoszono aktywność
 * cienia. Bramka CORE nr 3: włączenie flagi ma być WIDOCZNE w logach
 * środowiska (console trafia do logów Workera), a nie po cichu —
 * przypadkowe włączenie na produkcji ma się dać zauważyć od razu.
 * Ogłoszenie leci raz na organizację na proces, żeby nie zalewać logu
 * przy każdym dokumencie; trwałym śladem aktywności są wpisy dziennika.
 */
const enablementNoticedOrgs = new Set<string>();

/**
 * Punkt wejścia dla potoku przyjęcia dokumentu: sprawdza flagę, liczy
 * treść kanoniczną i zapisuje cień. Zaprojektowany do wołania
 * fire-and-forget po zapisie dokumentu (`void maybeShadowDocument(...)`)
 * — nigdy nie rzuca i niczego nie zwraca potokowi.
 */
export async function maybeShadowDocument(
  pool: DocStorePool,
  storage: DocumentStorage,
  input: {
    organizationId: string;
    documentId: string;
    bytes: Uint8Array;
    detected: DetectedDocumentType;
  },
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  try {
    if (!docStoreShadowEnabled(env, input.organizationId)) return;
    if (!enablementNoticedOrgs.has(input.organizationId)) {
      enablementNoticedOrgs.add(input.organizationId);
      console.warn(
        `[doc-store] Cień magazynu treści AKTYWNY dla organizacji ` +
          `${input.organizationId} (flaga DOC_STORE_SHADOW) — dokumenty ` +
          `tej organizacji zapisują się też jako kawałki chunks/<org_id>/.`,
      );
    }
    const canonical = await canonicalContentFor(input.bytes, input.detected);
    await shadowStoreDocument(pool, storage, {
      organizationId: input.organizationId,
      documentId: input.documentId,
      canonical,
    });
  } catch {
    // Cień nie ma prawa wywrócić przyjęcia dokumentu — błąd cienia
    // jest widoczny w jego własnych rekordach, nie w potoku.
  }
}

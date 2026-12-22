/**
 * MAGAZYN TREŚCI (doc store) — czysta logika warstwy treści dokumentów
 * (plan: docs/DOC-STORE w ~/workspace/axui-audyt-2026-12-22/MAGAZYN-w-SALDO-plan.md;
 * projekt: MAGAZYN-TRESCI-projekt.md).
 *
 * Zasady, które ten moduł wymusza konstrukcyjnie:
 *  - jednostką magazynu jest KAWAŁEK treści adresowany własnym SHA-256;
 *  - deduplikacja działa wyłącznie wewnątrz organizacji (zakres organizacji
 *    jest częścią klucza fizycznego kawałka — patrz chunkStorageKey);
 *  - wersja dokumentu to lista hashy kawałków; nowa wersja kosztuje tylko
 *    kawałki, których magazyn jeszcze nie zna (delta);
 *  - odtworzenie weryfikuje hash każdego kawałka — podmiana jest wykrywalna
 *    przez samo ponowne policzenie hasha, bez zaufania do nośnika.
 *
 * Moduł jest czysty i deterministyczny: te same bajty wejściowe dają te
 * same granice kawałków, hashe i delty na każdej maszynie (parametry CDC
 * są stałe i wersjonowane w manifeście wersji — zmiana parametrów to nowa
 * generacja kawałków, nigdy cicha zmiana znaczenia starych hashy).
 */
import { createHash } from "node:crypto";

/* ------------------------------------------------------------------ */
/* Parametry cięcia (projekt magazynu, rozdz. 2.2)                     */
/* ------------------------------------------------------------------ */

export const CDC_MIN_BYTES = 512;
export const CDC_AVG_BYTES = 2048;
export const CDC_MAX_BYTES = 8192;
export const CDC_PARAMS_VERSION = "fastcdc-gear-v1/512-2048-8192";

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/* ------------------------------------------------------------------ */
/* FastCDC (gear hash, normalizowane cięcie)                           */
/* ------------------------------------------------------------------ */

/**
 * Tabela gear: 256 stałych 32-bitowych z deterministycznego generatora
 * (splitmix32 od ziarna 0x9e3779b9). Stałość tabeli jest częścią formatu:
 * inna tabela = inne granice = inna generacja kawałków.
 */
const GEAR: readonly number[] = (() => {
  const table: number[] = [];
  let state = 0x9e3779b9;
  for (let i = 0; i < 256; i += 1) {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
    z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
    table.push((z ^ (z >>> 15)) >>> 0);
  }
  return table;
})();

const LOG2_AVG = Math.round(Math.log2(CDC_AVG_BYTES)); // 11
/** Maska „surowa" dla pierwszej połowy okna (więcej bitów = wcześniejsze cięcie). */
const MASK_STRICT = (1 << (LOG2_AVG + 1)) - 1;
/** Maska „luźna" dla drugiej połowy okna. */
const MASK_LOOSE = (1 << (LOG2_AVG - 1)) - 1;

/**
 * Dzieli bajty na kawałki metodą FastCDC (granica zależy od lokalnej
 * treści, nie od pozycji — wstawka zmienia tylko okoliczne kawałki,
 * reszta dokumentu zachowuje hashe i deduplikuje się z poprzednią wersją).
 */
export function chunkFastCdc(bytes: Uint8Array): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  let start = 0;
  while (start < bytes.length) {
    const remaining = bytes.length - start;
    if (remaining <= CDC_MIN_BYTES) {
      chunks.push(bytes.subarray(start));
      break;
    }
    const window = Math.min(remaining, CDC_MAX_BYTES);
    let hash = 0;
    let cut = window; // brak granicy w oknie = cięcie na maksimum
    for (let n = 0; n < window; n += 1) {
      hash = ((hash << 1) + GEAR[bytes[start + n]!]) >>> 0;
      if (n + 1 < CDC_MIN_BYTES) continue;
      const mask = n + 1 < CDC_AVG_BYTES ? MASK_STRICT : MASK_LOOSE;
      if ((hash & mask) === 0) {
        cut = n + 1;
        break;
      }
    }
    chunks.push(bytes.subarray(start, start + cut));
    start += cut;
  }
  return chunks;
}

/* ------------------------------------------------------------------ */
/* Cięcie po sekcjach konwertera (granice semantyczne twarde)          */
/* ------------------------------------------------------------------ */

export interface SectionChunk {
  /** Kotwica sekcji z konwertera (`sNNNN`) albo numer porządkowy. */
  readonly anchor: string;
  readonly bytes: Uint8Array;
}

const ANCHOR_PATTERN = /<!--\s*chunk:(s\d+)\s*-->/g;

/** Podział treści kanonicznej na sekcje (teksty) — wspólny dla cięcia
 * sekcyjnego i dla mapy kotwic w manifeście wersji. */
function splitSections(canonical: string): { anchor: string; text: string }[] {
  const sections: { anchor: string; text: string }[] = [];
  const anchors = [...canonical.matchAll(ANCHOR_PATTERN)];
  if (anchors.length > 0) {
    // Treść przed pierwszą kotwicą (frontmatter) to sekcja s0000.
    const head = canonical.slice(0, anchors[0]!.index ?? 0);
    if (head.trim().length > 0) sections.push({ anchor: "s0000", text: head });
    for (let i = 0; i < anchors.length; i += 1) {
      const from = anchors[i]!.index ?? 0;
      const to = i + 1 < anchors.length ? (anchors[i + 1]!.index ?? canonical.length) : canonical.length;
      sections.push({ anchor: anchors[i]![1]!, text: canonical.slice(from, to) });
    }
    return sections;
  }
  const lines = canonical.split(/(?<=\n)/);
  let current: string[] = [];
  let index = 0;
  const flush = () => {
    if (current.length > 0) {
      sections.push({ anchor: `s${String(index).padStart(4, "0")}`, text: current.join("") });
      index += 1;
      current = [];
    }
  };
  for (const line of lines) {
    if (/^#{1,3}\s/.test(line) && current.join("").trim().length > 0) flush();
    current.push(line);
  }
  flush();
  return sections;
}

export interface SectionRange {
  readonly anchor: string;
  /** Zakres bajtów sekcji w treści kanonicznej (UTF-8), [start, end). */
  readonly startByte: number;
  readonly endByte: number;
}

/** Zakresy bajtowe sekcji w treści kanonicznej — podstawa mapy kotwic. */
export function sectionRanges(canonical: string): SectionRange[] {
  const encoder = new TextEncoder();
  const ranges: SectionRange[] = [];
  let offset = 0;
  for (const section of splitSections(canonical)) {
    const size = encoder.encode(section.text).length;
    ranges.push({ anchor: section.anchor, startByte: offset, endByte: offset + size });
    offset += size;
  }
  return ranges;
}

/**
 * Dzieli treść kanoniczną (Markdown konwertera) na sekcje: najpierw po
 * kotwicach konwertera `<!-- chunk:sNNNN -->`, a gdy ich nie ma — po
 * nagłówkach Markdown poziomu 1–3. Granica sekcji jest twarda: kawałek
 * nigdy nie przekracza sekcji (adresowalność cytatów), a sekcja dłuższa
 * niż CDC_MAX_BYTES jest dzielona FastCDC wewnątrz siebie.
 */
export function chunkBySections(canonical: string): SectionChunk[] {
  const encoder = new TextEncoder();
  const sections = splitSections(canonical);
  const out: SectionChunk[] = [];
  for (const section of sections) {
    const bytes = encoder.encode(section.text);
    if (bytes.length <= CDC_MAX_BYTES) {
      out.push({ anchor: section.anchor, bytes });
    } else {
      for (const part of chunkFastCdc(bytes)) {
        out.push({ anchor: section.anchor, bytes: part });
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Wersja = lista hashy; delta; Merkle                                 */
/* ------------------------------------------------------------------ */

export interface ChunkRef {
  readonly sha256: string;
  readonly sizeBytes: number;
}

export function chunkRefs(chunks: readonly Uint8Array[]): ChunkRef[] {
  return chunks.map((bytes) => ({ sha256: sha256Hex(bytes), sizeBytes: bytes.length }));
}

export type DeltaOp =
  | { readonly kind: "copy"; readonly from: number; readonly count: number }
  | { readonly kind: "insert"; readonly hashes: readonly string[] };

/**
 * Różnica list hashy: wspólny prefiks i sufiks kopiują się z poprzedniej
 * wersji, środek jest wstawką. Świadomie prosty algorytm (bez pełnego
 * LCS): dla delt dokumentów (edycje lokalne) prefiks/sufiks łapie
 * zdecydowaną większość niezmienionej treści, a prostota jest dowodliwa.
 */
export function diffChunkLists(
  previous: readonly string[],
  next: readonly string[],
): { ops: DeltaOp[]; newHashes: string[] } {
  let prefix = 0;
  while (
    prefix < previous.length &&
    prefix < next.length &&
    previous[prefix] === next[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < previous.length - prefix &&
    suffix < next.length - prefix &&
    previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const ops: DeltaOp[] = [];
  if (prefix > 0) ops.push({ kind: "copy", from: 0, count: prefix });
  const inserted = next.slice(prefix, next.length - suffix);
  if (inserted.length > 0) ops.push({ kind: "insert", hashes: inserted });
  if (suffix > 0) {
    ops.push({ kind: "copy", from: previous.length - suffix, count: suffix });
  }
  const known = new Set(previous);
  const newHashes = [...new Set(inserted.filter((hash) => !known.has(hash)))];
  return { ops, newHashes };
}

/** Odtwarza pełną listę hashy wersji z listy poprzedniej i jej delty. */
export function applyDelta(
  previous: readonly string[],
  ops: readonly DeltaOp[],
): string[] {
  const out: string[] = [];
  for (const op of ops) {
    if (op.kind === "copy") {
      out.push(...previous.slice(op.from, op.from + op.count));
    } else {
      out.push(...op.hashes);
    }
  }
  return out;
}

/** Korzeń Merklego listy hashy kawałków — odcisk całej wersji jedną liczbą. */
export function merkleRoot(hashes: readonly string[]): string {
  if (hashes.length === 0) return sha256Hex(new Uint8Array(0));
  let level: Uint8Array[] = hashes.map((hash) => Buffer.from(hash, "hex"));
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i]!;
      const right = level[i + 1] ?? left;
      next.push(createHash("sha256").update(Buffer.concat([left, right])).digest());
    }
    level = next;
  }
  return Buffer.from(level[0]!).toString("hex");
}

/* ------------------------------------------------------------------ */
/* Klucze fizyczne i walidacja zakresu organizacji                     */
/* ------------------------------------------------------------------ */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Fizyczny klucz kawałka w magazynie obiektów. Zakres organizacji jest
 * CZĘŚCIĄ ADRESU (prefiks `chunks/<org_id>/`), nie tylko wierszem indeksu:
 * deduplikacja między organizacjami jest niemożliwa konstrukcyjnie, bo
 * ten sam tekst w dwóch organizacjach ma dwa różne adresy fizyczne.
 */
export function chunkStorageKey(organizationId: string, sha256: string): string {
  if (!UUID_PATTERN.test(organizationId)) {
    throw new Error("Invalid organization id for chunk storage key");
  }
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error("Invalid SHA-256 for chunk storage key");
  }
  return `chunks/${organizationId}/${sha256.slice(0, 2)}/${sha256}`;
}

/* ------------------------------------------------------------------ */
/* Plan wersji — hybryda C (werdykt CORE, bramka 2)                    */
/* ------------------------------------------------------------------ */

/**
 * Dokument krótszy niż ten próg jest jednym kawałkiem: przy tej skali
 * dedup kawałkowy nie istnieje (pomiar E0: faktury XML ~1,2 KB mają
 * zmienne pola w każdym potencjalnym kawałku), a dedup całości robi
 * warstwa plików `documents`. Jeden kawałek = zero narzutu indeksu.
 */
export const SMALL_DOCUMENT_BYTES = 4096;

export interface AnchorSpan {
  readonly anchor: string;
  /** Numery porządkowe kawałków, które sekcja pokrywa (włącznie). */
  readonly fromChunk: number;
  readonly toChunk: number;
}

export interface VersionManifest {
  readonly method: "fastcdc-hybrid-c";
  readonly cdcParams: string;
  readonly smallDocument: boolean;
  readonly anchors: readonly AnchorSpan[];
}

export interface VersionPlan {
  readonly canonicalBytes: Uint8Array;
  readonly canonicalSha256: string;
  readonly chunks: readonly Uint8Array[];
  readonly refs: readonly ChunkRef[];
  readonly merkleRoot: string;
  readonly manifest: VersionManifest;
}

/**
 * Plan zapisu jednej wersji treści kanonicznej: FastCDC jako metoda
 * magazynowa, sekcje wyłącznie jako mapa kotwic w manifeście (werdykt
 * CORE na bramce 2 — hybryda C). Kotwica wskazuje zakres kawałków,
 * więc cytat `dokument#sNNNN` da się zweryfikować bez cięcia po sekcjach.
 */
export function buildVersionPlan(canonical: string): VersionPlan {
  const canonicalBytes = new TextEncoder().encode(canonical);
  const smallDocument = canonicalBytes.length < SMALL_DOCUMENT_BYTES;
  const chunks = smallDocument
    ? [canonicalBytes]
    : chunkFastCdc(canonicalBytes);
  const refs = chunkRefs(chunks);
  // Zakresy bajtowe kawałków (kolejne, bez luk) do mapowania sekcji.
  const chunkEnds: number[] = [];
  let offset = 0;
  for (const chunk of chunks) {
    offset += chunk.length;
    chunkEnds.push(offset);
  }
  const anchors: AnchorSpan[] = sectionRanges(canonical).map((range) => {
    let fromChunk = chunkEnds.findIndex((end) => end > range.startByte);
    let toChunk = chunkEnds.findIndex((end) => end >= range.endByte);
    if (fromChunk < 0) fromChunk = chunks.length - 1;
    if (toChunk < 0) toChunk = chunks.length - 1;
    return { anchor: range.anchor, fromChunk, toChunk };
  });
  return {
    canonicalBytes,
    canonicalSha256: sha256Hex(canonicalBytes),
    chunks,
    refs,
    merkleRoot: merkleRoot(refs.map((ref) => ref.sha256)),
    manifest: {
      method: "fastcdc-hybrid-c",
      cdcParams: CDC_PARAMS_VERSION,
      smallDocument,
      anchors,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Dziennik magazynu — łańcuch hashy per organizacja (jak audyt SALDO) */
/* ------------------------------------------------------------------ */

export const JOURNAL_GENESIS_HASH = "0".repeat(64);

export interface JournalEntryInput {
  readonly event: string;
  readonly documentId: string | null;
  readonly versionId: string | null;
  readonly detail: Readonly<Record<string, string | number | boolean | null>>;
}

export interface JournalEntry extends JournalEntryInput {
  readonly sequence: number;
  readonly previousHash: string;
  readonly hash: string;
}

function canonicalJournalEntry(
  input: JournalEntryInput,
  sequence: number,
  previousHash: string,
): string {
  const detail = Object.keys(input.detail)
    .sort()
    .map((key) => `${key}=${String(input.detail[key])}`)
    .join(";");
  return [
    "doc-store-journal/1",
    String(sequence),
    previousHash,
    input.event,
    input.documentId ?? "",
    input.versionId ?? "",
    detail,
  ].join("|");
}

/** Kolejny wpis dziennika na końcu łańcucha (łańcuch pusty = geneza). */
export function appendJournalEntry(
  chainTail: Pick<JournalEntry, "sequence" | "hash"> | null,
  input: JournalEntryInput,
): JournalEntry {
  const sequence = chainTail ? chainTail.sequence + 1 : 1;
  const previousHash = chainTail ? chainTail.hash : JOURNAL_GENESIS_HASH;
  return {
    ...input,
    sequence,
    previousHash,
    hash: sha256Hex(
      new TextEncoder().encode(canonicalJournalEntry(input, sequence, previousHash)),
    ),
  };
}

/** Weryfikacja całego łańcucha: sekwencja, powiązania i hashe wpisów. */
export function verifyJournalChain(
  chain: readonly JournalEntry[],
): boolean {
  let previousHash = JOURNAL_GENESIS_HASH;
  for (const [index, entry] of chain.entries()) {
    if (entry.sequence !== index + 1) return false;
    if (entry.previousHash !== previousHash) return false;
    const expected = sha256Hex(
      new TextEncoder().encode(
        canonicalJournalEntry(entry, entry.sequence, previousHash),
      ),
    );
    if (entry.hash !== expected) return false;
    previousHash = entry.hash;
  }
  return true;
}

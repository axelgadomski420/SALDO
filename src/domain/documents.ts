/**
 * Document intake core (SALDO DOCUMENT INTELLIGENCE foundation).
 *
 * Pure and testable: type detection trusts magic bytes, never the declared
 * MIME type or file name. Every accepted document receives an Evidence ID
 * that journal entries and audit events can cite.
 */

export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024; // 25 MB

export type DocumentFileType =
  | "pdf"
  | "jpeg"
  | "png"
  | "webp"
  | "xml"
  | "mt940"
  | "csv";

export interface DetectedDocumentType {
  readonly type: DocumentFileType;
  readonly mimeType: string;
  readonly extension: string;
}

const TYPES: Record<DocumentFileType, DetectedDocumentType> = {
  pdf: { type: "pdf", mimeType: "application/pdf", extension: "pdf" },
  jpeg: { type: "jpeg", mimeType: "image/jpeg", extension: "jpg" },
  png: { type: "png", mimeType: "image/png", extension: "png" },
  webp: { type: "webp", mimeType: "image/webp", extension: "webp" },
  xml: { type: "xml", mimeType: "application/xml", extension: "xml" },
  mt940: { type: "mt940", mimeType: "text/plain", extension: "sta" },
  csv: { type: "csv", mimeType: "text/csv", extension: "csv" },
};

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return (
    bytes.length >= signature.length &&
    signature.every((byte, index) => bytes[index] === byte)
  );
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

function looksLikeXml(bytes: Uint8Array): boolean {
  // Structured invoices (e.g. KSeF FA) are XML. Accept an XML declaration or
  // a root element; reject HTML and binary content masquerading as XML.
  const head = ascii(bytes, 0, Math.min(bytes.length, 2048));
  if (head.includes("\0")) return false;
  const text = head.replace(/^\uFEFF/, "").trimStart();
  if (/^<!doctype\s+html/i.test(text) || /^<html[\s>]/i.test(text)) return false;
  return (
    /^<\?xml[\s?]/i.test(text) ||
    /^<!--/.test(text) ||
    /^<[A-Za-z_][\w:.-]*(\s[^>]*)?\/?>/.test(text)
  );
}

/**
 * Bank statements are plain text, so they are recognised by structure,
 * not magic bytes: MT940 tags, or a CSV header naming a date and amount
 * column. Arbitrary text files stay rejected.
 */
function detectStatementType(bytes: Uint8Array): DetectedDocumentType | null {
  const head = ascii(bytes, 0, Math.min(bytes.length, 8192));
  if (head.includes("\0")) return null;
  if (/:((20|25|60[FM]|61)):/.test(head)) return TYPES.mt940;
  const firstLine = head.replace(/^\uFEFF/, "").split(/\r?\n/)[0] ?? "";
  const folded = firstLine
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ł/g, "l");
  const hasDate = /(data|date)/.test(folded);
  const hasAmount = /(kwota|amount|obciazenie|uznanie|debit|credit)/.test(folded);
  if (hasDate && hasAmount && /[;,\t]/.test(firstLine)) return TYPES.csv;
  // Historical invoice import CSV (onboarding): invoice number plus a
  // counterparty/NIP column. Still structure-based, never arbitrary text.
  const hasInvoiceNumber = /(numer|faktur|invoice)/.test(folded);
  const hasCounterparty = /(nip|kontrahent|nabywca|sprzedawca|odbiorca|dostawca)/.test(folded);
  if (hasInvoiceNumber && hasCounterparty && /[;,\t]/.test(firstLine)) return TYPES.csv;
  return null;
}

/** Detect the real file type from magic bytes; null when unsupported. */
export function detectDocumentType(
  bytes: Uint8Array,
): DetectedDocumentType | null {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return TYPES.pdf; // %PDF-
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return TYPES.jpeg;
  if (
    startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  ) {
    return TYPES.png;
  }
  if (
    bytes.length >= 12 &&
    ascii(bytes, 0, 4) === "RIFF" &&
    ascii(bytes, 8, 4) === "WEBP"
  ) {
    return TYPES.webp;
  }
  if (looksLikeXml(bytes)) return TYPES.xml;
  const statement = detectStatementType(bytes);
  if (statement) return statement;
  return null;
}

export type DocumentValidation =
  | {
      readonly ok: true;
      readonly detected: DetectedDocumentType;
      readonly sizeBytes: number;
    }
  | { readonly ok: false; readonly status: number; readonly error: string };

export function validateDocumentBytes(bytes: Uint8Array): DocumentValidation {
  if (bytes.length === 0) {
    return { ok: false, status: 400, error: "Plik jest pusty." };
  }
  if (bytes.length > MAX_DOCUMENT_BYTES) {
    return {
      ok: false,
      status: 413,
      error: `Plik jest za duży. Maksymalny rozmiar dokumentu to ${MAX_DOCUMENT_BYTES / (1024 * 1024)} MB.`,
    };
  }
  const detected = detectDocumentType(bytes);
  if (!detected) {
    return {
      ok: false,
      status: 415,
      error:
        "Nieobsługiwany typ pliku. SALDO przyjmuje dokumenty PDF, JPEG, PNG, WebP, XML (faktury ustrukturyzowane), wyciągi bankowe MT940/CSV oraz pliki importu faktur CSV.",
    };
  }
  return { ok: true, detected, sizeBytes: bytes.length };
}

/**
 * Evidence ID: EV-<year>-<16 Crockford base32 chars in 4 groups>, e.g.
 * EV-2026-8K2M-4QX7-9TBD-3F6H. 80 bits of entropy make collisions
 * practically impossible; uniqueness per organization is also enforced
 * by a database constraint.
 */
const BASE32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford, no I/L/O/U
export const EVIDENCE_ID_PATTERN =
  /^EV-\d{4}-[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/;

export function generateEvidenceId(year: number, entropy: Uint8Array): string {
  if (!Number.isInteger(year) || year < 2000 || year > 9999) {
    throw new Error(`Invalid Evidence ID year: ${year}`);
  }
  if (entropy.length < 10) {
    throw new Error("Evidence ID needs at least 10 bytes of entropy");
  }
  let bits = 0;
  let value = 0;
  let suffix = "";
  for (const byte of entropy.subarray(0, 10)) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      suffix += BASE32[(value >>> bits) & 31];
    }
  }
  const groups = suffix.match(/.{4}/g) ?? [];
  return `EV-${year}-${groups.join("-")}`;
}

export function isValidEvidenceId(value: string): boolean {
  return EVIDENCE_ID_PATTERN.test(value);
}

/**
 * Storage key derived only from the organization id and the content hash —
 * never from the user-supplied file name, so path traversal through a
 * crafted name is impossible by construction.
 */
export function storageKeyFor(
  organizationId: string,
  sha256: string,
  extension: string,
): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(organizationId)) {
    throw new Error("Invalid organization id for storage key");
  }
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error("Invalid SHA-256 for storage key");
  }
  if (!Object.values(TYPES).some((t) => t.extension === extension)) {
    throw new Error(`Unsupported document extension: ${extension}`);
  }
  return `organizations/${organizationId}/documents/${sha256.slice(0, 2)}/${sha256}.${extension}`;
}

/** Display-safe original file name: basename only, no control characters. */
export function sanitizeOriginalFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return (cleaned || "dokument").slice(0, 255);
}

export type UploadDecision<T> =
  | { readonly action: "store" }
  | { readonly action: "duplicate"; readonly existing: T };

/** Same content hash inside one organization means the same document. */
export function decideUpload<T>(existing: T | null | undefined): UploadDecision<T> {
  return existing
    ? { action: "duplicate", existing }
    : { action: "store" };
}

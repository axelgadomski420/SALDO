/**
 * SALDO privacy / GDPR domain (P0-9): legal document versions, consent
 * evaluation, retention policy, export sanitization, a dependency-free
 * ZIP writer (stored entries), download-token and deletion-grace rules,
 * and legal-hold categories.
 *
 * Legal texts are DRAFTS for a lawyer (docs/legal/) — this module is the
 * mechanism, not legal advice. Export minimization rule: secrets never
 * leave in an export (password hashes, tokens, API keys, encrypted
 * credentials, provider secrets, session token hashes, recovery-code
 * hashes, consent-state hashes, hosted-invoice URLs that embed tokens).
 * Full IBANs are never stored by SALDO (masked + hash only), so exports
 * carry the masked form and never the hash. Document SHA-256 checksums
 * stay: they are integrity evidence, not secrets.
 */

export const LEGAL_DRAFT_NOTICE =
  "SZKIC DO WERYFIKACJI PRAWNIKA — ten dokument nie jest poradą prawną ani obowiązującą treścią prawną do czasu zatwierdzenia przez prawnika i uzupełnienia danych podmiotu.";

export type LegalDocumentKind = "terms" | "privacy" | "dpa" | "cookies";
export type ConsentKind = "terms" | "privacy" | "marketing";

export interface LegalDocumentVersion {
  readonly kind: LegalDocumentKind;
  readonly version: string;
  readonly title: string;
  readonly path: string;
}

export const LEGAL_DOCUMENT_VERSION = "2026-12-12-draft.1";

export const CURRENT_LEGAL_DOCUMENTS: readonly LegalDocumentVersion[] = [
  { kind: "terms", version: LEGAL_DOCUMENT_VERSION, title: "Regulamin SALDO", path: "/legal/regulamin" },
  { kind: "privacy", version: LEGAL_DOCUMENT_VERSION, title: "Polityka prywatności SALDO", path: "/legal/prywatnosc" },
  { kind: "dpa", version: LEGAL_DOCUMENT_VERSION, title: "Umowa powierzenia przetwarzania danych (DPA)", path: "/legal/dpa" },
  { kind: "cookies", version: LEGAL_DOCUMENT_VERSION, title: "Polityka cookies SALDO", path: "/legal/cookies" },
];

export const REQUIRED_CONSENTS: readonly ConsentKind[] = ["terms", "privacy"];

export interface ConsentRecordLike {
  readonly documentKind: ConsentKind;
  readonly documentVersion: string;
  readonly granted: boolean;
  readonly createdAt: Date;
}

export interface ConsentStatus {
  readonly terms: { accepted: boolean; version: string | null; currentVersion: string };
  readonly privacy: { accepted: boolean; version: string | null; currentVersion: string };
  readonly marketing: { granted: boolean; version: string | null };
  /** Required documents whose current version is not accepted yet. */
  readonly missing: readonly ConsentKind[];
  readonly acceptanceRequired: boolean;
}

/** Latest record per kind decides; required kinds must match current version. */
export function evaluateConsents(
  records: readonly ConsentRecordLike[],
  currentVersion: string = LEGAL_DOCUMENT_VERSION,
): ConsentStatus {
  const latest = new Map<ConsentKind, ConsentRecordLike>();
  for (const record of records) {
    const previous = latest.get(record.documentKind);
    if (!previous || record.createdAt.getTime() >= previous.createdAt.getTime()) {
      latest.set(record.documentKind, record);
    }
  }
  const required = (kind: "terms" | "privacy") => {
    const record = latest.get(kind);
    return {
      accepted: record?.granted === true && record.documentVersion === currentVersion,
      version: record?.documentVersion ?? null,
      currentVersion,
    };
  };
  const terms = required("terms");
  const privacy = required("privacy");
  const marketingRecord = latest.get("marketing");
  const missing: ConsentKind[] = [];
  if (!terms.accepted) missing.push("terms");
  if (!privacy.accepted) missing.push("privacy");
  return {
    terms,
    privacy,
    marketing: {
      granted: marketingRecord?.granted === true,
      version: marketingRecord?.documentVersion ?? null,
    },
    missing,
    acceptanceRequired: missing.length > 0,
  };
}

/* --------------------------- Retention --------------------------- */

export interface RetentionRule {
  readonly category: string;
  readonly labelPl: string;
  readonly retentionPl: string;
  readonly basisPl: string;
}

/**
 * Retention policy shown in UI/docs. Periods marked "do potwierdzenia"
 * are mechanism defaults a lawyer/accountant must confirm per client type.
 */
export const RETENTION_POLICY: readonly RetentionRule[] = [
  {
    category: "account",
    labelPl: "Konto użytkownika i sesje",
    retentionPl: "Do usunięcia konta (karencja 14 dni), sesje wygasają po 30 dniach / limicie bezczynności",
    basisPl: "Umowa o świadczenie usługi; prawo do usunięcia danych (RODO art. 17)",
  },
  {
    category: "accounting-tax",
    labelPl: "Księgi, faktury, dokumenty źródłowe i dane podatkowe",
    retentionPl: "Legal hold orientacyjnie 5 lat od końca roku podatkowego — do potwierdzenia przez prawnika/księgowość",
    basisPl: "Obowiązki przechowywania dokumentacji księgowej i podatkowej (do potwierdzenia: ustawa o rachunkowości / Ordynacja podatkowa)",
  },
  {
    category: "billing",
    labelPl: "Faktury abonamentowe SALDO i zdarzenia płatności",
    retentionPl: "Legal hold jak dokumentacja księgowa — do potwierdzenia",
    basisPl: "Obowiązki księgowe sprzedawcy usługi (do potwierdzenia)",
  },
  {
    category: "audit",
    labelPl: "Dziennik audytu (łańcuch hashy)",
    retentionPl: "Anonimizowany tombstone po usunięciu organizacji; łańcuch hashy zachowany",
    basisPl: "Rozliczalność i bezpieczeństwo; minimalizacja danych osobowych w tombstone",
  },
  {
    category: "agents",
    labelPl: "Ustalenia agentów, doświadczenia, briefingi, raporty",
    retentionPl: "Do usunięcia organizacji; eksport dostępny przed usunięciem",
    basisPl: "Umowa o świadczenie usługi",
  },
  {
    category: "banking",
    labelPl: "Transakcje bankowe (IBAN wyłącznie maskowany)",
    retentionPl: "Do usunięcia organizacji; pełny IBAN nigdy nie jest przechowywany",
    basisPl: "Umowa; minimalizacja danych",
  },
  {
    category: "exports",
    labelPl: "Pakiety eksportu danych",
    retentionPl: "Link jednorazowy ważny 24 h; plik usuwany po pobraniu albo wygaśnięciu",
    basisPl: "Minimalizacja i bezpieczeństwo eksportu",
  },
  {
    category: "backups",
    labelPl: "Kopie zapasowe bazy",
    retentionPl: "Retencja kopii 7 dziennych / 4 tygodniowe / 6 miesięcznych (docs/BACKUP_RESTORE.md); usunięte dane znikają z kopii po rotacji",
    basisPl: "Bezpieczeństwo i odtwarzalność; informacja dla klienta w polityce prywatności",
  },
  {
    category: "consents",
    labelPl: "Rejestr zgód i akceptacji dokumentów",
    retentionPl: "Do usunięcia konta; po anonimizacji wyłącznie statystyka bez identyfikatorów",
    basisPl: "Rozliczalność zgód (RODO art. 7)",
  },
];

/* ------------------------- Export scrubbing ------------------------ */

const SECRET_KEY_PATTERN =
  /(password|passwd|token|secret|api[_-]?key|encrypted|credential|recovery|consent_state|provider_secret|hosted_invoice_url|invoice_pdf_url|storage_key|raw_text$|iban_hash|dedupe_hash|cache_hash|response_text)/i;

/** Keys that look secret-adjacent but are integrity evidence we keep. */
const KEEP_KEYS = new Set(["sha256", "evidence_id", "evidenceid"]);

export function isSecretExportKey(key: string): boolean {
  if (KEEP_KEYS.has(key.toLowerCase())) return false;
  // *_hash is dropped except the document checksum kept above.
  if (/_hash$/i.test(key)) return true;
  return SECRET_KEY_PATTERN.test(key);
}

/**
 * Deep-scrub a value for export: drop secret-named keys at any depth,
 * convert Dates/BigInts to JSON-safe forms. The export queries already
 * select explicit columns; this is the second line of defence.
 */
export function scrubForExport(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(scrubForExport);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (isSecretExportKey(key)) continue;
      out[key] = scrubForExport(nested);
    }
    return out;
  }
  return value;
}

/** True when a serialized export still contains a forbidden marker. */
export function exportContainsSecret(serialized: string): boolean {
  return /(password_hash|token_hash|totp_secret|encrypted_token|encrypted_provider_secret|consent_state_hash|code_hash|scrypt\$)/i.test(
    serialized,
  );
}

/* -------------------------------- CSV ------------------------------ */

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const raw = value instanceof Date ? value.toISOString() : String(value);
  // CSV formula injection (audit SEC-09): neutralize cells Excel would
  // execute as formulas when an accountant opens the export.
  const text = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[";\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Polish-Excel CSV: semicolon separator, quoted cells when needed. */
export function toCsv(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
): string {
  const lines = [headers.map(csvCell).join(";")];
  for (const row of rows) lines.push(row.map(csvCell).join(";"));
  return `${lines.join("\r\n")}\r\n`;
}

/* -------------------------------- ZIP ------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
  readonly name: string;
  readonly data: Uint8Array;
}

function dosDateTime(date: Date): { time: number; day: number } {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  return {
    time:
      (date.getHours() << 11) |
      (date.getMinutes() << 5) |
      Math.floor(date.getSeconds() / 2),
    day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

export function assertSafeZipEntryName(name: string): void {
  if (
    !name ||
    name.startsWith("/") ||
    name.includes("\\") ||
    name.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error(`Niebezpieczna nazwa wpisu ZIP: ${name}`);
  }
}

/**
 * Minimal ZIP writer (stored, no compression) — export packages are
 * mostly already-compressed documents; avoiding a zip dependency keeps
 * the supply chain small. UTF-8 names flagged per APPNOTE.
 */
export function createZip(
  entries: readonly ZipEntry[],
  now: Date = new Date(),
): Buffer {
  const { time, day } = dosDateTime(now);
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    assertSafeZipEntryName(entry.name);
    const name = Buffer.from(entry.name, "utf8");
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 flag
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, Buffer.from(entry.data));

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);

    offset += local.length + name.length + entry.data.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, ...centralParts, end]);
}

/* ------------------- GDPR data-subject requests ------------------- */

/**
 * Data-subject request register (review of the HELP/PRIVACY increment):
 * every GDPR right gets a submittable request with a statutory response
 * deadline, not just a description. Rights that already have a self-service
 * action (access/portability → export, rectification → profile form,
 * erasure → deletion flow) stay self-service; the register covers all of
 * them plus restriction, objection and consent withdrawal, which need a
 * human decision by the controller. Deadline: one month from receipt
 * (GDPR art. 12(3)); extendable by two further months for complex cases,
 * which must be recorded as a status note — the register keeps due_at
 * honest instead of silently moving it.
 */
export const PRIVACY_REQUEST_TYPES = [
  "access",
  "rectification",
  "erasure",
  "restriction",
  "portability",
  "objection",
  "consent_withdrawal",
] as const;
export type PrivacyRequestType = (typeof PRIVACY_REQUEST_TYPES)[number];

export const PRIVACY_REQUEST_STATUSES = [
  "submitted",
  "in_progress",
  "completed",
  "rejected",
] as const;
export type PrivacyRequestStatus = (typeof PRIVACY_REQUEST_STATUSES)[number];

export function isPrivacyRequestType(value: unknown): value is PrivacyRequestType {
  return (
    typeof value === "string" &&
    (PRIVACY_REQUEST_TYPES as readonly string[]).includes(value)
  );
}

export const PRIVACY_REQUEST_RESPONSE_DAYS = 30;

/** Statutory response deadline: receipt + 30 days (art. 12(3) GDPR). */
export function privacyRequestDueAt(createdAt: Date): Date {
  return new Date(
    createdAt.getTime() + PRIVACY_REQUEST_RESPONSE_DAYS * 24 * 60 * 60 * 1000,
  );
}

export function privacyRequestOverdue(input: {
  readonly status: string;
  readonly dueAt: Date;
  readonly now?: Date;
}): boolean {
  if (input.status === "completed" || input.status === "rejected") return false;
  const now = input.now ?? new Date();
  return input.dueAt.getTime() < now.getTime();
}

/* --------------------- Tokens, grace, legal hold -------------------- */

export const EXPORT_DOWNLOAD_TTL_MS = 24 * 60 * 60 * 1000;
export const DELETION_GRACE_DAYS_DEFAULT = 14;

export function deletionGraceDays(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const parsed = Number(env.PRIVACY_DELETION_GRACE_DAYS ?? "");
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 90
    ? parsed
    : DELETION_GRACE_DAYS_DEFAULT;
}

export function deletionScheduledFor(now: Date, graceDays: number): Date {
  return new Date(now.getTime() + graceDays * 24 * 60 * 60 * 1000);
}

export type ExportTokenState = "active" | "expired" | "downloaded" | "missing";

export function exportTokenState(input: {
  readonly status: string;
  readonly expiresAt: Date | null;
  readonly downloadedAt: Date | null;
  readonly now?: Date;
}): ExportTokenState {
  if (input.downloadedAt || input.status === "downloaded") return "downloaded";
  if (input.status !== "ready") return "missing";
  const now = input.now ?? new Date();
  if (input.expiresAt && input.expiresAt.getTime() <= now.getTime()) {
    return "expired";
  }
  return "active";
}

export type LegalHoldCategory = "accounting-tax" | "billing" | "audit";

export const LEGAL_HOLD_BASIS: Record<LegalHoldCategory, string> = {
  "accounting-tax":
    "Obowiązek przechowywania dokumentacji księgowej i podatkowej (orientacyjnie 5 lat od końca roku podatkowego) — podstawa i okres do potwierdzenia przez prawnika/księgowość.",
  billing:
    "Obowiązek przechowywania faktur abonamentowych i dokumentacji rozliczeń (orientacyjnie jak dokumentacja księgowa) — do potwierdzenia przez prawnika.",
  audit:
    "Rozliczalność operacji; dziennik audytu anonimizowany jako tombstone z zachowanym łańcuchem hashy.",
};

/** Orientative: 31 Dec of (current year + 5). Lawyer confirms per client. */
export function legalHoldRetainUntil(now: Date = new Date()): string {
  return `${now.getUTCFullYear() + 5}-12-31`;
}

export function legalHoldActive(
  hold: { status: string; retainUntil: string | Date } | null,
  now: Date = new Date(),
): boolean {
  if (!hold || hold.status !== "active") return false;
  const until =
    hold.retainUntil instanceof Date
      ? hold.retainUntil
      : new Date(`${hold.retainUntil}T23:59:59.999Z`);
  return until.getTime() >= now.getTime();
}

/** Tables retained while the accounting-tax hold is active. */
export const ACCOUNTING_TAX_TABLES: readonly string[] = [
  "documents",
  "sales_invoices",
  "sales_invoice_lines",
  "purchase_invoice_data",
  "journal_entries",
  "journal_lines",
  "journal_entry_evidence",
  "accounts",
  "accounting_periods",
  "posting_proposals",
  "posting_rules",
  "tax_settings",
  "tax_obligations",
  "bank_connections",
  "bank_accounts",
  "bank_transactions",
  "transaction_matches",
  "ksef_connections",
  "grant_projects",
  "grant_budget_lines",
  "grant_tranches",
  "project_cost_allocations",
  "donations",
  "donation_allocations",
  "grant_deadlines",
  "onboarding_imports",
];

export function anonymizedUserEmail(userId: string): string {
  return `deleted+${userId}@deleted.invalid`;
}

export const ANONYMIZED_USER_NAME = "Konto usunięte";
export const ANONYMIZED_ORGANIZATION_NAME = "Organizacja usunięta";

/**
 * Audit tombstone details: keep action/subject/sequence/hash chain, drop
 * anything that could identify a person. Actor becomes a fixed marker.
 */
export function tombstoneAuditDetails(
  details: Record<string, unknown> | null | undefined,
): Record<string, string> {
  const kept: Record<string, string> = { tombstone: "true" };
  for (const key of ["kind", "taxRegime", "role", "status"]) {
    const value = details?.[key];
    if (typeof value === "string" && value.length <= 40) kept[key] = value;
  }
  return kept;
}

/**
 * Tombstone an audit chain: actor/details are anonymized, the original
 * hash is kept in details as provenance, and hashes are recomputed over
 * the tombstoned events so verifyAuditChain still passes end to end.
 */
export function tombstoneAuditChain<
  T extends {
    sequence: number;
    previousHash: string;
    hash: string;
    actor: string;
    details?: Record<string, unknown> | null;
  },
>(
  events: readonly T[],
  recompute: (event: T, previousHash: string) => string,
  genesisHash: string,
): T[] {
  let previousHash = genesisHash;
  return events.map((event) => {
    const tombstoned = {
      ...event,
      actor: "deleted",
      details: {
        ...tombstoneAuditDetails(
          (event.details ?? {}) as Record<string, unknown>,
        ),
        originalHash: event.hash,
      },
      previousHash,
      hash: "",
    } as T;
    tombstoned.hash = recompute(tombstoned, previousHash);
    previousHash = tombstoned.hash;
    return tombstoned;
  });
}

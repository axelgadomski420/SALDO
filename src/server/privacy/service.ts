import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { canonicalEvent, GENESIS_HASH, type AuditEvent } from "../../domain/audit.ts";
import {
  ANONYMIZED_ORGANIZATION_NAME,
  ANONYMIZED_USER_NAME,
  CURRENT_LEGAL_DOCUMENTS,
  EXPORT_DOWNLOAD_TTL_MS,
  LEGAL_DOCUMENT_VERSION,
  LEGAL_HOLD_BASIS,
  RETENTION_POLICY,
  anonymizedUserEmail,
  deletionGraceDays,
  deletionScheduledFor,
  evaluateConsents,
  exportTokenState,
  isPrivacyRequestType,
  privacyRequestDueAt,
  privacyRequestOverdue,
  legalHoldActive,
  legalHoldRetainUntil,
  toCsv,
  tombstoneAuditChain,
  type ConsentKind,
  type ConsentStatus,
  type LegalHoldCategory,
} from "../../domain/privacy.ts";
import { appendAudit } from "../audit.ts";
import { appendAuthAudit, type RequestMetadata } from "../auth/audit.ts";
import { verifyPassword } from "../auth/passwords.ts";
import { verifySecondFactor } from "../auth/account.ts";
import { cancelSubscriptionImmediately } from "../billing/service.ts";
import { getDocumentStorage } from "../documents/storage.ts";
import {
  COOKIE_POLICY_VERSION,
  normalizeCookieChoice,
  privacyOperatorConfig,
  type CookieConsentChoice,
} from "../../domain/cookies.ts";
import {
  buildOrganizationExport,
  buildUserExport,
} from "./exportPackage.ts";

/**
 * Privacy / GDPR service (P0-9): versioned consents, data export jobs
 * with one-time download tokens, deletion requests with a grace period,
 * legal holds, and the purge that anonymizes tombstones while keeping
 * the audit hash chain verifiable. Legal texts are drafts for a lawyer;
 * this service is the mechanism, not legal advice.
 */

export class PrivacyError extends Error {
  readonly status: number;
  readonly extra: Record<string, unknown>;
  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

type Queryable = Pool | PoolClient;

const sha256Hex = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/* ------------------------- GDPR requests --------------------------- */

export interface PrivacyRequestEntry {
  readonly id: string;
  readonly type: string;
  readonly status: string;
  readonly note: string | null;
  readonly resolutionNote: string | null;
  readonly organizationId: string | null;
  readonly dueAt: string;
  readonly overdue: boolean;
  readonly resolvedAt: string | null;
  readonly createdAt: string;
}

function mapPrivacyRequest(row: Record<string, unknown>): PrivacyRequestEntry {
  const dueAt = new Date(row.due_at as string);
  return {
    id: String(row.id),
    type: String(row.type),
    status: String(row.status),
    note: (row.note as string | null) ?? null,
    resolutionNote: (row.resolution_note as string | null) ?? null,
    organizationId: (row.organization_id as string | null) ?? null,
    dueAt: dueAt.toISOString(),
    overdue: privacyRequestOverdue({ status: String(row.status), dueAt }),
    resolvedAt: row.resolved_at
      ? new Date(row.resolved_at as string).toISOString()
      : null,
    createdAt: new Date(row.created_at as string).toISOString(),
  };
}

/**
 * Submit a data-subject request (GDPR art. 12). Every right is covered;
 * self-service rights (export, rectification form, deletion flow) stay
 * available in parallel — the register gives each request a status and
 * the statutory 30-day response deadline instead of a description only.
 */
export async function createPrivacyRequest(
  pool: Pool,
  input: {
    userId: string;
    type: unknown;
    note?: unknown;
    organizationId?: unknown;
    metadata?: RequestMetadata;
  },
): Promise<PrivacyRequestEntry[]> {
  if (!isPrivacyRequestType(input.type)) {
    throw new PrivacyError(400, "Nieznany rodzaj żądania RODO.");
  }
  const note =
    typeof input.note === "string" ? input.note.trim().slice(0, 2000) : "";
  let organizationId: string | null = null;
  if (typeof input.organizationId === "string" && input.organizationId) {
    const { rows } = await pool.query(
      `select 1 from memberships where user_id = $1 and organization_id = $2`,
      [input.userId, input.organizationId],
    );
    if (rows.length === 0) {
      throw new PrivacyError(404, "Nie znaleziono organizacji.");
    }
    organizationId = input.organizationId;
  }
  const now = new Date();
  await pool.query(
    `insert into privacy_requests
       (user_id, organization_id, type, note, due_at)
     values ($1, $2, $3, $4, $5)`,
    [input.userId, organizationId, input.type, note || null, privacyRequestDueAt(now)],
  );
  await appendAuthAudit(pool, {
    userId: input.userId,
    action: "privacy_request.submitted",
    subject: "privacy",
    details: { type: input.type },
    metadata: input.metadata,
  });
  return listPrivacyRequests(pool, input.userId);
}

export async function listPrivacyRequests(
  pool: Pool,
  userId: string,
  limit = 50,
): Promise<PrivacyRequestEntry[]> {
  const { rows } = await pool.query(
    `select id, type, status, note, resolution_note, organization_id,
            due_at, resolved_at, created_at
       from privacy_requests where user_id = $1
      order by created_at desc limit $2`,
    [userId, limit],
  );
  return (rows as Record<string, unknown>[]).map(mapPrivacyRequest);
}

/* ------------------------------ Consents ----------------------------- */

export async function recordConsents(
  db: Queryable,
  input: {
    userId: string;
    organizationId?: string | null;
    entries: readonly { kind: ConsentKind; granted: boolean }[];
    source: "registration" | "invitation" | "login" | "settings";
    metadata?: RequestMetadata;
  },
): Promise<void> {
  for (const entry of input.entries) {
    await db.query(
      `insert into consent_records
         (user_id, organization_id, document_kind, document_version, granted,
          source, ip_address, user_agent)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        input.userId,
        input.organizationId ?? null,
        entry.kind,
        LEGAL_DOCUMENT_VERSION,
        entry.granted,
        input.source,
        input.metadata?.ipAddress ?? null,
        input.metadata?.userAgent ?? null,
      ],
    );
  }
}

export async function loadConsentStatus(
  pool: Pool,
  userId: string,
): Promise<ConsentStatus> {
  const { rows } = await pool.query(
    `select document_kind, document_version, granted, created_at
       from consent_records where user_id = $1 order by created_at asc`,
    [userId],
  );
  return evaluateConsents(
    (rows as Record<string, unknown>[]).map((row) => ({
      documentKind: row.document_kind as ConsentKind,
      documentVersion: row.document_version as string,
      granted: row.granted as boolean,
      createdAt: new Date(row.created_at as string),
    })),
  );
}

/**
 * New legal-document version enforcement: organization work is blocked
 * until the current terms/privacy are accepted. Privacy, billing and
 * legal-read permissions always pass, so the user can accept, export,
 * pay or delete instead of being locked out.
 */
export async function legalAcceptanceBlock(
  pool: Pool,
  userId: string,
  permission: string,
): Promise<string | null> {
  if (
    permission.startsWith("privacy:") ||
    permission.startsWith("billing:") ||
    permission === "legal:read"
  ) {
    return null;
  }
  const status = await loadConsentStatus(pool, userId).catch(() => null);
  if (!status || !status.acceptanceRequired) return null;
  return "Obowiązuje nowa wersja dokumentów prawnych SALDO. Zaakceptuj regulamin i politykę prywatności w ustawieniach prywatności, aby kontynuować pracę w organizacji. Eksport danych i rozliczenia pozostają dostępne.";
}

export async function updateConsent(
  pool: Pool,
  input: {
    userId: string;
    kind: unknown;
    granted: unknown;
    metadata?: RequestMetadata;
  },
): Promise<ConsentStatus> {
  const kind = input.kind;
  if (kind !== "terms" && kind !== "privacy" && kind !== "marketing") {
    throw new PrivacyError(400, "Nieznany rodzaj zgody.");
  }
  if (typeof input.granted !== "boolean") {
    throw new PrivacyError(400, "Podaj decyzję zgody (granted: true/false).");
  }
  if (!input.granted && kind !== "marketing") {
    throw new PrivacyError(
      422,
      "Regulamin i polityka prywatności są wymagane do korzystania z SALDO. Jeśli nie akceptujesz dokumentów, wyeksportuj dane i usuń konto w ustawieniach prywatności.",
    );
  }
  await recordConsents(pool, {
    userId: input.userId,
    entries: [{ kind, granted: input.granted }],
    source: "settings",
    metadata: input.metadata,
  });
  await appendAuthAudit(pool, {
    userId: input.userId,
    action: input.granted ? "consent.granted" : "consent.withdrawn",
    subject: kind,
    details: { version: LEGAL_DOCUMENT_VERSION },
    metadata: input.metadata,
  });
  return loadConsentStatus(pool, input.userId);
}

/* --------------------------- Cookie consents -------------------------- */

export interface CookieConsentHistoryEntry {
  readonly id: string;
  readonly policyVersion: string;
  readonly functional: boolean;
  readonly analytics: boolean;
  readonly marketing: boolean;
  readonly source: string;
  readonly createdAt: string;
}

/**
 * Record a cookie-category decision of a signed-in user. Anonymous
 * decisions never reach the server (they live in the browser only);
 * necessary cookies are not part of the choice by construction.
 */
export async function recordCookieConsent(
  pool: Pool,
  input: {
    userId: string;
    choice: unknown;
    source?: unknown;
    metadata?: RequestMetadata;
  },
): Promise<CookieConsentHistoryEntry[]> {
  const choice: CookieConsentChoice = normalizeCookieChoice(input.choice);
  const source =
    input.source === "settings" || input.source === "footer"
      ? input.source
      : "banner";
  await pool.query(
    `insert into cookie_consent_records
       (user_id, policy_version, functional, analytics, marketing, source,
        ip_address, user_agent)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      input.userId,
      COOKIE_POLICY_VERSION,
      choice.functional,
      choice.analytics,
      choice.marketing,
      source,
      input.metadata?.ipAddress ?? null,
      input.metadata?.userAgent ?? null,
    ],
  );
  await appendAuthAudit(pool, {
    userId: input.userId,
    action: "cookie_consent.recorded",
    subject: "cookies",
    details: {
      version: COOKIE_POLICY_VERSION,
      functional: String(choice.functional),
      analytics: String(choice.analytics),
      marketing: String(choice.marketing),
    },
    metadata: input.metadata,
  });
  return listCookieConsents(pool, input.userId);
}

export async function listCookieConsents(
  pool: Pool,
  userId: string,
  limit = 50,
): Promise<CookieConsentHistoryEntry[]> {
  const { rows } = await pool.query(
    `select id, policy_version, functional, analytics, marketing, source,
            created_at
       from cookie_consent_records where user_id = $1
      order by created_at desc limit $2`,
    [userId, limit],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: String(row.id),
    policyVersion: String(row.policy_version),
    functional: row.functional === true,
    analytics: row.analytics === true,
    marketing: row.marketing === true,
    source: String(row.source),
    createdAt: new Date(row.created_at as string).toISOString(),
  }));
}

export interface LegalConsentHistoryEntry {
  readonly id: string;
  readonly documentKind: string;
  readonly documentVersion: string;
  readonly granted: boolean;
  readonly source: string;
  readonly createdAt: string;
}

export async function listLegalConsentHistory(
  pool: Pool,
  userId: string,
  limit = 100,
): Promise<LegalConsentHistoryEntry[]> {
  const { rows } = await pool.query(
    `select id, document_kind, document_version, granted, source, created_at
       from consent_records where user_id = $1
      order by created_at desc limit $2`,
    [userId, limit],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: String(row.id),
    documentKind: String(row.document_kind),
    documentVersion: String(row.document_version),
    granted: row.granted === true,
    source: String(row.source),
    createdAt: new Date(row.created_at as string).toISOString(),
  }));
}

/**
 * Combined consent-history export (GDPR accountability, art. 7): legal
 * document acceptances and cookie-category decisions in one CSV.
 */
export function buildConsentHistoryCsv(input: {
  legal: readonly LegalConsentHistoryEntry[];
  cookies: readonly CookieConsentHistoryEntry[];
}): string {
  const rows: (readonly unknown[])[] = [];
  for (const entry of input.legal) {
    rows.push([
      entry.createdAt,
      "dokument prawny",
      entry.documentKind,
      entry.documentVersion,
      entry.granted ? "udzielona/akceptacja" : "wycofana/brak akceptacji",
      entry.source,
    ]);
  }
  for (const entry of input.cookies) {
    const granted = [
      entry.functional ? "funkcjonalne" : null,
      entry.analytics ? "analityczne" : null,
      entry.marketing ? "marketingowe" : null,
    ]
      .filter(Boolean)
      .join(", ");
    rows.push([
      entry.createdAt,
      "ciasteczka",
      "kategorie opcjonalne",
      entry.policyVersion,
      granted ? `dozwolone: ${granted}` : "tylko niezbędne",
      entry.source,
    ]);
  }
  rows.sort((a, b) => String(b[0]).localeCompare(String(a[0])));
  return toCsv(
    ["data", "rodzaj", "zakres", "wersja", "decyzja", "źródło"],
    rows,
  );
}

/* ------------------------- Profile rectification ---------------------- */

/**
 * GDPR art. 16 rectification of the account holder's own contact data.
 * The display name is corrected directly; the e-mail address is the
 * sign-in identifier, so it changes only through the verified e-mail
 * change flow — this function refuses to silently rewrite it.
 */
export async function updateDisplayName(
  pool: Pool,
  input: { userId: string; displayName: unknown; metadata?: RequestMetadata },
): Promise<{ email: string; displayName: string }> {
  const displayName =
    typeof input.displayName === "string" ? input.displayName.trim() : "";
  if (displayName.length < 2 || displayName.length > 120) {
    throw new PrivacyError(
      400,
      "Podaj imię i nazwisko (2–120 znaków) do sprostowania.",
    );
  }
  const { rows } = await pool.query(
    `update users set display_name = $2, updated_at = now()
      where id = $1 returning email, display_name`,
    [input.userId, displayName],
  );
  if (!rows[0]) throw new PrivacyError(404, "Nie znaleziono konta.");
  await appendAuthAudit(pool, {
    userId: input.userId,
    action: "profile.rectified",
    subject: "display_name",
    details: {},
    metadata: input.metadata,
  });
  return {
    email: String(rows[0].email),
    displayName: String(rows[0].display_name),
  };
}

/* ------------------------------ Overview ----------------------------- */

export async function getPrivacyOverview(
  pool: Pool,
  userId: string,
  organizationId: string | null,
) {
  const [consents, organizations, exports, deletions, subprocessors, legalDocuments] =
    await Promise.all([
      loadConsentStatus(pool, userId),
      pool.query(
        `select o.id, o.legal_name, o.kind, m.role,
                o.deletion_requested_at, o.deletion_scheduled_for, o.deleted_at
           from memberships m join organizations o on o.id = m.organization_id
          where m.user_id = $1 order by o.created_at`,
        [userId],
      ),
      pool.query(
        `select id, scope, organization_id, status, size_bytes, sha256,
                expires_at, downloaded_at, error, created_at, completed_at
           from data_export_jobs where requested_by = $1
          order by created_at desc limit 20`,
        [userId],
      ),
      pool.query(
        `select id, scope, organization_id, user_id, status, scheduled_for,
                cancelled_at, completed_at, report, error, created_at
           from deletion_requests
          where requested_by = $1 or user_id = $1
             or ($2::uuid is not null and organization_id = $2)
          order by created_at desc limit 20`,
        [userId, organizationId],
      ),
      pool.query(
        `select id, name, category, purpose, country, dpa_status,
                data_categories, optional, active, notes, updated_at
           from subprocessors where active order by optional, category, name`,
      ),
      pool.query(
        `select kind, version, title, effective_at, draft
           from legal_documents where is_current order by kind`,
      ),
    ]);

  let holds: Record<string, unknown>[] = [];
  if (organizationId) {
    const result = await pool.query(
      `select id, category, legal_basis, retain_until::text as retain_until, status, notes,
              created_at, released_at
         from legal_holds where organization_id = $1 order by created_at desc`,
      [organizationId],
    );
    holds = result.rows as Record<string, unknown>[];
  }

  const { rows: userRows } = await pool.query(
    `select email, display_name, deletion_requested_at, deletion_scheduled_for, deleted_at
       from users where id = $1`,
    [userId],
  );

  const [consentHistory, cookieConsents, privacyRequests] = await Promise.all([
    listLegalConsentHistory(pool, userId),
    listCookieConsents(pool, userId),
    listPrivacyRequests(pool, userId),
  ]);

  return {
    consents,
    consentHistory,
    cookieConsents,
    privacyRequests,
    operatorContact: privacyOperatorConfig(),
    profile: userRows[0]
      ? {
          email: String(userRows[0].email),
          displayName: String(userRows[0].display_name),
        }
      : null,
    legalDocuments: CURRENT_LEGAL_DOCUMENTS.map((doc) => ({ ...doc, draft: true })),
    legalDocumentsRegistry: legalDocuments.rows,
    organizations: (organizations.rows as Record<string, unknown>[]).map((row) => ({
      id: row.id,
      legalName: row.legal_name,
      kind: row.kind,
      role: row.role,
      deletionRequestedAt: row.deletion_requested_at,
      deletionScheduledFor: row.deletion_scheduled_for,
      deletedAt: row.deleted_at,
    })),
    accountDeletion: userRows[0] ?? null,
    exports: exports.rows,
    deletionRequests: deletions.rows,
    subprocessors: subprocessors.rows,
    retentionPolicy: RETENTION_POLICY,
    legalHolds: holds,
    deletionGraceDays: deletionGraceDays(),
  };
}

/* ------------------------------- Export ------------------------------ */

export interface ExportRequestResult {
  readonly jobId: string;
  readonly scope: "organization" | "user";
  readonly organizationId: string | null;
  /** Anchor organization for the OPERATOR task; null = process inline. */
  readonly anchorOrganizationId: string | null;
  readonly downloadToken: string;
  readonly downloadPath: string;
}

export async function requestExport(
  pool: Pool,
  input: {
    userId: string;
    scope: unknown;
    organizationId?: unknown;
    metadata?: RequestMetadata;
  },
): Promise<ExportRequestResult> {
  if (input.scope !== "organization" && input.scope !== "user") {
    throw new PrivacyError(400, "Zakres eksportu musi być organization albo user.");
  }
  let organizationId: string | null = null;
  let anchorOrganizationId: string | null = null;
  if (input.scope === "organization") {
    if (typeof input.organizationId !== "string" || !input.organizationId) {
      throw new PrivacyError(400, "Podaj organizację eksportu (organizationId).");
    }
    const { rows } = await pool.query(
      `select role from memberships where organization_id = $1 and user_id = $2`,
      [input.organizationId, input.userId],
    );
    const role = (rows[0] as { role: string } | undefined)?.role;
    if (!role) throw new PrivacyError(404, "Nie znaleziono organizacji.");
    if (role !== "owner") {
      throw new PrivacyError(
        403,
        "Pełny eksport danych organizacji może zlecić wyłącznie właściciel organizacji.",
      );
    }
    organizationId = input.organizationId;
    anchorOrganizationId = input.organizationId;
  } else {
    const { rows } = await pool.query(
      `select organization_id from memberships where user_id = $1
        order by created_at asc limit 1`,
      [input.userId],
    );
    anchorOrganizationId =
      (rows[0] as { organization_id: string } | undefined)?.organization_id ?? null;
  }

  const downloadToken = randomBytes(32).toString("base64url");
  const { rows } = await pool.query(
    `insert into data_export_jobs
       (scope, organization_id, user_id, requested_by, download_token_hash)
     values ($1, $2, $3, $4, $5)
     returning id`,
    [
      input.scope,
      organizationId,
      input.scope === "user" ? input.userId : null,
      input.userId,
      sha256Hex(downloadToken),
    ],
  );
  const jobId = (rows[0] as { id: string }).id;
  await appendAuthAudit(pool, {
    userId: input.userId,
    organizationId,
    action: "privacy.export_requested",
    subject: jobId,
    details: { scope: input.scope },
    metadata: input.metadata,
  });
  return {
    jobId,
    scope: input.scope,
    organizationId,
    anchorOrganizationId,
    downloadToken,
    downloadPath: `/api/privacy/exports/download?token=${downloadToken}`,
  };
}

/** Build the ZIP for a queued export job (OPERATOR export-data handler). */
export async function processExportJob(
  pool: Pool,
  jobId: string,
): Promise<{ jobId: string; status: string; sizeBytes: number | null }> {
  const { rows } = await pool.query(
    `update data_export_jobs set status = 'running'
      where id = $1 and status in ('queued', 'failed')
      returning id, scope, organization_id, user_id, requested_by`,
    [jobId],
  );
  const job = rows[0] as
    | {
        id: string;
        scope: "organization" | "user";
        organization_id: string | null;
        user_id: string | null;
        requested_by: string | null;
      }
    | undefined;
  if (!job) {
    const existing = await pool.query(
      "select status, size_bytes from data_export_jobs where id = $1",
      [jobId],
    );
    const row = existing.rows[0] as
      | { status: string; size_bytes: string | number | null }
      | undefined;
    if (!row) throw new PrivacyError(404, "Nie znaleziono zadania eksportu.");
    return {
      jobId,
      status: row.status,
      sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
    };
  }
  try {
    const pkg =
      job.scope === "organization"
        ? await buildOrganizationExport(pool, job.organization_id as string)
        : await buildUserExport(pool, job.user_id as string);
    const storage = getDocumentStorage();
    const storageKey = `privacy-exports/${job.scope}/${job.id}.zip`;
    await storage.delete(storageKey).catch(() => undefined);
    await storage.put(storageKey, pkg.zip);
    const expiresAt = new Date(Date.now() + EXPORT_DOWNLOAD_TTL_MS);
    await pool.query(
      `update data_export_jobs
          set status = 'ready', storage_key = $2, size_bytes = $3,
              sha256 = $4, manifest = $5, expires_at = $6,
              completed_at = now(), error = null
        where id = $1`,
      [
        job.id,
        storageKey,
        pkg.zip.length,
        pkg.sha256,
        JSON.stringify(pkg.manifest),
        expiresAt,
      ],
    );
    await appendAuthAudit(pool, {
      userId: job.requested_by,
      organizationId: job.organization_id,
      action: "privacy.export_ready",
      subject: job.id,
      details: { scope: job.scope, sizeBytes: pkg.zip.length },
    });
    return { jobId: job.id, status: "ready", sizeBytes: pkg.zip.length };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Generowanie eksportu nie powiodło się.";
    await pool.query(
      `update data_export_jobs set status = 'failed', error = $2 where id = $1`,
      [job.id, message],
    );
    throw error;
  }
}

/**
 * One-time download: session user must be the requester AND hold the
 * token. The package file is deleted right after a successful claim.
 */
export async function downloadExport(
  pool: Pool,
  input: { userId: string; token: string; metadata?: RequestMetadata },
): Promise<{ zip: Buffer; fileName: string }> {
  if (!input.token || input.token.length > 200) {
    throw new PrivacyError(404, "Link pobrania jest nieprawidłowy albo wygasł.");
  }
  const { rows } = await pool.query(
    `select id, scope, organization_id, requested_by, status, storage_key,
            expires_at, downloaded_at
       from data_export_jobs where download_token_hash = $1`,
    [sha256Hex(input.token)],
  );
  const job = rows[0] as
    | {
        id: string;
        scope: string;
        organization_id: string | null;
        requested_by: string | null;
        status: string;
        storage_key: string | null;
        expires_at: Date | string | null;
        downloaded_at: Date | string | null;
      }
    | undefined;
  if (!job || job.requested_by !== input.userId) {
    throw new PrivacyError(404, "Link pobrania jest nieprawidłowy albo wygasł.");
  }
  const state = exportTokenState({
    status: job.status,
    expiresAt: job.expires_at ? new Date(job.expires_at) : null,
    downloadedAt: job.downloaded_at ? new Date(job.downloaded_at) : null,
  });
  if (state !== "active" || !job.storage_key) {
    throw new PrivacyError(
      410,
      state === "downloaded"
        ? "Ten pakiet eksportu został już pobrany. Link jest jednorazowy — zleć nowy eksport."
        : "Link pobrania wygasł albo pakiet nie jest jeszcze gotowy. Zleć nowy eksport.",
    );
  }
  const storage = getDocumentStorage();
  const zip = await storage.get(job.storage_key);
  const claimed = await pool.query(
    `update data_export_jobs
        set status = 'downloaded', downloaded_at = now()
      where id = $1 and status = 'ready' and expires_at > now()
      returning id`,
    [job.id],
  );
  if (claimed.rows.length !== 1) {
    throw new PrivacyError(410, "Ten pakiet eksportu został już pobrany.");
  }
  await storage.delete(job.storage_key).catch(() => undefined);
  await pool.query(
    "update data_export_jobs set storage_key = null where id = $1",
    [job.id],
  );
  await appendAuthAudit(pool, {
    userId: input.userId,
    organizationId: job.organization_id,
    action: "privacy.export_downloaded",
    subject: job.id,
    details: { scope: job.scope },
    metadata: input.metadata,
  });
  return { zip, fileName: `saldo-eksport-${job.scope}-${job.id}.zip` };
}

/** Delete expired/downloaded export packages from storage. */
export async function expireExportPackages(pool: Pool): Promise<number> {
  const { rows } = await pool.query(
    `select id, storage_key from data_export_jobs
      where storage_key is not null
        and ((status = 'ready' and expires_at <= now())
          or status in ('downloaded', 'expired'))`,
  );
  const storage = getDocumentStorage();
  let cleaned = 0;
  for (const row of rows as { id: string; storage_key: string }[]) {
    await storage.delete(row.storage_key).catch(() => undefined);
    await pool.query(
      `update data_export_jobs
          set status = case when status = 'ready' then 'expired' else status end,
              storage_key = null, download_token_hash = null
        where id = $1`,
      [row.id],
    );
    cleaned += 1;
  }
  return cleaned;
}

/* ------------------------------ Deletion ----------------------------- */

async function verifySensitiveAction(
  pool: Pool,
  userId: string,
  input: { password: unknown; code?: unknown },
  metadata?: RequestMetadata,
): Promise<void> {
  const { rows } = await pool.query(
    "select password_hash, mfa_enabled from users where id = $1",
    [userId],
  );
  const user = rows[0] as
    | { password_hash: string | null; mfa_enabled: boolean }
    | undefined;
  if (!user) throw new PrivacyError(404, "Nie znaleziono konta.");
  const password = typeof input.password === "string" ? input.password : "";
  const ok = user.password_hash
    ? await verifyPassword(password, user.password_hash)
    : false;
  if (!ok) throw new PrivacyError(401, "Hasło jest nieprawidłowe.");
  if (user.mfa_enabled) {
    const code = typeof input.code === "string" ? input.code : "";
    if (!code) {
      throw new PrivacyError(401, "Podaj kod MFA, aby potwierdzić usunięcie.", {
        mfaRequired: true,
      });
    }
    const factor = await verifySecondFactor(pool, userId, code, metadata);
    if (!factor) throw new PrivacyError(401, "Kod MFA jest nieprawidłowy.");
  }
}

export interface DeletionRequestResult {
  readonly requestId: string;
  readonly scope: "organization" | "user";
  readonly organizationId: string | null;
  readonly anchorOrganizationId: string | null;
  readonly scheduledFor: string;
  readonly graceDays: number;
  readonly legalHolds: readonly Record<string, unknown>[];
  readonly exportSuggested: boolean;
}

export async function requestUserDeletion(
  pool: Pool,
  input: {
    userId: string;
    password: unknown;
    code?: unknown;
    metadata?: RequestMetadata;
  },
): Promise<DeletionRequestResult> {
  await verifySensitiveAction(pool, input.userId, input, input.metadata);
  const soleOwner = await pool.query(
    `select o.id, o.legal_name from memberships m
       join organizations o on o.id = m.organization_id
      where m.user_id = $1 and m.role = 'owner'
        and not exists (
          select 1 from memberships other
           where other.organization_id = m.organization_id
             and other.role = 'owner' and other.user_id <> $1)`,
    [input.userId],
  );
  if (soleOwner.rows.length > 0) {
    const names = (soleOwner.rows as { legal_name: string }[])
      .map((row) => row.legal_name)
      .join(", ");
    throw new PrivacyError(
      409,
      `Jesteś jedynym właścicielem organizacji: ${names}. Najpierw przekaż własność innemu członkowi albo usuń organizację, potem usuń konto.`,
    );
  }
  const existing = await pool.query(
    `select id, scheduled_for from deletion_requests
      where scope = 'user' and user_id = $1 and status = 'pending'`,
    [input.userId],
  );
  const graceDays = deletionGraceDays();
  if (existing.rows[0]) {
    const row = existing.rows[0] as { id: string; scheduled_for: Date | string };
    return {
      requestId: row.id,
      scope: "user",
      organizationId: null,
      anchorOrganizationId: await anchorOrganization(pool, input.userId),
      scheduledFor: new Date(row.scheduled_for).toISOString(),
      graceDays,
      legalHolds: [],
      exportSuggested: true,
    };
  }
  const scheduledFor = deletionScheduledFor(new Date(), graceDays);
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into deletion_requests
         (scope, user_id, requested_by, scheduled_for)
       values ('user', $1, $1, $2) returning id`,
      [input.userId, scheduledFor],
    );
    await client.query(
      `update users set deletion_requested_at = now(),
              deletion_scheduled_for = $2, updated_at = now()
        where id = $1`,
      [input.userId, scheduledFor],
    );
    await client.query("commit");
    const requestId = (rows[0] as { id: string }).id;
    await appendAuthAudit(pool, {
      userId: input.userId,
      action: "privacy.account_deletion_requested",
      subject: requestId,
      details: { scheduledFor: scheduledFor.toISOString(), graceDays },
      metadata: input.metadata,
    });
    return {
      requestId,
      scope: "user",
      organizationId: null,
      anchorOrganizationId: await anchorOrganization(pool, input.userId),
      scheduledFor: scheduledFor.toISOString(),
      graceDays,
      legalHolds: [],
      exportSuggested: true,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function anchorOrganization(
  pool: Pool,
  userId: string,
): Promise<string | null> {
  const { rows } = await pool.query(
    `select organization_id from memberships where user_id = $1
      order by created_at asc limit 1`,
    [userId],
  );
  return (rows[0] as { organization_id: string } | undefined)?.organization_id ?? null;
}

export async function requestOrganizationDeletion(
  pool: Pool,
  input: {
    userId: string;
    organizationId: unknown;
    confirmationName: unknown;
    password: unknown;
    code?: unknown;
    metadata?: RequestMetadata;
  },
): Promise<DeletionRequestResult> {
  if (typeof input.organizationId !== "string" || !input.organizationId) {
    throw new PrivacyError(400, "Podaj organizację (organizationId).");
  }
  const { rows: memberRows } = await pool.query(
    `select m.role, o.legal_name, o.deleted_at
       from memberships m join organizations o on o.id = m.organization_id
      where m.organization_id = $1 and m.user_id = $2`,
    [input.organizationId, input.userId],
  );
  const member = memberRows[0] as
    | { role: string; legal_name: string; deleted_at: Date | string | null }
    | undefined;
  if (!member) throw new PrivacyError(404, "Nie znaleziono organizacji.");
  if (member.role !== "owner") {
    throw new PrivacyError(
      403,
      "Usunięcie organizacji może zlecić wyłącznie jej właściciel.",
    );
  }
  if (member.deleted_at) {
    throw new PrivacyError(409, "Organizacja została już usunięta.");
  }
  if (
    typeof input.confirmationName !== "string" ||
    input.confirmationName.trim() !== member.legal_name
  ) {
    throw new PrivacyError(
      400,
      "Potwierdź usunięcie, wpisując dokładnie nazwę organizacji.",
    );
  }
  await verifySensitiveAction(pool, input.userId, input, input.metadata);

  const existing = await pool.query(
    `select id, scheduled_for from deletion_requests
      where scope = 'organization' and organization_id = $1
        and status = 'pending'`,
    [input.organizationId],
  );
  const graceDays = deletionGraceDays();
  if (existing.rows[0]) {
    const row = existing.rows[0] as { id: string; scheduled_for: Date | string };
    return {
      requestId: row.id,
      scope: "organization",
      organizationId: input.organizationId,
      anchorOrganizationId: input.organizationId,
      scheduledFor: new Date(row.scheduled_for).toISOString(),
      graceDays,
      legalHolds: await listLegalHolds(pool, input.organizationId),
      exportSuggested: true,
    };
  }

  const scheduledFor = deletionScheduledFor(new Date(), graceDays);
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into deletion_requests
         (scope, organization_id, requested_by, scheduled_for)
       values ('organization', $1, $2, $3) returning id`,
      [input.organizationId, input.userId, scheduledFor],
    );
    const requestId = (rows[0] as { id: string }).id;
    await client.query(
      `update organizations set deletion_requested_at = now(),
              deletion_scheduled_for = $2
        where id = $1`,
      [input.organizationId, scheduledFor],
    );

    // Legal holds for categories with a retention duty, only when such
    // data actually exists. Basis/date are explicit and lawyer-confirmed.
    const counts = await client.query(
      `select
         (select count(*)::int from documents where organization_id = $1) as documents,
         (select count(*)::int from sales_invoices where organization_id = $1) as invoices,
         (select count(*)::int from journal_entries where organization_id = $1) as journal,
         (select count(*)::int from tax_obligations where organization_id = $1) as tax,
         (select count(*)::int from billing_invoices where organization_id = $1) as billing_invoices,
         (select count(*)::int from subscriptions where organization_id = $1) as subscriptions`,
      [input.organizationId],
    );
    const c = counts.rows[0] as Record<string, number>;
    const retainUntil = legalHoldRetainUntil();
    const holdCategories: LegalHoldCategory[] = [];
    if (c.documents + c.invoices + c.journal + c.tax > 0) {
      holdCategories.push("accounting-tax");
    }
    if (c.billing_invoices + c.subscriptions > 0) holdCategories.push("billing");
    for (const category of holdCategories) {
      await client.query(
        `insert into legal_holds
           (organization_id, category, legal_basis, retain_until, created_by)
         values ($1, $2, $3, $4, $5)
         on conflict (organization_id, category) where status = 'active'
         do nothing`,
        [
          input.organizationId,
          category,
          LEGAL_HOLD_BASIS[category],
          retainUntil,
          input.userId,
        ],
      );
    }
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.userId,
      action: "privacy.organization_deletion_requested",
      subject: requestId,
      occurredAt: new Date().toISOString(),
      details: {
        scheduledFor: scheduledFor.toISOString(),
        graceDays: String(graceDays),
        legalHolds: holdCategories.join(",") || "none",
      },
    });
    await client.query("commit");
    return {
      requestId,
      scope: "organization",
      organizationId: input.organizationId,
      anchorOrganizationId: input.organizationId,
      scheduledFor: scheduledFor.toISOString(),
      graceDays,
      legalHolds: await listLegalHolds(pool, input.organizationId),
      exportSuggested: true,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function listLegalHolds(
  pool: Pool,
  organizationId: string,
): Promise<Record<string, unknown>[]> {
  const { rows } = await pool.query(
    `select id, category, legal_basis, retain_until::text as retain_until, status, notes,
            created_at, released_at
       from legal_holds where organization_id = $1 order by created_at desc`,
    [organizationId],
  );
  return rows as Record<string, unknown>[];
}

export async function cancelDeletion(
  pool: Pool,
  input: { userId: string; requestId: string; metadata?: RequestMetadata },
): Promise<{ requestId: string; status: string }> {
  const { rows } = await pool.query(
    `select id, scope, organization_id, user_id, requested_by, status
       from deletion_requests where id = $1`,
    [input.requestId],
  );
  const request = rows[0] as
    | {
        id: string;
        scope: string;
        organization_id: string | null;
        user_id: string | null;
        requested_by: string | null;
        status: string;
      }
    | undefined;
  if (!request) throw new PrivacyError(404, "Nie znaleziono żądania usunięcia.");
  let allowed = request.user_id === input.userId;
  if (!allowed && request.scope === "organization" && request.organization_id) {
    const member = await pool.query(
      `select role from memberships where organization_id = $1 and user_id = $2`,
      [request.organization_id, input.userId],
    );
    allowed =
      (member.rows[0] as { role: string } | undefined)?.role === "owner";
  }
  if (!allowed) throw new PrivacyError(404, "Nie znaleziono żądania usunięcia.");
  if (request.status !== "pending") {
    throw new PrivacyError(
      409,
      "Tego żądania usunięcia nie można już cofnąć (karencja minęła albo żądanie jest zakończone).",
    );
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update deletion_requests set status = 'cancelled',
              cancelled_at = now(), updated_at = now()
        where id = $1 and status = 'pending'`,
      [request.id],
    );
    if (request.scope === "user" && request.user_id) {
      await client.query(
        `update users set deletion_requested_at = null,
                deletion_scheduled_for = null, updated_at = now()
          where id = $1`,
        [request.user_id],
      );
    }
    if (request.scope === "organization" && request.organization_id) {
      await client.query(
        `update organizations set deletion_requested_at = null,
                deletion_scheduled_for = null
          where id = $1`,
        [request.organization_id],
      );
      await appendAudit(client, {
        organizationId: request.organization_id,
        actor: input.userId,
        action: "privacy.organization_deletion_cancelled",
        subject: request.id,
        occurredAt: new Date().toISOString(),
        details: {},
      });
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  await appendAuthAudit(pool, {
    userId: input.userId,
    organizationId: request.organization_id,
    action: "privacy.deletion_cancelled",
    subject: request.id,
    details: { scope: request.scope },
    metadata: input.metadata,
  });
  return { requestId: request.id, status: "cancelled" };
}

/* -------------------------------- Purge ------------------------------ */

async function deleteCount(
  client: PoolClient,
  sql: string,
  params: unknown[],
): Promise<number> {
  const result = await client.query(sql, params);
  return result.rowCount ?? 0;
}

async function anonymizeAuditChain(
  client: PoolClient,
  organizationId: string,
): Promise<number> {
  const { rows } = await client.query(
    `select sequence, actor, action, subject, details, previous_hash, hash,
            occurred_at
       from audit_events where organization_id = $1 order by sequence asc`,
    [organizationId],
  );
  const events = (rows as Record<string, unknown>[]).map((row) => ({
    organizationId,
    sequence: Number(row.sequence),
    actor: row.actor as string,
    action: row.action as string,
    subject: row.subject as string,
    details: (row.details ?? {}) as Record<string, unknown>,
    previousHash: row.previous_hash as string,
    hash: row.hash as string,
    occurredAt: new Date(row.occurred_at as string).toISOString(),
  })) as AuditEvent[];
  const tombstoned = tombstoneAuditChain(
    events,
    (event, previousHash) =>
      sha256Hex(
        canonicalEvent(
          {
            organizationId,
            actor: event.actor,
            action: event.action,
            subject: event.subject,
            occurredAt: event.occurredAt,
            details: event.details as Record<string, string>,
          },
          event.sequence,
          previousHash,
        ),
      ),
    GENESIS_HASH,
  );
  for (const event of tombstoned) {
    await client.query(
      `update audit_events
          set actor = $3, details = $4, previous_hash = $5, hash = $6
        where organization_id = $1 and sequence = $2`,
      [
        organizationId,
        event.sequence,
        event.actor,
        JSON.stringify(event.details ?? {}),
        event.previousHash,
        event.hash,
      ],
    );
  }
  return tombstoned.length;
}

const HELD_TABLE_DELETES: readonly string[] = [
  "oss_records",
  "shop_order_refunds",
  "shop_order_lines",
  "shop_orders",
  "stock_sync_queue",
  "shop_product_mappings",
  "shop_sync_events",
  "shop_connections",
  "ecommerce_settings",
  "sales_invoice_advances",
  "stock_layers",
  "stock_movements",
  "stock_balances",
  "sales_offer_versions",
  "sales_offer_lines",
  "sales_offers",
  "sales_order_lines",
  "sales_orders",
  "products",
  "warehouses",
  "inventory_settings",
  "annual_tax_returns",
  "annual_tax_adjustments",
  "tax_losses",
  "financial_statements",
  "statement_year_closings",
  "statement_account_mappings",
  "payroll_items",
  "employee_absences",
  "payroll_runs",
  "employment_contracts",
  "employees",
  "payroll_settings",
  "depreciation_entries",
  "fixed_asset_inventory_items",
  "fixed_asset_inventories",
  "fixed_asset_events",
  "fixed_assets",
  "project_cost_allocations",
  "donation_allocations",
  "grant_deadlines",
  "grant_tranches",
  "grant_budget_lines",
  "donations",
  "grant_projects",
  "transaction_matches",
  "bank_transactions",
  "bank_accounts",
  "bank_connections",
  "journal_entry_evidence",
  "journal_lines",
  "posting_proposals",
  "journal_entries",
  "posting_rules",
  "accounts",
  "accounting_periods",
  "collection_charges",
  "collection_payments",
  "collection_cases",
  "sales_invoice_lines",
  "sales_invoices",
  "document_extractions",
  "purchase_invoice_data",
  "onboarding_imports",
  "documents",
  "jpk_files",
  "tax_obligations",
  "tax_settings",
  "ksef_connections",
];

async function purgeOrganization(
  pool: Pool,
  request: { id: string; organization_id: string; requested_by: string | null },
  now: Date,
): Promise<Record<string, unknown>> {
  const organizationId = request.organization_id;
  const holds = await listLegalHolds(pool, organizationId);
  const activeHolds = holds.filter((hold) =>
    legalHoldActive(
      {
        status: hold.status as string,
        retainUntil: hold.retain_until as string,
      },
      now,
    ),
  );
  const accountingHeld = activeHolds.some((h) => h.category === "accounting-tax");
  const billingHeld = activeHolds.some((h) => h.category === "billing");

  // Stripe first: never purge an organization that may still be charged.
  const stripe = await cancelSubscriptionImmediately(pool, organizationId);
  if (stripe.status === "not_configured") {
    throw new PrivacyError(
      503,
      "Organizacja ma subskrypcję Stripe, ale Stripe nie jest skonfigurowany — nie można potwierdzić anulowania. Purge wstrzymany, aby nie obciążać usuniętej organizacji.",
    );
  }

  const storage = getDocumentStorage();
  const report: Record<string, unknown> = {
    scope: "organization",
    organizationId,
    purgedAt: now.toISOString(),
    stripeCancellation: stripe.status,
    legalHoldsActive: activeHolds.map((h) => ({
      category: h.category,
      retainUntil: h.retain_until,
    })),
    deleted: {} as Record<string, number>,
    filesDeleted: 0,
    filesRetainedLegalHold: 0,
  };
  const deleted = report.deleted as Record<string, number>;

  // Files before rows: document files only when not under legal hold.
  const docFiles = await pool.query(
    "select storage_key from documents where organization_id = $1",
    [organizationId],
  );
  if (accountingHeld) {
    report.filesRetainedLegalHold = docFiles.rows.length;
  } else {
    for (const row of docFiles.rows as { storage_key: string }[]) {
      await storage.delete(row.storage_key).catch(() => undefined);
      report.filesDeleted = (report.filesDeleted as number) + 1;
    }
  }
  const exportFiles = await pool.query(
    `select storage_key from data_export_jobs
      where organization_id = $1 and storage_key is not null`,
    [organizationId],
  );
  for (const row of exportFiles.rows as { storage_key: string }[]) {
    await storage.delete(row.storage_key).catch(() => undefined);
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    // Final audit event, then tombstone the whole chain.
    await appendAudit(client, {
      organizationId,
      actor: request.requested_by ?? "system:privacy",
      action: "privacy.organization_purged",
      subject: request.id,
      occurredAt: now.toISOString(),
      details: {
        legalHold: activeHolds.map((h) => String(h.category)).join(",") || "none",
      },
    });

    const org = "where organization_id = $1";
    // Pipeline links point at operational CRM rows deleted below;
    // retained offers/orders keep their content without the link.
    await client.query(
      "update sales_orders set opportunity_id = null where organization_id = $1",
      [organizationId],
    );
    await client.query(
      "update sales_offers set opportunity_id = null where organization_id = $1",
      [organizationId],
    );
    // SIGN/SMS rows reference contracts/notifications/documents and
    // carry signer/contact data: they go first, webhook events via
    // their envelope link as well as the organization stamp.
    deleted.sign_webhook_events = await deleteCount(
      client,
      `delete from sign_webhook_events
        where organization_id = $1
           or envelope_id in
              (select id from sign_envelopes where organization_id = $1)`,
      [organizationId],
    );
    // Non-held operational data always goes.
    for (const table of [
      "sms_messages",
      "sms_consents",
      "sign_envelopes",
      "ai_response_cache",
      "ai_usage",
      "ai_budgets",
      "twin_snapshots",
      "agent_experiences",
      "agent_findings",
      "agent_runs",
      "briefings",
      "briefing_settings",
      "reports",
      "decision_packages",
      "tuning_proposals",
      "learning_parameters",
      "operator_schedules",
      "legal_profiles",
      "onboarding_state",
      "payment_packages",
      "mandate_usage",
      "pcafe_operations",
      "mandates",
      "autonomy_settings",
      // API credentials and webhook secrets never survive purge.
      "webhook_deliveries",
      "api_idempotency",
      "mutation_idempotency",
      "webhook_endpoints",
      "api_keys",
      // CRM operational data (contacts, notes, pipeline, registry
      // evidence) never survives purge; the counterparty registry
      // itself follows the accounting legal hold below.
      "crm_activities",
      "crm_opportunities",
      // Collections operational data; charges/payments follow the
      // accounting legal hold with invoices below via cascade order:
      // reminders/promises/installments/escalations/sequences/settings
      // never survive purge.
      "collection_reminders",
      "collection_promises",
      "collection_installments",
      "collection_escalations",
      "collection_sequences",
      "collection_settings",
      // Sales operational data; offers/orders follow the accounting
      // legal hold below, price lists and reservations never survive.
      "stock_reservations",
      "sales_order_fulfillments",
      "price_list_items",
      "price_lists",
      "sales_settings",
      // Cases/mailbox/alerts are personal correspondence data and
      // never survive purge (documents follow legal hold below).
      "user_active_organization",
      "notifications",
      "notification_preferences",
      "command_proposals",
      "command_tasks",
      "grant_calls",
      "red_team_verifications",
      "learning_proposals",
      "memory_records",
      "zus_decisions",
      "zus_estimates",
      "zus_contributions",
      "zus_periods",
      "zus_profiles",
      "personal_income_sources",
      "personal_reliefs",
      "personal_tax_returns",
      "case_checklist_items",
      "user_letter_template_versions",
      "user_letter_templates",
      "case_alerts",
      "send_operations",
      "mailbox_messages",
      "case_documents",
      "case_events",
      "case_steps",
      "case_deadlines",
      "cases",
      "detection_events",
      "budget_expense_checks",
      "budget_actual_entries",
      "budget_account_mappings",
      "budget_lines",
      "budgets",
      "time_entries",
      "project_costs",
      "project_rates",
      "project_tasks",
      "project_milestones",
      "projects",
      "cost_centers",
      "governance_shareholder_loans",
      "governance_conflicts",
      "governance_volunteers",
      "governance_activity_accounts",
      "governance_statute_versions",
      "governance_obligations",
      "governance_resolutions",
      "governance_meetings",
      "governance_shareholders",
      "governance_members",
      "governance_bodies",
      "governance_profiles",
      "household_entries",
      "household_category_rules",
      "household_budget_plans",
      "household_bills",
      "household_subscriptions",
      "household_goals",
      "household_debts",
      "contract_risks",
      "contract_obligations",
      "contract_versions",
      "contracts",
      "legal_tasks",
      "legal_act_impacts",
      "legal_acts",
      "powers_of_attorney",
      "representation_snapshots",
      "identity_profiles",
      "counterparty_verifications",
      "counterparty_contacts",
      "counterparty_bank_accounts",
    ]) {
      deleted[table] = await deleteCount(
        client,
        `delete from ${table} ${org}`,
        [organizationId],
      );
    }
    deleted.legal_changes = await deleteCount(
      client,
      "delete from legal_changes where organization_id = $1",
      [organizationId],
    );
    deleted.auth_tokens = await deleteCount(
      client,
      "delete from auth_tokens where organization_id = $1",
      [organizationId],
    );
    deleted.organization_auth_settings = await deleteCount(
      client,
      "delete from organization_auth_settings where organization_id = $1",
      [organizationId],
    );
    await client.query(
      "update consent_records set organization_id = null where organization_id = $1",
      [organizationId],
    );
    await client.query(
      `update data_export_jobs
          set storage_key = null, download_token_hash = null,
              status = case when status = 'ready' then 'expired' else status end
        where organization_id = $1`,
      [organizationId],
    );
    // Operator queue rows stay as tombstone evidence without payloads
    // (the running purge task itself must survive its own execution).
    await client.query(
      `update operator_tasks
          set payload = '{}'::jsonb, result = null, error = null,
              steps = '[]'::jsonb, created_by = null
        where organization_id = $1 and status <> 'running'`,
      [organizationId],
    );

    // Credentials never survive purge, even under legal hold.
    deleted.ksef_connections_credentials = await deleteCount(
      client,
      "delete from ksef_connections where organization_id = $1",
      [organizationId],
    );
    // Public offer acceptance tokens never survive purge.
    await client.query(
      "update sales_offers set token_hash = null, token_expires_at = null where organization_id = $1",
      [organizationId],
    );
    await client.query(
      `update shop_connections
          set encrypted_credentials = null, credential_hint = null,
              created_by = null
        where organization_id = $1`,
      [organizationId],
    );
    await client.query(
      `update bank_connections
          set encrypted_provider_secret = null, consent_state_hash = null,
              provider_customer_id = null, external_connection_id = null,
              created_by = null
        where organization_id = $1`,
      [organizationId],
    );

    if (accountingHeld) {
      // Detach people from retained accounting records.
      for (const [table, column] of [
        ["documents", "uploaded_by"],
        ["sales_invoices", "created_by"],
        ["accounting_periods", "closed_by"],
        ["transaction_matches", "decided_by"],
        ["document_extractions", "confirmed_by"],
        ["posting_proposals", "decided_by"],
        ["posting_rules", "created_by"],
        ["grant_projects", "created_by"],
        ["donations", "created_by"],
        ["donation_allocations", "created_by"],
        ["grant_deadlines", "completed_by"],
        ["tax_settings", "updated_by"],
        ["jpk_files", "generated_by"],
        ["fixed_assets", "created_by"],
        ["employees", "created_by"],
        ["employment_contracts", "created_by"],
        ["employee_absences", "created_by"],
        ["payroll_runs", "created_by"],
        ["payroll_runs", "approved_by"],
        ["payroll_settings", "updated_by"],
        ["fixed_asset_events", "created_by"],
        ["fixed_asset_inventories", "created_by"],
        ["fixed_asset_inventories", "completed_by"],
        ["tax_obligations", "completed_by"],
        ["onboarding_imports", "created_by"],
        ["annual_tax_returns", "prepared_by"],
        ["annual_tax_returns", "approved_by"],
        ["annual_tax_adjustments", "created_by"],
        ["tax_losses", "created_by"],
        ["financial_statements", "prepared_by"],
        ["financial_statements", "approved_by"],
        ["statement_year_closings", "created_by"],
        ["statement_year_closings", "posted_by"],
        ["statement_account_mappings", "updated_by"],
        ["products", "created_by"],
        ["warehouses", "created_by"],
        ["stock_movements", "created_by"],
        ["sales_orders", "created_by"],
        ["sales_offers", "created_by"],
        ["sales_offer_versions", "created_by"],
        ["inventory_settings", "updated_by"],
        ["ecommerce_settings", "updated_by"],
      ] as const) {
        await client.query(
          `update ${table} set ${column} = null where organization_id = $1`,
          [organizationId],
        );
      }
      await client.query(
        `update journal_entries set created_by = 'deleted'
          where organization_id = $1`,
        [organizationId],
      );
      // Counterparties stay only as invoice counterparts under hold;
      // personal contact fields are scrubbed.
      await client.query(
        `update counterparties
            set created_by = null, email = null, phone = null,
                website = null, notes = null
          where organization_id = $1`,
        [organizationId],
      );
      report.retainedCategories = ["accounting-tax"];
    } else {
      // Offer/order links are circular; detach before held deletes.
      await client.query(
        "update sales_orders set offer_id = null where organization_id = $1",
        [organizationId],
      );
      await client.query(
        "update sales_invoice_lines set order_line_id = null where organization_id = $1",
        [organizationId],
      );
      for (const table of HELD_TABLE_DELETES) {
        if (table === "ksef_connections") continue; // already deleted above
        if (table === "journal_entry_evidence") {
          deleted[table] = await deleteCount(
            client,
            `delete from journal_entry_evidence je
              using journal_entries e
              where je.entry_id = e.id and e.organization_id = $1`,
            [organizationId],
          );
        } else if (table === "journal_lines") {
          deleted[table] = await deleteCount(
            client,
            "delete from journal_lines where organization_id = $1",
            [organizationId],
          );
        } else {
          deleted[table] = await deleteCount(
            client,
            `delete from ${table} where organization_id = $1`,
            [organizationId],
          );
        }
      }
    }

    if (!accountingHeld) {
      // Invoices/orders are gone at this point, so the registry can go.
      await client.query(
        "update counterparties set merged_into_id = null where organization_id = $1",
        [organizationId],
      );
      deleted.counterparties = await deleteCount(
        client,
        "delete from counterparties where organization_id = $1",
        [organizationId],
      );
    }

    if (billingHeld) {
      await client.query(
        `update subscriptions set stripe_subscription_id = null,
                stripe_price_id = null
          where organization_id = $1`,
        [organizationId],
      );
      await client.query(
        `update billing_invoices
            set stripe_invoice_id = 'deleted-' || id::text,
                stripe_subscription_id = null,
                hosted_invoice_url = null, invoice_pdf_url = null
          where organization_id = $1`,
        [organizationId],
      );
      report.retainedCategories = [
        ...((report.retainedCategories as string[] | undefined) ?? []),
        "billing",
      ];
    } else {
      deleted.billing_invoices = await deleteCount(
        client,
        "delete from billing_invoices where organization_id = $1",
        [organizationId],
      );
      deleted.subscriptions = await deleteCount(
        client,
        "delete from subscriptions where organization_id = $1",
        [organizationId],
      );
    }
    deleted.billing_customers = await deleteCount(
      client,
      "delete from billing_customers where organization_id = $1",
      [organizationId],
    );
    deleted.billing_events = await deleteCount(
      client,
      "delete from billing_events where organization_id = $1",
      [organizationId],
    );

    deleted.memberships = await deleteCount(
      client,
      "delete from memberships where organization_id = $1",
      [organizationId],
    );
    report.auditEventsTombstoned = await anonymizeAuditChain(
      client,
      organizationId,
    );
    await client.query(
      `update organizations
          set legal_name = $2, nip = null, deleted_at = $3,
              anonymized_at = $3
        where id = $1`,
      [organizationId, ANONYMIZED_ORGANIZATION_NAME, now],
    );

    if (activeHolds.length > 0) {
      const nextPurge = activeHolds
        .map((h) => new Date(`${h.retain_until as string}T00:00:00.000Z`))
        .sort((a, b) => a.getTime() - b.getTime())[0];
      const scheduled = new Date(nextPurge.getTime() + 24 * 60 * 60 * 1000);
      await client.query(
        `update deletion_requests
            set status = 'completed_with_legal_hold', completed_at = $2,
                scheduled_for = $3, report = $4, error = null,
                updated_at = now()
          where id = $1`,
        [request.id, now, scheduled, JSON.stringify(report)],
      );
      report.nextPurgeAfterLegalHold = scheduled.toISOString();
    } else {
      await client.query(
        `update legal_holds set status = 'released', released_at = $2
          where organization_id = $1 and status = 'active'`,
        [organizationId, now],
      );
      await client.query(
        `update deletion_requests
            set status = 'completed', completed_at = $2, report = $3,
                error = null, updated_at = now()
          where id = $1`,
        [request.id, now, JSON.stringify(report)],
      );
    }
    await client.query("commit");
    return report;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

const USER_REFERENCE_COLUMNS: readonly (readonly [string, string])[] = [
  ["documents", "uploaded_by"],
  ["ksef_connections", "created_by"],
  ["sales_invoices", "created_by"],
  ["accounting_periods", "closed_by"],
  ["bank_connections", "created_by"],
  ["transaction_matches", "decided_by"],
  ["ai_usage", "actor_user_id"],
  ["twin_snapshots", "created_by"],
  ["agent_runs", "created_by"],
  ["agent_findings", "decided_by"],
  ["tax_settings", "updated_by"],
  ["tax_obligations", "completed_by"],
  ["document_extractions", "confirmed_by"],
  ["briefing_settings", "updated_by"],
  ["posting_proposals", "decided_by"],
  ["posting_rules", "created_by"],
  ["grant_projects", "created_by"],
  ["donations", "created_by"],
  ["donation_allocations", "created_by"],
  ["grant_deadlines", "completed_by"],
  ["reports", "generated_by"],
  ["decision_packages", "decided_by"],
  ["legal_profiles", "updated_by"],
  ["legal_changes", "created_by"],
  ["operator_tasks", "created_by"],
  ["operator_schedules", "created_by"],
  ["tuning_proposals", "decided_by"],
  ["learning_parameters", "created_by"],
  ["auth_tokens", "created_by"],
  ["organization_auth_settings", "updated_by"],
  ["memberships", "invited_by"],
  ["legal_holds", "created_by"],
  ["onboarding_imports", "created_by"],
  ["onboarding_state", "checklist_hidden_by"],
];

async function purgeUser(
  pool: Pool,
  request: { id: string; user_id: string },
  now: Date,
): Promise<Record<string, unknown>> {
  const userId = request.user_id;
  const soleOwner = await pool.query(
    `select o.legal_name from memberships m
       join organizations o on o.id = m.organization_id
      where m.user_id = $1 and m.role = 'owner'
        and o.deleted_at is null
        and not exists (
          select 1 from memberships other
           where other.organization_id = m.organization_id
             and other.role = 'owner' and other.user_id <> $1)`,
    [userId],
  );
  if (soleOwner.rows.length > 0) {
    throw new PrivacyError(
      409,
      "Użytkownik jest jedynym właścicielem organizacji — purge konta wstrzymany do przekazania własności albo usunięcia organizacji.",
    );
  }
  const report: Record<string, unknown> = {
    scope: "user",
    userId,
    purgedAt: now.toISOString(),
    deleted: {} as Record<string, number>,
  };
  const deleted = report.deleted as Record<string, number>;
  const client = await pool.connect();
  try {
    await client.query("begin");
    for (const [table, column] of USER_REFERENCE_COLUMNS) {
      await client.query(
        `update ${table} set ${column} = null where ${column} = $1`,
        [userId],
      );
    }
    await client.query(
      "update journal_entries set created_by = 'deleted' where created_by = $1",
      [userId],
    );
    // Organization audit actor keeps the tombstoned user id: rewriting it
    // would break the hash chain, and the id no longer resolves to a
    // person after anonymization below.
    deleted.memberships = await deleteCount(
      client,
      "delete from memberships where user_id = $1",
      [userId],
    );
    deleted.sessions = await deleteCount(
      client,
      "delete from sessions where user_id = $1",
      [userId],
    );
    deleted.mfa_secrets = await deleteCount(
      client,
      "delete from mfa_secrets where user_id = $1",
      [userId],
    );
    deleted.mfa_recovery_codes = await deleteCount(
      client,
      "delete from mfa_recovery_codes where user_id = $1",
      [userId],
    );
    deleted.auth_tokens = await deleteCount(
      client,
      "delete from auth_tokens where user_id = $1",
      [userId],
    );
    // Push endpoints are capability URLs and offline notes are user
    // content: both go with the account, no legal hold applies.
    deleted.push_subscriptions = await deleteCount(
      client,
      "delete from push_subscriptions where user_id = $1",
      [userId],
    );
    deleted.user_active_organization = await deleteCount(
      client,
      "delete from user_active_organization where user_id = $1",
      [userId],
    );
    deleted.notifications = await deleteCount(
      client,
      "delete from notifications where user_id = $1",
      [userId],
    );
    deleted.notification_preferences = await deleteCount(
      client,
      "delete from notification_preferences where user_id = $1",
      [userId],
    );
    deleted.offline_queue_items = await deleteCount(
      client,
      "delete from offline_queue_items where user_id = $1",
      [userId],
    );
    deleted.consent_records = await deleteCount(
      client,
      "delete from consent_records where user_id = $1",
      [userId],
    );
    deleted.cookie_consent_records = await deleteCount(
      client,
      "delete from cookie_consent_records where user_id = $1",
      [userId],
    );
    await client.query(
      `update auth_audit_events
          set user_id = null, actor_user_id = null, ip_address = null,
              user_agent = null, details = '{}'::jsonb
        where user_id = $1 or actor_user_id = $1`,
      [userId],
    );
    await client.query(
      `update data_export_jobs set requested_by = null, user_id = null,
              storage_key = null, download_token_hash = null
        where requested_by = $1 or user_id = $1`,
      [userId],
    );
    await client.query(
      `update users
          set email = $2, display_name = $3, password_hash = null,
              email_verified_at = null, mfa_enabled = false,
              session_idle_timeout_minutes = null, deleted_at = $4,
              anonymized_at = $4, updated_at = now()
        where id = $1`,
      [userId, anonymizedUserEmail(userId), ANONYMIZED_USER_NAME, now],
    );
    await client.query(
      `update deletion_requests
          set status = 'completed', completed_at = $2, report = $3,
              error = null, updated_at = now()
        where id = $1`,
      [request.id, now, JSON.stringify(report)],
    );
    await client.query("commit");
    return report;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export interface PurgeSummary {
  readonly processed: number;
  readonly completed: number;
  readonly completedWithLegalHold: number;
  readonly failed: number;
  readonly expiredExportsCleaned: number;
  readonly reports: readonly Record<string, unknown>[];
}

/**
 * OPERATOR purge-deleted handler: process due deletion requests
 * (pending past grace, or legal-hold completions whose hold expired)
 * and clean expired export packages.
 */
export async function purgeDueDeletions(
  pool: Pool,
  input: { now?: Date; limit?: number } = {},
): Promise<PurgeSummary> {
  const now = input.now ?? new Date();
  const expiredExportsCleaned = await expireExportPackages(pool).catch(() => 0);
  const { rows } = await pool.query(
    `select id, scope, organization_id, user_id, requested_by, status
       from deletion_requests
      where status in ('pending', 'completed_with_legal_hold', 'failed')
        and scheduled_for <= $1
      order by scheduled_for asc
      limit $2`,
    [now, Math.min(50, Math.max(1, input.limit ?? 10))],
  );
  const summary = {
    processed: 0,
    completed: 0,
    completedWithLegalHold: 0,
    failed: 0,
    expiredExportsCleaned,
    reports: [] as Record<string, unknown>[],
  };
  for (const row of rows as Record<string, unknown>[]) {
    const claim = await pool.query(
      `update deletion_requests set status = 'processing', updated_at = now()
        where id = $1 and status in ('pending', 'completed_with_legal_hold', 'failed')
        returning id`,
      [row.id],
    );
    if (claim.rows.length !== 1) continue;
    summary.processed += 1;
    try {
      const report =
        row.scope === "organization"
          ? await purgeOrganization(
              pool,
              {
                id: row.id as string,
                organization_id: row.organization_id as string,
                requested_by: (row.requested_by as string | null) ?? null,
              },
              now,
            )
          : await purgeUser(
              pool,
              { id: row.id as string, user_id: row.user_id as string },
              now,
            );
      const status = await pool.query(
        "select status from deletion_requests where id = $1",
        [row.id],
      );
      const finalStatus = (status.rows[0] as { status: string }).status;
      if (finalStatus === "completed_with_legal_hold") {
        summary.completedWithLegalHold += 1;
      } else {
        summary.completed += 1;
      }
      summary.reports.push(report);
    } catch (error) {
      summary.failed += 1;
      const message =
        error instanceof Error ? error.message : "Purge nie powiódł się.";
      await pool.query(
        `update deletion_requests
            set status = 'failed', error = $2, updated_at = now(),
                scheduled_for = now() + interval '1 hour'
          where id = $1`,
        [row.id, message],
      );
      summary.reports.push({ requestId: row.id, error: message });
    }
  }
  return summary;
}

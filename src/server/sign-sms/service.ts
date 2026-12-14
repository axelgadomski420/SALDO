import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Pool, PoolClient } from "pg";
import {
  autosignlyConfigFromEnv,
  isSignatureLevel,
  justsendConfigFromEnv,
  mapAutosignlyStatus,
  normalizeMsisdn,
  parseAutosignlyWebhook,
  parseJustsendPostback,
  signatureCostMinor,
  smsCostMinor,
  smsSegments,
  smsTemplate,
  verifyAutosignlyWebhook,
  type SignatureLevel,
  type SmsVariant,
} from "@/domain/sign-sms";
import { appendAudit } from "@/server/audit";
import { getDocumentStorage } from "@/server/documents/storage";
import { storeDocumentBytes } from "@/server/documents/ingest";
import { AutosignlyClient } from "@/server/integrations/autosignly";
import { JustsendClient } from "@/server/integrations/justsend";
import {
  SecretBoxError,
  decryptSecret,
  encryptSecret,
  secretBoxKey,
} from "@/server/secretBox";

/**
 * SALDO SIGN + SMS service (Etap D, część B). AutoSignly signs contracts
 * (SES / SES with SMS identity verification — never presented as eIDAS
 * AES / QES), JustSend delivers notification SMS only with explicit
 * consent. Without provider env the status is an honest not_configured
 * (503 on send) and no envelope/message pretends to be sent. The
 * AutoSignly API v1 has no cancel/remind endpoints: those actions
 * return manual_panel_required with instructions and an audit entry.
 * A contract becomes signed only after the signed PDF is downloaded
 * from the provider and stored with an Evidence ID. See
 * docs/SIGN_SMS.md.
 */

export class SignSmsError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/* ------------------------------ fixture ------------------------------ */

/**
 * E2E fixture mode (documented-shape provider answers from a file).
 * Explicit opt-in only: SALDO_SIGN_SMS_FIXTURE_FILE plus
 * SALDO_ALLOW_FIXTURES=1, and never when SALDO_ENV=production (next
 * start forces NODE_ENV=production even in local e2e — same gate as
 * the legal-identity fixture). Fixture results are labelled
 * fixture=true in API responses and audit details; production code
 * paths never see them.
 */
interface SignSmsFixture {
  autosignly?: {
    documentId?: string;
    status?: string;
    signedPdfBase64?: string;
    credentialsOk?: boolean;
  };
  justsend?: {
    providerMessageId?: string;
    healthOk?: boolean;
  };
}

async function fixturePayload(): Promise<SignSmsFixture | null> {
  const path = process.env.SALDO_SIGN_SMS_FIXTURE_FILE?.trim();
  if (!path || process.env.SALDO_ALLOW_FIXTURES !== "1") return null;
  if (process.env.SALDO_ENV === "production") return null;
  try {
    return JSON.parse(await readFile(path, "utf8")) as SignSmsFixture;
  } catch {
    return null;
  }
}

/** Minimal valid PDF used when the fixture omits signedPdfBase64. */
function fixtureSignedPdf(): Buffer {
  const body =
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n" +
    "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\n" +
    "trailer<</Root 1 0 R>>\n%%EOF\n";
  return Buffer.from(body, "utf8");
}

/* ------------------------------- status ------------------------------ */

export interface ProviderStatus {
  provider: "autosignly" | "justsend";
  status: "configured" | "not_configured";
  configured: boolean;
  missing: string[];
  fixture: boolean;
  notePl: string;
}

export async function signSmsStatus(): Promise<{
  autosignly: ProviderStatus & { webhookConfigured: boolean };
  justsend: ProviderStatus & {
    variant: SmsVariant;
    senderConfigured: boolean;
    webhookSecretConfigured: boolean;
    monthlyLimit: number;
  };
  fixture: boolean;
}> {
  const fixture = await fixturePayload();
  const sign = autosignlyConfigFromEnv(process.env);
  const sms = justsendConfigFromEnv(process.env);
  const signConfigured = sign.status === "configured" || Boolean(fixture);
  const smsConfigured = sms.status === "configured" || Boolean(fixture);
  return {
    fixture: Boolean(fixture),
    autosignly: {
      provider: "autosignly",
      status: signConfigured ? "configured" : "not_configured",
      configured: signConfigured,
      missing: fixture ? [] : [...sign.missing],
      fixture: Boolean(fixture),
      webhookConfigured: Boolean(sign.webhookKey),
      notePl: fixture
        ? "Tryb fixture e2e (odpowiedzi o kształcie dokumentacji dostawcy) — nigdy produkcja."
        : sign.status === "configured"
          ? "AutoSignly skonfigurowane (klucze w env). Status IMPLEMENTED_BUT_UNVERIFIED do pierwszego podpisu na koncie właściciela."
          : "AutoSignly nieskonfigurowane: ustaw AUTOSIGNLY_API_KEY, AUTOSIGNLY_API_SECRET i AUTOSIGNLY_WEBHOOK_KEY z konta właściciela. Podpis ręczny tylko z dokumentem dowodowym.",
    },
    justsend: {
      provider: "justsend",
      status: smsConfigured ? "configured" : "not_configured",
      configured: smsConfigured,
      missing: fixture ? [] : [...sms.missing],
      fixture: Boolean(fixture),
      variant: sms.variant,
      senderConfigured: Boolean(sms.sender),
      webhookSecretConfigured: Boolean(sms.webhookSecret),
      monthlyLimit: smsMonthlyLimit(),
      notePl: fixture
        ? "Tryb fixture e2e (odpowiedzi o kształcie dokumentacji dostawcy) — nigdy produkcja."
        : sms.status === "configured"
          ? "JustSend skonfigurowane (klucz w env). SMS tylko za zgodą użytkownika; status IMPLEMENTED_BUT_UNVERIFIED do pierwszej wysyłki na koncie właściciela."
          : "JustSend nieskonfigurowane: ustaw JUSTSEND_APP_KEY i JUSTSEND_SENDER z konta właściciela. Kanał SMS jawnie niedostępny.",
    },
  };
}

export function smsMonthlyLimit(): number {
  const raw = Number(process.env.JUSTSEND_MONTHLY_LIMIT);
  return Number.isInteger(raw) && raw > 0 ? raw : 200;
}

/* ------------------------------ helpers ------------------------------ */

async function audit(
  client: PoolClient,
  organizationId: string,
  actor: string,
  action: string,
  subject: string,
  details: Record<string, string> = {},
): Promise<void> {
  await appendAudit(client, {
    organizationId,
    actor,
    action,
    subject,
    occurredAt: new Date().toISOString(),
    details,
  });
}

async function withTx<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

function iso(value: unknown): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

export interface SignerInput {
  name: string;
  email: string;
  phone?: string | null;
}

function validateSigners(
  raw: unknown,
  level: SignatureLevel,
): SignerInput[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20) {
    throw new SignSmsError(
      422,
      "signers_required",
      "Podaj od 1 do 20 sygnatariuszy (imię i nazwisko oraz e-mail).",
    );
  }
  return raw.map((entry) => {
    const record = (entry ?? {}) as Record<string, unknown>;
    const name = String(record.name ?? "").trim();
    const email = String(record.email ?? "").trim().toLowerCase();
    const phoneRaw = record.phone ? String(record.phone).trim() : null;
    if (!name || !EMAIL.test(email)) {
      throw new SignSmsError(
        422,
        "signer_invalid",
        "Każdy sygnatariusz wymaga imienia i nazwiska oraz poprawnego adresu e-mail.",
      );
    }
    let phone: string | null = null;
    if (phoneRaw) {
      phone = normalizeMsisdn(phoneRaw);
      if (!phone) {
        throw new SignSmsError(
          422,
          "signer_phone_invalid",
          "Numer telefonu sygnatariusza musi być polskim numerem komórkowym (9 cyfr, opcjonalnie +48).",
        );
      }
    }
    if (level === "SES_SMS" && !phone) {
      throw new SignSmsError(
        422,
        "signer_phone_required",
        "Poziom SES z weryfikacją SMS wymaga numeru telefonu każdego sygnatariusza.",
      );
    }
    return { name, email, phone };
  });
}

function maskMsisdn(msisdn: string): string {
  // 48 + 9 cyfr -> +48 *** *** 123 (ostatnie 3 cyfry).
  return `+48 *** *** ${msisdn.slice(-3)}`;
}

function phoneKey(): Buffer {
  const value =
    process.env.SALDO_SMS_PHONE_KEY ??
    process.env.HR_SECRET_KEY ??
    process.env.AUTH_SECRET_KEY;
  return secretBoxKey(
    process.env.SALDO_SMS_PHONE_KEY
      ? "SALDO_SMS_PHONE_KEY"
      : process.env.HR_SECRET_KEY
        ? "HR_SECRET_KEY"
        : "AUTH_SECRET_KEY",
    value,
    "Szyfrowanie numeru telefonu nie jest skonfigurowane (brak SALDO_SMS_PHONE_KEY/HR_SECRET_KEY/AUTH_SECRET_KEY). SALDO nie przechowuje telefonu w postaci jawnej.",
  );
}

function msisdnHash(msisdn: string): string {
  return createHmac("sha256", phoneKey()).update(`msisdn:${msisdn}`).digest("hex");
}

/* ----------------------------- envelopes ----------------------------- */

type Row = Record<string, unknown>;

function mapEnvelope(row: Row) {
  const signers = Array.isArray(row.signers)
    ? (row.signers as Record<string, unknown>[]).map((s) => ({
        name: String(s.name ?? ""),
        email: String(s.email ?? ""),
        // Telefon sygnatariusza nigdy nie wraca w API — tylko maska.
        phoneMasked:
          (s.phoneMasked as string | null) ??
          (s.phone ? maskMsisdn(String(s.phone)) : null),
      }))
    : [];
  return {
    id: row.id as string,
    contractId: row.contract_id as string,
    caseId: (row.case_id as string | null) ?? null,
    provider: row.provider as string,
    providerDocumentId: (row.provider_document_id as string | null) ?? null,
    level: row.level as SignatureLevel,
    status: row.status as string,
    signers,
    costMinor: Number(row.cost_minor ?? 0),
    currency: row.currency as string,
    signedDocumentId: (row.signed_document_id as string | null) ?? null,
    evidenceId: (row.evidence_id as string | null) ?? null,
    error: (row.error as string | null) ?? null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export type SignEnvelope = ReturnType<typeof mapEnvelope>;

async function envelopeByIdempotency(
  pool: Pool,
  organizationId: string,
  idempotencyKey: string,
): Promise<SignEnvelope | null> {
  const { rows } = await pool.query(
    `select * from sign_envelopes
      where organization_id = $1 and idempotency_key = $2`,
    [organizationId, idempotencyKey],
  );
  return rows[0] ? mapEnvelope(rows[0] as Row) : null;
}

async function monthlySignatureCount(
  pool: Pool,
  organizationId: string,
  level: SignatureLevel,
): Promise<number> {
  const { rows } = await pool.query(
    `select count(*)::int as n from sign_envelopes
      where organization_id = $1 and level = $2
        and status <> 'error'
        and created_at >= date_trunc('month', now())`,
    [organizationId, level],
  );
  return Number(rows[0]?.n ?? 0);
}

export interface SendSigningInput {
  level: unknown;
  signers: unknown;
  pdfDocumentId?: string | null;
  idempotencyKey?: string | null;
}

/**
 * Send a contract PDF for signing via AutoSignly. Without provider
 * configuration (and without the e2e fixture) this is an explicit 503
 * and NO envelope is created as sent. Idempotent per
 * (organization, idempotencyKey): a repeat returns the same envelope
 * without calling the provider again.
 */
export async function sendContractForSigning(
  pool: Pool,
  organizationId: string,
  userId: string,
  contractId: string,
  input: SendSigningInput,
): Promise<{ envelope: SignEnvelope; duplicate: boolean; fixture: boolean }> {
  if (!UUID.test(contractId)) {
    throw new SignSmsError(404, "contract_not_found", "Nie znaleziono umowy w tej organizacji.");
  }
  if (!isSignatureLevel(input.level)) {
    throw new SignSmsError(422, "level_invalid", "Poziom podpisu musi być SES, SES_SMS albo QES.");
  }
  const level = input.level;
  const signers = validateSigners(input.signers, level);
  const idempotencyKey =
    input.idempotencyKey?.trim() ||
    createHash("sha256")
      .update(
        `${organizationId}:${contractId}:${level}:${signers
          .map((s) => s.email)
          .join(",")}`,
      )
      .digest("hex");

  const existing = await envelopeByIdempotency(pool, organizationId, idempotencyKey);
  if (existing && existing.status !== "prepared" && existing.status !== "error") {
    return { envelope: existing, duplicate: true, fixture: false };
  }

  const { rows: contractRows } = await pool.query(
    `select id, title, status, document_id, case_id, signed_at
       from contracts where id = $1 and organization_id = $2`,
    [contractId, organizationId],
  );
  const contract = contractRows[0] as Row | undefined;
  if (!contract) {
    throw new SignSmsError(404, "contract_not_found", "Nie znaleziono umowy w tej organizacji.");
  }
  if (contract.signed_at || contract.status === "signed" || contract.status === "active") {
    throw new SignSmsError(409, "contract_already_signed", "Umowa jest już podpisana — nie wysyłamy jej ponownie do podpisu.");
  }
  if (contract.status === "terminated" || contract.status === "archived") {
    throw new SignSmsError(409, "contract_closed", "Rozwiązanej ani zarchiwizowanej umowy nie wysyłamy do podpisu.");
  }

  const pdfDocumentId = input.pdfDocumentId ?? (contract.document_id as string | null);
  if (!pdfDocumentId || !UUID.test(pdfDocumentId)) {
    throw new SignSmsError(
      422,
      "pdf_required",
      "Brak dokumentu PDF umowy: wgraj PDF umowy (dokument z Evidence ID) albo wskaż pdfDocumentId. SALDO nie generuje PDF z treści szkicu w tym kroku.",
    );
  }
  const { rows: docRows } = await pool.query(
    `select id, mime_type, original_filename, storage_key, evidence_id
       from documents where id = $1 and organization_id = $2`,
    [pdfDocumentId, organizationId],
  );
  const doc = docRows[0] as Row | undefined;
  if (!doc) {
    throw new SignSmsError(404, "document_not_found", "Nie znaleziono dokumentu PDF w tej organizacji.");
  }
  if (doc.mime_type !== "application/pdf") {
    throw new SignSmsError(
      422,
      "pdf_required",
      "Dokument umowy musi być plikiem PDF (AutoSignly podpisuje PDF). Wgraj PDF umowy i spróbuj ponownie.",
    );
  }

  const fixture = await fixturePayload();
  const config = autosignlyConfigFromEnv(process.env);
  if (!fixture && config.status !== "configured") {
    throw new SignSmsError(
      503,
      "not_configured",
      `AutoSignly nie jest skonfigurowane (brak: ${config.missing.join(", ")}). Koperta nie powstała i nic nie wysłano do sygnatariuszy.`,
    );
  }

  const monthlyCount = (await monthlySignatureCount(pool, organizationId, level)) + 1;
  const costMinor =
    signers.length *
    signatureCostMinor(level, monthlyCount, level === "SES_SMS" ? true : undefined);

  // IDEM-01 claim-first: the envelope row exists in 'prepared'
  // BEFORE the provider call, so a concurrent repeat cannot create
  // a second envelope at the provider. An 'error' claim (or a stale
  // 'prepared' from a crashed process) may be reclaimed; the
  // provider still receives the same Idempotency-Key.
  const maskedSigners = JSON.stringify(
    signers.map((signer) => ({
      name: signer.name,
      email: signer.email,
      phoneMasked: signer.phone ? maskMsisdn(signer.phone) : null,
    })),
  );
  let claimId: string | null = null;
  const claimInsert = await pool.query(
    `insert into sign_envelopes
       (organization_id, contract_id, case_id, provider, level, status,
        signers, cost_minor, currency, idempotency_key, created_by)
     values ($1,$2,$3,'autosignly',$4,'prepared',$5::jsonb,$6,'PLN',$7,$8)
     on conflict (organization_id, idempotency_key) do nothing
     returning id`,
    [
      organizationId, contractId,
      (contract.case_id as string | null) ?? null,
      level, maskedSigners, costMinor, idempotencyKey, userId,
    ],
  );
  if (claimInsert.rows[0]) {
    claimId = claimInsert.rows[0].id as string;
  } else {
    const existingClaim = await envelopeByIdempotency(
      pool, organizationId, idempotencyKey,
    );
    if (!existingClaim) {
      throw new SignSmsError(409, "envelope_in_progress",
        "Wysyłka koperty o tym kluczu idempotencji jest w trakcie.");
    }
    if (existingClaim.status === "prepared") {
      const stale = await pool.query(
        `update sign_envelopes set updated_at = now()
          where id = $1 and status = 'prepared'
            and updated_at < now() - interval '10 minutes'
          returning id`,
        [existingClaim.id],
      );
      if (stale.rows.length === 0) {
        throw new SignSmsError(409, "envelope_in_progress",
          "Wysyłka koperty o tym kluczu idempotencji jest w trakcie.");
      }
      claimId = existingClaim.id;
    } else if (existingClaim.status === "error") {
      const reclaimed = await pool.query(
        `update sign_envelopes
            set status = 'prepared', error = null, updated_at = now()
          where id = $1 and status = 'error'
          returning id`,
        [existingClaim.id],
      );
      if (reclaimed.rows.length === 0) {
        return { envelope: existingClaim, duplicate: true, fixture: false };
      }
      claimId = existingClaim.id;
    } else {
      return { envelope: existingClaim, duplicate: true, fixture: false };
    }
  }

  let providerDocumentId: string;
  let providerStatus: string;
  try {
    if (fixture) {
      providerDocumentId =
        fixture.autosignly?.documentId ??
        `fixture-doc-${createHash("sha256").update(idempotencyKey).digest("hex").slice(0, 16)}`;
      providerStatus = mapAutosignlyStatus(fixture.autosignly?.status ?? "WAITING_FOR_SIGNATURE");
    } else {
      const pdf = await getDocumentStorage().get(doc.storage_key as string);
      const client = new AutosignlyClient(config);
      const result = await client.uploadAndSign({
        pdf,
        documentName: `${contract.title as string}.pdf`,
        signers: signers.map((signer, index) => {
          const parts = signer.name.split(/\s+/);
          return {
            firstName: parts[0],
            lastName: parts.slice(1).join(" ") || parts[0],
            email: signer.email,
            phoneNumber: signer.phone,
            order: index + 1,
          };
        }),
        level,
        idempotencyKey,
      });
      providerDocumentId = result.documentId;
      providerStatus = result.status;
    }
  } catch (error) {
    await pool.query(
      `update sign_envelopes
          set status = 'error', error = $2, updated_at = now()
        where id = $1 and status = 'prepared'`,
      [claimId, error instanceof Error ? error.message.slice(0, 500) : "provider error"],
    ).catch(() => undefined);
    if (error instanceof SignSmsError) throw error;
    throw new SignSmsError(
      502,
      "provider_error",
      `AutoSignly odrzuciło wysyłkę koperty: ${error instanceof Error ? error.message : "nieznany błąd dostawcy"}. Umowa nie została oznaczona jako wysłana.`,
    );
  }
  const status = providerStatus === "unknown" ? "sent" : providerStatus;
  const envelope = await withTx(pool, async (client) => {
    const updated = await client.query(
      `update sign_envelopes
          set provider_document_id = $2, status = $3, updated_at = now()
        where id = $1
        returning *`,
      [claimId, providerDocumentId, status],
    );
    const mapped = mapEnvelope(updated.rows[0] as Row);
    await audit(client, organizationId, userId, "sign.envelope_sent", mapped.id, {
      contractId,
      level,
      signers: String(signers.length),
      costMinor: String(costMinor),
      providerDocumentId,
      fixture: fixture ? "true" : "false",
    });
    return mapped;
  });
  return { envelope, duplicate: false, fixture: Boolean(fixture) };
}

const MANUAL_PANEL_INSTRUCTION_PL =
  "API AutoSignly v1 nie udostępnia anulowania ani przypomnienia koperty. Zrób to w panelu AutoSignly (app.autosignly.eu) dla dokumentu o podanym providerDocumentId; SALDO odnotuje wynik z webhooka DOCUMENT_CANCELLED / DOCUMENT_RESTORED. SALDO nie udaje, że wykonało tę akcję przez API.";

async function envelopeForAction(
  pool: Pool,
  organizationId: string,
  envelopeId: string,
): Promise<Row> {
  if (!UUID.test(envelopeId)) {
    throw new SignSmsError(404, "envelope_not_found", "Nie znaleziono koperty w tej organizacji.");
  }
  const { rows } = await pool.query(
    `select * from sign_envelopes where id = $1 and organization_id = $2`,
    [envelopeId, organizationId],
  );
  if (!rows[0]) {
    throw new SignSmsError(404, "envelope_not_found", "Nie znaleziono koperty w tej organizacji.");
  }
  return rows[0] as Row;
}

/** Cancel request: honest manual_panel_required (no API endpoint). */
export async function requestEnvelopeCancel(
  pool: Pool,
  organizationId: string,
  userId: string,
  envelopeId: string,
) {
  const row = await envelopeForAction(pool, organizationId, envelopeId);
  const envelope = mapEnvelope(row);
  await withTx(pool, (client) =>
    audit(client, organizationId, userId, "sign.cancel_requested", envelope.id, {
      providerDocumentId: envelope.providerDocumentId ?? "",
      status: envelope.status,
      result: "manual_panel_required",
    }),
  );
  return {
    status: "manual_panel_required" as const,
    envelope,
    instructionPl: MANUAL_PANEL_INSTRUCTION_PL,
  };
}

/**
 * Reminder: the API cannot remind signers, so SALDO notifies the
 * contract owner locally (in-app notification) and says so honestly.
 */
export async function requestEnvelopeReminder(
  pool: Pool,
  organizationId: string,
  userId: string,
  envelopeId: string,
) {
  const row = await envelopeForAction(pool, organizationId, envelopeId);
  const envelope = mapEnvelope(row);
  await withTx(pool, async (client) => {
    await client.query(
      `insert into notifications
         (organization_id, user_id, dedupe_key, priority, title, body, href,
          status, channels)
       values ($1,$2,$3,'normal',$4,$5,'/contracts','unread',$6::jsonb)`,
      [
        organizationId,
        userId,
        `sign-reminder:${envelope.id}:${new Date().toISOString().slice(0, 10)}`,
        "Koperta podpisowa czeka na sygnatariuszy",
        `Koperta ${envelope.providerDocumentId ?? envelope.id} ma status ${envelope.status}. Przypomnienie do sygnatariuszy wyślij z panelu AutoSignly — API v1 nie ma takiego endpointu.`,
        JSON.stringify([{ channel: "in_app", status: "delivered" }]),
      ],
    );
    await audit(client, organizationId, userId, "sign.reminder_requested", envelope.id, {
      providerDocumentId: envelope.providerDocumentId ?? "",
      status: envelope.status,
      result: "manual_panel_required",
      localNotification: "owner",
    });
  });
  return {
    status: "manual_panel_required" as const,
    envelope,
    instructionPl: MANUAL_PANEL_INSTRUCTION_PL,
    localNotification: "owner" as const,
  };
}

/* ------------------------- AutoSignly webhook ------------------------ */

export interface AutosignlyWebhookResult {
  received: true;
  duplicate: boolean;
  eventType: string;
  envelopeStatus: string | null;
  contractSigned: boolean;
  evidenceId: string | null;
}

/**
 * AutoSignly webhook: HMAC verification on the raw body, idempotency
 * by event_id (fallback: provider document + type + signer), envelope
 * updates. DOCUMENT_ALL_SIGNATURES_DONE downloads the signed PDF,
 * stores it with an Evidence ID and only then marks envelope +
 * contract signed (signature_method='autosignly').
 */
export async function handleAutosignlyWebhook(
  pool: Pool,
  rawBody: string,
  headers: { timestamp: string | null; signature: string | null },
): Promise<AutosignlyWebhookResult> {
  const config = autosignlyConfigFromEnv(process.env);
  if (!config.webhookKey) {
    throw new SignSmsError(
      503,
      "not_configured",
      "Webhook AutoSignly nie jest skonfigurowany (brak AUTOSIGNLY_WEBHOOK_KEY).",
    );
  }
  if (
    !verifyAutosignlyWebhook(
      rawBody,
      headers.timestamp,
      headers.signature,
      config.webhookKey,
    )
  ) {
    throw new SignSmsError(401, "bad_signature", "Nieprawidłowy podpis webhooka AutoSignly.");
  }
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    throw new SignSmsError(400, "bad_json", "Treść webhooka AutoSignly nie jest poprawnym JSON.");
  }
  const event = parseAutosignlyWebhook(json);
  if (!event) {
    throw new SignSmsError(400, "unknown_event", "Nieznany typ zdarzenia webhooka AutoSignly.");
  }
  const eventKey =
    event.eventId ??
    `autosignly:${event.documentId ?? "?"}:${event.eventType}:${event.signerId ?? event.email ?? ""}:${event.cancelledAt ?? event.restoredAt ?? ""}`;

  const { rows: envelopeRows } = event.documentId
    ? await pool.query(
        `select * from sign_envelopes where provider_document_id = $1`,
        [event.documentId],
      )
    : { rows: [] as Row[] };
  const envelopeRow = envelopeRows[0] as Row | undefined;

  const inserted = await pool.query(
    `insert into sign_webhook_events
       (provider, event_id, organization_id, envelope_id, event_type, payload)
     values ('autosignly', $1, $2, $3, $4, $5::jsonb)
     on conflict (event_id) do nothing
     returning id`,
    [
      eventKey,
      (envelopeRow?.organization_id as string | null) ?? null,
      (envelopeRow?.id as string | null) ?? null,
      event.eventType,
      JSON.stringify(json),
    ],
  );
  let webhookEventId = inserted.rows[0]?.id as string | undefined;
  if (inserted.rowCount === 0) {
    // A previously recorded but unprocessed event (e.g. signed-PDF
    // download failed) must be retried, not swallowed as duplicate.
    const { rows: existingEvents } = await pool.query(
      `select id, processed_at from sign_webhook_events where event_id = $1`,
      [eventKey],
    );
    if (existingEvents[0]?.processed_at) {
      return {
        received: true,
        duplicate: true,
        eventType: event.eventType,
        envelopeStatus: (envelopeRow?.status as string | null) ?? null,
        contractSigned: envelopeRow?.status === "signed",
        evidenceId: (envelopeRow?.evidence_id as string | null) ?? null,
      };
    }
    webhookEventId = existingEvents[0]?.id as string;
  }

  if (!envelopeRow) {
    // Unknown document: recorded for audit, nothing else changes.
    await pool.query(
      `update sign_webhook_events set processed_at = now() where id = $1`,
      [webhookEventId],
    );
    return {
      received: true,
      duplicate: false,
      eventType: event.eventType,
      envelopeStatus: null,
      contractSigned: false,
      evidenceId: null,
    };
  }

  const organizationId = envelopeRow.organization_id as string;
  const envelopeId = envelopeRow.id as string;
  const contractId = envelopeRow.contract_id as string;
  let contractSigned = envelopeRow.status === "signed";
  let evidenceId = (envelopeRow.evidence_id as string | null) ?? null;
  let envelopeStatus = envelopeRow.status as string;

  if (event.eventType === "DOCUMENT_ALL_SIGNATURES_DONE") {
    if (envelopeRow.status !== "signed") {
      const fixture = await fixturePayload();
      let signedPdf: Buffer;
      try {
        if (fixture) {
          signedPdf = fixture.autosignly?.signedPdfBase64
            ? Buffer.from(fixture.autosignly.signedPdfBase64, "base64")
            : fixtureSignedPdf();
        } else {
          if (config.status !== "configured") {
            throw new SignSmsError(
              503,
              "not_configured",
              "AutoSignly nie jest w pełni skonfigurowane — nie można pobrać podpisanego PDF.",
            );
          }
          signedPdf = await new AutosignlyClient(config).downloadDocument(
            event.documentId as string,
          );
        }
      } catch (error) {
        if (error instanceof SignSmsError) throw error;
        await pool.query(
          `update sign_envelopes set status = 'needs_attention', error = $2,
             updated_at = now() where id = $1`,
          [
            envelopeId,
            `Nie udało się pobrać podpisanego PDF z AutoSignly: ${error instanceof Error ? error.message : "błąd dostawcy"}`,
          ],
        );
        throw new SignSmsError(
          502,
          "provider_error",
          "Nie udało się pobrać podpisanego PDF z AutoSignly; koperta wymaga uwagi, umowa nie jest oznaczona jako podpisana.",
        );
      }
      let actorUserId = envelopeRow.created_by as string | null;
      if (!actorUserId) {
        const { rows: owners } = await pool.query(
          `select user_id from memberships
            where organization_id = $1 and role = 'owner' limit 1`,
          [organizationId],
        );
        actorUserId = (owners[0]?.user_id as string | undefined) ?? null;
      }
      if (!actorUserId) {
        throw new SignSmsError(
          500,
          "no_actor",
          "Brak użytkownika organizacji, któremu można przypisać podpisany dokument.",
        );
      }
      const stored = await storeDocumentBytes(pool, {
        organizationId,
        actorUserId,
        kind: "signed-contract",
        source: "autosignly",
        filename: `umowa-podpisana-${event.documentId}.pdf`,
        bytes: signedPdf,
        auditAction: "sign.signed_document_stored",
        auditDetails: {
          envelopeId,
          contractId,
          providerDocumentId: event.documentId ?? "",
          fixture: fixture ? "true" : "false",
        },
      });
      evidenceId = stored.evidenceId;
      envelopeStatus = "signed";
      contractSigned = true;
      await withTx(pool, async (client) => {
        await client.query(
          `update sign_envelopes set status = 'signed',
             signed_document_id = $2, evidence_id = $3, error = null,
             updated_at = now() where id = $1`,
          [envelopeId, stored.id, stored.evidenceId],
        );
        await client.query(
          `update contracts set status = 'signed', signed_at = now(),
             signature_method = 'autosignly',
             signature_evidence_document_id = $2, updated_at = now()
           where id = $1 and organization_id = $3`,
          [contractId, stored.id, organizationId],
        );
        await audit(
          client,
          organizationId,
          "system:autosignly-webhook",
          "sign.contract_signed",
          envelopeId,
          {
            contractId,
            providerDocumentId: event.documentId ?? "",
            evidenceId: stored.evidenceId,
            fixture: fixture ? "true" : "false",
          },
        );
      });
    }
  } else if (event.eventType === "DOCUMENT_SIGNED") {
    if (envelopeRow.status !== "signed" && envelopeRow.status !== "cancelled") {
      envelopeStatus = "in_progress";
      await withTx(pool, async (client) => {
        await client.query(
          `update sign_envelopes set status = 'in_progress', updated_at = now()
            where id = $1`,
          [envelopeId],
        );
        await audit(client, organizationId, "system:autosignly-webhook", "sign.signer_signed", envelopeId, {
          contractId,
          signerEmail: event.email ?? "",
        });
      });
    }
  } else if (event.eventType === "DOCUMENT_CANCELLED") {
    if (envelopeRow.status !== "signed") {
      envelopeStatus = "cancelled";
      await withTx(pool, async (client) => {
        await client.query(
          `update sign_envelopes set status = 'cancelled', error = $2,
             updated_at = now() where id = $1`,
          [envelopeId, event.cancellationReason],
        );
        await audit(client, organizationId, "system:autosignly-webhook", "sign.envelope_cancelled", envelopeId, {
          contractId,
          reason: event.cancellationReason ?? "",
          cancelledAt: event.cancelledAt ?? "",
        });
      });
    }
  } else if (event.eventType === "DOCUMENT_RESTORED") {
    if (envelopeRow.status === "cancelled") {
      envelopeStatus = "in_progress";
      await withTx(pool, async (client) => {
        await client.query(
          `update sign_envelopes set status = 'in_progress', error = null,
             updated_at = now() where id = $1`,
          [envelopeId],
        );
        await audit(client, organizationId, "system:autosignly-webhook", "sign.envelope_restored", envelopeId, {
          contractId,
          restoredAt: event.restoredAt ?? "",
        });
      });
    }
  }

  await pool.query(
    `update sign_webhook_events set processed_at = now() where id = $1`,
    [webhookEventId],
  );
  return {
    received: true,
    duplicate: false,
    eventType: event.eventType,
    envelopeStatus,
    contractSigned,
    evidenceId,
  };
}

/* --------------------------------- SMS -------------------------------- */

export interface SmsConsentView {
  consented: boolean;
  phoneMasked: string | null;
  consentedAt: string | null;
  revokedAt: string | null;
}

export async function getSmsConsent(
  pool: Pool,
  organizationId: string,
  userId: string,
): Promise<SmsConsentView> {
  const { rows } = await pool.query(
    `select phone_masked, consented_at, revoked_at from sms_consents
      where organization_id = $1 and user_id = $2`,
    [organizationId, userId],
  );
  const row = rows[0] as Row | undefined;
  if (!row) {
    return { consented: false, phoneMasked: null, consentedAt: null, revokedAt: null };
  }
  return {
    consented: !row.revoked_at,
    phoneMasked: row.phone_masked as string,
    consentedAt: iso(row.consented_at),
    revokedAt: iso(row.revoked_at),
  };
}

/** Store SMS consent: phone encrypted (secretBox), mask + hash only out. */
export async function setSmsConsent(
  pool: Pool,
  organizationId: string,
  userId: string,
  phoneInput: unknown,
): Promise<SmsConsentView> {
  const msisdn = normalizeMsisdn(typeof phoneInput === "string" ? phoneInput : null);
  if (!msisdn) {
    throw new SignSmsError(
      422,
      "phone_invalid",
      "Podaj polski numer komórkowy (9 cyfr, opcjonalnie +48).",
    );
  }
  let encrypted: string;
  try {
    encrypted = encryptSecret(msisdn, phoneKey());
  } catch (error) {
    if (error instanceof SecretBoxError) {
      throw new SignSmsError(error.status, error.code, error.message);
    }
    throw error;
  }
  await withTx(pool, async (client) => {
    await client.query(
      `insert into sms_consents
         (organization_id, user_id, phone_encrypted, phone_masked,
          consented_at, revoked_at)
       values ($1,$2,$3,$4,now(),null)
       on conflict (organization_id, user_id) do update set
         phone_encrypted = excluded.phone_encrypted,
         phone_masked = excluded.phone_masked,
         consented_at = now(), revoked_at = null, updated_at = now()`,
      [organizationId, userId, encrypted, maskMsisdn(msisdn)],
    );
    await audit(client, organizationId, userId, "sms.consent_granted", userId, {
      phoneMasked: maskMsisdn(msisdn),
    });
  });
  return getSmsConsent(pool, organizationId, userId);
}

export async function revokeSmsConsent(
  pool: Pool,
  organizationId: string,
  userId: string,
): Promise<SmsConsentView> {
  await withTx(pool, async (client) => {
    await client.query(
      `update sms_consents set revoked_at = now(), updated_at = now()
        where organization_id = $1 and user_id = $2 and revoked_at is null`,
      [organizationId, userId],
    );
    await audit(client, organizationId, userId, "sms.consent_revoked", userId, {});
  });
  return getSmsConsent(pool, organizationId, userId);
}

function mapSmsMessage(row: Row) {
  return {
    id: row.id as string,
    userId: (row.user_id as string | null) ?? null,
    notificationId: (row.notification_id as string | null) ?? null,
    msisdnMasked: row.msisdn_masked as string,
    content: row.content as string,
    variant: row.variant as SmsVariant,
    segments: Number(row.segments ?? 0),
    costMinor: Number(row.cost_minor ?? 0),
    status: row.status as string,
    providerMessageId: (row.provider_message_id as string | null) ?? null,
    error: (row.error as string | null) ?? null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export type SmsMessage = ReturnType<typeof mapSmsMessage>;

export type SmsSendResult =
  | { status: "sent"; message: SmsMessage; fixture: boolean }
  | { status: "skipped_no_consent"; message: null }
  | { status: "not_configured"; message: SmsMessage }
  | { status: "limit_exceeded"; message: SmsMessage }
  | { status: "failed"; message: SmsMessage }
  | { status: string; message: SmsMessage; duplicate: true };

/**
 * Send one notification SMS to a user who consented. No consent =
 * skipped (nothing recorded as sent). Monthly per-organization limit
 * (JUSTSEND_MONTHLY_LIMIT, default 200) and net cost are recorded on
 * every attempt that reaches the provider boundary.
 */
export async function sendSmsNotification(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: {
    content?: string;
    templateKind?: "deadline" | "critical" | "signing";
    locale?: string;
    title?: string;
    notificationId?: string | null;
  },
): Promise<SmsSendResult> {
  const { rows: consentRows } = await pool.query(
    `select phone_encrypted, phone_masked from sms_consents
      where organization_id = $1 and user_id = $2 and revoked_at is null`,
    [organizationId, userId],
  );
  const consent = consentRows[0] as Row | undefined;
  if (!consent) return { status: "skipped_no_consent", message: null };

  let msisdn: string;
  try {
    msisdn = decryptSecret(
      consent.phone_encrypted as string,
      phoneKey(),
      "Nie udało się odszyfrować numeru telefonu zgody SMS. Sprawdź klucz szyfrujący.",
    );
  } catch (error) {
    if (error instanceof SecretBoxError) {
      throw new SignSmsError(error.status, error.code, error.message);
    }
    throw error;
  }

  const content =
    input.content?.trim() ||
    smsTemplate(input.templateKind ?? "critical", input.locale ?? "pl", {
      title: input.title ?? null,
    }).content;
  if (!content) {
    throw new SignSmsError(422, "sms_content_required", "Treść SMS nie może być pusta.");
  }

  const fixture = await fixturePayload();
  const config = justsendConfigFromEnv(process.env);
  const variant = config.variant;
  const segments = smsSegments(content);
  const costMinor = smsCostMinor(variant, content);
  const masked = consent.phone_masked as string;
  const hash = msisdnHash(msisdn);

  // SEC-02: linked notification must belong to this organization/user.
  if (input.notificationId) {
    const { rows: notif } = await pool.query(
      `select id from notifications
        where id = $1 and organization_id = $2 and user_id = $3`,
      [input.notificationId, organizationId, userId],
    );
    if (notif.length === 0) {
      throw new SignSmsError(404, "notification_not_found",
        "Nie znaleziono powiadomienia w tej organizacji.");
    }
  }

  // IDEM-01 claim-first: the queued row (unique per organization +
  // idempotency key) exists BEFORE the provider call and the monthly
  // limit check runs under an advisory lock with the claim, so
  // concurrent sends can neither duplicate the SMS nor overshoot
  // the limit. Key: the notification when linked, else a content
  // hash scoped to the minute (double-click protection).
  const smsIdempotencyKey = input.notificationId
    ? `notification:${input.notificationId}`
    : `sms:${createHash("sha256")
        .update(`${organizationId}:${userId}:${content}:${new Date().toISOString().slice(0, 16)}`)
        .digest("hex")}`;
  let claimId: string | null = null;
  let limitExceeded = false;
  const claimClient = await pool.connect();
  try {
    await claimClient.query("begin");
    await claimClient.query(
      `select pg_advisory_xact_lock(hashtext($1))`,
      [`sms-limit:${organizationId}`],
    );
    const { rows: countRows } = await claimClient.query(
      `select count(*)::int as n from sms_messages
        where organization_id = $1
          and status in ('queued', 'sent', 'delivered')
          and created_at >= date_trunc('month', now())`,
      [organizationId],
    );
    limitExceeded =
      Number(countRows[0]?.n ?? 0) >= smsMonthlyLimit();
    const inserted = await claimClient.query(
      `insert into sms_messages
         (organization_id, user_id, notification_id, msisdn_masked,
          msisdn_hash, content, variant, segments, cost_minor, status,
          idempotency_key)
       values ($1,$2,$3,$4,$5,$6,$7,$8,0,'queued',$9)
       on conflict (organization_id, idempotency_key)
         where idempotency_key is not null
         do nothing
       returning id`,
      [
        organizationId, userId, input.notificationId ?? null, masked,
        hash, content, variant, segments, smsIdempotencyKey,
      ],
    );
    claimId = (inserted.rows[0]?.id as string | undefined) ?? null;
    await claimClient.query("commit");
  } catch (error) {
    await claimClient.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    claimClient.release();
  }
  if (!claimId) {
    const { rows: existingRows } = await pool.query(
      `select * from sms_messages
        where organization_id = $1 and idempotency_key = $2`,
      [organizationId, smsIdempotencyKey],
    );
    const existing = existingRows[0] as Row | undefined;
    if (existing) {
      return {
        status: existing.status === "queued" ? "sent" : (existing.status as string),
        message: mapSmsMessage(existing),
        duplicate: true,
      } as SmsSendResult;
    }
    throw new SignSmsError(409, "sms_in_progress",
      "Wysyłka SMS o tym kluczu idempotencji jest w trakcie.");
  }

  const record = async (
    status: string,
    providerMessageId: string | null,
    error: string | null,
  ): Promise<SmsMessage> => {
    const { rows } = await pool.query(
      `update sms_messages
          set status = $2, provider_message_id = $3, error = $4,
              cost_minor = $5, updated_at = now()
        where id = $1
        returning *`,
      [
        claimId, status, providerMessageId, error,
        status === "sent" ? costMinor : 0,
      ],
    );
    return mapSmsMessage(rows[0] as Row);
  };

  if (!fixture && config.status !== "configured") {
    const message = await record(
      "not_configured",
      null,
      `JustSend nie jest skonfigurowane (brak: ${config.missing.join(", ")}).`,
    );
    return { status: "not_configured", message };
  }
  if (limitExceeded) {
    const message = await record(
      "failed",
      null,
      `Przekroczono miesięczny limit SMS organizacji (${smsMonthlyLimit()}).`,
    );
    return { status: "limit_exceeded", message };
  }

  try {
    let providerMessageId: string;
    if (fixture) {
      providerMessageId =
        fixture.justsend?.providerMessageId ??
        `fixture-sms-${createHash("sha256")
          .update(`${organizationId}:${userId}:${content}:${Date.now()}`)
          .digest("hex")
          .slice(0, 16)}`;
    } else {
      const client = new JustsendClient(config);
      const result = await client.sendSms({
        msisdn,
        content,
        sender: config.sender,
        variant,
      });
      providerMessageId = result.providerMessageId;
    }
    const message = await record("sent", providerMessageId, null);
    await withTx(pool, (client) =>
      audit(client, organizationId, userId, "sms.sent", message.id, {
        variant,
        segments: String(segments),
        costMinor: String(costMinor),
        phoneMasked: masked,
        fixture: fixture ? "true" : "false",
      }),
    );
    return { status: "sent", message, fixture: Boolean(fixture) };
  } catch (error) {
    const message = await record(
      "failed",
      null,
      error instanceof Error ? error.message : "Nieznany błąd dostawcy SMS.",
    );
    return { status: "failed", message };
  }
}

/* ------------------------- JustSend postback ------------------------- */

function timingSafeStringEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * JustSend delivery postback. JustSend documents no HMAC signature,
 * so authenticity is our own operator secret (JUSTSEND_WEBHOOK_SECRET
 * via x-saldo-webhook-secret header or ?secret=), compared
 * timing-safe. Without the secret in env: 503. Idempotent by
 * provider message id + status.
 */
export async function handleJustsendPostback(
  pool: Pool,
  rawBody: string,
  providedSecret: string | null,
): Promise<{
  received: true;
  duplicate: boolean;
  status: string | null;
  messageId: string | null;
}> {
  const config = justsendConfigFromEnv(process.env);
  if (!config.webhookSecret) {
    throw new SignSmsError(
      503,
      "not_configured",
      "Postback JustSend nie jest skonfigurowany (brak JUSTSEND_WEBHOOK_SECRET).",
    );
  }
  if (!providedSecret || !timingSafeStringEqual(providedSecret, config.webhookSecret)) {
    throw new SignSmsError(401, "bad_secret", "Nieprawidłowy sekret postbacku JustSend.");
  }
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    throw new SignSmsError(400, "bad_json", "Treść postbacku JustSend nie jest poprawnym JSON.");
  }
  const postback = parseJustsendPostback(json);
  if (!postback) {
    throw new SignSmsError(400, "unknown_postback", "Nieznany kształt postbacku JustSend.");
  }
  const eventKey = `justsend:${postback.providerMessageId ?? "?"}:${postback.kind}:${postback.status}`;

  const { rows: messageRows } = postback.providerMessageId
    ? await pool.query(
        `select * from sms_messages where provider_message_id = $1`,
        [postback.providerMessageId],
      )
    : { rows: [] as Row[] };
  const messageRow = messageRows[0] as Row | undefined;

  const inserted = await pool.query(
    `insert into sign_webhook_events
       (provider, event_id, organization_id, envelope_id, event_type, payload)
     values ('justsend', $1, $2, null, $3, $4::jsonb)
     on conflict (event_id) do nothing
     returning id`,
    [
      eventKey,
      (messageRow?.organization_id as string | null) ?? null,
      postback.kind,
      // Payload bez treści przychodzącej i pełnego numeru: tylko status.
      JSON.stringify({
        kind: postback.kind,
        providerMessageId: postback.providerMessageId,
        status: postback.status,
        rawStatus: postback.rawStatus,
        deliveryTimeMs: postback.deliveryTimeMs,
        operator: postback.operator,
      }),
    ],
  );
  let webhookEventId = inserted.rows[0]?.id as string | undefined;
  if (inserted.rowCount === 0) {
    const { rows: existingEvents } = await pool.query(
      `select id, processed_at from sign_webhook_events where event_id = $1`,
      [eventKey],
    );
    if (existingEvents[0]?.processed_at) {
      return {
        received: true,
        duplicate: true,
        status: (messageRow?.status as string | null) ?? null,
        messageId: (messageRow?.id as string | null) ?? null,
      };
    }
    webhookEventId = existingEvents[0]?.id as string;
  }

  let status = (messageRow?.status as string | null) ?? null;
  const mapped = ["sent", "delivered", "undelivered", "expired", "rejected", "failed"].includes(
    postback.status,
  )
    ? postback.status
    : null;
  if (messageRow && mapped) {
    // Terminal delivery states never regress to sent.
    const terminal = ["delivered", "undelivered", "expired", "rejected"];
    if (!(terminal.includes(status ?? "") && mapped === "sent")) {
      await pool.query(
        `update sms_messages set status = $2, updated_at = now() where id = $1`,
        [messageRow.id, mapped],
      );
      status = mapped;
      // Reflect delivery on the linked notification channel record.
      if (messageRow.notification_id) {
        const { rows: notifRows } = await pool.query(
          `select channels from notifications where id = $1`,
          [messageRow.notification_id],
        );
        const channels = Array.isArray(notifRows[0]?.channels)
          ? (notifRows[0].channels as { channel: string; status: string }[])
          : [];
        const smsChannel = channels.find((c) => c.channel === "sms");
        if (smsChannel) {
          smsChannel.status = mapped === "delivered" ? "delivered" : mapped;
          await pool.query(
            `update notifications set channels = $2::jsonb where id = $1`,
            [messageRow.notification_id, JSON.stringify(channels)],
          );
        }
      }
    }
  }
  await pool.query(
    `update sign_webhook_events set processed_at = now() where id = $1`,
    [webhookEventId],
  );
  return {
    received: true,
    duplicate: false,
    status,
    messageId: (messageRow?.id as string | null) ?? null,
  };
}

/* --------------------------- list + test ----------------------------- */

export async function listSignSms(
  pool: Pool,
  organizationId: string,
  userId: string,
) {
  const status = await signSmsStatus();
  const envelopes = await pool.query(
    `select e.*, c.title as contract_title from sign_envelopes e
       join contracts c on c.id = e.contract_id
      where e.organization_id = $1
      order by e.created_at desc limit 100`,
    [organizationId],
  );
  const messages = await pool.query(
    `select * from sms_messages where organization_id = $1
      order by created_at desc limit 100`,
    [organizationId],
  );
  const totals = await pool.query(
    `select
       (select coalesce(sum(cost_minor),0)::bigint from sign_envelopes
         where organization_id = $1
           and created_at >= date_trunc('month', now())) as sign_cost,
       (select coalesce(sum(cost_minor),0)::bigint from sms_messages
         where organization_id = $1
           and created_at >= date_trunc('month', now())) as sms_cost,
       (select count(*)::int from sms_messages
         where organization_id = $1 and status in ('sent','delivered')
           and created_at >= date_trunc('month', now())) as sms_sent`,
    [organizationId],
  );
  return {
    ...status,
    consent: await getSmsConsent(pool, organizationId, userId),
    envelopes: envelopes.rows.map((row) => ({
      ...mapEnvelope(row as Row),
      contractTitle: (row as Row).contract_title as string,
    })),
    smsMessages: messages.rows.map((row) => mapSmsMessage(row as Row)),
    costs: {
      monthSignCostMinor: Number(totals.rows[0]?.sign_cost ?? 0),
      monthSmsCostMinor: Number(totals.rows[0]?.sms_cost ?? 0),
      monthSmsSent: Number(totals.rows[0]?.sms_sent ?? 0),
      smsMonthlyLimit: smsMonthlyLimit(),
      currency: "PLN",
      net: true,
    },
  };
}

/** Operator/admin connection test; never sends anything to signers. */
export async function testSignSmsConnection(
  pool: Pool,
  organizationId: string,
  userId: string,
) {
  const fixture = await fixturePayload();
  const signConfig = autosignlyConfigFromEnv(process.env);
  const smsConfig = justsendConfigFromEnv(process.env);
  const result: Record<string, unknown> = { fixture: Boolean(fixture) };

  if (fixture) {
    result.autosignly = {
      status: "fixture",
      ok: fixture.autosignly?.credentialsOk ?? true,
    };
    result.justsend = {
      status: "fixture",
      ok: fixture.justsend?.healthOk ?? true,
    };
  } else {
    if (signConfig.status !== "configured") {
      result.autosignly = { status: "not_configured", missing: [...signConfig.missing] };
    } else {
      try {
        await new AutosignlyClient(signConfig).credentials();
        result.autosignly = { status: "ok", ok: true };
      } catch (error) {
        result.autosignly = {
          status: "error",
          ok: false,
          error: error instanceof Error ? error.message : "błąd dostawcy",
        };
      }
    }
    if (smsConfig.status !== "configured") {
      result.justsend = { status: "not_configured", missing: [...smsConfig.missing] };
    } else {
      const health = await new JustsendClient(smsConfig).health();
      result.justsend = { status: health.ok ? "ok" : "error", ok: health.ok, httpStatus: health.status };
    }
  }
  await withTx(pool, (client) =>
    audit(client, organizationId, userId, "sign_sms.connection_test", organizationId, {
      fixture: fixture ? "true" : "false",
      autosignly: String((result.autosignly as Row).status),
      justsend: String((result.justsend as Row).status),
    }),
  );
  return result;
}

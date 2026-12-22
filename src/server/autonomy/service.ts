import type { Pool, PoolClient } from "pg";
import nodemailer from "nodemailer";
import {
  AUTONOMY_ACTION_LABELS,
  autonomyPaused,
  evaluateMandate,
  guardianCheck,
  isAutonomyAction,
  issueExecutionToken,
  maskIban,
  packageHash,
  simulateImpact,
  usagePeriod,
  validateMandateInput,
  validatePaymentPackage,
  validateReminderRecipient,
  verifyExecutionToken,
  type AutonomyAction,
  type AutonomySettings,
  type Mandate,
  type PcafeStatus,
} from "@/domain/autonomy";
import { pcafeOutcomeExperience } from "@/domain/experiences";
import { assessPaymentPackage } from "@/domain/brain";

import { approveProposal } from "@/server/accounting/service";
import { recordExperience } from "@/server/agents/experiences";
import { appendAudit } from "@/server/audit";
import { verifySecondFactor } from "@/server/auth/account";
import { verifyPassword } from "@/server/auth/passwords";
import { smtpConfig } from "@/server/briefing/email";
import { sendInvoiceToKsef } from "@/server/invoices";
import { emitWebhookEvent } from "@/server/publicApi/service";
import { enqueueOperatorTask } from "@/server/operator/service";
import { authSecretKey } from "@/server/auth/totpSecret";
import { decryptSecret, encryptSecret } from "@/server/secretBox";
import { loadTwinBundle } from "@/server/twin/service";
import { verifyPaymentPackage } from "@/domain/redteam";
import { assertVerified, recordVerification } from "@/server/redteam/service";

/**
 * SALDO AUTONOMOUS service (Etap IV): mandates, kill switch and the full
 * PCAFE cycle. Approval is automatic only inside an owner mandate that
 * passes every limit and the GUARDIAN check; everything else waits for
 * a human. Execution happens through OPERATOR "pcafe-execute" tasks and
 * requires a one-time token bound to the checked package hash. Bank
 * payments are never executed — only prepared as packages.
 */

function zl(minor: number): string {
  return new Intl.NumberFormat("pl-PL", {
    style: "currency",
    currency: "PLN",
  }).format(minor / 100);
}

export class AutonomyError extends Error {
  readonly status: number;
  readonly extra?: Record<string, unknown>;
  constructor(status: number, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/* ------------------------------ Settings ----------------------------- */

export async function getAutonomySettings(
  pool: Pool,
  organizationId: string,
): Promise<AutonomySettings & { updatedAt: string | null }> {
  const { rows } = await pool.query(
    `select enabled, paused_until, pause_reason, updated_at
       from autonomy_settings where organization_id = $1`,
    [organizationId],
  );
  const row = rows[0] as
    | {
        enabled: boolean;
        paused_until: Date | string | null;
        pause_reason: string | null;
        updated_at: Date | string;
      }
    | undefined;
  if (!row) {
    return { enabled: false, pausedUntil: null, pauseReason: null, updatedAt: null };
  }
  return {
    enabled: row.enabled,
    pausedUntil: row.paused_until
      ? new Date(row.paused_until).toISOString()
      : null,
    pauseReason: row.pause_reason,
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export async function setAutonomySettings(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    enabled?: unknown;
    pausedUntil?: unknown;
    pauseReason?: unknown;
  },
): Promise<AutonomySettings & { updatedAt: string | null }> {
  const current = await getAutonomySettings(pool, input.organizationId);
  const enabled =
    typeof input.enabled === "boolean" ? input.enabled : current.enabled;
  let pausedUntil = current.pausedUntil;
  if (input.pausedUntil === null) pausedUntil = null;
  else if (typeof input.pausedUntil === "string" && input.pausedUntil) {
    if (Number.isNaN(Date.parse(input.pausedUntil))) {
      throw new AutonomyError(400, "Data wstrzymania autonomii jest nieprawidłowa.");
    }
    pausedUntil = new Date(input.pausedUntil).toISOString();
  }
  const pauseReason =
    typeof input.pauseReason === "string"
      ? input.pauseReason.trim().slice(0, 500) || null
      : current.pauseReason;
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into autonomy_settings
         (organization_id, enabled, paused_until, pause_reason, updated_by)
       values ($1,$2,$3,$4,$5)
       on conflict (organization_id) do update set
         enabled = excluded.enabled,
         paused_until = excluded.paused_until,
         pause_reason = excluded.pause_reason,
         updated_by = excluded.updated_by,
         updated_at = now()`,
      [input.organizationId, enabled, pausedUntil, pauseReason, input.actorUserId],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: enabled ? "autonomy.enabled" : "autonomy.kill_switch",
      subject: input.organizationId,
      occurredAt: new Date().toISOString(),
      details: {
        enabled: String(enabled),
        pausedUntil: pausedUntil ?? "",
        pauseReason: pauseReason ?? "",
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return getAutonomySettings(pool, input.organizationId);
}

/* ------------------------------ Mandates ----------------------------- */

export interface MandateRecord extends Mandate {
  readonly organizationId: string;
  readonly createdBy: string;
  readonly createdWithMfa: boolean;
  readonly createdAt: string;
  readonly monthlyUsedMinor: number;
  readonly monthlyRemainingMinor: number;
}

function toMandate(row: Record<string, unknown>): Mandate {
  return {
    id: row.id as string,
    name: row.name as string,
    actions: row.actions as AutonomyAction[],
    singleLimitMinor: Number(row.single_limit_minor),
    monthlyLimitMinor: Number(row.monthly_limit_minor),
    counterpartyAllow: (row.counterparty_allow as string[]) ?? [],
    counterpartyDeny: (row.counterparty_deny as string[]) ?? [],
    window: row.window_json as Mandate["window"],
    minConfidence: Number(row.min_confidence),
    validFrom: new Date(row.valid_from as string | Date).toISOString(),
    validTo: row.valid_to
      ? new Date(row.valid_to as string | Date).toISOString()
      : null,
    status: row.status as Mandate["status"],
    suspendReason: (row.suspend_reason as string | null) ?? null,
  };
}

async function monthlyUsed(
  db: Pool | PoolClient,
  mandateId: string,
  period: string,
): Promise<number> {
  const { rows } = await db.query(
    `select coalesce(sum(amount_minor), 0)::bigint as used
       from mandate_usage
      where mandate_id = $1 and period = $2
        and status in ('reserved', 'consumed')`,
    [mandateId, period],
  );
  return Number((rows[0] as { used: string }).used);
}

async function toMandateRecord(
  pool: Pool,
  row: Record<string, unknown>,
  now: Date,
): Promise<MandateRecord> {
  const mandate = toMandate(row);
  const used = await monthlyUsed(pool, mandate.id, usagePeriod(now));
  return {
    ...mandate,
    organizationId: row.organization_id as string,
    createdBy: row.created_by as string,
    createdWithMfa: row.created_with_mfa as boolean,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
    monthlyUsedMinor: used,
    monthlyRemainingMinor: Math.max(0, mandate.monthlyLimitMinor - used),
  };
}

export async function listMandates(
  pool: Pool,
  organizationId: string,
  now: Date = new Date(),
): Promise<MandateRecord[]> {
  const { rows } = await pool.query(
    `select * from mandates where organization_id = $1
      order by created_at desc limit 100`,
    [organizationId],
  );
  const records: MandateRecord[] = [];
  for (const row of rows as Record<string, unknown>[]) {
    records.push(await toMandateRecord(pool, row, now));
  }
  return records;
}

/**
 * Mandates are created by the owner with password + MFA. Without MFA
 * enabled there is no mandate — autonomy without a second factor on
 * the granting account would be a safeguard bypass.
 */
async function verifyOwnerWithMfa(
  pool: Pool,
  userId: string,
  input: { password: unknown; code: unknown },
): Promise<void> {
  const { rows } = await pool.query(
    "select password_hash, mfa_enabled from users where id = $1",
    [userId],
  );
  const user = rows[0] as
    | { password_hash: string | null; mfa_enabled: boolean }
    | undefined;
  if (!user) throw new AutonomyError(404, "Nie znaleziono konta.");
  const password = typeof input.password === "string" ? input.password : "";
  const ok = user.password_hash
    ? await verifyPassword(password, user.password_hash)
    : false;
  if (!ok) throw new AutonomyError(401, "Hasło jest nieprawidłowe.");
  if (!user.mfa_enabled) {
    throw new AutonomyError(
      403,
      "Mandat autonomii może utworzyć tylko właściciel z włączonym MFA. Włącz MFA w ustawieniach bezpieczeństwa i spróbuj ponownie.",
      { mfaRequired: true },
    );
  }
  const code = typeof input.code === "string" ? input.code : "";
  if (!code) {
    throw new AutonomyError(401, "Podaj kod MFA, aby utworzyć mandat.", {
      mfaRequired: true,
    });
  }
  const factor = await verifySecondFactor(pool, userId, code);
  if (!factor) throw new AutonomyError(401, "Kod MFA jest nieprawidłowy.");
}

export async function createMandate(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    body: Record<string, unknown>;
  },
): Promise<MandateRecord> {
  const validated = validateMandateInput(input.body);
  if (!validated.ok) {
    throw new AutonomyError(400, "Mandat ma błędy walidacji.", {
      errors: validated.errors,
    });
  }
  await verifyOwnerWithMfa(pool, input.actorUserId, {
    password: input.body.password,
    code: input.body.code,
  });
  const value = validated.value;
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into mandates
         (organization_id, name, actions, single_limit_minor,
          monthly_limit_minor, counterparty_allow, counterparty_deny,
          window_json, min_confidence, valid_from, valid_to, created_by,
          created_with_mfa)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,true)
       returning *`,
      [
        input.organizationId,
        value.name,
        value.actions,
        value.singleLimitMinor,
        value.monthlyLimitMinor,
        JSON.stringify(value.counterpartyAllow),
        JSON.stringify(value.counterpartyDeny),
        JSON.stringify(value.window),
        value.minConfidence,
        value.validFrom,
        value.validTo,
        input.actorUserId,
      ],
    );
    const row = rows[0] as Record<string, unknown>;
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "autonomy.mandate.created",
      subject: row.id as string,
      occurredAt: new Date().toISOString(),
      details: {
        name: value.name,
        actions: value.actions.join(","),
        singleLimitMinor: String(value.singleLimitMinor),
        monthlyLimitMinor: String(value.monthlyLimitMinor),
      },
    });
    await client.query("commit");
    return toMandateRecord(pool, row, new Date());
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function setMandateStatus(
  pool: Pool,
  input: {
    organizationId: string;
    mandateId: string;
    actorUserId: string;
    status: "active" | "paused" | "revoked";
    reason?: string | null;
  },
): Promise<MandateRecord | null> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows: existing } = await client.query(
      `select * from mandates
        where organization_id = $1 and id = $2 for update`,
      [input.organizationId, input.mandateId],
    );
    const current = existing[0] as Record<string, unknown> | undefined;
    if (!current) {
      await client.query("rollback");
      return null;
    }
    if (current.status === "revoked" && input.status !== "revoked") {
      await client.query("rollback");
      throw new AutonomyError(
        409,
        "Odwołanego mandatu nie można reaktywować — utwórz nowy mandat z MFA.",
      );
    }
    const { rows } = await client.query(
      `update mandates
          set status = $3,
              suspend_reason = $4,
              revoked_by = case when $3 = 'revoked' then $5::uuid else revoked_by end,
              revoked_at = case when $3 = 'revoked' then now() else revoked_at end,
              updated_at = now()
        where organization_id = $1 and id = $2
        returning *`,
      [
        input.organizationId,
        input.mandateId,
        input.status,
        input.status === "active" ? null : (input.reason ?? null),
        input.actorUserId,
      ],
    );
    // Revoking/pausing immediately cancels not-yet-executing operations
    // approved under this mandate and releases their limit reservations.
    let cancelled = 0;
    if (input.status !== "active") {
      const { rows: ops } = await client.query(
        `update pcafe_operations
            set status = 'cancelled',
                error = $3,
                execution_token_hash = null,
                updated_at = now()
          where organization_id = $1 and mandate_id = $2
            and status in ('planned', 'checked', 'awaiting_approval', 'approved')
          returning id`,
        [
          input.organizationId,
          input.mandateId,
          input.status === "revoked"
            ? "Mandat odwołany przez właściciela — operacja anulowana przed wykonaniem."
            : "Mandat wstrzymany — operacja anulowana przed wykonaniem.",
        ],
      );
      cancelled = ops.length;
      if (cancelled > 0) {
        await client.query(
          `update mandate_usage set status = 'released', updated_at = now()
            where mandate_id = $1 and status = 'reserved'
              and operation_id = any($2::uuid[])`,
          [input.mandateId, ops.map((o) => (o as { id: string }).id)],
        );
      }
    }
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: `autonomy.mandate.${input.status}`,
      subject: input.mandateId,
      occurredAt: new Date().toISOString(),
      details: {
        reason: input.reason ?? "",
        cancelledOperations: String(cancelled),
      },
    });
    await client.query("commit");
    return toMandateRecord(pool, rows[0] as Record<string, unknown>, new Date());
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ----------------------------- Operations ---------------------------- */

export interface OperationRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly mandateId: string | null;
  readonly mandateName: string | null;
  readonly action: AutonomyAction;
  readonly actionLabel: string;
  readonly status: PcafeStatus;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly amountMinor: number;
  readonly counterpartyNip: string | null;
  readonly counterpartyLabel: string | null;
  readonly confidence: number;
  readonly plan: Record<string, unknown>;
  readonly evidence: unknown[];
  readonly simulation: Record<string, unknown> | null;
  readonly guardian: Record<string, unknown> | null;
  readonly approval: Record<string, unknown> | null;
  readonly result: Record<string, unknown> | null;
  readonly evaluation: Record<string, unknown> | null;
  readonly error: string | null;
  readonly attempts: number;
  readonly createdByKind: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

function toOperation(row: Record<string, unknown>): OperationRecord {
  const action = row.action as AutonomyAction;
  const rawPlan = (row.plan as Record<string, unknown>) ?? {};
  // The encrypted IBAN lives in the stored plan for execution; it must
  // never leave through the API.
  const { ibanEncrypted: _ibanEncrypted, ...plan } = rawPlan;
  return {
    id: row.id as string,
    organizationId: row.organization_id as string,
    mandateId: (row.mandate_id as string | null) ?? null,
    mandateName: (row.mandate_name as string | null) ?? null,
    action,
    actionLabel: AUTONOMY_ACTION_LABELS[action] ?? action,
    status: row.status as PcafeStatus,
    subjectType: row.subject_type as string,
    subjectId: row.subject_id as string,
    amountMinor: Number(row.amount_minor),
    counterpartyNip: (row.counterparty_nip as string | null) ?? null,
    counterpartyLabel: (row.counterparty_label as string | null) ?? null,
    confidence: Number(row.confidence),
    plan,
    evidence: (row.evidence as unknown[]) ?? [],
    simulation: (row.simulation as Record<string, unknown> | null) ?? null,
    guardian: (row.guardian as Record<string, unknown> | null) ?? null,
    approval: (row.approval as Record<string, unknown> | null) ?? null,
    result: (row.result as Record<string, unknown> | null) ?? null,
    evaluation: (row.evaluation as Record<string, unknown> | null) ?? null,
    error: (row.error as string | null) ?? null,
    attempts: Number(row.attempts),
    createdByKind: row.created_by_kind as string,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
    updatedAt: new Date(row.updated_at as string | Date).toISOString(),
  };
}

const OPERATION_SELECT = `select o.*, m.name as mandate_name
  from pcafe_operations o
  left join mandates m on m.id = o.mandate_id`;

export async function listOperations(
  pool: Pool,
  organizationId: string,
  status: string | null,
): Promise<OperationRecord[]> {
  const { rows } = await pool.query(
    `${OPERATION_SELECT}
      where o.organization_id = $1
        and ($2::text is null or o.status = $2)
      order by o.created_at desc limit 100`,
    [organizationId, status],
  );
  return (rows as Record<string, unknown>[]).map(toOperation);
}

export async function getOperation(
  pool: Pool,
  organizationId: string,
  operationId: string,
): Promise<OperationRecord | null> {
  const { rows } = await pool.query(
    `${OPERATION_SELECT} where o.organization_id = $1 and o.id = $2`,
    [organizationId, operationId],
  );
  return rows[0] ? toOperation(rows[0] as Record<string, unknown>) : null;
}

interface SubjectPlan {
  signedAmountMinor?: number;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly amountMinor: number;
  readonly counterpartyNip: string | null;
  readonly counterpartyLabel: string | null;
  readonly confidence: number;
  readonly plan: Record<string, unknown>;
  readonly evidence: unknown[];
  readonly evidenceComplete: boolean;
  readonly subjectAlreadyDone: boolean;
  readonly integrationConfigured: boolean | null;
  readonly proposalSourceType: string | null;
}

async function planSubject(
  pool: Pool,
  organizationId: string,
  action: AutonomyAction,
  subjectId: string,
  params: Record<string, unknown>,
): Promise<SubjectPlan> {
  if (action === "post-proposal") {
    const { rows } = await pool.query(
      `select * from posting_proposals
        where organization_id = $1 and id = $2`,
      [organizationId, subjectId],
    );
    const proposal = rows[0] as Record<string, unknown> | undefined;
    if (!proposal) {
      throw new AutonomyError(404, "Nie znaleziono propozycji dekretacji.");
    }
    const lines = proposal.lines as { debitMinor: number }[];
    const amountMinor = lines.reduce((sum, l) => sum + Number(l.debitMinor), 0);
    const evidence = (proposal.evidence as unknown[]) ?? [];
    const key = (proposal.counterparty_key as string | null) ?? null;
    return {
      subjectType: "posting-proposal",
      subjectId,
      amountMinor,
      counterpartyNip: key?.startsWith("nip:") ? key.slice(4) : null,
      counterpartyLabel:
        (proposal.counterparty_label as string | null) ?? null,
      confidence: Number(proposal.confidence),
      plan: {
        description: proposal.description,
        justification: proposal.justification,
        period: proposal.period,
        entryDate: String(proposal.entry_date).slice(0, 10),
        lines: proposal.lines,
        sourceType: proposal.source_type,
      },
      evidence,
      evidenceComplete: evidence.length > 0,
      subjectAlreadyDone: proposal.status !== "proposed",
      integrationConfigured: null,
      proposalSourceType: proposal.source_type as string,
    };
  }

  if (
    action === "send-invoice-ksef" ||
    action === "send-correction-ksef" ||
    action === "send-receivable-reminder"
  ) {
    const { rows } = await pool.query(
      `select i.*, d.evidence_id as xml_evidence_id
         from sales_invoices i
         left join documents d on d.id = i.xml_document_id
        where i.organization_id = $1 and i.id = $2`,
      [organizationId, subjectId],
    );
    const invoice = rows[0] as Record<string, unknown> | undefined;
    if (!invoice) throw new AutonomyError(404, "Nie znaleziono faktury.");
    const evidence: unknown[] = [
      {
        kind: "sales-invoice",
        id: subjectId,
        label: `Faktura ${invoice.number as string}`,
        evidenceId: (invoice.xml_evidence_id as string | null) ?? null,
      },
    ];
    if (action === "send-invoice-ksef" || action === "send-correction-ksef") {
      const isCorrection = invoice.document_type === "correction";
      if (action === "send-correction-ksef" && !isCorrection) {
        throw new AutonomyError(
          422,
          "Akcja send-correction-ksef dotyczy wyłącznie faktury korygującej (KOR/KOR_ZAL/KOR_ROZ).",
        );
      }
      if (action === "send-invoice-ksef" && isCorrection) {
        throw new AutonomyError(
          422,
          "To jest faktura korygująca — użyj akcji send-correction-ksef (osobny limit mandatu).",
        );
      }
      if (isCorrection && invoice.correction_path !== "ksef") {
        throw new AutonomyError(
          422,
          "Korekta ścieżki offline nie jest wysyłana do KSeF — mandat jej nie obejmuje.",
        );
      }
      const { rows: conn } = await pool.query(
        `select status from ksef_connections where organization_id = $1`,
        [organizationId],
      );
      const grossMinor = Number(
        invoice.base_gross_minor ?? invoice.gross_minor,
      );
      return {
        subjectType: isCorrection ? "sales-correction" : "sales-invoice",
        subjectId,
        // Mandate limits use the absolute difference; a formal
        // correction (zero difference) still needs a positive amount
        // for the operation record.
        amountMinor: Math.max(1, Math.abs(grossMinor)),
        signedAmountMinor: grossMinor,
        counterpartyNip: (invoice.buyer_nip as string | null) ?? null,
        counterpartyLabel: invoice.buyer_name as string,
        confidence: 1,
        plan: {
          number: invoice.number,
          buyerName: invoice.buyer_name,
          grossMinor,
          netMinor: Number(invoice.base_net_minor ?? invoice.net_minor),
          vatMinor: Number(invoice.base_vat_minor ?? invoice.vat_minor),
          issueDate: String(invoice.issue_date).slice(0, 10),
          currentStatus: invoice.status,
          ...(isCorrection
            ? {
                correctedNumber: invoice.corrected_number,
                correctedKsefNumber: invoice.corrected_ksef_number,
                correctionDirection: invoice.correction_direction,
                correctionReason: invoice.correction_reason,
                vatSettlementDate: invoice.vat_settlement_date
                  ? String(invoice.vat_settlement_date).slice(0, 10)
                  : null,
              }
            : {}),
        },
        evidence,
        evidenceComplete: true,
        subjectAlreadyDone: !["draft", "error"].includes(
          invoice.status as string,
        ),
        integrationConfigured:
          (conn[0] as { status: string } | undefined)?.status ===
          "connected",
        proposalSourceType: null,
      };
    }
    const recipientEmail = validateReminderRecipient(params.recipientEmail);
    if (!recipientEmail) {
      throw new AutonomyError(
        400,
        "Przypomnienie wymaga prawidłowego adresu e-mail kontrahenta (recipientEmail) — SALDO nie zgaduje adresów.",
      );
    }
    const dueDate = invoice.payment_due_date
      ? String(invoice.payment_due_date).slice(0, 10)
      : null;
    const draftSubject =
      typeof params.draftSubject === "string" &&
      params.draftSubject.trim().length > 0 &&
      params.draftSubject.length <= 300
        ? params.draftSubject
        : null;
    const draftBody =
      typeof params.draftBody === "string" &&
      params.draftBody.trim().length > 0 &&
      params.draftBody.length <= 5000
        ? params.draftBody
        : null;
    const requestedAmount =
      typeof params.amountMinor === "number" &&
      Number.isInteger(params.amountMinor) && params.amountMinor > 0
        ? params.amountMinor
        : null;
    return {
      subjectType: "sales-invoice",
      subjectId,
      amountMinor: requestedAmount ?? Number(invoice.gross_minor),
      counterpartyNip: (invoice.buyer_nip as string | null) ?? null,
      counterpartyLabel: invoice.buyer_name as string,
      confidence: 1,
      plan: {
        number: invoice.number,
        buyerName: invoice.buyer_name,
        grossMinor: Number(invoice.gross_minor),
        dueDate,
        recipientEmail,
        draftSubject:
          draftSubject ??
          `Przypomnienie o płatności — faktura ${invoice.number as string}`,
        draftBody:
          draftBody ??
          (`Dzień dobry,\n\nprzypominamy o płatności za fakturę ${invoice.number as string} ` +
          `na kwotę ${zl(Number(invoice.gross_minor))}` +
          `${dueDate ? ` z terminem ${dueDate}` : ""}. ` +
          "Jeśli płatność została już wykonana, prosimy zignorować tę wiadomość.\n\nZ poważaniem"),
        collectionReminderId:
          typeof params.collectionReminderId === "string"
            ? params.collectionReminderId
            : null,
      },
      evidence,
      evidenceComplete: true,
      subjectAlreadyDone: ["draft", "needs_reconciliation"].includes(
        invoice.status as string,
      ),
      integrationConfigured: smtpConfig() !== null,
      proposalSourceType: null,
    };
  }

  if (action === "confirm-bank-match") {
    const { rows } = await pool.query(
      `select m.id, m.score, m.reasons, m.status, m.transaction_id,
              t.amount_minor, t.currency, t.counterparty_name, t.title,
              t.booking_date::text as booking_date,
              i.number as invoice_number, i.buyer_name, i.buyer_nip,
              d.evidence_id as document_evidence_id
         from transaction_matches m
         join bank_transactions t on t.id = m.transaction_id
         left join sales_invoices i on i.id = m.sales_invoice_id
         left join documents d on d.id = m.document_id
        where m.organization_id = $1 and m.id = $2`,
      [organizationId, subjectId],
    );
    const match = rows[0] as Record<string, unknown> | undefined;
    if (!match) {
      throw new AutonomyError(404, "Nie znaleziono propozycji dopasowania.");
    }
    const score = Number(match.score);
    const amountMinor = Math.abs(Number(match.amount_minor));
    return {
      subjectType: "bank-match",
      subjectId,
      amountMinor,
      signedAmountMinor: Number(match.amount_minor),
      counterpartyNip: (match.buyer_nip as string | null) ?? null,
      counterpartyLabel:
        (match.buyer_name as string | null) ??
        (match.counterparty_name as string | null) ??
        null,
      // Match score 0–100 is the confidence the mandate bar checks.
      confidence: score / 100,
      plan: {
        matchId: subjectId,
        transactionId: match.transaction_id,
        score,
        reasons: match.reasons,
        amountMinor,
        currency: match.currency,
        bookingDate: match.booking_date,
        title: match.title,
        targetLabel: match.invoice_number
          ? `Faktura ${match.invoice_number} (${match.buyer_name})`
          : `Dokument zakupowy ${match.document_evidence_id}`,
        execution:
          "Potwierdzenie dopasowania łączy transakcję z fakturą i aktualizuje rozrachunki. Nie porusza gotówki, nie księguje, odwracalne decyzją człowieka.",
      },
      evidence: [
        {
          kind: "transaction",
          id: match.transaction_id as string,
          label: `Transakcja ${match.booking_date} ${zl(amountMinor)}`,
        },
        {
          kind: "bank-match",
          id: subjectId,
          label: `Dopasowanie o pewności ${score}/100`,
        },
      ],
      evidenceComplete: true,
      subjectAlreadyDone: match.status !== "proposed",
      integrationConfigured: null,
      proposalSourceType: null,
    };
  }

  // prepare-payment-package: subject is the package itself; a purchase
  // document may be attached as evidence when subjectId names one.
  const validated = validatePaymentPackage(
    (params.payment as Record<string, unknown> | undefined) ?? {},
  );
  if (!validated.ok) {
    throw new AutonomyError(400, "Pakiet płatności ma błędy walidacji.", {
      errors: validated.errors,
    });
  }
  const payment = validated.value;
  // SALDO PAYMENT duplicate guard: an identical prepared/accepted
  // package blocks a second one before any PCAFE operation is created.
  const { rows: existingPackages } = await pool.query(
    `select id, recipient_name, amount_minor, title, status
       from payment_packages
      where organization_id = $1
        and status in ('prepared', 'accepted_by_human')`,
    [organizationId],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const assessment = assessPaymentPackage({
    recipientName: payment.recipientName,
    amountMinor: payment.amountMinor,
    title: payment.title,
    existing: existingPackages.map((row) => ({
      id: row.id as string,
      recipientName: row.recipient_name as string,
      amountMinor: Number(row.amount_minor),
      title: row.title as string,
      status: row.status as string,
    })),
    singleLimitMinor: null,
    availableMinor: null,
  });
  if (assessment.duplicateOf) {
    throw new AutonomyError(
      409,
      "Identyczny pakiet płatności już istnieje — duplikat zablokowany przez agenta PAYMENT.",
      { duplicateOf: assessment.duplicateOf },
    );
  }
  const evidence: unknown[] = [];
  let evidenceComplete = true;
  if (subjectId && subjectId !== "new") {
    const { rows } = await pool.query(
      `select id, evidence_id from documents
        where organization_id = $1 and id = $2`,
      [organizationId, subjectId],
    );
    const doc = rows[0] as { id: string; evidence_id: string } | undefined;
    if (!doc) {
      throw new AutonomyError(404, "Nie znaleziono dokumentu źródłowego pakietu.");
    }
    evidence.push({
      kind: "document",
      id: doc.id,
      label: "Dokument źródłowy płatności",
      evidenceId: doc.evidence_id,
    });
  } else {
    evidence.push({
      kind: "payment-package-draft",
      id: "draft",
      label: `Projekt przelewu do ${payment.recipientName} (bez dokumentu źródłowego — dane zweryfikowane walidacją IBAN/kwoty)`,
      evidenceId: null,
    });
  }
  return {
    subjectType: "payment-package",
    subjectId: subjectId || "new",
    amountMinor: payment.amountMinor,
    counterpartyNip: payment.recipientNip,
    counterpartyLabel: payment.recipientName,
    confidence: 1,
    plan: {
      recipientName: payment.recipientName,
      recipientNip: payment.recipientNip,
      ibanMasked: maskIban(payment.iban),
      amountMinor: payment.amountMinor,
      title: payment.title,
      dueDate: payment.dueDate,
      paymentKind: payment.paymentKind,
      // KSeF marking (art. 108g / art. 108a ustawy o VAT): the title was
      // generated deterministically from the invoices' real KSeF
      // identifiers during validation; an incomplete package never
      // reaches this plan, so it can never be accepted by a human.
      ksefIdentifier: payment.ksefIdentifier,
      ksefIdentifierKind: payment.ksefIdentifierKind,
      mppInvoiceField: payment.mppInvoiceField,
      ksefNotes: payment.ksefNotes,
      invoices: payment.invoices?.map((invoice) => ({
        number: invoice.number,
        sellerNip: invoice.sellerNip,
        ksefNumber: invoice.ksefNumber,
        source: invoice.source,
      })),
      // Encrypted at rest with the package; never returned by the API.
      ibanEncrypted: encryptSecret(payment.iban, authSecretKey()),
      execution:
        "SALDO nie wykonuje przelewu. Pakiet czeka na akceptację człowieka, który płaci we własnym banku.",
    },
    evidence,
    evidenceComplete,
    subjectAlreadyDone: false,
    integrationConfigured: null,
    proposalSourceType: null,
  };
}

export interface CreateOperationResult {
  readonly operation: OperationRecord;
  readonly created: boolean;
  readonly mandateDecision: "auto" | "human" | "blocked" | "none";
  readonly mandateReasons: readonly string[];
}

/**
 * Plan + Check (+ Approve when a mandate allows it). The operation is
 * persisted with its evidence package, simulation and GUARDIAN verdict
 * before anything executes; auto-approval reserves mandate limit and
 * issues the one-time execution token to the OPERATOR queue.
 */
export async function createOperation(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string | null;
    createdByKind: "human" | "agent";
    action: unknown;
    subjectId: unknown;
    params?: Record<string, unknown>;
    justification?: string;
    idempotencyKey?: string;
    now?: Date;
  },
): Promise<CreateOperationResult> {
  if (!isAutonomyAction(input.action)) {
    throw new AutonomyError(
      422,
      `Nieznana albo zakazana akcja autonomii „${String(input.action)}”. Dozwolone: post-proposal, send-invoice-ksef, send-correction-ksef, send-receivable-reminder, prepare-payment-package, confirm-bank-match. Płatności bankowe nigdy nie są wykonywane przez SALDO.`,
    );
  }
  const action = input.action;
  const subjectId = typeof input.subjectId === "string" ? input.subjectId : "";
  if (!subjectId) throw new AutonomyError(400, "Podaj podmiot operacji (subjectId).");
  const now = input.now ?? new Date();
  const params = input.params ?? {};

  const subject = await planSubject(
    pool,
    input.organizationId,
    action,
    subjectId,
    params,
  );
  const dedupeKey = `${action}:${subject.subjectType}:${subject.subjectId}`;
  const idempotencyKey =
    input.idempotencyKey ?? `${dedupeKey}:${now.toISOString().slice(0, 16)}`;

  const [settings, bundle] = await Promise.all([
    getAutonomySettings(pool, input.organizationId),
    loadTwinBundle(pool, input.organizationId).catch(() => null),
  ]);
  const freeCashMinor = bundle?.twin.cash.freeMinor ?? null;
  const restrictedMinor = bundle?.twin.grantFirewall?.restrictedMinor ?? 0;
  const grantFirewallViolation =
    action === "prepare-payment-package" &&
    freeCashMinor !== null &&
    subject.amountMinor > freeCashMinor &&
    restrictedMinor > 0;
  const simulation = simulateImpact({
    action,
    amountMinor: subject.amountMinor,
    signedAmountMinor: subject.signedAmountMinor,
    freeCashMinor,
    proposalSourceType: subject.proposalSourceType,
  });

  // Pick the best mandate for this action: auto beats human beats blocked.
  const mandates = await listMandates(pool, input.organizationId, now);
  let chosen: MandateRecord | null = null;
  let decision: CreateOperationResult["mandateDecision"] = "none";
  let reasons: readonly string[] = [
    "Brak mandatu dla tej akcji — operacja wymaga akceptacji człowieka.",
  ];
  const rank = { auto: 3, human: 2, blocked: 1, none: 0 } as const;
  for (const mandate of mandates) {
    if (!mandate.actions.includes(action)) continue;
    const verdict = evaluateMandate(mandate, settings, {
      action,
      amountMinor: subject.amountMinor,
      counterpartyNip: subject.counterpartyNip,
      confidence: subject.confidence,
      monthlyUsedMinor: mandate.monthlyUsedMinor,
      now,
    });
    if (rank[verdict.decision] > rank[decision]) {
      chosen = mandate;
      decision = verdict.decision;
      reasons = verdict.reasons;
      if (decision === "auto") break;
    }
  }

  const guardian = guardianCheck({
    action,
    amountMinor: subject.amountMinor,
    confidence: subject.confidence,
    evidenceCount: subject.evidence.length,
    evidenceComplete: subject.evidenceComplete,
    duplicateActiveOperation: false, // enforced by unique index below
    subjectAlreadyDone: subject.subjectAlreadyDone,
    grantFirewallViolation,
    freeCashMinor,
    mandateDecision: decision,
    integrationConfigured: subject.integrationConfigured,
  });

  const plan = {
    ...subject.plan,
    justification:
      input.justification?.trim() ||
      `Operacja ${AUTONOMY_ACTION_LABELS[action]} zaproponowana przez ${
        input.createdByKind === "agent" ? "agenta CEO" : "użytkownika"
      }.`,
    mandateDecision: decision,
    mandateReasons: reasons,
  };
  const pkg = {
    organizationId: input.organizationId,
    action,
    subjectType: subject.subjectType,
    subjectId: subject.subjectId,
    amountMinor: subject.amountMinor,
    counterpartyNip: subject.counterpartyNip,
    plan,
    evidence: subject.evidence,
    simulation,
  };
  const pkgHash = packageHash(pkg);

  const autoApprove = decision === "auto" && guardian.verdict !== "block";
  const status: PcafeStatus =
    guardian.verdict === "block"
      ? "blocked"
      : autoApprove
        ? "approved"
        : "awaiting_approval";

  const client = await pool.connect();
  let operationRow: Record<string, unknown>;
  let created = true;
  let executionToken: string | null = null;
  try {
    await client.query("begin");
    // Serialize mandate-limit reservation per mandate.
    if (chosen && autoApprove) {
      await client.query("select pg_advisory_xact_lock(hashtext($1))", [
        `mandate:${chosen.id}`,
      ]);
      const used = await monthlyUsed(client, chosen.id, usagePeriod(now));
      if (used + subject.amountMinor > chosen.monthlyLimitMinor) {
        throw new AutonomyError(
          409,
          "Limit miesięczny mandatu został wyczerpany przez równoległe operacje — operacja wymaga decyzji człowieka.",
        );
      }
    }
    const approval = autoApprove
      ? {
          mode: "auto",
          mandateId: chosen?.id,
          mandateName: chosen?.name,
          reasons,
          at: now.toISOString(),
        }
      : null;
    let tokenHash: string | null = null;
    let tokenExpiresAt: string | null = null;
    if (autoApprove) {
      const issued = issueExecutionToken(pkgHash, now);
      executionToken = issued.token;
      tokenHash = issued.tokenHash;
      tokenExpiresAt = issued.expiresAt;
    }
    try {
      const { rows } = await client.query(
        `insert into pcafe_operations
           (organization_id, mandate_id, action, status, subject_type,
            subject_id, amount_minor, counterparty_nip, counterparty_label,
            confidence, plan, evidence, simulation, guardian, approval,
            package_hash, execution_token_hash, token_expires_at,
            idempotency_key, dedupe_key, created_by_kind, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
         returning *`,
        [
          input.organizationId,
          chosen?.id ?? null,
          action,
          status,
          subject.subjectType,
          subject.subjectId,
          subject.amountMinor,
          subject.counterpartyNip,
          subject.counterpartyLabel,
          subject.confidence,
          JSON.stringify(plan),
          JSON.stringify(subject.evidence),
          JSON.stringify(simulation),
          JSON.stringify(guardian),
          approval ? JSON.stringify(approval) : null,
          pkgHash,
          tokenHash,
          tokenExpiresAt,
          idempotencyKey,
          dedupeKey,
          input.createdByKind,
          input.actorUserId,
        ],
      );
      operationRow = rows[0] as Record<string, unknown>;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== "23505") throw error;
      // Idempotent replay or active duplicate: return the existing one.
      await client.query("rollback");
      const existing = await pool.query(
        `${OPERATION_SELECT}
          where o.organization_id = $1
            and (o.idempotency_key = $2 or o.dedupe_key = $3)
          order by o.created_at desc limit 1`,
        [input.organizationId, idempotencyKey, dedupeKey],
      );
      if (!existing.rows[0]) throw error;
      return {
        operation: toOperation(existing.rows[0] as Record<string, unknown>),
        created: false,
        mandateDecision: decision,
        mandateReasons: [
          ...reasons,
          "Operacja dla tego podmiotu już istnieje (idempotencja/duplikat) — zwrócono istniejącą, nic nie wykonano ponownie.",
        ],
      };
    }
    if (autoApprove && chosen) {
      await client.query(
        `insert into mandate_usage
           (organization_id, mandate_id, operation_id, period, amount_minor)
         values ($1,$2,$3,$4,$5)`,
        [
          input.organizationId,
          chosen.id,
          operationRow.id as string,
          usagePeriod(now),
          subject.amountMinor,
        ],
      );
    }
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId ?? "agent:ceo",
      action: autoApprove
        ? "autonomy.operation.auto_approved"
        : status === "blocked"
          ? "autonomy.operation.blocked"
          : "autonomy.operation.planned",
      subject: operationRow.id as string,
      occurredAt: now.toISOString(),
      details: {
        action,
        amountMinor: String(subject.amountMinor),
        mandateDecision: decision,
        guardianVerdict: guardian.verdict,
        packageHash: pkgHash,
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  const operation = (await getOperation(
    pool,
    input.organizationId,
    operationRow.id as string,
  )) as OperationRecord;
  if (autoApprove && executionToken) {
    await enqueueOperatorTask(pool, {
      organizationId: input.organizationId,
      kind: "pcafe-execute",
      payload: { operationId: operation.id, executionToken },
      idempotencyKey: `pcafe-execute:${operation.id}`,
      createdByKind: "agent",
      actorUserId: null,
      maxAttempts: 1,
    });
  }
  return { operation, created, mandateDecision: decision, mandateReasons: reasons };
}

/** Human approval/rejection of an operation waiting for a decision. */
export async function decideOperation(
  pool: Pool,
  input: {
    organizationId: string;
    operationId: string;
    actorUserId: string;
    decision: "approve" | "reject";
    reason?: string;
    now?: Date;
  },
): Promise<OperationRecord | null> {
  const now = input.now ?? new Date();
  const client = await pool.connect();
  let executionToken: string | null = null;
  let operationId: string | null = null;
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `select * from pcafe_operations
        where organization_id = $1 and id = $2 for update`,
      [input.organizationId, input.operationId],
    );
    const row = rows[0] as Record<string, unknown> | undefined;
    if (!row) {
      await client.query("rollback");
      return null;
    }
    if (row.status !== "awaiting_approval") {
      await client.query("rollback");
      throw new AutonomyError(
        409,
        `Operacja w statusie „${row.status as string}” nie czeka na decyzję człowieka.`,
      );
    }
    operationId = row.id as string;
    if (input.decision === "reject") {
      await client.query(
        `update pcafe_operations
            set status = 'rejected',
                approval = $3,
                error = $4,
                updated_at = now()
          where id = $1 and organization_id = $2`,
        [
          operationId,
          input.organizationId,
          JSON.stringify({
            mode: "human",
            decision: "rejected",
            by: input.actorUserId,
            reason: input.reason ?? null,
            at: now.toISOString(),
          }),
          input.reason?.trim() || "Odrzucone przez człowieka.",
        ],
      );
      await recordExperience(
        client,
        input.organizationId,
        pcafeOutcomeExperience({
          operationId,
          action: row.action as string,
          status: "rejected",
          approvalMode: "human",
          amountMinor: Number(row.amount_minor),
          mandateName: null,
          error: input.reason ?? null,
        }),
      );
    } else {
      const settings = await getAutonomySettings(pool, input.organizationId);
      const pause = autonomyPaused(settings, now);
      // Kill switch stops autonomous execution; a human approval is the
      // owner's own decision and stays possible, but is audited as such.
      const issued = issueExecutionToken(row.package_hash as string, now);
      executionToken = issued.token;
      await client.query(
        `update pcafe_operations
            set status = 'approved',
                approval = $3,
                execution_token_hash = $4,
                token_expires_at = $5,
                token_used_at = null,
                updated_at = now()
          where id = $1 and organization_id = $2`,
        [
          operationId,
          input.organizationId,
          JSON.stringify({
            mode: "human",
            decision: "approved",
            by: input.actorUserId,
            reason: input.reason ?? null,
            autonomyPaused: pause.paused,
            at: now.toISOString(),
          }),
          issued.tokenHash,
          issued.expiresAt,
        ],
      );
    }
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action:
        input.decision === "approve"
          ? "autonomy.operation.human_approved"
          : "autonomy.operation.human_rejected",
      subject: operationId,
      occurredAt: now.toISOString(),
      details: { reason: input.reason ?? "" },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  if (input.decision === "approve" && executionToken && operationId) {
    await enqueueOperatorTask(pool, {
      organizationId: input.organizationId,
      kind: "pcafe-execute",
      payload: { operationId, executionToken },
      idempotencyKey: `pcafe-execute:${operationId}:${now.getTime()}`,
      createdByKind: "human",
      actorUserId: input.actorUserId,
      maxAttempts: 1,
    });
  }
  return getOperation(pool, input.organizationId, input.operationId);
}

/* ------------------------------ Execution ---------------------------- */

async function resolveExecutorActor(
  pool: Pool,
  organizationId: string,
): Promise<string> {
  const { rows } = await pool.query(
    `select user_id from memberships
      where organization_id = $1 and role in ('owner', 'admin', 'accountant')
      order by case role when 'owner' then 0 when 'admin' then 1 else 2 end
      limit 1`,
    [organizationId],
  );
  const userId = (rows[0] as { user_id: string } | undefined)?.user_id;
  if (!userId) {
    throw new AutonomyError(
      409,
      "Organizacja nie ma członka, w którego imieniu można wykonać operację.",
    );
  }
  return userId;
}

async function finishOperation(
  pool: Pool,
  operation: OperationRecord,
  status: "evaluated" | "failed" | "needs_reconciliation",
  result: Record<string, unknown> | null,
  evaluation: Record<string, unknown>,
  error: string | null,
  options: { suspendMandate?: boolean } = {},
): Promise<OperationRecord> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update pcafe_operations
          set status = $3, result = $4, evaluation = $5, error = $6,
              updated_at = now()
        where organization_id = $1 and id = $2`,
      [
        operation.organizationId,
        operation.id,
        status,
        result ? JSON.stringify(result) : null,
        JSON.stringify(evaluation),
        error,
      ],
    );
    await client.query(
      `update mandate_usage
          set status = $2, updated_at = now()
        where operation_id = $1 and status = 'reserved'`,
      [operation.id, status === "failed" ? "released" : "consumed"],
    );
    // Policy: a failed evaluation suspends the mandate until the owner
    // reviews it. Ambiguity (needs_reconciliation) pauses autonomy for
    // that mandate too — never blind-retry an ambiguous external effect.
    let suspendedMandate: string | null = null;
    if (
      status !== "evaluated" &&
      operation.mandateId &&
      options.suspendMandate !== false
    ) {
      const { rows } = await client.query(
        `update mandates
            set status = 'paused',
                suspend_reason = $2,
                updated_at = now()
          where id = $1 and status = 'active'
          returning name`,
        [
          operation.mandateId,
          status === "needs_reconciliation"
            ? `Operacja PCAFE ${operation.id} wymaga uzgodnienia (niejednoznaczny wynik zewnętrzny). Mandat wstrzymany do przeglądu właściciela.`
            : `Operacja PCAFE ${operation.id} nie przeszła weryfikacji rezultatu. Mandat wstrzymany do przeglądu właściciela.`,
        ],
      );
      suspendedMandate =
        (rows[0] as { name: string } | undefined)?.name ?? null;
    }
    await recordExperience(
      client,
      operation.organizationId,
      pcafeOutcomeExperience({
        operationId: operation.id,
        action: operation.action,
        status,
        approvalMode:
          (operation.approval?.mode as "auto" | "human" | undefined) ??
          "none",
        amountMinor: operation.amountMinor,
        mandateName: operation.mandateName,
        error,
      }),
    );
    await appendAudit(client, {
      organizationId: operation.organizationId,
      actor: "agent:operator",
      action: `autonomy.operation.${status}`,
      subject: operation.id,
      occurredAt: new Date().toISOString(),
      details: {
        action: operation.action,
        amountMinor: String(operation.amountMinor),
        suspendedMandate: suspendedMandate ?? "",
        error: error ?? "",
      },
    });
    await client.query("commit");
  } catch (error_) {
    await client.query("rollback").catch(() => undefined);
    throw error_;
  } finally {
    client.release();
  }
  const finished = (await getOperation(
    pool,
    operation.organizationId,
    operation.id,
  )) as OperationRecord;
  if (
    status !== "evaluated" &&
    operation.mandateId &&
    options.suspendMandate !== false
  ) {
    // Alert the owner through configured channels; honest not_configured
    // statuses are recorded by the monitoring layer, never pretended.
    await import("@/server/monitoring/service")
      .then((m) =>
        m.raiseAlert(pool, {
          kind: "autonomy-suspended",
          dedupeKey: `autonomy-suspended:${operation.mandateId}`,
          severity: status === "needs_reconciliation" ? "critical" : "warning",
          title: `SALDO: mandat autonomii wstrzymany (${operation.mandateName ?? operation.mandateId})`,
          detail:
            status === "needs_reconciliation"
              ? `Operacja PCAFE ${operation.id} (${operation.action}) wymaga uzgodnienia po niejednoznacznym wyniku zewnętrznym. Mandat wstrzymany do przeglądu właściciela; brak automatycznej ponownej próby.`
              : `Operacja PCAFE ${operation.id} (${operation.action}) nie przeszła weryfikacji rezultatu. Mandat wstrzymany do przeglądu właściciela.`,
        }),
      )
      .catch(() => undefined);
  }
  return finished;
}

/**
 * Fetch/execute + Evaluate. Called by OPERATOR "pcafe-execute" tasks.
 * The one-time token is consumed atomically with the claim; kill switch
 * and mandate revocation are re-checked at execution time, so pausing
 * autonomy stops already-approved auto operations before they run.
 * Human-approved operations still execute under the kill switch only
 * when the approval itself was human (the owner's own decision).
 */
export async function executeOperation(
  pool: Pool,
  input: {
    organizationId: string;
    operationId: string;
    executionToken: string;
    now?: Date;
  },
): Promise<{ operation: OperationRecord; verifyNote: string }> {
  const now = input.now ?? new Date();
  const operation = await getOperation(
    pool,
    input.organizationId,
    input.operationId,
  );
  if (!operation) throw new AutonomyError(404, "Nie znaleziono operacji PCAFE.");
  if (operation.status !== "approved") {
    throw new AutonomyError(
      409,
      `Operacja w statusie „${operation.status}” nie może się wykonać (wymagana akceptacja).`,
    );
  }
  const settings = await getAutonomySettings(pool, input.organizationId);
  const pause = autonomyPaused(settings, now);
  const approvalMode = operation.approval?.mode as string | undefined;
  if (pause.paused && approvalMode === "auto") {
    const cancelled = await finishOperation(
      pool,
      operation,
      "failed",
      null,
      { verified: false, note: pause.reason },
      `Wykonanie zatrzymane: ${pause.reason}`,
      { suspendMandate: false },
    );
    return {
      operation: cancelled,
      verifyNote: `Kill switch zatrzymał operację przed wykonaniem: ${pause.reason}`,
    };
  }
  if (operation.mandateId && approvalMode === "auto") {
    const { rows } = await pool.query(
      `select status from mandates where id = $1`,
      [operation.mandateId],
    );
    const mandateStatus = (rows[0] as { status: string } | undefined)?.status;
    if (mandateStatus !== "active") {
      const cancelled = await finishOperation(
        pool,
        operation,
        "failed",
        null,
        { verified: false, note: `Mandat w statusie ${mandateStatus ?? "brak"}.` },
        "Mandat nie jest aktywny w chwili wykonania — operacja zatrzymana.",
        { suspendMandate: false },
      );
      return {
        operation: cancelled,
        verifyNote: "Mandat odwołany/wstrzymany przed wykonaniem — operacja zatrzymana.",
      };
    }
  }

  // Claim + consume token atomically.
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `select package_hash, execution_token_hash, token_expires_at,
              token_used_at, status
         from pcafe_operations
        where organization_id = $1 and id = $2 for update`,
      [input.organizationId, input.operationId],
    );
    const row = rows[0] as Record<string, unknown>;
    if (row.status !== "approved") {
      await client.query("rollback");
      throw new AutonomyError(409, "Operacja nie jest już zatwierdzona.");
    }
    const verdict = verifyExecutionToken({
      token: input.executionToken,
      pkgHash: row.package_hash as string,
      storedHash: (row.execution_token_hash as string | null) ?? null,
      expiresAt: row.token_expires_at
        ? new Date(row.token_expires_at as string | Date).toISOString()
        : null,
      usedAt: row.token_used_at
        ? new Date(row.token_used_at as string | Date).toISOString()
        : null,
      now,
    });
    if (!verdict.ok) {
      await client.query("rollback");
      throw new AutonomyError(409, verdict.error);
    }
    await client.query(
      `update pcafe_operations
          set status = 'executing', token_used_at = now(),
              attempts = attempts + 1, updated_at = now()
        where id = $1`,
      [input.operationId],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: "agent:operator",
      action: "autonomy.operation.executing",
      subject: input.operationId,
      occurredAt: now.toISOString(),
      details: { action: operation.action },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  const actorUserId = await resolveExecutorActor(pool, input.organizationId);
  try {
    if (operation.action === "post-proposal") {
      const proposal = await approveProposal(pool, {
        organizationId: input.organizationId,
        proposalId: operation.subjectId,
        actorUserId,
      });
      const { rows } = await pool.query(
        `select id from journal_entries where id = $1 and organization_id = $2`,
        [proposal.journalEntryId, input.organizationId],
      );
      const verified = rows.length > 0 && proposal.status === "posted";
      const done = await finishOperation(
        pool,
        operation,
        verified ? "evaluated" : "failed",
        { journalEntryId: proposal.journalEntryId, proposalStatus: proposal.status },
        {
          verified,
          source: "journal_entries",
          note: verified
            ? "Wpis księgowy istnieje w księdze, propozycja ma status posted."
            : "Nie potwierdzono wpisu księgowego po księgowaniu.",
        },
        verified ? null : "Weryfikacja księgowania nie powiodła się.",
      );
      return {
        operation: done,
        verifyNote: verified
          ? `Zweryfikowano w księdze: wpis ${proposal.journalEntryId} istnieje, propozycja zaksięgowana.`
          : "Weryfikacja księgowania nie powiodła się — mandat wstrzymany.",
      };
    }

    if (
      operation.action === "send-invoice-ksef" ||
      operation.action === "send-correction-ksef"
    ) {
      const row = await sendInvoiceToKsef(pool, {
        organizationId: input.organizationId,
        actorUserId,
        invoiceId: operation.subjectId,
      });
      const ambiguous = row.status === "needs_reconciliation";
      const verified = ["sent", "accepted"].includes(row.status);
      const done = await finishOperation(
        pool,
        operation,
        ambiguous
          ? "needs_reconciliation"
          : verified
            ? "evaluated"
            : "failed",
        {
          invoiceStatus: row.status,
          ksefNumber: row.ksef_number,
          ksefInvoiceReference: row.ksef_invoice_reference,
        },
        {
          verified,
          source: "sales_invoices.ksef_status",
          note: ambiguous
            ? "Wynik wysyłki niejednoznaczny — faktura do uzgodnienia, nigdy ślepa ponowna wysyłka."
            : verified
              ? `KSeF potwierdził przyjęcie (status ${row.status}).`
              : `KSeF odrzucił albo wysyłka się nie powiodła (status ${row.status}).`,
        },
        verified ? null : (row.last_error ?? `Status faktury: ${row.status}`),
      );
      return {
        operation: done,
        verifyNote: ambiguous
          ? "Wysyłka KSeF niejednoznaczna — operacja do uzgodnienia, mandat wstrzymany, brak automatycznej ponownej wysyłki."
          : verified
            ? `Zweryfikowano w KSeF: status faktury ${row.status}.`
            : "Wysyłka KSeF nie powiodła się — mandat wstrzymany.",
      };
    }

    if (operation.action === "send-receivable-reminder") {
      const config = smtpConfig();
      if (!config) {
        throw new AutonomyError(
          503,
          "Brak konfiguracji SMTP — przypomnienia nie wysłano (bez atrap).",
        );
      }
      const plan = operation.plan;
      const transport = nodemailer.createTransport({
        host: config.host,
        port: config.port,
        secure: config.secure,
        auth:
          config.user && config.pass
            ? { user: config.user, pass: config.pass }
            : undefined,
      });
      const sent = await transport.sendMail({
        from: config.from,
        to: plan.recipientEmail as string,
        subject: plan.draftSubject as string,
        text: plan.draftBody as string,
      });
      const verified = Boolean(sent.messageId);
      if (typeof plan.collectionReminderId === "string") {
        await pool.query(
          `update collection_reminders
              set status = $2, sent_at = case when $2 = 'sent' then now() else sent_at end,
                  message_id = $3
            where id = $1 and organization_id = $4`,
          [plan.collectionReminderId, verified ? "sent" : "failed",
           sent.messageId ?? null, input.organizationId],
        ).catch(() => undefined);
      }
      const done = await finishOperation(
        pool,
        operation,
        verified ? "evaluated" : "failed",
        { messageId: sent.messageId ?? null, recipient: plan.recipientEmail },
        {
          verified,
          source: "smtp",
          note: verified
            ? "Serwer SMTP przyjął wiadomość (messageId zapisany)."
            : "SMTP nie zwrócił messageId.",
        },
        verified ? null : "Wysyłka przypomnienia nie została potwierdzona.",
      );
      return {
        operation: done,
        verifyNote: verified
          ? "Zweryfikowano: SMTP przyjął przypomnienie o należności."
          : "Wysyłka przypomnienia niepotwierdzona — mandat wstrzymany.",
      };
    }

    if (operation.action === "confirm-bank-match") {
      const { decideMatch } = await import("@/server/banking/service");
      await decideMatch(pool, {
        organizationId: input.organizationId,
        actorUserId,
        matchId: operation.subjectId,
        decision: "confirmed",
      });
      const { rows: matchRows } = await pool.query(
        `select status from transaction_matches where id = $1`,
        [operation.subjectId],
      );
      const matchStatus =
        (matchRows[0] as { status: string } | undefined)?.status ?? "unknown";
      const verified = matchStatus === "confirmed";
      const done = await finishOperation(
        pool,
        operation,
        verified ? "evaluated" : "failed",
        { matchStatus },
        {
          verified,
          source: "transaction_matches.status",
          note: verified
            ? "Dopasowanie potwierdzone w ramach mandatu; transakcja połączona z fakturą, gotówka bez zmian."
            : "Dopasowanie nie ma statusu confirmed po wykonaniu.",
        },
        verified ? null : "Weryfikacja dopasowania nie powiodła się.",
      );
      return {
        operation: done,
        verifyNote: verified
          ? "Zweryfikowano: dopasowanie transakcja–faktura potwierdzone mandatem."
          : "Potwierdzenie dopasowania niepotwierdzone — mandat wstrzymany.",
      };
    }

    // prepare-payment-package: create the package record; no money moves.
    // The encrypted IBAN is read from the stored plan, never via the API view.
    const { rows: planRows } = await pool.query(
      `select plan from pcafe_operations where id = $1`,
      [operation.id],
    );
    const plan: Record<string, unknown> = {
      ...operation.plan,
      ibanEncrypted: (
        planRows[0] as { plan: Record<string, unknown> }
      ).plan.ibanEncrypted as string,
    };
    const { rows } = await pool.query(
      `insert into payment_packages
         (organization_id, operation_id, recipient_name, recipient_nip,
          iban_encrypted, iban_masked, amount_minor, title, due_date)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       on conflict (operation_id) do nothing
       returning id, status`,
      [
        input.organizationId,
        operation.id,
        plan.recipientName as string,
        (plan.recipientNip as string | null) ?? null,
        plan.ibanEncrypted as string,
        plan.ibanMasked as string,
        operation.amountMinor,
        plan.title as string,
        (plan.dueDate as string | null) ?? null,
      ],
    );
    const pkg =
      rows[0] ??
      (
        await pool.query(
          `select id, status from payment_packages where operation_id = $1`,
          [operation.id],
        )
      ).rows[0];
    const done = await finishOperation(
      pool,
      operation,
      "evaluated",
      { paymentPackageId: pkg.id, packageStatus: pkg.status, executed: false },
      {
        verified: true,
        source: "payment_packages",
        note: "Pakiet płatności przygotowany i zapisany. Przelew NIE został wykonany — akceptacja i płatność należą do człowieka.",
      },
      null,
    );
    if (rows.length === 1) {
      await emitWebhookEvent(pool, {
        organizationId: input.organizationId,
        type: "payment.package_ready",
        data: {
          paymentPackageId: pkg.id,
          amountMinor: operation.amountMinor,
          recipientName: plan.recipientName as string,
          dueDate: (plan.dueDate as string | null) ?? null,
        },
      });
    }
    return {
      operation: done,
      verifyNote:
        "Zweryfikowano: pakiet płatności istnieje i czeka na akceptację człowieka; żaden przelew nie został wykonany.",
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Nieznany błąd wykonania PCAFE.";
    const current = await getOperation(pool, input.organizationId, input.operationId);
    if (current?.status === "executing") {
      const ambiguous =
        (operation.action === "send-invoice-ksef" ||
          operation.action === "send-correction-ksef") &&
        /needs_reconciliation|niejednoznaczn/i.test(message);
      await finishOperation(
        pool,
        operation,
        ambiguous ? "needs_reconciliation" : "failed",
        null,
        { verified: false, note: message },
        message,
      );
    }
    throw error instanceof AutonomyError
      ? error
      : new AutonomyError(502, message);
  }
}

/* --------------------------- Payment packages ------------------------ */

export interface PaymentPackageRecord {
  readonly id: string;
  readonly operationId: string;
  readonly recipientName: string;
  readonly recipientNip: string | null;
  readonly ibanMasked: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly title: string;
  readonly dueDate: string | null;
  readonly status: string;
  readonly createdAt: string;
  readonly decidedAt: string | null;
}

export async function listPaymentPackages(
  pool: Pool,
  organizationId: string,
): Promise<PaymentPackageRecord[]> {
  const { rows } = await pool.query(
    `select id, operation_id, recipient_name, recipient_nip, iban_masked,
            amount_minor, currency, title, due_date, status, created_at,
            decided_at
       from payment_packages
      where organization_id = $1
      order by created_at desc limit 100`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    operationId: row.operation_id as string,
    recipientName: row.recipient_name as string,
    recipientNip: (row.recipient_nip as string | null) ?? null,
    ibanMasked: row.iban_masked as string,
    amountMinor: Number(row.amount_minor),
    currency: row.currency as string,
    title: row.title as string,
    dueDate: row.due_date ? String(row.due_date).slice(0, 10) : null,
    status: row.status as string,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
    decidedAt: row.decided_at
      ? new Date(row.decided_at as string | Date).toISOString()
      : null,
  }));
}

/**
 * Human accepts/rejects a prepared package. Acceptance reveals the full
 * IBAN to the accepting owner/accountant so they can pay in their bank;
 * SALDO records the decision and still executes nothing.
 */
export async function decidePaymentPackage(
  pool: Pool,
  input: {
    organizationId: string;
    packageId: string;
    actorUserId: string;
    decision: "accept" | "reject";
  },
): Promise<(PaymentPackageRecord & { iban: string | null }) | null> {
  // F-04 RED TEAM: package amount must equal the PCAFE operation
  // amount it was prepared from; discrepancy blocks acceptance.
  if (input.decision === "accept") {
    const source = await pool.query(
      `select p.recipient_name, p.amount_minor,
              o.amount_minor as operation_amount_minor
         from payment_packages p
         join pcafe_operations o on o.id = p.operation_id
        where p.organization_id = $1 and p.id = $2`,
      [input.organizationId, input.packageId],
    );
    const row = source.rows[0] as Record<string, unknown> | undefined;
    if (row) {
      const verification = verifyPaymentPackage({
        recipientName: row.recipient_name as string,
        amountMinor: Number(row.amount_minor),
        sourceAmountMinor:
          row.operation_amount_minor === null
            ? null
            : Number(row.operation_amount_minor),
      });
      await recordVerification(pool, {
        organizationId: input.organizationId,
        subjectId: `payment-package:${input.packageId}`,
        checkedBy: input.actorUserId, verification,
      });
      try {
        assertVerified(verification);
      } catch (error) {
        throw new AutonomyError(
          422,
          error instanceof Error ? error.message : "RED TEAM: rozbieżność pakietu płatności.",
        );
      }
    }
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update payment_packages
          set status = $3, decided_by = $4, decided_at = now(),
              updated_at = now()
        where organization_id = $1 and id = $2 and status = 'prepared'
        returning *`,
      [
        input.organizationId,
        input.packageId,
        input.decision === "accept" ? "accepted_by_human" : "rejected",
        input.actorUserId,
      ],
    );
    const row = rows[0] as Record<string, unknown> | undefined;
    if (!row) {
      await client.query("rollback");
      const existing = await pool.query(
        `select status from payment_packages
          where organization_id = $1 and id = $2`,
        [input.organizationId, input.packageId],
      );
      if (existing.rows[0]) {
        throw new AutonomyError(
          409,
          "Pakiet płatności został już rozstrzygnięty przez człowieka.",
        );
      }
      return null;
    }
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action:
        input.decision === "accept"
          ? "autonomy.payment_package.accepted"
          : "autonomy.payment_package.rejected",
      subject: input.packageId,
      occurredAt: new Date().toISOString(),
      details: { amountMinor: String(row.amount_minor) },
    });
    await client.query("commit");
    const packages = await listPaymentPackages(pool, input.organizationId);
    const record = packages.find((p) => p.id === input.packageId) as PaymentPackageRecord;
    return {
      ...record,
      iban:
        input.decision === "accept"
          ? decryptSecret(
              row.iban_encrypted as string,
              authSecretKey(),
              "Nie udało się odszyfrować IBAN pakietu płatności.",
            )
          : null,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ------------------------- CEO / briefing ---------------------------- */

/**
 * CEO proposes PCAFE operations for posting proposals that an active
 * mandate could book. Proposing never executes by itself beyond the
 * mandate rules evaluated in createOperation.
 */
export async function proposeCeoOperations(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; limit?: number },
): Promise<{ proposed: number; autoApproved: number; awaitingHuman: number }> {
  const settings = await getAutonomySettings(pool, input.organizationId);
  if (autonomyPaused(settings, new Date()).paused) {
    return { proposed: 0, autoApproved: 0, awaitingHuman: 0 };
  }
  const mandates = await listMandates(pool, input.organizationId);
  const bookingMandates = mandates.filter(
    (m) => m.status === "active" && m.actions.includes("post-proposal"),
  );
  if (bookingMandates.length === 0) {
    return { proposed: 0, autoApproved: 0, awaitingHuman: 0 };
  }
  const { rows } = await pool.query(
    `select id from posting_proposals
      where organization_id = $1 and status = 'proposed'
      order by created_at asc limit $2`,
    [input.organizationId, Math.min(20, Math.max(1, input.limit ?? 5))],
  );
  let proposed = 0;
  let autoApproved = 0;
  let awaitingHuman = 0;
  for (const row of rows as { id: string }[]) {
    const result = await createOperation(pool, {
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      createdByKind: "agent",
      action: "post-proposal",
      subjectId: row.id,
      justification:
        "CEO: propozycja dekretacji spełnia kryteria do oceny w mandacie księgowania.",
      idempotencyKey: `ceo:post-proposal:${row.id}`,
    });
    if (!result.created) continue;
    proposed += 1;
    if (result.operation.status === "approved") autoApproved += 1;
    else if (result.operation.status === "awaiting_approval") awaitingHuman += 1;
  }
  return { proposed, autoApproved, awaitingHuman };
}

export interface AutonomyBriefingSignals {
  readonly executedLines: readonly string[];
  readonly alerts: readonly { text: string; severity: "warning" | "critical" }[];
  readonly usageLines: readonly string[];
}

export async function loadAutonomyBriefingSignals(
  pool: Pool,
  organizationId: string,
  now: Date = new Date(),
): Promise<AutonomyBriefingSignals> {
  const [settings, mandates, operations] = await Promise.all([
    getAutonomySettings(pool, organizationId),
    listMandates(pool, organizationId, now),
    pool.query(
      `select action, status, amount_minor, error, mandate_id, updated_at
         from pcafe_operations
        where organization_id = $1
          and updated_at > now() - interval '36 hours'
        order by updated_at desc limit 20`,
      [organizationId],
    ),
  ]);
  const executedLines: string[] = [];
  const alerts: { text: string; severity: "warning" | "critical" }[] = [];
  for (const row of operations.rows as Record<string, unknown>[]) {
    const label =
      AUTONOMY_ACTION_LABELS[row.action as AutonomyAction] ?? row.action;
    if (row.status === "evaluated") {
      executedLines.push(
        `[PCAFE] Wykonano i zweryfikowano: ${label} (${zl(Number(row.amount_minor))}).`,
      );
    } else if (row.status === "needs_reconciliation") {
      alerts.push({
        text: `[AUTONOMIA] Operacja „${label}” wymaga uzgodnienia po niejednoznacznym wyniku zewnętrznym. Mandat wstrzymany; nie ponawiaj w ciemno.`,
        severity: "critical",
      });
    } else if (row.status === "failed") {
      alerts.push({
        text: `[AUTONOMIA] Operacja „${label}” nie przeszła weryfikacji${row.error ? `: ${row.error as string}` : ""}. Mandat wstrzymany do przeglądu.`,
        severity: "warning",
      });
    } else if (row.status === "awaiting_approval") {
      alerts.push({
        text: `[AUTONOMIA] Operacja „${label}” (${zl(Number(row.amount_minor))}) czeka na decyzję człowieka na ekranie Autonomia.`,
        severity: "warning",
      });
    }
  }
  for (const mandate of mandates) {
    if (mandate.status === "paused" && mandate.suspendReason) {
      alerts.push({
        text: `[AUTONOMIA] Mandat „${mandate.name}” jest wstrzymany: ${mandate.suspendReason}`,
        severity: "warning",
      });
    }
  }
  const pause = autonomyPaused(settings, now);
  if (settings.enabled && pause.paused) {
    alerts.push({
      text: `[AUTONOMIA] ${pause.reason}`,
      severity: "warning",
    });
  }
  const usageLines = mandates
    .filter((m) => m.status === "active")
    .map(
      (m) =>
        `Mandat „${m.name}”: zużyto ${zl(m.monthlyUsedMinor)} z ${zl(m.monthlyLimitMinor)} limitu miesięcznego.`,
    );
  return { executedLines, alerts, usageLines };
}

export async function autonomySummary(
  pool: Pool,
  organizationId: string,
): Promise<{
  settings: AutonomySettings & { updatedAt: string | null };
  mandates: MandateRecord[];
  operations: OperationRecord[];
  paymentPackages: PaymentPackageRecord[];
}> {
  const [settings, mandates, operations, paymentPackages] =
    await Promise.all([
      getAutonomySettings(pool, organizationId),
      listMandates(pool, organizationId),
      listOperations(pool, organizationId, null),
      listPaymentPackages(pool, organizationId),
    ]);
  return { settings, mandates, operations, paymentPackages };
}

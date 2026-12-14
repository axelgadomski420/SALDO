import type { Pool, PoolClient } from "pg";
import {
  CONTRACT_DISCLAIMER,
  CONTRACT_TEMPLATES,
  CONTRACT_TYPE_LABELS_PL,
  analyzeContractRisks,
  canTransition,
  contractObligations,
  noticeDeadline,
  renderContractTemplate,
  signProviderStatus,
  type ContractStatus,
  type ContractType,
} from "@/domain/contracts";
import { autosignlyConfigFromEnv } from "@/domain/sign-sms";
import { appendAudit } from "@/server/audit";

/**
 * CONTRACT INTELLIGENCE service: registry with lifecycle, versioned
 * snapshots, deterministic risk analysis (quote + paragraph), contract
 * obligations feeding alerts and the twin forecast. Templates are
 * drafts for lawyer verification. Signing is manual-with-evidence
 * until the AutoSignly adapter (Etap D); no provider confirmation is
 * ever invented. See docs/CONTRACTS.md.
 */

export class ContractsError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function dateOrNull(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "string" && value) return value.slice(0, 10);
  return null;
}

interface ContractRow {
  [key: string]: unknown;
}

function mapContract(row: ContractRow) {
  return {
    id: row.id as string,
    type: row.contract_type as ContractType,
    typeLabel: CONTRACT_TYPE_LABELS_PL[row.contract_type as ContractType],
    title: row.title as string,
    status: row.status as ContractStatus,
    counterpartyId: (row.counterparty_id as string | null) ?? null,
    caseId: (row.case_id as string | null) ?? null,
    parentContractId: (row.parent_contract_id as string | null) ?? null,
    partyAName: row.party_a_name as string,
    partyBName: row.party_b_name as string,
    valueMinor: row.value_minor === null ? null : Number(row.value_minor),
    currency: row.currency as string,
    startDate: dateOrNull(row.start_date),
    endDate: dateOrNull(row.end_date),
    noticePeriodDays:
      row.notice_period_days === null ? null : Number(row.notice_period_days),
    noticeDeadline: dateOrNull(row.notice_deadline),
    recurringAmountMinor:
      row.recurring_amount_minor === null
        ? null
        : Number(row.recurring_amount_minor),
    recurringPeriod: (row.recurring_period as string | null) ?? null,
    paymentDay: row.payment_day === null ? null : Number(row.payment_day),
    templateId: (row.template_id as string | null) ?? null,
    templateVersion:
      row.template_version === null ? null : Number(row.template_version),
    body: row.body as string,
    documentId: (row.document_id as string | null) ?? null,
    evidenceId: (row.evidence_id as string | null) ?? null,
    signedAt: row.signed_at ? new Date(row.signed_at as string).toISOString() : null,
    signatureMethod: (row.signature_method as string | null) ?? null,
    version: Number(row.version),
    createdAt: new Date(row.created_at as string).toISOString(),
    updatedAt: new Date(row.updated_at as string).toISOString(),
  };
}

export type ContractRecord = ReturnType<typeof mapContract>;

async function getContractRow(
  client: Pool | PoolClient,
  organizationId: string,
  contractId: string,
): Promise<ContractRow> {
  const result = await client.query(
    `select * from contracts where id = $1 and organization_id = $2`,
    [contractId, organizationId],
  );
  if (result.rowCount === 0) {
    throw new ContractsError(404, "Nie znaleziono umowy w tej organizacji.");
  }
  return result.rows[0] as ContractRow;
}

async function syncObligations(
  client: PoolClient,
  organizationId: string,
  contract: ContractRecord,
): Promise<void> {
  const drafts = contractObligations(
    {
      id: contract.id,
      title: contract.title,
      status: contract.status,
      endDate: contract.endDate,
      noticePeriodDays: contract.noticePeriodDays,
      recurringAmountMinor: contract.recurringAmountMinor,
      recurringPeriod: contract.recurringPeriod as
        | "monthly"
        | "quarterly"
        | "yearly"
        | null,
      paymentDay: contract.paymentDay,
      currency: contract.currency,
    },
    today(),
  );
  for (const draft of drafts) {
    await client.query(
      `insert into contract_obligations
         (organization_id, contract_id, kind, title, amount_minor, currency,
          due_date, recurrence, dedupe_key)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       on conflict (organization_id, dedupe_key) do nothing`,
      [
        organizationId,
        contract.id,
        draft.kind,
        draft.title,
        draft.amountMinor,
        draft.currency,
        draft.dueDate,
        draft.recurrence,
        draft.dedupeKey,
      ],
    );
  }
}

async function storeRisks(
  client: PoolClient,
  organizationId: string,
  contract: ContractRecord,
): Promise<ReturnType<typeof analyzeContractRisks>> {
  const risks = analyzeContractRisks(contract.body);
  await client.query(
    `delete from contract_risks where contract_id = $1 and contract_version = $2`,
    [contract.id, contract.version],
  );
  for (const risk of risks) {
    await client.query(
      `insert into contract_risks
         (organization_id, contract_id, contract_version, code, level, title,
          quote, paragraph, recommendation, legal_basis)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        organizationId,
        contract.id,
        contract.version,
        risk.code,
        risk.level,
        risk.title,
        risk.quote,
        risk.paragraph,
        risk.recommendation,
        risk.legalBasis,
      ],
    );
  }
  return risks;
}

async function snapshotVersion(
  client: PoolClient,
  organizationId: string,
  actorUserId: string,
  contract: ContractRecord,
  changeNote: string | null,
): Promise<void> {
  const { body, ...rest } = contract;
  await client.query(
    `insert into contract_versions
       (organization_id, contract_id, version, snapshot, body, change_note, created_by)
     values ($1,$2,$3,$4,$5,$6,$7)
     on conflict (contract_id, version) do nothing`,
    [
      organizationId,
      contract.id,
      contract.version,
      JSON.stringify(rest),
      body,
      changeNote,
      actorUserId,
    ],
  );
}

export async function listContracts(pool: Pool, organizationId: string) {
  const contracts = await pool.query(
    `select * from contracts where organization_id = $1
      order by updated_at desc limit 200`,
    [organizationId],
  );
  const risks = await pool.query(
    `select r.* from contract_risks r
       join contracts c on c.id = r.contract_id
      where r.organization_id = $1 and r.contract_version = c.version
      order by case r.level when 'high' then 0 when 'medium' then 1
               when 'low' then 2 else 3 end, r.created_at`,
    [organizationId],
  );
  const obligations = await pool.query(
    `select * from contract_obligations
      where organization_id = $1 and status = 'open'
      order by due_date limit 200`,
    [organizationId],
  );
  const versions = await pool.query(
    `select contract_id, version, change_note, created_at
       from contract_versions where organization_id = $1
      order by contract_id, version`,
    [organizationId],
  );
  const asOf = today();
  const mapped = contracts.rows.map((row) => mapContract(row as ContractRow));
  return {
    disclaimer: CONTRACT_DISCLAIMER,
    signProvider: signProviderStatus(
      autosignlyConfigFromEnv(process.env).status === "configured",
    ),
    templates: CONTRACT_TEMPLATES.map((tpl) => ({
      id: tpl.id,
      type: tpl.type,
      typeLabel: CONTRACT_TYPE_LABELS_PL[tpl.type],
      version: tpl.version,
      legalBasis: tpl.legalBasis,
      fields: tpl.fields,
    })),
    contracts: mapped,
    risks: risks.rows.map((row) => ({
      id: row.id as string,
      contractId: row.contract_id as string,
      contractVersion: Number(row.contract_version),
      code: row.code as string,
      level: row.level as string,
      title: row.title as string,
      quote: row.quote as string,
      paragraph: (row.paragraph as string | null) ?? null,
      recommendation: row.recommendation as string,
      legalBasis: row.legal_basis as string,
    })),
    obligations: obligations.rows.map((row) => ({
      id: row.id as string,
      contractId: row.contract_id as string,
      kind: row.kind as string,
      title: row.title as string,
      amountMinor: row.amount_minor === null ? null : Number(row.amount_minor),
      currency: row.currency as string,
      dueDate: dateOrNull(row.due_date),
      recurrence: (row.recurrence as string | null) ?? null,
      status: row.status as string,
    })),
    versions: versions.rows.map((row) => ({
      contractId: row.contract_id as string,
      version: Number(row.version),
      changeNote: (row.change_note as string | null) ?? null,
      createdAt: new Date(row.created_at as string).toISOString(),
    })),
    briefing: {
      total: mapped.length,
      active: mapped.filter((c) => c.status === "active" || c.status === "signed").length,
      expiringSoon: mapped.filter(
        (c) =>
          c.endDate !== null &&
          c.endDate >= asOf &&
          c.endDate <= new Date(Date.now() + 90 * 86400_000).toISOString().slice(0, 10) &&
          c.status !== "terminated" &&
          c.status !== "archived",
      ).length,
      highRisks: risks.rows.filter((row) => row.level === "high").length,
      openObligations: obligations.rowCount ?? 0,
    },
  };
}

export interface CreateContractInput {
  organizationId: string;
  actorUserId: string;
  type: ContractType;
  title: string;
  partyAName: string;
  partyBName: string;
  counterpartyId?: string | null;
  caseId?: string | null;
  parentContractId?: string | null;
  valueMinor?: number | null;
  currency?: string;
  startDate?: string | null;
  endDate?: string | null;
  noticePeriodDays?: number | null;
  recurringAmountMinor?: number | null;
  recurringPeriod?: string | null;
  paymentDay?: number | null;
  /** Template data when generating; body when importing/manual. */
  templateData?: Record<string, string> | null;
  body?: string | null;
  documentId?: string | null;
}

export async function createContract(pool: Pool, input: CreateContractInput) {
  if (!input.title.trim() || !input.partyAName.trim() || !input.partyBName.trim()) {
    throw new ContractsError(422, "Podaj tytuł umowy i obie strony.");
  }
  let body = (input.body ?? "").trim();
  let templateId: string | null = null;
  let templateVersion: number | null = null;
  if (input.templateData) {
    const rendered = renderContractTemplate({
      type: input.type,
      data: input.templateData,
    });
    if (!rendered.ok) {
      throw new ContractsError(
        422,
        `Niekompletne dane szablonu: ${rendered.errors.join(" ")}`,
      );
    }
    body = rendered.body;
    templateId = rendered.templateId;
    templateVersion = rendered.templateVersion;
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    let evidenceId: string | null = null;
    if (input.documentId) {
      const doc = await client.query(
        `select evidence_id from documents
          where id = $1 and organization_id = $2`,
        [input.documentId, input.organizationId],
      );
      if (doc.rowCount === 0) {
        throw new ContractsError(404, "Nie znaleziono dokumentu w tej organizacji.");
      }
      evidenceId = doc.rows[0].evidence_id as string;
      if (!body) {
        // Import: use the OCR/extraction text already in the system.
        const extraction = await client.query(
          `select raw_text from document_extractions
            where document_id = $1 and organization_id = $2
            order by created_at desc limit 1`,
          [input.documentId, input.organizationId],
        );
        body = ((extraction.rows[0]?.raw_text as string | null) ?? "").trim();
      }
    }
    if (input.counterpartyId) {
      const cp = await client.query(
        `select id from counterparties where id = $1 and organization_id = $2`,
        [input.counterpartyId, input.organizationId],
      );
      if (cp.rowCount === 0) {
        throw new ContractsError(404, "Nie znaleziono kontrahenta w tej organizacji.");
      }
    }
    if (input.caseId) {
      const found = await client.query(
        `select id from cases where id = $1 and organization_id = $2`,
        [input.caseId, input.organizationId],
      );
      if (found.rowCount === 0) {
        throw new ContractsError(404, "Nie znaleziono sprawy w tej organizacji.");
      }
    }
    if (input.parentContractId) {
      // SEC-02: parent contract must belong to the same organization
      // (composite FK in migration 0039 enforces this in the DB too).
      const parent = await client.query(
        `select id from contracts where id = $1 and organization_id = $2`,
        [input.parentContractId, input.organizationId],
      );
      if (parent.rowCount === 0) {
        throw new ContractsError(404, "Nie znaleziono umowy nadrzędnej w tej organizacji.");
      }
    }
    const deadline = noticeDeadline(input.endDate ?? null, input.noticePeriodDays ?? null);
    const inserted = await client.query(
      `insert into contracts
         (organization_id, contract_type, title, counterparty_id, case_id,
          parent_contract_id, party_a_name, party_b_name, value_minor,
          currency, start_date, end_date, notice_period_days,
          notice_deadline, recurring_amount_minor, recurring_period,
          payment_day, template_id, template_version, template_data, body,
          document_id, evidence_id, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
               $18,$19,$20,$21,$22,$23,$24)
       returning *`,
      [
        input.organizationId,
        input.type,
        input.title.trim(),
        input.counterpartyId ?? null,
        input.caseId ?? null,
        input.parentContractId ?? null,
        input.partyAName.trim(),
        input.partyBName.trim(),
        input.valueMinor ?? null,
        input.currency ?? "PLN",
        input.startDate ?? null,
        input.endDate ?? null,
        input.noticePeriodDays ?? null,
        deadline,
        input.recurringAmountMinor ?? null,
        input.recurringPeriod ?? null,
        input.paymentDay ?? null,
        templateId,
        templateVersion,
        JSON.stringify(input.templateData ?? {}),
        body,
        input.documentId ?? null,
        evidenceId,
        input.actorUserId,
      ],
    );
    const contract = mapContract(inserted.rows[0] as ContractRow);
    await snapshotVersion(client, input.organizationId, input.actorUserId, contract, "wersja początkowa");
    const risks = await storeRisks(client, input.organizationId, contract);
    await syncObligations(client, input.organizationId, contract);
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      occurredAt: new Date().toISOString(),
      action: "contract.create",
      subject: contract.id,
      details: { type: contract.type, templateId: templateId ?? "", risks: String(risks.length) },
    });
    await client.query("commit");
    return { contract, risks };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function amendContract(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    contractId: string;
    changeNote: string;
    body?: string | null;
    endDate?: string | null;
    noticePeriodDays?: number | null;
    recurringAmountMinor?: number | null;
    valueMinor?: number | null;
  },
) {
  if (!input.changeNote.trim()) {
    throw new ContractsError(422, "Aneks wymaga opisu zmiany (historia wersji).");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const current = mapContract(
      await getContractRow(client, input.organizationId, input.contractId),
    );
    if (current.status === "terminated" || current.status === "archived") {
      throw new ContractsError(409, "Nie można aneksować rozwiązanej ani zarchiwizowanej umowy.");
    }
    const endDate = input.endDate ?? current.endDate;
    const noticeDays = input.noticePeriodDays ?? current.noticePeriodDays;
    const updated = await client.query(
      `update contracts set
         body = coalesce($3, body),
         end_date = $4,
         notice_period_days = $5,
         notice_deadline = $6,
         recurring_amount_minor = coalesce($7, recurring_amount_minor),
         value_minor = coalesce($8, value_minor),
         version = version + 1,
         updated_at = now()
       where id = $1 and organization_id = $2
       returning *`,
      [
        input.contractId,
        input.organizationId,
        input.body?.trim() ? input.body : null,
        endDate,
        noticeDays,
        noticeDeadline(endDate, noticeDays),
        input.recurringAmountMinor ?? null,
        input.valueMinor ?? null,
      ],
    );
    const contract = mapContract(updated.rows[0] as ContractRow);
    await snapshotVersion(
      client,
      input.organizationId,
      input.actorUserId,
      contract,
      input.changeNote.trim(),
    );
    const risks = await storeRisks(client, input.organizationId, contract);
    await syncObligations(client, input.organizationId, contract);
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      occurredAt: new Date().toISOString(),
      action: "contract.amend",
      subject: contract.id,
      details: { version: String(contract.version), changeNote: input.changeNote.trim() },
    });
    await client.query("commit");
    return { contract, risks };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function transitionContract(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    contractId: string;
    to: ContractStatus;
    signatureEvidenceDocumentId?: string | null;
  },
) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const current = mapContract(
      await getContractRow(client, input.organizationId, input.contractId),
    );
    if (!canTransition(current.status, input.to)) {
      throw new ContractsError(
        409,
        `Niedozwolone przejście statusu umowy: ${current.status} → ${input.to}.`,
      );
    }
    let signedAt: string | null = null;
    let signatureMethod: string | null = null;
    if (input.to === "signed") {
      if (!input.signatureEvidenceDocumentId) {
        throw new ContractsError(
          422,
          "Podpis wymaga dokumentu dowodowego (Evidence ID) albo koperty AutoSignly zakończonej pobraniem podpisanego PDF. SALDO nie oznacza umowy jako podpisanej bez dowodu.",
        );
      }
      const doc = await client.query(
        `select evidence_id from documents
          where id = $1 and organization_id = $2`,
        [input.signatureEvidenceDocumentId, input.organizationId],
      );
      if (doc.rowCount === 0) {
        throw new ContractsError(404, "Nie znaleziono dokumentu dowodowego w tej organizacji.");
      }
      signedAt = new Date().toISOString();
      signatureMethod = "manual-evidence";
    }
    const updated = await client.query(
      `update contracts set status = $3,
         signed_at = coalesce($4::timestamptz, signed_at),
         signature_method = coalesce($5, signature_method),
         signature_evidence_document_id =
           coalesce($6, signature_evidence_document_id),
         updated_at = now()
       where id = $1 and organization_id = $2
       returning *`,
      [
        input.contractId,
        input.organizationId,
        input.to,
        signedAt,
        signatureMethod,
        input.signatureEvidenceDocumentId ?? null,
      ],
    );
    const contract = mapContract(updated.rows[0] as ContractRow);
    await syncObligations(client, input.organizationId, contract);
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      occurredAt: new Date().toISOString(),
      action: "contract.transition",
      subject: contract.id,
      details: { from: current.status, to: input.to, signatureMethod: signatureMethod ?? "" },
    });
    await client.query("commit");
    return { contract };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function analyzeContract(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; contractId: string },
) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const contract = mapContract(
      await getContractRow(client, input.organizationId, input.contractId),
    );
    const risks = await storeRisks(client, input.organizationId, contract);
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      occurredAt: new Date().toISOString(),
      action: "contract.analyze",
      subject: contract.id,
      details: { version: String(contract.version), risks: String(risks.length) },
    });
    await client.query("commit");
    return { contract, risks, disclaimer: CONTRACT_DISCLAIMER };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function completeObligation(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; obligationId: string },
) {
  const result = await pool.query(
    `update contract_obligations set status = 'done'
      where id = $1 and organization_id = $2 and status = 'open'
      returning id`,
    [input.obligationId, input.organizationId],
  );
  if (result.rowCount === 0) {
    throw new ContractsError(404, "Nie znaleziono otwartego zobowiązania umownego.");
  }
  return { done: true };
}

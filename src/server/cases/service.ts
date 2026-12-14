import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import nodemailer from "nodemailer";
import {
  CASE_CATEGORIES,
  CASE_STATUSES,
  DEADLINE_KINDS,
  MAILBOX_CHANNELS,
  alertLevelForDeadline,
  channelCanSend,
  classifyDocumentText,
  defaultCaseSteps,
  type CaseCategory,
  type CaseStatus,
  type DeadlineKind,
  type InstitutionKind,
  type MailboxChannel,
} from "../../domain/cases.ts";
import { isValidEmail } from "../../domain/organizations.ts";
import { appendAudit } from "../audit.ts";
import { emailTestCaptureFile } from "../auth/email.ts";
import { smtpConfig } from "../briefing/email.ts";
import { appendFile } from "node:fs/promises";
import { pushConfig, sendPushToOrganization } from "../push/service.ts";
import { getDocumentStorage } from "../documents/storage.ts";

/**
 * Cases + SALDO MAILBOX + ALERT ENGINE foundation (Etap C1).
 * Honesty rules: a message is `sent` only after a real SMTP handoff
 * (messageId recorded) or a user-confirmed manual dispatch with an
 * evidence note; e-Doręczenia/post channels prepare the document and
 * report blocked_no_integration until an agreement exists. Detected
 * deadlines are predicted/unconfirmed until the user confirms them.
 */

export class CasesError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "CasesError";
    this.status = status;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function todayWarsaw(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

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

async function caseEvent(
  client: PoolClient,
  organizationId: string,
  caseId: string,
  actor: string,
  kind: string,
  title: string,
  detail: string | null = null,
): Promise<void> {
  await client.query(
    `insert into case_events (organization_id, case_id, actor, kind, title, detail)
     values ($1, $2, $3, $4, $5, $6)`,
    [organizationId, caseId, actor, kind, title, detail],
  );
}

async function nextCaseNumber(
  client: PoolClient,
  organizationId: string,
): Promise<string> {
  const year = new Date().getFullYear();
  await client.query("select pg_advisory_xact_lock(hashtext($1))", [
    `cases:${organizationId}:${year}`,
  ]);
  const { rows } = await client.query(
    `select count(*)::int as n from cases
      where organization_id = $1 and number like $2`,
    [organizationId, `SPRAWA/${year}/%`],
  );
  return `SPRAWA/${year}/${(rows[0] as { n: number }).n + 1}`;
}

export interface CreateCaseInput {
  title: string;
  category?: string;
  institution?: string | null;
  institutionKind?: string | null;
  summary?: string | null;
  priority?: string;
}

export async function createCase(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: CreateCaseInput,
) {
  const title = input.title?.trim() ?? "";
  if (title.length < 3 || title.length > 300) {
    throw new CasesError(400, "Podaj tytuł sprawy (3–300 znaków).");
  }
  const category = (CASE_CATEGORIES as readonly string[]).includes(
    input.category ?? "",
  )
    ? (input.category as CaseCategory)
    : "other";
  const priority = ["low", "normal", "high", "critical"].includes(
    input.priority ?? "",
  )
    ? (input.priority as string)
    : "normal";
  const client = await pool.connect();
  try {
    await client.query("begin");
    const number = await nextCaseNumber(client, organizationId);
    const { rows } = await client.query(
      `insert into cases (organization_id, number, title, category,
         institution, institution_kind, priority, summary, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       returning id, number, status, created_at`,
      [
        organizationId,
        number,
        title,
        category,
        input.institution?.trim() || null,
        input.institutionKind || null,
        priority,
        input.summary?.trim() || null,
        actorUserId,
      ],
    );
    const row = rows[0] as { id: string; number: string; status: string };
    const steps = defaultCaseSteps(category);
    for (let i = 0; i < steps.length; i += 1) {
      await client.query(
        `insert into case_steps (organization_id, case_id, title, sort_order)
         values ($1, $2, $3, $4)`,
        [organizationId, row.id, steps[i], i],
      );
    }
    await caseEvent(client, organizationId, row.id, actorUserId, "created",
      "Sprawa utworzona", title);
    await audit(client, organizationId, actorUserId, "case.created", row.id, {
      number: row.number,
      category,
    });
    await client.query("commit");
    return { id: row.id, number: row.number, status: row.status, category };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Create a case from an uploaded document: deterministic classification
 * from extracted text (or filename), source document linked with its
 * Evidence ID, detected future dates become predicted, unconfirmed
 * deadlines for the user to confirm — never statutory by detection.
 */
export async function createCaseFromDocument(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  documentId: string,
) {
  if (!UUID.test(documentId)) throw new CasesError(404, "Nie znaleziono dokumentu.");
  const { rows } = await pool.query(
    `select d.id, d.evidence_id, d.original_filename, d.mime_type,
            d.storage_key, e.raw_text
       from documents d
       left join document_extractions e on e.document_id = d.id
      where d.id = $1 and d.organization_id = $2`,
    [documentId, organizationId],
  );
  const doc = rows[0] as
    | {
        id: string;
        evidence_id: string;
        original_filename: string | null;
        mime_type: string | null;
        storage_key: string;
        raw_text: string | null;
      }
    | undefined;
  if (!doc) throw new CasesError(404, "Nie znaleziono dokumentu.");
  let text = doc.raw_text ?? "";
  if (!text && /xml|text/.test(doc.mime_type ?? "")) {
    // Plain-text/XML letters carry their content in the file itself;
    // OCR extraction only stores raw_text for invoice-like documents.
    const bytes = await getDocumentStorage()
      .get(doc.storage_key)
      .catch(() => null);
    if (bytes) text = bytes.subarray(0, 200_000).toString("utf8");
  }
  if (!text) text = doc.original_filename ?? "";
  const classification = classifyDocumentText(text);
  const today = todayWarsaw();
  const futureDates = classification.detectedDates.filter((d) => d >= today);

  const client = await pool.connect();
  try {
    await client.query("begin");
    const number = await nextCaseNumber(client, organizationId);
    const title = classification.institution
      ? `Pismo: ${classification.institution}`
      : `Dokument ${doc.evidence_id} do wyjaśnienia`;
    const { rows: caseRows } = await client.query(
      `insert into cases (organization_id, number, title, category,
         institution, institution_kind, classification, source_document_id,
         created_by)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
       returning id, number, status`,
      [
        organizationId,
        number,
        title,
        classification.category,
        classification.institution,
        classification.institutionKind,
        JSON.stringify(classification),
        doc.id,
        actorUserId,
      ],
    );
    const row = caseRows[0] as { id: string; number: string; status: string };
    await client.query(
      `insert into case_documents (organization_id, case_id, document_id, role)
       values ($1, $2, $3, 'source')
       on conflict do nothing`,
      [organizationId, row.id, doc.id],
    );
    const steps = defaultCaseSteps(classification.category);
    for (let i = 0; i < steps.length; i += 1) {
      await client.query(
        `insert into case_steps (organization_id, case_id, title, sort_order)
         values ($1, $2, $3, $4)`,
        [organizationId, row.id, steps[i], i],
      );
    }
    for (const dueDate of futureDates.slice(0, 5)) {
      await client.query(
        `insert into case_deadlines (organization_id, case_id, title,
           due_date, kind, confirmed, source, created_by)
         values ($1, $2, $3, $4, 'predicted', false, $5, $6)`,
        [
          organizationId,
          row.id,
          "Data wykryta w dokumencie — potwierdź, czy to termin",
          dueDate,
          `dokument ${doc.evidence_id}`,
          actorUserId,
        ],
      );
    }
    await caseEvent(
      client, organizationId, row.id, actorUserId, "classified",
      "Dokument sklasyfikowany",
      `Kategoria: ${classification.category}; pewność: ${classification.confidence}; dowody: ${classification.evidence.join(", ") || "brak dopasowania"}`,
    );
    await audit(client, organizationId, actorUserId, "case.created_from_document",
      row.id, { number: row.number, evidenceId: doc.evidence_id });
    await client.query("commit");
    return {
      id: row.id,
      number: row.number,
      status: row.status,
      classification,
      predictedDeadlines: futureDates.slice(0, 5),
    };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function getCases(pool: Pool, organizationId: string) {
  const { rows: caseRows } = await pool.query(
    `select c.id, c.number, c.title, c.category, c.institution,
            c.institution_kind, c.status, c.priority, c.summary,
            c.classification, c.automation_paused, c.created_at, c.updated_at,
            (select count(*)::int from case_steps s
              where s.case_id = c.id and s.status in ('pending','in_progress','blocked')) as open_steps,
            (select min(d.due_date) from case_deadlines d
              where d.case_id = c.id and d.status = 'open') as next_deadline
       from cases c
      where c.organization_id = $1
      order by (c.status in ('completed','rejected')), c.updated_at desc
      limit 200`,
    [organizationId],
  );
  const { rows: deadlineRows } = await pool.query(
    `select d.id, d.case_id, d.title, d.due_date::text as due_date, d.kind,
            d.confirmed, d.source, d.status, c.number as case_number,
            c.title as case_title
       from case_deadlines d
       join cases c on c.id = d.case_id
      where d.organization_id = $1 and d.status = 'open'
      order by d.due_date asc
      limit 200`,
    [organizationId],
  );
  const { rows: alertRows } = await pool.query(
    `select a.id, a.case_id, a.channel, a.level, a.status, a.detail,
            a.scheduled_for::text as scheduled_for, a.created_at
       from case_alerts a
      where a.organization_id = $1
      order by a.created_at desc
      limit 100`,
    [organizationId],
  );
  const { rows: documentRows } = await pool.query(
    `select id, evidence_id, original_filename, received_at
       from documents
      where organization_id = $1
      order by received_at desc
      limit 50`,
    [organizationId],
  );
  return {
    cases: caseRows,
    deadlines: deadlineRows,
    alerts: alertRows,
    documents: documentRows,
    today: todayWarsaw(),
  };
}

export async function getCaseDetail(
  pool: Pool,
  organizationId: string,
  caseId: string,
) {
  if (!UUID.test(caseId)) throw new CasesError(404, "Nie znaleziono sprawy.");
  const { rows } = await pool.query(
    `select id, number, title, category, institution, institution_kind,
            status, priority, summary, classification, automation_paused,
            created_at, updated_at, closed_at
       from cases where id = $1 and organization_id = $2`,
    [caseId, organizationId],
  );
  const found = rows[0];
  if (!found) throw new CasesError(404, "Nie znaleziono sprawy.");
  const [steps, deadlines, events, documents, messages] = await Promise.all([
    pool.query(
      `select id, title, detail, status, sort_order, due_date::text as due_date,
              completed_at
         from case_steps where case_id = $1 and organization_id = $2
        order by sort_order, created_at`,
      [caseId, organizationId],
    ),
    pool.query(
      `select id, title, due_date::text as due_date, kind, confirmed, source,
              status
         from case_deadlines where case_id = $1 and organization_id = $2
        order by due_date`,
      [caseId, organizationId],
    ),
    pool.query(
      `select id, actor, kind, title, detail, created_at
         from case_events where case_id = $1 and organization_id = $2
        order by created_at desc limit 200`,
      [caseId, organizationId],
    ),
    pool.query(
      `select cd.role, d.id, d.evidence_id, d.original_filename, d.received_at
         from case_documents cd
         join documents d on d.id = cd.document_id
        where cd.case_id = $1 and cd.organization_id = $2
        order by d.received_at desc`,
      [caseId, organizationId],
    ),
    pool.query(
      `select id, direction, channel, sender, recipient, subject, status,
              external_id, evidence_note, created_at, sent_at, received_at
         from mailbox_messages
        where case_id = $1 and organization_id = $2
        order by created_at desc`,
      [caseId, organizationId],
    ),
  ]);
  return {
    case: found,
    steps: steps.rows,
    deadlines: deadlines.rows,
    events: events.rows,
    documents: documents.rows,
    messages: messages.rows,
  };
}

async function requireCase(
  client: PoolClient,
  organizationId: string,
  caseId: string,
): Promise<{ id: string; status: CaseStatus; automation_paused: boolean }> {
  if (!UUID.test(caseId)) throw new CasesError(404, "Nie znaleziono sprawy.");
  const { rows } = await client.query(
    `select id, status, automation_paused from cases
      where id = $1 and organization_id = $2 for update`,
    [caseId, organizationId],
  );
  const row = rows[0] as
    | { id: string; status: CaseStatus; automation_paused: boolean }
    | undefined;
  if (!row) throw new CasesError(404, "Nie znaleziono sprawy.");
  return row;
}

export async function updateCase(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  caseId: string,
  input: { status?: string; automationPaused?: boolean; note?: string },
) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const current = await requireCase(client, organizationId, caseId);
    let status = current.status;
    if (input.status !== undefined) {
      if (!(CASE_STATUSES as readonly string[]).includes(input.status)) {
        throw new CasesError(400, "Nieznany status sprawy.");
      }
      status = input.status as CaseStatus;
    }
    const paused =
      typeof input.automationPaused === "boolean"
        ? input.automationPaused
        : current.automation_paused;
    await client.query(
      `update cases
          set status = $3, automation_paused = $4, updated_at = now(),
              closed_at = case when $3 in ('completed','rejected')
                               then now() else null end
        where id = $1 and organization_id = $2`,
      [caseId, organizationId, status, paused],
    );
    await caseEvent(
      client, organizationId, caseId, actorUserId,
      input.automationPaused !== undefined ? "automation" : "status",
      input.automationPaused !== undefined
        ? paused
          ? "Automatyzacja sprawy zatrzymana"
          : "Automatyzacja sprawy wznowiona"
        : `Status sprawy: ${status}`,
      input.note?.trim() || null,
    );
    await audit(client, organizationId, actorUserId, "case.updated", caseId, {
      status,
      automationPaused: String(paused),
    });
    await client.query("commit");
    return { id: caseId, status, automationPaused: paused };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function addDeadline(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  caseId: string,
  input: { title: string; dueDate: string; kind: string; source?: string | null },
) {
  const title = input.title?.trim() ?? "";
  if (title.length < 3) throw new CasesError(400, "Podaj nazwę terminu.");
  if (!DATE.test(input.dueDate ?? "")) {
    throw new CasesError(400, "Podaj datę terminu w formacie RRRR-MM-DD.");
  }
  if (!(DEADLINE_KINDS as readonly string[]).includes(input.kind)) {
    throw new CasesError(400, "Wybierz rodzaj terminu.");
  }
  const kind = input.kind as DeadlineKind;
  const client = await pool.connect();
  try {
    await client.query("begin");
    await requireCase(client, organizationId, caseId);
    const { rows } = await client.query(
      `insert into case_deadlines (organization_id, case_id, title, due_date,
         kind, confirmed, source, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       returning id, due_date::text as due_date, kind, confirmed, status`,
      [
        organizationId,
        caseId,
        title,
        input.dueDate,
        kind,
        kind !== "predicted",
        input.source?.trim() || null,
        actorUserId,
      ],
    );
    await caseEvent(client, organizationId, caseId, actorUserId, "deadline",
      "Dodano termin", `${title}: ${input.dueDate} (${kind})`);
    await client.query("commit");
    return rows[0];
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function decideDeadline(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  deadlineId: string,
  decision: "confirm" | "done" | "cancel",
) {
  if (!UUID.test(deadlineId)) throw new CasesError(404, "Nie znaleziono terminu.");
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `select id, case_id, kind, confirmed, status from case_deadlines
        where id = $1 and organization_id = $2 for update`,
      [deadlineId, organizationId],
    );
    const row = rows[0] as
      | { id: string; case_id: string; kind: DeadlineKind; confirmed: boolean; status: string }
      | undefined;
    if (!row) throw new CasesError(404, "Nie znaleziono terminu.");
    if (decision === "confirm") {
      // Confirming a predicted deadline makes it the user's own
      // (internal/official per their judgement is a separate edit);
      // it never retroactively becomes statutory by confirmation.
      await client.query(
        `update case_deadlines
            set confirmed = true,
                kind = case when kind = 'predicted' then 'internal' else kind end,
                updated_at = now()
          where id = $1`,
        [deadlineId],
      );
    } else {
      await client.query(
        `update case_deadlines set status = $2, updated_at = now() where id = $1`,
        [deadlineId, decision === "done" ? "done" : "cancelled"],
      );
    }
    await caseEvent(client, organizationId, row.case_id, actorUserId, "deadline",
      decision === "confirm"
        ? "Termin potwierdzony przez użytkownika"
        : decision === "done"
          ? "Termin oznaczony jako dotrzymany"
          : "Termin anulowany",
      null);
    await client.query("commit");
    return { id: deadlineId, decision };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function updateStep(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  stepId: string,
  status: string,
) {
  if (!UUID.test(stepId)) throw new CasesError(404, "Nie znaleziono kroku sprawy.");
  if (!["pending", "in_progress", "done", "blocked", "skipped"].includes(status)) {
    throw new CasesError(400, "Nieznany status kroku.");
  }
  const { rows } = await pool.query(
    `update case_steps
        set status = $3, updated_at = now(),
            completed_at = case when $3 = 'done' then now() else null end
      where id = $1 and organization_id = $2
      returning id, case_id, title, status`,
    [stepId, organizationId, status],
  );
  const row = rows[0] as { id: string; case_id: string; title: string; status: string } | undefined;
  if (!row) throw new CasesError(404, "Nie znaleziono kroku sprawy.");
  const client = await pool.connect();
  try {
    await caseEvent(client, organizationId, row.case_id, actorUserId, "step",
      `Krok: ${row.title}`, `Status: ${status}`);
  } finally {
    client.release();
  }
  return row;
}

/** SEC-02: linked document must belong to the same organization. */
async function requireOwnDocument(
  db: Pool | PoolClient,
  organizationId: string,
  documentId: string,
): Promise<void> {
  if (!UUID.test(documentId)) {
    throw new CasesError(404, "Nie znaleziono dokumentu w tej organizacji.");
  }
  const { rows } = await db.query(
    `select id from documents where id = $1 and organization_id = $2`,
    [documentId, organizationId],
  );
  if (rows.length === 0) {
    throw new CasesError(404, "Nie znaleziono dokumentu w tej organizacji.");
  }
}

/* ---------------- MAILBOX + send registry ---------------- */

export interface DraftMessageInput {
  caseId?: string | null;
  channel: string;
  recipient: string;
  subject: string;
  body: string;
  documentId?: string | null;
}

export async function createDraftMessage(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: DraftMessageInput,
) {
  if (!(MAILBOX_CHANNELS as readonly string[]).includes(input.channel)) {
    throw new CasesError(400, "Wybierz kanał wysyłki.");
  }
  const channel = input.channel as MailboxChannel;
  const recipient = input.recipient?.trim() ?? "";
  const subject = input.subject?.trim() ?? "";
  const body = input.body ?? "";
  if (!recipient || subject.length < 3 || body.trim().length < 10) {
    throw new CasesError(400, "Uzupełnij adresata, temat i treść pisma.");
  }
  if (channel === "email" && !isValidEmail(recipient)) {
    throw new CasesError(400, "Podaj poprawny adres e-mail adresata.");
  }
  const documentHash = createHash("sha256")
    .update(`${subject}\n${body}`)
    .digest("hex");
  const client = await pool.connect();
  try {
    await client.query("begin");
    if (input.caseId) await requireCase(client, organizationId, input.caseId);
    if (input.documentId) {
      await requireOwnDocument(client, organizationId, input.documentId);
    }
    const { rows } = await client.query(
      `insert into mailbox_messages (organization_id, case_id, direction,
         channel, recipient, subject, body, status, document_id,
         document_hash, created_by)
       values ($1, $2, 'out', $3, $4, $5, $6, 'prepared', $7, $8, $9)
       returning id, status, channel, document_hash`,
      [
        organizationId,
        input.caseId || null,
        channel,
        recipient,
        subject,
        body,
        input.documentId || null,
        documentHash,
        actorUserId,
      ],
    );
    const message = rows[0] as { id: string };
    const { rows: opRows } = await client.query(
      `insert into send_operations (organization_id, user_id,
         mailbox_message_id, case_id, recipient, document_hash, channel,
         status)
       values ($1, $2, $3, $4, $5, $6, $7, 'prepared')
       returning id, status, channel`,
      [
        organizationId,
        actorUserId,
        message.id,
        input.caseId || null,
        recipient,
        documentHash,
        channel,
      ],
    );
    if (input.caseId) {
      await caseEvent(client, organizationId, input.caseId, actorUserId,
        "message", "Przygotowano pismo", `${subject} (${channel})`);
    }
    await audit(client, organizationId, actorUserId, "mailbox.draft_created",
      message.id, { channel });
    await client.query("commit");
    return { message: rows[0], operation: opRows[0] };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Attempt dispatch. Email goes through real SMTP (or the test capture
 * sink outside production); without SMTP the operation stays prepared
 * with an explicit error. e-Doręczenia/post have no agreement yet:
 * the operation is blocked_no_integration and the document remains
 * prepared for the official manual path. Manual channel requires the
 * user to confirm dispatch with an evidence note.
 */
export async function dispatchMessage(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  messageId: string,
  input: { manualEvidenceNote?: string | null } = {},
) {
  if (!UUID.test(messageId)) throw new CasesError(404, "Nie znaleziono wiadomości.");
  // Validate the manual-evidence requirement BEFORE claiming, so a
  // rejected dispatch does not leave the message stuck in 'sending'.
  const { rows: preRows } = await pool.query(
    `select channel from mailbox_messages
      where id = $1 and organization_id = $2 and direction = 'out'`,
    [messageId, organizationId],
  );
  if (preRows.length === 0) {
    throw new CasesError(404, "Nie znaleziono wiadomości.");
  }
  if (
    (preRows[0] as { channel: string }).channel === "manual" &&
    (input.manualEvidenceNote?.trim() ?? "").length < 5
  ) {
    throw new CasesError(
      400,
      "Potwierdź ręczne nadanie, podając dowód (np. numer przesyłki poleconej i datę nadania).",
    );
  }
  // IDEM-02: atomic claim. One UPDATE moves prepared/draft (or a
  // stale 'sending' claim from a crashed process) to 'sending';
  // a concurrent dispatch updates zero rows and is refused, so the
  // letter can never be sent twice.
  const { rows } = await pool.query(
    `update mailbox_messages
        set status = 'sending', claimed_at = now(), updated_at = now()
      where id = $1 and organization_id = $2 and direction = 'out'
        and (status in ('prepared', 'draft', 'failed')
             or (status = 'sending'
                 and claimed_at < now() - interval '10 minutes'))
      returning id, case_id, channel, recipient, subject, body, status,
                document_hash`,
    [messageId, organizationId],
  );
  const message = rows[0] as
    | {
        id: string;
        case_id: string | null;
        channel: MailboxChannel;
        recipient: string;
        subject: string;
        body: string;
        status: string;
        document_hash: string | null;
      }
    | undefined;
  if (!message) {
    const { rows: existing } = await pool.query(
      `select status from mailbox_messages
        where id = $1 and organization_id = $2 and direction = 'out'`,
      [messageId, organizationId],
    );
    if (existing.length === 0) {
      throw new CasesError(404, "Nie znaleziono wiadomości.");
    }
    throw new CasesError(
      409,
      (existing[0] as { status: string }).status === "sending"
        ? "Wysyłka tej wiadomości jest już w trakcie."
        : "Ta wiadomość została już wysłana.",
    );
  }

  const finish = async (
    opStatus: string,
    messageStatus: string,
    externalId: string | null,
    confirmation: string | null,
    error: string | null,
  ) => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(
        `update mailbox_messages
            set status = $3, external_id = $4, evidence_note = $5,
                sent_at = case when $3 in ('sent','manual_sent')
                               then now() else sent_at end,
                updated_at = now()
          where id = $1 and organization_id = $2 and status = 'sending'`,
        [messageId, organizationId, messageStatus, externalId, confirmation],
      );
      const { rows: opRows } = await client.query(
        `update send_operations
            set status = $3, external_id = $4, confirmation = $5,
                error = $6, completed_at = now()
          where mailbox_message_id = $1 and organization_id = $2
            and status in ('prepared', 'sending')
          returning id, status, channel, external_id, confirmation, error`,
        [messageId, organizationId, opStatus, externalId, confirmation, error],
      );
      if (message.case_id) {
        await caseEvent(client, organizationId, message.case_id, actorUserId,
          "message", `Wysyłka pisma: ${opStatus}`,
          error ?? confirmation ?? externalId);
      }
      await audit(client, organizationId, actorUserId, "mailbox.dispatch",
        messageId, { channel: message.channel, status: opStatus });
      await client.query("commit");
      return opRows[0] ?? { status: opStatus, channel: message.channel };
    } catch (err) {
      await client.query("rollback");
      throw err;
    } finally {
      client.release();
    }
  };

  if (!channelCanSend(message.channel)) {
    if (message.channel === "manual") {
      const note = input.manualEvidenceNote?.trim() ?? "";
      if (note.length < 5) {
        throw new CasesError(
          400,
          "Potwierdź ręczne nadanie, podając dowód (np. numer przesyłki poleconej i datę nadania).",
        );
      }
      return finish("manual_confirmed", "manual_sent", null, note, null);
    }
    return finish(
      "blocked_no_integration",
      "prepared",
      null,
      null,
      message.channel === "e-delivery"
        ? "Brak umowy/integracji e-Doręczeń: pismo jest przygotowane, wyślij je oficjalną ścieżką i potwierdź nadanie ręcznie z dowodem."
        : "Brak umowy/integracji Poczty Polskiej: pismo jest przygotowane, nadaj je oficjalną ścieżką i potwierdź nadanie ręcznie z dowodem.",
    );
  }

  // Email channel.
  const captureFile = emailTestCaptureFile();
  if (captureFile) {
    await appendFile(
      captureFile,
      `${JSON.stringify({
        to: message.recipient,
        subject: message.subject,
        text: message.body,
        capturedAt: new Date().toISOString(),
        testOnly: true,
        mailboxMessageId: message.id,
      })}\n`,
      "utf8",
    );
    return finish("sent", "sent", `test-capture:${message.id}`,
      "Wysłano kanałem testowym (capture) — tylko poza produkcją.", null);
  }
  const config = smtpConfig();
  if (!config) {
    return finish("failed", "prepared", null, null,
      "SMTP nieskonfigurowane na serwerze — pismo pozostało przygotowane, nie zostało wysłane.");
  }
  try {
    const transport = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      auth:
        config.user && config.pass
          ? { user: config.user, pass: config.pass }
          : undefined,
    });
    const info = await transport.sendMail({
      from: config.from,
      to: message.recipient,
      subject: message.subject,
      text: message.body,
    });
    return finish("sent", "sent", info.messageId ?? null,
      "Serwer SMTP przyjął wiadomość do wysyłki.", null);
  } catch (error) {
    return finish("failed", "prepared", null, null,
      `Wysyłka SMTP nie powiodła się (${error instanceof Error ? error.name : "błąd"}). Pismo pozostało przygotowane.`);
  }
}

export async function registerIncomingMessage(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: {
    caseId?: string | null;
    channel: string;
    sender: string;
    subject: string;
    body?: string;
    receivedAt?: string | null;
    documentId?: string | null;
  },
) {
  if (!(MAILBOX_CHANNELS as readonly string[]).includes(input.channel)) {
    throw new CasesError(400, "Wybierz kanał korespondencji.");
  }
  const sender = input.sender?.trim() ?? "";
  const subject = input.subject?.trim() ?? "";
  if (!sender || subject.length < 3) {
    throw new CasesError(400, "Uzupełnij nadawcę i temat pisma.");
  }
  if (input.caseId) {
    const client = await pool.connect();
    try {
      await requireCase(client, organizationId, input.caseId);
    } finally {
      client.release();
    }
  }
  if (input.documentId) {
    await requireOwnDocument(pool, organizationId, input.documentId);
  }
  const { rows } = await pool.query(
    `insert into mailbox_messages (organization_id, case_id, direction,
       channel, sender, subject, body, status, document_id, created_by,
       received_at)
     values ($1, $2, 'in', $3, $4, $5, $6, 'received', $7, $8,
             coalesce($9::timestamptz, now()))
     returning id, status, channel, received_at`,
    [
      organizationId,
      input.caseId || null,
      input.channel,
      sender,
      subject,
      input.body ?? "",
      input.documentId || null,
      actorUserId,
      input.receivedAt || null,
    ],
  );
  return rows[0];
}

export async function getMailbox(pool: Pool, organizationId: string) {
  const [messages, operations] = await Promise.all([
    pool.query(
      `select m.id, m.case_id, c.number as case_number, m.direction,
              m.channel, m.sender, m.recipient, m.subject, m.body, m.status,
              m.external_id, m.document_hash, m.evidence_note,
              m.created_at, m.sent_at, m.received_at
         from mailbox_messages m
         left join cases c on c.id = m.case_id
        where m.organization_id = $1
        order by m.created_at desc
        limit 200`,
      [organizationId],
    ),
    pool.query(
      `select id, mailbox_message_id, case_id, recipient, document_hash,
              channel, status, external_id, confirmation, error,
              created_at, completed_at
         from send_operations
        where organization_id = $1
        order by created_at desc
        limit 200`,
      [organizationId],
    ),
  ]);
  return {
    messages: messages.rows,
    operations: operations.rows,
    channels: {
      email: smtpConfig() !== null || emailTestCaptureFile() !== null
        ? "configured"
        : "not_configured",
      eDelivery: "access_requires_agreement",
      post: "access_requires_agreement",
      manual: "manual_workflow",
    },
  };
}

/* ---------------- ALERT ENGINE ---------------- */

/**
 * Evaluate open case deadlines and create/deliver alerts. In-app is
 * always recorded; email goes to owners/admins via SMTP when
 * configured; push uses existing VAPID subscriptions. Unconfigured
 * channels are recorded as skipped_not_configured — never as sent.
 * Automation-paused and closed cases are skipped.
 */
export async function runCaseAlerts(
  pool: Pool,
  organizationId: string,
  today: string = todayWarsaw(),
) {
  const { rows } = await pool.query(
    `select d.id, d.case_id, d.title, d.due_date::text as due_date, d.kind,
            d.confirmed, c.number as case_number, c.title as case_title,
            c.automation_paused, c.status as case_status
       from case_deadlines d
       join cases c on c.id = d.case_id
      where d.organization_id = $1 and d.status = 'open'
        and c.status not in ('completed', 'rejected', 'paused')`,
    [organizationId],
  );
  const created: Record<string, unknown>[] = [];
  for (const row of rows as Record<string, unknown>[]) {
    if (row.automation_paused === true) continue;
    const level = alertLevelForDeadline({
      dueDate: row.due_date as string,
      kind: row.kind as DeadlineKind,
      confirmed: row.confirmed === true,
      today,
    });
    if (!level) continue;
    const detail =
      row.kind === "predicted" && row.confirmed !== true
        ? `Potwierdź wykryty termin w sprawie ${row.case_number}: ${row.title} (${row.due_date}). Termin przewidywany nie jest terminem ustawowym.`
        : `Termin w sprawie ${row.case_number}: ${row.title} — ${row.due_date} (${row.kind}).`;
    for (const channel of ["in_app", "email", "push"] as const) {
      const { rows: inserted } = await pool.query(
        `insert into case_alerts (organization_id, case_id, deadline_id,
           channel, level, status, detail, scheduled_for)
         values ($1, $2, $3, $4, $5, 'pending', $6, $7)
         on conflict (deadline_id, channel, level, scheduled_for) do nothing
         returning id`,
        [organizationId, row.case_id, row.id, channel, level, detail, today],
      );
      if (!inserted[0]) continue;
      const alertId = (inserted[0] as { id: string }).id;
      let status = "sent";
      let note: string | null = null;
      if (channel === "email") {
        const { rows: recipients } = await pool.query(
          `select u.email from memberships m
             join users u on u.id = m.user_id
            where m.organization_id = $1 and m.role in ('owner', 'admin')`,
          [organizationId],
        );
        const captureFile = emailTestCaptureFile();
        const config = smtpConfig();
        if (!captureFile && !config) {
          status = "skipped_not_configured";
          note = "SMTP nieskonfigurowane.";
        } else {
          try {
            for (const recipient of recipients as { email: string }[]) {
              if (captureFile) {
                await appendFile(captureFile, `${JSON.stringify({
                  to: recipient.email,
                  subject: `SALDO: termin ${row.case_number}`,
                  text: detail,
                  capturedAt: new Date().toISOString(),
                  testOnly: true,
                })}\n`, "utf8");
              } else if (config) {
                const transport = nodemailer.createTransport({
                  host: config.host,
                  port: config.port,
                  secure: config.secure,
                  auth: config.user && config.pass
                    ? { user: config.user, pass: config.pass }
                    : undefined,
                });
                await transport.sendMail({
                  from: config.from,
                  to: recipient.email,
                  subject: `SALDO: termin ${row.case_number}`,
                  text: detail,
                });
              }
            }
          } catch {
            status = "failed";
            note = "Wysyłka e-mail alertu nie powiodła się.";
          }
        }
      } else if (channel === "push") {
        if (!pushConfig().configured) {
          status = "skipped_not_configured";
          note = "Web Push (VAPID) nieskonfigurowany.";
        } else {
          const result = await sendPushToOrganization(pool, organizationId, {
            title: `SALDO: termin ${row.case_number}`,
            body: detail,
            url: "/cases",
            tag: `case-deadline-${row.id}`,
            critical: level === "overdue" || level === "escalation",
          });
          status = result.sent > 0 ? "sent" : "failed";
          note = `Push: wysłano ${result.sent}, błędy ${result.failed}.`;
        }
      }
      await pool.query(
        `update case_alerts
            set status = $2, detail = $3,
                sent_at = case when $2 = 'sent' then now() else null end
          where id = $1`,
        [alertId, status, note ? `${detail} ${note}` : detail],
      );
      created.push({
        id: alertId,
        caseId: row.case_id,
        channel,
        level,
        status,
        detail,
      });
    }
  }
  return { today, alerts: created };
}

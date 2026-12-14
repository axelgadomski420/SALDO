import type { Pool } from "pg";
import {
  PROCEDURES,
  analyzeAdminDecision,
  checkCompleteness,
  computeProcedureDeadline,
  extractVariables,
  generateLetter,
  getProcedure,
  renderTemplate,
  searchProcedures,
} from "../../domain/case-templates.ts";
import { appendAudit } from "../audit.ts";
import { CasesError, createCase, createDraftMessage } from "./service.ts";

/**
 * C4 szablony spraw i pism: kreator sprawy z procedury (dane,
 * kompletność, termin deterministyczny, plan, checklista załączników,
 * szkic MAILBOX), analiza decyzji administracyjnej oraz biblioteka
 * własnych szablonów użytkownika z wersjonowaniem. Wysyłka wyłącznie
 * rzeczywistymi kanałami MAILBOX; pismo nie jest poradą prawną.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function todayWarsaw(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}

function strData(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (input && typeof input === "object") {
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      if (typeof value === "string") out[key] = value.slice(0, 5000);
      else if (typeof value === "number") out[key] = String(value);
    }
  }
  return out;
}

export function listProcedures(query = "") {
  return {
    procedures: searchProcedures(query).map((p) => ({
      id: p.id, version: p.version, category: p.category,
      titlePl: p.titlePl, plainPl: p.plainPl,
      institutionPl: p.institutionPl, institutionKind: p.institutionKind,
      legalBasisPl: p.legalBasisPl, sourcePl: p.sourcePl,
      verifiedAt: p.verifiedAt, deadline: p.deadline, feePl: p.feePl,
      channelPl: p.channelPl, fields: p.fields,
      documentsPl: p.documentsPl, stepsPl: p.stepsPl,
    })),
    total: PROCEDURES.length,
  };
}

export async function createCaseFromProcedure(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: { procedureId?: string; data?: unknown; channel?: string },
) {
  const procedure = getProcedure(input.procedureId ?? "");
  if (!procedure) throw new CasesError(404, "Nie znaleziono procedury.");
  const data = strData(input.data);
  const completeness = checkCompleteness(procedure, data);
  if (!completeness.complete) {
    throw new CasesError(
      422,
      `Uzupełnij wymagane dane: ${completeness.missingLabelsPl.join(", ")}.`,
    );
  }
  const today = todayWarsaw();
  const baseDate =
    procedure.deadline?.from === "filing" ? today : (data.eventDate ?? today);
  const deadline = computeProcedureDeadline(procedure, baseDate);
  const letter = generateLetter(procedure, data, today);
  const channel = ["email", "e-delivery", "post", "manual"].includes(input.channel ?? "")
    ? (input.channel as string)
    : "manual";

  const created = await createCase(pool, organizationId, actorUserId, {
    title: procedure.titlePl,
    category: procedure.category,
    institution: procedure.institutionPl,
    institutionKind: procedure.institutionKind,
    summary: procedure.plainPl,
  });

  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update cases set procedure_id = $3, procedure_version = $4,
         template_data = $5::jsonb, updated_at = now()
        where id = $1 and organization_id = $2`,
      [created.id, organizationId, procedure.id, procedure.version, JSON.stringify(data)],
    );
    // Plan działań procedury zastępuje plan domyślny kategorii.
    await client.query(
      "delete from case_steps where case_id = $1 and organization_id = $2",
      [created.id, organizationId],
    );
    for (let i = 0; i < procedure.stepsPl.length; i += 1) {
      await client.query(
        `insert into case_steps (organization_id, case_id, title, sort_order)
         values ($1, $2, $3, $4)`,
        [organizationId, created.id, procedure.stepsPl[i], i],
      );
    }
    for (let i = 0; i < procedure.documentsPl.length; i += 1) {
      await client.query(
        `insert into case_checklist_items
           (organization_id, case_id, title, sort_order)
         values ($1, $2, $3, $4)`,
        [organizationId, created.id, procedure.documentsPl[i], i],
      );
    }
    let deadlineRow: unknown = null;
    if (deadline) {
      const { rows } = await client.query(
        `insert into case_deadlines (organization_id, case_id, title,
           due_date, kind, confirmed, source, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         returning id, title, due_date::text as due_date, kind, confirmed, source`,
        [
          organizationId, created.id, deadline.labelPl, deadline.dueDate,
          deadline.kind, deadline.kind !== "predicted",
          `${procedure.legalBasisPl} Źródło: ${procedure.sourcePl} (weryfikacja ${procedure.verifiedAt}).`,
          actorUserId,
        ],
      );
      deadlineRow = rows[0];
    }
    await client.query(
      `insert into case_events (organization_id, case_id, actor, kind, title, detail)
       values ($1, $2, $3, 'created', $4, $5)`,
      [
        organizationId, created.id, actorUserId,
        `Sprawa z procedury: ${procedure.titlePl}`,
        `Procedura ${procedure.id} v${procedure.version}; podstawa: ${procedure.legalBasisPl}`,
      ],
    );
    await appendAudit(client, {
      organizationId, actor: actorUserId, action: "case.created_from_procedure",
      subject: created.id, occurredAt: new Date().toISOString(),
      details: { procedureId: procedure.id, channel },
    });
    await client.query("commit");

    const draft = await createDraftMessage(pool, organizationId, actorUserId, {
      caseId: created.id,
      channel,
      recipient: letter.recipient,
      subject: letter.subject,
      body: letter.body,
    });
    return {
      case: created,
      procedure: { id: procedure.id, version: procedure.version, titlePl: procedure.titlePl },
      deadline: deadlineRow,
      checklist: procedure.documentsPl,
      letter: {
        subject: letter.subject, body: letter.body,
        recipient: letter.recipient, envelopePl: letter.envelopePl,
        disclaimerPl: letter.disclaimerPl,
      },
      draft,
      completeness,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Analiza decyzji administracyjnej; opcjonalnie tworzy sprawę odwołania
 * z terminem (ustawowym tylko przy potwierdzonej dacie doręczenia).
 */
export async function analyzeDecision(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: {
    text?: string; deliveryDate?: string | null;
    deliveryConfirmed?: boolean; createCase?: boolean;
    senderName?: string; senderAddress?: string;
  },
) {
  const text = (input.text ?? "").trim();
  if (text.length < 20) {
    throw new CasesError(400, "Wklej treść decyzji (min. 20 znaków).");
  }
  const analysis = analyzeAdminDecision(
    text.slice(0, 50_000),
    input.deliveryDate || null,
    input.deliveryConfirmed === true,
  );
  if (!input.createCase) return { analysis, case: null, deadline: null };

  const procedure = getProcedure(analysis.suggestedProcedureId);
  const created = await createCase(pool, organizationId, actorUserId, {
    title: procedure?.titlePl ?? "Odwołanie od decyzji administracyjnej",
    category: "administration",
    institution: analysis.organ,
    institutionKind: "municipality",
    summary: analysis.instructionPl,
  });
  let deadlineRow: unknown = null;
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update cases set procedure_id = $3, procedure_version = $4,
         classification = $5::jsonb, updated_at = now()
        where id = $1 and organization_id = $2`,
      [
        created.id, organizationId, analysis.suggestedProcedureId,
        procedure?.version ?? 1, JSON.stringify(analysis),
      ],
    );
    if (analysis.deadline) {
      const { rows } = await client.query(
        `insert into case_deadlines (organization_id, case_id, title,
           due_date, kind, confirmed, source, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         returning id, title, due_date::text as due_date, kind, confirmed, source`,
        [
          organizationId, created.id, analysis.deadline.labelPl,
          analysis.deadline.dueDate, analysis.deadline.kind,
          analysis.deadline.confirmed,
          analysis.instructionPl ?? "Analiza decyzji administracyjnej",
          actorUserId,
        ],
      );
      deadlineRow = rows[0];
    }
    await appendAudit(client, {
      organizationId, actor: actorUserId, action: "case.decision_analyzed",
      subject: created.id, occurredAt: new Date().toISOString(),
      details: { procedureId: analysis.suggestedProcedureId },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return { analysis, case: created, deadline: deadlineRow };
}

/* ---------------- Własne szablony użytkownika ---------------- */

export async function listUserTemplates(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select id, name, body, variables, version, created_at, updated_at
       from user_letter_templates where organization_id = $1
      order by updated_at desc limit 200`,
    [organizationId],
  );
  return { templates: rows };
}

export async function saveUserTemplate(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: { id?: string | null; name?: string; body?: string },
) {
  const name = (input.name ?? "").trim();
  const body = (input.body ?? "").trim();
  if (name.length < 3 || name.length > 200) {
    throw new CasesError(400, "Podaj nazwę szablonu (3–200 znaków).");
  }
  if (body.length < 20 || body.length > 50_000) {
    throw new CasesError(400, "Treść szablonu musi mieć 20–50 000 znaków.");
  }
  const variables = extractVariables(body);
  const client = await pool.connect();
  try {
    await client.query("begin");
    let row: Record<string, unknown>;
    if (input.id) {
      if (!UUID.test(input.id)) throw new CasesError(404, "Nie znaleziono szablonu.");
      const { rows: current } = await client.query(
        `select id, name, body, variables, version from user_letter_templates
          where id = $1 and organization_id = $2 for update`,
        [input.id, organizationId],
      );
      const existing = current[0] as
        | { id: string; name: string; body: string; variables: unknown; version: number }
        | undefined;
      if (!existing) throw new CasesError(404, "Nie znaleziono szablonu.");
      await client.query(
        `insert into user_letter_template_versions
           (organization_id, template_id, version, name, body, variables, created_by)
         values ($1, $2, $3, $4, $5, $6::jsonb, $7)
         on conflict (template_id, version) do nothing`,
        [
          organizationId, existing.id, existing.version, existing.name,
          existing.body, JSON.stringify(existing.variables ?? []), actorUserId,
        ],
      );
      const { rows } = await client.query(
        `update user_letter_templates
            set name = $3, body = $4, variables = $5::jsonb,
                version = version + 1, updated_at = now()
          where id = $1 and organization_id = $2
          returning id, name, body, variables, version`,
        [input.id, organizationId, name, body, JSON.stringify(variables)],
      );
      row = rows[0] as Record<string, unknown>;
    } else {
      const { rows } = await client.query(
        `insert into user_letter_templates
           (organization_id, name, body, variables, created_by)
         values ($1, $2, $3, $4::jsonb, $5)
         on conflict (organization_id, name) do nothing
         returning id, name, body, variables, version`,
        [organizationId, name, body, JSON.stringify(variables), actorUserId],
      );
      if (!rows[0]) {
        throw new CasesError(409, "Szablon o tej nazwie już istnieje — edytuj go zamiast tworzyć nowy.");
      }
      row = rows[0] as Record<string, unknown>;
    }
    await appendAudit(client, {
      organizationId, actor: actorUserId, action: "letter_template.saved",
      subject: String(row.id), occurredAt: new Date().toISOString(),
      details: { version: String(row.version) },
    });
    await client.query("commit");
    return { template: row };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function renderUserTemplate(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: {
    templateId?: string; data?: unknown; caseId?: string | null;
    channel?: string; recipient?: string; subject?: string;
  },
) {
  if (!input.templateId || !UUID.test(input.templateId)) {
    throw new CasesError(404, "Nie znaleziono szablonu.");
  }
  const { rows } = await pool.query(
    `select id, name, body, version from user_letter_templates
      where id = $1 and organization_id = $2`,
    [input.templateId, organizationId],
  );
  const template = rows[0] as
    | { id: string; name: string; body: string; version: number }
    | undefined;
  if (!template) throw new CasesError(404, "Nie znaleziono szablonu.");
  const rendered = renderTemplate(template.body, strData(input.data));
  if (rendered.missing.length > 0) {
    throw new CasesError(
      422,
      `Uzupełnij zmienne szablonu: ${rendered.missing.join(", ")}.`,
    );
  }
  const recipient = (input.recipient ?? "").trim();
  if (!recipient) throw new CasesError(400, "Podaj adresata pisma.");
  const channel = ["email", "e-delivery", "post", "manual"].includes(input.channel ?? "")
    ? (input.channel as string)
    : "manual";
  const draft = await createDraftMessage(pool, organizationId, actorUserId, {
    caseId: input.caseId || null,
    channel,
    recipient,
    subject: (input.subject ?? "").trim() || template.name,
    body: rendered.text,
  });
  return {
    template: { id: template.id, name: template.name, version: template.version },
    rendered: rendered.text,
    draft,
  };
}

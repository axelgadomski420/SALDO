import type { Pool } from "pg";
import {
  allowanceEstimate,
  appealDeadline,
  benefitEligibility,
  buildZusLetter,
  compareRetirementAges,
  estimatePension,
  parseDecisionText,
  summarizeInsuranceHistory,
  ZUS_LETTER_KINDS,
  ZUS_PARAMS,
  type BenefitKind,
  type ZusLetterKind,
  type ZusPeriodKind,
  type ZusSex,
} from "../../domain/personal-zus.ts";
import { appendAudit } from "../audit.ts";
import { addDeadline, createCase, createDraftMessage } from "../cases/service.ts";
import { getDocumentStorage } from "../documents/storage.ts";

/**
 * C3 ZUS obywatela. eZUS has no public API for a citizen: SALDO works
 * only on user-provided data, prepares applications as cases +
 * MAILBOX drafts with the official path, and never marks anything
 * sent without real confirmation registered by the user.
 */

export class PersonalZusError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "PersonalZusError";
    this.status = status;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD_KINDS: ZusPeriodKind[] = [
  "employment", "self_employment", "mandate", "unemployment",
  "childcare", "education", "military", "other_contributory",
  "non_contributory", "gap",
];
const BENEFITS: BenefitKind[] = [
  "sickness", "maternity", "care", "child800", "disability_pension",
];

const minor = (value: unknown): number => {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
};
const num = (value: unknown, fallback = 0): number => {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
};

async function audit(
  pool: Pool, organizationId: string, actor: string,
  action: string, subject: string,
): Promise<void> {
  const client = await pool.connect();
  try {
    await appendAudit(client, {
      organizationId, actor, action, subject,
      occurredAt: new Date().toISOString(), details: {},
    });
  } finally {
    client.release();
  }
}

function todayWarsaw(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" })
    .format(new Date());
}

export async function getPersonalZus(pool: Pool, organizationId: string) {
  const profile = await pool.query(
    `select * from zus_profiles where organization_id = $1`, [organizationId],
  );
  const periods = await pool.query(
    `select id, kind, start_date::text as start_date,
            end_date::text as end_date, payer_name, document_id, source, note
       from zus_periods where organization_id = $1 order by start_date`,
    [organizationId],
  );
  const contributions = await pool.query(
    `select id, year, base_minor, pension_contribution_minor, estimated, source
       from zus_contributions where organization_id = $1 order by year`,
    [organizationId],
  );
  const decisions = await pool.query(
    `select id, kind, reference, decision_date::text as decision_date,
            delivery_date::text as delivery_date, delivery_confirmed,
            appeal_deadline::text as appeal_deadline, analysis, case_id,
            document_id, created_at
       from zus_decisions where organization_id = $1
      order by created_at desc limit 50`,
    [organizationId],
  );
  const estimates = await pool.query(
    `select id, input, result, created_at from zus_estimates
      where organization_id = $1 order by created_at desc limit 10`,
    [organizationId],
  );
  const documents = await pool.query(
    `select id, evidence_id, original_filename from documents
      where organization_id = $1 order by received_at desc limit 50`,
    [organizationId],
  );
  const history = summarizeInsuranceHistory(
    periods.rows.map((r) => ({
      kind: r.kind as ZusPeriodKind,
      startDate: r.start_date,
      endDate: r.end_date,
      payerName: r.payer_name,
      hasDocument: Boolean(r.document_id),
    })),
    todayWarsaw(),
  );
  return {
    profile: profile.rows[0] ?? null,
    periods: periods.rows,
    contributions: contributions.rows,
    decisions: decisions.rows,
    estimates: estimates.rows,
    documents: documents.rows,
    history,
    params: {
      retirementAge: ZUS_PARAMS.retirementAge,
      minimumPensionMinor2026: ZUS_PARAMS.minimumPensionMinor2026,
      accountValorizationBps2026: ZUS_PARAMS.accountValorizationBps2026,
    },
    benefits: BENEFITS.map((kind) => benefitEligibility({ kind })),
  };
}

export async function upsertZusProfile(
  pool: Pool, organizationId: string, userId: string,
  input: Record<string, unknown>,
) {
  const sex = input.sex === "female" || input.sex === "male" ? input.sex : null;
  const birthDate = typeof input.birthDate === "string" && DATE.test(input.birthDate)
    ? input.birthDate : null;
  const capitalAsOf = typeof input.capitalAsOf === "string" && DATE.test(input.capitalAsOf)
    ? input.capitalAsOf : null;
  const { rows } = await pool.query(
    `insert into zus_profiles (organization_id, sex, birth_date,
       account_capital_minor, initial_capital_minor, subaccount_minor,
       capital_as_of, capital_source)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     on conflict (organization_id) do update set
       sex = excluded.sex, birth_date = excluded.birth_date,
       account_capital_minor = excluded.account_capital_minor,
       initial_capital_minor = excluded.initial_capital_minor,
       subaccount_minor = excluded.subaccount_minor,
       capital_as_of = excluded.capital_as_of,
       capital_source = excluded.capital_source,
       updated_at = now()
     returning *`,
    [
      organizationId, sex, birthDate,
      minor(input.accountCapitalMinor), minor(input.initialCapitalMinor),
      minor(input.subaccountMinor), capitalAsOf,
      typeof input.capitalSource === "string" ? input.capitalSource.slice(0, 200) : null,
    ],
  );
  await audit(pool, organizationId, userId, "zus.profile_saved", rows[0].id);
  return rows[0];
}

export async function addZusPeriod(
  pool: Pool, organizationId: string, userId: string,
  input: Record<string, unknown>,
) {
  const kind = PERIOD_KINDS.includes(input.kind as ZusPeriodKind)
    ? (input.kind as ZusPeriodKind) : null;
  const startDate = typeof input.startDate === "string" ? input.startDate : "";
  const endDate = typeof input.endDate === "string" && input.endDate
    ? input.endDate : null;
  if (!kind || !DATE.test(startDate) || (endDate !== null && !DATE.test(endDate))) {
    throw new PersonalZusError(400, "Podaj rodzaj okresu i daty w formacie RRRR-MM-DD.");
  }
  if (endDate !== null && endDate < startDate) {
    throw new PersonalZusError(400, "Data końca okresu nie może być przed datą początku.");
  }
  const documentId = typeof input.documentId === "string" && UUID.test(input.documentId)
    ? input.documentId : null;
  if (documentId) {
    const doc = await pool.query(
      `select id from documents where id = $1 and organization_id = $2`,
      [documentId, organizationId],
    );
    if (!doc.rows[0]) throw new PersonalZusError(404, "Nie znaleziono dokumentu.");
  }
  const { rows } = await pool.query(
    `insert into zus_periods (organization_id, kind, start_date, end_date,
       payer_name, document_id, source, note, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     returning id, kind, start_date::text as start_date,
               end_date::text as end_date, payer_name, source`,
    [
      organizationId, kind, startDate, endDate,
      typeof input.payerName === "string" ? input.payerName.slice(0, 200) : null,
      documentId,
      documentId ? "document" : "manual",
      typeof input.note === "string" ? input.note.slice(0, 500) : null,
      userId,
    ],
  );
  await audit(pool, organizationId, userId, "zus.period_added", rows[0].id);
  return rows[0];
}

export async function addZusContribution(
  pool: Pool, organizationId: string, userId: string,
  input: Record<string, unknown>,
) {
  const year = Math.floor(num(input.year));
  if (year < 1999 || year > 2100) {
    throw new PersonalZusError(400, "Podaj rok składek (od 1999).");
  }
  const { rows } = await pool.query(
    `insert into zus_contributions (organization_id, year, base_minor,
       pension_contribution_minor, estimated, source)
     values ($1, $2, $3, $4, false, 'manual')
     on conflict (organization_id, year, source) do update set
       base_minor = excluded.base_minor,
       pension_contribution_minor = excluded.pension_contribution_minor
     returning id, year, base_minor, pension_contribution_minor, estimated, source`,
    [organizationId, year, minor(input.baseMinor), minor(input.pensionContributionMinor)],
  );
  await audit(pool, organizationId, userId, "zus.contribution_saved", rows[0].id);
  return rows[0];
}

/**
 * Import z PIT-11 (moduł C2) wyłącznie za wyraźną zgodą użytkownika.
 * Składka emerytalna z PIT-11 nie jest rozdzielona, więc szacujemy ją
 * jako 19,52% przychodu z limitem rocznej podstawy i oznaczamy
 * `estimated` — nigdy jako daną z ZUS.
 */
export async function importZusFromPit11(
  pool: Pool, organizationId: string, userId: string, consent: unknown,
) {
  if (consent !== true) {
    throw new PersonalZusError(
      422,
      "Import z PIT-11 wymaga wyraźnej zgody użytkownika (consent: true).",
    );
  }
  const { rows } = await pool.query(
    `select r.tax_year, s.payer_name, s.revenue_minor, s.document_id
       from personal_income_sources s
       join personal_tax_returns r on r.id = s.return_id
      where s.organization_id = $1 and s.confirmed
        and s.kind in ('employment', 'mandate')
      order by r.tax_year`,
    [organizationId],
  );
  if (rows.length === 0) {
    throw new PersonalZusError(
      422,
      "Brak potwierdzonych źródeł PIT-11 do importu — dodaj je w module PIT osoby prywatnej.",
    );
  }
  const byYear = new Map<number, number>();
  let periodsCreated = 0;
  for (const row of rows) {
    const year = Number(row.tax_year);
    byYear.set(year, (byYear.get(year) ?? 0) + Number(row.revenue_minor));
    const inserted = await pool.query(
      `insert into zus_periods (organization_id, kind, start_date, end_date,
         payer_name, document_id, source, note, created_by)
       select $1, 'employment', $2::date, $3::date, $4, $5, 'pit11',
              'Okres roczny z PIT-11 — dokładne daty zatrudnienia potwierdź dokumentem', $6
        where not exists (
          select 1 from zus_periods
           where organization_id = $1 and source = 'pit11'
             and start_date = $2::date
             and coalesce(payer_name, '') = coalesce($4, ''))
       returning id`,
      [
        organizationId, `${year}-01-01`, `${year}-12-31`,
        row.payer_name ?? null, row.document_id ?? null, userId,
      ],
    );
    periodsCreated += inserted.rows.length;
  }
  for (const [year, revenue] of byYear) {
    const base = Math.min(revenue, ZUS_PARAMS.annualBaseCapMinor2026);
    const contribution = Math.round(
      (base * ZUS_PARAMS.pensionContributionBps) / 10000,
    );
    await pool.query(
      `insert into zus_contributions (organization_id, year, base_minor,
         pension_contribution_minor, estimated, source)
       values ($1, $2, $3, $4, true, 'pit11')
       on conflict (organization_id, year, source) do update set
         base_minor = excluded.base_minor,
         pension_contribution_minor = excluded.pension_contribution_minor,
         estimated = true`,
      [organizationId, year, base, contribution],
    );
  }
  await audit(pool, organizationId, userId, "zus.imported_pit11", organizationId);
  return {
    periodsCreated,
    years: [...byYear.keys()].sort(),
    note: "Składki emerytalne oszacowano jako 19,52% przychodu z PIT-11 (limit rocznej podstawy) i oznaczono jako szacunek.",
  };
}

export async function runPensionEstimate(
  pool: Pool, organizationId: string, userId: string,
  input: Record<string, unknown>,
) {
  const sex: ZusSex = input.sex === "male" ? "male" : "female";
  const estimateInput = {
    sex,
    currentAgeYears: Math.floor(num(input.currentAgeYears)),
    accountCapitalMinor: minor(input.accountCapitalMinor),
    initialCapitalMinor: minor(input.initialCapitalMinor),
    subaccountMinor: minor(input.subaccountMinor),
    futureMonthlyGrossMinor: minor(input.futureMonthlyGrossMinor),
    valorizationBps: Math.floor(num(input.valorizationBps, 10400)),
    tenureYearsNow: num(input.tenureYearsNow),
  };
  if (estimateInput.currentAgeYears < 18 || estimateInput.currentAgeYears > 75) {
    throw new PersonalZusError(400, "Podaj obecny wiek (18–75 lat).");
  }
  if (estimateInput.valorizationBps < 10000 || estimateInput.valorizationBps > 12000) {
    throw new PersonalZusError(400, "Scenariusz waloryzacji: 100–120% rocznie.");
  }
  const comparison = compareRetirementAges(estimateInput);
  const primary = input.retireAgeYears !== undefined
    ? estimatePension({
        ...estimateInput,
        retireAgeYears: Math.floor(num(input.retireAgeYears)),
      })
    : comparison[0];
  const result = { primary, comparison };
  const { rows } = await pool.query(
    `insert into zus_estimates (organization_id, input, result, created_by)
     values ($1, $2, $3, $4) returning id, created_at`,
    [organizationId, JSON.stringify(estimateInput), JSON.stringify(result), userId],
  );
  await audit(pool, organizationId, userId, "zus.estimate_run", rows[0].id);
  return { id: rows[0].id, ...result };
}

export function checkBenefit(input: Record<string, unknown>) {
  const kind = BENEFITS.includes(input.kind as BenefitKind)
    ? (input.kind as BenefitKind) : null;
  if (!kind) throw new PersonalZusError(400, "Wybierz rodzaj świadczenia.");
  const eligibility = benefitEligibility({
    kind,
    sicknessInsuranceMonths: input.sicknessInsuranceMonths !== undefined
      ? num(input.sicknessInsuranceMonths) : undefined,
    voluntarySickness: input.voluntarySickness === true,
    childAgeYears: input.childAgeYears !== undefined
      ? num(input.childAgeYears) : undefined,
    ageAtDisability: input.ageAtDisability !== undefined
      ? num(input.ageAtDisability) : undefined,
    tenureYears: input.tenureYears !== undefined
      ? num(input.tenureYears) : undefined,
  });
  const allowance = kind === "sickness" || kind === "maternity" || kind === "care"
    ? allowanceEstimate({
        kind,
        averageMonthlyGrossMinor: minor(input.averageMonthlyGrossMinor),
        days: Math.floor(num(input.days, 30)),
        rateBps: input.rateBps !== undefined
          ? Math.floor(num(input.rateBps)) : undefined,
      })
    : null;
  return { eligibility, allowance };
}

export async function createZusLetter(
  pool: Pool, organizationId: string, userId: string,
  input: Record<string, unknown>,
) {
  const kind = ZUS_LETTER_KINDS.includes(input.kind as ZusLetterKind)
    ? (input.kind as ZusLetterKind) : null;
  if (!kind) throw new PersonalZusError(400, "Wybierz rodzaj pisma do ZUS.");
  const personName = typeof input.personName === "string" ? input.personName : "";
  if (personName.trim().length < 3) {
    throw new PersonalZusError(400, "Podaj imię i nazwisko wnioskodawcy.");
  }
  const deliveryDate = typeof input.deliveryDate === "string" && DATE.test(input.deliveryDate)
    ? input.deliveryDate : undefined;
  const letter = buildZusLetter(kind, {
    personName,
    branch: typeof input.branch === "string" ? input.branch : undefined,
    justification: typeof input.justification === "string"
      ? input.justification : undefined,
    decisionReference: typeof input.decisionReference === "string"
      ? input.decisionReference : undefined,
    decisionDate: typeof input.decisionDate === "string"
      ? input.decisionDate : undefined,
    deliveryDate,
  });
  const created = await createCase(pool, organizationId, userId, {
    title: letter.subject,
    category: "zus",
    institution: typeof input.branch === "string" && input.branch.trim()
      ? input.branch.trim() : "Zakład Ubezpieczeń Społecznych",
    institutionKind: "zus",
    summary: `${letter.legalBasis} ${letter.officialPath}`,
    priority: kind === "appeal" ? "high" : "normal",
  });
  const draft = await createDraftMessage(pool, organizationId, userId, {
    caseId: created.id,
    channel: "manual",
    recipient: typeof input.branch === "string" && input.branch.trim()
      ? input.branch.trim() : "Zakład Ubezpieczeń Społecznych",
    subject: letter.subject,
    body: letter.body,
  });
  let deadline = null;
  if (kind === "appeal" && deliveryDate) {
    deadline = await addDeadline(pool, organizationId, userId, created.id, {
      title: "Termin wniesienia odwołania od decyzji ZUS (miesiąc od doręczenia)",
      dueDate: appealDeadline(deliveryDate),
      kind: input.deliveryConfirmed === true ? "statutory" : "predicted",
      source: input.deliveryConfirmed === true
        ? "data doręczenia potwierdzona przez użytkownika; art. 477^9 KPC"
        : "data doręczenia niepotwierdzona — termin przewidywany, potwierdź datę doręczenia",
    });
  }
  await audit(pool, organizationId, userId, "zus.letter_prepared", created.id);
  return { case: created, draft, letter, deadline };
}

export async function registerZusDecision(
  pool: Pool, organizationId: string, userId: string,
  input: Record<string, unknown>,
) {
  let text = typeof input.text === "string" ? input.text : "";
  const documentId = typeof input.documentId === "string" && UUID.test(input.documentId)
    ? input.documentId : null;
  if (documentId) {
    const { rows } = await pool.query(
      `select d.id, d.mime_type, d.storage_key, e.raw_text
         from documents d
         left join document_extractions e on e.document_id = d.id
        where d.id = $1 and d.organization_id = $2`,
      [documentId, organizationId],
    );
    if (!rows[0]) throw new PersonalZusError(404, "Nie znaleziono dokumentu.");
    text = rows[0].raw_text ?? text;
    if (!text && /xml|text/.test(rows[0].mime_type ?? "")) {
      const bytes = await getDocumentStorage()
        .get(rows[0].storage_key)
        .catch(() => null);
      if (bytes) text = bytes.subarray(0, 200_000).toString("utf8");
    }
  }
  const analysis = parseDecisionText(text);
  const decisionDate = typeof input.decisionDate === "string" && DATE.test(input.decisionDate)
    ? input.decisionDate : analysis.decisionDate;
  const deliveryDate = typeof input.deliveryDate === "string" && DATE.test(input.deliveryDate)
    ? input.deliveryDate : null;
  const deliveryConfirmed = input.deliveryConfirmed === true;
  const reference = typeof input.reference === "string" && input.reference.trim()
    ? input.reference.trim().slice(0, 100) : analysis.reference;
  const deadlineDate = deliveryDate ? appealDeadline(deliveryDate) : null;

  const created = await createCase(pool, organizationId, userId, {
    title: `Decyzja ZUS${reference ? ` ${reference}` : ""} — analiza i termin odwołania`,
    category: "zus",
    institution: "Zakład Ubezpieczeń Społecznych",
    institutionKind: "zus",
    summary: analysis.hasAppealInstruction
      ? "W dokumencie wykryto pouczenie o odwołaniu do sądu pracy i ubezpieczeń społecznych."
      : "Nie wykryto pouczenia o odwołaniu — zweryfikuj treść decyzji ręcznie.",
    priority: "high",
  });
  let deadline = null;
  if (deadlineDate) {
    deadline = await addDeadline(pool, organizationId, userId, created.id, {
      title: "Termin wniesienia odwołania od decyzji ZUS (miesiąc od doręczenia)",
      dueDate: deadlineDate,
      kind: deliveryConfirmed ? "statutory" : "predicted",
      source: deliveryConfirmed
        ? "data doręczenia potwierdzona przez użytkownika; art. 477^9 KPC"
        : "data doręczenia niepotwierdzona — termin przewidywany, potwierdź datę doręczenia",
    });
  }
  const { rows } = await pool.query(
    `insert into zus_decisions (organization_id, kind, reference,
       decision_date, delivery_date, delivery_confirmed, appeal_deadline,
       analysis, document_id, case_id, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     returning id, kind, reference,
               decision_date::text as decision_date,
               delivery_date::text as delivery_date, delivery_confirmed,
               appeal_deadline::text as appeal_deadline, case_id`,
    [
      organizationId, analysis.kind, reference, decisionDate, deliveryDate,
      deliveryConfirmed, deadlineDate, JSON.stringify(analysis),
      documentId, created.id, userId,
    ],
  );
  await audit(pool, organizationId, userId, "zus.decision_registered", rows[0].id);
  return { decision: rows[0], analysis, case: created, deadline };
}

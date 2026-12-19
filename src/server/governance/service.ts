import type { Pool, PoolClient } from "pg";
import {
  CRBR_SUBJECTS,
  GOVERNANCE_BODY_LABELS_PL,
  KRS_FILING_SUBJECTS,
  RESOLUTION_SUBJECT_LABELS_PL,
  companyAnnualObligations,
  crbrObligation,
  evaluateVote,
  foundationAnnualObligations,
  fsFileObligation,
  krsChangeObligation,
  summarizeFoundationActivity,
  summarizeShareCapital,
  termAlerts,
  volunteerNeedsWrittenAgreement,
  type FoundationActivityKind,
  type GovernanceBodyKind,
  type GovernanceObligationDraft,
  type ResolutionSubjectKind,
} from "@/domain/governance";
import { appendAudit } from "@/server/audit";

/**
 * SALDO GOVERNANCE service (COMPANY + FOUNDATION). Registers of
 * bodies/terms/shareholders/meetings/resolutions, deadline calendar
 * with typed deadlines, statute versions, foundation activity
 * separation from posted journal lines, volunteers, conflicts,
 * shareholder loans. Adopted resolutions create obligations and
 * command tasks (KRS/CRBR/financial-statement filing); filing itself
 * is manual and only the user marks it done, with evidence.
 * Representation comes from IDENTITY/KRS snapshots (read-only here).
 */

export class GovernanceError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Row = Record<string, unknown>;

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function dateOrNull(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "string" && value) return value.slice(0, 10);
  return null;
}

export async function inTransaction<T>(
  pool: Pool,
  run: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await run(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function audit(
  client: PoolClient,
  organizationId: string,
  actorUserId: string,
  action: string,
  subject: string,
  details: Record<string, string> = {},
): Promise<void> {
  await appendAudit(client, {
    organizationId, actor: actorUserId,
    occurredAt: new Date().toISOString(), action, subject, details,
  });
}

export async function orgKind(
  client: Pool | PoolClient,
  organizationId: string,
): Promise<{ kind: string; legalName: string }> {
  const { rows } = await client.query(
    `select kind, legal_name from organizations where id = $1`,
    [organizationId],
  );
  const row = rows[0] as Row | undefined;
  if (!row) throw new GovernanceError(404, "Organizacja nie istnieje.");
  return { kind: row.kind as string, legalName: row.legal_name as string };
}

export function assertGovernanceKind(kind: string): "company" | "ngo" {
  if (kind !== "company" && kind !== "ngo") {
    throw new GovernanceError(
      422,
      "Governance dotyczy profili COMPANY (sp. z o.o.) i FOUNDATION (fundacja); ten profil go nie używa.",
    );
  }
  return kind;
}

async function assertDocument(
  client: PoolClient,
  organizationId: string,
  documentId: string | null,
): Promise<void> {
  if (!documentId) return;
  const { rows } = await client.query(
    `select id from documents where id = $1 and organization_id = $2`,
    [documentId, organizationId],
  );
  if (!rows[0]) {
    throw new GovernanceError(422, "Dokument dowodowy nie należy do tej organizacji.");
  }
}

export async function ensureProfile(
  client: PoolClient,
  organizationId: string,
  actorUserId: string,
): Promise<Row> {
  const { rows } = await client.query(
    `insert into governance_profiles (organization_id, created_by)
     values ($1, $2)
     on conflict (organization_id) do update set organization_id = excluded.organization_id
     returning *`,
    [organizationId, actorUserId],
  );
  return rows[0] as Row;
}

export async function upsertObligation(
  client: PoolClient,
  organizationId: string,
  actorUserId: string,
  draft: GovernanceObligationDraft,
  sourceResolutionId: string | null,
): Promise<string> {
  const { rows } = await client.query(
    `insert into governance_obligations
       (organization_id, kind, title, due_date, deadline_kind, legal_basis,
        fiscal_year, source_resolution_id, dedupe_key, created_by)
     values ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10)
     on conflict (organization_id, dedupe_key) do update set
       due_date = case when governance_obligations.status = 'open'
         then excluded.due_date else governance_obligations.due_date end,
       title = excluded.title,
       legal_basis = excluded.legal_basis,
       source_resolution_id = coalesce(
         governance_obligations.source_resolution_id, excluded.source_resolution_id),
       updated_at = now()
     returning id`,
    [
      organizationId, draft.kind, draft.title, draft.dueDate,
      draft.deadlineKind, draft.legalBasis, draft.fiscalYear,
      sourceResolutionId, draft.dedupeKey, actorUserId,
    ],
  );
  return (rows[0] as Row).id as string;
}

async function createTask(
  client: PoolClient,
  organizationId: string,
  actorUserId: string,
  title: string,
  detail: string,
  dueDate: string,
): Promise<void> {
  const existing = await client.query(
    `select id from command_tasks
      where organization_id = $1 and title = $2 and status in ('pending','in_progress')`,
    [organizationId, title],
  );
  if (existing.rows[0]) return;
  await client.query(
    `insert into command_tasks
       (organization_id, title, detail, due_date, source, created_by)
     values ($1,$2,$3,$4::date,'governance',$5)`,
    [organizationId, title, detail, dueDate, actorUserId],
  );
}

/** Annual calendar for the current and previous fiscal year. */
async function ensureAnnualCalendar(
  client: PoolClient,
  organizationId: string,
  actorUserId: string,
  kind: "company" | "ngo",
  profile: Row,
  asOf: string,
): Promise<void> {
  const currentYear = Number(asOf.slice(0, 4));
  for (const fiscalYear of [currentYear - 1, currentYear]) {
    const drafts = kind === "company"
      ? companyAnnualObligations(
          fiscalYear,
          Number(profile.fiscal_year_end_month ?? 12),
          Number(profile.fiscal_year_end_day ?? 31),
        )
      : foundationAnnualObligations(
          fiscalYear,
          profile.opp_status as string,
          (profile.supervising_minister as string | null) ?? null,
        );
    for (const draft of drafts) {
      await upsertObligation(client, organizationId, actorUserId, draft, null);
    }
  }
}

function mapObligation(row: Row, asOf: string) {
  const dueDate = dateOrNull(row.due_date) as string;
  const status = row.status as string;
  return {
    id: row.id as string,
    kind: row.kind as string,
    title: row.title as string,
    dueDate,
    deadlineKind: row.deadline_kind as string,
    legalBasis: (row.legal_basis as string | null) ?? null,
    fiscalYear: row.fiscal_year === null ? null : Number(row.fiscal_year),
    status,
    overdue: status === "open" && dueDate < asOf,
    daysLeft: Math.round(
      (Date.parse(`${dueDate}T00:00:00Z`) - Date.parse(`${asOf}T00:00:00Z`)) / 86400000),
    sourceResolutionId: (row.source_resolution_id as string | null) ?? null,
    evidenceId: (row.evidence_id as string | null) ?? null,
    completionNote: (row.completion_note as string | null) ?? null,
  };
}

export async function getGovernance(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  asOf: string = today(),
) {
  const { kind, legalName } = await orgKind(pool, organizationId);
  const govKind = assertGovernanceKind(kind);
  return inTransaction(pool, async (client) => {
    const profile = await ensureProfile(client, organizationId, actorUserId);
    await ensureAnnualCalendar(client, organizationId, actorUserId, govKind, profile, asOf);

    const bodies = await client.query(
      `select * from governance_bodies where organization_id = $1 order by kind, name`,
      [organizationId]);
    const members = await client.query(
      `select m.*, b.kind as body_kind, b.name as body_name
         from governance_members m
         join governance_bodies b on b.id = m.body_id
        where m.organization_id = $1 order by m.status, m.term_end nulls last`,
      [organizationId]);
    const shareholders = await client.query(
      `select * from governance_shareholders where organization_id = $1
        order by status, shares_count desc`,
      [organizationId]);
    const meetings = await client.query(
      `select mt.*, d.evidence_id as protocol_evidence_id
         from governance_meetings mt
         left join documents d on d.id = mt.protocol_document_id
        where mt.organization_id = $1 order by mt.meeting_date desc limit 50`,
      [organizationId]);
    const resolutions = await client.query(
      `select r.*, d.evidence_id
         from governance_resolutions r
         left join documents d on d.id = r.document_id
        where r.organization_id = $1
        order by r.adopted_date desc nulls first, r.created_at desc limit 100`,
      [organizationId]);
    const obligations = await client.query(
      `select o.*, d.evidence_id
         from governance_obligations o
         left join documents d on d.id = o.evidence_document_id
        where o.organization_id = $1
        order by o.status, o.due_date limit 100`,
      [organizationId]);
    const statutes = await client.query(
      `select s.*, d.evidence_id
         from governance_statute_versions s
         left join documents d on d.id = s.document_id
        where s.organization_id = $1 order by s.version desc`,
      [organizationId]);
    const volunteers = await client.query(
      `select * from governance_volunteers where organization_id = $1
        order by status, start_date desc`,
      [organizationId]);
    const conflicts = await client.query(
      `select * from governance_conflicts where organization_id = $1
        order by status, declared_date desc`,
      [organizationId]);
    const loans = await client.query(
      `select * from governance_shareholder_loans where organization_id = $1
        order by status, due_date nulls last`,
      [organizationId]);
    const representation = await client.query(
      `select source, krs_number, entity_name, legal_form, body_name,
              representation_method, members, prokurenci, extract_date, fetched_at
         from representation_snapshots where organization_id = $1
        order by fetched_at desc limit 1`,
      [organizationId]);

    const memberRows = (members.rows as Row[]).map((row) => ({
      id: row.id as string,
      bodyId: row.body_id as string,
      bodyKind: row.body_kind as string,
      bodyName: row.body_name as string,
      personName: row.person_name as string,
      role: row.role as string,
      termStart: dateOrNull(row.term_start) as string,
      termEnd: dateOrNull(row.term_end),
      status: row.status as string,
      source: row.source as string,
    }));
    const alerts = termAlerts(memberRows, asOf);
    const shareholderRows = (shareholders.rows as Row[]).map((row) => ({
      id: row.id as string,
      name: row.name as string,
      sharesCount: Number(row.shares_count),
      shareValueMinor: Number(row.share_value_minor),
      votesPerShare: Number(row.votes_per_share),
      acquiredDate: dateOrNull(row.acquired_date),
      status: row.status as string,
    }));
    const capital = summarizeShareCapital(
      shareholderRows,
      profile.share_capital_minor === null
        ? null : Number(profile.share_capital_minor),
    );
    const obligationRows = (obligations.rows as Row[]).map(
      (row) => mapObligation(row, asOf));
    const volunteerRows = (volunteers.rows as Row[]).map((row) => ({
      id: row.id as string,
      fullName: row.full_name as string,
      scope: row.scope as string,
      startDate: dateOrNull(row.start_date) as string,
      endDate: dateOrNull(row.end_date),
      writtenAgreement: row.written_agreement as boolean,
      status: row.status as string,
      needsWrittenAgreement: volunteerNeedsWrittenAgreement({
        id: row.id as string,
        fullName: row.full_name as string,
        startDate: dateOrNull(row.start_date) as string,
        endDate: dateOrNull(row.end_date),
        writtenAgreement: row.written_agreement as boolean,
        status: row.status as string,
      }, asOf),
    }));

    let activity = null;
    let donationsSummary = null;
    if (govKind === "ngo") {
      const mappings = await client.query(
        `select account_code, activity_kind from governance_activity_accounts
          where organization_id = $1`,
        [organizationId]);
      const mapping = new Map<string, FoundationActivityKind>(
        (mappings.rows as Row[]).map((row) => [
          row.account_code as string,
          row.activity_kind as FoundationActivityKind,
        ]));
      const year = asOf.slice(0, 4);
      const lines = await client.query(
        `select l.account_code,
                sum(l.debit_minor)::bigint as debit_minor,
                sum(l.credit_minor)::bigint as credit_minor
           from journal_lines l
           join journal_entries e on e.id = l.entry_id
          where l.organization_id = $1 and e.status = 'posted'
            and e.period like $2
          group by l.account_code`,
        [organizationId, `${year}-%`]);
      activity = {
        year: Number(year),
        mappings: [...mapping.entries()].map(([accountCode, activityKind]) => ({
          accountCode, activityKind,
        })),
        summary: summarizeFoundationActivity(
          (lines.rows as Row[]).map((row) => ({
            accountCode: row.account_code as string,
            debitMinor: Number(row.debit_minor),
            creditMinor: Number(row.credit_minor),
          })),
          mapping,
        ),
        notePl: "Rozdzielenie liczone z zaksięgowanych zapisów bieżącego roku wg mapowania kont; konta przychodowe/kosztowe bez mapowania są wykazane jawnie, nie przypisywane automatycznie.",
      };
      const donations = await client.query(
        `select count(*)::int as count,
                coalesce(sum(amount_minor),0)::bigint as total_minor,
                coalesce(sum(amount_minor) filter (where restricted),0)::bigint as restricted_minor
           from donations
          where organization_id = $1 and extract(year from donation_date) = $2`,
        [organizationId, Number(year)]);
      const d = donations.rows[0] as Row;
      donationsSummary = {
        year: Number(year),
        count: Number(d.count),
        totalMinor: Number(d.total_minor),
        restrictedMinor: Number(d.restricted_minor),
        oppStatus: profile.opp_status as string,
        notePl: profile.opp_status === "opp"
          ? "Status OPP zadeklarowany przez użytkownika; środki z 1,5% rozliczaj w sprawozdaniu OPP do 15 lipca, a darowizny celowe pozostają za Grant Firewall."
          : "Status OPP niepotwierdzony w rejestrze; bez statusu OPP fundacja nie otrzymuje 1,5% podatku.",
      };
    }

    const rep = representation.rows[0] as Row | undefined;
    return {
      profileKind: govKind === "company" ? "COMPANY" : "FOUNDATION",
      legalName,
      asOf,
      profile: {
        fiscalYearEndMonth: Number(profile.fiscal_year_end_month),
        fiscalYearEndDay: Number(profile.fiscal_year_end_day),
        shareCapitalMinor: profile.share_capital_minor === null
          ? null : Number(profile.share_capital_minor),
        meetingQuorumBps: profile.meeting_quorum_bps === null
          ? null : Number(profile.meeting_quorum_bps),
        bodyQuorumBps: profile.body_quorum_bps === null
          ? null : Number(profile.body_quorum_bps),
        majorityBps: Number(profile.majority_bps),
        supervisingMinister: (profile.supervising_minister as string | null) ?? null,
        oppStatus: profile.opp_status as string,
        oppSince: dateOrNull(profile.opp_since),
      },
      bodyKinds: Object.entries(GOVERNANCE_BODY_LABELS_PL).map(
        ([id, labelPl]) => ({ id, labelPl })),
      subjectKinds: Object.entries(RESOLUTION_SUBJECT_LABELS_PL).map(
        ([id, labelPl]) => ({ id, labelPl })),
      bodies: (bodies.rows as Row[]).map((row) => ({
        id: row.id as string,
        kind: row.kind as string,
        kindLabel: GOVERNANCE_BODY_LABELS_PL[row.kind as GovernanceBodyKind],
        name: row.name as string,
        termYears: row.term_years === null ? null : Number(row.term_years),
      })),
      members: memberRows,
      termAlerts: alerts,
      shareholders: shareholderRows,
      capital,
      meetings: (meetings.rows as Row[]).map((row) => ({
        id: row.id as string,
        bodyKind: row.body_kind as string,
        kind: row.kind as string,
        title: row.title as string,
        meetingDate: dateOrNull(row.meeting_date) as string,
        agenda: (row.agenda as string | null) ?? null,
        status: row.status as string,
        protocolEvidenceId: (row.protocol_evidence_id as string | null) ?? null,
        protocolText: (row.protocol_text as string | null) ?? null,
      })),
      resolutions: (resolutions.rows as Row[]).map((row) => ({
        id: row.id as string,
        meetingId: (row.meeting_id as string | null) ?? null,
        bodyKind: row.body_kind as string,
        number: row.number as string,
        title: row.title as string,
        subjectKind: row.subject_kind as string,
        subjectLabel: RESOLUTION_SUBJECT_LABELS_PL[row.subject_kind as ResolutionSubjectKind],
        fiscalYear: row.fiscal_year === null ? null : Number(row.fiscal_year),
        adoptedDate: dateOrNull(row.adopted_date),
        status: row.status as string,
        votesFor: Number(row.votes_for),
        votesAgainst: Number(row.votes_against),
        votesAbstain: Number(row.votes_abstain),
        totalVotes: row.total_votes === null ? null : Number(row.total_votes),
        quorumMet: (row.quorum_met as boolean | null) ?? null,
        majorityMet: (row.majority_met as boolean | null) ?? null,
        evidenceId: (row.evidence_id as string | null) ?? null,
      })),
      obligations: obligationRows,
      overdueObligations: obligationRows.filter((o) => o.overdue),
      upcomingObligations: obligationRows.filter(
        (o) => o.status === "open" && !o.overdue && o.daysLeft <= 90),
      statutes: (statutes.rows as Row[]).map((row) => ({
        id: row.id as string,
        version: Number(row.version),
        effectiveFrom: dateOrNull(row.effective_from) as string,
        goals: (row.goals as string | null) ?? null,
        activityUnpaid: row.activity_unpaid as boolean,
        activityPaid: row.activity_paid as boolean,
        activityBusiness: row.activity_business as boolean,
        evidenceId: (row.evidence_id as string | null) ?? null,
      })),
      activity,
      donationsSummary,
      volunteers: volunteerRows,
      conflicts: (conflicts.rows as Row[]).map((row) => ({
        id: row.id as string,
        personName: row.person_name as string,
        description: row.description as string,
        declaredDate: dateOrNull(row.declared_date) as string,
        status: row.status as string,
        mitigation: (row.mitigation as string | null) ?? null,
      })),
      loans: (loans.rows as Row[]).map((row) => ({
        id: row.id as string,
        shareholderName: row.shareholder_name as string,
        direction: row.direction as string,
        principalMinor: Number(row.principal_minor),
        balanceMinor: Number(row.balance_minor),
        interestRateBps: row.interest_rate_bps === null
          ? null : Number(row.interest_rate_bps),
        startDate: dateOrNull(row.start_date) as string,
        dueDate: dateOrNull(row.due_date),
        status: row.status as string,
      })),
      representation: rep ? {
        source: rep.source as string,
        krsNumber: (rep.krs_number as string | null) ?? null,
        entityName: (rep.entity_name as string | null) ?? null,
        bodyName: (rep.body_name as string | null) ?? null,
        representationMethod: (rep.representation_method as string | null) ?? null,
        members: rep.members,
        prokurenci: rep.prokurenci,
        extractDate: dateOrNull(rep.extract_date),
        notePl: "Reprezentacja z IDENTITY/KRS; SALDO nie składa wniosków do KRS ani CRBR — przygotowuje zadania i przypomnienia, zgłoszenie wykonuje uprawniona osoba.",
      } : null,
    };
  });
}

export type GovernanceData = Awaited<ReturnType<typeof getGovernance>>;

/** Agent context: overdue/upcoming obligations, term alerts, gaps. */
export async function loadGovernanceAgentContext(
  pool: Pool,
  organizationId: string,
  asOf: string = today(),
) {
  const { kind } = await orgKind(pool, organizationId);
  if (kind !== "company" && kind !== "ngo") return null;
  const { rows } = await pool.query(
    `select id from governance_profiles where organization_id = $1`,
    [organizationId]);
  if (!rows[0]) return null;
  const obligations = await pool.query(
    `select o.*, d.evidence_id from governance_obligations o
       left join documents d on d.id = o.evidence_document_id
      where o.organization_id = $1 and o.status = 'open'
      order by o.due_date limit 50`,
    [organizationId]);
  const members = await pool.query(
    `select m.id, m.person_name, m.role, m.term_start, m.term_end, m.status,
            b.kind as body_kind
       from governance_members m join governance_bodies b on b.id = m.body_id
      where m.organization_id = $1 and m.status = 'active'`,
    [organizationId]);
  const volunteers = await pool.query(
    `select id, full_name, start_date, end_date, written_agreement, status
       from governance_volunteers
      where organization_id = $1 and status = 'active'`,
    [organizationId]);
  const mapped = (obligations.rows as Row[]).map((row) => mapObligation(row, asOf));
  return {
    profileKind: kind === "company" ? "COMPANY" : "FOUNDATION",
    overdue: mapped.filter((o) => o.overdue),
    upcoming: mapped.filter((o) => !o.overdue && o.daysLeft <= 30),
    termAlerts: termAlerts((members.rows as Row[]).map((row) => ({
      id: row.id as string,
      personName: row.person_name as string,
      bodyKind: row.body_kind as string,
      role: row.role as string,
      termStart: dateOrNull(row.term_start) as string,
      termEnd: dateOrNull(row.term_end),
      status: row.status as string,
    })), asOf),
    volunteersNeedingWritten: (volunteers.rows as Row[])
      .map((row) => ({
        id: row.id as string,
        fullName: row.full_name as string,
        startDate: dateOrNull(row.start_date) as string,
        endDate: dateOrNull(row.end_date),
        writtenAgreement: row.written_agreement as boolean,
        status: row.status as string,
      }))
      .filter((v) => volunteerNeedsWrittenAgreement(v, asOf)),
  };
}

export async function updateGovernanceProfile(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string;
    fiscalYearEndMonth?: number; fiscalYearEndDay?: number;
    shareCapitalMinor?: number | null;
    meetingQuorumBps?: number | null; bodyQuorumBps?: number | null;
    majorityBps?: number;
    supervisingMinister?: string | null;
    oppStatus?: string; oppSince?: string | null;
  },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  assertGovernanceKind(kind);
  if (input.oppStatus && !["unknown", "none", "opp"].includes(input.oppStatus)) {
    throw new GovernanceError(400, "Nieznany status OPP.");
  }
  return inTransaction(pool, async (client) => {
    await ensureProfile(client, input.organizationId, input.actorUserId);
    const { rows } = await client.query(
      `update governance_profiles set
         fiscal_year_end_month = coalesce($2, fiscal_year_end_month),
         fiscal_year_end_day = coalesce($3, fiscal_year_end_day),
         share_capital_minor = $4,
         meeting_quorum_bps = $5,
         body_quorum_bps = $6,
         majority_bps = coalesce($7, majority_bps),
         supervising_minister = $8,
         opp_status = coalesce($9, opp_status),
         opp_since = $10::date,
         updated_at = now()
       where organization_id = $1 returning *`,
      [
        input.organizationId,
        input.fiscalYearEndMonth ?? null,
        input.fiscalYearEndDay ?? null,
        input.shareCapitalMinor ?? null,
        input.meetingQuorumBps ?? null,
        input.bodyQuorumBps ?? null,
        input.majorityBps ?? null,
        input.supervisingMinister ?? null,
        input.oppStatus ?? null,
        input.oppSince ?? null,
      ],
    );
    await audit(client, input.organizationId, input.actorUserId,
      "governance.profile_updated", input.organizationId, {});
    return { updated: true, oppStatus: (rows[0] as Row).opp_status as string };
  });
}

export async function addBody(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string;
    kind: string; name: string; termYears: number | null;
  },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  assertGovernanceKind(kind);
  if (!(input.kind in GOVERNANCE_BODY_LABELS_PL)) {
    throw new GovernanceError(400, "Nieznany rodzaj organu.");
  }
  if (!input.name.trim()) throw new GovernanceError(400, "Podaj nazwę organu.");
  return inTransaction(pool, async (client) => {
    await ensureProfile(client, input.organizationId, input.actorUserId);
    const { rows } = await client.query(
      `insert into governance_bodies
         (organization_id, kind, name, term_years, created_by)
       values ($1,$2,$3,$4,$5)
       on conflict (organization_id, kind, name) do update set
         term_years = excluded.term_years, updated_at = now()
       returning *`,
      [input.organizationId, input.kind, input.name.trim(),
        input.termYears, input.actorUserId],
    );
    const row = rows[0] as Row;
    await audit(client, input.organizationId, input.actorUserId,
      "governance.body_added", row.id as string, { kind: input.kind });
    return { id: row.id as string, kind: input.kind, name: input.name.trim() };
  });
}

export async function addMember(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string; bodyId: string;
    personName: string; role: string; termStart: string;
    termEnd: string | null;
  },
) {
  if (!input.personName.trim()) throw new GovernanceError(400, "Podaj osobę.");
  return inTransaction(pool, async (client) => {
    const body = await client.query(
      `select id, kind, term_years from governance_bodies
        where id = $1 and organization_id = $2`,
      [input.bodyId, input.organizationId]);
    if (!body.rows[0]) throw new GovernanceError(404, "Organ nie istnieje w tej organizacji.");
    let termEnd = input.termEnd;
    const termYears = (body.rows[0] as Row).term_years;
    if (!termEnd && termYears) {
      const start = new Date(`${input.termStart}T00:00:00Z`);
      start.setUTCFullYear(start.getUTCFullYear() + Number(termYears));
      start.setUTCDate(start.getUTCDate() - 1);
      termEnd = start.toISOString().slice(0, 10);
    }
    const { rows } = await client.query(
      `insert into governance_members
         (organization_id, body_id, person_name, role, term_start, term_end, created_by)
       values ($1,$2,$3,$4,$5::date,$6::date,$7) returning *`,
      [input.organizationId, input.bodyId, input.personName.trim(),
        input.role.trim() || "member", input.termStart, termEnd, input.actorUserId],
    );
    const row = rows[0] as Row;
    await audit(client, input.organizationId, input.actorUserId,
      "governance.member_added", row.id as string,
      { bodyKind: (body.rows[0] as Row).kind as string });
    return {
      id: row.id as string, personName: input.personName.trim(),
      termStart: input.termStart, termEnd,
    };
  });
}

export async function addShareholder(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string; name: string;
    sharesCount: number; shareValueMinor: number; votesPerShare: number;
    acquiredDate: string | null;
  },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  if (kind !== "company") {
    throw new GovernanceError(422, "Wspólnicy i udziały dotyczą profilu COMPANY.");
  }
  if (!input.name.trim() || input.sharesCount <= 0 || input.shareValueMinor <= 0) {
    throw new GovernanceError(400, "Podaj wspólnika, liczbę udziałów i wartość udziału.");
  }
  return inTransaction(pool, async (client) => {
    await ensureProfile(client, input.organizationId, input.actorUserId);
    const { rows } = await client.query(
      `insert into governance_shareholders
         (organization_id, name, shares_count, share_value_minor,
          votes_per_share, acquired_date, created_by)
       values ($1,$2,$3,$4,$5,$6::date,$7) returning *`,
      [input.organizationId, input.name.trim(), input.sharesCount,
        input.shareValueMinor, Math.max(1, input.votesPerShare),
        input.acquiredDate, input.actorUserId],
    );
    const row = rows[0] as Row;
    await audit(client, input.organizationId, input.actorUserId,
      "governance.shareholder_added", row.id as string, {});
    return { id: row.id as string, name: input.name.trim() };
  });
}

export async function addMeeting(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string; bodyKind: string;
    kind: string; title: string; meetingDate: string;
    agenda: string | null; status: string;
    protocolDocumentId: string | null; protocolText: string | null;
  },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  assertGovernanceKind(kind);
  if (!(input.bodyKind in GOVERNANCE_BODY_LABELS_PL)) {
    throw new GovernanceError(400, "Nieznany organ zgromadzenia.");
  }
  if (!["ordinary", "extraordinary", "regular"].includes(input.kind)) {
    throw new GovernanceError(400, "Nieznany rodzaj zgromadzenia.");
  }
  if (!["planned", "held", "cancelled"].includes(input.status)) {
    throw new GovernanceError(400, "Nieznany status zgromadzenia.");
  }
  if (!input.title.trim()) throw new GovernanceError(400, "Podaj tytuł zgromadzenia.");
  return inTransaction(pool, async (client) => {
    await ensureProfile(client, input.organizationId, input.actorUserId);
    await assertDocument(client, input.organizationId, input.protocolDocumentId);
    const { rows } = await client.query(
      `insert into governance_meetings
         (organization_id, body_kind, kind, title, meeting_date, agenda,
          status, protocol_document_id, protocol_text, created_by)
       values ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10) returning *`,
      [input.organizationId, input.bodyKind, input.kind, input.title.trim(),
        input.meetingDate, input.agenda, input.status,
        input.protocolDocumentId, input.protocolText, input.actorUserId],
    );
    const row = rows[0] as Row;
    await audit(client, input.organizationId, input.actorUserId,
      "governance.meeting_added", row.id as string, { kind: input.kind });
    return { id: row.id as string, title: input.title.trim(), status: input.status };
  });
}

export async function addResolution(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string;
    meetingId: string | null; bodyKind: string; number: string;
    title: string; subjectKind: string; fiscalYear: number | null;
    adoptedDate: string | null;
    votesFor: number; votesAgainst: number; votesAbstain: number;
    documentId: string | null;
  },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  const govKind = assertGovernanceKind(kind);
  if (!(input.bodyKind in GOVERNANCE_BODY_LABELS_PL)) {
    throw new GovernanceError(400, "Nieznany organ uchwały.");
  }
  if (!(input.subjectKind in RESOLUTION_SUBJECT_LABELS_PL)) {
    throw new GovernanceError(400, "Nieznany przedmiot uchwały.");
  }
  if (!input.number.trim() || !input.title.trim()) {
    throw new GovernanceError(400, "Podaj numer i tytuł uchwały.");
  }
  const adoptedDate = input.adoptedDate ?? today();
  return inTransaction(pool, async (client) => {
    const profile = await ensureProfile(client, input.organizationId, input.actorUserId);
    await assertDocument(client, input.organizationId, input.documentId);
    if (input.meetingId) {
      const meeting = await client.query(
        `select id from governance_meetings
          where id = $1 and organization_id = $2`,
        [input.meetingId, input.organizationId]);
      if (!meeting.rows[0]) {
        throw new GovernanceError(404, "Zgromadzenie nie istnieje w tej organizacji.");
      }
    }
    // Total votes snapshot: shareholders for COMPANY meetings,
    // active body members otherwise.
    let totalVotes: number | null = null;
    if (govKind === "company" && input.bodyKind === "shareholders") {
      const votes = await client.query(
        `select coalesce(sum(shares_count * votes_per_share),0)::int as total
           from governance_shareholders
          where organization_id = $1 and status = 'active'`,
        [input.organizationId]);
      totalVotes = Number((votes.rows[0] as Row).total) || null;
    } else {
      const members = await client.query(
        `select count(*)::int as total from governance_members m
           join governance_bodies b on b.id = m.body_id
          where m.organization_id = $1 and b.kind = $2 and m.status = 'active'`,
        [input.organizationId, input.bodyKind]);
      totalVotes = Number((members.rows[0] as Row).total) || null;
    }
    const quorumBps = input.bodyKind === "shareholders"
      ? (profile.meeting_quorum_bps === null
          ? null : Number(profile.meeting_quorum_bps))
      : (profile.body_quorum_bps === null
          ? null : Number(profile.body_quorum_bps));
    const vote = evaluateVote({
      votesFor: input.votesFor,
      votesAgainst: input.votesAgainst,
      votesAbstain: input.votesAbstain,
      totalVotes,
      quorumBps,
      majorityBps: Number(profile.majority_bps),
    });
    const status = vote.adopted ? "adopted" : "rejected";
    let row: Row;
    try {
      const { rows } = await client.query(
        `insert into governance_resolutions
           (organization_id, meeting_id, body_kind, number, title,
            subject_kind, fiscal_year, adopted_date, status,
            votes_for, votes_against, votes_abstain, total_votes,
            quorum_met, majority_met, document_id, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         returning *`,
        [input.organizationId, input.meetingId, input.bodyKind,
          input.number.trim(), input.title.trim(), input.subjectKind,
          input.fiscalYear, adoptedDate, status,
          input.votesFor, input.votesAgainst, input.votesAbstain,
          totalVotes, vote.quorumMet, vote.majorityMet,
          input.documentId, input.actorUserId],
      );
      row = rows[0] as Row;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw new GovernanceError(409, "Uchwała o tym numerze już istnieje.");
      }
      throw error;
    }
    const createdObligations: string[] = [];
    if (status === "adopted") {
      const subject = input.subjectKind as ResolutionSubjectKind;
      if (KRS_FILING_SUBJECTS.includes(subject)) {
        const draft = krsChangeObligation(input.number.trim(), adoptedDate);
        await upsertObligation(client, input.organizationId, input.actorUserId,
          draft, row.id as string);
        await createTask(client, input.organizationId, input.actorUserId,
          draft.title, draft.legalBasis, draft.dueDate);
        createdObligations.push(draft.kind);
      }
      if (govKind === "company" && CRBR_SUBJECTS.includes(subject)) {
        const draft = crbrObligation(input.number.trim(), adoptedDate);
        await upsertObligation(client, input.organizationId, input.actorUserId,
          draft, row.id as string);
        await createTask(client, input.organizationId, input.actorUserId,
          draft.title, draft.legalBasis, draft.dueDate);
        createdObligations.push(draft.kind);
      }
      if (subject === "financial_statement" && input.fiscalYear) {
        const draft = fsFileObligation(input.fiscalYear, adoptedDate);
        await upsertObligation(client, input.organizationId, input.actorUserId,
          draft, row.id as string);
        await createTask(client, input.organizationId, input.actorUserId,
          draft.title, draft.legalBasis, draft.dueDate);
        createdObligations.push(draft.kind);
        // Approval + ordinary meeting for that year are done by this act.
        await client.query(
          `update governance_obligations set status = 'done',
             completed_at = now(), completed_by = $3, updated_at = now()
           where organization_id = $1 and fiscal_year = $2
             and kind in ('financial_statement_approve', 'ordinary_meeting')
             and status = 'open'`,
          [input.organizationId, input.fiscalYear, input.actorUserId]);
      }
      if (input.meetingId) {
        await client.query(
          `update governance_meetings set status = 'held', updated_at = now()
            where id = $1 and organization_id = $2 and status = 'planned'`,
          [input.meetingId, input.organizationId]);
      }
    }
    await audit(client, input.organizationId, input.actorUserId,
      "governance.resolution_recorded", row.id as string,
      { number: input.number.trim(), status });
    return {
      id: row.id as string,
      number: input.number.trim(),
      status,
      vote,
      createdObligations,
    };
  });
}

export async function completeObligation(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string; obligationId: string;
    evidenceDocumentId: string | null; note: string | null;
  },
) {
  return inTransaction(pool, async (client) => {
    await assertDocument(client, input.organizationId, input.evidenceDocumentId);
    const { rows } = await client.query(
      `update governance_obligations set status = 'done',
         evidence_document_id = coalesce($3, evidence_document_id),
         completion_note = $4, completed_at = now(),
         completed_by = $5, updated_at = now()
       where id = $1 and organization_id = $2 and status = 'open'
       returning *`,
      [input.obligationId, input.organizationId, input.evidenceDocumentId,
        input.note, input.actorUserId],
    );
    if (!rows[0]) {
      throw new GovernanceError(404, "Otwarte zobowiązanie governance nie istnieje.");
    }
    await audit(client, input.organizationId, input.actorUserId,
      "governance.obligation_completed", input.obligationId, {});
    return { id: input.obligationId, status: "done" };
  });
}

export async function addStatuteVersion(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string;
    effectiveFrom: string; goals: string | null;
    activityUnpaid: boolean; activityPaid: boolean;
    activityBusiness: boolean; documentId: string | null;
  },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  if (kind !== "ngo") {
    throw new GovernanceError(422, "Statut dotyczy profilu FOUNDATION.");
  }
  return inTransaction(pool, async (client) => {
    await ensureProfile(client, input.organizationId, input.actorUserId);
    await assertDocument(client, input.organizationId, input.documentId);
    const next = await client.query(
      `select coalesce(max(version),0)::int + 1 as version
         from governance_statute_versions where organization_id = $1`,
      [input.organizationId]);
    const version = Number((next.rows[0] as Row).version);
    const { rows } = await client.query(
      `insert into governance_statute_versions
         (organization_id, version, effective_from, document_id, goals,
          activity_unpaid, activity_paid, activity_business, created_by)
       values ($1,$2,$3::date,$4,$5,$6,$7,$8,$9) returning *`,
      [input.organizationId, version, input.effectiveFrom, input.documentId,
        input.goals, input.activityUnpaid, input.activityPaid,
        input.activityBusiness, input.actorUserId],
    );
    const row = rows[0] as Row;
    await audit(client, input.organizationId, input.actorUserId,
      "governance.statute_version_added", row.id as string,
      { version: String(version) });
    return { id: row.id as string, version };
  });
}

export async function mapActivityAccount(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string;
    accountCode: string; activityKind: string;
  },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  if (kind !== "ngo") {
    throw new GovernanceError(422, "Rozdzielenie działalności dotyczy profilu FOUNDATION.");
  }
  if (!["unpaid", "paid", "business"].includes(input.activityKind)) {
    throw new GovernanceError(400, "Nieznany rodzaj działalności fundacji.");
  }
  return inTransaction(pool, async (client) => {
    await ensureProfile(client, input.organizationId, input.actorUserId);
    await client.query(
      `insert into governance_activity_accounts
         (organization_id, account_code, activity_kind, created_by)
       values ($1,$2,$3,$4)
       on conflict (organization_id, account_code) do update set
         activity_kind = excluded.activity_kind`,
      [input.organizationId, input.accountCode.trim(), input.activityKind,
        input.actorUserId],
    );
    await audit(client, input.organizationId, input.actorUserId,
      "governance.activity_account_mapped", input.accountCode.trim(),
      { activityKind: input.activityKind });
    return { accountCode: input.accountCode.trim(), activityKind: input.activityKind };
  });
}

export async function addVolunteer(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string; fullName: string;
    scope: string; startDate: string; endDate: string | null;
    writtenAgreement: boolean; documentId: string | null;
  },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  if (kind !== "ngo") {
    throw new GovernanceError(422, "Wolontariat dotyczy profilu FOUNDATION.");
  }
  if (!input.fullName.trim() || !input.scope.trim()) {
    throw new GovernanceError(400, "Podaj wolontariusza i zakres świadczeń.");
  }
  return inTransaction(pool, async (client) => {
    await ensureProfile(client, input.organizationId, input.actorUserId);
    await assertDocument(client, input.organizationId, input.documentId);
    const { rows } = await client.query(
      `insert into governance_volunteers
         (organization_id, full_name, scope, start_date, end_date,
          written_agreement, document_id, created_by)
       values ($1,$2,$3,$4::date,$5::date,$6,$7,$8) returning *`,
      [input.organizationId, input.fullName.trim(), input.scope.trim(),
        input.startDate, input.endDate, input.writtenAgreement,
        input.documentId, input.actorUserId],
    );
    const row = rows[0] as Row;
    const needsWritten = volunteerNeedsWrittenAgreement({
      id: row.id as string, fullName: input.fullName,
      startDate: input.startDate, endDate: input.endDate,
      writtenAgreement: input.writtenAgreement, status: "active",
    }, today());
    await audit(client, input.organizationId, input.actorUserId,
      "governance.volunteer_added", row.id as string, {});
    return { id: row.id as string, needsWrittenAgreement: needsWritten };
  });
}

export async function addConflict(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string; personName: string;
    description: string; declaredDate: string; mitigation: string | null;
  },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  assertGovernanceKind(kind);
  if (!input.personName.trim() || !input.description.trim()) {
    throw new GovernanceError(400, "Podaj osobę i opis konfliktu interesów.");
  }
  return inTransaction(pool, async (client) => {
    await ensureProfile(client, input.organizationId, input.actorUserId);
    const { rows } = await client.query(
      `insert into governance_conflicts
         (organization_id, person_name, description, declared_date,
          mitigation, status, created_by)
       values ($1,$2,$3,$4::date,$5,$6,$7) returning *`,
      [input.organizationId, input.personName.trim(), input.description.trim(),
        input.declaredDate, input.mitigation,
        input.mitigation ? "managed" : "open", input.actorUserId],
    );
    const row = rows[0] as Row;
    await audit(client, input.organizationId, input.actorUserId,
      "governance.conflict_declared", row.id as string, {});
    return { id: row.id as string, status: row.status as string };
  });
}

export async function addShareholderLoan(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string; shareholderName: string;
    direction: string; principalMinor: number;
    interestRateBps: number | null; startDate: string;
    dueDate: string | null; documentId: string | null;
  },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  if (kind !== "company") {
    throw new GovernanceError(422, "Pożyczki wspólników dotyczą profilu COMPANY.");
  }
  if (!["to_company", "from_company"].includes(input.direction)) {
    throw new GovernanceError(400, "Nieznany kierunek pożyczki wspólnika.");
  }
  if (!input.shareholderName.trim() || input.principalMinor <= 0) {
    throw new GovernanceError(400, "Podaj wspólnika i kwotę pożyczki.");
  }
  return inTransaction(pool, async (client) => {
    await ensureProfile(client, input.organizationId, input.actorUserId);
    await assertDocument(client, input.organizationId, input.documentId);
    const { rows } = await client.query(
      `insert into governance_shareholder_loans
         (organization_id, shareholder_name, direction, principal_minor,
          balance_minor, interest_rate_bps, start_date, due_date,
          document_id, created_by)
       values ($1,$2,$3,$4,$4,$5,$6::date,$7::date,$8,$9) returning *`,
      [input.organizationId, input.shareholderName.trim(), input.direction,
        input.principalMinor, input.interestRateBps, input.startDate,
        input.dueDate, input.documentId, input.actorUserId],
    );
    const row = rows[0] as Row;
    await audit(client, input.organizationId, input.actorUserId,
      "governance.shareholder_loan_added", row.id as string,
      { direction: input.direction });
    return { id: row.id as string, balanceMinor: input.principalMinor };
  });
}

import type { Pool, PoolClient } from "pg";
import {
  EMPTY_NOTES,
  STATEMENT_POSITION_CODES,
  buildStatement,
  classifySize,
  renderStatementCsv,
  renderStatementHtml,
  renderStatementXml,
  yearClosingPlan,
  type AccountBalance,
  type BuiltStatement,
  type PnlVariant,
  type StatementHeader,
  type StatementNotes,
  type StatementVariant,
} from "@/domain/financialStatements";
import { addMonthsClamped, legalObligations } from "@/domain/legal";
import type { OrganizationKind, TaxRegime } from "@/domain/organizations";
import { seedAccounts } from "@/server/accounting/service";
import { appendAudit } from "@/server/audit";
import { verifySecondFactor } from "@/server/auth/account";
import { verifyStatementBalance } from "@/domain/redteam";
import { assertVerified, recordVerification } from "@/server/redteam/service";

/**
 * SALDO FINANCIAL STATEMENTS service. Balances come only from posted
 * journal entries. JDG without full accounting gets an explicit
 * management-report answer instead of a fake statutory statement.
 * Approval: owner + MFA. Filing/signature: outside SALDO.
 */

export class StatementError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

interface OrgRow {
  kind: OrganizationKind;
  tax_regime: TaxRegime;
  legal_name: string;
  nip: string | null;
  krs: string | null;
  legal_form: string | null;
  address_line1: string | null;
  address_line2: string | null;
}

async function loadOrg(pool: Pool, organizationId: string): Promise<OrgRow> {
  const { rows } = await pool.query(
    `select kind, tax_regime, legal_name, nip, krs, legal_form,
            address_line1, address_line2
       from organizations where id = $1`,
    [organizationId],
  );
  const row = rows[0] as OrgRow | undefined;
  if (!row) throw new StatementError("Nie znaleziono organizacji.", 404);
  return row;
}

async function fiscalYearEndMonth(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select fiscal_year_end_month, opp_status from legal_profiles
      where organization_id = $1`,
    [organizationId],
  );
  const row = rows[0] as
    | { fiscal_year_end_month: number; opp_status: boolean }
    | undefined;
  return {
    endMonth: row?.fiscal_year_end_month ?? 12,
    oppStatus: row?.opp_status ?? false,
  };
}

export function fiscalYearRange(year: number, endMonth: number) {
  const end = new Date(Date.UTC(year, endMonth, 0));
  const periodTo = end.toISOString().slice(0, 10);
  const start = new Date(Date.UTC(year, endMonth - 12, 1));
  return { periodFrom: start.toISOString().slice(0, 10), periodTo };
}

function periodsOfYear(year: number, endMonth: number): string[] {
  const periods: string[] = [];
  for (let offset = 11; offset >= 0; offset -= 1) {
    const date = new Date(Date.UTC(year, endMonth - 1 - offset, 1));
    periods.push(date.toISOString().slice(0, 7));
  }
  return periods;
}

async function balances(
  pool: Pool,
  organizationId: string,
  input: { fromPeriod?: string; toPeriod: string; pnlOnly?: boolean },
): Promise<AccountBalance[]> {
  const { rows } = await pool.query(
    `select a.code, a.name, a.kind,
            coalesce(sum(l.debit_minor - l.credit_minor), 0)::bigint as balance
       from accounts a
       left join journal_lines l
         on l.organization_id = a.organization_id and l.account_code = a.code
        and exists (
          select 1 from journal_entries e
           where e.id = l.entry_id and e.status in ('posted', 'reversed')
             and e.period <= $2
             and ($3::text is null or e.period >= $3)
        )
      where a.organization_id = $1
        and ($4::boolean is not true or a.kind in ('revenue', 'expense'))
      group by a.code, a.name, a.kind
      order by a.code`,
    [
      organizationId,
      input.toPeriod,
      input.fromPeriod ?? null,
      input.pnlOnly ?? false,
    ],
  );
  return rows.map((row) => ({
    code: row.code as string,
    name: row.name as string,
    kind: row.kind as string,
    balanceMinor: Number(row.balance),
  }));
}

async function notesData(
  pool: Pool,
  organizationId: string,
  year: number,
  periodFrom: string,
  periodTo: string,
) {
  const safe = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await fn();
    } catch {
      return fallback;
    }
  };
  const [assets, receivables, revenue, employment, grants] = await Promise.all([
    safe(async () => {
      const { rows } = await pool.query(
        `select count(*)::int as count,
                coalesce(sum(initial_value_minor),0)::bigint as initial,
                coalesce(sum(case when status <> 'active'
                  then initial_value_minor else 0 end),0)::bigint as disposed
           from fixed_assets where organization_id = $1
            and commissioned_date <= $2`,
        [organizationId, periodTo],
      );
      const dep = await pool.query(
        `select coalesce(sum(amount_minor),0)::bigint as total
           from depreciation_entries
          where organization_id = $1 and track = 'book'
            and period between $2 and $3`,
        [organizationId, periodFrom.slice(0, 7), periodTo.slice(0, 7)],
      );
      return {
        count: rows[0].count as number,
        initialValueMinor: Number(rows[0].initial),
        disposedValueMinor: Number(rows[0].disposed),
        bookDepreciationMinor: Number(dep.rows[0].total),
      };
    }, null),
    safe(async () => {
      const { rows } = await pool.query(
        `select
           coalesce(sum(case when status in ('sent','accepted','issued_offline')
             then gross_minor else 0 end),0)::bigint as receivables
           from sales_invoices where organization_id = $1`,
        [organizationId],
      );
      return { openReceivablesMinor: Number(rows[0].receivables) };
    }, null),
    safe(async () => {
      const { rows } = await pool.query(
        `select coalesce(sum(net_minor),0)::bigint as net, count(*)::int as count
           from sales_invoices
          where organization_id = $1 and issue_date between $2 and $3
            and status not in ('draft','rejected','error')`,
        [organizationId, periodFrom, periodTo],
      );
      return {
        salesNetMinor: Number(rows[0].net),
        invoiceCount: rows[0].count as number,
      };
    }, null),
    safe(async () => {
      const { rows } = await pool.query(
        `select count(distinct employee_id)::int as employees,
                coalesce(sum(fte_bps),0)::int as fte_bps
           from employment_contracts
          where organization_id = $1 and kind = 'employment'
            and start_date <= $3 and (end_date is null or end_date >= $2)`,
        [organizationId, periodFrom, periodTo],
      );
      return {
        employees: rows[0].employees as number,
        fte: Number(rows[0].fte_bps) / 10000,
      };
    }, null),
    safe(async () => {
      const { rows } = await pool.query(
        `select count(*)::int as projects,
                coalesce(sum(grant_amount_minor),0)::bigint as granted
           from grant_projects where organization_id = $1`,
        [organizationId],
      );
      const allocated = await pool.query(
        `select coalesce(sum(allocated_minor),0)::bigint as total
           from project_cost_allocations
          where organization_id = $1 and eligibility_status = 'eligible'
            and cost_date between $2 and $3`,
        [organizationId, periodFrom, periodTo],
      );
      const donations = await pool.query(
        `select coalesce(sum(amount_minor),0)::bigint as total
           from donations where organization_id = $1
            and donation_date between $2 and $3`,
        [organizationId, periodFrom, periodTo],
      );
      return {
        projects: rows[0].projects as number,
        grantAmountMinor: Number(rows[0].granted),
        eligibleCostsMinor: Number(allocated.rows[0].total),
        donationsMinor: Number(donations.rows[0].total),
      };
    }, null),
  ]);
  return { year, fixedAssets: assets, receivables, revenue, employment, grants };
}

export interface StatementPreview {
  readonly applicable: boolean;
  readonly managementReportOnly: boolean;
  readonly message: string;
  readonly year: number;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly suggestedVariant: StatementVariant;
  readonly classificationWarning: string;
  readonly deadlines: readonly {
    kind: string;
    title: string;
    dueDate: string | null;
    legalBasis: string;
  }[];
  readonly statement: BuiltStatement | null;
  readonly notesData: Awaited<ReturnType<typeof notesData>> | null;
  readonly saved: StatementView[];
}

export interface StatementView {
  readonly id: string;
  readonly fiscalYear: number;
  readonly variant: StatementVariant;
  readonly pnlVariant: PnlVariant;
  readonly status: string;
  readonly version: number;
  readonly parentId: string | null;
  readonly correctionReason: string | null;
  readonly payload: BuiltStatement;
  readonly notes: StatementNotes;
  readonly approvedAt: string | null;
  readonly filedAt: string | null;
  readonly filingDocumentId: string | null;
  readonly createdAt: string;
}

function toView(row: Record<string, unknown>): StatementView {
  return {
    id: row.id as string,
    fiscalYear: Number(row.fiscal_year),
    variant: row.variant as StatementVariant,
    pnlVariant: row.pnl_variant as PnlVariant,
    status: row.status as string,
    version: Number(row.version),
    parentId: (row.parent_id as string | null) ?? null,
    correctionReason: (row.correction_reason as string | null) ?? null,
    payload: row.payload as BuiltStatement,
    notes: { ...EMPTY_NOTES, ...(row.notes as Partial<StatementNotes>) },
    approvedAt: row.approved_at
      ? new Date(row.approved_at as string).toISOString()
      : null,
    filedAt: row.filed_at
      ? new Date(row.filed_at as string).toISOString()
      : null,
    filingDocumentId: (row.filing_document_id as string | null) ?? null,
    createdAt: new Date(row.created_at as string).toISOString(),
  };
}

export async function listStatements(
  pool: Pool,
  organizationId: string,
): Promise<StatementView[]> {
  const { rows } = await pool.query(
    `select * from financial_statements where organization_id = $1
      order by fiscal_year desc, version desc limit 50`,
    [organizationId],
  );
  return rows.map(toView);
}

export async function previewStatement(
  pool: Pool,
  organizationId: string,
  input: {
    year: number;
    variant?: StatementVariant;
    pnlVariant?: PnlVariant;
    notes?: Partial<StatementNotes>;
  },
): Promise<StatementPreview> {
  const org = await loadOrg(pool, organizationId);
  const { endMonth, oppStatus } = await fiscalYearEndMonth(pool, organizationId);
  const { periodFrom, periodTo } = fiscalYearRange(input.year, endMonth);
  const deadlines = legalObligations({
    kind: org.kind,
    taxRegime: org.tax_regime,
    asOf: periodTo,
    profile: { fiscalYearEndMonth: endMonth, oppStatus },
  })
    .filter((o) =>
      o.kind.startsWith("financial-statement") || o.kind === "cit-8",
    )
    .map((o) => ({
      kind: o.kind,
      title: o.title,
      dueDate: o.dueDate,
      legalBasis: o.legalBasis,
    }));
  const saved = await listStatements(pool, organizationId).catch(() => []);
  if (
    org.kind === "personal" ||
    (org.kind === "jdg" && org.tax_regime !== "full-accounting")
  ) {
    return {
      applicable: false,
      managementReportOnly: true,
      message:
        org.kind === "personal"
          ? "Osoba prywatna nie sporządza sprawozdania finansowego wg ustawy o rachunkowości. SALDO prowadzi sprawy, terminy i rozliczenie PIT zamiast atrapy sprawozdania."
          : "JDG na KPiR/ryczałcie nie sporządza pełnego sprawozdania finansowego wg ustawy o rachunkowości. SALDO pokazuje raport zarządczy w module Raporty zamiast atrapy sprawozdania. Obowiązek sprawozdania pojawiłby się przy dobrowolnych księgach rachunkowych (wtedy przekazanie Szefowi KAS) albo po przekroczeniu limitu przychodów.",
      year: input.year,
      periodFrom,
      periodTo,
      suggestedVariant: "micro",
      classificationWarning: "",
      deadlines,
      statement: null,
      notesData: null,
      saved,
    };
  }
  await seedAccounts(pool, organizationId);
  const periods = periodsOfYear(input.year, endMonth);
  const priorPeriods = periodsOfYear(input.year - 1, endMonth);
  const [current, prior, currentPnl, priorPnl, mappingRows, periodRows, proposals] =
    await Promise.all([
      balances(pool, organizationId, { toPeriod: periods[11] }),
      balances(pool, organizationId, { toPeriod: priorPeriods[11] }),
      balances(pool, organizationId, {
        fromPeriod: periods[0],
        toPeriod: periods[11],
        pnlOnly: true,
      }),
      balances(pool, organizationId, {
        fromPeriod: priorPeriods[0],
        toPeriod: priorPeriods[11],
        pnlOnly: true,
      }),
      pool.query(
        `select account_code, position_code from statement_account_mappings
          where organization_id = $1`,
        [organizationId],
      ),
      pool.query(
        `select period, closed_at from accounting_periods
          where organization_id = $1 and period = any($2)`,
        [organizationId, periods],
      ),
      pool.query(
        `select count(*)::int as count from posting_proposals
          where organization_id = $1 and status = 'proposed'
            and period = any($2)`,
        [organizationId, periods],
      ),
    ]);
  const overrides = Object.fromEntries(
    mappingRows.rows.map((r) => [r.account_code as string, r.position_code as string]),
  );
  const data = await notesData(pool, organizationId, input.year, periodFrom, periodTo);
  const notes: StatementNotes = {
    ...EMPTY_NOTES,
    averageEmploymentFte: data.employment?.fte ?? null,
    ...(input.notes ?? {}),
  };
  const provisional = buildStatement({
    variant: input.variant ?? (org.kind === "ngo" ? "ngo" : "micro"),
    pnlVariant: input.pnlVariant ?? "comparative",
    current,
    prior,
    currentPnl,
    priorPnl,
    overrides,
    notes,
  });
  const priorAssets =
    provisional.balance.find((p) => p.code === "AKTYWA")?.priorMinor ?? 0;
  const classification = classifySize({
    kind: org.kind as "jdg" | "company" | "ngo",
    oppStatus,
    current: {
      assetsMinor: provisional.totalAssetsMinor,
      salesRevenueMinor: provisional.salesRevenueMinor,
      averageEmploymentFte: notes.averageEmploymentFte,
    },
    prior: {
      assetsMinor: priorAssets,
      salesRevenueMinor:
        provisional.pnl.find((p) => p.code === "R.A")?.priorMinor ?? 0,
      averageEmploymentFte: notes.averageEmploymentFte,
    },
  });
  const variant = input.variant ?? classification.suggested;
  const closedPeriods = periodRows.rows
    .filter((r) => r.closed_at)
    .map((r) => r.period as string);
  const statement = buildStatement({
    variant,
    pnlVariant: input.pnlVariant ?? "comparative",
    current,
    prior,
    currentPnl,
    priorPnl,
    overrides,
    notes,
    closedPeriods,
    expectedPeriods: periods,
    proposedCount: proposals.rows[0].count as number,
  });
  return {
    applicable: true,
    managementReportOnly: false,
    message:
      variant === classification.suggested
        ? "Wariant zgodny z podpowiedzią progów."
        : `Wybrany wariant (${variant}) różni się od podpowiedzi progów (${classification.suggested}) — decyzja organu zatwierdzającego.`,
    year: input.year,
    periodFrom,
    periodTo,
    suggestedVariant: classification.suggested,
    classificationWarning: classification.warning,
    deadlines,
    statement,
    notesData: data,
    saved,
  };
}

async function audit(
  pool: Pool,
  organizationId: string,
  actor: string,
  action: string,
  subject: string,
  details: Record<string, string>,
) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await appendAudit(client, {
      organizationId,
      actor,
      action,
      subject,
      occurredAt: new Date().toISOString(),
      details,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function saveMapping(
  pool: Pool,
  organizationId: string,
  userId: string,
  accountCode: string,
  positionCode: string | null,
) {
  if (!STATEMENT_POSITION_CODES.includes(positionCode ?? "ignore") && positionCode !== null) {
    throw new StatementError("Nieznana pozycja sprawozdania.");
  }
  if (positionCode === null) {
    await pool.query(
      `delete from statement_account_mappings
        where organization_id = $1 and account_code = $2`,
      [organizationId, accountCode],
    );
  } else {
    await pool.query(
      `insert into statement_account_mappings
         (organization_id, account_code, position_code, updated_by)
       values ($1,$2,$3,$4)
       on conflict (organization_id, account_code)
       do update set position_code = excluded.position_code,
                     updated_by = excluded.updated_by, updated_at = now()`,
      [organizationId, accountCode, positionCode, userId],
    );
  }
  await audit(pool, organizationId, userId, "statements.mapping.updated", accountCode, {
    positionCode: positionCode ?? "default",
  });
}

export async function updateProfile(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: { krs?: string | null; legalForm?: string | null },
) {
  const krs = input.krs?.replace(/\D/g, "") || null;
  if (krs && !/^\d{10}$/.test(krs)) {
    throw new StatementError("Numer KRS musi mieć 10 cyfr.");
  }
  await pool.query(
    `update organizations set krs = $2, legal_form = $3 where id = $1`,
    [organizationId, krs, input.legalForm?.trim() || null],
  );
  await audit(pool, organizationId, userId, "statements.profile.updated", organizationId, {
    krs: krs ?? "",
  });
}

export async function createStatement(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: {
    year: number;
    variant?: StatementVariant;
    pnlVariant?: PnlVariant;
    notes?: Partial<StatementNotes>;
    parentId?: string | null;
    correctionReason?: string | null;
  },
): Promise<StatementView> {
  const preview = await previewStatement(pool, organizationId, input);
  if (!preview.applicable || !preview.statement) {
    throw new StatementError(preview.message, 422);
  }
  const variant = input.variant ?? preview.suggestedVariant;
  const { rows: versionRows } = await pool.query(
    `select coalesce(max(version),0)::int + 1 as version
       from financial_statements
      where organization_id = $1 and fiscal_year = $2 and variant = $3`,
    [organizationId, input.year, variant],
  );
  const notes: StatementNotes = {
    ...EMPTY_NOTES,
    averageEmploymentFte: preview.notesData?.employment?.fte ?? null,
    ...(input.notes ?? {}),
  };
  const payload = { ...preview.statement, notesData: preview.notesData };
  const { rows } = await pool.query(
    `insert into financial_statements
       (organization_id, fiscal_year, variant, pnl_variant, version,
        parent_id, correction_reason, payload, notes, prepared_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     returning *`,
    [
      organizationId,
      input.year,
      variant,
      input.pnlVariant ?? "comparative",
      versionRows[0].version,
      input.parentId ?? null,
      input.correctionReason ?? null,
      JSON.stringify(payload),
      JSON.stringify(notes),
      userId,
    ],
  );
  const view = toView(rows[0]);
  await audit(pool, organizationId, userId, "statements.created", view.id, {
    year: String(input.year),
    variant,
    version: String(view.version),
  });
  return view;
}

async function loadStatement(pool: Pool, organizationId: string, id: string) {
  const { rows } = await pool.query(
    `select * from financial_statements where id = $1 and organization_id = $2`,
    [id, organizationId],
  );
  if (!rows[0]) throw new StatementError("Nie znaleziono sprawozdania.", 404);
  return toView(rows[0]);
}

export async function updateNotes(
  pool: Pool,
  organizationId: string,
  userId: string,
  id: string,
  notes: Partial<StatementNotes>,
): Promise<StatementView> {
  const current = await loadStatement(pool, organizationId, id);
  if (current.status !== "draft") {
    throw new StatementError(
      "Zatwierdzonego sprawozdania nie edytuje się — utwórz korektę (nową wersję).",
      409,
    );
  }
  const merged = { ...current.notes, ...notes };
  // Rebuild so income tax / employment flow into positions and controls.
  const rebuilt = await createStatement(pool, organizationId, userId, {
    year: current.fiscalYear,
    variant: current.variant,
    pnlVariant: current.pnlVariant,
    notes: merged,
    parentId: current.id,
    correctionReason: "Aktualizacja informacji dodatkowej",
  });
  return rebuilt;
}

export async function approveStatement(
  pool: Pool,
  organizationId: string,
  userId: string,
  role: string,
  id: string,
  mfaCode: string,
): Promise<StatementView> {
  if (role !== "owner") {
    throw new StatementError(
      "Sprawozdanie zatwierdza w SALDO wyłącznie właściciel organizacji (organ zatwierdzający poza systemem).",
      403,
    );
  }
  const statement = await loadStatement(pool, organizationId, id);
  if (statement.status !== "draft") {
    throw new StatementError("Sprawozdanie nie jest szkicem.", 409);
  }
  const blockers = statement.payload.controls.filter(
    (c) => !c.ok && c.severity === "blocker",
  );
  if (blockers.length > 0) {
    throw new StatementError(
      `Kontrole blokujące: ${blockers.map((b) => b.label).join(", ")}. Usuń je przed zatwierdzeniem.`,
      422,
    );
  }
  // F-04 RED TEAM: assets = liabilities, independently checked and
  // recorded before MFA is consumed; discrepancy blocks approval.
  const verification = verifyStatementBalance({
    fiscalYear: statement.fiscalYear,
    totalAssetsMinor: statement.payload.totalAssetsMinor,
    totalLiabilitiesMinor: statement.payload.totalLiabilitiesMinor,
  });
  await recordVerification(pool, {
    organizationId, subjectId: `statement:${id}`,
    checkedBy: userId, verification,
  });
  try {
    assertVerified(verification);
  } catch (error) {
    throw new StatementError(
      error instanceof Error ? error.message : "RED TEAM: rozbieżność sprawozdania.", 422);
  }
  const factor = await verifySecondFactor(pool, userId, mfaCode);
  if (!factor) {
    throw new StatementError(
      "Zatwierdzenie wymaga poprawnego kodu MFA (TOTP albo kod odzyskiwania).",
      401,
    );
  }
  const { rows } = await pool.query(
    `update financial_statements
        set status = 'approved', approved_by = $3, approved_at = now(),
            updated_at = now()
      where id = $1 and organization_id = $2 and status = 'draft'
      returning *`,
    [id, organizationId, userId],
  );
  if (!rows[0]) throw new StatementError("Sprawozdanie zmieniło status.", 409);
  await audit(pool, organizationId, userId, "statements.approved", id, {
    factor,
  });
  return toView(rows[0]);
}

export async function markFiled(
  pool: Pool,
  organizationId: string,
  userId: string,
  id: string,
  filingDocumentId: string | null,
): Promise<StatementView> {
  const statement = await loadStatement(pool, organizationId, id);
  if (statement.status !== "approved") {
    throw new StatementError(
      "Złożone może być tylko zatwierdzone sprawozdanie.",
      409,
    );
  }
  if (filingDocumentId) {
    const { rows } = await pool.query(
      `select id from documents where id = $1 and organization_id = $2`,
      [filingDocumentId, organizationId],
    );
    if (!rows[0]) {
      throw new StatementError("Potwierdzenie KRS nie należy do organizacji.", 404);
    }
  }
  const { rows } = await pool.query(
    `update financial_statements
        set status = 'filed', filed_at = now(),
            filing_document_id = $3, updated_at = now()
      where id = $1 and organization_id = $2 and status = 'approved'
      returning *`,
    [id, organizationId, filingDocumentId],
  );
  await audit(pool, organizationId, userId, "statements.filed", id, {
    filingDocumentId: filingDocumentId ?? "",
  });
  return toView(rows[0]);
}

export async function exportStatement(
  pool: Pool,
  organizationId: string,
  id: string,
  format: "xml" | "html" | "csv",
): Promise<{ body: string; contentType: string; filename: string }> {
  const [org, statement] = await Promise.all([
    loadOrg(pool, organizationId),
    loadStatement(pool, organizationId, id),
  ]);
  const { endMonth } = await fiscalYearEndMonth(pool, organizationId);
  const { periodFrom, periodTo } = fiscalYearRange(statement.fiscalYear, endMonth);
  const header: StatementHeader = {
    legalName: org.legal_name,
    nip: org.nip,
    krs: org.krs,
    address: [org.address_line1, org.address_line2].filter(Boolean).join(", ") || null,
    periodFrom,
    periodTo,
    preparedDate: statement.createdAt.slice(0, 10),
    notes: statement.notes,
  };
  const base = `sprawozdanie-${statement.fiscalYear}-${statement.variant}-v${statement.version}`;
  if (format === "xml") {
    return {
      body: renderStatementXml(statement.payload, header),
      contentType: "application/xml; charset=utf-8",
      filename: `${base}.xml`,
    };
  }
  if (format === "csv") {
    return {
      body: renderStatementCsv(statement.payload),
      contentType: "text/csv; charset=utf-8",
      filename: `${base}.csv`,
    };
  }
  return {
    body: renderStatementHtml(
      statement.payload,
      header,
      statement.status as "draft" | "approved" | "filed",
    ),
    contentType: "text/html; charset=utf-8",
    filename: `${base}.html`,
  };
}

export async function closeYear(
  pool: Pool,
  organizationId: string,
  userId: string,
  year: number,
  post: boolean,
) {
  const org = await loadOrg(pool, organizationId);
  if (org.tax_regime !== "full-accounting") {
    throw new StatementError(
      "Zamknięcie roku w księgach dotyczy pełnej rachunkowości.",
      422,
    );
  }
  await seedAccounts(pool, organizationId);
  const { endMonth } = await fiscalYearEndMonth(pool, organizationId);
  const periods = periodsOfYear(year, endMonth);
  const [pnlBalances, balanceBalances] = await Promise.all([
    balances(pool, organizationId, {
      fromPeriod: periods[0],
      toPeriod: periods[11],
      pnlOnly: true,
    }),
    balances(pool, organizationId, { toPeriod: periods[11] }),
  ]);
  const plan = yearClosingPlan({ pnlBalances, balanceBalances });
  if (!post) {
    const { rows } = await pool.query(
      `insert into statement_year_closings
         (organization_id, fiscal_year, status, result_minor, payload, created_by)
       values ($1,$2,'planned',$3,$4,$5)
       on conflict (organization_id, fiscal_year)
       do update set payload = excluded.payload,
                     result_minor = excluded.result_minor
         where statement_year_closings.status = 'planned'
       returning *`,
      [organizationId, year, plan.resultMinor, JSON.stringify(plan), userId],
    );
    if (!rows[0]) {
      throw new StatementError("Rok jest już zamknięty w księgach.", 409);
    }
    return { ...plan, status: "planned" as const, journalEntryId: null };
  }
  const client: PoolClient = await pool.connect();
  try {
    await client.query("begin");
    const existing = await client.query(
      `select status from statement_year_closings
        where organization_id = $1 and fiscal_year = $2 for update`,
      [organizationId, year],
    );
    if (existing.rows[0]?.status === "posted") {
      throw new StatementError("Rok jest już zamknięty w księgach.", 409);
    }
    await client.query(
      `insert into accounting_periods (organization_id, period)
       values ($1,$2) on conflict do nothing`,
      [organizationId, periods[11]],
    );
    const periodRow = await client.query(
      `select closed_at from accounting_periods
        where organization_id = $1 and period = $2`,
      [organizationId, periods[11]],
    );
    if (periodRow.rows[0]?.closed_at) {
      throw new StatementError(
        "Ostatni okres roku jest zamknięty — przeksięgowania wyniku nie można już zaksięgować w tym okresie.",
        409,
      );
    }
    const { periodTo } = fiscalYearRange(year, endMonth);
    let entryId: string | null = null;
    if (plan.closingLines.length > 0) {
      const entry = await client.query(
        `insert into journal_entries
           (organization_id, period, entry_date, description, currency,
            status, source_type, source_id, created_by, posted_at)
         values ($1,$2,$3,$4,'PLN','posted','year-closing',$5,$6,now())
         returning id`,
        [
          organizationId,
          periods[11],
          periodTo,
          `Zamknięcie roku ${year}: przeksięgowanie wyniku na 860/820`,
          String(year),
          userId,
        ],
      );
      entryId = entry.rows[0].id as string;
      for (const line of plan.closingLines) {
        if (line.debitMinor + line.creditMinor === 0) continue;
        await client.query(
          `insert into journal_lines
             (entry_id, organization_id, account_code, debit_minor, credit_minor)
           values ($1,$2,$3,$4,$5)`,
          [entryId, organizationId, line.accountCode, line.debitMinor, line.creditMinor],
        );
      }
    }
    await client.query(
      `insert into statement_year_closings
         (organization_id, fiscal_year, status, result_minor, payload,
          journal_entry_id, created_by, posted_by, posted_at)
       values ($1,$2,'posted',$3,$4,$5,$6,$6,now())
       on conflict (organization_id, fiscal_year)
       do update set status = 'posted', result_minor = excluded.result_minor,
                     payload = excluded.payload,
                     journal_entry_id = excluded.journal_entry_id,
                     posted_by = excluded.posted_by, posted_at = now()`,
      [organizationId, year, plan.resultMinor, JSON.stringify(plan), entryId, userId],
    );
    await appendAudit(client, {
      organizationId,
      actor: userId,
      action: "statements.year_closed",
      subject: String(year),
      occurredAt: new Date().toISOString(),
      details: { resultMinor: String(plan.resultMinor) },
    });
    await client.query("commit");
    return { ...plan, status: "posted" as const, journalEntryId: entryId };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Agent/briefing readiness for the last completed fiscal year. */
export async function statementReadiness(
  pool: Pool,
  organizationId: string,
  asOf: string,
) {
  const org = await loadOrg(pool, organizationId).catch(() => null);
  if (!org || org.tax_regime !== "full-accounting") return null;
  const { endMonth } = await fiscalYearEndMonth(pool, organizationId);
  const asOfYear = Number(asOf.slice(0, 4));
  const asOfMonth = Number(asOf.slice(5, 7));
  const year = asOfMonth > endMonth ? asOfYear : asOfYear - 1;
  const { periodTo } = fiscalYearRange(year, endMonth);
  const prepareDue = addMonthsClamped(periodTo, 3);
  const approveDue = addMonthsClamped(periodTo, 6);
  const saved = await listStatements(pool, organizationId).catch(() => []);
  const latest = saved.find((s) => s.fiscalYear === year) ?? null;
  const preview = await previewStatement(pool, organizationId, { year }).catch(
    () => null,
  );
  const blockers =
    preview?.statement?.controls.filter((c) => !c.ok && c.severity === "blocker")
      .length ?? 0;
  const warnings =
    preview?.statement?.controls.filter((c) => !c.ok && c.severity === "warning")
      .length ?? 0;
  return {
    year,
    periodTo,
    prepareDue,
    approveDue,
    status: latest?.status ?? null,
    blockers,
    warnings,
    balanced: preview?.statement
      ? preview.statement.totalAssetsMinor ===
        preview.statement.totalLiabilitiesMinor
      : false,
  };
}

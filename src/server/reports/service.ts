import type { Pool } from "pg";
import { localDateInTimezone } from "@/domain/briefing";
import {
  buildFinancialReport,
  monthStart,
  monthlyReportPeriod,
  renderReportCsv,
  renderReportHtml,
  type FinancialReport,
  type ReportInput,
  type ReportPeriod,
  type ReportTaxInput,
} from "@/domain/reports";
import { seedAccounts } from "@/server/accounting/service";
import { latestFxRates } from "@/server/fx";
import { appendAudit } from "@/server/audit";
import { loadGrantFirewall } from "@/server/ngo/service";
import { fixedAssetsNetMinor } from "@/server/assets/service";
import {
  calculateTax,
  organizationContext,
  type OrganizationContext,
} from "@/server/tax/service";

/**
 * SALDO REPORTS service: loads confirmed organization data, builds the
 * deterministic report in the domain layer, persists saved reports and
 * runs the monthly autonomous generation. Tenant boundary and roles are
 * enforced by the API routes (guardOrganization); every query here is
 * scoped by organization_id.
 */

export class ReportError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function monthsInPeriod(period: ReportPeriod): string[] {
  const months: string[] = [];
  let cursor = monthStart(period.from);
  while (cursor <= period.to && months.length <= 12) {
    months.push(cursor.slice(0, 7));
    cursor = monthStart(cursor, -1);
  }
  return months;
}

async function loadTaxInput(
  pool: Pool,
  context: OrganizationContext,
  period: ReportPeriod,
): Promise<ReportTaxInput> {
  const warnings: string[] = [];
  let vatNet = 0;
  let vatKnown = false;
  let vatComplete = true;
  for (const month of monthsInPeriod(period)) {
    try {
      const calculation = await calculateTax(pool, context, "vat", month);
      if (calculation.amountMinor !== null || (calculation.excessMinor ?? 0) > 0) {
        vatKnown = true;
        vatNet += (calculation.amountMinor ?? 0) - (calculation.excessMinor ?? 0);
      }
      if (!calculation.completeness.complete) vatComplete = false;
      for (const warning of calculation.completeness.warnings) {
        if (!warnings.includes(warning)) warnings.push(warning);
      }
    } catch {
      vatComplete = false;
      const note = `Nie udało się policzyć szacunku VAT za ${month}.`;
      if (!warnings.includes(note)) warnings.push(note);
    }
  }

  // Accrued public-law obligations whose period already ended and which
  // are not marked done. VAT obligations are excluded — VAT is the
  // separate Tax Engine estimate above, never counted twice.
  const { rows } = await pool.query(
    `select kind, estimated_amount_minor
       from tax_obligations
      where organization_id = $1
        and period_end <= $2::date
        and status <> 'done'
        and kind in ('pit-advance', 'cit-advance', 'zus',
                     'pit-annual', 'cit-annual', 'zus-health-annual')`,
    [context.id, period.to],
  );
  let obligationsEstimatedMinor: number | null = null;
  if (rows.length > 0) {
    let sum = 0;
    let missing = 0;
    for (const row of rows as { estimated_amount_minor: string | number | null }[]) {
      if (row.estimated_amount_minor === null) missing += 1;
      else sum += Number(row.estimated_amount_minor);
    }
    obligationsEstimatedMinor = sum;
    if (missing > 0) {
      vatComplete = false;
      warnings.push(
        `${missing} obowiązków publicznoprawnych bez szacowanej kwoty — zobowiązania w bilansie mogą być zaniżone.`,
      );
    }
  }

  return {
    vatPayableMinor: vatKnown ? Math.max(0, vatNet) : null,
    vatExcessMinor: vatKnown ? Math.max(0, -vatNet) : 0,
    complete: vatComplete,
    warnings,
    obligationsEstimatedMinor,
  };
}

export async function loadReportInput(
  pool: Pool,
  context: OrganizationContext,
  period: ReportPeriod,
): Promise<ReportInput> {
  await seedAccounts(pool, context.id);
  const organizationId = context.id;

  const [
    accounts,
    journalLines,
    salesInvoices,
    purchaseInvoices,
    bankAccounts,
    transactions,
    pending,
    tax,
    firewall,
    unvalued,
    fxRates,
  ] = await Promise.all([
    pool.query(
      `select code, name, kind from accounts where organization_id = $1`,
      [organizationId],
    ),
    pool.query(
      `select coalesce(e.entry_date, (e.period || '-01')::date)::text as date,
              l.account_code, l.debit_minor, l.credit_minor
         from journal_lines l
         join journal_entries e on e.id = l.entry_id
        where e.organization_id = $1
          and e.status in ('posted', 'reversed')
          and coalesce(e.entry_date, (e.period || '-01')::date) <= $2::date`,
      [organizationId, period.to],
    ),
    pool.query(
      `select i.number, i.buyer_name, i.buyer_nip, i.document_type,
              i.corrected_number,
              (case when i.document_type = 'correction'
                    then coalesce(i.vat_settlement_date, i.issue_date)
                    when i.document_type = 'advance'
                    then coalesce(i.advance_received_date, i.issue_date)
                    else coalesce(i.sale_date, i.issue_date) end)::text as date,
              coalesce(i.payment_due_date, i.issue_date + 14)::text as due_date,
              coalesce(i.base_net_minor, i.net_minor) as net_minor,
              coalesce(i.base_vat_minor, i.vat_minor) as vat_minor,
              coalesce(i.base_gross_minor, i.gross_minor) as gross_minor,
              (case
                 when i.document_type = 'advance' then 0
                 when i.document_type = 'settlement'
                   then coalesce(i.order_total_net_minor, i.net_minor)
                 when i.document_type = 'correction'
                      and i.correction_target_kind = 'advance' then 0
                 else coalesce(i.base_net_minor, i.net_minor) end)
                as revenue_minor,
              i.status, i.currency, i.gross_minor as original_gross_minor,
              coalesce(sum(t.amount_minor) filter (
                where m.status = 'confirmed' and t.amount_minor > 0
                  and t.currency = 'PLN'
                  and t.booking_date <= $2::date), 0)
              + coalesce(sum(round(t.amount_minor * coalesce(i.fx_rate_micro, 1000000) / 1000000.0)) filter (
                where m.status = 'confirmed' and t.amount_minor > 0
                  and t.currency = i.currency and i.currency <> 'PLN'
                  and t.booking_date <= $2::date), 0) as paid_minor,
              coalesce(sum(t.amount_minor) filter (
                where m.status = 'confirmed' and t.amount_minor > 0
                  and t.currency = i.currency
                  and t.booking_date <= $2::date), 0) as paid_original_minor
         from sales_invoices i
         left join transaction_matches m on m.sales_invoice_id = i.id
         left join bank_transactions t on t.id = m.transaction_id
        where i.organization_id = $1
          and (i.document_type in ('invoice', 'advance', 'settlement')
               or i.status in ('accepted', 'issued_offline', 'imported'))
          and (case when i.document_type = 'correction'
                    then coalesce(i.vat_settlement_date, i.issue_date)
                    when i.document_type = 'advance'
                    then coalesce(i.advance_received_date, i.issue_date)
                    else coalesce(i.sale_date, i.issue_date) end) <= $2::date
        group by i.id`,
      [organizationId, period.to],
    ),
    pool.query(
      `select p.invoice_number, p.seller_name, p.seller_nip, p.document_type,
              od.evidence_id as original_evidence_id,
              (case when p.document_type = 'correction'
                    then coalesce(p.vat_settlement_date, p.received_date, p.issue_date)
                    when p.document_type in ('advance', 'settlement')
                    then coalesce(p.received_date, p.sale_date, p.issue_date)
                    else coalesce(p.sale_date, p.issue_date, p.extracted_at::date) end)::text as date,
              p.base_net_minor as net_minor, p.base_vat_minor as vat_minor,
              (case
                 when p.document_type = 'advance' then 0
                 when p.document_type = 'settlement'
                   then coalesce(p.full_net_minor, p.base_net_minor, 0)
                 else p.base_net_minor end) as cost_minor,
              p.base_gross_minor as gross_minor, d.evidence_id,
              p.currency, p.gross_minor as original_gross_minor,
              coalesce(-sum(t.amount_minor) filter (
                where m.status = 'confirmed' and t.amount_minor < 0
                  and t.currency = 'PLN'
                  and t.booking_date <= $2::date), 0)
              + coalesce(-sum(round(t.amount_minor * coalesce(p.fx_rate_micro, 1000000) / 1000000.0)) filter (
                where m.status = 'confirmed' and t.amount_minor < 0
                  and t.currency = p.currency and p.currency <> 'PLN'
                  and t.booking_date <= $2::date), 0) as paid_minor,
              coalesce(-sum(t.amount_minor) filter (
                where m.status = 'confirmed' and t.amount_minor < 0
                  and t.currency = p.currency
                  and t.booking_date <= $2::date), 0) as paid_original_minor
         from purchase_invoice_data p
         join documents d on d.id = p.document_id
         left join documents od on od.id = p.original_document_id
         left join transaction_matches m on m.document_id = p.document_id
         left join bank_transactions t on t.id = m.transaction_id
        where p.organization_id = $1
          and p.extraction_status = 'extracted'
          and p.review_status = 'confirmed'
          and (case when p.document_type = 'correction'
                    then coalesce(p.vat_settlement_date, p.received_date, p.issue_date)
                    when p.document_type in ('advance', 'settlement')
                    then coalesce(p.received_date, p.sale_date, p.issue_date)
                    else coalesce(p.sale_date, p.issue_date, p.extracted_at::date) end) <= $2::date
        group by p.document_id, d.evidence_id, od.evidence_id`,
      [organizationId, period.to],
    ),
    pool.query(
      `select currency, balance_minor from bank_accounts
        where organization_id = $1`,
      [organizationId],
    ),
    pool.query(
      `select booking_date::text as date, amount_minor, category,
              counterparty_name
         from bank_transactions
        where organization_id = $1 and currency = 'PLN'
          and booking_date >= $2::date and booking_date <= $3::date`,
      [organizationId, period.from, period.to],
    ),
    pool.query(
      `select
         (select count(*)::int from posting_proposals
           where organization_id = $1 and status = 'proposed')
           as pending_proposals,
         (select count(*)::int
            from purchase_invoice_data p
           where p.organization_id = $1
             and p.extraction_status = 'extracted'
             and not exists (
               select 1 from posting_proposals pp
                where pp.organization_id = $1
                  and pp.source_type = 'purchase-invoice'
                  and pp.source_id = p.document_id::text
                  and pp.status in ('proposed', 'approved', 'posted')))
           as unposted_documents`,
      [organizationId],
    ),
    loadTaxInput(pool, context, period),
    loadGrantFirewall(pool, organizationId).catch(() => undefined),
    pool.query(
      `select
         (select count(*)::int from sales_invoices
           where organization_id = $1 and currency <> 'PLN'
             and base_gross_minor is null)
         + (select count(*)::int from purchase_invoice_data
             where organization_id = $1 and extraction_status = 'extracted'
               and currency is not null and currency <> 'PLN'
               and base_gross_minor is null) as count`,
      [organizationId],
    ),
    latestFxRates(pool, period.to),
  ]);

  const pendingRow = pending.rows[0] as {
    pending_proposals: number;
    unposted_documents: number;
  };

  return {
    organizationKind: context.kind,
    taxRegime: context.taxRegime,
    period,
    generatedAt: new Date().toISOString(),
    accounts: (accounts.rows as Record<string, unknown>[]).map((row) => ({
      code: row.code as string,
      name: row.name as string,
      kind: row.kind as string,
    })),
    journalLines: (journalLines.rows as Record<string, unknown>[]).map(
      (row) => ({
        date: row.date as string,
        accountCode: row.account_code as string,
        debitMinor: Number(row.debit_minor),
        creditMinor: Number(row.credit_minor),
      }),
    ),
    salesInvoices: (salesInvoices.rows as Record<string, unknown>[]).map(
      (row) => ({
        number: row.number as string,
        date: row.date as string,
        dueDate: row.due_date as string,
        buyerName: row.buyer_name as string,
        buyerNip: (row.buyer_nip as string | null) ?? null,
        netMinor: Number(row.net_minor),
        vatMinor: Number(row.vat_minor),
        grossMinor: Number(row.gross_minor),
        status: row.status as string,
        documentType: row.document_type as string,
        correctedNumber: (row.corrected_number as string | null) ?? null,
        paidMinor: Number(row.paid_minor),
        revenueMinor: Number(row.revenue_minor ?? row.net_minor),
        currency: row.currency as string,
        openOriginalMinor: Math.max(
          0,
          Number(row.original_gross_minor) - Number(row.paid_original_minor),
        ),
      }),
    ),
    purchaseInvoices: (purchaseInvoices.rows as Record<string, unknown>[]).map(
      (row) => ({
        number: (row.invoice_number as string | null) ?? null,
        date: row.date as string,
        dueDate: null,
        sellerName: (row.seller_name as string | null) ?? null,
        sellerNip: (row.seller_nip as string | null) ?? null,
        netMinor: row.net_minor === null ? null : Number(row.net_minor),
        vatMinor: row.vat_minor === null ? null : Number(row.vat_minor),
        grossMinor: row.gross_minor === null ? null : Number(row.gross_minor),
        paidMinor: Number(row.paid_minor),
        documentType: row.document_type as string,
        costMinor: row.cost_minor === null ? null : Number(row.cost_minor),
        originalEvidenceId: (row.original_evidence_id as string | null) ?? null,
        evidenceId: (row.evidence_id as string | null) ?? null,
        currency: (row.currency as string | null) ?? null,
        openOriginalMinor:
          row.original_gross_minor === null
            ? 0
            : Math.max(
                0,
                Number(row.original_gross_minor) -
                  Number(row.paid_original_minor),
              ),
      }),
    ),
    bankAccounts: (bankAccounts.rows as Record<string, unknown>[]).map(
      (row) => ({
        currency: row.currency as string,
        balanceMinor:
          row.balance_minor === null ? null : Number(row.balance_minor),
      }),
    ),
    transactions: (transactions.rows as Record<string, unknown>[]).map(
      (row) => ({
        date: row.date as string,
        amountMinor: Number(row.amount_minor),
        category: row.category as string,
        counterpartyName: (row.counterparty_name as string | null) ?? null,
      }),
    ),
    tax,
    pendingProposals: pendingRow.pending_proposals,
    unpostedDocuments: pendingRow.unposted_documents,
    grantRestrictedMinor: firewall?.restrictedMinor ?? 0,
    fixedAssetsNetMinor: (
      await fixedAssetsNetMinor(pool, context.id, period.to.slice(0, 7)).catch(
        () => ({ netMinor: 0 }),
      )
    ).netMinor,
    inventoryMinor: await pool
      .query(
        `select coalesce(sum(value_minor), 0) as value from stock_balances
          where organization_id = $1`,
        [organizationId],
      )
      .then(({ rows }) => Number(rows[0]?.value ?? 0))
      .catch(() => 0),
    payrollCost: await pool.query(
      `select coalesce(sum(gross_total_minor),0)::bigint as gross,
              coalesce(sum(employer_cost_total_minor),0)::bigint as cost,
              count(*)::int as runs,
              (select count(distinct i.employee_id)::int
                 from payroll_items i join payroll_runs r2 on r2.id = i.run_id
                where r2.organization_id = $1
                  and r2.status in ('approved','paid')
                  and r2.period >= $2 and r2.period <= $3) as employees
         from payroll_runs
        where organization_id = $1 and status in ('approved','paid')
          and period >= $2 and period <= $3`,
      [context.id, period.from.slice(0, 7), period.to.slice(0, 7)],
    ).then(({ rows }) => {
      const row = rows[0] as Record<string, unknown>;
      return Number(row.runs) > 0
        ? {
            grossMinor: Number(row.gross),
            employerCostMinor: Number(row.cost),
            employees: Number(row.employees),
            runsApproved: Number(row.runs),
          }
        : null;
    }).catch(() => null),
    baseCurrency: context.baseCurrency,
    fxRates,
    unvaluedForeignCount: Number(
      (unvalued.rows[0] as { count: string | number }).count,
    ),
  };
}

export async function buildReportForOrganization(
  pool: Pool,
  organizationId: string,
  period: ReportPeriod,
  kind: "summary" | "monthly" = "summary",
): Promise<{ context: OrganizationContext; report: FinancialReport }> {
  const context = await organizationContext(pool, organizationId);
  if (!context) throw new ReportError(404, "Nie znaleziono organizacji.");
  const input = await loadReportInput(pool, context, period);
  return { context, report: buildFinancialReport(input, kind) };
}

export interface SavedReport {
  readonly id: string;
  readonly kind: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly generationSource: string;
  readonly generatedAt: string;
  readonly payload?: FinancialReport;
}

function mapSavedReport(
  row: Record<string, unknown>,
  withPayload: boolean,
): SavedReport {
  return {
    id: row.id as string,
    kind: row.kind as string,
    periodStart: String(row.period_start).slice(0, 10),
    periodEnd: String(row.period_end).slice(0, 10),
    generationSource: row.generation_source as string,
    generatedAt:
      row.generated_at instanceof Date
        ? row.generated_at.toISOString()
        : String(row.generated_at),
    ...(withPayload ? { payload: row.payload as FinancialReport } : {}),
  };
}

export async function listSavedReports(
  pool: Pool,
  organizationId: string,
): Promise<SavedReport[]> {
  const { rows } = await pool.query(
    `select id, kind, period_start::text as period_start,
            period_end::text as period_end, generation_source, generated_at
       from reports
      where organization_id = $1
      order by period_end desc, generated_at desc
      limit 60`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((row) =>
    mapSavedReport(row, false),
  );
}

/**
 * Generate and persist a report. Idempotent per kind+period: without
 * force, an existing report is returned unchanged (created=false) — the
 * monthly cron can be poked repeatedly without duplicating history.
 */
export async function generateAndSaveReport(
  pool: Pool,
  organizationId: string,
  period: ReportPeriod,
  options: {
    kind: "summary" | "monthly";
    source: "manual" | "cron";
    userId: string | null;
    force?: boolean;
  },
): Promise<{ saved: SavedReport; created: boolean; organizationName: string }> {
  const { context, report } = await buildReportForOrganization(
    pool,
    organizationId,
    period,
    options.kind,
  );
  const client = await pool.connect();
  try {
    await client.query("begin");
    const existing = await client.query(
      `select id, kind, period_start::text as period_start,
              period_end::text as period_end, generation_source,
              generated_at, payload
         from reports
        where organization_id = $1 and kind = $2
          and period_start = $3::date and period_end = $4::date
        for update`,
      [organizationId, options.kind, period.from, period.to],
    );
    if (existing.rows.length > 0 && !options.force) {
      await client.query("commit");
      return {
        saved: mapSavedReport(existing.rows[0] as Record<string, unknown>, true),
        created: false,
        organizationName: context.legalName,
      };
    }
    const { rows } = await client.query(
      `insert into reports
         (organization_id, kind, period_start, period_end, payload,
          generated_by, generation_source)
       values ($1, $2, $3::date, $4::date, $5::jsonb, $6, $7)
       on conflict (organization_id, kind, period_start, period_end)
       do update set payload = excluded.payload,
                     generated_by = excluded.generated_by,
                     generation_source = excluded.generation_source,
                     generated_at = now()
       returning id, kind, period_start::text as period_start,
                 period_end::text as period_end, generation_source,
                 generated_at, payload`,
      [
        organizationId,
        options.kind,
        period.from,
        period.to,
        JSON.stringify(report),
        options.userId,
        options.source,
      ],
    );
    const saved = mapSavedReport(rows[0] as Record<string, unknown>, true);
    await appendAudit(client, {
      organizationId,
      actor: options.userId ?? "system:reports-cron",
      action: "report.generated",
      subject: saved.id,
      details: {
        kind: options.kind,
        periodStart: period.from,
        periodEnd: period.to,
        source: options.source,
        forced: String(Boolean(options.force)),
        complete: String(report.completeness.complete),
        sourceOfPl: report.profitAndLoss.source,
      },
      occurredAt: new Date().toISOString(),
    });
    await client.query("commit");
    return { saved, created: true, organizationName: context.legalName };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function getSavedReport(
  pool: Pool,
  organizationId: string,
  reportId: string,
): Promise<SavedReport | null> {
  const { rows } = await pool.query(
    `select id, kind, period_start::text as period_start,
            period_end::text as period_end, generation_source,
            generated_at, payload
       from reports
      where organization_id = $1 and id = $2`,
    [organizationId, reportId],
  );
  if (rows.length === 0) return null;
  return mapSavedReport(rows[0] as Record<string, unknown>, true);
}

export async function exportSavedReport(
  pool: Pool,
  organizationId: string,
  reportId: string,
  format: "csv" | "html",
  userId: string,
): Promise<{ content: string; contentType: string; filename: string } | null> {
  const saved = await getSavedReport(pool, organizationId, reportId);
  if (!saved?.payload) return null;
  const context = await organizationContext(pool, organizationId);
  const organizationName = context?.legalName ?? "Organizacja";
  const content =
    format === "csv"
      ? renderReportCsv(saved.payload, organizationName)
      : renderReportHtml(saved.payload, organizationName);
  const client = await pool.connect();
  try {
    await client.query("begin");
    await appendAudit(client, {
      organizationId,
      actor: userId,
      action: "report.exported",
      subject: saved.id,
      details: { format, kind: saved.kind },
      occurredAt: new Date().toISOString(),
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return {
    content,
    contentType:
      format === "csv" ? "text/csv; charset=utf-8" : "text/html; charset=utf-8",
    filename: `saldo-raport-${saved.periodStart}-${saved.periodEnd}.${format}`,
  };
}

/**
 * Monthly autonomous reporting: for every organization, generate the
 * report for the previous calendar month (Europe/Warsaw). Idempotent —
 * organizations that already have the report are skipped, so the cron
 * can run daily and only the first run of a month creates anything.
 */
export async function runMonthlyReportsCron(
  pool: Pool,
  now: Date = new Date(),
): Promise<{
  period: ReportPeriod;
  organizations: number;
  created: number;
  skipped: number;
  failed: number;
}> {
  const localDate = localDateInTimezone(now, "Europe/Warsaw");
  const period = monthlyReportPeriod(localDate);
  const { rows } = await pool.query(`select id from organizations`);
  let created = 0;
  let skipped = 0;
  let failed = 0;
  for (const row of rows as { id: string }[]) {
    try {
      const result = await generateAndSaveReport(pool, row.id, period, {
        kind: "monthly",
        source: "cron",
        userId: null,
      });
      if (result.created) created += 1;
      else skipped += 1;
    } catch {
      failed += 1;
    }
  }
  return {
    period,
    organizations: rows.length,
    created,
    skipped,
    failed,
  };
}

/** Compact context for the CFO agent (margin trend, concentration, cash). */
export interface CfoReportContext {
  readonly periodLabel: string;
  readonly marginPercent: number | null;
  readonly previousMarginPercent: number | null;
  readonly concentrationTop1Percent: number | null;
  readonly concentrationTop3Percent: number | null;
  readonly topCounterpartyName: string | null;
  readonly operatingResultMinor: number | null;
  readonly cashFlowNetMinor: number | null;
}

export async function loadCfoReportContext(
  pool: Pool,
  organizationId: string,
): Promise<CfoReportContext | undefined> {
  const localDate = localDateInTimezone(new Date(), "Europe/Warsaw");
  const period = monthlyReportPeriod(localDate);
  const { report } = await buildReportForOrganization(
    pool,
    organizationId,
    period,
    "monthly",
  );
  if (report.profitAndLoss.source === "none") return undefined;
  return {
    periodLabel: period.label,
    marginPercent: report.profitAndLoss.marginPercent,
    previousMarginPercent: report.comparison.previous.marginPercent,
    concentrationTop1Percent: report.costStructure.concentrationTop1Percent,
    concentrationTop3Percent: report.costStructure.concentrationTop3Percent,
    topCounterpartyName:
      report.costStructure.topCounterparties[0]?.name ?? null,
    operatingResultMinor: report.profitAndLoss.operatingResultMinor,
    cashFlowNetMinor: report.cashFlow.netMinor,
  };
}

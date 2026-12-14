import type { Pool } from "pg";
import {
  detectRecurringCharges,
  forecastCashflow,
  historicalDelayDays,
  type CashflowForecast,
  type ForecastReceivable,
  type MonthlyHistory,
  type ScheduledFlow,
} from "@/domain/forecast";
import { verifyForecast, type RedTeamVerification } from "@/domain/redteam";
import { recordVerification } from "@/server/redteam/service";
import {
  buildTwin,
  invoiceDueDate,
  openReceivables,
  type DigitalTwin,
  type TwinInput,
} from "@/domain/twin";
import type { AgentExtras } from "@/domain/agents";
import { expandRecurringObligation } from "@/domain/contracts";
import {
  loadTaxContext,
  organizationContext,
} from "@/server/tax/service";
import { loadAccountingAgentContext } from "@/server/accounting/service";
import { loadCfoReportContext } from "@/server/reports/service";
import {
  loadGrantFirewall,
  loadNgoAgentContext,
} from "@/server/ngo/service";
import { latestFxRates } from "@/server/fx";
import { fixedAssetsNetMinor } from "@/server/assets/service";
import { inventorySummary } from "@/server/inventory/service";
import { payrollContext } from "@/server/payroll/service";
import { jpkReadiness } from "@/server/tax/jpk";
import { statementReadiness } from "@/server/statements/service";
import { annualReturnReadiness } from "@/server/tax/annual";
import {
  loadLegalContext,
  loadScoutContext,
} from "@/server/scout-legal/service";
import { loadCrmAgentContext } from "@/server/crm/service";
import { loadCollectionsAgentContext } from "@/server/collections/service";
import { loadSalesAgentContext } from "@/server/sales/service";
import { loadBankingAgentContext } from "@/server/banking/service";
import { loadBrainContext } from "@/server/agents/brain-context";
import { loadHouseholdAgentContext } from "@/server/household/service";
import { loadGovernanceAgentContext } from "@/server/governance/service";
import { loadControllingAgentContext } from "@/server/controlling/service";
import { loadProjectsAgentContext } from "@/server/projects/service";

/**
 * Loads the organization's confirmed data and builds the Digital Twin,
 * cash-flow forecast and agent extras from it. All aggregation logic lives
 * in the pure domain modules; this layer only queries.
 */

export interface TwinBundle {
  readonly twin: DigitalTwin;
  readonly forecast: CashflowForecast;
  /** RED TEAM independent recalculation of the forecast (F-04). */
  readonly forecastVerification: RedTeamVerification;
  readonly extras: AgentExtras;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function loadTwinBundle(
  pool: Pool,
  organizationId: string,
  options: { asOf?: string; forecastDays?: number; recordVerification?: boolean; actorUserId?: string } = {},
): Promise<TwinBundle> {
  const asOf = options.asOf ?? today();

  const [accounts, transactions, invoices, documents, ksef, banking, payments] =
    await Promise.all([
      pool.query(
        `select id, name, currency, balance_minor, balance_updated_at, nature
           from bank_accounts where organization_id = $1`,
        [organizationId],
      ),
      pool.query(
        `select id, booking_date::text as booking_date, amount_minor, category,
                counterparty_name, title, match_status
           from bank_transactions
          where organization_id = $1 and currency = 'PLN' and booking_date > $2::date - interval '200 days'
          order by booking_date`,
        [organizationId, asOf],
      ),
      pool.query(
        `select i.id, i.number, i.buyer_name, i.buyer_nip,
                i.issue_date::text as issue_date,
                i.payment_due_date::text as payment_due_date,
                coalesce(i.base_gross_minor, i.gross_minor) as gross_minor,
                coalesce(i.base_vat_minor, i.vat_minor) as vat_minor, i.status,
                i.document_type, i.correction_root_invoice_id,
                coalesce(sum(t.amount_minor) filter (
                  where m.status = 'confirmed' and t.amount_minor > 0
                    and t.currency = 'PLN'), 0)
                + coalesce(sum(round(t.amount_minor * coalesce(i.fx_rate_micro, 1000000) / 1000000.0)) filter (
                  where m.status = 'confirmed' and t.amount_minor > 0
                    and t.currency = i.currency and i.currency <> 'PLN'), 0)
                as paid_minor
           from sales_invoices i
           left join transaction_matches m on m.sales_invoice_id = i.id
           left join bank_transactions t on t.id = m.transaction_id
          where i.organization_id = $1
          group by i.id`,
        [organizationId],
      ),
      pool.query(
        `select id, status, source, received_at from documents
          where organization_id = $1 order by received_at desc limit 500`,
        [organizationId],
      ),
      pool.query(
        `select status, last_sync_at from ksef_connections
          where organization_id = $1`,
        [organizationId],
      ),
      pool.query(
        `select status, last_sync_at from bank_connections
          where organization_id = $1`,
        [organizationId],
      ),
      // Confirmed payments per buyer, for historical delay estimation.
      pool.query(
        `select i.buyer_nip, i.buyer_name,
                i.issue_date::text as issue_date,
                i.payment_due_date::text as payment_due_date,
                t.booking_date::text as paid_date
           from transaction_matches m
           join sales_invoices i on i.id = m.sales_invoice_id
           join bank_transactions t on t.id = m.transaction_id
          where m.organization_id = $1 and m.status = 'confirmed'
            and t.amount_minor > 0`,
        [organizationId],
      ),
    ]);

  const txInputs = transactions.rows.map((row) => ({
    id: row.id as string,
    bookingDate: row.booking_date as string,
    amountMinor: Number(row.amount_minor),
    category: row.category as string,
    counterpartyName: (row.counterparty_name as string | null) ?? null,
    title: (row.title as string) ?? "",
    matchStatus: row.match_status as string,
  }));

  // Effective corrections adjust the root receivable; correction rows
  // are not independent open items (no double counting). Pending
  // corrections do not move receivables until issued/accepted.
  const correctionByRoot = new Map<string, { gross: number; vat: number }>();
  for (const row of invoices.rows) {
    if (row.document_type !== "correction") continue;
    if (!["accepted", "issued_offline", "imported"].includes(row.status as string)) continue;
    const rootId = row.correction_root_invoice_id as string;
    const entry = correctionByRoot.get(rootId) ?? { gross: 0, vat: 0 };
    entry.gross += Number(row.gross_minor);
    entry.vat += Number(row.vat_minor);
    correctionByRoot.set(rootId, entry);
  }
  const invoiceInputs = invoices.rows
    .filter((row) => row.document_type !== "correction")
    .map((row) => {
      const correction = correctionByRoot.get(row.id as string);
      return {
        id: row.id as string,
        number: row.number as string,
        buyerName: row.buyer_name as string,
        buyerNip: (row.buyer_nip as string | null) ?? null,
        issueDate: row.issue_date as string,
        paymentDueDate: (row.payment_due_date as string | null) ?? null,
        grossMinor: Number(row.gross_minor) + (correction?.gross ?? 0),
        vatMinor: Number(row.vat_minor) + (correction?.vat ?? 0),
        status: row.status as string,
        // An advance invoice documents money already received: it is
        // never an open receivable. The settlement remainder is.
        paidMinor:
          row.document_type === "advance"
            ? Number(row.gross_minor) + (correction?.gross ?? 0)
            : Number(row.paid_minor),
      };
    });

  const orgContext = await organizationContext(pool, organizationId);
  // GRANT FIREWALL (NGO only; undefined for other kinds): restricted
  // grant/donation cash is separated from free cash in the twin.
  const grantFirewall = await loadGrantFirewall(pool, organizationId).catch(
    () => undefined,
  );
  const fxRates = await latestFxRates(pool, asOf).catch(() => new Map());
  const payroll = await payrollContext(pool, organizationId, asOf).catch(
    () => undefined,
  );
  const taxContext = orgContext
    ? await loadTaxContext(pool, orgContext, asOf)
    : null;

  const ksefRow = ksef.rows[0] as
    | { status: string; last_sync_at: string | Date | null }
    | undefined;
  const activeBanking = banking.rows.filter((r) => r.status === "active");
  const bankingLastSync = activeBanking
    .map((r) => r.last_sync_at as string | Date | null)
    .filter((v): v is string | Date => v !== null)
    .map((v) => new Date(v).toISOString())
    .sort()
    .at(-1);

  const input: TwinInput = {
    organizationId,
    asOf,
    accounts: accounts.rows.map((row) => ({
      id: row.id as string,
      name: (row.name as string | null) ?? null,
      currency: row.currency as string,
      balanceMinor:
        row.balance_minor === null ? null : Number(row.balance_minor),
      balanceUpdatedAt: row.balance_updated_at
        ? new Date(row.balance_updated_at as string | Date).toISOString()
        : null,
      declared: row.nature === "declared-opening-balance",
    })),
    transactions: txInputs,
    invoices: invoiceInputs,
    documents: documents.rows.map((row) => ({
      id: row.id as string,
      status: row.status as string,
      source: row.source as string,
      receivedAt: new Date(row.received_at as string | Date).toISOString(),
    })),
    integrations: {
      ksefConnected: ksefRow?.status === "connected",
      ksefLastSyncAt: ksefRow?.last_sync_at
        ? new Date(ksefRow.last_sync_at).toISOString()
        : null,
      bankingActiveConnections: activeBanking.length,
      bankingLastSyncAt: bankingLastSync ?? null,
    },
    grantFirewall,
    inventory: await inventorySummary(pool, organizationId)
      .then((summary) => ({
        valueMinor: summary.valueMinor,
        productCount: summary.productCount,
        warehouseCount: summary.warehouseCount,
        lowStockCount: summary.lowStock.length,
      }))
      .catch(() => undefined),
    fixedAssets: await fixedAssetsNetMinor(
      pool,
      organizationId,
      asOf.slice(0, 7),
    ).catch(() => undefined),
    fxRates,
    payroll: payroll
      ? {
          employeeCount: payroll.employeeCount,
          monthlyEmployerCostMinor: payroll.monthlyEmployerCostMinor,
          unpaidNetMinor: payroll.unpaidApproved.reduce(
            (sum, run) => sum + run.netTotalMinor, 0),
          zusDueMinor: payroll.unpaidApproved.reduce(
            (sum, run) => sum + run.zusTotalMinor, 0),
          pitDueMinor: payroll.unpaidApproved.reduce(
            (sum, run) => sum + run.pitTotalMinor, 0),
        }
      : undefined,
    tax: taxContext
      ? {
          period: taxContext.vat.period,
          vatOutputMinor:
            taxContext.vat.breakdown.find((l) =>
              l.label.startsWith("VAT należny"),
            )?.amountMinor ?? 0,
          vatInputMinor:
            taxContext.vat.breakdown.find((l) =>
              l.label.startsWith("VAT naliczony"),
            )?.amountMinor ?? 0,
          vatPayableMinor: taxContext.vat.amountMinor,
          vatExcessMinor: taxContext.vat.excessMinor ?? 0,
          vatDueDate:
            taxContext.obligations.find(
              (o) =>
                o.kind === "vat-jpk" && o.period === taxContext.vat.period,
            )?.dueDate ?? asOf,
          complete: taxContext.vat.completeness.complete,
          warnings: taxContext.warnings,
          nextObligation: taxContext.nextObligation
            ? {
                kind: taxContext.nextObligation.kind,
                period: taxContext.nextObligation.period,
                title: taxContext.nextObligation.title,
                dueDate: taxContext.nextObligation.dueDate,
                estimatedAmountMinor:
                  taxContext.nextObligation.estimatedAmountMinor,
                status: taxContext.nextObligation.status,
              }
            : null,
        }
      : undefined,
  };

  const twin = buildTwin(input);

  // Historical payment delay per buyer (NIP when present, else name).
  const delayByBuyer = new Map<string, { dueDate: string; paidDate: string }[]>();
  for (const row of payments.rows) {
    const key =
      (row.buyer_nip as string | null) ?? (row.buyer_name as string).toLowerCase();
    const list = delayByBuyer.get(key) ?? [];
    list.push({
      dueDate: invoiceDueDate({
        issueDate: row.issue_date as string,
        paymentDueDate: (row.payment_due_date as string | null) ?? null,
      }),
      paidDate: row.paid_date as string,
    });
    delayByBuyer.set(key, list);
  }

  const forecastReceivables: ForecastReceivable[] = openReceivables(
    invoiceInputs,
    asOf,
  ).map((item) => ({
    invoiceId: item.invoiceId,
    number: item.number,
    buyerName: item.buyerName,
    dueDate: item.dueDate,
    openMinor: item.openMinor,
    historicalDelayDays: historicalDelayDays(
      delayByBuyer.get(item.buyerNip ?? item.buyerName.toLowerCase()) ?? [],
    ),
  }));

  const forecastDays = options.forecastDays ?? 90;
  const horizonEnd = new Date(
    Date.parse(`${asOf}T00:00:00Z`) + forecastDays * 86400000,
  ).toISOString().slice(0, 10);

  // F-13: every known obligation enters the forecast with its source.
  // Contract recurring payments (incl. loan/leasing installments);
  // PLN only, foreign currency stays explicit in the contracts module
  // instead of an invented FX conversion.
  const contractObligations = await pool
    .query(
      `select o.title, o.amount_minor, o.due_date::text as due_date,
              o.recurrence, c.end_date::text as end_date, c.contract_type
         from contract_obligations o
         join contracts c on c.id = o.contract_id
        where o.organization_id = $1 and o.status = 'open'
          and o.kind = 'payment' and o.currency = 'PLN'
          and o.amount_minor is not null
          and c.status in ('signed', 'active', 'expiring')`,
      [organizationId],
    )
    .catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const contractFlows: ScheduledFlow[] = contractObligations.rows.flatMap((row) =>
    expandRecurringObligation(
      {
        dueDate: row.due_date as string,
        amountMinor: Number(row.amount_minor),
        recurrence: row.recurrence as "monthly" | "quarterly" | "yearly" | null,
        title: row.title as string,
      },
      asOf,
      forecastDays,
      (row.end_date as string | null) ?? null,
    ).map((flow) => ({
      date: flow.date,
      label: flow.label,
      amountMinor: -flow.amountMinor,
      kind: (row.contract_type === "loan" || row.contract_type === "leasing"
        ? "loan"
        : "contract") as ScheduledFlow["kind"],
      source: "contract-obligation",
      certainty: "confirmed" as const,
    })),
  );

  // Purchase payables and supplier advances: confirmed documents,
  // open amount = gross minus confirmed bank matches. Explicit due
  // date when extracted (migration 0036); otherwise the stated
  // assumption sale/issue + 14 days, marked estimated. Corrections
  // are excluded — they reduce a payable, they are not cash inflow.
  const payables = await pool
    .query(
      `select p.document_id, p.seller_name, p.invoice_number,
              p.document_type, p.base_gross_minor as gross_minor,
              p.payment_due_date::text as payment_due_date,
              (coalesce(p.sale_date, p.issue_date)
                + interval '14 days')::date::text as assumed_due_date,
              coalesce(sum(-t.amount_minor) filter (
                where m.status = 'confirmed' and t.amount_minor < 0
                  and t.currency = 'PLN'), 0) as paid_minor
         from purchase_invoice_data p
         left join transaction_matches m on m.document_id = p.document_id
         left join bank_transactions t on t.id = m.transaction_id
        where p.organization_id = $1
          and p.extraction_status = 'extracted'
          and p.review_status = 'confirmed'
          and p.document_type in ('invoice', 'advance', 'settlement')
          and p.base_gross_minor is not null and p.base_gross_minor > 0
        group by p.document_id`,
      [organizationId],
    )
    .catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const payableFlows: ScheduledFlow[] = payables.rows.flatMap((row) => {
    const openMinor = Number(row.gross_minor) - Number(row.paid_minor);
    const dueDate = (row.payment_due_date as string | null) ??
      (row.assumed_due_date as string | null);
    if (openMinor <= 0 || !dueDate || dueDate > horizonEnd) return [];
    const advance = row.document_type === "advance";
    return [{
      date: dueDate,
      label: `${advance ? "Zaliczka do dostawcy" : "Zobowiązanie zakupowe"} ${row.invoice_number ?? ""} (${row.seller_name ?? "dostawca"})`.trim(),
      amountMinor: -openMinor,
      kind: advance ? "advance-out" as const : "payable" as const,
      source: "purchase-invoice",
      certainty: row.payment_due_date
        ? "confirmed" as const
        : "estimated" as const,
    }];
  });

  // Tax/ZUS obligations from the Tax Engine calendar. VAT comes from
  // here (not vatDue) so it is counted once; pit-payer-advance and
  // annual PIT-4R/PIT-11 summaries are excluded because payroll flows
  // below already carry the payer PIT, and the ZUS obligation for a
  // payroll period replaces the payroll ZUS flow (no double count).
  const taxFlows: ScheduledFlow[] = (taxContext?.obligations ?? [])
    .filter((o) =>
      o.status !== "done" &&
      (o.estimatedAmountMinor ?? 0) > 0 &&
      o.dueDate <= horizonEnd &&
      !["pit-payer-advance", "pit-4r", "pit-11", "vat-jpk-evidence"]
        .includes(o.kind))
    .map((o) => ({
      date: o.dueDate,
      label: `${o.title} ${o.period}`,
      amountMinor: -(o.estimatedAmountMinor as number),
      kind: o.kind === "zus" || o.kind === "zus-health-annual"
        ? "zus" as const
        : o.kind === "vat-jpk"
          ? "vat" as const
          : "tax" as const,
      source: "tax-calendar",
      certainty: o.amountComplete
        ? "confirmed" as const
        : "estimated" as const,
    }));
  const zusObligationPeriods = new Set(
    (taxContext?.obligations ?? [])
      .filter((o) => o.kind === "zus" && (o.estimatedAmountMinor ?? 0) > 0 &&
        o.status !== "done")
      .map((o) => o.period),
  );

  const payrollFlows: ScheduledFlow[] = (payroll?.unpaidApproved ?? [])
    .flatMap((run) => {
      const zusDue = taxContext?.obligations.find(
        (o) => o.kind === "zus" && o.period === run.period,
      )?.dueDate ?? run.paymentDate;
      const pitDue = taxContext?.obligations.find(
        (o) => o.kind === "pit-payer-advance" && o.period === run.period,
      )?.dueDate ?? run.paymentDate;
      const flows: ScheduledFlow[] = [{
        date: run.paymentDate,
        label: `Wynagrodzenia netto ${run.period}`,
        amountMinor: -run.netTotalMinor,
        kind: "payroll", source: "payroll-run", certainty: "confirmed",
      }, {
        date: pitDue,
        label: `Zaliczka PIT płatnika ${run.period}`,
        amountMinor: -run.pitTotalMinor,
        kind: "payroll", source: "payroll-run", certainty: "confirmed",
      }];
      if (!zusObligationPeriods.has(run.period)) {
        flows.push({
          date: zusDue,
          label: `Składki ZUS ${run.period}`,
          amountMinor: -run.zusTotalMinor,
          kind: "zus", source: "payroll-run", certainty: "confirmed",
        });
      }
      return flows;
    });

  // Collection installments: agreed inflow schedule from collections.
  const installments = await pool
    .query(
      `select i.due_date::text as due_date, i.amount_minor, i.paid_minor,
              c.id as case_id
         from collection_installments i
         join collection_cases c on c.id = i.case_id
        where i.organization_id = $1 and i.status in ('open', 'overdue')
          and i.due_date <= $2::date`,
      [organizationId, horizonEnd],
    )
    .catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const installmentFlows: ScheduledFlow[] = installments.rows.flatMap((row) => {
    const openMinor = Number(row.amount_minor) - Number(row.paid_minor);
    if (openMinor <= 0) return [];
    return [{
      date: row.due_date as string,
      label: "Rata ugody windykacyjnej",
      amountMinor: openMinor,
      kind: "installment" as const,
      source: "collection-installment",
      certainty: "confirmed" as const,
    }];
  });

  // Grant tranches are restricted inflow (Grant Firewall): reported,
  // never added to free cash.
  const tranches = await pool
    .query(
      `select t.label, t.planned_date::text as planned_date,
              t.planned_amount_minor, p.name as project_name
         from grant_tranches t
         join grant_projects p on p.id = t.project_id
        where t.organization_id = $1 and t.received_date is null
          and t.planned_date <= $2::date and p.status = 'active'`,
      [organizationId, horizonEnd],
    )
    .catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const restrictedInflows: ScheduledFlow[] = tranches.rows.map((row) => ({
    date: row.planned_date as string,
    label: `Transza grantu ${row.project_name}: ${row.label} (środki zastrzeżone)`,
    amountMinor: Number(row.planned_amount_minor),
    kind: "grant" as const,
    source: "grant-tranche",
    certainty: "planned" as const,
  }));

  // PFRON wage-subsidy packages (Wn-D): expected inflow only. Until
  // the payment from PFRON is confirmed (package status
  // paid_confirmed) the amount is reported as expectedInflows and
  // never enters free cash or any scenario.
  const pfronPackages = await pool
    .query(
      `select period, total_subsidy_minor, status
         from pfron_packages
        where organization_id = $1
          and status in ('prepared', 'submitted_manually')
          and total_subsidy_minor > 0`,
      [organizationId],
    )
    .catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const expectedInflows: ScheduledFlow[] = (
    pfronPackages.rows as Record<string, unknown>[]
  ).map((row) => {
    const period = row.period as string;
    const [y, m] = period.split("-").map(Number);
    const deadline = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-25`;
    return {
      date: deadline,
      label:
        `Dofinansowanie PFRON (Wn-D) za ${period} — wpływ oczekiwany ` +
        `(${row.status === "prepared" ? "pakiet przygotowany, do złożenia w SODiR" : "złożony w SODiR, oczekuje na wypłatę"}), nie jest wolną gotówką`,
      amountMinor: Number(row.total_subsidy_minor),
      kind: "grant" as const,
      source: "pfron-package",
      certainty: "planned" as const,
    };
  });

  // Seasonality history: complete months of PLN bank inflow.
  const history = await pool
    .query(
      `select to_char(booking_date, 'YYYY-MM') as month,
              coalesce(sum(amount_minor) filter (where amount_minor > 0), 0)::bigint as inflow,
              coalesce(sum(-amount_minor) filter (where amount_minor < 0), 0)::bigint as outflow
         from bank_transactions
        where organization_id = $1 and currency = 'PLN'
          and booking_date >= $2::date - interval '24 months'
          and booking_date < date_trunc('month', $2::date)
        group by month order by month`,
      [organizationId, asOf],
    )
    .catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const monthlyHistory: MonthlyHistory[] = history.rows.map((row) => ({
    month: row.month as string,
    inflowMinor: Number(row.inflow),
    outflowMinor: Number(row.outflow),
  }));

  const forecast = forecastCashflow({
    asOf,
    days: forecastDays,
    // Forecast starts from FREE cash only; restricted grant funds are
    // reported as excluded, never spent by the projection.
    startingMinor: twin.cash.freeMinor,
    restrictedExcludedMinor: twin.cash.restrictedMinor,
    receivables: forecastReceivables,
    recurringCharges: detectRecurringCharges(txInputs),
    // VAT is inside taxFlows from the obligation calendar; passing
    // vatDue too would count it twice.
    vatDue: null,
    scheduledFlows: [
      ...payableFlows, ...taxFlows, ...payrollFlows,
      ...contractFlows, ...installmentFlows,
    ],
    restrictedInflows,
    expectedInflows,
    monthlyHistory,
  });

  // F-04: RED TEAM independently recalculates the forecast; the
  // registry entry is written on explicit forecast reads, not on
  // every internal bundle load.
  const forecastVerification = verifyForecast(forecast);
  if (options.recordVerification) {
    await recordVerification(pool, {
      organizationId,
      subjectId: `forecast:${asOf}:${forecastDays}`,
      checkedBy: options.actorUserId ?? null,
      verification: forecastVerification,
    });
  }

  const accountingContext = await loadAccountingAgentContext(
    pool,
    organizationId,
    asOf,
  ).catch(() => undefined);

  const ngoContext = await loadNgoAgentContext(pool, organizationId).catch(
    () => undefined,
  );

  const reportContext = await loadCfoReportContext(pool, organizationId).catch(
    () => undefined,
  );

  const scoutContext = await loadScoutContext(
    pool,
    organizationId,
    twin,
    txInputs,
  ).catch(() => undefined);

  const legalContext = await loadLegalContext(
    pool,
    organizationId,
    asOf,
  ).catch(() => undefined);

  const extras: AgentExtras = {
    statements: await statementReadiness(pool, organizationId, asOf).catch(
      () => null,
    ),
    annualTax: await annualReturnReadiness(pool, organizationId, asOf).catch(
      () => null,
    ),
    crm: await loadCrmAgentContext(pool, organizationId).catch(
      () => undefined,
    ),
    collections: await loadCollectionsAgentContext(
      pool, organizationId, asOf,
    ).catch(() => undefined),
    sales: await loadSalesAgentContext(pool, organizationId, asOf).catch(
      () => undefined,
    ),
    banking: await loadBankingAgentContext(pool, organizationId, asOf).catch(
      () => undefined,
    ),
    brain: await loadBrainContext(pool, organizationId, asOf).catch(
      () => undefined,
    ),
    household:
      (await loadHouseholdAgentContext(pool, organizationId, asOf).catch(
        () => null,
      )) ?? undefined,
    governance:
      (await loadGovernanceAgentContext(pool, organizationId, asOf).catch(
        () => null,
      )) ?? undefined,
    controlling:
      (await loadControllingAgentContext(pool, organizationId, asOf).catch(
        () => null,
      )) ?? undefined,
    projects:
      (await loadProjectsAgentContext(pool, organizationId).catch(
        () => null,
      )) ?? undefined,
    accounting: accountingContext,
    ngo: ngoContext,
    reports: reportContext,
    scout: scoutContext,
    legal: legalContext,
    payroll: payroll
      ? {
          employeeCount: payroll.employeeCount,
          activeContracts: payroll.activeContracts,
          contractsEndingSoon: payroll.contractsEndingSoon,
          missingIbanCount: payroll.missingIbanCount,
          latestRunPeriod: payroll.latestRun?.period ?? null,
          latestRunStatus: payroll.latestRun?.status ?? null,
          unpaidApproved: payroll.unpaidApproved,
          deadlines: (taxContext?.obligations ?? [])
            .filter((o) => ["zus", "pit-payer-advance"].includes(o.kind) &&
              o.status !== "done")
            .map((o) => ({
              kind: o.kind,
              dueDate: o.dueDate,
              amountMinor: o.estimatedAmountMinor,
            })),
        }
      : undefined,
    transactions: txInputs,
    problematicInvoices: invoices.rows
      .filter((row) => ["rejected", "needs_reconciliation"].includes(row.status as string))
      .map((row) => ({
        id: row.id as string,
        number: row.number as string,
        status: row.status as string,
      })),
    pendingDocumentsOld: input.documents
      .filter(
        (d) =>
          (d.status === "received" || d.status === "processing") &&
          Date.parse(d.receivedAt) < Date.parse(asOf) - 7 * 24 * 60 * 60 * 1000,
      )
      .map((d) => ({ id: d.id, receivedAt: d.receivedAt })),
    rejectedDocuments: input.documents
      .filter((d) => d.status === "rejected")
      .map((d) => ({ id: d.id })),
    tax: taxContext
      ? {
          settingsConfigured: taxContext.settings.configured,
          obligations: taxContext.obligations.map((o) => ({
            id: o.id,
            kind: o.kind,
            period: o.period,
            title: o.title,
            dueDate: o.dueDate,
            status: o.status,
            estimatedAmountMinor: o.estimatedAmountMinor,
            amountComplete: o.amountComplete,
          })),
          warnings: taxContext.warnings,
          jpk: await jpkReadiness(pool, organizationId, asOf).catch(() => null),
          zusVariant: taxContext.zusVariant,
          zusPreferenceEndDate: taxContext.zusPreferenceEndDate,
        }
      : undefined,
  };

  return { twin, forecast, forecastVerification, extras };
}

export async function saveTwinSnapshot(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  twin: DigitalTwin,
): Promise<{ id: string; takenAt: string }> {
  const { rows } = await pool.query(
    `insert into twin_snapshots (organization_id, health_score, payload, created_by)
     values ($1, $2, $3, $4)
     returning id, taken_at`,
    [organizationId, twin.health.score, JSON.stringify(twin), actorUserId],
  );
  const row = rows[0] as { id: string; taken_at: string | Date };
  return { id: row.id, takenAt: new Date(row.taken_at).toISOString() };
}

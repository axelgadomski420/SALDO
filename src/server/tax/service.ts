import type { Pool } from "pg";
import type { OrganizationKind, TaxRegime } from "@/domain/organizations";
import {
  addMonthsToPeriod,
  generateObligations,
  isValidDate,
  monthPeriodOf,
  obligationStatus,
  parsePeriod,
  quarterPeriodOf,
  type ObligationDraft,
  type ObligationKind,
  type ObligationStatus,
  type PeriodRange,
} from "@/domain/tax/calendar";
import {
  calculateCit,
  calculatePit,
  calculateVat,
  calculateZus,
  effectiveZusVariant,
  TAX_DISCLAIMER,
  type CalculationEvidence,
  type IncomeData,
  type TaxCalculation,
} from "@/domain/tax/calculations";
import {
  defaultTaxSettings,
  RYCZALT_RATES_BPS,
  standingRule,
  type IncomeTaxForm,
  type TaxSettings,
  type ZusVariant,
} from "@/domain/tax/rules";
import { appendAudit } from "@/server/audit";
import { organizationHasPfronCertificates } from "@/server/pfron/service";
import { taxOutcomeExperience } from "@/domain/experiences";
import { recordExperience } from "@/server/agents/experiences";
import { ensurePurchaseExtractions } from "./extraction.ts";
import {
  assetSourceDocumentIds,
  runDepreciation,
} from "@/server/assets/service";

/**
 * SALDO TAX ENGINE service layer: settings, obligation persistence and
 * calculation inputs loaded from confirmed organization data (sales
 * invoices, extracted purchase invoices, bank transactions, documents).
 * All arithmetic lives in the pure domain modules.
 */

export interface OrganizationContext {
  readonly id: string;
  readonly kind: OrganizationKind;
  readonly taxRegime: TaxRegime;
  readonly legalName: string;
  readonly nip: string | null;
  readonly baseCurrency: "PLN" | "EUR" | "USD";
  readonly language: "pl" | "en";
  readonly locale: "pl-PL" | "en-GB";
}

export async function organizationContext(
  pool: Pool,
  organizationId: string,
): Promise<OrganizationContext | null> {
  const { rows } = await pool.query(
    "select id, kind, tax_regime, legal_name, nip, base_currency, language, locale from organizations where id = $1",
    [organizationId],
  );
  const row = rows[0] as
    | { id: string; kind: OrganizationKind; tax_regime: TaxRegime; legal_name: string; nip: string | null; base_currency: string | null; language: string | null; locale: string | null }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    taxRegime: row.tax_regime,
    legalName: row.legal_name,
    nip: row.nip,
    baseCurrency:
      row.base_currency === "EUR" || row.base_currency === "USD"
        ? row.base_currency
        : "PLN",
    language: row.language === "en" ? "en" : "pl",
    locale: row.locale === "en-GB" ? "en-GB" : "pl-PL",
  };
}

interface SettingsRow {
  income_tax_form: IncomeTaxForm;
  ryczalt_rate_bps: number | null;
  vat_payer: boolean;
  vat_period: "monthly" | "quarterly";
  income_tax_period: "monthly" | "quarterly";
  cit_small_taxpayer: boolean;
  zus_variant: ZusVariant;
  zus_sickness_insurance: boolean;
  zus_employer: boolean;
  business_start_date: string | Date | null;
}

export async function getTaxSettings(
  pool: Pool,
  context: OrganizationContext,
): Promise<TaxSettings> {
  const { rows } = await pool.query(
    `select income_tax_form, ryczalt_rate_bps, vat_payer, vat_period,
            income_tax_period, cit_small_taxpayer, zus_variant,
            zus_sickness_insurance, zus_employer,
            business_start_date::text as business_start_date
       from tax_settings where organization_id = $1`,
    [context.id],
  );
  const row = rows[0] as SettingsRow | undefined;
  // An organization with employees/contracts is a contribution payer even
  // when the settings flag was never flipped (payroll module).
  const payer = await pool.query(
    `select exists (select 1 from employment_contracts
                     where organization_id = $1 and kind <> 'b2b') as payer`,
    [context.id],
  ).catch(() => ({ rows: [{ payer: false }] }));
  const isPayer = Boolean((payer.rows[0] as { payer: boolean }).payer);
  if (!row) {
    const defaults = defaultTaxSettings(context.kind, context.taxRegime);
    return isPayer ? { ...defaults, zusEmployer: true } : defaults;
  }
  return {
    incomeTaxForm: row.income_tax_form,
    ryczaltRateBps: row.ryczalt_rate_bps,
    vatPayer: row.vat_payer,
    vatPeriod: row.vat_period,
    incomeTaxPeriod: row.income_tax_period,
    citSmallTaxpayer: row.cit_small_taxpayer,
    zusVariant: row.zus_variant,
    zusSicknessInsurance: row.zus_sickness_insurance,
    zusEmployer: row.zus_employer || isPayer,
    businessStartDate: row.business_start_date
      ? String(row.business_start_date).slice(0, 10)
      : null,
    configured: true,
  };
}

export type SettingsValidation =
  | { ok: true; value: TaxSettings }
  | { ok: false; errors: Record<string, string> };

export function validateTaxSettings(
  context: OrganizationContext,
  input: Record<string, unknown>,
): SettingsValidation {
  const errors: Record<string, string> = {};
  const defaults = defaultTaxSettings(context.kind, context.taxRegime);
  const pick = <T extends string>(
    field: string,
    allowed: readonly T[],
    fallback: T,
  ): T => {
    const value = input[field];
    if (value === undefined || value === null) return fallback;
    if (typeof value === "string" && allowed.includes(value as T)) {
      return value as T;
    }
    errors[field] = `Nieprawidłowa wartość pola ${field}.`;
    return fallback;
  };
  const bool = (field: string, fallback: boolean): boolean => {
    const value = input[field];
    if (value === undefined || value === null) return fallback;
    if (typeof value === "boolean") return value;
    errors[field] = `Pole ${field} musi być wartością logiczną.`;
    return fallback;
  };

  const incomeTaxForm = pick<IncomeTaxForm>(
    "incomeTaxForm",
    ["pit-scale", "pit-flat", "ryczalt", "cit"],
    defaults.incomeTaxForm,
  );
  if (context.kind === "jdg" && incomeTaxForm === "cit") {
    errors.incomeTaxForm = "JDG nie rozlicza CIT — wybierz skalę, podatek liniowy albo ryczałt.";
  }
  if (
    context.kind !== "jdg" &&
    context.kind !== "personal" &&
    incomeTaxForm !== "cit"
  ) {
    errors.incomeTaxForm = "Spółka i NGO rozliczają CIT.";
  }
  if (context.kind === "personal" && incomeTaxForm === "cit") {
    errors.incomeTaxForm = "Osoba prywatna rozlicza PIT, nie CIT.";
  }
  if (context.kind === "jdg" && context.taxRegime === "ryczalt" && incomeTaxForm !== "ryczalt") {
    errors.incomeTaxForm = "Organizacja ma reżim ryczałtu — forma opodatkowania musi być ryczałtem.";
  }
  if (context.kind === "jdg" && context.taxRegime !== "ryczalt" && incomeTaxForm === "ryczalt") {
    errors.incomeTaxForm = "Ryczałt wymaga reżimu podatkowego „ryczalt” organizacji.";
  }

  let ryczaltRateBps: number | null = null;
  if (input.ryczaltRateBps !== undefined && input.ryczaltRateBps !== null) {
    if (
      typeof input.ryczaltRateBps === "number" &&
      RYCZALT_RATES_BPS.includes(input.ryczaltRateBps)
    ) {
      ryczaltRateBps = input.ryczaltRateBps;
    } else {
      errors.ryczaltRateBps =
        "Stawka ryczałtu musi być jedną z ustawowych: 17, 15, 14, 12,5, 12, 10, 8,5, 5,5, 3 albo 2%.";
    }
  }
  if (incomeTaxForm === "ryczalt" && ryczaltRateBps === null && !errors.ryczaltRateBps) {
    errors.ryczaltRateBps = "Wybierz stawkę ryczałtu właściwą dla Twojej działalności.";
  }

  const zusVariant = pick<ZusVariant>(
    "zusVariant",
    ["full", "preferential", "startup-relief", "not-applicable"],
    defaults.zusVariant,
  );
  if (context.kind === "jdg" && zusVariant === "not-applicable") {
    errors.zusVariant = "JDG opłaca składki własne — wybierz wariant ZUS.";
  }
  if (context.kind !== "jdg" && zusVariant !== "not-applicable") {
    errors.zusVariant = "Składki własne przedsiębiorcy dotyczą tylko JDG.";
  }

  let businessStartDate: string | null = null;
  if (input.businessStartDate !== undefined && input.businessStartDate !== null && input.businessStartDate !== "") {
    if (typeof input.businessStartDate === "string" && isValidDate(input.businessStartDate)) {
      businessStartDate = input.businessStartDate;
    } else {
      errors.businessStartDate = "Data rozpoczęcia działalności musi mieć format RRRR-MM-DD.";
    }
  }

  const value: TaxSettings = {
    incomeTaxForm,
    ryczaltRateBps: incomeTaxForm === "ryczalt" ? ryczaltRateBps : null,
    vatPayer: bool("vatPayer", defaults.vatPayer),
    vatPeriod: pick("vatPeriod", ["monthly", "quarterly"], defaults.vatPeriod),
    incomeTaxPeriod: pick(
      "incomeTaxPeriod",
      ["monthly", "quarterly"],
      defaults.incomeTaxPeriod,
    ),
    citSmallTaxpayer: bool("citSmallTaxpayer", defaults.citSmallTaxpayer),
    zusVariant,
    zusSicknessInsurance: bool("zusSicknessInsurance", defaults.zusSicknessInsurance),
    zusEmployer: bool("zusEmployer", defaults.zusEmployer),
    businessStartDate,
    configured: true,
  };
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value };
}

export async function saveTaxSettings(
  pool: Pool,
  context: OrganizationContext,
  actorUserId: string,
  settings: TaxSettings,
): Promise<{ settings: TaxSettings; obligationsGenerated: number }> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into tax_settings
         (organization_id, income_tax_form, ryczalt_rate_bps, vat_payer,
          vat_period, income_tax_period, cit_small_taxpayer, zus_variant,
          zus_sickness_insurance, zus_employer, business_start_date,
          updated_by, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now())
       on conflict (organization_id) do update set
         income_tax_form = excluded.income_tax_form,
         ryczalt_rate_bps = excluded.ryczalt_rate_bps,
         vat_payer = excluded.vat_payer,
         vat_period = excluded.vat_period,
         income_tax_period = excluded.income_tax_period,
         cit_small_taxpayer = excluded.cit_small_taxpayer,
         zus_variant = excluded.zus_variant,
         zus_sickness_insurance = excluded.zus_sickness_insurance,
         zus_employer = excluded.zus_employer,
         business_start_date = excluded.business_start_date,
         updated_by = excluded.updated_by,
         updated_at = now()`,
      [
        context.id,
        settings.incomeTaxForm,
        settings.ryczaltRateBps,
        settings.vatPayer,
        settings.vatPeriod,
        settings.incomeTaxPeriod,
        settings.citSmallTaxpayer,
        settings.zusVariant,
        settings.zusSicknessInsurance,
        settings.zusEmployer,
        settings.businessStartDate,
        actorUserId,
      ],
    );
    await appendAudit(client, {
      organizationId: context.id,
      actor: actorUserId,
      action: "tax.settings_updated",
      subject: context.id,
      occurredAt: new Date().toISOString(),
      details: {
        incomeTaxForm: settings.incomeTaxForm,
        vatPeriod: settings.vatPeriod,
        incomeTaxPeriod: settings.incomeTaxPeriod,
        zusVariant: settings.zusVariant,
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  const obligations = await generateTaxObligations(pool, context, actorUserId);
  return { settings, obligationsGenerated: obligations.length };
}

/* ------------------------------ tax data ------------------------------- */

interface SalesRow {
  id: string;
  number: string;
  /** VAT tax-point date (advance: receipt, settlement: delivery). */
  date: string;
  netMinor: number;
  vatMinor: number;
  status: string;
  /** Income-tax revenue and its date: advances are not revenue; the
   * settlement recognises the full order net at delivery. */
  revenueNetMinor: number;
  revenueDate: string;
}
interface PurchaseRow {
  documentId: string;
  evidenceId: string;
  invoiceNumber: string | null;
  sellerName: string | null;
  /** Input-VAT date (advance: receipt, settlement: delivery/receipt). */
  date: string | null;
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
  currency: string | null;
  /** Income-tax cost and its date: advance paid is not a cost; the
   * settlement recognises the full net at delivery. */
  costNetMinor: number;
  costDate: string | null;
}
interface DocumentCandidate {
  id: string;
  evidenceId: string;
  receivedDate: string;
  extractionStatus: string | null;
}
interface TransactionRow {
  bookingDate: string;
  amountMinor: number;
  category: string;
  matchStatus: string;
  matchedDocumentId: string | null;
}

export interface TaxData {
  readonly sales: readonly SalesRow[];
  readonly purchases: readonly PurchaseRow[];
  readonly documents: readonly DocumentCandidate[];
  readonly transactions: readonly TransactionRow[];
  readonly nonPlnPurchases: number;
  /** Tax depreciation write-offs by period (YYYY-MM). */
  readonly depreciation: readonly { period: string; amountMinor: number }[];
}

export async function loadTaxData(
  pool: Pool,
  organizationId: string,
): Promise<TaxData> {
  await ensurePurchaseExtractions(pool, organizationId);
  // Materialise tax depreciation through the current month so estimates
  // include write-offs; idempotent and proposal-only on the book side.
  await runDepreciation(
    pool,
    organizationId,
    new Date().toISOString().slice(0, 7),
    "tax-engine",
  ).catch(() => undefined);
  const assetDocuments = await assetSourceDocumentIds(pool, organizationId);
  const [sales, purchases, documents, transactions, depreciation] = await Promise.all([
    pool.query(
      `select id, number, document_type, correction_target_kind,
              (case when document_type = 'correction'
                    then vat_settlement_date
                    when document_type = 'advance'
                    then coalesce(advance_received_date, issue_date)
                    else coalesce(sale_date, issue_date) end)::text as date,
              coalesce(base_net_minor, net_minor) as net_minor,
              (case when vat_treatment = 'oss' then 0
                    else coalesce(base_vat_minor, vat_minor) end) as vat_minor,
              status,
              (case
                 when document_type = 'advance' then 0
                 when document_type = 'settlement'
                   then coalesce(order_total_net_minor, net_minor)
                 when document_type = 'correction'
                      and correction_target_kind = 'advance' then 0
                 else coalesce(base_net_minor, net_minor) end) as revenue_net_minor,
              (case when document_type = 'correction'
                    then vat_settlement_date
                    else coalesce(sale_date, issue_date) end)::text
                as revenue_date
         from sales_invoices
        where organization_id = $1
          and ((document_type in ('invoice', 'advance', 'settlement')
                and status in ('draft', 'sending', 'sent', 'accepted',
                               'needs_reconciliation', 'imported'))
               or (document_type = 'correction'
                   and status in ('accepted', 'issued_offline', 'imported')
                   and vat_settlement_date is not null))
        order by date`,
      [organizationId],
    ),
    pool.query(
      `select p.document_id, d.evidence_id, p.invoice_number, p.seller_name,
              p.document_type,
              (case when p.document_type = 'correction'
                    then p.vat_settlement_date
                    when p.document_type in ('advance', 'settlement')
                    then coalesce(p.received_date, p.sale_date, p.issue_date)
                    else coalesce(p.sale_date, p.issue_date) end)::text as date,
              p.base_net_minor as net_minor, p.base_vat_minor as vat_minor,
              p.base_gross_minor as gross_minor, p.currency,
              (case
                 when p.document_type = 'advance' then 0
                 when p.document_type = 'settlement'
                   then coalesce(p.full_net_minor, p.base_net_minor, 0)
                 else coalesce(p.base_net_minor, 0) end) as cost_net_minor,
              (case when p.document_type = 'correction'
                    then p.vat_settlement_date
                    else coalesce(p.sale_date, p.issue_date) end)::text
                as cost_date
         from purchase_invoice_data p
         join documents d on d.id = p.document_id
        where p.organization_id = $1 and p.extraction_status = 'extracted'
          and p.review_status = 'confirmed'
        order by date nulls last`,
      [organizationId],
    ),
    pool.query(
      `select d.id, d.evidence_id, d.received_at::date::text as received_date,
              p.extraction_status
         from documents d
         left join purchase_invoice_data p on p.document_id = d.id
        where d.organization_id = $1
          and d.status <> 'rejected'
          and d.kind in ('unclassified', 'ksef-invoice')
          and d.source in ('upload', 'ksef')
          and not exists (
            select 1 from sales_invoices s
             where s.xml_document_id = d.id or s.upo_document_id = d.id)
        order by d.received_at`,
      [organizationId],
    ),
    pool.query(
      `select t.booking_date::text as booking_date, t.amount_minor,
              t.category, t.match_status,
              (select m.document_id from transaction_matches m
                where m.transaction_id = t.id
                  and m.status in ('confirmed', 'proposed')
                  and m.document_id is not null
                limit 1) as matched_document_id
         from bank_transactions t
        where t.organization_id = $1
        order by t.booking_date`,
      [organizationId],
    ),
    pool.query(
      `select period, sum(amount_minor) as amount_minor
         from depreciation_entries
        where organization_id = $1 and track = 'tax'
        group by period order by period`,
      [organizationId],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] })),
  ]);

  const purchaseRows = (purchases.rows as Record<string, unknown>[]).map(
    (row): PurchaseRow => ({
      documentId: row.document_id as string,
      evidenceId: row.evidence_id as string,
      invoiceNumber: (row.invoice_number as string | null) ?? null,
      sellerName: (row.seller_name as string | null) ?? null,
      date: (row.date as string | null) ?? null,
      netMinor: Number(row.net_minor ?? 0),
      vatMinor: Number(row.vat_minor ?? 0),
      grossMinor: Number(row.gross_minor ?? 0),
      currency: (row.currency as string | null) ?? null,
      costNetMinor: Number(row.cost_net_minor ?? 0),
      costDate: (row.cost_date as string | null) ?? null,
    }),
  );
  return {
    sales: (sales.rows as Record<string, unknown>[]).map((row) => ({
      id: row.id as string,
      number: row.number as string,
      date: row.date as string,
      netMinor: Number(row.net_minor),
      vatMinor: Number(row.vat_minor),
      status: row.status as string,
      revenueNetMinor: Number(row.revenue_net_minor ?? row.net_minor),
      revenueDate: (row.revenue_date as string | null) ?? (row.date as string),
    })),
    // Foreign purchases enter VAT/income only with a PLN equivalent
    // converted at the art. 31a NBP rate; unvalued rows stay explicit.
    // A purchase accepted as a fixed asset is capitalised: its net
    // leaves documented costs and returns via depreciation write-offs.
    purchases: purchaseRows.filter(
      (p, index) =>
        (purchases.rows as Record<string, unknown>[])[index]?.gross_minor !== null &&
        !assetDocuments.has(p.documentId),
    ),
    documents: (documents.rows as Record<string, unknown>[]).map((row) => ({
      id: row.id as string,
      evidenceId: row.evidence_id as string,
      receivedDate: row.received_date as string,
      extractionStatus: (row.extraction_status as string | null) ?? null,
    })),
    transactions: (transactions.rows as Record<string, unknown>[]).map(
      (row) => ({
        bookingDate: row.booking_date as string,
        amountMinor: Number(row.amount_minor),
        category: row.category as string,
        matchStatus: row.match_status as string,
        matchedDocumentId: (row.matched_document_id as string | null) ?? null,
      }),
    ),
    depreciation: (depreciation.rows as Record<string, unknown>[]).map((row) => ({
      period: row.period as string,
      amountMinor: Number(row.amount_minor),
    })),
    nonPlnPurchases: (purchases.rows as Record<string, unknown>[]).filter(
      (row) =>
        row.currency !== null &&
        row.currency !== "PLN" &&
        row.gross_minor === null,
    ).length,
  };
}

const inRange = (date: string | null, start: string, end: string) =>
  date !== null && date >= start && date <= end;

function incomeData(data: TaxData, range: PeriodRange): IncomeData {
  const yearStart = `${range.year}-01-01`;
  const salesYtd = data.sales.filter(
    (s) => inRange(s.revenueDate, yearStart, range.endDate),
  );
  const salesPeriod = data.sales.filter(
    (s) =>
      inRange(s.revenueDate, range.startDate, range.endDate),
  );
  const purchasesYtd = data.purchases.filter((p) =>
    inRange(p.costDate, yearStart, range.endDate),
  );
  const bankCosts = data.transactions.filter(
    (t) =>
      t.amountMinor < 0 &&
      inRange(t.bookingDate, yearStart, range.endDate) &&
      ["payroll", "bank_fees", "other"].includes(t.category) &&
      t.matchedDocumentId === null,
  );
  const unmatchedInflows = data.transactions.filter(
    (t) =>
      t.amountMinor > 0 &&
      inRange(t.bookingDate, yearStart, range.endDate) &&
      t.matchStatus === "unmatched" &&
      t.category !== "own_transfer",
  );
  return {
    revenueYtdMinor: salesYtd.reduce((sum, s) => sum + s.revenueNetMinor, 0),
    revenuePeriodMinor: salesPeriod.reduce(
      (sum, s) => sum + s.revenueNetMinor, 0,
    ),
    documentedCostsYtdMinor: purchasesYtd.reduce(
      (sum, p) => sum + p.costNetMinor,
      0,
    ),
    bankCostsYtdMinor: bankCosts.reduce((sum, t) => sum + -t.amountMinor, 0),
    depreciationYtdMinor: data.depreciation
      .filter((d) => d.period >= `${range.year}-01` && d.period <= range.endDate.slice(0, 7))
      .reduce((sum, d) => sum + d.amountMinor, 0),
    unextractedDocuments: data.documents.filter(
      (d) =>
        d.extractionStatus !== "extracted" &&
        inRange(d.receivedDate, yearStart, range.endDate),
    ).length,
    unmatchedInflowsMinor: unmatchedInflows.reduce(
      (sum, t) => sum + t.amountMinor,
      0,
    ),
    salesCount: salesYtd.length,
    purchaseCount: purchasesYtd.length,
  };
}

function incomeEvidence(data: TaxData, range: PeriodRange): CalculationEvidence[] {
  const yearStart = `${range.year}-01-01`;
  return [
    ...data.sales
      .filter((s) => inRange(s.revenueDate, yearStart, range.endDate))
      .slice(0, 25)
      .map((s) => ({
        kind: "sales-invoice" as const,
        id: s.id,
        label: `Faktura ${s.number}`,
        evidenceId: null,
      })),
    ...data.purchases
      .filter((p) => inRange(p.costDate, yearStart, range.endDate))
      .slice(0, 25)
      .map((p) => ({
        kind: "purchase-document" as const,
        id: p.documentId,
        label: `Zakup ${p.invoiceNumber ?? p.evidenceId}`,
        evidenceId: p.evidenceId,
      })),
  ];
}

/** Income (revenue − costs) of one calendar month, for the ZUS health base. */
function monthIncome(data: TaxData, month: string): number {
  const range = parsePeriod(month) as PeriodRange;
  const revenue = data.sales
    .filter((s) => inRange(s.revenueDate, range.startDate, range.endDate))
    .reduce((sum, s) => sum + s.revenueNetMinor, 0);
  const documented = data.purchases
    .filter((p) => inRange(p.costDate, range.startDate, range.endDate))
    .reduce((sum, p) => sum + p.costNetMinor, 0);
  const bank = data.transactions
    .filter(
      (t) =>
        t.amountMinor < 0 &&
        inRange(t.bookingDate, range.startDate, range.endDate) &&
        ["payroll", "bank_fees", "other"].includes(t.category) &&
        t.matchedDocumentId === null,
    )
    .reduce((sum, t) => sum + -t.amountMinor, 0);
  const depreciation = data.depreciation
    .filter((d) => d.period === month)
    .reduce((sum, d) => sum + d.amountMinor, 0);
  return revenue - documented - bank - depreciation;
}

function vatFromData(
  data: TaxData,
  settings: TaxSettings,
  period: string,
): TaxCalculation {
  const range = parsePeriod(period) as PeriodRange;
  const sales = data.sales
    .filter((s) => inRange(s.date, range.startDate, range.endDate))
    .map((s) => ({
      invoiceId: s.id,
      number: s.number,
      netMinor: s.netMinor,
      vatMinor: s.vatMinor,
      status: s.status,
    }));
  const purchases = data.purchases
    .filter((p) => inRange(p.date, range.startDate, range.endDate))
    .map((p) => ({
      documentId: p.documentId,
      evidenceId: p.evidenceId,
      invoiceNumber: p.invoiceNumber,
      sellerName: p.sellerName,
      netMinor: p.netMinor,
      vatMinor: p.vatMinor,
      grossMinor: p.grossMinor,
    }));
  const unextracted = data.documents
    .filter(
      (d) =>
        d.extractionStatus !== "extracted" &&
        inRange(d.receivedDate, range.startDate, range.endDate),
    )
    .map((d) => ({ id: d.id, evidenceId: d.evidenceId }));
  const calculation = calculateVat({
    period,
    sales,
    purchases,
    unextractedDocuments: unextracted,
    settingsConfigured: settings.configured,
  });
  if (data.nonPlnPurchases > 0) {
    (calculation.completeness.warnings as string[]).push(
      `${data.nonPlnPurchases} faktur zakupowych w walucie obcej bez kursu NBP pominięto — brak wyceny PLN, SALDO nie zgaduje kursu.`,
    );
  }
  const unconfirmed = data.sales.filter(
    (s) =>
      (s.status === "draft" || s.status === "sending") &&
      inRange(s.date, range.startDate, range.endDate),
  );
  if (unconfirmed.length > 0) {
    (calculation.completeness.warnings as string[]).push(
      `${unconfirmed.length} faktur sprzedażowych nie ma jeszcze potwierdzenia w KSeF (robocze/wysyłane) — ujęto je jako sprzedaż okresu; potwierdź ich wystawienie.`,
    );
  }
  return calculation;
}

function zusFromData(
  data: TaxData,
  settings: TaxSettings,
  period: string,
): TaxCalculation {
  const range = parsePeriod(period) as PeriodRange;
  const previousMonth = addMonthsToPeriod(period, -1);
  const warnings: string[] = [];
  const unextracted = data.documents.filter(
    (d) =>
      d.extractionStatus !== "extracted" &&
      d.receivedDate <= range.endDate &&
      d.receivedDate >= `${range.year}-01-01`,
  ).length;
  if (unextracted > 0) {
    warnings.push(
      `${unextracted} dokument(ów) bez ekstrakcji — dochód/przychód do składki zdrowotnej może być niekompletny.`,
    );
  }
  return calculateZus({
    period,
    settings,
    previousMonthIncomeMinor: monthIncome(data, previousMonth),
    revenueYtdMinor: incomeData(data, range).revenueYtdMinor,
    dataWarnings: warnings,
  });
}

export type TaxCalculationKind = "vat" | "pit" | "cit" | "zus";

export async function calculateTax(
  pool: Pool,
  context: OrganizationContext,
  kind: TaxCalculationKind,
  period: string,
): Promise<TaxCalculation> {
  const range = parsePeriod(period);
  if (!range) {
    throw new Error("Okres musi mieć format RRRR-MM albo RRRR-Qn.");
  }
  const settings = await getTaxSettings(pool, context);
  const data = await loadTaxData(pool, context.id);
  return calculateFromData(context, settings, data, kind, period);
}

function calculateFromData(
  context: OrganizationContext,
  settings: TaxSettings,
  data: TaxData,
  kind: TaxCalculationKind,
  period: string,
): TaxCalculation {
  const range = parsePeriod(period) as PeriodRange;
  if (kind === "vat") {
    if (!settings.vatPayer) {
      return {
        kind,
        period,
        amountMinor: null,
        currency: "PLN",
        estimate: true,
        disclaimer: TAX_DISCLAIMER,
        completeness: {
          complete: settings.configured,
          inputs: ["Ustawienia: organizacja nie jest czynnym podatnikiem VAT"],
          warnings: settings.configured
            ? []
            : ["Ustawienia podatkowe nie zostały potwierdzone przez użytkownika."],
        },
        breakdown: [],
        rules: [standingRule("pl.vat.jpk-deadline")],
        evidence: [],
      };
    }
    return vatFromData(data, settings, period);
  }
  if (kind === "pit") {
    if (context.kind !== "jdg") {
      throw new Error("PIT dotyczy JDG; dla spółki i NGO użyj obliczenia CIT.");
    }
    return calculatePit({
      period,
      settings,
      data: incomeData(data, range),
      priorAdvancesMinor: null,
      evidence: incomeEvidence(data, range),
    });
  }
  if (kind === "cit") {
    if (context.kind === "jdg") {
      throw new Error("CIT nie dotyczy JDG; użyj obliczenia PIT.");
    }
    return calculateCit({
      period,
      settings,
      data: incomeData(data, range),
      priorAdvancesMinor: null,
      evidence: incomeEvidence(data, range),
    });
  }
  if (period.length !== 7) {
    throw new Error("Składki ZUS liczy się dla miesiąca w formacie RRRR-MM.");
  }
  return zusFromData(data, settings, period);
}

/* ----------------------------- obligations ----------------------------- */

export interface TaxObligationView {
  readonly id: string | null;
  readonly kind: ObligationKind;
  readonly period: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly statutoryDueDate: string;
  readonly dueDate: string;
  readonly title: string;
  readonly note: string | null;
  readonly ruleId: string;
  readonly status: ObligationStatus;
  readonly estimatedAmountMinor: number | null;
  readonly actualAmountMinor: number | null;
  readonly amountComplete: boolean;
  readonly completedAt: string | null;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Estimated amount for one obligation draft. Future VAT/income-tax
 * amounts are honestly unknown (null); ZUS can be estimated ahead from
 * the social base plus minimum/tier health. Income-tax advances are the
 * increment of the cumulative tax over the previous period.
 */
function estimateForDraft(
  context: OrganizationContext,
  settings: TaxSettings,
  data: TaxData,
  draft: ObligationDraft,
  asOf: string,
  payrollTotals?: ReadonlyMap<string, { zusMinor: number; pitMinor: number }>,
): { amountMinor: number | null; complete: boolean } {
  const range = parsePeriod(draft.period) as PeriodRange;
  const periodStarted = range.startDate <= asOf;
  try {
    if (draft.kind === "vat-jpk" && periodStarted) {
      const calc = vatFromData(data, settings, draft.period);
      return { amountMinor: calc.amountMinor, complete: calc.completeness.complete };
    }
    if ((draft.kind === "pit-advance" || draft.kind === "cit-advance") && periodStarted) {
      const kind = draft.kind === "pit-advance" ? "pit" : "cit";
      const current = calculateFromData(context, settings, data, kind, draft.period);
      if (current.amountMinor === null) return { amountMinor: null, complete: false };
      if (settings.incomeTaxForm === "ryczalt") {
        return { amountMinor: current.amountMinor, complete: current.completeness.complete };
      }
      const step = draft.period.includes("-Q") ? -3 : -1;
      const previousPeriod = draft.period.includes("-Q")
        ? `${Number(draft.period.slice(0, 4)) + (draft.period.endsWith("Q1") ? -1 : 0)}-Q${draft.period.endsWith("Q1") ? 4 : Number(draft.period.slice(6)) - 1}`
        : addMonthsToPeriod(draft.period, step);
      const previousRange = parsePeriod(previousPeriod);
      if (!previousRange || previousRange.year !== range.year) {
        return { amountMinor: current.amountMinor, complete: false };
      }
      const previous = calculateFromData(context, settings, data, kind, previousPeriod);
      const increment = Math.max(
        0,
        current.amountMinor - (previous.amountMinor ?? 0),
      );
      return { amountMinor: increment, complete: false };
    }
    if (draft.kind === "zus") {
      const payroll = payrollTotals?.get(draft.period);
      if (context.kind === "jdg") {
        const calc = zusFromData(data, settings, draft.period);
        return {
          amountMinor: (calc.amountMinor ?? 0) + (payroll?.zusMinor ?? 0),
          complete: calc.completeness.complete && range.endDate <= asOf &&
            (!settings.zusEmployer || payroll !== undefined),
        };
      }
      return payroll
        ? { amountMinor: payroll.zusMinor, complete: true }
        : { amountMinor: null, complete: false };
    }
    if (draft.kind === "pit-payer-advance") {
      const payroll = payrollTotals?.get(draft.period);
      return payroll
        ? { amountMinor: payroll.pitMinor, complete: true }
        : { amountMinor: null, complete: false };
    }
    if (draft.kind === "pit-4r" || draft.kind === "pit-11") {
      const yearTotals = [...(payrollTotals?.entries() ?? [])]
        .filter(([period]) => period.startsWith(`${draft.period}-`));
      return yearTotals.length > 0
        ? {
            amountMinor: yearTotals.reduce((sum, [, v]) => sum + v.pitMinor, 0),
            complete: false,
          }
        : { amountMinor: null, complete: false };
    }
  } catch {
    return { amountMinor: null, complete: false };
  }
  return { amountMinor: null, complete: false };
}

async function loadPayrollTotals(
  pool: Pool,
  organizationId: string,
): Promise<Map<string, { zusMinor: number; pitMinor: number }>> {
  const { rows } = await pool.query(
    `select period, zus_total_minor, pit_total_minor from payroll_runs
      where organization_id = $1 and status in ('approved', 'paid')`,
    [organizationId],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  return new Map(
    (rows as Record<string, unknown>[]).map((row) => [
      row.period as string,
      { zusMinor: Number(row.zus_total_minor), pitMinor: Number(row.pit_total_minor) },
    ]),
  );
}

export async function generateTaxObligations(
  pool: Pool,
  context: OrganizationContext,
  actorUserId: string,
  asOf: string = today(),
): Promise<TaxObligationView[]> {
  const settings = await getTaxSettings(pool, context);
  const data = await loadTaxData(pool, context.id);
  const payrollTotals = await loadPayrollTotals(pool, context.id);
  const pfronSubsidy = await organizationHasPfronCertificates(pool, context.id);
  const drafts = generateObligations({
    organizationKind: context.kind,
    settings,
    asOf,
    months: 12,
    pfronSubsidy,
  });
  const windowStart = `${addMonthsToPeriod(monthPeriodOf(asOf), -1)}-01`;
  const windowEnd = `${addMonthsToPeriod(monthPeriodOf(asOf), 12)}-01`;

  const client = await pool.connect();
  try {
    await client.query("begin");
    for (const draft of drafts) {
      const estimate = estimateForDraft(context, settings, data, draft, asOf, payrollTotals);
      await client.query(
        `insert into tax_obligations
           (organization_id, kind, period, period_start, period_end,
            statutory_due_date, due_date, title, note, rule_id, status,
            estimated_amount_minor, amount_complete)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         on conflict (organization_id, kind, period) do update set
           period_start = excluded.period_start,
           period_end = excluded.period_end,
           statutory_due_date = excluded.statutory_due_date,
           due_date = excluded.due_date,
           title = excluded.title,
           note = excluded.note,
           rule_id = excluded.rule_id,
           estimated_amount_minor = case
             when tax_obligations.status = 'done'
               then tax_obligations.estimated_amount_minor
             else excluded.estimated_amount_minor end,
           amount_complete = case
             when tax_obligations.status = 'done'
               then tax_obligations.amount_complete
             else excluded.amount_complete end,
           status = case
             when tax_obligations.status = 'done' then 'done'
             else excluded.status end,
           updated_at = now()`,
        [
          context.id,
          draft.kind,
          draft.period,
          draft.periodStart,
          draft.periodEnd,
          draft.statutoryDueDate,
          draft.dueDate,
          draft.title,
          draft.note,
          draft.ruleId,
          obligationStatus(draft.dueDate, asOf, false),
          estimate.amountMinor,
          estimate.complete,
        ],
      );
    }
    // Remove stale generated obligations inside the window that the
    // current settings no longer produce (never touch completed ones).
    const keys = drafts.map((d) => `${d.kind}:${d.period}`);
    await client.query(
      `delete from tax_obligations
        where organization_id = $1 and status <> 'done'
          and due_date >= $2::date and due_date < $3::date
          and not ((kind || ':' || period) = any($4::text[]))`,
      [context.id, windowStart, windowEnd, keys],
    );
    await appendAudit(client, {
      organizationId: context.id,
      actor: actorUserId,
      action: "tax.obligations_generated",
      subject: context.id,
      occurredAt: new Date().toISOString(),
      details: { obligations: String(drafts.length), asOf },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return listTaxObligations(pool, context.id, asOf);
}

interface ObligationRow {
  id: string;
  kind: ObligationKind;
  period: string;
  period_start: string;
  period_end: string;
  statutory_due_date: string;
  due_date: string;
  title: string;
  note: string | null;
  rule_id: string;
  status: ObligationStatus;
  estimated_amount_minor: string | number | null;
  actual_amount_minor: string | number | null;
  amount_complete: boolean;
  completed_at: string | Date | null;
}

export async function listTaxObligations(
  pool: Pool,
  organizationId: string,
  asOf: string = today(),
): Promise<TaxObligationView[]> {
  // Refresh derived statuses (done is sticky).
  await pool.query(
    `update tax_obligations
        set status = case
              when due_date < $2::date then 'overdue'
              when due_date <= $2::date + interval '7 days' then 'due'
              else 'upcoming' end,
            updated_at = now()
      where organization_id = $1 and status <> 'done'`,
    [organizationId, asOf],
  );
  const { rows } = await pool.query(
    `select id, kind, period, period_start::text, period_end::text,
            statutory_due_date::text, due_date::text, title, note, rule_id,
            status, estimated_amount_minor, actual_amount_minor, amount_complete, completed_at
       from tax_obligations
      where organization_id = $1
      order by due_date, kind, period
      limit 300`,
    [organizationId],
  );
  return (rows as ObligationRow[]).map((row) => ({
    id: row.id,
    kind: row.kind,
    period: row.period,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    statutoryDueDate: row.statutory_due_date,
    dueDate: row.due_date,
    title: row.title,
    note: row.note,
    ruleId: row.rule_id,
    status: row.status,
    estimatedAmountMinor:
      row.estimated_amount_minor === null
        ? null
        : Number(row.estimated_amount_minor),
    actualAmountMinor:
      row.actual_amount_minor === null ? null : Number(row.actual_amount_minor),
    amountComplete: row.amount_complete,
    completedAt: row.completed_at
      ? new Date(row.completed_at).toISOString()
      : null,
  }));
}

export async function setObligationDone(
  pool: Pool,
  organizationId: string,
  obligationId: string,
  actorUserId: string,
  done: boolean,
  actualAmountMinor: number | null = null,
): Promise<TaxObligationView | null> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update tax_obligations
          set status = $3,
              completed_at = case when $3 = 'done' then now() else null end,
              completed_by = case when $3 = 'done' then $4::uuid else null end,
              actual_amount_minor = case when $3 = 'done' then $5::bigint else null end,
              updated_at = now()
        where organization_id = $1 and id = $2
        returning id, kind, period, period_start::text, period_end::text,
                  statutory_due_date::text, due_date::text, title, note,
                  rule_id, status, estimated_amount_minor, actual_amount_minor,
                  amount_complete, completed_at`,
      [
        organizationId,
        obligationId,
        done ? "done" : "upcoming",
        actorUserId,
        actualAmountMinor,
      ],
    );
    const row = rows[0] as ObligationRow | undefined;
    if (!row) {
      await client.query("rollback");
      return null;
    }
    // Collective learning: estimate vs amount actually paid (when the
    // user declares it) verifies the Tax Engine calculation.
    if (done) {
      await recordExperience(
        client,
        organizationId,
        taxOutcomeExperience({
          obligationId: row.id,
          kind: row.kind,
          period: row.period,
          title: row.title,
          estimatedAmountMinor:
            row.estimated_amount_minor === null
              ? null
              : Number(row.estimated_amount_minor),
          actualAmountMinor,
        }),
      );
    } else {
      await client.query(
        `update agent_experiences
            set outcome = 'pending', effectiveness = null, actual = null,
                verification_status = 'unverified', verified_at = null,
                updated_at = now()
          where organization_id = $1 and kind = 'tax_outcome'
            and subject_key = $2`,
        [organizationId, `tax-obligation:${obligationId}`],
      );
    }
    await appendAudit(client, {
      organizationId,
      actor: actorUserId,
      action: done ? "tax.obligation_done" : "tax.obligation_reopened",
      subject: obligationId,
      occurredAt: new Date().toISOString(),
      details: { kind: row.kind, period: row.period, dueDate: row.due_date },
    });
    await client.query("commit");
    return {
      id: row.id,
      kind: row.kind,
      period: row.period,
      periodStart: row.period_start,
      periodEnd: row.period_end,
      statutoryDueDate: row.statutory_due_date,
      dueDate: row.due_date,
      title: row.title,
      note: row.note,
      ruleId: row.rule_id,
      status: done
        ? "done"
        : obligationStatus(row.due_date, today(), false),
      estimatedAmountMinor:
        row.estimated_amount_minor === null
          ? null
          : Number(row.estimated_amount_minor),
      actualAmountMinor:
        row.actual_amount_minor === null
          ? null
          : Number(row.actual_amount_minor),
      amountComplete: row.amount_complete,
      completedAt: row.completed_at
        ? new Date(row.completed_at).toISOString()
        : null,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* --------------------- twin / agent tax context ------------------------ */

export interface TaxContext {
  readonly settings: TaxSettings;
  readonly vat: TaxCalculation;
  readonly obligations: readonly TaxObligationView[];
  readonly warnings: readonly string[];
  readonly zusVariant: ZusVariant;
  readonly zusPreferenceEndDate: string | null;
  readonly nextObligation: TaxObligationView | null;
}

/**
 * Current tax picture for the Digital Twin and the TAX agent. Obligations
 * are computed from the calendar rules and merged with persisted done
 * states, so the picture is correct even before the user generates the
 * calendar explicitly. Reading never writes obligations.
 */
export async function loadTaxContext(
  pool: Pool,
  context: OrganizationContext,
  asOf: string = today(),
): Promise<TaxContext> {
  const settings = await getTaxSettings(pool, context);
  const data = await loadTaxData(pool, context.id);
  const vatPeriod =
    settings.vatPeriod === "quarterly"
      ? quarterPeriodOf(asOf)
      : monthPeriodOf(asOf);
  const vat = calculateFromData(context, settings, data, "vat", vatPeriod);

  const payrollTotals = await loadPayrollTotals(pool, context.id);
  const persisted = await listTaxObligations(pool, context.id, asOf);
  const persistedByKey = new Map(
    persisted.map((o) => [`${o.kind}:${o.period}`, o]),
  );
  const drafts = generateObligations({
    organizationKind: context.kind,
    settings,
    asOf,
    months: 12,
  });
  const obligations: TaxObligationView[] = drafts.map((draft) => {
    const stored = persistedByKey.get(`${draft.kind}:${draft.period}`);
    const estimate = estimateForDraft(context, settings, data, draft, asOf, payrollTotals);
    const done = stored?.status === "done";
    return {
      id: stored?.id ?? null,
      kind: draft.kind,
      period: draft.period,
      periodStart: draft.periodStart,
      periodEnd: draft.periodEnd,
      statutoryDueDate: draft.statutoryDueDate,
      dueDate: draft.dueDate,
      title: draft.title,
      note: draft.note,
      ruleId: draft.ruleId,
      status: obligationStatus(draft.dueDate, asOf, done),
      estimatedAmountMinor: done
        ? (stored?.estimatedAmountMinor ?? estimate.amountMinor)
        : estimate.amountMinor,
      actualAmountMinor: stored?.actualAmountMinor ?? null,
      amountComplete: estimate.complete,
      completedAt: stored?.completedAt ?? null,
    };
  });

  const warnings = new Set<string>();
  if (!settings.configured) {
    warnings.add(
      "Ustawienia podatkowe nie zostały potwierdzone — kalendarz i obliczenia używają wartości domyślnych.",
    );
  }
  for (const warning of vat.completeness.warnings) warnings.add(warning);
  const currentMonth = monthPeriodOf(asOf);
  try {
    const incomeKind = context.kind === "jdg" ? "pit" : "cit";
    const incomePeriod =
      settings.incomeTaxPeriod === "quarterly"
        ? quarterPeriodOf(asOf)
        : currentMonth;
    const income = calculateFromData(
      context,
      settings,
      data,
      incomeKind,
      incomePeriod,
    );
    if (income.amountMinor === null) {
      for (const warning of income.completeness.warnings) warnings.add(warning);
    }
  } catch {
    // A missing calculation must not break the twin; the tax screen
    // surfaces the precise error.
  }
  const effective = effectiveZusVariant(settings, currentMonth);
  for (const warning of effective.warnings) warnings.add(warning);

  const nextObligation =
    obligations.find((o) => o.status !== "done") ?? null;
  return {
    settings,
    vat,
    obligations,
    warnings: [...warnings],
    zusVariant: effective.variant,
    zusPreferenceEndDate: effective.preferenceEndDate,
    nextObligation,
  };
}

/** Full-year income data for annual PIT returns (JDG). */
export async function annualIncomeData(
  pool: Pool,
  organizationId: string,
  year: number,
): Promise<IncomeData> {
  const data = await loadTaxData(pool, organizationId);
  return incomeData(data, {
    period: `${year}-12`,
    year,
    startDate: `${year}-01-01`,
    endDate: `${year}-12-31`,
    lastMonth: `${year}-12`,
    monthsElapsed: 12,
  });
}

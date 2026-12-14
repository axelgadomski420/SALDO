import type { Pool } from "pg";
import {
  ANNUAL_FORMS,
  computeCit8,
  computePit,
  renderAnnualHtml,
  renderAnnualXml,
  type AdjustmentKind,
  type AnnualAdjustment,
  type AnnualComputation,
  type AnnualControl,
  type AnnualForm,
  type TaxLoss,
} from "@/domain/tax/annual";
import { appendAudit } from "@/server/audit";
import { verifySecondFactor } from "@/server/auth/account";
import { verifyAnnualSummary } from "@/domain/redteam";
import { assertVerified, recordVerification } from "@/server/redteam/service";
import {
  annualIncomeData,
  getTaxSettings,
  organizationContext,
} from "./service.ts";

/**
 * SALDO annual tax returns service. CIT-8 revenue/costs come from
 * posted books; PIT from Tax Engine year data. Manual adjustments
 * (NKUP, exempt income, reliefs, ZUS, advances) require justification.
 * Approval: owner + MFA. e-Deklaracje filing stays outside SALDO.
 */

export class AnnualTaxError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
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
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export function defaultAnnualForm(kind: string, incomeTaxForm: string): AnnualForm {
  if (kind !== "jdg") return "cit-8";
  if (incomeTaxForm === "ryczalt") return "pit-28";
  if (incomeTaxForm === "pit-flat") return "pit-36l";
  return "pit-36";
}

async function loadAdjustments(
  pool: Pool,
  organizationId: string,
  form: AnnualForm,
  year: number,
): Promise<(AnnualAdjustment & { id: string })[]> {
  const { rows } = await pool.query(
    `select id, kind, category, amount_minor, justification, evidence_id
       from annual_tax_adjustments
      where organization_id = $1 and form = $2 and tax_year = $3
      order by created_at`,
    [organizationId, form, year],
  );
  return rows.map((row: Record<string, unknown>) => ({
    id: row.id as string,
    kind: row.kind as AdjustmentKind,
    category: row.category as string,
    amountMinor: Number(row.amount_minor),
    justification: row.justification as string,
    evidenceId: (row.evidence_id as string | null) ?? null,
  }));
}

async function loadLosses(
  pool: Pool,
  organizationId: string,
): Promise<(TaxLoss & { id: string })[]> {
  const { rows } = await pool.query(
    `select id, loss_year, source, amount_minor, deducted_minor, one_off_used
       from tax_losses where organization_id = $1 order by loss_year`,
    [organizationId],
  );
  return rows.map((row: Record<string, unknown>) => ({
    id: row.id as string,
    lossYear: Number(row.loss_year),
    source: row.source as TaxLoss["source"],
    amountMinor: Number(row.amount_minor),
    deductedMinor: Number(row.deducted_minor),
    oneOffUsed: Boolean(row.one_off_used),
  }));
}

async function bookTotals(pool: Pool, organizationId: string, year: number) {
  const { rows } = await pool.query(
    `select a.kind,
            coalesce(sum(l.credit_minor - l.debit_minor), 0)::bigint as revenue,
            coalesce(sum(l.debit_minor - l.credit_minor), 0)::bigint as costs
       from accounts a
       join journal_lines l
         on l.organization_id = a.organization_id and l.account_code = a.code
       join journal_entries e
         on e.id = l.entry_id and e.status in ('posted', 'reversed')
        and e.period >= $2 and e.period <= $3
      where a.organization_id = $1 and a.kind in ('revenue', 'expense')
      group by a.kind`,
    [organizationId, `${year}-01`, `${year}-12`],
  );
  let revenueMinor = 0;
  let costsMinor = 0;
  for (const row of rows as Record<string, unknown>[]) {
    if (row.kind === "revenue") revenueMinor = Number(row.revenue);
    if (row.kind === "expense") costsMinor = Number(row.costs);
  }
  return { revenueMinor, costsMinor };
}

async function advancesFromCalendar(
  pool: Pool,
  organizationId: string,
  form: AnnualForm,
  year: number,
): Promise<number> {
  const kind = form === "cit-8" ? "cit-advance" : "pit-advance";
  const { rows } = await pool.query(
    `select coalesce(sum(actual_amount_minor), 0)::bigint as total,
            count(*)::int as done_count
       from tax_obligations
      where organization_id = $1 and kind = $2
        and period like $3 and status = 'done'
        and actual_amount_minor is not null`,
    [organizationId, kind, `${year}%`],
  );
  return Number(rows[0]?.total ?? 0);
}

export interface AnnualPreview {
  readonly computation: AnnualComputation;
  readonly adjustments: (AnnualAdjustment & { id: string })[];
  readonly losses: (TaxLoss & { id: string })[];
  readonly saved: AnnualReturnView[];
  readonly dataSource: string;
  readonly disclaimer: string;
}

export async function previewAnnualReturn(
  pool: Pool,
  organizationId: string,
  input: { form?: AnnualForm; year: number; oneOffLoss?: boolean },
): Promise<AnnualPreview> {
  const context = await organizationContext(pool, organizationId);
  if (!context) throw new AnnualTaxError("Nie znaleziono organizacji.", 404);
  const settings = await getTaxSettings(pool, context);
  const form = input.form ?? defaultAnnualForm(context.kind, settings.incomeTaxForm);
  if (!ANNUAL_FORMS.includes(form)) {
    throw new AnnualTaxError("Nieznany formularz deklaracji rocznej.", 422);
  }
  if (form === "cit-8" && context.kind === "jdg") {
    throw new AnnualTaxError(
      "JDG nie składa CIT-8 — wybierz PIT-36, PIT-36L albo PIT-28.",
      422,
    );
  }
  if (form !== "cit-8" && context.kind !== "jdg") {
    throw new AnnualTaxError(
      "Spółka i NGO składają CIT-8, nie PIT przedsiębiorcy.",
      422,
    );
  }
  const [adjustments, losses, advances] = await Promise.all([
    loadAdjustments(pool, organizationId, form, input.year),
    loadLosses(pool, organizationId),
    advancesFromCalendar(pool, organizationId, form, input.year),
  ]);
  const controls: AnnualControl[] = [];
  let computation: AnnualComputation;
  let dataSource: string;

  if (form === "cit-8") {
    const books = await bookTotals(pool, organizationId, input.year);
    const priorBooks = await bookTotals(pool, organizationId, input.year - 1);
    dataSource =
      "Księgi roku: zaksięgowane zapisy kont przychodowych i kosztowych; korekty podatkowe ręczne z uzasadnieniem.";
    computation = computeCit8({
      year: input.year,
      bookRevenueMinor: books.revenueMinor,
      bookCostsMinor: books.costsMinor,
      adjustments,
      losses,
      advancesPaidMinor: advances,
      smallTaxpayerDeclared: settings.citSmallTaxpayer,
      startingActivity:
        settings.businessStartDate !== null &&
        settings.businessStartDate.startsWith(String(input.year)),
      previousYearRevenueInclVatMinor:
        priorBooks.revenueMinor > 0 ? priorBooks.revenueMinor : null,
      oneOffLoss: input.oneOffLoss,
    });
    // Completeness: closed periods.
    const { rows: periodRows } = await pool.query(
      `select count(*)::int as closed from accounting_periods
        where organization_id = $1 and period like $2 and closed_at is not null`,
      [organizationId, `${input.year}-%`],
    );
    const closed = Number(periodRows[0]?.closed ?? 0);
    controls.push({
      id: "closed-periods",
      label: "Zamknięte okresy roku",
      ok: closed >= 12,
      severity: "warning",
      detail:
        closed >= 12
          ? "Wszystkie 12 okresów zamkniętych."
          : `Zamkniętych okresów: ${closed}/12 — CIT-8 z otwartych ksiąg może się zmienić.`,
    });
    // Statement revenue consistency.
    const { rows: stmtRows } = await pool.query(
      `select payload from financial_statements
        where organization_id = $1 and fiscal_year = $2
        order by version desc limit 1`,
      [organizationId, input.year],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
    const stmtRevenue = Number(
      (stmtRows[0]?.payload as { salesRevenueMinor?: number } | undefined)
        ?.salesRevenueMinor ?? Number.NaN,
    );
    if (Number.isFinite(stmtRevenue)) {
      const diff = Math.abs(stmtRevenue - books.revenueMinor);
      controls.push({
        id: "statement-revenue",
        label: "Przychody zgodne ze sprawozdaniem finansowym",
        ok: diff <= 100,
        severity: "warning",
        detail:
          diff <= 100
            ? "Przychody CIT-8 zgodne z przychodami sprzedaży sprawozdania."
            : "Przychody ksiąg różnią się od przychodów sprzedaży sprawozdania — wyjaśnij różnicę (np. pozostałe przychody) przed złożeniem.",
      });
    } else {
      controls.push({
        id: "statement-revenue",
        label: "Przychody zgodne ze sprawozdaniem finansowym",
        ok: false,
        severity: "warning",
        detail: "Brak sprawozdania finansowego za ten rok — nie można zweryfikować zgodności przychodów.",
      });
    }
  } else {
    const income = await annualIncomeData(pool, organizationId, input.year);
    const costs =
      income.documentedCostsYtdMinor +
      income.bankCostsYtdMinor +
      (income.depreciationYtdMinor ?? 0);
    dataSource =
      "Tax Engine: faktury sprzedaży, potwierdzone faktury zakupu, koszty bankowe i amortyzacja podatkowa roku.";
    const effectiveAdjustments: AnnualAdjustment[] = [...adjustments];
    if (
      form === "pit-28" &&
      !effectiveAdjustments.some((a) => a.kind === "revenue-rate") &&
      settings.ryczaltRateBps
    ) {
      effectiveAdjustments.push({
        kind: "revenue-rate",
        category: String(settings.ryczaltRateBps),
        amountMinor: income.revenueYtdMinor,
        justification: "Stawka ryczałtu z ustawień podatkowych",
        evidenceId: null,
      });
    }
    computation = computePit({
      form,
      year: input.year,
      revenueMinor: income.revenueYtdMinor,
      costsMinor: costs,
      adjustments: effectiveAdjustments,
      losses,
      advancesPaidMinor: advances,
      oneOffLoss: input.oneOffLoss,
    });
    if (income.unextractedDocuments > 0) {
      controls.push({
        id: "unextracted",
        label: "Dokumenty bez ekstrakcji",
        ok: false,
        severity: "warning",
        detail: `Dokumentów roku bez potwierdzonej ekstrakcji: ${income.unextractedDocuments} — koszty mogą być niepełne.`,
      });
    }
  }

  if (!context.nip) {
    controls.push({
      id: "nip",
      label: "NIP podatnika",
      ok: false,
      severity: "blocker",
      detail: "Brak NIP organizacji — deklaracja XML nie może zostać złożona.",
    });
  }
  if (
    computation.summary.taxMinor > 0 &&
    computation.summary.advancesPaidMinor === 0
  ) {
    controls.push({
      id: "advances-missing",
      label: "Zaliczki wpłacone",
      ok: false,
      severity: "warning",
      detail:
        "Brak zaliczek z kalendarza podatkowego i korekt ręcznych — dopłata może być zawyżona, jeśli zaliczki były płacone.",
    });
  }
  computation = {
    ...computation,
    controls: [...computation.controls, ...controls],
  };
  const saved = await listAnnualReturns(pool, organizationId, form, input.year);
  return {
    computation,
    adjustments,
    losses,
    saved,
    dataSource,
    disclaimer:
      "Deklaracja przygotowana deterministycznie z danych SALDO i korekt ręcznych. Podpis i wysyłka e-Deklaracji albo e-Urząd Skarbowy poza SALDO; XML strukturalny, nie walidowano XSD MF.",
  };
}

export interface AnnualReturnView {
  readonly id: string;
  readonly form: AnnualForm;
  readonly taxYear: number;
  readonly status: string;
  readonly version: number;
  readonly parentId: string | null;
  readonly correctionReason: string | null;
  readonly payload: AnnualComputation;
  readonly approvedAt: string | null;
  readonly filedAt: string | null;
  readonly upoDocumentId: string | null;
  readonly createdAt: string;
}

function toView(row: Record<string, unknown>): AnnualReturnView {
  return {
    id: row.id as string,
    form: row.form as AnnualForm,
    taxYear: Number(row.tax_year),
    status: row.status as string,
    version: Number(row.version),
    parentId: (row.parent_id as string | null) ?? null,
    correctionReason: (row.correction_reason as string | null) ?? null,
    payload: row.payload as AnnualComputation,
    approvedAt: row.approved_at ? new Date(row.approved_at as string).toISOString() : null,
    filedAt: row.filed_at ? new Date(row.filed_at as string).toISOString() : null,
    upoDocumentId: (row.upo_document_id as string | null) ?? null,
    createdAt: new Date(row.created_at as string).toISOString(),
  };
}

export async function listAnnualReturns(
  pool: Pool,
  organizationId: string,
  form: AnnualForm,
  year: number,
): Promise<AnnualReturnView[]> {
  const { rows } = await pool.query(
    `select * from annual_tax_returns
      where organization_id = $1 and form = $2 and tax_year = $3
      order by version desc`,
    [organizationId, form, year],
  );
  return rows.map(toView);
}

async function loadReturn(pool: Pool, organizationId: string, id: string) {
  const { rows } = await pool.query(
    "select * from annual_tax_returns where id = $1 and organization_id = $2",
    [id, organizationId],
  );
  if (!rows[0]) throw new AnnualTaxError("Nie znaleziono deklaracji.", 404);
  return toView(rows[0]);
}

export async function createAnnualReturn(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: { form: AnnualForm; year: number; correctionOfId?: string; correctionReason?: string; oneOffLoss?: boolean },
): Promise<AnnualReturnView> {
  const preview = await previewAnnualReturn(pool, organizationId, input);
  let parentId: string | null = null;
  if (input.correctionOfId) {
    const parent = await loadReturn(pool, organizationId, input.correctionOfId);
    if (parent.status === "draft") {
      throw new AnnualTaxError(
        "Korektę tworzy się do deklaracji zatwierdzonej albo złożonej; szkic popraw korektami ręcznymi.",
        409,
      );
    }
    if (!input.correctionReason?.trim()) {
      throw new AnnualTaxError("Korekta wymaga uzasadnienia.", 422);
    }
    parentId = parent.id;
  }
  const { rows: versionRows } = await pool.query(
    `select coalesce(max(version), 0) + 1 as next from annual_tax_returns
      where organization_id = $1 and form = $2 and tax_year = $3`,
    [organizationId, input.form, input.year],
  );
  const { rows } = await pool.query(
    `insert into annual_tax_returns
       (organization_id, form, tax_year, version, parent_id,
        correction_reason, payload, prepared_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
    [
      organizationId,
      input.form,
      input.year,
      Number(versionRows[0].next),
      parentId,
      input.correctionReason?.trim() || null,
      JSON.stringify(preview.computation),
      userId,
    ],
  );
  const view = toView(rows[0]);
  await audit(pool, organizationId, userId, "tax.annual.created", view.id, {
    form: input.form,
    year: String(input.year),
    version: String(view.version),
    correction: parentId ? "yes" : "no",
  });
  return view;
}

export async function approveAnnualReturn(
  pool: Pool,
  organizationId: string,
  userId: string,
  role: string,
  id: string,
  mfaCode: string,
): Promise<AnnualReturnView> {
  if (role !== "owner") {
    throw new AnnualTaxError(
      "Deklarację roczną zatwierdza w SALDO wyłącznie właściciel organizacji.",
      403,
    );
  }
  const ret = await loadReturn(pool, organizationId, id);
  if (ret.status !== "draft") {
    throw new AnnualTaxError("Deklaracja nie jest szkicem.", 409);
  }
  const blockers = ret.payload.controls.filter(
    (c) => !c.ok && c.severity === "blocker",
  );
  if (blockers.length > 0) {
    throw new AnnualTaxError(
      `Kontrole blokujące: ${blockers.map((b) => b.label).join(", ")}. Usuń je przed zatwierdzeniem.`,
      422,
    );
  }
  // F-04 RED TEAM: payable - overpayment = tax - advances.
  const verification = verifyAnnualSummary({
    form: ret.payload.form,
    year: ret.payload.year,
    taxMinor: ret.payload.summary.taxMinor,
    advancesPaidMinor: ret.payload.summary.advancesPaidMinor,
    payableMinor: ret.payload.summary.payableMinor,
    overpaymentMinor: ret.payload.summary.overpaymentMinor,
  });
  await recordVerification(pool, {
    organizationId, subjectId: `annual-return:${id}`,
    checkedBy: userId, verification,
  });
  try {
    assertVerified(verification);
  } catch (error) {
    throw new AnnualTaxError(
      error instanceof Error ? error.message : "RED TEAM: rozbieżność zeznania.", 422);
  }
  const factor = await verifySecondFactor(pool, userId, mfaCode);
  if (!factor) {
    throw new AnnualTaxError(
      "Zatwierdzenie wymaga poprawnego kodu MFA (TOTP albo kod odzyskiwania).",
      401,
    );
  }
  const { rows } = await pool.query(
    `update annual_tax_returns
        set status = 'approved', approved_by = $3, approved_at = now(),
            updated_at = now()
      where id = $1 and organization_id = $2 and status = 'draft'
      returning *`,
    [id, organizationId, userId],
  );
  if (!rows[0]) throw new AnnualTaxError("Deklaracja zmieniła status.", 409);
  // Persist loss deductions actually used by the approved return.
  for (const allocation of ret.payload.lossAllocations) {
    if (allocation.deductedMinor <= 0) continue;
    await pool.query(
      `update tax_losses
          set deducted_minor = least(amount_minor, deducted_minor + $4),
              updated_at = now()
        where organization_id = $1 and loss_year = $2 and source = $3`,
      [organizationId, allocation.lossYear, allocation.source, allocation.deductedMinor],
    );
  }
  await audit(pool, organizationId, userId, "tax.annual.approved", id, { factor });
  return toView(rows[0]);
}

export async function markAnnualFiled(
  pool: Pool,
  organizationId: string,
  userId: string,
  id: string,
  upoDocumentId: string | null,
): Promise<AnnualReturnView> {
  const ret = await loadReturn(pool, organizationId, id);
  if (ret.status !== "approved") {
    throw new AnnualTaxError("Złożona może być tylko zatwierdzona deklaracja.", 409);
  }
  if (upoDocumentId) {
    const { rows } = await pool.query(
      "select id from documents where id = $1 and organization_id = $2",
      [upoDocumentId, organizationId],
    );
    if (!rows[0]) throw new AnnualTaxError("UPO nie należy do organizacji.", 404);
  }
  const { rows } = await pool.query(
    `update annual_tax_returns
        set status = 'filed', filed_at = now(), upo_document_id = $3,
            updated_at = now()
      where id = $1 and organization_id = $2 and status = 'approved'
      returning *`,
    [id, organizationId, upoDocumentId],
  );
  await audit(pool, organizationId, userId, "tax.annual.filed", id, {
    upoDocumentId: upoDocumentId ?? "",
  });
  return toView(rows[0]);
}

export async function exportAnnualReturn(
  pool: Pool,
  organizationId: string,
  id: string,
  format: "xml" | "html",
): Promise<{ body: string; contentType: string; filename: string }> {
  const context = await organizationContext(pool, organizationId);
  if (!context) throw new AnnualTaxError("Nie znaleziono organizacji.", 404);
  const ret = await loadReturn(pool, organizationId, id);
  const { rows } = await pool.query(
    "select jpk_tax_office_code from tax_settings where organization_id = $1",
    [organizationId],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const header = {
    legalName: context.legalName,
    nip: context.nip,
    taxOfficeCode: (rows[0]?.jpk_tax_office_code as string | null) ?? null,
    correction: ret.parentId !== null,
  };
  const base = `${ret.form}-${ret.taxYear}-v${ret.version}`;
  return format === "xml"
    ? {
        body: renderAnnualXml(ret.payload, header),
        contentType: "application/xml; charset=utf-8",
        filename: `${base}.xml`,
      }
    : {
        body: renderAnnualHtml(ret.payload, header, ret.status),
        contentType: "text/html; charset=utf-8",
        filename: `${base}.html`,
      };
}

const ADJUSTMENT_KINDS: readonly AdjustmentKind[] = [
  "nkup", "exempt-income", "other-deduction", "capital-revenue",
  "capital-cost", "zus-social", "zus-health", "relief",
  "advance-paid", "revenue-rate",
];

export async function addAdjustment(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: {
    form: AnnualForm;
    year: number;
    kind: AdjustmentKind;
    category: string;
    amountMinor: number;
    justification: string;
    evidenceId?: string | null;
  },
) {
  if (!ADJUSTMENT_KINDS.includes(input.kind)) {
    throw new AnnualTaxError("Nieznany rodzaj korekty podatkowej.", 422);
  }
  if (!Number.isInteger(input.amountMinor) || input.amountMinor < 0) {
    throw new AnnualTaxError("Kwota korekty musi być nieujemną liczbą groszy.", 422);
  }
  if (input.justification.trim().length < 3) {
    throw new AnnualTaxError("Korekta wymaga uzasadnienia.", 422);
  }
  const { rows } = await pool.query(
    `insert into annual_tax_adjustments
       (organization_id, form, tax_year, kind, category, amount_minor,
        justification, evidence_id, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     returning id, kind, category, amount_minor, justification, evidence_id`,
    [
      organizationId, input.form, input.year, input.kind,
      input.category || "other", input.amountMinor,
      input.justification.trim(), input.evidenceId || null, userId,
    ],
  );
  await audit(pool, organizationId, userId, "tax.annual.adjustment_added", rows[0].id, {
    form: input.form,
    kind: input.kind,
    category: input.category || "other",
  });
  return rows[0];
}

export async function deleteAdjustment(
  pool: Pool,
  organizationId: string,
  userId: string,
  id: string,
) {
  const { rows } = await pool.query(
    `delete from annual_tax_adjustments
      where id = $1 and organization_id = $2 returning id`,
    [id, organizationId],
  );
  if (!rows[0]) throw new AnnualTaxError("Nie znaleziono korekty.", 404);
  await audit(pool, organizationId, userId, "tax.annual.adjustment_deleted", id, {});
  return { deleted: true };
}

export async function addLoss(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: {
    lossYear: number;
    source: TaxLoss["source"];
    amountMinor: number;
    deductedMinor?: number;
    note?: string;
  },
) {
  if (!["other", "capital", "business"].includes(input.source)) {
    throw new AnnualTaxError("Nieznane źródło straty.", 422);
  }
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new AnnualTaxError("Kwota straty musi być dodatnią liczbą groszy.", 422);
  }
  const { rows } = await pool.query(
    `insert into tax_losses
       (organization_id, loss_year, source, amount_minor, deducted_minor, note, created_by)
     values ($1,$2,$3,$4,$5,$6,$7)
     on conflict (organization_id, loss_year, source) do update set
       amount_minor = excluded.amount_minor,
       deducted_minor = excluded.deducted_minor,
       note = excluded.note, updated_at = now()
     returning id, loss_year, source, amount_minor, deducted_minor, one_off_used`,
    [
      organizationId, input.lossYear, input.source, input.amountMinor,
      Math.min(input.deductedMinor ?? 0, input.amountMinor),
      input.note?.trim() || null, userId,
    ],
  );
  await audit(pool, organizationId, userId, "tax.annual.loss_saved", rows[0].id, {
    lossYear: String(input.lossYear),
    source: input.source,
  });
  return rows[0];
}

/** Readiness for TAX agent / briefing: deadline, status, expiring losses. */
export async function annualReturnReadiness(
  pool: Pool,
  organizationId: string,
  asOf: string,
): Promise<{
  form: AnnualForm;
  year: number;
  deadline: string;
  status: string;
  payableMinor: number | null;
  expiringLosses: { lossYear: number; remainingMinor: number }[];
} | null> {
  const context = await organizationContext(pool, organizationId).catch(() => null);
  if (!context) return null;
  const settings = await getTaxSettings(pool, context).catch(() => null);
  if (!settings) return null;
  const form = defaultAnnualForm(context.kind, settings.incomeTaxForm);
  const currentYear = Number(asOf.slice(0, 4));
  const year = currentYear - 1;
  const [saved, losses] = await Promise.all([
    listAnnualReturns(pool, organizationId, form, year).catch(() => []),
    loadLosses(pool, organizationId).catch(() => []),
  ]);
  const latest = saved[0];
  return {
    form,
    year,
    deadline: form === "cit-8" ? `${currentYear}-03-31` : `${currentYear}-04-30`,
    status: latest?.status ?? "missing",
    payableMinor: latest?.payload.summary.payableMinor ?? null,
    expiringLosses: losses
      .filter(
        (l) =>
          l.lossYear + 5 === year && l.amountMinor - l.deductedMinor > 0,
      )
      .map((l) => ({
        lossYear: l.lossYear,
        remainingMinor: l.amountMinor - l.deductedMinor,
      })),
  };
}

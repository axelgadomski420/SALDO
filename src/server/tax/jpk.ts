import { createHash } from "node:crypto";
import type { Pool } from "pg";
import {
  buildDeclaration,
  generateJpkXml,
  GTU_CODES,
  JPK_STRUCTURE_VERSION,
  PROCEDURE_CODES,
  purchaseControlMinor,
  salesControlMinor,
  validateJpkStructure,
  type JpkDeclaration,
  type JpkKind,
  type JpkPurchaseRow,
  type JpkSalesRow,
  type JpkValidationIssue,
  type KsefMarker,
  type RefundTerm,
} from "@/domain/jpk";
import { appendAudit } from "@/server/audit";
import { storeDocumentBytes } from "@/server/documents/ingest";
import { getDocumentStorage } from "@/server/documents/storage";
import {
  getTaxSettings,
  organizationContext,
  type OrganizationContext,
} from "./service.ts";

/**
 * JPK_V7 service: loads confirmed sales/purchase data into records,
 * validates completeness (blockers vs warnings), generates the XML
 * deterministically, stores it as an Evidence ID document and tracks
 * filing status. SALDO never submits to MF itself and never fakes a
 * submission: status changes are the user's record of an external
 * filing, with the UPO uploaded by the user. See docs/JPK_V7.md.
 */

export interface JpkSettings {
  readonly taxOfficeCode: string | null;
  readonly contactEmail: string | null;
  readonly contactPhone: string | null;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly birthDate: string | null;
}

export async function getJpkSettings(
  pool: Pool,
  organizationId: string,
): Promise<JpkSettings> {
  const { rows } = await pool.query(
    `select jpk_tax_office_code, jpk_contact_email, jpk_contact_phone,
            jpk_first_name, jpk_last_name, jpk_birth_date::text as jpk_birth_date
       from tax_settings where organization_id = $1`,
    [organizationId],
  );
  const row = rows[0] as Record<string, string | null> | undefined;
  return {
    taxOfficeCode: row?.jpk_tax_office_code ?? null,
    contactEmail: row?.jpk_contact_email ?? null,
    contactPhone: row?.jpk_contact_phone ?? null,
    firstName: row?.jpk_first_name ?? null,
    lastName: row?.jpk_last_name ?? null,
    birthDate: row?.jpk_birth_date ?? null,
  };
}

export async function saveJpkSettings(
  pool: Pool,
  context: OrganizationContext,
  actorUserId: string,
  input: Record<string, unknown>,
): Promise<{ settings: JpkSettings } | { errors: Record<string, string> }> {
  const errors: Record<string, string> = {};
  const text = (field: string, max: number): string | null => {
    const value = input[field];
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "string" || value.trim().length > max) {
      errors[field] = `Pole ${field} jest nieprawidłowe.`;
      return null;
    }
    return value.trim();
  };
  const taxOfficeCode = text("taxOfficeCode", 4);
  if (taxOfficeCode && !/^[0-9]{4}$/.test(taxOfficeCode)) {
    errors.taxOfficeCode = "Kod urzędu skarbowego musi mieć 4 cyfry.";
  }
  const contactEmail = text("contactEmail", 240);
  if (contactEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contactEmail)) {
    errors.contactEmail = "Adres e-mail do JPK jest nieprawidłowy.";
  }
  const birthDate = text("birthDate", 10);
  if (birthDate && !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) {
    errors.birthDate = "Data urodzenia musi mieć format RRRR-MM-DD.";
  }
  const settings: JpkSettings = {
    taxOfficeCode,
    contactEmail,
    contactPhone: text("contactPhone", 30),
    firstName: text("firstName", 100),
    lastName: text("lastName", 100),
    birthDate,
  };
  if (Object.keys(errors).length > 0) return { errors };
  // Ensure the tax_settings row exists (defaults), then update JPK fields.
  const current = await getTaxSettings(pool, context);
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into tax_settings
         (organization_id, income_tax_form, ryczalt_rate_bps, vat_payer,
          vat_period, income_tax_period, cit_small_taxpayer, zus_variant,
          zus_sickness_insurance, zus_employer, business_start_date, updated_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       on conflict (organization_id) do nothing`,
      [
        context.id, current.incomeTaxForm, current.ryczaltRateBps,
        current.vatPayer, current.vatPeriod, current.incomeTaxPeriod,
        current.citSmallTaxpayer, current.zusVariant,
        current.zusSicknessInsurance, current.zusEmployer,
        current.businessStartDate, actorUserId,
      ],
    );
    await client.query(
      `update tax_settings set jpk_tax_office_code = $2,
              jpk_contact_email = $3, jpk_contact_phone = $4,
              jpk_first_name = $5, jpk_last_name = $6, jpk_birth_date = $7,
              updated_by = $8, updated_at = now()
        where organization_id = $1`,
      [
        context.id, settings.taxOfficeCode, settings.contactEmail,
        settings.contactPhone, settings.firstName, settings.lastName,
        settings.birthDate, actorUserId,
      ],
    );
    await appendAudit(client, {
      organizationId: context.id,
      actor: actorUserId,
      action: "tax.jpk_settings_saved",
      subject: context.id,
      occurredAt: new Date().toISOString(),
      details: { taxOfficeCode: settings.taxOfficeCode ?? "" },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return { settings };
}

/* ------------------------------- periods ------------------------------ */

export function parseJpkPeriod(period: string): { year: number; month: number } | null {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(period);
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]) };
}

function monthRange(year: number, month: number): { start: string; end: string } {
  const start = `${year}-${String(month).padStart(2, "0")}-01`;
  const endDate = new Date(Date.UTC(year, month, 0));
  return { start, end: endDate.toISOString().slice(0, 10) };
}

function declarationMonths(kind: JpkKind, year: number, month: number) {
  if (kind === "monthly") return [{ year, month }];
  const first = month - ((month - 1) % 3);
  return [0, 1, 2].map((offset) => ({ year, month: first + offset }));
}

export function jpkDeclarationPeriod(kind: JpkKind, year: number, month: number): string | null {
  if (kind === "monthly") return `${year}-${String(month).padStart(2, "0")}`;
  if (month % 3 !== 0) return null;
  return `${year}-Q${Math.ceil(month / 3)}`;
}

/* -------------------------------- rows -------------------------------- */

const RATE_TO_K: Record<string, [string, string | null]> = {
  "23": ["K_19", "K_20"],
  "8": ["K_17", "K_18"],
  "5": ["K_15", "K_16"],
  "0": ["K_13", null],
  zw: ["K_10", null],
};

interface LoadedRows {
  sales: JpkSalesRow[];
  purchases: JpkPurchaseRow[];
  issues: JpkValidationIssue[];
}

async function loadRows(
  pool: Pool,
  organizationId: string,
  months: readonly { year: number; month: number }[],
): Promise<LoadedRows> {
  const issues: JpkValidationIssue[] = [];
  const error = (code: string, message: string) =>
    issues.push({ level: "error", code, message });
  const warning = (code: string, message: string) =>
    issues.push({ level: "warning", code, message });
  const sales: JpkSalesRow[] = [];
  const purchases: JpkPurchaseRow[] = [];

  for (const { year, month } of months) {
    const { start, end } = monthRange(year, month);
    const invoiceResult = await pool.query(
      `select id, number, buyer_name, buyer_nip,
              issue_date::text as issue_date, sale_date::text as sale_date,
              advance_received_date::text as advance_received_date,
              status, ksef_number, currency, document_type,
              correction_before, vat_settlement_date::text as vat_settlement_date,
              coalesce(fx_rate_micro, 1000000) as fx_rate_micro,
              jpk_gtu_codes, jpk_procedure_codes, jpk_document_code, vat_treatment,
              jpk_ksef_marker, jpk_counterparty_country
         from sales_invoices
        where organization_id = $1
          and (case when document_type = 'correction'
                    then vat_settlement_date
                    when document_type = 'advance'
                    then coalesce(advance_received_date, issue_date)
                    else coalesce(sale_date, issue_date) end) between $2 and $3
        order by (case when document_type = 'correction'
                       then vat_settlement_date
                       when document_type = 'advance'
                       then coalesce(advance_received_date, issue_date)
                       else coalesce(sale_date, issue_date) end), number`,
      [organizationId, start, end],
    );
    for (const row of invoiceResult.rows as Record<string, unknown>[]) {
      const status = row.status as string;
      const number = row.number as string;
      // OSS destination-taxed sales are reported in VIU-DO, never in
      // JPK_V7 (WSTO_EE marks only below-threshold Polish-taxed WSTO).
      if (row.vat_treatment === "oss") continue;
      if (["draft", "sending", "needs_reconciliation"].includes(status)) {
        error(
          "sales-undecided",
          `Faktura sprzedaży ${number} ma status „${status}” — rozstrzygnij ją przed generowaniem JPK, inaczej ewidencja byłaby niekompletna.`,
        );
        continue;
      }
      if (["rejected", "error"].includes(status)) {
        warning(
          "sales-rejected",
          `Faktura sprzedaży ${number} ma status „${status}” i nie wchodzi do ewidencji JPK.`,
        );
        continue;
      }
      const lines = await pool.query(
        `select vat_rate, net_minor, vat_minor from sales_invoice_lines
          where invoice_id = $1 order by ordinal`,
        [row.id],
      );
      const rateMicro = BigInt(row.fx_rate_micro as string | number);
      // Signed-safe conversion: correction differences are negative.
      const convert = (minor: number) => {
        const product = BigInt(minor) * rateMicro;
        const rounded = product >= 0n
          ? (product + 500000n) / 1000000n
          : -((-product + 500000n) / 1000000n);
        return Number(rounded);
      };
      const amounts: Record<string, number> = {};
      // Correction rows carry after-state lines; JPK evidence needs the
      // signed difference per rate (after summaries - before snapshot).
      const isCorrection = row.document_type === "correction";
      const afterByRate = new Map<string, { net: number; vat: number }>();
      for (const line of lines.rows as Record<string, unknown>[]) {
        const rate = line.vat_rate as string;
        const entry = afterByRate.get(rate) ?? { net: 0, vat: 0 };
        entry.net += Number(line.net_minor);
        entry.vat += Number(line.vat_minor);
        afterByRate.set(rate, entry);
        if (rate === "0" && !isCorrection) {
          warning(
            "sales-zero-rate",
            `Faktura ${number}: stawka 0% wykazana w K_13 (sprzedaż krajowa). WDT/eksport (K_21/K_22) nie są rozróżniane automatycznie — zweryfikuj ręcznie.`,
          );
        }
      }
      const beforeSummaries = isCorrection
        ? ((row.correction_before as {
            summaries?: { vatRate: string; netMinor: number; vatMinor: number }[];
          } | null)?.summaries ?? [])
        : [];
      const rates = new Set([
        ...afterByRate.keys(),
        ...beforeSummaries.map((summary) => summary.vatRate),
      ]);
      for (const rate of rates) {
        const mapping = RATE_TO_K[rate];
        if (!mapping) {
          error("sales-rate", `Faktura ${number} ma nieobsługiwaną stawkę VAT „${rate}”.`);
          continue;
        }
        const after = afterByRate.get(rate) ?? { net: 0, vat: 0 };
        const before = beforeSummaries.find((summary) => summary.vatRate === rate);
        const netDiff = after.net - (before?.netMinor ?? 0);
        const vatDiff = after.vat - (before?.vatMinor ?? 0);
        if (isCorrection && netDiff === 0 && vatDiff === 0) continue;
        amounts[mapping[0]] = (amounts[mapping[0]] ?? 0) + convert(netDiff);
        if (mapping[1]) {
          amounts[mapping[1]] = (amounts[mapping[1]] ?? 0) + convert(vatDiff);
        }
      }
      const gtu = (row.jpk_gtu_codes as string[]) ?? [];
      const procedures = (row.jpk_procedure_codes as string[]) ?? [];
      for (const code of gtu) {
        if (!(GTU_CODES as readonly string[]).includes(code)) {
          error("gtu-invalid", `Faktura ${number} ma nieprawidłowy kod GTU „${code}”.`);
        }
      }
      for (const code of procedures) {
        if (!(PROCEDURE_CODES as readonly string[]).includes(code)) {
          error("procedure-invalid", `Faktura ${number} ma nieprawidłowe oznaczenie procedury „${code}”.`);
        }
      }
      const buyerNip = (row.buyer_nip as string | null)?.replace(/[\s-]/g, "") ?? null;
      if (!buyerNip) {
        warning(
          "sales-no-nip",
          `Faktura ${number} bez NIP nabywcy — w ewidencji wpisano BRAK (sprzedaż konsumencka).`,
        );
      }
      const documentCode = (row.jpk_document_code as string | null) ?? null;
      const ksefNumber = (row.ksef_number as string | null) ?? null;
      let marker = (row.jpk_ksef_marker as KsefMarker | null) ?? null;
      if (!ksefNumber && !marker) {
        marker = documentCode === "RO" || documentCode === "WEW" ? "DI" : "BFK";
        if (status === "sent") {
          warning(
            "sales-sent-no-ksef",
            `Faktura ${number} wysłana do KSeF bez numeru KSeF — oznaczono BFK; jeśli numer już istnieje, zaktualizuj fakturę przed złożeniem.`,
          );
        }
      }
      sales.push({
        counterpartyCountry: (row.jpk_counterparty_country as string | null) ?? null,
        counterpartyTaxId: buyerNip ?? "BRAK",
        counterpartyName: row.buyer_name as string,
        documentNumber: number,
        issueDate: row.issue_date as string,
        saleDate:
          row.document_type === "advance"
            ? ((row.advance_received_date as string | null) ??
              (row.issue_date as string))
            : ((row.sale_date as string | null) ?? null),
        ksefNumber,
        ksefMarker: ksefNumber ? null : marker,
        documentCode,
        gtuCodes: gtu,
        procedureCodes: procedures,
        amounts,
      });
    }

    const purchaseResult = await pool.query(
      `select p.document_id, p.seller_name, p.seller_nip, p.invoice_number,
              p.issue_date::text as issue_date, p.currency,
              p.base_net_minor, p.base_vat_minor, p.base_gross_minor,
              p.extraction_status, p.jpk_document_code, p.jpk_ksef_marker,
              p.jpk_receipt_date::text as jpk_receipt_date,
              p.jpk_fixed_asset, p.jpk_imp, p.jpk_counterparty_country,
              p.document_type, p.review_status,
              p.received_date::text as received_date,
              d.ksef_number, d.evidence_id
         from purchase_invoice_data p
         join documents d on d.id = p.document_id
        where p.organization_id = $1
          and (case when p.document_type = 'correction'
                    then coalesce(p.vat_settlement_date, p.received_date)
                    when p.document_type in ('advance', 'settlement')
                    then coalesce(p.received_date, p.sale_date, p.issue_date)
                    else coalesce(p.sale_date, p.issue_date) end) between $2 and $3
        order by (case when p.document_type = 'correction'
                       then coalesce(p.vat_settlement_date, p.received_date)
                       when p.document_type in ('advance', 'settlement')
                       then coalesce(p.received_date, p.sale_date, p.issue_date)
                       else coalesce(p.sale_date, p.issue_date) end),
                 p.invoice_number`,
      [organizationId, start, end],
    );
    for (const row of purchaseResult.rows as Record<string, unknown>[]) {
      const label = (row.invoice_number as string | null) ?? (row.evidence_id as string);
      if (row.extraction_status !== "extracted") {
        error(
          "purchase-unconfirmed",
          `Dokument zakupu ${label} nie ma potwierdzonej ekstrakcji — potwierdź dane w kolejce weryfikacji przed generowaniem JPK.`,
        );
        continue;
      }
      if (row.document_type === "correction" && row.review_status === "pending") {
        error(
          "purchase-correction-pending",
          `Korekta zakupowa ${label} czeka na potwierdzenie — potwierdź ją (z datą otrzymania) przed generowaniem JPK, inaczej VAT naliczony okresu byłby niekompletny.`,
        );
        continue;
      }
      if (row.document_type === "correction" && row.review_status === "rejected") {
        continue;
      }
      if (row.base_gross_minor === null) {
        error(
          "purchase-unvalued",
          `Faktura zakupu ${label} w walucie obcej nie ma przeliczenia PLN (kurs NBP art. 31a) — nie może wejść do JPK.`,
        );
        continue;
      }
      const sellerNip = (row.seller_nip as string | null)?.replace(/[\s-]/g, "") ?? null;
      if (!sellerNip || !row.seller_name || !row.invoice_number || !row.issue_date) {
        error(
          "purchase-incomplete",
          `Faktura zakupu ${label} ma niekompletne dane (NIP/nazwa dostawcy, numer lub data) — uzupełnij przed generowaniem JPK.`,
        );
        continue;
      }
      const net = Number(row.base_net_minor ?? 0);
      const vat = Number(row.base_vat_minor ?? 0);
      const fixed = row.jpk_fixed_asset === true;
      const documentCode = (row.jpk_document_code as string | null) ?? null;
      const ksefNumber = (row.ksef_number as string | null) ?? null;
      let marker = (row.jpk_ksef_marker as KsefMarker | null) ?? null;
      if (!ksefNumber && !marker) {
        marker = documentCode === "VAT_RR" || documentCode === "WEW" ? "DI" : "BFK";
      }
      purchases.push({
        counterpartyCountry: (row.jpk_counterparty_country as string | null) ?? null,
        counterpartyTaxId: sellerNip,
        counterpartyName: row.seller_name as string,
        documentNumber: row.invoice_number as string,
        issueDate: row.issue_date as string,
        receiptDate:
          (row.received_date as string | null) ??
          (row.jpk_receipt_date as string | null) ??
          null,
        ksefNumber,
        ksefMarker: ksefNumber ? null : marker,
        documentCode,
        imp: row.jpk_imp === true,
        amounts: fixed
          ? { K_40: net, K_41: vat, K_42: 0, K_43: 0 }
          : { K_40: 0, K_41: 0, K_42: net, K_43: vat },
      });
    }
  }

  const unsettled = await pool.query(
    `select number from sales_invoices
      where organization_id = $1 and document_type = 'correction'
        and status = 'issued_offline' and vat_settlement_date is null`,
    [organizationId],
  );
  for (const row of unsettled.rows as { number: string }[]) {
    warning(
      "correction-unsettled",
      `Korekta ${row.number} wystawiona poza KSeF nie ma potwierdzenia odbioru przez nabywcę — jej obniżenie VAT nie wchodzi jeszcze do ewidencji (art. 29a ust. 13a).`,
    );
  }
  const unresolved = await pool.query(
    `select count(*)::int as count from document_extractions
      where organization_id = $1
        and status in ('pending', 'needs_review', 'needs_ocr_provider')`,
    [organizationId],
  );
  const unresolvedCount = Number((unresolved.rows[0] as { count: number }).count);
  if (unresolvedCount > 0) {
    warning(
      "extractions-unresolved",
      `${unresolvedCount} dokumentów czeka na weryfikację ekstrakcji — jeśli dotyczą tego okresu, ewidencja zakupów może być niekompletna.`,
    );
  }
  return { sales, purchases, issues };
}

/* ------------------------------- preview ------------------------------ */

export interface JpkPreview {
  readonly kind: JpkKind;
  readonly period: string;
  readonly declarationPeriod: string | null;
  readonly structureVersion: number;
  readonly settings: JpkSettings;
  readonly sales: readonly JpkSalesRow[];
  readonly purchases: readonly JpkPurchaseRow[];
  readonly salesControlMinor: number;
  readonly purchaseControlMinor: number;
  readonly declaration: JpkDeclaration | null;
  readonly previousExcessMinor: number;
  readonly previousExcessSource: "previous-file" | "manual" | "assumed-zero";
  readonly issues: readonly JpkValidationIssue[];
  readonly blockers: number;
  readonly warnings: number;
}

export interface JpkOptions {
  readonly previousExcessMinor?: number;
  readonly refundMinor?: number;
  readonly refundTerm?: RefundTerm | null;
  readonly correctionReason?: string | null;
  readonly fallbackEmail?: string | null;
}

async function previousExcess(
  pool: Pool,
  organizationId: string,
  kind: JpkKind,
  year: number,
  month: number,
): Promise<{ minor: number; source: JpkPreview["previousExcessSource"] }> {
  const monthsBack = kind === "monthly" ? 1 : 3;
  const prev = new Date(Date.UTC(year, month - 1 - monthsBack, 1));
  const prevPeriod = `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, "0")}`;
  const { rows } = await pool.query(
    `select declaration from jpk_files
      where organization_id = $1 and kind = $2 and period = $3
        and declaration is not null
      order by correction_no desc limit 1`,
    [organizationId, kind, prevPeriod],
  );
  const declaration = rows[0]?.declaration as { fields?: Record<string, number> } | undefined;
  if (declaration?.fields && typeof declaration.fields.P_62 === "number") {
    return { minor: declaration.fields.P_62 * 100, source: "previous-file" };
  }
  return { minor: 0, source: "assumed-zero" };
}

export async function previewJpk(
  pool: Pool,
  context: OrganizationContext,
  period: string,
  options: JpkOptions = {},
): Promise<JpkPreview> {
  const parsed = parseJpkPeriod(period);
  if (!parsed) throw new Error("Okres JPK musi mieć format RRRR-MM.");
  const { year, month } = parsed;
  const taxSettings = await getTaxSettings(pool, context);
  const settings = await getJpkSettings(pool, context.id);
  const kind: JpkKind = taxSettings.vatPeriod === "quarterly" ? "quarterly" : "monthly";
  const declarationPeriod = jpkDeclarationPeriod(kind, year, month);
  const issues: JpkValidationIssue[] = [];
  const error = (code: string, message: string) =>
    issues.push({ level: "error", code, message });
  const warning = (code: string, message: string) =>
    issues.push({ level: "warning", code, message });

  if (!taxSettings.configured) {
    warning("settings-unconfirmed", "Ustawienia podatkowe nie są potwierdzone — okres VAT może być błędny.");
  }
  if (!taxSettings.vatPayer) {
    error("not-vat-payer", "Organizacja nie jest czynnym podatnikiem VAT wg ustawień — JPK_V7 jej nie dotyczy.");
  }
  if (year < 2026 || (year === 2026 && month < 2)) {
    error(
      "structure-version",
      "Struktura JPK_V7(3) obowiązuje dla okresów od lutego 2026 r. — wcześniejsze okresy wymagają wersji (2), której SALDO nie generuje.",
    );
  }
  if (!context.nip) error("org-nip", "Brak NIP organizacji — uzupełnij dane organizacji.");
  if (!settings.taxOfficeCode) {
    error("tax-office", "Brak kodu urzędu skarbowego (KodUrzedu) — uzupełnij ustawienia JPK.");
  }
  const email = settings.contactEmail ?? options.fallbackEmail ?? null;
  if (!email) error("contact-email", "Brak adresu e-mail podatnika do Podmiot1 — uzupełnij ustawienia JPK.");
  if (context.kind === "jdg" && (!settings.firstName || !settings.lastName || !settings.birthDate)) {
    error(
      "natural-person",
      "JDG jest osobą fizyczną w JPK — uzupełnij imię, nazwisko i datę urodzenia podatnika w ustawieniach JPK.",
    );
  }

  const evidence = await loadRows(pool, context.id, [{ year, month }]);
  issues.push(...evidence.issues);
  let declaration: JpkDeclaration | null = null;
  let prevExcess = { minor: 0, source: "assumed-zero" as JpkPreview["previousExcessSource"] };
  if (declarationPeriod) {
    const months = declarationMonths(kind, year, month);
    const declRows =
      months.length === 1
        ? evidence
        : await loadRows(pool, context.id, months);
    if (months.length > 1) {
      // Evidence-month issues already reported; add the other months'.
      const seen = new Set(issues.map((i) => i.message));
      for (const issue of declRows.issues) {
        if (!seen.has(issue.message)) issues.push(issue);
      }
    }
    prevExcess =
      options.previousExcessMinor !== undefined
        ? { minor: options.previousExcessMinor, source: "manual" }
        : await previousExcess(pool, context.id, kind, year, month);
    if (prevExcess.source === "assumed-zero") {
      warning(
        "previous-excess",
        "Nie znaleziono poprzedniego pliku JPK w SALDO — przyjęto nadwyżkę z poprzedniej deklaracji (P_39) równą 0. Podaj ją ręcznie, jeśli jest inna.",
      );
    }
    declaration = buildDeclaration(declRows.sales, declRows.purchases, {
      previousExcessMinor: prevExcess.minor,
      refundMinor: options.refundMinor ?? 0,
      refundTerm: options.refundTerm ?? null,
      correctionReason: options.correctionReason ?? null,
    });
    if ((options.refundMinor ?? 0) > 0 && !options.refundTerm) {
      error("refund-term", "Wybierz termin zwrotu nadwyżki (P_540/P_55/P_56/P_560/P_58).");
    }
    // Register vs declaration: P_38 must equal rounded control sum of
    // the declaration months within per-field rounding tolerance.
    const control = salesControlMinor(declRows.sales);
    const diff = Math.abs(declaration.outputVatMinor - control);
    if (diff > 500) {
      warning(
        "register-declaration-diff",
        `Rozjazd rejestr–deklaracja: suma kontrolna sprzedaży ${control} gr vs P_38 ${declaration.outputVatMinor} gr (różnica ${diff} gr) — większa niż zaokrąglenia pól.`,
      );
    }
  }

  return {
    kind,
    period,
    declarationPeriod,
    structureVersion: JPK_STRUCTURE_VERSION,
    settings,
    sales: evidence.sales,
    purchases: evidence.purchases,
    salesControlMinor: salesControlMinor(evidence.sales),
    purchaseControlMinor: purchaseControlMinor(evidence.purchases),
    declaration,
    previousExcessMinor: prevExcess.minor,
    previousExcessSource: prevExcess.source,
    issues,
    blockers: issues.filter((i) => i.level === "error").length,
    warnings: issues.filter((i) => i.level === "warning").length,
  };
}

/* ------------------------------ generate ------------------------------ */

export class JpkBlockedError extends Error {
  readonly issues: readonly JpkValidationIssue[];
  constructor(issues: readonly JpkValidationIssue[]) {
    super("Generowanie JPK zablokowane przez błędy walidacji.");
    this.issues = issues;
  }
}

export interface JpkFileRecord {
  readonly id: string;
  readonly kind: JpkKind;
  readonly period: string;
  readonly declarationPeriod: string | null;
  readonly structureVersion: number;
  readonly correctionNo: number;
  readonly correctionReason: string | null;
  readonly status: string;
  readonly checksum: string;
  readonly documentId: string;
  readonly evidenceId: string | null;
  readonly upoDocumentId: string | null;
  readonly upoEvidenceId: string | null;
  readonly validation: unknown;
  readonly declaration: unknown;
  readonly salesCount: number;
  readonly purchaseCount: number;
  readonly outputVatMinor: number | null;
  readonly inputVatMinor: number | null;
  readonly payableMinor: number | null;
  readonly excessMinor: number | null;
  readonly submittedAt: string | null;
  readonly createdAt: string;
}

function mapFile(row: Record<string, unknown>): JpkFileRecord {
  return {
    id: row.id as string,
    kind: row.kind as JpkKind,
    period: row.period as string,
    declarationPeriod: (row.declaration_period as string | null) ?? null,
    structureVersion: Number(row.structure_version),
    correctionNo: Number(row.correction_no),
    correctionReason: (row.correction_reason as string | null) ?? null,
    status: row.status as string,
    checksum: row.checksum as string,
    documentId: row.document_id as string,
    evidenceId: (row.evidence_id as string | null) ?? null,
    upoDocumentId: (row.upo_document_id as string | null) ?? null,
    upoEvidenceId: (row.upo_evidence_id as string | null) ?? null,
    validation: row.validation,
    declaration: row.declaration,
    salesCount: Number(row.sales_count),
    purchaseCount: Number(row.purchase_count),
    outputVatMinor: row.output_vat_minor === null ? null : Number(row.output_vat_minor),
    inputVatMinor: row.input_vat_minor === null ? null : Number(row.input_vat_minor),
    payableMinor: row.payable_minor === null ? null : Number(row.payable_minor),
    excessMinor: row.excess_minor === null ? null : Number(row.excess_minor),
    submittedAt: row.submitted_at ? new Date(row.submitted_at as string).toISOString() : null,
    createdAt: new Date(row.created_at as string).toISOString(),
  };
}

const FILE_SELECT = `
  select f.*, d.evidence_id, u.evidence_id as upo_evidence_id
    from jpk_files f
    join documents d on d.id = f.document_id
    left join documents u on u.id = f.upo_document_id`;

export async function listJpkFiles(pool: Pool, organizationId: string): Promise<JpkFileRecord[]> {
  const { rows } = await pool.query(
    `${FILE_SELECT} where f.organization_id = $1
      order by f.period desc, f.correction_no desc limit 100`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map(mapFile);
}

export async function getJpkFile(
  pool: Pool,
  organizationId: string,
  fileId: string,
): Promise<JpkFileRecord | null> {
  const { rows } = await pool.query(
    `${FILE_SELECT} where f.organization_id = $1 and f.id = $2`,
    [organizationId, fileId],
  );
  return rows[0] ? mapFile(rows[0] as Record<string, unknown>) : null;
}

export async function generateJpk(
  pool: Pool,
  context: OrganizationContext,
  actorUserId: string,
  period: string,
  options: JpkOptions & { correction?: boolean } = {},
): Promise<{ file: JpkFileRecord; idempotent: boolean }> {
  const preview = await previewJpk(pool, context, period, options);
  if (preview.blockers > 0) throw new JpkBlockedError(preview.issues);
  const { year, month } = parseJpkPeriod(period)!;
  const correction = options.correction === true;
  if (correction && !options.correctionReason?.trim()) {
    throw new JpkBlockedError([
      { level: "error", code: "correction-reason", message: "Korekta JPK wymaga uzasadnienia (P_ORDZU)." },
    ]);
  }
  let correctionNo = 0;
  if (correction) {
    const { rows } = await pool.query(
      `select coalesce(max(correction_no), -1) + 1 as next from jpk_files
        where organization_id = $1 and kind = $2 and period = $3`,
      [context.id, preview.kind, period],
    );
    correctionNo = Math.max(1, Number((rows[0] as { next: number }).next));
  } else {
    const existing = await pool.query(
      `${FILE_SELECT} where f.organization_id = $1 and f.kind = $2
         and f.period = $3 and f.correction_no = 0`,
      [context.id, preview.kind, period],
    );
    if (existing.rows[0]) {
      return { file: mapFile(existing.rows[0] as Record<string, unknown>), idempotent: true };
    }
  }

  const months = declarationMonths(preview.kind, year, month);
  const declRows =
    preview.declarationPeriod && months.length > 1
      ? await loadRows(pool, context.id, months)
      : null;
  const settings = preview.settings;
  const result = generateJpkXml({
    kind: preview.kind,
    year,
    month,
    taxOfficeCode: settings.taxOfficeCode!,
    correction,
    generatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"),
    taxpayer: {
      nip: (context.nip ?? "").replace(/[\s-]/g, ""),
      naturalPerson: context.kind === "jdg",
      fullName: context.legalName,
      firstName: settings.firstName,
      lastName: settings.lastName,
      birthDate: settings.birthDate,
      email: settings.contactEmail ?? options.fallbackEmail ?? "",
      phone: settings.contactPhone,
    },
    sales: preview.sales,
    purchases: preview.purchases,
    declarationSales: preview.declarationPeriod ? (declRows?.sales ?? preview.sales) : null,
    declarationPurchases: preview.declarationPeriod
      ? (declRows?.purchases ?? preview.purchases)
      : null,
    declaration: preview.declarationPeriod
      ? {
          previousExcessMinor: preview.previousExcessMinor,
          refundMinor: options.refundMinor ?? 0,
          refundTerm: options.refundTerm ?? null,
          correctionReason: options.correctionReason ?? null,
        }
      : null,
  });
  const structural = validateJpkStructure(
    result.xml,
    preview.kind,
    preview.declarationPeriod !== null,
  );
  if (structural.some((i) => i.level === "error")) {
    throw new JpkBlockedError(structural);
  }
  const bytes = Buffer.from(result.xml, "utf8");
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const filename = `JPK_V7${preview.kind === "monthly" ? "M" : "K"}_${period}${correction ? `_korekta${correctionNo}` : ""}.xml`;
  const stored = await storeDocumentBytes(pool, {
    organizationId: context.id,
    actorUserId,
    kind: "jpk-v7",
    source: "saldo",
    filename,
    bytes,
    auditAction: "tax.jpk_generated",
    auditDetails: { period, kind: preview.kind, checksum },
  });

  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into jpk_files
         (organization_id, kind, period, declaration_period, structure_version,
          correction_no, correction_reason, status, checksum, document_id,
          validation, declaration, sales_count, purchase_count,
          output_vat_minor, input_vat_minor, payable_minor, excess_minor,
          generated_by)
       values ($1,$2,$3,$4,$5,$6,$7,'validated',$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       on conflict (organization_id, kind, period, correction_no) do nothing
       returning id`,
      [
        context.id, preview.kind, period, preview.declarationPeriod,
        JPK_STRUCTURE_VERSION, correctionNo,
        correction ? options.correctionReason : null,
        checksum, stored.id,
        JSON.stringify({
          structural: "passed",
          xsd: "not-validated",
          issues: preview.issues,
        }),
        result.declaration ? JSON.stringify(result.declaration) : null,
        result.salesCount, result.purchaseCount,
        result.declaration?.outputVatMinor ?? null,
        result.declaration?.inputVatMinor ?? null,
        result.declaration?.payableMinor ?? null,
        result.declaration?.excessMinor ?? null,
        actorUserId,
      ],
    );
    if (rows.length === 0) {
      await client.query("rollback");
      const existing = await pool.query(
        `${FILE_SELECT} where f.organization_id = $1 and f.kind = $2
           and f.period = $3 and f.correction_no = $4`,
        [context.id, preview.kind, period, correctionNo],
      );
      return { file: mapFile(existing.rows[0] as Record<string, unknown>), idempotent: true };
    }
    const fileId = (rows[0] as { id: string }).id;
    await appendAudit(client, {
      organizationId: context.id,
      actor: actorUserId,
      action: "tax.jpk_file_created",
      subject: stored.evidenceId,
      occurredAt: new Date().toISOString(),
      details: { fileId, period, kind: preview.kind, correctionNo: String(correctionNo), checksum },
    });
    await client.query("commit");
    const file = await getJpkFile(pool, context.id, fileId);
    return { file: file!, idempotent: false };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function downloadJpkXml(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  fileId: string,
): Promise<{ filename: string; bytes: Uint8Array } | null> {
  const file = await getJpkFile(pool, organizationId, fileId);
  if (!file) return null;
  const { rows } = await pool.query(
    "select storage_key, original_filename from documents where id = $1 and organization_id = $2",
    [file.documentId, organizationId],
  );
  if (!rows[0]) return null;
  const bytes = await getDocumentStorage().get(rows[0].storage_key as string);
  const client = await pool.connect();
  try {
    await client.query("begin");
    await appendAudit(client, {
      organizationId,
      actor: actorUserId,
      action: "tax.jpk_downloaded",
      subject: file.evidenceId ?? file.id,
      occurredAt: new Date().toISOString(),
      details: { fileId: file.id, period: file.period, checksum: file.checksum },
    });
    await client.query("commit");
  } finally {
    client.release();
  }
  return {
    filename: (rows[0].original_filename as string | null) ?? `JPK_${file.period}.xml`,
    bytes,
  };
}

/** Record an external filing. This never submits anything to MF. */
export async function markJpkSubmitted(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  fileId: string,
  status: "submitted" | "accepted" | "rejected",
): Promise<JpkFileRecord | null> {
  const file = await getJpkFile(pool, organizationId, fileId);
  if (!file) return null;
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update jpk_files set status = $3,
              submitted_at = coalesce(submitted_at, now()), updated_at = now()
        where organization_id = $1 and id = $2`,
      [organizationId, fileId, status],
    );
    await appendAudit(client, {
      organizationId,
      actor: actorUserId,
      action: "tax.jpk_status_recorded",
      subject: file.evidenceId ?? file.id,
      occurredAt: new Date().toISOString(),
      details: { fileId, period: file.period, status, external: "true" },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return getJpkFile(pool, organizationId, fileId);
}

export async function attachJpkUpo(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  fileId: string,
  filename: string,
  bytes: Uint8Array,
): Promise<JpkFileRecord | null> {
  const file = await getJpkFile(pool, organizationId, fileId);
  if (!file) return null;
  const stored = await storeDocumentBytes(pool, {
    organizationId,
    actorUserId,
    kind: "jpk-upo",
    source: "upload",
    filename,
    bytes,
    auditAction: "tax.jpk_upo_uploaded",
    auditDetails: { fileId, period: file.period },
  });
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update jpk_files set upo_document_id = $3, status = 'accepted',
              submitted_at = coalesce(submitted_at, now()), updated_at = now()
        where organization_id = $1 and id = $2`,
      [organizationId, fileId, stored.id],
    );
    await appendAudit(client, {
      organizationId,
      actor: actorUserId,
      action: "tax.jpk_upo_attached",
      subject: stored.evidenceId,
      occurredAt: new Date().toISOString(),
      details: { fileId, period: file.period },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return getJpkFile(pool, organizationId, fileId);
}

/* ------------------------------- markers ------------------------------ */

export async function updateSalesJpkMarkers(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  invoiceId: string,
  input: Record<string, unknown>,
): Promise<boolean> {
  const gtu = Array.isArray(input.gtuCodes) ? input.gtuCodes.map(String) : [];
  const procedures = Array.isArray(input.procedureCodes)
    ? input.procedureCodes.map(String)
    : [];
  if (gtu.some((c) => !(GTU_CODES as readonly string[]).includes(c))) return false;
  if (procedures.some((c) => !(PROCEDURE_CODES as readonly string[]).includes(c))) return false;
  const documentCode = (input.documentCode as string | null) ?? null;
  const marker = (input.ksefMarker as string | null) ?? null;
  const country = (input.counterpartyCountry as string | null) ?? null;
  if (documentCode && !["RO", "WEW", "FP"].includes(documentCode)) return false;
  if (marker && !["OFF", "BFK", "DI"].includes(marker)) return false;
  if (country && !/^[A-Z]{2}$/.test(country)) return false;
  const { rowCount } = await pool.query(
    `update sales_invoices set jpk_gtu_codes = $3, jpk_procedure_codes = $4,
            jpk_document_code = $5, jpk_ksef_marker = $6,
            jpk_counterparty_country = $7, updated_at = now()
      where organization_id = $1 and id = $2`,
    [organizationId, invoiceId, gtu, procedures, documentCode, marker, country],
  );
  if (!rowCount) return false;
  const client = await pool.connect();
  try {
    await client.query("begin");
    await appendAudit(client, {
      organizationId, actor: actorUserId, action: "tax.jpk_markers_updated",
      subject: invoiceId, occurredAt: new Date().toISOString(),
      details: { gtu: gtu.join(","), procedures: procedures.join(",") },
    });
    await client.query("commit");
  } finally {
    client.release();
  }
  return true;
}

export async function updatePurchaseJpkMarkers(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  documentId: string,
  input: Record<string, unknown>,
): Promise<boolean> {
  const documentCode = (input.documentCode as string | null) ?? null;
  const marker = (input.ksefMarker as string | null) ?? null;
  const country = (input.counterpartyCountry as string | null) ?? null;
  const receiptDate = (input.receiptDate as string | null) ?? null;
  if (documentCode && !["MK", "VAT_RR", "WEW"].includes(documentCode)) return false;
  if (marker && !["OFF", "BFK", "DI"].includes(marker)) return false;
  if (country && !/^[A-Z]{2}$/.test(country)) return false;
  if (receiptDate && !/^\d{4}-\d{2}-\d{2}$/.test(receiptDate)) return false;
  const { rowCount } = await pool.query(
    `update purchase_invoice_data set jpk_document_code = $3,
            jpk_ksef_marker = $4, jpk_receipt_date = $5,
            jpk_fixed_asset = $6, jpk_imp = $7,
            jpk_counterparty_country = $8
      where organization_id = $1 and document_id = $2`,
    [
      organizationId, documentId, documentCode, marker, receiptDate,
      input.fixedAsset === true, input.imp === true, country,
    ],
  );
  if (!rowCount) return false;
  const client = await pool.connect();
  try {
    await client.query("begin");
    await appendAudit(client, {
      organizationId, actor: actorUserId, action: "tax.jpk_markers_updated",
      subject: documentId, occurredAt: new Date().toISOString(),
      details: { documentCode: documentCode ?? "" },
    });
    await client.query("commit");
  } finally {
    client.release();
  }
  return true;
}

/* ------------------------------ readiness ----------------------------- */

export interface JpkReadiness {
  readonly period: string;
  readonly kind: JpkKind;
  readonly dueDate: string;
  readonly status: string | null;
  readonly blockers: number;
  readonly warnings: number;
  readonly payableMinor: number | null;
}

export async function jpkReadiness(
  pool: Pool,
  organizationId: string,
  asOf: string,
): Promise<JpkReadiness | null> {
  const context = await organizationContext(pool, organizationId);
  if (!context) return null;
  const taxSettings = await getTaxSettings(pool, context);
  if (!taxSettings.vatPayer) return null;
  const kind: JpkKind = taxSettings.vatPeriod === "quarterly" ? "quarterly" : "monthly";
  const [year, month] = asOf.slice(0, 7).split("-").map(Number);
  const prev = new Date(Date.UTC(year, month - 2, 1));
  const period = `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, "0")}`;
  const obligation = await pool.query(
    `select due_date::text as due_date from tax_obligations
      where organization_id = $1 and kind in ('vat-jpk', 'vat-jpk-evidence')
        and period = $2 order by due_date limit 1`,
    [organizationId, period],
  );
  const dueDate =
    (obligation.rows[0]?.due_date as string | undefined) ??
    `${asOf.slice(0, 7)}-25`;
  const file = await pool.query(
    `select status, payable_minor from jpk_files
      where organization_id = $1 and kind = $2 and period = $3
      order by correction_no desc limit 1`,
    [organizationId, kind, period],
  );
  let blockers = 0;
  let warnings = 0;
  let payableMinor: number | null =
    file.rows[0]?.payable_minor === null || file.rows[0] === undefined
      ? null
      : Number(file.rows[0].payable_minor);
  if (!file.rows[0]) {
    const preview = await previewJpk(pool, context, period).catch(() => null);
    if (preview) {
      blockers = preview.blockers;
      warnings = preview.warnings;
      payableMinor = preview.declaration?.payableMinor ?? null;
    }
  }
  return {
    period,
    kind,
    dueDate,
    status: (file.rows[0]?.status as string | undefined) ?? null,
    blockers,
    warnings,
    payableMinor,
  };
}

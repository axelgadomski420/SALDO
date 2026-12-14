import type { Pool } from "pg";
import {
  buildLetter,
  buildPersonalPitXml,
  calculatePersonalPit,
  parsePit11Text,
  type FilingMode,
  type IncomeKind,
  type IncomeSourceInput,
  type LetterKind,
  type PersonalPitResult,
  type ReliefInput,
  type ReliefKind,
} from "../../domain/personal-tax.ts";
import { appendAudit } from "../audit.ts";
import { verifySecondFactor } from "../auth/account.ts";
import { addDeadline, createCase, createDraftMessage } from "../cases/service.ts";

/**
 * C2 PIT osoby prywatnej. Deterministic calculation, versioned
 * parameters, honest filing path: Twój e-PIT / e-Deklaracje have no
 * public API for SALDO, so the return is prepared (XML + HTML +
 * instructions) and `filed` requires a real UPO document uploaded
 * by the user. Letters become cases + MAILBOX drafts.
 */

export class PersonalTaxError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "PersonalTaxError";
    this.status = status;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FORMS = ["PIT-37", "PIT-36", "PIT-38", "PIT-39"];
const KINDS: IncomeKind[] = [
  "employment", "mandate", "pension", "other_scale",
  "rental_ryczalt", "capital", "real_estate",
];
const RELIEFS: ReliefKind[] = [
  "children", "rehabilitation", "donations",
  "internet", "thermomodernization", "ikze",
];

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

async function loadReturn(pool: Pool, organizationId: string, id: string) {
  if (!UUID.test(id)) throw new PersonalTaxError(404, "Nie znaleziono rozliczenia PIT.");
  const { rows } = await pool.query(
    `select * from personal_tax_returns where id = $1 and organization_id = $2`,
    [id, organizationId],
  );
  if (!rows[0]) throw new PersonalTaxError(404, "Nie znaleziono rozliczenia PIT.");
  return rows[0] as Record<string, unknown>;
}

async function loadInputs(pool: Pool, returnId: string) {
  const sources = await pool.query(
    `select * from personal_income_sources
      where return_id = $1 and confirmed order by created_at`,
    [returnId],
  );
  const reliefs = await pool.query(
    `select * from personal_reliefs where return_id = $1 order by created_at`,
    [returnId],
  );
  const sourceInputs: IncomeSourceInput[] = sources.rows.map((r) => ({
    kind: r.kind as IncomeKind,
    payerName: r.payer_name ?? undefined,
    revenueMinor: Number(r.revenue_minor),
    costsMinor: Number(r.costs_minor),
    socialMinor: Number(r.social_minor),
    healthMinor: Number(r.health_minor),
    advancesMinor: Number(r.advances_minor),
    months: r.months ?? undefined,
    commuting: Boolean(r.commuting),
    ryczaltRateBps: r.ryczalt_rate_bps ?? undefined,
    acquisitionDate: r.acquisition_date
      ? new Date(r.acquisition_date).toISOString().slice(0, 10) : undefined,
    saleDate: r.sale_date
      ? new Date(r.sale_date).toISOString().slice(0, 10) : undefined,
    housingSpendMinor: Number(r.housing_spend_minor),
    capitalLossCarryMinor: Number(r.capital_loss_carry_minor),
  }));
  const reliefInputs: ReliefInput[] = reliefs.rows.map((r) => ({
    kind: r.kind as ReliefKind,
    amountMinor: Number(r.amount_minor),
    childrenMonths: Array.isArray(r.children_months) ? r.children_months : undefined,
    internetYearsUsed: Number(r.internet_years_used ?? 0),
    selfEmployed: Boolean(r.self_employed),
    onlyChildDisabled: Boolean(r.only_child_disabled),
  }));
  return { sources: sources.rows, reliefs: reliefs.rows, sourceInputs, reliefInputs };
}

export async function calculateAndStore(
  pool: Pool, organizationId: string, returnId: string,
): Promise<PersonalPitResult> {
  const ret = await loadReturn(pool, organizationId, returnId);
  const { sourceInputs, reliefInputs } = await loadInputs(pool, returnId);
  const spouse = ret.spouse as
    | { sources?: IncomeSourceInput[]; reliefs?: ReliefInput[] } | null;
  const result = calculatePersonalPit({
    year: Number(ret.tax_year),
    sources: sourceInputs,
    reliefs: reliefInputs,
    filingMode: ret.filing_mode as FilingMode,
    spouse: spouse?.sources
      ? { sources: spouse.sources, reliefs: spouse.reliefs ?? [] }
      : undefined,
  });
  await pool.query(
    `update personal_tax_returns set calculation = $3, updated_at = now()
      where id = $1 and organization_id = $2`,
    [returnId, organizationId, JSON.stringify(result)],
  );
  return result;
}

export async function getPersonalTax(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select id, tax_year, form, filing_mode, status, version,
            correction_of, correction_justification, calculation,
            case_id, filed_at, created_at, updated_at
       from personal_tax_returns
      where organization_id = $1
      order by tax_year desc, form, version desc`,
    [organizationId],
  );
  const documents = await pool.query(
    `select id, evidence_id, original_filename from documents
      where organization_id = $1 order by received_at desc limit 50`,
    [organizationId],
  );
  return { returns: rows, documents: documents.rows };
}

export async function getPersonalTaxDetail(
  pool: Pool, organizationId: string, id: string,
) {
  const ret = await loadReturn(pool, organizationId, id);
  const { sources, reliefs } = await loadInputs(pool, id);
  const pending = await pool.query(
    `select * from personal_income_sources
      where return_id = $1 and not confirmed order by created_at`,
    [id],
  );
  return { return: ret, sources, reliefs, pendingSources: pending.rows };
}

export async function createPersonalReturn(
  pool: Pool, organizationId: string, userId: string,
  input: { year: number; form: string; filingMode?: string; spouse?: unknown },
) {
  if (!FORMS.includes(input.form)) {
    throw new PersonalTaxError(400, "Wybierz formularz PIT-37, PIT-36, PIT-38 albo PIT-39.");
  }
  if (!Number.isInteger(input.year) || input.year < 2020 || input.year > 2100) {
    throw new PersonalTaxError(400, "Podaj rok podatkowy.");
  }
  const mode = ["single", "joint", "single_parent"].includes(input.filingMode ?? "")
    ? input.filingMode : "single";
  const { rows } = await pool.query(
    `insert into personal_tax_returns
       (organization_id, tax_year, form, filing_mode, spouse, created_by)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (organization_id, tax_year, form, version) do nothing
     returning *`,
    [organizationId, input.year, input.form, mode,
     input.spouse ? JSON.stringify(input.spouse) : null, userId],
  );
  if (!rows[0]) {
    throw new PersonalTaxError(409, "Rozliczenie na ten rok i formularz już istnieje — otwórz je albo utwórz korektę.");
  }
  await audit(pool, organizationId, userId, "personal_tax.created", rows[0].id);
  await calculateAndStore(pool, organizationId, rows[0].id);
  return loadReturn(pool, organizationId, rows[0].id);
}

const minor = (value: unknown): number => {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.round(n) : 0;
};

export async function addIncomeSource(
  pool: Pool, organizationId: string, userId: string,
  returnId: string, input: Record<string, unknown>,
) {
  const ret = await loadReturn(pool, organizationId, returnId);
  if (ret.status !== "draft") throw new PersonalTaxError(409, "Rozliczenie nie jest szkicem.");
  const kind = input.kind as IncomeKind;
  if (!KINDS.includes(kind)) throw new PersonalTaxError(400, "Wybierz rodzaj źródła dochodu.");
  const { rows } = await pool.query(
    `insert into personal_income_sources
       (organization_id, return_id, kind, payer_name, revenue_minor,
        costs_minor, social_minor, health_minor, advances_minor, months,
        commuting, ryczalt_rate_bps, acquisition_date, sale_date,
        housing_spend_minor, capital_loss_carry_minor, document_id,
        extraction, confirmed)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
     returning *`,
    [
      organizationId, returnId, kind,
      typeof input.payerName === "string" ? input.payerName.slice(0, 200) : null,
      minor(input.revenueMinor), minor(input.costsMinor),
      minor(input.socialMinor), minor(input.healthMinor),
      minor(input.advancesMinor),
      input.months == null ? null : Math.min(12, Math.max(0, minor(input.months))),
      Boolean(input.commuting),
      input.ryczaltRateBps == null ? null : minor(input.ryczaltRateBps),
      typeof input.acquisitionDate === "string" && input.acquisitionDate ? input.acquisitionDate : null,
      typeof input.saleDate === "string" && input.saleDate ? input.saleDate : null,
      minor(input.housingSpendMinor), minor(input.capitalLossCarryMinor),
      typeof input.documentId === "string" && UUID.test(input.documentId) ? input.documentId : null,
      input.extraction ? JSON.stringify(input.extraction) : null,
      input.confirmed !== false,
    ],
  );
  await audit(pool, organizationId, userId, "personal_tax.source_added", returnId);
  const calculation = await calculateAndStore(pool, organizationId, returnId);
  return { source: rows[0], calculation };
}

/** PIT-11 from an uploaded document: deterministic parse, confirmation queue. */
export async function addPit11FromDocument(
  pool: Pool, organizationId: string, userId: string,
  returnId: string, documentId: string,
) {
  await loadReturn(pool, organizationId, returnId);
  if (!UUID.test(documentId)) throw new PersonalTaxError(404, "Nie znaleziono dokumentu.");
  const { rows } = await pool.query(
    `select d.id, e.raw_text from documents d
       left join document_extractions e on e.document_id = d.id
      where d.id = $1 and d.organization_id = $2`,
    [documentId, organizationId],
  );
  if (!rows[0]) throw new PersonalTaxError(404, "Nie znaleziono dokumentu.");
  const text = (rows[0].raw_text as string | null) ?? "";
  if (!text) {
    throw new PersonalTaxError(
      422,
      "Dokument nie ma jeszcze odczytanego tekstu — uruchom ekstrakcję w dokumentach albo wpisz PIT-11 ręcznie.",
    );
  }
  const parsed = parsePit11Text(text);
  return addIncomeSource(pool, organizationId, userId, returnId, {
    kind: "employment",
    payerName: parsed.payerName ?? "Płatnik z PIT-11",
    revenueMinor: parsed.revenueMinor ?? 0,
    costsMinor: parsed.costsMinor ?? 0,
    socialMinor: parsed.socialMinor ?? 0,
    healthMinor: parsed.healthMinor ?? 0,
    advancesMinor: parsed.advancesMinor ?? 0,
    documentId,
    extraction: parsed,
    confirmed: false,
  });
}

export async function confirmSource(
  pool: Pool, organizationId: string, userId: string,
  returnId: string, sourceId: string,
) {
  await loadReturn(pool, organizationId, returnId);
  const { rows } = await pool.query(
    `update personal_income_sources set confirmed = true
      where id = $1 and return_id = $2 and organization_id = $3
      returning *`,
    [sourceId, returnId, organizationId],
  );
  if (!rows[0]) throw new PersonalTaxError(404, "Nie znaleziono źródła dochodu.");
  await audit(pool, organizationId, userId, "personal_tax.source_confirmed", returnId);
  const calculation = await calculateAndStore(pool, organizationId, returnId);
  return { source: rows[0], calculation };
}

export async function addRelief(
  pool: Pool, organizationId: string, userId: string,
  returnId: string, input: Record<string, unknown>,
) {
  const ret = await loadReturn(pool, organizationId, returnId);
  if (ret.status !== "draft") throw new PersonalTaxError(409, "Rozliczenie nie jest szkicem.");
  const kind = input.kind as ReliefKind;
  if (!RELIEFS.includes(kind)) throw new PersonalTaxError(400, "Wybierz ulgę.");
  const { rows } = await pool.query(
    `insert into personal_reliefs
       (organization_id, return_id, kind, amount_minor, children_months,
        internet_years_used, self_employed, only_child_disabled, note)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
    [
      organizationId, returnId, kind, minor(input.amountMinor),
      Array.isArray(input.childrenMonths) ? JSON.stringify(input.childrenMonths) : null,
      minor(input.internetYearsUsed), Boolean(input.selfEmployed),
      Boolean(input.onlyChildDisabled),
      typeof input.note === "string" ? input.note.slice(0, 500) : null,
    ],
  );
  await audit(pool, organizationId, userId, "personal_tax.relief_added", returnId);
  const calculation = await calculateAndStore(pool, organizationId, returnId);
  return { relief: rows[0], calculation };
}

export async function approvePersonalReturn(
  pool: Pool, organizationId: string, userId: string, role: string,
  id: string, mfaCode: string,
) {
  if (role !== "owner") {
    throw new PersonalTaxError(403, "Rozliczenie PIT zatwierdza wyłącznie właściciel konta.");
  }
  const ret = await loadReturn(pool, organizationId, id);
  if (ret.status !== "draft") throw new PersonalTaxError(409, "Rozliczenie nie jest szkicem.");
  const calculation = await calculateAndStore(pool, organizationId, id);
  if (!calculation.ok) {
    throw new PersonalTaxError(422, calculation.warnings[0] ?? "Brak parametrów roku.");
  }
  // MFA required when enrolled; personal accounts without MFA approve
  // as owner with audit trail (documented in docs/PERSONAL_PIT.md).
  const { rows: mfaRows } = await pool.query(
    `select 1 from mfa_secrets where user_id = $1 and totp_secret_encrypted is not null`,
    [userId],
  );
  if (mfaRows[0]) {
    const factor = await verifySecondFactor(pool, userId, mfaCode ?? "");
    if (!factor) {
      throw new PersonalTaxError(401, "Zatwierdzenie wymaga poprawnego kodu MFA.");
    }
  }
  const { rows } = await pool.query(
    `update personal_tax_returns
        set status = 'approved', approved_by = $3, approved_at = now(),
            updated_at = now()
      where id = $1 and organization_id = $2 and status = 'draft'
      returning *`,
    [id, organizationId, userId],
  );
  if (!rows[0]) throw new PersonalTaxError(409, "Rozliczenie zmieniło status.");
  await audit(pool, organizationId, userId, "personal_tax.approved", id);
  return rows[0];
}

export async function markPersonalFiled(
  pool: Pool, organizationId: string, userId: string,
  id: string, upoDocumentId: string,
) {
  const ret = await loadReturn(pool, organizationId, id);
  if (ret.status !== "approved") {
    throw new PersonalTaxError(409, "Najpierw zatwierdź rozliczenie.");
  }
  if (!UUID.test(upoDocumentId)) {
    throw new PersonalTaxError(422, "Wgraj rzeczywiste UPO z Twój e-PIT / e-Deklaracje i wskaż dokument — SALDO nie tworzy potwierdzeń.");
  }
  const { rows: docs } = await pool.query(
    `select id from documents where id = $1 and organization_id = $2`,
    [upoDocumentId, organizationId],
  );
  if (!docs[0]) throw new PersonalTaxError(404, "Nie znaleziono dokumentu UPO.");
  const { rows } = await pool.query(
    `update personal_tax_returns
        set status = 'filed', upo_document_id = $3, filed_at = now(),
            updated_at = now()
      where id = $1 and organization_id = $2 and status = 'approved'
      returning *`,
    [id, organizationId, upoDocumentId],
  );
  await audit(pool, organizationId, userId, "personal_tax.filed", id);
  return rows[0];
}

export async function createCorrection(
  pool: Pool, organizationId: string, userId: string,
  id: string, justification: string,
) {
  const ret = await loadReturn(pool, organizationId, id);
  if (!justification || justification.trim().length < 10) {
    throw new PersonalTaxError(400, "Korekta wymaga uzasadnienia (min. 10 znaków).");
  }
  const { rows } = await pool.query(
    `insert into personal_tax_returns
       (organization_id, tax_year, form, filing_mode, version,
        correction_of, correction_justification, spouse, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
    [
      organizationId, ret.tax_year, ret.form, ret.filing_mode,
      Number(ret.version) + 1, id, justification.trim(),
      ret.spouse ? JSON.stringify(ret.spouse) : null, userId,
    ],
  );
  const correction = rows[0];
  await pool.query(
    `insert into personal_income_sources
       (organization_id, return_id, kind, payer_name, revenue_minor,
        costs_minor, social_minor, health_minor, advances_minor, months,
        commuting, ryczalt_rate_bps, acquisition_date, sale_date,
        housing_spend_minor, capital_loss_carry_minor, document_id,
        extraction, confirmed)
     select organization_id, $2, kind, payer_name, revenue_minor,
        costs_minor, social_minor, health_minor, advances_minor, months,
        commuting, ryczalt_rate_bps, acquisition_date, sale_date,
        housing_spend_minor, capital_loss_carry_minor, document_id,
        extraction, confirmed
       from personal_income_sources where return_id = $1`,
    [id, correction.id],
  );
  await pool.query(
    `insert into personal_reliefs
       (organization_id, return_id, kind, amount_minor, children_months,
        internet_years_used, self_employed, note)
     select organization_id, $2, kind, amount_minor, children_months,
        internet_years_used, self_employed, note
       from personal_reliefs where return_id = $1`,
    [id, correction.id],
  );
  await audit(pool, organizationId, userId, "personal_tax.correction_created", correction.id);
  const calculation = await calculateAndStore(pool, organizationId, correction.id);
  const previous = ret.calculation as PersonalPitResult | null;
  return {
    return: correction,
    calculation,
    differenceMinor: previous ? calculation.taxMinor - previous.taxMinor : null,
  };
}

/** Letter as a case (taxes) + MAILBOX draft with statutory deadline alert. */
export async function createTaxLetter(
  pool: Pool, organizationId: string, userId: string,
  input: {
    returnId?: string; kind: LetterKind; taxpayerName: string;
    taxOffice: string; justification: string;
  },
) {
  const kinds: LetterKind[] = [
    "overpayment_refund", "instalments", "deferral",
    "active_regret", "correction_explanation",
  ];
  if (!kinds.includes(input.kind)) throw new PersonalTaxError(400, "Wybierz rodzaj pisma.");
  let year = new Date().getUTCFullYear() - 1;
  let amountMinor = 0;
  let returnId: string | null = null;
  if (input.returnId) {
    const ret = await loadReturn(pool, organizationId, input.returnId);
    year = Number(ret.tax_year);
    returnId = input.returnId;
    const calc = (ret.calculation as PersonalPitResult | null)
      ?? (await calculateAndStore(pool, organizationId, input.returnId));
    amountMinor = input.kind === "overpayment_refund"
      ? calc.overpaymentMinor : calc.underpaymentMinor;
  }
  const letter = buildLetter({
    kind: input.kind,
    taxpayerName: input.taxpayerName?.trim() || "Podatnik",
    taxOffice: input.taxOffice?.trim() || "Urząd Skarbowy",
    year, amountMinor,
    justification: input.justification?.trim() || "Uzasadnienie do uzupełnienia przez podatnika.",
  });
  const created = await createCase(pool, organizationId, userId, {
    title: letter.subject,
    category: "taxes",
    institution: input.taxOffice?.trim() || "Urząd Skarbowy",
    institutionKind: "tax-office",
    summary: `Podstawa prawna: ${letter.legalBasis}. Pismo przygotowane w SALDO; wysyłka oficjalnym kanałem po zatwierdzeniu.`,
  });
  await addDeadline(pool, organizationId, userId, created.id, {
    title: `Termin złożenia PIT za ${year} r. (30 kwietnia)`,
    dueDate: `${year + 1}-04-30`,
    kind: "statutory",
    source: "art. 45 ust. 1 ustawy o PIT",
  });
  const draft = await createDraftMessage(pool, organizationId, userId, {
    caseId: created.id,
    channel: "manual",
    recipient: input.taxOffice?.trim() || "Urząd Skarbowy",
    subject: letter.subject,
    body: letter.body,
  });
  if (returnId) {
    await pool.query(
      `update personal_tax_returns set case_id = $3, updated_at = now()
        where id = $1 and organization_id = $2`,
      [returnId, organizationId, created.id],
    );
  }
  await audit(pool, organizationId, userId, "personal_tax.letter_created", created.id);
  return { case: created, draft, letter };
}

export async function exportPersonalReturn(
  pool: Pool, organizationId: string, id: string, format: "xml" | "html",
) {
  const ret = await loadReturn(pool, organizationId, id);
  const calculation = await calculateAndStore(pool, organizationId, id);
  const { rows: orgs } = await pool.query(
    `select legal_name from organizations where id = $1`, [organizationId],
  );
  const name = (orgs[0]?.legal_name as string) ?? "Podatnik";
  if (format === "xml") {
    return {
      body: buildPersonalPitXml({
        form: ret.form as string,
        year: Number(ret.tax_year),
        taxpayerName: name,
        taxOfficeCode: null,
        correction: Boolean(ret.correction_of),
        result: calculation,
      }),
      contentType: "application/xml; charset=utf-8",
      filename: `${ret.form}-${ret.tax_year}.xml`,
    };
  }
  const zl = (minor: number) => (minor / 100).toFixed(2).replace(".", ",");
  const body = `<!doctype html><html lang="pl"><head><meta charset="utf-8">
<title>${ret.form} za ${ret.tax_year}</title></head><body>
<h1>${ret.form} za ${ret.tax_year} r. — podgląd SALDO</h1>
<p>Podatnik: ${name}. Podstawa: ${zl(calculation.taxBaseMinor)} zł.
Podatek: ${zl(calculation.taxMinor)} zł. Zaliczki: ${zl(calculation.advancesMinor)} zł.
Nadpłata: ${zl(calculation.overpaymentMinor)} zł.
Dopłata: ${zl(calculation.underpaymentMinor)} zł.</p>
<p>Złożenie: Twój e-PIT albo e-Deklaracje (podatki.gov.pl) do 30 kwietnia.
SALDO nie wysyła deklaracji bez oficjalnego API; UPO wgraj po złożeniu.</p>
</body></html>`;
  return {
    body,
    contentType: "text/html; charset=utf-8",
    filename: `${ret.form}-${ret.tax_year}.html`,
  };
}

import { readFile } from "node:fs/promises";
import type { Pool, PoolClient } from "pg";
import {
  buildRegistryDiff,
  checkCreditLimit,
  compareRegistryProfiles,
  counterpartyDedupeKey,
  gusReportNames,
  gusResultIsEmpty,
  normalizeVatEu,
  parseCounterpartyCsv,
  parseGusError,
  parseGusFullReport,
  parseGusPkdReport,
  parseGusSearch,
  parseKrs,
  parseVies,
  parseWhiteListCheck,
  parseWhiteListSearch,
  paymentScore,
  pipelineSummary,
  registryCompleteness,
  splitVatEu,
  withGusPkd,
  type CounterpartyKind,
  type GusProfile,
  type PaymentObservation,
  type PaymentScore,
  type RegistryDiffEntry,
  type RegistryDiscrepancy,
  type RegistryNamedSource,
} from "@/domain/crm";
import { isValidNip, normalizeNip } from "@/domain/organizations";
import { parseCeidg, parseKrsRepresentation } from "@/domain/legal-intelligence";
import { appendAudit } from "@/server/audit";
import { fixturesAllowed, isProductionEnv } from "@/server/productionGuard";

/**
 * CRM / counterparties service.
 *
 * Registry verification (MF VAT white list, VIES, GUS BIR, KRS) stores
 * append-only evidence rows with the registry request/consultation id.
 * Honesty contract: no GUS key = explicit 'not_configured' evidence,
 * network failure = 'error' evidence, never an invented status.
 * SALDO_CRM_FIXTURE_FILE (non-production only) feeds documented-shape
 * fixture payloads for tests and is labelled fixture=true in evidence.
 * See docs/CRM_COUNTERPARTIES.md.
 */

export class CrmError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

type Queryable = Pool | PoolClient;

const WHITE_LIST_BASE =
  process.env.SALDO_WHITE_LIST_API_URL ??
  "https://wykazpodatnikowvat.mf.gov.pl/api";
const VIES_URL =
  process.env.SALDO_VIES_API_URL ??
  "https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number";
const GUS_PROD_URL =
  "https://wyszukiwarkaregon.stat.gov.pl/wsBIR/UslugaBIRzewnPubl.svc";
const GUS_TEST_URL =
  "https://wyszukiwarkaregontest.stat.gov.pl/wsBIR/UslugaBIRzewnPubl.svc";
/** Public test key published in the official BIR 1.1 instruction. */
const GUS_TEST_KEY = "abcde12345abcde12345";
export const GUS_KEY_INSTRUCTION =
  "Klucz produkcyjny GUS BIR jest bezpłatny: wyślij wniosek na " +
  "regon_bir@stat.gov.pl (pełna nazwa podmiotu, REGON, osoba do kontaktu, " +
  "adresy IP serwerów) i ustaw GUS_BIR_KEY. Do testów integracji ustaw " +
  "GUS_BIR_ENV=test — środowisko testowe GUS działa z publicznym kluczem " +
  "z instrukcji technicznej (dane z 2014 r., częściowo zanonimizowane).";

export interface GusConfig {
  readonly environment: "production" | "test";
  readonly url: string;
  readonly key: string | null;
  readonly configured: boolean;
}

export function gusConfig(env: NodeJS.ProcessEnv = process.env): GusConfig {
  // The GUS test environment answers with a public test key and a
  // 2014 snapshot — on production (SALDO_ENV=production) it is hard
  // blocked, even if GUS_BIR_ENV=test is left in the environment.
  const environment = env.GUS_BIR_ENV?.trim().toLowerCase() === "test" &&
      !isProductionEnv(env)
    ? "test"
    : "production";
  const url = env.SALDO_GUS_BIR_URL ??
    (environment === "test" ? GUS_TEST_URL : GUS_PROD_URL);
  const key = env.GUS_BIR_KEY?.trim() ||
    (environment === "test" ? GUS_TEST_KEY : null);
  return { environment, url, key, configured: Boolean(key) };
}
const KRS_BASE =
  process.env.SALDO_KRS_API_URL ?? "https://api-krs.ms.gov.pl/api/krs";

export interface CounterpartyInput {
  kind?: CounterpartyKind;
  name: string;
  nip?: string | null;
  vatEu?: string | null;
  regon?: string | null;
  krs?: string | null;
  legalForm?: string | null;
  country?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  postalCode?: string | null;
  city?: string | null;
  email?: string | null;
  phone?: string | null;
  website?: string | null;
  tags?: readonly string[];
  segment?: string | null;
  paymentTermsDays?: number | null;
  creditLimitMinor?: number | null;
  creditLimitMode?: "warn" | "block";
  notes?: string | null;
}

function validateInput(input: CounterpartyInput): {
  nip: string | null;
  vatEu: string | null;
} {
  if (!input.name?.trim()) throw new CrmError("Podaj nazwę kontrahenta.");
  let nip: string | null = null;
  if (input.nip) {
    if (!isValidNip(input.nip)) {
      throw new CrmError("NIP kontrahenta jest nieprawidłowy (błędna suma kontrolna).");
    }
    nip = normalizeNip(input.nip);
  }
  let vatEu: string | null = null;
  if (input.vatEu) {
    vatEu = normalizeVatEu(input.vatEu);
    if (!vatEu) throw new CrmError("Nieprawidłowy numer VAT UE kontrahenta.");
    if (vatEu.startsWith("PL") && !nip) {
      const plNip = vatEu.slice(2);
      if (isValidNip(plNip)) nip = plNip;
    }
  }
  if (
    input.creditLimitMinor !== undefined &&
    input.creditLimitMinor !== null &&
    (!Number.isInteger(input.creditLimitMinor) || input.creditLimitMinor < 0)
  ) {
    throw new CrmError("Limit kredytowy musi być nieujemną kwotą w groszach.");
  }
  return { nip, vatEu };
}

const COLUMNS = `id, organization_id, kind, name, nip, vat_eu, regon, krs,
  legal_form, country, address_line1, address_line2, postal_code, city,
  email, phone, website, tags, segment, payment_terms_days,
  credit_limit_minor, credit_limit_mode, vat_status,
  vat_status_checked_at, source, merged_into_id, notes,
  pkd_code, pkd_name, registration_date, activity_status,
  activity_end_date, registry_source, registry_fetched_at,
  created_at, updated_at`;

function dateOnly(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

export function counterpartyView(row: Record<string, unknown>) {
  return {
    id: row.id as string,
    kind: row.kind as string,
    name: row.name as string,
    nip: (row.nip as string | null) ?? null,
    vatEu: (row.vat_eu as string | null) ?? null,
    regon: (row.regon as string | null) ?? null,
    krs: (row.krs as string | null) ?? null,
    legalForm: (row.legal_form as string | null) ?? null,
    country: row.country as string,
    addressLine1: (row.address_line1 as string | null) ?? null,
    addressLine2: (row.address_line2 as string | null) ?? null,
    postalCode: (row.postal_code as string | null) ?? null,
    city: (row.city as string | null) ?? null,
    email: (row.email as string | null) ?? null,
    phone: (row.phone as string | null) ?? null,
    website: (row.website as string | null) ?? null,
    tags: (row.tags as string[]) ?? [],
    segment: (row.segment as string | null) ?? null,
    paymentTermsDays:
      row.payment_terms_days === null ? null : Number(row.payment_terms_days),
    creditLimitMinor:
      row.credit_limit_minor === null ? null : Number(row.credit_limit_minor),
    creditLimitMode: row.credit_limit_mode as string,
    vatStatus: (row.vat_status as string | null) ?? null,
    vatStatusCheckedAt: row.vat_status_checked_at
      ? new Date(row.vat_status_checked_at as string).toISOString()
      : null,
    source: row.source as string,
    mergedIntoId: (row.merged_into_id as string | null) ?? null,
    notes: (row.notes as string | null) ?? null,
    pkdCode: (row.pkd_code as string | null) ?? null,
    pkdName: (row.pkd_name as string | null) ?? null,
    registrationDate: dateOnly(row.registration_date),
    activityStatus: (row.activity_status as string | null) ?? null,
    activityEndDate: dateOnly(row.activity_end_date),
    registrySource: (row.registry_source as string | null) ?? null,
    registryFetchedAt: row.registry_fetched_at
      ? new Date(row.registry_fetched_at as string).toISOString()
      : null,
    createdAt: new Date(row.created_at as string).toISOString(),
    updatedAt: new Date(row.updated_at as string).toISOString(),
  };
}

async function getRow(
  db: Queryable,
  organizationId: string,
  id: string,
): Promise<Record<string, unknown> | null> {
  const { rows } = await db.query(
    `select ${COLUMNS} from counterparties
      where organization_id = $1 and id = $2`,
    [organizationId, id],
  );
  return (rows[0] as Record<string, unknown>) ?? null;
}

export async function createCounterparty(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: CounterpartyInput,
  source = "manual",
) {
  const { nip, vatEu } = validateInput(input);
  const existing = await findByTaxId(pool, organizationId, nip, vatEu);
  if (existing) {
    throw new CrmError(
      `Kontrahent z tym numerem podatkowym już istnieje: ${existing.name}. Edytuj istniejącą kartę albo scal duplikaty.`,
      409,
    );
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into counterparties
         (organization_id, kind, name, nip, vat_eu, regon, krs, legal_form,
          country, address_line1, address_line2, postal_code, city, email,
          phone, website, tags, segment, payment_terms_days,
          credit_limit_minor, credit_limit_mode, source, notes, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
               $18,$19,$20,$21,$22,$23,$24)
       returning ${COLUMNS}`,
      [
        organizationId, input.kind ?? "customer", input.name.trim(), nip, vatEu,
        input.regon ?? null, input.krs ?? null, input.legalForm ?? null,
        (input.country ?? "PL").toUpperCase().slice(0, 2),
        input.addressLine1 ?? null, input.addressLine2 ?? null,
        input.postalCode ?? null, input.city ?? null, input.email ?? null,
        input.phone ?? null, input.website ?? null, [...(input.tags ?? [])],
        input.segment ?? null, input.paymentTermsDays ?? null,
        input.creditLimitMinor ?? null, input.creditLimitMode ?? "warn",
        source, input.notes ?? null, actorUserId,
      ],
    );
    const row = rows[0] as Record<string, unknown>;
    await appendAudit(client, {
      organizationId, actor: actorUserId, action: "crm.counterparty.created",
      subject: row.id as string, occurredAt: new Date().toISOString(),
      details: { name: input.name.trim(), nip: nip ?? "", source },
    });
    await client.query("commit");
    return counterpartyView(row);
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function updateCounterparty(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  id: string,
  input: CounterpartyInput,
) {
  const current = await getRow(pool, organizationId, id);
  if (!current || current.merged_into_id) {
    throw new CrmError("Nie znaleziono kontrahenta.", 404);
  }
  const { nip, vatEu } = validateInput(input);
  const clash = await findByTaxId(pool, organizationId, nip, vatEu);
  if (clash && clash.id !== id) {
    throw new CrmError(
      `Inny kontrahent ma już ten numer podatkowy: ${clash.name}. Użyj scalania duplikatów.`,
      409,
    );
  }
  const { rows } = await pool.query(
    `update counterparties set
       kind = $3, name = $4, nip = $5, vat_eu = $6, regon = $7, krs = $8,
       legal_form = $9, country = $10, address_line1 = $11,
       address_line2 = $12, postal_code = $13, city = $14, email = $15,
       phone = $16, website = $17, tags = $18, segment = $19,
       payment_terms_days = $20, credit_limit_minor = $21,
       credit_limit_mode = $22, notes = $23, updated_at = now()
     where organization_id = $1 and id = $2
     returning ${COLUMNS}`,
    [
      organizationId, id, input.kind ?? current.kind, input.name.trim(), nip,
      vatEu, input.regon ?? null, input.krs ?? null, input.legalForm ?? null,
      (input.country ?? (current.country as string)).toUpperCase().slice(0, 2),
      input.addressLine1 ?? null, input.addressLine2 ?? null,
      input.postalCode ?? null, input.city ?? null, input.email ?? null,
      input.phone ?? null, input.website ?? null, [...(input.tags ?? [])],
      input.segment ?? null, input.paymentTermsDays ?? null,
      input.creditLimitMinor ?? null,
      input.creditLimitMode ?? (current.credit_limit_mode as string),
      input.notes ?? null,
    ],
  );
  void actorUserId;
  return counterpartyView(rows[0] as Record<string, unknown>);
}

export async function findByTaxId(
  db: Queryable,
  organizationId: string,
  nip: string | null,
  vatEu: string | null,
): Promise<{ id: string; name: string } | null> {
  if (!nip && !vatEu) return null;
  const { rows } = await db.query(
    `select id, name from counterparties
      where organization_id = $1 and merged_into_id is null
        and (($2::text is not null and nip = $2)
          or ($3::text is not null and vat_eu = $3))
      limit 1`,
    [organizationId, nip, vatEu],
  );
  return (rows[0] as { id: string; name: string }) ?? null;
}

/**
 * Auto-create/link a counterparty from a business document. Only a
 * checksum-valid NIP or a well-formed EU VAT id identifies a record;
 * consumers without a tax id are never auto-created (name collisions
 * would silently merge different people).
 */
export async function ensureCounterparty(
  db: Queryable,
  organizationId: string,
  input: {
    name: string;
    nip?: string | null;
    vatEu?: string | null;
    kind?: CounterpartyKind;
    source: string;
    addressLine1?: string | null;
    city?: string | null;
    email?: string | null;
    country?: string | null;
  },
): Promise<string | null> {
  const nip =
    input.nip && isValidNip(input.nip) ? normalizeNip(input.nip) : null;
  const vatEu = input.vatEu ? normalizeVatEu(input.vatEu) : null;
  if (!counterpartyDedupeKey({ nip, vatEu })) return null;
  const existing = await findByTaxId(db, organizationId, nip, vatEu);
  if (existing) return existing.id;
  const { rows } = await db.query(
    `insert into counterparties
       (organization_id, kind, name, nip, vat_eu, country, address_line1,
        city, email, source)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     on conflict do nothing
     returning id`,
    [
      organizationId, input.kind ?? "customer", input.name.trim() || "Kontrahent",
      nip, vatEu, (input.country ?? "PL").toUpperCase().slice(0, 2),
      input.addressLine1 ?? null, input.city ?? null, input.email ?? null,
      input.source,
    ],
  );
  if (rows[0]) return rows[0].id as string;
  const raced = await findByTaxId(db, organizationId, nip, vatEu);
  return raced?.id ?? null;
}

/** Backfill counterparties from existing invoices/orders (idempotent). */
export async function syncCounterpartiesFromDocuments(
  pool: Pool,
  organizationId: string,
): Promise<{ sales: number; purchase: number; shop: number }> {
  let sales = 0;
  let purchase = 0;
  let shop = 0;
  const salesRows = await pool.query(
    `select id, buyer_name, buyer_nip, buyer_address_line1
       from sales_invoices
      where organization_id = $1 and counterparty_id is null
        and buyer_nip is not null`,
    [organizationId],
  );
  for (const row of salesRows.rows) {
    const id = await ensureCounterparty(pool, organizationId, {
      name: row.buyer_name as string, nip: row.buyer_nip as string,
      kind: "customer", source: "sales-invoice",
      addressLine1: (row.buyer_address_line1 as string | null) ?? null,
    });
    if (id) {
      await pool.query(
        "update sales_invoices set counterparty_id = $2 where id = $1",
        [row.id, id],
      );
      sales += 1;
    }
  }
  const purchaseRows = await pool.query(
    `select document_id, seller_name, seller_nip from purchase_invoice_data
      where organization_id = $1 and counterparty_id is null
        and seller_nip is not null and seller_name is not null`,
    [organizationId],
  );
  for (const row of purchaseRows.rows) {
    const id = await ensureCounterparty(pool, organizationId, {
      name: row.seller_name as string, nip: row.seller_nip as string,
      kind: "supplier", source: "purchase-invoice",
    });
    if (id) {
      await pool.query(
        "update purchase_invoice_data set counterparty_id = $2 where document_id = $1",
        [row.document_id, id],
      );
      purchase += 1;
    }
  }
  const shopRows = await pool.query(
    `select id, buyer_name, buyer_tax_id, buyer_email, buyer_country
       from shop_orders
      where organization_id = $1 and counterparty_id is null
        and buyer_tax_id is not null and buyer_name is not null`,
    [organizationId],
  );
  for (const row of shopRows.rows) {
    const taxId = String(row.buyer_tax_id);
    const id = await ensureCounterparty(pool, organizationId, {
      name: row.buyer_name as string,
      nip: isValidNip(taxId) ? taxId : null,
      vatEu: isValidNip(taxId) ? null : taxId,
      kind: "customer", source: "shop-order",
      email: (row.buyer_email as string | null) ?? null,
      country: (row.buyer_country as string | null) ?? null,
    });
    if (id) {
      await pool.query(
        "update shop_orders set counterparty_id = $2 where id = $1",
        [row.id, id],
      );
      shop += 1;
    }
  }
  return { sales, purchase, shop };
}

export async function mergeCounterparties(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  sourceId: string,
  targetId: string,
) {
  if (sourceId === targetId) {
    throw new CrmError("Nie można scalić kontrahenta z samym sobą.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const source = await getRow(client, organizationId, sourceId);
    const target = await getRow(client, organizationId, targetId);
    if (!source || !target || source.merged_into_id || target.merged_into_id) {
      throw new CrmError("Nie znaleziono kontrahenta do scalenia.", 404);
    }
    for (const table of [
      "sales_invoices", "purchase_invoice_data", "shop_orders",
      "sales_orders", "crm_activities", "crm_opportunities",
      "counterparty_contacts", "counterparty_verifications",
    ]) {
      await client.query(
        `update ${table} set counterparty_id = $3
          where organization_id = $1 and counterparty_id = $2`,
        [organizationId, sourceId, targetId],
      );
    }
    await client.query(
      `insert into counterparty_bank_accounts
         (organization_id, counterparty_id, iban, bank_name, currency)
       select organization_id, $3, iban, bank_name, currency
         from counterparty_bank_accounts
        where organization_id = $1 and counterparty_id = $2
       on conflict (counterparty_id, iban) do nothing`,
      [organizationId, sourceId, targetId],
    );
    await client.query(
      `delete from counterparty_bank_accounts
        where organization_id = $1 and counterparty_id = $2`,
      [organizationId, sourceId],
    );
    // Fill gaps on the survivor; never overwrite curated data.
    // Tagi łączymy po stronie aplikacji (unia bez duplikatów) — forma
    // przenośna między PostgreSQL (text[]) a D1 (JSON), docs/D1_PORT.md.
    const mergedTags = [
      ...new Set([
        ...((target.tags as string[] | null) ?? []),
        ...((source.tags as string[] | null) ?? []),
      ]),
    ];
    // Podzapytania skalarne zamiast UPDATE ... FROM i bez aliasu celu —
    // SQLite (D1) nie obsługuje ani UPDATE FROM, ani aliasu tabeli w
    // UPDATE; forma przenośna PG+D1 (port D1).
    await client.query(
      `update counterparties set
         nip = coalesce(nip, (select s.nip from counterparties s where s.id = $1)),
         vat_eu = coalesce(vat_eu, (select s.vat_eu from counterparties s where s.id = $1)),
         regon = coalesce(regon, (select s.regon from counterparties s where s.id = $1)),
         krs = coalesce(krs, (select s.krs from counterparties s where s.id = $1)),
         email = coalesce(email, (select s.email from counterparties s where s.id = $1)),
         phone = coalesce(phone, (select s.phone from counterparties s where s.id = $1)),
         address_line1 = coalesce(address_line1, (select s.address_line1 from counterparties s where s.id = $1)),
         city = coalesce(city, (select s.city from counterparties s where s.id = $1)),
         tags = $3,
         updated_at = now()
      where id = $2`,
      [sourceId, targetId, mergedTags],
    );
    await client.query(
      `update counterparties set merged_into_id = $3, updated_at = now()
        where organization_id = $1 and id = $2`,
      [organizationId, sourceId, targetId],
    );
    await appendAudit(client, {
      organizationId, actor: actorUserId, action: "crm.counterparty.merged",
      subject: targetId, occurredAt: new Date().toISOString(),
      details: { sourceId, sourceName: source.name as string },
    });
    await client.query("commit");
    const merged = await getRow(pool, organizationId, targetId);
    return counterpartyView(merged as Record<string, unknown>);
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function importCounterpartiesCsv(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  csvText: string,
) {
  const parsed = parseCounterpartyCsv(csvText);
  let created = 0;
  let skippedDuplicates = 0;
  const errors = [...parsed.errors];
  for (const row of parsed.rows) {
    const existing = await findByTaxId(pool, organizationId, row.nip, row.vatEu);
    if (existing) {
      skippedDuplicates += 1;
      continue;
    }
    try {
      await createCounterparty(pool, organizationId, actorUserId, {
        kind: row.kind, name: row.name, nip: row.nip, vatEu: row.vatEu,
        email: row.email, phone: row.phone, city: row.city,
        addressLine1: row.addressLine1, postalCode: row.postalCode,
        segment: row.segment, tags: row.tags,
        paymentTermsDays: row.paymentTermsDays,
        creditLimitMinor: row.creditLimitMinor,
      }, "csv-import");
      created += 1;
    } catch (error) {
      errors.push({
        line: row.line,
        message: error instanceof Error ? error.message : "Błąd importu wiersza.",
      });
    }
  }
  return { created, skippedDuplicates, errors };
}

/* ------------------------- scoring / exposure ----------------------- */

async function observationsFor(
  pool: Pool,
  organizationId: string,
  counterparty: Record<string, unknown>,
): Promise<PaymentObservation[]> {
  const { rows } = await pool.query(
    `select i.issue_date::text as issue_date,
            coalesce(i.payment_due_date, i.issue_date + 14)::text as due_date,
            coalesce(i.base_gross_minor, i.gross_minor) as gross_minor,
            coalesce(sum(t.amount_minor) filter (
              where m.status = 'confirmed' and t.amount_minor > 0
                and t.currency = 'PLN'), 0) as paid_minor,
            max(t.booking_date)::text as paid_date
       from sales_invoices i
       left join transaction_matches m on m.sales_invoice_id = i.id
       left join bank_transactions t on t.id = m.transaction_id
      where i.organization_id = $1
        and i.document_type in ('invoice', 'settlement')
        and i.status not in ('draft', 'rejected', 'error')
        and (i.counterparty_id = $2
             or ($3::text is not null and i.buyer_nip = $3))
      group by i.id
      order by i.issue_date`,
    [organizationId, counterparty.id, (counterparty.nip as string | null) ?? null],
  );
  return rows.map((row) => ({
    grossMinor: Number(row.gross_minor),
    issueDate: row.issue_date as string,
    dueDate: row.due_date as string,
    paidMinor: Number(row.paid_minor),
    paidDate: Number(row.paid_minor) >= Number(row.gross_minor)
      ? (row.paid_date as string | null)
      : null,
  }));
}

async function totalRevenueMinor(pool: Pool, organizationId: string): Promise<number> {
  const { rows } = await pool.query(
    `select coalesce(sum(coalesce(base_gross_minor, gross_minor)), 0) as total
       from sales_invoices
      where organization_id = $1 and document_type in ('invoice', 'settlement')
        and status not in ('draft', 'rejected', 'error')
        and issue_date > current_date - interval '365 days'`,
    [organizationId],
  );
  return Number(rows[0].total);
}

export async function counterpartyScore(
  pool: Pool,
  organizationId: string,
  row: Record<string, unknown>,
  asOf: string,
): Promise<PaymentScore> {
  const [observations, total] = await Promise.all([
    observationsFor(pool, organizationId, row),
    totalRevenueMinor(pool, organizationId),
  ]);
  return paymentScore(observations, {
    asOf,
    termsDays:
      row.payment_terms_days === null ? null : Number(row.payment_terms_days),
    totalRevenueMinor: total,
  });
}

export async function listCounterparties(
  pool: Pool,
  organizationId: string,
  filters: { q?: string; kind?: string; segment?: string; tag?: string } = {},
) {
  const { rows } = await pool.query(
    `select ${COLUMNS} from counterparties
      where organization_id = $1 and merged_into_id is null
        and ($2::text is null or kind = $2 or kind = 'both')
        and ($3::text is null or segment = $3)
        and ($4::text is null or $4 = any(tags))
        and ($5::text is null or name ilike '%' || $5 || '%'
             or coalesce(nip, '') like '%' || $5 || '%'
             or coalesce(vat_eu, '') ilike '%' || $5 || '%')
      order by name
      limit 500`,
    [
      organizationId, filters.kind ?? null, filters.segment ?? null,
      filters.tag ?? null, filters.q ?? null,
    ],
  );
  const asOf = new Date().toISOString().slice(0, 10);
  const out = [];
  for (const row of rows as Record<string, unknown>[]) {
    const score = await counterpartyScore(pool, organizationId, row, asOf);
    out.push({ ...counterpartyView(row), score });
  }
  return out;
}

const maskIban = (iban: string): string =>
  iban.length <= 8 ? iban : `${iban.slice(0, 4)}…${iban.slice(-4)}`;

export async function getCounterparty360(
  pool: Pool,
  organizationId: string,
  id: string,
) {
  const row = await getRow(pool, organizationId, id);
  if (!row) return null;
  const asOf = new Date().toISOString().slice(0, 10);
  const [contacts, accounts, verifications, activities, opportunities,
    sales, purchase, shop, registryFetches, score] = await Promise.all([
    pool.query(
      `select id, name, role, email, phone, is_primary
         from counterparty_contacts
        where organization_id = $1 and counterparty_id = $2
        order by is_primary desc, name`,
      [organizationId, id],
    ),
    pool.query(
      `select id, iban, bank_name, currency, whitelist_assigned,
              whitelist_checked_at, whitelist_request_id
         from counterparty_bank_accounts
        where organization_id = $1 and counterparty_id = $2 order by created_at`,
      [organizationId, id],
    ),
    pool.query(
      `select id, source, status, query_date::text as query_date, request_id,
              detail, created_at
         from counterparty_verifications
        where organization_id = $1 and counterparty_id = $2
        order by created_at desc limit 50`,
      [organizationId, id],
    ),
    pool.query(
      `select id, kind, title, body, due_at, status, completed_at, created_at
         from crm_activities
        where organization_id = $1 and counterparty_id = $2
        order by created_at desc limit 100`,
      [organizationId, id],
    ),
    pool.query(
      `select id, title, stage, value_minor, currency, probability_pct,
              expected_close_date::text as expected_close_date,
              sales_order_id, sales_invoice_id, lost_reason, created_at
         from crm_opportunities
        where organization_id = $1 and counterparty_id = $2
        order by created_at desc`,
      [organizationId, id],
    ),
    pool.query(
      `select id, number, issue_date::text as issue_date,
              payment_due_date::text as payment_due_date, status, currency,
              coalesce(base_gross_minor, gross_minor) as gross_minor,
              document_type
         from sales_invoices
        where organization_id = $1
          and (counterparty_id = $2 or ($3::text is not null and buyer_nip = $3))
        order by issue_date desc limit 100`,
      [organizationId, id, (row.nip as string | null) ?? null],
    ),
    pool.query(
      `select document_id, invoice_number, issue_date::text as issue_date,
              gross_minor, currency
         from purchase_invoice_data
        where organization_id = $1
          and (counterparty_id = $2 or ($3::text is not null and seller_nip = $3))
        order by issue_date desc nulls last limit 100`,
      [organizationId, id, (row.nip as string | null) ?? null],
    ),
    pool.query(
      `select id, platform, external_number, status, currency,
              total_gross_minor, ordered_at
         from shop_orders
        where organization_id = $1 and counterparty_id = $2
        order by ordered_at desc nulls last limit 50`,
      [organizationId, id],
    ),
    pool.query(
      `select id, nip, environment, status, report_type, profile, error,
              applied_at, created_at
         from counterparty_registry_fetches
        where organization_id = $1 and counterparty_id = $2
        order by created_at desc limit 10`,
      [organizationId, id],
    ),
    counterpartyScore(pool, organizationId, row, asOf),
  ]);
  const credit = checkCreditLimit({
    limitMinor:
      row.credit_limit_minor === null ? null : Number(row.credit_limit_minor),
    mode: row.credit_limit_mode as "warn" | "block",
    openMinor: score.openMinor,
    newMinor: 0,
  });
  return {
    counterparty: counterpartyView(row),
    contacts: contacts.rows.map((c) => ({
      id: c.id, name: c.name, role: c.role, email: c.email,
      phone: c.phone, isPrimary: c.is_primary,
    })),
    bankAccounts: accounts.rows.map((a) => ({
      id: a.id, ibanMasked: maskIban(a.iban as string),
      bankName: a.bank_name, currency: a.currency,
      whitelistAssigned: a.whitelist_assigned,
      whitelistCheckedAt: a.whitelist_checked_at
        ? new Date(a.whitelist_checked_at as string).toISOString() : null,
      whitelistRequestId: a.whitelist_request_id,
    })),
    verifications: verifications.rows.map((v) => ({
      id: v.id, source: v.source, status: v.status,
      queryDate: v.query_date, requestId: v.request_id, detail: v.detail,
      createdAt: new Date(v.created_at as string).toISOString(),
    })),
    activities: activities.rows.map(activityView),
    opportunities: opportunities.rows.map(opportunityView),
    salesInvoices: sales.rows.map((s) => ({
      id: s.id, number: s.number, issueDate: s.issue_date,
      paymentDueDate: s.payment_due_date, status: s.status,
      currency: s.currency, grossMinor: Number(s.gross_minor),
      documentType: s.document_type,
    })),
    purchaseInvoices: purchase.rows.map((p) => ({
      documentId: p.document_id, invoiceNumber: p.invoice_number,
      issueDate: p.issue_date,
      grossMinor: p.gross_minor === null ? null : Number(p.gross_minor),
      currency: p.currency,
    })),
    shopOrders: shop.rows.map((o) => ({
      id: o.id, platform: o.platform, externalNumber: o.external_number,
      status: o.status, currency: o.currency,
      totalGrossMinor: Number(o.total_gross_minor),
      orderedAt: o.ordered_at ? new Date(o.ordered_at as string).toISOString() : null,
    })),
    score,
    credit,
    gusConfigured: gusConfig().configured,
    gusEnvironment: gusConfig().environment,
    registryFetches: registryFetches.rows.map((f) => ({
      id: f.id, nip: f.nip, environment: f.environment,
      status: f.status, reportType: f.report_type,
      profile: f.profile ?? null, error: f.error,
      appliedAt: f.applied_at
        ? new Date(f.applied_at as string).toISOString() : null,
      createdAt: new Date(f.created_at as string).toISOString(),
    })),
    combinedVerification: (() => {
      const combined = verifications.rows.find((v) => v.source === "combined");
      return combined
        ? {
            id: combined.id, status: combined.status,
            queryDate: combined.query_date,
            detail: combined.detail,
            createdAt: new Date(combined.created_at as string).toISOString(),
          }
        : null;
    })(),
  };
}

function activityView(row: Record<string, unknown>) {
  return {
    id: row.id as string,
    counterpartyId: (row.counterparty_id as string | null) ?? null,
    kind: row.kind as string,
    title: row.title as string,
    body: (row.body as string | null) ?? null,
    dueAt: row.due_at ? new Date(row.due_at as string).toISOString() : null,
    status: row.status as string,
    completedAt: row.completed_at
      ? new Date(row.completed_at as string).toISOString() : null,
    createdAt: new Date(row.created_at as string).toISOString(),
  };
}

function opportunityView(row: Record<string, unknown>) {
  return {
    id: row.id as string,
    counterpartyId: (row.counterparty_id as string | null) ?? null,
    title: row.title as string,
    stage: row.stage as string,
    valueMinor: Number(row.value_minor),
    currency: row.currency as string,
    probabilityPct: Number(row.probability_pct),
    expectedCloseDate: (row.expected_close_date as string | null) ?? null,
    salesOrderId: (row.sales_order_id as string | null) ?? null,
    salesInvoiceId: (row.sales_invoice_id as string | null) ?? null,
    lostReason: (row.lost_reason as string | null) ?? null,
    createdAt: new Date(row.created_at as string).toISOString(),
  };
}

/* --------------------------- contacts/accounts ---------------------- */

export async function addContact(
  pool: Pool, organizationId: string, counterpartyId: string,
  input: { name: string; role?: string | null; email?: string | null;
           phone?: string | null; isPrimary?: boolean },
) {
  if (!input.name?.trim()) throw new CrmError("Podaj imię i nazwisko kontaktu.");
  const parent = await getRow(pool, organizationId, counterpartyId);
  if (!parent) throw new CrmError("Nie znaleziono kontrahenta.", 404);
  const { rows } = await pool.query(
    `insert into counterparty_contacts
       (organization_id, counterparty_id, name, role, email, phone, is_primary)
     values ($1,$2,$3,$4,$5,$6,$7)
     returning id, name, role, email, phone, is_primary`,
    [organizationId, counterpartyId, input.name.trim(), input.role ?? null,
     input.email ?? null, input.phone ?? null, input.isPrimary ?? false],
  );
  const c = rows[0];
  return { id: c.id, name: c.name, role: c.role, email: c.email,
           phone: c.phone, isPrimary: c.is_primary };
}

export async function addBankAccount(
  pool: Pool, organizationId: string, counterpartyId: string,
  input: { iban: string; bankName?: string | null; currency?: string | null },
) {
  const iban = (input.iban ?? "").replace(/[\s]/g, "").toUpperCase();
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(iban) && !/^[0-9]{26}$/.test(iban)) {
    throw new CrmError("Nieprawidłowy numer rachunku (IBAN albo 26 cyfr NRB).");
  }
  const parent = await getRow(pool, organizationId, counterpartyId);
  if (!parent) throw new CrmError("Nie znaleziono kontrahenta.", 404);
  const { rows } = await pool.query(
    `insert into counterparty_bank_accounts
       (organization_id, counterparty_id, iban, bank_name, currency)
     values ($1,$2,$3,$4,$5)
     on conflict (counterparty_id, iban) do update
       set bank_name = coalesce(excluded.bank_name,
                                counterparty_bank_accounts.bank_name)
     returning id, iban, bank_name, currency`,
    [organizationId, counterpartyId, iban, input.bankName ?? null,
     (input.currency ?? "PLN").toUpperCase().slice(0, 3)],
  );
  const a = rows[0];
  return { id: a.id, ibanMasked: maskIban(a.iban as string),
           bankName: a.bank_name, currency: a.currency };
}

/* ----------------------------- verification ------------------------- */

export type VerificationSource =
  | "mf-white-list" | "vies" | "gus-bir" | "krs" | "nip-checksum" | "ceidg";

export interface CrmFixtureFile {

  whiteList?: unknown;
  whiteListCheck?: unknown;
  vies?: unknown;
  gus?: string;
  gusSearch?: string;
  gusReport?: string;
  gusPkd?: string;
  krs?: unknown;
  ceidg?: unknown;
}

export async function fixturePayload(
  env: NodeJS.ProcessEnv = process.env,
): Promise<CrmFixtureFile | null> {
  // Gate: productionGuard.fixturesAllowed — explicit
  // SALDO_ALLOW_FIXTURES=1 opt-in and never on production
  // (SALDO_ENV=production; NODE_ENV is forced by `next start`).
  const path = env.SALDO_CRM_FIXTURE_FILE?.trim();
  if (!path || !fixturesAllowed(env)) return null;
  try {
    return JSON.parse(await readFile(path, "utf8")) as CrmFixtureFile;
  } catch {
    return null;
  }
}

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(15_000),
    headers: { accept: "application/json", ...(init?.headers ?? {}) },
  });
  if (!response.ok) {
    throw new Error(`Rejestr zwrócił HTTP ${response.status}.`);
  }
  return response.json();
}

function gusSoapEnvelope(url: string, action: string, body: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"
  xmlns:wsa="http://www.w3.org/2005/08/addressing"
  xmlns:ns="http://CIS/BIR/PUBL/2014/07"
  xmlns:dat="http://CIS/BIR/PUBL/2014/07/DataContract">
  <soap:Header>
    <wsa:To>${url}</wsa:To>
    <wsa:Action>http://CIS/BIR/PUBL/2014/07/IUslugaBIRzewnPubl/${action}</wsa:Action>
  </soap:Header>
  <soap:Body>${body}</soap:Body>
</soap:Envelope>`;
}

/*
 * GUS BIR client: one session per service URL, reused until it is
 * close to the documented 60-minute lifetime (login calls count
 * towards the GUS limits, so logging in per query would halve the
 * budget). All calls are serialised through a queue spaced at least
 * 400 ms apart — far below the published limits (max 3/s, 120/min in
 * office hours) and polite for a shared public registry. An empty
 * result element means the session is gone (verified against the test
 * environment): the client re-logs in ONCE and retries, never loops.
 */
const gusSessions = new Map<string, { sid: string; expiresAt: number }>();
let gusQueue: Promise<unknown> = Promise.resolve();
let gusLastCallAt = 0;

function gusEnqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = gusQueue.then(async () => {
    const wait = Math.max(0, 400 - (Date.now() - gusLastCallAt));
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      return await fn();
    } finally {
      gusLastCallAt = Date.now();
    }
  });
  gusQueue = run.catch(() => undefined);
  return run;
}

async function gusPost(
  config: GusConfig, action: string, body: string, sid?: string,
): Promise<string> {
  const response = await fetch(config.url, {
    method: "POST",
    signal: AbortSignal.timeout(20_000),
    headers: {
      "content-type": "application/soap+xml;charset=UTF-8",
      ...(sid ? { sid } : {}),
    },
    body: gusSoapEnvelope(config.url, action, body),
  });
  if (!response.ok) {
    throw new Error(`GUS BIR zwrócił HTTP ${response.status}.`);
  }
  return response.text();
}

async function gusSession(config: GusConfig, force = false): Promise<string> {
  const cached = gusSessions.get(config.url);
  if (!force && cached && cached.expiresAt > Date.now()) return cached.sid;
  const loginXml = await gusPost(
    config,
    "Zaloguj",
    `<ns:Zaloguj><ns:pKluczUzytkownika>${config.key}</ns:pKluczUzytkownika></ns:Zaloguj>`,
  );
  const sid = /<ZalogujResult>([^<]+)<\/ZalogujResult>/.exec(loginXml)?.[1]?.trim();
  if (!sid) {
    throw new Error(
      "GUS BIR odrzucił klucz użytkownika (pusty identyfikator sesji).",
    );
  }
  gusSessions.set(config.url, {
    sid,
    expiresAt: Date.now() + 55 * 60_000,
  });
  return sid;
}

async function gusCall(
  config: GusConfig, action: string, body: string, resultTag: string,
): Promise<string> {
  return gusEnqueue(async () => {
    let sid = await gusSession(config);
    let xml = await gusPost(config, action, body, sid);
    if (gusResultIsEmpty(xml, resultTag)) {
      // Session expired or was dropped server-side: re-login once.
      sid = await gusSession(config, true);
      xml = await gusPost(config, action, body, sid);
      if (gusResultIsEmpty(xml, resultTag)) {
        throw new Error(
          "GUS BIR nie utrzymał sesji (pusty wynik po ponownym logowaniu).",
        );
      }
    }
    return xml;
  });
}

async function gusSearchByNip(
  config: GusConfig, nip: string,
): Promise<string> {
  return gusCall(
    config,
    "DaneSzukajPodmioty",
    `<ns:DaneSzukajPodmioty><ns:pParametryWyszukiwania>` +
      `<dat:Nip>${nip}</dat:Nip></ns:pParametryWyszukiwania></ns:DaneSzukajPodmioty>`,
    "DaneSzukajPodmiotyResult",
  );
}

async function gusFullReportByRegon(
  config: GusConfig, regon: string, reportName: string,
): Promise<string> {
  return gusCall(
    config,
    "DanePobierzPelnyRaport",
    `<ns:DanePobierzPelnyRaport><ns:pRegon>${regon}</ns:pRegon>` +
      `<ns:pNazwaRaportu>${reportName}</ns:pNazwaRaportu></ns:DanePobierzPelnyRaport>`,
    "DanePobierzPelnyRaportResult",
  );
}

/**
 * Assemble the full REGON profile for a NIP: search, then the full
 * report and the PKD report chosen by Typ/SilosID. Fixture payloads
 * (tests only) bypass the network with the documented shapes.
 */
export async function gusFetchProfile(
  nip: string,
  fixture: CrmFixtureFile | null,
): Promise<
  | { status: "found"; profile: GusProfile }
  | { status: "not_found"; error: string }
  | { status: "not_configured"; error: string }
  | { status: "error"; error: string }
> {
  const searchFixture = fixture?.gusSearch ?? fixture?.gus;
  if (fixture && searchFixture) {
    const search = parseGusSearch(searchFixture);
    if (!search.found) {
      return {
        status: "not_found",
        error: parseGusError(searchFixture)?.messagePl ??
          "GUS BIR nie znalazł podmiotu dla tego NIP.",
      };
    }
    const names = gusReportNames(search.type, search.silosId);
    let profile = fixture.gusReport
      ? parseGusFullReport(fixture.gusReport, names.main, search)
      : parseGusFullReport(searchFixture, names.main, search);
    if (fixture.gusPkd) {
      profile = withGusPkd(profile, parseGusPkdReport(fixture.gusPkd));
    }
    return { status: "found", profile };
  }
  const config = gusConfig();
  if (!config.configured || !config.key) {
    return { status: "not_configured", error: GUS_KEY_INSTRUCTION };
  }
  try {
    const searchXml = await gusSearchByNip(
      { ...config, key: config.key }, nip,
    );
    const gusError = parseGusError(searchXml);
    const search = parseGusSearch(searchXml);
    if (!search.found) {
      return {
        status: "not_found",
        error: gusError?.messagePl ??
          "GUS BIR nie znalazł podmiotu dla tego NIP.",
      };
    }
    const names = gusReportNames(search.type, search.silosId);
    let profile: GusProfile = { ...parseGusSearchProfile(search), reportType: names.main };
    if (search.regon) {
      const reportXml = await gusFullReportByRegon(
        { ...config, key: config.key }, search.regon, names.main,
      );
      profile = parseGusFullReport(reportXml, names.main, search);
      const pkdXml = await gusFullReportByRegon(
        { ...config, key: config.key }, search.regon, names.pkd,
      ).catch(() => null);
      if (pkdXml) {
        profile = withGusPkd(profile, parseGusPkdReport(pkdXml));
      }
    }
    return { status: "found", profile };
  } catch (error) {
    return {
      status: "error",
      error: error instanceof Error ? error.message : "Błąd połączenia z GUS BIR.",
    };
  }
}

/** Profile fallback from the search row alone (report unavailable). */
function parseGusSearchProfile(
  search: ReturnType<typeof parseGusSearch>,
): GusProfile {
  return {
    found: search.found,
    name: search.name,
    shortName: null,
    nip: search.nip,
    regon: search.regon,
    krs: search.krs,
    type: search.type,
    silosId: search.silosId,
    legalForm: null,
    registrationDate: null,
    startDate: null,
    suspensionDate: null,
    endDate: null,
    activityStatus: search.found ? "active" : "unknown",
    address: search.address,
    postalCode: search.postalCode,
    city: search.city,
    email: null,
    phone: null,
    website: null,
    statusNip: search.statusNip,
    pkd: [],
    pkdPrimary: null,
    reportType: null,
  };
}

export async function verifyCounterparty(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  counterpartyId: string,
  source: VerificationSource,
  options: { force?: boolean } = {},
) {
  const row = await getRow(pool, organizationId, counterpartyId);
  if (!row || row.merged_into_id) {
    throw new CrmError("Nie znaleziono kontrahenta.", 404);
  }
  const today = new Date().toISOString().slice(0, 10);
  if (!options.force) {
    const { rows: cached } = await pool.query(
      `select id, source, status, query_date::text as query_date, request_id,
              detail, created_at
         from counterparty_verifications
        where organization_id = $1 and counterparty_id = $2 and source = $3
          and status not in ('error', 'not_configured')
          and created_at > now() - interval '24 hours'
        order by created_at desc limit 1`,
      [organizationId, counterpartyId, source],
    );
    if (cached[0]) {
      return {
        cached: true, statusChanged: false,
        verification: {
          id: cached[0].id, source: cached[0].source,
          status: cached[0].status, queryDate: cached[0].query_date,
          requestId: cached[0].request_id, detail: cached[0].detail,
        },
      };
    }
  }

  const fixture = await fixturePayload();
  let status: string;
  let requestId: string | null = null;
  let detail: Record<string, unknown> = fixture ? { fixture: true } : {};
  const nip = (row.nip as string | null) ?? null;
  const vatEu = (row.vat_eu as string | null) ?? null;

  try {
    if (source === "nip-checksum") {
      if (!nip) throw new CrmError("Kontrahent nie ma NIP do sprawdzenia sumy kontrolnej.");
      status = isValidNip(nip) ? "valid" : "invalid";
      detail = { ...detail, nip };
    } else if (source === "mf-white-list") {
      if (!nip) throw new CrmError("Biała lista VAT wymaga NIP kontrahenta.");
      const payload = fixture?.whiteList ??
        await fetchJson(`${WHITE_LIST_BASE}/search/nip/${nip}?date=${today}`);
      const parsed = parseWhiteListSearch(payload);
      status = parsed.found ? parsed.status : "not_found";
      requestId = parsed.requestId;
      detail = { ...detail, ...parsed };
      if (parsed.found) {
        await pool.query(
          `update counterparties set
             regon = coalesce(regon, $3), krs = coalesce(krs, $4),
             address_line1 = coalesce(address_line1, $5), updated_at = now()
           where organization_id = $1 and id = $2`,
          [organizationId, counterpartyId, parsed.regon, parsed.krs,
           parsed.workingAddress],
        );
        for (const account of parsed.accountNumbers) {
          await pool.query(
            `insert into counterparty_bank_accounts
               (organization_id, counterparty_id, iban, whitelist_assigned,
                whitelist_checked_at, whitelist_request_id)
             values ($1,$2,$3,true,now(),$4)
             on conflict (counterparty_id, iban) do update set
               whitelist_assigned = true, whitelist_checked_at = now(),
               whitelist_request_id = excluded.whitelist_request_id`,
            [organizationId, counterpartyId, account, parsed.requestId],
          );
        }
      }
    } else if (source === "vies") {
      const parts = vatEu ? splitVatEu(vatEu) : null;
      if (!parts) throw new CrmError("VIES wymaga numeru VAT UE kontrahenta.");
      const org = await pool.query(
        "select nip from organizations where id = $1", [organizationId],
      );
      const requesterNip = (org.rows[0]?.nip as string | null) ?? null;
      const payload = fixture?.vies ?? await fetchJson(VIES_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          countryCode: parts.country,
          vatNumber: parts.number,
          ...(requesterNip && isValidNip(requesterNip)
            ? { requesterMemberStateCode: "PL", requesterNumber: requesterNip }
            : {}),
        }),
      });
      const parsed = parseVies(payload);
      if (parsed.valid === null) {
        status = "error";
        detail = { ...detail, ...parsed,
          error: "VIES chwilowo niedostępny dla tego kraju (MS_UNAVAILABLE) — to nie jest wynik negatywny." };
      } else {
        status = parsed.valid ? "valid" : "invalid";
        detail = { ...detail, ...parsed };
      }
      requestId = parsed.requestIdentifier;
    } else if (source === "gus-bir") {
      if (!nip) throw new CrmError("GUS BIR wymaga NIP kontrahenta.");
      const fetched = await gusFetchProfile(nip, fixture);
      if (fetched.status === "not_configured") {
        status = "not_configured";
        detail = { ...detail, error: fetched.error };
      } else if (fetched.status === "error") {
        status = "error";
        detail = { ...detail, error: fetched.error };
      } else if (fetched.status === "not_found") {
        status = "not_found";
        detail = { ...detail, error: fetched.error };
      } else {
        const profile = fetched.profile;
        status = "found";
        detail = {
          ...detail, ...profile,
          environment: gusConfig().environment,
        };
        await applyGusProfileToCard(pool, organizationId, counterpartyId, profile);
      }
    } else if (source === "ceidg") {
      const token = process.env.CEIDG_API_TOKEN?.trim();
      if (!token && !fixture?.ceidg) {
        status = "not_configured";
        detail = { ...detail,
          error: "Brak tokenu CEIDG API v3 (CEIDG_API_TOKEN). Token bezpłatny z Hurtowni Danych CEIDG: dane.biznes.gov.pl (konto Biznes.gov.pl + Profil Zaufany)." };
      } else {
        if (!nip) throw new CrmError("CEIDG wymaga NIP kontrahenta.");
        const payload = fixture?.ceidg ?? await fetchJson(
          `${process.env.SALDO_CEIDG_API_URL ?? "https://dane.biznes.gov.pl/api/ceidg/v3"}/firmy?nip=${nip}`,
          { headers: { authorization: `Bearer ${token}` } },
        );
        const parsed = parseCeidg(payload);
        status = parsed.found ? "found" : "not_found";
        detail = { ...detail, ...parsed };
        if (parsed.found && parsed.active === false) {
          detail = { ...detail,
            warning: `Działalność w CEIDG ma status ${parsed.status} — zweryfikuj przed współpracą.` };
        }
      }
    } else {
      const krs = (row.krs as string | null) ?? null;
      if (!krs) throw new CrmError("API KRS wymaga numeru KRS kontrahenta (uzupełnij z białej listy albo GUS).");
      const payload = fixture?.krs ??
        await fetchJson(`${KRS_BASE}/OdpisAktualny/${krs.padStart(10, "0")}?rejestr=P&format=json`);
      const parsed = parseKrs(payload);
      status = parsed.found ? "found" : "not_found";
      // Representation (board, method, prokurenci) from the same extract;
      // names are pseudonymised by the open KRS API and stored as such.
      detail = { ...detail, ...parsed, representation: parseKrsRepresentation(payload) };
      if (parsed.found) {
        await pool.query(
          `update counterparties set
             legal_form = coalesce(legal_form, $3),
             regon = coalesce(regon, $4),
             address_line1 = coalesce(address_line1, $5),
             postal_code = coalesce(postal_code, $6),
             city = coalesce(city, $7), updated_at = now()
           where organization_id = $1 and id = $2`,
          [organizationId, counterpartyId, parsed.legalForm, parsed.regon,
           parsed.address, parsed.postalCode, parsed.city],
        );
      }
    }
  } catch (error) {
    if (error instanceof CrmError) throw error;
    status = "error";
    detail = { ...detail,
      error: error instanceof Error ? error.message : "Błąd połączenia z rejestrem." };
  }

  const previousStatus = (row.vat_status as string | null) ?? null;
  const vatStatus = ["active", "exempt", "removed", "not_registered", "valid", "invalid"]
    .includes(status) ? status : null;
  const statusChanged =
    vatStatus !== null && previousStatus !== null && previousStatus !== vatStatus;

  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into counterparty_verifications
         (organization_id, counterparty_id, source, status, query_date,
          request_id, detail, checked_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       returning id`,
      [organizationId, counterpartyId, source, status, today, requestId,
       JSON.stringify(detail), actorUserId],
    );
    if (vatStatus) {
      await client.query(
        `update counterparties
            set vat_status = $3, vat_status_checked_at = now(), updated_at = now()
          where organization_id = $1 and id = $2`,
        [organizationId, counterpartyId, vatStatus],
      );
    }
    if (statusChanged) {
      await client.query(
        `insert into crm_activities
           (organization_id, counterparty_id, kind, title, body, due_at, created_by)
         values ($1,$2,'reminder',$3,$4,now(),$5)`,
        [organizationId, counterpartyId,
         `Zmiana statusu VAT kontrahenta: ${row.name as string}`,
         `Status zmienił się z „${previousStatus}” na „${vatStatus}” (źródło: ${source}, identyfikator zapytania: ${requestId ?? "brak"}). Sprawdź otwarte faktury i warunki współpracy.`,
         actorUserId],
      );
    }
    await appendAudit(client, {
      organizationId, actor: actorUserId, action: "crm.counterparty.verified",
      subject: counterpartyId, occurredAt: new Date().toISOString(),
      details: { source, status, requestId: requestId ?? "" },
    });
    await client.query("commit");
    return {
      cached: false, statusChanged,
      verification: {
        id: rows[0].id as string, source, status, queryDate: today,
        requestId, detail,
      },
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* --------------------- NIP fetch from GUS REGON --------------------- */

/**
 * Write a GUS profile onto a counterparty card. mode "fill" only fills
 * empty fields (automatic enrichment during verification); mode "apply"
 * overwrites the registry-sourced fields because the user reviewed the
 * diff preview and accepted it. Registry provenance is always stored.
 */
async function applyGusProfileToCard(
  db: Queryable,
  organizationId: string,
  counterpartyId: string,
  profile: GusProfile,
  mode: "fill" | "apply" = "fill",
) {
  const pkd = profile.pkdPrimary;
  if (mode === "apply") {
    await db.query(
      `update counterparties set
         name = coalesce($3, name),
         regon = coalesce($4, regon), krs = coalesce($5, krs),
         legal_form = coalesce($6, legal_form),
         address_line1 = coalesce($7, address_line1),
         postal_code = coalesce($8, postal_code),
         city = coalesce($9, city),
         email = coalesce($10, email), phone = coalesce($11, phone),
         website = coalesce($12, website),
         pkd_code = $13, pkd_name = $14,
         registration_date = coalesce($15, registration_date),
         activity_status = $16, activity_end_date = $17,
         registry_source = 'gus-bir', registry_fetched_at = now(),
         updated_at = now()
       where organization_id = $1 and id = $2`,
      [organizationId, counterpartyId, profile.name, profile.regon,
       profile.krs, profile.legalForm, profile.address, profile.postalCode,
       profile.city, profile.email, profile.phone, profile.website,
       pkd?.code ?? null, pkd?.name ?? null, profile.registrationDate,
       profile.activityStatus, profile.endDate],
    );
  } else {
    await db.query(
      `update counterparties set
         regon = coalesce(regon, $3), krs = coalesce(krs, $4),
         legal_form = coalesce(legal_form, $5),
         address_line1 = coalesce(address_line1, $6),
         postal_code = coalesce(postal_code, $7),
         city = coalesce(city, $8),
         pkd_code = coalesce(pkd_code, $9),
         pkd_name = coalesce(pkd_name, $10),
         registration_date = coalesce(registration_date, $11),
         activity_status = coalesce(activity_status, $12),
         activity_end_date = coalesce(activity_end_date, $13),
         registry_source = 'gus-bir', registry_fetched_at = now(),
         updated_at = now()
       where organization_id = $1 and id = $2`,
      [organizationId, counterpartyId, profile.regon, profile.krs,
       profile.legalForm, profile.address, profile.postalCode, profile.city,
       pkd?.code ?? null, pkd?.name ?? null, profile.registrationDate,
       profile.activityStatus, profile.endDate],
    );
  }
}

export interface RegistryFetchResult {
  readonly status: "found" | "not_found" | "not_configured" | "error";
  readonly fetchId: string;
  readonly environment: "production" | "test";
  readonly profile: GusProfile | null;
  readonly diff: RegistryDiffEntry[];
  readonly error: string | null;
  readonly existingCounterpartyId: string | null;
}

/**
 * Fetch company data by NIP from GUS REGON (search + full report +
 * PKD). The fetch is recorded in the fetch history with source and
 * date; NOTHING is written to a counterparty card here — applying the
 * data is a separate, user-confirmed step (applyRegistryFetch).
 */
export async function fetchRegistryByNip(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: { nip: string; counterpartyId?: string | null },
): Promise<RegistryFetchResult> {
  const nipRaw = (input.nip ?? "").replace(/[\s-]/g, "");
  if (!isValidNip(nipRaw)) {
    throw new CrmError(
      "NIP jest nieprawidłowy (wymagane 10 cyfr i poprawna suma kontrolna).",
    );
  }
  const nip = normalizeNip(nipRaw);
  let target: Record<string, unknown> | null = null;
  if (input.counterpartyId) {
    target = await getRow(pool, organizationId, input.counterpartyId);
    if (!target) throw new CrmError("Nie znaleziono kontrahenta.", 404);
  } else {
    const { rows } = await pool.query(
      `select ${COLUMNS} from counterparties
        where organization_id = $1 and nip = $2 and merged_into_id is null
        limit 1`,
      [organizationId, nip],
    );
    target = (rows[0] as Record<string, unknown>) ?? null;
  }
  const fixture = await fixturePayload();
  const fetched = await gusFetchProfile(nip, fixture);
  const config = gusConfig();
  const profile = fetched.status === "found" ? fetched.profile : null;
  const client = await pool.connect();
  let fetchId: string;
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into counterparty_registry_fetches
         (organization_id, counterparty_id, nip, environment, status,
          report_type, profile, error, fetched_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       returning id`,
      [organizationId, target?.id ?? null, nip, config.environment,
       fetched.status, profile?.reportType ?? null,
       profile ? JSON.stringify(profile) : null,
       fetched.status === "found" ? null : fetched.error,
       actorUserId],
    );
    fetchId = rows[0].id as string;
    await appendAudit(client, {
      organizationId, actor: actorUserId, action: "crm.registry.fetched",
      subject: fetchId, occurredAt: new Date().toISOString(),
      details: {
        nip, status: fetched.status, environment: config.environment,
        reportType: profile?.reportType ?? "",
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  const diff = profile
    ? buildRegistryDiff(
        target
          ? {
              name: target.name as string, regon: target.regon as string | null,
              krs: target.krs as string | null,
              legalForm: target.legal_form as string | null,
              addressLine1: target.address_line1 as string | null,
              postalCode: target.postal_code as string | null,
              city: target.city as string | null,
              email: target.email as string | null,
              phone: target.phone as string | null,
              website: target.website as string | null,
            }
          : {},
        profile,
      )
    : [];
  return {
    status: fetched.status,
    fetchId,
    environment: config.environment,
    profile,
    diff,
    error: fetched.status === "found" ? null : fetched.error,
    existingCounterpartyId: (target?.id as string | undefined) ?? null,
  };
}

/**
 * Apply a previously fetched GUS profile after the user accepted the
 * diff preview: onto an existing card, as a new counterparty, or onto
 * the organization profile itself.
 */
export async function applyRegistryFetch(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: {
    fetchId: string;
    counterpartyId?: string | null;
    createCounterparty?: boolean;
    forOrganization?: boolean;
    kind?: CounterpartyKind;
  },
) {
  const { rows } = await pool.query(
    `select id, counterparty_id, nip, status, profile, applied_at
       from counterparty_registry_fetches
      where organization_id = $1 and id = $2`,
    [organizationId, input.fetchId],
  );
  const fetchRow = rows[0] as Record<string, unknown> | undefined;
  if (!fetchRow) throw new CrmError("Nie znaleziono pobrania z rejestru.", 404);
  if (fetchRow.status !== "found" || !fetchRow.profile) {
    throw new CrmError("To pobranie nie zawiera danych do zastosowania.", 422);
  }
  const profile = fetchRow.profile as GusProfile;
  const client = await pool.connect();
  try {
    await client.query("begin");
    let counterpartyId: string | null = null;
    let organizationApplied = false;
    if (input.forOrganization) {
      await client.query(
        `update organizations set
           legal_name = coalesce($2, legal_name),
           regon = coalesce($3, regon),
           address_line1 = coalesce($4, address_line1)
         where id = $1`,
        [organizationId, profile.name, profile.regon, profile.address],
      );
      organizationApplied = true;
    } else if (input.counterpartyId || fetchRow.counterparty_id) {
      counterpartyId = (input.counterpartyId ??
        fetchRow.counterparty_id) as string;
      const target = await getRow(client, organizationId, counterpartyId);
      if (!target) throw new CrmError("Nie znaleziono kontrahenta.", 404);
      await applyGusProfileToCard(
        client, organizationId, counterpartyId, profile, "apply",
      );
    } else if (input.createCounterparty) {
      await client.query("commit");
      const created = await createCounterparty(
        pool, organizationId, actorUserId,
        {
          kind: input.kind ?? "customer",
          name: profile.name ?? `Podmiot ${profile.nip ?? ""}`.trim(),
          nip: profile.nip, regon: profile.regon, krs: profile.krs,
          legalForm: profile.legalForm, addressLine1: profile.address,
          postalCode: profile.postalCode, city: profile.city,
          email: profile.email, phone: profile.phone,
          website: profile.website,
          vatEu: profile.nip ? `PL${profile.nip}` : null,
        },
        "registry",
      );
      counterpartyId = created.id;
      await applyGusProfileToCard(
        pool, organizationId, counterpartyId, profile, "apply",
      );
      await pool.query(
        `update counterparty_registry_fetches
            set applied_at = now(), applied_counterparty_id = $3
          where organization_id = $1 and id = $2`,
        [organizationId, input.fetchId, counterpartyId],
      );
      return { counterpartyId, organizationApplied: false };
    } else {
      throw new CrmError(
        "Wskaż kontrahenta, utworzenie karty albo profil organizacji.",
      );
    }
    await client.query(
      `update counterparty_registry_fetches
          set applied_at = now(), applied_counterparty_id = $3
        where organization_id = $1 and id = $2`,
      [organizationId, input.fetchId, counterpartyId],
    );
    await appendAudit(client, {
      organizationId, actor: actorUserId, action: "crm.registry.applied",
      subject: counterpartyId ?? organizationId,
      occurredAt: new Date().toISOString(),
      details: { fetchId: input.fetchId, nip: fetchRow.nip as string },
    });
    await client.query("commit");
    return { counterpartyId, organizationApplied };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ------------------- combined verification (all) -------------------- */

async function insertGuardianFinding(
  pool: Pool,
  organizationId: string,
  draft: {
    type: string; severity: "warning" | "critical"; title: string;
    description: string; recommendation: string; dedupeKey: string;
    evidence: readonly { kind: string; id: string; label: string }[];
  },
) {
  await pool.query(
    `insert into agent_findings
       (organization_id, agent_id, type, severity, title, description,
        evidence, recommendation, dedupe_key)
     values ($1,'guardian',$2,$3,$4,$5,$6,$7,$8)
     on conflict (organization_id, dedupe_key)
       where status in ('open', 'acknowledged') do nothing`,
    [organizationId, draft.type, draft.severity, draft.title,
     draft.description, JSON.stringify(draft.evidence),
     draft.recommendation, draft.dedupeKey],
  );
}

export interface CombinedVerificationResult {
  readonly results: readonly {
    source: string; status: string; requestId: string | null;
    cached: boolean;
  }[];
  readonly discrepancies: RegistryDiscrepancy[];
  readonly completenessPct: number | null;
  readonly guardianAlerts: readonly string[];
  readonly verificationId: string;
}

/**
 * One-button combined verification: REGON (GUS BIR) + MF white list +
 * VIES + KRS + CEIDG (natural persons), each stored as its own
 * evidence row by verifyCounterparty, then cross-checked for name /
 * identifier / address agreement and summarised in a 'combined'
 * evidence row. GUARDIAN findings fire on VAT removal and on bank
 * accounts that the white list does not confirm.
 */
export async function verifyCounterpartyCombined(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  counterpartyId: string,
  options: { force?: boolean } = {},
): Promise<CombinedVerificationResult> {
  const row = await getRow(pool, organizationId, counterpartyId);
  if (!row || row.merged_into_id) {
    throw new CrmError("Nie znaleziono kontrahenta.", 404);
  }
  if (!row.nip) {
    throw new CrmError("Weryfikacja łączona wymaga NIP kontrahenta.");
  }
  const force = options.force ?? false;
  const results: CombinedVerificationResult["results"][number][] = [];
  const details = new Map<string, Record<string, unknown>>();
  const run = async (source: VerificationSource) => {
    const result = await verifyCounterparty(
      pool, organizationId, actorUserId, counterpartyId, source, { force },
    );
    results.push({
      source,
      status: result.verification.status,
      requestId: result.verification.requestId,
      cached: result.cached,
    });
    details.set(
      source,
      (result.verification.detail ?? {}) as Record<string, unknown>,
    );
    return result;
  };

  await run("gus-bir");
  await run("mf-white-list");
  const fresh = await getRow(pool, organizationId, counterpartyId);
  const gusDetail = details.get("gus-bir") ?? {};
  if (fresh?.krs) {
    await run("krs");
  } else {
    results.push({ source: "krs", status: "skipped", requestId: null, cached: false });
  }
  if (gusDetail.type === "F") {
    await run("ceidg");
  } else {
    results.push({ source: "ceidg", status: "skipped", requestId: null, cached: false });
  }
  if (fresh?.vat_eu) {
    await run("vies");
  } else {
    results.push({ source: "vies", status: "skipped", requestId: null, cached: false });
  }

  const card = fresh ?? row;
  const sources: RegistryNamedSource[] = [];
  const gusName = gusDetail.name as string | undefined;
  if (gusName) {
    sources.push({
      source: "gus-bir", name: gusName,
      regon: gusDetail.regon as string | null,
      city: gusDetail.city as string | null,
      postalCode: gusDetail.postalCode as string | null,
    });
  }
  const wlDetail = details.get("mf-white-list") ?? {};
  if (wlDetail.name) {
    sources.push({
      source: "mf-white-list", name: wlDetail.name as string,
      regon: wlDetail.regon as string | null,
    });
  }
  const krsDetail = details.get("krs") ?? {};
  if (krsDetail.name) {
    sources.push({
      source: "krs", name: krsDetail.name as string,
      regon: krsDetail.regon as string | null,
      city: krsDetail.city as string | null,
      postalCode: krsDetail.postalCode as string | null,
    });
  }
  const discrepancies: RegistryDiscrepancy[] = compareRegistryProfiles({
    localName: card.name as string,
    localRegon: card.regon as string | null,
    localCity: card.city as string | null,
    localPostalCode: card.postal_code as string | null,
    sources,
  });

  // Bank accounts: white list accounts vs accounts recorded on the card.
  const guardianAlerts: string[] = [];
  const wlAccounts = Array.isArray(wlDetail.accountNumbers)
    ? (wlDetail.accountNumbers as string[]).map((a) => a.replace(/\D/g, "").slice(-26))
    : [];
  const { rows: accountRows } = await pool.query(
    `select iban, whitelist_assigned from counterparty_bank_accounts
      where organization_id = $1 and counterparty_id = $2`,
    [organizationId, counterpartyId],
  );
  // A discrepancy is a card account that did NOT come from the white
  // list itself and is absent from it — paying it above 15k zł risks
  // the cost disallowance and joint liability.
  const foreignAccounts = accountRows.filter((a) => {
    if (a.whitelist_assigned === true) return false;
    const digits = String(a.iban).replace(/\D/g, "").slice(-26);
    return !wlAccounts.includes(digits);
  });
  const accountMismatch = wlAccounts.length > 0 && foreignAccounts.length > 0;
  if (accountMismatch) {
    discrepancies.push({
      field: "bankAccount",
      local: `${foreignAccounts.length} rach. spoza białej listy`,
      registry: `${wlAccounts.length} rach. na białej liście`,
      source: "mf-white-list",
      message:
        "Rachunek zapisany na karcie kontrahenta nie występuje na białej liście VAT.",
    });
    guardianAlerts.push("bank-account-mismatch");
    await insertGuardianFinding(pool, organizationId, {
      type: "counterparty-account-mismatch",
      severity: "warning",
      title: `Rachunek kontrahenta spoza białej listy VAT: ${card.name as string}`,
      description:
        `Weryfikacja łączona: rachunki na karcie kontrahenta ${card.name as string} nie pokrywają się z rachunkami z białej listy VAT (${wlAccounts.length}). Płatność na rachunek spoza wykazu powyżej 15 tys. zł grozi brakiem kosztu i odpowiedzialnością solidarną.`,
      recommendation:
        "Zweryfikuj rachunek do płatności w CRM (przycisk „Sprawdź rachunek”) i zaktualizuj kartę kontrahenta.",
      dedupeKey: `guardian:crm-account-mismatch:${counterpartyId}`,
      evidence: [{ kind: "counterparty", id: counterpartyId, label: card.name as string }],
    });
  }
  const wlStatus = results.find((r) => r.source === "mf-white-list")?.status;
  if (wlStatus === "removed") {
    guardianAlerts.push("vat-removed");
    await insertGuardianFinding(pool, organizationId, {
      type: "counterparty-vat-removed",
      severity: "critical",
      title: `Kontrahent wykreślony z rejestru VAT: ${card.name as string}`,
      description:
        `Weryfikacja łączona na białej liście VAT pokazuje wykreślenie kontrahenta ${card.name as string} z rejestru VAT.`,
      recommendation:
        "Wstrzymaj sprzedaż z VAT do wyjaśnienia statusu i zweryfikuj kontrahenta ponownie w CRM.",
      dedupeKey: `guardian:crm-vat-removed:${counterpartyId}`,
      evidence: [{ kind: "counterparty", id: counterpartyId, label: card.name as string }],
    });
  }

  const completenessPct = registryCompleteness(results);
  const today = new Date().toISOString().slice(0, 10);
  const { rows } = await pool.query(
    `insert into counterparty_verifications
       (organization_id, counterparty_id, source, status, query_date,
        request_id, detail, checked_by)
     values ($1,$2,'combined',$3,$4,null,$5,$6)
     returning id`,
    [organizationId, counterpartyId,
     completenessPct !== null && completenessPct > 0 ? "found" : "error",
     today,
     JSON.stringify({
       results, discrepancies, completenessPct, guardianAlerts,
       environment: gusConfig().environment,
     }),
     actorUserId],
  );
  if (discrepancies.length > 0) {
    await pool.query(
      `insert into crm_activities
         (organization_id, counterparty_id, kind, title, body, due_at, created_by)
       values ($1,$2,'reminder',$3,$4,now(),$5)`,
      [organizationId, counterpartyId,
       `Rozbieżności w weryfikacji łączonej: ${card.name as string}`,
       discrepancies.map((d) => d.message).join(" "),
       actorUserId],
    );
  }
  return {
    results, discrepancies, completenessPct, guardianAlerts,
    verificationId: rows[0].id as string,
  };
}

export async function checkBankAccountWhitelist(
  pool: Pool,
  organizationId: string,
  counterpartyId: string,
  accountId: string,
) {
  const row = await getRow(pool, organizationId, counterpartyId);
  if (!row?.nip) throw new CrmError("Weryfikacja rachunku na białej liście wymaga NIP kontrahenta.");
  const { rows } = await pool.query(
    `select id, iban from counterparty_bank_accounts
      where organization_id = $1 and counterparty_id = $2 and id = $3`,
    [organizationId, counterpartyId, accountId],
  );
  if (!rows[0]) throw new CrmError("Nie znaleziono rachunku kontrahenta.", 404);
  const iban = String(rows[0].iban).replace(/^PL/, "");
  const today = new Date().toISOString().slice(0, 10);
  const fixture = await fixturePayload();
  const payload = fixture?.whiteListCheck ??
    await fetchJson(
      `${WHITE_LIST_BASE}/check/nip/${row.nip as string}/bank-account/${iban}?date=${today}`,
    ).catch((error: unknown) => {
      throw new CrmError(
        error instanceof Error ? error.message : "Błąd białej listy VAT.", 502,
      );
    });
  const parsed = parseWhiteListCheck(payload);
  if (parsed.assigned === null) {
    throw new CrmError("Biała lista VAT nie zwróciła jednoznacznej odpowiedzi TAK/NIE.", 502);
  }
  await pool.query(
    `update counterparty_bank_accounts
        set whitelist_assigned = $4, whitelist_checked_at = now(),
            whitelist_request_id = $5
      where organization_id = $1 and counterparty_id = $2 and id = $3`,
    [organizationId, counterpartyId, accountId, parsed.assigned, parsed.requestId],
  );
  return { assigned: parsed.assigned, requestId: parsed.requestId, queryDate: today };
}

/* ------------------------- activities / pipeline -------------------- */

export async function listActivities(
  pool: Pool, organizationId: string, status?: string,
) {
  const { rows } = await pool.query(
    `select a.*, c.name as counterparty_name
       from crm_activities a
       left join counterparties c on c.id = a.counterparty_id
      where a.organization_id = $1
        and ($2::text is null or a.status = $2)
      order by (a.due_at is null), a.due_at, a.created_at desc
      limit 200`,
    [organizationId, status ?? null],
  );
  return rows.map((row) => ({
    ...activityView(row),
    counterpartyName: (row.counterparty_name as string | null) ?? null,
  }));
}

export async function createActivity(
  pool: Pool, organizationId: string, actorUserId: string,
  input: { counterpartyId?: string | null; kind: string; title: string;
           body?: string | null; dueAt?: string | null },
) {
  if (!input.title?.trim()) throw new CrmError("Podaj tytuł zadania albo notatki.");
  if (!["note", "task", "reminder", "call", "email", "meeting"].includes(input.kind)) {
    throw new CrmError("Nieznany rodzaj aktywności CRM.");
  }
  if (input.counterpartyId) {
    const parent = await getRow(pool, organizationId, input.counterpartyId);
    if (!parent) throw new CrmError("Nie znaleziono kontrahenta.", 404);
  }
  const { rows } = await pool.query(
    `insert into crm_activities
       (organization_id, counterparty_id, kind, title, body, due_at, created_by)
     values ($1,$2,$3,$4,$5,$6,$7) returning *`,
    [organizationId, input.counterpartyId ?? null, input.kind,
     input.title.trim(), input.body ?? null, input.dueAt ?? null, actorUserId],
  );
  return activityView(rows[0] as Record<string, unknown>);
}

export async function updateActivityStatus(
  pool: Pool, organizationId: string, id: string, status: string,
) {
  if (!["open", "done", "cancelled"].includes(status)) {
    throw new CrmError("Nieznany status aktywności.");
  }
  const { rows } = await pool.query(
    `update crm_activities
        set status = $3,
            completed_at = case when $3 = 'done' then now() else null end,
            updated_at = now()
      where organization_id = $1 and id = $2
      returning *`,
    [organizationId, id, status],
  );
  if (!rows[0]) throw new CrmError("Nie znaleziono aktywności.", 404);
  return activityView(rows[0] as Record<string, unknown>);
}

export async function listOpportunities(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select o.*, c.name as counterparty_name
       from crm_opportunities o
       left join counterparties c on c.id = o.counterparty_id
      where o.organization_id = $1
      order by o.expected_close_date nulls last, o.created_at desc
      limit 200`,
    [organizationId],
  );
  const opportunities = rows.map((row) => ({
    ...opportunityView(row),
    counterpartyName: (row.counterparty_name as string | null) ?? null,
  }));
  return { opportunities, summary: pipelineSummary(opportunities) };
}

const STAGE_PROBABILITY: Record<string, number> = {
  lead: 10, qualified: 25, offer: 50, negotiation: 75, won: 100, lost: 0,
};

export async function createOpportunity(
  pool: Pool, organizationId: string, actorUserId: string,
  input: { counterpartyId?: string | null; title: string; stage?: string;
           valueMinor?: number; currency?: string;
           probabilityPct?: number | null; expectedCloseDate?: string | null },
) {
  if (!input.title?.trim()) throw new CrmError("Podaj tytuł szansy sprzedaży.");
  const stage = input.stage ?? "lead";
  if (!(stage in STAGE_PROBABILITY)) throw new CrmError("Nieznany etap pipeline.");
  if (input.counterpartyId) {
    const parent = await getRow(pool, organizationId, input.counterpartyId);
    if (!parent) throw new CrmError("Nie znaleziono kontrahenta.", 404);
  }
  const { rows } = await pool.query(
    `insert into crm_opportunities
       (organization_id, counterparty_id, title, stage, value_minor, currency,
        probability_pct, expected_close_date, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
    [organizationId, input.counterpartyId ?? null, input.title.trim(), stage,
     input.valueMinor ?? 0, (input.currency ?? "PLN").toUpperCase().slice(0, 3),
     input.probabilityPct ?? STAGE_PROBABILITY[stage],
     input.expectedCloseDate ?? null, actorUserId],
  );
  return opportunityView(rows[0] as Record<string, unknown>);
}

export async function updateOpportunity(
  pool: Pool, organizationId: string, id: string,
  input: { stage?: string; valueMinor?: number;
           probabilityPct?: number | null; expectedCloseDate?: string | null;
           salesOrderId?: string | null; salesInvoiceId?: string | null;
           lostReason?: string | null },
) {
  const { rows: current } = await pool.query(
    "select * from crm_opportunities where organization_id = $1 and id = $2",
    [organizationId, id],
  );
  if (!current[0]) throw new CrmError("Nie znaleziono szansy sprzedaży.", 404);
  const stage = input.stage ?? (current[0].stage as string);
  if (!(stage in STAGE_PROBABILITY)) throw new CrmError("Nieznany etap pipeline.");
  const { rows } = await pool.query(
    `update crm_opportunities set
       stage = $3, value_minor = $4, probability_pct = $5,
       expected_close_date = $6, sales_order_id = $7, sales_invoice_id = $8,
       lost_reason = $9, updated_at = now()
     where organization_id = $1 and id = $2
     returning *`,
    [organizationId, id, stage,
     input.valueMinor ?? Number(current[0].value_minor),
     input.probabilityPct ?? (input.stage ? STAGE_PROBABILITY[stage]
       : Number(current[0].probability_pct)),
     input.expectedCloseDate ?? current[0].expected_close_date,
     input.salesOrderId ?? current[0].sales_order_id,
     input.salesInvoiceId ?? current[0].sales_invoice_id,
     input.lostReason ?? current[0].lost_reason],
  );
  return opportunityView(rows[0] as Record<string, unknown>);
}

/* --------------------- invoice guards / agents ---------------------- */

export interface BuyerGuard {
  readonly counterpartyId: string | null;
  readonly warnings: readonly string[];
  readonly credit: ReturnType<typeof checkCreditLimit> | null;
}

/**
 * Pre-invoice guard: VAT-status warnings from the last registry check
 * and the credit-limit projection. Blocking is decided by the caller
 * (createInvoice) so the message stays in one place.
 */
export async function buyerGuard(
  db: Queryable,
  organizationId: string,
  buyerNip: string | null,
  newGrossBaseMinor: number,
): Promise<BuyerGuard> {
  if (!buyerNip || !isValidNip(buyerNip)) {
    return { counterpartyId: null, warnings: [], credit: null };
  }
  const { rows } = await db.query(
    `select ${COLUMNS} from counterparties
      where organization_id = $1 and nip = $2 and merged_into_id is null`,
    [organizationId, normalizeNip(buyerNip)],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return { counterpartyId: null, warnings: [], credit: null };
  const warnings: string[] = [];
  const vatStatus = (row.vat_status as string | null) ?? null;
  if (vatStatus === "removed") {
    warnings.push("Kontrahent został wykreślony z rejestru VAT (biała lista) — zweryfikuj przed wystawieniem faktury z VAT.");
  } else if (vatStatus === "not_registered") {
    warnings.push("Kontrahent nie figuruje w rejestrze VAT (biała lista) — sprawdź NIP i status podatnika.");
  } else if (vatStatus === "exempt") {
    warnings.push("Kontrahent jest podatnikiem VAT zwolnionym (biała lista).");
  }
  let credit: BuyerGuard["credit"] = null;
  if (row.credit_limit_minor !== null) {
    const { rows: openRows } = await db.query(
      `select coalesce(sum(greatest(
                coalesce(i.base_gross_minor, i.gross_minor)
                - coalesce(paid.amount, 0), 0)), 0) as open_minor
         from sales_invoices i
         -- lateral → pochodna z group by: przenośne PostgreSQL/D1
         -- (port D1, docs/D1_PORT.md); suma per faktura jak w lateral.
         left join (
           select m.sales_invoice_id as invoice_id,
                  sum(t.amount_minor) as amount
             from transaction_matches m
             join bank_transactions t on t.id = m.transaction_id
            where m.status = 'confirmed'
              and t.amount_minor > 0 and t.currency = 'PLN'
            group by m.sales_invoice_id
         ) paid on paid.invoice_id = i.id
        where i.organization_id = $1
          and i.document_type in ('invoice', 'settlement')
          -- Drafts already issued in SALDO consume the credit limit;
          -- only rejected/error invoices release it.
          and i.status not in ('rejected', 'error')
          and (i.counterparty_id = $2 or i.buyer_nip = $3)`,
      [organizationId, row.id, normalizeNip(buyerNip)],
    );
    credit = checkCreditLimit({
      limitMinor: Number(row.credit_limit_minor),
      mode: row.credit_limit_mode as "warn" | "block",
      openMinor: Number(openRows[0].open_minor),
      newMinor: newGrossBaseMinor,
    });
    if (credit.exceeded && credit.mode === "warn") {
      warnings.push("Faktura przekracza limit kredytowy kontrahenta (tryb ostrzeżenia).");
    }
  }
  return { counterpartyId: row.id as string, warnings, credit };
}

export interface CrmAgentContext {
  readonly risky: readonly {
    id: string; name: string; score: number | null; grade: string | null;
    overdueMinor: number; openMinor: number;
    concentrationPct: number | null; vatStatus: string | null;
    creditLimitMinor: number | null; creditExceeded: boolean;
  }[];
  readonly overdueTasks: number;
  readonly pipelineWeightedMinor: number;
}

export async function loadCrmAgentContext(
  pool: Pool,
  organizationId: string,
): Promise<CrmAgentContext> {
  const counterparties = await listCounterparties(pool, organizationId);
  const risky = counterparties
    .map((c) => ({
      id: c.id, name: c.name, score: c.score.score, grade: c.score.grade,
      overdueMinor: c.score.overdueMinor, openMinor: c.score.openMinor,
      concentrationPct: c.score.concentrationPct, vatStatus: c.vatStatus,
      creditLimitMinor: c.creditLimitMinor,
      creditExceeded:
        c.creditLimitMinor !== null && c.score.openMinor > c.creditLimitMinor,
    }))
    .filter(
      (c) =>
        c.overdueMinor > 0 || c.vatStatus === "removed" ||
        c.creditExceeded || (c.concentrationPct ?? 0) >= 40 ||
        (c.grade === "D" && c.openMinor > 0),
    );
  const { rows } = await pool.query(
    `select count(*)::int as overdue from crm_activities
      where organization_id = $1 and status = 'open'
        and kind in ('task', 'reminder') and due_at < now()`,
    [organizationId],
  );
  const { summary } = await listOpportunities(pool, organizationId);
  return {
    risky,
    overdueTasks: Number(rows[0].overdue),
    pipelineWeightedMinor: summary.weightedMinor,
  };
}

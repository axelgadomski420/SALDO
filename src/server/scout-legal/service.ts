import type { Pool } from "pg";
import type {
  LegalAgentContext,
  ScoutAgentContext,
} from "@/domain/agents";
import {
  DEFAULT_LEGAL_PROFILE,
  LEGAL_CHANGE_SEED,
  documentRiskFlags,
  legalObligations,
  type LegalChange,
  type LegalProfile,
} from "@/domain/legal";
import type { OrganizationKind, TaxRegime } from "@/domain/organizations";
import {
  NBP_TABLE_A_URL,
  externalSources,
  fxExposureSignal,
  parseNbpTableA,
  scoutSignals,
  type ExternalSource,
  type ScoutSignal,
} from "@/domain/scout";
import type { DigitalTwin, TwinTransactionInput } from "@/domain/twin";
import { appendAudit } from "@/server/audit";
import { organizationContext } from "@/server/tax/service";

/**
 * SCOUT + LEGAL service (Etap III). Internal signals come from the
 * organization's own data; the only external fetch is the public NBP
 * table A, performed exclusively on explicit refresh with a timeout.
 * A failed fetch is an explicit error — cached rates keep their
 * effective date and are never silently replaced by invented values.
 * LEGAL is informational, not legal advice.
 */

export class ScoutLegalError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface CachedFxRate {
  readonly code: string;
  readonly currency: string;
  readonly mid: number;
  readonly tableNo: string;
  readonly effectiveDate: string;
  readonly fetchedAt: string;
}

export async function listCachedFxRates(
  pool: Pool,
): Promise<CachedFxRate[]> {
  const { rows } = await pool.query(
    // distinct on → row_number(): przenośne między PostgreSQL a D1
    // (port D1, docs/D1_PORT.md) — najnowszy kurs per waluta.
    `select currency_code, currency_name, mid_rate, table_no,
            effective_date, fetched_at
       from (select currency_code, currency_name, mid_rate, table_no,
                    effective_date::text as effective_date, fetched_at,
                    row_number() over (
                      partition by currency_code
                      order by effective_date desc, fetched_at desc) as rn
               from fx_rates) latest
      where rn = 1
      order by currency_code`,
  );
  return rows.map((row) => ({
    code: row.currency_code as string,
    currency: row.currency_name as string,
    mid: Number(row.mid_rate),
    tableNo: row.table_no as string,
    effectiveDate: row.effective_date as string,
    fetchedAt: new Date(row.fetched_at as string | Date).toISOString(),
  }));
}

/**
 * Explicit NBP refresh: fetch table A (HTTPS, public, no key), validate
 * the payload, upsert into the cache and audit. Any network/HTTP/format
 * failure is a 502 with a Polish message; the cache is left untouched.
 */
export async function refreshFxRates(
  pool: Pool,
  input: { organizationId: string; actorUserId: string },
): Promise<{ tableNo: string; effectiveDate: string; ratesCount: number }> {
  let payload: unknown;
  try {
    const response = await fetch(NBP_TABLE_A_URL, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      throw new ScoutLegalError(
        502,
        `NBP zwróciło błąd HTTP ${response.status}. Kursy w cache pozostały bez zmian.`,
      );
    }
    payload = await response.json();
  } catch (error) {
    if (error instanceof ScoutLegalError) throw error;
    throw new ScoutLegalError(
      502,
      "Nie udało się pobrać kursów NBP (brak sieci lub przekroczony czas oczekiwania). Kursy w cache pozostały bez zmian; SALDO nie podstawia kursów zastępczych.",
    );
  }
  let table;
  try {
    table = parseNbpTableA(payload);
  } catch (error) {
    throw new ScoutLegalError(
      502,
      error instanceof Error
        ? `${error.message} Kursy w cache pozostały bez zmian.`
        : "Odpowiedź NBP ma nieoczekiwany format. Kursy w cache pozostały bez zmian.",
    );
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    for (const rate of table.rates) {
      await client.query(
        `insert into fx_rates
           (currency_code, currency_name, mid_rate, table_no, effective_date)
         values ($1, $2, $3, $4, $5)
         on conflict (currency_code, effective_date) do update set
           currency_name = excluded.currency_name,
           mid_rate = excluded.mid_rate,
           table_no = excluded.table_no,
           fetched_at = now()`,
        [rate.code, rate.currency, rate.mid, table.no, table.effectiveDate],
      );
    }
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "scout.fx.refresh",
      subject: `nbp:${table.no}`,
      occurredAt: new Date().toISOString(),
      details: {
        effectiveDate: table.effectiveDate,
        rates: String(table.rates.length),
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return {
    tableNo: table.no,
    effectiveDate: table.effectiveDate,
    ratesCount: table.rates.length,
  };
}

export async function scoutExternalSources(
  pool: Pool,
): Promise<ExternalSource[]> {
  const rates = await listCachedFxRates(pool).catch(() => []);
  const latest = rates
    .map((r) => r.fetchedAt)
    .sort()
    .at(-1);
  const effective = rates
    .map((r) => r.effectiveDate)
    .sort()
    .at(-1);
  return externalSources({
    nbpLastFetchedAt: latest ?? null,
    nbpEffectiveDate: effective ?? null,
  });
}

/**
 * SCOUT context for the agent runner: internal signals from invoices
 * (400 days) and transactions, plus FX exposure valued at cached NBP
 * rates. Twin aggregates (free cash, overdue) are passed in to avoid a
 * circular load.
 */
export async function loadScoutContext(
  pool: Pool,
  organizationId: string,
  twin: DigitalTwin,
  transactions: readonly TwinTransactionInput[],
): Promise<ScoutAgentContext> {
  const [invoices, purchases, rates] = await Promise.all([
    pool.query(
      `select id, number, buyer_name, buyer_nip,
              (case when document_type = 'correction'
                    then coalesce(vat_settlement_date, issue_date)
                    else issue_date end)::text as issue_date,
              (case
                 when document_type = 'advance' then 0
                 when document_type = 'settlement'
                   then coalesce(order_total_net_minor, net_minor)
                 when document_type = 'correction'
                      and correction_target_kind = 'advance' then 0
                 else coalesce(base_net_minor, net_minor) end) as net_minor,
              coalesce(base_gross_minor, gross_minor) as gross_minor, status
         from sales_invoices
        where organization_id = $1
          and (document_type in ('invoice', 'advance', 'settlement')
               or status in ('accepted', 'issued_offline', 'imported'))
          and issue_date > $2::date - interval '400 days'`,
      [organizationId, twin.asOf],
    ),
    pool.query(
      `select p.document_id, d.evidence_id, p.currency, p.gross_minor,
              p.issue_date::text as issue_date
         from purchase_invoice_data p
         join documents d on d.id = p.document_id
        where p.organization_id = $1 and p.review_status = 'confirmed'
          and p.currency is not null and p.currency <> 'PLN'
          and p.gross_minor is not null and p.gross_minor <> 0`,
      [organizationId],
    ),
    listCachedFxRates(pool).catch(() => [] as CachedFxRate[]),
  ]);

  const signals: ScoutSignal[] = scoutSignals({
    asOf: twin.asOf,
    invoices: invoices.rows.map((row) => ({
      id: row.id as string,
      number: row.number as string,
      buyerName: row.buyer_name as string,
      buyerNip: (row.buyer_nip as string | null) ?? null,
      issueDate: row.issue_date as string,
      netMinor: Number(row.net_minor),
      grossMinor: Number(row.gross_minor),
      status: row.status as string,
    })),
    transactions: transactions.map((tx) => ({
      id: tx.id,
      bookingDate: tx.bookingDate,
      amountMinor: tx.amountMinor,
      category: tx.category,
    })),
    cashFreeMinor: twin.cash.freeMinor,
    outflow90Minor: twin.flows.outflow90Minor,
    overdueReceivablesMinor: twin.receivables.overdueMinor,
    overdueReceivablesCount: twin.receivables.overdueCount,
    lowStock: await import("@/server/inventory/service")
      .then((m) => m.inventorySummary(pool, organizationId))
      .then((summary) => summary.lowStock)
      .catch(() => []),
  });

  const fx = fxExposureSignal(
    purchases.rows.map((row) => ({
      documentId: row.document_id as string,
      evidenceId: (row.evidence_id as string | null) ?? null,
      currency: row.currency as string,
      grossMinor: Number(row.gross_minor),
      issueDate: (row.issue_date as string | null) ?? null,
    })),
    rates,
  );
  if (fx) signals.push(fx);
  return { signals };
}

/* ------------------------------- LEGAL -------------------------------- */

export async function getLegalProfile(
  pool: Pool,
  organizationId: string,
): Promise<LegalProfile> {
  const { rows } = await pool.query(
    `select fiscal_year_end_month, opp_status from legal_profiles
      where organization_id = $1`,
    [organizationId],
  );
  const row = rows[0] as
    | { fiscal_year_end_month: number; opp_status: boolean }
    | undefined;
  if (!row) return DEFAULT_LEGAL_PROFILE;
  return {
    fiscalYearEndMonth: Number(row.fiscal_year_end_month),
    oppStatus: row.opp_status === true,
  };
}

export async function updateLegalProfile(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    fiscalYearEndMonth: number;
    oppStatus: boolean;
  },
): Promise<LegalProfile> {
  if (
    !Number.isInteger(input.fiscalYearEndMonth) ||
    input.fiscalYearEndMonth < 1 ||
    input.fiscalYearEndMonth > 12
  ) {
    throw new ScoutLegalError(
      400,
      "Miesiąc końca roku obrotowego musi być liczbą od 1 do 12.",
    );
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into legal_profiles
         (organization_id, fiscal_year_end_month, opp_status, updated_by)
       values ($1, $2, $3, $4)
       on conflict (organization_id) do update set
         fiscal_year_end_month = excluded.fiscal_year_end_month,
         opp_status = excluded.opp_status,
         updated_by = excluded.updated_by,
         updated_at = now()`,
      [
        input.organizationId,
        input.fiscalYearEndMonth,
        input.oppStatus,
        input.actorUserId,
      ],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "legal.profile.update",
      subject: input.organizationId,
      occurredAt: new Date().toISOString(),
      details: {
        fiscalYearEndMonth: String(input.fiscalYearEndMonth),
        oppStatus: String(input.oppStatus),
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return {
    fiscalYearEndMonth: input.fiscalYearEndMonth,
    oppStatus: input.oppStatus,
  };
}

/** Idempotent seed of verified global legal changes. */
export async function ensureLegalChangeSeed(pool: Pool): Promise<void> {
  for (const change of LEGAL_CHANGE_SEED) {
    await pool.query(
      `insert into legal_changes
         (organization_id, dedupe_key, title, description, legal_basis,
          source_name, source_url, effective_date, applies_to, impact, origin)
       values (null, $1, $2, $3, $4, $5, $6, $7, $8, $9, 'seed')
       on conflict (dedupe_key) where organization_id is null do nothing`,
      [
        `seed:${change.effectiveDate}:${change.title}`,
        change.title,
        change.description,
        change.legalBasis,
        change.sourceName,
        change.sourceUrl,
        change.effectiveDate,
        JSON.stringify(change.appliesTo),
        change.impact,
      ],
    );
  }
}

function mapChange(row: Record<string, unknown>): LegalChange {
  return {
    id: row.id as string,
    title: row.title as string,
    description: row.description as string,
    legalBasis: row.legal_basis as string,
    sourceName: row.source_name as string,
    sourceUrl: row.source_url as string,
    effectiveDate: row.effective_date as string,
    appliesTo: (row.applies_to as OrganizationKind[] | null) ?? [],
    impact: row.impact as string,
    origin: row.origin as "seed" | "manual",
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

export async function listLegalChanges(
  pool: Pool,
  organizationId: string,
): Promise<LegalChange[]> {
  await ensureLegalChangeSeed(pool);
  const { rows } = await pool.query(
    `select id, title, description, legal_basis, source_name, source_url,
            effective_date::text as effective_date, applies_to, impact,
            origin, created_at
       from legal_changes
      where organization_id is null or organization_id = $1
      order by effective_date, created_at`,
    [organizationId],
  );
  return rows.map((row) => mapChange(row as Record<string, unknown>));
}

export async function createLegalChange(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    value: Omit<LegalChange, "id" | "createdAt" | "origin">;
  },
): Promise<LegalChange> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into legal_changes
         (organization_id, dedupe_key, title, description, legal_basis,
          source_name, source_url, effective_date, applies_to, impact,
          origin, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'manual', $11)
       returning id, title, description, legal_basis, source_name,
                 source_url, effective_date::text as effective_date,
                 applies_to, impact, origin, created_at`,
      [
        input.organizationId,
        `manual:${input.value.effectiveDate}:${input.value.title}`,
        input.value.title,
        input.value.description,
        input.value.legalBasis,
        input.value.sourceName,
        input.value.sourceUrl,
        input.value.effectiveDate,
        JSON.stringify(input.value.appliesTo),
        input.value.impact,
        input.actorUserId,
      ],
    );
    const change = mapChange(rows[0] as Record<string, unknown>);
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "legal.change.create",
      subject: change.id ?? input.value.title,
      occurredAt: new Date().toISOString(),
      details: { effectiveDate: input.value.effectiveDate },
    });
    await client.query("commit");
    return change;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if (
      typeof error === "object" &&
      error !== null &&
      (error as { code?: string }).code === "23505"
    ) {
      throw new ScoutLegalError(
        409,
        "Zmiana prawna o tym tytule i dacie już istnieje w rejestrze organizacji.",
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function loadLegalObligations(
  pool: Pool,
  organizationId: string,
  asOf: string,
): Promise<{
  kind: OrganizationKind;
  taxRegime: TaxRegime;
  profile: LegalProfile;
  obligations: ReturnType<typeof legalObligations>;
}> {
  const org = await organizationContext(pool, organizationId);
  if (!org) throw new ScoutLegalError(404, "Nie znaleziono organizacji.");
  const profile = await getLegalProfile(pool, organizationId);
  return {
    kind: org.kind,
    taxRegime: org.taxRegime,
    profile,
    obligations: legalObligations({
      kind: org.kind,
      taxRegime: org.taxRegime,
      asOf,
      profile,
    }),
  };
}

/** LEGAL context for the agent runner (obligations, changes, doc flags). */
export async function loadLegalContext(
  pool: Pool,
  organizationId: string,
  asOf: string,
): Promise<LegalAgentContext> {
  const { kind, obligations } = await loadLegalObligations(
    pool,
    organizationId,
    asOf,
  );
  const [changes, documents] = await Promise.all([
    listLegalChanges(pool, organizationId),
    pool.query(
      `select d.id, d.evidence_id, d.kind, e.raw_text
         from documents d
         left join document_extractions e on e.document_id = d.id
        where d.organization_id = $1 and e.raw_text is not null
        order by d.received_at desc limit 100`,
      [organizationId],
    ),
  ]);
  const contracts = await pool
    .query(
      `select c.id, c.title, c.status,
              c.end_date::text as end_date,
              c.notice_deadline::text as notice_deadline,
              count(r.id) filter (where r.level = 'high') as high_risks
         from contracts c
         left join contract_risks r
           on r.contract_id = c.id and r.contract_version = c.version
        where c.organization_id = $1
          and c.status not in ('terminated', 'archived')
        group by c.id
        order by c.end_date nulls last limit 100`,
      [organizationId],
    )
    .catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const acts = await import("@/server/legal-identity/service")
    .then((m) => m.upcomingLegalActs(pool, organizationId))
    .catch(() => []);
  return {
    kind,
    obligations,
    changes,
    acts: acts.map((act) => ({
      id: act.id, title: act.title, stage: act.stage,
      entryIntoForceDate: act.entryIntoForceDate,
      sourceName: act.sourceName, sourceUrl: act.sourceUrl,
      displayAddress: act.displayAddress,
    })),
    contracts: contracts.rows.map((row) => ({
      id: row.id as string,
      title: row.title as string,
      status: row.status as string,
      endDate: (row.end_date as string | null) ?? null,
      noticeDeadline: (row.notice_deadline as string | null) ?? null,
      highRisks: Number(row.high_risks ?? 0),
    })),
    documentFlags: documentRiskFlags(
      documents.rows.map((row) => ({
        id: row.id as string,
        evidenceId: row.evidence_id as string,
        kind: row.kind as string,
        rawText: (row.raw_text as string | null) ?? null,
      })),
    ),
  };
}

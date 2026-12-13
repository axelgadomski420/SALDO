import type { Pool, PoolClient } from "pg";
import {
  previousWorkingDay,
  realizedFxDifference,
  type CurrencyCode,
} from "@/domain/currencies";
import { cachedFxRate } from "@/server/fx";

/**
 * Realized FX differences on payment (Etap V).
 *
 * Recorded when a human confirms a bank-transaction match against a
 * foreign-currency sales/purchase invoice and the payment is in the
 * invoice currency, so the settled original amount is known exactly
 * (partial payments included). Settlement rate: NBP table A average
 * announced on the last working day before the booking date — the same
 * convention as art. 31a VAT conversion, applied symmetrically.
 *
 * A PLN payment against a foreign invoice does not reveal the settled
 * original amount, so no difference is guessed from it; that case stays
 * a manual accounting decision (documented in docs/I18N_CURRENCIES.md).
 * Missing cached NBP rate also records nothing — never a substitute rate.
 *
 * The row is a proposal: posting happens through the normal accounting
 * proposal flow (human approval or Stage IV mandate), never silently.
 */
export async function recordFxDifferenceForMatch(
  client: PoolClient,
  organizationId: string,
  matchId: string,
): Promise<{ id: string; direction: string; differencePlnMinor: number } | null> {
  const { rows } = await client.query(
    `select m.sales_invoice_id, m.document_id, m.transaction_id,
            t.booking_date::text as booking_date, t.amount_minor,
            t.currency as tx_currency,
            i.currency as sales_currency, i.fx_rate_micro as sales_fx,
            p.currency as purchase_currency, p.fx_rate_micro as purchase_fx
       from transaction_matches m
       join bank_transactions t on t.id = m.transaction_id
       left join sales_invoices i on i.id = m.sales_invoice_id
       left join purchase_invoice_data p on p.document_id = m.document_id
      where m.id = $1 and m.organization_id = $2`,
    [matchId, organizationId],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;

  const isSales = row.sales_invoice_id !== null;
  const currency = (isSales ? row.sales_currency : row.purchase_currency) as
    | string
    | null;
  const bookedRateMicro = (isSales ? row.sales_fx : row.purchase_fx) as
    | string
    | number
    | null;
  const txCurrency = row.tx_currency as string;
  if (
    !currency ||
    currency === "PLN" ||
    txCurrency !== currency ||
    bookedRateMicro === null
  ) {
    return null;
  }

  const amountMinor = Math.abs(Number(row.amount_minor));
  if (amountMinor === 0) return null;
  const rateDate = previousWorkingDay(row.booking_date as string);
  const settlement = await cachedFxRate(
    client as unknown as Pool,
    currency as CurrencyCode,
    rateDate,
  );
  if (!settlement) return null;

  const diff = realizedFxDifference({
    kind: isSales ? "receivable" : "payable",
    currency: currency as CurrencyCode,
    amountMinor,
    bookedRateMicro: Number(bookedRateMicro),
    settlementRateMicro: settlement.rateMicro,
  });

  const { rows: inserted } = await client.query(
    `insert into fx_differences
       (organization_id, source_kind, source_id, transaction_id, currency,
        amount_minor, booked_rate_micro, settlement_rate_micro,
        booked_pln_minor, settled_pln_minor, difference_pln_minor,
        direction, debit_account, credit_account, status)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'proposed')
     on conflict (organization_id, source_kind, source_id, transaction_id)
       do nothing
     returning id`,
    [
      organizationId,
      isSales ? "sales" : "purchase",
      isSales ? row.sales_invoice_id : row.document_id,
      row.transaction_id,
      currency,
      amountMinor,
      Number(bookedRateMicro),
      settlement.rateMicro,
      diff.bookedPlnMinor,
      diff.settledPlnMinor,
      diff.differencePlnMinor,
      diff.direction,
      diff.proposal?.debitAccount ?? "130",
      diff.proposal?.creditAccount ?? "750",
    ],
  );
  const id = (inserted[0] as { id: string } | undefined)?.id;
  if (!id) return null;
  return { id, direction: diff.direction, differencePlnMinor: diff.differencePlnMinor };
}

export async function listFxDifferences(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select f.id, f.source_kind, f.source_id, f.transaction_id, f.currency,
            f.amount_minor, f.booked_rate_micro, f.settlement_rate_micro,
            f.booked_pln_minor, f.settled_pln_minor,
            f.difference_pln_minor, f.direction, f.debit_account,
            f.credit_account, f.status, f.created_at,
            t.booking_date::text as booking_date
       from fx_differences f
       join bank_transactions t on t.id = f.transaction_id
      where f.organization_id = $1
      order by f.created_at desc limit 100`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id,
    sourceKind: row.source_kind,
    sourceId: row.source_id,
    transactionId: row.transaction_id,
    bookingDate: row.booking_date,
    currency: row.currency,
    amountMinor: Number(row.amount_minor),
    bookedRate: Number(row.booked_rate_micro) / 1_000_000,
    settlementRate: Number(row.settlement_rate_micro) / 1_000_000,
    bookedPlnMinor: Number(row.booked_pln_minor),
    settledPlnMinor: Number(row.settled_pln_minor),
    differencePlnMinor: Number(row.difference_pln_minor),
    direction: row.direction,
    debitAccount: row.debit_account,
    creditAccount: row.credit_account,
    status: row.status,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  }));
}

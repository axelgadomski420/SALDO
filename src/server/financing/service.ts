import type { Pool, PoolClient } from "pg";
import {
  FACTORING_TARIFFS,
  INSURANCE_PRODUCTS,
  LOAN_TARIFFS,
  factoringSuggestion,
  type OverdueReceivableSummary,
} from "@/domain/financing";
import { seedAccounts } from "@/server/accounting/service";
import { appendAudit } from "@/server/audit";

/**
 * SALDO FINANCING service.
 *
 * Kalkulator jest obliczeniowo czysty (src/domain/financing.ts) — ten
 * serwis dokłada wyłącznie: listę prawdziwych należności organizacji
 * (saldo otwarte = brutto − potwierdzone dopasowania bankowe −
 * alokacje wpłat windykacyjnych, ta sama definicja co w COLLECTIONS),
 * zapis kliknięcia przekierowania (audyt, bez kwot i danych faktur)
 * oraz rejestrację faktycznie poniesionego kosztu finansowania jako
 * PROPOZYCJI dekretacji. SALDO niczego nie wysyła do dostawców i nie
 * składa wniosków w imieniu klienta.
 */

export class FinancingError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface ReceivableOption {
  readonly invoiceId: string;
  readonly number: string;
  readonly buyerName: string;
  readonly grossMinor: number;
  readonly openMinor: number;
  readonly issueDate: string;
  readonly dueDate: string;
  readonly daysToDue: number;
  readonly overdueDays: number;
}

function diffDays(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

export async function listReceivables(
  pool: Pool,
  organizationId: string,
  today: string,
): Promise<ReceivableOption[]> {
  const { rows } = await pool.query(
    `select i.id, i.number, i.buyer_name,
            i.gross_minor,
            i.issue_date::text as issue_date,
            coalesce(i.payment_due_date, i.issue_date + 14)::text as due_date,
            coalesce((select sum(t.amount_minor)
                        from transaction_matches m
                        join bank_transactions t on t.id = m.transaction_id
                       where m.organization_id = i.organization_id
                         and m.sales_invoice_id = i.id
                         and m.status = 'confirmed' and t.amount_minor > 0), 0)
              as bank_paid_minor,
            coalesce((select sum((p.allocation->>'principalMinor')::bigint)
                        from collection_payments p
                       where p.sales_invoice_id = i.id), 0)
              as principal_allocated_minor
       from sales_invoices i
      where i.organization_id = $1
        and i.document_type in ('invoice', 'settlement')
        and i.status in ('sent', 'accepted', 'imported', 'issued_offline')
      order by due_date asc, i.number asc
      limit 200`,
    [organizationId],
  );
  const result: ReceivableOption[] = [];
  for (const row of rows as Record<string, unknown>[]) {
    const grossMinor = Number(row.gross_minor);
    const openMinor =
      grossMinor - Number(row.bank_paid_minor) - Number(row.principal_allocated_minor);
    if (openMinor <= 0) continue;
    const dueDate = row.due_date as string;
    const daysToDue = diffDays(today, dueDate);
    result.push({
      invoiceId: row.id as string,
      number: row.number as string,
      buyerName: row.buyer_name as string,
      grossMinor,
      openMinor,
      issueDate: row.issue_date as string,
      dueDate,
      daysToDue,
      overdueDays: daysToDue < 0 ? -daysToDue : 0,
    });
  }
  return result;
}

export function summarizeOverdue(
  receivables: readonly ReceivableOption[],
): OverdueReceivableSummary {
  const overdue = receivables.filter((r) => r.overdueDays > 0);
  return {
    overdueCount: overdue.length,
    overdueOpenMinor: overdue.reduce((acc, r) => acc + r.openMinor, 0),
    maxOverdueDays: overdue.reduce((acc, r) => Math.max(acc, r.overdueDays), 0),
  };
}

const KNOWN_PROVIDERS: ReadonlyMap<string, "factoring" | "loan" | "insurance"> =
  new Map([
    ...FACTORING_TARIFFS.map(
      (t) => [t.providerId, "factoring"] as const,
    ),
    ...LOAN_TARIFFS.map((t) => [t.providerId, "loan"] as const),
    ...INSURANCE_PRODUCTS.flatMap((p) =>
      p.providers.map((provider) => [provider.name, "insurance"] as const),
    ),
    ["Rankomat (porównywarka)", "insurance"] as const,
  ]);

async function audit(
  client: PoolClient,
  organizationId: string,
  userId: string,
  action: string,
  subject: string,
  details: Record<string, string> = {},
): Promise<void> {
  await appendAudit(client, {
    organizationId,
    actor: `user:${userId}`,
    action,
    subject,
    details,
    occurredAt: new Date().toISOString(),
  });
}

/**
 * Zapis kliknięcia „Przejdź do dostawcy”. Zapisujemy wyłącznie fakt
 * kliknięcia (dostawca i rodzaj produktu) — bez kwot i danych faktur.
 */
export async function recordRedirectClick(
  pool: Pool,
  input: {
    organizationId: string;
    userId: string;
    providerId: string;
    productKind: string;
  },
): Promise<{ recorded: true }> {
  const expectedKind = KNOWN_PROVIDERS.get(input.providerId);
  if (!expectedKind || expectedKind !== input.productKind) {
    throw new FinancingError(422, "Nieznany dostawca lub rodzaj produktu.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into financing_redirect_clicks
         (organization_id, user_id, provider_id, product_kind)
       values ($1, $2, $3, $4)`,
      [input.organizationId, input.userId, input.providerId, input.productKind],
    );
    await audit(
      client,
      input.organizationId,
      input.userId,
      "financing.redirect_click",
      `provider:${input.providerId}`,
      { productKind: input.productKind },
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  return { recorded: true };
}

/**
 * Rejestracja faktycznie poniesionego kosztu finansowania (po fakcie,
 * z dokumentu użytkownika) jako propozycji dekretacji:
 * Wn 751 Koszty finansowe / Ma 130 Rachunek bankowy. Propozycja —
 * zatwierdza człowiek w silniku dekretacji; SALDO nie księguje samo.
 * Organizacja bez pełnej księgowości (brak kont 751/130 w planie)
 * dostaje jawną odmowę zamiast fałszywej propozycji.
 */
export async function recordFinancingCost(
  pool: Pool,
  input: {
    organizationId: string;
    userId: string;
    providerLabel: string;
    productKind: "factoring" | "loan";
    amountMinor: number;
    costDate: string;
  },
): Promise<{ proposalCreated: boolean }> {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new FinancingError(422, "Kwota kosztu musi być dodatnia (w groszach).");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.costDate)) {
    throw new FinancingError(422, "Podaj datę kosztu (YYYY-MM-DD).");
  }
  const providerLabel = input.providerLabel.trim().slice(0, 120);
  if (!providerLabel) {
    throw new FinancingError(422, "Podaj nazwę dostawcy finansowania.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    // Plan kont zakłada się idempotentnie przy pierwszym użyciu
    // księgowości — moduł finansowania robi to samo przed sprawdzeniem.
    await seedAccounts(client, input.organizationId);
    const { rows: accountRows } = await client.query(
      `select code from accounts where organization_id = $1 and code in ('751', '130')`,
      [input.organizationId],
    );
    const codes = new Set(accountRows.map((r) => r.code as string));
    if (!codes.has("751") || !codes.has("130")) {
      throw new FinancingError(
        422,
        "Organizacja nie prowadzi pełnej księgowości z kontami 751/130 — propozycja dekretacji kosztu finansowania jest niedostępna. Koszt ujmij w ewidencji właściwej dla Twojego reżimu (np. KPiR) poza tym modułem.",
      );
    }
    const { rows: idRows } = await client.query(
      `select gen_random_uuid()::text as id`,
    );
    const recordId = idRows[0].id as string;
    const lines = [
      { accountCode: "751", debitMinor: input.amountMinor, creditMinor: 0 },
      { accountCode: "130", debitMinor: 0, creditMinor: input.amountMinor },
    ];
    const result = await client.query(
      `insert into posting_proposals
         (organization_id, source_type, source_id, source_key, period,
          entry_date, description, lines, justification, evidence, confidence,
          counterparty_key, counterparty_label, cost_account_code)
       values ($1, 'financing-cost', $2, $3, $4, $5, $6, $7, $8, '[]'::jsonb, 0.9,
               null, $9, '751')
       on conflict (organization_id, source_key)
         where status in ('proposed', 'approved', 'posted') do nothing`,
      [
        input.organizationId,
        recordId,
        `financing-cost:${recordId}`,
        input.costDate.slice(0, 7),
        input.costDate,
        `Koszt finansowania (${input.productKind === "factoring" ? "faktoring" : "pożyczka"}) — ${providerLabel}`,
        JSON.stringify(lines),
        "Koszt zarejestrowany ręcznie przez użytkownika w module finansowania na podstawie dokumentu dostawcy. Propozycja — wymaga zatwierdzenia człowieka.",
        providerLabel,
      ],
    );
    await audit(
      client,
      input.organizationId,
      input.userId,
      "financing.cost_recorded",
      `financing-cost:${recordId}`,
      {
        productKind: input.productKind,
        amountMinor: String(input.amountMinor),
        proposalCreated: String((result.rowCount ?? 0) > 0),
      },
    );
    await client.query("commit");
    return { proposalCreated: (result.rowCount ?? 0) > 0 };
  } catch (error) {
    await client.query("rollback");
    if (error instanceof FinancingError) throw error;
    throw error;
  } finally {
    client.release();
  }
}

export function suggestionFor(receivables: readonly ReceivableOption[]) {
  return factoringSuggestion(summarizeOverdue(receivables));
}

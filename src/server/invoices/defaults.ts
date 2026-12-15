import type { Pool } from "pg";
import {
  suggestInvoiceDefaults,
  type InvoiceDefaultsSuggestion,
} from "@/domain/simplicity";

/**
 * Autofill formularza faktury (PRZEGLĄD UPRASZCZAJĄCY, migracja 0060).
 *
 * Formularz wypełnia się sam tym, co SALDO już wie — bez ukrytej
 * magii: każda wartość wraca z nazwanym źródłem i liczbą obserwacji,
 * UI pokazuje źródło przy polu, a użytkownik może wszystko zmienić.
 *
 * Źródła:
 *  - termin płatności i waluta nabywcy: karta kontrahenta w CRM
 *    (payment_terms_days — dane jawne) oraz historia faktur
 *    sprzedażowych tego NIP (mediana terminów, waluta dominująca),
 *    liczona w src/domain/simplicity.ts;
 *  - adres sprzedawcy: dane organizacji (address_line1/2), które
 *    dziś użytkownik przepisywał ręcznie do każdej faktury.
 * Brak danych = puste sugestie (null), nigdy zgadywanie.
 */

export interface InvoiceDefaults {
  readonly buyerNip: string;
  readonly suggestion: InvoiceDefaultsSuggestion;
  readonly sellerAddress: {
    readonly line1: string | null;
    readonly line2: string | null;
    readonly source: "organization";
  } | null;
}

export async function getInvoiceDefaults(
  pool: Pool,
  organizationId: string,
  buyerNipRaw: string,
): Promise<InvoiceDefaults> {
  const buyerNip = buyerNipRaw.replace(/[\s-]/g, "");
  const [crm, history, org] = await Promise.all([
    pool.query(
      `select payment_terms_days from counterparties
        where organization_id = $1 and nip = $2
        order by updated_at desc limit 1`,
      [organizationId, buyerNip],
    ),
    pool.query(
      `select issue_date::text as issue_date,
              payment_due_date::text as payment_due_date,
              currency
         from sales_invoices
        where organization_id = $1 and buyer_nip = $2
        order by issue_date desc
        limit 200`,
      [organizationId, buyerNip],
    ),
    pool.query(
      `select address_line1, address_line2
         from organizations where id = $1`,
      [organizationId],
    ),
  ]);
  const crmRow = crm.rows[0] as { payment_terms_days: number | null } | undefined;
  const suggestion = suggestInvoiceDefaults({
    crmPaymentTermsDays: crmRow?.payment_terms_days ?? null,
    history: (history.rows as {
      issue_date: string;
      payment_due_date: string | null;
      currency: string;
    }[]).map((row) => ({
      issueDate: row.issue_date,
      paymentDueDate: row.payment_due_date,
      currency: row.currency,
    })),
  });
  const orgRow = org.rows[0] as
    | { address_line1: string | null; address_line2: string | null }
    | undefined;
  const line1 = orgRow?.address_line1 ?? null;
  const line2 = orgRow?.address_line2 ?? null;
  return {
    buyerNip,
    suggestion,
    sellerAddress:
      line1 || line2
        ? { line1, line2, source: "organization" as const }
        : null,
  };
}

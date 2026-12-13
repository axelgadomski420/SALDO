import type { Pool, PoolClient } from "pg";
import {
  generateFa3Xml,
  sendDecision,
  statusFromKsefCode,
  type InvoiceTotals,
  type SalesInvoiceInput,
  type SalesInvoiceStatus,
  type VatRate,
} from "@/domain/invoices";
import { normalizeCurrency } from "@/domain/currencies";
import { appendAudit } from "@/server/audit";
import { convertInvoiceForVat } from "@/server/fx";
import { isUniqueViolation } from "@/server/db";
import { storeXmlDocument } from "@/server/documents/ingest";
import {
  KsefClient,
  KsefError,
  type SessionInvoiceStatus,
} from "@/server/ksef/client";
import { getConnection } from "@/server/ksef/connections";
import { credentialKey, decryptCredential } from "@/server/ksef/credentials";

export class InvoiceError extends Error {
  readonly status: number;
  readonly code: string | null;
  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface SalesInvoiceRow {
  id: string;
  organization_id: string;
  number: string;
  seller_name: string;
  seller_nip: string | null;
  seller_address_line1: string | null;
  seller_address_line2: string | null;
  buyer_name: string;
  buyer_nip: string | null;
  buyer_address_line1: string | null;
  buyer_address_line2: string | null;
  issue_date: string;
  sale_date: string | null;
  payment_due_date: string | null;
  currency: string;
  fx_rate_micro: string | number | null;
  fx_rate_date: string | null;
  fx_table_no: string | null;
  base_net_minor: string | number | null;
  base_vat_minor: string | number | null;
  base_gross_minor: string | number | null;
  exemption_basis: string | null;
  net_minor: string | number;
  vat_minor: string | number;
  gross_minor: string | number;
  status: SalesInvoiceStatus;
  ksef_number: string | null;
  ksef_session_reference: string | null;
  ksef_invoice_reference: string | null;
  ksef_status_code: number | null;
  ksef_status_description: string | null;
  xml_document_id: string | null;
  source: string;
  import_document_id: string | null;
  upo_document_id: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface SalesInvoiceLineRow {
  ordinal: number;
  name: string;
  unit: string | null;
  quantity_milli: string | number;
  unit_net_minor: string | number;
  vat_rate: VatRate;
  net_minor: string | number;
  vat_minor: string | number;
  gross_minor: string | number;
}

const INVOICE_COLUMNS = `id, organization_id, number, seller_name, seller_nip,
  seller_address_line1, seller_address_line2, buyer_name, buyer_nip,
  buyer_address_line1, buyer_address_line2,
  issue_date::text as issue_date, sale_date::text as sale_date,
  payment_due_date::text as payment_due_date, currency,
  fx_rate_micro, fx_rate_date::text as fx_rate_date, fx_table_no,
  base_net_minor, base_vat_minor, base_gross_minor,
  exemption_basis, net_minor, vat_minor, gross_minor, status, source,
  import_document_id, ksef_number,
  ksef_session_reference, ksef_invoice_reference, ksef_status_code,
  ksef_status_description, xml_document_id, upo_document_id, last_error,
  created_at, updated_at`;

export function invoiceView(
  row: SalesInvoiceRow,
  lines: readonly SalesInvoiceLineRow[] = [],
) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    number: row.number,
    sellerName: row.seller_name,
    sellerNip: row.seller_nip,
    buyerName: row.buyer_name,
    buyerNip: row.buyer_nip,
    issueDate: row.issue_date,
    saleDate: row.sale_date,
    paymentDueDate: row.payment_due_date,
    currency: row.currency,
    fxRateMicro: row.fx_rate_micro === null ? null : Number(row.fx_rate_micro),
    fxRate: row.fx_rate_micro === null ? null : Number(row.fx_rate_micro) / 1_000_000,
    fxRateDate: row.fx_rate_date,
    fxTableNo: row.fx_table_no,
    baseCurrency: "PLN",
    baseNetMinor: row.base_net_minor === null ? null : Number(row.base_net_minor),
    baseVatMinor: row.base_vat_minor === null ? null : Number(row.base_vat_minor),
    baseGrossMinor: row.base_gross_minor === null ? null : Number(row.base_gross_minor),
    netMinor: Number(row.net_minor),
    vatMinor: Number(row.vat_minor),
    grossMinor: Number(row.gross_minor),
    status: row.status,
    source: row.source,
    importDocumentId: row.import_document_id,
    ksefNumber: row.ksef_number,
    ksefSessionReference: row.ksef_session_reference,
    ksefInvoiceReference: row.ksef_invoice_reference,
    ksefStatusCode: row.ksef_status_code,
    ksefStatusDescription: row.ksef_status_description,
    xmlDocumentId: row.xml_document_id,
    upoDocumentId: row.upo_document_id,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lines: lines.map((line) => ({
      ordinal: line.ordinal,
      name: line.name,
      unit: line.unit,
      quantityMilli: Number(line.quantity_milli),
      unitNetMinor: Number(line.unit_net_minor),
      vatRate: line.vat_rate,
      netMinor: Number(line.net_minor),
      vatMinor: Number(line.vat_minor),
      grossMinor: Number(line.gross_minor),
    })),
  };
}

export async function getInvoice(
  pool: Pool,
  organizationId: string,
  invoiceId: string,
): Promise<{ row: SalesInvoiceRow; lines: SalesInvoiceLineRow[] } | null> {
  const { rows } = await pool.query(
    `select ${INVOICE_COLUMNS} from sales_invoices
      where organization_id = $1 and id = $2`,
    [organizationId, invoiceId],
  );
  const row = rows[0] as SalesInvoiceRow | undefined;
  if (!row) return null;
  const lineResult = await pool.query(
    `select ordinal, name, unit, quantity_milli, unit_net_minor, vat_rate,
            net_minor, vat_minor, gross_minor
       from sales_invoice_lines where invoice_id = $1 order by ordinal`,
    [invoiceId],
  );
  return { row, lines: lineResult.rows as SalesInvoiceLineRow[] };
}

export async function listInvoices(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select ${INVOICE_COLUMNS} from sales_invoices
      where organization_id = $1 order by created_at desc limit 100`,
    [organizationId],
  );
  return (rows as SalesInvoiceRow[]).map((row) => invoiceView(row));
}

/**
 * Create a draft with the next own number for the issue year. An advisory
 * lock per organization+year serializes numbering; the unique indexes are
 * the backstop.
 */
export async function createInvoice(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    invoice: SalesInvoiceInput;
    totals: InvoiceTotals;
  },
): Promise<SalesInvoiceRow> {
  const { organizationId, invoice, totals } = input;
  const issueYear = Number(invoice.issueDate.slice(0, 4));
  const currency = normalizeCurrency(invoice.currency ?? "PLN");
  if (!currency) throw new InvoiceError(400, "Obsługiwane waluty: PLN, EUR, USD.");
  const fx = await convertInvoiceForVat(pool, {
    currency,
    issueDate: invoice.issueDate,
    taxPointDate: invoice.saleDate,
    netMinor: totals.netMinor,
    vatMinor: totals.vatMinor,
    grossMinor: totals.grossMinor,
  });
  if (!fx.ok) {
    throw new InvoiceError(
      422,
      `Brak kursu NBP dla waluty ${fx.currency} z dnia ${fx.rateDate}. Odśwież kursy NBP (SCOUT) albo poczekaj na publikację tabeli — SALDO nie zgaduje kursu.`,
      "error.fxRateMissing",
    );
  }
  const conversion = fx.conversion;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock(hashtext($1))", [
        `invoice-numbering:${organizationId}:${issueYear}`,
      ]);
      const { rows: maxRows } = await client.query(
        `select coalesce(max(sequence), 0) as max_sequence
           from sales_invoices
          where organization_id = $1 and issue_year = $2`,
        [organizationId, issueYear],
      );
      const sequence =
        Number((maxRows[0] as { max_sequence: string | number }).max_sequence) + 1;
      const number = `FV/${issueYear}/${sequence}`;
      const { rows } = await client.query(
        `insert into sales_invoices
           (organization_id, number, issue_year, sequence, seller_name,
            seller_nip, seller_address_line1, seller_address_line2, buyer_name,
            buyer_nip, buyer_address_line1, buyer_address_line2, issue_date,
            sale_date, payment_due_date, currency, fx_rate_micro,
            fx_rate_date, fx_table_no, base_net_minor, base_vat_minor,
            base_gross_minor, exemption_basis, net_minor, vat_minor,
            gross_minor, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)
         returning ${INVOICE_COLUMNS}`,
        [
          organizationId,
          number,
          issueYear,
          sequence,
          invoice.sellerName,
          invoice.sellerNip,
          invoice.sellerAddressLine1,
          invoice.sellerAddressLine2,
          invoice.buyerName,
          invoice.buyerNip,
          invoice.buyerAddressLine1,
          invoice.buyerAddressLine2,
          invoice.issueDate,
          invoice.saleDate,
          invoice.paymentDueDate,
          currency,
          conversion.rateMicro,
          conversion.rateDate,
          conversion.tableNo,
          conversion.netPlnMinor,
          conversion.vatPlnMinor,
          conversion.grossPlnMinor,
          invoice.exemptionBasis,
          totals.netMinor,
          totals.vatMinor,
          totals.grossMinor,
          input.actorUserId,
        ],
      );
      const row = rows[0] as SalesInvoiceRow;
      for (const [index, line] of totals.lines.entries()) {
        await client.query(
          `insert into sales_invoice_lines
             (invoice_id, organization_id, ordinal, name, unit, quantity_milli,
              unit_net_minor, vat_rate, net_minor, vat_minor, gross_minor)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            row.id,
            organizationId,
            index + 1,
            line.name,
            line.unit,
            line.quantityMilli,
            line.unitNetMinor,
            line.vatRate,
            line.netMinor,
            line.vatMinor,
            line.grossMinor,
          ],
        );
      }
      await appendAudit(client, {
        organizationId,
        actor: input.actorUserId,
        action: "invoice.created",
        subject: row.id,
        occurredAt: new Date().toISOString(),
        details: {
          number,
          grossMinor: String(totals.grossMinor),
          buyerNip: invoice.buyerNip ?? "",
        },
      });
      await client.query("commit");
      return row;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      if (isUniqueViolation(error) && attempt < 4) continue;
      throw error;
    } finally {
      client.release();
    }
  }
  throw new InvoiceError(409, "Nie udało się nadać numeru faktury. Spróbuj ponownie.");
}

function rowToInput(
  row: SalesInvoiceRow,
  lines: readonly SalesInvoiceLineRow[],
): SalesInvoiceInput & { number: string } {
  return {
    number: row.number,
    sellerName: row.seller_name,
    sellerNip: row.seller_nip ?? "",
    sellerAddressLine1: row.seller_address_line1 ?? "",
    sellerAddressLine2: row.seller_address_line2,
    buyerName: row.buyer_name,
    buyerNip: row.buyer_nip,
    buyerAddressLine1: row.buyer_address_line1,
    buyerAddressLine2: row.buyer_address_line2,
    issueDate: row.issue_date,
    saleDate: row.sale_date,
    paymentDueDate: row.payment_due_date,
    currency: normalizeCurrency(row.currency) ?? "PLN",
    fxRateMicro: row.fx_rate_micro === null ? null : Number(row.fx_rate_micro),
    exemptionBasis: row.exemption_basis,
    lines: lines.map((line) => ({
      name: line.name,
      unit: line.unit,
      quantityMilli: Number(line.quantity_milli),
      unitNetMinor: Number(line.unit_net_minor),
      vatRate: line.vat_rate,
    })),
  };
}

async function auditStatus(
  client: PoolClient,
  input: {
    organizationId: string;
    actorUserId: string;
    invoiceId: string;
    action: string;
    details: Record<string, string>;
  },
): Promise<void> {
  await appendAudit(client, {
    organizationId: input.organizationId,
    actor: input.actorUserId,
    action: input.action,
    subject: input.invoiceId,
    occurredAt: new Date().toISOString(),
    details: input.details,
  });
}

async function updateInvoice(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    invoiceId: string;
    action: string;
    setSql: string;
    params: unknown[];
    details: Record<string, string>;
  },
): Promise<SalesInvoiceRow> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update sales_invoices set ${input.setSql}, updated_at = now()
        where organization_id = $1 and id = $2
        returning ${INVOICE_COLUMNS}`,
      [input.organizationId, input.invoiceId, ...input.params],
    );
    const row = rows[0] as SalesInvoiceRow;
    await auditStatus(client, input);
    await client.query("commit");
    return row;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function authenticatedClient(
  pool: Pool,
  organizationId: string,
): Promise<{ client: KsefClient; accessToken: string }> {
  const connection = await getConnection(pool, organizationId);
  if (!connection || connection.status !== "connected") {
    throw new InvoiceError(
      409,
      "KSeF nie jest połączony dla tej organizacji. Najpierw podłącz token KSeF z uprawnieniem InvoiceWrite.",
    );
  }
  const token = decryptCredential(connection.encrypted_token, credentialKey());
  const client = new KsefClient({ environment: connection.environment });
  const accessToken = await client.authenticate(connection.nip, token);
  return { client, accessToken };
}

const STATUS_POLL_ATTEMPTS = 10;
const STATUS_POLL_DELAY_MS = 1500;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Apply a KSeF status to the invoice; on acceptance also fetch and store
 * the UPO through the document pipeline. Every transition is audited.
 */
async function applyKsefStatus(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    invoice: SalesInvoiceRow;
    status: SessionInvoiceStatus;
    client: KsefClient;
    accessToken: string;
  },
): Promise<SalesInvoiceRow> {
  const { organizationId, actorUserId, invoice, status } = input;
  const mapped = statusFromKsefCode(status.status.code);
  const ksefNumber =
    status.ksefNumber ??
    status.status.extensions?.originalKsefNumber ??
    invoice.ksef_number;
  let row = await updateInvoice(pool, {
    organizationId,
    actorUserId,
    invoiceId: invoice.id,
    action: "invoice.ksef_status",
    setSql: `status = $3, ksef_number = $4, ksef_status_code = $5,
             ksef_status_description = $6, last_error = $7`,
    params: [
      mapped,
      ksefNumber,
      status.status.code,
      status.status.description,
      mapped === "rejected" || mapped === "needs_reconciliation"
        ? [status.status.description, ...(status.status.details ?? [])]
            .filter(Boolean)
            .join(" ")
        : null,
    ],
    details: {
      number: invoice.number,
      from: invoice.status,
      to: mapped,
      ksefStatusCode: String(status.status.code),
      ksefNumber: ksefNumber ?? "",
    },
  });

  if (
    mapped === "accepted" &&
    !row.upo_document_id &&
    row.ksef_session_reference &&
    row.ksef_invoice_reference
  ) {
    try {
      const upo = await input.client.downloadInvoiceUpo(
        input.accessToken,
        row.ksef_session_reference,
        row.ksef_invoice_reference,
      );
      const stored = await storeXmlDocument(pool, {
        organizationId,
        actorUserId,
        kind: "ksef-upo",
        source: "ksef-upo",
        filename: `upo-${row.ksef_number ?? row.number}.xml`,
        xml: upo,
        auditAction: "document.received",
        auditDetails: {
          invoiceId: row.id,
          invoiceNumber: row.number,
          ksefNumber: row.ksef_number ?? "",
        },
      });
      row = await updateInvoice(pool, {
        organizationId,
        actorUserId,
        invoiceId: row.id,
        action: "invoice.upo_stored",
        setSql: "upo_document_id = $3",
        params: [stored.id],
        details: {
          number: row.number,
          upoEvidenceId: stored.evidenceId,
          ksefNumber: row.ksef_number ?? "",
        },
      });
    } catch (error) {
      // The invoice is accepted; a missing UPO is recoverable via
      // refresh-status and must not downgrade the invoice status.
      row = await updateInvoice(pool, {
        organizationId,
        actorUserId,
        invoiceId: row.id,
        action: "invoice.upo_pending",
        setSql: "last_error = $3",
        params: [
          `Faktura przyjęta przez KSeF, ale nie udało się pobrać UPO: ${
            error instanceof Error ? error.message : "nieznany błąd"
          } Odśwież status, aby spróbować ponownie.`,
        ],
        details: { number: row.number, ksefNumber: row.ksef_number ?? "" },
      });
    }
  }
  return row;
}

/**
 * Send one invoice to KSeF in an interactive session.
 *
 * Safety contract: the invoice is claimed (status 'sending') and its XML
 * stored BEFORE any KSeF call; the session and invoice references are
 * persisted as soon as KSeF returns them. An ambiguous submission outcome
 * (network failure / 5xx after the send request) marks the invoice
 * needs_reconciliation — it is never resent automatically. Re-calling
 * send for an accepted or in-flight invoice returns the current state.
 */
export async function sendInvoiceToKsef(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; invoiceId: string },
): Promise<SalesInvoiceRow> {
  const { organizationId, actorUserId, invoiceId } = input;
  const found = await getInvoice(pool, organizationId, invoiceId);
  if (!found) throw new InvoiceError(404, "Nie znaleziono faktury.");
  const decision = sendDecision(found.row.status);
  if (decision.action === "already-accepted" || decision.action === "in-flight") {
    return found.row;
  }
  if (decision.action === "blocked") {
    throw new InvoiceError(409, decision.reason);
  }

  // Authenticate first: a broken connection must not strand the invoice
  // in 'sending' before anything was submitted.
  const { client, accessToken } = await authenticatedClient(pool, organizationId);

  const xml = new TextEncoder().encode(
    generateFa3Xml(rowToInput(found.row, found.lines), new Date()),
  );
  const xmlDocument = await storeXmlDocument(pool, {
    organizationId,
    actorUserId,
    kind: "sales-invoice-xml",
    source: "saldo",
    filename: `${found.row.number.replaceAll("/", "-")}.xml`,
    xml,
    auditAction: "document.received",
    auditDetails: { invoiceId, invoiceNumber: found.row.number },
  });

  // Claim: only one concurrent caller may move draft/error → sending.
  const claimClient = await pool.connect();
  let claimed: SalesInvoiceRow | null = null;
  try {
    await claimClient.query("begin");
    const { rows } = await claimClient.query(
      `update sales_invoices
          set status = 'sending', xml_document_id = $3, last_error = null,
              ksef_session_reference = null, ksef_invoice_reference = null,
              updated_at = now()
        where organization_id = $1 and id = $2 and status in ('draft', 'error')
        returning ${INVOICE_COLUMNS}`,
      [organizationId, invoiceId, xmlDocument.id],
    );
    claimed = (rows[0] as SalesInvoiceRow | undefined) ?? null;
    if (claimed) {
      await auditStatus(claimClient, {
        organizationId,
        actorUserId,
        invoiceId,
        action: "invoice.send_started",
        details: {
          number: claimed.number,
          xmlEvidenceId: xmlDocument.evidenceId,
          xmlSha256: xmlDocument.sha256,
        },
      });
    }
    await claimClient.query("commit");
  } catch (error) {
    await claimClient.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    claimClient.release();
  }
  if (!claimed) {
    const current = await getInvoice(pool, organizationId, invoiceId);
    if (!current) throw new InvoiceError(404, "Nie znaleziono faktury.");
    return current.row; // another caller claimed it; do not send twice
  }

  let row = claimed;
  let submitted = false;
  try {
    const session = await client.openOnlineSession(accessToken);
    row = await updateInvoice(pool, {
      organizationId,
      actorUserId,
      invoiceId,
      action: "invoice.ksef_session_opened",
      setSql: "ksef_session_reference = $3",
      params: [session.referenceNumber],
      details: { number: row.number, sessionReference: session.referenceNumber },
    });

    submitted = true; // from here the outcome may be ambiguous
    const { invoiceReferenceNumber } = await client.sendInvoice(
      accessToken,
      session,
      xml,
    );
    row = await updateInvoice(pool, {
      organizationId,
      actorUserId,
      invoiceId,
      action: "invoice.sent",
      setSql: "status = 'sent', ksef_invoice_reference = $3",
      params: [invoiceReferenceNumber],
      details: {
        number: row.number,
        sessionReference: session.referenceNumber,
        invoiceReference: invoiceReferenceNumber,
      },
    });

    await client
      .closeOnlineSession(accessToken, session.referenceNumber)
      .catch(() => undefined); // session UPO is collective; invoice UPO is per-invoice

    for (let attempt = 0; attempt < STATUS_POLL_ATTEMPTS; attempt += 1) {
      const status = await client.getInvoiceStatus(
        accessToken,
        session.referenceNumber,
        invoiceReferenceNumber,
      );
      row = await applyKsefStatus(pool, {
        organizationId,
        actorUserId,
        invoice: row,
        status,
        client,
        accessToken,
      });
      if (row.status !== "sent") break;
      if (attempt < STATUS_POLL_ATTEMPTS - 1) await sleep(STATUS_POLL_DELAY_MS);
    }
    return row;
  } catch (error) {
    const ambiguous =
      submitted &&
      error instanceof KsefError &&
      (error.code === "ksef_unreachable" || error.status >= 500);
    const message =
      error instanceof Error ? error.message : "Nieznany błąd wysyłki do KSeF.";
    await updateInvoice(pool, {
      organizationId,
      actorUserId,
      invoiceId,
      action: ambiguous ? "invoice.needs_reconciliation" : "invoice.send_failed",
      setSql: "status = $3, last_error = $4",
      params: [ambiguous ? "needs_reconciliation" : "error", message],
      details: { number: row.number, error: message },
    }).catch(() => undefined);
    if (error instanceof KsefError || error instanceof InvoiceError) throw error;
    throw new InvoiceError(502, message);
  }
}

/** Reconcile an in-flight or ambiguous invoice with KSeF by reference. */
export async function refreshInvoiceStatus(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; invoiceId: string },
): Promise<SalesInvoiceRow> {
  const { organizationId, actorUserId, invoiceId } = input;
  const found = await getInvoice(pool, organizationId, invoiceId);
  if (!found) throw new InvoiceError(404, "Nie znaleziono faktury.");
  const { row } = found;
  if (row.status === "accepted" && row.upo_document_id) return row;
  if (!row.ksef_session_reference || !row.ksef_invoice_reference) {
    throw new InvoiceError(
      409,
      "Faktura nie ma referencji KSeF — nie była jeszcze wysłana albo wynik wysyłki jest niejednoznaczny i wymaga ręcznego uzgodnienia w KSeF.",
    );
  }
  const { client, accessToken } = await authenticatedClient(pool, organizationId);
  const status = await client.getInvoiceStatus(
    accessToken,
    row.ksef_session_reference,
    row.ksef_invoice_reference,
  );
  return applyKsefStatus(pool, {
    organizationId,
    actorUserId,
    invoice: row,
    status,
    client,
    accessToken,
  });
}

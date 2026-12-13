import type { Pool, PoolClient } from "pg";
import {
  parseCsv,
  validateImportRows,
  type ImportField,
  type ImportKind,
  type ImportedInvoiceRow,
} from "@/domain/onboarding";
import { appendAudit } from "@/server/audit";
import { storeDocumentBytes } from "@/server/documents/ingest";
import { purchaseFxFields } from "@/server/fx";
import { OnboardingError } from "./service.ts";

/**
 * Historical invoice CSV import (P0-13).
 *
 * Preview and import share the pure validation in domain/onboarding.
 * The import file itself goes through the document pipeline first, so
 * every imported row cites a real Evidence ID. Modes:
 *  - all-or-nothing: any row error or duplicate aborts the whole import
 *    (the file document stays as evidence of the attempt);
 *  - partial: valid rows import, errors/duplicates are reported per row.
 * Duplicates are detected against the database (sales: number;
 * purchase: seller NIP/name + number) and inside the file.
 * Imported sales invoices keep their original number and status
 * 'imported' — never claimed as KSeF-accepted. Purchase rows become
 * per-row evidence documents (canonical one-row CSV) feeding
 * purchase_invoice_data, so tax/accounting/banking see them like any
 * confirmed purchase invoice.
 */

export const MAX_IMPORT_ROWS = 5000;

export interface ImportPreview {
  readonly kind: ImportKind;
  readonly headers: readonly string[];
  readonly delimiter: string;
  readonly mapping: Partial<Record<ImportField, number>>;
  readonly missingColumns: readonly ImportField[];
  readonly rowsTotal: number;
  readonly rowsValid: number;
  readonly rowsError: number;
  readonly duplicatesInFile: readonly { line: number; number: string }[];
  readonly duplicatesExisting: readonly { line: number; number: string }[];
  readonly errors: readonly { line: number; errors: readonly string[] }[];
  readonly sample: readonly ImportedInvoiceRow[];
}

export interface ImportReport extends ImportPreview {
  readonly importId: string;
  readonly mode: "all-or-nothing" | "partial";
  readonly documentId: string;
  readonly evidenceId: string;
  readonly documentDuplicate: boolean;
  readonly rowsImported: number;
  readonly rowsSkippedDuplicate: number;
}

function decodeCsv(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Polish accounting exports are still often windows-1250.
    return new TextDecoder("windows-1250").decode(bytes);
  }
}

async function existingKeys(
  pool: Pool | PoolClient,
  organizationId: string,
  kind: ImportKind,
): Promise<Set<string>> {
  if (kind === "sales") {
    const { rows } = await pool.query(
      "select number from sales_invoices where organization_id = $1",
      [organizationId],
    );
    return new Set(
      (rows as { number: string }[]).map(
        (r) => `sales:${r.number.toLowerCase()}`,
      ),
    );
  }
  const { rows } = await pool.query(
    `select seller_nip, seller_name, invoice_number
       from purchase_invoice_data
      where organization_id = $1 and extraction_status = 'extracted'
        and invoice_number is not null`,
    [organizationId],
  );
  return new Set(
    (
      rows as {
        seller_nip: string | null;
        seller_name: string | null;
        invoice_number: string;
      }[]
    ).map(
      (r) =>
        `purchase:${r.seller_nip ?? (r.seller_name ?? "").toLowerCase()}:${r.invoice_number.toLowerCase()}`,
    ),
  );
}

async function analyze(
  pool: Pool,
  organizationId: string,
  kind: ImportKind,
  bytes: Uint8Array,
  explicitMapping: Partial<Record<ImportField, string>>,
) {
  const table = parseCsv(decodeCsv(bytes));
  if (table.headers.length === 0) {
    throw new OnboardingError(400, "Plik CSV jest pusty albo nie ma nagłówka.");
  }
  if (table.rows.length > MAX_IMPORT_ROWS) {
    throw new OnboardingError(
      413,
      `Plik ma ${table.rows.length} wierszy — import historyczny przyjmuje najwyżej ${MAX_IMPORT_ROWS} wierszy naraz. Podziel plik na części.`,
    );
  }
  const validation = validateImportRows(table, kind, explicitMapping);
  const existing = await existingKeys(pool, organizationId, kind);
  const duplicatesExisting = validation.valid
    .filter((row) => existing.has(row.dedupeKey))
    .map((row) => ({ line: row.line, number: row.number }));
  const importable = validation.valid.filter(
    (row) => !existing.has(row.dedupeKey),
  );
  const preview: ImportPreview = {
    kind,
    headers: table.headers,
    delimiter: table.delimiter,
    mapping: validation.mapping,
    missingColumns: validation.missingColumns,
    rowsTotal: table.rows.length,
    rowsValid: importable.length,
    rowsError: validation.errors.length,
    duplicatesInFile: validation.duplicatesInFile,
    duplicatesExisting,
    errors: validation.errors.slice(0, 100),
    sample: importable.slice(0, 10),
  };
  return { table, validation, importable, duplicatesExisting, preview };
}

export async function previewInvoiceImport(
  pool: Pool,
  input: {
    organizationId: string;
    kind: ImportKind;
    bytes: Uint8Array;
    mapping?: Partial<Record<ImportField, string>>;
  },
): Promise<ImportPreview> {
  const { preview } = await analyze(
    pool,
    input.organizationId,
    input.kind,
    input.bytes,
    input.mapping ?? {},
  );
  return preview;
}

/**
 * Per-row evidence document: the parsed row in SALDO's canonical CSV
 * layout (the original import file is retained separately with its own
 * Evidence ID, so nothing from the source is lost).
 */
function canonicalRowCsv(row: ImportedInvoiceRow): Uint8Array {
  const escape = (value: string) =>
    /["\n\r;]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  const amount = (minor: number) =>
    `${minor < 0 ? "-" : ""}${Math.trunc(Math.abs(minor) / 100)},${String(Math.abs(minor % 100)).padStart(2, "0")}`;
  const headers = [
    "numer", "data wystawienia", "data sprzedazy", "termin platnosci",
    "kontrahent", "nip", "netto", "vat", "brutto", "stawka vat", "opis",
  ];
  const cells = [
    row.number, row.issueDate, row.saleDate ?? "", row.dueDate ?? "",
    row.counterpartyName, row.counterpartyNip ?? "",
    amount(row.netMinor), amount(row.vatMinor), amount(row.grossMinor),
    row.vatRate, row.description ?? "",
  ];
  const text = `${headers.join(";")}\n${cells.map(escape).join(";")}\n`;
  return new TextEncoder().encode(text);
}

async function insertSalesRow(
  client: PoolClient,
  input: {
    organizationId: string;
    actorUserId: string;
    importDocumentId: string;
    organization: { legal_name: string; nip: string | null; address_line1: string | null; address_line2: string | null };
    row: ImportedInvoiceRow;
  },
): Promise<void> {
  const { row } = input;
  const fx = await purchaseFxFields(client as unknown as Pool, {
    currency: row.currency, issueDate: row.issueDate, saleDate: row.saleDate,
    netMinor: row.netMinor, vatMinor: row.vatMinor, grossMinor: row.grossMinor,
  });
  const { rows } = await client.query(
    `insert into sales_invoices
       (organization_id, number, issue_year, sequence, seller_name,
        seller_nip, seller_address_line1, seller_address_line2, buyer_name,
        buyer_nip, issue_date, sale_date, payment_due_date, currency,
        fx_rate_micro, fx_rate_date, fx_table_no, base_net_minor,
        base_vat_minor, base_gross_minor, net_minor,
        vat_minor, gross_minor, status, source, import_document_id,
        created_by)
     values ($1,$2,$3,null,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
             $17,$18,$19,$20,$21,$22,'imported','csv-import',$23,$24)
     returning id`,
    [
      input.organizationId,
      row.number,
      Number(row.issueDate.slice(0, 4)),
      input.organization.legal_name,
      input.organization.nip,
      input.organization.address_line1,
      input.organization.address_line2,
      row.counterpartyName,
      row.counterpartyNip,
      row.issueDate,
      row.saleDate,
      row.dueDate,
      row.currency,
      fx.fxRateMicro,
      fx.fxRateDate,
      fx.fxTableNo,
      fx.baseNetMinor,
      fx.baseVatMinor,
      fx.baseGrossMinor,
      row.netMinor,
      row.vatMinor,
      row.grossMinor,
      input.importDocumentId,
      input.actorUserId,
    ],
  );
  const invoiceId = (rows[0] as { id: string }).id;
  await client.query(
    `insert into sales_invoice_lines
       (invoice_id, organization_id, ordinal, name, unit, quantity_milli,
        unit_net_minor, vat_rate, net_minor, vat_minor, gross_minor)
     values ($1,$2,1,$3,null,1000,$4,$5,$4,$6,$7)`,
    [
      invoiceId,
      input.organizationId,
      row.description ?? "Pozycja z importu historycznego",
      row.netMinor,
      row.vatRate,
      row.vatMinor,
      row.grossMinor,
    ],
  );
}

export async function importInvoicesCsv(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    kind: ImportKind;
    mode: "all-or-nothing" | "partial";
    filename: string;
    bytes: Uint8Array;
    mapping?: Partial<Record<ImportField, string>>;
  },
): Promise<ImportReport> {
  const { table, validation, importable, duplicatesExisting, preview } =
    await analyze(
      pool,
      input.organizationId,
      input.kind,
      input.bytes,
      input.mapping ?? {},
    );

  // The import file is evidence even when the import is aborted
  // (all-or-nothing with errors): Evidence ID, dedupe, audit.
  const document = await storeDocumentBytes(pool, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    kind: `invoice-import-${input.kind}`,
    source: "csv-import",
    filename: input.filename,
    bytes: input.bytes,
    auditAction: "onboarding.import_file_received",
    auditDetails: { kind: input.kind, mode: input.mode },
  });

  if (validation.missingColumns.length > 0) {
    throw new OnboardingError(
      400,
      "W pliku brakuje wymaganych kolumn. Zmapuj kolumny ręcznie albo użyj szablonu z nagłówkami: numer;data wystawienia;kontrahent;nip;netto;vat;brutto.",
      { missingColumns: validation.missingColumns, headers: table.headers },
    );
  }

  const duplicateCount =
    validation.duplicatesInFile.length + duplicatesExisting.length;
  if (
    input.mode === "all-or-nothing" &&
    (validation.errors.length > 0 || duplicateCount > 0)
  ) {
    throw new OnboardingError(
      422,
      `Import wstrzymany (tryb „wszystko albo nic”): ${validation.errors.length} wierszy z błędami, ${duplicateCount} duplikatów. Popraw plik albo wybierz tryb częściowy.`,
      { preview, evidenceId: document.evidenceId },
    );
  }
  if (importable.length === 0) {
    throw new OnboardingError(
      422,
      "Żaden wiersz nie nadaje się do importu (błędy lub same duplikaty). Zobacz raport podglądu.",
      { preview, evidenceId: document.evidenceId },
    );
  }

  const { rows: orgRows } = await pool.query(
    `select legal_name, nip, address_line1, address_line2
       from organizations where id = $1`,
    [input.organizationId],
  );
  const organization = orgRows[0] as {
    legal_name: string;
    nip: string | null;
    address_line1: string | null;
    address_line2: string | null;
  };

  // Purchase rows each get a per-row evidence document BEFORE the
  // transaction (storage writes are not transactional; a failed import
  // leaves evidence documents, never half-written invoice data).
  const purchaseDocuments = new Map<number, { id: string; evidenceId: string }>();
  if (input.kind === "purchase") {
    for (const row of importable) {
      const stored = await storeDocumentBytes(pool, {
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
        kind: "purchase-invoice-import-row",
        source: "csv-import",
        filename: `faktura-zakupowa-${row.number}.csv`,
        bytes: canonicalRowCsv(row),
        auditAction: "onboarding.purchase_row_received",
        auditDetails: {
          importDocumentId: document.id,
          invoiceNumber: row.number,
        },
      });
      purchaseDocuments.set(row.line, {
        id: stored.id,
        evidenceId: stored.evidenceId,
      });
    }
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    // Serialize imports per organization+kind, then re-check duplicates
    // inside the transaction (concurrent imports cannot double-insert).
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `invoice-import:${input.organizationId}:${input.kind}`,
    ]);
    const existingNow = await existingKeys(client, input.organizationId, input.kind);
    const toInsert = importable.filter((row) => !existingNow.has(row.dedupeKey));
    const racedDuplicates = importable.length - toInsert.length;
    if (input.mode === "all-or-nothing" && racedDuplicates > 0) {
      throw new OnboardingError(
        409,
        "Równoległy import dodał te same faktury — import wstrzymany, aby nie utworzyć duplikatów.",
      );
    }

    for (const row of toInsert) {
      if (input.kind === "sales") {
        await insertSalesRow(client, {
          organizationId: input.organizationId,
          actorUserId: input.actorUserId,
          importDocumentId: document.id,
          organization,
          row,
        });
      } else {
        const doc = purchaseDocuments.get(row.line);
        if (!doc) continue;
        const fx = await purchaseFxFields(client as unknown as Pool, {
          currency: row.currency, issueDate: row.issueDate, saleDate: row.saleDate,
          netMinor: row.netMinor, vatMinor: row.vatMinor, grossMinor: row.grossMinor,
        });
        await client.query(
          `insert into purchase_invoice_data
             (document_id, organization_id, seller_name, seller_nip,
              buyer_name, buyer_nip, invoice_number, issue_date, sale_date,
              currency, fx_rate_micro, fx_rate_date, fx_table_no,
              base_net_minor, base_vat_minor, base_gross_minor,
              net_minor, vat_minor, gross_minor, vat_breakdown,
              extraction_status, extraction_error, parser_version)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
                   $17,$18,$19,$20,'extracted',null,'csv-import-1')
           on conflict (document_id) do nothing`,
          [
            doc.id,
            input.organizationId,
            row.counterpartyName,
            row.counterpartyNip,
            organization.legal_name,
            organization.nip,
            row.number,
            row.issueDate,
            row.saleDate,
            row.currency,
            fx.fxRateMicro,
            fx.fxRateDate,
            fx.fxTableNo,
            fx.baseNetMinor,
            fx.baseVatMinor,
            fx.baseGrossMinor,
            row.netMinor,
            row.vatMinor,
            row.grossMinor,
            JSON.stringify({
              [row.vatRate]: { netMinor: row.netMinor, vatMinor: row.vatMinor },
            }),
          ],
        );
      }
    }

    const rowsSkippedDuplicate = duplicateCount + racedDuplicates;
    const { rows: importRows } = await client.query(
      `insert into onboarding_imports
         (organization_id, kind, mode, document_id, original_filename,
          rows_total, rows_imported, rows_skipped_duplicate, rows_error,
          mapping, errors, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       returning id`,
      [
        input.organizationId,
        input.kind,
        input.mode,
        document.id,
        input.filename.slice(0, 255),
        table.rows.length,
        toInsert.length,
        rowsSkippedDuplicate,
        validation.errors.length,
        JSON.stringify(preview.mapping),
        JSON.stringify(validation.errors.slice(0, 100)),
        input.actorUserId,
      ],
    );
    const importId = (importRows[0] as { id: string }).id;
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "onboarding.invoices_imported",
      subject: document.evidenceId,
      occurredAt: new Date().toISOString(),
      details: {
        kind: input.kind,
        mode: input.mode,
        rowsImported: String(toInsert.length),
        rowsSkippedDuplicate: String(rowsSkippedDuplicate),
        rowsError: String(validation.errors.length),
      },
    });
    await client.query("commit");

    return {
      ...preview,
      importId,
      mode: input.mode,
      documentId: document.id,
      evidenceId: document.evidenceId,
      documentDuplicate: document.duplicate,
      rowsImported: toInsert.length,
      rowsSkippedDuplicate,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if (
      typeof error === "object" &&
      error !== null &&
      (error as { code?: string }).code === "23505"
    ) {
      throw new OnboardingError(
        409,
        "Import wstrzymany: równoległy zapis utworzył fakturę o tym samym numerze. Odśwież podgląd i spróbuj ponownie.",
        { evidenceId: document.evidenceId },
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

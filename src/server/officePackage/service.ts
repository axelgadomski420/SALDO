import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  buildMonthManifest,
  safePackagePath,
  type MonthPackageManifest,
} from "../../domain/lumenPlus.ts";
import { createZip, type ZipEntry } from "../../domain/privacy.ts";
import { warsawWallToUtc } from "../../domain/scheduler.ts";
import { appendAudit } from "../audit.ts";
import { getDocumentStorage } from "../documents/storage.ts";
import { getInvoice, invoiceXml } from "../invoices.ts";

/**
 * MONTH PACKAGE (LUMEN+, migracja 0058): one-click export of a
 * client's month for the accounting office — sales invoices (FA(3)
 * XML + register), purchase register, bank transactions, the
 * period's uploaded documents and the tax-obligation summary, as a
 * single ZIP with a manifest (file list + SHA-256 checksums).
 *
 * Only the chosen organization's data is read — every query is
 * scoped by organization_id and the caller must hold an office role
 * (owner/admin/accountant) in that organization. The export is
 * written to the audit log. Files that cannot be read from storage
 * are listed in the manifest's `missing` note — never silently
 * dropped, never replaced with invented content.
 */

export class OfficePackageError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "OfficePackageError";
    this.status = status;
  }
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[";\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function csv(rows: readonly (readonly unknown[])[]): Buffer {
  return Buffer.from(
    rows.map((row) => row.map(csvCell).join(";")).join("\n") + "\n",
    "utf8",
  );
}

function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function zl(minor: unknown): string {
  if (minor === null || minor === undefined) return "";
  return (Number(minor) / 100).toFixed(2).replace(".", ",");
}

export interface MonthPackageResult {
  readonly zip: Buffer;
  readonly filename: string;
  readonly manifest: MonthPackageManifest & {
    readonly missing: readonly string[];
  };
}

export async function buildMonthPackage(
  pool: Pool,
  input: { organizationId: string; userId: string; period: string },
): Promise<MonthPackageResult> {
  if (!/^\d{4}-\d{2}$/.test(input.period)) {
    throw new OfficePackageError(400, "Okres musi mieć format RRRR-MM.");
  }
  const { rows: membership } = await pool.query(
    `select m.role, o.legal_name
       from memberships m join organizations o on o.id = m.organization_id
      where m.organization_id = $1 and m.user_id = $2
        and m.role in ('owner', 'admin', 'accountant')`,
    [input.organizationId, input.userId],
  );
  const member = membership[0] as Record<string, unknown> | undefined;
  if (!member) {
    throw new OfficePackageError(
      403,
      "Paczka miesiąca wymaga roli właściciela, administratora albo księgowego w tej organizacji.",
    );
  }
  const orgName = member.legal_name as string;
  const orgId = input.organizationId;
  const period = input.period;
  const entries: ZipEntry[] = [];
  const missing: string[] = [];
  const push = (path: string, data: Uint8Array) => {
    entries.push({ name: safePackagePath(path), data });
  };

  /* ------------------------- sales invoices ------------------------ */
  const { rows: sales } = await pool.query(
    `select id, number, issue_date::text as issue_date, buyer_name,
            net_minor, vat_minor, gross_minor, status, ksef_number
       from sales_invoices
      where organization_id = $1
        and to_char(issue_date, 'YYYY-MM') = $2
        and status <> 'rejected'
      order by issue_date, number`,
    [orgId, period],
  );
  push(
    "faktury-sprzedazy/rejestr-sprzedazy.csv",
    csv([
      ["numer", "data_wystawienia", "nabywca", "netto", "vat", "brutto", "status", "numer_ksef"],
      ...(sales as Record<string, unknown>[]).map((row) => [
        row.number, row.issue_date, row.buyer_name, zl(row.net_minor),
        zl(row.vat_minor), zl(row.gross_minor), row.status,
        row.ksef_number ?? "",
      ]),
    ]),
  );
  for (const row of sales as Record<string, unknown>[]) {
    try {
      const found = await getInvoice(pool, orgId, row.id as string);
      if (!found) continue;
      const xml = invoiceXml(found.row, found.lines, new Date());
      push(
        `faktury-sprzedazy/${String(row.number).replaceAll("/", "-")}.xml`,
        new TextEncoder().encode(xml),
      );
    } catch {
      missing.push(`faktury-sprzedazy/${String(row.number).replaceAll("/", "-")}.xml`);
    }
  }

  /* ------------------------ purchase register ---------------------- */
  const { rows: purchases } = await pool.query(
    `select invoice_number, issue_date::text as issue_date, seller_name,
            seller_nip, net_minor, vat_minor, gross_minor, currency
       from purchase_invoice_data
      where organization_id = $1
        and to_char(issue_date, 'YYYY-MM') = $2
      order by issue_date, invoice_number`,
    [orgId, period],
  );
  push(
    "faktury-zakupu/rejestr-zakupu.csv",
    csv([
      ["numer", "data_wystawienia", "sprzedawca", "nip", "netto", "vat", "brutto", "waluta"],
      ...(purchases as Record<string, unknown>[]).map((row) => [
        row.invoice_number, row.issue_date, row.seller_name, row.seller_nip,
        zl(row.net_minor), zl(row.vat_minor), zl(row.gross_minor),
        row.currency ?? "PLN",
      ]),
    ]),
  );

  /* ------------------------- bank statement ------------------------ */
  const { rows: transactions } = await pool.query(
    `select booking_date::text as booking_date, amount_minor, currency,
            counterparty_name, counterparty_account_masked, title, category
       from bank_transactions
      where organization_id = $1
        and to_char(booking_date, 'YYYY-MM') = $2
      order by booking_date, created_at`,
    [orgId, period],
  );
  push(
    "wyciagi/transakcje-bankowe.csv",
    csv([
      ["data_ksiegowania", "kwota", "waluta", "kontrahent", "rachunek", "tytul", "kategoria"],
      ...(transactions as Record<string, unknown>[]).map((row) => [
        row.booking_date, zl(row.amount_minor), row.currency,
        row.counterparty_name ?? "", row.counterparty_account_masked ?? "",
        row.title ?? "", row.category ?? "",
      ]),
    ]),
  );

  /* ---------------------------- documents -------------------------- */
  // Miesiąc warszawski jako przedział chwil UTC liczony po stronie
  // aplikacji — przenośne między PostgreSQL a D1 (port D1); wcześniej
  // to_char(received_at at time zone 'Europe/Warsaw', 'YYYY-MM').
  const [periodYear, periodMonth] = period.split("-").map(Number);
  const monthStart = warsawWallToUtc(periodYear, periodMonth, 1, 0, 0);
  const monthEnd = warsawWallToUtc(
    periodMonth === 12 ? periodYear + 1 : periodYear,
    periodMonth === 12 ? 1 : periodMonth + 1,
    1,
    0,
    0,
  );
  const { rows: documents } = await pool.query(
    `select id, evidence_id, original_filename, storage_key, kind, received_at
       from documents
      where organization_id = $1
        and received_at >= $2 and received_at < $3
        and status <> 'rejected'
      order by received_at`,
    [orgId, monthStart.toISOString(), monthEnd.toISOString()],
  );
  const storage = getDocumentStorage();
  for (const row of documents as Record<string, unknown>[]) {
    const filename =
      (row.original_filename as string | null) ??
      `${row.evidence_id as string}`;
    const path = `dokumenty/${row.evidence_id as string}-${filename}`;
    try {
      const bytes = await storage.get(row.storage_key as string);
      push(path, bytes);
    } catch {
      missing.push(path);
    }
  }

  /* --------------------------- settlements ------------------------- */
  const { rows: obligations } = await pool.query(
    `select kind, period, estimated_amount_minor, due_date::text as due_date,
            statutory_due_date::text as statutory_due_date, status, title
       from tax_obligations
      where organization_id = $1 and period = $2
      order by due_date, kind`,
    [orgId, period],
  );
  push(
    "rozliczenia/obowiazki-podatkowe.csv",
    csv([
      ["rodzaj", "okres", "tytul", "kwota_szacunkowa", "termin", "termin_ustawowy", "status"],
      ...(obligations as Record<string, unknown>[]).map((row) => [
        row.kind, row.period, row.title, zl(row.estimated_amount_minor),
        row.due_date, row.statutory_due_date, row.status,
      ]),
    ]),
  );

  /* ---------------------------- manifest --------------------------- */
  const generatedAt = new Date().toISOString();
  const manifestBase = buildMonthManifest({
    organizationId: orgId,
    organizationName: orgName,
    period,
    generatedAt,
    entries: entries.map((entry) => ({
      path: entry.name,
      sizeBytes: entry.data.length,
      sha256: sha256(entry.data),
    })),
  });
  const manifest = { ...manifestBase, missing };
  const allEntries: ZipEntry[] = [
    ...entries,
    {
      name: "manifest.json",
      data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
    },
  ];
  const zip = createZip(allEntries, new Date());

  const client: PoolClient = await pool.connect();
  try {
    await client.query("begin");
    await appendAudit(client, {
      organizationId: orgId,
      actor: input.userId,
      action: "office_package.exported",
      subject: orgId,
      occurredAt: generatedAt,
      details: {
        period,
        fileCount: String(manifest.fileCount),
        totalBytes: String(manifest.totalBytes),
        missing: String(missing.length),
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
    zip,
    filename: `saldo-paczka-${period}.zip`,
    manifest,
  };
}

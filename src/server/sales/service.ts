import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  computeInvoice,
  type InvoiceLineInput,
  type VatRate,
} from "@/domain/invoices";
import { formatMoney } from "@/domain/money";
import {
  availableMilli,
  backlogNetMinor,
  checkMargins,
  computeOffer,
  deriveOrderStatus,
  offerAnalytics,
  offerEditable,
  offerExpiredOn,
  resolvePrice,
  validateOfferLines,
  type MarginMode,
  type OfferLineInput,
  type OfferStatus,
  type PriceListEntry,
} from "@/domain/sales";
import { appendAudit } from "@/server/audit";
import { sendAuthEmail } from "@/server/auth/email";
import { recordMovement } from "@/server/inventory/service";
import {
  createAdvanceInvoice,
  createInvoice,
  invoiceView,
} from "@/server/invoices";

/**
 * SALDO SALES service — offers (OFE), price lists, sales orders.
 *
 * Offers are commercial documents: they never enter VAT registers.
 * The public acceptance link carries a random token; only its SHA-256
 * hash is stored, it expires with the offer validity, and acceptance
 * records evidence (time, IP, user agent, declared name/e-mail).
 * Editing a sent/viewed offer snapshots the previous version, bumps
 * the version, invalidates the token and returns to draft — a client
 * can never accept content different from what was sent.
 *
 * Orders extend sales_orders (ZAM, migration 0018): the same rows
 * carry ZAL/ROZ advance invoices. Reservations promise stock without
 * moving it (available = on hand - active reservations); partial WZ
 * goes through the inventory movement engine (FIFO/average + COGS
 * proposal), partial invoices through the invoice engine, so VAT and
 * stock stay consistent with the rest of SALDO.
 */

export class SalesError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Queryable = Pool | PoolClient;
const today = () => new Date().toISOString().slice(0, 10);
const dateText = (v: unknown): string | null =>
  v === null || v === undefined
    ? null
    : v instanceof Date
      ? v.toISOString().slice(0, 10)
      : String(v).slice(0, 10);
const tsText = (v: unknown): string | null =>
  v === null || v === undefined ? null : new Date(v as string).toISOString();
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const addDays = (date: string, days: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const tokenHash = (token: string) =>
  createHash("sha256").update(token).digest("hex");

/* -------------------------------- settings -------------------------------- */

export interface SalesSettings {
  minMarginBps: number;
  marginMode: MarginMode;
  offerValidityDays: number;
  reminderDaysBefore: number;
}

const DEFAULT_SETTINGS: SalesSettings = {
  minMarginBps: 0,
  marginMode: "warn",
  offerValidityDays: 14,
  reminderDaysBefore: 3,
};

export async function getSalesSettings(
  db: Queryable,
  organizationId: string,
): Promise<SalesSettings> {
  const { rows } = await db.query(
    `select min_margin_bps, margin_mode, offer_validity_days,
            reminder_days_before
       from sales_settings where organization_id = $1`,
    [organizationId],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return { ...DEFAULT_SETTINGS };
  return {
    minMarginBps: Number(row.min_margin_bps),
    marginMode: row.margin_mode as MarginMode,
    offerValidityDays: Number(row.offer_validity_days),
    reminderDaysBefore: Number(row.reminder_days_before),
  };
}

export async function updateSalesSettings(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: Partial<SalesSettings>,
): Promise<SalesSettings> {
  const current = await getSalesSettings(pool, organizationId);
  const next: SalesSettings = {
    minMarginBps: input.minMarginBps ?? current.minMarginBps,
    marginMode: input.marginMode === "block" ? "block" : "warn",
    offerValidityDays: input.offerValidityDays ?? current.offerValidityDays,
    reminderDaysBefore: input.reminderDaysBefore ?? current.reminderDaysBefore,
  };
  if (
    !Number.isSafeInteger(next.minMarginBps) ||
    next.minMarginBps < 0 || next.minMarginBps > 10000 ||
    !Number.isSafeInteger(next.offerValidityDays) ||
    next.offerValidityDays < 1 || next.offerValidityDays > 365 ||
    !Number.isSafeInteger(next.reminderDaysBefore) ||
    next.reminderDaysBefore < 0 || next.reminderDaysBefore > 90
  ) {
    throw new SalesError(422, "Sprawdź ustawienia sprzedaży: marża 0–100%, ważność oferty 1–365 dni, przypomnienie 0–90 dni.");
  }
  await pool.query(
    `insert into sales_settings
       (organization_id, min_margin_bps, margin_mode, offer_validity_days,
        reminder_days_before, updated_by)
     values ($1,$2,$3,$4,$5,$6)
     on conflict (organization_id) do update set
       min_margin_bps = excluded.min_margin_bps,
       margin_mode = excluded.margin_mode,
       offer_validity_days = excluded.offer_validity_days,
       reminder_days_before = excluded.reminder_days_before,
       updated_by = excluded.updated_by, updated_at = now()`,
    [organizationId, next.minMarginBps, next.marginMode,
     next.offerValidityDays, next.reminderDaysBefore, actorUserId],
  );
  return next;
}

/* ------------------------------- price lists ------------------------------ */

export async function createPriceList(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: { name: string; segment?: string | null; currency?: string },
) {
  const name = input.name?.trim().slice(0, 160);
  if (!name) throw new SalesError(422, "Podaj nazwę cennika.");
  const currency = (input.currency ?? "PLN").toUpperCase();
  if (!["PLN", "EUR", "USD"].includes(currency)) {
    throw new SalesError(422, "Obsługiwane waluty: PLN, EUR, USD.");
  }
  const { rows } = await pool.query(
    `insert into price_lists (organization_id, name, segment, currency, created_by)
     values ($1,$2,$3,$4,$5) returning id`,
    [organizationId, name, input.segment?.trim() || null, currency, actorUserId],
  );
  return { id: rows[0].id as string, name, segment: input.segment?.trim() || null, currency };
}

export async function addPriceListItem(
  pool: Pool,
  organizationId: string,
  input: {
    priceListId: string;
    productId: string;
    unitNetMinor: number;
    minQuantityMilli?: number;
    validFrom?: string | null;
    validTo?: string | null;
  },
) {
  if (!Number.isSafeInteger(input.unitNetMinor) || input.unitNetMinor < 0) {
    throw new SalesError(422, "Cena cennikowa nie może być ujemna.");
  }
  const minQuantityMilli = input.minQuantityMilli ?? 0;
  if (!Number.isSafeInteger(minQuantityMilli) || minQuantityMilli < 0) {
    throw new SalesError(422, "Próg ilościowy cennika nie może być ujemny.");
  }
  if (input.validFrom && input.validTo && input.validTo < input.validFrom) {
    throw new SalesError(422, "Koniec promocji nie może być przed jej początkiem.");
  }
  const { rows: lists } = await pool.query(
    `select id from price_lists where organization_id = $1 and id = $2`,
    [organizationId, input.priceListId],
  );
  if (!lists[0]) throw new SalesError(404, "Nie znaleziono cennika.");
  const { rows: products } = await pool.query(
    `select id from products where organization_id = $1 and id = $2`,
    [organizationId, input.productId],
  );
  if (!products[0]) throw new SalesError(404, "Nie znaleziono produktu.");
  const { rows } = await pool.query(
    `insert into price_list_items
       (organization_id, price_list_id, product_id, unit_net_minor,
        min_quantity_milli, valid_from, valid_to)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [organizationId, input.priceListId, input.productId, input.unitNetMinor,
     minQuantityMilli, input.validFrom || null, input.validTo || null],
  );
  return { id: rows[0].id as string };
}

async function priceEntries(
  db: Queryable,
  organizationId: string,
): Promise<PriceListEntry[]> {
  const { rows } = await db.query(
    `select i.price_list_id, i.product_id, l.segment, l.currency,
            i.unit_net_minor, i.min_quantity_milli,
            i.valid_from::text as valid_from, i.valid_to::text as valid_to,
            l.active
       from price_list_items i
       join price_lists l on l.id = i.price_list_id
      where i.organization_id = $1`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    priceListId: row.price_list_id as string,
    productId: row.product_id as string,
    segment: (row.segment as string | null) ?? null,
    currency: row.currency as string,
    unitNetMinor: Number(row.unit_net_minor),
    minQuantityMilli: Number(row.min_quantity_milli),
    validFrom: dateText(row.valid_from),
    validTo: dateText(row.valid_to),
    active: Boolean(row.active),
  }));
}

/* ------------------------------ line resolving ----------------------------- */

export interface SalesLineInput {
  productId?: string | null;
  name?: string;
  unit?: string | null;
  quantityMilli: number;
  /** Omit to resolve from price lists / product card. */
  unitNetMinor?: number | null;
  vatRate?: string;
  discountBps?: number;
}

interface ResolvedLine extends OfferLineInput {
  priceSource: string;
}

async function resolveLines(
  db: Queryable,
  organizationId: string,
  input: {
    lines: readonly SalesLineInput[];
    currency: string;
    segment: string | null;
    onDate: string;
  },
): Promise<ResolvedLine[]> {
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new SalesError(422, "Dodaj co najmniej jedną pozycję.");
  }
  const entries = await priceEntries(db, organizationId);
  const resolved: ResolvedLine[] = [];
  for (const line of input.lines) {
    let name = line.name?.trim() ?? "";
    let unit = line.unit ?? null;
    let vatRate = (line.vatRate ?? "23") as VatRate;
    let unitNetMinor = line.unitNetMinor ?? null;
    let unitCostMinor: number | null = null;
    let priceSource = "ręczna";
    if (line.productId) {
      const { rows } = await db.query(
        `select p.name, p.unit, p.vat_rate, p.sale_price_net_minor,
                coalesce(sum(b.quantity_milli), 0) as qty,
                coalesce(sum(b.value_minor), 0) as value
           from products p
           left join stock_balances b
             on b.organization_id = p.organization_id and b.product_id = p.id
          where p.organization_id = $1 and p.id = $2
          group by p.id`,
        [organizationId, line.productId],
      );
      const product = rows[0] as Record<string, unknown> | undefined;
      if (!product) throw new SalesError(404, "Nie znaleziono produktu z pozycji.");
      name = name || (product.name as string);
      unit = unit ?? (product.unit as string);
      if (!line.vatRate) vatRate = product.vat_rate as VatRate;
      const qty = Number(product.qty);
      const value = Number(product.value);
      unitCostMinor = qty > 0 ? Math.round((value * 1000) / qty) : null;
      if (unitNetMinor === null) {
        const price = resolvePrice(entries, {
          productId: line.productId,
          segment: input.segment,
          currency: input.currency,
          quantityMilli: line.quantityMilli,
          onDate: input.onDate,
        });
        if (price) {
          unitNetMinor = price.unitNetMinor;
          priceSource = price.promotional
            ? "cennik (promocja)"
            : price.segmentSpecific
              ? "cennik segmentu"
              : "cennik";
          if (price.minQuantityMilli > 0) priceSource += ", próg ilościowy";
        } else if (input.currency === "PLN") {
          unitNetMinor = Number(product.sale_price_net_minor);
          priceSource = "karta produktu";
        } else {
          throw new SalesError(
            422,
            `Brak ceny w walucie ${input.currency} dla pozycji „${name}” — dodaj cennik w tej walucie albo podaj cenę ręcznie. SALDO nie przelicza cen kursem zgadywanym.`,
          );
        }
      }
    }
    if (unitNetMinor === null) {
      throw new SalesError(422, `Podaj cenę netto pozycji „${name || "?"}”.`);
    }
    resolved.push({
      productId: line.productId ?? null,
      name,
      unit,
      quantityMilli: line.quantityMilli,
      unitNetMinor,
      vatRate,
      discountBps: line.discountBps ?? 0,
      unitCostMinor,
      priceSource,
    });
  }
  return resolved;
}

function marginGuard(
  totals: ReturnType<typeof computeOffer>,
  settings: SalesSettings,
): { warnings: { name: string; marginBps: number; minMarginBps: number }[] } {
  if (settings.minMarginBps <= 0) return { warnings: [] };
  const checks = checkMargins(totals.lines, settings.minMarginBps)
    .filter((c) => c.belowMinimum);
  const warnings = checks.map((c) => ({
    name: c.name,
    marginBps: c.marginBps as number,
    minMarginBps: settings.minMarginBps,
  }));
  if (warnings.length > 0 && settings.marginMode === "block") {
    const first = warnings[0];
    throw new SalesError(
      422,
      `Marża pozycji „${first.name}” to ${(first.marginBps / 100).toFixed(1)}%, poniżej minimum ${(settings.minMarginBps / 100).toFixed(1)}% (tryb blokady). Podnieś cenę, zmniejsz rabat albo zmień ustawienia sprzedaży.`,
    );
  }
  return { warnings };
}

/* ---------------------------------- offers --------------------------------- */

export interface OfferInput {
  counterpartyId?: string | null;
  opportunityId?: string | null;
  buyerName?: string;
  buyerNip?: string | null;
  buyerAddressLine1?: string | null;
  buyerAddressLine2?: string | null;
  buyerEmail?: string | null;
  currency?: string;
  validUntil?: string | null;
  paymentTermsDays?: number | null;
  paymentTerms?: string | null;
  deliveryTerms?: string | null;
  overallDiscountBps?: number;
  exemptionBasis?: string | null;
  note?: string | null;
  lines: readonly SalesLineInput[];
}

async function buyerFromCounterparty(
  db: Queryable,
  organizationId: string,
  input: OfferInput,
): Promise<{
  buyerName: string;
  buyerNip: string | null;
  buyerAddressLine1: string | null;
  buyerAddressLine2: string | null;
  buyerEmail: string | null;
  segment: string | null;
  paymentTermsDays: number | null;
}> {
  let segment: string | null = null;
  let name = input.buyerName?.trim() ?? "";
  let nip = input.buyerNip?.replace(/[\s-]/g, "") || null;
  let address1 = input.buyerAddressLine1?.trim() || null;
  let address2 = input.buyerAddressLine2?.trim() || null;
  let email = input.buyerEmail?.trim() || null;
  let terms = input.paymentTermsDays ?? null;
  if (input.counterpartyId) {
    const { rows } = await db.query(
      `select name, nip, address_line1, address_line2, postal_code, city,
              email, segment, payment_terms_days
         from counterparties
        where organization_id = $1 and id = $2 and merged_into_id is null`,
      [organizationId, input.counterpartyId],
    );
    const cp = rows[0] as Record<string, unknown> | undefined;
    if (!cp) throw new SalesError(404, "Nie znaleziono kontrahenta.");
    name = name || (cp.name as string);
    nip = nip ?? ((cp.nip as string | null) ?? null);
    address1 = address1 ?? ((cp.address_line1 as string | null) ?? null);
    address2 =
      address2 ??
      ((cp.address_line2 as string | null) ??
        ([cp.postal_code, cp.city].filter(Boolean).join(" ") || null));
    email = email ?? ((cp.email as string | null) ?? null);
    segment = (cp.segment as string | null) ?? null;
    terms = terms ?? (cp.payment_terms_days === null ? null : Number(cp.payment_terms_days));
  }
  if (name.length < 2) throw new SalesError(422, "Podaj nazwę nabywcy oferty.");
  return {
    buyerName: name.slice(0, 256),
    buyerNip: nip,
    buyerAddressLine1: address1,
    buyerAddressLine2: address2,
    buyerEmail: email,
    segment,
    paymentTermsDays: terms,
  };
}

async function prepareOffer(
  db: Queryable,
  organizationId: string,
  input: OfferInput,
) {
  const settings = await getSalesSettings(db, organizationId);
  const buyer = await buyerFromCounterparty(db, organizationId, input);
  const currency = (input.currency ?? "PLN").toUpperCase();
  if (!["PLN", "EUR", "USD"].includes(currency)) {
    throw new SalesError(422, "Obsługiwane waluty: PLN, EUR, USD.");
  }
  const overallDiscountBps = input.overallDiscountBps ?? 0;
  const lines = await resolveLines(db, organizationId, {
    lines: input.lines,
    currency,
    segment: buyer.segment,
    onDate: today(),
  });
  const invalid = validateOfferLines(lines, overallDiscountBps);
  if (invalid) throw new SalesError(422, invalid);
  if (lines.some((l) => l.vatRate === "zw") && !input.exemptionBasis?.trim()) {
    throw new SalesError(422, "Dla sprzedaży zwolnionej (zw) podaj podstawę zwolnienia.");
  }
  const totals = computeOffer(lines, overallDiscountBps);
  const { warnings } = marginGuard(totals, settings);
  const validUntil =
    input.validUntil || addDays(today(), settings.offerValidityDays);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(validUntil)) {
    throw new SalesError(422, "Podaj datę ważności oferty (RRRR-MM-DD).");
  }
  return { settings, buyer, currency, overallDiscountBps, lines, totals, warnings, validUntil };
}

async function insertOfferLines(
  client: PoolClient,
  organizationId: string,
  offerId: string,
  totals: ReturnType<typeof computeOffer>,
): Promise<void> {
  for (const [index, line] of totals.lines.entries()) {
    await client.query(
      `insert into sales_offer_lines
         (organization_id, offer_id, ordinal, product_id, name, unit,
          quantity_milli, unit_net_minor, discount_bps, vat_rate,
          net_before_discount_minor, line_discount_minor,
          overall_discount_minor, net_minor, vat_minor, gross_minor,
          unit_cost_minor)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [organizationId, offerId, index + 1, line.productId ?? null, line.name,
       line.unit, line.quantityMilli, line.unitNetMinor, line.discountBps,
       line.vatRate, line.netBeforeDiscountMinor, line.lineDiscountMinor,
       line.overallDiscountMinor, line.netMinor, line.vatMinor,
       line.grossMinor, line.unitCostMinor ?? null],
    );
  }
}

export async function createOffer(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: OfferInput,
) {
  const prepared = await prepareOffer(pool, organizationId, input);
  const year = new Date().getFullYear();
  const client = await pool.connect();
  let offerId: string;
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `offer-numbering:${organizationId}:${year}`,
    ]);
    const { rows: countRows } = await client.query(
      `select count(*)::int as count from sales_offers
        where organization_id = $1 and number like $2`,
      [organizationId, `OFE/${year}/%`],
    );
    const number = `OFE/${year}/${Number(countRows[0].count) + 1}`;
    const { rows } = await client.query(
      `insert into sales_offers
         (organization_id, number, counterparty_id, opportunity_id,
          buyer_name, buyer_nip, buyer_address_line1, buyer_address_line2,
          buyer_email, currency, status, valid_until, payment_terms_days,
          payment_terms, delivery_terms, overall_discount_bps,
          net_before_discount_minor, discount_minor, net_minor, vat_minor,
          gross_minor, exemption_basis, note, margin_warnings, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'draft',$11,$12,$13,$14,$15,
               $16,$17,$18,$19,$20,$21,$22,$23,$24)
       returning id`,
      [organizationId, number, input.counterpartyId ?? null,
       input.opportunityId ?? null, prepared.buyer.buyerName,
       prepared.buyer.buyerNip, prepared.buyer.buyerAddressLine1,
       prepared.buyer.buyerAddressLine2, prepared.buyer.buyerEmail,
       prepared.currency, prepared.validUntil,
       prepared.buyer.paymentTermsDays,
       input.paymentTerms?.trim() || null,
       input.deliveryTerms?.trim() || null, prepared.overallDiscountBps,
       prepared.totals.netBeforeDiscountMinor, prepared.totals.discountMinor,
       prepared.totals.netMinor, prepared.totals.vatMinor,
       prepared.totals.grossMinor, input.exemptionBasis?.trim() || null,
       input.note?.trim() || null, JSON.stringify(prepared.warnings),
       actorUserId],
    );
    offerId = rows[0].id as string;
    await insertOfferLines(client, organizationId, offerId, prepared.totals);
    if (input.opportunityId) {
      await client.query(
        `update crm_opportunities
            set offer_id = $3, stage = case when stage in ('lead','qualified')
                  then 'offer' else stage end,
                value_minor = $4, currency = $5, updated_at = now()
          where organization_id = $1 and id = $2`,
        [organizationId, input.opportunityId, offerId,
         prepared.totals.grossMinor, prepared.currency],
      );
    }
    await appendAudit(client, {
      organizationId, actor: actorUserId, action: "sales.offer_created",
      subject: offerId, occurredAt: new Date().toISOString(),
      details: { number, grossMinor: String(prepared.totals.grossMinor),
                 buyerName: prepared.buyer.buyerName },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return getOffer(pool, organizationId, offerId);
}

async function offerRow(
  db: Queryable,
  organizationId: string,
  offerId: string,
): Promise<Record<string, unknown> | null> {
  const { rows } = await db.query(
    `select * from sales_offers where organization_id = $1 and id = $2`,
    [organizationId, offerId],
  );
  return (rows[0] as Record<string, unknown> | undefined) ?? null;
}

export async function expireOffers(
  pool: Pool,
  organizationId: string,
): Promise<number> {
  const { rowCount } = await pool.query(
    `update sales_offers set status = 'expired', updated_at = now()
      where organization_id = $1 and status in ('sent','viewed')
        and valid_until < current_date`,
    [organizationId],
  ).catch(() => ({ rowCount: 0 }));
  return rowCount ?? 0;
}

export async function updateOffer(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  offerId: string,
  input: OfferInput,
) {
  const existing = await offerRow(pool, organizationId, offerId);
  if (!existing) throw new SalesError(404, "Nie znaleziono oferty.");
  const status = existing.status as OfferStatus;
  if (!offerEditable(status)) {
    throw new SalesError(
      409,
      `Oferty w statusie ${status} nie można edytować — sklonuj ją do nowej oferty.`,
    );
  }
  const prepared = await prepareOffer(pool, organizationId, {
    ...input,
    counterpartyId: input.counterpartyId ?? (existing.counterparty_id as string | null),
    opportunityId: input.opportunityId ?? (existing.opportunity_id as string | null),
    buyerName: input.buyerName ?? (existing.buyer_name as string),
    buyerEmail: input.buyerEmail ?? (existing.buyer_email as string | null),
    currency: input.currency ?? (existing.currency as string),
  });
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows: locked } = await client.query(
      `select * from sales_offers
        where organization_id = $1 and id = $2 for update`,
      [organizationId, offerId],
    );
    const current = locked[0] as Record<string, unknown>;
    if (!offerEditable(current.status as OfferStatus)) {
      throw new SalesError(409, "Status oferty zmienił się w międzyczasie — odśwież listę.");
    }
    let version = Number(current.version);
    if (current.status === "sent" || current.status === "viewed") {
      // Snapshot the version the client saw, then start a new draft
      // version with the acceptance token invalidated.
      const snapshot = await offerSnapshot(client, organizationId, current);
      await client.query(
        `insert into sales_offer_versions
           (organization_id, offer_id, version, status, snapshot, created_by)
         values ($1,$2,$3,$4,$5,$6)
         on conflict (offer_id, version) do nothing`,
        [organizationId, offerId, version, current.status,
         JSON.stringify(snapshot), actorUserId],
      );
      version += 1;
    }
    await client.query(
      `update sales_offers set
         version = $3, counterparty_id = $4, opportunity_id = $5,
         buyer_name = $6, buyer_nip = $7, buyer_address_line1 = $8,
         buyer_address_line2 = $9, buyer_email = $10, currency = $11,
         status = 'draft', valid_until = $12, payment_terms_days = $13,
         payment_terms = $14, delivery_terms = $15,
         overall_discount_bps = $16, net_before_discount_minor = $17,
         discount_minor = $18, net_minor = $19, vat_minor = $20,
         gross_minor = $21, exemption_basis = $22, note = $23,
         margin_warnings = $24, sent_at = null, viewed_at = null,
         token_hash = null, token_expires_at = null,
         reminder_sent_at = null, updated_at = now()
       where organization_id = $1 and id = $2`,
      [organizationId, offerId, version, input.counterpartyId ?? current.counterparty_id,
       input.opportunityId ?? current.opportunity_id, prepared.buyer.buyerName,
       prepared.buyer.buyerNip, prepared.buyer.buyerAddressLine1,
       prepared.buyer.buyerAddressLine2, prepared.buyer.buyerEmail,
       prepared.currency, prepared.validUntil, prepared.buyer.paymentTermsDays,
       input.paymentTerms?.trim() || null, input.deliveryTerms?.trim() || null,
       prepared.overallDiscountBps, prepared.totals.netBeforeDiscountMinor,
       prepared.totals.discountMinor, prepared.totals.netMinor,
       prepared.totals.vatMinor, prepared.totals.grossMinor,
       input.exemptionBasis?.trim() || null, input.note?.trim() || null,
       JSON.stringify(prepared.warnings)],
    );
    await client.query(
      `delete from sales_offer_lines where organization_id = $1 and offer_id = $2`,
      [organizationId, offerId],
    );
    await insertOfferLines(client, organizationId, offerId, prepared.totals);
    await appendAudit(client, {
      organizationId, actor: actorUserId, action: "sales.offer_updated",
      subject: offerId, occurredAt: new Date().toISOString(),
      details: { number: current.number as string, version: String(version) },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return getOffer(pool, organizationId, offerId);
}

async function offerSnapshot(
  db: Queryable,
  organizationId: string,
  row: Record<string, unknown>,
) {
  const { rows: lines } = await db.query(
    `select ordinal, product_id, name, unit, quantity_milli, unit_net_minor,
            discount_bps, vat_rate, net_minor, vat_minor, gross_minor
       from sales_offer_lines
      where organization_id = $1 and offer_id = $2 order by ordinal`,
    [organizationId, row.id],
  );
  return {
    number: row.number, version: row.version, status: row.status,
    buyerName: row.buyer_name, buyerNip: row.buyer_nip,
    buyerEmail: row.buyer_email, currency: row.currency,
    validUntil: dateText(row.valid_until),
    paymentTermsDays: row.payment_terms_days,
    paymentTerms: row.payment_terms, deliveryTerms: row.delivery_terms,
    overallDiscountBps: row.overall_discount_bps,
    netMinor: Number(row.net_minor), vatMinor: Number(row.vat_minor),
    grossMinor: Number(row.gross_minor),
    sentAt: tsText(row.sent_at), viewedAt: tsText(row.viewed_at),
    lines: (lines as Record<string, unknown>[]).map((l) => ({
      ordinal: Number(l.ordinal), productId: l.product_id, name: l.name,
      unit: l.unit, quantityMilli: Number(l.quantity_milli),
      unitNetMinor: Number(l.unit_net_minor),
      discountBps: Number(l.discount_bps), vatRate: l.vat_rate,
      netMinor: Number(l.net_minor), vatMinor: Number(l.vat_minor),
      grossMinor: Number(l.gross_minor),
    })),
  };
}

export async function cloneOffer(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  offerId: string,
) {
  const offer = await getOffer(pool, organizationId, offerId);
  if (!offer) throw new SalesError(404, "Nie znaleziono oferty.");
  return createOffer(pool, organizationId, actorUserId, {
    counterpartyId: offer.counterpartyId,
    opportunityId: offer.opportunityId,
    buyerName: offer.buyerName,
    buyerNip: offer.buyerNip,
    buyerAddressLine1: offer.buyerAddressLine1,
    buyerAddressLine2: offer.buyerAddressLine2,
    buyerEmail: offer.buyerEmail,
    currency: offer.currency,
    paymentTermsDays: offer.paymentTermsDays,
    paymentTerms: offer.paymentTerms,
    deliveryTerms: offer.deliveryTerms,
    overallDiscountBps: offer.overallDiscountBps,
    exemptionBasis: offer.exemptionBasis,
    note: offer.note,
    lines: offer.lines.map((l) => ({
      productId: l.productId, name: l.name, unit: l.unit,
      quantityMilli: l.quantityMilli, unitNetMinor: l.unitNetMinor,
      vatRate: l.vatRate, discountBps: l.discountBps,
    })),
  });
}

/* ------------------------------- offer views ------------------------------ */

export interface OfferLineView {
  id: string;
  ordinal: number;
  productId: string | null;
  name: string;
  unit: string | null;
  quantityMilli: number;
  unitNetMinor: number;
  discountBps: number;
  vatRate: string;
  netBeforeDiscountMinor: number;
  lineDiscountMinor: number;
  overallDiscountMinor: number;
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
  unitCostMinor: number | null;
}

export interface OfferView {
  id: string;
  number: string;
  version: number;
  counterpartyId: string | null;
  opportunityId: string | null;
  buyerName: string;
  buyerNip: string | null;
  buyerAddressLine1: string | null;
  buyerAddressLine2: string | null;
  buyerEmail: string | null;
  currency: string;
  status: OfferStatus;
  validUntil: string;
  paymentTermsDays: number | null;
  paymentTerms: string | null;
  deliveryTerms: string | null;
  overallDiscountBps: number;
  netBeforeDiscountMinor: number;
  discountMinor: number;
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
  exemptionBasis: string | null;
  note: string | null;
  marginWarnings: { name: string; marginBps: number; minMarginBps: number }[];
  sentAt: string | null;
  viewedAt: string | null;
  acceptedAt: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  acceptanceName: string | null;
  acceptanceEmail: string | null;
  reminderSentAt: string | null;
  convertedOrderId: string | null;
  lines: OfferLineView[];
  versions: { version: number; status: string; createdAt: string }[];
  createdAt: string;
}

async function offerLines(
  db: Queryable,
  organizationId: string,
  offerId: string,
): Promise<OfferLineView[]> {
  const { rows } = await db.query(
    `select * from sales_offer_lines
      where organization_id = $1 and offer_id = $2 order by ordinal`,
    [organizationId, offerId],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    ordinal: Number(row.ordinal),
    productId: (row.product_id as string | null) ?? null,
    name: row.name as string,
    unit: (row.unit as string | null) ?? null,
    quantityMilli: Number(row.quantity_milli),
    unitNetMinor: Number(row.unit_net_minor),
    discountBps: Number(row.discount_bps),
    vatRate: row.vat_rate as string,
    netBeforeDiscountMinor: Number(row.net_before_discount_minor),
    lineDiscountMinor: Number(row.line_discount_minor),
    overallDiscountMinor: Number(row.overall_discount_minor),
    netMinor: Number(row.net_minor),
    vatMinor: Number(row.vat_minor),
    grossMinor: Number(row.gross_minor),
    unitCostMinor:
      row.unit_cost_minor === null ? null : Number(row.unit_cost_minor),
  }));
}

async function toOfferView(
  db: Queryable,
  organizationId: string,
  row: Record<string, unknown>,
): Promise<OfferView> {
  const { rows: versions } = await db.query(
    `select version, status, created_at from sales_offer_versions
      where organization_id = $1 and offer_id = $2 order by version`,
    [organizationId, row.id],
  );
  return {
    id: row.id as string,
    number: row.number as string,
    version: Number(row.version),
    counterpartyId: (row.counterparty_id as string | null) ?? null,
    opportunityId: (row.opportunity_id as string | null) ?? null,
    buyerName: row.buyer_name as string,
    buyerNip: (row.buyer_nip as string | null) ?? null,
    buyerAddressLine1: (row.buyer_address_line1 as string | null) ?? null,
    buyerAddressLine2: (row.buyer_address_line2 as string | null) ?? null,
    buyerEmail: (row.buyer_email as string | null) ?? null,
    currency: row.currency as string,
    status: row.status as OfferStatus,
    validUntil: dateText(row.valid_until) as string,
    paymentTermsDays:
      row.payment_terms_days === null ? null : Number(row.payment_terms_days),
    paymentTerms: (row.payment_terms as string | null) ?? null,
    deliveryTerms: (row.delivery_terms as string | null) ?? null,
    overallDiscountBps: Number(row.overall_discount_bps),
    netBeforeDiscountMinor: Number(row.net_before_discount_minor),
    discountMinor: Number(row.discount_minor),
    netMinor: Number(row.net_minor),
    vatMinor: Number(row.vat_minor),
    grossMinor: Number(row.gross_minor),
    exemptionBasis: (row.exemption_basis as string | null) ?? null,
    note: (row.note as string | null) ?? null,
    marginWarnings: Array.isArray(row.margin_warnings)
      ? (row.margin_warnings as OfferView["marginWarnings"])
      : [],
    sentAt: tsText(row.sent_at),
    viewedAt: tsText(row.viewed_at),
    acceptedAt: tsText(row.accepted_at),
    rejectedAt: tsText(row.rejected_at),
    rejectionReason: (row.rejection_reason as string | null) ?? null,
    acceptanceName: (row.acceptance_name as string | null) ?? null,
    acceptanceEmail: (row.acceptance_email as string | null) ?? null,
    reminderSentAt: tsText(row.reminder_sent_at),
    convertedOrderId: (row.converted_order_id as string | null) ?? null,
    lines: await offerLines(db, organizationId, row.id as string),
    versions: (versions as Record<string, unknown>[]).map((v) => ({
      version: Number(v.version),
      status: v.status as string,
      createdAt: tsText(v.created_at) as string,
    })),
    createdAt: tsText(row.created_at) as string,
  };
}

export async function getOffer(
  pool: Pool,
  organizationId: string,
  offerId: string,
): Promise<OfferView | null> {
  await expireOffers(pool, organizationId);
  const row = await offerRow(pool, organizationId, offerId);
  return row ? toOfferView(pool, organizationId, row) : null;
}

export async function listOffers(
  pool: Pool,
  organizationId: string,
): Promise<OfferView[]> {
  await expireOffers(pool, organizationId);
  const { rows } = await pool.query(
    `select * from sales_offers where organization_id = $1
      order by created_at desc limit 100`,
    [organizationId],
  );
  const views: OfferView[] = [];
  for (const row of rows as Record<string, unknown>[]) {
    views.push(await toOfferView(pool, organizationId, row));
  }
  return views;
}

/* --------------------------- send / public link ---------------------------- */

async function organizationProfile(db: Queryable, organizationId: string) {
  const { rows } = await db.query(
    `select legal_name, nip, address_line1, address_line2, locale
       from organizations where id = $1`,
    [organizationId],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  return {
    legalName: (row?.legal_name as string) ?? "SALDO",
    nip: (row?.nip as string | null) ?? null,
    addressLine1: (row?.address_line1 as string | null) ?? null,
    addressLine2: (row?.address_line2 as string | null) ?? null,
    locale: (row?.locale as string) ?? "pl-PL",
  };
}

export async function sendOffer(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  offerId: string,
  input: { recipientEmail?: string | null; baseUrl: string },
) {
  await expireOffers(pool, organizationId);
  const offer = await getOffer(pool, organizationId, offerId);
  if (!offer) throw new SalesError(404, "Nie znaleziono oferty.");
  if (offer.status !== "draft" && offer.status !== "sent" && offer.status !== "viewed") {
    throw new SalesError(409, `Oferty w statusie ${offer.status} nie można wysłać.`);
  }
  if (offerExpiredOn(offer.validUntil, today())) {
    throw new SalesError(409, "Oferta jest po dacie ważności — przedłuż ważność przed wysyłką.");
  }
  const recipient = input.recipientEmail?.trim() || offer.buyerEmail;
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(`${offer.validUntil}T23:59:59Z`);
  await pool.query(
    `update sales_offers set status = 'sent', sent_at = now(),
            viewed_at = null, token_hash = $3, token_expires_at = $4,
            buyer_email = coalesce($5, buyer_email), updated_at = now()
      where organization_id = $1 and id = $2`,
    [organizationId, offerId, tokenHash(token), expiresAt.toISOString(), recipient],
  );
  const acceptanceUrl = `${input.baseUrl}/offer?token=${token}`;
  const org = await organizationProfile(pool, organizationId);
  let emailStatus: string = "not_requested";
  if (recipient) {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(recipient)) {
      throw new SalesError(422, "Podaj poprawny adres e-mail odbiorcy oferty.");
    }
    const delivery = await sendAuthEmail({
      to: recipient,
      subject: `Oferta ${offer.number} — ${org.legalName}`,
      text: [
        `Dzień dobry,`,
        ``,
        `przesyłamy ofertę ${offer.number} na kwotę ${formatMoney({ minor: offer.grossMinor, currency: offer.currency as "PLN" | "EUR" | "USD" })} brutto, ważną do ${offer.validUntil}.`,
        ``,
        `Szczegóły oferty oraz akceptacja albo odrzucenie pod linkiem:`,
        acceptanceUrl,
        ``,
        `Link jest ważny do ${offer.validUntil}.`,
        ``,
        org.legalName,
      ].join("\n"),
    });
    emailStatus = delivery.status;
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await appendAudit(client, {
      organizationId, actor: actorUserId, action: "sales.offer_sent",
      subject: offerId, occurredAt: new Date().toISOString(),
      details: { number: offer.number, version: String(offer.version),
                 emailStatus, recipient: recipient ?? "" },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return {
    offer: await getOffer(pool, organizationId, offerId),
    acceptanceUrl,
    emailStatus,
    recipient,
  };
}

async function offerByToken(pool: Pool, token: string) {
  if (!token || token.length > 200) return null;
  const { rows } = await pool.query(
    `select * from sales_offers where token_hash = $1`,
    [tokenHash(token)],
  );
  return (rows[0] as Record<string, unknown> | undefined) ?? null;
}

export async function publicOffer(pool: Pool, token: string) {
  const row = await offerByToken(pool, token);
  if (!row) throw new SalesError(404, "Oferta jest nieprawidłowa albo wygasła.");
  const organizationId = row.organization_id as string;
  await expireOffers(pool, organizationId);
  const fresh = await offerRow(pool, organizationId, row.id as string);
  if (!fresh) throw new SalesError(404, "Oferta jest nieprawidłowa albo wygasła.");
  if (fresh.status === "sent") {
    await pool.query(
      `update sales_offers set status = 'viewed', viewed_at = now(),
              updated_at = now()
        where organization_id = $1 and id = $2 and status = 'sent'`,
      [organizationId, fresh.id],
    );
    fresh.status = "viewed";
    fresh.viewed_at = new Date().toISOString();
  }
  const offer = await toOfferView(pool, organizationId, fresh);
  const org = await organizationProfile(pool, organizationId);
  return {
    sellerName: org.legalName,
    sellerNip: org.nip,
    sellerAddressLine1: org.addressLine1,
    sellerAddressLine2: org.addressLine2,
    offer: {
      number: offer.number,
      version: offer.version,
      buyerName: offer.buyerName,
      currency: offer.currency,
      status: offer.status,
      validUntil: offer.validUntil,
      paymentTermsDays: offer.paymentTermsDays,
      paymentTerms: offer.paymentTerms,
      deliveryTerms: offer.deliveryTerms,
      overallDiscountBps: offer.overallDiscountBps,
      netBeforeDiscountMinor: offer.netBeforeDiscountMinor,
      discountMinor: offer.discountMinor,
      netMinor: offer.netMinor,
      vatMinor: offer.vatMinor,
      grossMinor: offer.grossMinor,
      note: offer.note,
      acceptedAt: offer.acceptedAt,
      rejectedAt: offer.rejectedAt,
      lines: offer.lines.map((l) => ({
        ordinal: l.ordinal, name: l.name, unit: l.unit,
        quantityMilli: l.quantityMilli, unitNetMinor: l.unitNetMinor,
        discountBps: l.discountBps, vatRate: l.vatRate,
        netMinor: l.netMinor, vatMinor: l.vatMinor, grossMinor: l.grossMinor,
      })),
    },
  };
}

export async function decidePublicOffer(
  pool: Pool,
  token: string,
  input: {
    decision: "accepted" | "rejected";
    name?: string | null;
    email?: string | null;
    reason?: string | null;
    ip?: string | null;
    userAgent?: string | null;
  },
) {
  const row = await offerByToken(pool, token);
  if (!row) throw new SalesError(404, "Oferta jest nieprawidłowa albo wygasła.");
  const organizationId = row.organization_id as string;
  const offerId = row.id as string;
  await expireOffers(pool, organizationId);
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `select * from sales_offers
        where organization_id = $1 and id = $2 for update`,
      [organizationId, offerId],
    );
    const current = rows[0] as Record<string, unknown>;
    if (current.status === "accepted" || current.status === "rejected") {
      throw new SalesError(409, "Odpowiedź na tę ofertę została już zapisana.");
    }
    if (
      current.status === "expired" ||
      offerExpiredOn(dateText(current.valid_until) as string, today())
    ) {
      await client.query(
        `update sales_offers set status = 'expired', updated_at = now()
          where organization_id = $1 and id = $2`,
        [organizationId, offerId],
      );
      await client.query("commit");
      throw new SalesError(409, "Oferta wygasła — poproś sprzedawcę o nową ofertę.");
    }
    if (current.status !== "sent" && current.status !== "viewed") {
      throw new SalesError(409, "Ta oferta nie oczekuje na odpowiedź.");
    }
    const accepted = input.decision === "accepted";
    await client.query(
      `update sales_offers set
         status = $3,
         accepted_at = case when $3 = 'accepted' then now() else accepted_at end,
         rejected_at = case when $3 = 'rejected' then now() else rejected_at end,
         rejection_reason = $4, acceptance_name = $5,
         acceptance_email = $6, acceptance_ip = $7,
         acceptance_user_agent = $8, updated_at = now()
       where organization_id = $1 and id = $2`,
      [organizationId, offerId, input.decision,
       accepted ? null : input.reason?.trim().slice(0, 500) || null,
       input.name?.trim().slice(0, 160) || null,
       input.email?.trim().slice(0, 160) || null,
       input.ip?.slice(0, 64) || null,
       input.userAgent?.slice(0, 300) || null],
    );
    if (current.opportunity_id) {
      await client.query(
        `update crm_opportunities
            set stage = $3, probability_pct = $4,
                lost_reason = $5, updated_at = now()
          where organization_id = $1 and id = $2
            and stage not in ('won', 'lost')`,
        [organizationId, current.opportunity_id,
         accepted ? "negotiation" : "lost",
         accepted ? 75 : 0,
         accepted ? null : input.reason?.trim().slice(0, 500) || null],
      );
    }
    await appendAudit(client, {
      organizationId, actor: "public:offer-link",
      action: accepted ? "sales.offer_accepted" : "sales.offer_rejected",
      subject: offerId, occurredAt: new Date().toISOString(),
      details: {
        number: current.number as string,
        name: input.name?.trim() ?? "",
        email: input.email?.trim() ?? "",
        ip: input.ip ?? "",
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return publicOffer(pool, token);
}

export async function remindExpiringOffers(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: { baseUrl: string },
) {
  await expireOffers(pool, organizationId);
  const settings = await getSalesSettings(pool, organizationId);
  const { rows } = await pool.query(
    `select id, number, buyer_email, valid_until::text as valid_until,
            gross_minor, currency
       from sales_offers
      where organization_id = $1 and status in ('sent','viewed')
        and valid_until <= current_date + $2::int
        and valid_until >= current_date
        and reminder_sent_at is null
      order by valid_until`,
    [organizationId, settings.reminderDaysBefore],
  );
  const org = await organizationProfile(pool, organizationId);
  const results: { offerId: string; number: string; emailStatus: string }[] = [];
  for (const row of rows as Record<string, unknown>[]) {
    const recipient = row.buyer_email as string | null;
    if (!recipient) {
      results.push({ offerId: row.id as string, number: row.number as string, emailStatus: "no_recipient" });
      continue;
    }
    // A fresh token replaces the old link so the reminder always works.
    const token = randomBytes(32).toString("base64url");
    const delivery = await sendAuthEmail({
      to: recipient,
      subject: `Przypomnienie: oferta ${row.number as string} wygasa ${row.valid_until as string}`,
      text: [
        `Dzień dobry,`,
        ``,
        `przypominamy, że oferta ${row.number as string} na kwotę ${formatMoney({ minor: Number(row.gross_minor), currency: row.currency as "PLN" | "EUR" | "USD" })} brutto jest ważna do ${row.valid_until as string}.`,
        ``,
        `Szczegóły oraz akceptacja albo odrzucenie pod linkiem:`,
        `${input.baseUrl}/offer?token=${token}`,
        ``,
        org.legalName,
      ].join("\n"),
    });
    if (delivery.status === "sent" || delivery.status === "captured-test") {
      await pool.query(
        `update sales_offers set token_hash = $3, reminder_sent_at = now(),
                updated_at = now()
          where organization_id = $1 and id = $2`,
        [organizationId, row.id, tokenHash(token)],
      );
    }
    results.push({
      offerId: row.id as string,
      number: row.number as string,
      emailStatus: delivery.status,
    });
  }
  void actorUserId;
  return { reminded: results, reminderDaysBefore: settings.reminderDaysBefore };
}

/* ------------------------------ printable HTML ----------------------------- */

export async function offerHtml(
  pool: Pool,
  organizationId: string,
  offerId: string,
): Promise<string> {
  const offer = await getOffer(pool, organizationId, offerId);
  if (!offer) throw new SalesError(404, "Nie znaleziono oferty.");
  const org = await organizationProfile(pool, organizationId);
  const money = (minor: number) =>
    formatMoney({ minor, currency: offer.currency as "PLN" | "EUR" | "USD" });
  const qty = (milli: number) =>
    (milli / 1000).toLocaleString("pl-PL", { maximumFractionDigits: 3 });
  const rows = offer.lines.map((l) => `
    <tr>
      <td>${l.ordinal}</td><td>${esc(l.name)}</td>
      <td class="r">${qty(l.quantityMilli)} ${esc(l.unit ?? "")}</td>
      <td class="r">${money(l.unitNetMinor)}</td>
      <td class="r">${l.discountBps ? `${(l.discountBps / 100).toFixed(1)}%` : "—"}</td>
      <td class="r">${money(l.netMinor)}</td>
      <td class="r">${esc(l.vatRate)}${l.vatRate === "zw" ? "" : "%"}</td>
      <td class="r">${money(l.grossMinor)}</td>
    </tr>`).join("");
  return `<!doctype html>
<html lang="pl"><head><meta charset="utf-8">
<title>Oferta ${esc(offer.number)}</title>
<style>
  body{font-family:system-ui,sans-serif;color:#171a1f;margin:40px}
  header{border-bottom:3px solid #1f6feb;padding-bottom:16px;margin-bottom:24px}
  h1{margin:0;font-size:24px} .muted{color:#5b6472}
  table{width:100%;border-collapse:collapse;margin:20px 0}
  th,td{border-bottom:1px solid #d8dde5;padding:8px;text-align:left}
  .r{text-align:right} .total{font-size:18px;font-weight:700}
  @media print{body{margin:16px}}
</style></head><body>
<header>
  <h1>${esc(org.legalName)}</h1>
  <div class="muted">${org.nip ? `NIP ${esc(org.nip)}` : ""}${org.addressLine1 ? ` · ${esc(org.addressLine1)}` : ""}${org.addressLine2 ? `, ${esc(org.addressLine2)}` : ""}</div>
</header>
<h2>Oferta ${esc(offer.number)}${offer.version > 1 ? ` (wersja ${offer.version})` : ""}</h2>
<p><strong>Nabywca:</strong> ${esc(offer.buyerName)}${offer.buyerNip ? `, NIP ${esc(offer.buyerNip)}` : ""}<br>
<span class="muted">${esc([offer.buyerAddressLine1, offer.buyerAddressLine2].filter(Boolean).join(", "))}</span></p>
<p><strong>Ważna do:</strong> ${esc(offer.validUntil)}
${offer.paymentTermsDays !== null ? ` · <strong>Termin płatności:</strong> ${offer.paymentTermsDays} dni` : ""}
${offer.paymentTerms ? ` · ${esc(offer.paymentTerms)}` : ""}
${offer.deliveryTerms ? `<br><strong>Dostawa:</strong> ${esc(offer.deliveryTerms)}` : ""}</p>
<table><thead><tr><th>#</th><th>Pozycja</th><th class="r">Ilość</th>
<th class="r">Cena netto</th><th class="r">Rabat</th><th class="r">Netto</th>
<th class="r">VAT</th><th class="r">Brutto</th></tr></thead>
<tbody>${rows}</tbody></table>
<p class="r">Netto przed rabatami: ${money(offer.netBeforeDiscountMinor)}<br>
Rabaty: −${money(offer.discountMinor)}${offer.overallDiscountBps ? ` (w tym całościowy ${(offer.overallDiscountBps / 100).toFixed(1)}%)` : ""}<br>
Netto: ${money(offer.netMinor)} · VAT: ${money(offer.vatMinor)}<br>
<span class="total">Razem brutto: ${money(offer.grossMinor)}</span></p>
${offer.note ? `<p>${esc(offer.note)}</p>` : ""}
<p class="muted">Oferta wygenerowana w SALDO. Akceptacja przez link z wiadomości e-mail albo pisemnie.</p>
</body></html>`;
}

/* ---------------------------------- orders --------------------------------- */

export interface OrderLineDetail {
  id: string;
  ordinal: number;
  productId: string | null;
  name: string;
  unit: string | null;
  quantityMilli: number;
  deliveredQuantityMilli: number;
  invoicedQuantityMilli: number;
  reservedQuantityMilli: number;
  unitNetMinor: number;
  discountBps: number;
  vatRate: string;
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
}

export interface SalesOrderView {
  id: string;
  number: string;
  offerId: string | null;
  opportunityId: string | null;
  counterpartyId: string | null;
  buyerName: string;
  buyerNip: string | null;
  buyerEmail: string | null;
  currency: string;
  status: string;
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
  discountMinor: number;
  paymentTermsDays: number | null;
  deliveryTerms: string | null;
  expectedDeliveryDate: string | null;
  overdue: boolean;
  advancesGrossMinor: number;
  remainingGrossMinor: number;
  settled: boolean;
  backlogNetMinor: number;
  lines: OrderLineDetail[];
  createdAt: string;
}

async function orderDetailLines(
  db: Queryable,
  organizationId: string,
  orderId: string,
): Promise<OrderLineDetail[]> {
  const { rows } = await db.query(
    `select l.*,
            coalesce((select sum(r.quantity_milli) from stock_reservations r
                       where r.organization_id = l.organization_id
                         and r.order_line_id = l.id
                         and r.status = 'active'), 0) as reserved_milli
       from sales_order_lines l
      where l.organization_id = $1 and l.order_id = $2 order by l.ordinal`,
    [organizationId, orderId],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    ordinal: Number(row.ordinal),
    productId: (row.product_id as string | null) ?? null,
    name: row.name as string,
    unit: (row.unit as string | null) ?? null,
    quantityMilli: Number(row.quantity_milli),
    deliveredQuantityMilli: Number(row.delivered_quantity_milli ?? 0),
    invoicedQuantityMilli: Number(row.invoiced_quantity_milli ?? 0),
    reservedQuantityMilli: Number(row.reserved_milli ?? 0),
    unitNetMinor: Number(row.unit_net_minor),
    discountBps: Number(row.discount_bps ?? 0),
    vatRate: row.vat_rate as string,
    netMinor: Number(row.net_minor),
    vatMinor: Number(row.vat_minor),
    grossMinor: Number(row.gross_minor),
  }));
}

async function toSalesOrderView(
  db: Queryable,
  organizationId: string,
  row: Record<string, unknown>,
): Promise<SalesOrderView> {
  const lines = await orderDetailLines(db, organizationId, row.id as string);
  const { rows: adv } = await db.query(
    `select coalesce(sum(gross_minor), 0) as advances,
            exists (select 1 from sales_invoices s
                     where s.organization_id = $1 and s.order_id = $2
                       and s.document_type = 'settlement'
                       and s.status not in ('rejected','error')) as settled
       from sales_invoices
      where organization_id = $1 and order_id = $2
        and document_type = 'advance' and status not in ('rejected','error')`,
    [organizationId, row.id],
  );
  const advances = Number((adv[0] as Record<string, unknown>).advances ?? 0);
  const expected = dateText(row.expected_delivery_date);
  const status = row.status as string;
  return {
    id: row.id as string,
    number: row.number as string,
    offerId: (row.offer_id as string | null) ?? null,
    opportunityId: (row.opportunity_id as string | null) ?? null,
    counterpartyId: (row.counterparty_id as string | null) ?? null,
    buyerName: row.buyer_name as string,
    buyerNip: (row.buyer_nip as string | null) ?? null,
    buyerEmail: (row.buyer_email as string | null) ?? null,
    currency: row.currency as string,
    status,
    netMinor: Number(row.net_minor),
    vatMinor: Number(row.vat_minor),
    grossMinor: Number(row.gross_minor),
    discountMinor: Number(row.discount_minor ?? 0),
    paymentTermsDays:
      row.payment_terms_days === null || row.payment_terms_days === undefined
        ? null
        : Number(row.payment_terms_days),
    deliveryTerms: (row.delivery_terms as string | null) ?? null,
    expectedDeliveryDate: expected,
    overdue:
      expected !== null && expected < today() &&
      status !== "completed" && status !== "cancelled",
    advancesGrossMinor: advances,
    remainingGrossMinor: Number(row.gross_minor) - advances,
    settled: Boolean((adv[0] as Record<string, unknown>).settled),
    backlogNetMinor: backlogNetMinor(lines),
    lines,
    createdAt: tsText(row.created_at) as string,
  };
}

export async function getSalesOrder(
  pool: Pool,
  organizationId: string,
  orderId: string,
): Promise<SalesOrderView | null> {
  const { rows } = await pool.query(
    `select * from sales_orders where organization_id = $1 and id = $2`,
    [organizationId, orderId],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  return row ? toSalesOrderView(pool, organizationId, row) : null;
}

export async function listSalesOrders(
  pool: Pool,
  organizationId: string,
): Promise<SalesOrderView[]> {
  const { rows } = await pool.query(
    `select * from sales_orders where organization_id = $1
      order by created_at desc limit 100`,
    [organizationId],
  );
  const views: SalesOrderView[] = [];
  for (const row of rows as Record<string, unknown>[]) {
    views.push(await toSalesOrderView(pool, organizationId, row));
  }
  return views;
}

interface OrderInsert {
  buyerName: string;
  buyerNip: string | null;
  buyerAddressLine1: string | null;
  buyerAddressLine2: string | null;
  buyerEmail: string | null;
  counterpartyId: string | null;
  offerId: string | null;
  opportunityId: string | null;
  currency: string;
  paymentTermsDays: number | null;
  deliveryTerms: string | null;
  expectedDeliveryDate: string | null;
  overallDiscountBps: number;
  exemptionBasis: string | null;
  note: string | null;
  totals: ReturnType<typeof computeOffer>;
}

async function insertOrder(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: OrderInsert,
): Promise<string> {
  const year = new Date().getFullYear();
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `order-numbering:${organizationId}:${year}`,
    ]);
    const { rows: countRows } = await client.query(
      `select count(*)::int as count from sales_orders
        where organization_id = $1 and number like $2`,
      [organizationId, `ZAM/${year}/%`],
    );
    const number = `ZAM/${year}/${Number(countRows[0].count) + 1}`;
    const { rows } = await client.query(
      `insert into sales_orders
         (organization_id, number, buyer_name, buyer_nip,
          buyer_address_line1, buyer_address_line2, currency, status,
          net_minor, vat_minor, gross_minor, exemption_basis, note,
          created_by, counterparty_id, offer_id, opportunity_id,
          buyer_email, payment_terms_days, delivery_terms,
          expected_delivery_date, overall_discount_bps, discount_minor)
       values ($1,$2,$3,$4,$5,$6,$7,'confirmed',$8,$9,$10,$11,$12,$13,$14,
               $15,$16,$17,$18,$19,$20,$21,$22)
       returning id`,
      [organizationId, number, input.buyerName, input.buyerNip,
       input.buyerAddressLine1, input.buyerAddressLine2, input.currency,
       input.totals.netMinor, input.totals.vatMinor, input.totals.grossMinor,
       input.exemptionBasis, input.note, actorUserId, input.counterpartyId,
       input.offerId, input.opportunityId, input.buyerEmail,
       input.paymentTermsDays, input.deliveryTerms,
       input.expectedDeliveryDate, input.overallDiscountBps,
       input.totals.discountMinor],
    );
    const orderId = rows[0].id as string;
    for (const [index, line] of input.totals.lines.entries()) {
      await client.query(
        `insert into sales_order_lines
           (organization_id, order_id, ordinal, product_id, name, unit,
            quantity_milli, unit_net_minor, vat_rate, net_minor, vat_minor,
            gross_minor, discount_bps)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [organizationId, orderId, index + 1, line.productId ?? null,
         line.name, line.unit, line.quantityMilli,
         // Effective unit price after discounts: ZAL/ROZ and partial
         // invoices recompute from order lines, so they must already
         // carry the discounted price.
         line.effectiveUnitNetMinor, line.vatRate, line.netMinor,
         line.vatMinor, line.grossMinor, line.discountBps],
      );
    }
    await appendAudit(client, {
      organizationId, actor: actorUserId, action: "sales.order_created",
      subject: orderId, occurredAt: new Date().toISOString(),
      details: { number, grossMinor: String(input.totals.grossMinor),
                 buyerName: input.buyerName,
                 offerId: input.offerId ?? "" },
    });
    await client.query("commit");
    return orderId;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function convertOfferToOrder(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  offerId: string,
  input: { expectedDeliveryDate?: string | null; reserve?: boolean } = {},
) {
  const offer = await getOffer(pool, organizationId, offerId);
  if (!offer) throw new SalesError(404, "Nie znaleziono oferty.");
  if (offer.convertedOrderId) {
    const existing = await getSalesOrder(pool, organizationId, offer.convertedOrderId);
    return { order: existing, alreadyConverted: true, reservation: null };
  }
  if (offer.status !== "accepted") {
    throw new SalesError(
      409,
      "Zamówienie można utworzyć tylko z zaakceptowanej oferty.",
    );
  }
  const totals = computeOffer(
    offer.lines.map((l) => ({
      productId: l.productId, name: l.name, unit: l.unit,
      quantityMilli: l.quantityMilli, unitNetMinor: l.unitNetMinor,
      vatRate: l.vatRate as VatRate, discountBps: l.discountBps,
      unitCostMinor: l.unitCostMinor,
    })),
    offer.overallDiscountBps,
  );
  const orderId = await insertOrder(pool, organizationId, actorUserId, {
    buyerName: offer.buyerName,
    buyerNip: offer.buyerNip,
    buyerAddressLine1: offer.buyerAddressLine1,
    buyerAddressLine2: offer.buyerAddressLine2,
    buyerEmail: offer.buyerEmail,
    counterpartyId: offer.counterpartyId,
    offerId: offer.id,
    opportunityId: offer.opportunityId,
    currency: offer.currency,
    paymentTermsDays: offer.paymentTermsDays,
    deliveryTerms: offer.deliveryTerms,
    expectedDeliveryDate: input.expectedDeliveryDate || null,
    overallDiscountBps: offer.overallDiscountBps,
    exemptionBasis: offer.exemptionBasis,
    note: offer.note,
    totals,
  });
  await pool.query(
    `update sales_offers set converted_order_id = $3, updated_at = now()
      where organization_id = $1 and id = $2`,
    [organizationId, offerId, orderId],
  );
  if (offer.opportunityId) {
    await pool.query(
      `update crm_opportunities
          set stage = 'won', probability_pct = 100, sales_order_id = $3,
              offer_id = $4, value_minor = $5, updated_at = now()
        where organization_id = $1 and id = $2`,
      [organizationId, offer.opportunityId, orderId, offerId, offer.grossMinor],
    );
  }
  let reservation: unknown = null;
  if (input.reserve) {
    reservation = await reserveOrder(pool, organizationId, actorUserId, orderId, {})
      .catch((error: unknown) => ({
        error: error instanceof Error ? error.message : "Rezerwacja nieudana.",
      }));
  }
  return {
    order: await getSalesOrder(pool, organizationId, orderId),
    alreadyConverted: false,
    reservation,
  };
}

export async function createSalesOrder(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: OfferInput & { expectedDeliveryDate?: string | null; reserve?: boolean },
) {
  const prepared = await prepareOffer(pool, organizationId, input);
  const orderId = await insertOrder(pool, organizationId, actorUserId, {
    buyerName: prepared.buyer.buyerName,
    buyerNip: prepared.buyer.buyerNip,
    buyerAddressLine1: prepared.buyer.buyerAddressLine1,
    buyerAddressLine2: prepared.buyer.buyerAddressLine2,
    buyerEmail: prepared.buyer.buyerEmail,
    counterpartyId: input.counterpartyId ?? null,
    offerId: null,
    opportunityId: input.opportunityId ?? null,
    currency: prepared.currency,
    paymentTermsDays: prepared.buyer.paymentTermsDays,
    deliveryTerms: input.deliveryTerms?.trim() || null,
    expectedDeliveryDate: input.expectedDeliveryDate || null,
    overallDiscountBps: prepared.overallDiscountBps,
    exemptionBasis: input.exemptionBasis?.trim() || null,
    note: input.note?.trim() || null,
    totals: prepared.totals,
  });
  if (input.opportunityId) {
    await pool.query(
      `update crm_opportunities
          set stage = 'won', probability_pct = 100, sales_order_id = $3,
              value_minor = $4, currency = $5, updated_at = now()
        where organization_id = $1 and id = $2`,
      [organizationId, input.opportunityId, orderId,
       prepared.totals.grossMinor, prepared.currency],
    );
  }
  let reservation: unknown = null;
  if (input.reserve) {
    reservation = await reserveOrder(pool, organizationId, actorUserId, orderId, {})
      .catch((error: unknown) => ({
        error: error instanceof Error ? error.message : "Rezerwacja nieudana.",
      }));
  }
  return {
    order: await getSalesOrder(pool, organizationId, orderId),
    marginWarnings: prepared.warnings,
    reservation,
  };
}

/* ------------------------------- reservations ------------------------------ */

async function defaultWarehouseId(
  db: Queryable,
  organizationId: string,
  warehouseId?: string | null,
): Promise<string> {
  if (warehouseId) {
    const { rows } = await db.query(
      `select id from warehouses where organization_id = $1 and id = $2`,
      [organizationId, warehouseId],
    );
    if (!rows[0]) throw new SalesError(404, "Nie znaleziono magazynu.");
    return warehouseId;
  }
  const { rows } = await db.query(
    `select id from warehouses where organization_id = $1
      order by is_default desc, created_at limit 1`,
    [organizationId],
  );
  if (!rows[0]) {
    throw new SalesError(409, "Brak magazynu — utwórz magazyn w module Magazyn, aby rezerwować stan.");
  }
  return rows[0].id as string;
}

export async function reserveOrder(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  orderId: string,
  input: { warehouseId?: string | null; allowPartial?: boolean },
) {
  const order = await getSalesOrder(pool, organizationId, orderId);
  if (!order) throw new SalesError(404, "Nie znaleziono zamówienia.");
  if (order.status === "cancelled" || order.status === "completed") {
    throw new SalesError(409, `Zamówienia w statusie ${order.status} nie można rezerwować.`);
  }
  const warehouseId = await defaultWarehouseId(pool, organizationId, input.warehouseId);
  const client = await pool.connect();
  const reserved: { name: string; quantityMilli: number }[] = [];
  const shortages: { name: string; missingMilli: number }[] = [];
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `inventory:${organizationId}`,
    ]);
    for (const line of order.lines) {
      if (!line.productId) continue;
      const wanted =
        line.quantityMilli - line.deliveredQuantityMilli -
        line.reservedQuantityMilli;
      if (wanted <= 0) continue;
      const { rows } = await client.query(
        `select coalesce((select quantity_milli from stock_balances
                           where organization_id = $1 and warehouse_id = $2
                             and product_id = $3), 0) as on_hand,
                coalesce((select sum(quantity_milli) from stock_reservations
                           where organization_id = $1 and warehouse_id = $2
                             and product_id = $3 and status = 'active'), 0)
                  as reserved`,
        [organizationId, warehouseId, line.productId],
      );
      const available = availableMilli(
        Number(rows[0].on_hand), Number(rows[0].reserved),
      );
      const quantity = Math.min(wanted, Math.max(0, available));
      if (quantity < wanted) {
        shortages.push({ name: line.name, missingMilli: wanted - quantity });
        if (!input.allowPartial) continue;
      }
      if (quantity > 0) {
        await client.query(
          `insert into stock_reservations
             (organization_id, order_id, order_line_id, warehouse_id,
              product_id, quantity_milli, created_by)
           values ($1,$2,$3,$4,$5,$6,$7)`,
          [organizationId, orderId, line.id, warehouseId, line.productId,
           quantity, actorUserId],
        );
        reserved.push({ name: line.name, quantityMilli: quantity });
      }
    }
    if (shortages.length > 0 && !input.allowPartial) {
      await client.query("rollback");
      const first = shortages[0];
      throw new SalesError(
        409,
        `Brak wolnego stanu dla pozycji „${first.name}” (brakuje ${(first.missingMilli / 1000).toLocaleString("pl-PL")} jedn. po odjęciu rezerwacji innych zamówień). Przyjmij towar, zwolnij rezerwacje albo rezerwuj częściowo.`,
      );
    }
    await appendAudit(client, {
      organizationId, actor: actorUserId, action: "sales.order_reserved",
      subject: orderId, occurredAt: new Date().toISOString(),
      details: { number: order.number, lines: String(reserved.length),
                 shortages: String(shortages.length) },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return {
    order: await getSalesOrder(pool, organizationId, orderId),
    reserved,
    shortages,
  };
}

export async function releaseReservations(
  pool: Pool,
  organizationId: string,
  orderId: string,
) {
  const { rowCount } = await pool.query(
    `update stock_reservations set status = 'released', updated_at = now()
      where organization_id = $1 and order_id = $2 and status = 'active'`,
    [organizationId, orderId],
  );
  return { released: rowCount ?? 0 };
}

export async function cancelSalesOrder(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  orderId: string,
) {
  const order = await getSalesOrder(pool, organizationId, orderId);
  if (!order) throw new SalesError(404, "Nie znaleziono zamówienia.");
  if (order.advancesGrossMinor > 0 || order.settled) {
    throw new SalesError(409, "Zamówienia z fakturą zaliczkową albo rozliczeniową nie można anulować — wystaw korektę faktury.");
  }
  if (order.lines.some((l) => l.deliveredQuantityMilli > 0 || l.invoicedQuantityMilli > 0)) {
    throw new SalesError(409, "Zamówienie ma już wydania WZ albo faktury — nie można go anulować.");
  }
  await releaseReservations(pool, organizationId, orderId);
  await pool.query(
    `update sales_orders set status = 'cancelled', updated_at = now()
      where organization_id = $1 and id = $2`,
    [organizationId, orderId],
  );
  void actorUserId;
  return getSalesOrder(pool, organizationId, orderId);
}

/* --------------------------- partial fulfillment --------------------------- */

export interface FulfillLineInput {
  orderLineId: string;
  quantityMilli: number;
}

function validateFulfillLines(
  order: SalesOrderView,
  lines: readonly FulfillLineInput[],
  kind: "delivered" | "invoiced",
) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new SalesError(422, "Wybierz co najmniej jedną pozycję zamówienia.");
  }
  return lines.map((input) => {
    const line = order.lines.find((l) => l.id === input.orderLineId);
    if (!line) throw new SalesError(404, "Nie znaleziono pozycji zamówienia.");
    if (!Number.isSafeInteger(input.quantityMilli) || input.quantityMilli <= 0) {
      throw new SalesError(422, `Ilość pozycji „${line.name}” musi być dodatnia.`);
    }
    const done =
      kind === "delivered" ? line.deliveredQuantityMilli : line.invoicedQuantityMilli;
    if (done + input.quantityMilli > line.quantityMilli) {
      throw new SalesError(
        409,
        `Pozycja „${line.name}”: zamówiono ${(line.quantityMilli / 1000).toLocaleString("pl-PL")}, zrealizowano ${(done / 1000).toLocaleString("pl-PL")} — nie można zrealizować więcej niż zamówiono.`,
      );
    }
    return { line, quantityMilli: input.quantityMilli };
  });
}

async function refreshOrderStatus(
  pool: Pool,
  organizationId: string,
  orderId: string,
): Promise<void> {
  const order = await getSalesOrder(pool, organizationId, orderId);
  if (!order) return;
  const status = deriveOrderStatus({ current: order.status, lines: order.lines });
  if (status !== order.status) {
    await pool.query(
      `update sales_orders set status = $3, updated_at = now()
        where organization_id = $1 and id = $2`,
      [organizationId, orderId, status],
    );
  }
}

export async function fulfillOrderWz(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  orderId: string,
  input: {
    lines: readonly FulfillLineInput[];
    warehouseId?: string | null;
    occurredOn?: string | null;
  },
) {
  const order = await getSalesOrder(pool, organizationId, orderId);
  if (!order) throw new SalesError(404, "Nie znaleziono zamówienia.");
  if (order.status === "cancelled") {
    throw new SalesError(409, "Zamówienie jest anulowane.");
  }
  const picked = validateFulfillLines(order, input.lines, "delivered");
  for (const { line } of picked) {
    if (!line.productId) {
      throw new SalesError(422, `Pozycja „${line.name}” nie jest produktem magazynowym — WZ dotyczy tylko towarów.`);
    }
  }
  const warehouseId = await defaultWarehouseId(pool, organizationId, input.warehouseId);
  const occurredOn = input.occurredOn || today();
  const movements: { documentNumber: string; evidenceId: string; valueMinor: number }[] = [];
  for (const { line, quantityMilli } of picked) {
    const movement = await recordMovement(pool, {
      organizationId,
      actorUserId,
      movementType: "WZ",
      warehouseId,
      productId: line.productId as string,
      occurredOn,
      quantityMilli,
      note: `WZ do zamówienia ${order.number}: ${line.name}`,
    });
    movements.push({
      documentNumber: movement.documentNumber,
      evidenceId: movement.evidenceId,
      valueMinor: movement.valueMinor,
    });
    await pool.query(
      `update sales_order_lines
          set delivered_quantity_milli = delivered_quantity_milli + $3
        where organization_id = $1 and id = $2`,
      [organizationId, line.id, quantityMilli],
    );
    await pool.query(
      `insert into sales_order_fulfillments
         (organization_id, order_id, order_line_id, kind, quantity_milli,
          movement_id, created_by)
       values ($1,$2,$3,'wz',$4,$5,$6)`,
      [organizationId, orderId, line.id, quantityMilli, movement.movementId, actorUserId],
    );
    // Consume this order's reservations for the line, oldest first.
    let remaining = quantityMilli;
    const { rows: reservations } = await pool.query(
      `select id, quantity_milli from stock_reservations
        where organization_id = $1 and order_line_id = $2
          and status = 'active' order by created_at`,
      [organizationId, line.id],
    );
    for (const reservation of reservations as Record<string, unknown>[]) {
      if (remaining <= 0) break;
      const reservedQty = Number(reservation.quantity_milli);
      if (reservedQty <= remaining) {
        await pool.query(
          `update stock_reservations set status = 'consumed', updated_at = now()
            where id = $1`,
          [reservation.id],
        );
        remaining -= reservedQty;
      } else {
        await pool.query(
          `update stock_reservations
              set quantity_milli = quantity_milli - $2, updated_at = now()
            where id = $1`,
          [reservation.id, remaining],
        );
        remaining = 0;
      }
    }
  }
  await refreshOrderStatus(pool, organizationId, orderId);
  return {
    order: await getSalesOrder(pool, organizationId, orderId),
    movements,
    totalCogsMinor: movements.reduce((sum, m) => sum - m.valueMinor, 0),
  };
}

export async function invoiceOrder(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  orderId: string,
  input: {
    lines: readonly FulfillLineInput[];
    issueDate?: string | null;
    saleDate?: string | null;
  },
) {
  const order = await getSalesOrder(pool, organizationId, orderId);
  if (!order) throw new SalesError(404, "Nie znaleziono zamówienia.");
  if (order.status === "cancelled") {
    throw new SalesError(409, "Zamówienie jest anulowane.");
  }
  if (order.settled) {
    throw new SalesError(409, "Zamówienie ma już fakturę rozliczeniową (ROZ) — faktura częściowa nie ma zastosowania.");
  }
  const picked = validateFulfillLines(order, input.lines, "invoiced");
  const org = await organizationProfile(pool, organizationId);
  const issueDate = input.issueDate || today();
  const invoiceLines: InvoiceLineInput[] = picked.map(({ line, quantityMilli }) => ({
    name: line.name,
    unit: line.unit,
    quantityMilli,
    unitNetMinor: line.unitNetMinor,
    vatRate: line.vatRate as VatRate,
    productId: line.productId,
  }));
  const totals = computeInvoice(invoiceLines);
  const { rows: orderRows } = await pool.query(
    `select buyer_address_line1, buyer_address_line2, exemption_basis
       from sales_orders where organization_id = $1 and id = $2`,
    [organizationId, orderId],
  );
  const orderRow = orderRows[0] as Record<string, unknown>;
  const row = await createInvoice(pool, {
    organizationId,
    actorUserId,
    invoice: {
      sellerName: org.legalName,
      sellerNip: org.nip ?? "",
      sellerAddressLine1: org.addressLine1 ?? "",
      sellerAddressLine2: org.addressLine2,
      buyerName: order.buyerName,
      buyerNip: order.buyerNip,
      buyerAddressLine1: (orderRow.buyer_address_line1 as string | null) ?? null,
      buyerAddressLine2: (orderRow.buyer_address_line2 as string | null) ?? null,
      issueDate,
      saleDate: input.saleDate || null,
      paymentDueDate: addDays(issueDate, order.paymentTermsDays ?? 14),
      currency: order.currency as "PLN" | "EUR" | "USD",
      exemptionBasis: (orderRow.exemption_basis as string | null) ?? null,
      lines: invoiceLines,
    },
    totals,
  });
  await pool.query(
    `update sales_invoices set order_id = $3
      where organization_id = $1 and id = $2`,
    [organizationId, row.id, orderId],
  );
  for (const [index, { line, quantityMilli }] of picked.entries()) {
    await pool.query(
      `update sales_invoice_lines set order_line_id = $3
        where organization_id = $1 and invoice_id = $2 and ordinal = $4`,
      [organizationId, row.id, line.id, index + 1],
    );
    await pool.query(
      `update sales_order_lines
          set invoiced_quantity_milli = invoiced_quantity_milli + $3
        where organization_id = $1 and id = $2`,
      [organizationId, line.id, quantityMilli],
    );
    await pool.query(
      `insert into sales_order_fulfillments
         (organization_id, order_id, order_line_id, kind, quantity_milli,
          invoice_id, created_by)
       values ($1,$2,$3,'invoice',$4,$5,$6)`,
      [organizationId, orderId, line.id, quantityMilli, row.id, actorUserId],
    );
  }
  if (order.opportunityId) {
    await pool.query(
      `update crm_opportunities set sales_invoice_id = $3, updated_at = now()
        where organization_id = $1 and id = $2`,
      [organizationId, order.opportunityId, row.id],
    );
  }
  return {
    order: await getSalesOrder(pool, organizationId, orderId),
    invoice: invoiceView(row),
  };
}

export async function advanceForOrder(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  orderId: string,
  input: { advanceGrossMinor: number; issueDate?: string; receivedDate?: string },
) {
  const issueDate = input.issueDate || today();
  const row = await createAdvanceInvoice(pool, {
    organizationId,
    actorUserId,
    orderId,
    issueDate,
    receivedDate: input.receivedDate || issueDate,
    advanceGrossMinor: input.advanceGrossMinor,
  });
  return {
    order: await getSalesOrder(pool, organizationId, orderId),
    invoice: invoiceView(row),
  };
}

/* ------------------------------ aggregate / agents ------------------------- */

export async function getSales(pool: Pool, organizationId: string) {
  await expireOffers(pool, organizationId);
  const [settings, offers, orders] = await Promise.all([
    getSalesSettings(pool, organizationId),
    listOffers(pool, organizationId),
    listSalesOrders(pool, organizationId),
  ]);
  const { rows: priceLists } = await pool.query(
    // Pozycje jako podzapytanie skorelowane zamiast jsonb_agg + filter:
    // przenośne między PostgreSQL a D1 (port D1, docs/D1_PORT.md),
    // semantyka ta sama (brak pozycji = '[]').
    `select l.id, l.name, l.segment, l.currency, l.active,
            coalesce((select jsonb_agg(jsonb_build_object(
              'id', i.id, 'productId', i.product_id,
              'productName', p.name, 'sku', p.sku,
              'unitNetMinor', i.unit_net_minor,
              'minQuantityMilli', i.min_quantity_milli,
              'validFrom', i.valid_from, 'validTo', i.valid_to)
              order by p.name)
              from price_list_items i
              left join products p on p.id = i.product_id
             where i.price_list_id = l.id), '[]') as items
       from price_lists l
      where l.organization_id = $1
      order by l.name`,
    [organizationId],
  );
  const { rows: products } = await pool.query(
    `select p.id, p.sku, p.name, p.unit, p.vat_rate, p.sale_price_net_minor,
            coalesce(sum(b.quantity_milli), 0) as on_hand,
            coalesce((select sum(r.quantity_milli) from stock_reservations r
                       where r.organization_id = p.organization_id
                         and r.product_id = p.id and r.status = 'active'), 0)
              as reserved
       from products p
       left join stock_balances b
         on b.organization_id = p.organization_id and b.product_id = p.id
      where p.organization_id = $1 and p.active
      group by p.id order by p.name limit 200`,
    [organizationId],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const { rows: counterparties } = await pool.query(
    `select id, name, nip, email, segment, payment_terms_days
       from counterparties
      where organization_id = $1 and merged_into_id is null
        and kind in ('customer','both')
      order by name limit 200`,
    [organizationId],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const { rows: opportunities } = await pool.query(
    `select id, title, stage, value_minor, currency, counterparty_id
       from crm_opportunities
      where organization_id = $1 and stage not in ('won','lost')
      order by created_at desc limit 100`,
    [organizationId],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const analytics = offerAnalytics(
    offers.map((o) => ({
      status: o.status, grossMinor: o.grossMinor, currency: o.currency,
      sentAt: o.sentAt, acceptedAt: o.acceptedAt,
      rejectionReason: o.rejectionReason,
    })),
  );
  const openOrders = orders.filter(
    (o) => o.status !== "completed" && o.status !== "cancelled",
  );
  return {
    asOf: today(),
    settings,
    offers,
    orders,
    priceLists: (priceLists as Record<string, unknown>[]).map((row) => ({
      id: row.id as string,
      name: row.name as string,
      segment: (row.segment as string | null) ?? null,
      currency: row.currency as string,
      active: Boolean(row.active),
      items: row.items as unknown[],
    })),
    products: (products as Record<string, unknown>[]).map((row) => ({
      id: row.id as string,
      sku: row.sku as string,
      name: row.name as string,
      unit: row.unit as string,
      vatRate: row.vat_rate as string,
      salePriceNetMinor: Number(row.sale_price_net_minor),
      onHandMilli: Number(row.on_hand),
      reservedMilli: Number(row.reserved),
      availableMilli: availableMilli(Number(row.on_hand), Number(row.reserved)),
    })),
    counterparties: (counterparties as Record<string, unknown>[]).map((row) => ({
      id: row.id as string,
      name: row.name as string,
      nip: (row.nip as string | null) ?? null,
      email: (row.email as string | null) ?? null,
      segment: (row.segment as string | null) ?? null,
      paymentTermsDays:
        row.payment_terms_days === null ? null : Number(row.payment_terms_days),
    })),
    opportunities: (opportunities as Record<string, unknown>[]).map((row) => ({
      id: row.id as string,
      title: row.title as string,
      stage: row.stage as string,
      valueMinor: Number(row.value_minor),
      currency: row.currency as string,
      counterpartyId: (row.counterparty_id as string | null) ?? null,
    })),
    analytics: {
      ...analytics,
      openOrders: openOrders.length,
      overdueOrders: openOrders.filter((o) => o.overdue).length,
      backlogNetMinor: openOrders.reduce((sum, o) => sum + o.backlogNetMinor, 0),
    },
  };
}

export async function loadSalesAgentContext(
  pool: Pool,
  organizationId: string,
  asOf: string = today(),
) {
  try {
    await expireOffers(pool, organizationId);
    const settings = await getSalesSettings(pool, organizationId);
    const { rows: expiring } = await pool.query(
      `select id, number, buyer_name, gross_minor, currency,
              valid_until::text as valid_until, status
         from sales_offers
        where organization_id = $1 and status in ('sent','viewed')
          and valid_until <= $2::date + $3::int
          and valid_until >= $2::date
        order by valid_until limit 20`,
      [organizationId, asOf, settings.reminderDaysBefore],
    );
    const orders = await listSalesOrders(pool, organizationId);
    const open = orders.filter(
      (o) => o.status !== "completed" && o.status !== "cancelled",
    );
    return {
      expiringOffers: (expiring as Record<string, unknown>[]).map((row) => ({
        id: row.id as string,
        number: row.number as string,
        buyerName: row.buyer_name as string,
        grossMinor: Number(row.gross_minor),
        currency: row.currency as string,
        validUntil: dateText(row.valid_until) as string,
        status: row.status as string,
      })),
      openOrders: open.length,
      overdueOrders: open
        .filter((o) => o.overdue)
        .map((o) => ({
          id: o.id, number: o.number, buyerName: o.buyerName,
          expectedDeliveryDate: o.expectedDeliveryDate as string,
          backlogNetMinor: o.backlogNetMinor,
        })),
      backlogNetMinor: open.reduce((sum, o) => sum + o.backlogNetMinor, 0),
    };
  } catch {
    return undefined;
  }
}

export type SalesAgentContext = NonNullable<
  Awaited<ReturnType<typeof loadSalesAgentContext>>
>;

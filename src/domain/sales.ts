import { vatRateBps, type VatRate } from "./invoices.ts";

/**
 * Sales offers and orders (oferty i zamówienia sprzedaży) — pure domain.
 *
 * Money is integer minor units, quantity integer milli-units, discounts
 * and margins integer basis points (10000 = 100%). Line net before
 * discounts is round-half-up(qty * unit / 1000) in BigInt, the line
 * discount applies next, then the overall discount is allocated across
 * lines proportionally to their discounted net with largest-remainder
 * rounding, so allocated parts always sum to the overall discount to
 * the grosz. VAT is rounded per line on the final net, exactly like
 * invoices, so an accepted offer converts to an order/invoice without
 * a grosz of drift.
 */

export type OfferStatus =
  | "draft"
  | "sent"
  | "viewed"
  | "accepted"
  | "rejected"
  | "expired";

export const OFFER_STATUSES: readonly OfferStatus[] = [
  "draft", "sent", "viewed", "accepted", "rejected", "expired",
];

/** Statuses in which the seller may still edit (sent/viewed edits bump
 * the version and return the offer to draft; see the service). */
export function offerEditable(status: OfferStatus): boolean {
  return status === "draft" || status === "sent" || status === "viewed";
}

/** An offer past its validity date can no longer be accepted. The date
 * itself is the last valid day (inclusive). */
export function offerExpiredOn(validUntil: string, today: string): boolean {
  return today > validUntil;
}

export interface OfferLineInput {
  readonly productId?: string | null;
  readonly name: string;
  readonly unit: string | null;
  readonly quantityMilli: number;
  /** List net unit price in minor units, before discounts. */
  readonly unitNetMinor: number;
  readonly vatRate: VatRate;
  /** Line discount, basis points 0..10000. */
  readonly discountBps?: number;
  /** Warehouse unit cost snapshot for the margin guard, when known. */
  readonly unitCostMinor?: number | null;
}

export interface ComputedOfferLine extends OfferLineInput {
  readonly discountBps: number;
  /** Net before any discount. */
  readonly netBeforeDiscountMinor: number;
  readonly lineDiscountMinor: number;
  readonly overallDiscountMinor: number;
  readonly netMinor: number;
  readonly vatMinor: number;
  readonly grossMinor: number;
  /** Effective net unit price after both discounts (rounded). */
  readonly effectiveUnitNetMinor: number;
}

export interface OfferTotals {
  readonly lines: readonly ComputedOfferLine[];
  readonly netBeforeDiscountMinor: number;
  readonly discountMinor: number;
  readonly netMinor: number;
  readonly vatMinor: number;
  readonly grossMinor: number;
}

function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

export function validateOfferLines(
  lines: readonly OfferLineInput[],
  overallDiscountBps: number,
): string | null {
  if (!Array.isArray(lines) || lines.length === 0) {
    return "Oferta musi mieć co najmniej jedną pozycję.";
  }
  if (lines.length > 200) return "Oferta może mieć najwyżej 200 pozycji.";
  if (
    !Number.isSafeInteger(overallDiscountBps) ||
    overallDiscountBps < 0 ||
    overallDiscountBps > 10000
  ) {
    return "Rabat całościowy musi być w zakresie 0–100%.";
  }
  for (const line of lines) {
    if (!line.name?.trim()) return "Podaj nazwę pozycji oferty.";
    if (!Number.isSafeInteger(line.quantityMilli) || line.quantityMilli <= 0) {
      return "Ilość pozycji oferty musi być dodatnia.";
    }
    if (!Number.isSafeInteger(line.unitNetMinor) || line.unitNetMinor < 0) {
      return "Cena netto pozycji oferty nie może być ujemna.";
    }
    const bps = line.discountBps ?? 0;
    if (!Number.isSafeInteger(bps) || bps < 0 || bps > 10000) {
      return "Rabat pozycji musi być w zakresie 0–100%.";
    }
    if (!["23", "8", "5", "0", "zw"].includes(line.vatRate)) {
      return "Wybierz stawkę VAT: 23, 8, 5, 0 albo zw.";
    }
  }
  return null;
}

export function computeOffer(
  lines: readonly OfferLineInput[],
  overallDiscountBps = 0,
): OfferTotals {
  const staged = lines.map((line) => {
    const discountBps = line.discountBps ?? 0;
    const netBefore = Number(
      divRoundHalfUp(
        BigInt(line.quantityMilli) * BigInt(line.unitNetMinor),
        1000n,
      ),
    );
    const lineDiscount = Number(
      divRoundHalfUp(BigInt(netBefore) * BigInt(discountBps), 10000n),
    );
    return { line, discountBps, netBefore, lineDiscount, afterLine: netBefore - lineDiscount };
  });
  const subtotal = staged.reduce((sum, s) => sum + s.afterLine, 0);
  const overallDiscount = Number(
    divRoundHalfUp(BigInt(subtotal) * BigInt(overallDiscountBps), 10000n),
  );
  // Largest-remainder allocation of the overall discount.
  const allocations = staged.map((s) => {
    if (subtotal === 0 || overallDiscount === 0) return { floor: 0, remainder: 0n };
    const exact = BigInt(overallDiscount) * BigInt(s.afterLine);
    return {
      floor: Number(exact / BigInt(subtotal)),
      remainder: exact % BigInt(subtotal),
    };
  });
  let leftover = overallDiscount - allocations.reduce((sum, a) => sum + a.floor, 0);
  const order = allocations
    .map((a, index) => ({ index, remainder: a.remainder }))
    .sort((a, b) => (a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1));
  for (const entry of order) {
    if (leftover <= 0) break;
    allocations[entry.index].floor += 1;
    leftover -= 1;
  }
  const computed: ComputedOfferLine[] = staged.map((s, index) => {
    const overall = allocations[index].floor;
    const netMinor = s.afterLine - overall;
    const vatMinor = Number(
      divRoundHalfUp(BigInt(netMinor) * BigInt(vatRateBps(s.line.vatRate)), 10000n),
    );
    return {
      ...s.line,
      discountBps: s.discountBps,
      netBeforeDiscountMinor: s.netBefore,
      lineDiscountMinor: s.lineDiscount,
      overallDiscountMinor: overall,
      netMinor,
      vatMinor,
      grossMinor: netMinor + vatMinor,
      effectiveUnitNetMinor:
        s.line.quantityMilli > 0
          ? Number(divRoundHalfUp(BigInt(netMinor) * 1000n, BigInt(s.line.quantityMilli)))
          : 0,
    };
  });
  return {
    lines: computed,
    netBeforeDiscountMinor: computed.reduce((sum, l) => sum + l.netBeforeDiscountMinor, 0),
    discountMinor: computed.reduce(
      (sum, l) => sum + l.lineDiscountMinor + l.overallDiscountMinor, 0,
    ),
    netMinor: computed.reduce((sum, l) => sum + l.netMinor, 0),
    vatMinor: computed.reduce((sum, l) => sum + l.vatMinor, 0),
    grossMinor: computed.reduce((sum, l) => sum + l.grossMinor, 0),
  };
}

/* ------------------------------- price lists ------------------------------ */

export interface PriceListEntry {
  readonly priceListId: string;
  readonly productId: string;
  readonly segment: string | null;
  readonly currency: string;
  readonly unitNetMinor: number;
  /** Quantity tier threshold (milli-units); 0 = any quantity. */
  readonly minQuantityMilli: number;
  /** Promo window; null bounds are open. */
  readonly validFrom: string | null;
  readonly validTo: string | null;
  readonly active: boolean;
}

export interface ResolvedPrice {
  readonly unitNetMinor: number;
  readonly priceListId: string;
  readonly segmentSpecific: boolean;
  readonly promotional: boolean;
  readonly minQuantityMilli: number;
}

/**
 * Deterministic price resolution. Candidates must match product and
 * currency, be active, cover the quantity tier and the date, and either
 * target the counterparty segment or be generic. Ranking: segment-
 * specific beats generic, a dated promo beats an undated entry, a
 * higher quantity tier beats a lower one, then the lower price wins.
 */
export function resolvePrice(
  entries: readonly PriceListEntry[],
  input: {
    productId: string;
    segment: string | null;
    currency: string;
    quantityMilli: number;
    onDate: string;
  },
): ResolvedPrice | null {
  const candidates = entries.filter(
    (entry) =>
      entry.active &&
      entry.productId === input.productId &&
      entry.currency === input.currency &&
      (entry.segment === null || entry.segment === input.segment) &&
      input.quantityMilli >= entry.minQuantityMilli &&
      (entry.validFrom === null || input.onDate >= entry.validFrom) &&
      (entry.validTo === null || input.onDate <= entry.validTo),
  );
  if (candidates.length === 0) return null;
  const ranked = [...candidates].sort((a, b) => {
    const segA = a.segment !== null ? 1 : 0;
    const segB = b.segment !== null ? 1 : 0;
    if (segA !== segB) return segB - segA;
    const promoA = a.validFrom !== null || a.validTo !== null ? 1 : 0;
    const promoB = b.validFrom !== null || b.validTo !== null ? 1 : 0;
    if (promoA !== promoB) return promoB - promoA;
    if (a.minQuantityMilli !== b.minQuantityMilli) {
      return b.minQuantityMilli - a.minQuantityMilli;
    }
    return a.unitNetMinor - b.unitNetMinor;
  });
  const best = ranked[0];
  return {
    unitNetMinor: best.unitNetMinor,
    priceListId: best.priceListId,
    segmentSpecific: best.segment !== null,
    promotional: best.validFrom !== null || best.validTo !== null,
    minQuantityMilli: best.minQuantityMilli,
  };
}

/* --------------------------------- margin --------------------------------- */

export type MarginMode = "warn" | "block";

export interface MarginCheck {
  readonly lineIndex: number;
  readonly name: string;
  /** (effective price - cost) / effective price, bps; null when the
   * cost is unknown or the price is zero — never invented. */
  readonly marginBps: number | null;
  readonly belowMinimum: boolean;
}

export function marginBps(effectiveUnitNetMinor: number, unitCostMinor: number): number | null {
  if (effectiveUnitNetMinor <= 0) return null;
  return Math.round(
    ((effectiveUnitNetMinor - unitCostMinor) * 10000) / effectiveUnitNetMinor,
  );
}

export function checkMargins(
  lines: readonly ComputedOfferLine[],
  minMarginBps: number,
): MarginCheck[] {
  return lines.map((line, index) => {
    const margin =
      line.unitCostMinor === null || line.unitCostMinor === undefined
        ? null
        : marginBps(line.effectiveUnitNetMinor, line.unitCostMinor);
    return {
      lineIndex: index,
      name: line.name,
      marginBps: margin,
      belowMinimum: margin !== null && margin < minMarginBps,
    };
  });
}

/* ------------------------------ stock / orders ----------------------------- */

/** Quantity that can still be promised: on hand minus active
 * reservations of other orders. May be negative when oversold. */
export function availableMilli(onHandMilli: number, reservedMilli: number): number {
  return onHandMilli - reservedMilli;
}

export type OrderFulfillmentStatus =
  | "draft"
  | "confirmed"
  | "partially_delivered"
  | "completed"
  | "cancelled";

/** Derive the fulfillment status from delivered quantities. Services
 * (lines without a product) do not block completion. */
export function deriveOrderStatus(input: {
  current: string;
  lines: readonly {
    productId: string | null;
    quantityMilli: number;
    deliveredQuantityMilli: number;
  }[];
}): OrderFulfillmentStatus {
  if (input.current === "cancelled") return "cancelled";
  if (input.current === "draft") return "draft";
  const stocked = input.lines.filter((line) => line.productId !== null);
  if (stocked.length === 0) return "confirmed";
  const anyDelivered = stocked.some((line) => line.deliveredQuantityMilli > 0);
  const allDelivered = stocked.every(
    (line) => line.deliveredQuantityMilli >= line.quantityMilli,
  );
  if (allDelivered) return "completed";
  if (anyDelivered) return "partially_delivered";
  return "confirmed";
}

/** Backlog value still to deliver/invoice, net minor units. */
export function backlogNetMinor(
  lines: readonly {
    quantityMilli: number;
    invoicedQuantityMilli: number;
    unitNetMinor: number;
  }[],
): number {
  return lines.reduce((sum, line) => {
    const remaining = Math.max(0, line.quantityMilli - line.invoicedQuantityMilli);
    return (
      sum +
      Number(divRoundHalfUp(BigInt(remaining) * BigInt(line.unitNetMinor), 1000n))
    );
  }, 0);
}

/* -------------------------------- analytics -------------------------------- */

export interface OfferAnalyticsInput {
  readonly status: OfferStatus;
  readonly grossMinor: number;
  readonly currency: string;
  readonly sentAt: string | null;
  readonly acceptedAt: string | null;
  readonly rejectionReason: string | null;
}

export interface OfferAnalytics {
  readonly total: number;
  readonly byStatus: Record<OfferStatus, number>;
  /** Accepted / (accepted + rejected + expired), percent 0..100 with
   * one decimal; null when nothing has closed yet. */
  readonly conversionPct: number | null;
  readonly averageGrossMinor: number | null;
  readonly averageAcceptanceHours: number | null;
  readonly lostReasons: readonly { reason: string; count: number }[];
}

export function offerAnalytics(
  offers: readonly OfferAnalyticsInput[],
): OfferAnalytics {
  const byStatus: Record<OfferStatus, number> = {
    draft: 0, sent: 0, viewed: 0, accepted: 0, rejected: 0, expired: 0,
  };
  for (const offer of offers) byStatus[offer.status] += 1;
  const closed = byStatus.accepted + byStatus.rejected + byStatus.expired;
  const conversionPct =
    closed === 0
      ? null
      : Math.round((byStatus.accepted / closed) * 1000) / 10;
  const averageGrossMinor =
    offers.length === 0
      ? null
      : Math.round(offers.reduce((sum, o) => sum + o.grossMinor, 0) / offers.length);
  const acceptanceHours = offers
    .filter((o) => o.sentAt && o.acceptedAt)
    .map(
      (o) =>
        (new Date(o.acceptedAt as string).getTime() -
          new Date(o.sentAt as string).getTime()) /
        3_600_000,
    );
  const averageAcceptanceHours =
    acceptanceHours.length === 0
      ? null
      : Math.round(
          (acceptanceHours.reduce((sum, h) => sum + h, 0) / acceptanceHours.length) * 10,
        ) / 10;
  const reasons = new Map<string, number>();
  for (const offer of offers) {
    if (offer.status === "rejected" || offer.status === "expired") {
      const reason =
        offer.rejectionReason?.trim() ||
        (offer.status === "expired" ? "Wygasła bez odpowiedzi" : "Bez podanego powodu");
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }
  }
  return {
    total: offers.length,
    byStatus,
    conversionPct,
    averageGrossMinor,
    averageAcceptanceHours,
    lostReasons: [...reasons.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count),
  };
}

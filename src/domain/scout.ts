/**
 * SALDO SCOUT — opportunity and signal detection (Etap III).
 *
 * Internal signals are deterministic rules over the organization's own
 * confirmed data (sales invoices, bank transactions, twin aggregates).
 * External data comes only from official public sources with a source
 * link and fetch date (NBP table A); a failed fetch yields an explicit
 * error, never invented "market news". Every signal carries evidence
 * and, when computable, an estimated value with its basis. SCOUT only
 * recommends — it never contacts customers or spends money.
 */
import type { FindingDraft } from "./agents.ts";
import { diffDays } from "./twin.ts";

export type ScoutSignalType =
  | "growing-buyer"
  | "dormant-buyer"
  | "cost-outpacing-revenue"
  | "revenue-seasonality"
  | "cash-surplus"
  | "soft-collections"
  | "fx-exposure"
  | "low-stock";

export interface ScoutEvidence {
  readonly kind:
    | "invoice"
    | "transaction"
    | "document"
    | "external-source"
    | "inventory-item";
  readonly id: string;
  readonly label: string;
}

export interface ScoutSignal {
  readonly type: ScoutSignalType;
  readonly title: string;
  readonly description: string;
  readonly evidence: readonly ScoutEvidence[];
  /** Estimated opportunity value in grosze; null when not computable. */
  readonly estimatedValueMinor: number | null;
  readonly valueBasis: string | null;
  readonly recommendation: string;
  readonly dedupeKey: string;
}

export interface ScoutInvoiceInput {
  readonly id: string;
  readonly number: string;
  readonly buyerName: string;
  readonly buyerNip: string | null;
  readonly issueDate: string;
  readonly netMinor: number;
  readonly grossMinor: number;
  readonly status: string;
}

export interface ScoutTransactionInput {
  readonly id: string;
  readonly bookingDate: string;
  readonly amountMinor: number;
  readonly category: string;
}

export interface ScoutInput {
  readonly asOf: string;
  readonly invoices: readonly ScoutInvoiceInput[];
  readonly transactions: readonly ScoutTransactionInput[];
  /** Free cash (Grant Firewall applied); null = unknown. */
  readonly cashFreeMinor: number | null;
  readonly outflow90Minor: number;
  readonly overdueReceivablesMinor: number;
  readonly overdueReceivablesCount: number;
  /** Products at/below reorder level from the inventory register. */
  readonly lowStock?: readonly {
    productId: string;
    sku: string;
    name: string;
    unit: string;
    quantityMilli: number;
    reorderLevelMilli: number;
  }[];
}

function zl(minor: number): string {
  return `${(minor / 100).toLocaleString("pl-PL", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} zł`;
}

const COUNTED_STATUSES = new Set(["sent", "accepted", "draft", "imported"]);

function buyerKey(invoice: ScoutInvoiceInput): string {
  return invoice.buyerNip ?? invoice.buyerName.trim().toLowerCase();
}

/**
 * Internal SCOUT signals. Thresholds are deliberately conservative so a
 * signal means something: growth needs a real base, dormancy needs a
 * previously regular buyer, cost signals need material amounts.
 */
export function scoutSignals(input: ScoutInput): ScoutSignal[] {
  const signals: ScoutSignal[] = [];
  const invoices = input.invoices.filter((i) => COUNTED_STATUSES.has(i.status));

  // --- Growing buyers: revenue last 90 days vs the previous 90. ---
  const byBuyer = new Map<string, ScoutInvoiceInput[]>();
  for (const invoice of invoices) {
    const list = byBuyer.get(buyerKey(invoice)) ?? [];
    list.push(invoice);
    byBuyer.set(buyerKey(invoice), list);
  }
  for (const list of byBuyer.values()) {
    const recent = list.filter((i) => {
      const age = diffDays(i.issueDate, input.asOf);
      return age >= 0 && age < 90;
    });
    const previous = list.filter((i) => {
      const age = diffDays(i.issueDate, input.asOf);
      return age >= 90 && age < 180;
    });
    const recentMinor = recent.reduce((sum, i) => sum + i.netMinor, 0);
    const previousMinor = previous.reduce((sum, i) => sum + i.netMinor, 0);
    if (
      recent.length >= 2 &&
      previousMinor >= 500_00 &&
      recentMinor >= previousMinor * 1.3 &&
      recentMinor - previousMinor >= 500_00
    ) {
      const buyer = recent[0].buyerName;
      signals.push({
        type: "growing-buyer",
        title: `Rosnący kontrahent: ${buyer}`,
        description: `Przychody netto od ${buyer} wzrosły z ${zl(previousMinor)} do ${zl(recentMinor)} (ostatnie 90 dni vs poprzednie 90, ${recent.length} faktur). To sygnał do rozmowy o szerszej współpracy, zanim zrobi to konkurencja.`,
        evidence: recent.slice(0, 5).map((i) => ({
          kind: "invoice" as const,
          id: i.id,
          label: `${i.number}: ${zl(i.netMinor)} netto`,
        })),
        estimatedValueMinor: recentMinor - previousMinor,
        valueBasis: "przyrost przychodów netto z ostatnich 90 dni względem poprzednich 90",
        recommendation:
          "Zaproponuj rozszerzenie zakresu, pakiet lub umowę ramową; zweryfikuj limity i terminy płatności przed zwiększeniem ekspozycji.",
        dedupeKey: `scout:growing-buyer:${buyerKey(recent[0])}`,
      });
    }
  }

  // --- Dormant buyers: regular before, silent for over 90 days. ---
  for (const list of byBuyer.values()) {
    const sorted = [...list].sort((a, b) => a.issueDate.localeCompare(b.issueDate));
    const last = sorted[sorted.length - 1];
    if (!last) continue;
    const silenceDays = diffDays(last.issueDate, input.asOf);
    if (silenceDays <= 90 || silenceDays > 365) continue;
    const history = sorted.filter(
      (i) => diffDays(i.issueDate, input.asOf) <= 365,
    );
    if (history.length < 3) continue;
    const spanDays = diffDays(history[0].issueDate, last.issueDate);
    if (spanDays < 60) continue; // was a burst, not regularity
    const totalMinor = history.reduce((sum, i) => sum + i.netMinor, 0);
    const averageMinor = Math.round(totalMinor / history.length);
    signals.push({
      type: "dormant-buyer",
      title: `Uśpiony klient: ${last.buyerName}`,
      description: `${last.buyerName} kupował regularnie (${history.length} faktur, średnio ${zl(averageMinor)} netto), ale ostatnia faktura ${last.number} jest sprzed ${silenceDays} dni. Klient mógł przejść do konkurencji albo wstrzymać zamówienia.`,
      evidence: history.slice(-5).map((i) => ({
        kind: "invoice" as const,
        id: i.id,
        label: `${i.number} (${i.issueDate}): ${zl(i.netMinor)} netto`,
      })),
      estimatedValueMinor: averageMinor,
      valueBasis: "średnia wartość netto faktury tego klienta z ostatnich 12 miesięcy",
      recommendation:
        "Odezwij się do klienta z konkretną ofertą powrotu; najpierw sprawdź, czy nie ma zaległości płatniczych.",
      dedupeKey: `scout:dormant-buyer:${buyerKey(last)}`,
    });
  }

  // --- Cost categories growing faster than revenue (renegotiation). ---
  const revenueWindow = (fromAge: number, toAge: number) =>
    invoices
      .filter((i) => {
        const age = diffDays(i.issueDate, input.asOf);
        return age >= toAge && age < fromAge;
      })
      .reduce((sum, i) => sum + i.netMinor, 0);
  const revenueRecent = revenueWindow(90, 0);
  const revenuePrevious = revenueWindow(180, 90);
  const revenueGrowth =
    revenuePrevious > 0
      ? (revenueRecent - revenuePrevious) / revenuePrevious
      : null;
  const costWindow = (fromAge: number, toAge: number) => {
    const map = new Map<string, number>();
    for (const tx of input.transactions) {
      if (tx.amountMinor >= 0) continue;
      const age = diffDays(tx.bookingDate, input.asOf);
      if (age < toAge || age >= fromAge) continue;
      map.set(tx.category, (map.get(tx.category) ?? 0) + -tx.amountMinor);
    }
    return map;
  };
  const costsRecent = costWindow(90, 0);
  const costsPrevious = costWindow(180, 90);
  for (const [category, recentMinor] of costsRecent) {
    const previousMinor = costsPrevious.get(category) ?? 0;
    if (previousMinor < 500_00) continue;
    const growth = (recentMinor - previousMinor) / previousMinor;
    const delta = recentMinor - previousMinor;
    const outpaces =
      revenueGrowth === null ? growth > 0.3 : growth > revenueGrowth + 0.2;
    if (outpaces && delta >= 500_00) {
      signals.push({
        type: "cost-outpacing-revenue",
        title: `Koszty rosną szybciej niż przychody: ${category}`,
        description: `Wydatki kategorii „${category}” wzrosły z ${zl(previousMinor)} do ${zl(recentMinor)} (+${Math.round(growth * 100)}%, 90 dni vs poprzednie 90)${revenueGrowth !== null ? `, podczas gdy przychody zmieniły się o ${Math.round(revenueGrowth * 100)}%` : ""}. To kandydat do renegocjacji warunków.`,
        evidence: [],
        estimatedValueMinor: delta,
        valueBasis: "przyrost wydatków kategorii z ostatnich 90 dni względem poprzednich 90",
        recommendation:
          "Przeanalizuj umowy tej kategorii, poproś o ofertę alternatywną i renegocjuj ceny lub zakres.",
        dedupeKey: `scout:cost-outpacing:${category}`,
      });
    }
  }

  // --- Revenue seasonality over the last 12 months. ---
  const monthly = new Map<string, number>();
  for (const invoice of invoices) {
    const age = diffDays(invoice.issueDate, input.asOf);
    if (age < 0 || age > 365) continue;
    const month = invoice.issueDate.slice(0, 7);
    monthly.set(month, (monthly.get(month) ?? 0) + invoice.netMinor);
  }
  if (monthly.size >= 6) {
    const values = [...monthly.entries()].sort((a, b) => a[1] - b[1]);
    const median = values[Math.floor(values.length / 2)][1];
    const [peakMonth, peakMinor] = values[values.length - 1];
    const [troughMonth, troughMinor] = values[0];
    if (median > 0 && peakMinor >= median * 1.5) {
      signals.push({
        type: "revenue-seasonality",
        title: "Sezonowość przychodów",
        description: `Najsilniejszy miesiąc (${peakMonth}: ${zl(peakMinor)} netto) jest co najmniej 1,5× mediany miesięcznej (${zl(median)}); najsłabszy to ${troughMonth} (${zl(troughMinor)}). Planuj zapasy, obsadę i bufor gotówki pod ten rytm.`,
        evidence: [],
        estimatedValueMinor: null,
        valueBasis: null,
        recommendation:
          "Uwzględnij sezonowość w prognozie i planie zakupów; w słabszych miesiącach zaplanuj działania sprzedażowe z wyprzedzeniem.",
        dedupeKey: "scout:revenue-seasonality",
      });
    }
  }

  // --- Cash surplus above a 3-month outflow buffer (free cash only). ---
  if (input.cashFreeMinor !== null && input.outflow90Minor > 0) {
    const bufferMinor = input.outflow90Minor; // 90 days ≈ 3 months of outflow
    const surplusMinor = input.cashFreeMinor - bufferMinor;
    if (surplusMinor > 0) {
      signals.push({
        type: "cash-surplus",
        title: "Nadwyżka gotówki ponad bufor",
        description: `Gotówka swobodna ${zl(input.cashFreeMinor)} przekracza bufor 3 miesięcy obciążeń (${zl(bufferMinor)}) o ${zl(surplusMinor)}. Środki zastrzeżone projektowo nie są wliczane (Grant Firewall).`,
        evidence: [],
        estimatedValueMinor: surplusMinor,
        valueBasis: "gotówka swobodna minus obciążenia z ostatnich 90 dni",
        recommendation:
          "Rozważ zagospodarowanie nadwyżki (lokatę, wcześniejszą spłatę zobowiązań, inwestycję) — decyzję i wykonanie podejmuje człowiek, SALDO nie dysponuje środkami.",
        dedupeKey: "scout:cash-surplus",
      });
    }
  }

  // --- Soft collections: overdue receivables worth a reminder. ---
  if (input.overdueReceivablesMinor > 0) {
    signals.push({
      type: "soft-collections",
      title: "Należności do miękkiej windykacji",
      description: `${input.overdueReceivablesCount} faktur na ${zl(input.overdueReceivablesMinor)} jest po terminie płatności. Uprzejme przypomnienie zwykle odzyskuje większość zaległości bez kosztów prawnych.`,
      evidence: [],
      estimatedValueMinor: input.overdueReceivablesMinor,
      valueBasis: "suma przeterminowanych należności z Digital Twin",
      recommendation:
        "Wyślij przypomnienia o płatności, zaczynając od najstarszych faktur; SALDO nie wysyła ich samodzielnie.",
      dedupeKey: "scout:soft-collections",
    });
  }

  // --- Low stock: reorder before the shelf is empty. ---
  for (const item of input.lowStock ?? []) {
    signals.push({
      type: "low-stock",
      title: `Niski stan magazynowy: ${item.name}`,
      description: `Produkt ${item.name} (${item.sku}) ma stan ${(item.quantityMilli / 1000).toString()} ${item.unit}, przy poziomie alarmowym ${(item.reorderLevelMilli / 1000).toString()} ${item.unit}. Zamów uzupełnienie, zanim brak towaru zatrzyma sprzedaż.`,
      evidence: [
        {
          kind: "inventory-item" as const,
          id: item.productId,
          label: `${item.sku}: ${(item.quantityMilli / 1000).toString()} ${item.unit}`,
        },
      ],
      estimatedValueMinor: null,
      valueBasis: null,
      recommendation:
        "Złóż zamówienie uzupełniające albo zweryfikuj poziom alarmowy produktu w module Magazyn.",
      dedupeKey: `scout:low-stock:${item.productId}`,
    });
  }

  return signals.sort(
    (a, b) => (b.estimatedValueMinor ?? 0) - (a.estimatedValueMinor ?? 0),
  );
}

/** SCOUT findings for the collective: signals as info-level findings. */
export function scoutFindings(signals: readonly ScoutSignal[]): FindingDraft[] {
  return signals.map((signal) => ({
    agentId: "scout" as const,
    type: signal.type,
    severity: "info" as const,
    title: signal.title,
    description:
      signal.estimatedValueMinor !== null
        ? `${signal.description} Szacunkowa wartość okazji: ${zl(signal.estimatedValueMinor)} (${signal.valueBasis}).`
        : signal.description,
    evidence: signal.evidence.map((item) => ({
      kind: item.kind,
      id: item.id,
      label: item.label,
    })),
    recommendation: signal.recommendation,
    dedupeKey: signal.dedupeKey,
  }));
}

/* ------------------------- NBP table A adapter ------------------------ */

export interface FxRate {
  readonly currency: string;
  readonly code: string;
  /** PLN per 1 unit of the currency (NBP middle rate). */
  readonly mid: number;
}

export interface NbpTable {
  readonly table: string;
  readonly no: string;
  readonly effectiveDate: string;
  readonly rates: readonly FxRate[];
}

export const NBP_TABLE_A_URL =
  "https://api.nbp.pl/api/exchangerates/tables/a/?format=json";
export const NBP_SOURCE_URL = "https://api.nbp.pl";

/**
 * Parse and validate an NBP table-A response (public API, no key,
 * HTTPS only since 2025-08-01). Throws on any malformed payload so a
 * broken response can never masquerade as rates.
 */
export function parseNbpTableA(payload: unknown): NbpTable {
  if (!Array.isArray(payload) || payload.length === 0) {
    throw new Error("Odpowiedź NBP nie zawiera tabeli kursów.");
  }
  const table = payload[0] as Record<string, unknown>;
  if (
    typeof table.table !== "string" ||
    typeof table.no !== "string" ||
    typeof table.effectiveDate !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(table.effectiveDate) ||
    !Array.isArray(table.rates)
  ) {
    throw new Error("Odpowiedź NBP ma nieoczekiwany format tabeli.");
  }
  const rates: FxRate[] = [];
  for (const raw of table.rates as unknown[]) {
    const rate = raw as Record<string, unknown>;
    if (
      typeof rate.currency !== "string" ||
      typeof rate.code !== "string" ||
      !/^[A-Z]{3}$/.test(rate.code) ||
      typeof rate.mid !== "number" ||
      !(rate.mid > 0)
    ) {
      throw new Error("Odpowiedź NBP zawiera nieprawidłowy kurs waluty.");
    }
    rates.push({ currency: rate.currency, code: rate.code, mid: rate.mid });
  }
  if (rates.length === 0) {
    throw new Error("Tabela NBP nie zawiera żadnych kursów.");
  }
  return {
    table: table.table,
    no: table.no,
    effectiveDate: table.effectiveDate,
    rates,
  };
}

export interface ForeignPurchaseInput {
  readonly documentId: string;
  readonly evidenceId: string | null;
  readonly currency: string;
  /** Gross amount in minor units of the foreign currency. */
  readonly grossMinor: number;
  readonly issueDate: string | null;
}

/**
 * FX exposure signal: foreign-currency purchase invoices valued at the
 * cached NBP middle rate. Without a cached rate for a currency the
 * invoice is listed as unvalued — never converted at an invented rate.
 */
export function fxExposureSignal(
  purchases: readonly ForeignPurchaseInput[],
  rates: readonly (FxRate & { effectiveDate: string })[],
): ScoutSignal | null {
  const foreign = purchases.filter(
    (p) => p.currency && p.currency !== "PLN" && p.grossMinor > 0,
  );
  if (foreign.length === 0) return null;
  const rateByCode = new Map(rates.map((r) => [r.code, r]));
  let valuedPlnMinor = 0;
  let valuedCount = 0;
  const unvalued: string[] = [];
  const evidence: ScoutEvidence[] = [];
  for (const purchase of foreign) {
    const rate = rateByCode.get(purchase.currency);
    if (!rate) {
      unvalued.push(purchase.currency);
      continue;
    }
    // grossMinor is in foreign minor units; PLN grosze = minor × mid.
    const plnMinor = Math.round(purchase.grossMinor * rate.mid);
    valuedPlnMinor += plnMinor;
    valuedCount += 1;
    if (evidence.length < 5) {
      evidence.push({
        kind: "document",
        id: purchase.documentId,
        label: `${purchase.evidenceId ?? "dokument"}: ${(purchase.grossMinor / 100).toLocaleString("pl-PL", { minimumFractionDigits: 2 })} ${purchase.currency} ≈ ${zl(plnMinor)} (kurs NBP ${rate.mid} z ${rate.effectiveDate})`,
      });
    }
  }
  const unvaluedNote =
    unvalued.length > 0
      ? ` Dla walut ${[...new Set(unvalued)].join(", ")} brak kursu w cache — odśwież kursy NBP, aby je wycenić.`
      : "";
  return {
    type: "fx-exposure",
    title: "Ekspozycja walutowa w fakturach zakupowych",
    description:
      valuedCount > 0
        ? `${valuedCount} faktur zakupowych w walutach obcych ma wartość ok. ${zl(valuedPlnMinor)} po kursie średnim NBP (tabela A). Zmiana kursu zmieni koszt w PLN i kwotę do zapłaty.${unvaluedNote}`
        : `W systemie są faktury zakupowe w walutach obcych (${[...new Set(unvalued)].join(", ")}), ale brak kursów NBP w cache, więc SALDO ich nie wycenia.${unvaluedNote}`,
    evidence,
    estimatedValueMinor: valuedCount > 0 ? valuedPlnMinor : null,
    valueBasis:
      valuedCount > 0
        ? "wartość faktur walutowych po kursie średnim NBP z cache (data kursu przy dowodach)"
        : null,
    recommendation:
      "Monitoruj kursy NBP i terminy płatności faktur walutowych; rozważ zabezpieczenie kursowe przy większych kwotach — decyzję podejmuje człowiek.",
    dedupeKey: "scout:fx-exposure",
  };
}

/** Registry of official external sources SCOUT may use, with status. */
export interface ExternalSource {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly purpose: string;
  readonly access: string;
  readonly status: "active" | "registered";
  readonly statusNote: string;
  readonly lastFetchedAt: string | null;
}

export function externalSources(input: {
  nbpLastFetchedAt: string | null;
  nbpEffectiveDate: string | null;
}): ExternalSource[] {
  return [
    {
      id: "nbp",
      name: "NBP — kursy walut (tabela A)",
      url: NBP_SOURCE_URL,
      purpose: "Kursy średnie walut do wyceny faktur walutowych",
      access: "Publiczne API bez klucza, wyłącznie HTTPS",
      status: "active",
      statusNote: input.nbpLastFetchedAt
        ? `Ostatnie pobranie: ${input.nbpLastFetchedAt.slice(0, 10)} (tabela z ${input.nbpEffectiveDate ?? "—"}). Odświeżanie wyłącznie na żądanie.`
        : "Kursy nie zostały jeszcze pobrane — użyj odświeżenia; SALDO nie pokazuje kursów bez źródła.",
      lastFetchedAt: input.nbpLastFetchedAt,
    },
    {
      id: "gus-bdl",
      name: "GUS — Bank Danych Lokalnych (BDL)",
      url: "https://api.stat.gov.pl/Home/BdlApi",
      purpose: "Statystyki publiczne (kontekst rynkowy) — adapter danych niepodłączony",
      access:
        "Publiczne API; limity anonimowe 5/s, 100/15 min, 1000/12 h; wyższe limity z darmowym kluczem (nagłówek X-ClientId)",
      status: "registered",
      statusNote:
        "Źródło zarejestrowane i zweryfikowane, ale SALDO nie pobiera jeszcze danych BDL — brak danych jest jawny, nie zastępowany szacunkami.",
      lastFetchedAt: null,
    },
    {
      id: "mf",
      name: "Ministerstwo Finansów — podatki.gov.pl / KSeF",
      url: "https://ksef.podatki.gov.pl/wyjasnienia/obowiazkowy-ksef-odroczony-do-1-lutego-2026-r/",
      purpose: "Komunikaty podatkowe i harmonogram KSeF (rejestr zmian prawnych LEGAL)",
      access: "Strony publiczne; zmiany prawne zasilane ręcznie/seedem ze źródłem",
      status: "registered",
      statusNote:
        "Brak automatycznego pobierania komunikatów — rejestr zmian prawnych zawiera tylko wpisy ze zweryfikowanym źródłem.",
      lastFetchedAt: null,
    },
    {
      id: "zus",
      name: "ZUS — składki i terminy",
      url: "https://www.zus.pl/en/-/jak-sporzadzic-dokumenty-rozliczeniowe-deklaracje-rozliczeniowe-i-lub-imienne-raporty-miesieczne-",
      purpose: "Terminy dokumentów rozliczeniowych i składek (Tax Engine / LEGAL)",
      access: "Strony publiczne; brak API odczytu konta płatnika",
      status: "registered",
      statusNote:
        "Terminy ZUS pochodzą z reguł Tax Engine ze źródłami; SALDO nie łączy się z kontem ZUS płatnika.",
      lastFetchedAt: null,
    },
  ];
}

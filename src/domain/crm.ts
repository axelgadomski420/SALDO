import { isValidNip, normalizeNip } from "./organizations.ts";

/**
 * CRM / counterparties domain: pure, deterministic logic.
 *
 * Registry parsers (MF VAT white list, VIES, GUS BIR, KRS) only reshape
 * documented response payloads; the network calls live in the server
 * service. A payload that does not carry the documented fields parses
 * to an explicit error result — SALDO never guesses a VAT status.
 *
 * Payment scoring is a transparent rule set over confirmed payments:
 * every component is reported with its inputs so the owner can see why
 * a counterparty scored what it scored. It never changes tax rules,
 * permissions or prices.
 */

export type CounterpartyKind = "customer" | "supplier" | "both" | "other";
export type VatStatus =
  | "active"
  | "exempt"
  | "removed"
  | "not_registered"
  | "valid"
  | "invalid";

const EU_COUNTRIES = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE",
  "EL", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT",
  "RO", "SK", "SI", "ES", "SE", "XI",
]);

/** Normalize an EU VAT id to `CC` + number without separators. */
export function normalizeVatEu(raw: string): string | null {
  const cleaned = raw.replace(/[\s.\-]/g, "").toUpperCase();
  const match = /^([A-Z]{2})([A-Z0-9]{2,14})$/.exec(cleaned);
  if (!match || !EU_COUNTRIES.has(match[1])) return null;
  return `${match[1]}${match[2]}`;
}

export function splitVatEu(vatEu: string): { country: string; number: string } | null {
  const normalized = normalizeVatEu(vatEu);
  if (!normalized) return null;
  return { country: normalized.slice(0, 2), number: normalized.slice(2) };
}

/** Dedupe identity: tax id first, never the name alone. */
export function counterpartyDedupeKey(input: {
  nip?: string | null;
  vatEu?: string | null;
}): string | null {
  if (input.nip && isValidNip(input.nip)) return `nip:${normalizeNip(input.nip)}`;
  if (input.vatEu) {
    const vatEu = normalizeVatEu(input.vatEu);
    if (vatEu) return `vat:${vatEu}`;
  }
  return null;
}

/* ------------------------- MF VAT white list ------------------------ */

export interface WhiteListResult {
  readonly found: boolean;
  readonly status: VatStatus | "not_found";
  readonly name: string | null;
  readonly nip: string | null;
  readonly regon: string | null;
  readonly krs: string | null;
  readonly workingAddress: string | null;
  readonly residenceAddress: string | null;
  readonly accountNumbers: readonly string[];
  readonly registrationLegalDate: string | null;
  readonly removalDate: string | null;
  readonly removalBasis: string | null;
  readonly restorationDate: string | null;
  readonly requestId: string | null;
  readonly requestDateTime: string | null;
}

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/**
 * Parse the MF white-list `search` response:
 * `{ result: { subject: {...} | null, requestId, requestDateTime } }`.
 * statusVat values documented by MF: "Czynny", "Zwolniony",
 * "Niezarejestrowany"; a removed taxpayer carries removalDate.
 */
export function parseWhiteListSearch(payload: unknown): WhiteListResult {
  const root = (payload ?? {}) as Record<string, unknown>;
  const result = (root.result ?? {}) as Record<string, unknown>;
  const subject = (result.subject ?? null) as Record<string, unknown> | null;
  const requestId = str(result.requestId);
  const requestDateTime = str(result.requestDateTime);
  if (!subject) {
    return {
      found: false, status: "not_found", name: null, nip: null,
      regon: null, krs: null, workingAddress: null, residenceAddress: null,
      accountNumbers: [], registrationLegalDate: null, removalDate: null,
      removalBasis: null, restorationDate: null, requestId, requestDateTime,
    };
  }
  const statusVat = str(subject.statusVat);
  const removalDate = str(subject.removalDate);
  const restorationDate = str(subject.restorationDate);
  let status: VatStatus;
  if (removalDate && !restorationDate) status = "removed";
  else if (statusVat === "Czynny") status = "active";
  else if (statusVat === "Zwolniony") status = "exempt";
  else status = "not_registered";
  const accounts = Array.isArray(subject.accountNumbers)
    ? subject.accountNumbers.filter(
        (a): a is string => typeof a === "string" && a.trim().length > 0,
      ).map((a) => a.replace(/[\s]/g, ""))
    : [];
  return {
    found: true,
    status,
    name: str(subject.name),
    nip: str(subject.nip),
    regon: str(subject.regon),
    krs: str(subject.krs),
    workingAddress: str(subject.workingAddress),
    residenceAddress: str(subject.residenceAddress),
    accountNumbers: accounts,
    registrationLegalDate: str(subject.registrationLegalDate),
    removalDate,
    removalBasis: str(subject.removalBasis),
    restorationDate,
    requestId,
    requestDateTime,
  };
}

/** Parse the white-list `check` response (account assignment TAK/NIE). */
export function parseWhiteListCheck(payload: unknown): {
  assigned: boolean | null;
  requestId: string | null;
  requestDateTime: string | null;
} {
  const root = (payload ?? {}) as Record<string, unknown>;
  const result = (root.result ?? {}) as Record<string, unknown>;
  const assignedRaw = str(result.accountAssigned);
  return {
    assigned: assignedRaw === "TAK" ? true : assignedRaw === "NIE" ? false : null,
    requestId: str(result.requestId),
    requestDateTime: str(result.requestDateTime),
  };
}

/* ------------------------------- VIES ------------------------------- */

export interface ViesResult {
  readonly valid: boolean | null;
  readonly name: string | null;
  readonly address: string | null;
  /** Consultation number; only present with requester data. */
  readonly requestIdentifier: string | null;
  readonly requestDate: string | null;
  readonly userError: string | null;
}

/**
 * Parse the VIES REST `check-vat-number` response. The POST variant
 * reports `valid`, the GET variant `isValid`; member-state outages
 * surface as userError MS_UNAVAILABLE and must not read as "invalid".
 */
export function parseVies(payload: unknown): ViesResult {
  const root = (payload ?? {}) as Record<string, unknown>;
  const userError = str(root.userError);
  const validRaw =
    typeof root.valid === "boolean" ? root.valid
    : typeof root.isValid === "boolean" ? root.isValid
    : null;
  const unavailable =
    userError !== null &&
    ["MS_UNAVAILABLE", "SERVICE_UNAVAILABLE", "TIMEOUT", "GLOBAL_MAX_CONCURRENT_REQ", "MS_MAX_CONCURRENT_REQ"].includes(userError);
  const clean = (value: unknown): string | null => {
    const text = str(value);
    return text && text !== "---" ? text : null;
  };
  return {
    valid: unavailable ? null : validRaw,
    name: clean(root.name),
    address: clean(root.address),
    requestIdentifier: clean(root.requestIdentifier),
    requestDate: str(root.requestDate),
    userError,
  };
}

/* ------------------------------ GUS BIR ----------------------------- */

export interface GusResult {
  readonly found: boolean;
  readonly name: string | null;
  readonly regon: string | null;
  readonly nip: string | null;
  readonly krs: string | null;
  readonly type: string | null;
  readonly address: string | null;
  readonly postalCode: string | null;
  readonly city: string | null;
}

/**
 * Parse a GUS BIR DaneSzukajPodmioty SOAP response. The payload embeds
 * an XML document (entity-escaped) inside DaneSzukajPodmiotyResult with
 * <dane> rows: Regon, Nip, Nazwa, Typ, Ulica, KodPocztowy,
 * Miejscowosc, ... Empty result = not found.
 */
export function parseGusSearch(soapXml: string): GusResult {
  const unescaped = soapXml
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
  const field = (tag: string): string | null => {
    const match = new RegExp(`<${tag}>([^<]*)</${tag}>`, "i").exec(unescaped);
    return match && match[1].trim() ? match[1].trim() : null;
  };
  const regon = field("Regon");
  const name = field("Nazwa");
  if (!regon && !name) {
    return {
      found: false, name: null, regon: null, nip: null, krs: null,
      type: null, address: null, postalCode: null, city: null,
    };
  }
  const street = field("Ulica");
  const building = field("NrNieruchomosci");
  const flat = field("NrLokalu");
  const address = [street, building, flat ? `/${flat}` : null]
    .filter(Boolean).join(" ").replace(" /", "/") || null;
  return {
    found: true,
    name,
    regon,
    nip: field("Nip"),
    krs: field("Krs"),
    type: field("Typ"),
    address,
    postalCode: field("KodPocztowy"),
    city: field("Miejscowosc"),
  };
}

/* -------------------------------- KRS ------------------------------- */

export interface KrsResult {
  readonly found: boolean;
  readonly name: string | null;
  readonly legalForm: string | null;
  readonly nip: string | null;
  readonly regon: string | null;
  readonly address: string | null;
  readonly postalCode: string | null;
  readonly city: string | null;
}

/**
 * Parse the MS KRS API `OdpisAktualny/{krs}` JSON. The extract nests
 * dane.dzial1.danePodmiotu (nazwa, formaPrawna, identyfikatory) and
 * siedzibaIAdres.adres. Unknown shapes parse to not-found, never to
 * invented registry data.
 */
export function parseKrs(payload: unknown): KrsResult {
  const root = (payload ?? {}) as Record<string, unknown>;
  const odpis = (root.odpis ?? {}) as Record<string, unknown>;
  const dane = (odpis.dane ?? {}) as Record<string, unknown>;
  const dzial1 = (dane.dzial1 ?? {}) as Record<string, unknown>;
  const podmiot = (dzial1.danePodmiotu ?? {}) as Record<string, unknown>;
  const identyfikatory = (podmiot.identyfikatory ?? {}) as Record<string, unknown>;
  const siedziba = (dzial1.siedzibaIAdres ?? {}) as Record<string, unknown>;
  const adres = (siedziba.adres ?? {}) as Record<string, unknown>;
  const name = str(podmiot.nazwa);
  if (!name) {
    return {
      found: false, name: null, legalForm: null, nip: null, regon: null,
      address: null, postalCode: null, city: null,
    };
  }
  const address = [str(adres.ulica), str(adres.nrDomu), str(adres.nrLokalu)]
    .filter(Boolean).join(" ") || null;
  return {
    found: true,
    name,
    legalForm: str(podmiot.formaPrawna),
    nip: str(identyfikatory.nip),
    regon: str(identyfikatory.regon),
    address,
    postalCode: str(adres.kodPocztowy),
    city: str(adres.miejscowosc),
  };
}

/* --------------------------- payment scoring ------------------------ */

export interface PaymentObservation {
  /** Invoice gross in PLN minor units. */
  readonly grossMinor: number;
  readonly issueDate: string;
  readonly dueDate: string;
  /** Confirmed payment date; null = still open. */
  readonly paidDate: string | null;
  readonly paidMinor: number;
}

export interface PaymentScore {
  /** 0-100, higher = pays more reliably. Null without observations. */
  readonly score: number | null;
  readonly grade: "A" | "B" | "C" | "D" | null;
  readonly invoiceCount: number;
  readonly paidCount: number;
  readonly openMinor: number;
  readonly overdueMinor: number;
  /** Average days issue -> payment for fully paid invoices. */
  readonly dsoDays: number | null;
  /** Average days past due for fully paid invoices (negative = early). */
  readonly avgDelayDays: number | null;
  /** Share of paid invoices settled after the due date, 0-100. */
  readonly lateSharePct: number | null;
  readonly maxDelayDays: number | null;
  /** Revenue share of this counterparty, 0-100, when totals are known. */
  readonly concentrationPct: number | null;
  readonly components: readonly { key: string; points: number; max: number }[];
}

const dayMs = 86_400_000;
const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(to) - Date.parse(from)) / dayMs);

/**
 * Deterministic payment-behaviour score:
 *  - punctuality (40): share paid on time, scaled by average delay;
 *  - current overdue exposure (30): overdue / open+paid volume;
 *  - DSO discipline (20): days to pay vs the agreed terms;
 *  - history depth (10): more settled invoices, more confidence.
 * Concentration is reported separately; it is a portfolio risk, not a
 * behaviour trait of the counterparty.
 */
export function paymentScore(
  observations: readonly PaymentObservation[],
  options: { asOf: string; termsDays?: number | null; totalRevenueMinor?: number | null },
): PaymentScore {
  const paid = observations.filter(
    (o) => o.paidDate !== null && o.paidMinor >= o.grossMinor && o.grossMinor > 0,
  );
  const openMinor = observations.reduce(
    (sum, o) => sum + Math.max(0, o.grossMinor - o.paidMinor), 0,
  );
  const overdueMinor = observations
    .filter((o) => o.dueDate < options.asOf)
    .reduce((sum, o) => sum + Math.max(0, o.grossMinor - o.paidMinor), 0);
  const revenueMinor = observations.reduce((sum, o) => sum + o.grossMinor, 0);
  const concentrationPct =
    options.totalRevenueMinor && options.totalRevenueMinor > 0
      ? Math.round((revenueMinor / options.totalRevenueMinor) * 1000) / 10
      : null;
  if (observations.length === 0) {
    return {
      score: null, grade: null, invoiceCount: 0, paidCount: 0,
      openMinor: 0, overdueMinor: 0, dsoDays: null, avgDelayDays: null,
      lateSharePct: null, maxDelayDays: null, concentrationPct,
      components: [],
    };
  }
  const delays = paid.map((o) => daysBetween(o.dueDate, o.paidDate as string));
  const dso = paid.map((o) => daysBetween(o.issueDate, o.paidDate as string));
  const avg = (values: number[]): number | null =>
    values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  const avgDelay = avg(delays);
  const dsoDays = avg(dso);
  const lateShare = paid.length
    ? (delays.filter((d) => d > 0).length / paid.length) * 100
    : null;

  const components: { key: string; points: number; max: number }[] = [];
  // Punctuality 0-40.
  let punctuality = 20; // neutral without settled history
  if (paid.length > 0 && avgDelay !== null && lateShare !== null) {
    punctuality =
      40 * (1 - lateShare / 100) * Math.max(0, 1 - Math.max(0, avgDelay) / 60);
    if (lateShare === 0) punctuality = 40;
  }
  components.push({ key: "punctuality", points: Math.round(punctuality), max: 40 });
  // Overdue exposure 0-30.
  const exposureBase = Math.max(revenueMinor, 1);
  const overdueRatio = Math.min(1, overdueMinor / exposureBase);
  components.push({
    key: "overdue-exposure",
    points: Math.round(30 * (1 - overdueRatio)),
    max: 30,
  });
  // DSO vs terms 0-20.
  let dsoPoints = 10;
  if (dsoDays !== null) {
    const terms = options.termsDays ?? 14;
    dsoPoints = dsoDays <= terms
      ? 20
      : Math.max(0, 20 * (1 - (dsoDays - terms) / 60));
  }
  components.push({ key: "dso", points: Math.round(dsoPoints), max: 20 });
  // History depth 0-10.
  components.push({
    key: "history",
    points: Math.min(10, paid.length * 2),
    max: 10,
  });
  const score = components.reduce((sum, c) => sum + c.points, 0);
  return {
    score,
    grade: score >= 80 ? "A" : score >= 60 ? "B" : score >= 40 ? "C" : "D",
    invoiceCount: observations.length,
    paidCount: paid.length,
    openMinor,
    overdueMinor,
    dsoDays: dsoDays === null ? null : Math.round(dsoDays * 10) / 10,
    avgDelayDays: avgDelay === null ? null : Math.round(avgDelay * 10) / 10,
    lateSharePct: lateShare === null ? null : Math.round(lateShare * 10) / 10,
    maxDelayDays: delays.length ? Math.max(...delays) : null,
    concentrationPct,
    components,
  };
}

/* ---------------------------- credit limit -------------------------- */

export interface CreditLimitCheck {
  readonly limitMinor: number | null;
  readonly openMinor: number;
  readonly newMinor: number;
  readonly projectedMinor: number;
  readonly exceeded: boolean;
  readonly mode: "warn" | "block";
}

export function checkCreditLimit(input: {
  limitMinor: number | null;
  mode: "warn" | "block";
  openMinor: number;
  newMinor: number;
}): CreditLimitCheck {
  const projectedMinor = input.openMinor + input.newMinor;
  return {
    limitMinor: input.limitMinor,
    openMinor: input.openMinor,
    newMinor: input.newMinor,
    projectedMinor,
    exceeded: input.limitMinor !== null && projectedMinor > input.limitMinor,
    mode: input.mode,
  };
}

/* ------------------------------ CSV import -------------------------- */

export interface CounterpartyCsvRow {
  readonly line: number;
  readonly name: string;
  readonly nip: string | null;
  readonly vatEu: string | null;
  readonly kind: CounterpartyKind;
  readonly email: string | null;
  readonly phone: string | null;
  readonly city: string | null;
  readonly addressLine1: string | null;
  readonly postalCode: string | null;
  readonly segment: string | null;
  readonly tags: readonly string[];
  readonly paymentTermsDays: number | null;
  readonly creditLimitMinor: number | null;
}

export interface CounterpartyCsvResult {
  readonly rows: readonly CounterpartyCsvRow[];
  readonly errors: readonly { line: number; message: string }[];
}

const CSV_ALIASES: Record<string, string> = {
  nazwa: "name", name: "name", kontrahent: "name", firma: "name",
  nip: "nip", "vat ue": "vatEu", vat_eu: "vatEu", "eu vat": "vatEu",
  rodzaj: "kind", typ: "kind", kind: "kind",
  email: "email", "e-mail": "email", telefon: "phone", phone: "phone",
  miasto: "city", city: "city", adres: "addressLine1", address: "addressLine1",
  "kod pocztowy": "postalCode", postal_code: "postalCode",
  segment: "segment", tagi: "tags", tags: "tags",
  "termin platnosci": "paymentTermsDays", "termin płatności": "paymentTermsDays",
  payment_terms_days: "paymentTermsDays",
  "limit kredytowy": "creditLimit", credit_limit: "creditLimit",
};

function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { current += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else current += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { cells.push(current); current = ""; }
    else current += ch;
  }
  cells.push(current);
  return cells.map((c) => c.trim());
}

/**
 * Counterparty CSV import (comma or semicolon, Polish or English
 * headers). Invalid NIP checksum or missing name rejects the row with
 * a line-numbered error; valid rows still import.
 */
export function parseCounterpartyCsv(text: string): CounterpartyCsvResult {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  if (lines.length === 0) return { rows: [], errors: [{ line: 1, message: "Pusty plik CSV." }] };
  const delimiter = lines[0].includes(";") ? ";" : ",";
  const headers = splitCsvLine(lines[0], delimiter).map(
    (h) => CSV_ALIASES[h.trim().toLowerCase()] ?? h.trim().toLowerCase(),
  );
  if (!headers.includes("name")) {
    return {
      rows: [],
      errors: [{ line: 1, message: "Brak kolumny nazwy (nazwa/name) w nagłówku CSV." }],
    };
  }
  const rows: CounterpartyCsvRow[] = [];
  const errors: { line: number; message: string }[] = [];
  const kinds: Record<string, CounterpartyKind> = {
    klient: "customer", customer: "customer", odbiorca: "customer",
    dostawca: "supplier", supplier: "supplier",
    oba: "both", both: "both", inny: "other", other: "other",
  };
  for (let i = 1; i < lines.length; i += 1) {
    const cells = splitCsvLine(lines[i], delimiter);
    const get = (field: string): string => {
      const index = headers.indexOf(field);
      return index >= 0 ? (cells[index] ?? "") : "";
    };
    const line = i + 1;
    const name = get("name");
    if (!name) {
      errors.push({ line, message: "Brak nazwy kontrahenta." });
      continue;
    }
    const nipRaw = get("nip");
    let nip: string | null = null;
    if (nipRaw) {
      if (!isValidNip(nipRaw)) {
        errors.push({ line, message: `NIP ${nipRaw} ma błędną sumę kontrolną.` });
        continue;
      }
      nip = normalizeNip(nipRaw);
    }
    const vatEuRaw = get("vatEu");
    const vatEu = vatEuRaw ? normalizeVatEu(vatEuRaw) : null;
    if (vatEuRaw && !vatEu) {
      errors.push({ line, message: `Nieprawidłowy numer VAT UE: ${vatEuRaw}.` });
      continue;
    }
    const termsRaw = get("paymentTermsDays");
    const terms = termsRaw ? Number.parseInt(termsRaw, 10) : null;
    const limitRaw = get("creditLimit").replace(/\s/g, "").replace(",", ".");
    const limit = limitRaw ? Math.round(Number.parseFloat(limitRaw) * 100) : null;
    rows.push({
      line,
      name,
      nip,
      vatEu,
      kind: kinds[get("kind").toLowerCase()] ?? "customer",
      email: get("email") || null,
      phone: get("phone") || null,
      city: get("city") || null,
      addressLine1: get("addressLine1") || null,
      postalCode: get("postalCode") || null,
      segment: get("segment") || null,
      tags: get("tags") ? get("tags").split("|").map((t) => t.trim()).filter(Boolean) : [],
      paymentTermsDays: terms !== null && Number.isFinite(terms) ? terms : null,
      creditLimitMinor: limit !== null && Number.isFinite(limit) && limit >= 0 ? limit : null,
    });
  }
  return { rows, errors };
}

/** Weighted pipeline value: sum of value * probability for open stages. */
export function pipelineSummary(
  opportunities: readonly {
    stage: string;
    valueMinor: number;
    probabilityPct: number;
  }[],
): { openMinor: number; weightedMinor: number; wonMinor: number; openCount: number } {
  let openMinor = 0;
  let weightedMinor = 0;
  let wonMinor = 0;
  let openCount = 0;
  for (const opp of opportunities) {
    if (opp.stage === "won") wonMinor += opp.valueMinor;
    else if (opp.stage !== "lost") {
      openMinor += opp.valueMinor;
      weightedMinor += Math.round((opp.valueMinor * opp.probabilityPct) / 100);
      openCount += 1;
    }
  }
  return { openMinor, weightedMinor, wonMinor, openCount };
}

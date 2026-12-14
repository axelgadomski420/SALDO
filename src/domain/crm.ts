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
  /** BIR SilosID: 6 = osoba prawna, 1 = fizyczna CEIDG, 2 = rolnicza,
   * 3 = fizyczna pozostała, 4 = fizyczna skreślona przed 2014-11-08. */
  readonly silosId: string | null;
  /** StatusNip from the search row (e.g. "Uchylony" for a revoked NIP). */
  readonly statusNip: string | null;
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
      type: null, silosId: null, statusNip: null, address: null,
      postalCode: null, city: null,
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
    silosId: field("SilosID"),
    statusNip: field("StatusNip"),
    address,
    postalCode: field("KodPocztowy"),
    city: field("Miejscowosc"),
  };
}

/* --------------------- GUS BIR full reports (BIR 1.1) ---------------- */

export interface GusPkdEntry {
  readonly code: string;
  readonly name: string | null;
  readonly primary: boolean;
}

export type GusActivityStatus = "active" | "suspended" | "ended" | "unknown";

/**
 * Full REGON profile assembled from DaneSzukajPodmioty plus the full
 * report (DanePobierzPelnyRaport) and the PKD report. Field names come
 * from the official BIR 1.1 technical instruction and were verified
 * against the GUS test environment on 2026-12-14 (reports
 * BIR11OsPrawna and BIR11OsFizycznaDzialalnoscCeidg, prefixes praw_
 * and fiz_/fizC_). Missing fields stay null — never invented.
 */
export interface GusProfile {
  readonly found: boolean;
  readonly name: string | null;
  readonly shortName: string | null;
  readonly nip: string | null;
  readonly regon: string | null;
  readonly krs: string | null;
  readonly type: string | null;
  readonly silosId: string | null;
  readonly legalForm: string | null;
  readonly registrationDate: string | null;
  readonly startDate: string | null;
  readonly suspensionDate: string | null;
  readonly endDate: string | null;
  readonly activityStatus: GusActivityStatus;
  readonly address: string | null;
  readonly postalCode: string | null;
  readonly city: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly website: string | null;
  readonly statusNip: string | null;
  readonly pkd: readonly GusPkdEntry[];
  readonly pkdPrimary: GusPkdEntry | null;
  readonly reportType: string | null;
}

/**
 * Error row embedded in a BIR result (`<dane><ErrorCode>4</ErrorCode>
 * <ErrorMessagePl>…`). Code 4 = no entity for the criteria. An expired
 * session instead returns an empty result element — the service treats
 * that as a session failure and re-logs in once.
 */
export function parseGusError(soapXml: string): {
  code: string;
  messagePl: string | null;
} | null {
  const xml = unescapeXml(soapXml);
  const code = xmlField(xml, "ErrorCode");
  if (!code) return null;
  return { code, messagePl: xmlField(xml, "ErrorMessagePl") };
}

/** True when the named result element is present but empty (session lost). */
export function gusResultIsEmpty(soapXml: string, resultTag: string): boolean {
  return new RegExp(`<${resultTag}\\s*/>`).test(soapXml);
}

/** Report names for a search hit, per the BIR 1.1 instruction. */
export function gusReportNames(
  type: string | null,
  silosId: string | null,
): { main: string; pkd: string } {
  if (type === "P") return { main: "BIR11OsPrawna", pkd: "BIR11OsPrawnaPkd" };
  switch (silosId) {
    case "1":
      return { main: "BIR11OsFizycznaDzialalnoscCeidg", pkd: "BIR11OsFizycznaPkd" };
    case "2":
      return { main: "BIR11OsFizycznaDzialalnoscRolnicza", pkd: "BIR11OsFizycznaPkd" };
    case "4":
      return { main: "BIR11OsFizycznaDzialalnoscSkreslonaDo20141108", pkd: "BIR11OsFizycznaPkd" };
    default:
      return { main: "BIR11OsFizycznaDzialalnoscPozostala", pkd: "BIR11OsFizycznaPkd" };
  }
}

/** Legal-form label for a natural person, derived from the BIR silo. */
export function gusNaturalPersonLegalForm(silosId: string | null): string {
  switch (silosId) {
    case "1":
      return "Osoba fizyczna prowadząca działalność gospodarczą (CEIDG)";
    case "2":
      return "Osoba fizyczna — działalność rolnicza";
    case "4":
      return "Osoba fizyczna — działalność skreślona z ewidencji";
    default:
      return "Osoba fizyczna prowadząca działalność gospodarczą";
  }
}

function unescapeXml(xml: string): string {
  return xml
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#xD;/g, "").replace(/&#13;/g, "")
    .replace(/&amp;/g, "&");
}

function xmlField(xml: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>([^<]*)</${tag}>`, "i").exec(xml);
  return match && match[1].trim() ? match[1].trim() : null;
}

/** REGON reports carry postal codes without the dash (00925). */
export function normalizePostalCode(raw: string | null): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (/^\d{5}$/.test(digits)) return `${digits.slice(0, 2)}-${digits.slice(2)}`;
  return raw.trim() || null;
}

function gusDate(raw: string | null): string | null {
  if (!raw) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw.trim());
  return match ? match[0] : null;
}

/**
 * Parse a DanePobierzPelnyRaport response for BIR11OsPrawna (praw_*)
 * or the natural-person reports (fiz_* / fizC_*). `search` supplies the
 * identifiers the report itself may omit (the CEIDG report has no NIP).
 */
export function parseGusFullReport(
  soapXml: string,
  reportType: string,
  search?: GusResult | null,
): GusProfile {
  const xml = unescapeXml(soapXml);
  const prefix = reportType.startsWith("BIR11OsPrawna") ? "praw" : "fiz";
  const f = (suffix: string): string | null =>
    xmlField(xml, `${prefix}_${suffix}`);
  const regon = f("regon9") ?? search?.regon ?? null;
  const name = f("nazwa") ?? search?.name ?? null;
  const endDate = gusDate(f("dataZakonczeniaDzialalnosci"));
  const suspensionDate = gusDate(f("dataZawieszeniaDzialalnosci"));
  const resumptionDate = gusDate(f("dataWznowieniaDzialalnosci"));
  const activityStatus: GusActivityStatus = endDate
    ? "ended"
    : suspensionDate && !resumptionDate
      ? "suspended"
      : name || regon
        ? "active"
        : "unknown";
  const street = f("adSiedzUlica_Nazwa");
  const building = f("adSiedzNumerNieruchomosci");
  const flat = f("adSiedzNumerLokalu");
  const address = [street, building, flat ? `/${flat}` : null]
    .filter(Boolean).join(" ").replace(" /", "/") || null;
  const registrationDate =
    gusDate(f("dataWpisuDoRejestruEwidencji")) ??
    (prefix === "fiz"
      ? gusDate(xmlField(xml, "fizC_dataWpisuDoRejestruEwidencji"))
      : null) ??
    gusDate(f("dataPowstania"));
  return {
    found: Boolean(name || regon),
    name,
    shortName: f("nazwaSkrocona"),
    nip: f("nip") ?? search?.nip ?? null,
    regon,
    krs: search?.krs ?? null,
    type: search?.type ?? (prefix === "praw" ? "P" : "F"),
    silosId: search?.silosId ?? null,
    legalForm:
      f("podstawowaFormaPrawna_Nazwa") ??
      (prefix === "fiz" ? gusNaturalPersonLegalForm(search?.silosId ?? null) : null),
    registrationDate,
    startDate: gusDate(f("dataRozpoczeciaDzialalnosci")),
    suspensionDate,
    endDate,
    activityStatus,
    address,
    postalCode: normalizePostalCode(f("adSiedzKodPocztowy")),
    city: f("adSiedzMiejscowosc_Nazwa") ?? search?.city ?? null,
    email: f("adresEmail"),
    phone: f("numerTelefonu"),
    website: f("adresStronyinternetowej"),
    statusNip: f("statusNip") ?? search?.statusNip ?? null,
    pkd: [],
    pkdPrimary: null,
    reportType,
  };
}

/** Parse a PKD report (BIR11OsPrawnaPkd / BIR11OsFizycznaPkd). */
export function parseGusPkdReport(soapXml: string): GusPkdEntry[] {
  const xml = unescapeXml(soapXml);
  const rows = xml.split(/<dane>/i).slice(1);
  const entries: GusPkdEntry[] = [];
  for (const row of rows) {
    const code =
      xmlField(row, "praw_pkdKod") ?? xmlField(row, "fiz_pkdKod");
    if (!code) continue;
    const name =
      xmlField(row, "praw_pkdNazwa") ?? xmlField(row, "fiz_pkdNazwa");
    const primaryRaw =
      xmlField(row, "praw_pkdPrzewazajace") ??
      xmlField(row, "fiz_pkdPrzewazajace");
    entries.push({ code, name, primary: primaryRaw === "1" });
  }
  return entries;
}

export function withGusPkd(
  profile: GusProfile,
  pkd: readonly GusPkdEntry[],
): GusProfile {
  return {
    ...profile,
    pkd,
    pkdPrimary: pkd.find((entry) => entry.primary) ?? pkd[0] ?? null,
  };
}

/* ----------------- combined registry verification ------------------- */

/* Applied AFTER diacritics folding, so tokens are ASCII-only. */
const LEGAL_FORM_TOKENS =
  /\b(SPOLKA Z OGRANICZONA ODPOWIEDZIALNOSCIA|SP\.?\s*Z\s*O\.?\s*O\.?|SPOLKA AKCYJNA|S\.?\s*A\.?|SPOLKA KOMANDYTOWA|SPOLKA JAWNA|SPOLKA CYWILNA|S\.?\s*C\.?|FUNDACJA|STOWARZYSZENIE|SPOLDZIELNIA)\b/g;

const PL_DIACRITICS: Record<string, string> = {
  Ą: "A", Ć: "C", Ę: "E", Ł: "L", Ń: "N", Ó: "O", Ś: "S", Ź: "Z", Ż: "Z",
  ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z",
};

/** Name comparison key: case/diacritics/punctuation/legal-form free. */
export function normalizeNameForCompare(name: string | null): string {
  if (!name) return "";
  return name
    .replace(/[ĄĆĘŁŃÓŚŹŻąćęłńóśźż]/g, (ch) => PL_DIACRITICS[ch] ?? ch)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(LEGAL_FORM_TOKENS, " ")
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface RegistryDiscrepancy {
  readonly field: "name" | "regon" | "city" | "postalCode" | "bankAccount";
  readonly local: string | null;
  readonly registry: string | null;
  readonly source: string;
  readonly message: string;
}

export interface RegistryNamedSource {
  readonly source: string;
  readonly name: string | null;
  readonly regon?: string | null;
  readonly city?: string | null;
  readonly postalCode?: string | null;
}

/**
 * Cross-registry consistency: names and identifiers from independent
 * registries must agree with each other and with the local card. Every
 * discrepancy carries both values as evidence — a mismatch is flagged,
 * never silently overwritten.
 */
export function compareRegistryProfiles(input: {
  localName: string | null;
  localRegon: string | null;
  localCity: string | null;
  localPostalCode: string | null;
  sources: readonly RegistryNamedSource[];
}): RegistryDiscrepancy[] {
  const discrepancies: RegistryDiscrepancy[] = [];
  const localNameKey = normalizeNameForCompare(input.localName);
  for (const source of input.sources) {
    const sourceNameKey = normalizeNameForCompare(source.name);
    if (localNameKey && sourceNameKey && localNameKey !== sourceNameKey) {
      discrepancies.push({
        field: "name",
        local: input.localName,
        registry: source.name,
        source: source.source,
        message:
          `Nazwa w rejestrze ${source.source} („${source.name}”) różni się od nazwy na karcie („${input.localName}”).`,
      });
    }
    if (input.localRegon && source.regon && input.localRegon !== source.regon) {
      discrepancies.push({
        field: "regon",
        local: input.localRegon,
        registry: source.regon,
        source: source.source,
        message:
          `REGON w rejestrze ${source.source} (${source.regon}) różni się od REGON na karcie (${input.localRegon}).`,
      });
    }
    if (
      input.localCity && source.city &&
      normalizeNameForCompare(input.localCity) !==
        normalizeNameForCompare(source.city)
    ) {
      discrepancies.push({
        field: "city",
        local: input.localCity,
        registry: source.city,
        source: source.source,
        message:
          `Miejscowość siedziby w rejestrze ${source.source} (${source.city}) różni się od karty (${input.localCity}).`,
      });
    }
    const localPostal = normalizePostalCode(input.localPostalCode);
    const sourcePostal = normalizePostalCode(source.postalCode ?? null);
    if (localPostal && sourcePostal && localPostal !== sourcePostal) {
      discrepancies.push({
        field: "postalCode",
        local: localPostal,
        registry: sourcePostal,
        source: source.source,
        message:
          `Kod pocztowy w rejestrze ${source.source} (${sourcePostal}) różni się od karty (${localPostal}).`,
      });
    }
  }
  // Cross-source name disagreement (registry vs registry).
  const named = input.sources.filter((s) => s.name);
  for (let i = 1; i < named.length; i += 1) {
    if (
      normalizeNameForCompare(named[i].name) !==
      normalizeNameForCompare(named[0].name)
    ) {
      discrepancies.push({
        field: "name",
        local: named[0].name,
        registry: named[i].name,
        source: `${named[0].source}/${named[i].source}`,
        message:
          `Rejestry ${named[0].source} i ${named[i].source} podają różne nazwy podmiotu.`,
      });
    }
  }
  return discrepancies;
}

/** Share of attempted registries that returned a conclusive answer. */
export function registryCompleteness(
  results: readonly { status: string }[],
): number | null {
  if (results.length === 0) return null;
  const conclusive = results.filter(
    (r) => !["error", "not_configured", "skipped"].includes(r.status),
  ).length;
  return Math.round((conclusive / results.length) * 100);
}

export interface RegistryDiffEntry {
  readonly field: string;
  readonly label: string;
  readonly current: string | null;
  readonly proposed: string | null;
  readonly changed: boolean;
}

/**
 * Preview diff for a GUS fetch: what would change on the card if the
 * user accepts. Nothing is written before acceptance.
 */
export function buildRegistryDiff(
  current: {
    name?: string | null; regon?: string | null; krs?: string | null;
    legalForm?: string | null; addressLine1?: string | null;
    postalCode?: string | null; city?: string | null;
    email?: string | null; phone?: string | null; website?: string | null;
  },
  profile: GusProfile,
): RegistryDiffEntry[] {
  const entries: [string, string, string | null, string | null][] = [
    ["name", "Nazwa", current.name ?? null, profile.name],
    ["regon", "REGON", current.regon ?? null, profile.regon],
    ["krs", "KRS", current.krs ?? null, profile.krs],
    ["legalForm", "Forma prawna", current.legalForm ?? null, profile.legalForm],
    ["addressLine1", "Adres siedziby", current.addressLine1 ?? null, profile.address],
    ["postalCode", "Kod pocztowy", current.postalCode ?? null, profile.postalCode],
    ["city", "Miejscowość", current.city ?? null, profile.city],
    ["email", "E-mail", current.email ?? null, profile.email],
    ["phone", "Telefon", current.phone ?? null, profile.phone],
    ["website", "Strona www", current.website ?? null, profile.website],
  ];
  return entries.map(([field, label, currentValue, proposed]) => ({
    field,
    label,
    current: currentValue,
    proposed,
    changed: proposed !== null && proposed !== currentValue,
  }));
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

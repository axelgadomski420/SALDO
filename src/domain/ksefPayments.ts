/**
 * KSeF PAYMENT MARKING — transfer titles and identifiers for payment
 * packages (art. 108g and art. 108a of the Polish VAT Act).
 *
 * Legal basis, verified against official sources on 2026-12-22:
 *  - Art. 108g ustawy o VAT: a buyer registered as an active VAT payer,
 *    paying another active VAT payer by transfer (or another payment
 *    instrument that allows a payment title) for structured invoices and
 *    for invoices issued offline24 (art. 106nda ust. 1) or during a KSeF
 *    unavailability period (art. 106nh ust. 1), must state the invoices'
 *    KSeF number or the collective identifier (identyfikator zbiorczy)
 *    assigned by KSeF. The duty applies to payments made from
 *    2027-01-01 (art. 17 of the amending act of 16 June 2023, as
 *    amended); the payment date decides, not the invoice date.
 *  - Art. 108a ust. 3 pkt 3 and ust. 3a–3c (split payment, MPP): the
 *    invoice-number field of the split-payment message carries the KSeF
 *    number for a structured invoice; for a collective payment covering
 *    structured invoices it carries the collective identifier (it
 *    replaces the period, which remains only for non-KSeF invoices).
 *  - KSeF API 2.0 documentation (Ministerstwo Finansów): a KSeF number
 *    is 35 characters `NIP(10)-RRRRMMDD(8)-12 hex-2 hex`; a collective
 *    identifier is 35 characters `NIP(10)-IZRRRRMM-12 hex-2 hex`, its
 *    first segment is the SELLER's NIP, and the last two characters are
 *    a CRC-8 checksum (polynomial 0x07, initial value 0x00, uppercase
 *    hex) over the preceding 32 characters including the hyphens. The
 *    checksum was verified here against the Ministry's own published
 *    examples for both identifier kinds. A collective identifier is
 *    generated in KSeF (POST /collective-identifiers) for at least 2
 *    and by default at most 500 invoices of one seller — SALDO never
 *    invents one; it only validates and uses an identifier that KSeF
 *    actually assigned.
 *  - Podręcznik KSeF 2.0 cz. III (MF, 2026-11-06): a transfer title
 *    field usually holds 140 characters, i.e. at most three KSeF
 *    numbers/identifiers separated by commas; for an ordinary transfer
 *    the payer may state consecutive KSeF numbers instead of a
 *    collective identifier when they fit, while a collective split
 *    payment for structured invoices requires the collective
 *    identifier.
 *
 * Everything here is pure and deterministic. Identifiers come only
 * from real invoice data held by SALDO (the KSeF number assigned to
 * the invoice, evidenced in KSeF/UPO records); a missing identifier is
 * an explicit block, never a guess and never sample data. SALDO only
 * prepares a payment package for human acceptance — it never executes
 * a transfer.
 */
import { isValidNip, normalizeNip } from "./organizations.ts";

/** First payment date from which art. 108g marking is mandatory. */
export const KSEF_MARKING_REQUIRED_FROM = "2027-01-01";
/** Usual transfer-title capacity; three 35-char identifiers fit. */
export const TRANSFER_TITLE_MAX_LENGTH = 140;
/** Default KSeF limit of invoices per collective identifier. */
export const COLLECTIVE_IDENTIFIER_MAX_INVOICES = 500;

/** CRC-8 (polynomial 0x07, init 0x00) as uppercase hex, per MF spec. */
export function crc8Hex(text: string): string {
  let crc = 0;
  for (let i = 0; i < text.length; i += 1) {
    crc ^= text.charCodeAt(i) & 0xff;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(2, "0");
}

export function normalizeKsefIdentifier(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toUpperCase() : "";
}

const KSEF_NUMBER_PATTERN =
  /^(\d{10})-(20\d{2})(\d{2})(\d{2})-([0-9A-F]{12})-([0-9A-F]{2})$/;
const COLLECTIVE_IDENTIFIER_PATTERN =
  /^(\d{10})-IZ(20\d{2})(\d{2})-([0-9A-F]{12})-([0-9A-F]{2})$/;

function checksumMatches(value: string): boolean {
  // Both identifier kinds carry the CRC-8 of the first 32 characters
  // (segments and hyphens) as the final two characters.
  return crc8Hex(value.slice(0, 32)) === value.slice(33, 35);
}

function validMonthDay(month: string, day: string): boolean {
  const m = Number(month);
  const d = Number(day);
  return m >= 1 && m <= 12 && d >= 1 && d <= 31;
}

/**
 * A real KSeF invoice number: 35 chars, seller NIP segment, assignment
 * date, 12 hex chars and a matching CRC-8 checksum.
 */
export function isValidKsefNumber(raw: unknown): boolean {
  const value = normalizeKsefIdentifier(raw);
  const match = KSEF_NUMBER_PATTERN.exec(value);
  if (!match) return false;
  if (!validMonthDay(match[3], match[4])) return false;
  return checksumMatches(value);
}

/**
 * A collective identifier assigned by KSeF: 35 chars with the `IZ`
 * marker, creation year-month and a matching CRC-8 checksum.
 */
export function isValidCollectiveIdentifier(raw: unknown): boolean {
  const value = normalizeKsefIdentifier(raw);
  const match = COLLECTIVE_IDENTIFIER_PATTERN.exec(value);
  if (!match) return false;
  const month = Number(match[3]);
  if (month < 1 || month > 12) return false;
  return checksumMatches(value);
}

/** Seller NIP embedded as the first segment of either identifier. */
export function ksefIdentifierSellerNip(raw: unknown): string | null {
  const value = normalizeKsefIdentifier(raw);
  if (!isValidKsefNumber(value) && !isValidCollectiveIdentifier(value)) {
    return null;
  }
  return value.slice(0, 10);
}

/** Where an invoice comes from, for art. 108g marking purposes. */
export type KsefInvoiceSource =
  /** Structured invoice issued in KSeF (has an assigned KSeF number). */
  | "ksef"
  /** Offline24 / KSeF-unavailability invoice (art. 106nda / 106nh):
   *  covered by art. 108g, receives a KSeF number when it reaches KSeF. */
  | "offline"
  /** Invoice outside KSeF — art. 108g does not apply to it. */
  | "outside";

export interface KsefMarkedInvoice {
  /** Invoice number assigned by the seller (field P_2). */
  readonly number: string;
  /** Seller NIP as recorded on the invoice in SALDO. */
  readonly sellerNip: string | null;
  /** Real KSeF number from SALDO's KSeF evidence, or null when the
   *  invoice has none yet. Never a placeholder. */
  readonly ksefNumber: string | null;
  readonly source: KsefInvoiceSource;
}

export type KsefPaymentKind = "standard" | "mpp";

export interface KsefPaymentMarkingInput {
  /** Payment date (YYYY-MM-DD) — art. 108g keys on the payment date.
   *  Null means "not yet known": packages are paid after acceptance,
   *  so marking is then enforced (fail-closed for KSeF invoices). */
  readonly paymentDate: string | null;
  readonly kind: KsefPaymentKind;
  readonly invoices: readonly KsefMarkedInvoice[];
  /** Collective identifier assigned by KSeF for exactly these
   *  invoices, when one was generated (e.g. via the KSeF API). */
  readonly collectiveIdentifier?: string | null;
}

export type KsefIdentifierKind =
  | "ksef-number"
  | "ksef-number-list"
  | "collective-identifier"
  | "invoice-numbers"
  | "none";

export type KsefPaymentMarkingResult =
  | {
      readonly ok: true;
      /** True when art. 108g makes the marking mandatory for this
       *  payment (KSeF/offline invoices and payment date from
       *  2027-01-01 or unknown). */
      readonly markingRequired: boolean;
      readonly identifierKind: KsefIdentifierKind;
      /** The identifier to state in the payment, when one applies. */
      readonly identifier: string | null;
      /** Deterministic transfer title; "" when no KSeF marking
       *  applies and the caller keeps its own title. */
      readonly title: string;
      /** For MPP: value for the invoice-number field of the
       *  split-payment message (art. 108a ust. 3 pkt 3 / ust. 3c). */
      readonly mppInvoiceField: string | null;
      readonly notes: readonly string[];
    }
  | { readonly ok: false; readonly errors: readonly string[] };

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function invoiceLabel(invoice: KsefMarkedInvoice): string {
  return `Faktura ${invoice.number || "(bez numeru)"}`;
}

/**
 * Build the deterministic KSeF payment marking for a payment package:
 * the transfer title for an ordinary payment, or the invoice-number
 * field value for a split payment. Returns per-invoice errors when
 * the package is incomplete — the caller must block such a package
 * before it can reach human acceptance.
 */
export function buildKsefPaymentMarking(
  input: KsefPaymentMarkingInput,
): KsefPaymentMarkingResult {
  const notes: string[] = [];
  if (input.paymentDate !== null && !DATE_PATTERN.test(input.paymentDate)) {
    return {
      ok: false,
      errors: ["Data płatności pakietu musi mieć format YYYY-MM-DD."],
    };
  }
  const invoices = input.invoices;
  const marked = invoices.filter((invoice) => invoice.source !== "outside");
  const unmarked = invoices.filter((invoice) => invoice.source === "outside");

  if (marked.length === 0) {
    // No KSeF/offline invoice: art. 108g does not apply.
    return {
      ok: true,
      markingRequired: false,
      identifierKind: invoices.length > 0 ? "invoice-numbers" : "none",
      identifier: null,
      title: "",
      mppInvoiceField:
        input.kind === "mpp" && invoices.length === 1
          ? invoices[0].number
          : null,
      notes:
        invoices.length > 0
          ? ["Pakiet nie obejmuje faktur z KSeF — oznaczanie z art. 108g ustawy o VAT nie ma zastosowania."]
          : [],
    };
  }

  const markingRequired =
    input.paymentDate === null ||
    input.paymentDate >= KSEF_MARKING_REQUIRED_FROM;
  if (input.paymentDate === null) {
    notes.push(
      "Brak daty płatności — oznaczanie KSeF egzekwowane jak dla płatności od 2027-01-01 (pakiet jest płacony po akceptacji).",
    );
  }

  // Validate every marked invoice against its real data. Problems are
  // collected per invoice so the human sees exactly what is missing
  // and for which invoice.
  const problems: string[] = [];
  const sellerNips = new Set<string>();
  for (const invoice of marked) {
    const label = invoiceLabel(invoice);
    const sellerNip = invoice.sellerNip
      ? normalizeNip(invoice.sellerNip)
      : "";
    if (!sellerNip || !isValidNip(sellerNip)) {
      problems.push(
        `${label}: brak prawidłowego NIP sprzedawcy w danych SALDO — nie można zweryfikować oznaczenia płatności KSeF.`,
      );
      continue;
    }
    sellerNips.add(sellerNip);
    if (!invoice.ksefNumber) {
      problems.push(
        invoice.source === "offline"
          ? `${label}: faktura offline nie ma jeszcze numeru KSeF — pakiet zablokowany do czasu nadania numeru przez KSeF po jej przyjęciu.`
          : `${label}: brak numeru KSeF w dowodach SALDO — pakiet zablokowany do czasu uzupełnienia numeru z KSeF.`,
      );
      continue;
    }
    if (!isValidKsefNumber(invoice.ksefNumber)) {
      problems.push(
        `${label}: zapisany numer KSeF „${invoice.ksefNumber}” jest nieprawidłowy (format 35 znaków albo suma kontrolna CRC-8) — pakiet zablokowany do czasu korekty danych z KSeF.`,
      );
      continue;
    }
    if (ksefIdentifierSellerNip(invoice.ksefNumber) !== sellerNip) {
      problems.push(
        `${label}: numer KSeF wskazuje innego sprzedawcę (NIP ${ksefIdentifierSellerNip(invoice.ksefNumber)}) niż dane faktury (NIP ${sellerNip}) — pakiet zablokowany do czasu wyjaśnienia rozbieżności.`,
      );
    }
  }
  if (sellerNips.size > 1) {
    problems.push(
      "Faktury z KSeF w pakiecie mają różnych sprzedawców — jeden tytuł przelewu i jeden identyfikator zbiorczy obejmują faktury jednego sprzedawcy; podziel pakiet według sprzedawców.",
    );
  }

  const classicFallback = (): KsefPaymentMarkingResult => ({
    ok: true,
    markingRequired: false,
    identifierKind: "invoice-numbers",
    identifier: null,
    title: "",
    mppInvoiceField:
      input.kind === "mpp" && invoices.length === 1
        ? invoices[0].number
        : null,
    notes: [
      ...notes,
      "Płatność przed 2027-01-01: oznaczanie numerem KSeF jest dobrowolne, a dane KSeF pakietu są niekompletne — tytuł pozostaje przy numerach faktur.",
      ...problems,
    ],
  });

  if (problems.length > 0) {
    if (markingRequired) return { ok: false, errors: problems };
    return classicFallback();
  }

  const sellerNip = [...sellerNips][0];
  const ksefNumbers = marked.map(
    (invoice) => normalizeKsefIdentifier(invoice.ksefNumber),
  );

  // Unmarked (outside-KSeF) invoices sharing the transfer keep their
  // seller numbers appended to the title when they fit; a payment that
  // cannot be fully described is split, not silently truncated.
  const appendUnmarked = (base: string): string | null => {
    if (unmarked.length === 0) return base;
    const extra = unmarked.map((invoice) => invoice.number).join(", ");
    const combined = `${base}, ${extra}`;
    return combined.length <= TRANSFER_TITLE_MAX_LENGTH ? combined : null;
  };

  const blockedUnmarked = (): KsefPaymentMarkingResult => ({
    ok: false,
    errors: [
      `Tytuł przelewu (limit ${TRANSFER_TITLE_MAX_LENGTH} znaków) nie mieści oznaczenia KSeF wraz z numerami faktur spoza KSeF (${unmarked
        .map((invoice) => invoice.number)
        .join(", ")}) — podziel pakiet na osobne płatności.`,
    ],
  });

  if (marked.length === 1) {
    const identifier = ksefNumbers[0];
    const title = appendUnmarked(identifier);
    if (title === null) {
      if (markingRequired) return blockedUnmarked();
      return classicFallback();
    }
    return {
      ok: true,
      markingRequired,
      identifierKind: "ksef-number",
      identifier,
      title,
      mppInvoiceField: input.kind === "mpp" ? identifier : null,
      notes,
    };
  }

  // Two or more marked invoices of one seller.
  if (marked.length > COLLECTIVE_IDENTIFIER_MAX_INVOICES) {
    return {
      ok: false,
      errors: [
        `Pakiet obejmuje ${marked.length} faktur z KSeF jednego sprzedawcy — identyfikator zbiorczy KSeF obejmuje domyślnie co najwyżej ${COLLECTIVE_IDENTIFIER_MAX_INVOICES} faktur; podziel pakiet.`,
      ],
    };
  }

  const collectiveRaw = normalizeKsefIdentifier(input.collectiveIdentifier);
  if (collectiveRaw) {
    if (!isValidCollectiveIdentifier(collectiveRaw)) {
      const problem =
        "Identyfikator zbiorczy przypisany do pakietu jest nieprawidłowy (format 35 znaków z oznaczeniem IZ albo suma kontrolna CRC-8) — musi pochodzić z KSeF; pakiet zablokowany do czasu podania identyfikatora nadanego przez KSeF.";
      if (markingRequired) return { ok: false, errors: [problem] };
      return classicFallback();
    }
    if (ksefIdentifierSellerNip(collectiveRaw) !== sellerNip) {
      const problem = `Identyfikator zbiorczy ${collectiveRaw} został nadany dla sprzedawcy o NIP ${ksefIdentifierSellerNip(collectiveRaw)}, a faktury pakietu wystawił sprzedawca o NIP ${sellerNip} — pakiet zablokowany; wygeneruj w KSeF identyfikator dla faktur tego pakietu.`;
      if (markingRequired) return { ok: false, errors: [problem] };
      return classicFallback();
    }
    const title = appendUnmarked(collectiveRaw);
    if (title === null) {
      if (markingRequired) return blockedUnmarked();
      return classicFallback();
    }
    return {
      ok: true,
      markingRequired,
      identifierKind: "collective-identifier",
      identifier: collectiveRaw,
      title,
      mppInvoiceField: input.kind === "mpp" ? collectiveRaw : null,
      notes,
    };
  }

  if (input.kind === "mpp") {
    // Art. 108a ust. 3c pkt 2: a collective split payment for
    // structured invoices must carry the collective identifier — the
    // list of KSeF numbers is not an option in the MPP message.
    const problem =
      "Zbiorcza płatność MPP za faktury ustrukturyzowane wymaga identyfikatora zbiorczego nadanego przez KSeF (art. 108a ust. 3c pkt 2 ustawy o VAT) — brak identyfikatora dla faktur: " +
      marked.map((invoice) => invoiceLabel(invoice)).join(", ") +
      ". Wygeneruj identyfikator w KSeF dla tych faktur i dopisz go do pakietu.";
    if (markingRequired) return { ok: false, errors: [problem] };
    return {
      ok: true,
      markingRequired: false,
      identifierKind: "invoice-numbers",
      identifier: null,
      title: "",
      mppInvoiceField: null,
      notes: [
        ...notes,
        "Płatność MPP przed 2027-01-01: zbiorczą płatność MPP oznacza się okresem, którego dotyczy płatność (art. 108a ust. 3c pkt 1); identyfikator zbiorczy KSeF będzie wymagany od 2027-01-01.",
      ],
    };
  }

  // Ordinary transfer: consecutive KSeF numbers are allowed when the
  // whole list fits the title field (MF handbook, part III).
  const joined = ksefNumbers.join(", ");
  if (joined.length <= TRANSFER_TITLE_MAX_LENGTH) {
    const title = appendUnmarked(joined);
    if (title === null) {
      if (markingRequired) return blockedUnmarked();
      return classicFallback();
    }
    return {
      ok: true,
      markingRequired,
      identifierKind: "ksef-number-list",
      identifier: joined,
      title,
      mppInvoiceField: null,
      notes: [
        ...notes,
        "Tytuł zawiera kolejne numery KSeF wszystkich faktur pakietu; identyfikator zbiorczy z KSeF jest równoważną opcją.",
      ],
    };
  }

  const problem =
    `Numery KSeF ${marked.length} faktur nie mieszczą się w tytule przelewu (limit ${TRANSFER_TITLE_MAX_LENGTH} znaków) — wymagany jest identyfikator zbiorczy nadany przez KSeF dla faktur: ` +
    marked.map((invoice) => invoiceLabel(invoice)).join(", ") +
    ". Wygeneruj identyfikator w KSeF i dopisz go do pakietu.";
  if (markingRequired) return { ok: false, errors: [problem] };
  return classicFallback();
}

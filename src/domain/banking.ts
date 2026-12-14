/**
 * Banking read-only core (SALDO BANKING foundation).
 *
 * Pure and testable: IBAN validation, statement parsers (MT940, CSV),
 * deterministic categorisation and invoice-match scoring. Amounts are
 * always signed integer minor units (grosze); debits are negative.
 * SALDO never stores bank login credentials — access is granted by the
 * account holder at their bank through the provider's consent flow, or
 * by uploading a statement file.
 */

export type TransactionCategory =
  | "zus"
  | "tax_office"
  | "payroll"
  | "bank_fees"
  | "own_transfer"
  | "other";

export const TRANSACTION_CATEGORIES: readonly TransactionCategory[] = [
  "zus",
  "tax_office",
  "payroll",
  "bank_fees",
  "own_transfer",
  "other",
];

export interface ParsedTransaction {
  readonly bookingDate: string; // YYYY-MM-DD
  readonly valueDate: string | null;
  readonly amountMinor: number; // signed
  readonly currency: string;
  readonly counterpartyName: string | null;
  readonly counterpartyAccount: string | null; // IBAN or account number, raw
  readonly title: string;
  readonly externalId: string | null;
}

export interface StatementParseError {
  readonly line: number;
  readonly message: string;
}

export interface ParsedStatement {
  readonly format: "mt940" | "csv";
  readonly accountIban: string | null;
  readonly currency: string | null;
  readonly openingBalanceMinor: number | null;
  readonly closingBalanceMinor: number | null;
  readonly transactions: readonly ParsedTransaction[];
  readonly errors: readonly StatementParseError[];
}

/* ------------------------------- IBAN ------------------------------- */

export function normalizeIban(raw: string): string {
  return raw.replace(/[\s-]/g, "").toUpperCase();
}

/** IBAN validation per ISO 13616: rearranged number mod 97 must equal 1. */
export function isValidIban(raw: string): boolean {
  const iban = normalizeIban(raw);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  if (iban.length < 15 || iban.length > 34) return false;
  // Polish IBANs are exactly 28 characters.
  if (iban.startsWith("PL") && iban.length !== 28) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits =
      char >= "A" && char <= "Z"
        ? String(char.charCodeAt(0) - 55)
        : char;
    for (const digit of digits) {
      remainder = (remainder * 10 + Number(digit)) % 97;
    }
  }
  return remainder === 1;
}

/** Display form that never reveals the full account number. */
export function maskIban(raw: string): string {
  const iban = normalizeIban(raw);
  if (iban.length <= 8) return "••••";
  return `${iban.slice(0, 4)} •••• •••• ${iban.slice(-4)}`;
}

export function maskAccountNumber(raw: string): string {
  const value = raw.replace(/\s/g, "");
  if (isValidIban(value)) return maskIban(value);
  if (value.length <= 4) return "••••";
  return `•••• ${value.slice(-4)}`;
}

/* ------------------------------ Amounts ------------------------------ */

/**
 * Parse a decimal amount to signed minor units without floats.
 * Accepts Polish ("1 234,56", "1.234,56", "-123,45") and English
 * ("1,234.56", "1234.56") formats, NBSP thousand separators and
 * accounting parentheses for negatives. Returns null when unparsable
 * or when more than 2 decimal places are given.
 */
export function parseAmountMinor(raw: string): number | null {
  let text = raw.trim().replace(/[\u00a0\u202f\s]/g, "");
  if (!text) return null;
  let sign = 1;
  if (text.startsWith("(") && text.endsWith(")")) {
    sign = -1;
    text = text.slice(1, -1);
  }
  if (text.startsWith("-")) {
    sign = -sign;
    text = text.slice(1);
  } else if (text.startsWith("+")) {
    text = text.slice(1);
  }
  // Strip a trailing currency code/symbol if present.
  text = text.replace(/(PLN|EUR|USD|zł)$/i, "");
  if (!/^[\d.,]+$/.test(text)) return null;

  const lastComma = text.lastIndexOf(",");
  const lastDot = text.lastIndexOf(".");
  let integerPart: string;
  let fractionPart = "";
  if (lastComma >= 0 && lastDot >= 0) {
    // The later separator is the decimal one; the other groups thousands.
    const decimalAt = Math.max(lastComma, lastDot);
    integerPart = text.slice(0, decimalAt).replace(/[.,]/g, "");
    fractionPart = text.slice(decimalAt + 1);
  } else if (lastComma >= 0) {
    integerPart = text.slice(0, lastComma).replace(/,/g, "");
    fractionPart = text.slice(lastComma + 1);
    // "1,234" with exactly 3 fraction digits and no other comma is a
    // thousands group in English format, not 1.234.
    if (fractionPart.length === 3 && text.indexOf(",") === lastComma) {
      integerPart = text.replace(",", "");
      fractionPart = "";
    }
  } else if (lastDot >= 0) {
    const dotCount = text.split(".").length - 1;
    const after = text.slice(lastDot + 1);
    if (dotCount > 1 || after.length === 3) {
      // "1.234" / "1.234.567" — Polish thousands grouping.
      integerPart = text.replace(/\./g, "");
    } else {
      integerPart = text.slice(0, lastDot);
      fractionPart = after;
    }
  } else {
    integerPart = text;
  }
  if (!/^\d+$/.test(integerPart)) return null;
  if (fractionPart.length > 2 || !/^\d*$/.test(fractionPart)) return null;
  const minor =
    Number(integerPart) * 100 + Number(fractionPart.padEnd(2, "0") || "0");
  if (!Number.isSafeInteger(minor)) return null;
  return sign * minor;
}

/** Provider APIs return floats; convert via the decimal string form. */
export function providerAmountMinor(amount: number): number | null {
  if (!Number.isFinite(amount)) return null;
  return parseAmountMinor(amount.toFixed(2));
}

/* --------------------------- Categorisation --------------------------- */

function fold(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ł/g, "l");
}

export interface CategorizableTransaction {
  readonly amountMinor: number;
  readonly counterpartyName: string | null;
  readonly counterpartyAccount: string | null;
  readonly title: string;
}

/**
 * Deterministic rule-based categorisation. Order matters: statutory
 * payments first, own transfers by account identity, fees by wording.
 * AI categorisation arrives later and must not silently override these.
 */
export function categorizeTransaction(
  tx: CategorizableTransaction,
  ownAccountIbans: readonly string[] = [],
): TransactionCategory {
  const haystack = fold(`${tx.counterpartyName ?? ""} ${tx.title}`);
  if (
    /\bzus\b|zaklad ubezpieczen spolecznych|ubezpieczenia spoleczne|skladk[ai] (zus|ubezpieczeniow)/.test(
      haystack,
    )
  ) {
    return "zus";
  }
  if (
    /urzad skarbowy|izba administracji skarbowej|ministerstwo finansow|podatek (vat|dochodowy|cit|pit)|zaliczka (na podatek|pit|cit)|\bvat-7\b|\bpit-\d|\bcit-\d|mikrorachunek podatkowy/.test(
      haystack,
    )
  ) {
    return "tax_office";
  }
  if (
    /wynagrodzeni|pensj|wyplat[ay] (dla|pracownik)|lista plac|umowa (zlecenia|o dzielo) - wyplat/.test(
      haystack,
    )
  ) {
    return "payroll";
  }
  if (
    tx.counterpartyAccount &&
    ownAccountIbans.some(
      (iban) => normalizeIban(iban) === normalizeIban(tx.counterpartyAccount ?? ""),
    )
  ) {
    return "own_transfer";
  }
  if (/przelew wlasny|przekazanie srodkow miedzy rachunkami|zasilenie rachunku/.test(haystack)) {
    return "own_transfer";
  }
  if (
    /prowizj|oplat[ay] (za|bankow|miesieczn)|abonament|koszt (przelewu|obslugi)|odsetki od (kredytu|limitu)|opłata/.test(
      haystack,
    ) ||
    /prowizj|oplata/.test(haystack)
  ) {
    return "bank_fees";
  }
  return "other";
}

/* ------------------------------ Dedupe ------------------------------ */

/**
 * Canonical identity of a statement transaction for deduplication.
 * The server hashes this string (SHA-256); re-importing the same
 * statement must produce the same identities.
 */
export function transactionDedupeCanonical(
  accountKey: string,
  tx: ParsedTransaction,
): string {
  return [
    accountKey,
    tx.bookingDate,
    tx.amountMinor,
    tx.currency,
    fold(tx.title).replace(/\s+/g, " ").trim(),
    fold(tx.counterpartyName ?? "").replace(/\s+/g, " ").trim(),
    tx.externalId ?? "",
  ].join("|");
}

/* ------------------------------ Matching ------------------------------ */

export interface MatchCandidate {
  readonly kind: "sales_invoice" | "purchase_document";
  readonly grossMinor: number;
  readonly number: string | null;
  readonly counterpartyName: string | null;
  readonly date: string | null; // YYYY-MM-DD
}

export interface MatchScore {
  readonly score: number; // 0..100
  readonly reasons: readonly string[];
}

function normalizeReference(text: string): string {
  return fold(text).replace(/[^a-z0-9]/g, "");
}

function nameTokens(name: string): Set<string> {
  const stop = new Set([
    "sp", "z", "o", "oo", "s", "a", "sa", "firma", "przedsiebiorstwo",
    "uslugi", "handel", "group", "grupa", "poland", "polska",
  ]);
  return new Set(
    fold(name)
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length >= 3 && !stop.has(token)),
  );
}

/**
 * Deterministic match scoring between a bank transaction and an invoice.
 * Direction must fit (credit ↔ sales, debit ↔ purchase) and the gross
 * amount must match exactly — anything else scores 0, because a wrong
 * automatic match is worse than none. Number-in-title and counterparty
 * name raise confidence; proposals still require user confirmation.
 */
export function scoreInvoiceMatch(
  tx: ParsedTransaction,
  candidate: MatchCandidate,
): MatchScore {
  const reasons: string[] = [];
  if (candidate.kind === "sales_invoice" && tx.amountMinor <= 0) {
    return { score: 0, reasons: ["kierunek niezgodny z fakturą sprzedażową"] };
  }
  if (candidate.kind === "purchase_document" && tx.amountMinor >= 0) {
    return { score: 0, reasons: ["kierunek niezgodny z dokumentem zakupowym"] };
  }
  if (Math.abs(tx.amountMinor) !== candidate.grossMinor) {
    return { score: 0, reasons: ["kwota brutto niezgodna"] };
  }
  let score = 50;
  reasons.push("kwota brutto zgodna co do grosza");

  if (candidate.number) {
    const titleRef = normalizeReference(tx.title);
    const numberRef = normalizeReference(candidate.number);
    if (numberRef.length >= 4 && titleRef.includes(numberRef)) {
      score += 35;
      reasons.push(`numer ${candidate.number} w tytule przelewu`);
    }
  }

  if (candidate.counterpartyName && tx.counterpartyName) {
    const candidateTokens = nameTokens(candidate.counterpartyName);
    const txTokens = nameTokens(tx.counterpartyName);
    const shared = [...candidateTokens].filter((token) => txTokens.has(token));
    if (shared.length > 0 && candidateTokens.size > 0) {
      const ratio = shared.length / candidateTokens.size;
      const points = Math.round(15 * ratio);
      if (points > 0) {
        score += points;
        reasons.push("nazwa kontrahenta zgodna");
      }
    }
  }

  if (candidate.date) {
    const days = Math.abs(
      (Date.parse(tx.bookingDate) - Date.parse(candidate.date)) / 86_400_000,
    );
    if (Number.isFinite(days) && days > 120) {
      score -= 20;
      reasons.push("data odległa od daty faktury");
    }
  }

  return { score: Math.max(0, Math.min(100, score)), reasons };
}

export const MATCH_PROPOSAL_THRESHOLD = 50;

/**
 * Extract the fields needed for matching from an FA(3)/FA(2) invoice XML
 * (as fetched from KSeF). Regex-based on purpose: only three well-known
 * elements are read, and a miss simply yields no proposal.
 */
export function extractFaInvoiceSummary(xml: string): {
  number: string | null;
  grossMinor: number | null;
  sellerName: string | null;
  issueDate: string | null;
} {
  const tag = (name: string): string | null => {
    const match = xml.match(
      new RegExp(`<(?:[A-Za-z0-9_]+:)?${name}>([^<]*)</(?:[A-Za-z0-9_]+:)?${name}>`),
    );
    return match ? match[1].trim() : null;
  };
  const podmiot1 = xml.match(
    /<(?:[A-Za-z0-9_]+:)?Podmiot1>[\s\S]*?<\/(?:[A-Za-z0-9_]+:)?Podmiot1>/,
  )?.[0];
  const sellerName = podmiot1
    ? (podmiot1.match(
        /<(?:[A-Za-z0-9_]+:)?Nazwa>([^<]*)<\/(?:[A-Za-z0-9_]+:)?Nazwa>/,
      )?.[1]?.trim() ?? null)
    : null;
  const gross = tag("P_15");
  return {
    number: tag("P_2"),
    grossMinor: gross ? parseAmountMinor(gross) : null,
    sellerName,
    issueDate: tag("P_1"),
  };
}

/* ------------------------------- MT940 ------------------------------- */

function mt940Date(yymmdd: string): string | null {
  if (!/^\d{6}$/.test(yymmdd)) return null;
  const year = 2000 + Number(yymmdd.slice(0, 2));
  const month = yymmdd.slice(2, 4);
  const day = yymmdd.slice(4, 6);
  const date = `${year}-${month}-${day}`;
  return Number.isNaN(Date.parse(date)) ? null : date;
}

function mt940Balance(
  value: string,
): { currency: string; amountMinor: number } | null {
  // C/D + YYMMDD + currency + amount with comma decimal, e.g. C260101PLN1234,56
  const match = value.match(/^([CD])\d{6}([A-Z]{3})([\d,]+)$/);
  if (!match) return null;
  const amount = parseAmountMinor(match[3]);
  if (amount === null) return null;
  return {
    currency: match[2],
    amountMinor: match[1] === "D" ? -amount : amount,
  };
}

/**
 * Parse an MT940 statement (basic tags :25: :60F:/:60M: :61: :86:
 * :62F:/:62M:). Polish banks emit structured :86: subfields (~20–~29
 * title, ~32/~33 counterparty, ~38 counterparty account); unstructured
 * :86: text is kept as the title. Malformed entries are reported as
 * per-line errors instead of aborting the whole import.
 */
export function parseMt940(text: string): ParsedStatement {
  const errors: StatementParseError[] = [];
  const transactions: ParsedTransaction[] = [];
  let accountIban: string | null = null;
  let currency: string | null = null;
  let openingBalanceMinor: number | null = null;
  let closingBalanceMinor: number | null = null;

  // Split into tags; a tag starts at line start with :XX: or :XXC:
  const normalized = text.replace(/\r\n?/g, "\n");
  const tagPattern = /^:(\d{2}[A-Z]?):/gm;
  const tags: { tag: string; value: string; line: number }[] = [];
  let match: RegExpExecArray | null;
  const starts: { tag: string; index: number; valueStart: number }[] = [];
  while ((match = tagPattern.exec(normalized)) !== null) {
    starts.push({
      tag: match[1],
      index: match.index,
      valueStart: match.index + match[0].length,
    });
  }
  starts.forEach((start, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].index : normalized.length;
    const value = normalized.slice(start.valueStart, end).replace(/\n$/, "");
    const line = normalized.slice(0, start.index).split("\n").length;
    tags.push({ tag: start.tag, value, line });
  });

  let pending: ParsedTransaction | null = null;
  const flush = () => {
    if (pending) transactions.push(pending);
    pending = null;
  };

  for (const { tag, value, line } of tags) {
    const compact = value.replace(/\n-\s*$/, "").replace(/\n/g, "").trim();
    if (tag === "25") {
      const candidate = normalizeIban(compact.split("/")[0]);
      accountIban = isValidIban(candidate) ? candidate : null;
      if (!accountIban && compact) {
        errors.push({ line, message: `:25: nie zawiera poprawnego IBAN (${compact.slice(0, 40)}).` });
      }
    } else if (tag === "60F" || tag === "60M") {
      const balance = mt940Balance(compact);
      if (balance) {
        currency = balance.currency;
        openingBalanceMinor = balance.amountMinor;
      } else {
        errors.push({ line, message: `Nieparsowalne saldo otwarcia :${tag}:.` });
      }
    } else if (tag === "62F" || tag === "62M") {
      const balance = mt940Balance(compact);
      if (balance) {
        currency = currency ?? balance.currency;
        closingBalanceMinor = balance.amountMinor;
      } else {
        errors.push({ line, message: `Nieparsowalne saldo zamknięcia :${tag}:.` });
      }
    } else if (tag === "61") {
      flush();
      // YYMMDD[MMDD] C|D|RC|RD [funds code] amount Nxxx reference [//bank ref]
      const entry = compact.match(
        /^(\d{6})(\d{4})?(RC|RD|C|D)([A-Z])?([\d,]+)([A-Z][A-Z0-9]{3})([^/]*)(?:\/\/(.*))?$/,
      );
      if (!entry) {
        errors.push({ line, message: `Nieparsowalny wpis :61: (${compact.slice(0, 60)}).` });
        continue;
      }
      const bookingDate = mt940Date(entry[1]);
      const amount = parseAmountMinor(entry[5]);
      if (!bookingDate || amount === null) {
        errors.push({ line, message: `Błędna data lub kwota w :61: (${compact.slice(0, 60)}).` });
        continue;
      }
      const isDebit = entry[3] === "D" || entry[3] === "RC";
      const reference = entry[7]?.trim();
      pending = {
        bookingDate,
        valueDate: null,
        amountMinor: isDebit ? -amount : amount,
        currency: currency ?? "PLN",
        counterpartyName: null,
        counterpartyAccount: null,
        title: reference && reference !== "NONREF" ? reference : "",
        externalId: entry[8]?.trim() || null,
      };
    } else if (tag === "86" && pending) {
      const details = value.replace(/\n/g, "");
      const subfield = (code: string): string | null => {
        const found = details.match(
          new RegExp(`~${code}([^~]*)`),
        );
        return found ? found[1].trim() : null;
      };
      const titleParts = ["20", "21", "22", "23", "24", "25", "26", "27", "28", "29"]
        .map(subfield)
        .filter((part): part is string => Boolean(part));
      const counterparty =
        [subfield("32"), subfield("33")]
          .filter((part): part is string => Boolean(part))
          .join(" ")
          .trim() || null;
      const counterpartyAccountRaw = subfield("38");
      const current: ParsedTransaction = pending;
      pending = {
        ...current,
        title:
          titleParts.join(" ").replace(/\s+/g, " ").trim() ||
          details.replace(/~\d{2}/g, " ").replace(/\s+/g, " ").trim() ||
          current.title,
        counterpartyName: counterparty,
        counterpartyAccount: counterpartyAccountRaw
          ? normalizeIban(counterpartyAccountRaw)
          : null,
      };
    }
  }
  flush();

  return {
    format: "mt940",
    accountIban,
    currency,
    openingBalanceMinor,
    closingBalanceMinor,
    transactions,
    errors,
  };
}

export function looksLikeMt940(text: string): boolean {
  return /:(20|25|60[FM]|61):/.test(text.slice(0, 4096));
}

/* -------------------------------- CSV -------------------------------- */

function splitCsvLine(line: string, delimiter: string): string[] {
  const fields: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quoted) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      fields.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  fields.push(current.trim());
  return fields;
}

function parseStatementDate(raw: string): string | null {
  const text = raw.trim();
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dotted = text.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})/);
  if (dotted) {
    return `${dotted[3]}-${dotted[2].padStart(2, "0")}-${dotted[1].padStart(2, "0")}`;
  }
  return null;
}

const CSV_COLUMNS: Record<string, readonly string[]> = {
  bookingDate: [
    "data operacji", "data ksiegowania", "data księgowania", "data transakcji",
    "data", "booking date", "date", "transaction date",
  ],
  valueDate: ["data waluty", "value date"],
  amount: ["kwota", "kwota operacji", "amount", "wartosc", "wartość"],
  debit: ["obciazenie", "obciążenie", "debit", "winien", "wn"],
  credit: ["uznanie", "credit", "ma"],
  counterparty: [
    "kontrahent", "nazwa kontrahenta", "odbiorca", "nadawca",
    "counterparty", "payee", "payer", "nazwa",
  ],
  counterpartyAccount: [
    "rachunek kontrahenta", "konto kontrahenta", "numer rachunku kontrahenta",
    "counterparty account", "iban kontrahenta",
  ],
  title: [
    "tytul", "tytuł", "tytul operacji", "tytuł operacji", "opis",
    "description", "title", "szczegoly", "szczegóły",
  ],
  currency: ["waluta", "currency"],
  account: ["rachunek", "numer rachunku", "konto", "iban", "account"],
};

/**
 * Parse a bank-statement CSV with header-based column mapping.
 * Delimiter (; , or tab) is detected from the header line; amounts may
 * use Polish or English decimal formats; separate debit/credit columns
 * are supported. Bad rows are reported, not fatal.
 */
export function parseCsvStatement(text: string): ParsedStatement {
  const errors: StatementParseError[] = [];
  const transactions: ParsedTransaction[] = [];
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r\n|\r|\n/)
    .filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    return {
      format: "csv",
      accountIban: null,
      currency: null,
      openingBalanceMinor: null,
      closingBalanceMinor: null,
      transactions,
      errors: [{ line: 1, message: "Plik CSV jest pusty." }],
    };
  }

  const headerLine = lines[0];
  const delimiter = [";", "\t", ","]
    .map((candidate) => ({
      candidate,
      count: headerLine.split(candidate).length - 1,
    }))
    .sort((a, b) => b.count - a.count)[0].candidate;
  const headers = splitCsvLine(headerLine, delimiter).map((header) =>
    fold(header).trim(),
  );
  const columnIndex = (key: string): number =>
    headers.findIndex((header) => CSV_COLUMNS[key].includes(header));

  const dateAt = columnIndex("bookingDate");
  const amountAt = columnIndex("amount");
  const debitAt = columnIndex("debit");
  const creditAt = columnIndex("credit");
  if (dateAt < 0 || (amountAt < 0 && debitAt < 0 && creditAt < 0)) {
    return {
      format: "csv",
      accountIban: null,
      currency: null,
      openingBalanceMinor: null,
      closingBalanceMinor: null,
      transactions,
      errors: [
        {
          line: 1,
          message:
            "Nie rozpoznano kolumn CSV. Wymagany nagłówek z datą operacji i kwotą (np. „Data operacji;Kwota;Kontrahent;Tytuł”).",
        },
      ],
    };
  }
  const valueDateAt = columnIndex("valueDate");
  const counterpartyAt = columnIndex("counterparty");
  const counterpartyAccountAt = columnIndex("counterpartyAccount");
  const titleAt = columnIndex("title");
  const currencyAt = columnIndex("currency");
  const accountAt = columnIndex("account");

  let accountIban: string | null = null;
  let currency: string | null = null;

  lines.slice(1).forEach((line, index) => {
    const lineNumber = index + 2;
    const fields = splitCsvLine(line, delimiter);
    const field = (at: number): string => (at >= 0 ? (fields[at] ?? "") : "");
    const bookingDate = parseStatementDate(field(dateAt));
    if (!bookingDate) {
      errors.push({ line: lineNumber, message: `Błędna data operacji: „${field(dateAt)}”.` });
      return;
    }
    let amountMinor: number | null = null;
    if (amountAt >= 0 && field(amountAt)) {
      amountMinor = parseAmountMinor(field(amountAt));
    } else {
      const debit = field(debitAt) ? parseAmountMinor(field(debitAt)) : null;
      const credit = field(creditAt) ? parseAmountMinor(field(creditAt)) : null;
      if (debit !== null && debit !== 0) amountMinor = -Math.abs(debit);
      else if (credit !== null && credit !== 0) amountMinor = Math.abs(credit);
    }
    if (amountMinor === null || amountMinor === 0) {
      errors.push({ line: lineNumber, message: "Błędna lub zerowa kwota operacji." });
      return;
    }
    const rowCurrency = field(currencyAt).toUpperCase() || "PLN";
    currency = currency ?? rowCurrency;
    const rowAccount = field(accountAt);
    if (!accountIban && rowAccount && isValidIban(rowAccount)) {
      accountIban = normalizeIban(rowAccount);
    }
    const counterpartyAccount = field(counterpartyAccountAt);
    transactions.push({
      bookingDate,
      valueDate: parseStatementDate(field(valueDateAt)),
      amountMinor,
      currency: rowCurrency,
      counterpartyName: field(counterpartyAt) || null,
      counterpartyAccount: counterpartyAccount
        ? normalizeIban(counterpartyAccount)
        : null,
      title: field(titleAt),
      externalId: null,
    });
  });

  return {
    format: "csv",
    accountIban,
    currency,
    openingBalanceMinor: null,
    closingBalanceMinor: null,
    transactions,
    errors,
  };
}

/** Detect and parse a statement file's text content. */
export function parseStatement(text: string): ParsedStatement {
  return looksLikeMt940(text) ? parseMt940(text) : parseCsvStatement(text);
}

/* ------------- Learned categorisation rules (explicit, deletable) ------------- */

/**
 * A user-visible categorisation rule learned from a human correction (or
 * accepted from a LEARNING proposal). Rules are explicit data, never
 * model weights: the owner can list, shadow-test and delete them.
 * Statutory built-in categories (ZUS, tax office) always win over a
 * learned rule — learning must never reclassify a statutory payment.
 */
export type CategoryRuleMatchKind =
  | "counterparty_name"
  | "title_contains"
  | "counterparty_account";

export interface CategoryRule {
  readonly id: string;
  readonly matchKind: CategoryRuleMatchKind;
  /** Folded match value (name/title fragment) or normalized account. */
  readonly matchValue: string;
  readonly category: TransactionCategory;
  readonly status: "active" | "shadow" | "disabled";
}

export function foldForMatch(text: string): string {
  return fold(text).replace(/\s+/g, " ").trim();
}

export function categoryRuleMatches(
  rule: CategoryRule,
  tx: CategorizableTransaction,
): boolean {
  if (rule.matchKind === "counterparty_name") {
    return (
      tx.counterpartyName !== null &&
      foldForMatch(tx.counterpartyName) === rule.matchValue
    );
  }
  if (rule.matchKind === "title_contains") {
    return rule.matchValue.length >= 3 && foldForMatch(tx.title).includes(rule.matchValue);
  }
  return (
    tx.counterpartyAccount !== null &&
    normalizeIban(tx.counterpartyAccount) === rule.matchValue
  );
}

export interface CategorizationDecision {
  readonly category: TransactionCategory;
  readonly source: "builtin" | "learned-rule" | "user";
  readonly ruleId: string | null;
  /** Shadow rules that would have matched (counted, never applied). */
  readonly shadowRuleIds: readonly string[];
}

/**
 * Categorise with learned rules. Precedence: statutory built-ins
 * (zus/tax_office) > active learned rule (first match wins, caller
 * orders by specificity) > remaining built-ins. Shadow rules are only
 * reported so their would-be effect can be compared before activation.
 */
export function categorizeWithRules(
  tx: CategorizableTransaction,
  ownAccountIbans: readonly string[],
  rules: readonly CategoryRule[],
): CategorizationDecision {
  const builtin = categorizeTransaction(tx, ownAccountIbans);
  const shadowRuleIds = rules
    .filter((rule) => rule.status === "shadow" && categoryRuleMatches(rule, tx))
    .map((rule) => rule.id);
  if (builtin === "zus" || builtin === "tax_office") {
    return { category: builtin, source: "builtin", ruleId: null, shadowRuleIds };
  }
  const active = rules.find(
    (rule) => rule.status === "active" && categoryRuleMatches(rule, tx),
  );
  if (active) {
    return {
      category: active.category,
      source: "learned-rule",
      ruleId: active.id,
      shadowRuleIds,
    };
  }
  return { category: builtin, source: "builtin", ruleId: null, shadowRuleIds };
}

/**
 * Cross-source identity: the same real transaction arriving via Salt
 * Edge, Kontomatik and a statement import must deduplicate even though
 * each source uses a different external id and slightly different title
 * casing/diacritics. The canonical form therefore excludes externalId.
 * Known limit (documented): two genuinely identical transactions on the
 * same day/account/amount/title collapse into one — the same trade-off
 * the original statement dedupe already made.
 */
export function crossSourceDedupeCanonical(
  accountKey: string,
  tx: ParsedTransaction,
): string {
  return [
    accountKey,
    tx.bookingDate,
    tx.amountMinor,
    tx.currency,
    foldForMatch(tx.title),
    foldForMatch(tx.counterpartyName ?? ""),
  ].join("|");
}

/* ------------------------- Consent lifecycle ------------------------- */

/** PSD2 SCA renewal ceiling for AIS access (RTS as amended 2022/2360). */
export const PSD2_SCA_MAX_DAYS = 180;

export type ConsentAlertLevel = "ok" | "notice" | "warning" | "critical" | "expired" | "unknown";

/**
 * Consent-expiry alert ladder: notice at 30 days, warning at 14,
 * critical at 3, expired once past. Unknown expiry is surfaced as such,
 * never silently treated as valid forever.
 */
export function consentAlertLevel(
  consentExpiresAt: string | null,
  now: Date,
): { level: ConsentAlertLevel; daysLeft: number | null } {
  if (!consentExpiresAt) return { level: "unknown", daysLeft: null };
  const expiresMs = Date.parse(consentExpiresAt);
  if (!Number.isFinite(expiresMs)) return { level: "unknown", daysLeft: null };
  const daysLeft = Math.floor((expiresMs - now.getTime()) / 86_400_000);
  if (daysLeft < 0) return { level: "expired", daysLeft };
  if (daysLeft <= 3) return { level: "critical", daysLeft };
  if (daysLeft <= 14) return { level: "warning", daysLeft };
  if (daysLeft <= 30) return { level: "notice", daysLeft };
  return { level: "ok", daysLeft };
}

/** Foreign-currency account detection (anything but the home PLN). */
export function isForeignCurrencyAccount(currency: string): boolean {
  return currency.toUpperCase() !== "PLN";
}

/* --------------------- Deterministic anomalies --------------------- */

export interface AnomalyTransaction {
  readonly id: string;
  readonly accountId: string;
  readonly bookingDate: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly counterpartyName: string | null;
  readonly title: string;
  readonly category: TransactionCategory;
}

export type AnomalyKind =
  | "amount-vs-history"
  | "new-payee"
  | "duplicate-payment";

export interface TransactionAnomaly {
  readonly kind: AnomalyKind;
  readonly transactionId: string;
  readonly counterpartyName: string | null;
  readonly amountMinor: number;
  readonly currency: string;
  readonly bookingDate: string;
  readonly detail: string;
  readonly severity: "warning" | "critical";
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

/**
 * Deterministic anomaly scan over recent transactions (pure):
 * - amount-vs-history: an outflow at least 3× the counterparty's median
 *   outflow (min. 3 historical payments, min. 1 000 zł) — a typo'd extra
 *   zero is the classic case;
 * - new-payee: first-ever outflow ≥ 5 000 zł to a counterparty with no
 *   earlier transaction in the supplied history;
 * - duplicate-payment: same counterparty + amount + currency paid again
 *   within 7 days (possible double payment of one invoice).
 * The caller supplies history (older) + recent window; anomalies are
 * reported only for the recent window.
 */
export function detectTransactionAnomalies(input: {
  recent: readonly AnomalyTransaction[];
  history: readonly AnomalyTransaction[];
}): TransactionAnomaly[] {
  const anomalies: TransactionAnomaly[] = [];
  const keyOf = (tx: AnomalyTransaction) =>
    foldForMatch(tx.counterpartyName ?? tx.title);
  const historyByKey = new Map<string, AnomalyTransaction[]>();
  for (const tx of input.history) {
    const key = keyOf(tx);
    if (!key) continue;
    const list = historyByKey.get(key) ?? [];
    list.push(tx);
    historyByKey.set(key, list);
  }
  const seenRecent: AnomalyTransaction[] = [];
  for (const tx of [...input.recent].sort((a, b) =>
    a.bookingDate.localeCompare(b.bookingDate),
  )) {
    if (tx.amountMinor >= 0) {
      seenRecent.push(tx);
      continue;
    }
    const key = keyOf(tx);
    const prior = [...(historyByKey.get(key) ?? []), ...seenRecent.filter((s) => keyOf(s) === key)];
    const priorOutflows = prior.filter(
      (p) => p.amountMinor < 0 && p.currency === tx.currency,
    );
    const abs = Math.abs(tx.amountMinor);
    if (priorOutflows.length >= 3 && abs >= 100_000) {
      const med = median(priorOutflows.map((p) => Math.abs(p.amountMinor)));
      if (med > 0 && abs >= 3 * med) {
        anomalies.push({
          kind: "amount-vs-history",
          transactionId: tx.id,
          counterpartyName: tx.counterpartyName,
          amountMinor: tx.amountMinor,
          currency: tx.currency,
          bookingDate: tx.bookingDate,
          detail: `Kwota ${(abs / 100).toFixed(2)} ${tx.currency} to co najmniej 3× mediana wcześniejszych płatności do tego kontrahenta (${(med / 100).toFixed(2)} ${tx.currency}, ${priorOutflows.length} płatności).`,
          severity: abs >= 5 * med ? "critical" : "warning",
        });
      }
    } else if (prior.length === 0 && abs >= 500_000) {
      anomalies.push({
        kind: "new-payee",
        transactionId: tx.id,
        counterpartyName: tx.counterpartyName,
        amountMinor: tx.amountMinor,
        currency: tx.currency,
        bookingDate: tx.bookingDate,
        detail: `Pierwsza płatność do tego odbiorcy w historii rachunku: ${(abs / 100).toFixed(2)} ${tx.currency}. Zweryfikuj odbiorcę i numer rachunku (ryzyko podmiany IBAN na fakturze).`,
        severity: "warning",
      });
    }
    const duplicate = priorOutflows.find(
      (p) =>
        p.amountMinor === tx.amountMinor &&
        Math.abs(Date.parse(tx.bookingDate) - Date.parse(p.bookingDate)) <=
          7 * 86_400_000 &&
        p.id !== tx.id,
    );
    if (duplicate) {
      anomalies.push({
        kind: "duplicate-payment",
        transactionId: tx.id,
        counterpartyName: tx.counterpartyName,
        amountMinor: tx.amountMinor,
        currency: tx.currency,
        bookingDate: tx.bookingDate,
        detail: `Identyczna płatność ${(abs / 100).toFixed(2)} ${tx.currency} do tego kontrahenta wystąpiła już ${duplicate.bookingDate} (w ciągu 7 dni) — możliwe podwójne opłacenie tej samej faktury.`,
        severity: "critical",
      });
    }
    seenRecent.push(tx);
  }
  return anomalies;
}

/**
 * Bank-fee trend: total bank_fees outflows in the last 30 days vs the
 * previous 30. Rising = at least +50% and at least 50 zł more, so noise
 * on tiny fees does not alarm.
 */
export function bankFeeTrend(input: {
  transactions: readonly AnomalyTransaction[];
  asOf: string;
}): { last30Minor: number; prior30Minor: number; rising: boolean } {
  const asOfMs = Date.parse(input.asOf);
  let last30 = 0;
  let prior30 = 0;
  for (const tx of input.transactions) {
    if (tx.category !== "bank_fees" || tx.amountMinor >= 0) continue;
    const ageDays = (asOfMs - Date.parse(tx.bookingDate)) / 86_400_000;
    if (ageDays >= 0 && ageDays <= 30) last30 += Math.abs(tx.amountMinor);
    else if (ageDays > 30 && ageDays <= 60) prior30 += Math.abs(tx.amountMinor);
  }
  return {
    last30Minor: last30,
    prior30Minor: prior30,
    rising: prior30 > 0 && last30 >= prior30 * 1.5 && last30 - prior30 >= 5_000,
  };
}

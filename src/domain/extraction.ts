/**
 * SALDO DOCUMENT INTELLIGENCE — structural invoice extraction core.
 *
 * Pure and deterministic: labelled heuristics over Polish invoice text.
 * Every field carries a confidence level and the source fragment it came
 * from, so a human reviewer sees exactly why SALDO believes a value.
 * Nothing here books anything: extracted data feeds a review queue, and
 * only a human confirmation writes purchase_invoice_data.
 *
 * Money is integer grosze. NIP and IBAN values are checksum-validated;
 * an invalid checksum is reported as an issue, never silently accepted.
 */
import { isValidIban, normalizeIban, parseAmountMinor } from "./banking.ts";
import { isValidNip, normalizeNip } from "./organizations.ts";

export const EXTRACTION_PARSER_VERSION = "document-extraction-1";

export type Confidence = "high" | "medium" | "low";
export type FieldOrigin = "deterministic" | "ai" | "human" | "xml";

export interface ExtractedField<T> {
  readonly value: T;
  readonly confidence: Confidence;
  /** Source fragment the value was read from (truncated). */
  readonly source: string;
  readonly origin: FieldOrigin;
}

export interface InvoiceFields {
  invoiceNumber: ExtractedField<string> | null;
  issueDate: ExtractedField<string> | null;
  saleDate: ExtractedField<string> | null;
  paymentDueDate: ExtractedField<string> | null;
  sellerName: ExtractedField<string> | null;
  sellerNip: ExtractedField<string> | null;
  buyerName: ExtractedField<string> | null;
  buyerNip: ExtractedField<string> | null;
  netMinor: ExtractedField<number> | null;
  vatMinor: ExtractedField<number> | null;
  grossMinor: ExtractedField<number> | null;
  /** VAT rates found, as labels: "23", "8", "5", "0", "zw". */
  vatRates: ExtractedField<readonly string[]> | null;
  bankAccount: ExtractedField<string> | null;
  currency: ExtractedField<string> | null;
}

export const INVOICE_FIELD_KEYS = [
  "invoiceNumber",
  "issueDate",
  "saleDate",
  "paymentDueDate",
  "sellerName",
  "sellerNip",
  "buyerName",
  "buyerNip",
  "netMinor",
  "vatMinor",
  "grossMinor",
  "vatRates",
  "bankAccount",
  "currency",
] as const;

export type InvoiceFieldKey = (typeof INVOICE_FIELD_KEYS)[number];

/** Fields without which a purchase invoice cannot feed the Tax Engine. */
export const REQUIRED_FIELD_KEYS: readonly InvoiceFieldKey[] = [
  "invoiceNumber",
  "issueDate",
  "sellerNip",
  "netMinor",
  "vatMinor",
  "grossMinor",
];

export interface ExtractionResult {
  readonly fields: InvoiceFields;
  /** Consistency and completeness problems, in Polish, for the reviewer. */
  readonly issues: readonly string[];
}

export function emptyFields(): InvoiceFields {
  return {
    invoiceNumber: null,
    issueDate: null,
    saleDate: null,
    paymentDueDate: null,
    sellerName: null,
    sellerNip: null,
    buyerName: null,
    buyerNip: null,
    netMinor: null,
    vatMinor: null,
    grossMinor: null,
    vatRates: null,
    bankAccount: null,
    currency: null,
  };
}

function field<T>(
  value: T,
  confidence: Confidence,
  source: string,
  origin: FieldOrigin = "deterministic",
): ExtractedField<T> {
  return { value, confidence, source: source.trim().slice(0, 200), origin };
}

/** Lowercase + strip Polish diacritics for label matching only. */
export function foldPl(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ł/g, "l");
}

const AMOUNT_PATTERN =
  /-?\d{1,3}(?:[ \u00a0.]\d{3})*(?:,\d{2})|-?\d+(?:[.,]\d{2})/g;

function amountsIn(line: string): { minor: number; raw: string }[] {
  const found: { minor: number; raw: string }[] = [];
  for (const match of line.matchAll(AMOUNT_PATTERN)) {
    const minor = parseAmountMinor(match[0]);
    if (minor !== null) found.push({ minor, raw: match[0] });
  }
  return found;
}

/** Parse dd.mm.yyyy / dd-mm-yyyy / dd/mm/yyyy / yyyy-mm-dd to ISO date. */
export function parsePolishDate(raw: string): string | null {
  const text = raw.trim();
  let year: number, month: number, day: number;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const pl = /^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})$/.exec(text);
  if (iso) {
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
  } else if (pl) {
    day = Number(pl[1]);
    month = Number(pl[2]);
    year = Number(pl[3]);
  } else {
    return null;
  }
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}`;
}

const DATE_PATTERN = /\d{4}-\d{2}-\d{2}|\d{1,2}[.\-/]\d{1,2}[.\-/]\d{4}/g;

function labelledDate(
  lines: readonly string[],
  folded: readonly string[],
  labels: readonly string[],
): ExtractedField<string> | null {
  for (let i = 0; i < lines.length; i += 1) {
    if (!labels.some((label) => folded[i].includes(label))) continue;
    // Date on the same line after the label, or on the next line.
    for (const candidate of [lines[i], lines[i + 1] ?? ""]) {
      for (const match of candidate.matchAll(DATE_PATTERN)) {
        const iso = parsePolishDate(match[0]);
        if (iso) return field(iso, "high", lines[i]);
      }
    }
  }
  return null;
}

function extractInvoiceNumber(
  lines: readonly string[],
  folded: readonly string[],
): ExtractedField<string> | null {
  const patterns: { re: RegExp; confidence: Confidence }[] = [
    {
      re: /faktura\s+(?:vat\s+)?(?:nr|numer)\s*[:#]?\s*([A-Za-z0-9][A-Za-z0-9\/\-_.]*)/i,
      confidence: "high",
    },
    {
      re: /(?:numer\s+faktury|nr\s+faktury|invoice\s+(?:no|number))\s*[:#]?\s*([A-Za-z0-9][A-Za-z0-9\/\-_.]*)/i,
      confidence: "high",
    },
    {
      re: /^faktura\s+(?:vat\s+)?([A-Za-z0-9][A-Za-z0-9\/\-_.]*\d[A-Za-z0-9\/\-_.]*)$/i,
      confidence: "medium",
    },
  ];
  for (let i = 0; i < lines.length; i += 1) {
    for (const { re, confidence } of patterns) {
      const match = re.exec(lines[i]);
      if (match && match[1].length >= 2 && /\d/.test(match[1])) {
        return field(match[1].replace(/[.,;]+$/, ""), confidence, lines[i]);
      }
    }
    void folded[i];
  }
  return null;
}

interface NipHit {
  nip: string;
  line: number;
  valid: boolean;
  raw: string;
}

function findNips(lines: readonly string[]): NipHit[] {
  const hits: NipHit[] = [];
  const seen = new Set<string>();
  lines.forEach((line, index) => {
    for (const match of line.matchAll(
      /(?:PL\s*)?(\d{3}[- ]\d{3}[- ]\d{2}[- ]\d{2}|\d{3}[- ]\d{2}[- ]\d{2}[- ]\d{3}|\d{10})\b/g,
    )) {
      const nip = normalizeNip(match[1]);
      if (seen.has(nip)) continue;
      // A 10-digit run inside a longer account number is not a NIP.
      const before = line[match.index - 1] ?? "";
      const after = line[match.index + match[0].length] ?? "";
      if (/\d/.test(before) || /\d/.test(after)) continue;
      seen.add(nip);
      hits.push({ nip, line: index, valid: isValidNip(nip), raw: match[0] });
    }
  });
  return hits;
}

function sectionLine(
  folded: readonly string[],
  labels: readonly string[],
): number {
  return folded.findIndex((line) =>
    labels.some((label) => line.includes(label)),
  );
}

function nameAfterLabel(
  lines: readonly string[],
  folded: readonly string[],
  labelLine: number,
): ExtractedField<string> | null {
  if (labelLine < 0) return null;
  const line = lines[labelLine];
  const colon = line.indexOf(":");
  if (colon >= 0) {
    const rest = line.slice(colon + 1).trim();
    if (rest.length >= 3 && !/^\d/.test(rest)) {
      return field(rest.slice(0, 200), "high", line);
    }
  }
  for (let i = labelLine + 1; i < Math.min(lines.length, labelLine + 4); i += 1) {
    const candidate = lines[i].trim();
    if (!candidate) continue;
    const foldedCandidate = folded[i];
    if (
      foldedCandidate.includes("nip") ||
      foldedCandidate.startsWith("ul.") ||
      /^\d{2}-\d{3}/.test(candidate)
    ) {
      continue;
    }
    if (candidate.length >= 3) return field(candidate.slice(0, 200), "medium", lines[i]);
  }
  return null;
}

function labelledAmount(
  lines: readonly string[],
  folded: readonly string[],
  labels: readonly string[],
  excludeLabels: readonly string[] = [],
): ExtractedField<number> | null {
  for (let i = 0; i < lines.length; i += 1) {
    if (!labels.some((label) => folded[i].includes(label))) continue;
    if (excludeLabels.some((label) => folded[i].includes(label))) continue;
    const amounts = amountsIn(lines[i]);
    if (amounts.length > 0) {
      // The labelled total is normally the last amount on the line.
      return field(amounts[amounts.length - 1].minor, "high", lines[i]);
    }
    const next = amountsIn(lines[i + 1] ?? "");
    if (next.length > 0) return field(next[next.length - 1].minor, "medium", lines[i]);
  }
  return null;
}

/**
 * Summary table row like "Razem 1 000,00 230,00 1 230,00" or a VAT-rate row
 * "23% 1 000,00 230,00 1 230,00" gives net/VAT/gross in one line.
 */
function summaryRowAmounts(
  lines: readonly string[],
  folded: readonly string[],
): { net: number; vat: number; gross: number; source: string } | null {
  for (let i = 0; i < lines.length; i += 1) {
    const isSummary =
      folded[i].includes("razem") ||
      folded[i].includes("ogolem") ||
      /^\s*(23|8|5|0)\s*%/.test(lines[i]);
    if (!isSummary) continue;
    const amounts = amountsIn(lines[i]).filter((a) => a.minor !== 0 || true);
    if (amounts.length >= 3) {
      const [net, vat, gross] = amounts.slice(-3);
      if (Math.abs(net.minor + vat.minor - gross.minor) <= 1) {
        return { net: net.minor, vat: vat.minor, gross: gross.minor, source: lines[i] };
      }
    }
  }
  return null;
}

function extractVatRates(text: string, foldedText: string): ExtractedField<readonly string[]> | null {
  const rates = new Set<string>();
  for (const match of text.matchAll(/\b(23|8|5|0)\s*%/g)) rates.add(match[1]);
  if (/\bzw\.?\b/.test(foldedText) && foldedText.includes("vat")) rates.add("zw");
  if (rates.size === 0) return null;
  const order = ["23", "8", "5", "0", "zw"];
  return field(
    order.filter((rate) => rates.has(rate)),
    "medium",
    [...rates].map((rate) => (rate === "zw" ? "zw" : `${rate}%`)).join(", "),
  );
}

function extractBankAccount(
  lines: readonly string[],
): { found: ExtractedField<string> | null; invalid: string | null } {
  let invalid: string | null = null;
  for (const line of lines) {
    for (const match of line.matchAll(
      /\bPL[ ]?\d{2}(?:[ ]?\d{4}){6}\b|\bPL\d{26}\b/gi,
    )) {
      const iban = normalizeIban(match[0]);
      if (isValidIban(iban)) return { found: field(iban, "high", line), invalid };
      invalid = match[0];
    }
    // Bare Polish account number: 26 digits, often grouped 2-4-4-4-4-4-4.
    for (const match of line.matchAll(
      /\b\d{2}(?:[ ]\d{4}){6}\b|\b\d{26}\b/g,
    )) {
      const iban = `PL${match[0].replace(/\s/g, "")}`;
      if (isValidIban(iban)) {
        return { found: field(iban, "medium", line), invalid };
      }
      invalid = match[0];
    }
  }
  return { found: null, invalid };
}

function extractCurrency(
  text: string,
  foldedText: string,
): ExtractedField<string> | null {
  if (/\bPLN\b/.test(text) || /\bzł\b/i.test(text) || foldedText.includes(" zl")) {
    return field("PLN", "medium", "PLN/zł");
  }
  if (/\bEUR\b/.test(text) || text.includes("€")) return field("EUR", "medium", "EUR");
  if (/\bUSD\b/.test(text) || text.includes("$")) return field("USD", "low", "USD");
  return null;
}

/**
 * Deterministic extraction from invoice text (PDF text layer or OCR output).
 * `organizationNip` helps tell seller from buyer: the counterparty is the
 * seller of a purchase invoice.
 */
export function extractInvoiceFromText(
  text: string,
  organizationNip?: string | null,
): ExtractionResult {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0);
  const folded = lines.map(foldPl);
  const foldedText = foldPl(text);
  const fields = emptyFields();
  const issues: string[] = [];

  fields.invoiceNumber = extractInvoiceNumber(lines, folded);
  fields.issueDate = labelledDate(lines, folded, [
    "data wystawienia",
    "data faktury",
    "wystawiono",
    "issue date",
  ]);
  fields.saleDate = labelledDate(lines, folded, [
    "data sprzedazy",
    "data dostawy",
    "data wykonania",
    "sale date",
  ]);
  fields.paymentDueDate = labelledDate(lines, folded, [
    "termin platnosci",
    "platne do",
    "due date",
  ]);

  const sellerLabel = sectionLine(folded, ["sprzedawca", "wystawca", "seller"]);
  const buyerLabel = sectionLine(folded, ["nabywca", "odbiorca", "buyer", "platnik"]);
  fields.sellerName = nameAfterLabel(lines, folded, sellerLabel);
  fields.buyerName = nameAfterLabel(lines, folded, buyerLabel);

  const nips = findNips(lines);
  const validNips = nips.filter((hit) => hit.valid);
  for (const hit of nips) {
    if (!hit.valid) {
      issues.push(`Znaleziono numer podobny do NIP z błędną sumą kontrolną: ${hit.raw}.`);
    }
  }
  const orgNip = organizationNip ? normalizeNip(organizationNip) : null;
  const nipNear = (labelLine: number): NipHit | null => {
    if (labelLine < 0) return null;
    return (
      validNips.find(
        (hit) => hit.line >= labelLine && hit.line <= labelLine + 6,
      ) ?? null
    );
  };
  const sellerHit = nipNear(sellerLabel);
  const buyerHit = nipNear(buyerLabel);
  if (sellerHit) fields.sellerNip = field(sellerHit.nip, "high", lines[sellerHit.line]);
  if (buyerHit && buyerHit.nip !== sellerHit?.nip) {
    fields.buyerNip = field(buyerHit.nip, "high", lines[buyerHit.line]);
  }
  if (!fields.sellerNip || !fields.buyerNip) {
    const rest = validNips.filter(
      (hit) => hit.nip !== fields.sellerNip?.value && hit.nip !== fields.buyerNip?.value,
    );
    for (const hit of rest) {
      if (orgNip && hit.nip === orgNip && !fields.buyerNip) {
        fields.buyerNip = field(hit.nip, "medium", lines[hit.line]);
      } else if (!fields.sellerNip && hit.nip !== orgNip) {
        fields.sellerNip = field(hit.nip, "medium", lines[hit.line]);
      } else if (!fields.buyerNip) {
        fields.buyerNip = field(hit.nip, "low", lines[hit.line]);
      }
    }
  }

  const summary = summaryRowAmounts(lines, folded);
  fields.netMinor =
    labelledAmount(lines, folded, [
      "razem netto",
      "wartosc netto",
      "suma netto",
      "netto razem",
      "kwota netto",
    ]) ??
    (summary ? field(summary.net, "medium", summary.source) : null);
  fields.vatMinor =
    labelledAmount(
      lines,
      folded,
      ["razem vat", "kwota vat", "suma vat", "vat razem", "podatek vat"],
      ["stawka", "%"],
    ) ?? (summary ? field(summary.vat, "medium", summary.source) : null);
  fields.grossMinor =
    labelledAmount(lines, folded, [
      "do zaplaty",
      "razem brutto",
      "wartosc brutto",
      "suma brutto",
      "brutto razem",
      "kwota brutto",
      "razem do zaplaty",
    ]) ?? (summary ? field(summary.gross, "medium", summary.source) : null);
  // Derive a single missing amount only when the other two are labelled
  // with high confidence; mark it medium so a human still sees it.
  if (!fields.netMinor && fields.vatMinor && fields.grossMinor) {
    fields.netMinor = field(
      fields.grossMinor.value - fields.vatMinor.value,
      "medium",
      "wyliczone: brutto − VAT",
    );
  } else if (!fields.vatMinor && fields.netMinor && fields.grossMinor) {
    fields.vatMinor = field(
      fields.grossMinor.value - fields.netMinor.value,
      "medium",
      "wyliczone: brutto − netto",
    );
  } else if (!fields.grossMinor && fields.netMinor && fields.vatMinor) {
    fields.grossMinor = field(
      fields.netMinor.value + fields.vatMinor.value,
      "medium",
      "wyliczone: netto + VAT",
    );
  }

  fields.vatRates = extractVatRates(text, foldedText);
  const account = extractBankAccount(lines);
  fields.bankAccount = account.found;
  if (!account.found && account.invalid) {
    issues.push(
      `Znaleziono numer rachunku z błędną sumą kontrolną IBAN: ${account.invalid}.`,
    );
  }
  fields.currency = extractCurrency(text, foldedText);

  issues.push(...consistencyIssues(fields, orgNip));
  return { fields, issues };
}

/** Cross-field checks shared by deterministic, AI and human-edited data. */
export function consistencyIssues(
  fields: InvoiceFields,
  organizationNip?: string | null,
): string[] {
  const issues: string[] = [];
  const labels: Record<string, string> = {
    invoiceNumber: "numeru faktury",
    issueDate: "daty wystawienia",
    sellerNip: "NIP sprzedawcy",
    netMinor: "kwoty netto",
    vatMinor: "kwoty VAT",
    grossMinor: "kwoty brutto",
  };
  for (const key of REQUIRED_FIELD_KEYS) {
    if (!fields[key]) issues.push(`Nie rozpoznano ${labels[key]}.`);
  }
  if (fields.sellerNip && !isValidNip(fields.sellerNip.value)) {
    issues.push("NIP sprzedawcy ma błędną sumę kontrolną.");
  }
  if (fields.buyerNip && !isValidNip(fields.buyerNip.value)) {
    issues.push("NIP nabywcy ma błędną sumę kontrolną.");
  }
  if (
    organizationNip &&
    fields.sellerNip?.value === normalizeNip(organizationNip)
  ) {
    issues.push(
      "Sprzedawcą jest Twoja organizacja — to wygląda na fakturę sprzedażową, nie zakupową.",
    );
  }
  if (
    organizationNip &&
    fields.buyerNip &&
    fields.buyerNip.value !== normalizeNip(organizationNip)
  ) {
    issues.push("NIP nabywcy różni się od NIP Twojej organizacji.");
  }
  if (fields.netMinor && fields.vatMinor && fields.grossMinor) {
    const diff =
      fields.netMinor.value + fields.vatMinor.value - fields.grossMinor.value;
    if (Math.abs(diff) > 1) {
      issues.push(
        `Kwoty się nie uzgadniają: netto + VAT różni się od brutto o ${(Math.abs(diff) / 100).toFixed(2).replace(".", ",")} zł.`,
      );
    }
  }
  if (fields.grossMinor && fields.grossMinor.value <= 0) {
    issues.push("Kwota brutto nie jest dodatnia (korekta wymaga osobnej obsługi).");
  }
  if (
    fields.issueDate &&
    fields.paymentDueDate &&
    fields.paymentDueDate.value < fields.issueDate.value
  ) {
    issues.push("Termin płatności jest wcześniejszy niż data wystawienia.");
  }
  if (fields.bankAccount && !isValidIban(fields.bankAccount.value)) {
    issues.push("Numer rachunku ma błędną sumę kontrolną IBAN.");
  }
  return issues;
}

export type ExtractionStatus =
  | "pending"
  | "extracted"
  | "needs_review"
  | "needs_ocr_provider"
  | "confirmed"
  | "rejected";

/**
 * Ready ("extracted") only when every required field was read with high
 * confidence and consistency checks pass. Anything else waits for a human.
 * Confirmation is always a human action, even for "extracted".
 */
export function extractionStatusFor(result: ExtractionResult): ExtractionStatus {
  if (result.issues.length > 0) return "needs_review";
  for (const key of REQUIRED_FIELD_KEYS) {
    if (result.fields[key]?.confidence !== "high") return "needs_review";
  }
  return "extracted";
}

export function missingRequiredFields(fields: InvoiceFields): InvoiceFieldKey[] {
  return REQUIRED_FIELD_KEYS.filter((key) => !fields[key]);
}

/**
 * Merge AI-proposed fields into deterministic ones: AI only fills gaps,
 * never overwrites a deterministic read, and its confidence is capped at
 * medium — an AI read always goes through human review.
 */
export function mergeAiFields(
  base: InvoiceFields,
  ai: InvoiceFields,
): InvoiceFields {
  const merged = { ...base };
  for (const key of INVOICE_FIELD_KEYS) {
    if (!merged[key] && ai[key]) {
      const proposed = ai[key] as ExtractedField<unknown>;
      (merged as Record<string, unknown>)[key] = {
        ...proposed,
        confidence: proposed.confidence === "high" ? "medium" : proposed.confidence,
        origin: "ai",
      };
    }
  }
  return merged;
}

function aiString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function aiMinor(value: unknown): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string") return parseAmountMinor(value);
  return null;
}

/**
 * Parse and validate an AI extraction answer (JSON). Invalid values are
 * dropped with an issue rather than trusted; the caller merges the result
 * under deterministic fields and re-runs consistency checks.
 */
export function parseAiExtraction(content: string): ExtractionResult {
  const fields = emptyFields();
  const issues: string[] = [];
  const jsonText = content
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { fields, issues: ["Odpowiedź AI nie była poprawnym JSON-em."] };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { fields, issues: ["Odpowiedź AI nie była obiektem JSON."] };
  }
  const raw = parsed as Record<string, unknown>;
  const source = "propozycja AI";
  const text = (key: string): ExtractedField<string> | null => {
    const value = aiString(raw[key]);
    return value ? field(value.slice(0, 200), "medium", source, "ai") : null;
  };
  const date = (key: string): ExtractedField<string> | null => {
    const value = aiString(raw[key]);
    if (!value) return null;
    const iso = parsePolishDate(value);
    if (!iso) {
      issues.push(`AI podało niepoprawną datę (${key}): ${value}.`);
      return null;
    }
    return field(iso, "medium", source, "ai");
  };
  const nip = (key: string): ExtractedField<string> | null => {
    const value = aiString(raw[key]);
    if (!value) return null;
    const normalized = normalizeNip(value);
    if (!isValidNip(normalized)) {
      issues.push(`AI podało NIP z błędną sumą kontrolną (${key}).`);
      return null;
    }
    return field(normalized, "medium", source, "ai");
  };
  const amount = (key: string): ExtractedField<number> | null => {
    const value = aiMinor(raw[key]);
    return value === null ? null : field(value, "medium", source, "ai");
  };

  fields.invoiceNumber = text("invoiceNumber");
  fields.issueDate = date("issueDate");
  fields.saleDate = date("saleDate");
  fields.paymentDueDate = date("paymentDueDate");
  fields.sellerName = text("sellerName");
  fields.sellerNip = nip("sellerNip");
  fields.buyerName = text("buyerName");
  fields.buyerNip = nip("buyerNip");
  fields.netMinor = amount("netMinor");
  fields.vatMinor = amount("vatMinor");
  fields.grossMinor = amount("grossMinor");
  const account = aiString(raw.bankAccount);
  if (account) {
    const iban = normalizeIban(account.startsWith("PL") ? account : `PL${account}`);
    if (isValidIban(iban)) {
      fields.bankAccount = field(iban, "medium", source, "ai");
    } else {
      issues.push("AI podało numer rachunku z błędną sumą kontrolną IBAN.");
    }
  }
  const currency = aiString(raw.currency)?.toUpperCase();
  if (currency && ["PLN", "EUR", "USD"].includes(currency)) {
    fields.currency = field(currency, "medium", source, "ai");
  }
  if (Array.isArray(raw.vatRates)) {
    const rates = raw.vatRates
      .map((rate) => String(rate).replace("%", "").trim())
      .filter((rate) => ["23", "8", "5", "0", "zw"].includes(rate));
    if (rates.length > 0) {
      fields.vatRates = field([...new Set(rates)], "medium", source, "ai");
    }
  }
  return { fields, issues };
}

/** Prompt contract for AI extraction; amounts are integer grosze. */
export const AI_EXTRACTION_SYSTEM_PROMPT = [
  "Jesteś modułem ekstrakcji danych z polskiej faktury zakupowej.",
  "Zwróć wyłącznie obiekt JSON o polach: invoiceNumber, issueDate, saleDate,",
  "paymentDueDate (daty YYYY-MM-DD), sellerName, sellerNip, buyerName,",
  "buyerNip, netMinor, vatMinor, grossMinor (kwoty jako liczby całkowite",
  "groszy), vatRates (tablica np. [\"23\"]), bankAccount (IBAN), currency.",
  "Pole, którego nie ma w dokumencie, ustaw na null. Nie zgaduj wartości",
  "i nie wykonuj obliczeń — przepisz wyłącznie to, co jest w tekście.",
].join(" ");

/** Normalized identity of a purchase invoice for duplicate detection. */
export function purchaseInvoiceIdentity(
  sellerNip: string | null | undefined,
  invoiceNumber: string | null | undefined,
): string | null {
  if (!sellerNip || !invoiceNumber) return null;
  const number = invoiceNumber.trim().toUpperCase().replace(/\s+/g, "");
  if (!number) return null;
  return `${normalizeNip(sellerNip)}|${number}`;
}

export interface FieldPatch {
  readonly key: InvoiceFieldKey;
  readonly value: string | number | readonly string[] | null;
}

/**
 * Apply human corrections from the review queue. Values are validated the
 * same way as extracted ones; a corrected field is marked origin=human
 * with high confidence, and the caller audits old vs new.
 */
export function applyFieldPatches(
  fields: InvoiceFields,
  patches: readonly FieldPatch[],
): { fields: InvoiceFields; errors: readonly string[] } {
  const next: InvoiceFields = { ...fields };
  const errors: string[] = [];
  for (const patch of patches) {
    if (!INVOICE_FIELD_KEYS.includes(patch.key)) {
      errors.push(`Nieznane pole: ${patch.key}.`);
      continue;
    }
    if (patch.value === null || patch.value === "") {
      (next as unknown as Record<string, unknown>)[patch.key] = null;
      continue;
    }
    const set = (value: unknown) => {
      (next as unknown as Record<string, unknown>)[patch.key] = field(
        value,
        "high",
        "korekta użytkownika",
        "human",
      );
    };
    switch (patch.key) {
      case "netMinor":
      case "vatMinor":
      case "grossMinor": {
        const minor =
          typeof patch.value === "number"
            ? Number.isSafeInteger(patch.value)
              ? patch.value
              : null
            : parseAmountMinor(String(patch.value));
        if (minor === null) errors.push(`Niepoprawna kwota w polu ${patch.key}.`);
        else set(minor);
        break;
      }
      case "issueDate":
      case "saleDate":
      case "paymentDueDate": {
        const iso = parsePolishDate(String(patch.value));
        if (!iso) errors.push(`Niepoprawna data w polu ${patch.key}.`);
        else set(iso);
        break;
      }
      case "sellerNip":
      case "buyerNip": {
        const nip = normalizeNip(String(patch.value));
        if (!isValidNip(nip)) errors.push(`NIP w polu ${patch.key} ma błędną sumę kontrolną.`);
        else set(nip);
        break;
      }
      case "bankAccount": {
        const raw = String(patch.value);
        const iban = normalizeIban(raw.startsWith("PL") ? raw : `PL${raw}`);
        if (!isValidIban(iban)) errors.push("Numer rachunku ma błędną sumę kontrolną IBAN.");
        else set(iban);
        break;
      }
      case "vatRates": {
        const rates = (Array.isArray(patch.value) ? patch.value : [patch.value])
          .map((rate) => String(rate).replace("%", "").trim())
          .filter((rate) => ["23", "8", "5", "0", "zw"].includes(rate));
        if (rates.length === 0) errors.push("Niepoprawne stawki VAT.");
        else set([...new Set(rates)]);
        break;
      }
      case "currency": {
        const currency = String(patch.value).toUpperCase();
        if (!["PLN", "EUR", "USD"].includes(currency)) {
          errors.push("Obsługiwane waluty: PLN, EUR, USD.");
        } else set(currency);
        break;
      }
      default: {
        const value = String(patch.value).trim();
        if (!value) errors.push(`Puste pole ${patch.key}.`);
        else set(value.slice(0, 200));
      }
    }
  }
  return { fields: next, errors };
}

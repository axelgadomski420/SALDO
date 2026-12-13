/**
 * SALDO onboarding (P0-13) — pure domain logic.
 *
 * Two different things live here and must not be confused:
 *  1. The wizard progress (which screen the user is on, what they
 *     explicitly skipped) — that is user navigation state.
 *  2. The activation checklist — derived ONLY from real system state
 *     (a document exists, KSeF is connected, a posting was approved…).
 *     Nobody can tick a checklist item by hand; skipping a wizard step
 *     never fakes a completed checklist item.
 *
 * Historical invoice CSV import parsing/validation is also pure here so
 * the preview endpoint and the import endpoint share one rule set.
 * Amounts are integer grosze; no float ever touches money.
 */
import { isValidNip, normalizeNip } from "./organizations.ts";

/* ------------------------------ wizard steps ----------------------------- */

export const WIZARD_STEPS = [
  "profile",
  "security",
  "integrations",
  "data",
  "activation",
] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];

export interface WizardStepInfo {
  readonly id: WizardStep;
  readonly title: string;
  readonly description: string;
  /** What the user loses by skipping — stated honestly in the UI. */
  readonly skipConsequence: string;
  readonly skippable: boolean;
}

export const WIZARD_STEP_INFO: readonly WizardStepInfo[] = [
  {
    id: "profile",
    title: "Profil firmy",
    description:
      "Nazwa, NIP, forma prawna, reżim podatkowy, VAT i rok obrotowy. Od tych danych zależy silnik księgowy, kalendarz obowiązków i obliczenia podatkowe.",
    skipConsequence:
      "Bez profilu SALDO nie policzy podatków ani terminów poprawnie dla Twojej formy działalności.",
    skippable: false,
  },
  {
    id: "security",
    title: "Bezpieczeństwo",
    description:
      "Weryfikacja adresu e-mail i uwierzytelnianie dwuskładnikowe (MFA) dla konta właściciela.",
    skipConsequence:
      "Konto pozostanie zabezpieczone samym hasłem, a reset hasła i zaproszenia wymagają zweryfikowanego e-maila.",
    skippable: true,
  },
  {
    id: "integrations",
    title: "Integracje",
    description:
      "KSeF (token z instrukcją uzyskania), bank przez Salt Edge albo import wyciągu CSV/MT940 oraz status poczty SMTP.",
    skipConsequence:
      "Bez KSeF faktury zakupowe trzeba dodawać ręcznie, a bez banku lub wyciągu SALDO nie zobaczy przepływów ani salda.",
    skippable: true,
  },
  {
    id: "data",
    title: "Dane startowe",
    description:
      "Import wyciągu, pierwszy dokument, import historycznych faktur CSV, pierwsza faktura i jawnie deklarowane saldo początkowe.",
    skipConsequence:
      "Digital Twin, prognoza i agenci będą pracować na pustych danych i pokażą braki zamiast wniosków.",
    skippable: true,
  },
  {
    id: "activation",
    title: "Aktywacja",
    description:
      "Plan kont, pierwszy przebieg agentów, ustawienia briefingu oraz status okresu próbnego i rozliczeń.",
    skipConsequence:
      "Agenci i briefing nie zaczną pilnować firmy, a dekretacja nie będzie miała planu kont.",
    skippable: true,
  },
];

export function isWizardStep(value: unknown): value is WizardStep {
  return typeof value === "string" && (WIZARD_STEPS as readonly string[]).includes(value);
}

export function nextWizardStep(step: WizardStep): WizardStep | null {
  const index = WIZARD_STEPS.indexOf(step);
  return index >= 0 && index < WIZARD_STEPS.length - 1
    ? WIZARD_STEPS[index + 1]
    : null;
}

/* --------------------------- activation checklist ------------------------ */

export const CHECKLIST_ITEMS = [
  "profile",
  "email-verified",
  "mfa",
  "tax-settings",
  "ksef",
  "bank",
  "first-document",
  "first-invoice",
  "transactions",
  "posting-approved",
  "agents-run",
  "briefing",
  "member-invited",
  "billing",
] as const;
export type ChecklistItemId = (typeof CHECKLIST_ITEMS)[number];

/** Facts read from real tables — never from user declarations. */
export interface OnboardingFacts {
  readonly profileComplete: boolean;
  readonly emailVerified: boolean;
  readonly mfaEnabled: boolean;
  readonly taxSettingsConfigured: boolean;
  readonly ksefConnected: boolean;
  readonly bankConnectedOrStatementImported: boolean;
  readonly documentsCount: number;
  readonly salesInvoicesCount: number;
  readonly purchaseInvoicesCount: number;
  readonly transactionsCount: number;
  readonly approvedPostingsCount: number;
  readonly agentRunsCount: number;
  readonly briefingsCount: number;
  readonly membersCount: number;
  readonly pendingInvitationsCount: number;
  /** Trial running or subscription active/grace — writable access. */
  readonly billingWritable: boolean;
}

export interface ChecklistItem {
  readonly id: ChecklistItemId;
  readonly title: string;
  readonly description: string;
  readonly href: string;
  readonly status: "done" | "skipped" | "todo";
}

const CHECKLIST_META: Record<
  ChecklistItemId,
  { title: string; description: string; href: string; done: (f: OnboardingFacts) => boolean }
> = {
  profile: {
    title: "Profil firmy uzupełniony",
    description: "Nazwa, NIP i reżim podatkowy organizacji.",
    href: "/onboarding?step=profile",
    done: (f) => f.profileComplete,
  },
  "email-verified": {
    title: "E-mail zweryfikowany",
    description: "Potwierdzony adres właściciela konta.",
    href: "/settings/security",
    done: (f) => f.emailVerified,
  },
  mfa: {
    title: "MFA aktywne",
    description: "Uwierzytelnianie dwuskładnikowe właściciela.",
    href: "/settings/security",
    done: (f) => f.mfaEnabled,
  },
  "tax-settings": {
    title: "Ustawienia podatkowe zapisane",
    description: "Forma opodatkowania, VAT i ZUS potwierdzone przez Ciebie.",
    href: "/taxes",
    done: (f) => f.taxSettingsConfigured,
  },
  ksef: {
    title: "KSeF połączony",
    description: "Token KSeF zweryfikowany prawdziwym uwierzytelnieniem.",
    href: "/integrations/ksef",
    done: (f) => f.ksefConnected,
  },
  bank: {
    title: "Bank lub wyciąg podłączony",
    description: "Aktywna zgoda bankowa albo zaimportowany wyciąg.",
    href: "/banking",
    done: (f) => f.bankConnectedOrStatementImported,
  },
  "first-document": {
    title: "Pierwszy dokument przyjęty",
    description: "Dokument z Evidence ID w systemie.",
    href: "/documents",
    done: (f) => f.documentsCount > 0,
  },
  "first-invoice": {
    title: "Pierwsza faktura w systemie",
    description: "Faktura sprzedażowa albo zakupowa (także z importu historycznego).",
    href: "/invoices",
    done: (f) => f.salesInvoicesCount + f.purchaseInvoicesCount > 0,
  },
  transactions: {
    title: "Transakcje bankowe zaimportowane",
    description: "Przepływy widoczne dla twina i prognozy.",
    href: "/banking",
    done: (f) => f.transactionsCount > 0,
  },
  "posting-approved": {
    title: "Pierwsza dekretacja zatwierdzona",
    description: "Propozycja księgowania zatwierdzona przez człowieka.",
    href: "/accounting",
    done: (f) => f.approvedPostingsCount > 0,
  },
  "agents-run": {
    title: "Agenci wykonali pierwszy przebieg",
    description: "Kolektyw przeanalizował Digital Twin.",
    href: "/agents",
    done: (f) => f.agentRunsCount > 0,
  },
  briefing: {
    title: "Pierwszy briefing wygenerowany",
    description: "Autonomiczny raport dzienny istnieje.",
    href: "/briefing",
    done: (f) => f.briefingsCount > 0,
  },
  "member-invited": {
    title: "Współpracownik zaproszony",
    description: "Drugi członek organizacji albo oczekujące zaproszenie (np. księgowa).",
    href: "/settings/members",
    done: (f) => f.membersCount > 1 || f.pendingInvitationsCount > 0,
  },
  billing: {
    title: "Okres próbny lub subskrypcja aktywna",
    description: "Dostęp zapisywalny: trial albo opłacony plan PRO.",
    href: "/billing",
    done: (f) => f.billingWritable,
  },
};

export interface ChecklistResult {
  readonly items: readonly ChecklistItem[];
  readonly doneCount: number;
  readonly totalCount: number;
  /** done / total — skipped items do NOT inflate completion. */
  readonly percentComplete: number;
  readonly nextRecommended: ChecklistItem | null;
  readonly complete: boolean;
}

export function evaluateChecklist(
  facts: OnboardingFacts,
  skipped: ReadonlySet<string> = new Set(),
): ChecklistResult {
  const items: ChecklistItem[] = CHECKLIST_ITEMS.map((id) => {
    const meta = CHECKLIST_META[id];
    const done = meta.done(facts);
    return {
      id,
      title: meta.title,
      description: meta.description,
      href: meta.href,
      status: done ? "done" : skipped.has(id) ? "skipped" : "todo",
    } satisfies ChecklistItem;
  });
  const doneCount = items.filter((i) => i.status === "done").length;
  return {
    items,
    doneCount,
    totalCount: items.length,
    percentComplete: Math.round((doneCount / items.length) * 100),
    nextRecommended: items.find((i) => i.status === "todo") ?? null,
    complete: doneCount === items.length,
  };
}

/* ------------------------------ CSV parsing ------------------------------ */

export interface CsvTable {
  readonly headers: readonly string[];
  readonly rows: readonly { line: number; cells: readonly string[] }[];
  readonly delimiter: string;
}

function detectDelimiter(firstLine: string): string {
  const candidates = [";", ",", "\t"];
  let best = ";";
  let bestCount = -1;
  for (const candidate of candidates) {
    // Count outside quotes only.
    let count = 0;
    let inQuotes = false;
    for (const ch of firstLine) {
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === candidate && !inQuotes) count += 1;
    }
    if (count > bestCount) {
      bestCount = count;
      best = candidate;
    }
  }
  return best;
}

/**
 * Minimal RFC-4180-style CSV reader: quoted cells, escaped quotes,
 * CRLF/LF, BOM, delimiter auto-detection (; , tab). Line numbers are
 * 1-based physical lines of the row start, for per-row error reports.
 */
export function parseCsv(text: string): CsvTable {
  const source = text.replace(/^\uFEFF/, "");
  const firstBreak = source.search(/\r?\n/);
  const firstLine = firstBreak === -1 ? source : source.slice(0, firstBreak);
  const delimiter = detectDelimiter(firstLine);

  const records: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = "";
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  let recordStarted = false;

  const endCell = () => {
    cells.push(cell);
    cell = "";
  };
  const endRecord = () => {
    endCell();
    if (cells.some((c) => c.trim() !== "")) {
      records.push({ line: recordLine, cells });
    }
    cells = [];
    recordStarted = false;
  };

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === "\n") line += 1;
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell === "") {
      inQuotes = true;
      recordStarted = true;
    } else if (ch === delimiter) {
      endCell();
      recordStarted = true;
    } else if (ch === "\r") {
      // handled by the following \n (or alone)
      if (source[i + 1] !== "\n") {
        endRecord();
        line += 1;
        recordLine = line;
      }
    } else if (ch === "\n") {
      endRecord();
      line += 1;
      recordLine = line;
    } else {
      cell += ch;
      recordStarted = true;
    }
  }
  if (recordStarted || cell !== "" || cells.length > 0) endRecord();

  const [header, ...rows] = records;
  return {
    headers: (header?.cells ?? []).map((h) => h.trim()),
    rows,
    delimiter,
  };
}

/** Lowercase, strip Polish diacritics and non-alphanumerics for matching. */
export function foldHeader(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ł/g, "l")
    .replace(/[^a-z0-9]/g, "");
}

export const IMPORT_FIELDS = [
  "number",
  "issueDate",
  "saleDate",
  "dueDate",
  "counterpartyName",
  "counterpartyNip",
  "net",
  "vat",
  "gross",
  "vatRate",
  "currency",
  "description",
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

export const IMPORT_FIELD_LABELS: Record<ImportField, string> = {
  number: "Numer faktury",
  issueDate: "Data wystawienia",
  saleDate: "Data sprzedaży",
  dueDate: "Termin płatności",
  counterpartyName: "Kontrahent (nazwa)",
  counterpartyNip: "Kontrahent (NIP)",
  net: "Kwota netto",
  vat: "Kwota VAT",
  gross: "Kwota brutto",
  vatRate: "Stawka VAT",
  currency: "Waluta",
  description: "Opis / pozycja",
};

const HEADER_ALIASES: Record<ImportField, readonly string[]> = {
  number: ["numer", "numerfaktury", "nrfaktury", "faktura", "number", "invoicenumber", "dokument", "nrdokumentu"],
  issueDate: ["datawystawienia", "data", "issuedate", "datafaktury", "datawyst"],
  saleDate: ["datasprzedazy", "datawykonania", "saledate", "datauslugi"],
  dueDate: ["terminplatnosci", "termin", "duedate", "datazaplaty", "platnoscdo"],
  counterpartyName: [
    "kontrahent", "nazwakontrahenta", "nabywca", "odbiorca", "sprzedawca",
    "dostawca", "klient", "counterparty", "buyer", "seller", "nazwa",
  ],
  counterpartyNip: ["nip", "nipkontrahenta", "nipnabywcy", "nipsprzedawcy", "taxid", "vatid"],
  net: ["netto", "kwotanetto", "wartoscnetto", "net", "netamount", "sumanetto"],
  vat: ["vat", "kwotavat", "podatekvat", "vatamount", "sumavat"],
  gross: ["brutto", "kwotabrutto", "wartoscbrutto", "gross", "grossamount", "razem", "dop zaplaty".replace(" ", ""), "sumabrutto", "kwota"],
  vatRate: ["stawkavat", "stawka", "vatrate", "procentvat"],
  currency: ["waluta", "currency", "wal"],
  description: ["opis", "pozycja", "usluga", "towar", "description", "nazwatowaru", "przedmiot"],
};

/**
 * Resolve column mapping: explicit user mapping (field -> header name)
 * wins; otherwise alias auto-detection on folded headers. Returns
 * field -> column index.
 */
export function resolveImportMapping(
  headers: readonly string[],
  explicit: Partial<Record<ImportField, string>> = {},
): Partial<Record<ImportField, number>> {
  const folded = headers.map(foldHeader);
  const mapping: Partial<Record<ImportField, number>> = {};
  for (const field of IMPORT_FIELDS) {
    const chosen = explicit[field];
    if (chosen) {
      const index = headers.findIndex(
        (h) => h === chosen || foldHeader(h) === foldHeader(chosen),
      );
      if (index >= 0) {
        mapping[field] = index;
        continue;
      }
    }
    const aliases = HEADER_ALIASES[field];
    const index = folded.findIndex((h) => aliases.includes(h));
    if (index >= 0) mapping[field] = index;
  }
  return mapping;
}

/**
 * Parse a Polish-formatted amount into grosze without floats:
 * "1 234,56", "1.234,56", "1234.56", "1234", "-50,00", "1 234,56 zł".
 */
export function parseAmountMinor(raw: string): number | null {
  let text = raw.trim().replace(/zł|pln/gi, "").replace(/[\s\u00a0]/g, "");
  if (!text) return null;
  let sign = 1;
  if (text.startsWith("-")) {
    sign = -1;
    text = text.slice(1);
  } else if (text.startsWith("+")) {
    text = text.slice(1);
  }
  if (!/^[\d.,]+$/.test(text)) return null;
  const lastComma = text.lastIndexOf(",");
  const lastDot = text.lastIndexOf(".");
  let intPart: string;
  let fracPart = "";
  if (lastComma > lastDot) {
    // Comma is the decimal separator; dots are thousand separators.
    intPart = text.slice(0, lastComma).replace(/\./g, "");
    fracPart = text.slice(lastComma + 1);
  } else if (lastDot > lastComma) {
    const afterDot = text.slice(lastDot + 1);
    if (afterDot.length === 3 && lastComma === -1 && text.indexOf(".") === lastDot) {
      // "1.234" — Polish thousand separator, no grosze.
      intPart = text.replace(/\./g, "");
    } else {
      intPart = text.slice(0, lastDot).replace(/,/g, "");
      fracPart = afterDot;
    }
  } else {
    intPart = text;
  }
  if (!/^\d+$/.test(intPart)) return null;
  if (fracPart && !/^\d{1,2}$/.test(fracPart)) return null;
  const minor =
    Number(intPart) * 100 + Number((fracPart + "00").slice(0, 2) || "0");
  if (!Number.isSafeInteger(minor)) return null;
  return sign * minor;
}

/** Accept YYYY-MM-DD, DD.MM.YYYY, DD/MM/YYYY; validate a real date. */
export function parseImportDate(raw: string): string | null {
  const text = raw.trim();
  let year: number, month: number, day: number;
  let match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (match) {
    [, year, month, day] = match.map(Number) as unknown as [string, number, number, number];
  } else {
    match = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(text);
    if (!match) return null;
    day = Number(match[1]);
    month = Number(match[2]);
    year = Number(match[3]);
  }
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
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
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export type ImportKind = "sales" | "purchase";

export interface ImportedInvoiceRow {
  readonly line: number;
  readonly number: string;
  readonly issueDate: string;
  readonly saleDate: string | null;
  readonly dueDate: string | null;
  readonly counterpartyName: string;
  readonly counterpartyNip: string | null;
  readonly netMinor: number;
  readonly vatMinor: number;
  readonly grossMinor: number;
  readonly vatRate: string;
  readonly currency: "PLN" | "EUR" | "USD";
  readonly description: string | null;
  readonly dedupeKey: string;
}

export interface ImportRowError {
  readonly line: number;
  readonly errors: readonly string[];
}

export interface ImportValidation {
  readonly valid: readonly ImportedInvoiceRow[];
  readonly errors: readonly ImportRowError[];
  /** Lines that duplicate another row in the same file. */
  readonly duplicatesInFile: readonly { line: number; number: string }[];
  readonly mapping: Partial<Record<ImportField, number>>;
  readonly missingColumns: readonly ImportField[];
}

const VAT_RATES = ["23", "8", "5", "0", "zw"] as const;

function inferVatRate(netMinor: number, vatMinor: number): string | null {
  if (vatMinor === 0) return "0";
  if (netMinor === 0) return null;
  for (const rate of [23, 8, 5]) {
    // Works for negative purchase corrections too (signs must agree).
    const expected = Math.round((netMinor * rate) / 100);
    if (Math.abs(expected - vatMinor) <= 1) return String(rate);
  }
  return null;
}

export function validateImportRows(
  table: CsvTable,
  kind: ImportKind,
  explicitMapping: Partial<Record<ImportField, string>> = {},
): ImportValidation {
  const mapping = resolveImportMapping(table.headers, explicitMapping);
  const required: ImportField[] = ["number", "issueDate", "counterpartyName"];
  const missingColumns = required.filter((f) => mapping[f] === undefined);
  if (mapping.net === undefined && mapping.gross === undefined) {
    missingColumns.push("net", "gross");
  }
  if (missingColumns.length > 0) {
    return { valid: [], errors: [], duplicatesInFile: [], mapping, missingColumns };
  }

  const cell = (cells: readonly string[], field: ImportField): string => {
    const index = mapping[field];
    return index === undefined ? "" : (cells[index] ?? "").trim();
  };

  const valid: ImportedInvoiceRow[] = [];
  const errors: ImportRowError[] = [];
  const duplicatesInFile: { line: number; number: string }[] = [];
  const seen = new Set<string>();

  for (const row of table.rows) {
    const rowErrors: string[] = [];
    const number = cell(row.cells, "number");
    if (!number) rowErrors.push("Brak numeru faktury.");
    if (number.length > 100) rowErrors.push("Numer faktury jest za długi (maks. 100 znaków).");

    const issueDateRaw = cell(row.cells, "issueDate");
    const issueDate = issueDateRaw ? parseImportDate(issueDateRaw) : null;
    if (!issueDate) rowErrors.push(`Nieprawidłowa data wystawienia: „${issueDateRaw}”.`);

    const saleDateRaw = cell(row.cells, "saleDate");
    const saleDate = saleDateRaw ? parseImportDate(saleDateRaw) : null;
    if (saleDateRaw && !saleDate) rowErrors.push(`Nieprawidłowa data sprzedaży: „${saleDateRaw}”.`);

    const dueDateRaw = cell(row.cells, "dueDate");
    const dueDate = dueDateRaw ? parseImportDate(dueDateRaw) : null;
    if (dueDateRaw && !dueDate) rowErrors.push(`Nieprawidłowy termin płatności: „${dueDateRaw}”.`);

    const counterpartyName = cell(row.cells, "counterpartyName");
    if (counterpartyName.length < 2) rowErrors.push("Brak nazwy kontrahenta.");

    const nipRaw = cell(row.cells, "counterpartyNip");
    let counterpartyNip: string | null = null;
    if (nipRaw) {
      const normalized = normalizeNip(nipRaw).replace(/^PL/i, "");
      if (isValidNip(normalized)) counterpartyNip = normalized;
      else rowErrors.push(`NIP kontrahenta jest nieprawidłowy: „${nipRaw}”.`);
    }

    const currencyRaw = cell(row.cells, "currency").toUpperCase();
    const currency = currencyRaw || "PLN";
    if (currency !== "PLN" && currency !== "EUR" && currency !== "USD") {
      rowErrors.push(
        `Waluta ${currency} nie jest obsługiwana w imporcie historycznym (PLN, EUR, USD).`,
      );
    }

    const netRaw = cell(row.cells, "net");
    const vatRaw = cell(row.cells, "vat");
    const grossRaw = cell(row.cells, "gross");
    let netMinor = netRaw ? parseAmountMinor(netRaw) : null;
    let vatMinor = vatRaw ? parseAmountMinor(vatRaw) : null;
    let grossMinor = grossRaw ? parseAmountMinor(grossRaw) : null;
    if (netRaw && netMinor === null) rowErrors.push(`Nieprawidłowa kwota netto: „${netRaw}”.`);
    if (vatRaw && vatMinor === null) rowErrors.push(`Nieprawidłowa kwota VAT: „${vatRaw}”.`);
    if (grossRaw && grossMinor === null) rowErrors.push(`Nieprawidłowa kwota brutto: „${grossRaw}”.`);

    if (netMinor !== null && vatMinor !== null && grossMinor !== null) {
      if (Math.abs(netMinor + vatMinor - grossMinor) > 1) {
        rowErrors.push("Netto + VAT nie równa się brutto (dopuszczalna różnica 1 gr).");
      } else {
        grossMinor = netMinor + vatMinor;
      }
    } else if (netMinor !== null && vatMinor !== null) {
      grossMinor = netMinor + vatMinor;
    } else if (grossMinor !== null && vatMinor !== null) {
      netMinor = grossMinor - vatMinor;
    } else if (netMinor !== null && grossMinor !== null) {
      vatMinor = grossMinor - netMinor;
    } else if (netMinor !== null && vatMinor === null && grossMinor === null) {
      // Only net given: VAT unknown — never guess it.
      rowErrors.push("Podaj co najmniej dwie kwoty z: netto, VAT, brutto.");
    } else if (grossMinor !== null && netMinor === null && vatMinor === null) {
      rowErrors.push("Podaj co najmniej dwie kwoty z: netto, VAT, brutto.");
    }

    if (netMinor !== null && vatMinor !== null && grossMinor !== null) {
      if (kind === "sales" && netMinor <= 0) {
        rowErrors.push(
          "Faktura sprzedażowa musi mieć dodatnie netto; korekty historyczne dodaj jako dokument i rozlicz ręcznie.",
        );
      }
      if (kind === "purchase" && netMinor === 0) {
        rowErrors.push("Kwota netto nie może być zerowa.");
      }
      if (vatMinor < 0 && netMinor > 0) {
        rowErrors.push("VAT nie może być ujemny przy dodatnim netto.");
      }
    }

    const vatRateRaw = cell(row.cells, "vatRate").replace("%", "").trim().toLowerCase();
    let vatRate: string | null = null;
    if (vatRateRaw) {
      const normalized = vatRateRaw === "zwolniona" || vatRateRaw === "zw." ? "zw" : vatRateRaw;
      if ((VAT_RATES as readonly string[]).includes(normalized)) vatRate = normalized;
      else rowErrors.push(`Nieznana stawka VAT: „${vatRateRaw}” (dozwolone 23, 8, 5, 0, zw).`);
    } else if (netMinor !== null && vatMinor !== null) {
      vatRate = inferVatRate(netMinor, vatMinor);
      if (!vatRate) {
        rowErrors.push(
          "Nie udało się ustalić stawki VAT z kwot — dodaj kolumnę stawki VAT (23, 8, 5, 0, zw).",
        );
      }
    }

    if (rowErrors.length > 0 || !issueDate || netMinor === null || vatMinor === null || grossMinor === null || !vatRate) {
      errors.push({ line: row.line, errors: rowErrors });
      continue;
    }

    const dedupeKey =
      kind === "sales"
        ? `sales:${number.toLowerCase()}`
        : `purchase:${counterpartyNip ?? counterpartyName.toLowerCase()}:${number.toLowerCase()}`;
    if (seen.has(dedupeKey)) {
      duplicatesInFile.push({ line: row.line, number });
      continue;
    }
    seen.add(dedupeKey);

    valid.push({
      line: row.line,
      number,
      issueDate,
      saleDate,
      dueDate,
      counterpartyName,
      counterpartyNip,
      netMinor,
      vatMinor,
      grossMinor,
      vatRate,
      currency: currency as "PLN" | "EUR" | "USD",
      description: cell(row.cells, "description") || null,
      dedupeKey,
    });
  }

  return { valid, errors, duplicatesInFile, mapping, missingColumns };
}

/* ------------------------------- metrics --------------------------------- */

export interface OnboardingMilestones {
  readonly organizationCreatedAt: string;
  readonly firstDocumentAt: string | null;
  readonly firstPostingAt: string | null;
  readonly firstBriefingAt: string | null;
}

export interface OnboardingMetrics {
  /** Minutes from organization creation; null when not reached yet. */
  readonly minutesToFirstDocument: number | null;
  readonly minutesToFirstPosting: number | null;
  readonly minutesToFirstBriefing: number | null;
}

export function onboardingMetrics(m: OnboardingMilestones): OnboardingMetrics {
  const start = new Date(m.organizationCreatedAt).getTime();
  const diff = (value: string | null): number | null => {
    if (!value) return null;
    const minutes = Math.round((new Date(value).getTime() - start) / 60_000);
    return Number.isFinite(minutes) && minutes >= 0 ? minutes : null;
  };
  return {
    minutesToFirstDocument: diff(m.firstDocumentAt),
    minutesToFirstPosting: diff(m.firstPostingAt),
    minutesToFirstBriefing: diff(m.firstBriefingAt),
  };
}

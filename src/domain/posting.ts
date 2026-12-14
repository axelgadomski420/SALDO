/**
 * SALDO dekretacja — deterministic posting proposals.
 *
 * Rules propose journal lines from confirmed source events (sales and
 * purchase invoices, matched bank transactions, public-law payments,
 * bank fees). A proposal is never a booking: a human approves it, the
 * deterministic ledger validation runs, and only then a journal entry
 * exists. Autonomous posting arrives later, behind Stage IV mandates.
 *
 * Every proposal carries its rule justification and evidence references,
 * and is deduplicated by source — one source event, one active proposal.
 */
import { CORE_ACCOUNTS } from "./accounting.ts";
import type { JournalLine } from "./ledger.ts";

export type ProposalSourceType =
  | "sales-invoice"
  | "purchase-invoice"
  | "bank-match"
  | "public-law"
  | "bank-fee"
  | "fx-difference"
  | "sales-correction"
  | "purchase-correction"
  | "fixed-asset-acquisition"
  | "fixed-asset-depreciation"
  | "fixed-asset-disposal"
  | "payroll-run"
  | "sales-advance"
  | "sales-settlement"
  | "purchase-advance"
  | "purchase-settlement"
  | "stock-receipt"
  | "stock-issue"
  | "stock-adjustment"
  | "financing-cost";

export interface ProposalEvidence {
  readonly kind: "sales-invoice" | "document" | "transaction";
  readonly id: string;
  readonly label: string;
  readonly evidenceId: string | null;
}

export interface ProposalDraft {
  readonly sourceType: ProposalSourceType;
  readonly sourceId: string;
  /** Deduplication identity within the organization. */
  readonly sourceKey: string;
  readonly entryDate: string;
  readonly period: string;
  readonly description: string;
  readonly lines: readonly JournalLine[];
  readonly justification: string;
  readonly evidence: readonly ProposalEvidence[];
  /** 0..1 — rule certainty, shown to the approver, never hidden. */
  readonly confidence: number;
  readonly counterpartyKey: string | null;
  readonly counterpartyLabel: string | null;
  /** Cost account chosen for purchase proposals (editable before approval). */
  readonly costAccountCode: string | null;
}

function periodOf(date: string): string {
  return date.slice(0, 7);
}

/**
 * Build a line from a signed amount: positive goes to the given side,
 * negative (corrections) flips sides so lines stay positive, zero is
 * skipped. Returns null for zero.
 */
function signedLine(
  accountCode: string,
  side: "debit" | "credit",
  amountMinor: number,
): JournalLine | null {
  if (amountMinor === 0) return null;
  const absolute = Math.abs(amountMinor);
  const effectiveSide =
    amountMinor > 0 ? side : side === "debit" ? "credit" : "debit";
  return effectiveSide === "debit"
    ? { accountCode, debitMinor: absolute, creditMinor: 0 }
    : { accountCode, debitMinor: 0, creditMinor: absolute };
}

function compact(lines: readonly (JournalLine | null)[]): JournalLine[] {
  return lines.filter((line): line is JournalLine => line !== null);
}

export function linesBalanced(lines: readonly JournalLine[]): boolean {
  const debit = lines.reduce((s, l) => s + l.debitMinor, 0);
  const credit = lines.reduce((s, l) => s + l.creditMinor, 0);
  return debit === credit && debit > 0;
}

/** Counterparty identity for learned posting rules: NIP wins over name. */
export function counterpartyKey(
  nip: string | null | undefined,
  name: string | null | undefined,
): string | null {
  const cleanNip = (nip ?? "").replace(/[\s-]/g, "");
  if (/^\d{10}$/.test(cleanNip)) return `nip:${cleanNip}`;
  const cleanName = (name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return cleanName ? `name:${cleanName}` : null;
}

/**
 * Cost-account dictionary: transparent keyword rules over the seller name
 * and invoice text. A learned per-counterparty rule always wins over the
 * dictionary; the dictionary wins over the default. The approver can
 * change the account before posting, and that choice becomes the rule.
 */
const COST_DICTIONARY: readonly { keywords: readonly string[]; account: string; label: string }[] = [
  { keywords: ["paliw", "orlen", "shell", "bp ", "lotos", "stacja"], account: CORE_ACCOUNTS.materials, label: "paliwo/materiały" },
  { keywords: ["energi", "prąd", "prad", "pge", "tauron", "enea", "gaz", "woda", "wodociąg"], account: CORE_ACCOUNTS.materials, label: "media" },
  { keywords: ["telekom", "orange", "play", "t-mobile", "plus", "internet", "hosting", "domena", "serwer", "chmur", "subskrypc", "abonament", "oprogramowani", "licencj"], account: CORE_ACCOUNTS.externalServices, label: "usługi telekomunikacyjne/IT" },
  { keywords: ["czynsz", "najem", "wynajem", "dzierżaw"], account: CORE_ACCOUNTS.externalServices, label: "najem" },
  { keywords: ["księgow", "ksiegow", "rachunkow", "prawn", "kancelari", "doradztw"], account: CORE_ACCOUNTS.externalServices, label: "usługi profesjonalne" },
  { keywords: ["kurier", "przesyłk", "transport", "logistyk", "spedycj"], account: CORE_ACCOUNTS.externalServices, label: "transport" },
  { keywords: ["hurt", "towar", "dystrybucj"], account: CORE_ACCOUNTS.goods, label: "towary" },
  { keywords: ["bank", "prowizj", "opłata za prowadzenie"], account: CORE_ACCOUNTS.bankFees, label: "usługi bankowe" },
];

export function suggestCostAccount(input: {
  sellerName: string | null;
  text?: string | null;
  learnedAccountCode?: string | null;
}): { accountCode: string; reason: string; confidence: number } {
  if (input.learnedAccountCode) {
    return {
      accountCode: input.learnedAccountCode,
      reason: "konto z zatwierdzonej wcześniej dekretacji tego kontrahenta (reguła organizacji)",
      confidence: 0.95,
    };
  }
  const haystack = `${input.sellerName ?? ""} ${input.text ?? ""}`.toLowerCase();
  for (const entry of COST_DICTIONARY) {
    if (entry.keywords.some((keyword) => haystack.includes(keyword))) {
      return {
        accountCode: entry.account,
        reason: `słownik dekretacji: ${entry.label}`,
        confidence: 0.7,
      };
    }
  }
  return {
    accountCode: CORE_ACCOUNTS.externalServices,
    reason: "konto domyślne usług obcych — zweryfikuj przed zatwierdzeniem",
    confidence: 0.4,
  };
}

/* --------------------------- Proposal rules --------------------------- */

export function salesInvoiceProposal(input: {
  invoiceId: string;
  number: string;
  buyerName: string;
  buyerNip: string | null;
  issueDate: string;
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
  status: string;
  xmlDocumentId: string | null;
  xmlEvidenceId: string | null;
}): ProposalDraft {
  const confirmed = input.status === "sent" || input.status === "accepted" || input.status === "imported";
  return {
    sourceType: "sales-invoice",
    sourceId: input.invoiceId,
    sourceKey: `sales-invoice:${input.invoiceId}`,
    entryDate: input.issueDate,
    period: periodOf(input.issueDate),
    description: `Faktura sprzedażowa ${input.number} — ${input.buyerName}`,
    lines: compact([
      signedLine(CORE_ACCOUNTS.receivables, "debit", input.grossMinor),
      signedLine(CORE_ACCOUNTS.revenue, "credit", input.netMinor),
      signedLine(CORE_ACCOUNTS.vatOutput, "credit", input.vatMinor),
    ]),
    justification:
      `Sprzedaż: Wn Rozrachunki z odbiorcami (brutto) / Ma Przychody ze sprzedaży (netto)` +
      (input.vatMinor !== 0 ? " / Ma VAT należny" : " (bez VAT)") +
      (confirmed
        ? input.status === "imported"
          ? ". Faktura historyczna z importu (wystawiona poza SALDO)."
          : ". Faktura potwierdzona w KSeF."
        : ". UWAGA: faktura nie ma jeszcze potwierdzenia KSeF — dekretacja na decyzję użytkownika."),
    evidence: [
      {
        kind: "sales-invoice",
        id: input.invoiceId,
        label: `Faktura ${input.number}`,
        evidenceId: input.xmlEvidenceId,
      },
      ...(input.xmlDocumentId
        ? [
            {
              kind: "document" as const,
              id: input.xmlDocumentId,
              label: "XML faktury (KSeF)",
              evidenceId: input.xmlEvidenceId,
            },
          ]
        : []),
    ],
    confidence: confirmed ? 0.98 : 0.6,
    counterpartyKey: counterpartyKey(input.buyerNip, input.buyerName),
    counterpartyLabel: input.buyerName,
    costAccountCode: null,
  };
}

/**
 * Sales correction proposal: signed difference lines (in minus flips
 * sides — reversed posting), entry date = VAT settlement date.
 */
export function salesCorrectionProposal(input: {
  invoiceId: string;
  number: string;
  correctedNumber: string | null;
  buyerName: string;
  buyerNip: string | null;
  entryDate: string;
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
  direction: string | null;
  status: string;
  xmlDocumentId: string | null;
  xmlEvidenceId: string | null;
}): ProposalDraft {
  const confirmed = ["accepted", "issued_offline", "imported"].includes(input.status);
  return {
    sourceType: "sales-correction",
    sourceId: input.invoiceId,
    sourceKey: `sales-correction:${input.invoiceId}`,
    entryDate: input.entryDate,
    period: periodOf(input.entryDate),
    description: `Faktura korygująca ${input.number} do ${input.correctedNumber ?? "faktury pierwotnej"} — ${input.buyerName}`,
    lines: compact([
      signedLine(CORE_ACCOUNTS.receivables, "debit", input.grossMinor),
      signedLine(CORE_ACCOUNTS.revenue, "credit", input.netMinor),
      signedLine(CORE_ACCOUNTS.vatOutput, "credit", input.vatMinor),
    ]),
    justification:
      `Korekta sprzedaży (${input.direction ?? "różnica"}): linie ze znakiem różnicy — ` +
      `in minus odwraca strony dekretacji faktury pierwotnej. Data wpisu = okres rozliczenia VAT korekty (art. 29a).` +
      (confirmed
        ? input.status === "issued_offline"
          ? " Korekta wystawiona poza KSeF (ścieżka offline)."
          : " Korekta przyjęta w KSeF."
        : " UWAGA: korekta nie ma jeszcze potwierdzenia — dekretacja na decyzję użytkownika."),
    evidence: [
      {
        kind: "sales-invoice",
        id: input.invoiceId,
        label: `Korekta ${input.number}`,
        evidenceId: input.xmlEvidenceId,
      },
      ...(input.xmlDocumentId
        ? [{
            kind: "document" as const,
            id: input.xmlDocumentId,
            label: "XML korekty (KOR)",
            evidenceId: input.xmlEvidenceId,
          }]
        : []),
    ],
    confidence: confirmed ? 0.98 : 0.6,
    counterpartyKey: counterpartyKey(input.buyerNip, input.buyerName),
    counterpartyLabel: input.buyerName,
    costAccountCode: null,
  };
}

/**
 * Purchase correction proposal: signed difference lines, entry date =
 * input-VAT settlement (receipt) date. Only for confirmed corrections.
 */
export function purchaseCorrectionProposal(input: {
  documentId: string;
  evidenceId: string;
  invoiceNumber: string | null;
  correctedInvoiceNumber: string | null;
  sellerName: string | null;
  sellerNip: string | null;
  date: string;
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
  learnedAccountCode?: string | null;
}): ProposalDraft {
  const suggestion = suggestCostAccount({
    sellerName: input.sellerName,
    text: input.invoiceNumber,
    learnedAccountCode: input.learnedAccountCode ?? null,
  });
  const label = input.invoiceNumber ?? input.evidenceId;
  return {
    sourceType: "purchase-correction",
    sourceId: input.documentId,
    sourceKey: `purchase-correction:${input.documentId}`,
    entryDate: input.date,
    period: periodOf(input.date),
    description: `Korekta zakupowa ${label} do ${input.correctedInvoiceNumber ?? "faktury pierwotnej"}${input.sellerName ? ` — ${input.sellerName}` : ""}`,
    lines: compact([
      signedLine(suggestion.accountCode, "debit", input.netMinor),
      signedLine(CORE_ACCOUNTS.vatInput, "debit", input.vatMinor),
      signedLine(CORE_ACCOUNTS.payables, "credit", input.grossMinor),
    ]),
    justification:
      `Korekta zakupu: linie ze znakiem różnicy — in minus odwraca strony dekretacji ` +
      `(konto kosztowe ${suggestion.accountCode}; ${suggestion.reason}). ` +
      `Data wpisu = okres otrzymania korekty (art. 86 ust. 19a). Korekta potwierdzona przez użytkownika.`,
    evidence: [
      {
        kind: "document",
        id: input.documentId,
        label: `Korekta zakupowa ${label}`,
        evidenceId: input.evidenceId,
      },
    ],
    confidence: Math.min(0.95, suggestion.confidence + 0.2),
    counterpartyKey: counterpartyKey(input.sellerNip, input.sellerName),
    counterpartyLabel: input.sellerName,
    costAccountCode: suggestion.accountCode,
  };
}

export function purchaseInvoiceProposal(input: {
  documentId: string;
  evidenceId: string;
  invoiceNumber: string | null;
  sellerName: string | null;
  sellerNip: string | null;
  date: string;
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
  learnedAccountCode?: string | null;
  costAccountOverride?: string | null;
}): ProposalDraft {
  const suggestion = input.costAccountOverride
    ? {
        accountCode: input.costAccountOverride,
        reason: "konto wskazane przez użytkownika",
        confidence: 0.9,
      }
    : suggestCostAccount({
        sellerName: input.sellerName,
        text: input.invoiceNumber,
        learnedAccountCode: input.learnedAccountCode ?? null,
      });
  const label = input.invoiceNumber ?? input.evidenceId;
  return {
    sourceType: "purchase-invoice",
    sourceId: input.documentId,
    sourceKey: `purchase-invoice:${input.documentId}`,
    entryDate: input.date,
    period: periodOf(input.date),
    description: `Faktura zakupowa ${label}${input.sellerName ? ` — ${input.sellerName}` : ""}`,
    lines: compact([
      signedLine(suggestion.accountCode, "debit", input.netMinor),
      signedLine(CORE_ACCOUNTS.vatInput, "debit", input.vatMinor),
      signedLine(CORE_ACCOUNTS.payables, "credit", input.grossMinor),
    ]),
    justification:
      `Zakup: Wn konto kosztowe ${suggestion.accountCode} (netto; ${suggestion.reason})` +
      (input.vatMinor !== 0 ? " / Wn VAT naliczony" : "") +
      " / Ma Rozrachunki z dostawcami (brutto). Dane z potwierdzonej ekstrakcji dokumentu.",
    evidence: [
      {
        kind: "document",
        id: input.documentId,
        label: `Faktura zakupowa ${label}`,
        evidenceId: input.evidenceId,
      },
    ],
    confidence: Math.min(0.95, suggestion.confidence + 0.2),
    counterpartyKey: counterpartyKey(input.sellerNip, input.sellerName),
    counterpartyLabel: input.sellerName,
    costAccountCode: suggestion.accountCode,
  };
}

export function bankMatchProposal(input: {
  matchId: string;
  transactionId: string;
  bookingDate: string;
  amountMinor: number;
  counterpartyName: string | null;
  title: string;
  matchedKind: "sales-invoice" | "purchase-document";
  matchedLabel: string;
  matchedDocumentId: string | null;
  matchedEvidenceId: string | null;
  statementDocumentId: string | null;
  statementEvidenceId: string | null;
}): ProposalDraft {
  const inflow = input.amountMinor > 0;
  const settlement =
    input.matchedKind === "sales-invoice"
      ? CORE_ACCOUNTS.receivables
      : CORE_ACCOUNTS.payables;
  const amount = Math.abs(input.amountMinor);
  const lines = inflow
    ? compact([
        signedLine(CORE_ACCOUNTS.bank, "debit", amount),
        signedLine(settlement, "credit", amount),
      ])
    : compact([
        signedLine(settlement, "debit", amount),
        signedLine(CORE_ACCOUNTS.bank, "credit", amount),
      ]);
  return {
    sourceType: "bank-match",
    sourceId: input.matchId,
    sourceKey: `bank-match:${input.matchId}`,
    entryDate: input.bookingDate,
    period: periodOf(input.bookingDate),
    description: `${inflow ? "Wpływ" : "Zapłata"}: ${input.matchedLabel}`,
    lines,
    justification:
      `Transakcja bankowa dopasowana i potwierdzona przez użytkownika do: ${input.matchedLabel}. ` +
      (inflow
        ? "Wn Rachunek bankowy / Ma Rozrachunki z odbiorcami."
        : "Wn Rozrachunki z dostawcami / Ma Rachunek bankowy."),
    evidence: [
      {
        kind: "transaction",
        id: input.transactionId,
        label: input.title || "Transakcja bankowa",
        evidenceId: input.statementEvidenceId,
      },
      ...(input.matchedDocumentId
        ? [
            {
              kind: "document" as const,
              id: input.matchedDocumentId,
              label: input.matchedLabel,
              evidenceId: input.matchedEvidenceId,
            },
          ]
        : []),
      ...(input.statementDocumentId
        ? [
            {
              kind: "document" as const,
              id: input.statementDocumentId,
              label: "Wyciąg bankowy",
              evidenceId: input.statementEvidenceId,
            },
          ]
        : []),
    ],
    confidence: 0.95,
    counterpartyKey: counterpartyKey(null, input.counterpartyName),
    counterpartyLabel: input.counterpartyName,
    costAccountCode: null,
  };
}

export function publicLawProposal(input: {
  transactionId: string;
  bookingDate: string;
  amountMinor: number;
  category: "zus" | "tax_office";
  counterpartyName: string | null;
  title: string;
  statementDocumentId: string | null;
  statementEvidenceId: string | null;
}): ProposalDraft {
  const account =
    input.category === "zus" ? CORE_ACCOUNTS.zus : CORE_ACCOUNTS.incomeTax;
  const amount = Math.abs(input.amountMinor);
  const outflow = input.amountMinor < 0;
  const lines = outflow
    ? compact([
        signedLine(account, "debit", amount),
        signedLine(CORE_ACCOUNTS.bank, "credit", amount),
      ])
    : compact([
        signedLine(CORE_ACCOUNTS.bank, "debit", amount),
        signedLine(account, "credit", amount),
      ]);
  const label = input.category === "zus" ? "ZUS" : "urząd skarbowy";
  return {
    sourceType: "public-law",
    sourceId: input.transactionId,
    sourceKey: `public-law:${input.transactionId}`,
    entryDate: input.bookingDate,
    period: periodOf(input.bookingDate),
    description: `${outflow ? "Płatność" : "Zwrot"} ${label}: ${input.title}`.trim(),
    lines,
    justification:
      `Transakcja zakwalifikowana jako ${label}. ` +
      (outflow
        ? `Wn Rozrachunki ${label === "ZUS" ? "z ZUS" : "podatek dochodowy"} / Ma Rachunek bankowy.`
        : `Wn Rachunek bankowy / Ma Rozrachunki ${label === "ZUS" ? "z ZUS" : "podatek dochodowy"} (zwrot).`) +
      " Zweryfikuj, czy płatność dotyczy bieżącego okresu rozliczeniowego.",
    evidence: [
      {
        kind: "transaction",
        id: input.transactionId,
        label: input.title || `Transakcja ${label}`,
        evidenceId: input.statementEvidenceId,
      },
      ...(input.statementDocumentId
        ? [
            {
              kind: "document" as const,
              id: input.statementDocumentId,
              label: "Wyciąg bankowy",
              evidenceId: input.statementEvidenceId,
            },
          ]
        : []),
    ],
    confidence: 0.85,
    counterpartyKey: counterpartyKey(null, input.counterpartyName),
    counterpartyLabel: input.counterpartyName,
    costAccountCode: null,
  };
}

export function bankFeeProposal(input: {
  transactionId: string;
  bookingDate: string;
  amountMinor: number;
  counterpartyName: string | null;
  title: string;
  statementDocumentId: string | null;
  statementEvidenceId: string | null;
}): ProposalDraft {
  const amount = Math.abs(input.amountMinor);
  const outflow = input.amountMinor < 0;
  const lines = outflow
    ? compact([
        signedLine(CORE_ACCOUNTS.bankFees, "debit", amount),
        signedLine(CORE_ACCOUNTS.bank, "credit", amount),
      ])
    : compact([
        signedLine(CORE_ACCOUNTS.bank, "debit", amount),
        signedLine(CORE_ACCOUNTS.bankFees, "credit", amount),
      ]);
  return {
    sourceType: "bank-fee",
    sourceId: input.transactionId,
    sourceKey: `bank-fee:${input.transactionId}`,
    entryDate: input.bookingDate,
    period: periodOf(input.bookingDate),
    description: `Opłata bankowa: ${input.title}`.trim(),
    lines,
    justification:
      "Transakcja zakwalifikowana jako opłata bankowa. " +
      (outflow
        ? "Wn Usługi bankowe / Ma Rachunek bankowy."
        : "Wn Rachunek bankowy / Ma Usługi bankowe (zwrot opłaty)."),
    evidence: [
      {
        kind: "transaction",
        id: input.transactionId,
        label: input.title || "Opłata bankowa",
        evidenceId: input.statementEvidenceId,
      },
      ...(input.statementDocumentId
        ? [
            {
              kind: "document" as const,
              id: input.statementDocumentId,
              label: "Wyciąg bankowy",
              evidenceId: input.statementEvidenceId,
            },
          ]
        : []),
    ],
    confidence: 0.9,
    counterpartyKey: counterpartyKey(null, input.counterpartyName),
    counterpartyLabel: input.counterpartyName,
    costAccountCode: CORE_ACCOUNTS.bankFees,
  };
}

/** Reversal lines: every debit becomes a credit and vice versa. */
export function reversalLines(lines: readonly JournalLine[]): JournalLine[] {
  return lines.map((line) => ({
    accountCode: line.accountCode,
    debitMinor: line.creditMinor,
    creditMinor: line.debitMinor,
  }));
}

export function fxDifferenceProposal(input: {
  fxDifferenceId: string;
  transactionId: string;
  bookingDate: string;
  currency: string;
  amountMinor: number;
  differencePlnMinor: number;
  direction: "gain" | "loss";
  debitAccount: string;
  creditAccount: string;
  bookedRateMicro: number;
  settlementRateMicro: number;
}): ProposalDraft {
  const amount = Math.abs(input.differencePlnMinor);
  return {
    sourceType: "fx-difference",
    sourceId: input.fxDifferenceId,
    sourceKey: `fx-difference:${input.fxDifferenceId}`,
    entryDate: input.bookingDate,
    period: periodOf(input.bookingDate),
    description: `Różnica kursowa ${input.direction === "gain" ? "dodatnia" : "ujemna"} ${input.currency}`,
    lines: compact([
      signedLine(input.debitAccount, "debit", amount),
      signedLine(input.creditAccount, "credit", amount),
    ]),
    justification:
      `Zrealizowana różnica kursowa: ${(input.amountMinor / 100).toFixed(2)} ${input.currency}, ` +
      `kurs księgowania ${(input.bookedRateMicro / 1_000_000).toFixed(6)}, ` +
      `kurs rozliczenia ${(input.settlementRateMicro / 1_000_000).toFixed(6)} (NBP tabela A). ` +
      `Wn ${input.debitAccount} / Ma ${input.creditAccount}. Propozycja — księguje człowiek albo mandat PCAFE.`,
    evidence: [
      {
        kind: "transaction",
        id: input.transactionId,
        label: "Płatność walutowa",
        evidenceId: null,
      },
    ],
    confidence: 0.95,
    counterpartyKey: null,
    counterpartyLabel: null,
    costAccountCode: input.direction === "loss" ? input.debitAccount : null,
  };
}

/* ------------------- advances and inventory proposals ------------------- */
/**
 * Advance received (ZAL): the money is not revenue yet.
 * Wn Rozrachunki z odbiorcami (brutto zaliczki) / Ma Zaliczki otrzymane
 * (netto) / Ma VAT należny. Entry date = advance receipt date.
 */
export function salesAdvanceProposal(input: {
  invoiceId: string;
  number: string;
  buyerName: string;
  buyerNip: string | null;
  receivedDate: string;
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
  xmlDocumentId: string | null;
  xmlEvidenceId: string | null;
}): ProposalDraft {
  return {
    sourceType: "sales-advance",
    sourceId: input.invoiceId,
    sourceKey: `sales-advance:${input.invoiceId}`,
    entryDate: input.receivedDate,
    period: periodOf(input.receivedDate),
    description: `Faktura zaliczkowa ${input.number} — ${input.buyerName}`,
    lines: compact([
      signedLine(CORE_ACCOUNTS.receivables, "debit", input.grossMinor),
      signedLine(CORE_ACCOUNTS.advancesReceived, "credit", input.netMinor),
      signedLine(CORE_ACCOUNTS.vatOutput, "credit", input.vatMinor),
    ]),
    justification:
      "Zaliczka otrzymana: Wn Rozrachunki z odbiorcami (brutto) / Ma Zaliczki otrzymane (netto) / Ma VAT należny. " +
      "Zaliczka nie jest przychodem — przychód powstanie przy dostawie (faktura rozliczeniowa ROZ). " +
      "Obowiązek podatkowy VAT z chwilą otrzymania zaliczki (art. 19a ust. 8).",
    evidence: [
      {
        kind: "sales-invoice",
        id: input.invoiceId,
        label: `Faktura zaliczkowa ${input.number}`,
        evidenceId: input.xmlEvidenceId,
      },
      ...(input.xmlDocumentId
        ? [{ kind: "document" as const, id: input.xmlDocumentId, label: "XML faktury zaliczkowej (KSeF)", evidenceId: input.xmlEvidenceId }]
        : []),
    ],
    confidence: 0.95,
    counterpartyKey: counterpartyKey(input.buyerNip, input.buyerName),
    counterpartyLabel: input.buyerName,
    costAccountCode: null,
  };
}

/**
 * Settlement invoice (ROZ): revenue in full at delivery, advances
 * released, VAT only on the remainder.
 * Wn Rozrachunki z odbiorcami (dopłata brutto) + Wn Zaliczki otrzymane
 * (netto zaliczek) / Ma Przychody (netto pełne) / Ma VAT należny (reszta).
 */
export function salesSettlementProposal(input: {
  invoiceId: string;
  number: string;
  buyerName: string;
  buyerNip: string | null;
  saleDate: string;
  fullNetMinor: number;
  priorAdvanceNetMinor: number;
  vatMinor: number;
  amountDueMinor: number;
  xmlDocumentId: string | null;
  xmlEvidenceId: string | null;
}): ProposalDraft {
  return {
    sourceType: "sales-settlement",
    sourceId: input.invoiceId,
    sourceKey: `sales-settlement:${input.invoiceId}`,
    entryDate: input.saleDate,
    period: periodOf(input.saleDate),
    description: `Faktura rozliczeniowa ${input.number} — ${input.buyerName}`,
    lines: compact([
      signedLine(CORE_ACCOUNTS.receivables, "debit", input.amountDueMinor),
      signedLine(CORE_ACCOUNTS.advancesReceived, "debit", input.priorAdvanceNetMinor),
      signedLine(CORE_ACCOUNTS.revenue, "credit", input.fullNetMinor),
      signedLine(CORE_ACCOUNTS.vatOutput, "credit", input.vatMinor),
    ]),
    justification:
      "Rozliczenie zaliczek przy dostawie: Wn Rozrachunki z odbiorcami (dopłata) + Wn Zaliczki otrzymane (netto zaliczek) / " +
      "Ma Przychody ze sprzedaży (pełne netto) / Ma VAT należny (tylko od reszty — VAT od zaliczek rozliczony przy ich otrzymaniu).",
    evidence: [
      {
        kind: "sales-invoice",
        id: input.invoiceId,
        label: `Faktura rozliczeniowa ${input.number}`,
        evidenceId: input.xmlEvidenceId,
      },
      ...(input.xmlDocumentId
        ? [{ kind: "document" as const, id: input.xmlDocumentId, label: "XML faktury rozliczeniowej (KSeF)", evidenceId: input.xmlEvidenceId }]
        : []),
    ],
    confidence: 0.95,
    counterpartyKey: counterpartyKey(input.buyerNip, input.buyerName),
    counterpartyLabel: input.buyerName,
    costAccountCode: null,
  };
}

/** Advance paid to a supplier (purchase ZAL): not a cost yet. */
export function purchaseAdvanceProposal(input: {
  documentId: string;
  evidenceId: string;
  invoiceNumber: string | null;
  sellerName: string | null;
  sellerNip: string | null;
  date: string;
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
}): ProposalDraft {
  const label = input.invoiceNumber ?? input.evidenceId;
  return {
    sourceType: "purchase-advance",
    sourceId: input.documentId,
    sourceKey: `purchase-advance:${input.documentId}`,
    entryDate: input.date,
    period: periodOf(input.date),
    description: `Faktura zaliczkowa zakupowa ${label}${input.sellerName ? ` — ${input.sellerName}` : ""}`,
    lines: compact([
      signedLine(CORE_ACCOUNTS.advancesPaid, "debit", input.netMinor),
      signedLine(CORE_ACCOUNTS.vatInput, "debit", input.vatMinor),
      signedLine(CORE_ACCOUNTS.payables, "credit", input.grossMinor),
    ]),
    justification:
      "Zaliczka wpłacona: Wn Zaliczki wpłacone (netto) / Wn VAT naliczony / Ma Rozrachunki z dostawcami (brutto). " +
      "Zaliczka nie jest kosztem — koszt powstanie przy dostawie (faktura rozliczeniowa).",
    evidence: [{ kind: "document", id: input.documentId, label: `Faktura zaliczkowa zakupowa ${label}`, evidenceId: input.evidenceId }],
    confidence: 0.9,
    counterpartyKey: counterpartyKey(input.sellerNip, input.sellerName),
    counterpartyLabel: input.sellerName,
    costAccountCode: null,
  };
}

/** Purchase settlement (ROZ): full cost at delivery, advance released. */
export function purchaseSettlementProposal(input: {
  documentId: string;
  evidenceId: string;
  invoiceNumber: string | null;
  sellerName: string | null;
  sellerNip: string | null;
  date: string;
  fullNetMinor: number;
  priorAdvanceNetMinor: number;
  vatMinor: number;
  amountDueMinor: number;
  costAccountCode: string;
}): ProposalDraft {
  const label = input.invoiceNumber ?? input.evidenceId;
  return {
    sourceType: "purchase-settlement",
    sourceId: input.documentId,
    sourceKey: `purchase-settlement:${input.documentId}`,
    entryDate: input.date,
    period: periodOf(input.date),
    description: `Faktura rozliczeniowa zakupowa ${label}${input.sellerName ? ` — ${input.sellerName}` : ""}`,
    lines: compact([
      signedLine(input.costAccountCode, "debit", input.fullNetMinor),
      signedLine(CORE_ACCOUNTS.vatInput, "debit", input.vatMinor),
      signedLine(CORE_ACCOUNTS.payables, "credit", input.amountDueMinor),
      signedLine(CORE_ACCOUNTS.advancesPaid, "credit", input.priorAdvanceNetMinor),
    ]),
    justification:
      `Rozliczenie zaliczki przy dostawie: Wn konto kosztowe ${input.costAccountCode} (pełne netto) / Wn VAT naliczony (tylko od reszty) / ` +
      "Ma Rozrachunki z dostawcami (dopłata) / Ma Zaliczki wpłacone (netto zaliczek).",
    evidence: [{ kind: "document", id: input.documentId, label: `Faktura rozliczeniowa zakupowa ${label}`, evidenceId: input.evidenceId }],
    confidence: 0.9,
    counterpartyKey: counterpartyKey(input.sellerNip, input.sellerName),
    counterpartyLabel: input.sellerName,
    costAccountCode: null,
  };
}

/**
 * Warehouse movement proposal. PZ: Wn Towary / Ma Rozliczenie zakupu.
 * WZ (COGS): Wn Wartość sprzedanych towarów / Ma Towary.
 * RW: Wn Zużycie materiałów / Ma Towary. PW: Wn Towary / Ma Pozostałe
 * przychody operacyjne. COUNT shortage: Wn Pozostałe koszty operacyjne
 * / Ma Towary; surplus reversed. MM within one goods account: no lines
 * (caller skips the proposal).
 */
export function stockMovementProposal(input: {
  movementId: string;
  documentNumber: string;
  movementType: "PZ" | "WZ" | "RW" | "PW" | "MM" | "COUNT";
  productName: string;
  warehouseName: string;
  occurredOn: string;
  /** Signed stock value change in grosze. */
  valueMinor: number;
  valuationMethod: "fifo" | "average";
  evidenceDocumentId: string | null;
  evidenceId: string | null;
}): ProposalDraft | null {
  const amount = Math.abs(input.valueMinor);
  if (amount === 0 || input.movementType === "MM") return null;
  const goods = CORE_ACCOUNTS.goods;
  const linesByType: Record<string, JournalLine[]> = {
    PZ: compact([signedLine(goods, "debit", amount), signedLine(CORE_ACCOUNTS.purchaseSettlement, "credit", amount)]),
    WZ: compact([signedLine(CORE_ACCOUNTS.cogs, "debit", amount), signedLine(goods, "credit", amount)]),
    RW: compact([signedLine(CORE_ACCOUNTS.materials, "debit", amount), signedLine(goods, "credit", amount)]),
    PW: compact([signedLine(goods, "debit", amount), signedLine("760", "credit", amount)]),
    COUNT:
      input.valueMinor < 0
        ? compact([signedLine("761", "debit", amount), signedLine(goods, "credit", amount)])
        : compact([signedLine(goods, "debit", amount), signedLine("760", "credit", amount)]),
  };
  const labels: Record<string, string> = {
    PZ: "Przyjęcie zewnętrzne (PZ)",
    WZ: "Wydanie zewnętrzne (WZ) — koszt własny sprzedaży",
    RW: "Rozchód wewnętrzny (RW)",
    PW: "Przyjęcie wewnętrzne (PW)",
    COUNT: "Korekta inwentaryzacyjna",
  };
  return {
    sourceType:
      input.movementType === "PZ" || input.movementType === "PW"
        ? "stock-receipt"
        : input.movementType === "COUNT"
          ? "stock-adjustment"
          : "stock-issue",
    sourceId: input.movementId,
    sourceKey: `stock-movement:${input.movementId}`,
    entryDate: input.occurredOn,
    period: periodOf(input.occurredOn),
    description: `${labels[input.movementType]} ${input.documentNumber} — ${input.productName} (${input.warehouseName})`,
    lines: linesByType[input.movementType] ?? [],
    justification:
      `Dokument magazynowy ${input.documentNumber}: wycena ${input.valuationMethod === "fifo" ? "FIFO" : "średnia ważona"}, ` +
      "wartość deterministycznie w groszach z ewidencji magazynowej. Propozycja — księguje człowiek albo mandat PCAFE.",
    evidence: input.evidenceDocumentId
      ? [{ kind: "document", id: input.evidenceDocumentId, label: `Dokument magazynowy ${input.documentNumber}`, evidenceId: input.evidenceId }]
      : [],
    confidence: 0.95,
    counterpartyKey: null,
    counterpartyLabel: null,
    costAccountCode: null,
  };
}

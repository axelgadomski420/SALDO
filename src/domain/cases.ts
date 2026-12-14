/**
 * SALDO cases (sprawy) — MASTER AUDIT & TRANSFORMATION, Etap C1.
 *
 * A case is one user goal carried to completion: institution,
 * category, typed deadlines, an action plan, decision history and
 * evidence documents. Classification of an incoming document is
 * deterministic keyword matching with explicit evidence — never an
 * LLM guess presented as fact. A deadline detected in a document is
 * `predicted` and unconfirmed until the user confirms it; a predicted
 * deadline is never presented as statutory.
 */

export type CaseCategory =
  | "taxes"
  | "zus"
  | "administration"
  | "consumer"
  | "housing"
  | "family"
  | "company"
  | "other";

export const CASE_CATEGORIES: readonly CaseCategory[] = [
  "taxes",
  "zus",
  "administration",
  "consumer",
  "housing",
  "family",
  "company",
  "other",
];

export type InstitutionKind =
  | "tax-office"
  | "zus"
  | "municipality"
  | "court"
  | "bank"
  | "insurer"
  | "telecom"
  | "energy"
  | "employer"
  | "other";

export type CaseStatus =
  | "new"
  | "in_progress"
  | "waiting_user"
  | "waiting_institution"
  | "completed"
  | "rejected"
  | "escalated"
  | "paused";

export const CASE_STATUSES: readonly CaseStatus[] = [
  "new",
  "in_progress",
  "waiting_user",
  "waiting_institution",
  "completed",
  "rejected",
  "escalated",
  "paused",
];

/**
 * Deadline kinds. `statutory` = from law, `official` = set by an
 * authority in a letter/decision, `contractual` = from a contract,
 * `internal` = user's own plan, `predicted` = system estimate that
 * requires confirmation and is never statutory.
 */
export type DeadlineKind =
  | "statutory"
  | "official"
  | "contractual"
  | "internal"
  | "predicted";

export const DEADLINE_KINDS: readonly DeadlineKind[] = [
  "statutory",
  "official",
  "contractual",
  "internal",
  "predicted",
];

export function deadlineKindLabelPl(kind: DeadlineKind): string {
  switch (kind) {
    case "statutory":
      return "Termin ustawowy";
    case "official":
      return "Termin urzędowy";
    case "contractual":
      return "Termin umowny";
    case "internal":
      return "Termin wewnętrzny";
    case "predicted":
      return "Termin przewidywany — wymaga potwierdzenia, nie jest terminem ustawowym";
  }
}

export type MailboxChannel = "email" | "e-delivery" | "post" | "manual";

export const MAILBOX_CHANNELS: readonly MailboxChannel[] = [
  "email",
  "e-delivery",
  "post",
  "manual",
];

/**
 * Honest channel capability: only email can actually be sent today
 * (SMTP). e-Doręczenia and Poczta Polska require agreements/API access
 * (docs/MASTER_AUDIT.md); until then SALDO prepares the document and
 * shows the official manual path instead of simulating dispatch.
 */
export function channelCanSend(channel: MailboxChannel): boolean {
  return channel === "email";
}

export interface Classification {
  readonly category: CaseCategory;
  readonly institutionKind: InstitutionKind;
  readonly institution: string | null;
  /** Matched keyword evidence, for transparency. */
  readonly evidence: readonly string[];
  /** Detected dates (ISO yyyy-mm-dd) that may be deadlines. */
  readonly detectedDates: readonly string[];
  readonly confidence: "high" | "medium" | "low";
}

interface Rule {
  readonly category: CaseCategory;
  readonly institutionKind: InstitutionKind;
  readonly institution: string;
  readonly keywords: readonly string[];
}

const RULES: readonly Rule[] = [
  {
    category: "zus",
    institutionKind: "zus",
    institution: "Zakład Ubezpieczeń Społecznych",
    keywords: [
      "zakład ubezpieczeń społecznych",
      "zaklad ubezpieczen spolecznych",
      "zus",
      "ubezpieczenia społeczne",
      "emerytura",
      "renta",
      "zasiłek chorobowy",
      "zasiłek macierzyński",
      "składki na ubezpieczenie",
    ],
  },
  {
    category: "taxes",
    institutionKind: "tax-office",
    institution: "Urząd Skarbowy",
    keywords: [
      "urząd skarbowy",
      "urzad skarbowy",
      "naczelnik urzędu skarbowego",
      "izba administracji skarbowej",
      "pit-",
      "podatek dochodowy",
      "wezwanie do złożenia wyjaśnień",
      "czynny żal",
      "nadpłata podatku",
    ],
  },
  {
    category: "administration",
    institutionKind: "municipality",
    institution: "Urząd gminy / miasta",
    keywords: [
      "urząd gminy",
      "urząd miasta",
      "urząd dzielnicy",
      "meldunek",
      "zameldowanie",
      "podatek od nieruchomości",
      "opłata za gospodarowanie odpadami",
      "decyzja administracyjna",
    ],
  },
  {
    category: "consumer",
    institutionKind: "telecom",
    institution: "Operator telekomunikacyjny",
    keywords: [
      "operator telekomunikacyjny",
      "reklamacja usługi telekomunikacyjnej",
      "abonament",
      "urząd komunikacji elektronicznej",
    ],
  },
  {
    category: "consumer",
    institutionKind: "bank",
    institution: "Bank",
    keywords: [
      "reklamacja bankowa",
      "rzecznik finansowy",
      "nieautoryzowana transakcja",
      "kredyt konsumencki",
    ],
  },
  {
    category: "consumer",
    institutionKind: "insurer",
    institution: "Ubezpieczyciel",
    keywords: [
      "towarzystwo ubezpieczeń",
      "odszkodowanie",
      "polisa ubezpieczeniowa",
      "likwidacja szkody",
    ],
  },
  {
    category: "housing",
    institutionKind: "other",
    institution: "Wynajmujący / zarządca nieruchomości",
    keywords: [
      "umowa najmu",
      "kaucja",
      "wypowiedzenie umowy najmu",
      "czynsz",
      "najemca",
      "wynajmujący",
    ],
  },
  {
    category: "family",
    institutionKind: "court",
    institution: "Sąd",
    keywords: [
      "sąd rejonowy",
      "sąd okręgowy",
      "alimenty",
      "władza rodzicielska",
      "rozwód",
      "spadek",
      "zachowek",
    ],
  },
];

const DATE_PATTERN =
  /\b(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b|\b(0?[1-9]|[12]\d|3[01])[.\/](0?[1-9]|1[0-2])[.\/](20\d{2})\b/g;

/** Extract ISO dates mentioned in text, deduplicated, sorted. */
export function detectDates(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(DATE_PATTERN)) {
    if (match[1]) {
      found.add(`${match[1]}-${match[2]}-${match[3]}`);
    } else if (match[4]) {
      const day = match[4].padStart(2, "0");
      const month = match[5].padStart(2, "0");
      found.add(`${match[6]}-${month}-${day}`);
    }
  }
  return [...found].sort();
}

/**
 * Deterministic document classification. The strongest keyword rule
 * wins; ties keep rule order (ZUS and tax office first, because their
 * letters are the most deadline-critical). No match = honest
 * `other`/low instead of a fabricated institution.
 */
export function classifyDocumentText(text: string): Classification {
  const haystack = ` ${text.toLowerCase()} `;
  let best: { rule: Rule; evidence: string[] } | null = null;
  for (const rule of RULES) {
    const evidence = rule.keywords.filter((keyword) =>
      keyword.length <= 3
        ? new RegExp(`\\b${keyword}\\b`).test(haystack)
        : haystack.includes(keyword),
    );
    if (evidence.length > 0 && (!best || evidence.length > best.evidence.length)) {
      best = { rule, evidence };
    }
  }
  const detectedDates = detectDates(text);
  if (!best) {
    return {
      category: "other",
      institutionKind: "other",
      institution: null,
      evidence: [],
      detectedDates,
      confidence: "low",
    };
  }
  return {
    category: best.rule.category,
    institutionKind: best.rule.institutionKind,
    institution: best.rule.institution,
    evidence: best.evidence,
    detectedDates,
    confidence: best.evidence.length >= 2 ? "high" : "medium",
  };
}

/** Default action plan per category — steps, not legal advice. */
export function defaultCaseSteps(category: CaseCategory): readonly string[] {
  const common = [
    "Zweryfikuj dane i termin w dokumencie źródłowym",
    "Ustal wymagane dokumenty i braki",
    "Przygotuj projekt pisma lub wniosku",
    "Sprawdź kompletność i zatwierdź wysyłkę",
    "Wyślij oficjalnym kanałem i zapisz potwierdzenie",
    "Monitoruj odpowiedź instytucji i kolejne terminy",
  ];
  switch (category) {
    case "taxes":
      return [
        "Zidentyfikuj deklarację lub wezwanie i okres, którego dotyczy",
        ...common,
      ];
    case "zus":
      return [
        "Zidentyfikuj świadczenie lub decyzję ZUS i jej podstawę",
        ...common,
      ];
    case "consumer":
      return [
        "Ustal procedurę reklamacyjną i termin odpowiedzi przedsiębiorcy",
        ...common,
      ];
    default:
      return common;
  }
}

export type AlertLevel = "reminder" | "due_soon" | "overdue" | "escalation";

/**
 * Alert level for a deadline relative to today (Europe/Warsaw date
 * passed in as ISO). Predicted, unconfirmed deadlines only ever get a
 * reminder to confirm — never an escalation as if statutory.
 */
export function alertLevelForDeadline(input: {
  dueDate: string;
  kind: DeadlineKind;
  confirmed: boolean;
  today: string;
}): AlertLevel | null {
  const days = Math.round(
    (Date.parse(`${input.dueDate}T00:00:00Z`) -
      Date.parse(`${input.today}T00:00:00Z`)) /
      86_400_000,
  );
  if (input.kind === "predicted" && !input.confirmed) {
    return days <= 14 ? "reminder" : null;
  }
  if (days < -7) return "escalation";
  if (days < 0) return "overdue";
  if (days <= 3) return "due_soon";
  if (days <= 14) return "reminder";
  return null;
}

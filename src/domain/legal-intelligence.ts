/**
 * SALDO LEGAL INTELLIGENCE + IDENTITY domain (MASTER BUILD PROMPT 3.0).
 *
 * Deterministic rules only — no LLM decides what the law is or whom it
 * affects. A bill (projekt) is never presented as law in force; every
 * act carries its source and dates; profile impact is keyword rules
 * with the matched terms stored as evidence. PESEL is an identifier,
 * never proof of identity and never a key to data. Sources and access
 * conditions: docs/LEGAL_IDENTITY.md.
 */
import type { OrganizationKind } from "./organizations.ts";
import { diffDays, isValidDate } from "./tax/calendar.ts";

export type SaldoProfile = "PRIVATE" | "JDG" | "COMPANY" | "FOUNDATION";

export function profileOfKind(kind: OrganizationKind): SaldoProfile {
  switch (kind) {
    case "personal": return "PRIVATE";
    case "jdg": return "JDG";
    case "company": return "COMPANY";
    case "ngo": return "FOUNDATION";
  }
}

export type ActStage =
  | "draft"
  | "published-not-in-force"
  | "in-force"
  | "repealed"
  | "unknown";

export const ACT_STAGE_LABELS_PL: Record<ActStage, string> = {
  draft: "projekt — nie jest obowiązującym prawem",
  "published-not-in-force": "opublikowany, jeszcze nie obowiązuje",
  "in-force": "obowiązuje",
  repealed: "uchylony / wygasł",
  unknown: "status do potwierdzenia u źródła",
};

/* ------------------------------- ELI API ------------------------------ */

export interface EliAct {
  readonly eli: string | null;
  readonly address: string | null;
  readonly displayAddress: string | null;
  readonly title: string;
  readonly type: string | null;
  readonly status: string | null;
  readonly inForce: string | null;
  readonly promulgationDate: string | null;
  readonly announcementDate: string | null;
  readonly entryIntoForceDate: string | null;
  readonly validFrom: string | null;
  readonly repealDate: string | null;
  readonly keywords: readonly string[];
  readonly releasedBy: readonly string[];
  readonly referenceKinds: readonly string[];
}

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;
const dateOrNull = (value: unknown): string | null => {
  const text = str(value)?.slice(0, 10) ?? null;
  return text && isValidDate(text) ? text : null;
};
const stringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string" && !!v.trim())
        .map((v) => v.trim())
    : [];

/**
 * Parse one act from the Sejm ELI API (api.sejm.gov.pl/eli, OpenAPI
 * "ELI for Polish acts"). Unknown shapes throw — SALDO never invents
 * act metadata.
 */
export function parseEliAct(payload: unknown): EliAct {
  const root = (payload ?? {}) as Record<string, unknown>;
  const title = str(root.title);
  if (!title) {
    throw new Error("Odpowiedź ELI API nie zawiera tytułu aktu.");
  }
  const references = (root.references ?? {}) as Record<string, unknown>;
  return {
    eli: str(root.ELI),
    address: str(root.address),
    displayAddress: str(root.displayAddress),
    title,
    type: str(root.type),
    status: str(root.status),
    inForce: str(root.inForce),
    promulgationDate: dateOrNull(root.promulgation),
    announcementDate: dateOrNull(root.announcementDate),
    entryIntoForceDate: dateOrNull(root.entryIntoForce),
    validFrom: dateOrNull(root.validFrom),
    repealDate: dateOrNull(root.repealDate ?? root.expirationDate),
    keywords: stringList(root.keywords),
    releasedBy: stringList(root.releasedBy),
    referenceKinds: Object.keys(references),
  };
}

/** ELI identifier (DU/2024/123) or publication address (WDU20240000123). */
export function eliRequestPath(input: string): string | null {
  const text = input.trim().toUpperCase();
  if (/^[A-ZĄĘĆŁŃÓŚŻŹ_]{3}\d{11}$/.test(text)) return `/acts/${text}`;
  const match = /^(DU|MP)\/(\d{4})\/(\d{1,6})$/.exec(text);
  if (match) {
    // Volume is 0 for acts published after 2012 (ELI OpenAPI).
    return `/acts/${match[1]}/${match[2]}/volumes/0/${match[3]}`;
  }
  return null;
}

/**
 * Legislative stage from ELI fields as of a date. Only a published act
 * whose entry-into-force date has passed (or ELI says in force) counts
 * as law in force; anything else stays explicitly not-in-force.
 */
export function actStage(
  act: Pick<EliAct, "status" | "inForce" | "entryIntoForceDate" | "repealDate">,
  asOf: string,
): ActStage {
  if (act.repealDate && act.repealDate <= asOf) return "repealed";
  const status = (act.status ?? "").toLowerCase();
  if (status.includes("uchylon") || status.includes("wygas")) return "repealed";
  if (act.entryIntoForceDate) {
    return act.entryIntoForceDate <= asOf
      ? "in-force"
      : "published-not-in-force";
  }
  if (act.inForce === "1" || status.includes("obowiązując")) return "in-force";
  return "unknown";
}

/* ------------------------- profile impact rules ----------------------- */

export interface ProfileImpact {
  readonly profile: SaldoProfile;
  readonly matchedTerms: readonly string[];
  readonly rationale: string;
}

/**
 * Keyword rules per profile. A term matches the act title, keywords or
 * description (case-insensitive substring on a word stem). The matched
 * terms are the evidence — a human can always see why a profile was
 * flagged, and no match means no claimed impact.
 */
const IMPACT_RULES: Record<SaldoProfile, readonly string[]> = {
  PRIVATE: [
    "osób fizycznych", "podatku dochodowego od osób fizycznych",
    "emerytur", "rent", "świadczeń rodzinnych", "konsument",
    "kodeksu cywilnego", "prawa rodzinnego", "spadk", "mieszkani",
    "ubezpieczeń społecznych", "zdrowotnego",
  ],
  JDG: [
    "działalności gospodarczej", "przedsiębiorc", "ceidg",
    "podatku dochodowego od osób fizycznych", "ryczałt",
    "karty podatkowej", "ubezpieczeń społecznych", "ksef",
    "faktur", "podatku od towarów i usług",
  ],
  COMPANY: [
    "spółek handlowych", "spółki z ograniczoną", "kodeksu spółek",
    "podatku dochodowego od osób prawnych", "krajowego rejestru sądowego",
    "rachunkowości", "ksef", "faktur", "podatku od towarów i usług",
    "beneficjentów rzeczywistych", "crbr",
  ],
  FOUNDATION: [
    "fundacj", "stowarzysze", "organizacji pozarządowych",
    "pożytku publicznego", "wolontariatu", "rachunkowości",
    "krajowego rejestru sądowego",
  ],
};

export function classifyLegalImpact(input: {
  title: string;
  keywords?: readonly string[];
  description?: string | null;
}): ProfileImpact[] {
  const haystack = [input.title, ...(input.keywords ?? []), input.description ?? ""]
    .join(" \n ")
    .toLowerCase();
  const impacts: ProfileImpact[] = [];
  for (const profile of Object.keys(IMPACT_RULES) as SaldoProfile[]) {
    const matched = IMPACT_RULES[profile].filter((term) =>
      haystack.includes(term),
    );
    if (matched.length > 0) {
      impacts.push({
        profile,
        matchedTerms: matched,
        rationale:
          `Reguła słów kluczowych profilu ${profile}: dopasowano ` +
          matched.map((t) => `„${t}”`).join(", ") +
          " w tytule/słowach kluczowych/opisie aktu.",
      });
    }
  }
  return impacts;
}

/* ------------------------------ alerts -------------------------------- */

export const ENTRY_ALERT_THRESHOLDS = [90, 30, 7, 0] as const;

export interface EntryAlert {
  readonly thresholdDays: number;
  readonly dueDate: string;
  readonly due: boolean;
}

/**
 * Alert schedule before entry into force. Drafts never get entry
 * alerts — a bill has no entry-into-force date in law.
 */
export function entryIntoForceAlerts(input: {
  stage: ActStage;
  entryIntoForceDate: string | null;
  asOf: string;
}): EntryAlert[] {
  if (input.stage === "draft" || input.stage === "repealed") return [];
  const date = input.entryIntoForceDate;
  if (!date || !isValidDate(date)) return [];
  const daysLeft = diffDays(input.asOf, date);
  return ENTRY_ALERT_THRESHOLDS.map((thresholdDays) => ({
    thresholdDays,
    dueDate: date,
    due: daysLeft <= thresholdDays && daysLeft >= -30,
  })).filter((alert) => alert.due || diffDays(input.asOf, date) > alert.thresholdDays);
}

/* --------------------------- manual changes --------------------------- */

export interface ManualLegalChangeInput {
  readonly title: string;
  readonly description: string;
  readonly stage: ActStage;
  readonly sourceName: string;
  readonly sourceUrl: string;
  readonly announcementDate: string | null;
  readonly entryIntoForceDate: string | null;
}

export function validateManualLegalChange(
  input: Record<string, unknown>,
): { ok: true; value: ManualLegalChangeInput } |
   { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const title = str(input.title) ?? "";
  if (title.length < 8) errors.title = "Podaj tytuł zmiany (min. 8 znaków).";
  const description = str(input.description) ?? "";
  if (description.length < 10) errors.description = "Opisz zmianę (min. 10 znaków).";
  const stage = str(input.stage) as ActStage | null;
  if (!stage || !(stage in ACT_STAGE_LABELS_PL)) {
    errors.stage = "Wybierz etap: projekt, opublikowany, obowiązuje, uchylony.";
  }
  const sourceName = str(input.sourceName) ?? "";
  if (!sourceName) errors.sourceName = "Podaj nazwę źródła (np. MF, ZUS, RCL).";
  const sourceUrl = str(input.sourceUrl) ?? "";
  if (!sourceUrl.startsWith("https://")) {
    errors.sourceUrl = "Źródło musi być adresem https:// oficjalnej strony.";
  }
  const announcementDate = dateOrNull(input.announcementDate);
  const entryIntoForceDate = dateOrNull(input.entryIntoForceDate);
  if (stage === "draft" && entryIntoForceDate) {
    errors.entryIntoForceDate =
      "Projekt nie ma daty wejścia w życie — usuń datę albo zmień etap po publikacji.";
  }
  if (stage === "in-force" && !entryIntoForceDate) {
    errors.entryIntoForceDate =
      "Dla obowiązującego prawa podaj datę wejścia w życie ze źródła.";
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      title, description, stage: stage as ActStage, sourceName, sourceUrl,
      announcementDate, entryIntoForceDate,
    },
  };
}

/* ------------------------- KRS representation ------------------------- */

export interface RepresentationMember {
  readonly name: string;
  readonly role: string | null;
  readonly suspended: boolean;
}

export interface KrsRepresentation {
  readonly found: boolean;
  readonly entityName: string | null;
  readonly legalForm: string | null;
  readonly nip: string | null;
  readonly regon: string | null;
  readonly bodyName: string | null;
  readonly representationMethod: string | null;
  readonly members: readonly RepresentationMember[];
  readonly prokurenci: readonly RepresentationMember[];
  readonly extractDate: string | null;
  readonly lastEntryDate: string | null;
  /** The open KRS API pseudonymises natural persons (masked names). */
  readonly namesMaskedBySource: boolean;
}

function personName(person: Record<string, unknown>): string {
  const nazwisko = person.nazwisko;
  const surname = typeof nazwisko === "string"
    ? nazwisko
    : str((nazwisko as Record<string, unknown> | null)?.nazwiskoICzlonPierwszy) ?? "";
  const imiona = person.imiona;
  const first = typeof imiona === "string"
    ? imiona
    : str((imiona as Record<string, unknown> | null)?.imie) ?? "";
  return [first, surname].filter(Boolean).join(" ").trim();
}

function membersOf(list: unknown, roleKey: string): RepresentationMember[] {
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => {
      const person = (item ?? {}) as Record<string, unknown>;
      return {
        name: personName(person),
        role: str(person[roleKey]),
        suspended: person.zawieszenie === true ||
          str(person.zawieszenie)?.toLowerCase() === "tak",
      };
    })
    .filter((member) => member.name.length > 0);
}

/**
 * Parse representation (dzial2) from the MS open KRS API current
 * extract: representing body, method of representation, board members
 * and prokurenci. Names come pseudonymised from the source — SALDO
 * stores them as published and says so, never unmasks or guesses.
 */
export function parseKrsRepresentation(payload: unknown): KrsRepresentation {
  const root = (payload ?? {}) as Record<string, unknown>;
  const odpis = (root.odpis ?? {}) as Record<string, unknown>;
  const naglowek = (odpis.naglowekA ?? {}) as Record<string, unknown>;
  const dane = (odpis.dane ?? {}) as Record<string, unknown>;
  const dzial1 = (dane.dzial1 ?? {}) as Record<string, unknown>;
  const podmiot = (dzial1.danePodmiotu ?? {}) as Record<string, unknown>;
  const identyfikatory = (podmiot.identyfikatory ?? {}) as Record<string, unknown>;
  const dzial2 = (dane.dzial2 ?? {}) as Record<string, unknown>;
  const reprezentacja = (dzial2.reprezentacja ?? {}) as Record<string, unknown>;
  const entityName = str(podmiot.nazwa);
  const members = membersOf(reprezentacja.sklad, "funkcjaWOrganie");
  const prokurenci = membersOf(dzial2.prokurenci, "rodzajProkury");
  return {
    found: entityName !== null,
    entityName,
    legalForm: str(podmiot.formaPrawna),
    nip: str(identyfikatory.nip),
    regon: str(identyfikatory.regon),
    bodyName: str(reprezentacja.nazwaOrganu),
    representationMethod: str(reprezentacja.sposobReprezentacji),
    members,
    prokurenci,
    extractDate: dateOrNull(naglowek.stanZDnia),
    lastEntryDate: dateOrNull(naglowek.dataOstatniegoWpisu),
    namesMaskedBySource: [...members, ...prokurenci].some((m) =>
      m.name.includes("*"),
    ),
  };
}

/* -------------------------------- CEIDG ------------------------------- */

export interface CeidgResult {
  readonly found: boolean;
  readonly entryId: string | null;
  readonly name: string | null;
  /** AKTYWNY / ZAWIESZONY / WYKRESLONY / OCZEKUJE... as published. */
  readonly status: string | null;
  readonly active: boolean | null;
  readonly nip: string | null;
  readonly regon: string | null;
  readonly startDate: string | null;
  readonly suspensionDate: string | null;
  readonly endDate: string | null;
}

/** Parse CEIDG API v3 `firmy` response (dane.biznes.gov.pl). */
export function parseCeidg(payload: unknown): CeidgResult {
  const root = (payload ?? {}) as Record<string, unknown>;
  const firmy = Array.isArray(root.firmy) ? root.firmy : [];
  const firma = (firmy[0] ?? null) as Record<string, unknown> | null;
  if (!firma) {
    return {
      found: false, entryId: null, name: null, status: null, active: null,
      nip: null, regon: null, startDate: null, suspensionDate: null,
      endDate: null,
    };
  }
  const wlasciciel = (firma.wlasciciel ?? {}) as Record<string, unknown>;
  const status = str(firma.status);
  return {
    found: true,
    entryId: str(firma.id),
    name: str(firma.nazwa),
    status,
    active: status === null ? null : status.toUpperCase() === "AKTYWNY",
    nip: str(wlasciciel.nip),
    regon: str(wlasciciel.regon),
    startDate: dateOrNull(firma.dataRozpoczecia),
    suspensionDate: dateOrNull(firma.dataZawieszenia),
    endDate: dateOrNull(firma.dataZakonczenia ?? firma.dataWykreslenia),
  };
}

/* --------------------------- powers of attorney ----------------------- */

export type PoaState = "active" | "not-yet-valid" | "expired" | "revoked";

export function poaState(
  poa: { status: string; validFrom: string; validTo: string | null },
  asOf: string,
): PoaState {
  if (poa.status === "revoked") return "revoked";
  if (asOf < poa.validFrom) return "not-yet-valid";
  if (poa.validTo && asOf > poa.validTo) return "expired";
  return "active";
}

/** An expired/revoked power of attorney blocks relying on it. */
export function poaUsable(
  poa: { status: string; validFrom: string; validTo: string | null; scope: string },
  asOf: string,
): { usable: boolean; state: PoaState; reason: string } {
  const state = poaState(poa, asOf);
  switch (state) {
    case "active":
      return { usable: true, state, reason: `Pełnomocnictwo ważne, zakres: ${poa.scope}.` };
    case "expired":
      return {
        usable: false, state,
        reason: `Pełnomocnictwo wygasło ${poa.validTo} — nie wolno się na nie powoływać; uzyskaj nowe.`,
      };
    case "revoked":
      return {
        usable: false, state,
        reason: "Pełnomocnictwo zostało odwołane — nie wolno się na nie powoływać.",
      };
    case "not-yet-valid":
      return {
        usable: false, state,
        reason: `Pełnomocnictwo obowiązuje dopiero od ${poa.validFrom}.`,
      };
  }
}

/* ------------------------------ identifiers --------------------------- */

/** PESEL checksum — format check only, never identity proof. */
export function isValidPesel(raw: string): boolean {
  const pesel = raw.replace(/[\s-]/g, "");
  if (!/^\d{11}$/.test(pesel)) return false;
  const weights = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3];
  const sum = weights.reduce((acc, w, i) => acc + w * Number(pesel[i]), 0);
  return (10 - (sum % 10)) % 10 === Number(pesel[10]);
}

export function maskPesel(raw: string): string {
  const pesel = raw.replace(/[\s-]/g, "");
  return pesel.length === 11 ? `${pesel.slice(0, 3)}******${pesel.slice(9)}` : "***";
}

export const PESEL_NOT_IDENTITY_NOTE =
  "PESEL jest identyfikatorem, nie dowodem tożsamości ani kluczem do danych. " +
  "SALDO przechowuje go wyłącznie szyfrowanego i maskowanego, a tożsamość " +
  "potwierdza dokumentem lub usługą identyfikacji po umowie (mojeID/mObywatel).";

/** State identity services: agreement-gated, never faked as connected. */
export const IDENTITY_SERVICES = [
  {
    id: "mojeid",
    name: "mojeID (KIR)",
    status: "ACCESS_REQUIRES_AGREEMENT",
    instruction:
      "Umowa z KIR (operator mojeID) i akceptacja dostawców tożsamości; " +
      "integracja przez węzeł krajowy login.gov.pl. Bez umowy SALDO nie " +
      "potwierdza tożsamości tą drogą.",
  },
  {
    id: "mobywatel",
    name: "mObywatel / mDowód",
    status: "ACCESS_REQUIRES_AGREEMENT",
    instruction:
      "Zgoda ministra właściwego do spraw informatyzacji na usługę w " +
      "mObywatelu albo integracja przez certyfikowanego integratora; " +
      "mDowód działa twarzą w twarz, nie zdalnie.",
  },
  {
    id: "e-dowod",
    name: "e-dowód (warstwa elektroniczna)",
    status: "ACCESS_REQUIRES_AGREEMENT",
    instruction:
      "Podłączenie jako strona ufająca przez węzeł krajowy za zgodą " +
      "ministra, z testami integracyjnymi i warunkami bezpieczeństwa.",
  },
  {
    id: "ceidg",
    name: "CEIDG API v3",
    status: "TOKEN_REQUIRED",
    instruction:
      "Bezpłatny token z Hurtowni Danych CEIDG (dane.biznes.gov.pl, konto " +
      "Biznes.gov.pl + Profil Zaufany); ustaw CEIDG_API_TOKEN. Bez tokenu " +
      "status jest jawnie nieskonfigurowany.",
  },
  {
    id: "krs",
    name: "KRS otwarte API (MS)",
    status: "OPEN_NO_KEY",
    instruction:
      "Publiczne API bez klucza: api-krs.ms.gov.pl, odpis aktualny po " +
      "numerze KRS, rejestr P/S. Nazwiska osób fizycznych są w źródle " +
      "pseudonimizowane.",
  },
] as const;

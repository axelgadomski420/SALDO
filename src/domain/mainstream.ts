/**
 * SALDO MAINSTREAM AUTOMATION — pure domain logic (docs/MAINSTREAM_AUTOMATION.md).
 *
 * The package automates preparation, never legal/financial effect:
 *  - a company takeover proposal is assembled ONLY from real registry
 *    answers (MS open KRS API, GUS BIR, MF VAT white list, CEIDG);
 *    when no registry confirms the entity, there is no proposal —
 *    SALDO never creates an organization "from thin air";
 *  - opening balances post only when Wn = Ma to the grosz;
 *  - the S24-ready wizard prepares data and documents — S24 has no
 *    filing API, so submission stays manual and is never faked;
 *  - counterparty change alerts come only from a diff of two real
 *    KRS extracts; no source answer means no alert, never a guess.
 *
 * Money is integer grosze everywhere; no float touches money.
 */
import { parseKrs, type KrsResult, type WhiteListResult } from "./crm.ts";
import {
  parseKrsRepresentation,
  type CeidgResult,
  type KrsRepresentation,
} from "./legal-intelligence.ts";
import type { GusProfile } from "./crm.ts";

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

const rec = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/* ------------------------- KRS full extract --------------------------- */

export interface KrsPkdEntry {
  readonly code: string | null;
  readonly description: string;
  readonly primary: boolean;
}

export interface KrsFull extends KrsResult {
  readonly representation: KrsRepresentation;
  /** Share capital from dzial1.kapital, in grosze; null when absent. */
  readonly capitalMinor: number | null;
  readonly capitalCurrency: string | null;
  readonly pkd: readonly KrsPkdEntry[];
  readonly register: "P" | "S" | null;
  readonly extractDate: string | null;
  readonly lastEntryDate: string | null;
}

/** Parse a Polish amount string ("5 000,00" / "5000") into grosze. */
export function parseAmountToMinor(value: unknown): number | null {
  const raw =
    typeof value === "number"
      ? String(value)
      : typeof value === "string"
        ? value
        : null;
  if (raw === null) return null;
  const cleaned = raw.replace(/[\s\u00a0]/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [whole, frac = ""] = cleaned.split(".");
  return Number(whole) * 100 + Number((frac + "00").slice(0, 2));
}

function extractCapital(dzial1: Record<string, unknown>): {
  capitalMinor: number | null;
  capitalCurrency: string | null;
} {
  const kapital = rec(dzial1.kapital);
  const wysokosc = kapital.wysokoscKapitaluZakladowego;
  if (typeof wysokosc === "string" || typeof wysokosc === "number") {
    return { capitalMinor: parseAmountToMinor(wysokosc), capitalCurrency: "PLN" };
  }
  const asRec = rec(wysokosc);
  const minor = parseAmountToMinor(asRec.wartosc ?? asRec.kwota);
  return {
    capitalMinor: minor,
    capitalCurrency: str(asRec.waluta) ?? (minor !== null ? "PLN" : null),
  };
}

function extractPkd(dzial3: Record<string, unknown>): KrsPkdEntry[] {
  const out: KrsPkdEntry[] = [];
  const walk = (node: unknown, depth: number): void => {
    if (depth > 4 || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) {
        const itemRec = rec(item);
        const opis = str(itemRec.opis);
        if (opis) {
          const parts = [itemRec.kodDzial, itemRec.kodKlasa, itemRec.kodPodklasa]
            .map((p) => (typeof p === "string" || typeof p === "number" ? String(p) : null))
            .filter(Boolean);
          out.push({
            code: parts.length ? parts.join(".") : null,
            description: opis,
            primary:
              itemRec.przewazajaca === true ||
              itemRec.przewazajaca === "true" ||
              itemRec.przewazajaca === 1,
          });
        } else {
          walk(item, depth + 1);
        }
      }
      return;
    }
    for (const value of Object.values(node as Record<string, unknown>)) {
      walk(value, depth + 1);
    }
  };
  walk(dzial3, 0);
  return out;
}

/**
 * Full KRS extract: base card (parseKrs) + representation + share
 * capital + PKD. Unknown shapes parse to found=false — never invented.
 */
export function parseKrsFull(payload: unknown, register?: "P" | "S"): KrsFull {
  const base = parseKrs(payload);
  const representation = parseKrsRepresentation(payload);
  const root = rec(payload);
  const odpis = rec(root.odpis);
  const dane = rec(odpis.dane);
  const dzial1 = rec(dane.dzial1);
  const dzial3 = rec(dane.dzial3);
  const capital = extractCapital(dzial1);
  return {
    ...base,
    representation,
    capitalMinor: capital.capitalMinor,
    capitalCurrency: capital.capitalCurrency,
    pkd: extractPkd(dzial3),
    register: register ?? null,
    extractDate: representation.extractDate,
    lastEntryDate: representation.lastEntryDate,
  };
}

/* --------------------------- takeover proposal ------------------------ */

export type TakeoverSourceId = "krs" | "gus-bir" | "mf-white-list" | "ceidg";

export interface TakeoverSourceResult {
  readonly source: TakeoverSourceId;
  /** found | not_found | error | not_configured | skipped */
  readonly status: string;
  readonly error: string | null;
  readonly requestId: string | null;
  readonly fetchedAt: string;
}

export interface TakeoverProposed {
  readonly kind: "company" | "jdg" | "ngo";
  readonly legalName: string;
  readonly nip: string | null;
  readonly regon: string | null;
  readonly krs: string | null;
  readonly legalForm: string | null;
  readonly address: string | null;
  readonly postalCode: string | null;
  readonly city: string | null;
  readonly capitalMinor: number | null;
  readonly capitalCurrency: string | null;
  readonly pkd: readonly KrsPkdEntry[];
  readonly representation: {
    readonly bodyName: string | null;
    readonly method: string | null;
    readonly members: readonly { name: string; function: string | null }[];
    readonly prokurenci: readonly { name: string; function: string | null }[];
  } | null;
  readonly vatStatus: string | null;
  readonly ceidgStatus: string | null;
  readonly register: "P" | "S" | null;
}

const NGO_HINTS = ["fundacja", "stowarzyszenie", "związek", "zrzeszenie", "izba"];

/**
 * Assemble the proposed organization from registry answers. Returns
 * null when NO source confirms an entity name — the caller must then
 * fail explicitly instead of creating anything.
 */
export function buildTakeoverProposal(input: {
  krs: KrsFull | null;
  whiteList: WhiteListResult | null;
  gus: GusProfile | null;
  ceidg: CeidgResult | null;
}): { proposed: TakeoverProposed; missing: string[] } | null {
  const { krs, whiteList, gus, ceidg } = input;
  const legalName =
    krs?.name ?? gus?.name ?? whiteList?.name ?? ceidg?.name ?? null;
  if (!legalName) return null;

  const legalForm = krs?.legalForm ?? gus?.legalForm ?? null;
  const haystack = `${legalName} ${legalForm ?? ""}`.toLowerCase();
  const isNgo =
    krs?.register === "S" || NGO_HINTS.some((hint) => haystack.includes(hint));
  const kind: TakeoverProposed["kind"] = ceidg?.found && !krs?.found
    ? "jdg"
    : isNgo
      ? "ngo"
      : "company";

  const proposed: TakeoverProposed = {
    kind,
    legalName,
    nip: krs?.nip ?? gus?.nip ?? whiteList?.nip ?? ceidg?.nip ?? null,
    regon: krs?.regon ?? gus?.regon ?? whiteList?.regon ?? ceidg?.regon ?? null,
    krs: whiteList?.krs ? whiteList.krs.padStart(10, "0") : null,
    legalForm,
    address: krs?.address ?? gus?.address ?? whiteList?.workingAddress ?? null,
    postalCode: krs?.postalCode ?? gus?.postalCode ?? null,
    city: krs?.city ?? gus?.city ?? null,
    capitalMinor: krs?.capitalMinor ?? null,
    capitalCurrency: krs?.capitalCurrency ?? null,
    pkd: krs?.pkd.length
      ? krs.pkd
      : (gus?.pkd ?? []).map((entry) => ({
          code: entry.code,
          description: entry.name ?? "",
          primary: entry.primary,
        })),
    representation: krs?.representation.found
      ? {
          bodyName: krs.representation.bodyName,
          method: krs.representation.representationMethod,
          members: krs.representation.members.map((m) => ({
            name: m.name,
            function: m.role,
          })),
          prokurenci: krs.representation.prokurenci.map((m) => ({
            name: m.name,
            function: m.role,
          })),
        }
      : null,
    vatStatus: whiteList?.found ? whiteList.status : null,
    ceidgStatus: ceidg?.found ? ceidg.status : null,
    register: krs?.register ?? null,
  };

  const missing: string[] = [];
  if (!proposed.regon) missing.push("REGON (brak w odpowiedziach rejestrów)");
  if (kind === "company" && proposed.capitalMinor === null) {
    missing.push("Kapitał zakładowy (odpis KRS go nie zawiera)");
  }
  if (kind !== "jdg" && !proposed.representation) {
    missing.push("Reprezentacja (brak działu 2 odpisu KRS)");
  }
  if (!proposed.address) missing.push("Adres siedziby");
  missing.push("Salda otwarcia (uzupełnia kreator sald otwarcia)");
  missing.push("Historia bankowa i dokumenty (import po przejęciu)");
  return { proposed, missing };
}

/* --------------------------- KRS snapshot diff ------------------------ */

export interface KrsSnapshot {
  readonly name: string | null;
  readonly legalForm: string | null;
  readonly address: string | null;
  readonly postalCode: string | null;
  readonly city: string | null;
  readonly capitalMinor: number | null;
  readonly representationMethod: string | null;
  readonly members: readonly { name: string; function: string | null }[];
  readonly prokurenci: readonly { name: string; function: string | null }[];
  readonly extractDate: string | null;
  readonly lastEntryDate: string | null;
}

export function snapshotFromKrsFull(full: KrsFull): KrsSnapshot {
  return {
    name: full.name,
    legalForm: full.legalForm,
    address: full.address,
    postalCode: full.postalCode,
    city: full.city,
    capitalMinor: full.capitalMinor,
    representationMethod: full.representation.representationMethod,
    members: full.representation.members.map((m) => ({
      name: m.name,
      function: m.role,
    })),
    prokurenci: full.representation.prokurenci.map((m) => ({
      name: m.name,
      function: m.role,
    })),
    extractDate: full.extractDate,
    lastEntryDate: full.lastEntryDate,
  };
}

export interface SnapshotChange {
  readonly field: string;
  readonly label: string;
  readonly before: string | null;
  readonly after: string | null;
}

const membersSignature = (
  members: readonly { name: string; function: string | null }[],
): string =>
  [...members]
    .map((m) => `${m.name} (${m.function ?? "—"})`)
    .sort()
    .join("; ");

/**
 * Diff of two real KRS snapshots. Only fields that actually changed
 * are reported; identical snapshots produce an empty list (no alert).
 */
export function diffKrsSnapshots(
  prev: KrsSnapshot,
  next: KrsSnapshot,
): SnapshotChange[] {
  const changes: SnapshotChange[] = [];
  const compare = (
    field: string,
    label: string,
    before: string | null,
    after: string | null,
  ) => {
    if ((before ?? null) !== (after ?? null)) {
      changes.push({ field, label, before, after });
    }
  };
  compare("name", "Nazwa podmiotu", prev.name, next.name);
  compare("legalForm", "Forma prawna", prev.legalForm, next.legalForm);
  compare("address", "Adres siedziby", prev.address, next.address);
  compare("postalCode", "Kod pocztowy", prev.postalCode, next.postalCode);
  compare("city", "Miejscowość", prev.city, next.city);
  compare(
    "capital",
    "Kapitał zakładowy (gr)",
    prev.capitalMinor === null ? null : String(prev.capitalMinor),
    next.capitalMinor === null ? null : String(next.capitalMinor),
  );
  compare(
    "representationMethod",
    "Sposób reprezentacji",
    prev.representationMethod,
    next.representationMethod,
  );
  compare(
    "members",
    "Skład organu reprezentacji",
    membersSignature(prev.members) || null,
    membersSignature(next.members) || null,
  );
  compare(
    "prokurenci",
    "Prokurenci",
    membersSignature(prev.prokurenci) || null,
    membersSignature(next.prokurenci) || null,
  );
  return changes;
}

/* ---------------------------- opening balance ------------------------- */

export interface OpeningBalanceLineInput {
  readonly accountCode: string;
  readonly side: "debit" | "credit";
  readonly amountMinor: number;
  readonly label?: string | null;
}

export interface OpeningBalanceValidation {
  readonly ok: boolean;
  readonly totalDebitMinor: number;
  readonly totalCreditMinor: number;
  readonly differenceMinor: number;
  readonly errors: readonly string[];
}

/**
 * An opening balance posts only when Wn = Ma to the grosz. A one-sided
 * or unbalanced set is rejected with the exact difference.
 */
export function validateOpeningBalance(
  lines: readonly OpeningBalanceLineInput[],
): OpeningBalanceValidation {
  const errors: string[] = [];
  let totalDebitMinor = 0;
  let totalCreditMinor = 0;
  if (lines.length === 0) errors.push("Dodaj co najmniej jedną linię salda.");
  for (const line of lines) {
    if (!line.accountCode.trim()) errors.push("Linia bez konta.");
    if (!Number.isInteger(line.amountMinor) || line.amountMinor <= 0) {
      errors.push(
        `Kwota linii ${line.accountCode || "?"} musi być dodatnią liczbą groszy.`,
      );
    }
    if (line.side === "debit") totalDebitMinor += line.amountMinor;
    else if (line.side === "credit") totalCreditMinor += line.amountMinor;
    else errors.push("Strona linii musi być Wn albo Ma.");
  }
  if (totalDebitMinor === 0) errors.push("Brak strony Wn.");
  if (totalCreditMinor === 0) errors.push("Brak strony Ma.");
  const differenceMinor = totalDebitMinor - totalCreditMinor;
  if (differenceMinor !== 0 && lines.length > 0) {
    errors.push(
      `Salda się nie bilansują: Wn ${totalDebitMinor} gr ≠ Ma ${totalCreditMinor} gr (różnica ${differenceMinor} gr).`,
    );
  }
  return {
    ok: errors.length === 0,
    totalDebitMinor,
    totalCreditMinor,
    differenceMinor,
    errors,
  };
}

/* --------------------------- S24-ready wizard ------------------------- */

export interface FormationPartner {
  readonly name: string;
  readonly sharesCount: number;
  readonly shareValueMinor: number;
}

export interface FormationData {
  readonly name: string;
  readonly address: string;
  readonly postalCode: string;
  readonly city: string;
  readonly capitalMinor: number | null;
  readonly partners: readonly FormationPartner[];
  readonly pkd: readonly string[];
  readonly representationMethod: string;
  readonly boardMembers: readonly string[];
}

/** Minimum share capital of a sp. z o.o.: 5 000 zł (KSH art. 154 § 1). */
export const MIN_SHARE_CAPITAL_MINOR = 500_000;

export function formationCompleteness(data: FormationData): {
  complete: boolean;
  missing: string[];
} {
  const missing: string[] = [];
  if (!data.name.trim()) missing.push("Nazwa spółki z oznaczeniem „spółka z ograniczoną odpowiedzialnością”");
  if (!data.address.trim() || !data.postalCode.trim() || !data.city.trim()) {
    missing.push("Adres siedziby (ulica, kod pocztowy, miejscowość)");
  }
  if (data.partners.length === 0) missing.push("Co najmniej jeden wspólnik");
  for (const partner of data.partners) {
    if (!partner.name.trim()) missing.push("Imię i nazwisko / nazwa wspólnika");
    if (!Number.isInteger(partner.sharesCount) || partner.sharesCount <= 0) {
      missing.push(`Liczba udziałów wspólnika ${partner.name || "?"}`);
    }
    if (!Number.isInteger(partner.shareValueMinor) || partner.shareValueMinor < 5_000) {
      missing.push(
        `Wartość nominalna udziału wspólnika ${partner.name || "?"} (min. 50 zł — KSH art. 154 § 2)`,
      );
    }
  }
  const computedCapital = data.partners.reduce(
    (sum, p) => sum + p.sharesCount * p.shareValueMinor,
    0,
  );
  const capital = data.capitalMinor ?? (computedCapital > 0 ? computedCapital : null);
  if (capital === null || capital < MIN_SHARE_CAPITAL_MINOR) {
    missing.push("Kapitał zakładowy min. 5 000 zł (KSH art. 154 § 1)");
  } else if (computedCapital > 0 && computedCapital !== capital) {
    missing.push(
      "Kapitał zakładowy nie równa się sumie udziałów wspólników — popraw dane.",
    );
  }
  if (data.pkd.length === 0) missing.push("Przedmiot działalności (kody PKD)");
  if (!data.representationMethod.trim()) missing.push("Sposób reprezentacji");
  if (data.boardMembers.length === 0) missing.push("Skład zarządu");
  return { complete: missing.length === 0, missing };
}

export interface FormationChecklistItem {
  readonly id: string;
  readonly title: string;
  /** Deadline kind per SALDO typing; S24 filing itself has no statutory term. */
  readonly kind: "internal" | "official";
  readonly note: string;
}

export function formationChecklist(): FormationChecklistItem[] {
  return [
    {
      id: "data-complete",
      title: "Uzupełnij dane pod wzorzec S24 w SALDO",
      kind: "internal",
      note: "Wspólnicy, udziały, kapitał, PKD, adres i reprezentacja — komplet sprawdza kreator.",
    },
    {
      id: "accounts",
      title: "Każdy wspólnik zakłada własne konto w S24",
      kind: "official",
      note: "Konta w systemie S24 (ekrs.ms.gov.pl) zakłada każdy wspólnik osobiście; SALDO nie ma dostępu do kont wspólników.",
    },
    {
      id: "signatures",
      title: "Podpisy: profil zaufany albo kwalifikowany podpis elektroniczny każdego wspólnika",
      kind: "official",
      note: "Umowę na wzorcu podpisują wszyscy wspólnicy w S24 własnym podpisem — SALDO nie podpisuje w ich imieniu.",
    },
    {
      id: "filing",
      title: "Złóż wniosek w S24 i opłać wpis oraz ogłoszenie w MSiG",
      kind: "official",
      note: "Opłaty wnosi się przez ePłatności w S24; wysokość podaje system przy składaniu wniosku.",
    },
    {
      id: "after-krs",
      title: "Po wpisie do KRS: NIP/REGON nadawane automatycznie, potem VAT-R (jeśli dotyczy), CRBR i konto firmowe",
      kind: "internal",
      note: "SALDO po wpisie przejmie spółkę kreatorem przejęcia po numerze KRS.",
    },
  ];
}

const moneyPl = (minor: number): string => {
  const whole = String(Math.floor(minor / 100)).replace(
    /\B(?=(\d{3})+(?!\d))/g,
    " ",
  );
  return `${whole} zł ${String(minor % 100).padStart(2, "0")} gr`;
};

/**
 * Draft articles of association — a PREPARATORY document. The binding
 * contract is concluded in S24 on the official template or before a
 * notary; the draft says so on its face and is never presented as the
 * contract itself.
 */
export function renderArticlesDraft(data: FormationData): string {
  const capital =
    data.capitalMinor ??
    data.partners.reduce((sum, p) => sum + p.sharesCount * p.shareValueMinor, 0);
  const partnersText = data.partners
    .map(
      (p, i) =>
        `${i + 1}. ${p.name} — ${p.sharesCount} udziałów o wartości nominalnej ${moneyPl(p.shareValueMinor)} każdy, łącznie ${moneyPl(p.sharesCount * p.shareValueMinor)}.`,
    )
    .join("\n");
  return [
    "PROJEKT UMOWY SPÓŁKI — DOKUMENT PRZYGOTOWAWCZY",
    "",
    "UWAGA: Niniejszy projekt ma charakter wyłącznie przygotowawczy.",
    "Umowa spółki z ograniczoną odpowiedzialnością zawierana jest",
    "w systemie S24 na urzędowym wzorcu umowy albo przed notariuszem",
    "w formie aktu notarialnego. SALDO nie zawiera umowy i nie składa",
    "wniosku rejestrowego — robią to wspólnicy osobiście w S24.",
    "",
    `§ 1. Wspólnicy postanawiają zawiązać spółkę pod firmą: ${data.name || "—"}.`,
    `§ 2. Siedzibą spółki jest ${data.city || "—"}; adres: ${data.address || "—"}, ${data.postalCode || "—"} ${data.city || "—"}.`,
    `§ 3. Przedmiot działalności spółki (PKD): ${data.pkd.join(", ") || "—"}.`,
    `§ 4. Kapitał zakładowy spółki wynosi ${capital > 0 ? moneyPl(capital) : "—"}.`,
    "§ 5. Udziały wspólników:",
    partnersText || "—",
    `§ 6. Zarząd: ${data.boardMembers.join(", ") || "—"}.`,
    `§ 7. Sposób reprezentacji: ${data.representationMethod || "—"}.`,
    "§ 8. Rok obrotowy spółki jest rokiem kalendarzowym.",
    "",
    "Projekt wygenerowany w SALDO na podstawie danych kreatora S24-ready.",
  ].join("\n");
}

/* --------------------------- HR lifecycle ----------------------------- */

export interface HrFlowStep {
  readonly title: string;
  readonly detail: string;
}

export interface HrFlowDeadline {
  readonly title: string;
  readonly kind: "statutory" | "official" | "contractual" | "internal";
  /** Days relative to the flow start date. */
  readonly offsetDays: number;
  readonly source: string;
}

export function hrFlowTemplate(kind: "onboarding" | "offboarding"): {
  steps: HrFlowStep[];
  deadlines: HrFlowDeadline[];
} {
  if (kind === "onboarding") {
    return {
      steps: [
        {
          title: "Umowa o pracę / kontrakt — dane przygotowane w SALDO",
          detail:
            "Warunki zatrudnienia potwierdza się pracownikowi na piśmie najpóźniej w dniu rozpoczęcia pracy. Podpisują strony — SALDO przygotowuje dane, nie podpisuje.",
        },
        {
          title: "Badania lekarskie wstępne (skierowanie i orzeczenie)",
          detail:
            "Pracownik nie może zostać dopuszczony do pracy bez aktualnego orzeczenia lekarskiego (KP art. 229).",
        },
        {
          title: "Szkolenie BHP wstępne",
          detail:
            "Instruktaż ogólny i stanowiskowy przed dopuszczeniem do pracy (KP art. 237³).",
        },
        {
          title: "Zgłoszenie do ZUS (ZUA/ZZA) — dane przygotowawcze",
          detail:
            "Zgłoszenie składa płatnik przez PUE ZUS w terminie 7 dni od powstania obowiązku ubezpieczeń. SALDO przygotowuje dane; zgłoszenie w PUE wykonuje człowiek.",
        },
        {
          title: "PIT-2 i oświadczenia pracownika",
          detail: "Oświadczenia podatkowe i PPK zbiera pracodawca przed pierwszą wypłatą.",
        },
        {
          title: "Konta i dostępy (zadania IT)",
          detail: "Konto w systemach firmy, sprzęt, dostępy wg stanowiska — jako zadania do odhaczenia.",
        },
        {
          title: "Akta osobowe — skompletowanie części A/B",
          detail: "Dokumenty z rekrutacji i zatrudnienia trafiają do akt osobowych pracownika.",
        },
      ],
      deadlines: [
        {
          title: "Zgłoszenie ZUS ZUA/ZZA (przez PUE — ręcznie)",
          kind: "statutory",
          offsetDays: 7,
          source: "Ustawa o systemie ubezpieczeń społecznych, art. 36 ust. 2 (7 dni od powstania obowiązku).",
        },
        {
          title: "Badania lekarskie i szkolenie BHP — przed dopuszczeniem do pracy",
          kind: "statutory",
          offsetDays: 0,
          source: "Kodeks pracy art. 229 § 4 i art. 237³ § 2.",
        },
      ],
    };
  }
  return {
    steps: [
      {
        title: "Rozwiązanie umowy — dokument i tryb przygotowane",
        detail:
          "Oświadczenie o rozwiązaniu umowy doręcza się drugiej stronie; SALDO przygotowuje dane, nie doręcza.",
      },
      {
        title: "Świadectwo pracy — dokument do wydania w dniu ustania zatrudnienia",
        detail:
          "Pracodawca wydaje świadectwo pracy w dniu, w którym następuje ustanie stosunku pracy (KP art. 97 § 1).",
      },
      {
        title: "Wyrejestrowanie z ZUS (ZWUA) — dane przygotowawcze",
        detail:
          "Wyrejestrowanie składa płatnik przez PUE ZUS w terminie 7 dni od ustania tytułu ubezpieczenia. SALDO przygotowuje dane; zgłoszenie wykonuje człowiek.",
      },
      {
        title: "Rozliczenie sprzętu i odebranie dostępów",
        detail: "Zwrot sprzętu, dezaktywacja kont i dostępów — zadania do odhaczenia.",
      },
      {
        title: "Ekwiwalent za urlop i ostatnia wypłata",
        detail: "Niewykorzystany urlop rozlicza lista płac w miesiącu ustania zatrudnienia.",
      },
      {
        title: "PIT-11 za rok ustania zatrudnienia",
        detail: "Informację PIT-11 przekazuje się pracownikowi i urzędowi skarbowemu w terminach rocznych.",
      },
    ],
    deadlines: [
      {
        title: "Wydanie świadectwa pracy",
        kind: "statutory",
        offsetDays: 0,
        source: "Kodeks pracy art. 97 § 1 (w dniu ustania stosunku pracy).",
      },
      {
        title: "Wyrejestrowanie ZUS ZWUA (przez PUE — ręcznie)",
        kind: "statutory",
        offsetDays: 7,
        source: "Ustawa o systemie ubezpieczeń społecznych, art. 36 ust. 2 (7 dni od wygaśnięcia tytułu).",
      },
    ],
  };
}

/* ----------------------- office document chasing ---------------------- */

export type OfficeDocItemKind =
  | "bank-statement"
  | "purchase-invoices"
  | "sales-invoices"
  | "documents";

export interface OfficeDocCounts {
  readonly bankTransactions: number;
  readonly purchaseInvoices: number;
  readonly salesInvoices: number;
  readonly documents: number;
}

/** Missing items are derived ONLY from real counts in the client org. */
export function missingDocumentItems(
  counts: OfficeDocCounts,
): OfficeDocItemKind[] {
  const missing: OfficeDocItemKind[] = [];
  if (counts.bankTransactions === 0) missing.push("bank-statement");
  if (counts.purchaseInvoices === 0) missing.push("purchase-invoices");
  if (counts.salesInvoices === 0) missing.push("sales-invoices");
  if (counts.documents === 0) missing.push("documents");
  return missing;
}

export const OFFICE_DOC_ITEM_LABELS: Record<OfficeDocItemKind, string> = {
  "bank-statement": "Wyciąg bankowy za miesiąc",
  "purchase-invoices": "Faktury kosztowe za miesiąc",
  "sales-invoices": "Faktury sprzedażowe za miesiąc",
  documents: "Dokumenty księgowe za miesiąc",
};

/** Escalation: 0 = none, 1 = after 2nd reminder, 2 = after 3rd + a week. */
export function escalationFor(
  reminderCount: number,
  daysSinceFirstReminder: number | null,
): number {
  if (reminderCount >= 3 && (daysSinceFirstReminder ?? 0) >= 7) return 2;
  if (reminderCount >= 2) return 1;
  return 0;
}

export function reminderDraftText(input: {
  clientName: string;
  period: string;
  items: readonly string[];
  escalationLevel: number;
}): string {
  const intro =
    input.escalationLevel >= 2
      ? "To już kolejne przypomnienie — bez dokumentów nie zamkniemy miesiąca w terminie."
      : "Przypominamy o dokumentach potrzebnych do rozliczenia miesiąca.";
  return [
    `Dzień dobry,`,
    "",
    `${intro} Dla organizacji ${input.clientName} za okres ${input.period} brakuje:`,
    ...input.items.map((item) => `- ${item}`),
    "",
    "Prosimy o uzupełnienie dokumentów w SALDO albo przekazanie ich ustaloną drogą.",
    "Wiadomość przygotowana automatycznie w SALDO; wysyłka następuje przez skonfigurowany kanał biura.",
  ].join("\n");
}

/* --------------------------- annual PIT prefill ----------------------- */

export interface AnnualPitGapInput {
  readonly attachedNow: number;
  readonly totalSources: number;
  readonly unconfirmedSources: number;
  readonly documentsWithoutText: number;
  readonly reliefsCount: number;
}

/**
 * Gaps of a pre-filled annual PIT: everything the user still has to
 * verify or add before the return can be treated as complete. A
 * pre-filled return with gaps is a draft, never a finished filing.
 */
export function annualPitGaps(input: AnnualPitGapInput): string[] {
  const gaps: string[] = [];
  if (input.totalSources === 0) {
    gaps.push(
      "Brak źródeł dochodu — SALDO nie znalazło żadnego PIT-11 ani wpisanego źródła za ten rok.",
    );
  }
  if (input.unconfirmedSources > 0) {
    gaps.push(
      `${input.unconfirmedSources} źródeł z PIT-11 czeka na potwierdzenie — odczyt z dokumentu wymaga weryfikacji człowieka.`,
    );
  }
  if (input.documentsWithoutText > 0) {
    gaps.push(
      `${input.documentsWithoutText} dokumentów nie ma odczytanego tekstu — uruchom ekstrakcję albo wpisz PIT-11 ręcznie.`,
    );
  }
  if (input.reliefsCount === 0) {
    gaps.push(
      "Brak ulg — sprawdź ulgę na dzieci, internetową i inne, zanim zatwierdzisz rozliczenie.",
    );
  }
  gaps.push(
    "Wstępnie wypełnione rozliczenie wymaga weryfikacji i zatwierdzenia; złożenie do urzędu odbywa się poza SALDO (e-Urząd Skarbowy / Twój e-PIT).",
  );
  return gaps;
}

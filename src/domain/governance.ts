/**
 * SALDO GOVERNANCE — COMPANY (sp. z o.o.) i FOUNDATION (fundacja).
 * Deterministic rules only: quorum/majority from the company
 * agreement or statute as entered by the user, term expiry,
 * statutory/official deadline calendar, foundation activity
 * separation from posted journal lines. Legal sources and the
 * honest limits (no statutory deadline for the foundation annual
 * report, CRBR/KRS filing is manual) live in docs/GOVERNANCE.md.
 * Amounts are integer minor units (grosze).
 */

export type GovernanceBodyKind =
  | "shareholders"
  | "board"
  | "supervisory_board"
  | "foundation_board"
  | "foundation_council"
  | "audit_committee"
  | "founder"
  | "beneficiaries_assembly"
  | "other";

export const GOVERNANCE_BODY_LABELS_PL: Record<GovernanceBodyKind, string> = {
  shareholders: "Zgromadzenie wspólników",
  board: "Zarząd",
  supervisory_board: "Rada nadzorcza",
  foundation_board: "Zarząd fundacji",
  foundation_council: "Rada fundacji",
  audit_committee: "Komisja rewizyjna",
  founder: "Fundator",
  beneficiaries_assembly: "Zgromadzenie beneficjentów",
  other: "Inny organ",
};

export type ResolutionSubjectKind =
  | "financial_statement"
  | "profit_distribution"
  | "discharge"
  | "board_change"
  | "supervisory_change"
  | "statute_change"
  | "capital_change"
  | "shareholder_loan"
  | "annual_report"
  | "representation"
  | "benefit_decision"
  | "family_audit"
  | "other";

export const RESOLUTION_SUBJECT_LABELS_PL: Record<ResolutionSubjectKind, string> = {
  financial_statement: "Zatwierdzenie sprawozdania finansowego",
  profit_distribution: "Podział zysku / pokrycie straty",
  discharge: "Absolutorium",
  board_change: "Zmiana zarządu",
  supervisory_change: "Zmiana rady nadzorczej",
  statute_change: "Zmiana umowy spółki / statutu",
  capital_change: "Zmiana kapitału zakładowego",
  shareholder_loan: "Pożyczka wspólnika",
  annual_report: "Sprawozdanie roczne fundacji",
  representation: "Reprezentacja",
  benefit_decision: "Świadczenie na rzecz beneficjenta fundacji rodzinnej",
  family_audit: "Audyt fundacji rodzinnej",
  other: "Inna uchwała",
};

/** Subjects whose adoption normally requires a KRS filing. */
export const KRS_FILING_SUBJECTS: readonly ResolutionSubjectKind[] = [
  "board_change",
  "supervisory_change",
  "statute_change",
  "capital_change",
  "representation",
];

/** Subjects that may change beneficial owners (CRBR reminder). */
export const CRBR_SUBJECTS: readonly ResolutionSubjectKind[] = [
  "capital_change",
  "board_change",
];

export interface VoteInput {
  readonly votesFor: number;
  readonly votesAgainst: number;
  readonly votesAbstain: number;
  /** Votes entitled to vote; null when unknown (quorum unverifiable). */
  readonly totalVotes: number | null;
  /** Quorum from agreement/statute in bps; null = no known quorum. */
  readonly quorumBps: number | null;
  /** Majority of votes cast in bps; 5000 = absolute majority (>50%). */
  readonly majorityBps: number;
}

export interface VoteResult {
  readonly votesCast: number;
  readonly presentVotes: number;
  /** null when quorum cannot be verified from entered data. */
  readonly quorumMet: boolean | null;
  readonly quorumRequiredVotes: number | null;
  readonly majorityMet: boolean;
  readonly adopted: boolean;
  readonly detailPl: string;
}

/**
 * Quorum and majority, grosz-exact integer arithmetic.
 * Votes cast = for + against (abstentions are present but not cast,
 * art. 245 KSH absolute majority of votes cast). Majority at
 * majorityBps=5000 means strictly more than half; a higher
 * qualified majority (e.g. 6667 for 2/3) means at least that share.
 */
export function evaluateVote(input: VoteInput): VoteResult {
  const votesCast = input.votesFor + input.votesAgainst;
  const presentVotes = votesCast + input.votesAbstain;
  let quorumMet: boolean | null = null;
  let quorumRequiredVotes: number | null = null;
  if (input.quorumBps !== null && input.totalVotes !== null && input.totalVotes > 0) {
    quorumRequiredVotes = Math.ceil((input.totalVotes * input.quorumBps) / 10000);
    quorumMet = presentVotes >= quorumRequiredVotes;
  }
  const majorityMet =
    votesCast > 0 &&
    (input.majorityBps <= 5000
      ? input.votesFor * 10000 > votesCast * input.majorityBps
      : input.votesFor * 10000 >= votesCast * input.majorityBps);
  const adopted = majorityMet && quorumMet !== false;
  const detailPl =
    quorumMet === false
      ? `Brak kworum: obecnych ${presentVotes} z wymaganych ${quorumRequiredVotes} głosów.`
      : quorumMet === null
        ? "Kworum niezweryfikowane: brak wymogu kworum albo liczby głosów uprawnionych w danych umowy spółki/statutu."
        : `Kworum spełnione: obecnych ${presentVotes} z wymaganych ${quorumRequiredVotes} głosów.`;
  return { votesCast, presentVotes, quorumMet, quorumRequiredVotes, majorityMet, adopted, detailPl };
}

export interface ShareholderInput {
  readonly name: string;
  readonly sharesCount: number;
  readonly shareValueMinor: number;
  readonly votesPerShare: number;
  readonly status: string;
}

export interface ShareCapitalSummary {
  readonly totalShares: number;
  readonly totalVotes: number;
  readonly capitalMinor: number;
  readonly shareholders: readonly {
    name: string;
    sharesCount: number;
    votes: number;
    capitalMinor: number;
    shareBps: number;
    /** >25% of shares/votes: potential beneficial owner (AML). */
    potentialBeneficialOwner: boolean;
  }[];
  /** Declared share capital vs sum of shares; null when undeclared. */
  readonly declaredCapitalMinor: number | null;
  readonly capitalMatchesDeclared: boolean | null;
}

export function summarizeShareCapital(
  shareholders: readonly ShareholderInput[],
  declaredCapitalMinor: number | null,
): ShareCapitalSummary {
  const active = shareholders.filter((s) => s.status === "active");
  const totalShares = active.reduce((sum, s) => sum + s.sharesCount, 0);
  const totalVotes = active.reduce(
    (sum, s) => sum + s.sharesCount * s.votesPerShare, 0);
  const capitalMinor = active.reduce(
    (sum, s) => sum + s.sharesCount * s.shareValueMinor, 0);
  return {
    totalShares,
    totalVotes,
    capitalMinor,
    shareholders: active.map((s) => {
      const votes = s.sharesCount * s.votesPerShare;
      const shareBps = totalShares > 0
        ? Math.round((s.sharesCount * 10000) / totalShares) : 0;
      const voteBps = totalVotes > 0
        ? Math.round((votes * 10000) / totalVotes) : 0;
      return {
        name: s.name,
        sharesCount: s.sharesCount,
        votes,
        capitalMinor: s.sharesCount * s.shareValueMinor,
        shareBps,
        potentialBeneficialOwner: shareBps > 2500 || voteBps > 2500,
      };
    }),
    declaredCapitalMinor,
    capitalMatchesDeclared:
      declaredCapitalMinor === null ? null : declaredCapitalMinor === capitalMinor,
  };
}

export interface MemberTermInput {
  readonly id: string;
  readonly personName: string;
  readonly bodyKind: string;
  readonly role: string;
  readonly termStart: string;
  readonly termEnd: string | null;
  readonly status: string;
}

export interface TermAlert {
  readonly memberId: string;
  readonly personName: string;
  readonly bodyKind: string;
  readonly termEnd: string;
  readonly daysLeft: number;
  readonly kind: "expiring" | "expired";
  readonly detailPl: string;
}

function dayMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

/** Terms expiring within 90 days or already expired (active only). */
export function termAlerts(
  members: readonly MemberTermInput[],
  asOf: string,
  withinDays = 90,
): TermAlert[] {
  const alerts: TermAlert[] = [];
  for (const member of members) {
    if (member.status !== "active" || !member.termEnd) continue;
    const daysLeft = Math.round((dayMs(member.termEnd) - dayMs(asOf)) / 86400000);
    if (daysLeft > withinDays) continue;
    alerts.push({
      memberId: member.id,
      personName: member.personName,
      bodyKind: member.bodyKind,
      termEnd: member.termEnd,
      daysLeft,
      kind: daysLeft < 0 ? "expired" : "expiring",
      detailPl: daysLeft < 0
        ? `Kadencja ${member.personName} (${member.role}) wygasła ${member.termEnd}; mandat i reprezentacja wymagają weryfikacji.`
        : `Kadencja ${member.personName} (${member.role}) kończy się ${member.termEnd} (za ${daysLeft} dni).`,
    });
  }
  return alerts.sort((a, b) => a.daysLeft - b.daysLeft);
}

/* ---------------- Deadline calendar ---------------- */

export type GovernanceDeadlineKind = "statutory" | "official" | "contractual" | "internal";

export interface GovernanceObligationDraft {
  readonly kind: string;
  readonly title: string;
  readonly dueDate: string;
  readonly deadlineKind: GovernanceDeadlineKind;
  readonly legalBasis: string;
  readonly fiscalYear: number;
  readonly dedupeKey: string;
}

function addMonths(date: Date, months: number): Date {
  const result = new Date(Date.UTC(
    date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(
    result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return result;
}

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Fiscal year end date for the fiscal year labelled by its end year. */
export function fiscalYearEnd(
  fiscalYear: number,
  endMonth: number,
  endDay: number,
): string {
  const lastDay = new Date(Date.UTC(fiscalYear, endMonth, 0)).getUTCDate();
  return iso(new Date(Date.UTC(fiscalYear, endMonth - 1, Math.min(endDay, lastDay))));
}

/**
 * COMPANY annual calendar for one fiscal year:
 * - financial statement prepared within 3 months of balance date
 *   (art. 52 ust. 1 ustawy o rachunkowości),
 * - ordinary shareholders' meeting / approval within 6 months
 *   (art. 231 § 1 KSH, art. 53 ust. 1 ustawy o rachunkowości),
 * - filing with the court register within 15 days of approval
 *   (art. 69 ust. 1); the calendar entry uses the latest approval
 *   date + 15 days and says so — the real deadline runs from the
 *   actual approval resolution (created then as its own obligation).
 */
export function companyAnnualObligations(
  fiscalYear: number,
  endMonth = 12,
  endDay = 31,
): GovernanceObligationDraft[] {
  const end = new Date(`${fiscalYearEnd(fiscalYear, endMonth, endDay)}T00:00:00Z`);
  const prepare = addMonths(end, 3);
  const approve = addMonths(end, 6);
  const fileLatest = new Date(approve.getTime() + 15 * 86400000);
  return [
    {
      kind: "financial_statement_prepare",
      title: `Sporządzenie sprawozdania finansowego za ${fiscalYear} r.`,
      dueDate: iso(prepare),
      deadlineKind: "statutory",
      legalBasis: "art. 52 ust. 1 ustawy o rachunkowości (3 miesiące od dnia bilansowego)",
      fiscalYear,
      dedupeKey: `gov:company:fs-prepare:${fiscalYear}`,
    },
    {
      kind: "ordinary_meeting",
      title: `Zwyczajne zgromadzenie wspólników za ${fiscalYear} r. (zatwierdzenie sprawozdania, podział zysku/pokrycie straty, absolutorium)`,
      dueDate: iso(approve),
      deadlineKind: "statutory",
      legalBasis: "art. 231 § 1 KSH i art. 53 ust. 1 ustawy o rachunkowości (6 miesięcy po upływie roku obrotowego)",
      fiscalYear,
      dedupeKey: `gov:company:ordinary-meeting:${fiscalYear}`,
    },
    {
      kind: "financial_statement_file_krs",
      title: `Złożenie sprawozdania finansowego za ${fiscalYear} r. do rejestru sądowego (15 dni od zatwierdzenia; data graniczna przy zatwierdzeniu w ostatnim dniu)`,
      dueDate: iso(fileLatest),
      deadlineKind: "statutory",
      legalBasis: "art. 69 ust. 1 ustawy o rachunkowości (15 dni od zatwierdzenia)",
      fiscalYear,
      dedupeKey: `gov:company:fs-file-krs:${fiscalYear}`,
    },
  ];
}

/**
 * FOUNDATION annual calendar. The annual activity report to the
 * supervising minister (art. 12 ust. 2 ustawy o fundacjach) has NO
 * statutory deadline — the act says "corocznie"; ministries
 * indicate the end of the following calendar year, so the entry is
 * typed 'official', never 'statutory'. OPP foundations publish in
 * the NIW database by 15 July (art. 23 ust. 6 ustawy o działalności
 * pożytku publicznego) and are then exempt from the minister report
 * (art. 12 ust. 2a ustawy o fundacjach).
 */
export function foundationAnnualObligations(
  fiscalYear: number,
  oppStatus: string,
  supervisingMinister: string | null,
): GovernanceObligationDraft[] {
  const drafts: GovernanceObligationDraft[] = [
    {
      kind: "financial_statement_prepare",
      title: `Sporządzenie sprawozdania finansowego fundacji za ${fiscalYear} r.`,
      dueDate: `${fiscalYear + 1}-03-31`,
      deadlineKind: "statutory",
      legalBasis: "art. 52 ust. 1 ustawy o rachunkowości (3 miesiące od dnia bilansowego)",
      fiscalYear,
      dedupeKey: `gov:foundation:fs-prepare:${fiscalYear}`,
    },
    {
      kind: "financial_statement_approve",
      title: `Zatwierdzenie sprawozdania finansowego fundacji za ${fiscalYear} r. przez organ statutowy`,
      dueDate: `${fiscalYear + 1}-06-30`,
      deadlineKind: "statutory",
      legalBasis: "art. 53 ust. 1 ustawy o rachunkowości (6 miesięcy od dnia bilansowego)",
      fiscalYear,
      dedupeKey: `gov:foundation:fs-approve:${fiscalYear}`,
    },
  ];
  if (oppStatus === "opp") {
    drafts.push({
      kind: "opp_report",
      title: `Publikacja sprawozdania merytorycznego i finansowego OPP za ${fiscalYear} r. w bazie NIW (warunek wykazu 1,5%)`,
      dueDate: `${fiscalYear + 1}-07-15`,
      deadlineKind: "statutory",
      legalBasis: "art. 23 ust. 6 ustawy o działalności pożytku publicznego i o wolontariacie; zwolnienie ze sprawozdania do ministra: art. 12 ust. 2a ustawy o fundacjach",
      fiscalYear,
      dedupeKey: `gov:foundation:opp-report:${fiscalYear}`,
    });
  } else {
    drafts.push({
      kind: "foundation_annual_report",
      title: `Sprawozdanie roczne fundacji za ${fiscalYear} r. do ministra właściwego${supervisingMinister ? ` (${supervisingMinister})` : ""} i udostępnienie publiczne`,
      dueDate: `${fiscalYear + 1}-12-31`,
      deadlineKind: "official",
      legalBasis: "art. 12 ust. 2 i 3 ustawy o fundacjach (corocznie; ustawa nie określa terminu — ministerstwa wskazują koniec roku następnego)",
      fiscalYear,
      dedupeKey: `gov:foundation:annual-report:${fiscalYear}`,
    });
  }
  return drafts;
}

/** KRS change filing reminder from a resolution (7 days, art. 22 ustawy o KRS). */
export function krsChangeObligation(
  resolutionNumber: string,
  adoptedDate: string,
): GovernanceObligationDraft {
  const due = new Date(dayMs(adoptedDate) + 7 * 86400000);
  return {
    kind: "krs_change",
    title: `Zgłoszenie zmiany do KRS po uchwale ${resolutionNumber} (ręcznie, przez Portal Rejestrów Sądowych)`,
    dueDate: iso(due),
    deadlineKind: "statutory",
    legalBasis: "art. 22 ustawy o Krajowym Rejestrze Sądowym (7 dni od zdarzenia)",
    fiscalYear: Number(adoptedDate.slice(0, 4)),
    dedupeKey: `gov:krs-change:${resolutionNumber}:${adoptedDate}`,
  };
}

/** CRBR update reminder (14 days from the change, art. 60 ustawy AML). */
export function crbrObligation(
  resolutionNumber: string,
  adoptedDate: string,
): GovernanceObligationDraft {
  const due = new Date(dayMs(adoptedDate) + 14 * 86400000);
  return {
    kind: "crbr_update",
    title: `Aktualizacja CRBR po uchwale ${resolutionNumber} (ręcznie, wyłącznie osoba uprawniona do reprezentacji)`,
    dueDate: iso(due),
    deadlineKind: "statutory",
    legalBasis: "art. 60–61 ustawy o przeciwdziałaniu praniu pieniędzy (14 dni od zmiany; zgłoszenie tylko przez reprezentanta)",
    fiscalYear: Number(adoptedDate.slice(0, 4)),
    dedupeKey: `gov:crbr:${resolutionNumber}:${adoptedDate}`,
  };
}

/** Financial-statement KRS filing from the actual approval date (+15 days). */
export function fsFileObligation(
  fiscalYear: number,
  approvedDate: string,
): GovernanceObligationDraft {
  const due = new Date(dayMs(approvedDate) + 15 * 86400000);
  return {
    kind: "financial_statement_file_krs",
    title: `Złożenie zatwierdzonego sprawozdania finansowego za ${fiscalYear} r. do rejestru sądowego`,
    dueDate: iso(due),
    deadlineKind: "statutory",
    legalBasis: "art. 69 ust. 1 ustawy o rachunkowości (15 dni od zatwierdzenia)",
    fiscalYear,
    dedupeKey: `gov:company:fs-file-krs:${fiscalYear}`,
  };
}

/* ---------------- People model: firms, collaborators, CRBR -------- */

/** Podmioty obsługi organizacji (kancelaria podatkowa itd.). */
export type ServiceFirmKind =
  | "tax_office" | "accounting_office" | "law_firm" | "other";

export const SERVICE_FIRM_KIND_LABELS_PL: Record<ServiceFirmKind, string> = {
  tax_office: "Kancelaria podatkowa",
  accounting_office: "Biuro rachunkowe",
  law_firm: "Kancelaria prawna",
  other: "Inny podmiot obsługi",
};

/** Osoby współpracujące spoza organów. */
export type OrgPersonKind =
  | "prokurent" | "pelnomocnik" | "accountant" | "employee"
  | "contractor_b2b" | "other";

export const ORG_PERSON_KIND_LABELS_PL: Record<OrgPersonKind, string> = {
  prokurent: "Prokurent",
  pelnomocnik: "Pełnomocnik",
  accountant: "Księgowa / księgowy (osoba)",
  employee: "Pracownik (bez konta systemowego)",
  contractor_b2b: "Współpracownik B2B",
  other: "Inna osoba współpracująca",
};

/**
 * Opisowy poziom dostępu osoby współpracującej. To informacja
 * domenowa o uzgodnionym zakresie współpracy — NIE uprawnienie
 * systemowe; dostęp do SALDO nadaje wyłącznie membership z rolą.
 */
export type OrgPersonAccessLevel = "none" | "view" | "entry" | "approve";

export const ORG_PERSON_ACCESS_LABELS_PL: Record<OrgPersonAccessLevel, string> = {
  none: "brak dostępu",
  view: "podgląd",
  entry: "wprowadzanie",
  approve: "akceptacja",
};

export type BeneficialOwnerCrbrStatus = "unknown" | "pending" | "filed";

export const BENEFICIAL_OWNER_CRBR_LABELS_PL:
  Record<BeneficialOwnerCrbrStatus, string> = {
    unknown: "status CRBR nieznany",
    pending: "zgłoszenie CRBR do wykonania",
    filed: "zgłoszono do CRBR",
  };

/**
 * CRBR obligation for a beneficial-owner record: statutory 14 days
 * from the event (art. 60 ustawy AML), deduped per owner record so
 * repeated edits refresh the same open obligation instead of piling
 * up duplicates. Filing itself is manual — only a person authorised
 * to represent the entity may file; SALDO only tracks the deadline.
 */
export function beneficialOwnerCrbrObligation(
  ownerRecordId: string,
  personName: string,
  eventDate: string,
): GovernanceObligationDraft {
  const due = new Date(dayMs(eventDate) + 14 * 86400000);
  return {
    kind: "crbr_update",
    title: `Zgłoszenie/aktualizacja CRBR: beneficjent rzeczywisty ${personName} (ręcznie, wyłącznie osoba uprawniona do reprezentacji)`,
    dueDate: iso(due),
    deadlineKind: "statutory",
    legalBasis: "art. 60–61 ustawy o przeciwdziałaniu praniu pieniędzy oraz finansowaniu terroryzmu (14 dni od zdarzenia; zgłoszenie tylko przez reprezentanta)",
    fiscalYear: Number(eventDate.slice(0, 4)),
    dedupeKey: `gov:crbr-owner:${ownerRecordId}`,
  };
}

/* ------------- KRS board import planner (pure, testable) ----------- */

export interface KrsBoardMemberInput {
  readonly name: string;
  readonly role: string | null;
  readonly suspended?: boolean;
}

export interface ExistingBodyMember {
  readonly id: string;
  readonly personName: string;
  readonly role: string;
  readonly source: string;
  readonly status: string;
  readonly termStart?: string;
}

export interface KrsBoardImportPlan {
  /** New governance_members rows to insert with source='krs'. */
  readonly insert: readonly { personName: string; role: string }[];
  /** Existing source='krs' rows whose role changed in the extract. */
  readonly updateRole: readonly { id: string; role: string }[];
  /** Active source='krs' rows absent from the extract — to be ended. */
  readonly end: readonly { id: string; personName: string; termStart: string | null }[];
  /**
   * Extract members matching a manual/resolution record: the manual
   * record wins and is never overwritten by the import.
   */
  readonly skippedManual: readonly string[];
  /** Extract entries skipped (suspended in KRS or blank name). */
  readonly skippedExtract: readonly string[];
}

const normalizePersonName = (name: string): string =>
  name.trim().toLocaleLowerCase("pl-PL").replace(/\s+/g, " ");

/**
 * Diff a KRS representation (board composition) against the existing
 * governance_members of ONE body. Rules:
 *  - records with source != 'krs' (manual/resolution) are never
 *    touched; an extract entry matching one is reported, not applied;
 *  - source='krs' members missing from the extract are ended;
 *  - source='krs' members present with a different role are updated;
 *  - suspended members from the extract are not imported.
 */
export function planKrsBoardImport(
  extractMembers: readonly KrsBoardMemberInput[],
  existing: readonly ExistingBodyMember[],
): KrsBoardImportPlan {
  const active = existing.filter((m) => m.status === "active");
  const byName = new Map<string, ExistingBodyMember>();
  for (const member of active) {
    byName.set(normalizePersonName(member.personName), member);
  }
  const insert: { personName: string; role: string }[] = [];
  const updateRole: { id: string; role: string }[] = [];
  const skippedManual: string[] = [];
  const skippedExtract: string[] = [];
  const seen = new Set<string>();
  for (const entry of extractMembers) {
    const name = entry.name.trim();
    if (!name) continue;
    if (entry.suspended) {
      skippedExtract.push(name);
      continue;
    }
    const key = normalizePersonName(name);
    seen.add(key);
    const role = (entry.role ?? "").trim() || "member";
    const current = byName.get(key);
    if (!current) {
      insert.push({ personName: name, role });
    } else if (current.source !== "krs") {
      skippedManual.push(name);
    } else if (current.role !== role) {
      updateRole.push({ id: current.id, role });
    }
  }
  const end = active
    .filter((m) => m.source === "krs" && !seen.has(normalizePersonName(m.personName)))
    .map((m) => ({ id: m.id, personName: m.personName, termStart: m.termStart ?? null }));
  return { insert, updateRole, end, skippedManual, skippedExtract };
}

/* ---------------- Foundation activity separation ---------------- */

export type FoundationActivityKind = "unpaid" | "paid" | "business";

export const FOUNDATION_ACTIVITY_LABELS_PL: Record<FoundationActivityKind, string> = {
  unpaid: "Działalność statutowa nieodpłatna",
  paid: "Działalność statutowa odpłatna",
  business: "Działalność gospodarcza",
};

export interface ActivityLineInput {
  readonly accountCode: string;
  readonly debitMinor: number;
  readonly creditMinor: number;
}

export interface ActivitySummary {
  readonly byKind: readonly {
    kind: FoundationActivityKind;
    labelPl: string;
    revenueMinor: number;
    costMinor: number;
    resultMinor: number;
    accountCodes: readonly string[];
  }[];
  /** Revenue/cost accounts with posted lines but no activity mapping. */
  readonly unmappedAccountCodes: readonly string[];
  readonly mappedAccountCount: number;
}

/**
 * Separation check from posted journal lines: revenue accounts
 * (team 7) credit−debit, cost accounts (teams 4/5) debit−credit,
 * grouped by the account→activity mapping. Unmapped revenue/cost
 * accounts with turnover are reported, never silently assigned.
 */
export function summarizeFoundationActivity(
  lines: readonly ActivityLineInput[],
  mapping: ReadonlyMap<string, FoundationActivityKind>,
): ActivitySummary {
  const kinds: FoundationActivityKind[] = ["unpaid", "paid", "business"];
  const totals = new Map(kinds.map((kind) => [kind, {
    revenueMinor: 0, costMinor: 0, accountCodes: new Set<string>(),
  }]));
  const unmapped = new Set<string>();
  for (const line of lines) {
    const team = line.accountCode.charAt(0);
    const isRevenue = team === "7";
    const isCost = team === "4" || team === "5";
    if (!isRevenue && !isCost) continue;
    const kind = mapping.get(line.accountCode);
    if (!kind) {
      if (line.debitMinor + line.creditMinor > 0) unmapped.add(line.accountCode);
      continue;
    }
    const bucket = totals.get(kind) as {
      revenueMinor: number; costMinor: number; accountCodes: Set<string>;
    };
    bucket.accountCodes.add(line.accountCode);
    if (isRevenue) bucket.revenueMinor += line.creditMinor - line.debitMinor;
    else bucket.costMinor += line.debitMinor - line.creditMinor;
  }
  return {
    byKind: kinds.map((kind) => {
      const bucket = totals.get(kind) as {
        revenueMinor: number; costMinor: number; accountCodes: Set<string>;
      };
      return {
        kind,
        labelPl: FOUNDATION_ACTIVITY_LABELS_PL[kind],
        revenueMinor: bucket.revenueMinor,
        costMinor: bucket.costMinor,
        resultMinor: bucket.revenueMinor - bucket.costMinor,
        accountCodes: [...bucket.accountCodes].sort(),
      };
    }),
    unmappedAccountCodes: [...unmapped].sort(),
    mappedAccountCount: mapping.size,
  };
}

/* ---------------- Volunteers ---------------- */

export interface VolunteerInput {
  readonly id: string;
  readonly fullName: string;
  readonly startDate: string;
  readonly endDate: string | null;
  readonly writtenAgreement: boolean;
  readonly status: string;
}

/**
 * Written agreement required when the engagement lasts longer than
 * 30 days (art. 44 ust. 4 ustawy o działalności pożytku
 * publicznego i o wolontariacie); open-ended counts as longer.
 */
export function volunteerNeedsWrittenAgreement(
  volunteer: VolunteerInput,
  asOf: string,
): boolean {
  if (volunteer.status !== "active" || volunteer.writtenAgreement) return false;
  const end = volunteer.endDate ?? asOf;
  const days = Math.round((dayMs(end) - dayMs(volunteer.startDate)) / 86400000);
  return volunteer.endDate === null ? days > 30 : days > 30;
}

/**
 * SALDO FOUNDATION — podtypy organizacji pozarządowych i fundacja rodzinna.
 *
 * Profil FOUNDATION pozostaje JEDEN (cena bez zmian); podtyp organizacji
 * (fundacja zwykła, fundacja rodzinna, stowarzyszenie rejestrowe,
 * stowarzyszenie zwykłe, cecha OPP) zmienia reguły, ekrany i obowiązki.
 *
 * Reguły podatkowe fundacji rodzinnej kodowane WYŁĄCZNIE ze źródłem:
 *  - zwolnienie podmiotowe CIT: art. 6 ust. 1 pkt 25 ustawy o CIT,
 *    z wyjątkami art. 6 ust. 6 (art. 24b i 24q) i ust. 7 (działalność
 *    poza art. 5 ustawy o fundacji rodzinnej → art. 24r, stawka 25%);
 *  - CIT od świadczeń, mienia przy rozwiązaniu i ukrytych zysków:
 *    art. 24q ust. 1 ustawy o CIT — 15% wartości świadczenia; wpłata do
 *    20. dnia następnego miesiąca (art. 24q ust. 6), deklaracja art. 24s;
 *  - PIT beneficjenta: zwolnienie art. 21 ust. 1 pkt 157 ustawy o PIT
 *    (fundator i „grupa zero") w części odpowiadającej proporcji mienia
 *    z art. 27 ustawy o fundacji rodzinnej; zryczałtowany PIT 10% dla
 *    grup I i II oraz 15% dla pozostałych — art. 30 ust. 1 pkt 17 ustawy
 *    o PIT, pobierany przez fundację jako płatnika;
 *  - fundusz założycielski min. 100 000 zł: art. 17 ustawy o fundacji
 *    rodzinnej; audyt co najmniej raz na 4 lata (corocznie, gdy
 *    sprawozdanie podlega badaniu ustawowemu): art. 77 i nast. tej ustawy;
 *  - dozwolona działalność: zamknięty katalog art. 5 tej ustawy.
 *
 * UWAGA 2027: ustawa z 5.11.2026 r. (druk 3148) podnosząca stawkę
 * z art. 24q do 19% od 2027 r. została podpisana 27.11.2026 r., ale na
 * dzień weryfikacji (14.12.2026) nie została ogłoszona w Dzienniku
 * Ustaw — SALDO nie koduje prawa nieogłoszonego jako obowiązującego.
 * Dla świadczeń z datą od 2027-01-01 silnik zwraca jawny brak reguł
 * (patrz docs/FAMILY_FOUNDATION_NGO.md), a nie ekstrapolację.
 *
 * Pieniądze w groszach; daty YYYY-MM-DD. Każde wyliczenie jest
 * informacją z podstawą prawną, nie poradą podatkową.
 */

export type NgoSubtype =
  | "foundation"
  | "family_foundation"
  | "association_registered"
  | "association_ordinary";

export const NGO_SUBTYPES: readonly NgoSubtype[] = [
  "foundation",
  "family_foundation",
  "association_registered",
  "association_ordinary",
];

export const NGO_SUBTYPE_LABELS_PL: Record<NgoSubtype, string> = {
  foundation: "Fundacja",
  family_foundation: "Fundacja rodzinna",
  association_registered: "Stowarzyszenie rejestrowe",
  association_ordinary: "Stowarzyszenie zwykłe",
};

export const NGO_SUBTYPE_LABELS_EN: Record<NgoSubtype, string> = {
  foundation: "Foundation",
  family_foundation: "Family foundation",
  association_registered: "Registered association",
  association_ordinary: "Ordinary association",
};

/** Grupy podatkowe beneficjenta względem fundatora (ustawa o podatku od spadków i darowizn). */
export type BeneficiaryTaxGroup = "founder" | "zero" | "one" | "two" | "other";

export const BENEFICIARY_GROUP_LABELS_PL: Record<BeneficiaryTaxGroup, string> = {
  founder: "Fundator",
  zero: "Grupa zero (małżonek, zstępni, wstępni, pasierb, rodzeństwo, ojczym, macocha)",
  one: "Grupa I (poza grupą zero)",
  two: "Grupa II (poza grupą zero)",
  other: "Pozostali (grupa III / osoba obca)",
};

export const FAMILY_FOUNDATION_RULES_VERSION = "FR-2026.1";

/** Minimalny fundusz założycielski: art. 17 ustawy o fundacji rodzinnej. */
export const FOUNDING_FUND_MIN_MINOR = 100_000_00;

/**
 * Stawka CIT z art. 24q ust. 1 ustawy o CIT wg roku świadczenia.
 * Zweryfikowane dla lat 2023–2026 (15%). Dla 2027+ brak zakodowanej
 * reguły: nowelizacja 19% podpisana, lecz nieogłoszona w Dz.U.
 * na dzień weryfikacji — silnik zwraca null (jawny brak reguł).
 */
export function familyFoundationCitRateBps(benefitDate: string): number | null {
  const year = Number(benefitDate.slice(0, 4));
  if (year >= 2023 && year <= 2026) return 1500;
  return null;
}

/** Katalog dozwolonej działalności gospodarczej: art. 5 ust. 1 ustawy o fundacji rodzinnej. */
export const PERMITTED_ACTIVITIES: readonly {
  readonly key: string;
  readonly labelPl: string;
}[] = [
  { key: "asset_disposal", labelPl: "Zbywanie mienia (nabytego nie wyłącznie w celu dalszego zbycia)" },
  { key: "rental", labelPl: "Najem, dzierżawa, udostępnianie mienia do korzystania" },
  { key: "company_participation", labelPl: "Przystępowanie i uczestnictwo w spółkach handlowych, funduszach inwestycyjnych, spółdzielniach i podobnych podmiotach zagranicznych" },
  { key: "securities", labelPl: "Nabywanie i zbywanie papierów wartościowych, instrumentów pochodnych i praw o podobnym charakterze" },
  { key: "loans", labelPl: "Pożyczki wyłącznie dla: spółek kapitałowych z udziałami fundacji, spółek osobowych z udziałem fundacji jako wspólnika oraz beneficjentów" },
  { key: "fx_trade", labelPl: "Obrót zagranicznymi środkami płatniczymi należącymi do fundacji" },
  { key: "farm_production", labelPl: "Produkcja roślinna i zwierzęca przetworzona w zakresie ustawowym (z wyłączeniami akcyzowymi)" },
  { key: "forestry", labelPl: "Gospodarka leśna w zakresie ustawowym" },
];

export function isPermittedActivity(key: string): boolean {
  return PERMITTED_ACTIVITIES.some((a) => a.key === key);
}

export interface RevenueScopeAssessment {
  readonly permitted: boolean;
  readonly warningPl: string | null;
  readonly legalBasis: string;
}

/**
 * Przychód spoza katalogu art. 5: ostrzeżenie z podstawą. Dochód
 * z działalności wykraczającej poza zakres ustawowy traci zwolnienie
 * (art. 6 ust. 7 ustawy o CIT) i podlega stawce 25% (art. 24r ustawy
 * o CIT). SALDO ostrzega przy księgowaniu — nie blokuje księgowania,
 * bo kwalifikacja przychodu należy do podatnika i jego doradcy.
 */
export function assessRevenueScope(activityKey: string | null): RevenueScopeAssessment {
  const basis =
    "art. 5 ustawy z 26.01.2023 r. o fundacji rodzinnej; art. 6 ust. 7 i art. 24r ustawy o CIT";
  if (activityKey !== null && isPermittedActivity(activityKey)) {
    return { permitted: true, warningPl: null, legalBasis: basis };
  }
  return {
    permitted: false,
    warningPl:
      "Przychód oznaczony jako spoza zamkniętego katalogu dozwolonej działalności fundacji rodzinnej (art. 5 ustawy o fundacji rodzinnej). Dochód z takiej działalności nie korzysta ze zwolnienia podmiotowego i podlega CIT 25% (art. 24r ustawy o CIT). Zweryfikuj kwalifikację przed zaksięgowaniem.",
    legalBasis: basis,
  };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isDate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    DATE_RE.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  );
}

function positiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function bps(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 10000
  );
}

export type Validation<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

export interface BeneficiaryInput {
  readonly fullName: string;
  readonly taxGroup: BeneficiaryTaxGroup;
  readonly relationship: string | null;
  /** Proporcja mienia przypisana fundatorowi, wobec którego ustalana jest preferencja (art. 27 u.f.r.), bps. */
  readonly proportionBps: number;
  /** Udział beneficjenta w świadczeniach wg statutu, bps (informacyjny). */
  readonly shareBps: number | null;
  readonly status: "active" | "removed";
}

const TAX_GROUPS: readonly string[] = ["founder", "zero", "one", "two", "other"];

export function validateBeneficiaryInput(
  input: Record<string, unknown>,
): Validation<BeneficiaryInput> {
  const errors: Record<string, string> = {};
  const fullName = typeof input.fullName === "string" ? input.fullName.trim() : "";
  if (fullName.length < 2) errors.fullName = "Podaj imię i nazwisko beneficjenta.";
  if (fullName.length > 200) errors.fullName = "Nazwa może mieć najwyżej 200 znaków.";
  const taxGroup =
    typeof input.taxGroup === "string" && TAX_GROUPS.includes(input.taxGroup)
      ? (input.taxGroup as BeneficiaryTaxGroup)
      : null;
  if (!taxGroup) errors.taxGroup = "Wybierz grupę podatkową beneficjenta.";
  const relationship =
    typeof input.relationship === "string" && input.relationship.trim()
      ? input.relationship.trim()
      : null;
  if (!bps(input.proportionBps ?? 0)) {
    errors.proportionBps = "Proporcja mienia fundatora: 0–10000 punktów bazowych.";
  }
  const shareBps =
    input.shareBps === undefined || input.shareBps === null ? null : input.shareBps;
  if (shareBps !== null && !bps(shareBps)) {
    errors.shareBps = "Udział w świadczeniach: 0–10000 punktów bazowych albo brak.";
  }
  const status =
    input.status === undefined
      ? "active"
      : input.status === "active" || input.status === "removed"
        ? input.status
        : null;
  if (!status) errors.status = "Status beneficjenta: active albo removed.";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      fullName,
      taxGroup: taxGroup as BeneficiaryTaxGroup,
      relationship,
      proportionBps: (input.proportionBps ?? 0) as number,
      shareBps: shareBps as number | null,
      status: status as "active" | "removed",
    },
  };
}

export interface AssetInput {
  readonly name: string;
  readonly kind: "cash" | "real_estate" | "shares" | "securities" | "other";
  readonly valueMinor: number;
  readonly contributedBy: string;
  readonly contributionDate: string;
  readonly coversFoundingFund: boolean;
}

const ASSET_KINDS: readonly string[] = [
  "cash",
  "real_estate",
  "shares",
  "securities",
  "other",
];

export function validateAssetInput(
  input: Record<string, unknown>,
): Validation<AssetInput> {
  const errors: Record<string, string> = {};
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < 2) errors.name = "Podaj nazwę składnika mienia.";
  const kind =
    typeof input.kind === "string" && ASSET_KINDS.includes(input.kind)
      ? (input.kind as AssetInput["kind"])
      : null;
  if (!kind) errors.kind = "Wybierz rodzaj składnika mienia.";
  if (!positiveInt(input.valueMinor)) {
    errors.valueMinor = "Wartość mienia musi być dodatnią kwotą w groszach (wycena).";
  }
  const contributedBy =
    typeof input.contributedBy === "string" ? input.contributedBy.trim() : "";
  if (contributedBy.length < 2) errors.contributedBy = "Podaj wnoszącego mienie.";
  if (!isDate(input.contributionDate)) {
    errors.contributionDate = "Podaj datę wniesienia (RRRR-MM-DD).";
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name,
      kind: kind as AssetInput["kind"],
      valueMinor: input.valueMinor as number,
      contributedBy,
      contributionDate: input.contributionDate as string,
      coversFoundingFund: input.coversFoundingFund === true,
    },
  };
}

export type BenefitKind = "benefit" | "dissolution" | "hidden_profit";

export interface BenefitTaxInput {
  readonly amountMinor: number;
  readonly taxGroup: BeneficiaryTaxGroup;
  readonly proportionBps: number;
  readonly benefitDate: string;
  readonly kind: BenefitKind;
}

export interface BenefitTaxResult {
  readonly rulesVersion: string;
  readonly amountMinor: number;
  /** CIT fundacji z art. 24q ust. 1 ustawy o CIT. */
  readonly citRateBps: number;
  readonly citMinor: number;
  /** Część świadczenia objęta preferencją PIT (zwolnienie albo 10%), grosze. */
  readonly pitPreferredMinor: number;
  readonly pitPreferredRateBps: number;
  /** Część świadczenia opodatkowana PIT 15%, grosze. */
  readonly pitStandardMinor: number;
  readonly pitMinor: number;
  /** Łączny wypływ z fundacji: świadczenie + CIT fundacji (PIT pobiera fundacja ze świadczenia). */
  readonly totalOutflowMinor: number;
  /** Termin wpłaty CIT i PIT: 20. dzień miesiąca po miesiącu świadczenia. */
  readonly taxDueDate: string;
  readonly legalBasis: string;
  readonly disclaimerPl: string;
}

const PIT_BASIS =
  "art. 24q ust. 1 i ust. 6 ustawy o CIT; art. 21 ust. 1 pkt 157 i art. 30 ust. 1 pkt 17 ustawy o PIT; proporcja: art. 27 ustawy o fundacji rodzinnej";

/** 20. dzień miesiąca następującego po miesiącu świadczenia. */
export function taxDueDateForBenefit(benefitDate: string): string {
  const year = Number(benefitDate.slice(0, 4));
  const month = Number(benefitDate.slice(5, 7));
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}-20`;
}

/**
 * Deterministyczne wyliczenie świadczenia. CIT fundacji: stawka roku
 * świadczenia × pełna wartość świadczenia (podstawą jest wartość
 * świadczenia, nie dochód po kosztach). PIT beneficjenta: część
 * odpowiadająca proporcji mienia właściwego fundatora korzysta
 * z preferencji grupy (0% grupa zero/fundator, 10% grupy I/II),
 * pozostała część — 15%. Dla pozostałych beneficjentów całe
 * świadczenie 15%. Zwraca null, gdy dla roku świadczenia brak
 * zweryfikowanych reguł (jawny brak, nie ekstrapolacja).
 */
export function calculateBenefitTax(
  input: BenefitTaxInput,
): BenefitTaxResult | null {
  const citRateBps = familyFoundationCitRateBps(input.benefitDate);
  if (citRateBps === null) return null;
  const amount = input.amountMinor;
  const citMinor = Math.round((amount * citRateBps) / 10000);

  const preferredRateBps =
    input.taxGroup === "founder" || input.taxGroup === "zero"
      ? 0
      : input.taxGroup === "one" || input.taxGroup === "two"
        ? 1000
        : 1500;
  const pitPreferredMinor =
    preferredRateBps === 1500
      ? 0
      : Math.round((amount * input.proportionBps) / 10000);
  const pitStandardMinor = amount - pitPreferredMinor;
  const pitMinor =
    Math.round((pitPreferredMinor * preferredRateBps) / 10000) +
    Math.round((pitStandardMinor * 1500) / 10000);

  return {
    rulesVersion: FAMILY_FOUNDATION_RULES_VERSION,
    amountMinor: amount,
    citRateBps,
    citMinor,
    pitPreferredMinor,
    pitPreferredRateBps: preferredRateBps,
    pitStandardMinor,
    pitMinor,
    totalOutflowMinor: amount + citMinor,
    taxDueDate: taxDueDateForBenefit(input.benefitDate),
    legalBasis: PIT_BASIS,
    disclaimerPl:
      "Wyliczenie informacyjne na podstawie przepisów wskazanych w podstawie prawnej; nie jest poradą podatkową. Kwalifikację świadczenia i grupy beneficjenta zweryfikuj z doradcą podatkowym.",
  };
}

export interface BenefitScenario {
  readonly key: string;
  readonly titlePl: string;
  readonly result: BenefitTaxResult | null;
  readonly notePl: string;
  readonly legalBasis: string;
}

/**
 * Scenariusze planowania świadczeń — wyłącznie wyliczenia z podstawą
 * prawną. SALDO nie obiecuje oszczędności: pokazuje liczby dla
 * wariantów, które ustawa faktycznie różnicuje (grupa beneficjenta,
 * proporcja mienia, rok świadczenia w granicach zweryfikowanych reguł).
 */
export function planBenefitScenarios(input: BenefitTaxInput): BenefitScenario[] {
  const base = calculateBenefitTax(input);
  const scenarios: BenefitScenario[] = [
    {
      key: "as_is",
      titlePl: "Świadczenie według bieżących danych beneficjenta",
      result: base,
      notePl:
        base === null
          ? "Brak zweryfikowanych reguł dla roku świadczenia — SALDO nie ekstrapoluje stawek."
          : "Wariant bazowy: grupa i proporcja z karty beneficjenta.",
      legalBasis: PIT_BASIS,
    },
  ];
  if (input.proportionBps < 10000 && input.taxGroup !== "other") {
    const full = calculateBenefitTax({ ...input, proportionBps: 10000 });
    scenarios.push({
      key: "full_proportion",
      titlePl: "Gdyby całość mienia pochodziła od fundatora właściwego dla beneficjenta (proporcja 100%)",
      result: full,
      notePl:
        "Proporcja zmienia się przy każdym wniesieniu mienia (spis mienia, art. 27 ustawy o fundacji rodzinnej). Scenariusz pokazuje wyłącznie skutek proporcji — nie jest rekomendacją wnoszenia mienia.",
      legalBasis: PIT_BASIS,
    });
  }
  const nextYearDate = `${Number(input.benefitDate.slice(0, 4)) + 1}${input.benefitDate.slice(4)}`;
  const nextYear = calculateBenefitTax({ ...input, benefitDate: nextYearDate });
  scenarios.push({
    key: "next_year",
    titlePl: `Świadczenie w roku ${nextYearDate.slice(0, 4)}`,
    result: nextYear,
    notePl:
      nextYear === null
        ? "Dla tego roku SALDO nie ma zweryfikowanych reguł. Uwaga: ustawa z 5.11.2026 r. (druk 3148) podnosząca stawkę CIT do 19% została podpisana 27.11.2026 r., lecz na dzień weryfikacji nie była ogłoszona w Dzienniku Ustaw — po ogłoszeniu reguła zostanie dodana przez LEGAL INTELLIGENCE. Nie planuj na podstawie nieogłoszonego prawa."
        : "Wyliczenie według reguł zweryfikowanych dla tego roku.",
    legalBasis: PIT_BASIS,
  });
  return scenarios;
}

/** Następny termin audytu fundacji rodzinnej (art. 77 i nast. u.f.r.). */
export function nextAuditDueDate(input: {
  registrationDate: string;
  lastAuditDate: string | null;
  statutoryAuditRequired: boolean;
}): string {
  const base = input.lastAuditDate ?? input.registrationDate;
  const years = input.statutoryAuditRequired ? 1 : 4;
  const year = Number(base.slice(0, 4)) + years;
  return `${year}${base.slice(4)}`;
}

export interface FoundingFundCheck {
  readonly contributedMinor: number;
  readonly requiredMinor: number;
  readonly met: boolean;
  readonly missingMinor: number;
  readonly legalBasis: string;
}

/** Pokrycie funduszu założycielskiego mieniem oznaczonym jako wniesione na fundusz. */
export function checkFoundingFund(assets: readonly { valueMinor: number; coversFoundingFund: boolean }[]): FoundingFundCheck {
  const contributedMinor = assets
    .filter((a) => a.coversFoundingFund)
    .reduce((sum, a) => sum + a.valueMinor, 0);
  return {
    contributedMinor,
    requiredMinor: FOUNDING_FUND_MIN_MINOR,
    met: contributedMinor >= FOUNDING_FUND_MIN_MINOR,
    missingMinor: Math.max(0, FOUNDING_FUND_MIN_MINOR - contributedMinor),
    legalBasis: "art. 17 ustawy z 26.01.2023 r. o fundacji rodzinnej",
  };
}

export interface DuesInput {
  readonly memberName: string;
  readonly periodYear: number;
  readonly amountMinor: number;
  readonly paidDate: string | null;
}

export function validateDuesInput(input: Record<string, unknown>): Validation<DuesInput> {
  const errors: Record<string, string> = {};
  const memberName = typeof input.memberName === "string" ? input.memberName.trim() : "";
  if (memberName.length < 2) errors.memberName = "Podaj członka stowarzyszenia.";
  const periodYear =
    typeof input.periodYear === "number" && Number.isSafeInteger(input.periodYear)
      ? input.periodYear
      : Number(input.periodYear);
  if (!Number.isSafeInteger(periodYear) || periodYear < 1990 || periodYear > 2100) {
    errors.periodYear = "Podaj rok składki.";
  }
  if (!positiveInt(input.amountMinor)) {
    errors.amountMinor = "Kwota składki musi być dodatnia (grosze).";
  }
  const paidDate = input.paidDate ?? null;
  if (paidDate !== null && !isDate(paidDate)) {
    errors.paidDate = "Data wpłaty musi być datą RRRR-MM-DD albo pusta.";
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      memberName,
      periodYear: periodYear as number,
      amountMinor: input.amountMinor as number,
      paidDate: paidDate as string | null,
    },
  };
}

/**
 * Składki członkowskie: zwolnienie CIT z art. 17 ust. 1 pkt 40 ustawy
 * o CIT w części nieprzeznaczonej na działalność gospodarczą. SALDO
 * ewidencjonuje wpłaty i zaległości; kwalifikacja zwolnienia należy
 * do podatnika.
 */
export const MEMBERSHIP_DUES_LEGAL_BASIS =
  "art. 17 ust. 1 pkt 40 ustawy o CIT (składki członkowskie, w części nieprzeznaczonej na działalność gospodarczą); ustawa z 7.04.1989 r. — Prawo o stowarzyszeniach";

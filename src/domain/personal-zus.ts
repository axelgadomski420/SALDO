/**
 * C3 ZUS obywatela — deterministic, source-backed calculations.
 *
 * eZUS has no public API for a citizen, so SALDO works only on data
 * the user legally provides (documents, exports, manual entry).
 * Every estimate is labelled an estimate with explicit assumptions;
 * nothing here is a promise of a benefit. Parameters are versioned
 * with legal sources in docs/PERSONAL_ZUS.md.
 */

export type ZusSex = "female" | "male";

export const ZUS_PARAMS = {
  /** Powszechny wiek emerytalny (ustawa emerytalna art. 24). */
  retirementAge: { female: 60, male: 65 } as Record<ZusSex, number>,
  /** Składka emerytalna: 19,52% podstawy wymiaru. */
  pensionContributionBps: 1952,
  /** Roczna podstawa wymiaru składek 2026: 282 600 zł (30-krotność). */
  annualBaseCapMinor2026: 28_260_000,
  /** Najniższa emerytura brutto od 1.03.2026: 1 978,49 zł (M.P. 2026 poz. 220). */
  minimumPensionMinor2026: 197_849,
  minimumPensionMinor2025: 187_891,
  /** Staż do gwarancji najniższej emerytury (art. 87): K 20 lat, M 25 lat. */
  minimumTenureYears: { female: 20, male: 25 } as Record<ZusSex, number>,
  /** Wskaźnik rocznej waloryzacji składek/kapitału początkowego w 2026 r.: 109,81%. */
  accountValorizationBps2026: 10981,
  /** Wskaźnik rocznej waloryzacji subkonta w 2026 r.: 110,61% (M.P. 2026 poz. 487). */
  subaccountValorizationBps2026: 11061,
  /** Składka zdrowotna od emerytury: 9%. */
  healthBps: 900,
  /** Świadczenie wychowawcze 800+ miesięcznie na dziecko do 18 lat. */
  childBenefit800Minor: 80_000,
} as const;

/**
 * Tablica średniego dalszego trwania życia kobiet i mężczyzn,
 * komunikat Prezesa GUS z 25.03.2026 r. (M.P. 2026 poz. 319),
 * wnioski 1.04.2026–31.03.2027. Wiersze: ukończone lata 55–75,
 * kolumny: ukończone miesiące 0–11. Wartości w dziesiątych miesiąca.
 */
const LIFE_TABLE_2026: Record<number, readonly number[]> = {
  55: [3186, 3178, 3169, 3161, 3152, 3144, 3135, 3127, 3118, 3110, 3101, 3093],
  56: [3084, 3076, 3067, 3059, 3050, 3042, 3034, 3025, 3017, 3008, 3000, 2991],
  57: [2983, 2975, 2967, 2959, 2950, 2942, 2934, 2926, 2918, 2910, 2901, 2893],
  58: [2885, 2877, 2869, 2860, 2852, 2844, 2836, 2827, 2819, 2811, 2803, 2794],
  59: [2786, 2778, 2770, 2762, 2754, 2746, 2738, 2729, 2721, 2713, 2705, 2697],
  60: [2689, 2681, 2673, 2665, 2657, 2649, 2642, 2634, 2626, 2618, 2610, 2602],
  61: [2594, 2586, 2578, 2570, 2563, 2555, 2547, 2539, 2531, 2524, 2516, 2508],
  62: [2500, 2492, 2485, 2477, 2469, 2461, 2454, 2446, 2438, 2430, 2423, 2415],
  63: [2407, 2400, 2392, 2385, 2377, 2370, 2362, 2355, 2347, 2340, 2332, 2325],
  64: [2317, 2310, 2302, 2295, 2287, 2280, 2272, 2265, 2257, 2250, 2242, 2235],
  65: [2227, 2220, 2213, 2206, 2198, 2191, 2184, 2177, 2170, 2163, 2155, 2148],
  66: [2141, 2134, 2127, 2119, 2112, 2105, 2098, 2090, 2083, 2076, 2069, 2061],
  67: [2054, 2047, 2040, 2033, 2026, 2019, 2012, 2005, 1998, 1991, 1984, 1977],
  68: [1970, 1963, 1956, 1950, 1943, 1936, 1929, 1922, 1915, 1909, 1902, 1895],
  69: [1888, 1881, 1874, 1868, 1861, 1854, 1847, 1840, 1833, 1827, 1820, 1813],
  70: [1806, 1799, 1793, 1786, 1779, 1773, 1766, 1759, 1753, 1746, 1739, 1733],
  71: [1726, 1719, 1713, 1706, 1699, 1693, 1686, 1679, 1673, 1666, 1659, 1653],
  72: [1646, 1640, 1633, 1627, 1620, 1614, 1607, 1601, 1594, 1588, 1581, 1575],
  73: [1568, 1562, 1555, 1549, 1543, 1536, 1530, 1524, 1517, 1511, 1505, 1498],
  74: [1492, 1486, 1480, 1473, 1467, 1461, 1455, 1448, 1442, 1436, 1430, 1423],
  75: [1417, 1411, 1405, 1399, 1392, 1386, 1380, 1374, 1368, 1362, 1355, 1349],
};

/** Średnie dalsze trwanie życia w miesiącach (tablica GUS 2026). */
export function lifeExpectancyMonths(ageYears: number, ageMonths = 0): number | null {
  const row = LIFE_TABLE_2026[ageYears];
  if (!row) return null;
  const m = Math.min(11, Math.max(0, Math.floor(ageMonths)));
  return row[m] / 10;
}

/** Waloryzacja kapitału: składanie roczne wg wskaźnika scenariuszowego. */
export function valorizeCapital(
  capitalMinor: number,
  years: number,
  annualIndexBps: number,
): number {
  let value = capitalMinor;
  const wholeYears = Math.max(0, Math.floor(years));
  for (let i = 0; i < wholeYears; i += 1) {
    value = Math.round((value * annualIndexBps) / 10000);
  }
  return value;
}

export interface PensionEstimateInput {
  sex: ZusSex;
  currentAgeYears: number;
  retireAgeYears: number;
  /** Zwaloryzowane składki na koncie dziś (gr). */
  accountCapitalMinor: number;
  /** Kapitał początkowy dziś, po waloryzacji do dziś (gr). */
  initialCapitalMinor: number;
  /** Środki na subkoncie dziś (gr). */
  subaccountMinor: number;
  /** Przyszłe miesięczne wynagrodzenie brutto (gr); 0 = stop składek. */
  futureMonthlyGrossMinor: number;
  /** Scenariusz rocznej waloryzacji konta, np. 10400 = 104%. */
  valorizationBps: number;
  /** Udowodniony staż składkowy+nieskładkowy dziś (lata, ułamek ok). */
  tenureYearsNow: number;
}

export interface PensionEstimate {
  ok: boolean;
  estimate: true;
  retireAgeYears: number;
  yearsToRetire: number;
  capitalAtRetireMinor: number;
  futureContributionsMinor: number;
  divisorMonths: number | null;
  grossMinor: number;
  netMinor: number;
  minimumApplied: boolean;
  minimumEligible: boolean;
  tenureYearsAtRetire: number;
  assumptions: string[];
  warnings: string[];
}

const zl = (minor: number) => `${(minor / 100).toFixed(2).replace(".", ",")} zł`;

/** Szacunkowa emerytura netto: zdrowotna 9% + PIT 12% po kwocie wolnej. */
export function pensionNetMinor(grossMinor: number): number {
  const health = Math.round((grossMinor * ZUS_PARAMS.healthBps) / 10000);
  const annual = grossMinor * 12;
  // Skala 12% do 120 000 zł, kwota zmniejszająca 3 600 zł rocznie;
  // powyżej progu 32% od nadwyżki. Uproszczenie oznaczone w założeniach.
  const taxAnnual = Math.max(
    0,
    Math.round(Math.min(annual, 12_000_000) * 0.12) - 360_000 +
      Math.round(Math.max(0, annual - 12_000_000) * 0.32),
  );
  return grossMinor - health - Math.round(taxAnnual / 12);
}

export function estimatePension(input: PensionEstimateInput): PensionEstimate {
  const assumptions: string[] = [
    "Szacunek, nie obietnica świadczenia: ostateczną kwotę ustala ZUS w decyzji.",
    "Kapitał dziś wg danych użytkownika (konto + kapitał początkowy + subkonto).",
    `Waloryzacja scenariuszowa ${(input.valorizationBps / 100).toFixed(2).replace(".", ",")}% rocznie; rzeczywiste wskaźniki ogłasza co roku minister i Prezes GUS.`,
    "Dzielnik: tablica GUS 2026 (M.P. 2026 poz. 319) dla wieku przejścia; przyszłe tablice będą inne.",
    "Netto szacunkowe: składka zdrowotna 9% i PIT wg skali z kwotą wolną 30 000 zł.",
  ];
  const warnings: string[] = [];
  const statutory = ZUS_PARAMS.retirementAge[input.sex];
  const yearsToRetire = Math.max(0, input.retireAgeYears - input.currentAgeYears);
  if (input.retireAgeYears < statutory) {
    warnings.push(
      `Wiek ${input.retireAgeYears} jest poniżej powszechnego wieku emerytalnego (${statutory} lat) — emerytura powszechna wtedy nie przysługuje; wynik pokazuje tylko arytmetykę kapitału.`,
    );
  }
  // Przyszły kapitał: waloryzacja istniejącego + składki 19,52% z limitem
  // rocznej podstawy, dodawane co rok po waloryzacji (uproszczenie).
  let capital = input.accountCapitalMinor + input.initialCapitalMinor;
  let subaccount = input.subaccountMinor;
  let futureContributions = 0;
  const annualBase = Math.min(
    input.futureMonthlyGrossMinor * 12,
    ZUS_PARAMS.annualBaseCapMinor2026,
  );
  const annualContribution = Math.round(
    (annualBase * ZUS_PARAMS.pensionContributionBps) / 10000,
  );
  const wholeYears = Math.floor(yearsToRetire);
  for (let i = 0; i < wholeYears; i += 1) {
    capital = Math.round((capital * input.valorizationBps) / 10000);
    subaccount = Math.round((subaccount * input.valorizationBps) / 10000);
    capital += annualContribution;
    futureContributions += annualContribution;
  }
  const capitalAtRetire = capital + subaccount;
  const divisor = lifeExpectancyMonths(input.retireAgeYears, 0);
  const tenureAtRetire = input.tenureYearsNow +
    (input.futureMonthlyGrossMinor > 0 ? yearsToRetire : 0);
  const minimumEligible = input.retireAgeYears >= statutory &&
    tenureAtRetire >= ZUS_PARAMS.minimumTenureYears[input.sex];
  let gross = divisor ? Math.round(capitalAtRetire / divisor) : 0;
  let minimumApplied = false;
  if (minimumEligible && gross < ZUS_PARAMS.minimumPensionMinor2026) {
    gross = ZUS_PARAMS.minimumPensionMinor2026;
    minimumApplied = true;
    assumptions.push(
      `Zastosowano gwarancję najniższej emerytury ${zl(gross)} brutto (od 1.03.2026) przy stażu co najmniej ${ZUS_PARAMS.minimumTenureYears[input.sex]} lat; kwota będzie waloryzowana co roku.`,
    );
  } else if (!minimumEligible && gross > 0 && gross < ZUS_PARAMS.minimumPensionMinor2026) {
    warnings.push(
      `Wynik poniżej najniższej emerytury, ale gwarancja wymaga wieku emerytalnego i stażu ${ZUS_PARAMS.minimumTenureYears[input.sex]} lat (art. 87) — przy podanych danych warunek niespełniony.`,
    );
  }
  if (!divisor) {
    warnings.push("Brak dzielnika GUS dla podanego wieku w tablicy 2026 (55–75 lat).");
  }
  return {
    ok: divisor !== null && capitalAtRetire > 0,
    estimate: true,
    retireAgeYears: input.retireAgeYears,
    yearsToRetire,
    capitalAtRetireMinor: capitalAtRetire,
    futureContributionsMinor: futureContributions,
    divisorMonths: divisor,
    grossMinor: gross,
    netMinor: gross > 0 ? pensionNetMinor(gross) : 0,
    minimumApplied,
    minimumEligible,
    tenureYearsAtRetire: Math.round(tenureAtRetire * 10) / 10,
    assumptions,
    warnings,
  };
}

/** Porównanie wieku przejścia: ustawowy, +1, +2, +5 lat. */
export function compareRetirementAges(
  input: Omit<PensionEstimateInput, "retireAgeYears">,
): PensionEstimate[] {
  const statutory = ZUS_PARAMS.retirementAge[input.sex];
  const start = Math.max(statutory, input.currentAgeYears);
  return [start, start + 1, start + 2, start + 5]
    .filter((age, i, arr) => age <= 75 && arr.indexOf(age) === i)
    .map((retireAgeYears) => estimatePension({ ...input, retireAgeYears }));
}

/* ---------------- historia ubezpieczenia ---------------- */

export type ZusPeriodKind =
  | "employment" | "self_employment" | "mandate" | "unemployment"
  | "childcare" | "education" | "military" | "other_contributory"
  | "non_contributory" | "gap";

export interface ZusPeriodInput {
  kind: ZusPeriodKind;
  startDate: string;
  endDate: string | null;
  payerName?: string | null;
  hasDocument: boolean;
}

export interface InsuranceHistorySummary {
  contributoryMonths: number;
  nonContributoryMonths: number;
  totalTenureYears: number;
  gaps: { from: string; to: string; months: number }[];
  missingDocuments: string[];
  warnings: string[];
}

function monthsBetween(start: string, end: string): number {
  const s = new Date(`${start}T00:00:00Z`);
  const e = new Date(`${end}T00:00:00Z`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e < s) return 0;
  return Math.round(((e.getTime() - s.getTime()) / 86_400_000 / 30.4375) * 10) / 10;
}

export function summarizeInsuranceHistory(
  periods: ZusPeriodInput[],
  today: string,
): InsuranceHistorySummary {
  const sorted = [...periods].sort((a, b) => a.startDate.localeCompare(b.startDate));
  let contributory = 0;
  let nonContributory = 0;
  const missingDocuments: string[] = [];
  const warnings: string[] = [];
  for (const p of sorted) {
    const months = monthsBetween(p.startDate, p.endDate ?? today);
    if (p.kind === "non_contributory" || p.kind === "childcare" || p.kind === "education") {
      nonContributory += months;
    } else if (p.kind !== "gap") {
      contributory += months;
    }
    if (!p.hasDocument && p.kind !== "gap") {
      missingDocuments.push(
        `${p.startDate} – ${p.endDate ?? "obecnie"}${p.payerName ? ` (${p.payerName})` : ""}: brak dokumentu potwierdzającego okres`,
      );
    }
    if (p.startDate < "1999-01-01" && !p.hasDocument) {
      warnings.push(
        "Okres sprzed 1999 r. bez dokumentu może obniżyć kapitał początkowy — poszukaj świadectwa pracy lub zaświadczenia o zarobkach (Rp-7).",
      );
    }
  }
  const gaps: InsuranceHistorySummary["gaps"] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const prevEnd = sorted[i - 1].endDate;
    if (!prevEnd) continue;
    const months = monthsBetween(prevEnd, sorted[i].startDate);
    if (months > 1) {
      gaps.push({ from: prevEnd, to: sorted[i].startDate, months });
    }
  }
  if (gaps.length > 0) {
    warnings.push(
      "Wykryto przerwy w ubezpieczeniu — sprawdź, czy były to okresy nieskładkowe (np. opieka nad dzieckiem, nauka), które mogą liczyć się do stażu.",
    );
  }
  // Okresy nieskładkowe liczą się do stażu w limicie 1/3 składkowych
  // (zasada przy rencie/emeryturze minimalnej) — pokazujemy jawnie.
  const cappedNonContributory = Math.min(nonContributory, contributory / 3);
  if (nonContributory > cappedNonContributory) {
    warnings.push(
      "Okresy nieskładkowe powyżej 1/3 okresów składkowych mogą nie liczyć się w całości do stażu — ZUS ustala to w decyzji.",
    );
  }
  return {
    contributoryMonths: Math.round(contributory * 10) / 10,
    nonContributoryMonths: Math.round(nonContributory * 10) / 10,
    totalTenureYears: Math.round(((contributory + cappedNonContributory) / 12) * 10) / 10,
    gaps,
    missingDocuments,
    warnings: [...new Set(warnings)],
  };
}

/* ---------------- świadczenia ---------------- */

export type BenefitKind =
  | "sickness" | "maternity" | "care" | "child800" | "disability_pension";

export interface BenefitEligibility {
  kind: BenefitKind;
  eligible: "likely" | "unlikely" | "needs_data";
  conditions: string[];
  documents: string[];
  form: string;
  deadlineNote: string;
  legalBasis: string;
}

export function requiredDisabilityTenureYears(ageAtDisability: number): number {
  if (ageAtDisability < 20) return 1;
  if (ageAtDisability <= 22) return 2;
  if (ageAtDisability <= 25) return 3;
  if (ageAtDisability <= 30) return 4;
  return 5;
}

export function benefitEligibility(input: {
  kind: BenefitKind;
  sicknessInsuranceMonths?: number;
  voluntarySickness?: boolean;
  childAgeYears?: number;
  ageAtDisability?: number;
  tenureYears?: number;
}): BenefitEligibility {
  switch (input.kind) {
    case "sickness": {
      const waiting = input.voluntarySickness ? 90 : 30;
      const months = input.sicknessInsuranceMonths;
      return {
        kind: input.kind,
        eligible: months === undefined ? "needs_data"
          : months * 30 >= waiting ? "likely" : "unlikely",
        conditions: [
          `Ubezpieczenie chorobowe i okres wyczekiwania ${waiting} dni (${input.voluntarySickness ? "dobrowolne" : "obowiązkowe"}).`,
          "Niezdolność do pracy potwierdzona e-ZLA.",
          "Zasiłek 80% podstawy (100% m.in. ciąża, wypadek przy pracy; 70% szpital).",
        ],
        documents: ["e-ZLA", "ZAS-53 (gdy płaci ZUS)", "Z-3 od płatnika (pracownik)"],
        form: "ZAS-53",
        deadlineNote: "Wniosek o zasiłek przedawnia się po 6 miesiącach od ostatniego dnia okresu zasiłkowego.",
        legalBasis: "Ustawa z 25.06.1999 r. o świadczeniach pieniężnych z ubezpieczenia społecznego w razie choroby i macierzyństwa.",
      };
    }
    case "maternity":
      return {
        kind: input.kind,
        eligible: input.sicknessInsuranceMonths === undefined ? "needs_data" : "likely",
        conditions: [
          "Ubezpieczenie chorobowe w dniu porodu/przyjęcia dziecka.",
          "100% podstawy za urlop macierzyński; wariant 81,5% przy łącznym wniosku macierzyński+rodzicielski w 21 dni.",
        ],
        documents: ["ZAM (jeden formularz od 24.10.2026)", "dane dziecka i PESEL; odpis aktu urodzenia, gdy płaci pracodawca"],
        form: "ZAM",
        deadlineNote: "Wniosek o zasiłek za urlop rodzicielski w wariancie 81,5%: 21 dni od porodu.",
        legalBasis: "Ustawa zasiłkowa z 25.06.1999 r.; rozporządzenie MRPiPS z 27.09.2026 r. (Dz.U. poz. 1316).",
      };
    case "care":
      return {
        kind: input.kind,
        eligible: input.sicknessInsuranceMonths === undefined ? "needs_data" : "likely",
        conditions: [
          "Prawo od pierwszego dnia ubezpieczenia chorobowego (bez wyczekiwania).",
          "80% podstawy; limity: 60 dni/rok dziecko do 14 lat, 14 dni inny członek rodziny, łącznie 60 dni.",
          "Brak innego domownika mogącego zapewnić opiekę.",
        ],
        documents: ["Z-15 (jeden formularz od 24.10.2026)", "e-ZLA na członka rodziny, gdy wymagane"],
        form: "Z-15",
        deadlineNote: "Wniosek składa się u płatnika albo w ZUS zależnie od tego, kto wypłaca zasiłek.",
        legalBasis: "Ustawa zasiłkowa z 25.06.1999 r. art. 32–35.",
      };
    case "child800":
      return {
        kind: input.kind,
        eligible: input.childAgeYears === undefined ? "needs_data"
          : input.childAgeYears < 18 ? "likely" : "unlikely",
        conditions: [
          "Dziecko do ukończenia 18 lat, wspólne zamieszkanie i utrzymanie.",
          "800 zł miesięcznie, bez kryterium dochodowego (zasady ogólne).",
          "Wniosek wyłącznie elektronicznie: eZUS, Emp@tia albo bankowość.",
        ],
        documents: ["wniosek SW-R/SW-O/SW-D elektronicznie", "PESEL wnioskodawcy i dziecka"],
        form: "SW-R",
        deadlineNote: "Nowy okres świadczeniowy od 1 czerwca; wniosek do 30 kwietnia zapewnia ciągłość wypłaty.",
        legalBasis: "Ustawa z 11.02.2016 r. o pomocy państwa w wychowywaniu dzieci.",
      };
    case "disability_pension": {
      const required = input.ageAtDisability !== undefined
        ? requiredDisabilityTenureYears(input.ageAtDisability) : null;
      return {
        kind: input.kind,
        eligible: required === null || input.tenureYears === undefined ? "needs_data"
          : input.tenureYears >= required ? "likely" : "unlikely",
        conditions: [
          "Orzeczenie lekarza orzecznika/komisji ZUS o niezdolności do pracy.",
          required !== null
            ? `Wymagany staż przy powstaniu niezdolności w tym wieku: ${required} lat (po 30. roku życia zasadniczo w ostatnim dziesięcioleciu).`
            : "Wymagany staż zależy od wieku powstania niezdolności (1–5 lat).",
          "Brak ustalonego prawa do emerytury z FUS.",
        ],
        documents: ["ERN", "OL-9 zaświadczenie o stanie zdrowia", "dokumenty okresów i zarobków"],
        form: "ERN",
        deadlineNote: "Wniosek przed zamierzonym przejściem na rentę, nie później niż 30 dni przed ustaniem zasiłku chorobowego/rehabilitacyjnego.",
        legalBasis: "Ustawa emerytalna z 17.12.1998 r. art. 57–58.",
      };
    }
  }
}

/** Kalkulator zasiłku: podstawa = przeciętne wynagrodzenie 12 mies. − 13,71%. */
export function allowanceEstimate(input: {
  kind: "sickness" | "maternity" | "care";
  averageMonthlyGrossMinor: number;
  days: number;
  rateBps?: number;
}): { baseMinor: number; dailyMinor: number; totalMinor: number; rateBps: number; assumptions: string[] } {
  const rateBps = input.rateBps ??
    (input.kind === "maternity" ? 10000 : 8000);
  const baseMinor = Math.round(input.averageMonthlyGrossMinor * (1 - 0.1371));
  const dailyMinor = Math.round(((baseMinor / 30) * rateBps) / 10000);
  return {
    baseMinor,
    dailyMinor,
    totalMinor: dailyMinor * Math.max(0, Math.floor(input.days)),
    rateBps,
    assumptions: [
      "Szacunek: podstawa to przeciętne miesięczne wynagrodzenie z 12 miesięcy pomniejszone o składki społeczne 13,71%.",
      "Rzeczywistą podstawę ustala płatnik/ZUS z dokumentów (Z-3); składniki zmienne i premie mogą ją zmienić.",
    ],
  };
}

/* ---------------- decyzje i odwołanie ---------------- */

export interface DecisionAnalysis {
  kind: "pension" | "disability" | "allowance" | "recalculation" | "refusal" | "other";
  reference: string | null;
  decisionDate: string | null;
  hasAppealInstruction: boolean;
  evidence: string[];
}

export function parseDecisionText(text: string): DecisionAnalysis {
  const lower = text.toLowerCase();
  const evidence: string[] = [];
  let kind: DecisionAnalysis["kind"] = "other";
  const rules: [DecisionAnalysis["kind"], string[]][] = [
    ["refusal", ["odmawiam", "odmowa przyznania", "nie przyznaję"]],
    ["recalculation", ["przeliczen", "ponowne ustalenie wysokości"]],
    ["disability", ["renta z tytułu niezdolności", "niezdolności do pracy"]],
    ["pension", ["emerytur"]],
    ["allowance", ["zasiłek", "zasilku", "zasiłku"]],
  ];
  for (const [k, words] of rules) {
    const hit = words.find((w) => lower.includes(w));
    if (hit) {
      kind = k;
      evidence.push(hit);
      break;
    }
  }
  const ref = text.match(/(?:znak|sygn\.?|nr sprawy)[:\s]*([A-Z0-9][A-Z0-9\-/]{3,})/i);
  const dateMatch = text.match(
    /(?:z dnia|data decyzji)[:\s]*(\d{4}-\d{2}-\d{2}|\d{1,2}[.\-/]\d{1,2}[.\-/]\d{4})/i,
  );
  let decisionDate: string | null = null;
  if (dateMatch) {
    const raw = dateMatch[1];
    if (/^\d{4}-/.test(raw)) decisionDate = raw;
    else {
      const [d, m, y] = raw.split(/[.\-/]/);
      decisionDate = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
    }
  }
  const hasAppealInstruction = lower.includes("odwołanie") &&
    (lower.includes("sądu okręgowego") || lower.includes("sąd pracy i ubezpieczeń"));
  if (hasAppealInstruction) evidence.push("pouczenie o odwołaniu");
  return {
    kind,
    reference: ref ? ref[1] : null,
    decisionDate,
    hasAppealInstruction,
    evidence,
  };
}

const PL_HOLIDAYS_FIXED = [
  "01-01", "01-06", "05-01", "05-03", "08-15", "11-01", "11-11",
  "12-24", "12-25", "12-26",
];

/**
 * Termin odwołania: miesiąc od doręczenia decyzji (art. 477^9 KPC),
 * przesunięty na następny dzień roboczy, gdy wypada w sobotę, niedzielę
 * albo święto stałe. Święta ruchome nie są tu modelowane — ostrzeżenie
 * w piśmie każe zweryfikować pouczenie w decyzji.
 */
export function appealDeadline(deliveryDate: string): string {
  const d = new Date(`${deliveryDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return deliveryDate;
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + 1);
  if (d.getUTCDate() < day) d.setUTCDate(0); // clamp końca miesiąca
  for (;;) {
    const dow = d.getUTCDay();
    const md = d.toISOString().slice(5, 10);
    if (dow !== 0 && dow !== 6 && !PL_HOLIDAYS_FIXED.includes(md)) break;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return d.toISOString().slice(0, 10);
}

/* ---------------- pisma ---------------- */

export type ZusLetterKind =
  | "pension_emp" | "disability_ern" | "sickness" | "maternity"
  | "care" | "recalculation" | "insurance_certificate" | "appeal";

export const ZUS_LETTER_KINDS: readonly ZusLetterKind[] = [
  "pension_emp", "disability_ern", "sickness", "maternity",
  "care", "recalculation", "insurance_certificate", "appeal",
];

export interface ZusLetter {
  subject: string;
  body: string;
  legalBasis: string;
  officialPath: string;
  form: string;
}

export function buildZusLetter(
  kind: ZusLetterKind,
  input: {
    personName: string;
    branch?: string;
    justification?: string;
    decisionReference?: string;
    decisionDate?: string;
    deliveryDate?: string;
  },
): ZusLetter {
  const branch = input.branch?.trim() || "Zakład Ubezpieczeń Społecznych";
  const name = input.personName.trim() || "[imię i nazwisko]";
  const justification = input.justification?.trim() ||
    "[uzupełnij uzasadnienie własnymi słowami]";
  const disclaimer =
    "Pismo przygotowane w SALDO na podstawie danych użytkownika. Nie jest poradą prawną ani reprezentacją; przed złożeniem zweryfikuj dane i pouczenie w decyzji.";
  const path =
    "Złóż przez eZUS (konto ubezpieczonego), w placówce ZUS albo pocztą; SALDO nie wysyła wniosku do ZUS i nie udaje potwierdzenia — po złożeniu wgraj dowód (UPP/potwierdzenie) do sprawy.";
  switch (kind) {
    case "pension_emp":
      return {
        subject: "Wniosek o emeryturę (EMP)",
        form: "EMP",
        legalBasis: "Art. 24 ustawy z 17.12.1998 r. o emeryturach i rentach z FUS.",
        officialPath: path,
        body: `${branch}\n\nWnioskodawca: ${name}\n\nWnoszę o przyznanie emerytury w wieku powszechnym na formularzu EMP. ${justification}\n\nDo wniosku dołączam dokumenty potwierdzające okresy składkowe i nieskładkowe oraz wysokość wynagrodzeń za okresy sprzed 1999 r., o ile nie ma ich w aktach ZUS.\n\n${disclaimer}`,
      };
    case "disability_ern":
      return {
        subject: "Wniosek o rentę z tytułu niezdolności do pracy (ERN)",
        form: "ERN",
        legalBasis: "Art. 57–58 ustawy emerytalnej z 17.12.1998 r.",
        officialPath: path,
        body: `${branch}\n\nWnioskodawca: ${name}\n\nWnoszę o przyznanie renty z tytułu niezdolności do pracy na formularzu ERN. ${justification}\n\nDołączam zaświadczenie o stanie zdrowia OL-9 oraz dokumenty okresów ubezpieczenia i zarobków.\n\n${disclaimer}`,
      };
    case "sickness":
      return {
        subject: "Wniosek o zasiłek chorobowy (ZAS-53)",
        form: "ZAS-53",
        legalBasis: "Ustawa zasiłkowa z 25.06.1999 r.",
        officialPath: path,
        body: `${branch}\n\nWnioskodawca: ${name}\n\nWnoszę o wypłatę zasiłku chorobowego na formularzu ZAS-53 za okres niezdolności do pracy potwierdzony e-ZLA. ${justification}\n\n${disclaimer}`,
      };
    case "maternity":
      return {
        subject: "Wniosek o zasiłek macierzyński (ZAM)",
        form: "ZAM",
        legalBasis: "Ustawa zasiłkowa z 25.06.1999 r.; rozporządzenie MRPiPS z 27.09.2026 r.",
        officialPath: path,
        body: `${branch}\n\nWnioskodawca: ${name}\n\nWnoszę o zasiłek macierzyński na formularzu ZAM. ${justification}\n\n${disclaimer}`,
      };
    case "care":
      return {
        subject: "Wniosek o zasiłek opiekuńczy (Z-15)",
        form: "Z-15",
        legalBasis: "Art. 32–35 ustawy zasiłkowej z 25.06.1999 r.",
        officialPath: path,
        body: `${branch}\n\nWnioskodawca: ${name}\n\nWnoszę o zasiłek opiekuńczy na formularzu Z-15. Oświadczam, że w gospodarstwie domowym nie ma innego domownika mogącego zapewnić opiekę w okresie objętym wnioskiem. ${justification}\n\n${disclaimer}`,
      };
    case "recalculation":
      return {
        subject: "Wniosek o ponowne przeliczenie świadczenia",
        form: "ERZ/EMP (przeliczenie)",
        legalBasis: "Art. 110–113 ustawy emerytalnej z 17.12.1998 r.",
        officialPath: path,
        body: `${branch}\n\nWnioskodawca: ${name}\n\nWnoszę o ponowne przeliczenie świadczenia z uwzględnieniem nowych dowodów/okresów. ${justification}\n\n${disclaimer}`,
      };
    case "insurance_certificate":
      return {
        subject: "Wniosek o zaświadczenie o ubezpieczeniu",
        form: "US-7 / eZUS",
        legalBasis: "Ustawa z 13.10.1998 r. o systemie ubezpieczeń społecznych.",
        officialPath: path,
        body: `${branch}\n\nWnioskodawca: ${name}\n\nProszę o wydanie zaświadczenia o okresach podlegania ubezpieczeniom społecznym. ${justification}\n\n${disclaimer}`,
      };
    case "appeal": {
      const deadline = input.deliveryDate ? appealDeadline(input.deliveryDate) : null;
      return {
        subject: "Odwołanie od decyzji ZUS do sądu pracy i ubezpieczeń społecznych",
        form: "odwołanie (bez formularza)",
        legalBasis: "Art. 477^9 Kodeksu postępowania cywilnego; art. 83 ustawy o systemie ubezpieczeń społecznych.",
        officialPath:
          "Odwołanie składa się za pośrednictwem oddziału ZUS, który wydał decyzję, do sądu okręgowego — sądu pracy i ubezpieczeń społecznych właściwego dla miejsca zamieszkania, w terminie miesiąca od doręczenia decyzji. Wniesienie jest bezpłatne. SALDO nie składa odwołania za użytkownika.",
        body: `Sąd Okręgowy — Sąd Pracy i Ubezpieczeń Społecznych\nza pośrednictwem: ${branch}\n\nOdwołujący: ${name}\nDecyzja: ${input.decisionReference || "[znak decyzji]"}${input.decisionDate ? ` z dnia ${input.decisionDate}` : ""}${input.deliveryDate ? `, doręczona ${input.deliveryDate}` : ""}.\n\nWnoszę o zmianę zaskarżonej decyzji. Uzasadnienie: ${justification}\n\n${deadline ? `Termin wniesienia odwołania wg daty doręczenia: ${deadline} (miesiąc od doręczenia, przesunięty na dzień roboczy; zweryfikuj pouczenie w decyzji, w tym święta ruchome).\n\n` : ""}${disclaimer}`,
      };
    }
  }
}

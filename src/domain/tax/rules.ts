/**
 * SALDO TAX ENGINE — versioned, sourced tax rules.
 *
 * A rule that has no legal source does not exist in this system. Annual
 * parameters are registered only for years verified against official
 * sources (podatki.gov.pl / Ministerstwo Finansów, ZUS, ELI/ISAP) on
 * 2026-12-12; see docs/TAX_ENGINE.md for the research log. The engine
 * selects rules by the date/period of the taxed event, never by the date
 * the calculation happens to run. Years without a registered parameter
 * set return null and calculations must say so instead of guessing.
 *
 * Money is integer grosze. Rates are integer basis points (1200 = 12%).
 */
import type { OrganizationKind, TaxRegime } from "../organizations.ts";

export const TAX_RULES_VERIFIED_AT = "2026-12-12";
export const TAX_RULE_VERSION = "2026.12.12";

export type IncomeTaxForm = "pit-scale" | "pit-flat" | "ryczalt" | "cit";
export type VatPeriod = "monthly" | "quarterly";
export type IncomeTaxPeriod = "monthly" | "quarterly";
export type ZusVariant = "full" | "preferential" | "startup-relief" | "not-applicable";

export interface TaxSettings {
  readonly incomeTaxForm: IncomeTaxForm;
  /** Required when incomeTaxForm is "ryczalt"; one of RYCZALT_RATES_BPS. */
  readonly ryczaltRateBps: number | null;
  readonly vatPayer: boolean;
  readonly vatPeriod: VatPeriod;
  readonly incomeTaxPeriod: IncomeTaxPeriod;
  /** User-confirmed small-taxpayer / starting-business status for CIT 9%. */
  readonly citSmallTaxpayer: boolean;
  readonly zusVariant: ZusVariant;
  /** Voluntary sickness insurance (ubezpieczenie chorobowe) for JDG. */
  readonly zusSicknessInsurance: boolean;
  /** The organization also pays ZUS for employees/contractors. */
  readonly zusEmployer: boolean;
  /** Business start date YYYY-MM-DD; drives ulga na start / preferential end. */
  readonly businessStartDate: string | null;
  /** False when these are derived defaults the user has not confirmed. */
  readonly configured: boolean;
}

export function defaultTaxSettings(
  kind: OrganizationKind,
  taxRegime: TaxRegime,
): TaxSettings {
  return {
    incomeTaxForm:
      kind === "personal" || kind === "jdg"
        ? taxRegime === "ryczalt"
          ? "ryczalt"
          : "pit-scale"
        : "cit",
    ryczaltRateBps: null,
    vatPayer: kind !== "personal",
    vatPeriod: "monthly",
    incomeTaxPeriod: "monthly",
    citSmallTaxpayer: false,
    zusVariant: kind === "jdg" ? "full" : "not-applicable",
    zusSicknessInsurance: true,
    zusEmployer: false,
    businessStartDate: null,
    configured: false,
  };
}

export interface TaxRule {
  readonly id: string;
  readonly version: string;
  /** Year the parameter set applies to; null for standing deadline rules. */
  readonly year: number | null;
  readonly category:
    | "pit"
    | "ryczalt"
    | "cit"
    | "vat"
    | "zus"
    | "deadlines"
    | "rounding";
  readonly title: string;
  /** Legal basis: act and article. */
  readonly legalBasis: string;
  readonly sourceUrl: string;
  readonly scope: string;
  readonly verifiedAt: string;
}

const SOURCES = {
  pitScale:
    "https://podatki.gov.pl/podatki-firmowe/pit/informacje-podstawowe/co-jest-opodatkowane/rozliczenie-dochodow-opodatkowanych-skala-podatkowa",
  pit36Brochure: "https://www.podatki.gov.pl/media/i11o5dtk/broszura-do-pit-36-za-2025-r.pdf",
  cit: "https://podatki.gov.pl/podatki-firmowe/cit/cit-klasyczny/informacje-podstawowe-cit-klasyczny",
  citLimits:
    "https://podatki.gov.pl/podatki-firmowe/cit/cit-estonski/stawki-i-limity-w-estonskim-cit",
  jpk: "https://podatki.gov.pl/podatki-firmowe/jednolity-plik-kontrolny/jpk_vat-z-deklaracja/jpk_vat-z-deklaracja",
  zusHealthCalculator: "https://www.zus.pl/firmy/przedsiebiorco-przeczytaj-wazne/kalkulator-skladki-zdrowotnej",
  zusAbc:
    "https://www.zus.pl/documents/10182/167561/ABC_platnika_skladek_skladki_na_ubezpieczenia_wlasne.pdf/cd145d00-c406-48b9-991a-4a427769282a?t=1780900512384",
  zusPreferential: "https://www.zus.pl/en/firmy/rozliczenia-z-zus/skladki-preferencyjne",
  zusDeadlines:
    "https://www.zus.pl/en/-/jak-wypelnic-polecenie-przelewu-wplaty-gotowkowej-naleznosci-z-tytulu-skladek-do-zus",
  zusHealthAnnual: "https://www.zus.pl/-/roczne-rozliczenie-sk%C5%82adki-zdrowotnej-za-2025-r.?redirect=%2F",
  ordynacja: "https://eli.gov.pl/api/acts/DU/2026/622/text/I/D20260622.pdf",
  holidays: "https://eli.gov.pl/eli/DU/2025/296/ogl",
} as const;

function rule(
  partial: Omit<TaxRule, "version" | "verifiedAt">,
): TaxRule {
  return { ...partial, version: TAX_RULE_VERSION, verifiedAt: TAX_RULES_VERIFIED_AT };
}

/** Standing rules (deadlines, shifting, rounding) — not year parameters. */
export const STANDING_RULES: readonly TaxRule[] = [
  rule({
    id: "pl.deadline-shift",
    year: null,
    category: "deadlines",
    title: "Przesunięcie terminu przypadającego w sobotę lub dzień ustawowo wolny",
    legalBasis: "art. 12 § 5 ustawy z 29.08.1997 r. – Ordynacja podatkowa",
    sourceUrl: SOURCES.ordynacja,
    scope: "Terminy podatkowe; dla ZUS analogiczna zasada z ustawy o systemie ubezpieczeń społecznych",
  }),
  rule({
    id: "pl.holidays",
    year: null,
    category: "deadlines",
    title: "Dni ustawowo wolne od pracy (w tym Wigilia od 2025 r.)",
    legalBasis: "ustawa z 18.01.1951 r. o dniach wolnych od pracy (Dz.U. 2025 poz. 296)",
    sourceUrl: SOURCES.holidays,
    scope: "Katalog świąt; Wielkanoc, Poniedziałek Wielkanocny, Zielone Świątki i Boże Ciało liczone algorytmicznie",
  }),
  rule({
    id: "pl.rounding",
    year: null,
    category: "rounding",
    title: "Zaokrąglanie podstaw opodatkowania i kwot podatków do pełnych złotych",
    legalBasis: "art. 63 § 1 ustawy z 29.08.1997 r. – Ordynacja podatkowa",
    sourceUrl: SOURCES.ordynacja,
    scope: "Końcówki poniżej 50 gr pomija się, 50 gr i więcej zaokrągla w górę",
  }),
  rule({
    id: "pl.vat.jpk-deadline",
    year: null,
    category: "vat",
    title: "JPK_V7M/JPK_V7K i zapłata VAT do 25. dnia miesiąca po okresie",
    legalBasis: "art. 99 i art. 103 ust. 1 ustawy z 11.03.2004 r. o podatku od towarów i usług",
    sourceUrl: SOURCES.jpk,
    scope: "Miesięcznie JPK_V7M; kwartalnie JPK_V7K (ewidencja co miesiąc, deklaracja kwartalnie)",
  }),
  rule({
    id: "pl.pit.advance-deadline",
    year: null,
    category: "pit",
    title: "Zaliczki PIT do 20. dnia miesiąca po okresie (miesięcznie lub kwartalnie)",
    legalBasis: "art. 44 ustawy z 26.07.1991 r. o podatku dochodowym od osób fizycznych; art. 21 ustawy o zryczałtowanym podatku dochodowym",
    sourceUrl: SOURCES.pitScale,
    scope: "Skala, podatek liniowy i ryczałt; zaliczka za grudzień/IV kwartał do 20 stycznia",
  }),
  rule({
    id: "pl.cit.advance-deadline",
    year: null,
    category: "cit",
    title: "Zaliczki CIT do 20. dnia miesiąca po okresie (kwartalnie: mali podatnicy i rozpoczynający działalność)",
    legalBasis: "art. 25 ustawy z 15.02.1992 r. o podatku dochodowym od osób prawnych",
    sourceUrl: SOURCES.cit,
    scope: "Rok podatkowy równy kalendarzowemu",
  }),
  rule({
    id: "pl.annual-returns",
    year: null,
    category: "deadlines",
    title: "Zeznania roczne: PIT do 30 kwietnia, CIT-8 do końca 3. miesiąca następnego roku",
    legalBasis: "art. 45 ustawy o PIT; art. 27 ust. 1 ustawy o CIT",
    sourceUrl: SOURCES.pit36Brochure,
    scope: "PIT-36/PIT-36L/PIT-28 oraz CIT-8 przy roku podatkowym równym kalendarzowemu",
  }),
  rule({
    id: "pl.zus.deadline",
    year: null,
    category: "zus",
    title: "Składki ZUS: do 20. dnia następnego miesiąca (JDG), do 15. dnia (osoby prawne)",
    legalBasis: "art. 47 ustawy z 13.10.1998 r. o systemie ubezpieczeń społecznych",
    sourceUrl: SOURCES.zusDeadlines,
    scope: "Dokumenty rozliczeniowe i płatność za miesiąc poprzedni",
  }),
  rule({
    id: "pl.payroll.pit-payer",
    year: null,
    category: "pit",
    title: "Zaliczka PIT płatnika do 20. dnia miesiąca po wypłacie; PIT-4R do końca stycznia, PIT-11 do US do końca stycznia i do pracownika do końca lutego",
    legalBasis: "art. 38 ust. 1, art. 39 ust. 1 i art. 42 ust. 1 ustawy z 26.07.1991 r. o podatku dochodowym od osób fizycznych",
    sourceUrl: SOURCES.pitScale,
    scope: "Płatnicy wynagrodzeń i umów cywilnoprawnych; SALDO przygotowuje dane, nie wysyła deklaracji",
  }),
  rule({
    id: "pl.pfron.wn-d-deadline",
    year: null,
    category: "deadlines",
    title: "Wniosek Wn-D z informacją INF-D-P do PFRON do 25. dnia miesiąca następującego po miesiącu, którego dotyczy dofinansowanie",
    legalBasis: "art. 26c ust. 1 ustawy z 27.08.1997 r. o rehabilitacji zawodowej i społecznej oraz zatrudnianiu osób niepełnosprawnych; rozporządzenie w sprawie miesięcznego dofinansowania do wynagrodzeń (wzory Wn-D i INF-D-P)",
    sourceUrl: "https://www.pfron.org.pl/pracodawcy/dofinansowanie-wynagrodzen/",
    scope: "Pracodawcy ubiegający się o dofinansowanie wynagrodzeń OzN; SALDO przygotowuje dane, wniosek składa człowiek w SODiR",
  }),
  rule({
    id: "pl.zus.health-annual",
    year: null,
    category: "zus",
    title: "Roczne rozliczenie składki zdrowotnej w dokumentach za kwiecień (do 20 maja)",
    legalBasis: "art. 81 ustawy z 27.08.2004 r. o świadczeniach opieki zdrowotnej finansowanych ze środków publicznych",
    sourceUrl: SOURCES.zusHealthAnnual,
    scope: "Skala, podatek liniowy i ryczałt",
  }),
  rule({
    id: "pl.zus.reliefs",
    year: null,
    category: "zus",
    title: "Ulga na start (6 miesięcy bez składek społecznych), potem składki preferencyjne (24 miesiące)",
    legalBasis: "art. 18a i art. 18c ustawy z 13.10.1998 r. o systemie ubezpieczeń społecznych",
    sourceUrl: SOURCES.zusPreferential,
    scope: "Ulga nie obejmuje składki zdrowotnej; warunki uprawnienia potwierdza użytkownik",
  }),
];

/** Ryczałt rates by revenue type (art. 12 ustawy o zryczałtowanym podatku). */
export const RYCZALT_RATES_BPS: readonly number[] = [
  1700, 1500, 1400, 1250, 1200, 1000, 850, 550, 300, 200,
];

export interface TaxYearRules {
  readonly year: number;
  readonly pit: {
    readonly scaleThresholdMinor: number;
    readonly scaleLowerRateBps: number;
    readonly scaleUpperRateBps: number;
    readonly taxReducingAmountMinor: number;
    readonly taxFreeAmountMinor: number;
    readonly flatRateBps: number;
  };
  readonly ryczalt: {
    readonly ratesBps: readonly number[];
    /** Previous-year revenue limit for ryczałt eligibility (2 mln EUR). */
    readonly previousYearRevenueLimitMinor: number;
    /** 8,5% → 12,5% threshold for the revenue types it applies to. */
    readonly reducedRateThresholdMinor: number;
  };
  readonly cit: {
    readonly standardRateBps: number;
    readonly reducedRateBps: number;
    /** Small-taxpayer status: previous-year sales incl. VAT limit (2 mln EUR). */
    readonly smallTaxpayerPreviousYearLimitMinor: number;
    /** Current-year revenue limit for keeping the 9% rate (2 mln EUR). */
    readonly reducedRateRevenueLimitMinor: number;
  };
  readonly zus: {
    readonly minimumWageMinor: number;
    readonly fullSocialBaseMinor: number;
    readonly preferentialSocialBaseMinor: number;
    /** Component rates in basis points of the social base. */
    readonly componentRatesBps: {
      readonly pension: number;
      readonly disability: number;
      readonly accident: number;
      readonly sickness: number;
      /** Labour Fund / Solidarity Fund — full base only, not preferential. */
      readonly labourFund: number;
    };
    readonly health: {
      readonly scaleRateBps: number;
      readonly flatRateBps: number;
      /** Ryczałt monthly health amounts by annual revenue tier. */
      readonly ryczaltTierAmountsMinor: readonly [number, number, number];
      readonly ryczaltTierThresholdsMinor: readonly [number, number];
    };
  };
  readonly rules: readonly TaxRule[];
}

function yearRules(year: 2025 | 2026): TaxYearRules {
  const is2026 = year === 2026;
  const rules: TaxRule[] = [
    rule({
      id: `pl.pit.scale.${year}`,
      year,
      category: "pit",
      title: `Skala PIT ${year}: 12% do 120 000 zł minus 3 600 zł, 32% powyżej (kwota wolna 30 000 zł)`,
      legalBasis: "art. 27 ust. 1 ustawy z 26.07.1991 r. o podatku dochodowym od osób fizycznych",
      sourceUrl: is2026 ? SOURCES.pitScale : SOURCES.pit36Brochure,
      scope: "Dochody opodatkowane według skali; kwota zmniejszająca w zaliczkach proporcjonalnie do miesięcy",
    }),
    rule({
      id: `pl.pit.flat.${year}`,
      year,
      category: "pit",
      title: `Podatek liniowy PIT ${year}: 19% dochodu`,
      legalBasis: "art. 30c ustawy z 26.07.1991 r. o podatku dochodowym od osób fizycznych",
      sourceUrl: SOURCES.pitScale,
      scope: "Działalność gospodarcza opodatkowana podatkiem liniowym",
    }),
    rule({
      id: `pl.ryczalt.rates.${year}`,
      year,
      category: "ryczalt",
      title: `Stawki ryczałtu ${year}: 2–17% według rodzaju przychodu (8,5%/12,5% z progiem 100 000 zł dla wybranych przychodów)`,
      legalBasis: "art. 12 ustawy z 20.11.1998 r. o zryczałtowanym podatku dochodowym od niektórych przychodów osiąganych przez osoby fizyczne",
      sourceUrl: SOURCES.pitScale,
      scope: "Stawkę dla swojej działalności wybiera i potwierdza użytkownik; SALDO nie klasyfikuje przychodu",
    }),
    rule({
      id: `pl.cit.rates.${year}`,
      year,
      category: "cit",
      title: `CIT ${year}: 19%, a 9% dla małych podatników i rozpoczynających działalność (dochody inne niż zyski kapitałowe, limit 2 mln EUR)`,
      legalBasis: "art. 19 ust. 1 ustawy z 15.02.1992 r. o podatku dochodowym od osób prawnych",
      sourceUrl: SOURCES.cit,
      scope: is2026
        ? "Status małego podatnika 2026: przychody ze sprzedaży z VAT za 2025 r. do 8 517 000 zł"
        : "Status małego podatnika 2025: przychody ze sprzedaży z VAT za 2024 r. do 8 569 000 zł",
    }),
    rule({
      id: `pl.zus.social.${year}`,
      year,
      category: "zus",
      title: is2026
        ? "Składki społeczne JDG 2026: podstawa pełna 5 652 zł, preferencyjna 1 441,80 zł"
        : "Składki społeczne JDG 2025: podstawa pełna 5 203,80 zł, preferencyjna 1 399,80 zł",
      legalBasis: "art. 18, art. 18a i art. 18c ustawy z 13.10.1998 r. o systemie ubezpieczeń społecznych",
      sourceUrl: is2026 ? SOURCES.zusAbc : SOURCES.zusPreferential,
      scope: "Minimalne podstawy; emerytalna 19,52%, rentowa 8%, wypadkowa 1,67%, chorobowa 2,45%, FP/FS 2,45% (bez preferencyjnych)",
    }),
    rule({
      id: `pl.zus.health.${year}`,
      year,
      category: "zus",
      title: is2026
        ? "Składka zdrowotna 2026: skala 9% / liniowy 4,9% dochodu z poprzedniego miesiąca, minimum 432,54 zł od lutego (styczeń 314,96 zł); ryczałt 498,35/830,58/1 495,04 zł"
        : "Składka zdrowotna 2025: skala 9% / liniowy 4,9% dochodu z poprzedniego miesiąca, minimum 314,96 zł od lutego (styczeń 286,34 zł); ryczałt 461,66/769,43/1 384,97 zł",
      legalBasis: "art. 79, 79a i 81 ustawy z 27.08.2004 r. o świadczeniach opieki zdrowotnej finansowanych ze środków publicznych",
      sourceUrl: SOURCES.zusHealthCalculator,
      scope: "Rok składkowy zasad ogólnych: 1 lutego–31 stycznia; ryczałt według przychodu narastająco w roku kalendarzowym",
    }),
  ];
  return {
    year,
    pit: {
      scaleThresholdMinor: 120_000_00,
      scaleLowerRateBps: 1200,
      scaleUpperRateBps: 3200,
      taxReducingAmountMinor: 3_600_00,
      taxFreeAmountMinor: 30_000_00,
      flatRateBps: 1900,
    },
    ryczalt: {
      ratesBps: RYCZALT_RATES_BPS,
      previousYearRevenueLimitMinor: is2026 ? 8_517_200_00 : 8_569_200_00,
      reducedRateThresholdMinor: 100_000_00,
    },
    cit: {
      standardRateBps: 1900,
      reducedRateBps: 900,
      smallTaxpayerPreviousYearLimitMinor: is2026 ? 8_517_000_00 : 8_569_000_00,
      reducedRateRevenueLimitMinor: is2026 ? 8_431_000_00 : 8_534_000_00,
    },
    zus: {
      minimumWageMinor: is2026 ? 4_806_00 : 4_666_00,
      fullSocialBaseMinor: is2026 ? 5_652_00 : 5_203_80,
      preferentialSocialBaseMinor: is2026 ? 1_441_80 : 1_399_80,
      componentRatesBps: {
        pension: 1952,
        disability: 800,
        accident: 167,
        sickness: 245,
        labourFund: 245,
      },
      health: {
        scaleRateBps: 900,
        flatRateBps: 490,
        ryczaltTierAmountsMinor: is2026
          ? [498_35, 830_58, 1_495_04]
          : [461_66, 769_43, 1_384_97],
        ryczaltTierThresholdsMinor: [60_000_00, 300_000_00],
      },
    },
    rules,
  };
}

const YEAR_RULES: ReadonlyMap<number, TaxYearRules> = new Map([
  [2025, yearRules(2025)],
  [2026, yearRules(2026)],
]);

export const SUPPORTED_TAX_YEARS: readonly number[] = [...YEAR_RULES.keys()];

/** Parameter set for a tax year, or null when not verified/registered. */
export function taxYearRules(year: number): TaxYearRules | null {
  return YEAR_RULES.get(year) ?? null;
}

export function standingRule(id: string): TaxRule {
  const found = STANDING_RULES.find((r) => r.id === id);
  if (!found) throw new Error(`Nieznana reguła podatkowa: ${id}`);
  return found;
}

export function yearRule(year: number, idPrefix: string): TaxRule | null {
  return (
    taxYearRules(year)?.rules.find((r) => r.id.startsWith(idPrefix)) ?? null
  );
}

/**
 * Minimum monthly health contribution for scale/flat taxpayers, by the
 * contribution month (YYYY-MM). The contribution year runs 1 Feb–31 Jan:
 * Jan 2025 still uses the 2024 base, Feb 2025–Jan 2026 the 75% minimum
 * wage base, from Feb 2026 the full minimum wage. Null outside the
 * verified range — never extrapolated.
 */
export function healthMinimumMinor(periodMonth: string): number | null {
  if (periodMonth === "2025-01") return 286_34;
  if (periodMonth >= "2025-02" && periodMonth <= "2026-01") return 314_96;
  if (periodMonth >= "2026-02" && periodMonth <= "2027-01") return 432_54;
  // Rok składkowy 2027: minimum = 9% minimalnego wynagrodzenia
  // 4 950 zł (Dz.U. 2026 poz. 1213) = 445,50 zł, od lutego 2027.
  if (periodMonth >= "2027-02" && periodMonth <= "2028-01") return 445_50;
  return null;
}

/**
 * F-15 — parametry na 2027 ogłoszone do dnia weryfikacji
 * (2026-12-14, raport: docs/TAX_RULES_2027.md). Tylko wartości ze
 * źródłem w Dzienniku Ustaw / Monitorze Polskim. Pełny zestaw reguł
 * rocznych 2027 (taxYearRules) NIE jest zarejestrowany, dopóki nie
 * zostaną ogłoszone: kwoty zdrowotne ryczałtu (zależne od przeciętnego
 * wynagrodzenia za IV kwartał 2026 — obwieszczenie GUS dopiero
 * w styczniu 2027) oraz limity EUR dla CIT/ryczałtu (kurs NBP z
 * pierwszego dnia roboczego października 2026 niezweryfikowany
 * w oficjalnym obwieszczeniu na potrzeby tego rejestru). Silnik dla
 * tych obszarów zwraca jawny brak reguł — bez ekstrapolacji.
 */
export const ANNOUNCED_2027 = {
  minimumWageMinor: 495_000,
  minimumHourlyMinor: 3_230,
  projectedAverageWageMinor: 1_003_300,
  contributionCapMinor: 30_099_000,
  fullSocialBaseMinor: 601_980,
  preferentialSocialBaseMinor: 148_500,
  healthMinimumFromFebMinor: 44_550,
  sources: [
    "Rozporządzenie RM z 14.09.2026 r. w sprawie wysokości minimalnego wynagrodzenia za pracę oraz wysokości minimalnej stawki godzinowej w 2027 r. (Dz.U. 2026 poz. 1213, ogłoszone 15.09.2026)",
    "Obwieszczenie MRPiPS z 3.11.2026 r. w sprawie prognozowanego przeciętnego wynagrodzenia w 2027 r.: 10 033 zł (M.P. 2026 poz. 1098)",
  ],
  notYetAnnounced: [
    "składka zdrowotna ryczałtu 2027 (obwieszczenie GUS o przeciętnym wynagrodzeniu za IV kwartał 2026, spodziewane w styczniu 2027)",
    "limity EUR 2027 dla małego podatnika CIT i limitu ryczałtu (kurs NBP — do weryfikacji w obwieszczeniu MF)",
    "limit odliczenia składki zdrowotnej na podatku liniowym 2027 (obwieszczenie MF)",
  ],
} as const;

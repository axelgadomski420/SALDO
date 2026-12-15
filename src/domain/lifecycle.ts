/**
 * SALDO COMPANY LIFECYCLE — cykl życia firmy: zawieszenie i wznowienie
 * JDG, zamknięcie JDG, likwidacja spółki z o.o., rozwiązanie fundacji
 * i fundacji rodzinnej.
 *
 * SALDO prowadzi sprawę i przygotowuje dokumenty oraz dane — wnioski
 * do CEIDG/KRS składa CZŁOWIEK (CEIDG i S24 nie mają API składania,
 * KRS ma wyłącznie odczyt). Status „złożone” istnieje tylko z dowodem
 * ręcznego złożenia (data + sygnatura/UPO) zapisanym w sprawie.
 *
 * Reguły są deterministyczne, w groszach, z podstawą prawną i wersją;
 * żaden termin nie jest „przewidywany przez AI” — każdy ma typ
 * (ustawowy/urzędowy/umowny/wewnętrzny) i źródło. Brak reguły = jawny
 * brak zakresu (np. CIT likwidacyjny), nigdy zgadywanie.
 * Zweryfikowano 2026-12-15; źródła: docs/COMPANY_LIFECYCLE.md.
 */

export const LIFECYCLE_RULES_VERSION = "LIFECYCLE-2026.1";

export type LifecycleKind =
  | "jdg_suspension"
  | "jdg_closure"
  | "company_liquidation"
  | "foundation_dissolution";

export const LIFECYCLE_KINDS: readonly LifecycleKind[] = [
  "jdg_suspension",
  "jdg_closure",
  "company_liquidation",
  "foundation_dissolution",
];

export type FoundationSubtype = "foundation" | "family_foundation";

/** Rodzaj organizacji SALDO wymagany dla danego procesu. */
export function requiredOrgKind(kind: LifecycleKind): string {
  switch (kind) {
    case "jdg_suspension":
    case "jdg_closure":
      return "jdg";
    case "company_liquidation":
      return "company";
    case "foundation_dissolution":
      return "ngo";
  }
}

/* ------------------------------ daty ----------------------------------- */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function toUtc(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

function fromUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return fromUtc(toUtc(date) + days * 86_400_000);
}

export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const total = (m - 1) + months;
  const year = y + Math.floor(total / 12);
  const month = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function addYears(date: string, years: number): string {
  return addMonths(date, years * 12);
}

/** Pełne dni od `from` do `to` (to − from); ujemne, gdy to < from. */
export function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / 86_400_000);
}

/* --------------------- zawieszenie JDG (CEIDG) ------------------------- */

export const SUSPENSION_MIN_DAYS = 30;

export interface SuspensionEligibility {
  readonly status: "eligible" | "blocked";
  readonly reasons: readonly string[];
  readonly legalBasis: string;
}

const SUSPENSION_BASIS =
  "art. 22–25 ustawy z 6.03.2018 r. — Prawo przedsiębiorców";

/**
 * Warunek zawieszenia: przedsiębiorca niezatrudniający pracowników;
 * dopuszczalne wyłącznie zatrudnienie osób przebywających na urlopach
 * związanych z rodzicielstwem/wychowawczych, które nie łączą urlopu
 * z pracą u tego pracodawcy (art. 22 ust. 1–2 Prawa przedsiębiorców).
 * Umowy cywilnoprawne (zlecenie/dzieło) warunku nie naruszają.
 */
export function suspensionEligibility(input: {
  employeesOnEmploymentContracts: number;
  employeesAllOnProtectedLeave: boolean;
}): SuspensionEligibility {
  if (input.employeesOnEmploymentContracts < 0) {
    return {
      status: "blocked",
      reasons: ["Liczba pracowników nie może być ujemna."],
      legalBasis: SUSPENSION_BASIS,
    };
  }
  if (input.employeesOnEmploymentContracts === 0) {
    return { status: "eligible", reasons: [], legalBasis: SUSPENSION_BASIS };
  }
  if (input.employeesAllOnProtectedLeave) {
    return {
      status: "eligible",
      reasons: [
        "Wszyscy pracownicy przebywają na urlopach dopuszczonych przez art. 22 ust. 2 Prawa przedsiębiorców i nie łączą ich z pracą — zawieszenie dopuszczalne.",
      ],
      legalBasis: SUSPENSION_BASIS,
    };
  }
  return {
    status: "blocked",
    reasons: [
      "Przedsiębiorca zatrudnia pracowników na umowę o pracę, którzy nie przebywają na dopuszczonych urlopach — zawieszenie działalności jest niedopuszczalne do czasu zmiany tego stanu (art. 22 ust. 1 Prawa przedsiębiorców).",
    ],
    legalBasis: SUSPENSION_BASIS,
  };
}

export interface SuspensionPeriodCheck {
  readonly status: "ok" | "blocked";
  readonly days: number | null;
  readonly reasons: readonly string[];
  readonly legalBasis: string;
}

/**
 * Okres zawieszenia JDG w CEIDG: nie krótszy niż 30 dni, bez limitu
 * maksymalnego (limit 24 miesięcy dotyczy podmiotów z KRS). Wyjątek:
 * zawieszenie obejmujące wyłącznie cały luty — wystarczy 28/29 dni
 * (art. 23 ust. 1 Prawa przedsiębiorców). Brak daty końcowej =
 * zawieszenie na czas nieokreślony (dopuszczalne).
 */
export function suspensionPeriodCheck(input: {
  startDate: string;
  endDate: string | null;
}): SuspensionPeriodCheck {
  const basis = "art. 23 ust. 1 ustawy — Prawo przedsiębiorców";
  if (!isIsoDate(input.startDate)) {
    return { status: "blocked", days: null, reasons: ["Podaj datę rozpoczęcia zawieszenia."], legalBasis: basis };
  }
  if (input.endDate == null) {
    return {
      status: "ok",
      days: null,
      reasons: ["Zawieszenie na czas nieokreślony — dopuszczalne dla wpisu w CEIDG; wznowienie następuje na wniosek przedsiębiorcy."],
      legalBasis: basis,
    };
  }
  if (!isIsoDate(input.endDate) || input.endDate <= input.startDate) {
    return { status: "blocked", days: null, reasons: ["Data wznowienia musi być późniejsza niż data zawieszenia."], legalBasis: basis };
  }
  const days = daysBetween(input.startDate, input.endDate);
  if (days >= SUSPENSION_MIN_DAYS) {
    return { status: "ok", days, reasons: [], legalBasis: basis };
  }
  // Wyjątek lutowy: cały luty jednego roku (1.02 → 1.03).
  const [sy, sm, sd] = input.startDate.split("-").map(Number);
  const februaryOnly =
    sm === 2 && sd === 1 && input.endDate === addMonths(input.startDate, 1);
  if (februaryOnly && days >= 28) {
    return {
      status: "ok",
      days,
      reasons: [`Zawieszenie obejmuje wyłącznie luty ${sy} r. — wyjątek od minimum 30 dni.`],
      legalBasis: basis,
    };
  }
  return {
    status: "blocked",
    days,
    reasons: [`Okres zawieszenia to ${days} dni — krócej niż ustawowe minimum 30 dni.`],
    legalBasis: basis,
  };
}

export interface SuspensionEffect {
  readonly area: "zus" | "health" | "pit" | "vat" | "activity";
  readonly textPl: string;
  readonly legalBasis: string;
}

/** Skutki zawieszenia — dokument informacyjny sprawy, nie porada. */
export function suspensionEffects(): readonly SuspensionEffect[] {
  return [
    {
      area: "activity",
      textPl: "W okresie zawieszenia nie wolno wykonywać działalności ani osiągać z niej bieżących przychodów; wolno m.in. przyjmować należności i zbywać własne środki trwałe oraz wyposażenie.",
      legalBasis: "art. 25 Prawa przedsiębiorców",
    },
    {
      area: "zus",
      textPl: "Przedsiębiorca nie podlega obowiązkowym ubezpieczeniom społecznym i nie opłaca składek za okres zawieszenia; wyrejestrowanie następuje na podstawie danych z CEIDG. Okres zawieszenia nie wydłuża ulg (ulga na start / preferencyjny ZUS biegną dalej).",
      legalBasis: "art. 36 ust. 4a ustawy o systemie ubezpieczeń społecznych",
    },
    {
      area: "health",
      textPl: "Za okres zawieszenia składka zdrowotna z działalności nie należy się; po 30 dniach bez tytułu do ubezpieczenia można ubezpieczyć się dobrowolnie w NFZ.",
      legalBasis: "ustawa o świadczeniach opieki zdrowotnej finansowanych ze środków publicznych",
    },
    {
      area: "pit",
      textPl: "Za okres zawieszenia nie wpłaca się zaliczek na podatek dochodowy; nie dokonuje się odpisów amortyzacyjnych od środków trwałych i wartości niematerialnych za ten okres.",
      legalBasis: "art. 44 ust. 10 i art. 22c pkt 5 ustawy o PIT",
    },
    {
      area: "vat",
      textPl: "Zawieszenie trwające co najmniej 6 kolejnych miesięcy skutkuje wykreśleniem z rejestru podatników VAT z urzędu; przed wznowieniem trzeba zweryfikować status VAT.",
      legalBasis: "art. 96 ust. 9a pkt 1 ustawy o VAT",
    },
  ];
}

/**
 * Czy przy wznowieniu wymagany jest spis z natury (remanent):
 * obowiązkowy spis roczny, gdy zawieszenie obejmuje przełom roku
 * (31.12), oraz gdy stan towarów zmienił się w trakcie zawieszenia
 * (oświadcza przedsiębiorca). Podstawa: art. 24 ust. 3 ustawy o PIT
 * i przepisy o prowadzeniu PKPiR (spis na 1 stycznia i na dzień
 * rozpoczęcia/wznowienia po przerwie ze zmianą stanu).
 */
export function resumeStocktakeRequired(input: {
  startDate: string;
  resumeDate: string;
  stockChangedDeclared: boolean;
}): { required: boolean; reason: string; legalBasis: string } {
  const basis = "art. 24 ust. 3 ustawy o PIT; przepisy o PKPiR (spis z natury)";
  if (input.stockChangedDeclared) {
    return {
      required: true,
      reason: "Stan towarów zmienił się w trakcie zawieszenia — przy wznowieniu sporządź spis z natury na dzień wznowienia.",
      legalBasis: basis,
    };
  }
  const startYear = Number(input.startDate.slice(0, 4));
  const resumeYear = Number(input.resumeDate.slice(0, 4));
  if (resumeYear > startYear) {
    return {
      required: true,
      reason: "Zawieszenie obejmuje przełom roku — roczny spis z natury (na 31.12 / 1.01) jest obowiązkowy, a remanent otwarcia przy wznowieniu wynika z tego spisu.",
      legalBasis: basis,
    };
  }
  return {
    required: false,
    reason: "Zawieszenie w obrębie jednego roku i bez zmiany stanu towarów — dodatkowy spis przy wznowieniu nie jest wymagany; remanent otwarcia równa się ostatniemu spisanemu stanowi.",
    legalBasis: basis,
  };
}

/* ------------------------- remanent / VAT ------------------------------ */

export interface StocktakeLine {
  readonly productId: string;
  readonly sku: string;
  readonly productName: string;
  readonly warehouseName: string;
  readonly quantityMilli: number;
  /** Wartość stanu w cenie nabycia/zakupu, grosze — z salda magazynu. */
  readonly valueMinor: number;
  readonly vatRate: string; // '23' | '8' | '5' | '0' | 'zw'
}

export interface StocktakeTotals {
  readonly totalValueMinor: number;
  readonly lineCount: number;
  readonly byVatRate: readonly { vatRate: string; valueMinor: number }[];
}

/** Remanent liczony wyłącznie z sald magazynu — suma co do grosza. */
export function stocktakeTotals(lines: readonly StocktakeLine[]): StocktakeTotals {
  let total = 0;
  const byRate = new Map<string, number>();
  for (const line of lines) {
    if (line.valueMinor < 0) throw new Error("Wartość stanu nie może być ujemna.");
    total += line.valueMinor;
    byRate.set(line.vatRate, (byRate.get(line.vatRate) ?? 0) + line.valueMinor);
  }
  return {
    totalValueMinor: total,
    lineCount: lines.length,
    byVatRate: [...byRate.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([vatRate, valueMinor]) => ({ vatRate, valueMinor })),
  };
}

export interface VatStocktakeLine extends StocktakeLine {
  /** Czy przy nabyciu przysługiwało prawo do odliczenia VAT. */
  readonly vatDeductionRight: boolean;
}

export interface VatLiquidationSettlement {
  readonly status: "computed";
  readonly ruleVersion: string;
  readonly legalBasis: string;
  /** Podatek należny od towarów objętych spisem, grosze. */
  readonly vatDueMinor: number;
  readonly taxedValueMinor: number;
  readonly excludedValueMinor: number;
  readonly lines: readonly {
    vatRate: string;
    valueMinor: number;
    vatDueMinor: number;
  }[];
  readonly note: string;
}

function vatRateBps(rate: string): number | null {
  switch (rate) {
    case "23": return 2300;
    case "8": return 800;
    case "5": return 500;
    case "0": return 0;
    default: return null; // 'zw' i nieznane — poza spisem podatkowym
  }
}

/**
 * Rozliczenie VAT remanentu likwidacyjnego (art. 14 ustawy o VAT):
 * opodatkowaniu podlegają towary własnej produkcji i towary handlowe,
 * przy których nabyciu przysługiwało prawo do odliczenia podatku.
 * Podatek liczony jest od wartości z salda magazynu (cena nabycia),
 * stawką właściwą dla towaru, wiersz po wierszu, half-up do grosza.
 * Towary bez prawa do odliczenia i zwolnione ('zw') są wyłączone
 * i wykazane osobno — silnik niczego nie dopowiada.
 */
export function vatLiquidationSettlement(
  lines: readonly VatStocktakeLine[],
): VatLiquidationSettlement {
  const perRate = new Map<string, { value: number; vat: number }>();
  let vatDue = 0;
  let taxedValue = 0;
  let excludedValue = 0;
  for (const line of lines) {
    const bps = vatRateBps(line.vatRate);
    if (!line.vatDeductionRight || bps == null) {
      excludedValue += line.valueMinor;
      continue;
    }
    const vat = Number(
      (BigInt(line.valueMinor) * BigInt(bps) + 5000n) / 10000n,
    );
    vatDue += vat;
    taxedValue += line.valueMinor;
    const agg = perRate.get(line.vatRate) ?? { value: 0, vat: 0 };
    agg.value += line.valueMinor;
    agg.vat += vat;
    perRate.set(line.vatRate, agg);
  }
  return {
    status: "computed",
    ruleVersion: LIFECYCLE_RULES_VERSION,
    legalBasis: "art. 14 ust. 1 i 5 ustawy o VAT",
    vatDueMinor: vatDue,
    taxedValueMinor: taxedValue,
    excludedValueMinor: excludedValue,
    lines: [...perRate.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([vatRate, v]) => ({ vatRate, valueMinor: v.value, vatDueMinor: v.vat })),
    note: "Kwotę podatku wykazuje się w JPK_V7 za ostatni okres rozliczeniowy wraz z informacją o spisie z natury. Dostawa towarów objętych spisem jest zwolniona z VAT przez 12 miesięcy od zaprzestania czynności, jeżeli podatek od nich rozliczono w spisie.",
  };
}

/* --------------------- likwidacja spółki (KSH) -------------------------- */

export interface CreditorTimeline {
  readonly krsOpeningBy: string;
  readonly claimsBy: string | null;
  readonly distributionNotBefore: string | null;
  readonly legalBasis: string;
}

export function creditorTimeline(input: {
  resolutionDate: string;
  announcementDate: string | null;
}): CreditorTimeline {
  return {
    krsOpeningBy: addDays(input.resolutionDate, 7),
    claimsBy: input.announcementDate ? addMonths(input.announcementDate, 3) : null,
    distributionNotBefore: input.announcementDate
      ? addMonths(input.announcementDate, 6)
      : null,
    legalBasis:
      "art. 274 KSH i art. 22 ustawy o KRS (zgłoszenie otwarcia likwidacji w 7 dni); art. 279 KSH (ogłoszenie w MSiG, wierzyciele zgłaszają wierzytelności w 3 miesiące); art. 286 § 1 KSH (podział majątku nie wcześniej niż po 6 miesiącach od ogłoszenia)",
  };
}

export interface DistributionCheck {
  readonly status: "ok" | "blocked";
  readonly reasons: readonly string[];
  readonly totalSharesMinor: number;
  readonly notBefore: string;
  readonly legalBasis: string;
}

export function distributionCheck(input: {
  announcementDate: string;
  distributionDate: string;
  distributableMinor: number;
  shares: readonly { shareholder: string; amountMinor: number }[];
}): DistributionCheck {
  const basis = "art. 286 § 1 KSH";
  const notBefore = addMonths(input.announcementDate, 6);
  const reasons: string[] = [];
  const total = input.shares.reduce((acc, s) => acc + s.amountMinor, 0);
  if (input.shares.some((s) => !s.shareholder.trim() || s.amountMinor < 0)) {
    reasons.push("Każdy udział podziału wymaga wskazania wspólnika i kwoty nieujemnej.");
  }
  if (total !== input.distributableMinor) {
    reasons.push(
      `Suma udziałów (${total} gr) nie równa się majątkowi do podziału (${input.distributableMinor} gr) — podział musi zamknąć się co do grosza.`,
    );
  }
  if (input.distributionDate < notBefore) {
    reasons.push(
      `Podział majątku przed ${notBefore} jest niedopuszczalny: nie wcześniej niż 6 miesięcy od ogłoszenia o otwarciu likwidacji i wezwania wierzycieli.`,
    );
  }
  return {
    status: reasons.length === 0 ? "ok" : "blocked",
    reasons,
    totalSharesMinor: total,
    notBefore,
    legalBasis: basis,
  };
}

export function citLiquidationScope(): {
  status: "no_scope";
  note: string;
} {
  return {
    status: "no_scope",
    note: "Tax Engine SALDO nie ma zweryfikowanych reguł CIT dla dochodów okresu likwidacji ani rozliczenia wspólników z podziału majątku (m.in. art. 24 ust. 5 ustawy o CIT / art. 30a ust. 1 pkt 4 ustawy o PIT dla wspólników-osób fizycznych). SALDO pokazuje ten brak wprost zamiast liczyć podatek bez reguł — rozliczenie przygotowuje księgowość/doradca na podstawie bilansu likwidacyjnego.",
  };
}

/* --------------------------- zamknięcie JDG ---------------------------- */

export function finalPitDeadline(closureDate: string): {
  dueDate: string;
  legalBasis: string;
} {
  const year = Number(closureDate.slice(0, 4));
  return {
    dueDate: `${year + 1}-04-30`,
    legalBasis:
      "art. 45 ust. 1 ustawy o PIT (zeznanie roczne do 30 kwietnia roku następującego po roku podatkowym)",
  };
}

export function assetDisposalNote(): string {
  return "Sprzedaż składników majątku pozostałych po likwidacji przed upływem 6 lat, licząc od pierwszego dnia miesiąca następującego po miesiącu likwidacji, jest przychodem z działalności (art. 14 ust. 2 pkt 17 ustawy o PIT) — sama likwidacja przychodu nie tworzy.";
}

export function retentionUntil(baseDate: string): {
  retentionUntil: string;
  legalBasis: string;
} {
  const year = Number(baseDate.slice(0, 4));
  return {
    retentionUntil: `${year + 5}-12-31`,
    legalBasis:
      "art. 74 ust. 1 ustawy o rachunkowości (księgi rachunkowe 5 lat od początku roku następującego po roku obrotowym) i art. 86 § 1 Ordynacji podatkowej (dokumenty podatkowe do upływu przedawnienia zobowiązania, 5 lat)",
  };
}

/* --------------------------- definicje etapów -------------------------- */

export interface LifecycleStageDef {
  readonly key: string;
  readonly titlePl: string;
  readonly titleEn: string;
  readonly detailPl: string;
  readonly detailEn: string;
  readonly requiredArtifacts: readonly string[];
  readonly requiredFiling: string | null;
}

function stage(
  key: string,
  titlePl: string,
  titleEn: string,
  detailPl: string,
  detailEn: string,
  requiredArtifacts: readonly string[] = [],
  requiredFiling: string | null = null,
): LifecycleStageDef {
  return { key, titlePl, titleEn, detailPl, detailEn, requiredArtifacts, requiredFiling };
}

export function stageDefs(
  kind: LifecycleKind,
  subtype: string | null,
): readonly LifecycleStageDef[] {
  switch (kind) {
    case "jdg_suspension":
      return [
        stage(
          "conditions", "Warunki zawieszenia", "Suspension conditions",
          "Silnik sprawdza warunek z art. 22 Prawa przedsiębiorców (brak pracowników na umowę o pracę poza dopuszczonymi urlopami) i okres zawieszenia (min. 30 dni). Bez spełnienia warunków etap jest zablokowany.",
          "The engine checks the Article 22 Entrepreneurs' Law condition (no employees on employment contracts beyond permitted leave) and the suspension period (min. 30 days). The stage stays blocked until the conditions hold.",
          ["suspension-conditions"],
        ),
        stage(
          "ceidg-filing", "Zgłoszenie zawieszenia w CEIDG", "CEIDG suspension filing",
          "Wniosek CEIDG-1 o zawieszenie składasz sam (biznes.gov.pl / urząd gminy) — SALDO nie ma kanału składania. Etap zamkniesz po potwierdzeniu złożenia z datą i sygnaturą wniosku.",
          "You file the CEIDG-1 suspension yourself (biznes.gov.pl / municipal office) — SALDO has no filing channel. Close this stage after confirming the filing with its date and reference.",
          [], "ceidg-suspension",
        ),
        stage(
          "effects", "Skutki ZUS i podatkowe", "ZUS and tax effects",
          "Dokument sprawy: brak składek społecznych i zdrowotnej za okres zawieszenia, brak zaliczek PIT, wstrzymana amortyzacja, ryzyko wykreślenia z rejestru VAT po 6 miesiącach.",
          "Case document: no social or health contributions during suspension, no PIT advances, depreciation paused, VAT-register removal risk after 6 months.",
          ["suspension-effects"],
        ),
        stage(
          "resume", "Wznowienie działalności", "Resuming the business",
          "Wznowienie następuje z datą z pierwotnego zgłoszenia albo na wniosek CEIDG-1. Gdy zawieszenie obejmuje przełom roku albo zmienił się stan towarów, wymagany jest spis z natury przy wznowieniu.",
          "Resumption takes effect on the date from the original filing or via a CEIDG-1 application. If the suspension spans a year-end or stock changed, a stocktake at resumption is required.",
          [], "ceidg-resumption",
        ),
      ];
    case "jdg_closure":
      return [
        stage(
          "stocktake-assets", "Remanent likwidacyjny i wykaz składników majątku", "Liquidation stocktake and asset list",
          "Remanent liczony z sald magazynu co do grosza oraz wykaz składników majątku (art. 24 ust. 3a PIT) z magazynu i rejestru środków trwałych.",
          "The stocktake is computed from warehouse balances to the grosz, and the asset list (Article 24(3a) PIT Act) comes from the warehouse and the fixed-asset register.",
          ["stocktake", "asset-list"],
        ),
        stage(
          "vat", "Rozliczenie VAT przy likwidacji", "VAT settlement on closure",
          "Podatek należny od towarów objętych spisem (art. 14 ustawy o VAT) liczony z remanentu; zgłoszenie VAT-Z o zaprzestaniu czynności składasz do urzędu skarbowego w 7 dni.",
          "Tax due on stocktake goods (Article 14 VAT Act) computed from the stocktake; the VAT-Z notice of ceasing taxable activities is filed with the tax office within 7 days.",
          ["vat-settlement"], "vat-z",
        ),
        stage(
          "zus", "Wyrejestrowanie w ZUS", "ZUS deregistration",
          "SALDO przygotowuje dane do ZUS ZWUA/ZWPA; zgłoszenia składasz przez PUE ZUS w terminie 7 dni od zaprzestania działalności.",
          "SALDO prepares the ZUS ZWUA/ZWPA data; you file via PUE ZUS within 7 days of ceasing the activity.",
          ["zus-deregistration-data"], "zus-deregistration",
        ),
        stage(
          "ceidg-closure", "Wykreślenie z CEIDG", "CEIDG removal",
          "Wniosek o wykreślenie z CEIDG składasz sam w terminie 7 dni od trwałego zaprzestania działalności; etap zamkniesz dowodem złożenia.",
          "You file the CEIDG removal yourself within 7 days of permanently ceasing the activity; close this stage with filing evidence.",
          [], "ceidg-closure",
        ),
        stage(
          "final-tax", "Ostatni PIT i zamknięcie ksiąg", "Final PIT and closing the books",
          "Podsumowanie sprawy: termin ostatniego zeznania rocznego (30 kwietnia następnego roku) i zasada 6 lat dla sprzedaży składników po likwidacji.",
          "Case summary: the final annual return deadline (30 April of the following year) and the 6-year rule for selling assets left after closure.",
          ["final-tax-summary"],
        ),
        stage(
          "archive", "Archiwizacja dokumentacji", "Records retention",
          "Plan retencji: dokumentacja księgowa i podatkowa co najmniej 5 lat; po ukończeniu procesu organizacja w SALDO przechodzi w tryb tylko do odczytu z eksportem.",
          "Retention plan: accounting and tax records for at least 5 years; after completion the organization in SALDO becomes read-only with export.",
          ["archive-plan"],
        ),
      ];
    case "company_liquidation":
      return [
        stage(
          "resolution", "Uchwała o rozwiązaniu spółki", "Dissolution resolution",
          "Uchwała wspólników o rozwiązaniu spółki i otwarciu likwidacji (art. 246 § 1, art. 270 pkt 2 KSH) z likwidatorami — zapis z modułu Governance albo z danych podanych w sprawie.",
          "Shareholders' resolution dissolving the company and opening liquidation (Articles 246(1), 270(2) Commercial Companies Code) with liquidators — recorded from Governance or from data given in the case.",
          ["resolution-record"],
        ),
        stage(
          "krs-opening", "Zgłoszenie otwarcia likwidacji do KRS", "KRS liquidation-opening filing",
          "Otwarcie likwidacji, likwidatorów i sposób reprezentacji zgłasza się do KRS w 7 dni od uchwały (PRS). SALDO przygotowuje dane — zgłoszenie składa człowiek.",
          "The opening of liquidation, the liquidators and representation are reported to the KRS within 7 days of the resolution (PRS). SALDO prepares the data — a human files it.",
          [], "krs-liquidation-opening",
        ),
        stage(
          "msig", "Ogłoszenie w MSiG i wezwanie wierzycieli", "MSiG announcement and creditor call",
          "Likwidatorzy ogłaszają rozwiązanie i otwarcie likwidacji w Monitorze Sądowym i Gospodarczym, wzywając wierzycieli do zgłoszenia wierzytelności w 3 miesiące (art. 279 KSH). Od publikacji biegną terminy ustawowe sprawy.",
          "The liquidators announce the dissolution and opening of liquidation in the Court and Business Gazette, calling on creditors to report claims within 3 months (Article 279). Statutory deadlines of the case run from publication.",
          ["msig-announcement"], "msig-announcement",
        ),
        stage(
          "opening-balance", "Bilans otwarcia likwidacji", "Liquidation opening balance sheet",
          "Pakiet danych SALDO do bilansu otwarcia (zapasy, środki trwałe) oraz jawny status zakresu CIT. Bilans sporządza likwidator po zamknięciu ksiąg na dzień poprzedzający otwarcie likwidacji.",
          "SALDO's data package for the opening balance sheet (stock, fixed assets) plus the explicit CIT scope status. The liquidator prepares the balance sheet after closing the books on the day before liquidation opens.",
          ["opening-balance-data"],
        ),
        stage(
          "creditors", "Wierzytelności: zgłoszenia i zaspokojenie", "Creditors: claims and satisfaction",
          "Rejestr zgłoszonych wierzytelności ze zgłoszeń wierzycieli (nie z domysłów); wierzytelności sporne zabezpiecza się przed podziałem majątku.",
          "A register of creditor claims from actual creditor reports (never guesses); disputed claims are secured before any asset distribution.",
          ["creditor-register"],
        ),
        stage(
          "distribution", "Podział majątku między wspólników", "Distribution of remaining assets",
          "Podział nie wcześniej niż 6 miesięcy od ogłoszenia MSiG i dopiero po zaspokojeniu lub zabezpieczeniu wierzycieli; suma udziałów musi równać się majątkowi do podziału co do grosza.",
          "Distribution no earlier than 6 months after the MSiG announcement and only after creditors are satisfied or secured; the shares must sum to the distributable assets to the grosz.",
          ["distribution-plan"],
        ),
        stage(
          "report", "Sprawozdanie likwidacyjne", "Liquidation report",
          "Szkic sprawozdania likwidacyjnego z danych sprawy (art. 288 § 1 KSH) do zatwierdzenia przez wspólników.",
          "A draft liquidation report from case data (Article 288(1)) for shareholder approval.",
          ["liquidation-report"],
        ),
        stage(
          "krs-removal", "Wykreślenie spółki z KRS", "Removal from the KRS",
          "Wniosek o wykreślenie spółki z KRS po zakończeniu likwidacji (PRS) — składa człowiek; etap zamkniesz dowodem złożenia.",
          "The motion to remove the company from the KRS after liquidation ends (PRS) — filed by a human; close this stage with filing evidence.",
          [], "krs-removal",
        ),
        stage(
          "archive", "Przechowanie ksiąg po wykreśleniu", "Book retention after removal",
          "Księgi i dokumenty rozwiązanej spółki oddaje się wskazanej osobie na przechowanie (art. 287 KSH), nie krócej niż okres z ustawy o rachunkowości.",
          "The dissolved company's books and documents go to the designated custodian (Article 287), for no less than the Accounting Act retention period.",
          ["archive-plan"],
        ),
      ];
    case "foundation_dissolution":
      return [
        stage(
          "resolution", "Uchwała organu o rozwiązaniu", "Governing-body dissolution resolution",
          subtype === "family_foundation"
            ? "Uchwała zgromadzenia beneficjentów o rozwiązaniu fundacji rodzinnej (art. 102–107 ustawy o fundacji rodzinnej) z likwidatorem."
            : "Uchwała właściwego organu fundacji o rozwiązaniu i likwidacji wg statutu (art. 15 ustawy o fundacjach) z likwidatorami.",
          subtype === "family_foundation"
            ? "Resolution of the beneficiaries' assembly dissolving the family foundation (Articles 102–107 of the Family Foundation Act) with a liquidator."
            : "Resolution of the foundation's competent body on dissolution and liquidation under the statute (Article 15 of the Foundations Act) with liquidators.",
          ["resolution-record"],
        ),
        stage(
          "asset-destination", "Przeznaczenie majątku wg statutu", "Asset destination under the statute",
          "Majątek pozostały po likwidacji przeznacza się zgodnie ze statutem; SALDO zapisuje postanowienie statutu podane przez użytkownika — nie dopowiada go.",
          "Assets remaining after liquidation go where the statute provides; SALDO records the statute provision given by the user — it never invents it.",
          ["asset-destination-plan"],
        ),
        stage(
          "krs-opening", "Zgłoszenie likwidacji do KRS", "KRS liquidation filing",
          "Otwarcie likwidacji i likwidatorów zgłasza się do KRS (PRS) — składa człowiek; etap zamkniesz dowodem złożenia.",
          "The opening of liquidation and the liquidators are reported to the KRS (PRS) — filed by a human; close this stage with filing evidence.",
          [], "krs-liquidation-opening",
        ),
        stage(
          "report", "Sprawozdanie z likwidacji", "Liquidation report",
          "Szkic sprawozdania likwidacyjnego z danych sprawy do przyjęcia przez właściwy organ.",
          "A draft liquidation report from case data for adoption by the competent body.",
          ["liquidation-report"],
        ),
        stage(
          "krs-removal", "Wykreślenie fundacji z KRS", "Removal from the KRS",
          "Wniosek o wykreślenie z KRS po zakończeniu likwidacji (PRS) — składa człowiek; etap zamkniesz dowodem złożenia.",
          "The motion to remove the foundation from the KRS after liquidation ends (PRS) — filed by a human; close this stage with filing evidence.",
          [], "krs-removal",
        ),
        stage(
          "archive", "Archiwizacja dokumentacji", "Records retention",
          "Plan retencji dokumentacji (co najmniej 5 lat); po ukończeniu procesu organizacja w SALDO przechodzi w tryb tylko do odczytu z eksportem.",
          "Records retention plan (at least 5 years); after completion the organization in SALDO becomes read-only with export.",
          ["archive-plan"],
        ),
      ];
  }
}

/* ------------------------------ bramki etapów ---------------------------- */

export interface StageGateResult {
  readonly status: "ok" | "blocked";
  readonly reasons: readonly string[];
}

export function canCompleteStage(input: {
  stageKey: string;
  requiredArtifacts: readonly string[];
  requiredFiling: string | null;
  artifactKindsPresent: readonly string[];
  filings: readonly { filingKind: string; status: string }[];
}): StageGateResult {
  const reasons: string[] = [];
  for (const kind of input.requiredArtifacts) {
    if (!input.artifactKindsPresent.includes(kind)) {
      reasons.push(`Brak wymaganego dokumentu/danych etapu: ${kind} — wygeneruj dokument z danych sprawy przed ukończeniem etapu.`);
    }
  }
  if (input.requiredFiling) {
    const filing = input.filings.find((f) => f.filingKind === input.requiredFiling);
    if (!filing || filing.status !== "submitted_confirmed") {
      reasons.push(
        `Brak potwierdzonego złożenia ${input.requiredFiling} — status „złożone” wymaga dowodu ręcznego złożenia (data + sygnatura/UPO); SALDO nie składa wniosków do CEIDG/KRS.`,
      );
    }
  }
  return { status: reasons.length === 0 ? "ok" : "blocked", reasons };
}

/**
 * SALDO VEHICLES & TRIPS — pojazdy, paliwo, kilometrówka, delegacje.
 *
 * Obliczenia są deterministyczne, w groszach (waluta obca: w jej
 * jednostkach minor), wyłącznie arytmetyka całkowita — żaden LLM nie
 * liczy podatków ani diet. Każda reguła ma źródło prawne i wersję;
 * brak reguły dla roku/kraju = jawny brak (null / status), nigdy
 * ekstrapolacja. Zweryfikowano 2026-12-15; źródła: docs/VEHICLES_TRIPS.md.
 */

export const VEHICLE_TAX_RULES_VERSION = "VEHICLES-TAX-2026.1";
export const MILEAGE_RULES_VERSION = "MILEAGE-2023.1";
export const PERDIEM_RULES_VERSION = "PERDIEM-2023.1";

/** Reguły VAT/PIT-CIT dla samochodów obowiązują w tym kształcie od
 * 2019-01-01; zweryfikowane do 2026 włącznie. Dla 2027+ silnik
 * zwraca jawny brak reguł (null), dopóki ktoś ich nie zweryfikuje. */
export const VEHICLE_TAX_RULES_THROUGH_YEAR = 2026;

export type VehicleKind =
  | "passenger_car"
  | "truck"
  | "motorcycle"
  | "moped"
  | "other";

export type UsageMode = "business_only" | "mixed" | "private_with_log";

function pctOf(amountMinor: number, pct: number): number {
  // half-up, arytmetyka całkowita
  return Number((BigInt(amountMinor) * BigInt(pct) + 50n) / 100n);
}

function thirdOf(amountMinor: number): number {
  return Number((BigInt(amountMinor) * 2n + 3n) / 6n); // round(x/3) half-up-ish
}

/* ------------------------- VAT / PIT-CIT pojazdu ------------------------ */

export interface VehicleDeductionInput {
  readonly year: number;
  readonly vehicleKind: VehicleKind;
  readonly usageMode: UsageMode;
  readonly vat26Filed: boolean;
  readonly mileageLogKept: boolean;
  readonly netMinor: number;
  readonly vatMinor: number;
}

export interface VehicleDeductionLine {
  readonly label: string;
  readonly legalBasis: string;
  readonly minor: number;
}

export interface VehicleDeduction {
  readonly status: "computed" | "blocked" | "no_rules";
  readonly ruleVersion: string;
  readonly reasons: readonly string[];
  readonly vatPct: number | null;
  readonly vatDeductibleMinor: number | null;
  readonly vatNonDeductibleMinor: number | null;
  readonly incomePct: number | null;
  /** Koszt uzyskania przychodu = netto + nieodliczony VAT, × limit %. */
  readonly incomeCostMinor: number | null;
  readonly lines: readonly VehicleDeductionLine[];
}

const VAT_ACT_BASIS =
  "art. 86a ustawy o VAT (Dz.U. 2011 nr 177 poz. 1054 z późn. zm.)";
const PIT_BASIS_MIXED =
  "art. 23 ust. 1 pkt 46 ustawy o PIT / art. 16 ust. 1 pkt 51 ustawy o CIT (limit 75%)";
const PIT_BASIS_PRIVATE =
  "art. 23 ust. 1 pkt 46 ustawy o PIT / art. 16 ust. 1 pkt 51 ustawy o CIT (limit 20%, ewidencja przebiegu)";
const PIT_BASIS_FULL =
  "art. 23 ust. 1 pkt 46 ustawy o PIT / art. 16 ust. 1 pkt 51 ustawy o CIT (100% przy użytku wyłącznie firmowym i ewidencji przebiegu)";

export function vehicleDeduction(
  input: VehicleDeductionInput,
): VehicleDeduction {
  const base: VehicleDeduction = {
    status: "no_rules",
    ruleVersion: VEHICLE_TAX_RULES_VERSION,
    reasons: [],
    vatPct: null,
    vatDeductibleMinor: null,
    vatNonDeductibleMinor: null,
    incomePct: null,
    incomeCostMinor: null,
    lines: [],
  };
  if (input.year < 2019 || input.year > VEHICLE_TAX_RULES_THROUGH_YEAR) {
    return {
      ...base,
      reasons: [
        `Brak zweryfikowanych reguł podatkowych pojazdów dla roku ${input.year} (reguły ${VEHICLE_TAX_RULES_VERSION} obejmują lata 2019–${VEHICLE_TAX_RULES_THROUGH_YEAR}). SALDO nie ekstrapoluje przepisów.`,
      ],
    };
  }
  if (input.netMinor < 0 || input.vatMinor < 0) {
    return { ...base, status: "blocked", reasons: ["Kwoty kosztu nie mogą być ujemne."] };
  }

  // Pojazdy inne niż samochody osobowe (ciężarowe): pełne odliczenie
  // VAT i 100% kosztu — bez reżimu art. 86a dla aut osobowych.
  if (input.vehicleKind === "truck") {
    const incomeCost = input.netMinor + 0; // VAT w pełni odliczony
    return {
      status: "computed",
      ruleVersion: VEHICLE_TAX_RULES_VERSION,
      reasons: [],
      vatPct: 100,
      vatDeductibleMinor: input.vatMinor,
      vatNonDeductibleMinor: 0,
      incomePct: 100,
      incomeCostMinor: incomeCost,
      lines: [
        { label: "VAT odliczany 100% (pojazd inny niż samochód osobowy)", legalBasis: "art. 86 ustawy o VAT", minor: input.vatMinor },
        { label: "Koszt uzyskania przychodu 100% netto", legalBasis: "art. 22 ust. 1 ustawy o PIT / art. 15 ust. 1 ustawy o CIT", minor: incomeCost },
      ],
    };
  }
  if (input.vehicleKind !== "passenger_car") {
    return {
      ...base,
      status: "blocked",
      reasons: [
        "Reguły odliczeń SALDO obejmują samochody osobowe i pojazdy ciężarowe; dla tego rodzaju pojazdu brak zweryfikowanej reguły — koszt rozlicz poza modułem.",
      ],
    };
  }

  if (input.usageMode === "business_only") {
    const missing: string[] = [];
    if (!input.vat26Filed) missing.push("brak zgłoszenia VAT-26");
    if (!input.mileageLogKept) missing.push("brak pełnej ewidencji przebiegu pojazdu");
    if (missing.length > 0) {
      return {
        ...base,
        status: "blocked",
        reasons: [
          `Deklarowane używanie wyłącznie firmowe z odliczeniem 100% VAT wymaga: ${missing.join(", ")}. SALDO nie obniża po cichu do 50% — uzupełnij warunki albo zmień sposób używania na mieszany.`,
        ],
      };
    }
    return {
      status: "computed",
      ruleVersion: VEHICLE_TAX_RULES_VERSION,
      reasons: [],
      vatPct: 100,
      vatDeductibleMinor: input.vatMinor,
      vatNonDeductibleMinor: 0,
      incomePct: 100,
      incomeCostMinor: input.netMinor,
      lines: [
        { label: "VAT odliczany 100% (użytek wyłącznie firmowy, VAT-26 i ewidencja przebiegu)", legalBasis: `${VAT_ACT_BASIS}, art. 86a ust. 4 pkt 1 i ust. 12`, minor: input.vatMinor },
        { label: "Koszt uzyskania przychodu 100% netto", legalBasis: PIT_BASIS_FULL, minor: input.netMinor },
      ],
    };
  }

  const vatPct = 50;
  const incomePct = input.usageMode === "mixed" ? 75 : 20;
  const vatDeductible = pctOf(input.vatMinor, vatPct);
  const vatNonDeductible = input.vatMinor - vatDeductible;
  const costBase = input.netMinor + vatNonDeductible;
  const incomeCost = pctOf(costBase, incomePct);
  return {
    status: "computed",
    ruleVersion: VEHICLE_TAX_RULES_VERSION,
    reasons: [],
    vatPct,
    vatDeductibleMinor: vatDeductible,
    vatNonDeductibleMinor: vatNonDeductible,
    incomePct,
    incomeCostMinor: incomeCost,
    lines: [
      { label: "VAT odliczany 50%", legalBasis: `${VAT_ACT_BASIS}, art. 86a ust. 1`, minor: vatDeductible },
      { label: "VAT nieodliczony (wchodzi w podstawę kosztu)", legalBasis: VAT_ACT_BASIS, minor: vatNonDeductible },
      {
        label: input.usageMode === "mixed"
          ? "Koszt uzyskania przychodu 75% (użytek mieszany)"
          : "Koszt uzyskania przychodu 20% (pojazd prywatny używany firmowo, ewidencja przebiegu)",
        legalBasis: input.usageMode === "mixed" ? PIT_BASIS_MIXED : PIT_BASIS_PRIVATE,
        minor: incomeCost,
      },
    ],
  };
}

/* ------------------------------ Kilometrówka ---------------------------- */

/**
 * Stawki maksymalne za 1 km przebiegu (rozporządzenie Ministra
 * Infrastruktury z 25.03.2002 r., Dz.U. nr 27 poz. 271 z późn. zm.;
 * od 17.01.2023 stawki po nowelizacji Dz.U. 2023 poz. 5).
 * Zwraca grosze za 1 km albo null, gdy stawki nie da się ustalić
 * (np. samochód bez podanej pojemności silnika).
 */
export function mileageRateMinorPerKm(input: {
  vehicleKind: VehicleKind;
  engineCapacityCm3: number | null;
  date: string; // YYYY-MM-DD
}): number | null {
  const modern = input.date >= "2023-01-17";
  switch (input.vehicleKind) {
    case "passenger_car": {
      if (input.engineCapacityCm3 == null) return null;
      if (modern) return input.engineCapacityCm3 <= 900 ? 89 : 115;
      // stawki sprzed 17.01.2023: 0,5214 zł / 0,8358 zł — w groszach
      // z dokładnością do 0,01 gr nie istnieją; zwracamy wartość
      // w dziesiątych grosza zaokrągloną half-up do grosza w rozliczeniu.
      return input.engineCapacityCm3 <= 900 ? 52 : 84;
    }
    case "motorcycle":
      return modern ? 69 : 23;
    case "moped":
      return modern ? 42 : 14;
    default:
      return null;
  }
}

/** Kwota kilometrówki: km podane w dziesiątych (np. 1234 = 123,4 km). */
export function mileageAmountMinor(kmTenths: number, rateMinorPerKm: number): number {
  if (!Number.isSafeInteger(kmTenths) || kmTenths <= 0) {
    throw new Error("Przebieg musi być dodatni (dziesiąte kilometra).");
  }
  return Number((BigInt(kmTenths) * BigInt(rateMinorPerKm) + 5n) / 10n);
}

/* --------------------------- Anomalie spalania -------------------------- */

export interface ConsumptionCheck {
  readonly status: "ok" | "anomaly" | "no_data";
  readonly actualL100km: number | null;
  readonly normL100km: number | null;
  readonly deviationPct: number | null;
  readonly totalKm: number;
  readonly totalLiters: number;
  readonly note: string;
}

/**
 * Odchylenie rzeczywistego spalania od normy pojazdu. Alert jest
 * wyłącznie sygnałem liczbowym do weryfikacji przez człowieka —
 * nie oskarżeniem i nie dowodem nadużycia.
 */
export function consumptionCheck(input: {
  normL100km: number | null;
  totalLiters: number;
  totalKm: number;
  thresholdPct?: number;
}): ConsumptionCheck {
  const threshold = input.thresholdPct ?? 20;
  if (input.normL100km == null || input.totalKm <= 0 || input.totalLiters <= 0) {
    return {
      status: "no_data",
      actualL100km: null,
      normL100km: input.normL100km,
      deviationPct: null,
      totalKm: input.totalKm,
      totalLiters: input.totalLiters,
      note: "Brak normy spalania albo brak danych o tankowaniach i przebiegu — anomalii nie da się policzyć.",
    };
  }
  const actual = (input.totalLiters * 100) / input.totalKm;
  const deviation = ((actual - input.normL100km) / input.normL100km) * 100;
  const roundedActual = Math.round(actual * 100) / 100;
  const roundedDeviation = Math.round(deviation * 10) / 10;
  if (deviation > threshold) {
    return {
      status: "anomaly",
      actualL100km: roundedActual,
      normL100km: input.normL100km,
      deviationPct: roundedDeviation,
      totalKm: input.totalKm,
      totalLiters: input.totalLiters,
      note: `Spalanie ${roundedActual} l/100 km przekracza normę pojazdu ${input.normL100km} l/100 km o ${roundedDeviation}% (próg ${threshold}%). To sygnał do weryfikacji (styl jazdy, stan techniczny, błędy danych), nie dowód nadużycia.`,
    };
  }
  return {
    status: "ok",
    actualL100km: roundedActual,
    normL100km: input.normL100km,
    deviationPct: roundedDeviation,
    totalKm: input.totalKm,
    totalLiters: input.totalLiters,
    note: `Spalanie ${roundedActual} l/100 km mieści się w progu ${threshold}% od normy ${input.normL100km} l/100 km.`,
  };
}

/** Dopasowanie numeru rejestracyjnego w tekście dokumentu (KSeF/OCR). */
export function plateFoundInText(text: string, registrationNumber: string): boolean {
  const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const plate = norm(registrationNumber);
  if (plate.length < 4) return false;
  return norm(text).includes(plate);
}

/* -------------------------------- Delegacje ----------------------------- */

export const DOMESTIC_PERDIEM_MINOR = 4500; // 45,00 zł
export const DOMESTIC_HOTEL_LIMIT_MINOR = 90000; // 20 × dieta = 900,00 zł
export const DOMESTIC_NIGHT_LUMP_MINOR = 6750; // 150% diety = 67,50 zł
export const DOMESTIC_LOCAL_TRANSPORT_MINOR = 900; // 20% diety = 9,00 zł

export interface ForeignPerDiem {
  readonly countryCode: string;
  readonly countryNamePl: string;
  readonly currency: string;
  readonly perDiemMinor: number;
  /** null = limit niezweryfikowany — jawny brak, nie zgadywanie. */
  readonly hotelLimitMinor: number | null;
}

/**
 * Tabela załącznika do rozporządzenia MPiPS z 29.01.2013 r. w sprawie
 * należności z tytułu podróży służbowej (t.j. Dz.U. 2023 poz. 2190).
 * Podzbiór krajów zweryfikowany 2026-12-15 w dwóch niezależnych
 * publikacjach stawek; kraj spoza tabeli = jawny brak reguły.
 */
export const FOREIGN_PERDIEM_TABLE: readonly ForeignPerDiem[] = [
  { countryCode: "DE", countryNamePl: "Niemcy", currency: "EUR", perDiemMinor: 4900, hotelLimitMinor: 17000 },
  { countryCode: "CZ", countryNamePl: "Czechy", currency: "EUR", perDiemMinor: 4100, hotelLimitMinor: 12000 },
  { countryCode: "AT", countryNamePl: "Austria", currency: "EUR", perDiemMinor: 5700, hotelLimitMinor: 15000 },
  { countryCode: "FR", countryNamePl: "Francja", currency: "EUR", perDiemMinor: 5500, hotelLimitMinor: 20000 },
  { countryCode: "IT", countryNamePl: "Włochy", currency: "EUR", perDiemMinor: 5300, hotelLimitMinor: 19200 },
  { countryCode: "GB", countryNamePl: "Wielka Brytania", currency: "GBP", perDiemMinor: 4500, hotelLimitMinor: 22000 },
  { countryCode: "SK", countryNamePl: "Słowacja", currency: "EUR", perDiemMinor: 4700, hotelLimitMinor: null },
  { countryCode: "LT", countryNamePl: "Litwa", currency: "EUR", perDiemMinor: 4500, hotelLimitMinor: null },
  { countryCode: "SI", countryNamePl: "Słowenia", currency: "EUR", perDiemMinor: 4500, hotelLimitMinor: null },
  { countryCode: "BE", countryNamePl: "Belgia", currency: "EUR", perDiemMinor: 5500, hotelLimitMinor: null },
  { countryCode: "ES", countryNamePl: "Hiszpania", currency: "EUR", perDiemMinor: 5000, hotelLimitMinor: null },
  { countryCode: "PT", countryNamePl: "Portugalia", currency: "EUR", perDiemMinor: 4900, hotelLimitMinor: null },
  { countryCode: "US", countryNamePl: "Stany Zjednoczone", currency: "USD", perDiemMinor: 5900, hotelLimitMinor: null },
];

export function foreignPerDiem(countryCode: string): ForeignPerDiem | null {
  return FOREIGN_PERDIEM_TABLE.find((c) => c.countryCode === countryCode) ?? null;
}

export interface MealCounts {
  readonly breakfasts: number;
  readonly lunches: number;
  readonly dinners: number;
}

export interface PerDiemResult {
  readonly status: "computed" | "no_rules";
  readonly ruleVersion: string;
  readonly currency: string;
  readonly fullDays: number;
  readonly remainderHours: number;
  readonly grossMinor: number | null;
  readonly mealDeductionMinor: number | null;
  readonly netMinor: number | null;
  readonly note: string;
}

function durationParts(startsAt: string, endsAt: string): { totalMinutes: number; fullDays: number; remainderHours: number } {
  const start = Date.parse(startsAt);
  const end = Date.parse(endsAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    throw new Error("Delegacja musi kończyć się po rozpoczęciu.");
  }
  const totalMinutes = Math.floor((end - start) / 60000);
  const fullDays = Math.floor(totalMinutes / 1440);
  const remainderHours = (totalMinutes - fullDays * 1440) / 60;
  return { totalMinutes, fullDays, remainderHours };
}

/**
 * Dieta krajowa (rozporządzenie MPiPS 29.01.2013, t.j. Dz.U. 2023
 * poz. 2190, § 7): podróż do 24 h — <8 h: 0; 8–12 h: 50%; >12 h: 100%.
 * Dłuższa: pełne doby 100%, ostatnia rozpoczęta doba do 8 h: 50%,
 * ponad 8 h: 100%. Pomniejszenia za bezpłatne posiłki: śniadanie 25%,
 * obiad 50%, kolacja 25% diety.
 */
export function domesticPerDiem(input: {
  startsAt: string;
  endsAt: string;
  meals: MealCounts;
}): PerDiemResult {
  const { totalMinutes, fullDays, remainderHours } = durationParts(input.startsAt, input.endsAt);
  let unitsNumerator: number; // w połówkach diety: 2 = pełna dieta
  if (totalMinutes < 24 * 60) {
    const hours = totalMinutes / 60;
    unitsNumerator = hours < 8 ? 0 : hours <= 12 ? 1 : 2;
  } else {
    unitsNumerator = fullDays * 2 + (remainderHours === 0 ? 0 : remainderHours <= 8 ? 1 : 2);
  }
  const gross = (DOMESTIC_PERDIEM_MINOR * unitsNumerator) / 2;
  const deduction =
    pctOf(DOMESTIC_PERDIEM_MINOR, 25) * input.meals.breakfasts +
    pctOf(DOMESTIC_PERDIEM_MINOR, 50) * input.meals.lunches +
    pctOf(DOMESTIC_PERDIEM_MINOR, 25) * input.meals.dinners;
  const mealDeduction = Math.min(deduction, gross);
  return {
    status: "computed",
    ruleVersion: PERDIEM_RULES_VERSION,
    currency: "PLN",
    fullDays,
    remainderHours: Math.round(remainderHours * 100) / 100,
    grossMinor: gross,
    mealDeductionMinor: mealDeduction,
    netMinor: gross - mealDeduction,
    note: "Dieta krajowa 45,00 zł/dobę; pomniejszenia za bezpłatne posiłki: śniadanie 25%, obiad 50%, kolacja 25% (§ 7 rozporządzenia, t.j. Dz.U. 2023 poz. 2190).",
  };
}

/**
 * Dieta zagraniczna (§ 13–14 rozporządzenia): pełne doby 100%;
 * niepełna doba: do 8 h — 1/3, ponad 8 do 12 h — 50%, ponad 12 h —
 * 100%. Pomniejszenia za posiłki: śniadanie 15%, obiad 30%, kolacja 30%.
 */
export function foreignPerDiemCalc(input: {
  countryCode: string;
  startsAt: string;
  endsAt: string;
  meals: MealCounts;
}): PerDiemResult {
  const table = foreignPerDiem(input.countryCode);
  if (!table) {
    const { fullDays, remainderHours } = durationParts(input.startsAt, input.endsAt);
    return {
      status: "no_rules",
      ruleVersion: PERDIEM_RULES_VERSION,
      currency: "",
      fullDays,
      remainderHours: Math.round(remainderHours * 100) / 100,
      grossMinor: null,
      mealDeductionMinor: null,
      netMinor: null,
      note: `Brak zweryfikowanej stawki diety dla kraju ${input.countryCode} w tabeli SALDO (${PERDIEM_RULES_VERSION}). Stawkę określa załącznik do rozporządzenia (t.j. Dz.U. 2023 poz. 2190) — SALDO jej nie zgaduje.`,
    };
  }
  const { totalMinutes, fullDays, remainderHours } = durationParts(input.startsAt, input.endsAt);
  const rate = table.perDiemMinor;
  let gross: number;
  if (totalMinutes < 24 * 60) {
    const hours = totalMinutes / 60;
    gross = hours <= 8 ? thirdOf(rate) : hours <= 12 ? pctOf(rate, 50) : rate;
  } else {
    const remainder = remainderHours === 0 ? 0 : remainderHours <= 8 ? thirdOf(rate) : remainderHours <= 12 ? pctOf(rate, 50) : rate;
    gross = fullDays * rate + remainder;
  }
  const deduction =
    pctOf(rate, 15) * input.meals.breakfasts +
    pctOf(rate, 30) * input.meals.lunches +
    pctOf(rate, 30) * input.meals.dinners;
  const mealDeduction = Math.min(deduction, gross);
  return {
    status: "computed",
    ruleVersion: PERDIEM_RULES_VERSION,
    currency: table.currency,
    fullDays,
    remainderHours: Math.round(remainderHours * 100) / 100,
    grossMinor: gross,
    mealDeductionMinor: mealDeduction,
    netMinor: gross - mealDeduction,
    note: `Dieta ${table.countryNamePl}: ${rate / 100} ${table.currency}/dobę wg załącznika do rozporządzenia (t.j. Dz.U. 2023 poz. 2190); pomniejszenia: śniadanie 15%, obiad 30%, kolacja 30%.`,
  };
}

export interface TripSettlementInput {
  readonly countryCode: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly meals: MealCounts;
  /** Noce bez rachunku, spełniające warunek odpoczynku (kraj: min. 6 h
   * między 21:00 a 7:00) — oświadcza rozliczający. */
  readonly nightsWithoutBill: number;
  readonly includeLocalTransport: boolean;
  /** Udokumentowane koszty noclegu w walucie delegacji (minor). */
  readonly documentedHotelMinor: number;
  readonly hotelNightsDocumented: number;
  /** Pozostałe udokumentowane koszty (przejazdy itp.), waluta delegacji. */
  readonly otherDocumentedMinor: number;
  readonly advanceMinor: number;
  /** Kurs PLN za 1 jednostkę waluty × 1 000 000 (opcjonalnie). */
  readonly fxRateMillionths?: number | null;
}

export interface TripSettlement {
  readonly status: "computed" | "no_rules";
  readonly ruleVersion: string;
  readonly currency: string;
  readonly perDiem: PerDiemResult;
  readonly nightLumpSumMinor: number | null;
  readonly hotelReimbursedMinor: number | null;
  readonly hotelCapNote: string | null;
  readonly localTransportMinor: number | null;
  readonly otherDocumentedMinor: number;
  readonly totalDueMinor: number | null;
  readonly advanceMinor: number;
  /** >0: dopłata dla podróżującego; <0: zwrot do organizacji. */
  readonly differenceMinor: number | null;
  readonly totalDuePlnMinor: number | null;
  readonly lines: readonly { label: string; minor: number | null }[];
}

export function settleTrip(input: TripSettlementInput): TripSettlement {
  const domestic = input.countryCode === "PL";
  const perDiem = domestic
    ? domesticPerDiem(input)
    : foreignPerDiemCalc({
        countryCode: input.countryCode,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        meals: input.meals,
      });
  const { fullDays, remainderHours } = perDiem;
  const startedDays = fullDays + (remainderHours > 0 ? 1 : 0) || 1;

  if (perDiem.status !== "computed" || perDiem.netMinor == null) {
    return {
      status: "no_rules",
      ruleVersion: PERDIEM_RULES_VERSION,
      currency: perDiem.currency,
      perDiem,
      nightLumpSumMinor: null,
      hotelReimbursedMinor: null,
      hotelCapNote: null,
      localTransportMinor: null,
      otherDocumentedMinor: input.otherDocumentedMinor,
      totalDueMinor: null,
      advanceMinor: input.advanceMinor,
      differenceMinor: null,
      totalDuePlnMinor: null,
      lines: [{ label: "Dieta", minor: null }],
    };
  }

  let nightLumpSum: number | null;
  let hotelCapNote: string | null = null;
  let hotelReimbursed: number | null;
  if (domestic) {
    nightLumpSum = input.nightsWithoutBill * DOMESTIC_NIGHT_LUMP_MINOR;
    const cap = DOMESTIC_HOTEL_LIMIT_MINOR * Math.max(1, input.hotelNightsDocumented);
    hotelReimbursed = Math.min(input.documentedHotelMinor, cap);
    if (input.documentedHotelMinor > cap) {
      hotelCapNote = `Udokumentowany nocleg przekracza limit 900,00 zł za dobę hotelową (20 × dieta, § 8 rozporządzenia) — zwrot ograniczony do ${cap / 100} zł; nadwyżkę pracodawca może uznać tylko dobrowolnie.`;
    }
  } else {
    const table = foreignPerDiem(input.countryCode);
    if (table && table.hotelLimitMinor != null) {
      nightLumpSum = input.nightsWithoutBill * pctOf(table.hotelLimitMinor, 25);
      const cap = table.hotelLimitMinor * Math.max(1, input.hotelNightsDocumented);
      hotelReimbursed = Math.min(input.documentedHotelMinor, cap);
      if (input.documentedHotelMinor > cap) {
        hotelCapNote = `Udokumentowany nocleg przekracza limit ${table.hotelLimitMinor / 100} ${table.currency} za dobę — zwrot ograniczony do limitu z załącznika do rozporządzenia.`;
      }
    } else {
      nightLumpSum = null;
      hotelReimbursed = input.documentedHotelMinor;
      hotelCapNote = "Limit noclegowy dla tego kraju nie został zweryfikowany w SALDO — udokumentowany koszt przyjęto bez kontroli limitu; zweryfikuj w załączniku do rozporządzenia.";
    }
  }

  const localTransport = input.includeLocalTransport
    ? domestic
      ? startedDays * DOMESTIC_LOCAL_TRANSPORT_MINOR
      : pctOf(perDiem.netMinor != null ? (foreignPerDiem(input.countryCode)?.perDiemMinor ?? 0) : 0, 10) * startedDays
    : 0;

  const totalDue =
    perDiem.netMinor +
    (nightLumpSum ?? 0) +
    (hotelReimbursed ?? 0) +
    localTransport +
    input.otherDocumentedMinor;

  const totalDuePln =
    input.fxRateMillionths && perDiem.currency !== "PLN"
      ? Number((BigInt(totalDue) * BigInt(input.fxRateMillionths) + 500_000n) / 1_000_000n)
      : perDiem.currency === "PLN"
        ? totalDue
        : null;

  return {
    status: "computed",
    ruleVersion: PERDIEM_RULES_VERSION,
    currency: perDiem.currency,
    perDiem,
    nightLumpSumMinor: nightLumpSum,
    hotelReimbursedMinor: hotelReimbursed,
    hotelCapNote,
    localTransportMinor: localTransport,
    otherDocumentedMinor: input.otherDocumentedMinor,
    totalDueMinor: totalDue,
    advanceMinor: input.advanceMinor,
    differenceMinor: totalDue - input.advanceMinor,
    totalDuePlnMinor: totalDuePln,
    lines: [
      { label: "Dieta (po pomniejszeniach za posiłki)", minor: perDiem.netMinor },
      { label: "Ryczałt za noclegi bez rachunku", minor: nightLumpSum },
      { label: "Zwrot udokumentowanych noclegów", minor: hotelReimbursed },
      { label: "Ryczałt na dojazdy miejscowe", minor: localTransport },
      { label: "Pozostałe udokumentowane koszty", minor: input.otherDocumentedMinor },
    ],
  };
}

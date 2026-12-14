/**
 * SALDO FINANCING — kalkulator finansowania: faktoring, pożyczka,
 * ubezpieczenia (porównanie zakresów), z odesłaniem do dostawcy.
 *
 * Decyzja właściciela 2026-12-14/15: kalkulator działa w aplikacji,
 * finalnie klient przechodzi do dostawcy zwykłym linkiem zewnętrznym.
 * SALDO NIE ma umowy partnerskiej z żadnym z tych dostawców, NIE ma
 * ich API i niczego nie wysyła ani nie składa wniosku w imieniu
 * klienta. Nie udajemy integracji, której nie ma.
 *
 * Zasady twarde:
 *  - obliczenia deterministyczne, w groszach, wyłącznie arytmetyka
 *    całkowita (BigInt pod spodem) — żaden LLM nie liczy finansów;
 *  - każda taryfa ma źródło i datę weryfikacji; taryfa starsza niż
 *    TARIFF_FRESHNESS_DAYS dni pokazuje się jako „do potwierdzenia
 *    u dostawcy” i NIE jest liczona;
 *  - tylko stawki publicznie opublikowane. Dostawca liczący koszt
 *    indywidualnie albo publikujący stawkę „od …” dostaje status
 *    estimate_minimum z jawną etykietą — nigdy udawanej dokładnej
 *    kwoty końcowej;
 *  - oferta niespełniająca warunków brzegowych jest pokazana jako
 *    odrzucona z powodami, nie ukrywana;
 *  - ubezpieczenia: SALDO nie sprzedaje polis (brak statusu agenta
 *    ubezpieczeniowego KNF) — wyłącznie porównanie zakresów i
 *    odesłanie; składka tylko z opublikowanej taryfy, inaczej
 *    „wycena u dostawcy”.
 */

export const TARIFF_FRESHNESS_DAYS = 180;

export interface TariffSource {
  readonly name: string;
  readonly url: string;
  /** Data weryfikacji taryfy u źródła, "YYYY-MM-DD". */
  readonly verifiedAt: string;
}

export type TariffFreshness = "verified" | "stale";

export function tariffFreshness(
  verifiedAt: string,
  asOf: string,
): TariffFreshness {
  const verified = Date.parse(`${verifiedAt}T00:00:00Z`);
  const now = Date.parse(`${asOf}T00:00:00Z`);
  if (!Number.isFinite(verified) || !Number.isFinite(now)) return "stale";
  const ageDays = Math.floor((now - verified) / 86_400_000);
  return ageDays >= 0 && ageDays <= TARIFF_FRESHNESS_DAYS
    ? "verified"
    : "stale";
}

/** Procent kwoty w groszach, zaokrąglenie half-up, arytmetyka BigInt. */
export function percentBpsOf(amountMinor: number, bps: number): number {
  const numerator = BigInt(amountMinor) * BigInt(bps);
  return Number((numerator + 5_000n) / 10_000n);
}

/** Stawka dzienna w ppm (części miliona): 0,12% = 1200 ppm. */
export function dailyPpmOf(
  amountMinor: number,
  ppmPerDay: number,
  days: number,
): number {
  const numerator = BigInt(amountMinor) * BigInt(ppmPerDay) * BigInt(days);
  return Number((numerator + 500_000n) / 1_000_000n);
}

function ceilDiv(a: number, b: number): number {
  return Math.floor((a + b - 1) / b);
}

/* ------------------------------ FAKTORING ------------------------------ */

export type FactoringRateKind =
  | "flat_period"
  | "per_30d_periods_minimum"
  | "daily_plus_monthly_fee"
  | "minimum_individual";

export interface FactoringCondition {
  readonly label: string;
  readonly severity: "blocker" | "warning";
  readonly met: boolean;
}

export interface FactoringTariff {
  readonly providerId: string;
  readonly providerName: string;
  readonly productName: string;
  readonly rateKind: FactoringRateKind;
  /** Stawka za okres w punktach bazowych (2% = 200). */
  readonly rateBps: number | null;
  readonly dailyCommissionPpm: number | null;
  readonly dailyInterestPpm: number | null;
  readonly monthlyLimitFeeMinor: number | null;
  readonly minTermDays: number | null;
  readonly maxTermDays: number | null;
  readonly minAmountMinor: number | null;
  readonly maxAmountMinor: number | null;
  /** Zaliczka jako % wartości faktury; null = dostawca nie publikuje. */
  readonly advanceBps: number | null;
  readonly requiresOwnAccount: boolean | null;
  readonly accountName: string | null;
  readonly recourse: "recourse" | "unknown";
  readonly assignmentNote: string | null;
  readonly declaredPayout: string;
  readonly firstInvoiceFree: boolean;
  readonly redirectUrl: string;
  readonly source: TariffSource;
  readonly notes: readonly string[];
}

const VERIFIED = "2026-12-14";

export const FACTORING_TARIFFS: readonly FactoringTariff[] = [
  {
    providerId: "mbank",
    providerName: "mBank",
    productName: "Finansowanie faktur mBank",
    rateKind: "flat_period",
    rateBps: 200,
    dailyCommissionPpm: null,
    dailyInterestPpm: null,
    monthlyLimitFeeMinor: null,
    minTermDays: 14,
    maxTermDays: 30,
    minAmountMinor: null,
    maxAmountMinor: null,
    advanceBps: null,
    requiresOwnAccount: true,
    accountName: "mBank",
    recourse: "recourse",
    assignmentNote: null,
    declaredPayout: "ok. 15 minut od akceptacji faktury (deklaracja dostawcy)",
    firstInvoiceFree: false,
    redirectUrl: "https://www.mbank.pl",
    source: {
      name: "Opublikowana taryfa mBank (2% za finansowanie faktury 14–30 dni) oraz porównania rynku faktoringu z grudnia 2026 r.",
      url: "https://www.mbank.pl",
      verifiedAt: VERIFIED,
    },
    notes: [
      "Wymaga konta firmowego w mBanku.",
      "Limit finansowania od 0 zł — bez minimalnego obrotu.",
    ],
  },
  {
    providerId: "ing",
    providerName: "ING Bank Śląski",
    productName: "Faktoring online ING",
    rateKind: "flat_period",
    rateBps: 210,
    dailyCommissionPpm: null,
    dailyInterestPpm: null,
    monthlyLimitFeeMinor: null,
    minTermDays: null,
    maxTermDays: 30,
    minAmountMinor: null,
    maxAmountMinor: 40_000_000,
    advanceBps: null,
    requiresOwnAccount: null,
    accountName: null,
    recourse: "recourse",
    assignmentNote: null,
    declaredPayout: "online, po akceptacji faktury (deklaracja dostawcy)",
    firstInvoiceFree: true,
    redirectUrl: "https://www.ing.pl",
    source: {
      name: "Opublikowana taryfa ING (2,1% za 30 dni, pierwsza faktura 0 zł, limit do 400 000 zł) oraz porównania rynku faktoringu z grudnia 2026 r.",
      url: "https://www.ing.pl",
      verifiedAt: VERIFIED,
    },
    notes: [
      "Pierwsza sfinansowana faktura bez opłaty (0 zł).",
      "Limit finansowania do 400 000 zł.",
    ],
  },
  {
    providerId: "nfg",
    providerName: "NFG",
    productName: "eFaktoring NFG",
    rateKind: "per_30d_periods_minimum",
    rateBps: 249,
    dailyCommissionPpm: null,
    dailyInterestPpm: null,
    monthlyLimitFeeMinor: null,
    minTermDays: 7,
    maxTermDays: 90,
    minAmountMinor: 20_000,
    maxAmountMinor: 12_000_000,
    advanceBps: 10_000,
    requiresOwnAccount: false,
    accountName: null,
    recourse: "recourse",
    assignmentNote: "Cesja cicha albo jawna — wybór przy wniosku.",
    declaredPayout: "nawet w ok. 5 minut (deklaracja dostawcy)",
    firstInvoiceFree: false,
    redirectUrl: "https://www.nfg.pl",
    source: {
      name: "Opublikowana taryfa NFG (od 2,49% za każde 30 dni, faktury od 200 zł netto, terminy 7–90 dni, startowy limit 5–120 tys. zł) oraz porównania rynku faktoringu z grudnia 2026 r.",
      url: "https://www.nfg.pl",
      verifiedAt: VERIFIED,
    },
    notes: [
      "Stawka „od 2,49%” — wyliczenie przy stawce minimalnej; stawka finalna zależy od oceny kontrahenta.",
      "Limit startowy 5 000–120 000 zł; wyższy limit po historii współpracy.",
      "Finansowanie do 100% wartości faktury, także częściowe.",
    ],
  },
  {
    providerId: "smeo",
    providerName: "SMEO",
    productName: "Faktoring online SMEO",
    rateKind: "daily_plus_monthly_fee",
    rateBps: null,
    dailyCommissionPpm: 1200,
    dailyInterestPpm: 370,
    monthlyLimitFeeMinor: 9_900,
    minTermDays: null,
    maxTermDays: null,
    minAmountMinor: null,
    maxAmountMinor: 500_000_000,
    advanceBps: null,
    requiresOwnAccount: false,
    accountName: null,
    recourse: "recourse",
    assignmentNote: "Cesja pojedyncza albo globalna.",
    declaredPayout: "maksymalnie w 24 godziny (deklaracja dostawcy)",
    firstInvoiceFree: false,
    redirectUrl: "https://smeo.pl",
    source: {
      name: "Opublikowana taryfa SMEO (prowizja 0,12% za dzień + odsetki 0,037% za dzień + 99 zł miesięcznie za utrzymanie limitu, plus VAT; limit do 5 000 000 zł) oraz porównania rynku faktoringu z grudnia 2026 r.",
      url: "https://smeo.pl",
      verifiedAt: VERIFIED,
    },
    notes: [
      "Opłata miesięczna za utrzymanie limitu (99 zł) jest kosztem współpracy niezależnie od liczby faktur — w wyliczeniu dla jednej faktury liczona za każdy rozpoczęty miesiąc finansowania.",
      "Koszt nie zawiera VAT od prowizji i opłat.",
    ],
  },
  {
    providerId: "pragmago",
    providerName: "PragmaGO",
    productName: "Faktoring PragmaGO",
    rateKind: "minimum_individual",
    rateBps: 95,
    dailyCommissionPpm: null,
    dailyInterestPpm: null,
    monthlyLimitFeeMinor: null,
    minTermDays: null,
    maxTermDays: 120,
    minAmountMinor: null,
    maxAmountMinor: 1_500_000_000,
    advanceBps: null,
    requiresOwnAccount: false,
    accountName: null,
    recourse: "unknown",
    assignmentNote: null,
    declaredPayout: "tego samego dnia roboczego, w stałych porach przelewów (deklaracja dostawcy)",
    firstInvoiceFree: false,
    redirectUrl: "https://pragmago.pl",
    source: {
      name: "Opublikowana taryfa PragmaGO (od 0,95% miesięcznie, opłata wstępna 0–5%, limit 100 000–15 000 000 zł, faktury do 120 dni) oraz porównania rynku faktoringu z grudnia 2026 r.",
      url: "https://pragmago.pl",
      verifiedAt: VERIFIED,
    },
    notes: [
      "Koszt finalny ustalany indywidualnie (kwota, termin, obrót, ocena kontrahentów) — wyliczenie wyłącznie przy stawce minimalnej 0,95%/mies., bez opłaty wstępnej.",
      "Współpraca od limitu 100 000 zł — pojedyncza faktura poniżej tej kwoty może wymagać większego portfela faktur.",
    ],
  },
];

export interface FactoringInput {
  readonly grossMinor: number;
  readonly termDays: number;
  readonly firstInvoice?: boolean;
  readonly asOf: string;
}

export type FactoringOfferStatus =
  | "computed"
  | "estimate_minimum"
  | "to_confirm"
  | "rejected";

export interface CostComponent {
  readonly label: string;
  readonly minor: number;
}

export interface FactoringOffer {
  readonly providerId: string;
  readonly providerName: string;
  readonly productName: string;
  readonly status: FactoringOfferStatus;
  readonly statusNote: string | null;
  readonly advanceMinor: number | null;
  readonly advanceAssumedFull: boolean;
  readonly costMinor: number | null;
  readonly costBreakdown: readonly CostComponent[];
  readonly payoutMinor: number | null;
  readonly declaredPayout: string;
  readonly conditions: readonly FactoringCondition[];
  readonly redirectUrl: string;
  readonly source: TariffSource;
}

function zl(minor: number): string {
  return `${(minor / 100).toLocaleString("pl-PL", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} zł`;
}

function factoringConditions(
  tariff: FactoringTariff,
  input: FactoringInput,
): FactoringCondition[] {
  const conditions: FactoringCondition[] = [];
  if (tariff.minAmountMinor !== null) {
    conditions.push({
      label: `Minimalna kwota faktury: ${zl(tariff.minAmountMinor)}`,
      severity: "blocker",
      met: input.grossMinor >= tariff.minAmountMinor,
    });
  }
  if (tariff.maxAmountMinor !== null) {
    conditions.push({
      label: `Maksymalny limit finansowania: ${zl(tariff.maxAmountMinor)}`,
      severity: "blocker",
      met: input.grossMinor <= tariff.maxAmountMinor,
    });
  }
  if (tariff.minTermDays !== null || tariff.maxTermDays !== null) {
    const range =
      tariff.minTermDays !== null && tariff.maxTermDays !== null
        ? `${tariff.minTermDays}–${tariff.maxTermDays} dni`
        : tariff.maxTermDays !== null
          ? `do ${tariff.maxTermDays} dni`
          : `od ${tariff.minTermDays} dni`;
    conditions.push({
      label: `Termin płatności faktury w zakresie taryfy: ${range}`,
      severity: "blocker",
      met:
        (tariff.minTermDays === null || input.termDays >= tariff.minTermDays) &&
        (tariff.maxTermDays === null || input.termDays <= tariff.maxTermDays),
    });
  }
  if (tariff.requiresOwnAccount === true) {
    conditions.push({
      label: `Wymaga konta firmowego: ${tariff.accountName ?? tariff.providerName} — SALDO nie weryfikuje posiadania konta`,
      severity: "warning",
      met: false,
    });
  }
  if (tariff.providerId === "pragmago") {
    conditions.push({
      label: "Współpraca od limitu 100 000 zł (limit łączny, nie pojedyncza faktura)",
      severity: "warning",
      met: input.grossMinor >= 10_000_000,
    });
  }
  return conditions;
}

export function calculateFactoringOffer(
  tariff: FactoringTariff,
  input: FactoringInput,
): FactoringOffer {
  const base: Omit<FactoringOffer, "status" | "statusNote" | "costMinor" | "costBreakdown" | "advanceMinor" | "payoutMinor" | "conditions"> = {
    providerId: tariff.providerId,
    providerName: tariff.providerName,
    productName: tariff.productName,
    advanceAssumedFull: tariff.advanceBps === null,
    declaredPayout: tariff.declaredPayout,
    redirectUrl: tariff.redirectUrl,
    source: tariff.source,
  };
  const conditions = factoringConditions(tariff, input);
  const blocked = conditions.some((c) => c.severity === "blocker" && !c.met);
  if (blocked) {
    return {
      ...base,
      status: "rejected",
      statusNote: "Warunki brzegowe taryfy niespełnione — oferta niedostępna dla tej faktury.",
      advanceMinor: null,
      costMinor: null,
      costBreakdown: [],
      payoutMinor: null,
      conditions,
    };
  }
  if (tariffFreshness(tariff.source.verifiedAt, input.asOf) === "stale") {
    return {
      ...base,
      status: "to_confirm",
      statusNote: "Taryfa niezweryfikowana w bieżącym okresie — koszt do potwierdzenia u dostawcy, SALDO nie liczy na nieaktualnych stawkach.",
      advanceMinor: null,
      costMinor: null,
      costBreakdown: [],
      payoutMinor: null,
      conditions,
    };
  }
  const gross = input.grossMinor;
  const advanceMinor =
    tariff.advanceBps !== null ? percentBpsOf(gross, tariff.advanceBps) : gross;
  let costMinor = 0;
  let breakdown: CostComponent[] = [];
  let status: FactoringOfferStatus = "computed";
  let statusNote: string | null = null;
  switch (tariff.rateKind) {
    case "flat_period": {
      if (tariff.firstInvoiceFree && input.firstInvoice) {
        costMinor = 0;
        breakdown = [{ label: "Prowizja (pierwsza faktura 0 zł)", minor: 0 }];
      } else {
        costMinor = percentBpsOf(gross, tariff.rateBps ?? 0);
        breakdown = [
          { label: `Prowizja ${((tariff.rateBps ?? 0) / 100).toFixed(2).replace(".", ",")}% wartości faktury`, minor: costMinor },
        ];
      }
      break;
    }
    case "per_30d_periods_minimum": {
      const periods = Math.max(1, ceilDiv(input.termDays, 30));
      costMinor = percentBpsOf(gross, (tariff.rateBps ?? 0) * periods);
      breakdown = [
        {
          label: `Prowizja od ${((tariff.rateBps ?? 0) / 100).toFixed(2).replace(".", ",")}% × ${periods} okres(y) 30-dniowe — stawka minimalna`,
          minor: costMinor,
        },
      ];
      status = "estimate_minimum";
      statusNote = "Stawka minimalna („od”) — koszt finalny może być wyższy po ocenie kontrahenta przez dostawcę.";
      break;
    }
    case "daily_plus_monthly_fee": {
      const commission = dailyPpmOf(gross, tariff.dailyCommissionPpm ?? 0, input.termDays);
      const interest = dailyPpmOf(gross, tariff.dailyInterestPpm ?? 0, input.termDays);
      const months = Math.max(1, ceilDiv(input.termDays, 30));
      const limitFee = (tariff.monthlyLimitFeeMinor ?? 0) * months;
      breakdown = [
        { label: `Prowizja 0,12% dziennie × ${input.termDays} dni`, minor: commission },
        { label: `Odsetki 0,037% dziennie × ${input.termDays} dni`, minor: interest },
        { label: `Opłata za utrzymanie limitu 99 zł × ${months} mies.`, minor: limitFee },
      ];
      costMinor = commission + interest + limitFee;
      break;
    }
    case "minimum_individual": {
      const months = Math.max(1, ceilDiv(input.termDays, 30));
      costMinor = percentBpsOf(gross, (tariff.rateBps ?? 0) * months);
      breakdown = [
        {
          label: `Szacunek przy stawce minimalnej 0,95%/mies. × ${months} mies. (bez opłaty wstępnej 0–5%)`,
          minor: costMinor,
        },
      ];
      status = "estimate_minimum";
      statusNote = "Koszt finalny ustalany indywidualnie przez dostawcę — pokazano rząd wielkości przy stawce minimalnej.";
      break;
    }
  }
  return {
    ...base,
    status,
    statusNote,
    advanceMinor,
    costMinor,
    costBreakdown: breakdown,
    payoutMinor: advanceMinor - costMinor,
    conditions,
  };
}

/** Ranking: policzone i szacunki po koszcie rosnącym, odrzucone na końcu. */
export function calculateFactoring(
  input: FactoringInput,
  tariffs: readonly FactoringTariff[] = FACTORING_TARIFFS,
): FactoringOffer[] {
  const offers = tariffs.map((tariff) => calculateFactoringOffer(tariff, input));
  const rank = (offer: FactoringOffer): number =>
    offer.status === "computed"
      ? 0
      : offer.status === "estimate_minimum"
        ? 1
        : offer.status === "to_confirm"
          ? 2
          : 3;
  return offers.sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank !== 0) return byRank;
    return (a.costMinor ?? Number.MAX_SAFE_INTEGER) - (b.costMinor ?? Number.MAX_SAFE_INTEGER);
  });
}

/* ------------------------------ POŻYCZKA ------------------------------ */

export interface LoanTariff {
  readonly providerId: string;
  readonly providerName: string;
  readonly productName: string;
  readonly rateKind: "monthly_flat_minimum" | "individual";
  readonly monthlyRateBps: number | null;
  readonly minAmountMinor: number | null;
  readonly maxAmountMinor: number | null;
  readonly maxMonths: number | null;
  readonly redirectUrl: string;
  readonly source: TariffSource;
  readonly notes: readonly string[];
}

export const LOAN_TARIFFS: readonly LoanTariff[] = [
  {
    providerId: "pragmacash",
    providerName: "PragmaGO / Brutto.pl",
    productName: "PragmaCash (pożyczka firmowa)",
    rateKind: "monthly_flat_minimum",
    monthlyRateBps: 330,
    minAmountMinor: 300_000,
    maxAmountMinor: 25_000_000,
    maxMonths: 12,
    redirectUrl: "https://pragmago.pl",
    source: {
      name: "Opublikowana taryfa Brutto.pl / PragmaCash (od 3,3% miesięcznie, limit do 250 000 zł) — materiały produktowe dostawcy i profile spółki, weryfikacja 2026-12-14",
      url: "https://pragmago.pl",
      verifiedAt: VERIFIED,
    },
    notes: [
      "Stawka „od 3,3% miesięcznie” — harmonogram przy stawce minimalnej, koszt finalny po ocenie zdolności.",
      "Decyzja online; umowa podpisywana elektronicznie u dostawcy.",
    ],
  },
  {
    providerId: "smeo-loan",
    providerName: "SMEO",
    productName: "Pożyczka ratalna SMEO",
    rateKind: "individual",
    monthlyRateBps: null,
    minAmountMinor: null,
    maxAmountMinor: 20_000_000,
    maxMonths: null,
    redirectUrl: "https://smeo.pl",
    source: {
      name: "Strona produktowa SMEO (pożyczka ratalna do 200 000 zł; taryfa kosztu nie jest publikowana w postaci policzalnej), weryfikacja 2026-12-14",
      url: "https://smeo.pl",
      verifiedAt: VERIFIED,
    },
    notes: [
      "Dostawca nie publikuje policzalnej taryfy kosztu — SALDO nie zgaduje raty; wycena wyłącznie u dostawcy.",
    ],
  },
];

export interface LoanInstallment {
  readonly month: number;
  readonly principalMinor: number;
  readonly feeMinor: number;
  readonly paymentMinor: number;
  readonly balanceAfterMinor: number;
}

export type LoanOfferStatus =
  | "estimate_minimum"
  | "individual"
  | "to_confirm"
  | "rejected";

export interface LoanOffer {
  readonly providerId: string;
  readonly providerName: string;
  readonly productName: string;
  readonly status: LoanOfferStatus;
  readonly statusNote: string | null;
  readonly totalCostMinor: number | null;
  readonly totalRepaymentMinor: number | null;
  readonly schedule: readonly LoanInstallment[];
  readonly redirectUrl: string;
  readonly source: TariffSource;
}

export function calculateLoanOffer(
  tariff: LoanTariff,
  input: { amountMinor: number; months: number; asOf: string },
): LoanOffer {
  const base: Omit<LoanOffer, "status" | "statusNote" | "totalCostMinor" | "totalRepaymentMinor" | "schedule"> = {
    providerId: tariff.providerId,
    providerName: tariff.providerName,
    productName: tariff.productName,
    redirectUrl: tariff.redirectUrl,
    source: tariff.source,
  };
  if (
    (tariff.minAmountMinor !== null && input.amountMinor < tariff.minAmountMinor) ||
    (tariff.maxAmountMinor !== null && input.amountMinor > tariff.maxAmountMinor) ||
    (tariff.maxMonths !== null && input.months > tariff.maxMonths)
  ) {
    return {
      ...base,
      status: "rejected",
      statusNote: "Kwota lub okres poza zakresem opublikowanej taryfy dostawcy.",
      totalCostMinor: null,
      totalRepaymentMinor: null,
      schedule: [],
    };
  }
  if (tariffFreshness(tariff.source.verifiedAt, input.asOf) === "stale") {
    return {
      ...base,
      status: "to_confirm",
      statusNote: "Taryfa niezweryfikowana w bieżącym okresie — koszt do potwierdzenia u dostawcy.",
      totalCostMinor: null,
      totalRepaymentMinor: null,
      schedule: [],
    };
  }
  if (tariff.rateKind === "individual" || tariff.monthlyRateBps === null) {
    return {
      ...base,
      status: "individual",
      statusNote: "Dostawca nie publikuje policzalnej taryfy — koszt ustalany indywidualnie, wycena u dostawcy.",
      totalCostMinor: null,
      totalRepaymentMinor: null,
      schedule: [],
    };
  }
  const totalFee = percentBpsOf(input.amountMinor, tariff.monthlyRateBps) * input.months;
  const principalBase = Math.floor(input.amountMinor / input.months);
  const feeBase = Math.floor(totalFee / input.months);
  const schedule: LoanInstallment[] = [];
  let balance = input.amountMinor;
  for (let month = 1; month <= input.months; month += 1) {
    const last = month === input.months;
    const principal = last ? balance : principalBase;
    const fee = last
      ? totalFee - feeBase * (input.months - 1)
      : feeBase;
    balance -= principal;
    schedule.push({
      month,
      principalMinor: principal,
      feeMinor: fee,
      paymentMinor: principal + fee,
      balanceAfterMinor: balance,
    });
  }
  return {
    ...base,
    status: "estimate_minimum",
    statusNote: "Harmonogram przy minimalnej stawce opublikowanej (3,3%/mies. od kwoty początkowej) — koszt finalny po ocenie dostawcy.",
    totalCostMinor: totalFee,
    totalRepaymentMinor: input.amountMinor + totalFee,
    schedule,
  };
}

export function calculateLoan(
  input: { amountMinor: number; months: number; asOf: string },
  tariffs: readonly LoanTariff[] = LOAN_TARIFFS,
): LoanOffer[] {
  return tariffs.map((tariff) => calculateLoanOffer(tariff, input));
}

/* ---------------------------- UBEZPIECZENIA ---------------------------- */

export interface InsuranceProviderLink {
  readonly name: string;
  readonly url: string;
}

export interface InsuranceProduct {
  readonly id: string;
  readonly name: string;
  readonly scope: string;
  readonly relevantProfiles: readonly string[];
  readonly providers: readonly InsuranceProviderLink[];
}

const INSURERS: readonly InsuranceProviderLink[] = [
  { name: "PZU", url: "https://www.pzu.pl" },
  { name: "Warta", url: "https://www.warta.pl" },
  { name: "UNIQA", url: "https://www.uniqa.pl" },
  { name: "AXA", url: "https://www.axa.pl" },
];

export const INSURANCE_COMPARISON_PORTAL: InsuranceProviderLink = {
  name: "Rankomat (porównywarka)",
  url: "https://www.rankomat.pl",
};

export const INSURANCE_PRODUCTS: readonly InsuranceProduct[] = [
  {
    id: "oc-dzialalnosci",
    name: "OC działalności gospodarczej",
    scope:
      "Szkody osobowe i rzeczowe wyrządzone osobom trzecim w związku z prowadzoną działalnością i posiadanym mieniem; zakres i wyłączenia określa OWU wybranego ubezpieczyciela.",
    relevantProfiles: ["jdg", "company", "ngo"],
    providers: INSURERS,
  },
  {
    id: "majatkowe",
    name: "Ubezpieczenie majątkowe (mienie firmy)",
    scope:
      "Mienie firmy (lokal, wyposażenie, towar, maszyny) od ognia i innych zdarzeń losowych, często z opcją kradzieży z włamaniem i dewastacji; sumy ubezpieczenia ustala klient według wartości mienia.",
    relevantProfiles: ["jdg", "company", "ngo"],
    providers: INSURERS,
  },
  {
    id: "cyber",
    name: "Ubezpieczenie cyber",
    scope:
      "Skutki incydentów IT: koszty reakcji na wyciek danych, przestoje po ataku, odpowiedzialność za naruszenie danych osobowych; zakres silnie zależy od audytu bezpieczeństwa u ubezpieczyciela.",
    relevantProfiles: ["jdg", "company", "ngo"],
    providers: INSURERS,
  },
  {
    id: "do",
    name: "D&O — OC członków zarządu",
    scope:
      "Odpowiedzialność majątkowa członków zarządu i organów spółki za szkody wyrządzone spółce lub osobom trzecim przy wykonywaniu funkcji; istotne przy odpowiedzialności z KSH i przepisów podatkowych.",
    relevantProfiles: ["company", "ngo"],
    providers: INSURERS,
  },
  {
    id: "nnw-grupowe",
    name: "NNW grupowe pracowników",
    scope:
      "Następstwa nieszczęśliwych wypadków pracowników objętych polisą grupową; świadczenie zależy od sumy ubezpieczenia i tabeli uszczerbków w OWU.",
    relevantProfiles: ["jdg", "company", "ngo"],
    providers: INSURERS,
  },
  {
    id: "oc-zawodowe",
    name: "OC zawodowe (m.in. księgowi, doradcy)",
    scope:
      "Szkody z błędów w wykonywaniu czynności zawodowych; dla niektórych zawodów obowiązkowe z mocy ustawy (np. usługi księgowe — obowiązkowe OC podmiotu prowadzącego księgi).",
    relevantProfiles: ["jdg", "company"],
    providers: INSURERS,
  },
];

/* ------------------------- SUGESTIA I NOTY PRAWNE ------------------------- */

export interface OverdueReceivableSummary {
  readonly overdueCount: number;
  readonly overdueOpenMinor: number;
  readonly maxOverdueDays: number;
}

/**
 * Deterministyczna sugestia faktoringu: co najmniej jedna należność
 * przeterminowana o 14+ dni z saldem otwartym. Sugestia, nie decyzja —
 * SALDO nie zawiera umów finansowania.
 */
export function factoringSuggestion(summary: OverdueReceivableSummary): {
  suggested: boolean;
  reason: string | null;
} {
  if (summary.overdueCount > 0 && summary.maxOverdueDays >= 14 && summary.overdueOpenMinor > 0) {
    return {
      suggested: true,
      reason: `Masz ${summary.overdueCount} przeterminowanych należności na ${zl(summary.overdueOpenMinor)} (najstarsza ${summary.maxOverdueDays} dni po terminie). Faktoring zamienia fakturę w środki przed płatnością kontrahenta — policz koszt poniżej i porównaj z kosztem oczekiwania.`,
    };
  }
  return { suggested: false, reason: null };
}

export const FINANCING_LEGAL_NOTE =
  "SALDO nie jest pośrednikiem kredytowym, firmą faktoringową ani agentem ubezpieczeniowym. Kalkulator ma charakter informacyjny i nie stanowi oferty w rozumieniu Kodeksu cywilnego ani rekomendacji; warunki finalne ustala dostawca po własnej ocenie. Przekierowanie prowadzi na stronę dostawcy — SALDO nie przekazuje mu Twoich danych.";

export const INSURANCE_LEGAL_NOTE =
  "SALDO nie sprzedaje polis i nie pośredniczy w ich zawarciu (brak statusu agenta ubezpieczeniowego w rejestrze KNF). Zestawienie ma charakter informacyjny; zakres ochrony określa wyłącznie OWU ubezpieczyciela, a składkę wylicza ubezpieczyciel lub porównywarka po zebraniu danych.";

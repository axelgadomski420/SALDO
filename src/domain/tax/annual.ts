import { taxYearRules } from "./rules.ts";

/**
 * SALDO annual tax returns: CIT-8, PIT-36, PIT-36L, PIT-28.
 * Deterministic arithmetic in integer grosze; rates in basis points.
 * Only form positions verified against MF sources (see
 * docs/ANNUAL_TAX_RETURNS.md) are emitted to XML. Filing/signature in
 * e-Deklaracje / e-Urząd Skarbowy stays outside SALDO.
 */

export type AnnualForm = "cit-8" | "pit-36" | "pit-36l" | "pit-28";
export const ANNUAL_FORMS: readonly AnnualForm[] = [
  "cit-8",
  "pit-36",
  "pit-36l",
  "pit-28",
];

/** Form template versions verified 2026-12-13 (MF podatki.gov.pl). */
export function formVersion(form: AnnualForm, year: number): string {
  switch (form) {
    case "cit-8":
      return year >= 2026 ? "CIT-8 (35)" : "CIT-8 (34)";
    case "pit-36":
      return "PIT-36 (32)";
    case "pit-36l":
      return "PIT-36L (21)";
    case "pit-28":
      return year >= 2026 ? "PIT-28 (28)" : "PIT-28 (27)";
  }
}

export function annualDeadline(form: AnnualForm, year: number): string {
  // CIT-8: end of 3rd month of next year (art. 27 ust. 1 CIT);
  // PIT: 30 April (art. 45 PIT). Weekend shifting is applied by the
  // tax calendar; this is the statutory date.
  return form === "cit-8" ? `${year + 1}-03-31` : `${year + 1}-04-30`;
}

/** Adjustment kinds stored per organization/form/year. */
export type AdjustmentKind =
  | "nkup" // koszt niestanowiący kosztów uzyskania przychodów (CIT)
  | "exempt-income" // dochód wolny/zwolniony (CIT-8/O)
  | "other-deduction" // inne odliczenie od dochodu (CIT-8/O)
  | "capital-revenue" // przychód z zysków kapitałowych (CIT)
  | "capital-cost" // koszt zysków kapitałowych (CIT)
  | "zus-social" // składki społeczne zapłacone (PIT)
  | "zus-health" // składka zdrowotna zapłacona (PIT)
  | "relief" // ulga/odliczenie PIT/O
  | "advance-paid" // zaliczka wpłacona ręcznie potwierdzona
  | "revenue-rate"; // przychód ryczałtowy wg stawki (category = bps)

export const NKUP_CATEGORIES: readonly { id: string; label: string; basis: string }[] = [
  { id: "representation", label: "Koszty reprezentacji", basis: "art. 16 ust. 1 pkt 28 ustawy o CIT" },
  { id: "penalties", label: "Kary, grzywny i opłaty sankcyjne", basis: "art. 16 ust. 1 pkt 19 ustawy o CIT" },
  { id: "budget-interest", label: "Odsetki od zaległości podatkowych i składkowych", basis: "art. 16 ust. 1 pkt 21 ustawy o CIT" },
  { id: "donations", label: "Darowizny (odliczenie osobno w CIT-8/O)", basis: "art. 16 ust. 1 pkt 14 ustawy o CIT" },
  { id: "car-limit", label: "Amortyzacja i koszty samochodu powyżej limitu", basis: "art. 16 ust. 1 pkt 4 i 49 ustawy o CIT" },
  { id: "unpaid-remuneration", label: "Wynagrodzenia i składki nieopłacone w terminie", basis: "art. 16 ust. 1 pkt 57 ustawy o CIT" },
  { id: "other", label: "Inne koszty niestanowiące KUP", basis: "art. 16 ust. 1 ustawy o CIT" },
];

export const EXEMPT_CATEGORIES: readonly { id: string; label: string; basis: string }[] = [
  { id: "ngo-statutory", label: "Dochód przeznaczony na cele statutowe NGO", basis: "art. 17 ust. 1 pkt 4 ustawy o CIT" },
  { id: "grants", label: "Dotacje i subwencje zwolnione", basis: "art. 17 ust. 1 ustawy o CIT" },
  { id: "other", label: "Inne dochody wolne lub zwolnione", basis: "art. 17 ustawy o CIT" },
];

export const PIT_RELIEF_CATEGORIES: readonly { id: string; label: string; basis: string }[] = [
  { id: "donations", label: "Darowizny (PIT/O)", basis: "art. 26 ust. 1 pkt 9 ustawy o PIT" },
  { id: "ikze", label: "Wpłaty na IKZE", basis: "art. 26 ust. 1 pkt 2b ustawy o PIT" },
  { id: "thermomodernization", label: "Ulga termomodernizacyjna", basis: "art. 26h ustawy o PIT" },
  { id: "rehabilitation", label: "Ulga rehabilitacyjna", basis: "art. 26 ust. 1 pkt 6 ustawy o PIT" },
  { id: "internet", label: "Ulga na internet", basis: "art. 26 ust. 1 pkt 6a ustawy o PIT" },
  { id: "children-tax", label: "Ulga prorodzinna (od podatku)", basis: "art. 27f ustawy o PIT" },
  { id: "other", label: "Inne odliczenia PIT/O", basis: "załącznik PIT/O" },
];

export interface AnnualAdjustment {
  readonly id?: string;
  readonly kind: AdjustmentKind;
  readonly category: string;
  readonly amountMinor: number;
  readonly justification: string;
  readonly evidenceId: string | null;
}

export interface TaxLoss {
  readonly id?: string;
  readonly lossYear: number;
  readonly source: "other" | "capital" | "business";
  readonly amountMinor: number;
  readonly deductedMinor: number;
  readonly oneOffUsed: boolean;
}

export interface LossAllocation {
  readonly lossYear: number;
  readonly source: TaxLoss["source"];
  readonly deductedMinor: number;
  readonly remainingMinor: number;
  readonly expiresAfterYear: number;
  readonly capMinor: number;
}

/**
 * Loss settlement: 5 consecutive years, at most 50% of the loss per
 * year; alternatively one-off up to 5,000,000 zł in one of the five
 * years for losses from tax years beginning after 31.12.2018
 * (art. 7 ust. 5 CIT / art. 9 ust. 3 PIT). Same source only.
 */
export function allocateLosses(
  losses: readonly TaxLoss[],
  input: {
    year: number;
    source: TaxLoss["source"];
    incomeMinor: number;
    oneOff?: boolean;
  },
): { allocations: LossAllocation[]; totalMinor: number; expiring: TaxLoss[] } {
  let incomeLeft = Math.max(0, input.incomeMinor);
  const allocations: LossAllocation[] = [];
  const expiring: TaxLoss[] = [];
  const sorted = [...losses]
    .filter((l) => l.source === input.source)
    .sort((a, b) => a.lossYear - b.lossYear);
  for (const loss of sorted) {
    const remaining = Math.max(0, loss.amountMinor - loss.deductedMinor);
    if (remaining === 0) continue;
    const lastYear = loss.lossYear + 5;
    if (input.year > lastYear || input.year <= loss.lossYear) continue;
    if (lastYear === input.year) expiring.push(loss);
    const oneOffCap =
      input.oneOff && !loss.oneOffUsed && loss.lossYear >= 2019
        ? Math.min(remaining, 5_000_000_00)
        : null;
    const cap = oneOffCap ?? Math.min(remaining, Math.floor(loss.amountMinor / 2));
    const deducted = Math.min(cap, incomeLeft);
    incomeLeft -= deducted;
    allocations.push({
      lossYear: loss.lossYear,
      source: loss.source,
      deductedMinor: deducted,
      remainingMinor: remaining - deducted,
      expiresAfterYear: lastYear,
      capMinor: cap,
    });
  }
  return {
    allocations,
    totalMinor: allocations.reduce((s, a) => s + a.deductedMinor, 0),
    expiring,
  };
}

/** art. 63 § 1 Ordynacja: round to full złoty, 50 gr up. */
export function roundToZloty(minor: number): number {
  const sign = minor < 0 ? -1 : 1;
  const abs = Math.abs(minor);
  return sign * Math.floor((abs + 50) / 100) * 100;
}

function pct(amountMinor: number, bps: number): number {
  return Number((BigInt(amountMinor) * BigInt(bps) + 5000n) / 10000n);
}

export interface AnnualControl {
  readonly id: string;
  readonly label: string;
  readonly ok: boolean;
  readonly severity: "blocker" | "warning";
  readonly detail: string;
}

export interface AnnualPosition {
  readonly code: string; // e.g. P_53
  readonly label: string;
  readonly amountMinor: number;
  readonly wholeZloty: boolean;
}

export interface AnnualSummary {
  readonly revenueMinor: number;
  readonly costsMinor: number;
  readonly incomeMinor: number;
  readonly lossMinor: number;
  readonly deductionsMinor: number;
  readonly baseMinor: number;
  readonly baseRoundedMinor: number;
  readonly rateBps: number | null;
  readonly taxMinor: number;
  readonly advancesPaidMinor: number;
  readonly payableMinor: number;
  readonly overpaymentMinor: number;
}

export interface AnnualComputation {
  readonly form: AnnualForm;
  readonly year: number;
  readonly formVersion: string;
  readonly deadline: string;
  readonly summary: AnnualSummary;
  readonly positions: AnnualPosition[];
  readonly controls: AnnualControl[];
  readonly lossAllocations: LossAllocation[];
  readonly attachment: {
    readonly kind: "CIT-8/O" | "PIT/B" | "PIT/O" | null;
    readonly positions: AnnualPosition[];
    readonly note: string;
  };
  readonly notes: string[];
}

const sum = (items: readonly AnnualAdjustment[], kind: AdjustmentKind) =>
  items.filter((a) => a.kind === kind).reduce((s, a) => s + a.amountMinor, 0);

export interface CitInput {
  readonly year: number;
  readonly bookRevenueMinor: number;
  readonly bookCostsMinor: number;
  readonly adjustments: readonly AnnualAdjustment[];
  readonly losses: readonly TaxLoss[];
  readonly advancesPaidMinor: number;
  readonly smallTaxpayerDeclared: boolean;
  readonly startingActivity: boolean;
  readonly previousYearRevenueInclVatMinor: number | null;
  readonly oneOffLoss?: boolean;
}

export function computeCit8(input: CitInput): AnnualComputation {
  const rules = taxYearRules(input.year);
  const controls: AnnualControl[] = [];
  const notes: string[] = [];
  if (!rules) {
    controls.push({
      id: "rules",
      label: "Parametry podatkowe roku",
      ok: false,
      severity: "blocker",
      detail: `Brak zweryfikowanych parametrów CIT dla roku ${input.year}; SALDO nie ekstrapoluje stawek.`,
    });
  }
  const nkup = sum(input.adjustments, "nkup");
  const exempt = sum(input.adjustments, "exempt-income");
  const otherDeductions = sum(input.adjustments, "other-deduction");
  const capitalRevenue = sum(input.adjustments, "capital-revenue");
  const capitalCosts = sum(input.adjustments, "capital-cost");
  // NKUP: book costs that are not tax-deductible leave tax costs.
  const taxCostsOther = Math.max(0, input.bookCostsMinor - nkup);
  const revenueOther = input.bookRevenueMinor;
  const incomeOtherRaw = revenueOther - taxCostsOther;
  const incomeCapitalRaw = capitalRevenue - capitalCosts;
  const incomeOther = Math.max(0, incomeOtherRaw);
  const lossOther = Math.max(0, -incomeOtherRaw);
  const incomeCapital = Math.max(0, incomeCapitalRaw);
  const lossCapital = Math.max(0, -incomeCapitalRaw);

  const afterExemptOther = Math.max(0, incomeOther - exempt);
  const lossAllocOther = allocateLosses(input.losses, {
    year: input.year,
    source: "other",
    incomeMinor: afterExemptOther,
    oneOff: input.oneOffLoss,
  });
  const lossAllocCapital = allocateLosses(input.losses, {
    year: input.year,
    source: "capital",
    incomeMinor: incomeCapital,
    oneOff: input.oneOffLoss,
  });
  for (const loss of [...lossAllocOther.expiring, ...lossAllocCapital.expiring]) {
    controls.push({
      id: `loss-expiring-${loss.lossYear}-${loss.source}`,
      label: "Strata wygasa po tym roku",
      ok: false,
      severity: "warning",
      detail: `Strata z ${loss.lossYear} r. może być odliczona najpóźniej w ${input.year} r. (5 lat).`,
    });
  }
  const deductionsOther = Math.min(
    afterExemptOther,
    lossAllocOther.totalMinor + otherDeductions,
  );
  const baseOther = afterExemptOther - deductionsOther;
  const baseCapital = incomeCapital - lossAllocCapital.totalMinor;
  const base = baseOther + baseCapital;
  const baseRounded = roundToZloty(base);

  // 9% only for small taxpayers / starting activity, non-capital
  // income, within the 2 mln EUR revenue limit (art. 19 ust. 1 pkt 2).
  let reducedEligible = false;
  const eligibility: string[] = [];
  if (rules) {
    const statusOk = input.smallTaxpayerDeclared || input.startingActivity;
    eligibility.push(
      statusOk
        ? "status małego podatnika / rozpoczynania działalności potwierdzony"
        : "brak potwierdzenia statusu małego podatnika",
    );
    if (
      input.previousYearRevenueInclVatMinor !== null &&
      input.previousYearRevenueInclVatMinor >
        rules.cit.smallTaxpayerPreviousYearLimitMinor &&
      !input.startingActivity
    ) {
      eligibility.push("przychód roku poprzedniego z VAT przekracza limit małego podatnika");
    } else if (input.previousYearRevenueInclVatMinor === null && !input.startingActivity) {
      eligibility.push("brak danych o przychodzie roku poprzedniego z VAT");
    }
    const revenueLimit = rules.cit.reducedRateRevenueLimitMinor;
    if (revenueLimit === null) {
      eligibility.push(
        "limit przychodów bieżącego roku dla stawki 9% nie został jeszcze ogłoszony (kurs NBP z pierwszego dnia roboczego roku podatkowego) — SALDO nie potwierdza uprawnienia do stawki 9% bez ogłoszonego limitu",
      );
    } else if (revenueOther + capitalRevenue > revenueLimit) {
      eligibility.push("przychód bieżącego roku przekracza limit stawki 9%");
    }
    reducedEligible =
      statusOk &&
      revenueLimit !== null &&
      revenueOther + capitalRevenue <= revenueLimit &&
      (input.startingActivity ||
        (input.previousYearRevenueInclVatMinor !== null &&
          input.previousYearRevenueInclVatMinor <=
            rules.cit.smallTaxpayerPreviousYearLimitMinor));
  }
  const rateBps = reducedEligible ? 900 : 1900;
  if (!reducedEligible && baseOther > 0) {
    notes.push(`Stawka 19%: ${eligibility.join("; ")}.`);
  }
  // Capital gains always 19%; other-source base rounded separately is
  // approximated by rounding the total and splitting proportionally
  // only when both sources exist (form rounds poz. 138 once).
  const baseOtherRounded =
    baseCapital === 0 ? baseRounded : roundToZloty(baseOther);
  const baseCapitalRounded = baseRounded - baseOtherRounded;
  const taxOther = pct(baseOtherRounded, rateBps);
  const taxCapital = pct(Math.max(0, baseCapitalRounded), 1900);
  const tax = roundToZloty(taxOther + taxCapital);
  const advances = input.advancesPaidMinor + sum(input.adjustments, "advance-paid");
  const payable = Math.max(0, tax - advances);
  const overpayment = Math.max(0, advances - tax);

  const pos = (
    code: string,
    label: string,
    amountMinor: number,
    wholeZloty = false,
  ): AnnualPosition => ({ code, label, amountMinor, wholeZloty });
  const positions: AnnualPosition[] = [
    pos("P_40", "Liczba załączników CIT-8/O", exempt + deductionsOther > 0 ? 100 : 0, true),
    pos("P_52", "Przychody z zysków kapitałowych (PL)", capitalRevenue),
    pos("P_53", "Przychody z innych źródeł (PL)", revenueOther),
    pos("P_60", "Razem przychody z zysków kapitałowych", capitalRevenue),
    pos("P_61", "Razem przychody z innych źródeł", revenueOther),
    pos("P_62", "Koszty zysków kapitałowych", capitalCosts),
    pos("P_63", "Koszty innych źródeł", taxCostsOther),
    pos("P_76", "Razem koszty zysków kapitałowych", capitalCosts),
    pos("P_77", "Razem koszty innych źródeł", taxCostsOther),
    pos("P_78", "Dochód z zysków kapitałowych", incomeCapital),
    pos("P_79", "Dochód z innych źródeł", incomeOther),
    pos("P_80", "Strata z zysków kapitałowych", lossCapital),
    pos("P_81", "Strata z innych źródeł", lossOther),
    pos("P_94", "Dochód kapitałowy po doliczeniu", incomeCapital),
    pos("P_95", "Dochód z innych źródeł po doliczeniu", incomeOther),
    pos("P_96", "Dochody wolne — zyski kapitałowe (CIT-8/O poz. 76)", 0),
    pos("P_97", "Dochody wolne — inne źródła (CIT-8/O poz. 77)", Math.min(exempt, incomeOther)),
    pos("P_98", "Dochód kapitałowy po dochodach wolnych", incomeCapital),
    pos("P_99", "Dochód z innych źródeł po dochodach wolnych", afterExemptOther),
    pos("P_106", "Inne odliczenia — kapitałowe (CIT-8/O poz. 156)", lossAllocCapital.totalMinor),
    pos("P_107", "Inne odliczenia — inne źródła (CIT-8/O poz. 157)", deductionsOther),
    pos("P_108", "Razem odliczenia — kapitałowe (CIT-8/O poz. 158)", lossAllocCapital.totalMinor),
    pos("P_109", "Razem odliczenia — inne źródła (CIT-8/O poz. 159)", deductionsOther),
    pos("P_114", "Podstawa opodatkowania", base),
    pos("P_115", "Strata", lossOther + lossCapital),
    pos("P_120", "Podstawa po odliczeniach", base),
    pos("P_131", "Podstawa po art. 18f", base),
    pos("P_138", "Podstawa zaokrąglona do pełnych złotych", baseRounded, true),
    pos("P_139", "Podstawa opodatkowana 19%", baseCapitalRounded + (reducedEligible ? 0 : baseOtherRounded), true),
    pos("P_140", "Podstawa opodatkowana 9%", reducedEligible ? baseOtherRounded : 0, true),
    pos("P_141", "Strata", lossOther + lossCapital),
    pos("P_143", "Podatek 19%", taxCapital + (reducedEligible ? 0 : taxOther)),
    pos("P_144", "Podatek 9%", reducedEligible ? taxOther : 0),
    pos("P_146", "Podatek razem", taxOther + taxCapital),
    pos("P_148", "Podatek należny po odliczeniach", tax, true),
    pos("P_246", "Suma wpłaconych zaliczek", advances),
    pos("P_250", "Suma wpłat podatnika", advances),
    pos("P_259", "Podatek do zapłaty", payable, true),
    pos("P_260", "Nadpłata", overpayment, true),
  ];
  return {
    form: "cit-8",
    year: input.year,
    formVersion: formVersion("cit-8", input.year),
    deadline: annualDeadline("cit-8", input.year),
    summary: {
      revenueMinor: revenueOther + capitalRevenue,
      costsMinor: taxCostsOther + capitalCosts,
      incomeMinor: incomeOther + incomeCapital,
      lossMinor: lossOther + lossCapital,
      deductionsMinor: Math.min(exempt, incomeOther) + deductionsOther + lossAllocCapital.totalMinor,
      baseMinor: base,
      baseRoundedMinor: baseRounded,
      rateBps,
      taxMinor: tax,
      advancesPaidMinor: advances,
      payableMinor: payable,
      overpaymentMinor: overpayment,
    },
    positions,
    controls,
    lossAllocations: [...lossAllocOther.allocations, ...lossAllocCapital.allocations],
    attachment: {
      kind: exempt + deductionsOther + lossAllocCapital.totalMinor > 0 ? "CIT-8/O" : null,
      positions: [
        pos("P_76", "CIT-8/O: dochody wolne kapitałowe razem", 0),
        pos("P_77", "CIT-8/O: dochody wolne inne źródła razem", Math.min(exempt, incomeOther)),
        pos("P_156", "CIT-8/O: inne odliczenia kapitałowe", lossAllocCapital.totalMinor),
        pos("P_157", "CIT-8/O: inne odliczenia inne źródła (w tym straty)", deductionsOther),
        pos("P_158", "CIT-8/O: razem odliczenia kapitałowe", lossAllocCapital.totalMinor),
        pos("P_159", "CIT-8/O: razem odliczenia inne źródła", deductionsOther),
      ],
      note: "Dane CIT-8/O: dochody wolne i odliczenia (w tym straty z lat ubiegłych) z korekt ręcznych i rejestru strat.",
    },
    notes: [
      ...notes,
      ...(nkup > 0
        ? [`Koszty NKUP wyłączone z kosztów podatkowych: ${nkup} gr (kategorie z uzasadnieniem i dowodem).`]
        : []),
      "Zyski kapitałowe wykazywane tylko z korekt ręcznych; domyślnie przychody i koszty operacyjne to inne źródła.",
      ...(reducedEligible
        ? ["Stawka 9%: limit małego podatnika sprawdzony na przychodzie ksiąg roku poprzedniego bez VAT — potwierdź wartość z VAT przed złożeniem."]
        : []),
    ],
  };
}

export interface PitInput {
  readonly form: "pit-36" | "pit-36l" | "pit-28";
  readonly year: number;
  readonly revenueMinor: number;
  readonly costsMinor: number;
  readonly adjustments: readonly AnnualAdjustment[];
  readonly losses: readonly TaxLoss[];
  readonly advancesPaidMinor: number;
  readonly oneOffLoss?: boolean;
}

/** Health-contribution deduction cap for flat tax (art. 30c ust. 2 pkt 2 PIT). */
export const FLAT_HEALTH_DEDUCTION_CAP_MINOR: Record<number, number> = {
  2025: 12_900_00,
  2026: 14_100_00,
};

export function computePit(input: PitInput): AnnualComputation {
  const rules = taxYearRules(input.year);
  const controls: AnnualControl[] = [];
  const notes: string[] = [
    "Wspólne rozliczenie małżonków i samotne wychowywanie dzieci: poza zakresem SALDO — zeznanie indywidualne.",
  ];
  if (!rules) {
    controls.push({
      id: "rules",
      label: "Parametry podatkowe roku",
      ok: false,
      severity: "blocker",
      detail: `Brak zweryfikowanych parametrów PIT dla roku ${input.year}.`,
    });
  }
  const zusSocial = sum(input.adjustments, "zus-social");
  const zusHealth = sum(input.adjustments, "zus-health");
  const reliefs = input.adjustments.filter((a) => a.kind === "relief");
  const reliefFromIncome = reliefs
    .filter((a) => a.category !== "children-tax")
    .reduce((s, a) => s + a.amountMinor, 0);
  const reliefFromTax = reliefs
    .filter((a) => a.category === "children-tax")
    .reduce((s, a) => s + a.amountMinor, 0);
  const advances = input.advancesPaidMinor + sum(input.adjustments, "advance-paid");
  const pos = (
    code: string,
    label: string,
    amountMinor: number,
    wholeZloty = false,
  ): AnnualPosition => ({ code, label, amountMinor, wholeZloty });

  if (input.form === "pit-28") {
    // Revenue per rate from adjustments; fallback: whole revenue at
    // the single declared rate category if present.
    const rateRows = input.adjustments.filter((a) => a.kind === "revenue-rate");
    const rows = rateRows.length
      ? rateRows.map((a) => ({ rateBps: Number(a.category), revenueMinor: a.amountMinor }))
      : [{ rateBps: 850, revenueMinor: input.revenueMinor }];
    if (!rateRows.length) {
      controls.push({
        id: "ryczalt-rates",
        label: "Przychody per stawka ryczałtu",
        ok: false,
        severity: "warning",
        detail: "Brak podziału przychodów na stawki — przyjęto jedną stawkę 8,5%; uzupełnij ewidencję per stawka.",
      });
    }
    const totalRevenue = rows.reduce((s, r) => s + r.revenueMinor, 0);
    // Deductions allocated proportionally to revenue per rate
    // (art. 11 ust. 3 ustawy o zryczałtowanym podatku): social 100%,
    // health 50%.
    const deductions = zusSocial + Math.floor(zusHealth / 2) + reliefFromIncome;
    let taxRaw = 0;
    const positions: AnnualPosition[] = [];
    for (const row of rows) {
      const share =
        totalRevenue > 0
          ? Math.floor((deductions * row.revenueMinor) / totalRevenue)
          : 0;
      const base = Math.max(0, row.revenueMinor - share);
      const rowTax = pct(roundToZloty(base), row.rateBps);
      taxRaw += rowTax;
      positions.push(
        pos(
          `P_STAWKA_${row.rateBps}`,
          `Przychód opodatkowany stawką ${row.rateBps / 100}% (podstawa po odliczeniach proporcjonalnych)`,
          base,
        ),
      );
    }
    const tax = Math.max(0, roundToZloty(taxRaw) - reliefFromTax);
    return {
      form: input.form,
      year: input.year,
      formVersion: formVersion(input.form, input.year),
      deadline: annualDeadline(input.form, input.year),
      summary: {
        revenueMinor: totalRevenue,
        costsMinor: 0,
        incomeMinor: totalRevenue,
        lossMinor: 0,
        deductionsMinor: deductions,
        baseMinor: Math.max(0, totalRevenue - deductions),
        baseRoundedMinor: roundToZloty(Math.max(0, totalRevenue - deductions)),
        rateBps: null,
        taxMinor: tax,
        advancesPaidMinor: advances,
        payableMinor: Math.max(0, tax - advances),
        overpaymentMinor: Math.max(0, advances - tax),
      },
      positions: [
        ...positions,
        pos("P_PODATEK", "Ryczałt należny", tax, true),
        pos("P_ZALICZKI", "Zaliczki wpłacone", advances),
        pos("P_DOPLATA", "Do zapłaty", Math.max(0, tax - advances), true),
        pos("P_NADPLATA", "Nadpłata", Math.max(0, advances - tax), true),
      ],
      controls,
      lossAllocations: [],
      attachment: {
        kind: reliefs.length ? "PIT/O" : null,
        positions: [],
        note: "Odliczenia od przychodu: składki społeczne 100%, zdrowotna 50%, ulgi PIT/O — proporcjonalnie do przychodów per stawka.",
      },
      notes,
    };
  }

  const incomeRaw = input.revenueMinor - input.costsMinor;
  const income = Math.max(0, incomeRaw);
  const loss = Math.max(0, -incomeRaw);
  const healthDeduction =
    input.form === "pit-36l"
      ? Math.min(zusHealth, FLAT_HEALTH_DEDUCTION_CAP_MINOR[input.year] ?? 0)
      : 0;
  if (input.form === "pit-36l" && zusHealth > healthDeduction) {
    notes.push(
      "Składka zdrowotna odliczona od dochodu do rocznego limitu podatku liniowego; nadwyżka nieodliczona.",
    );
  }
  const lossAlloc = allocateLosses(input.losses, {
    year: input.year,
    source: "business",
    incomeMinor: income,
    oneOff: input.oneOffLoss,
  });
  for (const l of lossAlloc.expiring) {
    controls.push({
      id: `loss-expiring-${l.lossYear}`,
      label: "Strata wygasa po tym roku",
      ok: false,
      severity: "warning",
      detail: `Strata z działalności z ${l.lossYear} r. może być odliczona najpóźniej w ${input.year} r.`,
    });
  }
  const deductions = Math.min(
    income,
    lossAlloc.totalMinor + zusSocial + healthDeduction + reliefFromIncome,
  );
  const base = income - deductions;
  const baseRounded = roundToZloty(base);
  let taxRaw = 0;
  let rateBps: number | null = null;
  if (rules) {
    if (input.form === "pit-36l") {
      rateBps = rules.pit.flatRateBps;
      taxRaw = pct(baseRounded, rateBps);
    } else {
      const lower = Math.min(baseRounded, rules.pit.scaleThresholdMinor);
      const upper = Math.max(0, baseRounded - rules.pit.scaleThresholdMinor);
      taxRaw = Math.max(
        0,
        pct(lower, rules.pit.scaleLowerRateBps) +
          pct(upper, rules.pit.scaleUpperRateBps) -
          rules.pit.taxReducingAmountMinor,
      );
    }
  }
  const tax = Math.max(0, roundToZloty(taxRaw) - reliefFromTax);
  const positions: AnnualPosition[] =
    input.form === "pit-36l"
      ? [
          pos("P_28", "Przychód z działalności gospodarczej", input.revenueMinor),
          pos("P_29", "Koszty uzyskania przychodów", input.costsMinor),
          pos("P_30", "Dochód", income),
          pos("P_31", "Strata", loss),
          pos("P_32", "Należne zaliczki", advances, true),
          pos("P_39", "Straty z lat ubiegłych", lossAlloc.totalMinor),
          pos("P_40", "Składki na ubezpieczenia społeczne", zusSocial),
          pos("P_42", "Odliczenia z PIT/O (część B)", reliefFromIncome + healthDeduction),
          pos("P_50", "Dochód po odliczeniach", base),
          pos("P_73", "Podstawa obliczenia podatku", baseRounded, true),
          pos("P_74", "Podatek 19%", taxRaw),
          pos("P_78", "Podatek po doliczeniach", taxRaw),
          pos("P_79", "Odliczenia od podatku (PIT/O część C)", reliefFromTax),
          pos("P_81", "Podatek należny", tax, true),
          pos("P_82", "Suma należnych zaliczek", advances, true),
          pos("P_83", "Do zapłaty", Math.max(0, tax - advances), true),
          pos("P_84", "Nadpłata", Math.max(0, advances - tax), true),
        ]
      : [
          pos("P_87", "Przychód z działalności gospodarczej", input.revenueMinor),
          pos("P_88", "Koszty uzyskania przychodów", input.costsMinor),
          pos("P_89", "Dochód", income),
          pos("P_295", "Podstawa obliczenia podatku", baseRounded, true),
          pos("P_296", "Obliczony podatek", taxRaw),
          pos("P_PODATEK", "Podatek należny po odliczeniach", tax, true),
          pos("P_ZALICZKI", "Zaliczki wpłacone", advances),
          pos("P_DOPLATA", "Do zapłaty", Math.max(0, tax - advances), true),
          pos("P_NADPLATA", "Nadpłata", Math.max(0, advances - tax), true),
        ];
  return {
    form: input.form,
    year: input.year,
    formVersion: formVersion(input.form, input.year),
    deadline: annualDeadline(input.form, input.year),
    summary: {
      revenueMinor: input.revenueMinor,
      costsMinor: input.costsMinor,
      incomeMinor: income,
      lossMinor: loss,
      deductionsMinor: deductions,
      baseMinor: base,
      baseRoundedMinor: baseRounded,
      rateBps,
      taxMinor: tax,
      advancesPaidMinor: advances,
      payableMinor: Math.max(0, tax - advances),
      overpaymentMinor: Math.max(0, advances - tax),
    },
    positions,
    controls,
    lossAllocations: lossAlloc.allocations,
    attachment: {
      kind: "PIT/B",
      positions: [
        pos("P_7", "PIT/B: przychód z działalności", input.revenueMinor),
        pos("P_8", "PIT/B: koszty uzyskania przychodu", input.costsMinor),
        pos("P_22", "PIT/B: łączne przychody", input.revenueMinor),
        pos("P_23", "PIT/B: łączne koszty", input.costsMinor),
        pos("P_24", "PIT/B: dochód", income),
        pos("P_25", "PIT/B: strata", loss),
        pos("P_30", "PIT/B: przychody po doliczeniu", input.revenueMinor),
        pos("P_31", "PIT/B: koszty po doliczeniu", input.costsMinor),
        pos("P_32", "PIT/B: dochód po doliczeniu", income),
        pos("P_33", "PIT/B: strata po doliczeniu", loss),
      ],
      note: "PIT/B: informacja o dochodzie (stracie) z pozarolniczej działalności gospodarczej.",
    },
    notes,
  };
}

function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function amountXml(position: AnnualPosition): string {
  if (position.wholeZloty) {
    return String(Math.round(position.amountMinor / 100));
  }
  const sign = position.amountMinor < 0 ? "-" : "";
  const abs = Math.abs(position.amountMinor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export interface AnnualHeader {
  readonly legalName: string;
  readonly nip: string | null;
  readonly taxOfficeCode: string | null;
  readonly correction: boolean;
}

/**
 * Structural e-Deklaracje XML: Deklaracja / Naglowek / Podmiot1 /
 * PozSzczegolowe / Zalaczniki with verified P_* positions only.
 * Not XSD-validated; validate in MF tooling before filing.
 */
export function renderAnnualXml(
  computation: AnnualComputation,
  header: AnnualHeader,
): string {
  const taxCode = computation.form === "cit-8" ? "CIT" : "PIT";
  const variant = computation.formVersion.match(/\((\d+)\)/)?.[1] ?? "1";
  const positions = computation.positions
    .filter((p) => /^P_\d+$/.test(p.code))
    .map((p) => `    <${p.code}>${amountXml(p)}</${p.code}>`)
    .join("\n");
  const attachmentPositions = computation.attachment.positions
    .filter((p) => /^P_\d+$/.test(p.code))
    .map((p) => `      <${p.code}>${amountXml(p)}</${p.code}>`)
    .join("\n");
  const attachment = computation.attachment.kind
    ? `\n  <Zalaczniki>\n    <Zalacznik nazwa="${xmlEscape(computation.attachment.kind)}">\n      <PozSzczegolowe>\n${attachmentPositions}\n      </PozSzczegolowe>\n    </Zalacznik>\n  </Zalaczniki>`
    : "";
  const period =
    computation.form === "cit-8"
      ? `    <OkresOd>${computation.year}-01-01</OkresOd>\n    <OkresDo>${computation.year}-12-31</OkresDo>`
      : `    <Rok>${computation.year}</Rok>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- SALDO: strukturalny XML e-Deklaracji, pola zweryfikowane w docs/ANNUAL_TAX_RETURNS.md; nie walidowano XSD MF. Podpis i wysyłka poza SALDO. -->
<Deklaracja>
  <Naglowek>
    <KodFormularza kodSystemowy="${xmlEscape(computation.formVersion)}" kodPodatku="${taxCode}" rodzajZobowiazania="Z" wersjaSchemy="1-0E">${computation.form.toUpperCase()}</KodFormularza>
    <WariantFormularza>${variant}</WariantFormularza>
    <CelZlozenia>${header.correction ? 2 : 1}</CelZlozenia>
${period}
    <KodUrzedu>${xmlEscape(header.taxOfficeCode ?? "")}</KodUrzedu>
  </Naglowek>
  <Podmiot1 rola="Podatnik">
    <NIP>${xmlEscape((header.nip ?? "").replaceAll("-", ""))}</NIP>
    <PelnaNazwa>${xmlEscape(header.legalName)}</PelnaNazwa>
  </Podmiot1>
  <PozSzczegolowe>
${positions}
  </PozSzczegolowe>${attachment}
</Deklaracja>
`;
}

export function renderAnnualHtml(
  computation: AnnualComputation,
  header: AnnualHeader,
  status: string,
): string {
  const money = (minor: number) =>
    `${(minor / 100).toLocaleString("pl-PL", { minimumFractionDigits: 2 })} zł`;
  const rows = computation.positions
    .map(
      (p) =>
        `<tr><td>${xmlEscape(p.code)}</td><td>${xmlEscape(p.label)}</td><td style="text-align:right">${money(p.amountMinor)}</td></tr>`,
    )
    .join("");
  const controls = computation.controls
    .map(
      (c) =>
        `<li>${c.ok ? "OK" : c.severity === "blocker" ? "BLOKADA" : "UWAGA"}: ${xmlEscape(c.label)} — ${xmlEscape(c.detail)}</li>`,
    )
    .join("");
  return `<!doctype html><html lang="pl"><head><meta charset="utf-8"><title>${xmlEscape(computation.formVersion)} ${computation.year}</title></head><body>
<h1>${xmlEscape(computation.formVersion)} za ${computation.year} r.</h1>
<p>${xmlEscape(header.legalName)}${header.nip ? `, NIP ${xmlEscape(header.nip)}` : ""} · status: ${xmlEscape(status)} · termin: ${computation.deadline}</p>
<p>Podatek należny: <strong>${money(computation.summary.taxMinor)}</strong> · zaliczki: ${money(computation.summary.advancesPaidMinor)} · do zapłaty: <strong>${money(computation.summary.payableMinor)}</strong> · nadpłata: ${money(computation.summary.overpaymentMinor)}</p>
<table border="1" cellspacing="0" cellpadding="4"><thead><tr><th>Pozycja</th><th>Opis</th><th>Kwota</th></tr></thead><tbody>${rows}</tbody></table>
${controls ? `<h2>Kontrole</h2><ul>${controls}</ul>` : ""}
<p>${xmlEscape(computation.attachment.note)}</p>
<p>Wysyłka e-Deklaracji z podpisem kwalifikowanym albo przez e-Urząd Skarbowy odbywa się poza SALDO. XML strukturalny, nie walidowano XSD MF.</p>
</body></html>`;
}

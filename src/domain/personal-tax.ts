/**
 * SALDO C2 — PIT osoby prywatnej (deterministic engine, grosze).
 *
 * Parameters are versioned per tax year with a legal source; a year
 * without verified parameters returns an explicit missing-rules
 * result instead of extrapolation. Sources verified 2026-12-14,
 * see docs/PERSONAL_PIT.md. LLM never computes these amounts.
 */

export interface PersonalPitParams {
  readonly year: number;
  readonly thresholdMinor: number;
  readonly lowerRateBps: number;
  readonly upperRateBps: number;
  readonly taxReducingMinor: number;
  readonly kupMonthlyMinor: number;
  readonly kupMonthlyCommutingMinor: number;
  readonly kupAnnualCapMinor: number;
  readonly kupAnnualCapMultiMinor: number;
  readonly kupAnnualCapCommutingMinor: number;
  readonly kupAnnualCapCommutingMultiMinor: number;
  readonly childMonthlyMinor: readonly number[]; // 1st, 2nd, 3rd, 4th+
  readonly childIncomeLimitSingleMinor: number;
  readonly childIncomeLimitCoupleMinor: number;
  readonly internetCapMinor: number;
  readonly thermoCapMinor: number;
  readonly ikzeCapMinor: number;
  readonly ikzeSelfEmployedCapMinor: number;
  readonly rehabGuideCapMinor: number;
  readonly donationIncomeCapBps: number;
  readonly capitalRateBps: number;
  /** Rental ryczałt: 8.5% up to this revenue, 12.5% above (art. 12 ust. 1 pkt 4 ustawy o ryczałcie). */
  readonly rentalRyczaltThresholdMinor: number;
  readonly rentalRyczaltLowerBps: number;
  readonly rentalRyczaltUpperBps: number;
  readonly source: string;
}

const BASE = {
  thresholdMinor: 12_000_000,
  lowerRateBps: 1200,
  upperRateBps: 3200,
  taxReducingMinor: 360_000,
  kupMonthlyMinor: 25_000,
  kupMonthlyCommutingMinor: 30_000,
  kupAnnualCapMinor: 300_000,
  kupAnnualCapMultiMinor: 450_000,
  kupAnnualCapCommutingMinor: 360_000,
  kupAnnualCapCommutingMultiMinor: 540_000,
  childMonthlyMinor: [9_267, 9_267, 16_667, 22_500],
  childIncomeLimitSingleMinor: 5_600_000,
  childIncomeLimitCoupleMinor: 11_200_000,
  internetCapMinor: 76_000,
  thermoCapMinor: 5_300_000,
  rehabGuideCapMinor: 228_000,
  donationIncomeCapBps: 600,
  capitalRateBps: 1900,
  rentalRyczaltThresholdMinor: 10_000_000,
  rentalRyczaltLowerBps: 850,
  rentalRyczaltUpperBps: 1250,
  source:
    "Ustawa o PIT art. 22, 26, 27, 27f, 30b, 30e; podatki.gov.pl, weryfikacja 2026-12-14",
} as const;

export const PERSONAL_PIT_PARAMS: Readonly<Record<number, PersonalPitParams>> = {
  2025: { ...BASE, year: 2025, ikzeCapMinor: 1_040_760, ikzeSelfEmployedCapMinor: 1_561_140 },
  2026: { ...BASE, year: 2026, ikzeCapMinor: 1_130_400, ikzeSelfEmployedCapMinor: 1_695_600 },
  // 2027: skala PIT bez zmian w ustawie w brzmieniu obowiązującym
  // (projekt zmiany skali zawetowany w 2026 r., nie jest prawem);
  // limity IKZE z obwieszczenia o prognozowanym przeciętnym
  // wynagrodzeniu 10 033 zł (M.P. 2026 poz. 1098): 1,2x / 1,8x
  // przeciętnego prognozowanego wynagrodzenia miesięcznego.
  2027: { ...BASE, year: 2027, ikzeCapMinor: 1_203_960, ikzeSelfEmployedCapMinor: 1_805_940 },
};

export type IncomeKind =
  | "employment"
  | "mandate"
  | "pension"
  | "other_scale"
  | "rental_ryczalt"
  | "capital"
  | "real_estate";

export interface IncomeSourceInput {
  readonly kind: IncomeKind;
  readonly payerName?: string;
  readonly revenueMinor: number;
  readonly costsMinor?: number;
  readonly socialMinor?: number;
  readonly healthMinor?: number;
  readonly advancesMinor?: number;
  readonly months?: number;
  readonly commuting?: boolean;
  readonly ryczaltRateBps?: number;
  readonly acquisitionDate?: string;
  readonly saleDate?: string;
  readonly housingSpendMinor?: number;
  readonly capitalLossCarryMinor?: number;
}

export type ReliefKind =
  | "children"
  | "rehabilitation"
  | "donations"
  | "internet"
  | "thermomodernization"
  | "ikze";

export interface ReliefInput {
  readonly kind: ReliefKind;
  readonly amountMinor?: number;
  readonly childrenMonths?: readonly number[]; // months per child, in order
  readonly internetYearsUsed?: number;
  readonly selfEmployed?: boolean;
  /**
   * Jedyne dziecko podatnika jest dzieckiem z niepełnosprawnością
   * (orzeczenie) — wtedy ustawowy limit dochodu ulgi na jedno dziecko
   * nie ma zastosowania (art. 27f ust. 2e ustawy o PIT). Daną zasila
   * rejestr orzeczeń (PFRON/HR) albo oświadczenie podatnika w formularzu.
   */
  readonly onlyChildDisabled?: boolean;
}

export type FilingMode = "single" | "joint" | "single_parent";

export interface PersonalPitInput {
  readonly year: number;
  readonly sources: readonly IncomeSourceInput[];
  readonly reliefs?: readonly ReliefInput[];
  readonly filingMode?: FilingMode;
  readonly spouse?: { readonly sources: readonly IncomeSourceInput[]; readonly reliefs?: readonly ReliefInput[] };
}

export interface PersonalPitResult {
  readonly ok: boolean;
  readonly missingRulesYear?: number;
  readonly scaleRevenueMinor: number;
  readonly scaleCostsMinor: number;
  readonly socialMinor: number;
  readonly healthMinor: number;
  readonly deductionsMinor: number;
  readonly deductionDetail: Readonly<Record<string, number>>;
  readonly taxBaseMinor: number;
  readonly taxBeforeChildMinor: number;
  readonly childReliefMinor: number;
  /** F-11C: true when the one-child relief was hard-blocked by the statutory income limit (art. 27f ust. 1). */
  readonly childReliefBlocked?: boolean;
  readonly childRefundMinor: number;
  readonly taxMinor: number;
  readonly advancesMinor: number;
  readonly overpaymentMinor: number;
  readonly underpaymentMinor: number;
  readonly ryczaltTaxMinor: number;
  readonly capitalTaxMinor: number;
  readonly realEstateTaxMinor: number;
  readonly warnings: readonly string[];
  readonly comparison?: {
    readonly separateTaxMinor: number;
    readonly jointTaxMinor: number;
    readonly savingMinor: number;
    readonly recommended: "joint" | "separate";
  };
}

const roundZl = (minor: number): number => Math.round(minor / 100) * 100;
const bps = (amount: number, rateBps: number): number =>
  Math.round((amount * rateBps) / 10_000);

export function scaleTaxMinor(baseMinor: number, p: PersonalPitParams): number {
  const base = Math.max(0, roundZl(baseMinor));
  if (base <= p.thresholdMinor) {
    return roundZl(Math.max(0, bps(base, p.lowerRateBps) - p.taxReducingMinor));
  }
  const atThreshold = bps(p.thresholdMinor, p.lowerRateBps) - p.taxReducingMinor;
  return roundZl(atThreshold + bps(base - p.thresholdMinor, p.upperRateBps));
}

function kupFor(sources: readonly IncomeSourceInput[], p: PersonalPitParams): number {
  const jobs = sources.filter((s) => s.kind === "employment");
  if (jobs.length === 0) return 0;
  const commuting = jobs.some((s) => s.commuting);
  const monthly = commuting ? p.kupMonthlyCommutingMinor : p.kupMonthlyMinor;
  const cap = commuting
    ? jobs.length > 1
      ? p.kupAnnualCapCommutingMultiMinor
      : p.kupAnnualCapCommutingMinor
    : jobs.length > 1
      ? p.kupAnnualCapMultiMinor
      : p.kupAnnualCapMinor;
  const declared = jobs.reduce((sum, s) => {
    const months = Math.min(12, Math.max(0, s.months ?? 12));
    const fromPit11 = s.costsMinor ?? 0;
    return sum + (fromPit11 > 0 ? fromPit11 : monthly * months);
  }, 0);
  return Math.min(declared, cap);
}

export function childReliefMinor(
  childrenMonths: readonly number[],
  p: PersonalPitParams,
): number {
  return childrenMonths.reduce((sum, months, index) => {
    const monthly = p.childMonthlyMinor[Math.min(index, 3)] ?? 0;
    return sum + monthly * Math.min(12, Math.max(0, months));
  }, 0);
}

interface ScalePart {
  revenue: number; costs: number; social: number; health: number;
  advances: number; income: number;
}

function scalePart(sources: readonly IncomeSourceInput[], p: PersonalPitParams): ScalePart {
  const scale = sources.filter((s) =>
    ["employment", "mandate", "pension", "other_scale"].includes(s.kind),
  );
  const revenue = scale.reduce((a, s) => a + s.revenueMinor, 0);
  const nonJobCosts = scale
    .filter((s) => s.kind !== "employment")
    .reduce((a, s) => a + (s.costsMinor ?? 0), 0);
  const costs = kupFor(sources, p) + nonJobCosts;
  const social = scale.reduce((a, s) => a + (s.socialMinor ?? 0), 0);
  const health = scale.reduce((a, s) => a + (s.healthMinor ?? 0), 0);
  const advances = sources.reduce((a, s) => a + (s.advancesMinor ?? 0), 0);
  return { revenue, costs, social, health, advances, income: revenue - costs };
}

function deductions(
  reliefs: readonly ReliefInput[],
  incomeAfterSocial: number,
  p: PersonalPitParams,
  warnings: string[],
): { total: number; detail: Record<string, number>; child: number } {
  const detail: Record<string, number> = {};
  let child = 0;
  for (const relief of reliefs) {
    const amount = Math.max(0, relief.amountMinor ?? 0);
    switch (relief.kind) {
      case "children":
        child += childReliefMinor(relief.childrenMonths ?? [], p);
        break;
      case "donations": {
        const cap = bps(Math.max(0, incomeAfterSocial), p.donationIncomeCapBps);
        detail.donations = Math.min(amount, cap);
        if (amount > cap) warnings.push("Darowizny ograniczono do 6% dochodu (art. 26 ust. 1 pkt 9 ustawy o PIT).");
        break;
      }
      case "internet": {
        if ((relief.internetYearsUsed ?? 0) >= 2) {
          detail.internet = 0;
          warnings.push("Ulga internetowa przysługuje tylko w dwóch kolejnych latach — pominięto.");
        } else {
          detail.internet = Math.min(amount, p.internetCapMinor);
        }
        break;
      }
      case "thermomodernization":
        detail.thermomodernization = Math.min(amount, p.thermoCapMinor);
        break;
      case "ikze": {
        const cap = relief.selfEmployed ? p.ikzeSelfEmployedCapMinor : p.ikzeCapMinor;
        detail.ikze = Math.min(amount, cap);
        if (amount > cap) warnings.push("Wpłaty IKZE ograniczono do rocznego limitu.");
        break;
      }
      case "rehabilitation":
        detail.rehabilitation = amount;
        break;
    }
  }
  const total = Object.values(detail).reduce((a, b) => a + b, 0);
  return { total, detail, child };
}

export function capitalTax(sources: readonly IncomeSourceInput[], p: PersonalPitParams) {
  const capital = sources.filter((s) => s.kind === "capital");
  const income = capital.reduce(
    (a, s) => a + s.revenueMinor - (s.costsMinor ?? 0), 0,
  );
  const carry = capital.reduce((a, s) => a + (s.capitalLossCarryMinor ?? 0), 0);
  // Art. 9 ust. 3: max 50% of the loss per year or one-off up to 5 mln zł.
  const deductible = Math.min(Math.max(0, income), Math.max(Math.floor(carry / 2), Math.min(carry, 500_000_000)));
  const base = Math.max(0, income - deductible);
  return { income, deductible, base, tax: roundZl(bps(roundZl(base), p.capitalRateBps)) };
}

export function realEstateTax(
  sources: readonly IncomeSourceInput[],
  p: PersonalPitParams,
): { tax: number; exempt: boolean; warnings: string[] } {
  const warnings: string[] = [];
  let tax = 0;
  let exempt = true;
  for (const s of sources.filter((x) => x.kind === "real_estate")) {
    if (s.acquisitionDate && s.saleDate) {
      const acqYear = Number(s.acquisitionDate.slice(0, 4));
      const saleYear = Number(s.saleDate.slice(0, 4));
      if (saleYear - acqYear > 5) continue; // after 5 years: no tax, no return
    } else {
      warnings.push("Brak dat nabycia/sprzedaży nieruchomości — nie zweryfikowano 5-letniego okresu.");
    }
    exempt = false;
    const income = Math.max(0, s.revenueMinor - (s.costsMinor ?? 0));
    const housing = Math.min(s.housingSpendMinor ?? 0, s.revenueMinor);
    const exemptIncome = s.revenueMinor > 0
      ? Math.floor((income * housing) / s.revenueMinor)
      : 0;
    tax += roundZl(bps(roundZl(income - exemptIncome), p.capitalRateBps));
  }
  return { tax, exempt, warnings };
}

function computeOne(
  sources: readonly IncomeSourceInput[],
  reliefs: readonly ReliefInput[],
  p: PersonalPitParams,
  warnings: string[],
): { part: ScalePart; ded: ReturnType<typeof deductions>; base: number; taxBeforeChild: number } {
  const part = scalePart(sources, p);
  const ded = deductions(reliefs, part.income - part.social, p, warnings);
  const base = Math.max(0, part.income - part.social - ded.total);
  return { part, ded, base, taxBeforeChild: scaleTaxMinor(base, p) };
}

export function calculatePersonalPit(input: PersonalPitInput): PersonalPitResult {
  const p = PERSONAL_PIT_PARAMS[input.year];
  const empty: PersonalPitResult = {
    ok: false, scaleRevenueMinor: 0, scaleCostsMinor: 0, socialMinor: 0,
    healthMinor: 0, deductionsMinor: 0, deductionDetail: {}, taxBaseMinor: 0,
    taxBeforeChildMinor: 0, childReliefMinor: 0, childRefundMinor: 0,
    taxMinor: 0, advancesMinor: 0, overpaymentMinor: 0, underpaymentMinor: 0,
    ryczaltTaxMinor: 0, capitalTaxMinor: 0, realEstateTaxMinor: 0, warnings: [],
  };
  if (!p) {
    return {
      ...empty,
      missingRulesYear: input.year,
      warnings: [`Brak zweryfikowanych parametrów PIT dla roku ${input.year} — SALDO nie ekstrapoluje stawek.`],
    };
  }
  const warnings: string[] = [];
  const mode = input.filingMode ?? "single";
  const main = computeOne(input.sources, input.reliefs ?? [], p, warnings);

  let taxBeforeChild = main.taxBeforeChild;
  let child = main.ded.child;
  let base = main.base;
  let social = main.part.social;
  let health = main.part.health;
  let advances = main.part.advances;
  let comparison: PersonalPitResult["comparison"];

  if (mode === "single_parent") {
    // Art. 6 ust. 4c: tax is double the tax on half the base. A spouse
    // object must never divert this into the joint branch (audit F-11A).
    if (input.spouse) {
      warnings.push("Tryb samotnego rodzica: dane współmałżonka pominięto — wspólne rozliczenie małżonków jest odrębnym trybem (art. 6 ust. 4c ustawy o PIT).");
    }
    taxBeforeChild = scaleTaxMinor(Math.floor(main.base / 2), p) * 2;
  } else if (mode === "joint" && input.spouse) {
    const spouse = computeOne(input.spouse.sources, input.spouse.reliefs ?? [], p, warnings);
    const jointBase = main.base + spouse.base;
    const jointTax = scaleTaxMinor(Math.floor(jointBase / 2), p) * 2;
    const separateTax = main.taxBeforeChild + spouse.taxBeforeChild;
    comparison = {
      separateTaxMinor: separateTax,
      jointTaxMinor: jointTax,
      savingMinor: separateTax - jointTax,
      recommended: jointTax <= separateTax ? "joint" : "separate",
    };
    if (mode === "joint") {
      taxBeforeChild = jointTax;
      base = jointBase;
      child += spouse.ded.child;
      social += spouse.part.social;
      health += spouse.part.health;
      advances += spouse.part.advances;
    }
  }

  // Child relief income limit (F-11C, art. 27f ust. 1 ustawy o PIT):
  // with exactly one child the relief is a HARD statutory limit, not a
  // warning. The limit is tested against DOCHÓD (revenue minus costs
  // and social contributions, before other deductions) — for joint
  // filing the spouses' incomes are summed. When the income exceeds
  // the limit the relief does not apply at all: it is blocked (zeroed)
  // and reported explicitly instead of silently overstating the relief.
  const childrenCount = (input.reliefs ?? [])
    .filter((r) => r.kind === "children")
    .reduce((a, r) => a + (r.childrenMonths?.length ?? 0), 0);
  // Wyjątek art. 27f ust. 2e: limit dochodu nie dotyczy podatnika,
  // którego jedyne dziecko jest dzieckiem z niepełnosprawnością.
  const onlyChildDisabled = (input.reliefs ?? []).some(
    (r) => r.kind === "children" && r.onlyChildDisabled,
  );
  let childReliefBlocked = false;
  if (childrenCount === 1 && child > 0 && !onlyChildDisabled) {
    const limit = mode === "joint" || mode === "single_parent"
      ? p.childIncomeLimitCoupleMinor
      : p.childIncomeLimitSingleMinor;
    // Dochód w rozumieniu art. 27f ust. 2a: dochody ze skali oraz
    // kapitałowe (art. 30b) pomniejszone o zapłacone składki
    // społeczne. Wyjątek jedynaka z niepełnosprawnością (art. 27f
    // ust. 2e) jest obsługiwany wyżej przez flagę onlyChildDisabled
    // zasilaną z rejestru orzeczeń (moduł PFRON, migracja 0050).
    let incomeForLimit =
      main.part.income - main.part.social + capitalTax(input.sources, p).income;
    if (mode === "joint" && input.spouse) {
      const spousePart = scalePart(input.spouse.sources, p);
      incomeForLimit +=
        spousePart.income -
        spousePart.social +
        capitalTax(input.spouse.sources, p).income;
    }
    if (incomeForLimit > limit) {
      child = 0;
      childReliefBlocked = true;
      warnings.push(
        `Ulga na jedno dziecko ZABLOKOWANA: dochód ${incomeForLimit} gr przekracza ustawowy limit ${limit} gr (art. 27f ust. 1 ustawy o PIT) — ulga nie przysługuje.`,
      );
    }
  }

  const childUsed = Math.min(child, taxBeforeChild);
  const childRefund = Math.min(child - childUsed, social + health);
  const tax = taxBeforeChild - childUsed;

  // Rental ryczałt (audit F-11B): statutory split 8.5% up to
  // 100 000 zł revenue, 12.5% on the excess — aggregated across
  // sources. An explicitly declared rate is respected as-is.
  const rentalSources = input.sources.filter((s) => s.kind === "rental_ryczalt");
  const rentalDefaultRevenue = rentalSources
    .filter((s) => s.ryczaltRateBps === undefined)
    .reduce((a, s) => a + s.revenueMinor, 0);
  const rentalLower = Math.min(rentalDefaultRevenue, p.rentalRyczaltThresholdMinor);
  const rentalUpper = Math.max(0, rentalDefaultRevenue - p.rentalRyczaltThresholdMinor);
  if (rentalUpper > 0) {
    warnings.push("Przychód z najmu przekracza 100 000 zł — nadwyżkę opodatkowano stawką 12,5% (art. 12 ust. 1 pkt 4 ustawy o ryczałcie).");
  }
  const ryczalt =
    roundZl(bps(rentalLower, p.rentalRyczaltLowerBps)) +
    roundZl(bps(rentalUpper, p.rentalRyczaltUpperBps)) +
    rentalSources
      .filter((s) => s.ryczaltRateBps !== undefined)
      .reduce((a, s) => a + roundZl(bps(s.revenueMinor, s.ryczaltRateBps as number)), 0);
  const capital = capitalTax(input.sources, p);
  const realEstate = realEstateTax(input.sources, p);
  warnings.push(...realEstate.warnings);

  const totalTax = tax + ryczalt + capital.tax + realEstate.tax - childRefund;
  const balance = advances - totalTax;
  return {
    ok: true,
    scaleRevenueMinor: main.part.revenue,
    scaleCostsMinor: main.part.costs,
    socialMinor: social,
    healthMinor: health,
    deductionsMinor: main.ded.total,
    deductionDetail: main.ded.detail,
    taxBaseMinor: roundZl(base),
    taxBeforeChildMinor: taxBeforeChild,
    childReliefMinor: child,
    childReliefBlocked,
    childRefundMinor: childRefund,
    taxMinor: totalTax,
    advancesMinor: advances,
    overpaymentMinor: Math.max(0, balance),
    underpaymentMinor: Math.max(0, -balance),
    ryczaltTaxMinor: ryczalt,
    capitalTaxMinor: capital.tax,
    realEstateTaxMinor: realEstate.tax,
    warnings,
    comparison,
  };
}

/** Deterministic PIT-11 field extraction from document text (confirmation queue). */
export function parsePit11Text(text: string): {
  payerName: string | null;
  revenueMinor: number | null;
  costsMinor: number | null;
  socialMinor: number | null;
  healthMinor: number | null;
  advancesMinor: number | null;
  confidence: "high" | "medium" | "low";
} {
  const amount = (labels: readonly string[]): number | null => {
    for (const label of labels) {
      const match = new RegExp(
        `${label}[^0-9]{0,40}([0-9][0-9\\s.]*,[0-9]{2})`,
        "i",
      ).exec(text);
      if (match?.[1]) {
        const value = Number(match[1].replace(/[\s.]/g, "").replace(",", "."));
        if (Number.isFinite(value)) return Math.round(value * 100);
      }
    }
    return null;
  };
  const payer = /płatnik[:\s]+([^\n]{3,80})/i.exec(text)?.[1]?.trim() ?? null;
  const revenue = amount(["przychód", "przychod"]);
  const result = {
    payerName: payer,
    revenueMinor: revenue,
    costsMinor: amount(["koszty uzyskania"]),
    socialMinor: amount(["składki na ubezpieczenia społeczne", "skladki spoleczne"]),
    healthMinor: amount(["składka na ubezpieczenie zdrowotne", "skladka zdrowotna"]),
    advancesMinor: amount(["zaliczka pobrana", "zaliczki pobrane", "podatek pobrany"]),
  };
  const found = Object.values(result).filter((v) => v !== null).length;
  return { ...result, confidence: found >= 4 ? "high" : found >= 2 ? "medium" : "low" };
}

export type LetterKind =
  | "overpayment_refund"
  | "instalments"
  | "deferral"
  | "active_regret"
  | "correction_explanation";

export const LETTER_LEGAL_BASIS: Readonly<Record<LetterKind, string>> = {
  overpayment_refund: "art. 73 § 1 Ordynacji podatkowej",
  instalments: "art. 67a § 1 pkt 2 Ordynacji podatkowej",
  deferral: "art. 67a § 1 pkt 1 Ordynacji podatkowej",
  active_regret: "art. 16 § 1 Kodeksu karnego skarbowego",
  correction_explanation: "art. 81 Ordynacji podatkowej",
};

export function buildLetter(input: {
  kind: LetterKind;
  taxpayerName: string;
  taxOffice: string;
  year: number;
  amountMinor: number;
  justification: string;
}): { subject: string; body: string; legalBasis: string } {
  const zl = (input.amountMinor / 100).toFixed(2).replace(".", ",");
  const subjects: Record<LetterKind, string> = {
    overpayment_refund: `Wniosek o zwrot nadpłaty PIT za ${input.year} r.`,
    instalments: `Wniosek o rozłożenie na raty należności PIT za ${input.year} r.`,
    deferral: `Wniosek o odroczenie terminu płatności PIT za ${input.year} r.`,
    active_regret: `Czynny żal — PIT za ${input.year} r.`,
    correction_explanation: `Wyjaśnienie do korekty PIT za ${input.year} r.`,
  };
  const basis = LETTER_LEGAL_BASIS[input.kind];
  const body = [
    `${input.taxpayerName}`,
    `Do: ${input.taxOffice}`,
    "",
    subjects[input.kind],
    "",
    `Na podstawie ${basis} wnoszę w sprawie rozliczenia PIT za ${input.year} r. Kwota: ${zl} zł.`,
    "",
    input.justification.trim(),
    "",
    "Proszę o rozpatrzenie wniosku i informację o decyzji. Zobowiązuję się do współpracy i uzupełnienia dokumentów na wezwanie organu.",
    "",
    "Z poważaniem,",
    input.taxpayerName,
    "",
    "Pismo przygotowane w SALDO — nie jest poradą prawną ani reprezentacją przed organem.",
  ].join("\n");
  return { subject: subjects[input.kind], body, legalBasis: basis };
}

const esc = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Structural e-Deklaracje XML: only verified summary positions. */
export function buildPersonalPitXml(input: {
  form: string;
  year: number;
  taxpayerName: string;
  taxOfficeCode: string | null;
  correction: boolean;
  result: PersonalPitResult;
}): string {
  const r = input.result;
  const zl = (minor: number): string => String(Math.round(minor / 100));
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<Deklaracja xmlns="http://crd.gov.pl/wzor/2025/01/01/14000/">`,
    `  <Naglowek><KodFormularza>${esc(input.form)}</KodFormularza>`,
    `  <Rok>${input.year}</Rok><CelZlozenia>${input.correction ? 2 : 1}</CelZlozenia></Naglowek>`,
    `  <Podmiot1><ImieNazwisko>${esc(input.taxpayerName)}</ImieNazwisko>`,
    input.taxOfficeCode ? `  <KodUrzedu>${esc(input.taxOfficeCode)}</KodUrzedu>` : "",
    `  </Podmiot1>`,
    `  <PozycjeSzczegolowe>`,
    `    <Przychod>${zl(r.scaleRevenueMinor)}</Przychod>`,
    `    <Koszty>${zl(r.scaleCostsMinor)}</Koszty>`,
    `    <Podstawa>${zl(r.taxBaseMinor)}</Podstawa>`,
    `    <Podatek>${zl(r.taxMinor)}</Podatek>`,
    `    <Zaliczki>${zl(r.advancesMinor)}</Zaliczki>`,
    `    <Nadplata>${zl(r.overpaymentMinor)}</Nadplata>`,
    `    <Doplata>${zl(r.underpaymentMinor)}</Doplata>`,
    `  </PozycjeSzczegolowe>`,
    `  <!-- XML strukturalny SALDO: pozycje podsumowujace; zlozenie przez Twoj e-PIT / e-Deklaracje, UPO tylko rzeczywiste -->`,
    `</Deklaracja>`,
  ].filter(Boolean).join("\n");
}

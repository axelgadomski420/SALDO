/**
 * SALDO PAYROLL — deterministic Polish payroll engine.
 *
 * Parameters exist only for years verified against official sources
 * (ZUS / MF / ISAP, verified 2026-12-13; see docs/PAYROLL.md). A year
 * without a registered parameter set returns null and callers must say
 * so instead of guessing — the same rule as the Tax Engine.
 *
 * Money is integer grosze. Rates are integer basis points.
 * Every contribution component is rounded half-up to grosze separately,
 * the PIT base and advance are rounded to full złoty (art. 63 Ordynacji).
 */

export type ContractKind = "employment" | "mandate" | "specific-work" | "b2b";

export interface PayrollYearParams {
  readonly year: number;
  readonly minimumWageMinor: number;
  readonly minimumHourlyMinor: number;
  /** Annual cap of pension/disability contribution base (30× forecast). */
  readonly contributionCapMinor: number;
  readonly ratesBps: {
    readonly pensionEmployee: number;
    readonly pensionEmployer: number;
    readonly disabilityEmployee: number;
    readonly disabilityEmployer: number;
    readonly sicknessEmployee: number;
    /** Default accident rate (payer reporting ≤9 insured); org-configurable. */
    readonly accidentEmployerDefault: number;
    readonly health: number;
    readonly labourFund: number;
    readonly fgsp: number;
  };
  readonly pit: {
    readonly thresholdMinor: number;
    readonly lowerRateBps: number;
    readonly upperRateBps: number;
    readonly monthlyReductionMinor: number;
    readonly kupStandardMinor: number;
    readonly kupCommuterMinor: number;
    readonly kupAnnualCapMinor: number;
    readonly kupCommuterAnnualCapMinor: number;
    readonly youthExemptionLimitMinor: number;
    readonly creativeKupAnnualCapMinor: number;
  };
  readonly ppk: {
    readonly employeeBasicBps: number;
    readonly employerBasicBps: number;
  };
  readonly sources: readonly string[];
}

const PARAMS: Readonly<Record<number, PayrollYearParams>> = {
  2025: {
    year: 2025,
    minimumWageMinor: 466_600,
    minimumHourlyMinor: 3_050,
    contributionCapMinor: 26_019_000,
    ratesBps: {
      pensionEmployee: 976,
      pensionEmployer: 976,
      disabilityEmployee: 150,
      disabilityEmployer: 650,
      sicknessEmployee: 245,
      accidentEmployerDefault: 167,
      health: 900,
      labourFund: 245,
      fgsp: 10,
    },
    pit: {
      thresholdMinor: 12_000_000,
      lowerRateBps: 1200,
      upperRateBps: 3200,
      monthlyReductionMinor: 30_000,
      kupStandardMinor: 25_000,
      kupCommuterMinor: 30_000,
      kupAnnualCapMinor: 300_000,
      kupCommuterAnnualCapMinor: 360_000,
      youthExemptionLimitMinor: 8_552_800,
      creativeKupAnnualCapMinor: 12_000_000,
    },
    ppk: { employeeBasicBps: 200, employerBasicBps: 150 },
    sources: [
      "ustawa o systemie ubezpieczeń społecznych art. 19, 22 (ISAP)",
      "rozporządzenie RM ws. minimalnego wynagrodzenia 2025 (Dz.U. 2024 poz. 1362)",
      "ustawa o PIT art. 22, 27, 31b, 32, 41 (ISAP)",
      "ustawa o PPK art. 27 (ISAP)",
    ],
  },
  2026: {
    year: 2026,
    minimumWageMinor: 480_600,
    minimumHourlyMinor: 3_140,
    contributionCapMinor: 28_260_000,
    ratesBps: {
      pensionEmployee: 976,
      pensionEmployer: 976,
      disabilityEmployee: 150,
      disabilityEmployer: 650,
      sicknessEmployee: 245,
      accidentEmployerDefault: 167,
      health: 900,
      labourFund: 245,
      fgsp: 10,
    },
    pit: {
      thresholdMinor: 12_000_000,
      lowerRateBps: 1200,
      upperRateBps: 3200,
      monthlyReductionMinor: 30_000,
      kupStandardMinor: 25_000,
      kupCommuterMinor: 30_000,
      kupAnnualCapMinor: 300_000,
      kupCommuterAnnualCapMinor: 360_000,
      youthExemptionLimitMinor: 8_552_800,
      creativeKupAnnualCapMinor: 12_000_000,
    },
    ppk: { employeeBasicBps: 200, employerBasicBps: 150 },
    sources: [
      "ustawa o systemie ubezpieczeń społecznych art. 19, 22 (Dz.U. 2026 poz. 199)",
      "rozporządzenie RM z 11.09.2025 ws. minimalnego wynagrodzenia 2026 (Dz.U. 2025 poz. 1242)",
      "obwieszczenie MRPiPS ws. limitu 30-krotności 2026 (M.P. 2025 poz. 1206)",
      "ustawa budżetowa 2026 art. 25–27: FP 1,00% + FS 1,45%, FGŚP 0,10% (Dz.U. 2026 poz. 62)",
      "ustawa o PIT art. 21 ust. 1 pkt 148, art. 22, 27, 31b, 32, 41 (Dz.U. 2026 poz. 592)",
      "ustawa o PPK art. 27 (ISAP)",
      "ZUS: terminy DRA 15./20. dzień; MF podatki.gov.pl: PIT-4R/PIT-11",
    ],
  },
  2027: {
    year: 2027,
    minimumWageMinor: 495_000,
    minimumHourlyMinor: 3_230,
    // 30 x prognozowane przeciętne wynagrodzenie 10 033 zł.
    contributionCapMinor: 30_099_000,
    ratesBps: {
      pensionEmployee: 976,
      pensionEmployer: 976,
      disabilityEmployee: 150,
      disabilityEmployer: 650,
      sicknessEmployee: 245,
      accidentEmployerDefault: 167,
      health: 900,
      labourFund: 245,
      fgsp: 10,
    },
    pit: {
      thresholdMinor: 12_000_000,
      lowerRateBps: 1200,
      upperRateBps: 3200,
      monthlyReductionMinor: 30_000,
      kupStandardMinor: 25_000,
      kupCommuterMinor: 30_000,
      kupAnnualCapMinor: 300_000,
      kupCommuterAnnualCapMinor: 360_000,
      youthExemptionLimitMinor: 8_552_800,
      creativeKupAnnualCapMinor: 12_000_000,
    },
    ppk: { employeeBasicBps: 200, employerBasicBps: 150 },
    sources: [
      "rozporządzenie RM z 14.09.2026 ws. minimalnego wynagrodzenia 2027 (Dz.U. 2026 poz. 1213): 4 950 zł, stawka godzinowa 32,30 zł",
      "obwieszczenie MRPiPS z 3.11.2026 ws. prognozowanego przeciętnego wynagrodzenia 2027: 10 033 zł (M.P. 2026 poz. 1098) — limit 30-krotności 300 990 zł",
      "ustawa o systemie ubezpieczeń społecznych art. 19, 22 (ISAP) — stopy składek bez zmian",
      "ustawa o PIT art. 22, 27, 31b, 32, 41 w brzmieniu obowiązującym (skala 12%/32%, próg 120 000 zł)",
      "ustawa o PPK art. 27 (ISAP)",
    ],
  },
};

export function payrollParams(year: number): PayrollYearParams | null {
  return PARAMS[year] ?? null;
}

export function payrollYears(): readonly number[] {
  return Object.keys(PARAMS).map(Number).sort();
}

/* ------------------------- identifiers ------------------------- */

const PESEL_WEIGHTS = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3] as const;

export function normalizePesel(raw: string): string {
  return raw.replace(/[\s-]/g, "");
}

export function isValidPesel(raw: string): boolean {
  const pesel = normalizePesel(raw);
  if (!/^\d{11}$/.test(pesel)) return false;
  const sum = PESEL_WEIGHTS.reduce(
    (acc, w, i) => acc + w * Number(pesel[i]),
    0,
  );
  const control = (10 - (sum % 10)) % 10;
  return control === Number(pesel[10]);
}

/** Birth date encoded in PESEL (century offsets), or null when invalid. */
export function peselBirthDate(raw: string): string | null {
  if (!isValidPesel(raw)) return null;
  const pesel = normalizePesel(raw);
  const yy = Number(pesel.slice(0, 2));
  const mmRaw = Number(pesel.slice(2, 4));
  const dd = Number(pesel.slice(4, 6));
  let century = 1900;
  let mm = mmRaw;
  if (mmRaw > 80) { century = 1800; mm = mmRaw - 80; }
  else if (mmRaw > 60) { century = 2200; mm = mmRaw - 60; }
  else if (mmRaw > 40) { century = 2100; mm = mmRaw - 40; }
  else if (mmRaw > 20) { century = 2000; mm = mmRaw - 20; }
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  const date = `${century + yy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
  const parsed = new Date(`${date}T00:00:00Z`);
  return parsed.toISOString().slice(0, 10) === date ? date : null;
}

export function maskPesel(raw: string): string {
  const pesel = normalizePesel(raw);
  if (pesel.length !== 11) return "***";
  return `${pesel.slice(0, 2)}*******${pesel.slice(9)}`;
}

export function normalizeIban(raw: string): string {
  return raw.replace(/[\s-]/g, "").toUpperCase();
}

/** Polish IBAN: PL + 26 digits, mod-97 check. Bare 26 digits accepted. */
export function isValidPolishIban(raw: string): boolean {
  let iban = normalizeIban(raw);
  if (/^\d{26}$/.test(iban)) iban = `PL${iban}`;
  if (!/^PL\d{26}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const digits = ch >= "A" && ch <= "Z"
      ? String(ch.charCodeAt(0) - 55)
      : ch;
    for (const d of digits) remainder = (remainder * 10 + Number(d)) % 97;
  }
  return remainder === 1;
}

export function canonicalPolishIban(raw: string): string {
  const iban = normalizeIban(raw);
  return /^\d{26}$/.test(iban) ? `PL${iban}` : iban;
}

export function maskIban(raw: string): string {
  const iban = canonicalPolishIban(raw);
  if (iban.length < 8) return "***";
  return `${iban.slice(0, 4)} **** **** **** **** **** ${iban.slice(-4)}`;
}

/* ------------------------- calculation ------------------------- */

export interface PayrollInput {
  readonly year: number;
  readonly contractKind: ContractKind;
  /** Contract gross for the period before absence adjustments. */
  readonly grossMinor: number;
  /** Extra taxable components (bonus etc.), social/health base included. */
  readonly bonusMinor?: number;
  /** Post-tax deductions (e.g. bailiff, union) — subtracted from net. */
  readonly deductionsMinor?: number;
  readonly workingDaysInMonth?: number;
  readonly unpaidAbsenceDays?: number;
  /** Sick days paid by employer at 80% (simplified model, see docs). */
  readonly sickDays?: number;
  readonly accidentRateBps?: number;
  /** PIT-2 monthly reduction share: 30000 / 15000 / 10000 / 0. */
  readonly pit2ReductionMinor?: number;
  readonly kupKind?: "standard" | "commuter" | "none";
  /** Youth exemption (ulga dla młodych, art. 21 ust. 1 pkt 148 PIT). */
  readonly youthExemption?: boolean;
  /** Mandate: pupil/student under 26 — no social/health from mandate. */
  readonly studentUnder26?: boolean;
  /** Mandate: other title with base ≥ minimum wage — health only. */
  readonly otherTitleAtLeastMinimum?: boolean;
  /** Mandate: voluntary sickness insurance declared. */
  readonly voluntarySickness?: boolean;
  /** Specific-work / mandate creative costs 50% instead of 20%. */
  readonly creativeKup50?: boolean;
  readonly ppkEmployeeBps?: number;
  readonly ppkEmployerBps?: number;
  readonly fundsExempt?: boolean;
  /** Year-to-date before this period (same payer + declared opening). */
  readonly ytdContributionBaseMinor?: number;
  readonly ytdTaxableBaseMinor?: number;
  readonly ytdKupMinor?: number;
  readonly ytdExemptRevenueMinor?: number;
}

export interface PayrollResult {
  readonly year: number;
  readonly contractKind: ContractKind;
  readonly grossMinor: number;
  readonly sickPayMinor: number;
  readonly absenceReductionMinor: number;
  readonly contributionBaseMinor: number;
  readonly cappedBaseMinor: number;
  readonly employee: {
    readonly pensionMinor: number;
    readonly disabilityMinor: number;
    readonly sicknessMinor: number;
    readonly socialTotalMinor: number;
    readonly healthMinor: number;
    readonly healthCapped: boolean;
    readonly ppkMinor: number;
  };
  readonly employer: {
    readonly pensionMinor: number;
    readonly disabilityMinor: number;
    readonly accidentMinor: number;
    readonly labourFundMinor: number;
    readonly fgspMinor: number;
    readonly ppkMinor: number;
    readonly totalMinor: number;
  };
  readonly kupMinor: number;
  readonly taxableBaseMinor: number;
  readonly exemptRevenueMinor: number;
  readonly pitAdvanceMinor: number;
  readonly flatTax: boolean;
  readonly deductionsMinor: number;
  readonly netMinor: number;
  /** Gross + employer contributions + employer PPK. */
  readonly employerCostMinor: number;
  /** Everything remitted to ZUS for this person (both sides + health). */
  readonly zusTotalMinor: number;
  readonly warnings: readonly string[];
}

function pct(amountMinor: number, bps: number): number {
  // Half-up to grosze, BigInt to avoid float drift on large bases.
  const value = (BigInt(Math.round(amountMinor)) * BigInt(bps) + 5000n) / 10000n;
  return Number(value);
}

function roundZloty(minor: number): number {
  return Math.floor((minor + 50) / 100) * 100;
}

export function calculatePayroll(input: PayrollInput): PayrollResult {
  const params = payrollParams(input.year);
  if (!params) {
    throw new Error(
      `Brak zweryfikowanych parametrów płacowych dla roku ${input.year} — SALDO nie zgaduje stawek ZUS/PIT. Obsługiwane lata: ${payrollYears().join(", ")}.`,
    );
  }
  if (input.contractKind === "b2b") {
    throw new Error(
      "Współpraca B2B jest poza listą płac — rozlicz ją fakturą zakupową, nie wynagrodzeniem.",
    );
  }
  const warnings: string[] = [];
  const r = params.ratesBps;
  const bonus = Math.max(0, input.bonusMinor ?? 0);
  const contractGross = Math.max(0, input.grossMinor) + bonus;

  // --- absence model (simplified, documented) ---
  const workingDays = Math.max(1, input.workingDaysInMonth ?? 21);
  const unpaidDays = Math.max(0, input.unpaidAbsenceDays ?? 0);
  const sickDays = Math.max(0, input.sickDays ?? 0);
  const dailyRate = contractGross / workingDays;
  const unpaidReduction = Math.round(dailyRate * unpaidDays);
  const sickReduction = Math.round(dailyRate * sickDays);
  // Wynagrodzenie chorobowe 80% of (gross − employee social 13,71%) / 30.
  const sickBase = contractGross - pct(contractGross, 1371);
  const sickPay = sickDays > 0
    ? Math.round((sickBase * 0.8 * sickDays) / 30)
    : 0;
  if (sickDays > 0) {
    warnings.push(
      "Wynagrodzenie chorobowe policzone modelem uproszczonym: 80% podstawy (brutto − 13,71%) / 30 × dni; bez średniej z 12 miesięcy i bez zasiłku ZUS.",
    );
  }
  const gross = Math.max(0, contractGross - unpaidReduction - sickReduction + sickPay);
  const absenceReduction = unpaidReduction + sickReduction;

  const isEmployment = input.contractKind === "employment";
  const isMandate = input.contractKind === "mandate";
  const studentExempt = isMandate && Boolean(input.studentUnder26);
  const healthOnly = isMandate && !studentExempt &&
    Boolean(input.otherTitleAtLeastMinimum);
  const socialApplies = isEmployment || (isMandate && !studentExempt && !healthOnly);
  const healthApplies = isEmployment || (isMandate && !studentExempt);

  // Social base excludes sick pay; health base is gross − employee social.
  const contributionBase = socialApplies ? Math.max(0, gross - sickPay) : 0;
  const ytdBase = Math.max(0, input.ytdContributionBaseMinor ?? 0);
  const capRemaining = Math.max(0, params.contributionCapMinor - ytdBase);
  const cappedBase = Math.min(contributionBase, capRemaining);
  if (socialApplies && cappedBase < contributionBase) {
    warnings.push(
      "Osiągnięto roczny limit podstawy składek emerytalno-rentowych (30-krotność) — składki emerytalna i rentowa liczone od podstawy ograniczonej limitem.",
    );
  }

  const sicknessApplies = isEmployment ||
    (isMandate && socialApplies && Boolean(input.voluntarySickness));
  const empPension = socialApplies ? pct(cappedBase, r.pensionEmployee) : 0;
  const empDisability = socialApplies ? pct(cappedBase, r.disabilityEmployee) : 0;
  const empSickness = sicknessApplies ? pct(contributionBase, r.sicknessEmployee) : 0;
  const empSocial = empPension + empDisability + empSickness;

  const accidentBps = input.accidentRateBps ?? r.accidentEmployerDefault;
  const erPension = socialApplies ? pct(cappedBase, r.pensionEmployer) : 0;
  const erDisability = socialApplies ? pct(cappedBase, r.disabilityEmployer) : 0;
  const erAccident = socialApplies ? pct(contributionBase, accidentBps) : 0;
  // FP/FS + FGŚP: employment (and mandate with social), base ≥ minimum
  // wage pro-rated is the payer's call — fundsExempt is explicit.
  const fundsApply = socialApplies && !input.fundsExempt &&
    contributionBase >= params.minimumWageMinor;
  if (socialApplies && !input.fundsExempt && contributionBase < params.minimumWageMinor) {
    warnings.push(
      "Podstawa poniżej płacy minimalnej — Fundusz Pracy i FGŚP nie naliczone; zweryfikuj zwolnienia (wiek, powrót z urlopu) i wymiar etatu.",
    );
  }
  const erLabour = fundsApply ? pct(contributionBase, r.labourFund) : 0;
  const erFgsp = fundsApply ? pct(contributionBase, r.fgsp) : 0;

  const ppkEmployeeBps = input.ppkEmployeeBps ?? 0;
  const ppkEmployerBps = input.ppkEmployerBps ?? 0;
  const ppkEmployee = isEmployment ? pct(gross, ppkEmployeeBps) : 0;
  const ppkEmployer = isEmployment ? pct(gross, ppkEmployerBps) : 0;
  if ((ppkEmployeeBps > 0 || ppkEmployerBps > 0) && !isEmployment) {
    warnings.push("PPK dotyczy umowy o pracę — wpłaty PPK pominięte dla umowy cywilnoprawnej.");
  }

  // --- KUP ---
  let kup = 0;
  if (isEmployment) {
    const kind = input.kupKind ?? "standard";
    const monthly = kind === "commuter"
      ? params.pit.kupCommuterMinor
      : kind === "none" ? 0 : params.pit.kupStandardMinor;
    const cap = kind === "commuter"
      ? params.pit.kupCommuterAnnualCapMinor
      : params.pit.kupAnnualCapMinor;
    kup = Math.min(monthly, Math.max(0, cap - (input.ytdKupMinor ?? 0)));
  }

  // Flat 12% ryczałt for small civil contracts ≤ 200 zł (art. 30 ust. 1
  // pkt 5a PIT), no KUP, unless same-employer employment (not modelled).
  const flatTax = !isEmployment && gross > 0 && gross <= 20_000;
  if (!isEmployment && !flatTax) {
    const baseForKup = Math.max(0, gross - empSocial);
    kup = input.creativeKup50
      ? Math.min(
          pct(baseForKup, 5000),
          Math.max(0, params.pit.creativeKupAnnualCapMinor - (input.ytdKupMinor ?? 0)),
        )
      : pct(baseForKup, 2000);
  }
  if (flatTax) kup = 0;

  // --- health, capped at the 2021-rules advance (art. 83 ust. 1) ---
  const healthBase = Math.max(0, gross - empSocial);
  let health = healthApplies ? pct(healthBase, r.health) : 0;
  let healthCapped = false;
  if (healthApplies && health > 0) {
    const oldBase = roundZloty(Math.max(0, healthBase - kup));
    // 2021-rules advance: 17% of the base minus the old 43,76 zł monthly
    // reduction (the 7,75% health deduction is not subtracted here —
    // verified against published cap examples: 1 000 zł gross → 60,45 zł).
    const oldAdvance = Math.max(0, pct(oldBase, 1700) - 4376);
    if (health > oldAdvance) {
      health = oldAdvance;
      healthCapped = true;
      warnings.push(
        "Składka zdrowotna ograniczona do zaliczki PIT wg zasad z 31.12.2021 r. (art. 83 ust. 1 ustawy zdrowotnej).",
      );
    }
  }

  // --- PIT advance ---
  // Employer PPK is taxable revenue of the employee (not a ZUS base).
  const revenue = gross + ppkEmployer;
  let exemptRevenue = 0;
  if (input.youthExemption && !flatTax) {
    const remaining = Math.max(
      0,
      params.pit.youthExemptionLimitMinor - (input.ytdExemptRevenueMinor ?? 0),
    );
    exemptRevenue = Math.min(revenue, remaining);
    if (exemptRevenue < revenue) {
      warnings.push(
        "Limit ulgi dla młodych (85 528 zł rocznie) wyczerpany — nadwyżka przychodu opodatkowana.",
      );
    }
  }
  const taxableRaw = Math.max(0, revenue - exemptRevenue - empSocial - kup);
  const taxableBase = flatTax ? gross : roundZloty(taxableRaw);
  let pitAdvance: number;
  if (flatTax) {
    pitAdvance = roundZloty(pct(gross, 1200));
  } else {
    const ytdTaxable = Math.max(0, input.ytdTaxableBaseMinor ?? 0);
    const belowThreshold = Math.min(
      taxableBase,
      Math.max(0, params.pit.thresholdMinor - ytdTaxable),
    );
    const aboveThreshold = taxableBase - belowThreshold;
    const tax = pct(belowThreshold, params.pit.lowerRateBps) +
      pct(aboveThreshold, params.pit.upperRateBps);
    const reduction = isEmployment
      ? Math.min(
          input.pit2ReductionMinor ?? 0,
          params.pit.monthlyReductionMinor,
        )
      : 0;
    pitAdvance = Math.max(0, roundZloty(tax - reduction));
    if (aboveThreshold > 0) {
      warnings.push(
        "Przekroczono próg 120 000 zł podstawy opodatkowania — nadwyżka opodatkowana stawką 32%.",
      );
    }
  }

  const deductions = Math.max(0, input.deductionsMinor ?? 0);
  const net = gross - empSocial - health - pitAdvance - ppkEmployee - deductions;
  const employerTotal = erPension + erDisability + erAccident + erLabour +
    erFgsp + ppkEmployer;
  const zusTotal = empSocial + health + erPension + erDisability +
    erAccident + erLabour + erFgsp;

  if (isEmployment && gross > 0 && gross < params.minimumWageMinor && unpaidDays === 0 && sickDays === 0) {
    warnings.push(
      "Wynagrodzenie poniżej płacy minimalnej dla pełnego etatu — zweryfikuj wymiar etatu i składniki wliczane do minimum.",
    );
  }

  return {
    year: input.year,
    contractKind: input.contractKind,
    grossMinor: gross,
    sickPayMinor: sickPay,
    absenceReductionMinor: absenceReduction,
    contributionBaseMinor: contributionBase,
    cappedBaseMinor: cappedBase,
    employee: {
      pensionMinor: empPension,
      disabilityMinor: empDisability,
      sicknessMinor: empSickness,
      socialTotalMinor: empSocial,
      healthMinor: health,
      healthCapped,
      ppkMinor: ppkEmployee,
    },
    employer: {
      pensionMinor: erPension,
      disabilityMinor: erDisability,
      accidentMinor: erAccident,
      labourFundMinor: erLabour,
      fgspMinor: erFgsp,
      ppkMinor: ppkEmployer,
      totalMinor: employerTotal,
    },
    kupMinor: kup,
    taxableBaseMinor: taxableBase,
    exemptRevenueMinor: exemptRevenue,
    pitAdvanceMinor: pitAdvance,
    flatTax,
    deductionsMinor: deductions,
    netMinor: net,
    employerCostMinor: gross + employerTotal,
    zusTotalMinor: zusTotal,
    warnings,
  };
}

/** Payroll posting lines (Wn/Ma) for an approved run total. */
export function payrollPostingLines(totals: {
  grossMinor: number;
  employerContributionsMinor: number;
  employerPpkMinor: number;
  netMinor: number;
  zusTotalMinor: number;
  pitAdvanceMinor: number;
  ppkTotalMinor: number;
  deductionsMinor?: number;
}): { accountCode: string; debitMinor: number; creditMinor: number }[] {
  const lines: { accountCode: string; debitMinor: number; creditMinor: number }[] = [];
  const push = (accountCode: string, debitMinor: number, creditMinor: number) => {
    if (debitMinor > 0 || creditMinor > 0) {
      lines.push({ accountCode, debitMinor, creditMinor });
    }
  };
  // Wn 404 Wynagrodzenia (brutto + PPK pracodawcy jako przychód pracownika
  // ujęty w koszcie), Wn 405 Ubezpieczenia społeczne (składki pracodawcy
  // bez PPK), Ma 230 pracownicy (netto), Ma 224 ZUS, Ma 223 PIT,
  // Ma 240 PPK do przekazania instytucji finansowej.
  push("404", totals.grossMinor + totals.employerPpkMinor, 0);
  push("405", totals.employerContributionsMinor, 0);
  push("230", 0, totals.netMinor);
  push("224", 0, totals.zusTotalMinor);
  push("223", 0, totals.pitAdvanceMinor);
  push("240", 0, totals.ppkTotalMinor + (totals.deductionsMinor ?? 0));
  return lines;
}

/**
 * SALDO TAX ENGINE — deterministic calculations and the FA XML parser.
 *
 * Every function here is pure arithmetic over explicit inputs and the
 * versioned rules in rules.ts. No LLM ever computes a tax amount. Each
 * result carries the rules used (id, version, legal source), the inputs
 * and their completeness, and warnings — it is an estimate for the
 * accountant to verify, never a tax declaration. Money is integer grosze;
 * tax bases and tax amounts are rounded to full złoty where art. 63 § 1
 * Ordynacji podatkowej so provides.
 */
import { addMonthsToPeriod, parsePeriod } from "./calendar.ts";
import {
  healthMinimumMinor,
  standingRule,
  taxYearRules,
  yearRule,
  type TaxRule,
  type TaxSettings,
  type ZusVariant,
} from "./rules.ts";

export const TAX_DISCLAIMER =
  "Szacunek SALDO Tax Engine do weryfikacji księgowej — to nie jest deklaracja podatkowa ani porada prawna.";

export interface CalculationLine {
  readonly label: string;
  readonly amountMinor: number | null;
  readonly note: string | null;
}

export interface CalculationEvidence {
  readonly kind: "sales-invoice" | "purchase-document" | "document" | "transaction";
  readonly id: string;
  readonly label: string;
  readonly evidenceId: string | null;
}

export interface TaxCalculation {
  readonly kind: "vat" | "pit" | "cit" | "zus";
  readonly period: string;
  /** Amount to pay in grosze; null when it cannot be determined honestly. */
  readonly amountMinor: number | null;
  readonly currency: "PLN";
  readonly estimate: true;
  readonly disclaimer: string;
  readonly completeness: {
    readonly complete: boolean;
    readonly inputs: readonly string[];
    readonly warnings: readonly string[];
  };
  readonly breakdown: readonly CalculationLine[];
  readonly rules: readonly TaxRule[];
  readonly evidence: readonly CalculationEvidence[];
  /** VAT only: excess input VAT to refund or carry forward, grosze. */
  readonly excessMinor?: number;
  /** ZUS only: effective variant and when the current relief ends. */
  readonly zusVariant?: ZusVariant;
  readonly preferenceEndDate?: string | null;
}

/** Round to full złoty: <50 gr down, ≥50 gr up (art. 63 § 1 Ordynacji). */
export function roundToFullZloty(minor: number): number {
  const sign = minor < 0 ? -1 : 1;
  const abs = Math.abs(minor);
  const rounded = Math.floor(abs / 100) + (abs % 100 >= 50 ? 1 : 0);
  return sign * rounded * 100;
}

/** amount × bps / 10000, rounded half away from zero, exact via BigInt. */
export function applyRateBps(amountMinor: number, rateBps: number): number {
  const numerator = BigInt(amountMinor) * BigInt(rateBps);
  const denominator = 10_000n;
  const sign = numerator < 0n ? -1n : 1n;
  const abs = numerator < 0n ? -numerator : numerator;
  const rounded = (abs * 2n + denominator) / (denominator * 2n);
  return Number(sign * rounded);
}

function base(
  kind: TaxCalculation["kind"],
  period: string,
): Pick<TaxCalculation, "kind" | "period" | "currency" | "estimate" | "disclaimer"> {
  return { kind, period, currency: "PLN", estimate: true, disclaimer: TAX_DISCLAIMER };
}

function unsupportedYear(
  kind: TaxCalculation["kind"],
  period: string,
  year: number,
): TaxCalculation {
  return {
    ...base(kind, period),
    amountMinor: null,
    completeness: {
      complete: false,
      inputs: [],
      warnings: [
        `Brak zweryfikowanych reguł podatkowych dla roku ${year} — SALDO nie zgaduje stawek ani podstaw.`,
      ],
    },
    breakdown: [],
    rules: [],
    evidence: [],
  };
}

/* ------------------------------- VAT ---------------------------------- */

export interface VatSalesItem {
  readonly invoiceId: string;
  readonly number: string;
  readonly netMinor: number;
  readonly vatMinor: number;
  readonly status: string;
}

export interface VatPurchaseItem {
  readonly documentId: string;
  readonly evidenceId: string;
  readonly invoiceNumber: string | null;
  readonly sellerName: string | null;
  readonly netMinor: number;
  readonly vatMinor: number;
  readonly grossMinor: number;
}

export function calculateVat(input: {
  period: string;
  sales: readonly VatSalesItem[];
  purchases: readonly VatPurchaseItem[];
  /** Documents in the period that may be purchases but have no extraction. */
  unextractedDocuments: readonly { id: string; evidenceId: string }[];
  settingsConfigured: boolean;
}): TaxCalculation {
  const range = parsePeriod(input.period);
  const year = range?.year ?? Number(input.period.slice(0, 4));
  const outputVat = input.sales.reduce((sum, s) => sum + s.vatMinor, 0);
  const outputNet = input.sales.reduce((sum, s) => sum + s.netMinor, 0);
  const inputVat = input.purchases.reduce((sum, p) => sum + p.vatMinor, 0);
  const inputNet = input.purchases.reduce((sum, p) => sum + p.netMinor, 0);
  const difference = outputVat - inputVat;
  const payable = roundToFullZloty(Math.max(0, difference));
  const excess = roundToFullZloty(Math.max(0, -difference));

  const warnings: string[] = [];
  if (input.unextractedDocuments.length > 0) {
    warnings.push(
      `${input.unextractedDocuments.length} dokument(ów) z okresu nie ma ekstrakcji danych zakupowych — VAT naliczony może być wyższy, a kwota do zapłaty niższa. SALDO nie zgaduje brakujących kwot.`,
    );
  }
  if (input.sales.some((s) => s.status === "needs_reconciliation")) {
    warnings.push(
      "Co najmniej jedna faktura sprzedażowa ma niejednoznaczny status w KSeF (needs_reconciliation) — jej VAT ujęto w szacunku do czasu uzgodnienia.",
    );
  }
  if (!input.settingsConfigured) {
    warnings.push(
      "Ustawienia podatkowe nie zostały potwierdzone — przyjęto rozliczenie miesięczne czynnego podatnika VAT.",
    );
  }
  warnings.push(
    "Okres ujęcia faktur zakupowych przyjęto według daty sprzedaży/wystawienia z XML; prawo do odliczenia i jego termin wymagają weryfikacji księgowej (m.in. proporcja, korekty, samochody).",
  );

  const rules = [standingRule("pl.vat.jpk-deadline"), standingRule("pl.rounding")];
  return {
    ...base("vat", input.period),
    amountMinor: payable,
    excessMinor: excess,
    completeness: {
      complete: input.unextractedDocuments.length === 0 && input.settingsConfigured,
      inputs: [
        `Faktury sprzedażowe okresu: ${input.sales.length} (netto ${outputNet} gr)`,
        `Faktury zakupowe z ekstrakcją FA XML: ${input.purchases.length} (netto ${inputNet} gr)`,
        `Dokumenty bez ekstrakcji: ${input.unextractedDocuments.length}`,
      ],
      warnings,
    },
    breakdown: [
      { label: "VAT należny (sprzedaż)", amountMinor: outputVat, note: null },
      { label: "VAT naliczony (zakupy z ekstrakcją)", amountMinor: inputVat, note: null },
      {
        label: difference >= 0 ? "VAT do zapłaty (przed zaokrągleniem)" : "Nadwyżka VAT naliczonego (przed zaokrągleniem)",
        amountMinor: Math.abs(difference),
        note: null,
      },
      {
        label: difference >= 0 ? "VAT do zapłaty (pełne złote)" : "Do zwrotu lub przeniesienia na następny okres (pełne złote)",
        amountMinor: difference >= 0 ? payable : excess,
        note: "Zaokrąglenie art. 63 § 1 Ordynacji podatkowej",
      },
    ],
    rules,
    evidence: [
      ...input.sales.map((s) => ({
        kind: "sales-invoice" as const,
        id: s.invoiceId,
        label: `Faktura ${s.number}`,
        evidenceId: null,
      })),
      ...input.purchases.map((p) => ({
        kind: "purchase-document" as const,
        id: p.documentId,
        label: `Zakup ${p.invoiceNumber ?? p.evidenceId}${p.sellerName ? ` (${p.sellerName})` : ""}`,
        evidenceId: p.evidenceId,
      })),
      ...input.unextractedDocuments.map((d) => ({
        kind: "document" as const,
        id: d.id,
        label: "Dokument bez ekstrakcji",
        evidenceId: d.evidenceId,
      })),
    ],
  };
}

/* --------------------------- PIT / ryczałt ----------------------------- */

export interface IncomeData {
  /** Net revenue from sales invoices, cumulative in the tax year. */
  readonly revenueYtdMinor: number;
  /** Revenue in the period itself (ryczałt is taxed per period). */
  readonly revenuePeriodMinor: number;
  /** Documented costs (purchase net) cumulative in the tax year. */
  readonly documentedCostsYtdMinor: number;
  /** Bank outflows treated as potential costs, cumulative. */
  readonly bankCostsYtdMinor: number;
  /** Tax depreciation write-offs cumulative in the tax year. */
  readonly depreciationYtdMinor?: number;
  readonly unextractedDocuments: number;
  readonly unmatchedInflowsMinor: number;
  readonly salesCount: number;
  readonly purchaseCount: number;
}

function incomeWarnings(data: IncomeData): string[] {
  const warnings: string[] = [];
  if (data.unextractedDocuments > 0) {
    warnings.push(
      `${data.unextractedDocuments} dokument(ów) bez ekstrakcji — koszty mogą być niekompletne.`,
    );
  }
  if (data.bankCostsYtdMinor > 0) {
    warnings.push(
      "Część kosztów pochodzi z obciążeń bankowych bez dokumentu zakupowego (kwoty brutto) — księgowa weryfikacja, czy są kosztami uzyskania przychodu, jest konieczna.",
    );
  }
  if (data.unmatchedInflowsMinor > 0) {
    warnings.push(
      "Występują wpływy bankowe bez dopasowania do faktury — nie ujęto ich jako przychodu.",
    );
  }
  warnings.push(
    "Amortyzacja podatkowa pochodzi z ewidencji środków trwałych SALDO; nie uwzględniono m.in. strat z lat ubiegłych, odliczeń składek społecznych ani ulg.",
  );
  return warnings;
}

export function calculatePit(input: {
  period: string;
  settings: TaxSettings;
  data: IncomeData;
  /** Advances already paid this year, when known; null = unknown. */
  priorAdvancesMinor: number | null;
  evidence: readonly CalculationEvidence[];
}): TaxCalculation {
  const range = parsePeriod(input.period);
  if (!range) return unsupportedYear("pit", input.period, Number(input.period.slice(0, 4)));
  const yearRules = taxYearRules(range.year);
  if (!yearRules) return unsupportedYear("pit", input.period, range.year);
  const { settings, data } = input;
  const warnings = incomeWarnings(data);
  if (!settings.configured) {
    warnings.unshift("Ustawienia podatkowe nie zostały potwierdzone przez użytkownika.");
  }

  if (settings.incomeTaxForm === "ryczalt") {
    const rate = settings.ryczaltRateBps;
    const rule = yearRule(range.year, "pl.ryczalt.rates");
    if (rate === null || !yearRules.ryczalt.ratesBps.includes(rate)) {
      return {
        ...base("pit", input.period),
        amountMinor: null,
        completeness: {
          complete: false,
          inputs: [`Przychód okresu: ${data.revenuePeriodMinor} gr`],
          warnings: [
            "Nie wybrano stawki ryczałtu w ustawieniach podatkowych — SALDO nie klasyfikuje działalności i nie zgaduje stawki.",
            ...warnings,
          ],
        },
        breakdown: [
          { label: "Przychód okresu", amountMinor: data.revenuePeriodMinor, note: null },
        ],
        rules: rule ? [rule, standingRule("pl.rounding")] : [standingRule("pl.rounding")],
        evidence: input.evidence,
      };
    }
    if (
      rate === 850 &&
      data.revenueYtdMinor > yearRules.ryczalt.reducedRateThresholdMinor
    ) {
      warnings.push(
        "Przychód narastająco przekroczył 100 000 zł — dla wybranych rodzajów przychodów nadwyżka podlega stawce 12,5% zamiast 8,5%; szacunek używa jednej stawki z ustawień.",
      );
    }
    const taxBase = roundToFullZloty(Math.max(0, data.revenuePeriodMinor));
    const tax = roundToFullZloty(applyRateBps(taxBase, rate));
    return {
      ...base("pit", input.period),
      amountMinor: tax,
      completeness: {
        complete: settings.configured && data.unextractedDocuments === 0,
        inputs: [
          `Przychód okresu z faktur: ${data.revenuePeriodMinor} gr (${data.salesCount} faktur w roku)`,
          `Stawka ryczałtu z ustawień: ${rate / 100}%`,
        ],
        warnings,
      },
      breakdown: [
        { label: "Przychód okresu", amountMinor: data.revenuePeriodMinor, note: null },
        { label: "Podstawa opodatkowania (pełne złote)", amountMinor: taxBase, note: null },
        { label: `Ryczałt ${rate / 100}%`, amountMinor: tax, note: null },
      ],
      rules: [...(rule ? [rule] : []), standingRule("pl.rounding")],
      evidence: input.evidence,
    };
  }

  const incomeYtd =
    data.revenueYtdMinor - data.documentedCostsYtdMinor - data.bankCostsYtdMinor -
    (data.depreciationYtdMinor ?? 0);
  const taxBase = roundToFullZloty(Math.max(0, incomeYtd));
  const breakdown: CalculationLine[] = [
    { label: "Przychód narastająco (faktury)", amountMinor: data.revenueYtdMinor, note: null },
    { label: "Koszty udokumentowane (zakupy netto)", amountMinor: data.documentedCostsYtdMinor, note: null },
    { label: "Koszty z obciążeń bankowych (brutto)", amountMinor: data.bankCostsYtdMinor, note: null },
    { label: "Amortyzacja podatkowa narastająco", amountMinor: data.depreciationYtdMinor ?? 0, note: null },
    { label: "Dochód narastająco", amountMinor: incomeYtd, note: null },
    { label: "Podstawa opodatkowania (pełne złote)", amountMinor: taxBase, note: null },
  ];

  let cumulativeTax: number;
  let rule: TaxRule | null;
  if (settings.incomeTaxForm === "pit-flat") {
    rule = yearRule(range.year, "pl.pit.flat");
    cumulativeTax = roundToFullZloty(
      applyRateBps(taxBase, yearRules.pit.flatRateBps),
    );
    breakdown.push({
      label: "Podatek liniowy 19% narastająco",
      amountMinor: cumulativeTax,
      note: null,
    });
  } else {
    rule = yearRule(range.year, "pl.pit.scale");
    const { scaleThresholdMinor, scaleLowerRateBps, scaleUpperRateBps } =
      yearRules.pit;
    // Kwota zmniejszająca podatek proporcjonalnie do miesięcy okresu
    // zaliczkowego (300 zł za miesiąc), nie więcej niż podatek przed nią.
    const months = Math.max(1, Math.min(12, range.monthsElapsed));
    const reduction = Math.round(
      (yearRules.pit.taxReducingAmountMinor * months) / 12,
    );
    let taxBeforeReduction: number;
    if (taxBase <= scaleThresholdMinor) {
      taxBeforeReduction = applyRateBps(taxBase, scaleLowerRateBps);
      breakdown.push({
        label: "Podatek 12% podstawy",
        amountMinor: taxBeforeReduction,
        note: null,
      });
    } else {
      const lowerPart = applyRateBps(scaleThresholdMinor, scaleLowerRateBps);
      const upperPart = applyRateBps(
        taxBase - scaleThresholdMinor,
        scaleUpperRateBps,
      );
      taxBeforeReduction = lowerPart + upperPart;
      breakdown.push(
        { label: "Podatek od progu 120 000 zł (12%)", amountMinor: lowerPart, note: null },
        { label: "Podatek 32% od nadwyżki ponad próg", amountMinor: upperPart, note: null },
      );
    }
    breakdown.push({
      label: `Kwota zmniejszająca podatek (${months}/12 z 3 600 zł)`,
      amountMinor: Math.min(reduction, taxBeforeReduction),
      note: "Kwota wolna 30 000 zł odpowiada pełnej kwocie zmniejszającej 3 600 zł",
    });
    cumulativeTax = roundToFullZloty(
      Math.max(0, taxBeforeReduction - reduction),
    );
    breakdown.push({
      label: "Podatek według skali narastająco",
      amountMinor: cumulativeTax,
      note: null,
    });
  }

  const prior = input.priorAdvancesMinor ?? 0;
  if (input.priorAdvancesMinor === null) {
    warnings.push(
      "SALDO nie zna zaliczek już wpłaconych w tym roku — kwota to podatek narastająco, od którego należy odjąć wpłacone zaliczki.",
    );
  } else {
    breakdown.push({
      label: "Zaliczki wpłacone wcześniej w roku",
      amountMinor: prior,
      note: null,
    });
  }
  const amount = Math.max(0, cumulativeTax - prior);
  breakdown.push({
    label: "Zaliczka za okres (szacunek)",
    amountMinor: amount,
    note: null,
  });

  return {
    ...base("pit", input.period),
    amountMinor: amount,
    completeness: {
      complete:
        settings.configured &&
        data.unextractedDocuments === 0 &&
        input.priorAdvancesMinor !== null,
      inputs: [
        `Faktury sprzedażowe w roku: ${data.salesCount}`,
        `Faktury zakupowe z ekstrakcją w roku: ${data.purchaseCount}`,
        `Dokumenty bez ekstrakcji: ${data.unextractedDocuments}`,
      ],
      warnings,
    },
    breakdown,
    rules: [...(rule ? [rule] : []), standingRule("pl.rounding")],
    evidence: input.evidence,
  };
}

/* -------------------------------- CIT ---------------------------------- */

export function calculateCit(input: {
  period: string;
  settings: TaxSettings;
  data: IncomeData;
  priorAdvancesMinor: number | null;
  evidence: readonly CalculationEvidence[];
}): TaxCalculation {
  const range = parsePeriod(input.period);
  if (!range) return unsupportedYear("cit", input.period, Number(input.period.slice(0, 4)));
  const yearRules = taxYearRules(range.year);
  if (!yearRules) return unsupportedYear("cit", input.period, range.year);
  const { settings, data } = input;
  const warnings = incomeWarnings(data);
  if (!settings.configured) {
    warnings.unshift("Ustawienia podatkowe nie zostały potwierdzone przez użytkownika.");
  }

  const incomeYtd =
    data.revenueYtdMinor - data.documentedCostsYtdMinor - data.bankCostsYtdMinor -
    (data.depreciationYtdMinor ?? 0);
  const taxBase = roundToFullZloty(Math.max(0, incomeYtd));
  const reduced = settings.citSmallTaxpayer;
  const rate = reduced
    ? yearRules.cit.reducedRateBps
    : yearRules.cit.standardRateBps;
  if (reduced) {
    const revenueLimit = yearRules.cit.reducedRateRevenueLimitMinor;
    if (revenueLimit === null) {
      warnings.push(
        `Stawka 9% wymaga statusu małego podatnika albo rozpoczynania działalności i dochodów innych niż zyski kapitałowe; limit przychodów roku ${range.year} dla stawki 9% nie został jeszcze ogłoszony (kurs NBP z pierwszego dnia roboczego roku) — SALDO nie potwierdza limitu ani nie ekstrapoluje kwoty z poprzedniego roku, status potwierdza użytkownik.`,
      );
    } else {
      warnings.push(
        `Stawka 9% wymaga statusu małego podatnika albo rozpoczynania działalności, dochodów innych niż zyski kapitałowe oraz przychodów roku do ${revenueLimit / 100} zł — status potwierdza użytkownik.`,
      );
      if (data.revenueYtdMinor > revenueLimit) {
        warnings.push(
          "Przychód narastająco przekroczył limit dla stawki 9% — od kolejnego miesiąca może obowiązywać stawka 19%; szacunek wymaga weryfikacji.",
        );
      }
    }
  }
  const cumulativeTax = roundToFullZloty(applyRateBps(taxBase, rate));
  const prior = input.priorAdvancesMinor ?? 0;
  if (input.priorAdvancesMinor === null) {
    warnings.push(
      "SALDO nie zna zaliczek CIT już wpłaconych w tym roku — kwota to podatek narastająco, od którego należy odjąć wpłacone zaliczki.",
    );
  }
  const amount = Math.max(0, cumulativeTax - prior);
  const rule = yearRule(range.year, "pl.cit.rates");
  return {
    ...base("cit", input.period),
    amountMinor: amount,
    completeness: {
      complete:
        settings.configured &&
        data.unextractedDocuments === 0 &&
        input.priorAdvancesMinor !== null,
      inputs: [
        `Faktury sprzedażowe w roku: ${data.salesCount}`,
        `Faktury zakupowe z ekstrakcją w roku: ${data.purchaseCount}`,
        `Stawka CIT: ${rate / 100}%${reduced ? " (mały podatnik / start działalności wg ustawień)" : ""}`,
      ],
      warnings,
    },
    breakdown: [
      { label: "Przychód narastająco (faktury)", amountMinor: data.revenueYtdMinor, note: null },
      { label: "Koszty udokumentowane (zakupy netto)", amountMinor: data.documentedCostsYtdMinor, note: null },
      { label: "Koszty z obciążeń bankowych (brutto)", amountMinor: data.bankCostsYtdMinor, note: null },
      { label: "Amortyzacja podatkowa narastająco", amountMinor: data.depreciationYtdMinor ?? 0, note: null },
      { label: "Dochód narastająco", amountMinor: incomeYtd, note: null },
      { label: "Podstawa opodatkowania (pełne złote)", amountMinor: taxBase, note: null },
      { label: `Podatek CIT ${rate / 100}% narastająco`, amountMinor: cumulativeTax, note: null },
      ...(input.priorAdvancesMinor !== null
        ? [{ label: "Zaliczki wpłacone wcześniej w roku", amountMinor: prior, note: null }]
        : []),
      { label: "Zaliczka za okres (szacunek)", amountMinor: amount, note: null },
    ],
    rules: [...(rule ? [rule] : []), standingRule("pl.rounding")],
    evidence: input.evidence,
  };
}

/* -------------------------------- ZUS ---------------------------------- */

/**
 * Relief timeline from the business start date. Ulga na start covers the
 * start month plus 6 full calendar months counted from the month after a
 * mid-month start (starting on the 1st counts that month as the first);
 * preferential contributions then run for the next 24 months.
 */
export function zusReliefTimeline(businessStartDate: string | null): {
  startupReliefEndMonth: string | null;
  preferentialEndMonth: string | null;
} {
  if (!businessStartDate) {
    return { startupReliefEndMonth: null, preferentialEndMonth: null };
  }
  const startMonth = businessStartDate.slice(0, 7);
  const startsOnFirst = businessStartDate.slice(8, 10) === "01";
  const startupReliefEndMonth = addMonthsToPeriod(
    startMonth,
    startsOnFirst ? 5 : 6,
  );
  const preferentialEndMonth = addMonthsToPeriod(startupReliefEndMonth, 24);
  return { startupReliefEndMonth, preferentialEndMonth };
}

export function effectiveZusVariant(
  settings: TaxSettings,
  periodMonth: string,
): { variant: ZusVariant; preferenceEndDate: string | null; warnings: string[] } {
  const warnings: string[] = [];
  const timeline = zusReliefTimeline(settings.businessStartDate);
  if (settings.zusVariant === "not-applicable") {
    return { variant: "not-applicable", preferenceEndDate: null, warnings };
  }
  if (!settings.businessStartDate) {
    if (settings.zusVariant !== "full") {
      warnings.push(
        "Brak daty rozpoczęcia działalności — SALDO nie może wyznaczyć końca ulgi/preferencji ZUS.",
      );
    }
    return { variant: settings.zusVariant, preferenceEndDate: null, warnings };
  }
  const { startupReliefEndMonth, preferentialEndMonth } = timeline;
  if (
    settings.zusVariant === "startup-relief" &&
    startupReliefEndMonth &&
    periodMonth > startupReliefEndMonth
  ) {
    warnings.push(
      `Ulga na start skończyła się z końcem ${startupReliefEndMonth} — dla okresu ${periodMonth} przyjęto składki preferencyjne.`,
    );
    return {
      variant:
        preferentialEndMonth && periodMonth > preferentialEndMonth
          ? "full"
          : "preferential",
      preferenceEndDate: preferentialEndMonth
        ? (parsePeriod(preferentialEndMonth)?.endDate ?? null)
        : null,
      warnings,
    };
  }
  if (
    settings.zusVariant === "preferential" &&
    preferentialEndMonth &&
    periodMonth > preferentialEndMonth
  ) {
    warnings.push(
      `Składki preferencyjne skończyły się z końcem ${preferentialEndMonth} — dla okresu ${periodMonth} przyjęto pełny ZUS.`,
    );
    return { variant: "full", preferenceEndDate: null, warnings };
  }
  const endMonth =
    settings.zusVariant === "startup-relief"
      ? startupReliefEndMonth
      : settings.zusVariant === "preferential"
        ? preferentialEndMonth
        : null;
  return {
    variant: settings.zusVariant,
    preferenceEndDate: endMonth ? (parsePeriod(endMonth)?.endDate ?? null) : null,
    warnings,
  };
}

export function calculateZus(input: {
  /** Contribution month YYYY-MM. */
  period: string;
  settings: TaxSettings;
  /** Income of the previous month (scale/flat health base), grosze. */
  previousMonthIncomeMinor: number | null;
  /** Revenue cumulative in the calendar year through the period (ryczałt). */
  revenueYtdMinor: number | null;
  dataWarnings: readonly string[];
}): TaxCalculation {
  const range = parsePeriod(input.period);
  if (!range || range.period.length !== 7) {
    return unsupportedYear("zus", input.period, Number(input.period.slice(0, 4)));
  }
  const yearRules = taxYearRules(range.year);
  if (!yearRules) return unsupportedYear("zus", input.period, range.year);
  const { settings } = input;
  const warnings: string[] = [...input.dataWarnings];
  if (!settings.configured) {
    warnings.unshift("Ustawienia podatkowe nie zostały potwierdzone przez użytkownika.");
  }
  const effective = effectiveZusVariant(settings, input.period);
  warnings.push(...effective.warnings);
  const variant = effective.variant;

  if (variant === "not-applicable") {
    return {
      ...base("zus", input.period),
      amountMinor: null,
      zusVariant: variant,
      preferenceEndDate: null,
      completeness: {
        complete: false,
        inputs: [],
        warnings: [
          "Składki własne przedsiębiorcy nie dotyczą tego rodzaju organizacji; składek pracowniczych SALDO nie szacuje bez list płac.",
          ...warnings,
        ],
      },
      breakdown: [],
      rules: [standingRule("pl.zus.deadline")],
      evidence: [],
    };
  }

  const breakdown: CalculationLine[] = [];
  let socialTotal = 0;
  if (variant === "startup-relief") {
    breakdown.push({
      label: "Składki społeczne (ulga na start)",
      amountMinor: 0,
      note: "Ulga nie obejmuje składki zdrowotnej",
    });
  } else {
    const baseMinor =
      variant === "preferential"
        ? yearRules.zus.preferentialSocialBaseMinor
        : yearRules.zus.fullSocialBaseMinor;
    const rates = yearRules.zus.componentRatesBps;
    const components: { label: string; rateBps: number }[] = [
      { label: "Emerytalna 19,52%", rateBps: rates.pension },
      { label: "Rentowa 8%", rateBps: rates.disability },
      { label: "Wypadkowa 1,67%", rateBps: rates.accident },
    ];
    if (settings.zusSicknessInsurance) {
      components.push({ label: "Chorobowa 2,45% (dobrowolna)", rateBps: rates.sickness });
    }
    if (variant === "full") {
      components.push({ label: "Fundusz Pracy / Solidarnościowy 2,45%", rateBps: rates.labourFund });
    }
    breakdown.push({
      label: `Podstawa składek społecznych (${variant === "preferential" ? "preferencyjna" : "pełna"})`,
      amountMinor: baseMinor,
      note: null,
    });
    for (const component of components) {
      const amount = applyRateBps(baseMinor, component.rateBps);
      socialTotal += amount;
      breakdown.push({ label: component.label, amountMinor: amount, note: null });
    }
    breakdown.push({
      label: "Składki społeczne razem",
      amountMinor: socialTotal,
      note: settings.zusSicknessInsurance
        ? null
        : "Bez dobrowolnego ubezpieczenia chorobowego",
    });
  }

  // Health contribution.
  let health: number | null = null;
  if (settings.incomeTaxForm === "ryczalt") {
    const revenue = input.revenueYtdMinor;
    const [tier1, tier2] = yearRules.zus.health.ryczaltTierThresholdsMinor;
    const amounts = yearRules.zus.health.ryczaltTierAmountsMinor;
    if (amounts === null) {
      warnings.push(
        `Kwoty składki zdrowotnej ryczałtu na rok ${range.year} nie zostały jeszcze ogłoszone (obwieszczenie GUS o przeciętnym wynagrodzeniu za IV kwartał ${range.year - 1} r.) — SALDO nie ekstrapoluje kwot z poprzedniego roku, składka zdrowotna pozostaje jawna luka.`,
      );
      health = null;
    } else if (revenue === null) {
      warnings.push(
        "Brak przychodu narastająco — przyjęto najniższy próg składki zdrowotnej ryczałtu.",
      );
      health = amounts[0];
    } else if (revenue <= tier1) {
      health = amounts[0];
    } else if (revenue <= tier2) {
      health = amounts[1];
    } else {
      health = amounts[2];
    }
    breakdown.push({
      label: "Składka zdrowotna (ryczałt, próg przychodu)",
      amountMinor: health,
      note:
        amounts === null
          ? "Kwoty na ten rok jeszcze nieogłoszone — jawny brak reguł"
          : revenue === null
            ? "Próg niezweryfikowany"
            : `Przychód narastająco ${revenue} gr`,
    });
  } else {
    const minimum = healthMinimumMinor(input.period);
    if (minimum === null) {
      warnings.push(
        `Brak zweryfikowanej minimalnej składki zdrowotnej dla okresu ${input.period}.`,
      );
    }
    const rateBps =
      settings.incomeTaxForm === "pit-flat"
        ? yearRules.zus.health.flatRateBps
        : yearRules.zus.health.scaleRateBps;
    const income = input.previousMonthIncomeMinor;
    if (income === null) {
      warnings.push(
        "Brak dochodu z poprzedniego miesiąca — przyjęto minimalną składkę zdrowotną.",
      );
      health = minimum;
    } else {
      const fromIncome = applyRateBps(Math.max(0, income), rateBps);
      health = minimum === null ? fromIncome : Math.max(fromIncome, minimum);
      breakdown.push({
        label: "Dochód z poprzedniego miesiąca (podstawa zdrowotnej)",
        amountMinor: income,
        note: "Bez pomniejszenia o zapłacone składki społeczne — SALDO nie zna ich podziału",
      });
    }
    breakdown.push({
      label: `Składka zdrowotna (${rateBps / 100}%${minimum !== null ? `, min. ${minimum} gr` : ""})`,
      amountMinor: health,
      note: null,
    });
  }

  const total = health === null ? null : socialTotal + health;
  breakdown.push({
    label: "ZUS razem za okres (szacunek)",
    amountMinor: total,
    note: settings.zusEmployer
      ? "Tylko składki własne; bez składek za ubezpieczonych"
      : null,
  });

  const socialRule = yearRule(range.year, "pl.zus.social");
  const healthRule = yearRule(range.year, "pl.zus.health");
  return {
    ...base("zus", input.period),
    amountMinor: total,
    zusVariant: variant,
    preferenceEndDate: effective.preferenceEndDate,
    completeness: {
      complete:
        settings.configured &&
        input.dataWarnings.length === 0 &&
        (settings.incomeTaxForm === "ryczalt"
          ? input.revenueYtdMinor !== null
          : input.previousMonthIncomeMinor !== null),
      inputs: [
        `Wariant ZUS: ${variant}`,
        `Forma opodatkowania: ${settings.incomeTaxForm}`,
        input.previousMonthIncomeMinor !== null
          ? `Dochód poprzedniego miesiąca: ${input.previousMonthIncomeMinor} gr`
          : "Dochód poprzedniego miesiąca: brak danych",
        input.revenueYtdMinor !== null
          ? `Przychód narastająco: ${input.revenueYtdMinor} gr`
          : "Przychód narastająco: brak danych",
      ],
      warnings,
    },
    breakdown,
    rules: [
      ...(socialRule ? [socialRule] : []),
      ...(healthRule ? [healthRule] : []),
      standingRule("pl.zus.reliefs"),
    ],
    evidence: [],
  };
}

/* ------------------------- FA XML purchase parser ---------------------- */

export const FA_PARSER_VERSION = "fa-xml-2";

export interface PurchaseInvoiceExtraction {
  readonly sellerName: string | null;
  readonly sellerNip: string | null;
  readonly buyerName: string | null;
  readonly buyerNip: string | null;
  readonly invoiceNumber: string | null;
  readonly issueDate: string | null;
  readonly saleDate: string | null;
  /** Platnosc/TerminPlatnosci/Termin; null when the invoice omits it. */
  readonly paymentDueDate: string | null;
  readonly currency: string | null;
  readonly netMinor: number;
  readonly vatMinor: number;
  readonly grossMinor: number;
  /** Per-field summary amounts as found (P_13_x / P_14_x), grosze. */
  readonly vatBreakdown: Readonly<Record<string, number>>;
  /** RodzajFaktury: VAT/ZAL/ROZ or KOR/KOR_ZAL/KOR_ROZ. */
  readonly invoiceKind: string | null;
  readonly isCorrection: boolean;
  readonly correctionReason: string | null;
  readonly correctionType: number | null;
  readonly correctedInvoiceNumber: string | null;
  readonly correctedIssueDate: string | null;
  readonly correctedKsefNumber: string | null;
  /** Number of DaneFaKorygowanej entries (>1 = collective correction). */
  readonly correctedCount: number;
  /** Full transaction value from FaWiersz (ROZ); null when no lines. */
  readonly fullNetMinor: number | null;
  readonly fullVatMinor: number | null;
  readonly fullGrossMinor: number | null;
}

export type FaParseResult =
  | { readonly ok: true; readonly value: PurchaseInvoiceExtraction }
  | { readonly ok: false; readonly error: string };

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCodePoint(Number(code)),
    )
    .replace(/&amp;/g, "&");
}

function tagText(xml: string, name: string): string | null {
  const match = xml.match(
    new RegExp(
      `<(?:[A-Za-z0-9_]+:)?${name}(?:\\s[^>]*)?>([^<]*)</(?:[A-Za-z0-9_]+:)?${name}>`,
    ),
  );
  return match ? decodeXmlEntities(match[1]).trim() : null;
}

function sectionText(xml: string, name: string): string | null {
  const match = xml.match(
    new RegExp(
      `<(?:[A-Za-z0-9_]+:)?${name}(?:\\s[^>]*)?>[\\s\\S]*?</(?:[A-Za-z0-9_]+:)?${name}>`,
    ),
  );
  return match ? match[0] : null;
}

/** Decimal amount string ("1234.56", "-50,00") → grosze, exact. */
export function parseDecimalMinor(raw: string): number | null {
  const match = /^(-?)(\d{1,12})(?:[.,](\d{1,2}))?$/.exec(raw.trim());
  if (!match) return null;
  const minor =
    Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  return match[1] === "-" ? -minor : minor;
}

/**
 * Parse a purchase invoice in the FA(2)/FA(3) logical structure.
 * Namespace-tolerant, reads only well-known elements: Podmiot1 (seller),
 * Podmiot2 (buyer), P_1/P_6 dates, P_2 number, KodWaluty, the P_13_x /
 * P_14_x rate summaries and P_15 gross. Amounts must reconcile
 * (net + VAT = gross within 2 grosze) or the extraction fails honestly
 * instead of storing guessed numbers.
 */
export function parseFaPurchaseInvoice(xml: string): FaParseResult {
  if (!/<(?:[A-Za-z0-9_]+:)?Faktura[\s>]/.test(xml)) {
    return { ok: false, error: "Dokument XML nie jest fakturą FA (brak elementu Faktura)." };
  }
  const podmiot1 = sectionText(xml, "Podmiot1");
  const podmiot2 = sectionText(xml, "Podmiot2");
  const fa = sectionText(xml, "Fa") ?? xml;

  const sellerName = podmiot1 ? tagText(podmiot1, "Nazwa") : null;
  const sellerNipRaw = podmiot1 ? tagText(podmiot1, "NIP") : null;
  const buyerName = podmiot2 ? tagText(podmiot2, "Nazwa") : null;
  const buyerNipRaw = podmiot2 ? tagText(podmiot2, "NIP") : null;
  const normalizeNip = (value: string | null) =>
    value ? value.replace(/[\s-]/g, "") : null;

  const issueDate = tagText(fa, "P_1");
  const saleDate = tagText(fa, "P_6");
  const invoiceNumber = tagText(fa, "P_2");
  const currency = tagText(fa, "KodWaluty");
  const grossRaw = tagText(fa, "P_15");
  const grossMinor = grossRaw !== null ? parseDecimalMinor(grossRaw) : null;
  if (grossMinor === null) {
    return { ok: false, error: "Faktura FA bez poprawnej kwoty brutto P_15." };
  }

  const vatBreakdown: Record<string, number> = {};
  let netMinor: number | null = null;
  let vatMinor: number | null = null;
  const summaryPattern =
    /<(?:[A-Za-z0-9_]+:)?(P_1[34]_\d+(?:_\d+)?)>([^<]*)<\/(?:[A-Za-z0-9_]+:)?\1>/g;
  for (const match of fa.matchAll(summaryPattern)) {
    const amount = parseDecimalMinor(match[2]);
    if (amount === null) continue;
    vatBreakdown[match[1]] = amount;
    if (match[1].startsWith("P_13_")) netMinor = (netMinor ?? 0) + amount;
    else vatMinor = (vatMinor ?? 0) + amount;
  }
  if (netMinor === null && vatMinor !== null) netMinor = grossMinor - vatMinor;
  if (vatMinor === null && netMinor !== null) vatMinor = grossMinor - netMinor;
  const invoiceKind = tagText(fa, "RodzajFaktury");
  const isCorrection = invoiceKind === "KOR" || invoiceKind === "KOR_ZAL" ||
    invoiceKind === "KOR_ROZ";
  // Formal correction (party data only): P_13/P_14 omitted, P_15 = 0.
  // Zero settlement invoice (ROZ after a 100% advance) likewise.
  if (
    (isCorrection || invoiceKind === "ROZ") &&
    grossMinor === 0 && netMinor === null && vatMinor === null
  ) {
    netMinor = 0;
    vatMinor = 0;
  }
  if (netMinor === null || vatMinor === null) {
    return {
      ok: false,
      error: "Faktura FA bez podsumowań P_13/P_14 — nie można ustalić netto i VAT bez zgadywania.",
    };
  }
  if (Math.abs(netMinor + vatMinor - grossMinor) > 2) {
    return {
      ok: false,
      error: "Kwoty faktury FA nie uzgadniają się (netto + VAT ≠ brutto P_15).",
    };
  }

  // Full transaction value from FaWiersz lines (ROZ carries full values
  // in lines while P_13/P_14/P_15 are only the remainder). Before-state
  // rows (StanPrzed) of corrections are excluded.
  let fullNetMinor: number | null = null;
  let fullVatMinor: number | null = null;
  const wierszPattern =
    /<(?:[A-Za-z0-9_]+:)?FaWiersz(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?FaWiersz>/g;
  for (const match of fa.matchAll(wierszPattern)) {
    const block = match[1];
    if (/<(?:[A-Za-z0-9_]+:)?StanPrzed>1<\//.test(block)) continue;
    const lineNet = parseDecimalMinor(tagText(block, "P_11") ?? "");
    if (lineNet === null) continue;
    const rateRaw = tagText(block, "P_12") ?? "";
    const rate = ["23", "8", "5"].includes(rateRaw) ? Number(rateRaw) : 0;
    const lineVat = Math.round((lineNet * rate) / 100);
    fullNetMinor = (fullNetMinor ?? 0) + lineNet;
    fullVatMinor = (fullVatMinor ?? 0) + lineVat;
  }

  const validDate = (value: string | null) =>
    value !== null && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
  return {
    ok: true,
    value: {
      sellerName,
      sellerNip: normalizeNip(sellerNipRaw),
      buyerName,
      buyerNip: normalizeNip(buyerNipRaw),
      invoiceNumber,
      issueDate: validDate(issueDate),
      saleDate: validDate(saleDate),
      paymentDueDate: validDate(
        tagText(sectionText(fa, "TerminPlatnosci") ?? "", "Termin") ??
          tagText(fa, "TerminPlatnosci"),
      ),
      currency: currency ? currency.toUpperCase() : null,
      netMinor,
      vatMinor,
      grossMinor,
      vatBreakdown,
      invoiceKind,
      isCorrection,
      correctionReason: tagText(fa, "PrzyczynaKorekty"),
      correctionType: (() => {
        const raw = tagText(fa, "TypKorekty");
        const value = raw === null ? NaN : Number(raw);
        return [1, 2, 3].includes(value) ? value : null;
      })(),
      correctedInvoiceNumber: tagText(fa, "NrFaKorygowanej"),
      correctedIssueDate: validDate(tagText(fa, "DataWystFaKorygowanej")),
      correctedKsefNumber: tagText(fa, "NrKSeFFaKorygowanej"),
      correctedCount: (fa.match(/<(?:[A-Za-z0-9_]+:)?DaneFaKorygowanej[\s>]/g) ?? []).length,
      fullNetMinor,
      fullVatMinor,
      fullGrossMinor:
        fullNetMinor !== null && fullVatMinor !== null
          ? fullNetMinor + fullVatMinor
          : null,
    },
  };
}

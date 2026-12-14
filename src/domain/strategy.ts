/**
 * SALDO COLLECTIVE — Etap III foundation: STRATEGIST, RED TEAM, GUARDIAN
 * verification and the CEO coordinator.
 *
 * STRATEGIST runs deterministic what-if simulations over the Digital Twin,
 * the cash-flow forecast and the financial report. RED TEAM criticizes each
 * scenario from the data (concentration, rejected recommendations in the
 * experience memory, incomplete data, invisible seasonality). GUARDIAN
 * verifies the package: numbers recomputed from sources, Grant Firewall
 * respected, no recommendation that would require a mandate, assumptions
 * complete. CEO collects open findings of all agents, deduplicates them,
 * flags conflicts explicitly (safety first) and prepares decision packages
 * for a human.
 *
 * Hard boundaries: nobody here executes financial operations, moves money,
 * recommends concrete financial products, or changes rules/permissions.
 * Every number is integer grosze with explicit assumptions; missing data
 * lowers confidence and is stated, never filled with invented values.
 * An optional LLM comment may be attached by the server (verified:false);
 * it never changes a scenario, a score or a recommendation.
 */
import type { AgentId, FindingSeverity } from "./agents.ts";
import { diffDays } from "./twin.ts";

/* ------------------------------ Context ------------------------------ */

export interface StrategyGrantProject {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly periodEnd: string;
  readonly grantAmountMinor: number;
  readonly grantAllocatedMinor: number;
  readonly projectBalanceMinor: number;
}

export interface StrategyContext {
  readonly asOf: string;
  readonly organizationKind: "personal" | "jdg" | "company" | "ngo";
  /** Revenue base for 90 days (report month × 3 or inflow proxy, labelled). */
  readonly revenue90Minor: number | null;
  readonly revenueSource: string;
  /** Operating costs base for 90 days. */
  readonly costs90Minor: number | null;
  readonly marginPercent: number | null;
  readonly costsByCategory90: readonly {
    readonly category: string;
    readonly outflowMinor: number;
  }[];
  readonly freeCashMinor: number | null;
  readonly restrictedCashMinor: number;
  readonly monthlyOutflowMinor: number;
  readonly openReceivablesMinor: number;
  readonly overdueReceivablesMinor: number;
  readonly dsoDays: number | null;
  /** Share of the largest buyer in open receivables, 0–100; null = unknown. */
  readonly topBuyerSharePercent: number | null;
  readonly forecastMinBalanceMinor: number | null;
  readonly forecastFirstNegativeDate: string | null;
  readonly taxPayableMinor: number | null;
  readonly healthScore: number | null;
  readonly grantProjects: readonly StrategyGrantProject[];
  /** Data-completeness facts that drive confidence. */
  readonly completeness: {
    readonly hasBankBalance: boolean;
    readonly transactions90: number;
    readonly reportSource: "ledger" | "documents" | "none";
    readonly pendingProposals: number;
    readonly unpostedDocuments: number;
    readonly taxComplete: boolean;
  };
  /** Verified experience signals used by RED TEAM. */
  readonly experienceSignals: {
    /** strategy_outcome rejections per scenario kind. */
    readonly rejectedByKind: Readonly<Record<string, number>>;
    readonly acceptedByKind: Readonly<Record<string, number>>;
    readonly dismissedFindings: number;
    readonly acknowledgedFindings: number;
  };
}

/* ----------------------------- Scenarios ----------------------------- */

export type ScenarioKind =
  | "price-increase"
  | "cost-reduction"
  | "dso-reduction"
  | "surplus-buffer"
  | "grant-spending-pace";

export interface ScenarioParams {
  readonly priceIncreasePercent: number;
  readonly churnPercent: number;
  readonly costCategory: string | null;
  readonly costReductionPercent: number;
  readonly dsoReductionDays: number;
  readonly bufferMonths: number;
}

export const DEFAULT_SCENARIO_PARAMS: ScenarioParams = {
  priceIncreasePercent: 5,
  churnPercent: 5,
  costCategory: null,
  costReductionPercent: 10,
  dsoReductionDays: 7,
  bufferMonths: 3,
};

export function validateScenarioParams(
  input: Partial<Record<keyof ScenarioParams, unknown>>,
): { ok: true; value: ScenarioParams } | { ok: false; error: string } {
  const num = (
    value: unknown,
    fallback: number,
    min: number,
    max: number,
    label: string,
  ): number | string => {
    if (value === undefined || value === null || value === "") return fallback;
    const parsed = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
      return `${label}: wartość musi mieścić się w zakresie ${min}–${max}.`;
    }
    return parsed;
  };
  const price = num(input.priceIncreasePercent, 5, 0, 50, "Podwyżka cen (%)");
  if (typeof price === "string") return { ok: false, error: price };
  const churn = num(input.churnPercent, 5, 0, 90, "Utrata klientów (%)");
  if (typeof churn === "string") return { ok: false, error: churn };
  const costPct = num(input.costReductionPercent, 10, 0, 90, "Redukcja kosztów (%)");
  if (typeof costPct === "string") return { ok: false, error: costPct };
  const dso = num(input.dsoReductionDays, 7, 0, 90, "Skrócenie DSO (dni)");
  if (typeof dso === "string") return { ok: false, error: dso };
  const buffer = num(input.bufferMonths, 3, 0, 12, "Bufor (miesiące)");
  if (typeof buffer === "string") return { ok: false, error: buffer };
  const category =
    typeof input.costCategory === "string" && input.costCategory.trim()
      ? input.costCategory.trim()
      : null;
  return {
    ok: true,
    value: {
      priceIncreasePercent: price,
      churnPercent: churn,
      costCategory: category,
      costReductionPercent: costPct,
      dsoReductionDays: Math.round(dso),
      bufferMonths: buffer,
    },
  };
}

export interface ScenarioImpact {
  /** Change of free cash over 90 days; null when not computable. */
  readonly cash90Minor: number | null;
  /** Change of operating result over 90 days. */
  readonly result90Minor: number | null;
  readonly revenue90Minor: number | null;
  readonly marginDeltaPp: number | null;
}

export interface ScenarioVariant {
  readonly id: string;
  readonly label: string;
  readonly impact: ScenarioImpact;
}

export type Reversibility = "high" | "medium" | "low";
export type RiskLevel = "low" | "medium" | "high";

export interface RedTeamCritique {
  readonly verdict: "survived" | "caution";
  readonly counterarguments: readonly string[];
}

export interface ScenarioScore {
  /** 0–40: size of the 90-day effect vs monthly outflow. */
  readonly impact: number;
  /** 0–25: inverse risk (higher = safer). */
  readonly safety: number;
  /** 0–15. */
  readonly reversibility: number;
  /** 0–20: data confidence. */
  readonly confidence: number;
  readonly total: number;
  readonly explanation: string;
}

export interface StrategyScenario {
  readonly id: string;
  readonly kind: ScenarioKind;
  readonly title: string;
  readonly params: Readonly<Record<string, number | string | null>>;
  readonly assumptions: readonly string[];
  readonly impact: ScenarioImpact;
  readonly variants: readonly ScenarioVariant[];
  readonly risks: readonly string[];
  /** Cash outlay to implement; 0 = own time only, stated in assumptions. */
  readonly implementationCostMinor: number;
  readonly reversibility: Reversibility;
  readonly riskLevel: RiskLevel;
  /** 0–1 from data completeness. */
  readonly confidence: number;
  readonly confidenceNotes: readonly string[];
  /** Amount the scenario moves (surplus / released cash / unused grant). */
  readonly amountMinor: number | null;
  readonly redTeam: RedTeamCritique;
  readonly score: ScenarioScore;
}

function zl(minor: number): string {
  return `${(minor / 100).toLocaleString("pl-PL", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} zł`;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Confidence from data completeness — shared by all scenarios. */
export function dataConfidence(context: StrategyContext): {
  value: number;
  notes: string[];
} {
  let value = 1;
  const notes: string[] = [];
  if (!context.completeness.hasBankBalance) {
    value -= 0.25;
    notes.push("Brak salda bankowego — gotówka swobodna nieznana.");
  }
  if (context.completeness.transactions90 < 10) {
    value -= 0.2;
    notes.push(
      `Mało transakcji z 90 dni (${context.completeness.transactions90}) — historia może nie pokazywać sezonowości.`,
    );
  }
  if (context.completeness.reportSource === "none") {
    value -= 0.2;
    notes.push("Brak raportu finansowego (księgi i dokumenty) dla bazy przychodów/kosztów.");
  } else if (context.completeness.reportSource === "documents") {
    value -= 0.1;
    notes.push("Baza przychodów/kosztów z dokumentów, nie z zaksięgowanych wpisów.");
  }
  if (context.completeness.pendingProposals > 0) {
    value -= 0.05;
    notes.push(
      `${context.completeness.pendingProposals} propozycji dekretacji czeka na zatwierdzenie.`,
    );
  }
  if (context.completeness.unpostedDocuments > 0) {
    value -= 0.05;
    notes.push(
      `${context.completeness.unpostedDocuments} potwierdzonych dokumentów bez dekretacji.`,
    );
  }
  if (!context.completeness.taxComplete) {
    value -= 0.05;
    notes.push("Obliczenia podatkowe niekompletne (braki danych źródłowych).");
  }
  return { value: Math.max(0.1, round2(value)), notes };
}

interface ScenarioDraft extends Omit<StrategyScenario, "redTeam" | "score"> {}

function priceScenario(
  context: StrategyContext,
  params: ScenarioParams,
  confidence: { value: number; notes: string[] },
): ScenarioDraft | null {
  const revenue = context.revenue90Minor;
  if (revenue === null || revenue <= 0) return null;
  const pct = params.priceIncreasePercent / 100;
  const churn = params.churnPercent / 100;
  const deltaRevenue = Math.round(revenue * pct);
  const churnRevenue = Math.round(revenue * (1 + pct) * (1 - churn)) - revenue;
  const marginDelta = (deltaRev: number): number | null => {
    if (context.marginPercent === null || revenue + deltaRev <= 0) return null;
    const resultNow = (revenue * context.marginPercent) / 100;
    const newMargin = ((resultNow + deltaRev) / (revenue + deltaRev)) * 100;
    return round2(newMargin - context.marginPercent);
  };
  return {
    id: "price-increase",
    kind: "price-increase",
    title: `Podwyżka cen o ${params.priceIncreasePercent}%`,
    params: {
      priceIncreasePercent: params.priceIncreasePercent,
      churnPercent: params.churnPercent,
    },
    assumptions: [
      `Baza przychodów 90 dni: ${zl(revenue)} (${context.revenueSource}).`,
      "Wariant bazowy: stały wolumen sprzedaży, koszty bez zmian, wpływy w horyzoncie 90 dni.",
      `Wariant z utratą klientów: wolumen spada o ${params.churnPercent}% po podwyżce.`,
      "Koszt wdrożenia: czas własny (komunikacja do klientów), bez wydatku pieniężnego w modelu.",
      "Podatek dochodowy i VAT od wyższych przychodów nie są odjęte — wpływ na wynik jest przed podatkiem.",
    ],
    impact: {
      cash90Minor: deltaRevenue,
      result90Minor: deltaRevenue,
      revenue90Minor: deltaRevenue,
      marginDeltaPp: marginDelta(deltaRevenue),
    },
    variants: [
      {
        id: "constant-volume",
        label: "Stały wolumen",
        impact: {
          cash90Minor: deltaRevenue,
          result90Minor: deltaRevenue,
          revenue90Minor: deltaRevenue,
          marginDeltaPp: marginDelta(deltaRevenue),
        },
      },
      {
        id: "churn",
        label: `Utrata ${params.churnPercent}% wolumenu`,
        impact: {
          cash90Minor: churnRevenue,
          result90Minor: churnRevenue,
          revenue90Minor: churnRevenue,
          marginDeltaPp: marginDelta(churnRevenue),
        },
      },
    ],
    risks: [
      "Reakcja klientów: odejścia lub renegocjacje warunków.",
      "Umowy z ceną stałą mogą opóźnić efekt poza horyzont 90 dni.",
    ],
    implementationCostMinor: 0,
    reversibility: "medium",
    riskLevel: churnRevenue < 0 ? "high" : "medium",
    confidence: confidence.value,
    confidenceNotes: confidence.notes,
    amountMinor: deltaRevenue,
  };
}

function costScenario(
  context: StrategyContext,
  params: ScenarioParams,
  confidence: { value: number; notes: string[] },
): ScenarioDraft | null {
  const categories = context.costsByCategory90.filter((c) => c.outflowMinor > 0);
  if (categories.length === 0) return null;
  const chosen =
    categories.find((c) => c.category === params.costCategory) ?? categories[0];
  const savings = Math.round(
    (chosen.outflowMinor * params.costReductionPercent) / 100,
  );
  const marginDelta =
    context.marginPercent !== null &&
    context.revenue90Minor !== null &&
    context.revenue90Minor > 0
      ? round2((savings / context.revenue90Minor) * 100)
      : null;
  return {
    id: "cost-reduction",
    kind: "cost-reduction",
    title: `Redukcja kosztów „${chosen.category}” o ${params.costReductionPercent}%`,
    params: {
      costCategory: chosen.category,
      costReductionPercent: params.costReductionPercent,
    },
    assumptions: [
      `Kategoria „${chosen.category}”: ${zl(chosen.outflowMinor)} obciążeń w ostatnich 90 dniach (transakcje bankowe).`,
      "Redukcja utrzymuje się przez całe 90 dni, bez kosztów jednorazowych (wypowiedzenia, kary umowne) w modelu.",
      "Jakość i wolumen sprzedaży bez zmian — cięcie nie dotyka kosztów generujących przychód.",
      "Koszt wdrożenia: czas własny (renegocjacje), bez wydatku pieniężnego w modelu.",
    ],
    impact: {
      cash90Minor: savings,
      result90Minor: savings,
      revenue90Minor: 0,
      marginDeltaPp: marginDelta,
    },
    variants: [],
    risks: [
      "Umowy mogą blokować szybką redukcję (okresy wypowiedzenia).",
      "Cięcie kosztu operacyjnego może obniżyć jakość i przychód.",
    ],
    implementationCostMinor: 0,
    reversibility: "high",
    riskLevel: "low",
    confidence: confidence.value,
    confidenceNotes: confidence.notes,
    amountMinor: savings,
  };
}

function dsoScenario(
  context: StrategyContext,
  params: ScenarioParams,
  confidence: { value: number; notes: string[] },
): ScenarioDraft | null {
  if (context.openReceivablesMinor <= 0) return null;
  const revenue = context.revenue90Minor;
  const dailySales =
    revenue !== null && revenue > 0 ? revenue / 90 : null;
  const releasedByDso =
    dailySales !== null
      ? Math.round(dailySales * params.dsoReductionDays)
      : null;
  const released =
    releasedByDso !== null
      ? Math.min(releasedByDso, context.openReceivablesMinor)
      : Math.min(
          context.overdueReceivablesMinor,
          context.openReceivablesMinor,
        );
  return {
    id: "dso-reduction",
    kind: "dso-reduction",
    title: `Skrócenie terminów płatności odbiorców o ${params.dsoReductionDays} dni`,
    params: { dsoReductionDays: params.dsoReductionDays },
    assumptions: [
      `Otwarte należności: ${zl(context.openReceivablesMinor)}, w tym przeterminowane ${zl(context.overdueReceivablesMinor)}.`,
      dailySales !== null
        ? `Uwolniona gotówka = dzienna sprzedaż (${zl(Math.round(dailySales))}) × ${params.dsoReductionDays} dni, ograniczona saldem należności.`
        : "Brak bazy przychodów — uwolnienie ograniczone do należności przeterminowanych.",
      context.dsoDays !== null
        ? `Bieżące DSO z raportu: ${context.dsoDays} dni.`
        : "DSO nieznane (brak danych raportowych) — scenariusz oparty na saldzie należności.",
      "Efekt gotówkowy jednorazowy (przesunięcie wpływów), bez wpływu na wynik i marżę.",
      "Koszt wdrożenia: czas własny (przypomnienia, zmiana warunków), bez wydatku w modelu.",
    ],
    impact: {
      cash90Minor: released,
      result90Minor: 0,
      revenue90Minor: 0,
      marginDeltaPp: 0,
    },
    variants: [],
    risks: [
      "Klienci mogą nie zaakceptować krótszych terminów; część płatności i tak się opóźni.",
      "Agresywna windykacja może zaszkodzić relacjom z kluczowymi odbiorcami.",
    ],
    implementationCostMinor: 0,
    reversibility: "high",
    riskLevel: "low",
    confidence: confidence.value,
    confidenceNotes: confidence.notes,
    amountMinor: released,
  };
}

function surplusScenario(
  context: StrategyContext,
  params: ScenarioParams,
  confidence: { value: number; notes: string[] },
): ScenarioDraft | null {
  if (context.freeCashMinor === null) return null;
  const buffer = Math.round(context.monthlyOutflowMinor * params.bufferMonths);
  const taxReserve = Math.max(0, context.taxPayableMinor ?? 0);
  const surplus = context.freeCashMinor - buffer - taxReserve;
  const forecastRisk =
    context.forecastFirstNegativeDate !== null ||
    (context.forecastMinBalanceMinor !== null &&
      context.forecastMinBalanceMinor < buffer);
  return {
    id: "surplus-buffer",
    kind: "surplus-buffer",
    title:
      surplus > 0
        ? `Nadwyżka powyżej bufora ${params.bufferMonths} mies.`
        : `Budowanie bufora ${params.bufferMonths} mies. obciążeń`,
    params: { bufferMonths: params.bufferMonths },
    assumptions: [
      `Gotówka swobodna: ${zl(context.freeCashMinor)} (Grant Firewall: ${zl(context.restrictedCashMinor)} środków zastrzeżonych wyłączono).`,
      `Bufor docelowy: ${params.bufferMonths} mies. × przeciętne obciążenia ${zl(context.monthlyOutflowMinor)}/mies. = ${zl(buffer)}.`,
      `Rezerwa na szacowany VAT/podatek: ${zl(taxReserve)} (Tax Engine, szacunek).`,
      surplus > 0
        ? "SALDO wskazuje wyłącznie kwotę i horyzont nadwyżki — nie rekomenduje konkretnych produktów finansowych ani nie dysponuje środkami."
        : "Brak nadwyżki: scenariusz pokazuje kwotę brakującą do bufora; lokowanie środków byłoby przedwczesne.",
      "Wpływ na wynik zerowy w modelu — żaden przychód z lokowania nie jest zakładany.",
    ],
    impact: {
      cash90Minor: 0,
      result90Minor: 0,
      revenue90Minor: 0,
      marginDeltaPp: 0,
    },
    variants: [],
    risks: forecastRisk
      ? [
          "Prognoza płynności schodzi poniżej bufora — nadwyżka może być potrzebna operacyjnie w horyzoncie 90 dni.",
        ]
      : [
          "Nagły wydatek lub opóźnienie wpływów może pochłonąć nadwyżkę; środki powinny pozostać dostępne.",
        ],
    implementationCostMinor: 0,
    reversibility: "high",
    riskLevel: surplus > 0 && forecastRisk ? "high" : "low",
    confidence: confidence.value,
    confidenceNotes: confidence.notes,
    amountMinor: surplus,
  };
}

function grantPaceScenario(
  context: StrategyContext,
  confidence: { value: number; notes: string[] },
): ScenarioDraft | null {
  if (context.organizationKind !== "ngo") return null;
  const active = context.grantProjects.filter(
    (p) => p.status === "active" || p.status === "settling",
  );
  if (active.length === 0) return null;
  const project = [...active].sort((a, b) =>
    a.periodEnd.localeCompare(b.periodEnd),
  )[0];
  const unused = project.grantAmountMinor - project.grantAllocatedMinor;
  const daysLeft = Math.max(0, diffDays(context.asOf, project.periodEnd));
  const monthsLeft = Math.max(1, Math.ceil(daysLeft / 30));
  const requiredMonthly = Math.round(unused / monthsLeft);
  return {
    id: "grant-spending-pace",
    kind: "grant-spending-pace",
    title: `Tempo wydatkowania dotacji: „${project.name}”`,
    params: { projectId: project.id },
    assumptions: [
      `Dotacja ${zl(project.grantAmountMinor)}, zakwalifikowano ${zl(project.grantAllocatedMinor)}, pozostało ${zl(unused)}.`,
      `Okres realizacji do ${project.periodEnd} (${daysLeft} dni) — wymagane tempo ok. ${zl(requiredMonthly)}/mies.`,
      "Wydatki muszą spełniać reguły kwalifikowalności projektu (okres, kategoria, limity linii) — scenariusz nie zmienia alokacji.",
      "Środki dotacji pozostają zastrzeżone (Grant Firewall); scenariusz nie uwalnia ich na wydatki ogólne.",
      "Koszt wdrożenia: czas własny (planowanie zakupów projektowych), bez wydatku w modelu.",
    ],
    impact: {
      cash90Minor: 0,
      result90Minor: 0,
      revenue90Minor: 0,
      marginDeltaPp: 0,
    },
    variants: [],
    risks: [
      daysLeft <= 30 && unused > 0
        ? "Koniec okresu blisko — niewykorzystana dotacja może podlegać zwrotowi."
        : "Zbyt szybkie wydatkowanie grozi kosztami niekwalifikowalnymi pod koniec projektu.",
      "Tempo zależy od harmonogramu transz i prefinansowania ze środków własnych.",
    ],
    implementationCostMinor: 0,
    reversibility: "medium",
    riskLevel: daysLeft <= 30 && unused > 0 ? "high" : "medium",
    confidence: confidence.value,
    confidenceNotes: confidence.notes,
    amountMinor: unused,
  };
}

/* ------------------------------ RED TEAM ----------------------------- */

/**
 * Rule-based critic. Every counterargument comes from the data: buyer
 * concentration, verified rejections of similar recommendations in the
 * experience memory, incomplete data, invisible seasonality, churn math.
 */
export function redTeamCritique(
  scenario: ScenarioDraft,
  context: StrategyContext,
): RedTeamCritique {
  const counter: string[] = [];
  const rejected = context.experienceSignals.rejectedByKind[scenario.kind] ?? 0;
  if (rejected > 0) {
    counter.push(
      `Pamięć doświadczeń: podobne rekomendacje (${scenario.kind}) odrzucono już ${rejected}× — sprawdź powody poprzednich decyzji, zanim powtórzysz propozycję.`,
    );
  }
  if (scenario.confidence < 0.6) {
    counter.push(
      `Niska pewność danych (${Math.round(scenario.confidence * 100)}%): ${scenario.confidenceNotes.join(" ") || "braki w danych źródłowych."}`,
    );
  }
  if (context.completeness.transactions90 < 30) {
    counter.push(
      "Krótka historia transakcji — sezonowość przychodów i kosztów może być niewidoczna, a baza 90 dni niereprezentatywna.",
    );
  }
  if (scenario.kind === "price-increase") {
    if (
      context.topBuyerSharePercent !== null &&
      context.topBuyerSharePercent > 40
    ) {
      counter.push(
        `Koncentracja: największy odbiorca to ${Math.round(context.topBuyerSharePercent)}% otwartych należności — podwyżka może kosztować kluczowego klienta.`,
      );
    }
    const churnVariant = scenario.variants.find((v) => v.id === "churn");
    if (
      churnVariant &&
      churnVariant.impact.result90Minor !== null &&
      churnVariant.impact.result90Minor < 0
    ) {
      counter.push(
        `Wariant z utratą klientów jest ujemny (${zl(churnVariant.impact.result90Minor)} na 90 dni) — podwyżka opłaca się tylko przy niskiej elastyczności popytu.`,
      );
    }
    if (context.overdueReceivablesMinor > 0) {
      counter.push(
        `Część klientów już płaci po terminie (${zl(context.overdueReceivablesMinor)}) — wyższe ceny mogą wydłużyć opóźnienia.`,
      );
    }
  }
  if (scenario.kind === "cost-reduction") {
    counter.push(
      "Redukcja zakłada brak kosztów jednorazowych; wypowiedzenia i kary umowne mogą zjeść oszczędność w pierwszym kwartale.",
    );
  }
  if (scenario.kind === "dso-reduction") {
    if (
      context.topBuyerSharePercent !== null &&
      context.topBuyerSharePercent > 50
    ) {
      counter.push(
        "Termin płatności zależy głównie od jednego odbiorcy — negocjacje z nim zdecydują o efekcie, nie ogólna polityka.",
      );
    }
  }
  if (scenario.kind === "surplus-buffer") {
    if (context.forecastFirstNegativeDate !== null) {
      counter.push(
        `Prognoza bazowa schodzi poniżej zera ${context.forecastFirstNegativeDate} — mówienie o nadwyżce przy ryzyku płynności jest przedwczesne.`,
      );
    }
    if ((scenario.amountMinor ?? 0) <= 0) {
      counter.push(
        "Brak nadwyżki powyżej bufora — scenariusz nie powinien prowadzić do lokowania środków.",
      );
    }
  }
  if (scenario.kind === "grant-spending-pace") {
    counter.push(
      "Przyspieszanie wydatków grantowych pod presją terminu grozi zakupami niekwalifikowalnymi lub nieefektywnymi.",
    );
  }
  const caution =
    counter.length >= 2 ||
    scenario.riskLevel === "high" ||
    scenario.confidence < 0.5;
  return {
    verdict: caution ? "caution" : "survived",
    counterarguments:
      counter.length > 0
        ? counter
        : ["Brak kontrargumentów z danych: koncentracja, historia decyzji i kompletność nie podważają scenariusza."],
  };
}

/* ------------------------------ Scoring ------------------------------ */

export function scoreScenario(
  scenario: ScenarioDraft,
  context: StrategyContext,
  critique: RedTeamCritique,
): ScenarioScore {
  const effect =
    Math.abs(scenario.impact.cash90Minor ?? 0) +
    Math.abs(scenario.impact.result90Minor ?? 0);
  const scale = Math.max(1, context.monthlyOutflowMinor);
  // 40 points when the combined 90-day effect reaches ~2 months of outflow.
  const impact = Math.round(Math.min(40, (effect / (scale * 2)) * 40));
  const baseSafety =
    scenario.riskLevel === "low" ? 25 : scenario.riskLevel === "medium" ? 16 : 7;
  const safety = Math.max(
    0,
    baseSafety - (critique.verdict === "caution" ? 5 : 0),
  );
  const reversibility =
    scenario.reversibility === "high"
      ? 15
      : scenario.reversibility === "medium"
        ? 9
        : 4;
  const confidence = Math.round(scenario.confidence * 20);
  const total = impact + safety + reversibility + confidence;
  return {
    impact,
    safety,
    reversibility,
    confidence,
    total,
    explanation: `Wpływ ${impact}/40, bezpieczeństwo ${safety}/25, odwracalność ${reversibility}/15, pewność danych ${confidence}/20.`,
  };
}

/** STRATEGIST: simulate all applicable scenarios, critique and rank them. */
export function simulateScenarios(
  context: StrategyContext,
  params: ScenarioParams = DEFAULT_SCENARIO_PARAMS,
): { scenarios: StrategyScenario[]; unavailable: { kind: ScenarioKind; reason: string }[] } {
  const confidence = dataConfidence(context);
  const drafts: (ScenarioDraft | null)[] = [
    priceScenario(context, params, confidence),
    costScenario(context, params, confidence),
    dsoScenario(context, params, confidence),
    surplusScenario(context, params, confidence),
    grantPaceScenario(context, confidence),
  ];
  const kinds: ScenarioKind[] = [
    "price-increase",
    "cost-reduction",
    "dso-reduction",
    "surplus-buffer",
    "grant-spending-pace",
  ];
  const reasons: Record<ScenarioKind, string> = {
    "price-increase": "Brak bazy przychodów (raport ani wpływy) do symulacji podwyżki.",
    "cost-reduction": "Brak kategorii kosztów z transakcji 90 dni.",
    "dso-reduction": "Brak otwartych należności.",
    "surplus-buffer": "Brak salda bankowego — gotówka swobodna nieznana.",
    "grant-spending-pace":
      context.organizationKind !== "ngo"
        ? "Scenariusz tylko dla organizacji NGO z projektami grantowymi."
        : "Brak aktywnych projektów grantowych.",
  };
  const unavailable: { kind: ScenarioKind; reason: string }[] = [];
  const scenarios: StrategyScenario[] = [];
  drafts.forEach((draft, index) => {
    if (!draft) {
      unavailable.push({ kind: kinds[index], reason: reasons[kinds[index]] });
      return;
    }
    const critique = redTeamCritique(draft, context);
    scenarios.push({
      ...draft,
      redTeam: critique,
      score: scoreScenario(draft, context, critique),
    });
  });
  scenarios.sort((a, b) => b.score.total - a.score.total);
  return { scenarios, unavailable };
}

/* ------------------------------ GUARDIAN ----------------------------- */

export interface GuardianCheck {
  readonly id: string;
  readonly label: string;
  readonly status: "pass" | "warn" | "block";
  readonly detail: string;
}

export interface GuardianVerification {
  readonly verdict: "pass" | "warn" | "block";
  readonly checks: readonly GuardianCheck[];
}

/**
 * GUARDIAN verifies a scenario package before CEO presents it:
 * 1. numbers recomputed from the same context match the package;
 * 2. Grant Firewall — surplus never touches restricted cash, grant pace
 *    never exceeds the unused grant;
 * 3. no recommendation requiring a mandate (payments, loans, products);
 * 4. assumptions and confidence are explicit on every scenario.
 */
export function guardianVerifyPackage(
  scenarios: readonly StrategyScenario[],
  context: StrategyContext,
  params: ScenarioParams = DEFAULT_SCENARIO_PARAMS,
): GuardianVerification {
  const checks: GuardianCheck[] = [];

  const recomputed = simulateScenarios(context, params).scenarios;
  const byId = new Map(recomputed.map((s) => [s.id, s]));
  const mismatches = scenarios.filter((scenario) => {
    const again = byId.get(scenario.id);
    if (!again) return true;
    return (
      again.impact.cash90Minor !== scenario.impact.cash90Minor ||
      again.impact.result90Minor !== scenario.impact.result90Minor ||
      again.amountMinor !== scenario.amountMinor
    );
  });
  checks.push({
    id: "numbers-recomputed",
    label: "Liczby przeliczone ze źródeł",
    status: mismatches.length === 0 ? "pass" : "block",
    detail:
      mismatches.length === 0
        ? "Ponowna symulacja z tego samego kontekstu daje identyczne wpływy i kwoty."
        : `Niezgodność przeliczenia dla: ${mismatches.map((s) => s.id).join(", ")}. Pakiet zablokowany.`,
  });

  const surplus = scenarios.find((s) => s.kind === "surplus-buffer");
  let firewallStatus: GuardianCheck["status"] = "pass";
  let firewallDetail =
    "Scenariusze liczone wyłącznie od gotówki swobodnej; środki zastrzeżone wyłączone.";
  if (surplus && context.freeCashMinor !== null) {
    const buffer = Math.round(context.monthlyOutflowMinor * params.bufferMonths);
    const allowed =
      context.freeCashMinor - buffer - Math.max(0, context.taxPayableMinor ?? 0);
    if ((surplus.amountMinor ?? 0) > allowed) {
      firewallStatus = "block";
      firewallDetail = `Nadwyżka ${zl(surplus.amountMinor ?? 0)} przekracza gotówkę swobodną powyżej bufora (${zl(allowed)}) — naruszenie Grant Firewall.`;
    }
  }
  const grantPace = scenarios.find((s) => s.kind === "grant-spending-pace");
  if (grantPace) {
    const project = context.grantProjects.find(
      (p) => p.id === grantPace.params.projectId,
    );
    const unused = project
      ? project.grantAmountMinor - project.grantAllocatedMinor
      : null;
    if (unused !== null && (grantPace.amountMinor ?? 0) > unused) {
      firewallStatus = "block";
      firewallDetail = `Tempo wydatkowania przekracza niewykorzystaną dotację (${zl(unused)}).`;
    }
  }
  checks.push({
    id: "grant-firewall",
    label: "Grant Firewall",
    status: firewallStatus,
    detail: firewallDetail,
  });

  const mandateWords = [
    "zaciągnij kredyt",
    "weź kredyt",
    "pożyczka",
    "załóż lokatę",
    "lokata terminowa",
    "fundusz inwestycyjny",
    "kup akcje",
    "kup obligacje",
    "wykonaj przelew",
    "zapłać fakturę",
    "wypłać środki",
  ];
  const mandateHits = scenarios.filter((scenario) => {
    const text = `${scenario.title} ${scenario.assumptions.join(" ")}`.toLowerCase();
    // The surplus scenario explicitly disclaims products — that disclaimer
    // is required, not a recommendation.
    return mandateWords.some(
      (word) =>
        text.includes(word) &&
        !text.includes("nie rekomenduje konkretnych produktów"),
    );
  });
  checks.push({
    id: "no-mandate",
    label: "Brak rekomendacji wymagających mandatu",
    status: mandateHits.length === 0 ? "pass" : "block",
    detail:
      mandateHits.length === 0
        ? "Żaden scenariusz nie nakazuje płatności, kredytu ani konkretnego produktu finansowego; decyzja i wykonanie należą do człowieka."
        : `Scenariusze wykraczające poza przygotowanie decyzji: ${mandateHits.map((s) => s.id).join(", ")}.`,
  });

  const incomplete = scenarios.filter(
    (s) => s.assumptions.length < 2 || s.confidence <= 0,
  );
  checks.push({
    id: "assumptions-complete",
    label: "Kompletność założeń i pewności",
    status: incomplete.length === 0 ? "pass" : "warn",
    detail:
      incomplete.length === 0
        ? "Każdy scenariusz ma jawne założenia, ryzyka, koszt wdrożenia, odwracalność i pewność z kompletności danych."
        : `Scenariusze z niekompletnymi założeniami: ${incomplete.map((s) => s.id).join(", ")}.`,
  });

  const lowConfidence = scenarios.filter((s) => s.confidence < 0.5);
  checks.push({
    id: "data-confidence",
    label: "Pewność danych",
    status: lowConfidence.length === 0 ? "pass" : "warn",
    detail:
      lowConfidence.length === 0
        ? "Pewność danych co najmniej 50% dla każdego scenariusza."
        : `Pewność poniżej 50% dla: ${lowConfidence.map((s) => s.id).join(", ")} — uzupełnij dane przed decyzją.`,
  });

  const verdict = checks.some((c) => c.status === "block")
    ? "block"
    : checks.some((c) => c.status === "warn")
      ? "warn"
      : "pass";
  return { verdict, checks };
}

/* --------------------------- CEO coordination ------------------------ */

export interface CollectiveFinding {
  readonly id: string;
  readonly agentId: AgentId;
  readonly type: string;
  readonly severity: FindingSeverity;
  readonly title: string;
  readonly description: string;
  readonly recommendation: string;
  readonly priority: number;
  readonly status: string;
  readonly dedupeKey: string;
}

export type TopicId =
  | "liquidity"
  | "receivables"
  | "tax"
  | "costs"
  | "margin"
  | "documents"
  | "accounting"
  | "grants"
  | "integrations"
  | "opportunities"
  | "compliance"
  | "operations"
  | "learning"
  | "payroll"
  | "government"
  | "payments"
  | "suppliers"
  | "memory"
  | "other";

const TOPIC_BY_TYPE: Record<string, TopicId> = {
  "liquidity-risk": "liquidity",
  "liquidity-risk-pessimistic": "liquidity",
  "liquidity-buffer-low": "liquidity",
  "profit-cash-divergence": "liquidity",
  "overdue-receivables": "receivables",
  "settlements-overdue": "receivables",
  "counterparty-concentration": "receivables",
  "obligation-overdue": "tax",
  "obligation-due-soon": "tax",
  "tax-settings-missing": "tax",
  "tax-data-incomplete": "tax",
  "zus-preference-ending": "tax",
  "cost-growth": "costs",
  "cost-concentration": "costs",
  "margin-drop": "margin",
  "unmatched-transactions": "documents",
  "documents-pending-old": "documents",
  "documents-rejected": "documents",
  "invoice-problem": "documents",
  "posting-proposals-stale": "accounting",
  "documents-without-posting": "accounting",
  "period-ready-to-close": "accounting",
  "vat-register-mismatch": "accounting",
  "budget-line-nearly-exhausted": "grants",
  "project-ending-unused-grant": "grants",
  "own-contribution-behind": "grants",
  "project-prefinancing": "grants",
  "grant-report-deadline": "grants",
  "ineligible-cost": "grants",
  "restricted-donation-unused": "grants",
  "ksef-not-connected": "integrations",
  "ksef-sync-stale": "integrations",
  "banking-not-connected": "integrations",
  "banking-sync-stale": "integrations",
  "growing-buyer": "opportunities",
  "dormant-buyer": "opportunities",
  "cost-outpacing-revenue": "costs",
  "revenue-seasonality": "opportunities",
  "cash-surplus": "opportunities",
  "soft-collections": "receivables",
  "low-stock": "opportunities",
  "fx-exposure": "costs",
  "legal-obligation-overdue": "compliance",
  "legal-obligation-due-soon": "compliance",
  "legal-change-upcoming": "compliance",
  "document-risk-no-payment-term": "compliance",
  "document-risk-no-indexation-clause": "compliance",
  "operator-task-failed": "operations",
  "operator-task-blocked": "operations",
  "learning-drift": "learning",
  "learning-proposals-open": "learning",
  "contract-ending": "payroll",
  "missing-iban": "payroll",
  "payroll-unpaid": "payroll",
  "payroll-deadline": "payroll",
  "payroll-run-missing": "payroll",
  "memory-conflict": "memory",
  "memory-stale": "memory",
  "memory-unverified": "memory",
  "government-deadline-overdue": "government",
  "government-deadline-soon": "government",
  "government-case-incomplete": "government",
  "documents-unclassified": "documents",
  "documents-incomplete": "documents",
  "documents-duplicate-name": "documents",
  "document-expiring": "documents",
  "payment-duplicate-blocked": "payments",
  "payment-package-awaiting": "payments",
  "payables-overdue": "payments",
  "supplier-price-growth": "suppliers",
  "supplier-contract-expiring": "suppliers",
  "supplier-concentration": "suppliers",
  "grant-call-deadline": "grants",
  "grant-spending-pace": "grants",
  "grant-settlement-deadline": "grants",
};

export function findingTopic(finding: CollectiveFinding): TopicId {
  return TOPIC_BY_TYPE[finding.type] ?? "other";
}

const TOPIC_LABELS: Record<TopicId, string> = {
  liquidity: "Płynność",
  receivables: "Należności",
  tax: "Podatki i ZUS",
  costs: "Koszty",
  margin: "Marża",
  documents: "Dokumenty i dopasowania",
  accounting: "Księgowość",
  grants: "Projekty grantowe",
  integrations: "Integracje",
  opportunities: "Okazje (SCOUT)",
  compliance: "Compliance (LEGAL)",
  operations: "Operacje (OPERATOR)",
  learning: "Uczenie kolektywu (LEARNING)",
  payroll: "Kadry i płace",
  government: "Sprawy urzędowe (GOVERNMENT)",
  payments: "Płatności (PAYMENT)",
  suppliers: "Dostawcy (SUPPLIER)",
  memory: "Pamięć projektu (MEMORY)",
  other: "Pozostałe",
};

export interface CeoPriority {
  readonly rank: number;
  readonly topic: TopicId;
  readonly title: string;
  readonly justification: string;
  readonly severity: FindingSeverity;
  readonly agents: readonly AgentId[];
  readonly findingIds: readonly string[];
  readonly score: number;
}

export interface CeoConflict {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly resolution: string;
  readonly agents: readonly AgentId[];
}

const SEVERITY_WEIGHT: Record<FindingSeverity, number> = {
  critical: 100,
  warning: 60,
  info: 30,
};

/**
 * CEO deduplication: findings of several agents about the same topic
 * (e.g. FUTURE overdue receivables + ACCOUNTANT overdue settlements)
 * become one priority with all sources listed, never two competing tasks.
 */
export function coordinateFindings(
  findings: readonly CollectiveFinding[],
): CeoPriority[] {
  const open = findings.filter((f) => f.status === "open");
  const byTopic = new Map<TopicId, CollectiveFinding[]>();
  for (const finding of open) {
    const topic = findingTopic(finding);
    const list = byTopic.get(topic) ?? [];
    list.push(finding);
    byTopic.set(topic, list);
  }
  const priorities: Omit<CeoPriority, "rank">[] = [];
  for (const [topic, list] of byTopic) {
    const sorted = [...list].sort(
      (a, b) =>
        SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity] ||
        b.priority - a.priority,
    );
    const lead = sorted[0];
    const agents = [...new Set(list.map((f) => f.agentId))];
    // Corroboration by several agents raises the topic, bounded.
    const score =
      SEVERITY_WEIGHT[lead.severity] +
      Math.max(0, lead.priority - SEVERITY_WEIGHT[lead.severity]) +
      Math.min(20, (agents.length - 1) * 10) +
      Math.min(10, (list.length - 1) * 3);
    priorities.push({
      topic,
      title: `${TOPIC_LABELS[topic]}: ${lead.title}`,
      justification:
        list.length === 1
          ? `Ustalenie agenta ${lead.agentId.toUpperCase()} (${lead.severity}): ${lead.description}`
          : `${list.length} ustaleń od agentów ${agents.map((a) => a.toUpperCase()).join(", ")} dotyczy tego samego tematu — CEO łączy je w jeden priorytet. Najważniejsze: ${lead.title}. ${lead.description}`,
      severity: lead.severity,
      agents,
      findingIds: list.map((f) => f.id),
      score,
    });
  }
  return priorities
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((priority, index) => ({ ...priority, rank: index + 1 }));
}

/**
 * Conflict detection between agents/scenarios. Resolution always puts
 * safety (liquidity, legal deadlines, Grant Firewall) before optimization.
 */
export function detectConflicts(
  findings: readonly CollectiveFinding[],
  scenarios: readonly StrategyScenario[],
  context: StrategyContext,
): CeoConflict[] {
  const conflicts: CeoConflict[] = [];
  const open = findings.filter((f) => f.status === "open");
  const has = (type: string) => open.some((f) => f.type === type);
  const surplus = scenarios.find((s) => s.kind === "surplus-buffer");

  if (
    (has("liquidity-risk") || has("liquidity-buffer-low")) &&
    surplus &&
    (surplus.amountMinor ?? 0) > 0
  ) {
    conflicts.push({
      id: "liquidity-vs-surplus",
      title: "Konflikt: ryzyko płynności kontra nadwyżka do zagospodarowania",
      description: `FUTURE/CFO sygnalizują ryzyko płynności, a STRATEGIST widzi nadwyżkę ${zl(surplus.amountMinor ?? 0)} powyżej bufora. Obie oceny pochodzą z tych samych danych, ale różnych horyzontów.`,
      resolution:
        "Priorytet bezpieczeństwa: najpierw zabezpiecz płynność (należności, terminy), nadwyżkę zagospodaruj dopiero po ustąpieniu ryzyka w prognozie.",
      agents: ["future", "cfo", "strategist"],
    });
  }
  if (
    has("project-prefinancing") &&
    surplus &&
    (surplus.amountMinor ?? 0) > 0
  ) {
    conflicts.push({
      id: "prefinancing-vs-surplus",
      title: "Konflikt: prefinansowanie projektu kontra nadwyżka",
      description:
        "Projekt grantowy jest prefinansowany ze środków własnych, a jednocześnie scenariusz pokazuje nadwyżkę gotówki swobodnej.",
      resolution:
        "Grant Firewall: najpierw odzyskaj prefinansowanie (wniosek o transzę), nadwyżkę licz dopiero po rozliczeniu projektu.",
      agents: ["ngo", "strategist"],
    });
  }
  if (has("obligation-overdue") && scenarios.some((s) => s.kind === "price-increase")) {
    conflicts.push({
      id: "tax-overdue-vs-growth",
      title: "Konflikt: przeterminowany obowiązek podatkowy kontra scenariusz wzrostu",
      description:
        "TAX zgłasza przeterminowany obowiązek, a STRATEGIST proponuje scenariusz przychodowy. Wzrost nie usuwa zaległości prawnej.",
      resolution:
        "Priorytet legalności: ureguluj obowiązek podatkowy przed wdrażaniem scenariuszy wzrostu.",
      agents: ["tax", "strategist"],
    });
  }
  if (
    has("margin-drop") &&
    has("cost-concentration") &&
    scenarios.some((s) => s.kind === "cost-reduction")
  ) {
    conflicts.push({
      id: "margin-vs-cost-concentration",
      title: "Napięcie: spadek marży przy koncentracji kosztów",
      description:
        "CFO widzi spadek marży i koncentrację kosztów na jednym dostawcy; redukcja tej kategorii może pogłębić zależność albo zakłócić dostawy.",
      resolution:
        "Najpierw zweryfikuj alternatywnego dostawcę, potem redukuj — nie tnij jedynego źródła krytycznego kosztu bez planu B.",
      agents: ["cfo", "strategist"],
    });
  }
  if (
    context.forecastFirstNegativeDate !== null &&
    scenarios.some(
      (s) => s.kind === "dso-reduction" && (s.amountMinor ?? 0) > 0,
    )
  ) {
    conflicts.push({
      id: "forecast-vs-dso",
      title: "Zależność: prognoza ujemna zależy od terminów płatności",
      description: `Prognoza schodzi poniżej zera ${context.forecastFirstNegativeDate}; scenariusz skrócenia DSO uwalnia gotówkę, ale wymaga zgody odbiorców.`,
      resolution:
        "Traktuj DSO jako działanie zapobiegawcze, nie gwarancję: równolegle przygotuj plan B (przesunięcie wydatków, finansowanie pomostowe do decyzji człowieka).",
      agents: ["future", "strategist"],
    });
  }
  const scoutOpportunity = open.some(
    (f) =>
      f.agentId === "scout" &&
      ["growing-buyer", "dormant-buyer", "cash-surplus"].includes(f.type),
  );
  if (
    scoutOpportunity &&
    (has("liquidity-risk") || has("liquidity-buffer-low"))
  ) {
    conflicts.push({
      id: "scout-opportunity-vs-liquidity",
      title: "Konflikt: okazja SCOUT kontra ryzyko płynności FUTURE",
      description:
        "SCOUT widzi okazję sprzedażową lub nadwyżkę, a FUTURE/CFO sygnalizują ryzyko płynności. Inwestowanie uwagi i środków w wzrost przed zabezpieczeniem płynności może pogłębić lukę gotówkową.",
      resolution:
        "Priorytet bezpieczeństwa: najpierw płynność (należności, terminy), okazję SCOUT realizuj działaniami niskokosztowymi (kontakt z klientem) i dopiero potem wydatkami.",
      agents: ["scout", "future", "cfo"],
    });
  }
  if (
    has("legal-obligation-overdue") &&
    scenarios.some((s) => s.kind === "price-increase")
  ) {
    conflicts.push({
      id: "legal-overdue-vs-growth",
      title: "Konflikt: przeterminowany obowiązek prawny kontra scenariusz wzrostu",
      description:
        "LEGAL zgłasza przeterminowany obowiązek compliance, a STRATEGIST proponuje scenariusz przychodowy. Wzrost nie usuwa zaległości prawnej i może zwiększyć ekspozycję.",
      resolution:
        "Priorytet legalności: ureguluj obowiązek prawny przed wdrażaniem scenariuszy wzrostu; LEGAL nie zastępuje porady prawnej.",
      agents: ["legal", "strategist"],
    });
  }
  if (
    has("payment-duplicate-blocked") &&
    (has("payables-overdue") || has("obligation-overdue"))
  ) {
    conflicts.push({
      id: "payment-duplicate-vs-overdue",
      title: "Konflikt: duplikat płatności kontra zaległe zobowiązania",
      description:
        "PAYMENT zablokował identyczny pakiet płatności, a jednocześnie istnieją przeterminowane zobowiązania. Pośpiech w spłacie nie może ominąć blokady duplikatu.",
      resolution:
        "Priorytet bezpieczeństwa: najpierw potwierdź, czy to odrębne zobowiązanie z dokumentem źródłowym, dopiero potem przygotuj nowy pakiet.",
      agents: ["payment", "guardian", "ceo"],
    });
  }
  if (
    has("government-deadline-overdue") &&
    scenarios.some((s) => s.kind === "price-increase")
  ) {
    conflicts.push({
      id: "government-deadline-vs-growth",
      title: "Konflikt: termin urzędowy kontra scenariusz wzrostu",
      description:
        "GOVERNMENT zgłasza minięty termin urzędowy, a STRATEGIST proponuje scenariusz przychodowy.",
      resolution:
        "Priorytet legalności: najpierw sprawa urzędowa i skutki uchybienia, potem wzrost.",
      agents: ["government", "strategist"],
    });
  }
  if (has("memory-conflict") && scenarios.length > 0) {
    conflicts.push({
      id: "memory-conflict-vs-strategy",
      title: "Konflikt: sprzeczne decyzje w pamięci kontra strategia",
      description:
        "MEMORY wykrył sprzeczne aktywne decyzje. Strategia oparta na nieustalonej decyzji właściciela może być błędna.",
      resolution:
        "Najpierw rozstrzygnij konflikt pamięci; CEO nie rekomenduje scenariusza na sprzecznych założeniach.",
      agents: ["memory", "ceo", "strategist"],
    });
  }
  return conflicts;
}

/* ------------------------- Decision packages ------------------------- */

export type DecisionStatus = "proposed" | "accepted" | "rejected" | "deferred";

export interface DecisionOption {
  readonly id: string;
  readonly label: string;
  readonly scenarioKind: ScenarioKind | null;
  readonly impact: ScenarioImpact | null;
  readonly risks: readonly string[];
  readonly score: number | null;
}

export interface DecisionPackageDraft {
  readonly topic: TopicId;
  readonly problem: string;
  readonly options: readonly DecisionOption[];
  readonly redTeam: RedTeamCritique;
  readonly guardian: GuardianVerification;
  readonly ceoRecommendation: string;
  readonly recommendedOptionId: string;
  readonly priorities: readonly CeoPriority[];
  readonly conflicts: readonly CeoConflict[];
  readonly findingIds: readonly string[];
  /** One open package per topic+recommended scenario (dedupe in DB). */
  readonly dedupeKey: string;
}

const TOPIC_SCENARIOS: Record<TopicId, readonly ScenarioKind[]> = {
  liquidity: ["dso-reduction", "cost-reduction", "surplus-buffer"],
  receivables: ["dso-reduction", "price-increase"],
  tax: ["surplus-buffer", "cost-reduction"],
  costs: ["cost-reduction", "price-increase"],
  margin: ["price-increase", "cost-reduction"],
  documents: ["cost-reduction"],
  accounting: ["cost-reduction"],
  grants: ["grant-spending-pace", "surplus-buffer"],
  integrations: [],
  opportunities: ["price-increase", "dso-reduction"],
  compliance: [],
  operations: [],
  learning: [],
  payroll: ["surplus-buffer"],
  government: [],
  payments: ["surplus-buffer"],
  suppliers: ["cost-reduction"],
  memory: [],
  other: ["price-increase", "cost-reduction", "dso-reduction"],
};

/**
 * CEO prepares up to three decision packages — one per top priority —
 * each with STRATEGIST options, RED TEAM critique, GUARDIAN verification
 * and an explicit recommendation. A "do nothing / defer" option is always
 * present; the human decides, agents execute nothing.
 */
export function buildDecisionPackages(input: {
  findings: readonly CollectiveFinding[];
  scenarios: readonly StrategyScenario[];
  guardian: GuardianVerification;
  context: StrategyContext;
}): {
  priorities: CeoPriority[];
  conflicts: CeoConflict[];
  packages: DecisionPackageDraft[];
} {
  const priorities = coordinateFindings(input.findings);
  const conflicts = detectConflicts(input.findings, input.scenarios, input.context);
  const packages: DecisionPackageDraft[] = [];

  const makePackage = (
    topic: TopicId,
    problem: string,
    findingIds: readonly string[],
  ): DecisionPackageDraft | null => {
    const kinds = TOPIC_SCENARIOS[topic];
    const relevant = input.scenarios.filter((s) => kinds.includes(s.kind));
    const chosen = (relevant.length > 0 ? relevant : input.scenarios).slice(0, 3);
    if (chosen.length === 0) return null;
    const options: DecisionOption[] = chosen.map((scenario) => ({
      id: scenario.id,
      label: scenario.title,
      scenarioKind: scenario.kind,
      impact: scenario.impact,
      risks: scenario.risks,
      score: scenario.score.total,
    }));
    options.push({
      id: "status-quo",
      label: "Bez zmian / odroczenie decyzji",
      scenarioKind: null,
      impact: {
        cash90Minor: 0,
        result90Minor: 0,
        revenue90Minor: 0,
        marginDeltaPp: 0,
      },
      risks: ["Problem pozostaje; koszty opóźnienia rosną wraz z horyzontem."],
      score: 0,
    });
    const best = [...chosen].sort((a, b) => b.score.total - a.score.total)[0];
    const blocked = input.guardian.verdict === "block";
    const recommendedOptionId = blocked ? "status-quo" : best.id;
    const conflictNote =
      conflicts.length > 0
        ? ` Wykryte konflikty kolektywu: ${conflicts.map((c) => c.title).join("; ")}. Rozstrzygnięcie CEO: ${conflicts[0].resolution}`
        : "";
    return {
      topic,
      problem,
      options,
      redTeam: best.redTeam,
      guardian: input.guardian,
      ceoRecommendation: blocked
        ? `GUARDIAN zablokował pakiet (${input.guardian.checks.filter((c) => c.status === "block").map((c) => c.label).join(", ")}) — CEO rekomenduje odroczenie do wyjaśnienia.${conflictNote}`
        : `CEO rekomenduje: ${best.title} (ocena ${best.score.total}/100; ${best.score.explanation}). RED TEAM: ${best.redTeam.verdict === "survived" ? "scenariusz przetrwał krytykę" : "wymaga ostrożności — patrz kontrargumenty"}. Decyzja i wykonanie należą do człowieka; agenci niczego nie wykonują.${conflictNote}`,
      recommendedOptionId,
      priorities,
      conflicts,
      findingIds,
      dedupeKey: `ceo:${topic}:${recommendedOptionId}`,
    };
  };

  for (const priority of priorities) {
    const pkg = makePackage(priority.topic, priority.justification, priority.findingIds);
    if (pkg) packages.push(pkg);
  }
  if (packages.length === 0 && input.scenarios.length > 0) {
    const best = input.scenarios[0];
    const pkg = makePackage(
      "other",
      `Brak otwartych ustaleń krytycznych. Najwyżej oceniony scenariusz STRATEGIST: ${best.title} (ocena ${best.score.total}/100) — pakiet przygotowany do decyzji człowieka.`,
      [],
    );
    if (pkg) packages.push(pkg);
  }
  return { priorities, conflicts, packages };
}

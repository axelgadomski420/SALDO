import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BUDGET_CATEGORY_LABELS_PL,
  centerProfitability,
  computeVariance,
  controllingKpis,
  evaluateExpenseCheck,
  forecastYearEnd,
  parseBudgetCsv,
  type ActualInput,
  type BudgetLineInput,
} from "../src/domain/controlling.ts";

const line = (
  costCenterId: string | null,
  category: BudgetLineInput["category"],
  month: number,
  plannedMinor: number,
  costBehavior: BudgetLineInput["costBehavior"] = "na",
): BudgetLineInput => ({
  costCenterId,
  category,
  accountCode: null,
  month,
  plannedMinor,
  costBehavior,
});

const actual = (
  costCenterId: string | null,
  category: ActualInput["category"],
  month: number,
  amountMinor: number,
): ActualInput => ({ costCenterId, category, month, amountMinor });

const varianceLines: BudgetLineInput[] = [
  line("A", "revenue", 1, 100_000),
  line("A", "revenue", 2, 100_000),
  line("A", "revenue", 3, 100_000),
  line("A", "operating_cost", 1, 50_000, "fixed"),
  line("A", "operating_cost", 2, 50_000, "fixed"),
  line("A", "operating_cost", 3, 50_000, "fixed"),
  line("B", "operating_cost", 1, 10_000, "variable"),
  line("B", "operating_cost", 2, 10_000, "variable"),
  line(null, "capex", 1, 200_000),
  line(null, "capex", 6, 200_000),
  line(null, "other_income", 1, 5_000),
  line(null, "other_income", 2, 5_000),
  line(null, "other_cost", 2, 3_000),
];

const varianceActuals: ActualInput[] = [
  actual("A", "revenue", 1, 90_000),
  actual("A", "revenue", 2, 80_000),
  actual("A", "revenue", 3, 999_000), // po throughMonth — ignorowane
  actual("A", "operating_cost", 1, 48_000),
  actual("A", "operating_cost", 2, 47_000),
  actual("B", "operating_cost", 1, 15_000),
  actual("B", "operating_cost", 2, 10_000),
  actual(null, "other_income", 1, 6_000),
  actual(null, "other_cost", 2, 4_000),
  actual(null, "capex", 1, 50_000),
];

test("controlling: wariancja grosz w grosz, favorable/unfavorable, alerty 90% i over", () => {
  const result = computeVariance(varianceLines, varianceActuals, 2);
  const row = (center: string | null, category: string) =>
    result.rows.find((r) => r.costCenterId === center && r.category === category);

  // Przychody poniżej planu: wariancja ujemna (niekorzystna),
  // realizacja 85% < próg 90% -> threshold.
  const revenueA = row("A", "revenue");
  assert.equal(revenueA?.plannedYearMinor, 300_000);
  assert.equal(revenueA?.plannedYtdMinor, 200_000);
  assert.equal(revenueA?.actualYtdMinor, 170_000);
  assert.equal(revenueA?.varianceMinor, -30_000);
  assert.equal(revenueA?.variancePercent, -15.0);
  assert.equal(revenueA?.usedPercent, 85.0);
  assert.equal(revenueA?.alert, "threshold");

  // Koszty poniżej planu: wariancja dodatnia (korzystna),
  // zużycie 95% >= 90% -> threshold, jeszcze nie over.
  const operatingA = row("A", "operating_cost");
  assert.equal(operatingA?.plannedYtdMinor, 100_000);
  assert.equal(operatingA?.actualYtdMinor, 95_000);
  assert.equal(operatingA?.varianceMinor, 5_000);
  assert.equal(operatingA?.variancePercent, 5.0);
  assert.equal(operatingA?.usedPercent, 95.0);
  assert.equal(operatingA?.alert, "threshold");

  // Koszty ponad plan: over.
  const operatingB = row("B", "operating_cost");
  assert.equal(operatingB?.varianceMinor, -5_000);
  assert.equal(operatingB?.usedPercent, 125.0);
  assert.equal(operatingB?.alert, "over");

  // Sumy kategorii i wynik bez CAPEX.
  const operatingTotal = result.totals.find((t) => t.category === "operating_cost");
  assert.equal(operatingTotal?.plannedYearMinor, 170_000);
  assert.equal(operatingTotal?.plannedYtdMinor, 120_000);
  assert.equal(operatingTotal?.actualYtdMinor, 120_000);
  assert.equal(operatingTotal?.varianceMinor, 0);
  assert.equal(result.result.plannedYearMinor, 137_000);
  assert.equal(result.result.plannedYtdMinor, 87_000);
  assert.equal(result.result.actualYtdMinor, 52_000);
  assert.equal(result.result.varianceMinor, -35_000);
  assert.equal(result.result.variancePercent, -40.2);
  assert.equal(result.capex.plannedYearMinor, 400_000);
  assert.equal(result.capex.actualYtdMinor, 50_000);
  assert.equal(result.capex.varianceMinor, 150_000);
  assert.equal(result.capex.alert, "none");
  assert.equal(result.totals.length, 5);

  // Inny próg: 50% zdejmuje alert przychodów, 96% zdejmuje alert kosztów A.
  const low = computeVariance(varianceLines, varianceActuals, 2, 5000);
  assert.equal(
    low.rows.find((r) => r.costCenterId === "A" && r.category === "revenue")?.alert,
    "none",
  );
  const high = computeVariance(varianceLines, varianceActuals, 2, 9600);
  assert.equal(
    high.rows.find((r) => r.costCenterId === "A" && r.category === "operating_cost")
      ?.alert,
    "none",
  );
});

test("controlling: wykonanie bez planu YTD — procenty null, koszt over, przychód bez alertu", () => {
  const result = computeVariance(
    [],
    [actual("X", "operating_cost", 1, 12_345), actual("X", "revenue", 1, 50_000)],
    1,
  );
  const cost = result.rows.find((r) => r.category === "operating_cost");
  assert.equal(cost?.plannedYtdMinor, 0);
  assert.equal(cost?.varianceMinor, -12_345);
  assert.equal(cost?.variancePercent, null);
  assert.equal(cost?.usedPercent, null);
  assert.equal(cost?.alert, "over");
  const revenue = result.rows.find((r) => r.category === "revenue");
  assert.equal(revenue?.varianceMinor, 50_000);
  assert.equal(revenue?.alert, "none");
});

test("controlling: forecast run-rate, zobowiązania i konserwatywne przychody", () => {
  const lines: BudgetLineInput[] = [
    ...Array.from({ length: 12 }, (_, i) => line("A", "revenue", i + 1, 100_000)),
    ...Array.from({ length: 12 }, (_, i) =>
      line("A", "operating_cost", i + 1, 30_000),
    ),
    line(null, "capex", 6, 100_000),
  ];
  const actuals: ActualInput[] = [
    actual("A", "revenue", 1, 80_000),
    actual("A", "revenue", 2, 80_000),
    actual("A", "revenue", 3, 80_000),
    actual("A", "operating_cost", 1, 40_000),
    actual("A", "operating_cost", 2, 40_000),
    actual("A", "operating_cost", 3, 40_000),
    actual(null, "capex", 2, 50_000),
  ];

  const forecast = forecastYearEnd(lines, actuals, 3, {
    operating_cost: 400_000,
  });
  const of = (category: string) =>
    forecast.categories.find((c) => c.category === category);

  // Koszty: actual 120k + max(plan 270k, run-rate 360k, zobowiązania 400k).
  assert.equal(of("operating_cost")?.planRemainingMinor, 270_000);
  assert.equal(of("operating_cost")?.runRateRemainingMinor, 360_000);
  assert.equal(of("operating_cost")?.runRateForecastMinor, 480_000);
  assert.equal(of("operating_cost")?.forecastMinor, 520_000);
  // Bez zobowiązań wygrywa run-rate.
  const noCommitments = forecastYearEnd(lines, actuals, 3);
  assert.equal(
    noCommitments.categories.find((c) => c.category === "operating_cost")
      ?.forecastMinor,
    480_000,
  );

  // Przychody od 3 miesięcy: actual 240k + min(plan 900k, run-rate 720k).
  assert.equal(of("revenue")?.runRateRemainingMinor, 720_000);
  assert.equal(of("revenue")?.forecastMinor, 960_000);
  assert.equal(of("revenue")?.forecastVarianceMinor, -240_000);

  // CAPEX osobno, poza wynikiem: 50k + max(plan 100k, run-rate 150k).
  assert.equal(forecast.capex.forecastMinor, 200_000);
  assert.equal(forecast.result.plannedYearMinor, 840_000);
  assert.equal(forecast.result.actualYtdMinor, 120_000);
  assert.equal(forecast.result.forecastMinor, 440_000);
  assert.equal(forecast.result.varianceMinor, -400_000);

  // Przed 3 miesiącami przychody idą planem, nie run-rate.
  const early = forecastYearEnd(
    Array.from({ length: 12 }, (_, i) => line("A", "revenue", i + 1, 100_000)),
    [actual("A", "revenue", 1, 50_000), actual("A", "revenue", 2, 50_000)],
    2,
  );
  const earlyRevenue = early.categories.find((c) => c.category === "revenue");
  assert.equal(earlyRevenue?.runRateRemainingMinor, 500_000);
  assert.equal(earlyRevenue?.forecastMinor, 1_100_000);

  // throughMonth 0: brak run-rate, prognoza = plan; 12: prognoza = wykonanie.
  const start = forecastYearEnd(lines, [], 0);
  const startOperating = start.categories.find(
    (c) => c.category === "operating_cost",
  );
  assert.equal(startOperating?.runRateRemainingMinor, null);
  assert.equal(startOperating?.runRateForecastMinor, null);
  assert.equal(startOperating?.forecastMinor, 360_000);
  const end = forecastYearEnd(lines, actuals, 12);
  assert.equal(
    end.categories.find((c) => c.category === "revenue")?.forecastMinor,
    240_000,
  );

  // Zaokrąglenie run-rate do grosza: 100 gr / 7 mies. * 5 = 71,42 -> 71.
  const rounding = forecastYearEnd(
    [],
    [actual("A", "operating_cost", 1, 100)],
    7,
  );
  assert.equal(
    rounding.categories.find((c) => c.category === "operating_cost")
      ?.runRateRemainingMinor,
    71,
  );
});

test("controlling: KPI, break-even i null przy brakach danych", () => {
  const kpis = controllingKpis({
    revenueMinor: 1_000_000,
    operatingCostMinor: 800_000,
    fixedCostMinor: 300_000,
    variableCostMinor: 500_000,
    depreciationMinor: 50_000,
    receivablesMinor: 200_000,
    payablesMinor: 150_000,
    purchaseCostMinor: 600_000,
    cashMinor: 400_000,
    periodDays: 90,
  });
  assert.equal(kpis.resultMinor, 200_000);
  assert.equal(kpis.marginPercent, 20.0);
  assert.equal(kpis.ebitdaMinor, 250_000);
  assert.equal(kpis.ebitdaMarginPercent, 25.0);
  assert.equal(kpis.fixedSharePercent, 37.5);
  // 300k / ((1000k-500k)/1000k) = 600k.
  assert.equal(kpis.breakEvenRevenueMinor, 600_000);
  assert.equal(kpis.dsoDays, 18.0);
  assert.equal(kpis.dpoDays, 22.5);
  // Średni miesięczny koszt: 800k/90*(365/12) = 270 370,37; 400k/270 370 = 1,5.
  assert.equal(kpis.liquidityMonths, 1.5);
  assert.deepEqual(kpis.notesPl, []);

  const missing = controllingKpis({
    revenueMinor: 500_000,
    operatingCostMinor: 600_000,
    fixedCostMinor: 100_000,
    variableCostMinor: 500_000,
    depreciationMinor: null,
    receivablesMinor: null,
    payablesMinor: null,
    purchaseCostMinor: null,
    cashMinor: null,
    periodDays: 30,
  });
  assert.equal(missing.resultMinor, -100_000);
  assert.equal(missing.marginPercent, -20.0);
  assert.equal(missing.ebitdaMinor, null);
  assert.equal(missing.ebitdaMarginPercent, null);
  assert.equal(missing.dsoDays, null);
  assert.equal(missing.dpoDays, null);
  assert.equal(missing.liquidityMonths, null);
  // Koszty zmienne = przychody: marża kontrybucyjna zerowa, brak progu.
  assert.equal(missing.breakEvenRevenueMinor, null);
  assert.ok(missing.notesPl.length >= 4);
  assert.ok(missing.notesPl.some((note) => note.includes("EBITDA")));

  const noRevenue = controllingKpis({
    revenueMinor: 0,
    operatingCostMinor: 0,
    fixedCostMinor: 0,
    variableCostMinor: 0,
    depreciationMinor: 0,
    receivablesMinor: 0,
    payablesMinor: 0,
    purchaseCostMinor: 0,
    cashMinor: 0,
    periodDays: 30,
  });
  assert.equal(noRevenue.marginPercent, null);
  assert.equal(noRevenue.fixedSharePercent, null);
  assert.equal(noRevenue.breakEvenRevenueMinor, null);
  assert.equal(noRevenue.dsoDays, null);
  assert.equal(noRevenue.dpoDays, null);
  assert.equal(noRevenue.liquidityMonths, null);
});

test("controlling: rentowność centrów, nieprzypisane na końcu", () => {
  const centers = centerProfitability(varianceLines, varianceActuals, 2);
  assert.deepEqual(
    centers.map((c) => c.costCenterId),
    ["A", "B", null],
  );
  const [a, b, unassigned] = centers;
  assert.equal(a.revenueMinor, 170_000);
  assert.equal(a.plannedRevenueMinor, 200_000);
  assert.equal(a.costMinor, 95_000);
  assert.equal(a.plannedCostMinor, 100_000);
  assert.equal(a.resultMinor, 75_000);
  assert.equal(a.plannedResultMinor, 100_000);
  assert.equal(a.marginPercent, 44.1);
  assert.equal(b.revenueMinor, 0);
  assert.equal(b.resultMinor, -25_000);
  assert.equal(b.marginPercent, null);
  assert.equal(unassigned.revenueMinor, 6_000);
  assert.equal(unassigned.costMinor, 4_000);
  assert.equal(unassigned.capexMinor, 50_000);
  assert.equal(unassigned.plannedCapexMinor, 200_000);
  assert.equal(unassigned.resultMinor, 2_000);
  assert.equal(unassigned.marginPercent, 33.3);
});

test("controlling: CSV polskie kwoty, separator ; i , błędy per linia", () => {
  const semicolon = parseBudgetCsv(
    [
      "center_code;category;account_code;month;amount;cost_behavior",
      "SPRZ;revenue;700;1;1 000,50;na",
      ";operating_cost;;2;2.500,00;fixed",
      "OPS;operating_cost;401;13;100,00;variable",
      "OPS;zla_kategoria;401;3;100,00;na",
      "OPS;capex;080;3;abc;na",
      "OPS;capex;080;3;10,123;na",
      "OPS;other_cost;409;3;-50,00;zmienny",
      "",
      "ADM;operating_cost;402;4;1\u00a0000,50;stały",
    ].join("\n"),
  );
  assert.equal(semicolon.rows.length, 3);
  assert.deepEqual(semicolon.rows[0], {
    centerCode: "SPRZ",
    category: "revenue",
    accountCode: "700",
    month: 1,
    plannedMinor: 100_050,
    costBehavior: "na",
  });
  assert.deepEqual(semicolon.rows[1], {
    centerCode: null,
    category: "operating_cost",
    accountCode: null,
    month: 2,
    plannedMinor: 250_000,
    costBehavior: "fixed",
  });
  assert.equal(semicolon.rows[2].plannedMinor, 100_050);
  assert.equal(semicolon.rows[2].costBehavior, "fixed");
  assert.equal(semicolon.errors.length, 5);
  assert.ok(semicolon.errors[0].startsWith("Linia 4:"));
  assert.ok(semicolon.errors[1].startsWith("Linia 5:"));
  assert.ok(semicolon.errors[2].startsWith("Linia 6:"));
  assert.ok(semicolon.errors[3].startsWith("Linia 7:"));
  assert.ok(semicolon.errors[4].startsWith("Linia 8:"));

  const comma = parseBudgetCsv(
    [
      "center_code,category,account_code,month,amount,cost_behavior",
      'SPRZ,revenue,700,1,"1 000,50",na',
      "SPRZ,revenue,700,2,100.25,na",
    ].join("\n"),
  );
  assert.deepEqual(comma.errors, []);
  assert.equal(comma.rows[0].plannedMinor, 100_050);
  assert.equal(comma.rows[1].plannedMinor, 10_025);

  const empty = parseBudgetCsv("");
  assert.equal(empty.rows.length, 0);
  assert.equal(empty.errors.length, 1);
  const badHeader = parseBudgetCsv("foo;bar\n1;2");
  assert.equal(badHeader.rows.length, 0);
  assert.ok(badHeader.errors.some((e) => e.includes("brak wymaganych kolumn")));
});

test("controlling: expense check — within, soft block i uzasadnienie", () => {
  const within = evaluateExpenseCheck({
    plannedYtdMinor: 100_000,
    actualYtdMinor: 60_000,
    amountMinor: 40_000, // dokładnie na granicy planu
  });
  assert.equal(within.status, "within_budget");
  assert.equal(within.remainingMinor, 0);
  assert.equal(within.overByMinor, 0);

  const blocked = evaluateExpenseCheck({
    plannedYtdMinor: 100_000,
    actualYtdMinor: 95_000,
    amountMinor: 20_000,
  });
  assert.equal(blocked.status, "soft_block");
  assert.equal(blocked.remainingMinor, -15_000);
  assert.equal(blocked.overByMinor, 15_000);
  assert.equal(blocked.justificationAccepted, false);

  const shortJustification = evaluateExpenseCheck({
    plannedYtdMinor: 100_000,
    actualYtdMinor: 95_000,
    amountMinor: 20_000,
    justification: "  pilne  ",
  });
  assert.equal(shortJustification.status, "soft_block");

  const justified = evaluateExpenseCheck({
    plannedYtdMinor: 100_000,
    actualYtdMinor: 95_000,
    amountMinor: 20_000,
    justification: "Awaria serwera, wymiana konieczna",
  });
  assert.equal(justified.status, "soft_block_justified");
  assert.equal(justified.justificationAccepted, true);
  assert.equal(justified.overByMinor, 15_000);

  assert.throws(
    () =>
      evaluateExpenseCheck({
        plannedYtdMinor: 100_000,
        actualYtdMinor: 0,
        amountMinor: 0,
      }),
    RangeError,
  );
});

test("controlling: etykiety kategorii PL", () => {
  assert.equal(BUDGET_CATEGORY_LABELS_PL.revenue, "Przychody");
  assert.equal(BUDGET_CATEGORY_LABELS_PL.capex, "Nakłady inwestycyjne (CAPEX)");
});

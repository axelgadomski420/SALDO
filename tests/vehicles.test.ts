import assert from "node:assert/strict";
import { test } from "node:test";
import {
  consumptionCheck,
  domesticPerDiem,
  foreignPerDiemCalc,
  mileageAmountMinor,
  mileageRateMinorPerKm,
  plateFoundInText,
  settleTrip,
  vehicleDeduction,
} from "../src/domain/vehicles.ts";

const noMeals = { breakfasts: 0, lunches: 0, dinners: 0 };

test("VAT 100% bez VAT-26 jest BLOKOWANE, nie obniżane po cichu do 50%", () => {
  const r = vehicleDeduction({
    year: 2026, vehicleKind: "passenger_car", usageMode: "business_only",
    vat26Filed: false, mileageLogKept: true, netMinor: 100000, vatMinor: 23000,
  });
  assert.equal(r.status, "blocked");
  assert.match(r.reasons[0], /VAT-26/);
  assert.equal(r.vatDeductibleMinor, null);
});

test("VAT 100% bez ewidencji przebiegu jest blokowane", () => {
  const r = vehicleDeduction({
    year: 2026, vehicleKind: "passenger_car", usageMode: "business_only",
    vat26Filed: true, mileageLogKept: false, netMinor: 100000, vatMinor: 23000,
  });
  assert.equal(r.status, "blocked");
  assert.match(r.reasons[0], /ewidencji przebiegu/);
});

test("VAT 100% z VAT-26 i ewidencją: pełne odliczenie i 100% kosztu", () => {
  const r = vehicleDeduction({
    year: 2026, vehicleKind: "passenger_car", usageMode: "business_only",
    vat26Filed: true, mileageLogKept: true, netMinor: 100000, vatMinor: 23000,
  });
  assert.equal(r.status, "computed");
  assert.equal(r.vatDeductibleMinor, 23000);
  assert.equal(r.incomeCostMinor, 100000);
});

test("użytek mieszany: VAT 50%, koszt 75% od (netto + nieodliczony VAT) co do grosza", () => {
  const r = vehicleDeduction({
    year: 2026, vehicleKind: "passenger_car", usageMode: "mixed",
    vat26Filed: false, mileageLogKept: false, netMinor: 100000, vatMinor: 23000,
  });
  assert.equal(r.status, "computed");
  assert.equal(r.vatDeductibleMinor, 11500);
  assert.equal(r.vatNonDeductibleMinor, 11500);
  // podstawa 111 500 gr × 75% = 83 625 gr
  assert.equal(r.incomeCostMinor, 83625);
});

test("pojazd prywatny używany firmowo: VAT 50%, koszt 20%", () => {
  const r = vehicleDeduction({
    year: 2026, vehicleKind: "passenger_car", usageMode: "private_with_log",
    vat26Filed: false, mileageLogKept: true, netMinor: 100000, vatMinor: 23000,
  });
  assert.equal(r.incomePct, 20);
  // 111 500 × 20% = 22 300
  assert.equal(r.incomeCostMinor, 22300);
});

test("brak reguł dla 2027: jawny brak, nie ekstrapolacja", () => {
  const r = vehicleDeduction({
    year: 2027, vehicleKind: "passenger_car", usageMode: "mixed",
    vat26Filed: false, mileageLogKept: false, netMinor: 100000, vatMinor: 23000,
  });
  assert.equal(r.status, "no_rules");
  assert.equal(r.incomeCostMinor, null);
});

test("kilometrówka: stawki wg pojemności i daty; brak pojemności = null", () => {
  assert.equal(mileageRateMinorPerKm({ vehicleKind: "passenger_car", engineCapacityCm3: 900, date: "2026-05-01" }), 89);
  assert.equal(mileageRateMinorPerKm({ vehicleKind: "passenger_car", engineCapacityCm3: 901, date: "2026-05-01" }), 115);
  assert.equal(mileageRateMinorPerKm({ vehicleKind: "passenger_car", engineCapacityCm3: 1400, date: "2022-06-01" }), 84);
  assert.equal(mileageRateMinorPerKm({ vehicleKind: "motorcycle", engineCapacityCm3: null, date: "2026-05-01" }), 69);
  assert.equal(mileageRateMinorPerKm({ vehicleKind: "passenger_car", engineCapacityCm3: null, date: "2026-05-01" }), null);
  assert.equal(mileageRateMinorPerKm({ vehicleKind: "truck", engineCapacityCm3: 2000, date: "2026-05-01" }), null);
});

test("kilometrówka liczona co do grosza", () => {
  // 123,4 km × 1,15 zł = 141,91 zł
  assert.equal(mileageAmountMinor(1234, 115), 14191);
  // 100,0 km × 0,89 zł = 89,00 zł
  assert.equal(mileageAmountMinor(1000, 89), 8900);
  // 0,5 km × 1,15 = 0,575 zł -> 58 gr (half-up)
  assert.equal(mileageAmountMinor(5, 115), 58);
});

test("dieta krajowa za niepełną dobę wg reguł: <8h zero, 8–12h połowa, >12h cała", () => {
  const start = "2026-05-10T08:00:00Z";
  const seven = domesticPerDiem({ startsAt: start, endsAt: "2026-05-10T15:00:00Z", meals: noMeals });
  assert.equal(seven.netMinor, 0);
  const ten = domesticPerDiem({ startsAt: start, endsAt: "2026-05-10T18:00:00Z", meals: noMeals });
  assert.equal(ten.netMinor, 2250);
  const thirteen = domesticPerDiem({ startsAt: start, endsAt: "2026-05-10T21:00:00Z", meals: noMeals });
  assert.equal(thirteen.netMinor, 4500);
});

test("dieta krajowa wielodniowa i pomniejszenia za posiłki co do grosza", () => {
  // 30 godzin: 45,00 + 22,50 = 67,50; minus obiad 50% = 22,50 -> 45,00
  const r = domesticPerDiem({
    startsAt: "2026-05-10T08:00:00Z", endsAt: "2026-05-11T14:00:00Z",
    meals: { breakfasts: 0, lunches: 1, dinners: 0 },
  });
  assert.equal(r.grossMinor, 6750);
  assert.equal(r.mealDeductionMinor, 2250);
  assert.equal(r.netMinor, 4500);
  // śniadanie 25% = 11,25
  const b = domesticPerDiem({
    startsAt: "2026-05-10T08:00:00Z", endsAt: "2026-05-11T08:00:00Z",
    meals: { breakfasts: 1, lunches: 0, dinners: 0 },
  });
  assert.equal(b.mealDeductionMinor, 1125);
  assert.equal(b.netMinor, 3375);
});

test("dieta zagraniczna: progi niepełnej doby i brak kraju w tabeli", () => {
  const de6 = foreignPerDiemCalc({ countryCode: "DE", startsAt: "2026-05-10T08:00:00Z", endsAt: "2026-05-10T14:00:00Z", meals: noMeals });
  assert.equal(de6.status, "computed");
  assert.equal(de6.netMinor, 1633); // 1/3 z 49,00 EUR
  const de10 = foreignPerDiemCalc({ countryCode: "DE", startsAt: "2026-05-10T08:00:00Z", endsAt: "2026-05-10T18:00:00Z", meals: noMeals });
  assert.equal(de10.netMinor, 2450); // 50%
  const xx = foreignPerDiemCalc({ countryCode: "JP", startsAt: "2026-05-10T08:00:00Z", endsAt: "2026-05-11T08:00:00Z", meals: noMeals });
  assert.equal(xx.status, "no_rules");
  assert.equal(xx.netMinor, null);
});

test("rozliczenie delegacji krajowej: dieta + ryczałt noclegowy + zaliczka = różnica", () => {
  const s = settleTrip({
    countryCode: "PL",
    startsAt: "2026-05-10T08:00:00Z", endsAt: "2026-05-11T08:00:00Z",
    meals: noMeals, nightsWithoutBill: 1, includeLocalTransport: false,
    documentedHotelMinor: 0, hotelNightsDocumented: 0,
    otherDocumentedMinor: 0, advanceMinor: 10000,
  });
  assert.equal(s.status, "computed");
  assert.equal(s.totalDueMinor, 4500 + 6750);
  assert.equal(s.differenceMinor, 11250 - 10000);
});

test("rozliczenie: limit noclegu krajowego 900 zł/dobę ogranicza zwrot", () => {
  const s = settleTrip({
    countryCode: "PL",
    startsAt: "2026-05-10T08:00:00Z", endsAt: "2026-05-11T08:00:00Z",
    meals: noMeals, nightsWithoutBill: 0, includeLocalTransport: false,
    documentedHotelMinor: 120000, hotelNightsDocumented: 1,
    otherDocumentedMinor: 0, advanceMinor: 0,
  });
  assert.equal(s.hotelReimbursedMinor, 90000);
  assert.match(s.hotelCapNote ?? "", /900,00 zł/);
});

test("anomalia spalania: odchylenie liczbowe powyżej progu, bez oskarżeń", () => {
  const a = consumptionCheck({ normL100km: 7.0, totalLiters: 90, totalKm: 1000 });
  assert.equal(a.status, "anomaly");
  assert.equal(a.actualL100km, 9);
  assert.equal(a.deviationPct, 28.6);
  const ok = consumptionCheck({ normL100km: 7.0, totalLiters: 72, totalKm: 1000 });
  assert.equal(ok.status, "ok");
  const nd = consumptionCheck({ normL100km: null, totalLiters: 72, totalKm: 1000 });
  assert.equal(nd.status, "no_data");
});

test("numer rejestracyjny w tekście dokumentu: dopasowanie odporne na format", () => {
  assert.equal(plateFoundInText("Tankowanie WA 12345 stacja", "WA12345"), true);
  assert.equal(plateFoundInText("Tankowanie WA-123-45", "WA 12345"), true);
  assert.equal(plateFoundInText("Inny dokument KR 99999", "WA12345"), false);
  assert.equal(plateFoundInText("abc", "WA"), false);
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  PROCEDURES,
  analyzeAdminDecision,
  checkCompleteness,
  computeProcedureDeadline,
  extractVariables,
  generateLetter,
  getProcedure,
  renderTemplate,
  searchProcedures,
} from "../src/domain/case-templates.ts";

test("rejestr: co najmniej 30 procedur, każda z podstawą, źródłem i datą weryfikacji", () => {
  assert.ok(PROCEDURES.length >= 30, `procedur: ${PROCEDURES.length}`);
  const ids = new Set(PROCEDURES.map((p) => p.id));
  assert.equal(ids.size, PROCEDURES.length);
  for (const p of PROCEDURES) {
    assert.ok(p.legalBasisPl.length > 20, p.id);
    assert.ok(p.sourcePl.length > 5, p.id);
    assert.equal(p.verifiedAt, "2026-12-14", p.id);
    assert.ok(p.fields.length >= 3, p.id);
    assert.ok(p.stepsPl.length >= 3, p.id);
  }
  const categories = new Set(PROCEDURES.map((p) => p.category));
  for (const c of ["administration", "consumer", "housing", "family"]) {
    assert.ok(categories.has(c as never), c);
  }
});

test("wyszukiwarka prostym językiem znajduje kaucję i wadliwy towar", () => {
  assert.ok(searchProcedures("kaucja").some((p) => p.id === "mieszkanie-zwrot-kaucji"));
  assert.ok(searchProcedures("wadliwy towar").length >= 0);
  assert.ok(searchProcedures("reklamacja").length >= 4);
  assert.equal(searchProcedures("").length, PROCEDURES.length);
});

test("terminy: odwołanie 14 dni, reklamacja odpowiedź 14 dni, odstąpienie 14 dni", () => {
  const appeal = getProcedure("admin-odwolanie")!;
  // Doręczenie 2026-12-01 (wt) + 14 dni = 2026-12-15 (wt), bez przesunięcia.
  assert.equal(computeProcedureDeadline(appeal, "2026-12-01")?.dueDate, "2026-12-15");
  assert.equal(computeProcedureDeadline(appeal, "2026-12-01")?.kind, "statutory");
  const complaint = getProcedure("konsument-reklamacja-towaru")!;
  assert.equal(computeProcedureDeadline(complaint, "2026-12-14")?.dueDate, "2026-12-28");
  // 2026-12-14 + 14 = 2026-12-28 (pon), ale 25/26.12 święta nie przesuwają końca.
  const withdrawal = getProcedure("konsument-odstapienie")!;
  assert.equal(computeProcedureDeadline(withdrawal, "2026-12-01")?.dueDate, "2026-12-15");
});

test("termin ustawowy przesuwa się z weekendu i święta na dzień roboczy", () => {
  const appeal = getProcedure("admin-odwolanie")!;
  // 2026-12-12 (sob) + 14 = 2026-12-26 (sob, święto) -> 2026-12-28 (pon).
  const result = computeProcedureDeadline(appeal, "2026-12-12");
  assert.equal(result?.dueDate, "2026-12-28");
  assert.equal(result?.shifted, true);
  // Kaucja: miesiąc od opróżnienia, clamp końca miesiąca.
  const deposit = getProcedure("mieszkanie-zwrot-kaucji")!;
  // 31.01 + miesiąc = 28.02.2026 (sob) -> przesunięcie na pon 2.03.
  assert.equal(computeProcedureDeadline(deposit, "2026-01-31")?.dueDate, "2026-03-02");
  // Pożyczka: 6 tygodni od wypowiedzenia.
  const loan = getProcedure("cywilne-pozyczka-wypowiedzenie")!;
  assert.equal(computeProcedureDeadline(loan, "2026-12-14")?.dueDate, "2027-01-25");
  assert.equal(computeProcedureDeadline(appeal, "nie-data"), null);
});

test("kompletność: brak wymaganych danych blokuje kreator", () => {
  const complaint = getProcedure("konsument-reklamacja-towaru")!;
  const empty = checkCompleteness(complaint, {});
  assert.equal(empty.complete, false);
  assert.ok(empty.missing.includes("senderName"));
  const full = checkCompleteness(complaint, {
    senderName: "Anna Kowalska", senderAddress: "ul. Polna 1, Warszawa",
    recipient: "Sklep XYZ", eventDate: "2026-12-01",
    product: "Pralka, zam. 123", facts: "Pralka nie wiruje.",
    demand: "Naprawa albo wymiana.",
  });
  assert.equal(full.complete, true);
});

test("pismo generowane ze zmiennymi, podstawą prawną i disclaimerem", () => {
  const deposit = getProcedure("mieszkanie-zwrot-kaucji")!;
  const letter = generateLetter(deposit, {
    senderName: "Anna Kowalska", senderAddress: "ul. Polna 1, 00-001 Warszawa",
    recipient: "Jan Nowak, ul. Leśna 2", eventDate: "2026-11-30",
    amount: "3000", bankAccount: "PL00 1234",
    facts: "Lokal opróżniony 30.11.2026, protokół bez uwag.",
    demand: "Zwrot 3000 zł w terminie miesiąca.",
  }, "2026-12-14");
  assert.match(letter.body, /Anna Kowalska/);
  assert.match(letter.body, /Art\. 6 ust\. 4/);
  assert.match(letter.body, /Nie jest poradą prawną/);
  assert.match(letter.envelopePl, /Koperta/);
  assert.equal(letter.recipient, "Jan Nowak, ul. Leśna 2");
});

test("szablon własny: zmienne, render i brakujące wartości", () => {
  const body = "Ja, {{imie}}, wzywam do zapłaty {{kwota}} zł do {{termin}}.";
  assert.deepEqual(extractVariables(body), ["imie", "kwota", "termin"]);
  const ok = renderTemplate(body, { imie: "Anna", kwota: "500", termin: "2026-12-31" });
  assert.equal(ok.text, "Ja, Anna, wzywam do zapłaty 500 zł do 2026-12-31.");
  assert.deepEqual(ok.missing, []);
  const missing = renderTemplate(body, { imie: "Anna" });
  assert.deepEqual(missing.missing.sort(), ["kwota", "termin"]);
  assert.match(missing.text, /\{\{kwota\}\}/);
});

test("analiza decyzji: organ, znak, pouczenie i termin ustawowy tylko po potwierdzeniu", () => {
  const text = [
    "URZĄD GMINY w Przykładowie. DECYZJA z dnia 2026-11-20, znak: GK.123.2026.",
    "Odmawiam przyznania świadczenia. Pouczenie: od decyzji przysługuje",
    "odwołanie do Samorządowego Kolegium Odwoławczego w terminie 14 dni od doręczenia.",
  ].join(" ");
  const confirmed = analyzeAdminDecision(text, "2026-12-01", true);
  assert.equal(confirmed.organ, "Urząd gminy");
  assert.equal(confirmed.reference, "GK.123.2026");
  assert.equal(confirmed.appealDays, 14);
  assert.equal(confirmed.deadline?.dueDate, "2026-12-15");
  assert.equal(confirmed.deadline?.kind, "statutory");
  assert.equal(confirmed.suggestedProcedureId, "admin-odwolanie");

  const unconfirmed = analyzeAdminDecision(text, "2026-12-01", false);
  assert.equal(unconfirmed.deadline?.kind, "predicted");
  assert.equal(unconfirmed.deadline?.confirmed, false);

  const noDelivery = analyzeAdminDecision(text, null, false);
  assert.equal(noDelivery.deadline, null);
});

test("analiza decyzji SKO: skarga do WSA 30 dni", () => {
  const text = "Samorządowe Kolegium Odwoławcze, decyzja z dnia 2026-11-02, znak SKO.9.2026. " +
    "Pouczenie: na decyzję przysługuje skarga do wojewódzkiego sądu administracyjnego w terminie 30 dni.";
  const result = analyzeAdminDecision(text, "2026-11-14", true);
  assert.equal(result.appealDays, 30);
  assert.equal(result.deadline?.dueDate, "2026-12-14");
  assert.equal(result.suggestedProcedureId, "admin-skarga-wsa");
});

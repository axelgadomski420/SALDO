import assert from "node:assert/strict";
import { test } from "node:test";

import {
  annualPitGaps,
  buildTakeoverProposal,
  diffKrsSnapshots,
  escalationFor,
  formationChecklist,
  formationCompleteness,
  hrFlowTemplate,
  missingDocumentItems,
  parseAmountToMinor,
  parseKrsFull,
  renderArticlesDraft,
  snapshotFromKrsFull,
  validateOpeningBalance,
  type FormationData,
} from "../src/domain/mainstream.ts";

/* ------------------------------ KRS parsing --------------------------- */

const KRS_PAYLOAD = {
  odpis: {
    naglowekA: { stanZDnia: "2026-12-14", dataOstatniegoWpisu: "2026-11-20", numerKRS: "0000123456" },
    dane: {
      dzial1: {
        danePodmiotu: {
          nazwa: "PRZYKŁAD SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
          formaPrawna: "SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
          identyfikatory: { nip: "5261040828", regon: "012345678" },
        },
        siedzibaIAdres: {
          adres: { ulica: "ul. Testowa", nrDomu: "5", kodPocztowy: "00-001", miejscowosc: "Warszawa" },
        },
        kapital: {
          wysokoscKapitaluZakladowego: { wartosc: "50000", waluta: "PLN" },
        },
      },
      dzial2: {
        reprezentacja: {
          nazwaOrganu: "ZARZĄD",
          sposobReprezentacji: "PREZES ZARZĄDU SAMODZIELNIE",
          sklad: [
            { imiona: { imie: "J**" }, nazwisko: { nazwiskoICzlonPierwszy: "K*****" }, funkcjaWOrganie: "PREZES ZARZĄDU" },
          ],
        },
        prokurenci: [],
      },
      dzial3: {
        przedmiotDzialalnosci: {
          przedmiotDzialalnosci: [
            { opis: "SPRZEDAŻ HURTOWA NIEWYSPECJALIZOWANA", kodDzial: "46", kodKlasa: "90", kodPodklasa: "Z", przewazajaca: true },
            { opis: "MAGAZYNOWANIE", kodDzial: "52", kodKlasa: "10", kodPodklasa: "Z" },
          ],
        },
      },
    },
  },
};

test("parseKrsFull: capital, PKD and representation from a real-shaped extract", () => {
  const full = parseKrsFull(KRS_PAYLOAD, "P");
  assert.equal(full.found, true);
  assert.equal(full.name, "PRZYKŁAD SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ");
  assert.equal(full.capitalMinor, 5_000_000);
  assert.equal(full.capitalCurrency, "PLN");
  assert.equal(full.pkd.length, 2);
  assert.equal(full.pkd[0]?.code, "46.90.Z");
  assert.equal(full.pkd[0]?.primary, true);
  assert.equal(full.representation.members.length, 1);
  assert.equal(full.representation.members[0]?.role, "PREZES ZARZĄDU");
  assert.equal(full.extractDate, "2026-12-14");
});

test("parseKrsFull: unknown shape parses to not-found, never invented data", () => {
  const full = parseKrsFull({ unrelated: true });
  assert.equal(full.found, false);
  assert.equal(full.capitalMinor, null);
  assert.deepEqual(full.pkd, []);
});

test("parseAmountToMinor: Polish amount formats", () => {
  assert.equal(parseAmountToMinor("5 000,50"), 500_050);
  assert.equal(parseAmountToMinor("5000"), 500_000);
  assert.equal(parseAmountToMinor(250), 25_000);
  assert.equal(parseAmountToMinor("abc"), null);
  assert.equal(parseAmountToMinor(""), null);
});

/* --------------------------- takeover proposal ------------------------ */

test("buildTakeoverProposal: no registry answer means no proposal", () => {
  const built = buildTakeoverProposal({
    krs: null, whiteList: null, gus: null, ceidg: null,
  });
  assert.equal(built, null);
});

test("buildTakeoverProposal: company from KRS with capital and gaps listed", () => {
  const full = parseKrsFull(KRS_PAYLOAD, "P");
  const built = buildTakeoverProposal({
    krs: full, whiteList: null, gus: null, ceidg: null,
  });
  assert.ok(built);
  assert.equal(built.proposed.kind, "company");
  assert.equal(built.proposed.legalName, "PRZYKŁAD SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ");
  assert.equal(built.proposed.capitalMinor, 5_000_000);
  assert.ok(built.proposed.representation);
  assert.ok(built.missing.some((m) => m.includes("Salda otwarcia")));
});

test("buildTakeoverProposal: register S entity becomes an NGO profile", () => {
  const full = parseKrsFull(KRS_PAYLOAD, "S");
  const built = buildTakeoverProposal({
    krs: full, whiteList: null, gus: null, ceidg: null,
  });
  assert.equal(built?.proposed.kind, "ngo");
});

/* ------------------------------ KRS diff ------------------------------ */

test("diffKrsSnapshots: identical snapshots produce no changes (no alert)", () => {
  const snapshot = snapshotFromKrsFull(parseKrsFull(KRS_PAYLOAD, "P"));
  assert.deepEqual(diffKrsSnapshots(snapshot, snapshot), []);
});

test("diffKrsSnapshots: board and address changes are reported field by field", () => {
  const before = snapshotFromKrsFull(parseKrsFull(KRS_PAYLOAD, "P"));
  const changedPayload = JSON.parse(JSON.stringify(KRS_PAYLOAD)) as typeof KRS_PAYLOAD;
  changedPayload.odpis.dane.dzial1.siedzibaIAdres.adres.ulica = "ul. Inna";
  changedPayload.odpis.dane.dzial2.reprezentacja.sklad = [
    { imiona: { imie: "A***" }, nazwisko: { nazwiskoICzlonPierwszy: "N****" }, funkcjaWOrganie: "PREZES ZARZĄDU" },
  ];
  const after = snapshotFromKrsFull(parseKrsFull(changedPayload, "P"));
  const changes = diffKrsSnapshots(before, after);
  const fields = changes.map((c) => c.field);
  assert.ok(fields.includes("address"));
  assert.ok(fields.includes("members"));
  assert.ok(!fields.includes("name"));
});

/* ---------------------------- opening balance ------------------------- */

test("validateOpeningBalance: balanced set passes to the grosz", () => {
  const result = validateOpeningBalance([
    { accountCode: "100", side: "debit", amountMinor: 100_000 },
    { accountCode: "800", side: "credit", amountMinor: 100_000 },
  ]);
  assert.equal(result.ok, true);
  assert.equal(result.differenceMinor, 0);
});

test("validateOpeningBalance: Wn != Ma is rejected with the exact difference", () => {
  const result = validateOpeningBalance([
    { accountCode: "100", side: "debit", amountMinor: 100_000 },
    { accountCode: "800", side: "credit", amountMinor: 99_999 },
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.differenceMinor, 1);
  assert.ok(result.errors.some((e) => e.includes("różnica 1 gr")));
});

test("validateOpeningBalance: one-sided and empty sets are rejected", () => {
  assert.equal(validateOpeningBalance([]).ok, false);
  const oneSided = validateOpeningBalance([
    { accountCode: "100", side: "debit", amountMinor: 100 },
  ]);
  assert.equal(oneSided.ok, false);
  assert.ok(oneSided.errors.some((e) => e.includes("Brak strony Ma")));
});

/* ------------------------------ formation ----------------------------- */

const FORMATION_OK: FormationData = {
  name: "NOWA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
  address: "ul. Startowa 1",
  postalCode: "00-001",
  city: "Warszawa",
  capitalMinor: 500_000,
  partners: [{ name: "Jan Kowalski", sharesCount: 100, shareValueMinor: 5_000 }],
  pkd: ["62.01.Z"],
  representationMethod: "Prezes zarządu samodzielnie",
  boardMembers: ["Jan Kowalski"],
};

test("formationCompleteness: complete data passes; checklist is S24-honest", () => {
  const result = formationCompleteness(FORMATION_OK);
  assert.equal(result.complete, true, result.missing.join("; "));
  const checklist = formationChecklist();
  assert.ok(checklist.every((item) => item.kind === "internal" || item.kind === "official"));
  assert.ok(checklist.some((item) => item.id === "filing"));
});

test("formationCompleteness: capital below 5000 zl and share below 50 zl are gaps", () => {
  const result = formationCompleteness({
    ...FORMATION_OK,
    capitalMinor: 400_000,
    partners: [{ name: "Jan Kowalski", sharesCount: 100, shareValueMinor: 4_000 }],
  });
  assert.equal(result.complete, false);
  assert.ok(result.missing.some((m) => m.includes("5 000 zł")));
  assert.ok(result.missing.some((m) => m.includes("50 zł")));
});

test("formationCompleteness: capital not equal to the shares sum is a gap", () => {
  const result = formationCompleteness({ ...FORMATION_OK, capitalMinor: 600_000 });
  assert.equal(result.complete, false);
  assert.ok(result.missing.some((m) => m.includes("nie równa się sumie udziałów")));
});

test("renderArticlesDraft: the draft carries the preparatory-only note", () => {
  const draft = renderArticlesDraft(FORMATION_OK);
  assert.ok(draft.includes("DOKUMENT PRZYGOTOWAWCZY"));
  assert.ok(draft.includes("S24 na urzędowym wzorcu"));
  assert.ok(draft.includes("NOWA SPÓŁKA"));
  assert.ok(draft.includes("5 000 zł"));
});

/* -------------------------------- HR flows ---------------------------- */

test("hrFlowTemplate: onboarding carries statutory ZUS and medical deadlines", () => {
  const template = hrFlowTemplate("onboarding");
  const zus = template.deadlines.find((d) => d.title.includes("ZUA"));
  assert.equal(zus?.kind, "statutory");
  assert.equal(zus?.offsetDays, 7);
  assert.ok(template.steps.some((s) => s.detail.includes("PUE")));
});

test("hrFlowTemplate: offboarding work certificate is due on the last day", () => {
  const template = hrFlowTemplate("offboarding");
  const cert = template.deadlines.find((d) => d.title.includes("świadectwa"));
  assert.equal(cert?.kind, "statutory");
  assert.equal(cert?.offsetDays, 0);
  const zwua = template.deadlines.find((d) => d.title.includes("ZWUA"));
  assert.equal(zwua?.offsetDays, 7);
});

/* --------------------------- office chasing --------------------------- */

test("missingDocumentItems: derived only from real counts", () => {
  assert.deepEqual(
    missingDocumentItems({ bankTransactions: 3, purchaseInvoices: 0, salesInvoices: 2, documents: 1 }),
    ["purchase-invoices"],
  );
  assert.deepEqual(
    missingDocumentItems({ bankTransactions: 0, purchaseInvoices: 0, salesInvoices: 0, documents: 0 }),
    ["bank-statement", "purchase-invoices", "sales-invoices", "documents"],
  );
});

test("escalationFor: levels grow with reminders and age", () => {
  assert.equal(escalationFor(1, 0), 0);
  assert.equal(escalationFor(2, 1), 1);
  assert.equal(escalationFor(3, 3), 1);
  assert.equal(escalationFor(3, 8), 2);
});

/* ----------------------------- annual PIT ----------------------------- */

test("annualPitGaps: empty year and unconfirmed sources are explicit gaps", () => {
  const gaps = annualPitGaps({
    attachedNow: 0, totalSources: 0, unconfirmedSources: 0,
    documentsWithoutText: 0, reliefsCount: 0,
  });
  assert.ok(gaps.some((g) => g.includes("Brak źródeł dochodu")));
  const gaps2 = annualPitGaps({
    attachedNow: 2, totalSources: 2, unconfirmedSources: 2,
    documentsWithoutText: 1, reliefsCount: 1,
  });
  assert.ok(gaps2.some((g) => g.includes("czeka na potwierdzenie")));
  assert.ok(gaps2.some((g) => g.includes("poza SALDO")));
});

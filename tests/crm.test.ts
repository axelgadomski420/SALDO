import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  checkCreditLimit,
  counterpartyDedupeKey,
  normalizeVatEu,
  parseCounterpartyCsv,
  parseGusSearch,
  parseKrs,
  parseVies,
  parseWhiteListCheck,
  parseWhiteListSearch,
  paymentScore,
  pipelineSummary,
} from "../src/domain/crm.ts";
import { crmFindings } from "../src/domain/agents.ts";

// Valid-checksum test NIP (5261040828 is the documented MF test NIP shape;
// compute a guaranteed-valid one instead of relying on memory).
function validNip(): string {
  const weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  const base = "526104082";
  const sum = weights.reduce((acc, w, i) => acc + w * Number(base[i]), 0);
  return base + String(sum % 11);
}

describe("counterparty identity / dedupe", () => {
  it("normalizes EU VAT ids and rejects unknown countries", () => {
    assert.equal(normalizeVatEu("de 123.456.789"), "DE123456789");
    assert.equal(normalizeVatEu("XX123456789"), null);
    assert.equal(normalizeVatEu("123456789"), null);
  });

  it("dedupes by tax id only, never by name", () => {
    const nip = validNip();
    assert.equal(counterpartyDedupeKey({ nip }), `nip:${nip}`);
    assert.equal(
      counterpartyDedupeKey({ vatEu: "DE123456789" }),
      "vat:DE123456789",
    );
    assert.equal(counterpartyDedupeKey({ nip: "1234567890" }), null);
    assert.equal(counterpartyDedupeKey({}), null);
  });
});

describe("MF VAT white list parser", () => {
  it("parses an active taxpayer with accounts and requestId", () => {
    const parsed = parseWhiteListSearch({
      result: {
        subject: {
          name: "Przykład Sp. z o.o.", nip: validNip(), regon: "123456789",
          krs: "0000123456", statusVat: "Czynny",
          workingAddress: "ul. Testowa 1, 00-001 Warszawa",
          accountNumbers: ["12345678901234567890123456"],
          registrationLegalDate: "2020-01-15",
        },
        requestId: "req-abc-123",
        requestDateTime: "13-12-2026 10:00:00",
      },
    });
    assert.equal(parsed.found, true);
    assert.equal(parsed.status, "active");
    assert.equal(parsed.requestId, "req-abc-123");
    assert.deepEqual(parsed.accountNumbers, ["12345678901234567890123456"]);
    assert.equal(parsed.krs, "0000123456");
  });

  it("removed taxpayer wins over statusVat; missing subject is not_found", () => {
    const removed = parseWhiteListSearch({
      result: {
        subject: {
          name: "X", statusVat: "Czynny", removalDate: "2026-06-01",
          removalBasis: "art. 96 ust. 9",
        },
        requestId: "r2",
      },
    });
    assert.equal(removed.status, "removed");
    const missing = parseWhiteListSearch({
      result: { subject: null, requestId: "r3" },
    });
    assert.equal(missing.found, false);
    assert.equal(missing.status, "not_found");
    assert.equal(missing.requestId, "r3");
  });

  it("parses the account check TAK/NIE", () => {
    assert.equal(
      parseWhiteListCheck({ result: { accountAssigned: "TAK", requestId: "r" } })
        .assigned,
      true,
    );
    assert.equal(
      parseWhiteListCheck({ result: { accountAssigned: "NIE" } }).assigned,
      false,
    );
    assert.equal(parseWhiteListCheck({}).assigned, null);
  });
});

describe("VIES parser", () => {
  it("parses a valid number with consultation identifier", () => {
    const parsed = parseVies({
      valid: true, name: "Muster GmbH", address: "Hauptstr. 5, Berlin",
      requestIdentifier: "WAPIAAAAX1234567", requestDate: "2026-12-13",
    });
    assert.equal(parsed.valid, true);
    assert.equal(parsed.requestIdentifier, "WAPIAAAAX1234567");
  });

  it("MS_UNAVAILABLE is unknown, never invalid", () => {
    const parsed = parseVies({ valid: false, userError: "MS_UNAVAILABLE" });
    assert.equal(parsed.valid, null);
    assert.equal(parsed.userError, "MS_UNAVAILABLE");
  });

  it("GET variant isValid and --- placeholders", () => {
    const parsed = parseVies({ isValid: false, name: "---", address: "---" });
    assert.equal(parsed.valid, false);
    assert.equal(parsed.name, null);
  });
});

describe("GUS BIR and KRS parsers", () => {
  it("parses the escaped BIR search payload", () => {
    const inner =
      "<root><dane><Regon>123456789</Regon><Nip>5261040828</Nip>" +
      "<Nazwa>Przykład Sp. z o.o.</Nazwa><Typ>P</Typ>" +
      "<Ulica>ul. Testowa</Ulica><NrNieruchomosci>1</NrNieruchomosci>" +
      "<KodPocztowy>00-001</KodPocztowy><Miejscowosc>Warszawa</Miejscowosc>" +
      "</dane></root>";
    const soap = `<soap:Envelope><soap:Body><DaneSzukajPodmiotyResponse>` +
      `<DaneSzukajPodmiotyResult>${inner.replace(/</g, "&lt;").replace(/>/g, "&gt;")}` +
      `</DaneSzukajPodmiotyResult></DaneSzukajPodmiotyResponse></soap:Body></soap:Envelope>`;
    const parsed = parseGusSearch(soap);
    assert.equal(parsed.found, true);
    assert.equal(parsed.regon, "123456789");
    assert.equal(parsed.city, "Warszawa");
    assert.equal(parsed.address, "ul. Testowa 1");
    assert.equal(parseGusSearch("<empty/>").found, false);
  });

  it("parses the KRS extract shape and rejects unknown shapes", () => {
    const parsed = parseKrs({
      odpis: {
        dane: {
          dzial1: {
            danePodmiotu: {
              nazwa: "Przykład Sp. z o.o.",
              formaPrawna: "SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
              identyfikatory: { nip: "5261040828", regon: "123456789" },
            },
            siedzibaIAdres: {
              adres: {
                ulica: "ul. Testowa", nrDomu: "1",
                kodPocztowy: "00-001", miejscowosc: "Warszawa",
              },
            },
          },
        },
      },
    });
    assert.equal(parsed.found, true);
    assert.equal(parsed.legalForm, "SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ");
    assert.equal(parseKrs({}).found, false);
  });
});

describe("payment scoring", () => {
  const onTime = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      grossMinor: 100_000,
      issueDate: `2026-0${i + 1}-01`,
      dueDate: `2026-0${i + 1}-15`,
      paidDate: `2026-0${i + 1}-14`,
      paidMinor: 100_000,
    }));

  it("reliable payer scores A with transparent components", () => {
    const score = paymentScore(onTime(5), {
      asOf: "2026-12-13", termsDays: 14, totalRevenueMinor: 500_000,
    });
    assert.equal(score.grade, "A");
    assert.ok((score.score ?? 0) >= 90);
    assert.equal(score.lateSharePct, 0);
    assert.equal(score.concentrationPct, 100);
    assert.equal(score.components.length, 4);
  });

  it("chronic late payer with overdue exposure scores D", () => {
    const observations = [
      ...Array.from({ length: 4 }, (_, i) => ({
        grossMinor: 100_000,
        issueDate: `2026-0${i + 1}-01`,
        dueDate: `2026-0${i + 1}-15`,
        paidDate: `2026-0${i + 3}-15`,
        paidMinor: 100_000,
      })),
      {
        grossMinor: 300_000, issueDate: "2026-09-01", dueDate: "2026-09-15",
        paidDate: null, paidMinor: 0,
      },
    ];
    const score = paymentScore(observations, {
      asOf: "2026-12-13", termsDays: 14, totalRevenueMinor: 2_000_000,
    });
    assert.equal(score.grade, "D");
    assert.equal(score.overdueMinor, 300_000);
    assert.equal(score.lateSharePct, 100);
    assert.ok((score.avgDelayDays ?? 0) > 50);
  });

  it("no history is null score, not zero", () => {
    const score = paymentScore([], { asOf: "2026-12-13" });
    assert.equal(score.score, null);
    assert.equal(score.grade, null);
  });
});

describe("credit limit and pipeline", () => {
  it("projects open + new against the limit", () => {
    const check = checkCreditLimit({
      limitMinor: 100_000, mode: "block", openMinor: 80_000, newMinor: 30_000,
    });
    assert.equal(check.exceeded, true);
    assert.equal(check.projectedMinor, 110_000);
    assert.equal(
      checkCreditLimit({
        limitMinor: null, mode: "block", openMinor: 1, newMinor: 1,
      }).exceeded,
      false,
    );
  });

  it("weights open pipeline by probability", () => {
    const summary = pipelineSummary([
      { stage: "offer", valueMinor: 100_000, probabilityPct: 50 },
      { stage: "won", valueMinor: 40_000, probabilityPct: 100 },
      { stage: "lost", valueMinor: 90_000, probabilityPct: 0 },
    ]);
    assert.equal(summary.openMinor, 100_000);
    assert.equal(summary.weightedMinor, 50_000);
    assert.equal(summary.wonMinor, 40_000);
    assert.equal(summary.openCount, 1);
  });
});

describe("counterparty CSV import", () => {
  it("parses Polish headers, validates NIP checksum per row", () => {
    const nip = validNip();
    const csv = [
      "nazwa;nip;rodzaj;email;miasto;termin platnosci;limit kredytowy;tagi",
      `Klient A;${nip};klient;a@example.pl;Warszawa;30;5000,50;vip|hurt`,
      "Zły NIP;1234567890;klient;;;;;",
      ";5261040828;klient;;;;;",
    ].join("\n");
    const parsed = parseCounterpartyCsv(csv);
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.rows[0].nip, nip);
    assert.equal(parsed.rows[0].paymentTermsDays, 30);
    assert.equal(parsed.rows[0].creditLimitMinor, 500_050);
    assert.deepEqual(parsed.rows[0].tags, ["vip", "hurt"]);
    assert.equal(parsed.errors.length, 2);
    assert.equal(parsed.errors[0].line, 3);
  });

  it("requires a name column", () => {
    const parsed = parseCounterpartyCsv("nip\n5261040828");
    assert.equal(parsed.rows.length, 0);
    assert.equal(parsed.errors.length, 1);
  });
});

describe("CRM agent findings", () => {
  it("GUARDIAN flags removed VAT and exceeded credit; SCOUT concentration", () => {
    const findings = crmFindings({
      transactions: [], problematicInvoices: [],
      pendingDocumentsOld: [], rejectedDocuments: [],
      crm: {
        risky: [{
          id: "c1", name: "Ryzykowna Sp. z o.o.", score: 20, grade: "D",
          overdueMinor: 50_000, openMinor: 150_000,
          concentrationPct: 55, vatStatus: "removed",
          creditLimitMinor: 100_000, creditExceeded: true,
        }],
        overdueTasks: 2, pipelineWeightedMinor: 10_000,
      },
    } as never);
    const types = findings.map((f) => `${f.agentId}:${f.type}`);
    assert.ok(types.includes("guardian:counterparty-vat-removed"));
    assert.ok(types.includes("guardian:counterparty-credit-exceeded"));
    assert.ok(types.includes("scout:counterparty-payment-risk"));
    assert.ok(types.includes("scout:counterparty-concentration"));
    assert.ok(types.includes("scout:crm-tasks-overdue"));
  });
});

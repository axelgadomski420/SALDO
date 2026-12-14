import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildRegistryDiff,
  compareRegistryProfiles,
  gusReportNames,
  gusResultIsEmpty,
  normalizeNameForCompare,
  normalizePostalCode,
  parseGusError,
  parseGusFullReport,
  parseGusPkdReport,
  parseGusSearch,
  registryCompleteness,
  withGusPkd,
} from "../src/domain/crm.ts";

/**
 * NIP → GUS REGON (BIR 1.1) parsers and combined-verification logic.
 * Fixtures are the documented BIR shapes, cross-checked live against
 * the official GUS test environment on 2026-12-14 (public test key
 * from the technical instruction; the test database is a 2014 snapshot
 * with partly anonymised data — the OsPrawna fixture is GUS itself,
 * the CEIDG fixture a sole trader from that snapshot).
 */

const esc = (inner: string): string =>
  inner.replace(/</g, "&lt;").replace(/>/g, "&gt;");
const soap = (tag: string, inner: string): string =>
  `<s:Envelope><s:Body><${tag}Response><${tag}Result>${esc(inner)}` +
  `</${tag}Result></${tag}Response></s:Body></s:Envelope>`;

const SEARCH_PRAWNA =
  "<root><dane><Regon>000331501</Regon><Nip>5261040828</Nip>" +
  "<Nazwa>GŁÓWNY URZĄD STATYSTYCZNY</Nazwa>" +
  "<Wojewodztwo>MAZOWIECKIE</Wojewodztwo><Powiat>m. st. Warszawa</Powiat>" +
  "<Gmina>Śródmieście</Gmina><Miejscowosc>Warszawa</Miejscowosc>" +
  "<KodPocztowy>00-925</KodPocztowy><Ulica>ul. Test-Krucza</Ulica>" +
  "<NrNieruchomosci>208</NrNieruchomosci><Typ>P</Typ><SilosID>6</SilosID>" +
  "<MiejscowoscPoczty>Warszawa</MiejscowoscPoczty></dane></root>";

const REPORT_PRAWNA =
  "<root><dane><praw_regon9>000331501</praw_regon9>" +
  "<praw_nip>5261040828</praw_nip>" +
  "<praw_nazwa>GŁÓWNY URZĄD STATYSTYCZNY</praw_nazwa>" +
  "<praw_nazwaSkrocona>GUS</praw_nazwaSkrocona>" +
  "<praw_dataWpisuDoRejestruEwidencji>1975-12-15</praw_dataWpisuDoRejestruEwidencji>" +
  "<praw_dataPowstania>1975-12-15</praw_dataPowstania>" +
  "<praw_dataRozpoczeciaDzialalnosci>1975-12-15</praw_dataRozpoczeciaDzialalnosci>" +
  "<praw_adSiedzKodPocztowy>00925</praw_adSiedzKodPocztowy>" +
  "<praw_adSiedzMiejscowosc_Nazwa>Warszawa</praw_adSiedzMiejscowosc_Nazwa>" +
  "<praw_adSiedzUlica_Nazwa>ul. Test-Krucza</praw_adSiedzUlica_Nazwa>" +
  "<praw_adSiedzNumerNieruchomosci>208</praw_adSiedzNumerNieruchomosci>" +
  "<praw_numerTelefonu>6083000</praw_numerTelefonu>" +
  "<praw_adresEmail>dgsek@stat.gov.pl</praw_adresEmail>" +
  "<praw_adresStronyinternetowej>www.stat.gov.pl</praw_adresStronyinternetowej>" +
  "<praw_podstawowaFormaPrawna_Nazwa>JEDNOSTKA ORGANIZACYJNA NIEMAJĄCA OSOBOWOŚCI PRAWNEJ</praw_podstawowaFormaPrawna_Nazwa>" +
  "</dane></root>";

const PKD_PRAWNA =
  "<root><dane><praw_pkdKod>8411Z</praw_pkdKod>" +
  "<praw_pkdNazwa>KIEROWANIE PODSTAWOWYMI RODZAJAMI DZIAŁALNOŚCI PUBLICZNEJ</praw_pkdNazwa>" +
  "<praw_pkdPrzewazajace>1</praw_pkdPrzewazajace></dane>" +
  "<dane><praw_pkdKod>6311Z</praw_pkdKod>" +
  "<praw_pkdNazwa>PRZETWARZANIE DANYCH</praw_pkdNazwa>" +
  "<praw_pkdPrzewazajace>0</praw_pkdPrzewazajace></dane></root>";

const SEARCH_CEIDG =
  "<root><dane><Regon>010507671</Regon><Nip>9511012345</Nip>" +
  "<Nazwa>\"MORMA\",EKSPORT-IMPORT,HURT ART.PRZEMYSŁOWYCH,XXXXXXXX BOLESŁAW</Nazwa>" +
  "<Wojewodztwo>MAZOWIECKIE</Wojewodztwo><Miejscowosc>Warszawa</Miejscowosc>" +
  "<KodPocztowy>02-828</KodPocztowy><Ulica>ul. Test-Krucza</Ulica>" +
  "<NrNieruchomosci>17</NrNieruchomosci><NrLokalu>1</NrLokalu>" +
  "<Typ>F</Typ><SilosID>1</SilosID></dane></root>";

const REPORT_CEIDG =
  "<root><dane><fiz_regon9>010507671</fiz_regon9>" +
  "<fiz_nazwa>\"MORMA\",EKSPORT-IMPORT,HURT ART.PRZEMYSŁOWYCH,XXXXXXXX BOLESŁAW</fiz_nazwa>" +
  "<fiz_dataPowstania>1991-04-17</fiz_dataPowstania>" +
  "<fiz_dataRozpoczeciaDzialalnosci>1991-04-17</fiz_dataRozpoczeciaDzialalnosci>" +
  "<fiz_adSiedzKodPocztowy>02828</fiz_adSiedzKodPocztowy>" +
  "<fiz_adSiedzMiejscowosc_Nazwa>Warszawa</fiz_adSiedzMiejscowosc_Nazwa>" +
  "<fiz_adSiedzUlica_Nazwa>ul. Test-Krucza</fiz_adSiedzUlica_Nazwa>" +
  "<fiz_adSiedzNumerNieruchomosci>17</fiz_adSiedzNumerNieruchomosci>" +
  "<fiz_adSiedzNumerLokalu>1</fiz_adSiedzNumerLokalu>" +
  "<fizC_dataWpisuDoRejestruEwidencji>1991-04-17</fizC_dataWpisuDoRejestruEwidencji>" +
  "</dane></root>";

describe("GUS BIR search + report names", () => {
  it("search row carries Typ and SilosID for report selection", () => {
    const parsed = parseGusSearch(soap("DaneSzukajPodmioty", SEARCH_PRAWNA));
    assert.equal(parsed.type, "P");
    assert.equal(parsed.silosId, "6");
    assert.deepEqual(gusReportNames(parsed.type, parsed.silosId), {
      main: "BIR11OsPrawna", pkd: "BIR11OsPrawnaPkd",
    });
    const fiz = parseGusSearch(soap("DaneSzukajPodmioty", SEARCH_CEIDG));
    assert.equal(fiz.type, "F");
    assert.deepEqual(gusReportNames(fiz.type, fiz.silosId), {
      main: "BIR11OsFizycznaDzialalnoscCeidg", pkd: "BIR11OsFizycznaPkd",
    });
    assert.equal(gusReportNames("F", "2").main, "BIR11OsFizycznaDzialalnoscRolnicza");
    assert.equal(gusReportNames("F", "3").main, "BIR11OsFizycznaDzialalnoscPozostala");
  });

  it("not-found is an ErrorCode 4 row, expired session an empty result", () => {
    const notFound = soap(
      "DaneSzukajPodmioty",
      "<root><dane><ErrorCode>4</ErrorCode>" +
        "<ErrorMessagePl>Nie znaleziono podmiotu dla podanych kryteriów wyszukiwania.</ErrorMessagePl>" +
        "<Nip>1234567883</Nip></dane></root>",
    );
    assert.equal(parseGusSearch(notFound).found, false);
    assert.equal(parseGusError(notFound)?.code, "4");
    assert.match(parseGusError(notFound)?.messagePl ?? "", /Nie znaleziono/);
    const empty =
      "<s:Envelope><s:Body><DaneSzukajPodmiotyResponse>" +
      "<DaneSzukajPodmiotyResult/></DaneSzukajPodmiotyResponse></s:Body></s:Envelope>";
    assert.equal(gusResultIsEmpty(empty, "DaneSzukajPodmiotyResult"), true);
    assert.equal(gusResultIsEmpty(notFound, "DaneSzukajPodmiotyResult"), false);
  });
});

describe("GUS BIR full reports", () => {
  it("BIR11OsPrawna: legal form, dates, seat, contacts, postal normalisation", () => {
    const search = parseGusSearch(soap("DaneSzukajPodmioty", SEARCH_PRAWNA));
    const profile = parseGusFullReport(
      soap("DanePobierzPelnyRaport", REPORT_PRAWNA), "BIR11OsPrawna", search,
    );
    assert.equal(profile.found, true);
    assert.equal(profile.name, "GŁÓWNY URZĄD STATYSTYCZNY");
    assert.equal(profile.shortName, "GUS");
    assert.equal(profile.regon, "000331501");
    assert.equal(profile.nip, "5261040828");
    assert.equal(
      profile.legalForm,
      "JEDNOSTKA ORGANIZACYJNA NIEMAJĄCA OSOBOWOŚCI PRAWNEJ",
    );
    assert.equal(profile.registrationDate, "1975-12-15");
    assert.equal(profile.startDate, "1975-12-15");
    assert.equal(profile.activityStatus, "active");
    assert.equal(profile.address, "ul. Test-Krucza 208");
    assert.equal(profile.postalCode, "00-925"); // 00925 in the report
    assert.equal(profile.city, "Warszawa");
    assert.equal(profile.email, "dgsek@stat.gov.pl");
  });

  it("BIR11OsFizycznaDzialalnoscCeidg: fiz_/fizC_ prefixes, NIP from search", () => {
    const search = parseGusSearch(soap("DaneSzukajPodmioty", SEARCH_CEIDG));
    const profile = parseGusFullReport(
      soap("DanePobierzPelnyRaport", REPORT_CEIDG),
      "BIR11OsFizycznaDzialalnoscCeidg",
      search,
    );
    assert.equal(profile.found, true);
    assert.equal(profile.nip, "9511012345"); // report itself has no NIP
    assert.equal(profile.regon, "010507671");
    assert.equal(
      profile.legalForm,
      "Osoba fizyczna prowadząca działalność gospodarczą (CEIDG)",
    );
    assert.equal(profile.registrationDate, "1991-04-17");
    assert.equal(profile.address, "ul. Test-Krucza 17/1");
    assert.equal(profile.postalCode, "02-828");
    assert.equal(profile.activityStatus, "active");
  });

  it("ended activity is reported as ended, never active", () => {
    const xml = REPORT_PRAWNA.replace(
      "</dane></root>",
      "<praw_dataZakonczeniaDzialalnosci>2020-05-01</praw_dataZakonczeniaDzialalnosci></dane></root>",
    );
    const profile = parseGusFullReport(
      soap("DanePobierzPelnyRaport", xml), "BIR11OsPrawna", null,
    );
    assert.equal(profile.activityStatus, "ended");
    assert.equal(profile.endDate, "2020-05-01");
  });

  it("PKD report: primary entry flagged and attached to the profile", () => {
    const pkd = parseGusPkdReport(soap("DanePobierzPelnyRaport", PKD_PRAWNA));
    assert.equal(pkd.length, 2);
    assert.equal(pkd[0].code, "8411Z");
    assert.equal(pkd[0].primary, true);
    assert.equal(pkd[1].primary, false);
    const search = parseGusSearch(soap("DaneSzukajPodmioty", SEARCH_PRAWNA));
    const profile = withGusPkd(
      parseGusFullReport(
        soap("DanePobierzPelnyRaport", REPORT_PRAWNA), "BIR11OsPrawna", search,
      ),
      pkd,
    );
    assert.equal(profile.pkdPrimary?.code, "8411Z");
  });

  it("unknown payload parses to not-found, never to invented data", () => {
    const profile = parseGusFullReport("<empty/>", "BIR11OsPrawna", null);
    assert.equal(profile.found, false);
    assert.equal(profile.name, null);
    assert.equal(normalizePostalCode("00925"), "00-925");
    assert.equal(normalizePostalCode("00-925"), "00-925");
    assert.equal(normalizePostalCode(null), null);
  });
});

describe("registry diff preview", () => {
  it("marks only fields that would actually change", () => {
    const search = parseGusSearch(soap("DaneSzukajPodmioty", SEARCH_PRAWNA));
    const profile = parseGusFullReport(
      soap("DanePobierzPelnyRaport", REPORT_PRAWNA), "BIR11OsPrawna", search,
    );
    const diff = buildRegistryDiff(
      {
        name: "GUS (stara nazwa)", regon: "000331501", krs: null,
        legalForm: null, addressLine1: null, postalCode: null,
        city: "Warszawa", email: null, phone: null, website: null,
      },
      profile,
    );
    const byField = new Map(diff.map((d) => [d.field, d]));
    assert.equal(byField.get("name")?.changed, true);
    assert.equal(byField.get("regon")?.changed, false); // same value
    assert.equal(byField.get("city")?.changed, false);
    assert.equal(byField.get("legalForm")?.changed, true);
    assert.equal(byField.get("postalCode")?.proposed, "00-925");
  });
});

describe("combined verification comparisons", () => {
  it("legal-form suffix and diacritics do not create false discrepancies", () => {
    assert.equal(
      normalizeNameForCompare("Przykład Sp. z o.o."),
      normalizeNameForCompare("PRZYKŁAD SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ"),
    );
    const discrepancies = compareRegistryProfiles({
      localName: "Przykład Sp. z o.o.",
      localRegon: "123456789",
      localCity: "Łódź",
      localPostalCode: "90-001",
      sources: [{
        source: "gus-bir", name: "PRZYKŁAD SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
        regon: "123456789", city: "Łódź", postalCode: "90001",
      }],
    });
    assert.deepEqual(discrepancies, []);
  });

  it("name mismatch is flagged with both values as evidence", () => {
    const discrepancies = compareRegistryProfiles({
      localName: "Alfa Sp. z o.o.",
      localRegon: null, localCity: "Warszawa", localPostalCode: null,
      sources: [
        { source: "gus-bir", name: "Alfa Sp. z o.o.", city: "Warszawa" },
        { source: "mf-white-list", name: "Beta Sp. z o.o." },
      ],
    });
    assert.ok(discrepancies.some((d) => d.field === "name"));
    const flagged = discrepancies.find((d) => d.field === "name");
    assert.equal(flagged?.registry, "Beta Sp. z o.o.");
  });

  it("city mismatch and cross-registry REGON mismatch are flagged", () => {
    const discrepancies = compareRegistryProfiles({
      localName: "Alfa", localRegon: "111111111",
      localCity: "Kraków", localPostalCode: null,
      sources: [{
        source: "krs", name: "Alfa", regon: "222222222",
        city: "Gdańsk", postalCode: null,
      }],
    });
    assert.ok(discrepancies.some((d) => d.field === "city"));
    assert.ok(discrepancies.some((d) => d.field === "regon"));
  });

  it("completeness counts only conclusive registries", () => {
    assert.equal(
      registryCompleteness([
        { status: "found" }, { status: "active" },
        { status: "not_configured" }, { status: "skipped" },
        { status: "error" },
      ]),
      40,
    );
    assert.equal(registryCompleteness([]), null);
  });
});

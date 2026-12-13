import assert from "node:assert/strict";
import test from "node:test";
import {
  convertInvoiceAmounts,
  convertToPlnMinor,
  currencyExposure,
  normalizeCurrency,
  previousWorkingDay,
  rateToMicro,
  realizedFxDifference,
  vatFxRateDate,
} from "../src/domain/currencies.ts";
import {
  documentCountLabel,
  en,
  formatDate,
  formatMoneyMinor,
  formatNumber,
  localizedError,
  parseAcceptLanguage,
  pl,
  resolveLocale,
  t,
} from "../src/domain/i18n.ts";
import { generateFa3Xml, validateInvoiceInput } from "../src/domain/invoices.ts";

test("core dictionaries are complete and key-identical", () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(pl).sort());
  for (const value of [...Object.values(pl), ...Object.values(en)]) {
    assert.ok(value.trim().length > 0);
  }
  assert.equal(t("en-GB", "nav.invoices"), "Invoices");
  assert.equal(t("pl-PL", "nav.invoices"), "Faktury");
});

test("locale precedence: user preference > cookie > Accept-Language > PL", () => {
  assert.equal(
    resolveLocale({ userPreference: "en-GB", cookie: "pl-PL", acceptLanguage: "pl" }),
    "en-GB",
  );
  assert.equal(
    resolveLocale({ userPreference: null, cookie: "en-GB", acceptLanguage: "pl" }),
    "en-GB",
  );
  assert.equal(resolveLocale({ acceptLanguage: "en-US,en;q=0.9,pl;q=0.8" }), "en-GB");
  assert.equal(resolveLocale({ acceptLanguage: "de-DE,de;q=0.9" }), "pl-PL");
  assert.equal(resolveLocale({}), "pl-PL");
  assert.equal(parseAcceptLanguage("pl;q=0.5,en;q=0.9"), "en-GB");
  assert.equal(parseAcceptLanguage("en;q=0,pl;q=0.5"), "pl-PL");
});

test("Intl formatting differs per locale; pluralization follows CLDR", () => {
  assert.match(formatNumber("pl-PL", 12345.5), /12\s345,5/);
  assert.equal(formatNumber("en-GB", 1234.5), "1,234.5");
  assert.match(formatMoneyMinor("en-GB", 123456, "EUR"), /€1,234\.56|EUR/);
  assert.match(formatDate("en-GB", "2026-01-05T00:00:00Z"), /5 Jan 2026/);
  assert.equal(documentCountLabel("pl-PL", 1), "1 dokument");
  assert.equal(documentCountLabel("pl-PL", 3), "3 dokumenty");
  assert.equal(documentCountLabel("pl-PL", 5), "5 dokumentów");
  assert.equal(documentCountLabel("en-GB", 1), "1 document");
  assert.equal(documentCountLabel("en-GB", 2), "2 documents");
});

test("localized API errors carry code and locale", () => {
  assert.deepEqual(localizedError("en-GB", "error.fxRateMissing", {
    currency: "EUR",
    date: "2026-01-02",
  }), {
    error:
      "No NBP rate for EUR dated 2026-01-02. Refresh NBP rates or wait for the table to be published — SALDO does not guess exchange rates.",
    code: "error.fxRateMissing",
    locale: "en-GB",
  });
});

test("currency registry: PLN/EUR/USD only, minor units integer", () => {
  assert.equal(normalizeCurrency("eur"), "EUR");
  assert.equal(normalizeCurrency("GBP"), null);
  assert.equal(rateToMicro("4.3123"), 4_312_300);
  assert.equal(convertToPlnMinor(10_000, "PLN", null), 10_000);
  assert.equal(convertToPlnMinor(10_000, "EUR", null), null);
});

test("EUR invoice conversion with NBP fixture rate is exact to the grosz", () => {
  const conversion = convertInvoiceAmounts({
    currency: "EUR",
    netMinor: 100_000, // 1 000,00 EUR
    vatMinor: 23_000,
    grossMinor: 123_000,
    rateMicro: rateToMicro("4.3123"),
    rateDate: "2026-01-02",
    tableNo: "001/A/NBP/2026",
  });
  assert.ok(conversion);
  assert.equal(conversion.netPlnMinor, 431_230);
  assert.equal(conversion.vatPlnMinor, 99_183);
  assert.equal(conversion.grossPlnMinor, 530_413);
  assert.equal(
    convertInvoiceAmounts({
      currency: "EUR",
      netMinor: 1,
      vatMinor: 0,
      grossMinor: 1,
      rateMicro: null,
      rateDate: "2026-01-02",
    }),
    null,
  );
});

test("art. 31a rate date: last working day before the earlier anchor", () => {
  // 2026-01-05 is a Monday; preceding working day is Friday 2026-01-02.
  assert.equal(previousWorkingDay("2026-01-05"), "2026-01-02");
  // Issue before tax point: anchor = issue date.
  assert.equal(
    vatFxRateDate({ issueDate: "2026-01-05", taxPointDate: "2026-01-20" }),
    "2026-01-02",
  );
  // Tax point before issue: anchor = tax point date.
  assert.equal(
    vatFxRateDate({ issueDate: "2026-01-20", taxPointDate: "2026-01-05" }),
    "2026-01-02",
  );
  // Polish holiday: 2026-01-01 (Thursday) -> 2025-12-31.
  assert.equal(previousWorkingDay("2026-01-02"), "2025-12-31");
});

test("realized FX difference: receivable gain and payable loss proposals", () => {
  const gain = realizedFxDifference({
    kind: "receivable",
    currency: "EUR",
    amountMinor: 123_000,
    bookedRateMicro: rateToMicro("4.3000"),
    settlementRateMicro: rateToMicro("4.4000"),
  });
  assert.equal(gain.direction, "gain");
  assert.equal(gain.differencePlnMinor, 12_300);
  assert.equal(gain.proposal?.debitAccount, "130");
  assert.equal(gain.proposal?.creditAccount, "750");

  const loss = realizedFxDifference({
    kind: "payable",
    currency: "EUR",
    amountMinor: 123_000,
    bookedRateMicro: rateToMicro("4.3000"),
    settlementRateMicro: rateToMicro("4.4000"),
  });
  assert.equal(loss.direction, "loss");
  assert.equal(loss.differencePlnMinor, -12_300);
  assert.equal(loss.proposal?.debitAccount, "751");
  assert.equal(loss.proposal?.creditAccount, "130");
});

test("currency exposure: valued with rate, explicitly unvalued without", () => {
  const rows = currencyExposure(
    [
      { currency: "EUR", cashMinor: 50_000, receivableMinor: 123_000, payableMinor: 23_000 },
      { currency: "USD", cashMinor: 10_000 },
    ],
    new Map([
      ["EUR", { rateMicro: rateToMicro("4.3123"), rateDate: "2026-01-02", tableNo: "001/A/NBP/2026" }],
    ]),
  );
  const eur = rows.find((r) => r.currency === "EUR");
  const usd = rows.find((r) => r.currency === "USD");
  assert.equal(eur?.netMinor, 150_000);
  assert.equal(eur?.netPlnMinor, 646_845);
  assert.equal(usd?.netPlnMinor, null);
  assert.equal(usd?.rateMicro, null);
});

test("foreign-currency invoice validation and FA(3) KodWaluty/KursWaluty", () => {
  const validation = validateInvoiceInput({
    sellerName: "Sprzedawca Sp. z o.o.",
    sellerNip: "5261040828",
    sellerAddressLine1: "ul. Testowa 1",
    sellerAddressLine2: "00-001 Warszawa",
    buyerName: "Buyer GmbH",
    buyerNip: "",
    buyerAddressLine1: "Berlin",
    buyerAddressLine2: "",
    issueDate: "2026-01-05",
    saleDate: "2026-01-05",
    paymentDueDate: "2026-01-19",
    currency: "EUR",
    lines: [
      {
        name: "Usługa",
        unit: "szt.",
        quantityMilli: 1000,
        unitNetMinor: 100_000,
        vatRate: "23",
      },
    ],
  });
  assert.equal(validation.ok, true);
  if (!validation.ok) return;
  assert.equal(validation.value.currency, "EUR");
  const xml = generateFa3Xml(
    {
      ...validation.value,
      number: "FV/2026/1",
      fxRateMicro: rateToMicro("4.3123"),
    },
    new Date("2026-01-05T10:00:00Z"),
  );
  assert.match(xml, /<KodWaluty>EUR<\/KodWaluty>/);
  assert.match(xml, /<KursWaluty>4\.312300<\/KursWaluty>/);
  // VAT summary in PLN: 230,00 EUR * 4.3123 = 991,83 zł.
  assert.match(xml, /<P_14_1W>991\.83<\/P_14_1W>/);
});

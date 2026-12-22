import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DOCUMENT_TEMPLATE_CATEGORIES,
  DOCUMENT_TEMPLATE_CATEGORY_LABELS_PL,
  DOCUMENT_TEMPLATE_CLAUSE,
  DOCUMENT_TEMPLATES,
  buildAutoFill,
  counterpartyBlock,
  documentTemplateById,
  organizationBlock,
  renderDocumentTemplate,
  templatesByCategory,
  type CounterpartyFillData,
  type OrganizationFillData,
} from "../src/domain/documentTemplates.ts";

const ORG: OrganizationFillData = {
  legalName: "Przykładowa sp. z o.o.",
  nip: "1234567883",
  krs: "0000123456",
  regon: "123456785",
  legalForm: "sp. z o.o.",
  addressLine1: "ul. Testowa 1",
  addressLine2: "00-001 Warszawa",
  kind: "company",
};

const CP: CounterpartyFillData = {
  name: "Kontrahent S.A.",
  nip: "5261040828",
  regon: null,
  krs: null,
  legalForm: null,
  addressLine1: "ul. Handlowa 5",
  addressLine2: null,
  postalCode: "30-001",
  city: "Kraków",
  email: "biuro@kontrahent.example",
  phone: null,
};

test("rejestr: cztery kategorie z polskimi etykietami", () => {
  assert.deepEqual([...DOCUMENT_TEMPLATE_CATEGORIES], [
    "umowy",
    "pisma",
    "kadry",
    "finanse",
  ]);
  for (const category of DOCUMENT_TEMPLATE_CATEGORIES) {
    assert.ok(DOCUMENT_TEMPLATE_CATEGORY_LABELS_PL[category].length > 0);
    assert.ok(templatesByCategory(category).length > 0, category);
  }
});

test("rejestr: wymagane wzory z zakresu przyrostu są dostępne", () => {
  const requiredAvailable = [
    "umowa-b2b",
    "umowa-mandate",
    "umowa-specific-task",
    "umowa-nda",
    "umowa-power-of-attorney",
    "umowa-termination",
    "wezwanie-do-zaplaty",
    "pismo-przewodnie",
    "protokol-zdawczo-odbiorczy",
  ];
  for (const id of requiredAvailable) {
    const template = documentTemplateById(id);
    assert.ok(template, id);
    assert.equal(template.status, "available", id);
    assert.ok(template.fields.length > 0, id);
  }
});

test("rejestr: wzory zaplanowane nie udają dostępnych", () => {
  for (const id of ["reklamacja", "nota-korygujaca", "swiadectwo-pracy", "protokol-kasowy"]) {
    const template = documentTemplateById(id);
    assert.ok(template, id);
    assert.equal(template.status, "planned", id);
    assert.throws(() =>
      renderDocumentTemplate({ templateId: id, data: {} }),
    );
  }
  const faktura = documentTemplateById("faktura-vat");
  assert.equal(faktura?.externalModule, "invoices");
  assert.throws(() =>
    renderDocumentTemplate({ templateId: "faktura-vat", data: {} }),
  );
});

test("bloki stron: tylko fakty, które istnieją — bez null i wymysłów", () => {
  const orgBlock = organizationBlock(ORG);
  assert.match(orgBlock, /Przykładowa sp\. z o\.o\./);
  assert.match(orgBlock, /NIP: 1234567883/);
  assert.match(orgBlock, /KRS: 0000123456/);
  const cpBlock = counterpartyBlock(CP);
  assert.match(cpBlock, /Kontrahent S\.A\./);
  assert.match(cpBlock, /30-001 Kraków/);
  assert.doesNotMatch(cpBlock, /REGON/);
  assert.doesNotMatch(cpBlock, /null|undefined/);
});

test("auto-wypełnianie: organizacja i kontrahent trafiają pod wspólne klucze", () => {
  const fill = buildAutoFill({ organization: ORG, counterparty: CP });
  assert.equal(fill.partyA, fill.creditor);
  assert.equal(fill.creditor, fill.sender);
  assert.equal(fill.partyB, fill.debtor);
  assert.equal(fill.debtor, fill.recipient);
  assert.match(fill.partyA, /Przykładowa/);
  assert.match(fill.partyB, /Kontrahent/);
  assert.deepEqual(buildAutoFill({}), {});
});

test("render umowy B2B: strony z auto-wypełniania, klauzule i klauzula wzoru", () => {
  const fill = buildAutoFill({ organization: ORG, counterparty: CP });
  const rendered = renderDocumentTemplate({
    templateId: "umowa-b2b",
    data: {
      ...fill,
      subject: "Usługi programistyczne",
      value: "10 000 zł miesięcznie",
      startDate: "2027-01-01",
    },
  });
  assert.match(rendered.body, /UMOWA B2B/);
  assert.match(rendered.body, /Przykładowa sp\. z o\.o\./);
  assert.match(rendered.body, /Kontrahent S\.A\./);
  assert.match(rendered.body, /niezależny przedsiębiorca/);
  assert.match(rendered.body, /nie stanowi porady prawnej/);
  assert.equal(rendered.missingFields.length, 0);
  assert.equal(rendered.filename, "umowa-b2b.html");
});

test("render bez danych: miejsca do uzupełnienia zamiast wymyślonych wartości", () => {
  const rendered = renderDocumentTemplate({ templateId: "umowa-nda", data: {} });
  assert.ok(rendered.missingFields.length >= 4);
  assert.match(rendered.body, /\[DO UZUPEŁNIENIA: Strona A/);
  assert.match(rendered.body, /\[DO UZUPEŁNIENIA: Przedmiot umowy\]/);
  assert.doesNotMatch(rendered.body, /Przykładowa|Kontrahent S\.A\./);
  assert.match(rendered.body, /nie stanowi porady prawnej/);
});

test("wezwanie do zapłaty: zestawienie faktur i rachunek jako miejsce do uzupełnienia", () => {
  const fill = buildAutoFill({ organization: ORG, counterparty: CP });
  const rendered = renderDocumentTemplate({
    templateId: "wezwanie-do-zaplaty",
    data: {
      creditor: fill.creditor,
      debtor: fill.debtor,
      invoicesList: "FV 1/2026 — 1 230,00 zł, termin płatności: 2026-12-01",
      totalAmount: "1 230,00 zł",
      date: "2026-12-22",
    },
  });
  assert.match(rendered.body, /WEZWANIE DO ZAPŁATY/);
  assert.match(rendered.body, /FV 1\/2026/);
  assert.match(rendered.body, /\[DO UZUPEŁNIENIA: Numer rachunku do wpłaty\]/);
  assert.deepEqual(
    rendered.missingFields.map((field) => field.key),
    ["bankAccount"],
  );
});

test("pismo przewodnie i protokół: pełny render z danymi", () => {
  const fill = buildAutoFill({ organization: ORG, counterparty: CP });
  const letter = renderDocumentTemplate({
    templateId: "pismo-przewodnie",
    data: {
      sender: fill.sender,
      recipient: fill.recipient,
      subject: "Przesłanie dokumentów do umowy",
      bodyText: "W załączeniu przesyłamy podpisane dokumenty.",
      date: "2026-12-22",
      attachments: "umowa (2 egz.)",
    },
  });
  assert.match(letter.body, /Sprawa: Przesłanie dokumentów/);
  assert.match(letter.body, /Załączniki:/);
  const protocol = renderDocumentTemplate({
    templateId: "protokol-zdawczo-odbiorczy",
    data: {
      partyA: fill.partyA,
      partyB: fill.partyB,
      items: "Laptop Dell, nr seryjny X123 — 1 szt.",
      date: "2026-12-22",
    },
  });
  assert.match(protocol.body, /PROTOKÓŁ ZDAWCZO-ODBIORCZY/);
  assert.match(protocol.body, /Laptop Dell/);
  assert.match(protocol.body, /Podpisy:/);
});

test("każdy dostępny wzór nosi klauzulę wzoru roboczego", () => {
  const fill = buildAutoFill({ organization: ORG, counterparty: CP });
  for (const template of DOCUMENT_TEMPLATES) {
    if (template.status !== "available" || template.externalModule) continue;
    const rendered = renderDocumentTemplate({
      templateId: template.id,
      data: { ...fill, date: "2026-12-22" },
    });
    assert.ok(
      rendered.body.includes(DOCUMENT_TEMPLATE_CLAUSE),
      template.id,
    );
  }
});

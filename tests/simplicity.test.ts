import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  VIEW_PREFERENCE_KEYS,
  dueDateFromTerm,
  isViewPreferenceKey,
  suggestInvoiceDefaults,
  type ViewPreferenceKey,
} from "../src/domain/simplicity.ts";

/**
 * PRZEGLĄD UPRASZCZAJĄCY (migracja 0060): sugestie autofill liczone
 * tylko z danych, które SALDO już ma; katalog kluczy widoków; pomiar
 * kontraktowy widoku domyślnego głównych powierzchni; oraz twarda
 * zasada, że widok zredukowany NIE ukrywa akceptacji ani akcji
 * bezpieczeństwa (kolejka zatwierdzeń, sugestie, kill switch,
 * potwierdzenia korekt, zatwierdzanie listy płac).
 */

/* ------------------------- autofill: termin ------------------------- */

test("simplicity: termin z karty CRM wygrywa z historią", () => {
  const suggestion = suggestInvoiceDefaults({
    crmPaymentTermsDays: 30,
    history: [
      { issueDate: "2026-01-01", paymentDueDate: "2026-01-15", currency: "PLN" },
      { issueDate: "2026-02-01", paymentDueDate: "2026-02-15", currency: "PLN" },
    ],
  });
  assert.equal(suggestion.paymentTermDays, 30);
  assert.equal(suggestion.paymentTermSource, "crm");
});

test("simplicity: bez karty CRM termin to mediana z historii faktur", () => {
  const suggestion = suggestInvoiceDefaults({
    crmPaymentTermsDays: null,
    history: [
      { issueDate: "2026-01-01", paymentDueDate: "2026-01-15", currency: "PLN" }, // 14
      { issueDate: "2026-02-01", paymentDueDate: "2026-02-22", currency: "PLN" }, // 21
      { issueDate: "2026-03-01", paymentDueDate: "2026-03-15", currency: "EUR" }, // 14
      { issueDate: "2026-04-01", paymentDueDate: null, currency: "EUR" }, // bez terminu
    ],
  });
  assert.equal(suggestion.paymentTermDays, 14);
  assert.equal(suggestion.paymentTermSource, "history");
  assert.equal(suggestion.termSampleCount, 3);
  assert.equal(suggestion.currency, "PLN");
  assert.equal(suggestion.currencySampleCount, 4);
});

test("simplicity: brak danych = brak sugestii, nigdy zgadywanie", () => {
  const suggestion = suggestInvoiceDefaults({ crmPaymentTermsDays: null, history: [] });
  assert.equal(suggestion.paymentTermDays, null);
  assert.equal(suggestion.paymentTermSource, null);
  assert.equal(suggestion.currency, null);
});

test("simplicity: szum w historii jest odrzucany (termin ujemny i > 365 dni)", () => {
  const suggestion = suggestInvoiceDefaults({
    crmPaymentTermsDays: null,
    history: [
      { issueDate: "2026-02-01", paymentDueDate: "2026-01-01", currency: "PLN" },
      { issueDate: "2026-01-01", paymentDueDate: "2027-06-01", currency: "PLN" },
      { issueDate: "2026-01-01", paymentDueDate: "2026-01-08", currency: "PLN" },
    ],
  });
  assert.equal(suggestion.paymentTermDays, 7);
  assert.equal(suggestion.termSampleCount, 1);
});

test("simplicity: nieprawidłowy termin z CRM jest ignorowany", () => {
  const suggestion = suggestInvoiceDefaults({
    crmPaymentTermsDays: 999,
    history: [
      { issueDate: "2026-01-01", paymentDueDate: "2026-01-11", currency: "PLN" },
    ],
  });
  assert.equal(suggestion.paymentTermDays, 10);
  assert.equal(suggestion.paymentTermSource, "history");
});

test("simplicity: dueDateFromTerm dodaje dni do daty wystawienia", () => {
  assert.equal(dueDateFromTerm("2026-01-20", 14), "2026-02-03");
  assert.equal(dueDateFromTerm("2026-01-20", 0), "2026-01-20");
  assert.equal(dueDateFromTerm("nie-data", 14), null);
  assert.equal(dueDateFromTerm("2026-01-20", -1), null);
});

/* ---------------------- katalog kluczy widoków ---------------------- */

const PAGE_SOURCES: Record<string, string> = {
  invoices: readFileSync(new URL("../src/app/invoices/page.tsx", import.meta.url), "utf8"),
  documents: readFileSync(new URL("../src/app/documents/page.tsx", import.meta.url), "utf8"),
  command: readFileSync(new URL("../src/app/command/page.tsx", import.meta.url), "utf8"),
  crm: readFileSync(new URL("../src/app/crm/page.tsx", import.meta.url), "utf8"),
  inventory: readFileSync(new URL("../src/app/inventory/page.tsx", import.meta.url), "utf8"),
  payroll: readFileSync(new URL("../src/app/payroll/page.tsx", import.meta.url), "utf8"),
};

test("simplicity: każdy prefKey użyty na stronach należy do katalogu", () => {
  for (const [page, source] of Object.entries(PAGE_SOURCES)) {
    for (const match of source.matchAll(/prefKey="([^"]+)"/g)) {
      assert.ok(
        isViewPreferenceKey(match[1]),
        `${page}: prefKey ${match[1]} spoza katalogu`,
      );
    }
  }
});

test("simplicity: każdy klucz katalogu jest użyty na którejś powierzchni", () => {
  const used = new Set<string>();
  for (const source of Object.values(PAGE_SOURCES)) {
    for (const match of source.matchAll(/prefKey="([^"]+)"/g)) used.add(match[1]);
  }
  for (const key of VIEW_PREFERENCE_KEYS) {
    assert.ok(used.has(key), `klucz ${key} nie jest użyty`);
  }
});

/* ----------------- pomiar widoku domyślnego (kontrakt) --------------- */

const INTERACTIVE = /<(button|input|select|textarea)\b|<a\s[^>]*href=/g;

function splitByShowMore(source: string): { text: string; inside: boolean }[] {
  const segments: { text: string; inside: boolean }[] = [];
  const tagRe = /<ShowMore\b|<\/ShowMore>/g;
  let depth = 0;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(source)) !== null) {
    if (match[0].startsWith("</")) {
      if (depth === 1) {
        segments.push({ text: source.slice(last, match.index), inside: true });
        last = match.index;
      }
      depth = Math.max(0, depth - 1);
    } else {
      if (depth === 0) {
        segments.push({ text: source.slice(last, match.index), inside: false });
        last = match.index;
      }
      depth += 1;
    }
  }
  segments.push({ text: source.slice(last), inside: depth > 0 });
  return segments;
}

function visibleCount(source: string): number {
  return splitByShowMore(source)
    .filter((segment) => !segment.inside)
    .reduce((sum, segment) => sum + [...segment.text.matchAll(INTERACTIVE)].length, 0);
}

function insideShowMore(source: string, needle: string): boolean {
  return splitByShowMore(source).some(
    (segment) => segment.inside && segment.text.includes(needle),
  );
}

/** Budżety widoku domyślnego po przeglądzie (pomiar bazowy: w nawiasie). */
const VISIBLE_BUDGETS: Record<string, number> = {
  invoices: 26, // było 47
  command: 24, // było 31
  crm: 14, // było 41
  inventory: 8, // było 67
  payroll: 10, // było 32
  documents: 5, // było 3 (formularz wgrywania to akcja główna — zostaje)
};

test("simplicity: widok domyślny głównych powierzchni mieści się w budżecie", () => {
  for (const [page, budget] of Object.entries(VISIBLE_BUDGETS)) {
    const visible = visibleCount(PAGE_SOURCES[page]);
    assert.ok(
      visible <= budget,
      `${page}: widok domyślny ma ${visible} elementów interaktywnych, budżet ${budget}`,
    );
  }
});

/* --------- widok zredukowany nie ukrywa akceptacji i bezpieczeństwa -- */

test("simplicity: kolejka zatwierdzeń i sugestie w Centrum dowodzenia są zawsze widoczne", () => {
  const source = PAGE_SOURCES.command;
  assert.equal(insideShowMore(source, 'id="approvals-heading"'), false);
  assert.equal(insideShowMore(source, 'id="proposals-heading"'), false);
  assert.equal(insideShowMore(source, 'id="day-brief-heading"'), false);
});

test("simplicity: kill switch i odwołanie mandatu nie są ukryte", () => {
  const source = PAGE_SOURCES.command;
  assert.equal(insideShowMore(source, "Włącz kill switch"), false);
  assert.equal(insideShowMore(source, "Odwołaj mandat"), false);
});

test("simplicity: akcje na fakturach i potwierdzenia korekt zakupowych są widoczne", () => {
  const source = PAGE_SOURCES.invoices;
  assert.equal(insideShowMore(source, "Wyślij do KSeF"), false);
  assert.equal(insideShowMore(source, "Potwierdź korektę zakupową"), false);
});

test("simplicity: zatwierdzenie listy płac jest widoczne", () => {
  const source = PAGE_SOURCES.payroll;
  assert.equal(insideShowMore(source, "Zatwierdź listę płac"), false);
  assert.equal(insideShowMore(source, "Oznacz jako wypłaconą"), false);
});

test("simplicity: komponent ShowMore zapisuje preferencję i ma aria-expanded", () => {
  const source = readFileSync(
    new URL("../src/app/ShowMore.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(source.includes("aria-expanded"));
  assert.ok(source.includes("/api/preferences"));
  assert.ok(source.includes("Pokaż więcej"));
});

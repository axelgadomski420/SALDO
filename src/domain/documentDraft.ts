/**
 * SZKIC Z OPISU („Stwórz z opisu", przyrost 2026-12-22): gdy opis
 * słowny użytkownika NIE dopasowuje się do żadnego wzoru z rejestru
 * SALDO (src/domain/documentTemplates.ts: matchDocumentTemplate),
 * profesjonalny szkic dokumentu powstaje z opisu przez model
 * językowy — ale na twardych zasadach właściciela: „bez przesady,
 * ma być profesjonalnie".
 *
 * Zasady wymuszone w tym module (czysta logika, testowalna bez sieci):
 *  - prompt jest ŚCISŁY: szkielet właściwy dla dokumentu (strony,
 *    przedmiot, postanowienia, terminy, postanowienia końcowe,
 *    podpisy), profesjonalny język prawniczy, zero wodolejstwa,
 *    zero dopisywania faktów;
 *  - jedyne fakty w szkicu pochodzą z opisu użytkownika oraz danych
 *    organizacji i kontrahenta, które SALDO już posiada; każda luka
 *    to jawny znacznik [DO UZUPEŁNIENIA: …], nigdy wymyślona wartość;
 *  - wynik jest zawsze SZKICEM do weryfikacji (status
 *    `generated_draft`), z klauzulą szkicu — nie trafia do rejestru
 *    wzorów i nie jest poradą prawną;
 *  - finalizeGeneratedDraft dopisuje klauzulę, gdyby model ją
 *    pominął, i wyciąga listę luk z treści — klient widzi dokładnie,
 *    co trzeba uzupełnić ręcznie.
 */

export const GENERATED_DRAFT_STATUS = "generated_draft" as const;

export const GENERATED_DRAFT_LABEL_PL = "szkic wygenerowany" as const;

export const GENERATED_DRAFT_CLAUSE =
  "Szkic wygenerowany z opisu — wzór roboczy do weryfikacji, nie porada prawna. Treść powstała wyłącznie na podstawie opisu użytkownika oraz danych organizacji i kontrahenta zapisanych w SALDO; miejsca oznaczone [DO UZUPEŁNIENIA: …] wymagają uzupełnienia przed użyciem dokumentu.";

export interface DraftGenerationContext {
  readonly description: string;
  /** Blok organizacji z danych SALDO (po scrubie identyfikatorów). */
  readonly organizationBlock: string | null;
  /** Blok kontrahenta z CRM (po scrubie identyfikatorów). */
  readonly counterpartyBlock: string | null;
}

export interface DraftGenerationPrompt {
  readonly system: string;
  readonly user: string;
}

const SYSTEM_PROMPT = [
  "Jesteś profesjonalnym redaktorem dokumentów firmowych w SALDO. Tworzysz szkic dokumentu w języku polskim na podstawie WYŁĄCZNIE: (1) opisu użytkownika, (2) danych organizacji i kontrahenta podanych w treści zadania. Nie masz żadnych innych źródeł.",
  "ZASADY BEZWZGLĘDNE:",
  "1. Używaj wyłącznie faktów z opisu i podanych danych. Nie wymyślaj nazw, kwot, dat, terminów, numerów (NIP, KRS, rachunków), adresów ani podstaw prawnych, których nie ma w materiale źródłowym.",
  "2. Każdą informację potrzebną w dokumencie, której nie ma w materiale, zapisz jako osobny znacznik w formacie [DO UZUPEŁNIENIA: nazwa informacji] — np. [DO UZUPEŁNIENIA: kwota wynagrodzenia]. Nigdy nie zgaduj wartości.",
  "3. Struktura dokumentu: tytuł dokumentu; miejscowość i data (data tylko jeśli wynika z materiału, inaczej znacznik); strony dokumentu; § 1 Przedmiot; kolejne paragrafy z postanowieniami wynikającymi z opisu; paragraf o terminach i rozliczeniach tylko w zakresie wynikającym z opisu; postanowienia końcowe; miejsce na podpisy stron.",
  "4. Język: profesjonalny, precyzyjny, zwięzły. Zero wodolejstwa, zero formułek marketingowych, zero komentarzy od siebie, zero wstępów w rodzaju „Oto dokument\". Zwróć WYŁĄCZNIE treść dokumentu.",
  "5. Nie powołuj się na przepisy, których nie wskazał użytkownik ani dane SALDO. Jeśli typ dokumentu zwykle wymaga podstawy prawnej, a nie wynika ona z materiału, wpisz [DO UZUPEŁNIENIA: podstawa prawna] zamiast wymyślać sygnatury przepisów.",
  "6. Na końcu dokumentu, po podpisach, umieść dokładnie tę klauzulę: " +
    "„Szkic wygenerowany z opisu — wzór roboczy do weryfikacji, nie porada prawna.\"",
].join("\n");

/**
 * Buduje ścisły prompt generowania szkicu. Tekst wejściowy jest już
 * po stronie serwisu oczyszczony ze kształtów identyfikatorów osób
 * (scrubBrainText) — model nie dostaje PESEL/NIP/e-maili/telefonów.
 */
export function buildDraftGenerationPrompt(
  input: DraftGenerationContext,
): DraftGenerationPrompt {
  const parts: string[] = [
    "OPIS DOKUMENTU OD UŻYTKOWNIKA:",
    input.description.trim(),
  ];
  if (input.organizationBlock) {
    parts.push("", "DANE ORGANIZACJI (strona z SALDO):", input.organizationBlock);
  } else {
    parts.push(
      "",
      "DANE ORGANIZACJI: brak w SALDO — stronę organizacji oznacz jako [DO UZUPEŁNIENIA: dane organizacji].",
    );
  }
  if (input.counterpartyBlock) {
    parts.push("", "DANE KONTRAHENTA (druga strona, z CRM SALDO):", input.counterpartyBlock);
  }
  parts.push(
    "",
    "Napisz kompletny, profesjonalny szkic dokumentu zgodny z opisem, trzymając się zasad z instrukcji systemowej.",
  );
  return { system: SYSTEM_PROMPT, user: parts.join("\n") };
}

export interface FinalizedDraft {
  readonly title: string;
  readonly body: string;
  /** Treści znaczników [DO UZUPEŁNIENIA: …] w kolejności wystąpienia. */
  readonly placeholders: readonly string[];
}

const PLACEHOLDER_PATTERN = /\[DO UZUPEŁNIENIA:\s*([^\]]+)\]/g;

export function extractDraftPlaceholders(body: string): string[] {
  const out: string[] = [];
  for (const match of body.matchAll(PLACEHOLDER_PATTERN)) {
    const label = (match[1] ?? "").trim();
    // „…” / „..." to generyczny przykład formatu (m.in. w samej
    // klauzuli szkicu), nie konkretna luka dokumentu.
    if (!label || label === "…" || label === "...") continue;
    if (!out.includes(label)) out.push(label);
  }
  return out;
}

/**
 * Domknięcie szkicu po modelu: odrzuca pusty wynik, zdejmuje
 * ewentualne ogrodzenie ``` z odpowiedzi, wyprowadza tytuł z
 * pierwszej niepustej linii i DOPISUJE klauzulę szkicu, jeśli model
 * jej nie umieścił. Treści merytorycznej nie zmienia w żaden inny
 * sposób — SALDO nie „poprawia" dokumentu po cichu.
 */
export function finalizeGeneratedDraft(rawText: string): FinalizedDraft {
  let body = (rawText ?? "").trim();
  body = body.replace(/^```[a-zA-Z]*\s*\n?/, "").replace(/\n?```\s*$/, "").trim();
  if (body.length < 40) {
    throw new Error(
      "Model nie zwrócił użytecznej treści szkicu — szkic nie został zapisany.",
    );
  }
  const firstLine =
    body
      .split("\n")
      .map((line) => line.replace(/^#+\s*/, "").trim())
      .find((line) => line.length > 0) ?? "Szkic dokumentu";
  const title = firstLine.slice(0, 200);
  if (!body.includes("wzór roboczy do weryfikacji, nie porada prawna")) {
    body = `${body}\n\n${GENERATED_DRAFT_CLAUSE}`;
  }
  return { title, body, placeholders: extractDraftPlaceholders(body) };
}

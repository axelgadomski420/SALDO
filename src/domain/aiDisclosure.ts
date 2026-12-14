/**
 * SALDO AI DISCLOSURE & LIABILITY MARKING.
 *
 * Every AI-produced or AI-assisted output carries a visible, readable
 * notice — never hidden fine print designed to be missed. Hidden or
 * unreadable clauses are ineffective and unethical; these notices are
 * shown at normal reading size next to the output itself, in document
 * footers and in the global footer. The full clause set lives in the
 * terms (draft for a lawyer) and docs/LIABILITY_AI.md explains honestly
 * what the clauses do and do not protect.
 *
 * Rules enforced here and in tests:
 *  - AI text is always labelled "unverified — check before you decide".
 *  - Generated documents/letters that used AI assistance get the footer
 *    automatically; deterministic documents do not claim AI involvement.
 *  - SALDO outputs are information, not tax/legal/accounting advice.
 */

export type DisclosureLanguage = "pl" | "en";

/** Badge shown next to every AI result in the UI. */
export function aiUnverifiedNotice(language: DisclosureLanguage): string {
  return language === "en"
    ? "AI result — unverified. SALDO does not decide for you: check it before any financial decision."
    : "Wynik AI — niezweryfikowany. SALDO nie decyduje za Ciebie: sprawdź go przed decyzją finansową.";
}

/** Short label for compact badges. */
export function aiBadgeLabel(language: DisclosureLanguage): string {
  return language === "en" ? "AI · unverified" : "AI · niezweryfikowane";
}

/**
 * Small print rendered in the global footer and on the terms page.
 * Readable on purpose: normal contrast, linked to the full clauses.
 */
export function aiLiabilitySmallPrint(language: DisclosureLanguage): string {
  return language === "en"
    ? "AI results in SALDO are informational only and are not tax, legal or accounting advice. AI may make mistakes; financial data is processed by AI providers only under approved data-processing policies. You verify results before acting — operations that require approval are never executed by AI without a human decision (approval trail: PCAFE)."
    : "Wyniki AI w SALDO mają charakter wyłącznie informacyjny i nie są poradą podatkową, prawną ani księgową. AI może popełniać błędy; dane finansowe trafiają do dostawców AI wyłącznie według zatwierdzonych polityk przetwarzania. Wyniki weryfikujesz przed działaniem — operacje wymagające akceptacji nigdy nie są wykonywane przez AI bez decyzji człowieka (ślad akceptacji: PCAFE).";
}

/** Footer appended to generated documents and letters. */
export function aiDocumentFooter(
  language: DisclosureLanguage,
  options: { readonly aiAssisted: boolean },
): string {
  if (options.aiAssisted) {
    return language === "en"
      ? "—\nDocument prepared with AI assistance in SALDO. AI output is unverified: check names, amounts and legal grounds before signing or sending. SALDO outputs are not tax, legal or accounting advice."
      : "—\nDokument przygotowany przy wsparciu AI w SALDO. Treść AI jest niezweryfikowana: sprawdź dane, kwoty i podstawy prawne przed podpisaniem lub wysłaniem. Wyniki SALDO nie są poradą podatkową, prawną ani księgową.";
  }
  return language === "en"
    ? "—\nDocument generated in SALDO from your data and deterministic rules. Check the content before signing or sending."
    : "—\nDokument wygenerowany w SALDO z Twoich danych i reguł deterministycznych. Sprawdź treść przed podpisaniem lub wysłaniem.";
}

/** Appends the correct footer exactly once (idempotent). */
export function appendDocumentFooter(
  text: string,
  language: DisclosureLanguage,
  options: { readonly aiAssisted: boolean },
): string {
  const footer = aiDocumentFooter(language, options);
  if (text.includes(footer)) return text;
  return `${text.replace(/\s+$/, "")}\n\n${footer}\n`;
}

/**
 * The clause set rendered in the terms (section "Wyniki AI") and kept
 * in sync with docs/legal/regulamin.md. DRAFT FOR A LAWYER — the texts
 * state their own limits: exclusions do not bind consumers where the
 * law forbids it and never cover intentional harm.
 */
export const AI_TERMS_CLAUSES_PL: readonly string[] = [
  "Wyniki generowane przez modele AI (podsumowania, wyjaśnienia, propozycje, szkice pism) mają charakter wyłącznie informacyjny i pomocniczy. Nie stanowią porady podatkowej, prawnej, księgowej ani doradztwa inwestycyjnego w rozumieniu przepisów prawa.",
  "Model AI może popełniać błędy, pomijać istotne okoliczności albo opierać się na nieaktualnych danych. Każdy wynik AI jest oznaczony w aplikacji jako niezweryfikowany; Klient ma obowiązek zweryfikować wynik przed podjęciem na jego podstawie decyzji finansowej, podatkowej lub prawnej.",
  "Obliczenia finansowe i podatkowe w SALDO wykonuje deterministyczny silnik reguł ze źródłami prawnymi, a nie model językowy. Wyniki silnika są szacunkami opartymi o dane Klienta; Klient weryfikuje deklaracje przed złożeniem do organu.",
  "Operacje finansowe wymagające akceptacji nie są wykonywane na podstawie samego wyniku AI: wymagają decyzji człowieka zapisanej w protokole PCAFE (kto, kiedy, na podstawie jakich dowodów). SALDO nie odpowiada za decyzje podjęte przez Klienta z pominięciem wymaganej akceptacji albo wbrew oznaczeniu wyniku jako niezweryfikowanego.",
  "Dane Klienta trafiają do dostawców AI wyłącznie w zakresie zatwierdzonych polityk przetwarzania (DPA) i reguł poufności SALDO; dane finansowe o wysokiej poufności nie są wysyłane do modeli darmowych ani dostawców bez zatwierdzonej polityki. Lista podprocesorów AI jest częścią polityki prywatności.",
  "Odpowiedzialność SALDO za wyniki AI jest ograniczona w granicach dozwolonych prawem. Ograniczenie nie dotyczy szkód wyrządzonych umyślnie ani odpowiedzialności, której nie można wyłączyć lub ograniczyć na mocy bezwzględnie obowiązujących przepisów; wobec konsumentów postanowienia mniej korzystne niż przepisy prawa nie wiążą konsumenta.",
  "Błąd w wyniku AI można zgłosić przez procedurę reklamacyjną opisaną w regulaminie; zgłoszenie powinno wskazywać wynik, datę i opis błędu. SALDO analizuje zgłoszenia i poprawia reguły oraz oznaczenia w ramach procesu ciągłego uczenia z nadzorem człowieka.",
];

export const AI_TERMS_CLAUSES_EN: readonly string[] = [
  "AI-generated results (summaries, explanations, proposals, draft letters) are informational and auxiliary only. They are not tax, legal, accounting or investment advice within the meaning of applicable law.",
  "An AI model may make mistakes, omit material facts or rely on outdated data. Every AI result is labelled unverified in the app; the Client must verify a result before making a financial, tax or legal decision based on it.",
  "Financial and tax calculations in SALDO are performed by a deterministic rules engine with legal sources, not by a language model. Engine results are estimates based on the Client's data; the Client verifies filings before submitting them to an authority.",
  "Financial operations that require approval are never executed on the basis of an AI result alone: they require a human decision recorded in the PCAFE protocol (who, when, on what evidence). SALDO is not liable for decisions the Client takes bypassing a required approval or against an unverified-result label.",
  "Client data reaches AI providers only within approved data-processing policies (DPA) and SALDO confidentiality rules; highly confidential financial data is never sent to free models or providers without an approved policy. The AI sub-processor list is part of the privacy policy.",
  "SALDO's liability for AI results is limited to the extent permitted by law. The limitation does not cover intentional harm or liability that cannot be excluded or limited under mandatory law; towards consumers, terms less favourable than the law do not bind the consumer.",
  "An error in an AI result can be reported through the complaint procedure in the terms; the report should identify the result, date and the error. SALDO reviews reports and improves rules and labels under human-supervised learning.",
];

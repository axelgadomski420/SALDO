/**
 * i18n coverage scanner (Etap V).
 *
 * Finds hard-coded Polish user-visible strings in UI components
 * (src/app/**\/*.tsx) that are not routed through the phrase dictionary
 * (ph(...)) or the core dictionary (t(...)/tr(...)). The coverage test
 * in tests/i18n-coverage.test.ts fails when this returns anything, so a
 * new Polish string cannot silently ship untranslated.
 *
 * Allow-listed: brand names and acronyms that are identical in English
 * (SALDO, KSeF, NGO, CIT, VAT, NIP, ZUS, ...), code-like identifiers,
 * URLs/paths, enum comparisons, object keys and JSX attributes that
 * carry code rather than copy (className, href, value, ...).
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const PL_DIACRITIC = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/;
// Polish words without diacritics that appear in UI copy. Single
// code-like tokens (lowercase identifiers) are excluded separately.
const PL_WORDS = new Set(
  (
    "nie dla oraz lub jest brak zapisz dodaj organizacja organizacji faktura faktury dokument dokumenty kwota kwoty status data daty nazwa opis konto konta podatek podatku termin terminu ustawienia raport raporty agent agenci zadanie zadania projekt projekty koszt koszty saldo waluta waluty kurs kursu pulpit podatki okres okresu rok roku błąd uwaga ostrzeżenie weryfikacja integracja integracje transakcja transakcji kontrahent klient klienci dostawca odbiorca marża dotacja dotacji darowizna sprawozdanie obowiązek zmiana zmiany ustawa przepis źródło mandat limit operacja akceptacja anuluj eksport import lista historia podsumowanie kolejka aktywny aktywna aktywne wymagane opcjonalne dostępne eksportu zgoda zgody dane danych hasło logowanie rejestracja sesja sesje adres firma firmy bank banku przelew wpłata wypłata opłata opłaty umowa umowy rata raty plan planu pakiet cena ceny dane netto brutto razem łącznie miesięcznie rocznie dostęp dostępu odczyt zapis zapisy tylko wszystkie żaden nowa nowe nowy ostatni ostatnia pierwszy pierwsza poprzedni poprzednia następny następna bieżący bieżąca stały stała zmienne kategoria kategorii rejestr rejestru wpis wpisy propozycja propozycji kategoriach okresy harmonogram transza transze zaliczka zaliczki wkład własny własnego cel celowa celowe celowych ogólne ogólny ogólna szczegółowe szczegóły ogólnych bieżących otwartych zamkniętych aktywnych oczekujących zakończonych wstrzymanych odwołanych zaplanowanych wykonanych nieudanych udanych krytycznych ostrzegawczych informacyjnych priorytetowych najważniejsze najważniejszy najważniejsza główne główny główna dodatkowe dodatkowy dodatkowa podstawowe podstawowy podstawowa rozszerzone rozszerzony rozszerzona uproszczone uproszczony uproszczona pełne pełny pełna częściowe częściowy częściowa całkowite całkowity całkowita szacunkowe szacunkowy szacunkowa przewidywane przewidywany przewidywana rzeczywiste rzeczywisty rzeczywista deklarowane deklarowany deklarowana zweryfikowane zweryfikowany zweryfikowana niezweryfikowane potwierdzone potwierdzony potwierdzona odrzucone odrzucony odrzucona przyjęte przyjęty przyjęta wysłane wysłany wysłana odebrane odebrany odebrana opłacone opłacony opłacona przeterminowane przeterminowany przeterminowana zaległe zaległy zaległa otwarte otwarty otwarta zamknięte zamknięty zamknięta aktywne aktywny aktywna nieaktywne nieaktywny nieaktywna wstrzymane wstrzymany wstrzymana odwołane odwołany odwołana zaplanowane zaplanowany zaplanowana wykonane wykonany wykonana nieudane nieudany nieudana udane udany udana krytyczne krytyczny krytyczna ostrzegawcze ostrzegawczy ostrzegawcza informacyjne informacyjny informacyjna oczekuje wymaga weryfikacji rozpoznana rozpoznany przetwarzany przetworzony przetworzona potwierdzenia zatwierdzenia odrzucenia wysyłki pobrania pobierania ładowania zapisywania usuwania tworzenia edycji importu eksportu generowania obliczania sprawdzania połączenia integracji konfiguracji aktywacji rejestracji logowania wylogowania zaproszenia członków faktur zobowiązań należności kosztów przychodów wydatków wpływów obciążeń salda rachunku kontrahenta dostawcy odbiorcy klienta projektu budżetu grantu dotacji darowizny mandatu operacji zadania harmonogramu przebiegu raportu briefingu agenta agentów ustalenia rekomendacji scenariusza symulacji ryzyka okazji sygnału trendu wzrostu spadku procentu punktów średniej sumy kwoty wartości ceny limitu okresu terminu daty godziny minuty sekundy tygodnia kwartału półrocza danych osobowych finansowych księgowych podatkowych prawnych handlowych ogólnych szczegółowych bieżących otwartych zamkniętych aktywnych oczekujących zakończonych wstrzymanych odwołanych zaplanowanych wykonanych nieudanych krytycznych ostrzegawczych informacyjnych najważniejsze główne dodatkowe podstawowe rozszerzone uproszczone pełne częściowe całkowite szacunkowe przewidywane rzeczywiste deklarowane zweryfikowane potwierdzone odrzucone przyjęte wysłane odebrane opłacone przeterminowane zaległe otwarte zamknięte nieaktywne wstrzymane odwołane zaplanowane wykonane nieudane udane krytyczne ostrzegawcze informacyjne"
  ).split(/\s+/),
);

export function isPolishText(text) {
  if (!text || !/[A-Za-zĄ-Żą-ż]/.test(text)) return false;
  if (/^\s*(https?:\/\/|\/)/.test(text)) return false; // URL or path
  if (/^[a-z0-9_.\/-]+$/.test(text.trim())) return false; // code-like token
  if (PL_DIACRITIC.test(text)) return true;
  const words = text
    .toLowerCase()
    .replace(/[^a-ząćęłńóśźż\s-]/gi, " ")
    .split(/[\s-]+/)
    .filter(Boolean);
  return words.some((w) => PL_WORDS.has(w));
}

const SKIP_ATTRS = new Set([
  "className", "id", "href", "src", "type", "name", "value", "key",
  "htmlFor", "role", "method", "action", "target", "rel", "autoComplete",
  "inputMode", "pattern", "accept", "aria-controls", "aria-describedby",
  "aria-labelledby", "aria-current", "aria-live", "lang", "dir", "step",
  "min", "max", "rows", "cols", "colSpan", "rowSpan",
]);
const TEXT_ATTRS = new Set(["placeholder", "aria-label", "title", "alt", "label"]);
const SKIP_METHODS = new Set([
  "includes", "indexOf", "startsWith", "endsWith", "get", "set", "has",
  "delete", "add", "remove", "toggle", "querySelector", "querySelectorAll",
  "closest", "matches", "getAttribute", "setAttribute", "removeAttribute",
  "split", "join", "replace", "replaceAll", "localeCompare", "matchMedia",
]);
const BRAND_JSX = new Set([
  "SALDO", "KSeF", "NGO", "NGO PRO", "CIT", "VAT", "NIP", "ZUS", "PIT",
  "Future", "Briefing", "Onboarding", "OPERATOR", "LEARNING", "SCOUT",
  "LEGAL", "CEO", "CFO", "AI Router", "English", "BLIK", "Stripe", "EUR",
  "USD", "PLN", "PDF", "CSV", "XML", "HTML", "JSON", "API", "MFA", "TOTP",
  "QR", "IBAN", "SWIFT", "BIC", "REGON", "KRS", "CRBR", "OPP", "JDG",
  "PCAFE", "GUARDIAN", "STRATEGIST", "RED TEAM", "ACCOUNTANT", "TAX",
  "BANKING", "SCOUT i LEGAL", "Autonomous Financial Intelligence",
  "SALDO INTELLIGENCE STATUS", "SALDO — Autonomous Financial Intelligence",
]);

function templatePhrase(node) {
  let text = node.head.text;
  node.templateSpans.forEach((span, i) => {
    text += `{${i}}` + span.literal.text;
  });
  return text;
}

function isSkippedString(node, parent) {
  if (!parent) return false;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  // Translation-map entry: Polish phrase key -> English value (e.g. the
  // three phrases in global-error.tsx). Dictionary-routed by
  // construction, not hard-coded copy.
  if (
    ts.isPropertyAssignment(parent) &&
    parent.initializer === node &&
    ts.isStringLiteral(parent.name) &&
    isPolishText(parent.name.text)
  ) return true;
  if (
    ts.isPropertyAssignment(parent) &&
    ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "textDecoration", "background", "color", "border", "margin", "padding", "display", "position", "width", "height", "maxWidth", "minWidth", "gridTemplateColumns", "flexDirection", "alignItems", "justifyContent", "textAlign", "overflow", "cursor", "opacity", "zIndex"].includes(parent.name.getText())
  ) return true;
  if (ts.isPropertySignature(parent) || ts.isMethodSignature(parent)) return true;
  if (ts.isJsxAttribute(parent) && SKIP_ATTRS.has(parent.name.text)) return true;
  if (
    ts.isBinaryExpression(parent) &&
    [
      ts.SyntaxKind.EqualsEqualsToken,
      ts.SyntaxKind.EqualsEqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsToken,
      ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ts.SyntaxKind.InKeyword,
    ].includes(parent.operatorToken.kind)
  ) return true;
  if (ts.isCaseClause(parent)) return true;
  if (ts.isCallExpression(parent)) {
    const callee = parent.expression;
    // Already routed through a dictionary.
    if (ts.isIdentifier(callee) && ["t", "tr", "ph", "phrase", "phraseFor", "phraseForUi"].includes(callee.text)) return true;
    // translatePhrase(language, "Polish key") is dictionary-routed too.
    if (
      ts.isIdentifier(callee) &&
      callee.text === "translatePhrase" &&
      parent.arguments[1] === node
    ) return true;
    if (
      ts.isPropertyAccessExpression(callee) &&
      SKIP_METHODS.has(callee.name.text) &&
      parent.arguments[0] === node
    ) return true;
  }
  return false;
}

/**
 * Collect user-visible Polish occurrences in one TS/TSX file.
 * Each occurrence: { kind, text, start, end, line } where text is the
 * phrase-dictionary key (templates use {0}, {1}, ... placeholders).
 */
export function collectOccurrences(file, sourceText) {
  const text = sourceText ?? fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const occurrences = [];
  const lineOf = (node) =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  function visit(node, parent) {
    if (ts.isJsxText(node)) {
      const value = node.text.replace(/\s+/g, " ").trim();
      if (
        value &&
        !BRAND_JSX.has(value) &&
        (isPolishText(value) ||
          (/\s/.test(value) && /[A-Za-zĄ-Żą-ż]/.test(value)) ||
          /^[A-ZĄĆĘŁŃÓŚŹŻ][a-ząćęłńóśźż]+$/.test(value))
      ) {
        occurrences.push({
          kind: "jsx-text",
          text: value,
          start: node.getStart(sf),
          end: node.getEnd(),
          raw: node.text,
          line: lineOf(node),
        });
      }
      return;
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const value = node.text;
      if (!isSkippedString(node, parent)) {
        const inTextAttr =
          parent && ts.isJsxAttribute(parent) && TEXT_ATTRS.has(parent.name.text);
        const multiWordCopy =
          /\s/.test(value.trim()) &&
          /[A-Za-zĄ-Żą-ż]/.test(value) &&
          !/^[a-z0-9-]+(\s+[a-z0-9-]+)+$/.test(value.trim()) &&
          !/^\s*(https?:\/\/|\/)/.test(value) &&
          !/(var\(--|repeat\(|minmax\(|\d+px\b|solid\s|rgba?\()/.test(value);
        const capitalizedWord = /^[A-ZĄĆĘŁŃÓŚŹŻ][a-ząćęłńóśźż]+$/.test(value.trim());
        if (
          isPolishText(value) ||
          multiWordCopy ||
          capitalizedWord ||
          (inTextAttr && /[A-Za-z]/.test(value) && !/^[A-Za-z]+\/[A-Za-z]+$/.test(value))
        ) {
          occurrences.push({
            kind: parent && ts.isJsxAttribute(parent) ? "jsx-attr" : "string",
            text: value.replace(/\s+/g, " ").trim(),
            start: node.getStart(sf),
            end: node.getEnd(),
            line: lineOf(node),
          });
        }
      }
    }
    if (ts.isTemplateExpression(node)) {
      const phrase = templatePhrase(node);
      const sqlLike = /^\s*(select|insert|update|delete|with)\b/i.test(phrase);
      const urlLike = /^\s*(https?:\/\/|\/)/.test(phrase);
      if (!sqlLike && !urlLike && isPolishText(phrase.replace(/\{\d+\}/g, " "))) {
        occurrences.push({
          kind: "template",
          text: phrase.replace(/\s+/g, " ").trim(),
          start: node.getStart(sf),
          end: node.getEnd(),
          line: lineOf(node),
          expressions: node.templateSpans.map((span) => ({
            start: span.expression.getStart(sf),
            end: span.expression.getEnd(),
          })),
        });
      }
      node.templateSpans.forEach((span) => visit(span.expression, node));
      return;
    }
    ts.forEachChild(node, (child) => visit(child, node));
  }
  visit(sf, null);
  return occurrences;
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (entry.name.endsWith(".tsx")) out.push(p);
  }
  return out;
}

/** UI files covered by the translation guarantee. */
export function uiFiles(root) {
  const serverOnly = new Set([
    path.join(root, "src/app/layout.tsx"),
    path.join(root, "src/app/page.tsx"),
    path.join(root, "src/app/login/page.tsx"),
    path.join(root, "src/app/register/page.tsx"),
  ]);
  return walk(path.join(root, "src/app")).filter(
    (f) =>
      !serverOnly.has(f) &&
      !f.includes(`${path.sep}legal${path.sep}`) &&
      !f.endsWith("LanguageSwitcher.tsx"),
  );
}

export function scanUi(root) {
  const findings = [];
  for (const file of uiFiles(root)) {
    for (const occ of collectOccurrences(file)) {
      findings.push({ file: path.relative(root, file), ...occ });
    }
  }
  return findings;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = process.argv[2] ?? process.cwd();
  const findings = scanUi(root);
  for (const f of findings) {
    console.log(`${f.file}:${f.line} [${f.kind}] ${JSON.stringify(f.text)}`);
  }
  console.log(`Hard-coded Polish UI strings: ${findings.length}`);
  process.exit(findings.length > 0 ? 1 : 0);
}

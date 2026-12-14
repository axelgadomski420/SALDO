import {
  LEGAL_DOCUMENT_VERSION,
  LEGAL_DRAFT_NOTICE,
  type LegalDocumentKind,
} from "./privacy.ts";
import { translatePhrase } from "./phrase.ts";

/**
 * Legal document templates (P0-9). DRAFTS for a lawyer: placeholders in
 * [BRACKETS] must be completed by the owner (entity, address, contact,
 * subprocessors, prices/trial decisions) and the whole text approved by
 * a lawyer before production use. The same texts live in docs/legal/
 * for review; pages /legal/* render from here so version and content
 * cannot drift from the consent registry.
 */

export interface LegalDocument {
  readonly kind: LegalDocumentKind;
  readonly slug: string;
  readonly title: string;
  readonly version: string;
  readonly draftNotice: string;
  readonly sections: readonly { heading: string; body: readonly string[] }[];
}

const draft = LEGAL_DRAFT_NOTICE;

export const LEGAL_DOCUMENTS: readonly LegalDocument[] = [
  {
    kind: "terms",
    slug: "regulamin",
    title: "Regulamin SALDO",
    version: LEGAL_DOCUMENT_VERSION,
    draftNotice: draft,
    sections: [
      {
        heading: "1. Postanowienia ogólne",
        body: [
          "Usługodawcą jest [PODMIOT: nazwa, forma prawna, adres, NIP, KRS/CEIDG], dalej „SALDO”. Kontakt: [EMAIL KONTAKTOWY], [TELEFON].",
          "SALDO jest platformą finansowo-księgową dla JDG, spółek oraz fundacji i stowarzyszeń. Regulamin określa zasady korzystania z usługi, pakiety PRO, płatności, odpowiedzialność i reklamacje.",
          "Klientem jest przedsiębiorca albo organizacja. Konsumentów dotyczą przepisy bezwzględnie obowiązujące; postanowienia sprzeczne z nimi nie wiążą konsumenta. [PRAWNIK: zweryfikować zakres B2B/B2C.]",
        ],
      },
      {
        heading: "2. Konto i organizacja",
        body: [
          "Konto zakłada osoba uprawniona do reprezentowania klienta. Klient odpowiada za poufność haseł, MFA i uprawnienia członków organizacji.",
          "Role w organizacji (właściciel, administrator, księgowość, podgląd) określa właściciel. SALDO zapisuje operacje w dzienniku audytu.",
          "Klient może w każdej chwili wyeksportować dane organizacji i zażądać usunięcia konta lub organizacji z okresem karencji opisanym w polityce prywatności.",
        ],
      },
      {
        heading: "3. Pakiety i płatności",
        body: [
          "Profile PRO miesięcznie, ceny brutto (z VAT): SALDO PRIVATE 99 zł, SALDO JDG 149 zł, SALDO COMPANY (spółka z o.o.) 499 zł, SALDO FOUNDATION (fundacja) 499 zł — profil FOUNDATION obejmuje fundacje, fundacje rodzinne i stowarzyszenia (podtyp wybierany w ramach profilu, bez dopłaty). Profil wynika z rodzaju konta.",
          "Płatności obsługuje Stripe. Okres próbny: [LICZBA DNI / BRAK — decyzja właściciela]. Po nieudanej płatności obowiązuje okres łaski [LICZBA DNI], potem dostęp tylko do odczytu i eksportu; dane nie są kasowane za brak płatności.",
          "Anulowanie subskrypcji działa na koniec bieżącego okresu rozliczeniowego. Faktury abonamentowe wystawia [PODMIOT] za pośrednictwem Stripe. [PRAWNIK: zweryfikować zasady zwrotów i odstąpienia.]",
        ],
      },
      {
        heading: "4. Charakter usługi i odpowiedzialność",
        body: [
          "Obliczenia podatkowe i prognozy SALDO są szacunkami opartymi o dane klienta i reguły ze źródłami prawnymi; nie zastępują porady księgowej, podatkowej ani prawnej. Klient weryfikuje deklaracje przed złożeniem.",
          "Agenci SALDO analizują i rekomendują; operacje finansowe wymagają zatwierdzenia człowieka albo mandatu o określonym limicie. SALDO nie zaciąga kredytów ani nie dysponuje środkami klienta poza udzielonym mandatem.",
          "Odpowiedzialność SALDO jest ograniczona do [ZAKRES — prawnik], z wyłączeniem szkód wyrządzonych umyślnie oraz odpowiedzialności, której nie można wyłączyć prawnie.",
        ],
      },
      {
        heading: "5. Reklamacje i zmiany regulaminu",
        body: [
          "Reklamacje: [EMAIL], odpowiedź w ciągu [TERMIN] dni roboczych.",
          "Zmiana regulaminu wymaga powiadomienia z wyprzedzeniem [TERMIN] i ponownej akceptacji nowej wersji przy logowaniu. Brak akceptacji uprawnia do zakończenia umowy i eksportu danych.",
          "Prawo właściwe: polskie. Sąd właściwy: [MIEJSCOWOŚĆ — prawnik].",
        ],
      },
      {
        heading: "6. Wyniki AI, weryfikacja i odpowiedzialność za AI",
        body: [
          "Wyniki generowane przez modele AI (podsumowania, wyjaśnienia, propozycje, szkice pism) mają charakter wyłącznie informacyjny i pomocniczy. Nie stanowią porady podatkowej, prawnej, księgowej ani doradztwa inwestycyjnego w rozumieniu przepisów prawa.",
          "Model AI może popełniać błędy, pomijać istotne okoliczności albo opierać się na nieaktualnych danych. Każdy wynik AI jest oznaczony w aplikacji jako niezweryfikowany; Klient ma obowiązek zweryfikować wynik przed podjęciem na jego podstawie decyzji finansowej, podatkowej lub prawnej.",
          "Obliczenia finansowe i podatkowe w SALDO wykonuje deterministyczny silnik reguł ze źródłami prawnymi, a nie model językowy. Wyniki silnika są szacunkami opartymi o dane Klienta; Klient weryfikuje deklaracje przed złożeniem do organu.",
          "Operacje finansowe wymagające akceptacji nie są wykonywane na podstawie samego wyniku AI: wymagają decyzji człowieka zapisanej w protokole PCAFE (kto, kiedy, na podstawie jakich dowodów). SALDO nie odpowiada za decyzje podjęte przez Klienta z pominięciem wymaganej akceptacji albo wbrew oznaczeniu wyniku jako niezweryfikowanego.",
          "Dane Klienta trafiają do dostawców AI wyłącznie w zakresie zatwierdzonych polityk przetwarzania (DPA) i reguł poufności SALDO; dane finansowe o wysokiej poufności nie są wysyłane do modeli darmowych ani dostawców bez zatwierdzonej polityki. Lista podprocesorów AI jest częścią polityki prywatności.",
          "Odpowiedzialność SALDO za wyniki AI jest ograniczona w granicach dozwolonych prawem. Ograniczenie nie dotyczy szkód wyrządzonych umyślnie ani odpowiedzialności, której nie można wyłączyć lub ograniczyć na mocy bezwzględnie obowiązujących przepisów; wobec konsumentów postanowienia mniej korzystne niż przepisy prawa nie wiążą konsumenta.",
          "Błąd w wyniku AI można zgłosić przez procedurę reklamacyjną z pkt 5; zgłoszenie powinno wskazywać wynik, datę i opis błędu. SALDO analizuje zgłoszenia i poprawia reguły oraz oznaczenia w ramach procesu ciągłego uczenia z nadzorem człowieka.",
          "[PRAWNIK: zweryfikować klauzule AI względem ustawy o świadczeniu usług drogą elektroniczną, przepisów konsumenckich i AI Act.]",
        ],
      },
    ],
  },
  {
    kind: "privacy",
    slug: "prywatnosc",
    title: "Polityka prywatności SALDO",
    version: LEGAL_DOCUMENT_VERSION,
    draftNotice: draft,
    sections: [
      {
        heading: "1. Administrator i kontakt",
        body: [
          "Administratorem danych konta jest [PODMIOT]. Kontakt w sprawach prywatności: [EMAIL RODO]. Inspektor ochrony danych: [IOD / BRAK — decyzja i dane].",
          "Dane finansowe organizacji klient powierza SALDO jako podmiotowi przetwarzającemu na podstawie umowy powierzenia (DPA); administratorem tych danych jest klient.",
        ],
      },
      {
        heading: "2. Jakie dane i po co",
        body: [
          "Konto: email, nazwa, hasło wyłącznie jako hash, MFA, sesje (IP, przeglądarka), zgody i akceptacje dokumentów — wykonanie umowy i bezpieczeństwo.",
          "Organizacja: dane rejestrowe, dokumenty źródłowe, faktury, księgowość, podatki, transakcje bankowe (IBAN wyłącznie maskowany), ustalenia agentów, briefingi i raporty — świadczenie usługi.",
          "Płatności: dane płatnika i faktury abonamentowe; dane karty przetwarza wyłącznie Stripe.",
          "Marketing: wyłącznie za osobną, odwoływalną zgodą. Brak zgody marketingowej nie ogranicza usługi.",
        ],
      },
      {
        heading: "3. Odbiorcy i podprocesorzy",
        body: [
          "Aktualny rejestr podprocesorów jest dostępny w ustawieniach prywatności (/settings/privacy) z kategorią, celem, krajem i statusem DPA. Zmiana podprocesora jest komunikowana z wyprzedzeniem [TERMIN].",
          "Dane poufne finansowe nie trafiają do dostawców AI bez zatwierdzonej umowy powierzenia i polityki danych; domyślnie żaden dostawca AI nie jest zatwierdzony dla takich danych.",
          "Dostawcy AI otrzymują wyłącznie dane niezbędne do zadania, zgodnie z polityką modelu zatwierdzoną przez operatora; zapytania i odpowiedzi AI nie zawierają sekretów ani danych uwierzytelniających, a dziennik użycia AI nie przechowuje treści zapytań. Wyniki AI są oznaczone jako niezweryfikowane i nie są podstawą automatycznych operacji finansowych bez akceptacji człowieka (PCAFE).",
          "Faktury trafiają do Krajowego Systemu e-Faktur na podstawie przepisów prawa.",
        ],
      },
      {
        heading: "4. Retencja i usuwanie",
        body: [
          "Dane konta i organizacji przechowujemy do usunięcia konta/organizacji. Usunięcie ma 14-dniowy okres karencji z możliwością cofnięcia; potem dane są kasowane albo anonimizowane.",
          "Dokumentacja księgowa i podatkowa może podlegać obowiązkowi przechowywania (orientacyjnie 5 lat) — takie kategorie obejmuje legal hold z podstawą i datą końca, widoczną w ustawieniach prywatności. [PRAWNIK: potwierdzić okresy per rodzaj klienta.]",
          "Pakiet eksportu jest dostępny przez jednorazowy link ważny 24 godziny i kasowany po pobraniu albo wygaśnięciu. Kopie zapasowe rotują według polityki retencji; usunięte dane znikają z kopii po rotacji.",
        ],
      },
      {
        heading: "5. Twoje prawa",
        body: [
          "Masz prawo dostępu, sprostowania, usunięcia, ograniczenia, przenoszenia danych (eksport ZIP/CSV w ustawieniach prywatności) i sprzeciwu. Zgodę marketingową możesz wycofać w każdej chwili.",
          "Skargę możesz wnieść do Prezesa Urzędu Ochrony Danych Osobowych. Kontakt w sprawie praw: [EMAIL RODO], odpowiedź co do zasady w ciągu miesiąca.",
        ],
      },
      {
        heading: "6. Bezpieczeństwo",
        body: [
          "Szyfrowanie transportu i danych w spoczynku, MFA, role i izolacja organizacji, dziennik audytu z łańcuchem hashy, kopie zapasowe z testowanym odtwarzaniem, limity prób logowania.",
          "Incydenty bezpieczeństwa zgłaszamy zgodnie z RODO; procedura incydentów: [ODNOŚNIK WEWNĘTRZNY — właściciel].",
        ],
      },
    ],
  },
  {
    kind: "dpa",
    slug: "dpa",
    title: "Umowa powierzenia przetwarzania danych (DPA)",
    version: LEGAL_DOCUMENT_VERSION,
    draftNotice: draft,
    sections: [
      {
        heading: "1. Strony i przedmiot",
        body: [
          "Administrator: klient SALDO (organizacja). Podmiot przetwarzający: [PODMIOT]. Powierzenie następuje w celu świadczenia usługi SALDO zgodnie z regulaminem i udokumentowanymi poleceniami administratora.",
          "Kategorie danych: dane kontrahentów, pracowników/współpracowników w dokumentach, dane finansowe, faktury, transakcje, dokumenty źródłowe. Kategorie osób: kontrahenci, członkowie organizacji, darczyńcy, beneficjenci projektów NGO. [PRAWNIK: doprecyzować.]",
        ],
      },
      {
        heading: "2. Obowiązki podmiotu przetwarzającego",
        body: [
          "Przetwarzanie wyłącznie na polecenie administratora, poufność personelu, środki techniczne i organizacyjne adekwatne do ryzyka (szyfrowanie, MFA, role, audyt, backupy).",
          "Pomoc administratorowi w realizacji praw osób, ocenie skutków i zgłoszeniach naruszeń; naruszenie zgłaszane administratorowi bez zbędnej zwłoki, nie później niż [TERMIN] od stwierdzenia.",
          "Po zakończeniu usługi dane są zwracane (eksport) i kasowane albo anonimizowane, z wyjątkiem kategorii objętych obowiązkiem przechowywania (legal hold).",
        ],
      },
      {
        heading: "3. Podpowierzenie i transfery",
        body: [
          "Podprocesorzy z rejestru w ustawieniach prywatności; sprzeciw administratora wobec nowego podprocesora w terminie [TERMIN].",
          "Transfer poza EOG wyłącznie przy mechanizmie zgodnym z RODO (decyzja adekwatności / klauzule umowne) ujawnionym w rejestrze. [PRAWNIK: zweryfikować dostawców.]",
        ],
      },
      {
        heading: "4. Audyt i odpowiedzialność",
        body: [
          "Administrator może audytować powierzenie [ZASADY — prawnik]; SALDO udostępnia dokumentację bezpieczeństwa i rejestr podprocesorów.",
          "Odpowiedzialność stron według regulaminu i przepisów RODO. [PRAWNIK: limity i kary.]",
        ],
      },
    ],
  },
  {
    kind: "cookies",
    slug: "cookies",
    title: "Polityka cookies SALDO",
    version: LEGAL_DOCUMENT_VERSION,
    draftNotice: draft,
    sections: [
      {
        heading: "1. Jakich cookies używamy",
        body: [
          "Niezbędne: saldo_session — sesja logowania (httpOnly), wygasa po 30 dniach albo limicie bezczynności ustawionym przez użytkownika i jest kasowane przy wylogowaniu. Bez niego logowanie nie działa i nie wymaga zgody.",
          "Funkcjonalne (tylko za zgodą albo po świadomym wyborze ustawienia): saldo_locale — język interfejsu (12 miesięcy), saldo_theme — motyw wyglądu (12 miesięcy) oraz wpis w pamięci przeglądarki saldo-install-dismissed — odrzucenie propozycji instalacji aplikacji.",
          "Analityczne i marketingowe: SALDO nie używa obecnie żadnych ciasteczek analitycznych ani marketingowych i nie ładuje skryptów podmiotów trzecich. Kategorie te występują w banerze zgody wyłącznie po to, aby przyszłe narzędzie mogło działać dopiero po świadomej zgodzie i wpisie do rejestru.",
          "Pełny rejestr ciasteczek (nazwa, cel, kategoria, okres) znajduje się w ustawieniach prywatności, sekcja Ciasteczka.",
        ],
      },
      {
        heading: "2. Zarządzanie zgodą",
        body: [
          "Przy pierwszej wizycie SALDO pyta o zgodę w banerze ciasteczek: możesz zaakceptować wszystkie kategorie, wybrać tylko niezbędne albo zaznaczyć kategorie samodzielnie. Bez decyzji żadna kategoria opcjonalna nie działa.",
          "Wybór zmienisz w każdej chwili: w ustawieniach prywatności (sekcja Ciasteczka) albo przyciskiem Ustawienia ciasteczek w stopce strony. Wycofanie zgody funkcjonalnej usuwa ciasteczka językowe i motywu. Decyzje zalogowanego użytkownika zapisujemy z wersją polityki i datą w historii zgód (do pobrania jako CSV).",
          "Cookies możesz też zablokować w przeglądarce; zablokowanie cookie sesji uniemożliwi zalogowanie. Lista aktywnych sesji i ich unieważnianie: ustawienia bezpieczeństwa konta.",
        ],
      },
    ],
  },
];

export function legalDocumentBySlug(slug: string): LegalDocument | null {
  return LEGAL_DOCUMENTS.find((doc) => doc.slug === slug) ?? null;
}

export function renderLegalDocumentMarkdown(doc: LegalDocument): string {
  const lines = [
    `# ${doc.title}`,
    "",
    `> ${doc.draftNotice}`,
    "",
    `Wersja: ${doc.version}`,
    "",
  ];
  for (const section of doc.sections) {
    lines.push(`## ${section.heading}`, "");
    for (const paragraph of section.body) lines.push(paragraph, "");
  }
  return lines.join("\n");
}


/**
 * English legal pages are an informational translation only. The
 * Polish version is binding; both remain drafts for a lawyer and the
 * Polish source text is never changed by translation.
 */
export const LEGAL_EN_BINDING_NOTICE =
  "Informational translation only — the Polish version of this document is binding. Draft for legal review.";

export function legalDocumentLocalized(
  slug: string,
  language: "pl" | "en",
): LegalDocument | null {
  const doc = legalDocumentBySlug(slug);
  if (!doc || language === "pl") return doc;
  return {
    ...doc,
    title: translatePhrase(language, doc.title),
    draftNotice: LEGAL_EN_BINDING_NOTICE,
    sections: doc.sections.map((section) => ({
      heading: translatePhrase(language, section.heading),
      body: section.body.map((paragraph) => translatePhrase(language, paragraph)),
    })),
  };
}

/**
 * SALDO COMPANY LIFECYCLE — WERYFIKACJA AUTOMATYZACJI URZĘDOWEJ,
 * PORADNIKI I PISMA (uzupełnienie modułu 0057, docs/COMPANY_LIFECYCLE.md).
 *
 * Dla każdego złożenia sprawy cyklu życia zweryfikowano 2026-12-15
 * w oficjalnych źródłach (Biznes.gov.pl, Ministerstwo Sprawiedliwości
 * — PRS/S24/KRS, Ministerstwo Finansów — podatki.gov.pl, ZUS), czy
 * istnieje publiczne API albo inna integracja, którą SALDO mogłoby
 * złożyć wniosek automatycznie. Wynik jest jawny per złożenie:
 *
 *  - "automatic"    — istnieje kanał składania dostępny dla SALDO
 *                     (stan na 2026-12-15: ŻADNE złożenie cyklu życia
 *                     nie spełnia tego warunku — CEIDG, KRS, ZUS i MF
 *                     nie udostępniają API składania programom
 *                     księgowym; publiczne API KRS i CEIDG służą
 *                     wyłącznie do odczytu/pobierania danych);
 *  - "semi_letter"  — półautomatyczna z pismem: SALDO generuje gotowy
 *                     dokument z prawdziwymi danymi sprawy (pismo /
 *                     wypełnione dane formularza), a człowiek składa
 *                     ten dokument oficjalnym kanałem;
 *  - "manual_guide" — ręczna z poradnikiem: kanałem jest interaktywny
 *                     kreator portalu (PRS), którego nie zastąpi
 *                     pismo; SALDO daje komplet danych i prowadzi
 *                     krok po kroku.
 *
 * Poradniki pokazują PRAWDZIWE zrzuty publicznych stron urzędowych
 * (public/guide/lifecycle/, pobrane 2026-12-15 ze stron publicznych,
 * bez logowania). Ekrany po zalogowaniu nie mają zrzutów — kroki są
 * opisane tekstowo i oznaczone `screenshot: null`, nigdy atrapą.
 * Złożenie istnieje w SALDO wyłącznie z dowodem: data + sygnatura/UPO
 * + opcjonalny plik dowodu (dokument z modułu dokumentów sprawy).
 */

export const FILING_GUIDES_VERSION = "FILING-GUIDES-2026.1";
export const FILING_GUIDES_VERIFIED_ON = "2026-12-15";

export type FilingAutomationStatus =
  | "automatic"
  | "semi_letter"
  | "manual_guide";

export interface FilingGuideStep {
  readonly titlePl: string;
  readonly titleEn: string;
  readonly textPl: string;
  readonly textEn: string;
  /** Ścieżka zrzutu publicznej strony urzędowej (/guide/lifecycle/…)
   * albo null, gdy ekran wymaga logowania i zrzutu nie ma. */
  readonly screenshot: string | null;
  readonly screenshotAltPl: string;
  readonly screenshotAltEn: string;
}

export interface FilingGuide {
  readonly filingKind: string;
  readonly automation: FilingAutomationStatus;
  /** Wynik weryfikacji: dlaczego nie da się automatycznie + źródło. */
  readonly automationNotePl: string;
  readonly automationNoteEn: string;
  readonly portalName: string;
  /** Bezpośredni, oficjalny adres usługi/formularza. */
  readonly formUrl: string;
  readonly formLabelPl: string;
  readonly formLabelEn: string;
  /** Oficjalna dokumentacja, na której oparto weryfikację. */
  readonly sourceName: string;
  readonly sourceUrl: string;
  readonly feePl: string | null;
  readonly feeEn: string | null;
  readonly steps: readonly FilingGuideStep[];
}

function step(
  titlePl: string,
  titleEn: string,
  textPl: string,
  textEn: string,
  screenshot: string | null = null,
  screenshotAltPl = "",
  screenshotAltEn = "",
): FilingGuideStep {
  return {
    titlePl, titleEn, textPl, textEn,
    screenshot, screenshotAltPl, screenshotAltEn,
  };
}

const CEIDG_NOTE_PL =
  "Weryfikacja 2026-12-15 (Biznes.gov.pl): CEIDG nie udostępnia API do składania wniosków — publiczne usługi CEIDG służą wyłącznie do pobierania danych wpisu. Wniosek CEIDG-1 składa się w Koncie Przedsiębiorcy na biznes.gov.pl (logowanie Login.gov.pl: profil zaufany, e-dowód, bankowość), w dowolnym urzędzie gminy albo pocztą (podpis poświadczony notarialnie). SALDO generuje pismo z kompletem danych do wniosku — złożenie i podpis wykonuje człowiek.";
const CEIDG_NOTE_EN =
  "Verified 2026-12-15 (Biznes.gov.pl): CEIDG offers no filing API — its public services only expose entry data. The CEIDG-1 application is filed in the Entrepreneur Account on biznes.gov.pl (Login.gov.pl sign-in: trusted profile, e-ID, online banking), at any municipal office, or by post (notarised signature). SALDO generates a letter with the complete application data — a human files and signs it.";

const CEIDG_STEPS_TAIL: readonly FilingGuideStep[] = [
  step(
    "Podpisz i wyślij wniosek",
    "Sign and submit the application",
    "Podpisz wniosek profilem zaufanym albo podpisem kwalifikowanym i wyślij go. Złożenie wniosku CEIDG-1 jest bezpłatne, a poprawny wniosek jest wpisywany najpóźniej następnego dnia roboczego.",
    "Sign the application with a trusted profile or a qualified signature and submit it. Filing a CEIDG-1 is free, and a correct application is entered no later than the next business day.",
  ),
  step(
    "Wpisz dowód złożenia w SALDO",
    "Record the filing evidence in SALDO",
    "Zachowaj potwierdzenie złożenia z Konta Przedsiębiorcy (numer wniosku / sygnaturę) i wpisz je w sprawie SALDO razem z datą złożenia; możesz też dołączyć plik potwierdzenia z modułu dokumentów. Dopiero dowód odblokowuje etap sprawy.",
    "Keep the submission confirmation from the Entrepreneur Account (application number / reference) and enter it in the SALDO case together with the filing date; you can also attach the confirmation file from the documents module. Only the evidence unlocks the case stage.",
  ),
];

export const FILING_GUIDES: Readonly<Record<string, FilingGuide>> = {
  "ceidg-suspension": {
    filingKind: "ceidg-suspension",
    automation: "semi_letter",
    automationNotePl: CEIDG_NOTE_PL,
    automationNoteEn: CEIDG_NOTE_EN,
    portalName: "Biznes.gov.pl — Konto Przedsiębiorcy (CEIDG)",
    formUrl: "https://biznes.gov.pl/pl/portal/03155",
    formLabelPl: "Serwis obsługi CEIDG na Biznes.gov.pl",
    formLabelEn: "CEIDG service on Biznes.gov.pl",
    sourceName: "Biznes.gov.pl — „Na czym polega zawieszenie działalności gospodarczej w CEIDG”",
    sourceUrl: "https://biznes.gov.pl/pl/portal/00141",
    feePl: "Bez opłat.",
    feeEn: "Free of charge.",
    steps: [
      step(
        "Wygeneruj pismo z danymi wniosku w SALDO",
        "Generate the application-data letter in SALDO",
        "Pismo sprawy zawiera komplet danych do wniosku CEIDG-1: przedsiębiorcę, NIP, REGON, adres oraz daty zawieszenia i wznowienia z parametrów sprawy. Miej je otwarte przy wypełnianiu kreatora — niczego nie musisz wymyślać ani szukać w innych dokumentach.",
        "The case letter carries the complete CEIDG-1 data: the entrepreneur, NIP, REGON, address, and the suspension and resumption dates from the case parameters. Keep it open while you complete the wizard — nothing needs to be invented or hunted down in other documents.",
      ),
      step(
        "Otwórz opis procedury zawieszenia",
        "Open the suspension procedure description",
        "Na Biznes.gov.pl przeczytaj oficjalny opis zawieszenia działalności w CEIDG (warunki, skutki dla ZUS i podatków). To ta strona jest źródłem weryfikacji automatyzacji dla tego złożenia.",
        "On Biznes.gov.pl, read the official description of suspending a business in CEIDG (conditions, ZUS and tax effects). This page is the automation-verification source for this filing.",
        "/guide/lifecycle/ceidg-zawieszenie.png",
        "Zrzut publicznej strony Biznes.gov.pl: opis zawieszenia działalności gospodarczej w CEIDG",
        "Screenshot of the public Biznes.gov.pl page describing a CEIDG business suspension",
      ),
      step(
        "Zaloguj się do Konta Przedsiębiorcy",
        "Sign in to the Entrepreneur Account",
        "Z serwisu obsługi CEIDG przejdź do logowania i zaloguj się przez Login.gov.pl (profil zaufany, e-dowód albo bankowość elektroniczna). Ekran po zalogowaniu nie ma zrzutu — wymaga Twojej tożsamości.",
        "From the CEIDG service page, go to sign-in and log in via Login.gov.pl (trusted profile, e-ID or online banking). The post-login screen has no screenshot — it requires your identity.",
        "/guide/lifecycle/ceidg-serwis.png",
        "Zrzut publicznej strony Biznes.gov.pl: serwis obsługi CEIDG",
        "Screenshot of the public Biznes.gov.pl CEIDG service page",
      ),
      step(
        "Wybierz „Zmień dane w CEIDG” i zaznacz zawieszenie",
        "Choose “Change CEIDG data” and select suspension",
        "W usłudze zmiany wpisu zaznacz zawieszenie wykonywania działalności i wpisz datę rozpoczęcia oraz — jeśli sprawa ją przewiduje — datę wznowienia, dokładnie jak w piśmie SALDO. Kreator uzupełni pozostałe dane z Twojego wpisu.",
        "In the entry-change service, select suspension of the business activity and enter the start date and — if the case provides one — the resumption date, exactly as in the SALDO letter. The wizard pre-fills the remaining data from your entry.",
      ),
      ...CEIDG_STEPS_TAIL,
    ],
  },

  "ceidg-resumption": {
    filingKind: "ceidg-resumption",
    automation: "semi_letter",
    automationNotePl:
      CEIDG_NOTE_PL +
      " Jeżeli data wznowienia była wskazana już we wniosku o zawieszenie, działalność wznawia się automatycznie z tą datą i osobny wniosek nie jest potrzebny — etap zamkniesz dowodem w postaci aktualnego wpisu CEIDG.",
    automationNoteEn:
      CEIDG_NOTE_EN +
      " If the resumption date was already given in the suspension application, the business resumes automatically on that date and no separate application is needed — close the stage with evidence in the form of the current CEIDG entry.",
    portalName: "Biznes.gov.pl — Konto Przedsiębiorcy (CEIDG)",
    formUrl: "https://biznes.gov.pl/pl/portal/03155",
    formLabelPl: "Serwis obsługi CEIDG na Biznes.gov.pl",
    formLabelEn: "CEIDG service on Biznes.gov.pl",
    sourceName: "Biznes.gov.pl — serwis obsługi CEIDG",
    sourceUrl: "https://biznes.gov.pl/pl/portal/03155",
    feePl: "Bez opłat.",
    feeEn: "Free of charge.",
    steps: [
      step(
        "Sprawdź, czy wniosek jest w ogóle potrzebny",
        "Check whether an application is needed at all",
        "Gdy zawieszenie miało datę wznowienia, wpis w CEIDG zmieni się sam w tym dniu — pobierz aktualny wpis jako dowód. Wniosek o wznowienie składasz tylko przy zawieszeniu bezterminowym albo zmianie daty.",
        "If the suspension carried a resumption date, the CEIDG entry changes by itself on that day — download the current entry as evidence. File a resumption application only for an indefinite suspension or a date change.",
      ),
      step(
        "Zaloguj się do Konta Przedsiębiorcy",
        "Sign in to the Entrepreneur Account",
        "Z serwisu obsługi CEIDG przejdź do logowania przez Login.gov.pl (profil zaufany, e-dowód albo bankowość). Ekran po zalogowaniu nie ma zrzutu — wymaga Twojej tożsamości.",
        "From the CEIDG service page, sign in via Login.gov.pl (trusted profile, e-ID or online banking). The post-login screen has no screenshot — it requires your identity.",
        "/guide/lifecycle/ceidg-serwis.png",
        "Zrzut publicznej strony Biznes.gov.pl: serwis obsługi CEIDG",
        "Screenshot of the public Biznes.gov.pl CEIDG service page",
      ),
      step(
        "Wybierz „Zmień dane w CEIDG” i zaznacz wznowienie",
        "Choose “Change CEIDG data” and select resumption",
        "W usłudze zmiany wpisu zaznacz wznowienie wykonywania działalności i wpisz datę wznowienia ze sprawy (nie wcześniejszą niż 30 dni od zawieszenia). Jeśli sprawa wymaga spisu z natury przy wznowieniu, SALDO pokaże to jako bramkę etapu.",
        "In the entry-change service, select resumption of the business activity and enter the resumption date from the case (no earlier than 30 days after suspension). If the case requires a resumption stocktake, SALDO shows it as a stage gate.",
      ),
      ...CEIDG_STEPS_TAIL,
    ],
  },

  "ceidg-closure": {
    filingKind: "ceidg-closure",
    automation: "semi_letter",
    automationNotePl: CEIDG_NOTE_PL,
    automationNoteEn: CEIDG_NOTE_EN,
    portalName: "Biznes.gov.pl — Konto Przedsiębiorcy (CEIDG)",
    formUrl: "https://biznes.gov.pl/pl/portal/03155",
    formLabelPl: "Serwis obsługi CEIDG na Biznes.gov.pl",
    formLabelEn: "CEIDG service on Biznes.gov.pl",
    sourceName: "Biznes.gov.pl — serwis obsługi CEIDG",
    sourceUrl: "https://biznes.gov.pl/pl/portal/03155",
    feePl: "Bez opłat.",
    feeEn: "Free of charge.",
    steps: [
      step(
        "Wygeneruj pismo z danymi wniosku w SALDO",
        "Generate the application-data letter in SALDO",
        "Pismo sprawy zawiera dane do wniosku o wykreślenie: przedsiębiorcę, NIP, REGON, adres i datę trwałego zaprzestania działalności ze sprawy. Wniosek złóż w terminie 7 dni od tej daty.",
        "The case letter carries the removal-application data: the entrepreneur, NIP, REGON, address, and the date of permanently ceasing the activity from the case. File within 7 days of that date.",
      ),
      step(
        "Zaloguj się do Konta Przedsiębiorcy",
        "Sign in to the Entrepreneur Account",
        "Z serwisu obsługi CEIDG przejdź do logowania przez Login.gov.pl (profil zaufany, e-dowód albo bankowość). Ekran po zalogowaniu nie ma zrzutu — wymaga Twojej tożsamości.",
        "From the CEIDG service page, sign in via Login.gov.pl (trusted profile, e-ID or online banking). The post-login screen has no screenshot — it requires your identity.",
        "/guide/lifecycle/ceidg-serwis.png",
        "Zrzut publicznej strony Biznes.gov.pl: serwis obsługi CEIDG",
        "Screenshot of the public Biznes.gov.pl CEIDG service page",
      ),
      step(
        "Wybierz wniosek o wykreślenie przedsiębiorcy z CEIDG",
        "Choose the application to remove the entrepreneur from CEIDG",
        "W usłudze zmiany wpisu zaznacz zakończenie działalności (wykreślenie wpisu) i wskaż datę trwałego zaprzestania wykonywania działalności z pisma SALDO. Sprawdź dane ubezpieczeniowe i właściwy urząd skarbowy podpowiadane przez kreator.",
        "In the entry-change service, select ending the business (entry removal) and give the date of permanently ceasing the activity from the SALDO letter. Check the insurance data and the competent tax office suggested by the wizard.",
      ),
      ...CEIDG_STEPS_TAIL,
    ],
  },

  "krs-liquidation-opening": {
    filingKind: "krs-liquidation-opening",
    automation: "manual_guide",
    automationNotePl:
      "Weryfikacja 2026-12-15 (Ministerstwo Sprawiedliwości): publiczne API KRS (api-krs.ms.gov.pl) udostępnia wyłącznie odpisy i biuletyn zmian — nie ma API składania wniosków. Wniosek składa się elektronicznie w Portalu Rejestrów Sądowych (e-formularze KRS) z podpisem kwalifikowanym, zaufanym albo osobistym; spółka założona na wzorcu S24 może złożyć wniosek także w systemie S24. SALDO generuje pismo z kompletem danych i załączników sprawy — formularz w portalu wypełnia i podpisuje człowiek.",
    automationNoteEn:
      "Verified 2026-12-15 (Ministry of Justice): the public KRS API (api-krs.ms.gov.pl) exposes only extracts and a change bulletin — there is no filing API. The application is filed electronically in the Court Registers Portal (KRS e-forms) with a qualified, trusted or personal signature; a company incorporated on the S24 template may also file in the S24 system. SALDO generates a letter with the complete data and the case attachments — a human completes and signs the portal form.",
    portalName: "Portal Rejestrów Sądowych (PRS) — e-formularze KRS",
    formUrl: "https://prs.ms.gov.pl",
    formLabelPl: "Portal Rejestrów Sądowych — prs.ms.gov.pl",
    formLabelEn: "Court Registers Portal — prs.ms.gov.pl",
    sourceName: "Ministerstwo Sprawiedliwości — Portal Rejestrów Sądowych i API KRS (wyłącznie odczyt)",
    sourceUrl: "https://api-krs.ms.gov.pl/",
    feePl: "Opłata sądowa 250 zł w PRS (200 zł w S24 dla spółek ze wzorca).",
    feeEn: "Court fee PLN 250 in the PRS (PLN 200 in S24 for template companies).",
    steps: [
      step(
        "Wygeneruj pismo z danymi wniosku w SALDO",
        "Generate the application-data letter in SALDO",
        "Pismo sprawy zawiera dane spółki (nazwa, KRS, NIP, REGON, siedziba), dane uchwały o rozwiązaniu i otwarciu likwidacji oraz likwidatorów. Wniosek złóż w terminie 7 dni od uchwały — termin ustawowy sprawy liczy się od daty uchwały.",
        "The case letter carries the company data (name, KRS, NIP, REGON, registered office), the dissolution and liquidation-opening resolution details, and the liquidators. File within 7 days of the resolution — the case's statutory deadline runs from the resolution date.",
      ),
      step(
        "Zaloguj się do Portalu Rejestrów Sądowych",
        "Sign in to the Court Registers Portal",
        "Otwórz PRS i zaloguj się na konto portalu (albo je załóż). E-formularze KRS są dostępne po zalogowaniu — ekran po zalogowaniu nie ma zrzutu.",
        "Open the PRS and sign in to your portal account (or create one). The KRS e-forms are available after sign-in — the post-login screen has no screenshot.",
        "/guide/lifecycle/prs.png",
        "Zrzut publicznej strony głównej Portalu Rejestrów Sądowych (prs.ms.gov.pl)",
        "Screenshot of the public Court Registers Portal home page (prs.ms.gov.pl)",
      ),
      step(
        "Wypełnij e-formularz wniosku o zmianę wpisu",
        "Complete the entry-change e-form",
        "W e-formularzach KRS wybierz wniosek o zmianę danych podmiotu w rejestrze przedsiębiorców i zgłoś: otwarcie likwidacji, likwidatorów z adresami do doręczeń oraz sposób reprezentacji spółki w likwidacji. Dane przepisuj z pisma SALDO.",
        "In the KRS e-forms, choose the application to change the entity's data in the register of entrepreneurs and report: the opening of liquidation, the liquidators with addresses for service, and how the company in liquidation is represented. Copy the data from the SALDO letter.",
      ),
      step(
        "Albo złóż wniosek w S24 (tylko spółki ze wzorca)",
        "Or file in S24 (template companies only)",
        "Jeżeli umowa spółki została zawarta w systemie S24 i nie była zmieniana u notariusza, ten sam wniosek złożysz w S24 — z niższą opłatą sądową. Dla pozostałych spółek kanałem jest wyłącznie PRS.",
        "If the company's articles were made in the S24 system and never amended before a notary, you can file the same application in S24 — with the lower court fee. For all other companies the PRS is the only channel.",
        "/guide/lifecycle/s24.png",
        "Zrzut publicznej strony systemu S24 (ekrs.ms.gov.pl/s24)",
        "Screenshot of the public S24 system page (ekrs.ms.gov.pl/s24)",
      ),
      step(
        "Dołącz załączniki, podpisz i opłać",
        "Attach the documents, sign and pay",
        "Dołącz uchwałę o rozwiązaniu (protokół), zgody likwidatorów na pełnienie funkcji i oświadczenie o sposobie reprezentacji. Podpisz wniosek podpisem kwalifikowanym, zaufanym albo osobistym i opłać opłatę sądową w portalu. Dokumenty sporządzone papierowo dosyłaj do sądu w oryginale w 3 dni, jeśli portal tego wymaga.",
        "Attach the dissolution resolution (minutes), the liquidators' consents to serve, and the representation statement. Sign the application with a qualified, trusted or personal signature and pay the court fee in the portal. If the portal so requires, send paper originals to the court within 3 days.",
      ),
      step(
        "Wpisz dowód złożenia w SALDO",
        "Record the filing evidence in SALDO",
        "Po wysłaniu wniosku zapisz jego sygnaturę z PRS i datę złożenia w sprawie SALDO; możesz dołączyć plik potwierdzenia. Dopiero dowód odblokowuje etap zgłoszenia otwarcia likwidacji.",
        "After submitting, record the PRS application reference and the filing date in the SALDO case; you can attach the confirmation file. Only the evidence unlocks the liquidation-opening stage.",
      ),
    ],
  },

  "krs-removal": {
    filingKind: "krs-removal",
    automation: "manual_guide",
    automationNotePl:
      "Weryfikacja 2026-12-15 (Ministerstwo Sprawiedliwości): jak przy otwarciu likwidacji — API KRS jest wyłącznie odczytowe, a wniosek o wykreślenie składa się elektronicznie w Portalu Rejestrów Sądowych (e-formularze KRS); dla spółek ze wzorca S24 także w S24. SALDO generuje pismo z danymi wniosku i listą załączników ze sprawy.",
    automationNoteEn:
      "Verified 2026-12-15 (Ministry of Justice): as with the liquidation opening — the KRS API is read-only, and the removal application is filed electronically in the Court Registers Portal (KRS e-forms); for S24-template companies also in S24. SALDO generates a letter with the application data and the case attachment list.",
    portalName: "Portal Rejestrów Sądowych (PRS) — e-formularze KRS",
    formUrl: "https://prs.ms.gov.pl",
    formLabelPl: "Portal Rejestrów Sądowych — prs.ms.gov.pl",
    formLabelEn: "Court Registers Portal — prs.ms.gov.pl",
    sourceName: "Ministerstwo Sprawiedliwości — Portal Rejestrów Sądowych i API KRS (wyłącznie odczyt)",
    sourceUrl: "https://api-krs.ms.gov.pl/",
    feePl: "Opłata sądowa 300 zł.",
    feeEn: "Court fee PLN 300.",
    steps: [
      step(
        "Wygeneruj pismo z danymi wniosku w SALDO",
        "Generate the application-data letter in SALDO",
        "Pismo sprawy zawiera dane podmiotu, przebieg likwidacji ze sprawy (uchwała, ogłoszenie MSiG, podział majątku) i listę załączników do wniosku o wykreślenie. Wniosek składasz dopiero po zakończeniu czynności likwidacyjnych.",
        "The case letter carries the entity data, the liquidation course from the case (resolution, MSiG announcement, asset distribution) and the attachment list for the removal application. File only after the liquidation activities are finished.",
      ),
      step(
        "Zaloguj się do Portalu Rejestrów Sądowych",
        "Sign in to the Court Registers Portal",
        "Otwórz PRS i zaloguj się na konto portalu. E-formularze KRS są dostępne po zalogowaniu — ekran po zalogowaniu nie ma zrzutu.",
        "Open the PRS and sign in to your portal account. The KRS e-forms are available after sign-in — the post-login screen has no screenshot.",
        "/guide/lifecycle/prs.png",
        "Zrzut publicznej strony głównej Portalu Rejestrów Sądowych (prs.ms.gov.pl)",
        "Screenshot of the public Court Registers Portal home page (prs.ms.gov.pl)",
      ),
      step(
        "Wypełnij e-formularz wniosku o wykreślenie",
        "Complete the removal e-form",
        "W e-formularzach KRS wybierz wniosek o wykreślenie podmiotu z rejestru przedsiębiorców i wskaż zakończenie likwidacji. Dane przepisuj z pisma SALDO.",
        "In the KRS e-forms, choose the application to remove the entity from the register of entrepreneurs and indicate the completed liquidation. Copy the data from the SALDO letter.",
      ),
      step(
        "Dołącz załączniki, podpisz i opłać",
        "Attach the documents, sign and pay",
        "Dołącz sprawozdanie likwidacyjne z uchwałą o jego zatwierdzeniu, końcowe sprawozdanie finansowe, oświadczenia likwidatorów o zakończeniu czynności i rozliczeniu zobowiązań oraz potwierdzenie ogłoszenia w MSiG. Podpisz wniosek i opłać opłatę sądową 300 zł w portalu.",
        "Attach the liquidation report with the approving resolution, the final financial statements, the liquidators' statements on completing the activities and settling liabilities, and proof of the MSiG announcement. Sign the application and pay the PLN 300 court fee in the portal.",
      ),
      step(
        "Wpisz dowód złożenia w SALDO",
        "Record the filing evidence in SALDO",
        "Zapisz sygnaturę wniosku z PRS i datę złożenia w sprawie SALDO (możesz dołączyć plik potwierdzenia). Po wykreśleniu podmiot przestaje istnieć — sprawa w SALDO domyka się etapem archiwizacji.",
        "Record the PRS application reference and the filing date in the SALDO case (you can attach the confirmation file). Once removed, the entity ceases to exist — the SALDO case closes with the retention stage.",
      ),
    ],
  },

  "msig-announcement": {
    filingKind: "msig-announcement",
    automation: "semi_letter",
    automationNotePl:
      "Weryfikacja 2026-12-15 (Ministerstwo Sprawiedliwości): ogłoszenie do Monitora Sądowego i Gospodarczego zamawia się w module MSiG Portalu Rejestrów Sądowych (z konta PRS) albo w punkcie przyjęć ogłoszeń przy sądzie rejestrowym na formularzu MSiG-M1 — nie ma API składania. SALDO generuje gotową treść ogłoszenia z danych spółki i likwidatorów; zamówienie i opłatę wykonuje człowiek.",
    automationNoteEn:
      "Verified 2026-12-15 (Ministry of Justice): an announcement for the Court and Business Gazette is ordered in the MSiG module of the Court Registers Portal (from a PRS account) or at an announcement intake point at a registry court on form MSiG-M1 — there is no filing API. SALDO generates the ready announcement text from the company and liquidator data; a human places the order and pays.",
    portalName: "Portal Rejestrów Sądowych — moduł MSiG (albo punkt przyjęć ogłoszeń MSiG)",
    formUrl: "https://prs.ms.gov.pl",
    formLabelPl: "Portal Rejestrów Sądowych — moduł MSiG",
    formLabelEn: "Court Registers Portal — MSiG module",
    sourceName: "Ministerstwo Sprawiedliwości — wyszukiwarka ogłoszeń MSiG",
    sourceUrl: "https://wyszukiwarka-msig.ms.gov.pl/",
    feePl: "Opłata za ogłoszenie: 0,70 zł za znak (ze spacjami), nie mniej niż 60 zł.",
    feeEn: "Announcement fee: PLN 0.70 per character (including spaces), minimum PLN 60.",
    steps: [
      step(
        "Wygeneruj treść ogłoszenia w SALDO",
        "Generate the announcement text in SALDO",
        "Artefakt sprawy „Treść ogłoszenia do MSiG” powstaje z danych spółki, siedziby i likwidatorów (art. 279 KSH). To dokładnie ten tekst zamówisz do publikacji — bez przepisywania i bez dopisywania czegokolwiek od siebie.",
        "The case artifact “MSiG announcement text” is built from the company, office and liquidator data (Article 279 of the Commercial Companies Code). This is exactly the text you will order for publication — no retyping and no additions.",
      ),
      step(
        "Zamów ogłoszenie w module MSiG portalu PRS",
        "Order the announcement in the PRS MSiG module",
        "Zaloguj się do PRS i w module MSiG (zakładka Krajowego Rejestru Sądowego) utwórz zamówienie ogłoszenia, wklejając treść z SALDO. Alternatywnie złóż formularz MSiG-M1 z treścią ogłoszenia w punkcie przyjęć przy sądzie rejestrowym.",
        "Sign in to the PRS and, in the MSiG module (National Court Register tab), create an announcement order pasting the text from SALDO. Alternatively, file form MSiG-M1 with the announcement text at an intake point at a registry court.",
        "/guide/lifecycle/prs.png",
        "Zrzut publicznej strony głównej Portalu Rejestrów Sądowych (prs.ms.gov.pl)",
        "Screenshot of the public Court Registers Portal home page (prs.ms.gov.pl)",
      ),
      step(
        "Opłać ogłoszenie",
        "Pay for the announcement",
        "Opłata zależy od liczby znaków treści (0,70 zł za znak, minimum 60 zł) i jest wyliczana przy zamówieniu. Zachowaj potwierdzenie płatności.",
        "The fee depends on the number of characters (PLN 0.70 per character, minimum PLN 60) and is computed at ordering. Keep the payment confirmation.",
      ),
      step(
        "Sprawdź publikację w wyszukiwarce MSiG",
        "Check the publication in the MSiG search",
        "Po publikacji odszukaj ogłoszenie w publicznej wyszukiwarce MSiG po nazwie spółki albo numerze KRS. Data publikacji jest kluczowa: od niej biegną terminy zgłoszeń wierzycieli (3 miesiące) i najwcześniejszego podziału majątku (6 miesięcy).",
        "After publication, find the announcement in the public MSiG search by company name or KRS number. The publication date is crucial: the creditor-claim window (3 months) and the earliest asset distribution (6 months) run from it.",
        "/guide/lifecycle/msig-wyszukiwarka.png",
        "Zrzut publicznej wyszukiwarki ogłoszeń Monitora Sądowego i Gospodarczego",
        "Screenshot of the public Court and Business Gazette announcement search",
      ),
      step(
        "Wpisz dowód publikacji w SALDO",
        "Record the publication evidence in SALDO",
        "Jako dowód złożenia wpisz DATĘ PUBLIKACJI ogłoszenia i numer MSiG jako sygnaturę. SALDO samo dopisze wtedy terminy ustawowe sprawy (3 i 6 miesięcy) — nie wpisuj daty zamówienia, tylko publikacji.",
        "As filing evidence, enter the announcement PUBLICATION DATE and the MSiG issue number as the reference. SALDO then adds the statutory case deadlines (3 and 6 months) itself — enter the publication date, not the order date.",
      ),
    ],
  },

  "zus-deregistration": {
    filingKind: "zus-deregistration",
    automation: "semi_letter",
    automationNotePl:
      "Weryfikacja 2026-12-15 (ZUS): ZUS nie udostępnia programom księgowym API do składania dokumentów ubezpieczeniowych. Dokumenty ZUS ZWUA/ZWPA składa się w aplikacji ePłatnik na platformie eZUS (dawniej PUE ZUS) albo w programie Płatnik. Dla przedsiębiorcy wpisanego do CEIDG ZUS sporządza ZWPA i ZWUA z urzędu na podstawie danych z CEIDG — SALDO generuje pismo z danymi wyrejestrowania, a człowiek sprawdza i ewentualnie składa dokumenty w eZUS.",
    automationNoteEn:
      "Verified 2026-12-15 (ZUS): ZUS offers accounting software no API for filing insurance documents. ZUS ZWUA/ZWPA documents are filed in the ePłatnik application on the eZUS platform (formerly PUE ZUS) or in the Płatnik program. For a CEIDG-registered entrepreneur, ZUS prepares the ZWPA and ZWUA ex officio from CEIDG data — SALDO generates a letter with the deregistration data, and a human verifies and, where needed, files in eZUS.",
    portalName: "eZUS (dawniej PUE ZUS) — aplikacja ePłatnik",
    formUrl: "https://www.zus.pl",
    formLabelPl: "Portal ZUS — logowanie do eZUS",
    formLabelEn: "ZUS portal — eZUS sign-in",
    sourceName: "ZUS — „ABC płatnika składek” (poradnik płatnika, zus.pl)",
    sourceUrl:
      "https://www.zus.pl/documents/10182/167561/ABC_platnika_skladek_skladki_na_ubezpieczenia_wlasne.pdf/cd145d00-c406-48b9-991a-4a427769282a?t=1780900512384",
    feePl: "Bez opłat.",
    feeEn: "Free of charge.",
    steps: [
      step(
        "Wygeneruj dane wyrejestrowania w SALDO",
        "Generate the deregistration data in SALDO",
        "Artefakt sprawy „Dane do wyrejestrowania w ZUS (ZWUA/ZWPA)” zawiera płatnika, NIP i datę zaprzestania działalności ze sprawy. Termin na dokumenty wyrejestrowujące to 7 dni od zaprzestania działalności.",
        "The case artifact “ZUS deregistration data (ZWUA/ZWPA)” carries the payer, NIP and the activity-cessation date from the case. Deregistration documents are due within 7 days of ceasing the activity.",
      ),
      step(
        "Sprawdź wyrejestrowanie z urzędu (przedsiębiorca z CEIDG)",
        "Check the ex officio deregistration (CEIDG entrepreneurs)",
        "Po wykreśleniu z CEIDG ZUS sam sporządza ZWPA i ZWUA na podstawie danych z rejestru. Zaloguj się do eZUS i sprawdź na koncie płatnika, czy wyrejestrowanie nastąpiło z właściwą datą — jeśli tak, zapisz to jako dowód w SALDO (data i opis z eZUS).",
        "After CEIDG removal, ZUS prepares the ZWPA and ZWUA itself from the register data. Sign in to eZUS and check on the payer account that the deregistration happened with the correct date — if so, record it as evidence in SALDO (date and the eZUS description).",
        "/guide/lifecycle/zus-portal.png",
        "Zrzut publicznej strony głównej ZUS (zus.pl) z wejściem do eZUS",
        "Screenshot of the public ZUS home page (zus.pl) with the eZUS entry",
      ),
      step(
        "Wyrejestruj pracowników samodzielnie (ZWUA)",
        "Deregister employees yourself (ZWUA)",
        "Wyrejestrowanie pracowników nie dzieje się z urzędu: w ePłatniku (eZUS) wybierz Kreatory → Obsługa ubezpieczonego, wypełnij ZUS ZWUA dla każdej osoby z datą ustania ubezpieczenia, podpisz profilem zaufanym albo certyfikatem kwalifikowanym i wyślij. Członków rodzin wyrejestruj na ZUS ZCNA.",
        "Employee deregistration is not ex officio: in ePłatnik (eZUS) choose Wizards → Insured-person service, complete a ZUS ZWUA for each person with the insurance end date, sign with a trusted profile or a qualified certificate, and send. Deregister family members on ZUS ZCNA.",
      ),
      step(
        "Wpisz dowód w SALDO",
        "Record the evidence in SALDO",
        "Jako dowód wpisz datę przekazania dokumentów i ich identyfikator z eZUS (albo datę wyrejestrowania z urzędu widoczną na koncie płatnika). Możesz dołączyć plik potwierdzenia z eZUS.",
        "As evidence, enter the document submission date and their eZUS identifier (or the ex officio deregistration date visible on the payer account). You can attach the eZUS confirmation file.",
      ),
    ],
  },

  "vat-z": {
    filingKind: "vat-z",
    automation: "semi_letter",
    automationNotePl:
      "Weryfikacja 2026-12-15 (Ministerstwo Finansów, podatki.gov.pl): zgłoszenie VAT-Z składa się do naczelnika urzędu skarbowego osobiście, pocztą albo elektronicznie — w e-Urzędzie Skarbowym lub przez e-Deklaracje; MF nie udostępnia API składania dla programów księgowych. SALDO generuje pismo z wypełnionymi danymi formularza VAT-Z(6). Uwaga na zmianę prawa: od 1 stycznia 2027 r. podatnicy wykreślani z CEIDG albo KRS co do zasady nie składają już VAT-Z (art. 96 ust. 6a–6b ustawy o VAT) — do końca 2026 r. zgłoszenie w 7 dni od zaprzestania czynności jest obowiązkowe.",
    automationNoteEn:
      "Verified 2026-12-15 (Ministry of Finance, podatki.gov.pl): the VAT-Z notice is filed with the head of the tax office in person, by post, or electronically — in the e-Tax Office or via e-Deklaracje; the Ministry offers no filing API for accounting software. SALDO generates a letter with the completed VAT-Z(6) form data. Note the legal change: from 1 January 2027, taxpayers removed from CEIDG or the KRS generally no longer file VAT-Z (Article 96(6a)–(6b) of the VAT Act) — until the end of 2026 the notice within 7 days of ceasing taxable activities is mandatory.",
    portalName: "e-Urząd Skarbowy (podatki.gov.pl) albo formularz papierowy VAT-Z(6)",
    formUrl: "https://www.podatki.gov.pl/media/5937/vat-z-06-06.pdf",
    formLabelPl: "Formularz VAT-Z(6) — oficjalny wzór MF (PDF)",
    formLabelEn: "VAT-Z(6) form — official Ministry template (PDF)",
    sourceName: "podatki.gov.pl — „Zakończenie działalności gospodarczej” (Ministerstwo Finansów)",
    sourceUrl: "https://podatki.gov.pl/poradniki-i-informatory/zakonczenie-dzialalnosci-gospodarczej",
    feePl: "Bez opłat.",
    feeEn: "Free of charge.",
    steps: [
      step(
        "Wygeneruj pismo z danymi VAT-Z w SALDO",
        "Generate the VAT-Z data letter in SALDO",
        "Pismo sprawy zawiera dane do formularza VAT-Z(6): podatnika (nazwa, NIP, adres siedziby), datę zaprzestania wykonywania czynności opodatkowanych ze sprawy i przyczynę (likwidacja / zaprzestanie działalności). Nazwę właściwego naczelnika urzędu skarbowego wpisujesz z własnej właściwości miejscowej — SALDO jej nie zgaduje.",
        "The case letter carries the VAT-Z(6) data: the taxpayer (name, NIP, registered-office address), the date of ceasing taxable activities from the case, and the reason (liquidation / cessation). You enter the competent head of the tax office from your own local competence — SALDO does not guess it.",
      ),
      step(
        "Przeczytaj oficjalne zasady zakończenia działalności",
        "Read the official business-closure rules",
        "Na podatki.gov.pl Ministerstwo Finansów opisuje zakończenie działalności krok po kroku, w tym zgłoszenie VAT-Z w 7 dni od zaprzestania czynności i zmianę zasad od 1 stycznia 2027 r.",
        "On podatki.gov.pl, the Ministry of Finance describes closing a business step by step, including the VAT-Z notice within 7 days of ceasing activities and the rule change from 1 January 2027.",
        "/guide/lifecycle/podatki-zakonczenie.png",
        "Zrzut publicznej strony podatki.gov.pl: zakończenie działalności gospodarczej",
        "Screenshot of the public podatki.gov.pl page on closing a business",
      ),
      step(
        "Złóż VAT-Z elektronicznie albo papierowo",
        "File the VAT-Z electronically or on paper",
        "Elektronicznie: zaloguj się do e-Urzędu Skarbowego (profil zaufany, bankowość, mObywatel) i złóż zgłoszenie VAT-Z, przepisując dane z pisma SALDO — albo wyślij formularz przez e-Deklaracje. Papierowo: wydrukuj oficjalny wzór VAT-Z(6), wypełnij go danymi z pisma i złóż w urzędzie lub wyślij pocztą.",
        "Electronically: sign in to the e-Tax Office (trusted profile, banking, mObywatel) and file the VAT-Z notice, copying the data from the SALDO letter — or send the form via e-Deklaracje. On paper: print the official VAT-Z(6) template, complete it with the letter data, and file it at the office or by post.",
      ),
      step(
        "Wpisz dowód złożenia w SALDO",
        "Record the filing evidence in SALDO",
        "Po złożeniu elektronicznie zachowaj Urzędowe Poświadczenie Odbioru (UPO) i wpisz jego numer oraz datę w sprawie SALDO; przy złożeniu papierowym wpisz datę nadania i zachowaj potwierdzenie. Możesz dołączyć plik UPO z modułu dokumentów.",
        "After filing electronically, keep the Official Confirmation of Receipt (UPO) and enter its number and date in the SALDO case; for a paper filing, enter the posting date and keep the receipt. You can attach the UPO file from the documents module.",
      ),
    ],
  },
};

export function filingGuide(filingKind: string): FilingGuide | null {
  return FILING_GUIDES[filingKind] ?? null;
}

export function automationLabelPl(status: FilingAutomationStatus): string {
  switch (status) {
    case "automatic":
      return "Automatyczna";
    case "semi_letter":
      return "Półautomatyczna — pismo z danymi SALDO";
    case "manual_guide":
      return "Ręczna — z poradnikiem krok po kroku";
  }
}

export function automationLabelEn(status: FilingAutomationStatus): string {
  switch (status) {
    case "automatic":
      return "Automatic";
    case "semi_letter":
      return "Semi-automatic — letter with SALDO data";
    case "manual_guide":
      return "Manual — with a step-by-step guide";
  }
}

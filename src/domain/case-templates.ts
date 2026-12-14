/**
 * SALDO C4 — rejestr procedur i szablonów spraw/pism.
 *
 * Każda procedura ma podstawę prawną, oficjalne źródło i datę
 * weryfikacji (2026-12-14, docs/CASE_TEMPLATES.md). Terminy są
 * typowane: ustawowy liczony deterministycznie z daty zdarzenia lub
 * doręczenia i przesuwany na dzień roboczy (kalendarz świąt polskich),
 * umowny/wewnętrzny oznaczony jawnie. Pismo z szablonu nie jest poradą
 * prawną ani reprezentacją; wysyłka wyłącznie rzeczywistymi kanałami
 * MAILBOX (SMTP albo ręczna z dowodem), bez atrap.
 */
import { addDays, adjustDueDate, isValidDate } from "./tax/calendar.ts";
import { detectDates, type CaseCategory, type DeadlineKind, type InstitutionKind } from "./cases.ts";

export const PROCEDURE_REGISTRY_VERSION = 1;
export const PROCEDURE_VERIFIED_AT = "2026-12-14";

export interface ProcedureField {
  readonly key: string;
  readonly labelPl: string;
  readonly required: boolean;
  readonly type: "text" | "date" | "amount" | "textarea";
}

export interface ProcedureDeadline {
  readonly labelPl: string;
  readonly days?: number;
  readonly months?: number;
  readonly kind: DeadlineKind;
  /** Od czego liczymy: zdarzenie, doręczenie pisma albo złożenie naszego pisma. */
  readonly from: "event" | "delivery" | "filing";
  readonly shiftToWorkingDay: boolean;
}

export interface Procedure {
  readonly id: string;
  readonly version: number;
  readonly category: CaseCategory;
  readonly titlePl: string;
  /** Opis prostym językiem do wyszukiwarki. */
  readonly plainPl: string;
  readonly institutionPl: string;
  readonly institutionKind: InstitutionKind;
  readonly legalBasisPl: string;
  readonly sourcePl: string;
  readonly verifiedAt: string;
  readonly deadline: ProcedureDeadline | null;
  readonly feePl: string;
  readonly channelPl: string;
  readonly fields: readonly ProcedureField[];
  readonly documentsPl: readonly string[];
  readonly stepsPl: readonly string[];
  readonly letterIntroPl: string;
  readonly demandPl: string;
}

const F = (
  key: string,
  labelPl: string,
  required = true,
  type: ProcedureField["type"] = "text",
): ProcedureField => ({ key, labelPl, required, type });

const SENDER: readonly ProcedureField[] = [
  F("senderName", "Imię i nazwisko / nazwa nadawcy"),
  F("senderAddress", "Adres nadawcy"),
  F("recipient", "Adresat (nazwa i adres)"),
];
const FACTS: readonly ProcedureField[] = [
  F("facts", "Opis sytuacji (fakty, daty, kwoty)", true, "textarea"),
  F("demand", "Czego żądasz / o co wnosisz", true, "textarea"),
];
const EVENT_DATE = F("eventDate", "Data zdarzenia", true, "date");
const DELIVERY_DATE = F("eventDate", "Data doręczenia pisma/decyzji", true, "date");

const STEPS = (send: string): readonly string[] => [
  "Uzupełnij dane i sprawdź kompletność załączników",
  "Sprawdź projekt pisma i termin",
  send,
  "Zapisz dowód nadania/doręczenia w sprawie",
  "Monitoruj odpowiedź i kolejny termin; przy braku odpowiedzi eskaluj",
];

type P = Omit<Procedure, "version" | "verifiedAt" | "fields" | "stepsPl"> & {
  fields?: readonly ProcedureField[];
  stepsPl?: readonly string[];
};
const proc = (p: P): Procedure => ({
  ...p,
  version: PROCEDURE_REGISTRY_VERSION,
  verifiedAt: PROCEDURE_VERIFIED_AT,
  fields: p.fields ?? [...SENDER, EVENT_DATE, ...FACTS],
  stepsPl: p.stepsPl ?? STEPS("Wyślij pismo oficjalnym kanałem i zachowaj potwierdzenie"),
});

export const PROCEDURES: readonly Procedure[] = [
  /* ---------------- Administracja (KPA i samorząd) ---------------- */
  proc({
    id: "admin-odwolanie", category: "administration",
    titlePl: "Odwołanie od decyzji administracyjnej",
    plainPl: "Urząd wydał decyzję, z którą się nie zgadzasz i chcesz się odwołać.",
    institutionPl: "Organ wyższego stopnia (za pośrednictwem organu, który wydał decyzję)",
    institutionKind: "municipality",
    legalBasisPl: "Art. 127–129 KPA: odwołanie w 14 dni od doręczenia decyzji; wystarczy, że wynika z niego niezadowolenie z decyzji (art. 128 KPA). Pouczenie w decyzji wskazuje organ odwoławczy.",
    sourcePl: "KPA, t.j. Dz.U. 2025 poz. 1691 (ISAP/ELI)",
    deadline: { labelPl: "Termin na odwołanie (14 dni od doręczenia)", days: 14, kind: "statutory", from: "delivery", shiftToWorkingDay: true },
    feePl: "Co do zasady bez opłaty (przepisy szczególne mogą stanowić inaczej).",
    channelPl: "Pisemnie/e-Doręczenia do organu, który wydał decyzję; zachowaj dowód nadania.",
    fields: [...SENDER, DELIVERY_DATE, F("decisionRef", "Znak i data decyzji"), ...FACTS],
    documentsPl: ["Kopia decyzji", "Dokumenty potwierdzające zarzuty (jeśli są)"],
    letterIntroPl: "Wnoszę odwołanie od decyzji wskazanej poniżej i wnoszę o jej uchylenie / zmianę.",
    demandPl: "Uchylenie zaskarżonej decyzji i rozstrzygnięcie sprawy zgodnie z żądaniem strony.",
  }),
  proc({
    id: "admin-skarga-kpa", category: "administration",
    titlePl: "Skarga na działanie urzędu (dział VIII KPA)",
    plainPl: "Urząd lub urzędnik działał nieprawidłowo, przewlekle albo naruszając Twoje interesy.",
    institutionPl: "Organ właściwy do rozpatrzenia skargi (zwykle organ wyższego stopnia)",
    institutionKind: "municipality",
    legalBasisPl: "Art. 227–237 KPA: skarga na zaniedbanie lub nienależyte wykonywanie zadań; organ załatwia skargę nie później niż w miesiąc (art. 237 KPA).",
    sourcePl: "KPA, t.j. Dz.U. 2025 poz. 1691 (ISAP/ELI)",
    deadline: { labelPl: "Termin organu na załatwienie skargi (1 miesiąc od złożenia)", months: 1, kind: "statutory", from: "filing", shiftToWorkingDay: true },
    feePl: "Bez opłaty.",
    channelPl: "Pisemnie/e-Doręczenia; zachowaj dowód nadania.",
    documentsPl: ["Kopie pism z urzędu", "Chronologia zdarzeń"],
    letterIntroPl: "Wnoszę skargę na działanie organu opisane poniżej.",
    demandPl: "Rozpatrzenie skargi, usunięcie nieprawidłowości i poinformowanie o sposobie załatwienia.",
  }),
  proc({
    id: "admin-skarga-wsa", category: "administration",
    titlePl: "Skarga do wojewódzkiego sądu administracyjnego",
    plainPl: "Decyzja jest ostateczna i chcesz, aby sprawdził ją sąd administracyjny.",
    institutionPl: "Wojewódzki sąd administracyjny (za pośrednictwem organu, który wydał decyzję)",
    institutionKind: "court",
    legalBasisPl: "Art. 53 § 1 PPSA: skarga w 30 dni od doręczenia rozstrzygnięcia; skargę wnosi się za pośrednictwem organu. Rozważyć pomoc profesjonalnego pełnomocnika.",
    sourcePl: "PPSA, t.j. Dz.U. 2024 poz. 935 (ISAP/ELI)",
    deadline: { labelPl: "Termin na skargę do WSA (30 dni od doręczenia)", days: 30, kind: "statutory", from: "delivery", shiftToWorkingDay: true },
    feePl: "Wpis sądowy zależny od rodzaju sprawy; możliwe zwolnienie od kosztów.",
    channelPl: "Pisemnie do WSA za pośrednictwem organu; zachowaj dowód nadania.",
    fields: [...SENDER, DELIVERY_DATE, F("decisionRef", "Znak i data decyzji ostatecznej"), ...FACTS],
    documentsPl: ["Kopia decyzji ostatecznej", "Kopie pism z postępowania"],
    letterIntroPl: "Wnoszę skargę na decyzję wskazaną poniżej i wnoszę o jej uchylenie.",
    demandPl: "Uchylenie zaskarżonej decyzji oraz zasądzenie kosztów postępowania.",
  }),
  proc({
    id: "admin-zaswiadczenie", category: "administration",
    titlePl: "Wniosek o zaświadczenie",
    plainPl: "Potrzebujesz urzędowego potwierdzenia faktu lub stanu prawnego.",
    institutionPl: "Urząd gminy / miasta lub inny właściwy organ",
    institutionKind: "municipality",
    legalBasisPl: "Art. 217–220 KPA: zaświadczenie wydaje się na żądanie osoby ubiegającej się; organ wydaje je bez zbędnej zwłoki, nie później niż w 7 dni (art. 217 § 3 KPA).",
    sourcePl: "KPA, t.j. Dz.U. 2025 poz. 1691 (ISAP/ELI)",
    deadline: { labelPl: "Termin organu na wydanie zaświadczenia (7 dni od wniosku)", days: 7, kind: "statutory", from: "filing", shiftToWorkingDay: true },
    feePl: "Opłata skarbowa zależna od rodzaju zaświadczenia (część bezpłatna).",
    channelPl: "Wniosek pisemny/e-Doręczenia lub formularz urzędu.",
    documentsPl: ["Dokument tożsamości do wglądu", "Dowód opłaty, jeśli wymagana"],
    letterIntroPl: "Wnoszę o wydanie zaświadczenia w sprawie opisanej poniżej.",
    demandPl: "Wydanie zaświadczenia o treści wskazanej we wniosku.",
  }),
  proc({
    id: "admin-meldunek", category: "administration",
    titlePl: "Zameldowanie / wymeldowanie",
    plainPl: "Przeprowadziłeś się i chcesz zgłosić meldunek albo wymeldować się ze starego adresu.",
    institutionPl: "Urząd gminy / miasta (ewidencja ludności)",
    institutionKind: "municipality",
    legalBasisPl: "Ustawa o ewidencji ludności: obowiązek meldunkowy co do zasady w 30 dni od przybycia; zgłoszenie w organie gminy miejsca pobytu.",
    sourcePl: "Ustawa z 24.09.2010 r. o ewidencji ludności (ISAP/ELI); gov.pl",
    deadline: { labelPl: "Termin zgłoszenia meldunku (30 dni od przybycia)", days: 30, kind: "statutory", from: "event", shiftToWorkingDay: true },
    feePl: "Bez opłaty; zaświadczenie o zameldowaniu może podlegać opłacie skarbowej.",
    channelPl: "Osobiście, przez pełnomocnika lub elektronicznie (gov.pl), jeśli usługa dostępna.",
    documentsPl: ["Dokument tożsamości", "Dokument potwierdzający tytuł prawny do lokalu"],
    letterIntroPl: "Zgłaszam zameldowanie / wymeldowanie w sprawie opisanej poniżej.",
    demandPl: "Dokonanie zgłoszenia meldunkowego i wydanie potwierdzenia.",
  }),
  proc({
    id: "admin-podatek-nieruchomosci", category: "administration",
    titlePl: "Wyjaśnienie / korekta podatku od nieruchomości",
    plainPl: "Decyzja podatkowa gminy jest błędna albo zmieniła się powierzchnia / sposób użytkowania nieruchomości.",
    institutionPl: "Wójt / burmistrz / prezydent miasta (organ podatkowy)",
    institutionKind: "municipality",
    legalBasisPl: "Ustawa o podatkach i opłatach lokalnych oraz Ordynacja podatkowa: informacja o nieruchomościach w 14 dni od zdarzenia; odwołanie od decyzji w 14 dni od doręczenia.",
    sourcePl: "Ustawa z 12.01.1991 r. o podatkach i opłatach lokalnych; Ordynacja podatkowa (ISAP/ELI)",
    deadline: { labelPl: "Termin zgłoszenia zmiany / odwołania (14 dni)", days: 14, kind: "statutory", from: "event", shiftToWorkingDay: true },
    feePl: "Bez opłaty.",
    channelPl: "Formularz IN-1 / pismo do organu podatkowego gminy.",
    documentsPl: ["Kopia decyzji podatkowej", "Dokument potwierdzający zmianę (np. akt notarialny, pomiar)"],
    letterIntroPl: "Wnoszę o wyjaśnienie / korektę wymiaru podatku od nieruchomości.",
    demandPl: "Korektę decyzji i prawidłowe ustalenie zobowiązania podatkowego.",
  }),
  proc({
    id: "admin-oplata-smieciowa", category: "administration",
    titlePl: "Opłata za gospodarowanie odpadami — korekta deklaracji",
    plainPl: "Zmieniła się liczba osób w gospodarstwie albo opłata śmieciowa jest naliczona błędnie.",
    institutionPl: "Urząd gminy / miasta",
    institutionKind: "municipality",
    legalBasisPl: "Ustawa o utrzymaniu czystości i porządku w gminach: deklarację o wysokości opłaty składa się w terminie określonym uchwałą gminy, zmianę zgłasza się niezwłocznie (zwykle do 10. dnia miesiąca następującego po zmianie). Sprawdź uchwałę swojej gminy.",
    sourcePl: "Ustawa z 13.09.1996 r. o utrzymaniu czystości i porządku w gminach (ISAP/ELI)",
    deadline: { labelPl: "Orientacyjny termin zgłoszenia zmiany (sprawdź uchwałę gminy)", days: 30, kind: "internal", from: "event", shiftToWorkingDay: false },
    feePl: "Bez opłaty.",
    channelPl: "Deklaracja na formularzu gminy (papierowo/elektronicznie).",
    documentsPl: ["Poprzednia deklaracja", "Dokument potwierdzający zmianę liczby osób"],
    letterIntroPl: "Składam korektę deklaracji o wysokości opłaty za gospodarowanie odpadami komunalnymi.",
    demandPl: "Uwzględnienie korekty i prawidłowe naliczenie opłaty.",
  }),
  proc({
    id: "admin-ponaglenie", category: "administration",
    titlePl: "Ponaglenie — urząd nie załatwia sprawy w terminie",
    plainPl: "Minął termin załatwienia sprawy, a urząd milczy albo działa przewlekle.",
    institutionPl: "Organ wyższego stopnia (za pośrednictwem organu prowadzącego sprawę)",
    institutionKind: "municipality",
    legalBasisPl: "Art. 35–37 KPA: sprawy wymagające postępowania wyjaśniającego załatwia się w miesiąc, szczególnie skomplikowane w dwa miesiące; ponaglenie po upływie terminu, organ wyższego stopnia rozpatruje je w 7 dni.",
    sourcePl: "KPA, t.j. Dz.U. 2025 poz. 1691 (ISAP/ELI)",
    deadline: { labelPl: "Termin organu wyższego stopnia na rozpatrzenie ponaglenia (7 dni od złożenia)", days: 7, kind: "statutory", from: "filing", shiftToWorkingDay: true },
    feePl: "Bez opłaty.",
    channelPl: "Pisemnie/e-Doręczenia za pośrednictwem organu prowadzącego sprawę.",
    fields: [...SENDER, F("eventDate", "Data złożenia wniosku w urzędzie", true, "date"), ...FACTS],
    documentsPl: ["Potwierdzenie złożenia wniosku", "Korespondencja z urzędem"],
    letterIntroPl: "Wnoszę ponaglenie w związku z niezałatwieniem sprawy w terminie.",
    demandPl: "Stwierdzenie bezczynności/przewlekłości i wyznaczenie terminu załatwienia sprawy.",
  }),
  proc({
    id: "admin-informacja-publiczna", category: "administration",
    titlePl: "Wniosek o udostępnienie informacji publicznej",
    plainPl: "Chcesz uzyskać dokumenty lub informacje od urzędu albo instytucji publicznej.",
    institutionPl: "Podmiot zobowiązany (urząd/instytucja)",
    institutionKind: "other",
    legalBasisPl: "Ustawa o dostępie do informacji publicznej: udostępnienie bez zbędnej zwłoki, nie później niż w 14 dni; odmowa decyzją, od której przysługuje odwołanie.",
    sourcePl: "Ustawa z 6.09.2001 r. o dostępie do informacji publicznej (ISAP/ELI)",
    deadline: { labelPl: "Termin podmiotu na udostępnienie informacji (14 dni od wniosku)", days: 14, kind: "statutory", from: "filing", shiftToWorkingDay: true },
    feePl: "Co do zasady bezpłatnie; możliwa opłata za dodatkowe koszty udostępnienia.",
    channelPl: "E-mail/pisemnie/e-Doręczenia do podmiotu zobowiązanego.",
    documentsPl: [],
    letterIntroPl: "Na podstawie ustawy o dostępie do informacji publicznej wnoszę o udostępnienie informacji opisanej poniżej.",
    demandPl: "Udostępnienie informacji w formie wskazanej we wniosku.",
  }),
  proc({
    id: "admin-dowod-osobisty", category: "administration",
    titlePl: "Wymiana dowodu osobistego",
    plainPl: "Dowód stracił ważność, zmieniły się dane albo dokument został utracony.",
    institutionPl: "Urząd gminy / miasta (dowolny)",
    institutionKind: "municipality",
    legalBasisPl: "Ustawa o dowodach osobistych: wniosek o wydanie dowodu; utracony dowód zgłasza się niezwłocznie w celu unieważnienia.",
    sourcePl: "Ustawa z 6.08.2010 r. o dowodach osobistych (ISAP/ELI); gov.pl",
    deadline: { labelPl: "Orientacyjny termin odbioru nowego dowodu (zwykle do 30 dni)", days: 30, kind: "internal", from: "filing", shiftToWorkingDay: false },
    feePl: "Bez opłaty (wymiana z powodu utraty może podlegać opłacie w przypadkach ustawowych).",
    channelPl: "Wniosek w urzędzie gminy lub elektronicznie (gov.pl), odbiór osobisty.",
    documentsPl: ["Aktualne zdjęcie", "Dotychczasowy dowód (jeśli posiadasz)"],
    letterIntroPl: "Wnoszę o wydanie / wymianę dowodu osobistego.",
    demandPl: "Wydanie nowego dowodu osobistego.",
  }),
  proc({
    id: "admin-prawo-jazdy", category: "administration",
    titlePl: "Wymiana prawa jazdy",
    plainPl: "Prawo jazdy straciło ważność, zmieniły się dane albo dokument został utracony.",
    institutionPl: "Starostwo powiatowe / urząd miasta (wydział komunikacji)",
    institutionKind: "municipality",
    legalBasisPl: "Ustawa o kierujących pojazdami: wymiana dokumentu na wniosek kierowcy; opłata za wydanie dokumentu określona rozporządzeniem.",
    sourcePl: "Ustawa z 5.01.2011 r. o kierujących pojazdami (ISAP/ELI); gov.pl",
    deadline: { labelPl: "Orientacyjny termin wydania dokumentu (zwykle do 30 dni)", days: 30, kind: "internal", from: "filing", shiftToWorkingDay: false },
    feePl: "Opłata za wydanie prawa jazdy wg rozporządzenia (sprawdź aktualną stawkę).",
    channelPl: "Wniosek w starostwie/urzędzie miasta lub elektronicznie, jeśli usługa dostępna.",
    documentsPl: ["Aktualne zdjęcie", "Dotychczasowe prawo jazdy", "Dowód opłaty"],
    letterIntroPl: "Wnoszę o wymianę prawa jazdy.",
    demandPl: "Wydanie nowego dokumentu prawa jazdy.",
  }),

  /* ---------------- Konsument ---------------- */
  proc({
    id: "konsument-reklamacja-towaru", category: "consumer",
    titlePl: "Reklamacja towaru — niezgodność z umową",
    plainPl: "Kupiona rzecz jest wadliwa, nie działa albo nie jest taka, jak w opisie.",
    institutionPl: "Sprzedawca",
    institutionKind: "other",
    legalBasisPl: "Art. 43a–43g ustawy o prawach konsumenta: sprzedawca odpowiada za niezgodność ujawnioną w 2 lata od dostarczenia; art. 7a: odpowiedź na reklamację w 14 dni, brak odpowiedzi oznacza uznanie reklamacji.",
    sourcePl: "Ustawa z 30.05.2014 r. o prawach konsumenta (ISAP/ELI); UOKiK",
    deadline: { labelPl: "Termin sprzedawcy na odpowiedź na reklamację (14 dni od złożenia)", days: 14, kind: "statutory", from: "filing", shiftToWorkingDay: true },
    feePl: "Bez opłaty; koszty odesłania towaru co do zasady po stronie sprzedawcy przy uznanej reklamacji.",
    channelPl: "Pisemnie/e-mail na trwały nośnik; zachowaj dowód złożenia.",
    fields: [...SENDER, F("eventDate", "Data zakupu/dostarczenia towaru", true, "date"), F("product", "Towar i numer zamówienia/paragonu"), ...FACTS],
    documentsPl: ["Dowód zakupu (paragon/faktura/potwierdzenie zamówienia)", "Zdjęcia wady"],
    letterIntroPl: "Składam reklamację towaru z tytułu niezgodności towaru z umową.",
    demandPl: "Doprowadzenie towaru do zgodności z umową (naprawa/wymiana), a w razie braku możliwości — obniżenie ceny albo zwrot ceny.",
  }),
  proc({
    id: "konsument-reklamacja-uslugi", category: "consumer",
    titlePl: "Reklamacja usługi",
    plainPl: "Usługa została wykonana źle, niepełnie albo niezgodnie z umową.",
    institutionPl: "Przedsiębiorca świadczący usługę",
    institutionKind: "other",
    legalBasisPl: "Art. 7a ustawy o prawach konsumenta (odpowiedź w 14 dni, brak odpowiedzi = uznanie reklamacji) oraz przepisy KC o umowie o dzieło/zleceniu w zakresie odpowiedzialności za nienależyte wykonanie.",
    sourcePl: "Ustawa o prawach konsumenta; Kodeks cywilny (ISAP/ELI)",
    deadline: { labelPl: "Termin przedsiębiorcy na odpowiedź (14 dni od złożenia)", days: 14, kind: "statutory", from: "filing", shiftToWorkingDay: true },
    feePl: "Bez opłaty.",
    channelPl: "Pisemnie/e-mail; zachowaj dowód złożenia.",
    documentsPl: ["Umowa/zamówienie usługi", "Dowód zapłaty", "Dokumentacja wad wykonania"],
    letterIntroPl: "Składam reklamację usługi wykonanej niezgodnie z umową.",
    demandPl: "Usunięcie wad usługi albo obniżenie wynagrodzenia / zwrot zapłaconej kwoty.",
  }),
  proc({
    id: "konsument-odstapienie", category: "consumer",
    titlePl: "Odstąpienie od umowy zawartej na odległość",
    plainPl: "Kupiłeś przez internet/telefon i chcesz zwrócić towar bez podawania przyczyny.",
    institutionPl: "Sprzedawca internetowy",
    institutionKind: "other",
    legalBasisPl: "Art. 27–31 ustawy o prawach konsumenta: odstąpienie w 14 dni od objęcia towaru w posiadanie (30 dni przy nieumówionej wizycie/wycieczce); zwrot płatności w 14 dni; wyłączenia z art. 38.",
    sourcePl: "Ustawa o prawach konsumenta (ISAP/ELI); UOKiK",
    deadline: { labelPl: "Termin na odstąpienie (14 dni od otrzymania towaru)", days: 14, kind: "statutory", from: "event", shiftToWorkingDay: true },
    feePl: "Koszt odesłania towaru co do zasady ponosi konsument, chyba że sprzedawca zgodził się go pokryć.",
    channelPl: "Oświadczenie pisemnie/e-mail przed upływem terminu; towar odeślij w 14 dni.",
    fields: [...SENDER, F("eventDate", "Data otrzymania towaru", true, "date"), F("product", "Towar i numer zamówienia"), F("bankAccount", "Numer rachunku do zwrotu", false), ...FACTS],
    documentsPl: ["Potwierdzenie zamówienia", "Dowód nadania zwrotu"],
    letterIntroPl: "Oświadczam, że odstępuję od umowy zawartej na odległość, dotyczącej towaru wskazanego poniżej.",
    demandPl: "Zwrot wszystkich dokonanych płatności na wskazany rachunek.",
  }),
  proc({
    id: "konsument-telekom", category: "consumer",
    titlePl: "Reklamacja usługi telekomunikacyjnej",
    plainPl: "Operator źle naliczył rachunek, usługa nie działa albo umowa została naruszona.",
    institutionPl: "Operator telekomunikacyjny",
    institutionKind: "telecom",
    legalBasisPl: "Prawo komunikacji elektronicznej i rozporządzenie w sprawie reklamacji usługi komunikacji elektronicznej (Dz.U. 2025 poz. 1371, od 14.03.2026): rozpatrzenie w 30 dni, brak odpowiedzi = uznanie żądania; reklamację składa się w 12 miesięcy od zdarzenia/faktury.",
    sourcePl: "Prawo komunikacji elektronicznej; rozporządzenie Ministra Cyfryzacji z 29.09.2025 r. (ISAP/ELI); UKE",
    deadline: { labelPl: "Termin operatora na rozpatrzenie reklamacji (30 dni od złożenia)", days: 30, kind: "statutory", from: "filing", shiftToWorkingDay: true },
    feePl: "Bez opłaty.",
    channelPl: "Pisemnie/e-mail/telefonicznie do protokołu u operatora; żądaj potwierdzenia przyjęcia.",
    documentsPl: ["Faktura/rachunek", "Umowa abonencka"],
    letterIntroPl: "Składam reklamację usługi telekomunikacyjnej.",
    demandPl: "Uznanie reklamacji, korektę rachunku i zwrot nienależnie pobranych kwot.",
  }),
  proc({
    id: "konsument-bank", category: "consumer",
    titlePl: "Reklamacja do banku / podmiotu rynku finansowego",
    plainPl: "Bank pobrał nienależną opłatę, źle wykonał przelew albo odmawia zwrotu za nieautoryzowaną transakcję.",
    institutionPl: "Bank / instytucja płatnicza",
    institutionKind: "bank",
    legalBasisPl: "Ustawa o rozpatrywaniu reklamacji przez podmioty rynku finansowego: odpowiedź w 30 dni (w sprawach szczególnie skomplikowanych do 60 dni po zawiadomieniu); brak odpowiedzi w terminie = reklamacja rozpatrzona zgodnie z wolą klienta.",
    sourcePl: "Ustawa z 5.08.2015 r. o rozpatrywaniu reklamacji przez podmioty rynku finansowego i o Rzeczniku Finansowym (ISAP/ELI)",
    deadline: { labelPl: "Termin banku na odpowiedź (30 dni od złożenia)", days: 30, kind: "statutory", from: "filing", shiftToWorkingDay: true },
    feePl: "Bez opłaty.",
    channelPl: "Pisemnie/e-mail/bankowość elektroniczna; zachowaj potwierdzenie.",
    documentsPl: ["Wyciąg z rachunku", "Umowa/regulamin (fragment)"],
    letterIntroPl: "Składam reklamację dotyczącą usług świadczonych przez Państwa instytucję.",
    demandPl: "Uznanie reklamacji i zwrot nienależnie pobranych środków wraz z odsetkami.",
  }),
  proc({
    id: "konsument-ubezpieczyciel", category: "consumer",
    titlePl: "Reklamacja / odwołanie do ubezpieczyciela",
    plainPl: "Ubezpieczyciel odmówił odszkodowania albo wypłacił za mało.",
    institutionPl: "Zakład ubezpieczeń",
    institutionKind: "insurer",
    legalBasisPl: "Ustawa o rozpatrywaniu reklamacji przez podmioty rynku finansowego (odpowiedź w 30 dni) oraz ustawa o działalności ubezpieczeniowej i reasekuracyjnej; po wyczerpaniu reklamacji możliwa skarga do Rzecznika Finansowego.",
    sourcePl: "Ustawa z 5.08.2015 r.; ustawa z 11.09.2015 r. o działalności ubezpieczeniowej (ISAP/ELI)",
    deadline: { labelPl: "Termin ubezpieczyciela na odpowiedź (30 dni od złożenia)", days: 30, kind: "statutory", from: "filing", shiftToWorkingDay: true },
    feePl: "Bez opłaty.",
    channelPl: "Pisemnie/e-mail do ubezpieczyciela; zachowaj potwierdzenie.",
    fields: [...SENDER, EVENT_DATE, F("policy", "Numer polisy / szkody"), ...FACTS],
    documentsPl: ["Polisa", "Decyzja ubezpieczyciela", "Kosztorys / dokumentacja szkody"],
    letterIntroPl: "Składam reklamację / odwołanie od decyzji w sprawie likwidacji szkody.",
    demandPl: "Ponowne rozpatrzenie sprawy i wypłatę należnego odszkodowania.",
  }),
  proc({
    id: "konsument-energia", category: "consumer",
    titlePl: "Reklamacja do dostawcy energii / gazu",
    plainPl: "Faktura za prąd/gaz jest zawyżona, licznik działa źle albo odcięto dostawy.",
    institutionPl: "Sprzedawca / dystrybutor energii",
    institutionKind: "energy",
    legalBasisPl: "Prawo energetyczne i rozporządzenie w sprawie szczegółowych zasad kształtowania i kalkulacji taryf: reklamację rozpatruje się w terminie określonym umową/rozporządzeniem (co do zasady 14 dni dla odbiorców w gospodarstwie domowym w sprawach rozliczeń — sprawdź umowę); spór może rozstrzygać Prezes URE.",
    sourcePl: "Ustawa z 10.04.1997 r. Prawo energetyczne (ISAP/ELI); URE",
    deadline: { labelPl: "Orientacyjny termin odpowiedzi dostawcy (sprawdź umowę)", days: 14, kind: "contractual", from: "filing", shiftToWorkingDay: false },
    feePl: "Bez opłaty.",
    channelPl: "Pisemnie/e-mail do sprzedawcy energii; zachowaj potwierdzenie.",
    documentsPl: ["Faktura", "Umowa kompleksowa/sprzedaży", "Odczyty licznika"],
    letterIntroPl: "Składam reklamację dotyczącą rozliczeń za energię.",
    demandPl: "Korektę faktury i zwrot nadpłaty.",
  }),
  proc({
    id: "konsument-uokik", category: "consumer",
    titlePl: "Zawiadomienie do UOKiK / rzecznika konsumentów",
    plainPl: "Firma stosuje nieuczciwe praktyki wobec wielu klientów albo nie reaguje na reklamację.",
    institutionPl: "Prezes UOKiK / powiatowy (miejski) rzecznik konsumentów",
    institutionKind: "other",
    legalBasisPl: "Ustawa o ochronie konkurencji i konsumentów: Prezes UOKiK działa w sprawach zbiorowych interesów konsumentów; w indywidualnej sprawie bezpłatnie pomaga rzecznik konsumentów. Zawiadomienie nie zastępuje reklamacji ani pozwu.",
    sourcePl: "Ustawa z 16.02.2007 r. o ochronie konkurencji i konsumentów (ISAP/ELI); UOKiK",
    deadline: null,
    feePl: "Bez opłaty.",
    channelPl: "Pisemnie/e-mail do UOKiK albo rzecznika konsumentów właściwego dla miejsca zamieszkania.",
    documentsPl: ["Korespondencja z przedsiębiorcą", "Umowa/regulamin"],
    letterIntroPl: "Zawiadamiam o praktyce przedsiębiorcy naruszającej interesy konsumentów.",
    demandPl: "Podjęcie działań w sprawie oraz pomoc w rozwiązaniu sporu.",
  }),
  proc({
    id: "konsument-rzecznik-finansowy", category: "consumer",
    titlePl: "Skarga do Rzecznika Finansowego",
    plainPl: "Bank lub ubezpieczyciel odrzucił reklamację albo nie odpowiedział w terminie.",
    institutionPl: "Rzecznik Finansowy",
    institutionKind: "other",
    legalBasisPl: "Ustawa o rozpatrywaniu reklamacji przez podmioty rynku finansowego i o Rzeczniku Finansowym: wniosek o interwencję po wyczerpaniu trybu reklamacyjnego; postępowanie pozasądowe przed Rzecznikiem jest co do zasady odpłatne symbolicznie (sprawdź aktualną opłatę).",
    sourcePl: "Ustawa z 5.08.2015 r. (ISAP/ELI); rf.gov.pl",
    deadline: null,
    feePl: "Interwencja bezpłatna; postępowanie pozasądowe — opłata wg ustawy (zwykle 50 zł, sprawdź aktualnie).",
    channelPl: "Formularz/pismo do Rzecznika Finansowego (rf.gov.pl).",
    documentsPl: ["Reklamacja do podmiotu finansowego", "Odpowiedź podmiotu albo dowód braku odpowiedzi"],
    letterIntroPl: "Wnoszę o interwencję w sprawie opisanej poniżej, po wyczerpaniu trybu reklamacyjnego.",
    demandPl: "Interwencję Rzecznika i pomoc w uzyskaniu należnego świadczenia/zwrotu.",
  }),
  proc({
    id: "konsument-uodo", category: "consumer",
    titlePl: "Skarga do Prezesa UODO (dane osobowe)",
    plainPl: "Firma przetwarza Twoje dane bez podstawy, nie usuwa ich albo doszło do wycieku.",
    institutionPl: "Prezes Urzędu Ochrony Danych Osobowych",
    institutionKind: "other",
    legalBasisPl: "Art. 77 RODO i ustawa o ochronie danych osobowych: skarga do organu nadzorczego; wcześniej warto zwrócić się do administratora (odpowiedź co do zasady w miesiąc).",
    sourcePl: "Rozporządzenie (UE) 2016/679 (RODO); ustawa z 10.05.2018 r. o ochronie danych osobowych; UODO",
    deadline: { labelPl: "Termin administratora na odpowiedź na żądanie (1 miesiąc)", months: 1, kind: "statutory", from: "filing", shiftToWorkingDay: true },
    feePl: "Bez opłaty.",
    channelPl: "Formularz UODO / pismo / e-Doręczenia.",
    documentsPl: ["Korespondencja z administratorem", "Dowody przetwarzania danych"],
    letterIntroPl: "Wnoszę skargę na przetwarzanie moich danych osobowych opisane poniżej.",
    demandPl: "Zbadanie sprawy i nakazanie administratorowi usunięcia naruszeń.",
  }),
  proc({
    id: "konsument-pip", category: "consumer",
    titlePl: "Zgłoszenie do Państwowej Inspekcji Pracy",
    plainPl: "Pracodawca nie płaci wynagrodzenia, łamie przepisy BHP albo czasu pracy.",
    institutionPl: "Okręgowy inspektorat pracy (PIP)",
    institutionKind: "employer",
    legalBasisPl: "Ustawa o Państwowej Inspekcji Pracy: skarga/zgłoszenie naruszeń prawa pracy; PIP nie zasądza wynagrodzenia — roszczenie pieniężne dochodzi się przed sądem pracy (przedawnienie co do zasady 3 lata).",
    sourcePl: "Ustawa z 13.04.2007 r. o Państwowej Inspekcji Pracy; Kodeks pracy (ISAP/ELI)",
    deadline: null,
    feePl: "Bez opłaty.",
    channelPl: "Formularz PIP / pismo do okręgowego inspektoratu pracy.",
    documentsPl: ["Umowa o pracę", "Paski wynagrodzeń / ewidencja czasu pracy"],
    letterIntroPl: "Zgłaszam naruszenie przepisów prawa pracy opisane poniżej i wnoszę o kontrolę.",
    demandPl: "Przeprowadzenie kontroli i podjęcie działań przewidzianych prawem.",
  }),
  proc({
    id: "konsument-gwarancja", category: "consumer",
    titlePl: "Zgłoszenie z gwarancji",
    plainPl: "Producent udzielił gwarancji i towar zepsuł się w okresie gwarancji.",
    institutionPl: "Gwarant (producent / sprzedawca)",
    institutionKind: "other",
    legalBasisPl: "Art. 577–581 KC: gwarancja dobrowolna na warunkach oświadczenia gwarancyjnego; bez terminu trwa 2 lata; gwarant wykonuje obowiązki w terminie z oświadczenia, a bez niego — niezwłocznie, nie później niż w 14 dni od dostarczenia rzeczy.",
    sourcePl: "Kodeks cywilny (ISAP/ELI)",
    deadline: { labelPl: "Termin gwaranta na wykonanie obowiązków (14 dni, jeśli oświadczenie nie stanowi inaczej)", days: 14, kind: "statutory", from: "filing", shiftToWorkingDay: true },
    feePl: "Bez opłaty.",
    channelPl: "Zgłoszenie do gwaranta/serwisu wskazanego w karcie gwarancyjnej.",
    documentsPl: ["Karta gwarancyjna", "Dowód zakupu"],
    letterIntroPl: "Zgłaszam wadę towaru w ramach udzielonej gwarancji.",
    demandPl: "Naprawę albo wymianę towaru zgodnie z oświadczeniem gwarancyjnym.",
  }),

  /* ---------------- Mieszkanie ---------------- */
  proc({
    id: "mieszkanie-wypowiedzenie-najmu", category: "housing",
    titlePl: "Wypowiedzenie umowy najmu mieszkania",
    plainPl: "Chcesz zakończyć najem mieszkania z zachowaniem okresu wypowiedzenia.",
    institutionPl: "Wynajmujący / najemca (druga strona umowy)",
    institutionKind: "other",
    legalBasisPl: "Art. 688 KC (najem na czas nieoznaczony, czynsz miesięczny: wypowiedzenie najpóźniej na 3 miesiące naprzód na koniec miesiąca, jeśli umowa nie stanowi inaczej) oraz ustawa o ochronie praw lokatorów (wypowiedzenie przez wynajmującego tylko z przyczyn ustawowych, na piśmie z przyczyną).",
    sourcePl: "Kodeks cywilny; ustawa z 21.06.2001 r. o ochronie praw lokatorów (ISAP/ELI)",
    deadline: { labelPl: "Orientacyjny okres wypowiedzenia (3 miesiące, jeśli umowa nie stanowi inaczej)", months: 3, kind: "contractual", from: "filing", shiftToWorkingDay: false },
    feePl: "Bez opłaty.",
    channelPl: "Pisemnie za potwierdzeniem doręczenia (list polecony/e-Doręczenia).",
    documentsPl: ["Umowa najmu"],
    letterIntroPl: "Wypowiadam umowę najmu lokalu opisanego poniżej z zachowaniem okresu wypowiedzenia.",
    demandPl: "Potwierdzenie przyjęcia wypowiedzenia i ustalenie terminu wydania lokalu oraz rozliczenia kaucji.",
  }),
  proc({
    id: "mieszkanie-zwrot-kaucji", category: "housing",
    titlePl: "Wezwanie do zwrotu kaucji",
    plainPl: "Wyprowadziłeś się, a wynajmujący nie oddaje kaucji albo potrąca ją bez podstaw.",
    institutionPl: "Wynajmujący",
    institutionKind: "other",
    legalBasisPl: "Art. 6 ust. 4 ustawy o ochronie praw lokatorów: kaucja podlega zwrotowi w ciągu miesiąca od opróżnienia lokalu, po potrąceniu udokumentowanych należności z tytułu najmu.",
    sourcePl: "Ustawa z 21.06.2001 r. o ochronie praw lokatorów (ISAP/ELI)",
    deadline: { labelPl: "Termin wynajmującego na zwrot kaucji (1 miesiąc od opróżnienia lokalu)", months: 1, kind: "statutory", from: "event", shiftToWorkingDay: true },
    feePl: "Bez opłaty.",
    channelPl: "Pisemnie za potwierdzeniem doręczenia.",
    fields: [...SENDER, F("eventDate", "Data opróżnienia lokalu", true, "date"), F("amount", "Kwota kaucji (zł)"), F("bankAccount", "Numer rachunku do zwrotu", false), ...FACTS],
    documentsPl: ["Umowa najmu", "Protokół zdawczo-odbiorczy", "Dowód wpłaty kaucji"],
    letterIntroPl: "Wzywam do zwrotu kaucji zabezpieczającej umowę najmu.",
    demandPl: "Zwrot kaucji na wskazany rachunek wraz z rozliczeniem ewentualnych potrąceń.",
  }),
  proc({
    id: "mieszkanie-podwyzka-czynszu", category: "housing",
    titlePl: "Sprzeciw wobec podwyżki czynszu",
    plainPl: "Wynajmujący podniósł czynsz i uważasz podwyżkę za niezasadną.",
    institutionPl: "Wynajmujący (a w razie sporu — sąd)",
    institutionKind: "other",
    legalBasisPl: "Art. 8a ustawy o ochronie praw lokatorów: podwyżka przez wypowiedzenie dotychczasowej stawki z co najmniej 3-miesięcznym okresem; w 2 miesiące od doręczenia lokator może odmówić przyjęcia podwyżki albo wytoczyć powództwo o ustalenie, że jest niezasadna.",
    sourcePl: "Ustawa z 21.06.2001 r. o ochronie praw lokatorów (ISAP/ELI)",
    deadline: { labelPl: "Termin na odmowę / powództwo ws. podwyżki (2 miesiące od doręczenia wypowiedzenia)", months: 2, kind: "statutory", from: "delivery", shiftToWorkingDay: true },
    feePl: "Pismo do wynajmującego bez opłaty; pozew — opłata sądowa.",
    channelPl: "Pisemnie za potwierdzeniem doręczenia; pozew do sądu rejonowego.",
    fields: [...SENDER, DELIVERY_DATE, ...FACTS],
    documentsPl: ["Pismo o podwyżce czynszu", "Umowa najmu"],
    letterIntroPl: "Kwestionuję zasadność podwyżki czynszu i wnoszę o jej uzasadnienie oraz kalkulację.",
    demandPl: "Wykazanie zasadności podwyżki albo jej wycofanie.",
  }),
  proc({
    id: "mieszkanie-usterki", category: "housing",
    titlePl: "Zgłoszenie usterek wynajmującemu / zarządcy",
    plainPl: "W mieszkaniu są usterki, które powinien usunąć wynajmujący albo zarządca budynku.",
    institutionPl: "Wynajmujący / zarządca nieruchomości",
    institutionKind: "other",
    legalBasisPl: "Art. 662–664 KC: wynajmujący ma obowiązek utrzymywać lokal w stanie przydatnym do umówionego użytku i dokonywać napraw obciążających wynajmującego; najemca powinien niezwłocznie zawiadomić o wadach.",
    sourcePl: "Kodeks cywilny (ISAP/ELI)",
    deadline: { labelPl: "Wyznaczony termin usunięcia usterek (wezwanie)", days: 14, kind: "internal", from: "filing", shiftToWorkingDay: false },
    feePl: "Bez opłaty.",
    channelPl: "Pisemnie/e-mail za potwierdzeniem.",
    documentsPl: ["Zdjęcia usterek", "Umowa najmu"],
    letterIntroPl: "Zawiadamiam o wadach lokalu i wzywam do ich usunięcia.",
    demandPl: "Usunięcie usterek w wyznaczonym terminie.",
  }),

  /* ---------------- Cywilne i rodzinne ---------------- */
  proc({
    id: "cywilne-wezwanie-zaplaty", category: "family",
    titlePl: "Wezwanie do zapłaty",
    plainPl: "Ktoś jest Ci winien pieniądze i nie płaci mimo upływu terminu.",
    institutionPl: "Dłużnik",
    institutionKind: "other",
    legalBasisPl: "Art. 455 i 481 KC: po wezwaniu dłużnik powinien spełnić świadczenie niezwłocznie; za opóźnienie należą się odsetki ustawowe. Wezwanie przedsądowe porządkuje dowód wymagalności przed pozwem.",
    sourcePl: "Kodeks cywilny (ISAP/ELI)",
    deadline: { labelPl: "Wyznaczony termin zapłaty (wezwanie)", days: 14, kind: "internal", from: "filing", shiftToWorkingDay: false },
    feePl: "Bez opłaty.",
    channelPl: "Pisemnie za potwierdzeniem doręczenia (list polecony).",
    fields: [...SENDER, EVENT_DATE, F("amount", "Kwota należności (zł)"), F("bankAccount", "Numer rachunku do zapłaty", false), ...FACTS],
    documentsPl: ["Umowa / faktura / potwierdzenie przelewu"],
    letterIntroPl: "Wzywam do zapłaty należności opisanej poniżej.",
    demandPl: "Zapłatę należności głównej wraz z odsetkami za opóźnienie na wskazany rachunek.",
  }),
  proc({
    id: "cywilne-ugoda", category: "family",
    titlePl: "Propozycja ugody / rozłożenia na raty",
    plainPl: "Chcesz polubownie zakończyć spór albo spłacać dług w ratach.",
    institutionPl: "Druga strona sporu",
    institutionKind: "other",
    legalBasisPl: "Art. 917–918 KC: ugoda usuwa niepewność co do roszczeń przez wzajemne ustępstwa; ugoda sądowa/medacyjna może uzyskać klauzulę wykonalności.",
    sourcePl: "Kodeks cywilny (ISAP/ELI)",
    deadline: { labelPl: "Termin na odpowiedź na propozycję ugody (proponowany)", days: 14, kind: "internal", from: "filing", shiftToWorkingDay: false },
    feePl: "Bez opłaty (mediacja może być odpłatna).",
    channelPl: "Pisemnie/e-mail za potwierdzeniem.",
    documentsPl: ["Dokumenty sporu"],
    letterIntroPl: "Proponuję polubowne zakończenie sporu na warunkach opisanych poniżej.",
    demandPl: "Przyjęcie propozycji ugody i podpisanie porozumienia.",
  }),
  proc({
    id: "cywilne-pozyczka-wypowiedzenie", category: "family",
    titlePl: "Wypowiedzenie umowy pożyczki / żądanie zwrotu",
    plainPl: "Pożyczyłeś pieniądze i chcesz je odzyskać, bo termin zwrotu minął albo nie był oznaczony.",
    institutionPl: "Pożyczkobiorca",
    institutionKind: "other",
    legalBasisPl: "Art. 720–724 KC: jeżeli termin zwrotu nie był oznaczony, dłużnik zwraca pożyczkę w ciągu 6 tygodni od wypowiedzenia przez dającego pożyczkę (art. 723 KC).",
    sourcePl: "Kodeks cywilny (ISAP/ELI)",
    deadline: { labelPl: "Termin zwrotu pożyczki po wypowiedzeniu (6 tygodni)", days: 42, kind: "statutory", from: "filing", shiftToWorkingDay: true },
    feePl: "Bez opłaty.",
    channelPl: "Pisemnie za potwierdzeniem doręczenia.",
    fields: [...SENDER, EVENT_DATE, F("amount", "Kwota pożyczki (zł)"), F("bankAccount", "Numer rachunku do zwrotu", false), ...FACTS],
    documentsPl: ["Umowa pożyczki / potwierdzenie przelewu"],
    letterIntroPl: "Wypowiadam umowę pożyczki i żądam zwrotu pożyczonej kwoty.",
    demandPl: "Zwrot kwoty pożyczki na wskazany rachunek w ustawowym terminie.",
  }),
  proc({
    id: "cywilne-kupno-sprzedaz-wady", category: "family",
    titlePl: "Rękojmia za wady — kupno-sprzedaż między osobami prywatnymi",
    plainPl: "Kupiłeś rzecz od osoby prywatnej (np. samochód) i wyszła ukryta wada.",
    institutionPl: "Sprzedawca",
    institutionKind: "other",
    legalBasisPl: "Art. 556–576 KC: rękojmia za wady fizyczne i prawne; co do zasady 2 lata od wydania rzeczy (nieruchomości 5 lat); kupujący może żądać obniżenia ceny albo odstąpić, a także naprawy/wymiany w granicach ustawy.",
    sourcePl: "Kodeks cywilny (ISAP/ELI)",
    deadline: { labelPl: "Orientacyjny koniec okresu rękojmi (2 lata od wydania rzeczy)", months: 24, kind: "statutory", from: "event", shiftToWorkingDay: true },
    feePl: "Bez opłaty.",
    channelPl: "Pisemnie za potwierdzeniem doręczenia.",
    fields: [...SENDER, F("eventDate", "Data wydania rzeczy", true, "date"), ...FACTS],
    documentsPl: ["Umowa kupna-sprzedaży", "Dokumentacja wady (np. opinia rzeczoznawcy)"],
    letterIntroPl: "Zgłaszam wadę rzeczy kupionej na podstawie umowy opisanej poniżej i wykonuję uprawnienia z rękojmi.",
    demandPl: "Obniżenie ceny / usunięcie wady / zwrot ceny w razie odstąpienia od umowy.",
  }),
  proc({
    id: "rodzinne-alimenty", category: "family",
    titlePl: "Alimenty — wezwanie / przygotowanie pozwu",
    plainPl: "Drugi rodzic nie łoży na dziecko albo alimenty wymagają podwyższenia.",
    institutionPl: "Drugi rodzic / sąd rejonowy (wydział rodzinny)",
    institutionKind: "court",
    legalBasisPl: "Art. 128–144¹ Kodeksu rodzinnego i opiekuńczego: obowiązek alimentacyjny rodziców wobec dziecka; wysokość zależy od usprawiedliwionych potrzeb dziecka i możliwości zarobkowych zobowiązanego. Pozew alimentacyjny jest wolny od opłaty sądowej.",
    sourcePl: "Kodeks rodzinny i opiekuńczy (ISAP/ELI)",
    deadline: null,
    feePl: "Pozew o alimenty wolny od opłaty sądowej.",
    channelPl: "Najpierw wezwanie pisemne; pozew do sądu rejonowego miejsca zamieszkania dziecka.",
    documentsPl: ["Akt urodzenia dziecka", "Zestawienie kosztów utrzymania dziecka", "Zaświadczenia o dochodach"],
    letterIntroPl: "Wzywam do dobrowolnego łożenia na utrzymanie dziecka / podwyższenia alimentów.",
    demandPl: "Ustalenie i terminowe płacenie alimentów w kwocie wskazanej w piśmie.",
  }),
  proc({
    id: "cywilne-pelnomocnictwo", category: "family",
    titlePl: "Udzielenie / odwołanie pełnomocnictwa",
    plainPl: "Chcesz, aby ktoś załatwił sprawę w Twoim imieniu albo cofnąć takie upoważnienie.",
    institutionPl: "Pełnomocnik / organ, przed którym działał",
    institutionKind: "other",
    legalBasisPl: "Art. 98–109 KC: pełnomocnictwo ogólne/rodziejowe/szczególne; odwołanie co do zasady w każdym czasie, o odwołaniu warto zawiadomić pełnomocnika i organy, przed którymi występował.",
    sourcePl: "Kodeks cywilny (ISAP/ELI)",
    deadline: null,
    feePl: "Opłata skarbowa od pełnomocnictwa składanego w organie administracji (zwykle 17 zł, są zwolnienia).",
    channelPl: "Pisemnie; przy czynnościach wymagających formy szczególnej — forma właściwa dla czynności.",
    documentsPl: ["Dokument tożsamości mocodawcy"],
    letterIntroPl: "Udzielam / odwołuję pełnomocnictwo w zakresie opisanym poniżej.",
    demandPl: "Uwzględnienie pełnomocnictwa / jego odwołania we wskazanych sprawach.",
  }),
];

export function getProcedure(id: string): Procedure | null {
  return PROCEDURES.find((p) => p.id === id) ?? null;
}

/** Wyszukiwarka prostym językiem: tytuł, opis, instytucja, podstawa. */
export function searchProcedures(query: string): Procedure[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...PROCEDURES];
  const words = q.split(/\s+/).filter(Boolean);
  return PROCEDURES.filter((p) => {
    const hay = `${p.titlePl} ${p.plainPl} ${p.institutionPl} ${p.legalBasisPl} ${p.category}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export interface Completeness {
  readonly complete: boolean;
  readonly missing: readonly string[];
  readonly missingLabelsPl: readonly string[];
}

export function checkCompleteness(
  procedure: Procedure,
  data: Readonly<Record<string, string>>,
): Completeness {
  const missing = procedure.fields.filter(
    (f) => f.required && !(data[f.key] ?? "").trim(),
  );
  return {
    complete: missing.length === 0,
    missing: missing.map((f) => f.key),
    missingLabelsPl: missing.map((f) => f.labelPl),
  };
}

function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const total = (y * 12 + (m - 1)) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export interface ComputedDeadline {
  readonly dueDate: string;
  readonly kind: DeadlineKind;
  readonly labelPl: string;
  readonly legalBasisPl: string;
  readonly shifted: boolean;
}

/**
 * Deterministyczne liczenie terminu procedury. Data bazowa pochodzi od
 * użytkownika (zdarzenie/doręczenie/złożenie); termin ustawowy
 * przesuwa się na dzień roboczy. Brak poprawnej daty = jawny null.
 */
export function computeProcedureDeadline(
  procedure: Procedure,
  baseDate: string,
): ComputedDeadline | null {
  const spec = procedure.deadline;
  if (!spec || !isValidDate(baseDate)) return null;
  let due = baseDate;
  if (spec.days) due = addDays(due, spec.days);
  if (spec.months) due = addMonths(due, spec.months);
  const shiftedDue = spec.shiftToWorkingDay ? adjustDueDate(due) : due;
  return {
    dueDate: shiftedDue,
    kind: spec.kind,
    labelPl: spec.labelPl,
    legalBasisPl: procedure.legalBasisPl,
    shifted: shiftedDue !== due,
  };
}

/** Zmienne {{klucz}} w szablonie własnym użytkownika. */
export function extractVariables(body: string): string[] {
  const found = new Set<string>();
  for (const match of body.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)) {
    found.add(match[1]);
  }
  return [...found].sort();
}

export function renderTemplate(
  body: string,
  data: Readonly<Record<string, string>>,
): { text: string; missing: string[] } {
  const missing: string[] = [];
  const text = body.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    const value = (data[key] ?? "").trim();
    if (!value) {
      missing.push(key);
      return `{{${key}}}`;
    }
    return value;
  });
  return { text, missing: [...new Set(missing)] };
}

export interface GeneratedLetter {
  readonly subject: string;
  readonly body: string;
  readonly recipient: string;
  readonly envelopePl: string;
  readonly disclaimerPl: string;
}

export const LETTER_DISCLAIMER_PL =
  "Projekt pisma przygotowany w SALDO na podstawie podanych danych. Nie jest poradą prawną ani reprezentacją; przed wysyłką sprawdź treść, termin i pouczenie w dokumentach źródłowych. W sprawach o dużej stawce rozważ pomoc adwokata lub radcy prawnego.";

/** Generowanie pisma z procedury i danych kreatora (profil + sprawa). */
export function generateLetter(
  procedure: Procedure,
  data: Readonly<Record<string, string>>,
  today: string,
): GeneratedLetter {
  const sender = (data.senderName ?? "").trim();
  const senderAddress = (data.senderAddress ?? "").trim();
  const recipient = (data.recipient ?? "").trim() || procedure.institutionPl;
  const lines: string[] = [];
  if (sender) lines.push(sender);
  if (senderAddress) lines.push(senderAddress);
  lines.push("", `Data: ${today}`, "", recipient, "", procedure.titlePl.toUpperCase(), "");
  lines.push(procedure.letterIntroPl, "");
  if ((data.decisionRef ?? "").trim()) lines.push(`Dotyczy: ${data.decisionRef.trim()}`, "");
  if ((data.product ?? "").trim()) lines.push(`Dotyczy: ${data.product.trim()}`, "");
  if ((data.policy ?? "").trim()) lines.push(`Dotyczy: ${data.policy.trim()}`, "");
  if ((data.eventDate ?? "").trim()) lines.push(`Data zdarzenia/doręczenia: ${data.eventDate.trim()}`, "");
  if ((data.amount ?? "").trim()) lines.push(`Kwota: ${data.amount.trim()} zł`, "");
  lines.push("Stan faktyczny:", (data.facts ?? "").trim() || "—", "");
  lines.push("Żądanie:", (data.demand ?? "").trim() || procedure.demandPl, "");
  lines.push(`Podstawa prawna: ${procedure.legalBasisPl}`, "");
  if ((data.bankAccount ?? "").trim()) {
    lines.push(`Zwrot proszę kierować na rachunek: ${data.bankAccount.trim()}`, "");
  }
  lines.push("Załączniki:", ...(procedure.documentsPl.length
    ? procedure.documentsPl.map((d) => `- ${d}`)
    : ["- brak"]), "");
  lines.push("Z poważaniem,", sender || "(podpis)", "", LETTER_DISCLAIMER_PL);
  return {
    subject: procedure.titlePl,
    body: lines.join("\n"),
    recipient,
    envelopePl: `Koperta: nadawca ${sender || "—"}${senderAddress ? `, ${senderAddress}` : ""}; adresat ${recipient}. Kanał oficjalny: ${procedure.channelPl}`,
    disclaimerPl: LETTER_DISCLAIMER_PL,
  };
}

export interface DecisionAnalysis {
  readonly organ: string | null;
  readonly reference: string | null;
  readonly decisionDate: string | null;
  readonly instructionPl: string | null;
  readonly appealDays: number | null;
  readonly evidence: readonly string[];
  readonly deadline: {
    readonly dueDate: string;
    readonly kind: DeadlineKind;
    readonly confirmed: boolean;
    readonly labelPl: string;
  } | null;
  readonly suggestedProcedureId: string;
}

/**
 * Analiza decyzji administracyjnej z tekstu dokumentu: organ, znak,
 * data, pouczenie i termin do potwierdzenia. Termin jest ustawowy
 * tylko przy potwierdzonej dacie doręczenia; inaczej przewidywany.
 */
export function analyzeAdminDecision(
  text: string,
  deliveryDate: string | null,
  deliveryConfirmed: boolean,
): DecisionAnalysis {
  const lower = text.toLowerCase();
  const evidence: string[] = [];
  let organ: string | null = null;
  const organPatterns: readonly (readonly [RegExp, string])[] = [
    [/samorządowe kolegium odwoławcze/i, "Samorządowe Kolegium Odwoławcze"],
    [/wojewoda/i, "Wojewoda"],
    [/prezydent miasta/i, "Prezydent miasta"],
    [/burmistrz/i, "Burmistrz"],
    [/wójt/i, "Wójt"],
    [/starosta/i, "Starosta"],
    [/urząd gminy/i, "Urząd gminy"],
    [/urząd miasta/i, "Urząd miasta"],
    [/zakład ubezpieczeń społecznych|\bzus\b/i, "Zakład Ubezpieczeń Społecznych"],
    [/urząd skarbowy/i, "Urząd Skarbowy"],
  ];
  for (const [pattern, label] of organPatterns) {
    if (pattern.test(text)) { organ = label; evidence.push(label); break; }
  }
  const refMatch = text.match(/znak[:\s]*([A-Za-z0-9.\-/]+)/i);
  const reference = refMatch ? refMatch[1].replace(/[.,;]+$/, "") : null;
  if (reference) evidence.push(`znak: ${reference}`);
  const dates = detectDates(text);
  const decisionDate = dates[0] ?? null;
  if (decisionDate) evidence.push(`data w dokumencie: ${decisionDate}`);

  let appealDays: number | null = null;
  let instructionPl: string | null = null;
  if (/skarg\w* do (wojewódzkiego )?sądu administracyjnego/.test(lower)) {
    appealDays = 30;
    instructionPl = "Pouczenie wskazuje skargę do sądu administracyjnego (30 dni od doręczenia, art. 53 PPSA).";
    evidence.push("pouczenie: skarga do WSA");
  } else if (/odwołani/.test(lower)) {
    appealDays = 14;
    instructionPl = "Pouczenie wskazuje odwołanie (14 dni od doręczenia, art. 129 KPA).";
    evidence.push("pouczenie: odwołanie");
  } else if (/decyzj/.test(lower)) {
    appealDays = 14;
    instructionPl = "Dokument wygląda na decyzję; co do zasady odwołanie w 14 dni od doręczenia (art. 129 KPA) — sprawdź pouczenie w decyzji.";
    evidence.push("decyzja bez wykrytego pouczenia");
  }

  let deadline: DecisionAnalysis["deadline"] = null;
  if (appealDays && deliveryDate && isValidDate(deliveryDate)) {
    const raw = addDays(deliveryDate, appealDays);
    deadline = {
      dueDate: adjustDueDate(raw),
      kind: deliveryConfirmed ? "statutory" : "predicted",
      confirmed: deliveryConfirmed,
      labelPl: appealDays === 30
        ? "Termin na skargę do WSA (30 dni od doręczenia)"
        : "Termin na odwołanie od decyzji (14 dni od doręczenia)",
    };
  }
  return {
    organ,
    reference,
    decisionDate,
    instructionPl,
    appealDays,
    evidence,
    deadline,
    suggestedProcedureId: appealDays === 30 ? "admin-skarga-wsa" : "admin-odwolanie",
  };
}

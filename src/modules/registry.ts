/**
 * Module registry. Status is explicit: a module is "foundation" only when
 * real code exists here, otherwise "planned". The UI must never present a
 * planned module as working.
 */
export type ModuleStatus = "foundation" | "planned";

export interface SaldoModule {
  readonly id: string;
  readonly name: string;
  readonly responsibility: string;
  readonly status: ModuleStatus;
  readonly stage: 1 | 2 | 3 | 4 | 5;
}

export const MODULES: readonly SaldoModule[] = [
  { id: "brain", name: "SALDO BRAIN", responsibility: "Koordynacja inteligencji i priorytetów", status: "planned", stage: 2 },
  { id: "collective", name: "SALDO COLLECTIVE", responsibility: "Koordynacja CEO, krytyka RED TEAM i uczenie na zweryfikowanych doświadczeniach (fundament)", status: "foundation", stage: 3 },
  { id: "digital-twin", name: "SALDO DIGITAL TWIN", responsibility: "Cyfrowy model przedsiębiorstwa z provenance i Health Score", status: "foundation", stage: 2 },
  { id: "future", name: "SALDO FUTURE", responsibility: "Prognoza płynności 90 dni w czterech scenariuszach z jawnymi założeniami", status: "foundation", stage: 2 },
  { id: "strategy", name: "SALDO STRATEGY ENGINE", responsibility: "STRATEGIST: scenariusze what-if z rankingiem, RED TEAM, weryfikacja GUARDIAN i pakiety decyzyjne CEO", status: "foundation", stage: 3 },
  { id: "accounting", name: "SALDO ACCOUNTING", responsibility: "Plan kont, dekretacja z zatwierdzaniem człowieka, księga, rejestry VAT/KPiR, rozrachunki i zamykanie okresów", status: "foundation", stage: 1 },
  { id: "tax", name: "SALDO TAX ENGINE", responsibility: "Wersjonowane reguły podatkowe, kalendarz obowiązków i obliczenia VAT/PIT/CIT/ZUS", status: "foundation", stage: 2 },
  { id: "cfo", name: "SALDO CFO", responsibility: "Agent regułowy: płynność, rosnące koszty, koncentracja kontrahentów", status: "foundation", stage: 2 },
  { id: "documents", name: "SALDO DOCUMENT INTELLIGENCE", responsibility: "Evidence ID, OCR i ekstrakcja faktur z kolejką weryfikacji", status: "foundation", stage: 1 },
  { id: "banking", name: "SALDO BANKING", responsibility: "Rachunki i transakcje read-only: Salt Edge i Kontomatik AIS, wybór dostawcy per połączenie, harmonogram synchronizacji OPERATORA, alerty zgody PSD2 180 dni, webhooki z weryfikacją podpisu, dedupe między źródłami, kategoryzacja regułami uczącymi się z korekt, import wyciągów MT940/CSV; agent BANKING", status: "foundation", stage: 1 },
  { id: "api-fabric", name: "SALDO API FABRIC", responsibility: "Katalog możliwości API i kompozycja planów", status: "planned", stage: 3 },
  { id: "executor", name: "SALDO EXECUTOR", responsibility: "Mandaty właściciela z limitami i kill switchem, pełny protokół PCAFE z kontrolą GUARDIAN i jednorazowym tokenem; płatności wyłącznie jako pakiety do akceptacji człowieka (fundament Etapu IV)", status: "foundation", stage: 4 },
  { id: "guardian", name: "SALDO GUARDIAN", responsibility: "Agent regułowy: niedopasowane transakcje, problematyczne faktury, świeżość integracji", status: "foundation", stage: 2 },
  { id: "memory", name: "SALDO MEMORY", responsibility: "EXPERIENCE & MEMORY ENGINE: pamięć typowana z pochodzeniem, pewnością i weryfikacją, rejestr decyzji z zastąpieniami, wykrywanie konfliktów, skaner sekretów, propozycje uczenia w cyklu PROPOSE→ROLLBACK i Learning Quality Score; wyszukiwanie dokładne i pełnotekstowe, semantyczne po zatwierdzeniu providera embeddingów", status: "foundation", stage: 2 },
  { id: "evolution", name: "SALDO EVOLUTION / LEARNING", responsibility: "Karty skuteczności agentów, sześć pętli sprzężenia (kategoryzacja, dopasowania, ekstrakcja, prognozy, windykacja, oferty), propozycje reguł z progiem dowodów i shadow porównaniem, dryf z alertem, strojenie priorytetów shadow z backtestem; zmiany tylko za decyzją człowieka, wersjonowane i odwracalne; nigdy reguły podatkowe/uprawnienia/kod", status: "foundation", stage: 3 },
  { id: "operator", name: "SALDO OPERATOR", responsibility: "Kolejka bezpiecznych zadań wewnętrznych z harmonogramami, retry i dead-letter (PCAFE-lite); operacje mandatowe wyłącznie przez PCAFE", status: "foundation", stage: 3 },
  { id: "ai-router", name: "SALDO AI ROUTER", responsibility: "Multi-LLM: katalog modeli, polityka danych, budżety i księga użycia", status: "foundation", stage: 1 },
  { id: "ngo", name: "SALDO FOUNDATION", responsibility: "Projekty grantowe, Grant Firewall, darowizny, raporty dla grantodawców i agent NGO", status: "foundation", stage: 2 },
  { id: "reporting", name: "SALDO REPORTING", responsibility: "Raporty finansowe: rachunek wyników, bilans uproszczony, przepływy, struktura kosztów, raport miesięczny autonomiczny", status: "foundation", stage: 2 },
  { id: "scout", name: "SALDO SCOUT", responsibility: "Okazje i sygnały z danych wewnętrznych oraz kursy NBP z oficjalnego źródła; rejestr źródeł zewnętrznych ze statusem", status: "foundation", stage: 3 },
  { id: "legal", name: "SALDO LEGAL", responsibility: "Kalendarz compliance z podstawą prawną, rejestr zmian prawnych ze źródłami, flagi ryzyka umów — informacyjnie, nie porada prawna", status: "foundation", stage: 3 },
  { id: "fixed-assets", name: "SALDO FIXED ASSETS", responsibility: "Ewidencja środków trwałych i WNiP, amortyzacja podatkowa i bilansowa, OT/LT, inwentaryzacja, odpisy w Tax Engine i KPiR", status: "foundation", stage: 2 },
  { id: "payroll", name: "SALDO HR / PAYROLL", responsibility: "Kadry i płace: pracownicy z szyfrowanym PESEL/IBAN, umowy o pracę/zlecenia/o dzieło, deterministyczne listy płac ZUS/PIT, paski, dekretacja i dane do DRA/PIT-4R/PIT-11 bez wysyłki deklaracji", status: "foundation", stage: 2 },
  { id: "financial-statements", name: "SALDO FINANCIAL STATEMENTS", responsibility: "Sprawozdania finansowe mikro/mała/inna/NGO z ksiąg: bilans, RZiS porównawczy i kalkulacyjny, informacja dodatkowa, zmiany w kapitale, przepływy, kontrole, zamknięcie roku, XML strukturalny MF, zatwierdzenie owner+MFA; podpis i KRS poza systemem", status: "foundation", stage: 2 },
  { id: "annual-tax-returns", name: "SALDO ANNUAL TAX RETURNS", responsibility: "CIT-8 z ksiąg z korektami NKUP, dochodami zwolnionymi i CIT-8/O oraz PIT-36/PIT-36L/PIT-28 dla JDG: rejestr strat 5 lat/50%, zaliczki, kontrole kompletności, XML e-Deklaracji strukturalny, zatwierdzenie owner+MFA; podpis i wysyłka poza systemem", status: "foundation", stage: 2 },
  { id: "inventory", name: "SALDO INVENTORY", responsibility: "Magazyn: produkty, magazyny, dokumenty PZ/WZ/RW/PW/MM i korekty inwentaryzacyjne, wycena FIFO/średnia ważona, COGS propozycją dekretacji, zamówienia i faktury zaliczkowe ZAL/ROZ z korektami KOR_ZAL/KOR_ROZ, alerty niskiego stanu SCOUT", status: "foundation", stage: 2 },
  { id: "ecommerce", name: "SALDO E-COMMERCE", responsibility: "Integracje Allegro/Shopify/WooCommerce: import zamówień z deduplikacją, faktury B2B/B2C, WZ i COGS, prowizje i rozliczenie wypłat, synchronizacja stanów, webhooki z podpisem, OSS/WSTO z progiem 42 000 zł i danymi do VIU-DO; bez poświadczeń status jawnie nieskonfigurowany", status: "foundation", stage: 2 },
  { id: "crm", name: "SALDO CRM", responsibility: "Kartoteka kontrahentów z kontaktami, adresami i rachunkami, weryfikacja biała lista VAT/VIES/GUS BIR/KRS z dowodem zapytania, deterministyczny scoring płatniczy, limity kredytowe, notatki/zadania/przypomnienia, oś czasu i pipeline ofert; bez klucza GUS status jawnie nieskonfigurowany", status: "foundation", stage: 2 },
  { id: "collections", name: "SALDO COLLECTIONS", responsibility: "Windykacja i przypomnienia: sekwencje per organizacja/kontrahent z eskalacją tonu, dziennik wysyłek, odsetki ustawowe i handlowe ze stawek obwieszczeń, rekompensata 40/70/100 EUR, noty odsetkowe z Evidence ID, alokacja wpłat częściowych, obietnice, spory, plany ratalne, wezwania przedsądowe, pakiety eskalacji i ulga na złe długi VAT; automatyczna wysyłka wyłącznie mandatem PCAFE", status: "foundation", stage: 2 },
  { id: "sales", name: "SALDO SALES", responsibility: "Oferty OFE z rabatami, cennikami segmentowymi i promocyjnymi, strażnikiem marży, publicznym linkiem akceptacji z dowodem i wersjonowaniem; zamówienia sprzedaży z rezerwacją stanu, realizacją częściową WZ, fakturą częściową i ZAL/ROZ, backlogiem i analityką konwersji", status: "foundation", stage: 2 },
  { id: "pwa", name: "SALDO PWA / ACCESSIBILITY", responsibility: "Aplikacja instalowalna PWA z service workerem przechowującym wyłącznie powłokę i statyki (dane finansowe nigdy), ekranem offline, kolejką bezpiecznych notatek, Web Push VAPID za zgodą urządzenia oraz dostępnością WCAG 2.2 AA: motywy jasny/ciemny/wysoki kontrast, fokus, klawiatura, cele dotykowe", status: "foundation", stage: 1 },
  { id: "cases", name: "SALDO CASES", responsibility: "Sprawy obywatela i firmy prowadzone do końca: instytucja, kategoria, plan działań, terminy typowane (ustawowy/urzędowy/umowny/wewnętrzny/przewidywany), historia decyzji, dokumenty Evidence ID, zatrzymanie automatyzacji; klasyfikacja dokumentu deterministyczna z dowodami; rejestr 30 procedur ze źródłem prawnym, kreator sprawy i pisma, analiza decyzji, szablony własne z wersjonowaniem", status: "foundation", stage: 2 },
  { id: "personal-tax", name: "SALDO PERSONAL PIT", responsibility: "PIT osoby prywatnej: PIT-37/36/38/39, PIT-11 wielu płatników, ulgi ze źródłem prawnym, małżonkowie i samotny rodzic, korekty, pisma do urzędu skarbowego jako sprawy; złożenie Twój e-PIT/e-Deklaracje z rzeczywistym UPO", status: "foundation", stage: 2 },
  { id: "personal-zus", name: "SALDO PERSONAL ZUS", responsibility: "ZUS obywatela: historia ubezpieczenia z dokumentów użytkownika, luki i brakujące dokumenty, kalkulator emerytury z kapitałem początkowym, subkontem, waloryzacją scenariuszową i dzielnikiem GUS 2026, świadczenia chorobowe/macierzyńskie/opiekuńcze/800+/renta, wnioski EMP/ERN/ZAS-53/ZAM/Z-15 i odwołanie od decyzji jako sprawy z terminem ustawowym; eZUS bez publicznego API, szacunki oznaczone jako szacunki", status: "foundation", stage: 2 },
  { id: "mailbox", name: "SALDO MAILBOX", responsibility: "Centralna skrzynka korespondencji z rejestrem operacji wysyłki: e-mail SMTP z messageId, e-Doręczenia i Poczta Polska jako przygotowany dokument i oficjalna ścieżka do czasu umowy, nadanie ręczne tylko z dowodem; ALERT ENGINE terminów in-app/e-mail/push", status: "foundation", stage: 2 },
  { id: "audit", name: "SALDO AUDIT", responsibility: "Niezmienny ślad operacji z łańcuchem hashy", status: "foundation", stage: 1 },
];

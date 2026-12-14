# Mapa etapów

## Etap I — SALDO FOUNDATION (bieżący)

- [x] Rdzeń domenowy: pieniądze, cennik PRO, role/uprawnienia
- [x] Walidacja podwójnego zapisu z wymogiem dowodów i otwartych okresów
- [x] Audyt append-only z łańcuchem hashy
- [x] Schemat bazy danych (organizacje, członkostwa, dokumenty, księgi, audyt)
- [x] Pulpit ze stanem pustym (bez fikcyjnych danych) i endpoint health
- [x] Uwierzytelnianie: rejestracja, logowanie, sesje (hash tokenu w bazie),
      hasła scrypt, weryfikacja TOTP MFA przy logowaniu
- [x] Tworzenie organizacji (JDG/spółka/NGO, walidacja NIP, reżim podatkowy,
      membership owner i wpis audytu w jednej transakcji)
- [x] Włączenie MFA przez użytkownika (enrollment TOTP z QR lokalnie,
      kody odzyskiwania, polityka MFA organizacji z okresem łaski)
- [x] Weryfikacja adresu email i reset hasła (tokeny hashowane,
      anty-enumeracja, unieważnianie sesji)
- [x] Zaproszenia do organizacji i zarządzanie członkami (role,
      ochrona ostatniego właściciela, mechanizm limitu miejsc)
- [x] Dokumenty: przyjęcie (PDF/JPEG/PNG/WebP/XML, typ po magic bytes,
      limit 25 MB), Evidence ID, deduplikacja po SHA-256 w organizacji,
      magazyn lokalny za interfejsem DocumentStorage, wpis audytu
- [x] OCR i ekstrakcja faktur zakupowych: warstwa tekstowa PDF lokalnie
      (unpdf), skany/zdjęcia przez zatwierdzonego dostawcę OCR/wizji
      (polityka confidential-financial), pola z confidence i fragmentami
      źródłowymi, kolejka weryfikacji, potwierdzenie do
      purchase_invoice_data, wykrywanie duplikatów; szczegóły w
      docs/DOCUMENT_INTELLIGENCE.md
- [ ] Klasyfikacja rodzaju dokumentu (paragony, umowy), ekstrakcja pozycji
- [ ] Magazyn S3-compatible, skan antywirusowy, polityki retencji dokumentów
- [x] Adapter KSeF 2.0 — odczyt: uwierzytelnienie tokenem (challenge,
      RSA-OAEP, redeem), token szyfrowany AES-256-GCM, synchronizacja faktur
      zakupowych do pipeline'u dokumentów (idempotencja po numerze KSeF),
      ekran podłączenia; źródła i limity w docs/KSEF.md
- [x] KSeF: wysyłka faktur sprzedażowych FA(3) w sesji interaktywnej
      (AES-256-CBC, klucz RSA-OAEP), status i UPO do pipeline'u dokumentów,
      idempotencja i uzgadnianie niejednoznacznych wyników, ekran faktur;
      szczegóły w docs/KSEF.md
- [x] KSeF: korekty faktur podstawowych (KOR, migracja 0012,
      docs/KSEF_CORRECTIONS.md): różnice ze znakiem, StanPrzed, łańcuch
      korekt, ścieżka poza KSeF, korekty zakupowe z kolejką
      potwierdzenia, rozliczenie VAT art. 29a/86 w Tax Engine,
      rejestrach, JPK i dekretacji, akcja mandatowa send-correction-ksef
- [x] Środki trwałe i amortyzacja (migracja 0013, docs/FIXED_ASSETS.md):
      ewidencja z OT/LT i Evidence ID, przyjęcie z faktury zakupowej,
      plan podatkowy (Wykaz KŚT seed, liniowa/degresywna/indywidualna/
      jednorazowa do 10 000 zł, de minimis 50 000 euro, fabrycznie nowe
      100 000 zł) i bilansowy osobno, ulepszenia, zawieszenie,
      likwidacja/sprzedaż z wynikiem, inwentaryzacja z protokołem,
      propozycje dekretacji, zadanie OPERATORA, koszt w Tax Engine
      PIT/CIT i KPiR, bilans/twin, ustalenia ACCOUNTANT, UI /assets PL/EN
- [x] Kadry i płace (migracja 0014, docs/PAYROLL.md): pracownicy
      z szyfrowanym PESEL/IBAN i maskami, umowy o pracę/zlecenia/o dzieło
      (B2B poza płacami), nieobecności uproszczone, deterministyczne
      listy płac ZUS/PIT 2025/2026 ze źródłami, paski, dekretacja,
      zobowiązania DRA/PIT płatnika i PIT-4R/PIT-11 w kalendarzu,
      twin/prognoza/raporty, agent HR/PAYROLL (kolektyw 14 agentów),
      UI /payroll PL/EN; bez wysyłki deklaracji i przelewów
- [x] OpenAPI i API publiczne (migracja 0015, docs/API.md): klucze API
      ze zakresami (wrażliwe payroll/billing/autonomy niedostępne),
      tworzenie owner/admin + MFA, sekret raz/hash, wygaśnięcie,
      odwołanie, IP allowlista, rate limit per klucz; /api/v1 (twin,
      dokumenty, faktury-szkice, raport, ustalenia, księgowość,
      integracje) z paginacją kursorową, ETag i Idempotency-Key;
      OpenAPI 3.1 z definicji tras + /developers PL/EN; webhooki
      wychodzące HMAC z retry/dead-letter i ochroną SSRF; UI
      /settings/api PL/EN
- [x] Sprawozdania finansowe (migracja 0016,
      docs/FINANCIAL_STATEMENTS.md): warianty mikro/mała/inna/NGO wg
      załączników 4/5/1/6 i progów art. 3 z ostrzeżeniem, mapowanie kont
      z nadpisaniami, dane porównawcze, bilans/RZiS (porównawczy
      i kalkulacyjny), informacja dodatkowa z danymi SALDO i polami
      ręcznymi, zmiany w kapitale i przepływy pośrednie, kontrole
      blokujące, zamknięcie roku 860/820 + bilans otwarcia, XML
      strukturalny MF/HTML/CSV, draft/approved/filed z zatwierdzeniem
      owner+MFA i korektami-wersjami, JDG bez atrapy, ACCOUNTANT/LEGAL
      i briefing, UI /statements PL/EN; bez podpisu i wysyłki KRS,
      XML bez walidacji XSD
- [x] Deklaracje roczne CIT-8/PIT (migracja 0017,
      docs/ANNUAL_TAX_RETURNS.md): CIT-8 z ksiąg z korektami NKUP
      i dochodami zwolnionymi z uzasadnieniem/dowodem, CIT-8/O dane,
      rejestr strat 5 lat/50%/jednorazowo 5 mln zł, stawka 9/19%
      z weryfikacją małego podatnika, zaliczki z kalendarza/korekt;
      PIT-36/PIT-36L/PIT-28 JDG z ZUS, ulgami PIT/O i PIT/B, ryczałt
      per stawka; kontrole (okresy, sprawozdanie, zaliczki, straty
      wygasające), XML e-Deklaracji strukturalny/HTML,
      draft/approved/filed owner+MFA, korekty-wersje, UPO ręczne,
      agent TAX i briefing, UI /taxes/annual PL/EN; bez wysyłki
      e-Deklaracji, XML bez walidacji XSD, wspólne rozliczenie
      małżonków poza zakresem
- [x] Magazyn i faktury zaliczkowe (migracja 0018,
      docs/INVENTORY_ADVANCES.md): produkty/SKU/GTU, magazyny,
      dokumenty PZ/WZ/RW/PW/MM i korekty inwentaryzacyjne, wycena
      FIFO/średnia ważona per organizacja, blokada stanu ujemnego,
      COGS propozycją dekretacji, PZ z faktury zakupowej, WZ do
      faktury (też automatyczne po KSeF), zamówienia, ZAL/ROZ FA(3)
      z Zamowienie/FakturaZaliczkowa i wysyłką KSeF, korekty
      KOR_ZAL/KOR_ROZ, VAT okresów bez podwójnego liczenia
      w rejestrach/JPK, konta 241/242/300/731, alerty niskiego stanu
      SCOUT, zapasy w bilansie/twinie, UI /inventory PL/EN, import
      produktów CSV; bez ZaliczkaCzesciowa (ten sam miesiąc / wiele
      zaliczek na jednej ZAL), XML bez walidacji XSD
- [x] Integracja e-commerce (migracja 0019, docs/ECOMMERCE.md):
      połączenia Allegro/Shopify/WooCommerce z szyfrowanymi
      poświadczeniami i jawnym statusem bez kluczy, import zamówień
      z deduplikacją po zewnętrznym ID, faktura B2B/B2C (paragon /
      faktura na żądanie), WZ i COGS z magazynu, prowizja kosztem
      z dokumentem, rozliczenie wypłat propozycjami, webhooki HMAC
      Shopify/Woo + polling (Allegro dziennik zdarzeń), synchronizacja
      stanów kolejką OPERATOR z idempotencją i konfliktami, OSS/WSTO:
      próg 42 000 zł, rejestr stawek UE ze źródłem i datą, ewidencja
      i dane VIU-DO, WSTO_EE tylko poniżej progu, OSS poza JPK_V7;
      bez żywych kont platform (właściciel), odświeżanie OAuth Allegro
      i prowizje z Billing API poza zakresem
- [x] CRM i kontrahenci (migracja 0020, docs/CRM_COUNTERPARTIES.md):
      kartoteka z kontaktami/adresami/rachunkami, dedupe po NIP/VAT UE
      i scalanie, import CSV, auto-karty z faktur/zamówień, weryfikacja
      biała lista VAT MF (host wykazpodatnikowvat od 15.10.2026, limity
      100/5000) z requestId i check rachunku, VIES z numerem
      konsultacji (MS_UNAVAILABLE ≠ nieważny), GUS BIR za kluczem
      (bez klucza not_configured), KRS API, cache 24 h i alert zmiany
      statusu, scoring płatniczy DSO/opóźnienia/koncentracja, limit
      kredytowy warn/block przy fakturze, notatki/zadania/oś czasu,
      pipeline ofert, ustalenia GUARDIAN/SCOUT, UI /crm PL/EN;
      kampanie i plik płaski MF poza zakresem
- [x] NIP → GUS REGON i weryfikacja łączona (migracja 0046,
      docs/NIP_GUS_VERIFICATION.md): pełny raport BIR (prawna/CEIDG/
      rolnicza/pozostała) + PKD przeważające, sesja BIR buforowana
      z jednokrotnym odnowieniem, kolejka pod limity GUS, środowisko
      testowe GUS_BIR_ENV=test zweryfikowane na żywo 2026-12-14;
      pobieranie po NIP w CRM, onboardingu, ustawieniach organizacji
      i fakturze — podgląd różnic, zapis tylko po akceptacji, historia
      pobrań ze źródłem i datą; weryfikacja łączona REGON + biała
      lista + VIES + KRS + CEIDG: wynik per rejestr, zgodność
      nazw/adresów między rejestrami, kompletność, alerty GUARDIAN
      (wykreślenie z VAT, rachunek spoza białej listy)
- [x] Windykacja i przypomnienia (migracja 0021, docs/COLLECTIONS.md):
      sekwencje per organizacja/kontrahent (przed terminem, w dniu, po
      terminie, eskalacja tonu), szablony PL/EN, skan OPERATOR tworzy
      wyłącznie operacje PCAFE (mandat/człowiek), zatrzymanie po
      płatności/obietnicy/sporze, dziennik wysyłek, odsetki handlowe
      NBP+10/+8 pp i ustawowe NBP+5,5 pp ze stawek obwieszczeń do
      2026-12-31 (brak = jawna blokada), rekompensata 40/70/100 EUR
      kursem NBP z miesiąca poprzedzającego wymagalność, noty
      odsetkowe z Evidence ID i propozycją Wn 200/Ma 750, alokacja
      wpłat koszty/odsetki/kapitał konfigurowalna, obietnice
      kept/broken, spory/wstrzymania, plany ratalne, wezwanie
      przedsądowe HTML/PDF, pakiet eskalacji PCAFE, ulga na złe długi
      art. 89a (90 dni, dane do korekty JPK), aging/skuteczność/DSO,
      ustalenia CFO/GUARDIAN i briefing, UI /collections PL/EN;
      SMS/push, e-Sąd i natywny PDF poza zakresem
- [x] Oferty i zamówienia sprzedaży (migracja 0022,
      docs/SALES_OFFERS.md): oferty OFE z rabatami pozycyjnymi
      i całościowymi (alokacja największych reszt), waluty PLN/EUR/USD,
      ważność i warunki płatności/dostawy, statusy
      draft/sent/viewed/accepted/rejected/expired, HTML do druku
      z brandingiem, wysyłka e-mail (bez SMTP jawny status) i publiczny
      link akceptacji z hashem tokenu, wygaśnięciem i dowodem
      czas/IP/dane, wersjonowanie po wysyłce ze snapshotem
      i unieważnieniem linku, przypomnienia o wygasaniu; cenniki
      segmentowe/promocyjne z progami ilościowymi i deterministycznym
      rozstrzyganiem ceny, strażnik marży warn/block od kosztu
      magazynowego; zamówienia na istniejących ZAM: konwersja
      z oferty idempotentna, rezerwacja stanu (dostępne = stan −
      rezerwacje, brak = 409 albo jawna częściowa), częściowe WZ
      z COGS, faktura częściowa i ZAL/ROZ, backlog i terminowość,
      powiązanie pipeline CRM; analityka konwersji/średniej
      wartości/czasu akceptacji/powodów utraty, ustalenia SCOUT
      i briefing, UI /sales i /offer PL/EN; natywny PDF, podpis
      kwalifikowany akceptacji i automatyczny scheduler przypomnień
      poza zakresem
- [x] PWA i dostępność WCAG 2.2 AA (migracja 0023,
      docs/PWA_ACCESSIBILITY.md): manifest z ikonami generowanymi
      i maskable, własny service worker (powłoka/statyki cache,
      /api/* zawsze network-only, ekran offline, aktualizacja za
      zgodą), kolejka offline bezpiecznych notatek z idempotencją
      i jawnym konfliktem, Web Push VAPID + aes128gcm bez zależności
      (briefing i krytyczne alerty; bez kluczy jawnie
      nieskonfigurowane), motywy system/jasny/ciemny/wysoki kontrast,
      skip link, fokus 3px, cele dotykowe 44px, reduced motion,
      forced colors, testy kontrastu palety i audyt statyczny
      npm run a11y:audit; axe/czytnik ekranu na stagingu poza zakresem
- [ ] KSeF: sesje wsadowe, korekta zbiorcza, załączniki, tryb
      offline24/awaryjny, harmonogram synchronizacji
- [x] Adapter bankowy w trybie odczytu: Salt Edge AIS v6 za interfejsem
      BankingProvider (zgoda przez redirect, rachunki/salda/transakcje),
      import wyciągów MT940/CSV przez pipeline dokumentów, kategoryzacja
      regułami, dopasowania transakcji do faktur z potwierdzeniem
      użytkownika, ekran bankowości; wybór dostawcy i źródła w
      docs/BANKING.md
- [x] Bankowość rozbudowana i samouczenie (migracja 0024,
      docs/BANKING_LEARNING.md): drugi adapter Kontomatik AIS za wspólnym
      interfejsem (SignIn Redirection, Multiple Access 180 dni, limit
      4/dobę), wybór dostawcy per połączenie, harmonogram synchronizacji
      OPERATORA, alerty zgody PSD2 (30/14/3 dni), webhooki Salt Edge
      z obowiązkową weryfikacją podpisu, dedupe transakcji między
      dostawcami i importem wyciągów, saldo z datą/źródłem i wykrywanie
      rachunków walutowych, kategoryzacja regułami uczącymi się z korekt
      (jawne, usuwalne, shadow), agent BANKING (15.) z anomaliami
      deterministycznymi i akcją mandatową confirm-bank-match, sześć pętli
      sprzężenia LEARNING z propozycjami reguł (próg dowodów, shadow,
      akceptacja człowieka) i alertami dryfu, UI /banking i /learning
      PL/EN; konta/umowy dostawców po stronie właściciela, płatności
      nadal poza zakresem bez licencji
- [x] AI Router: klient OpenAI-compatible (OpenRouter, Gemini, Groq,
      Mistral, Cerebras, Cloudflare), dynamiczny katalog modeli z cenami,
      deterministyczny wybór najtańszego modelu, polityka danych (poufne
      finansowe nigdy do free/niezatwierdzonych), budżety i księga użycia
      w mikro-USD, cache niepoufnej klasyfikacji, ekran /ai; research
      i źródła w docs/AI_ROUTER.md

**Etap I jest kompletny i przetestowany integracyjnie na żywej bazie
PostgreSQL** (2026-12-12): schemat zastosowany od zera, scenariusz
rejestracja → organizacja → dokument → faktura → import wyciągu →
dopasowanie → statusy integracji → granica tenanta → wylogowanie/logowanie
przechodzi w całości (`npm run test:integration`, opis w
docs/INTEGRATION_TEST.md). Zastrzeżenie: integracje zewnętrzne (KSeF,
Salt Edge, dostawcy AI) nadal nie przeszły testu end-to-end z prawdziwymi
poświadczeniami — w teście integracyjnym sprawdzane są ich uczciwe stany
„niepołączony/nieskonfigurowany”.

## Etap II — SALDO INTELLIGENCE (w toku)

- [x] Digital Twin: agregacja z provenance, należności z wiekowaniem,
      szacowany VAT okresu, snapshoty, Company Health Score (formuła jawna)
- [x] Future Engine: prognoza płynności 90 dni, 4 scenariusze z założeniami,
      wykrywanie obciążeń cyklicznych, historyczne opóźnienia kontrahentów
- [x] Agenci regułowi CFO/FUTURE/TAX/GUARDIAN/ACCOUNTANT/NGO: ustalenia z dowodami,
      deduplikacja, opcjonalne wyjaśnienia AI (verified:false);
      agenci nie wykonują operacji finansowych
- [x] Pamięć doświadczeń agentów (collective learning, fundament):
      zweryfikowane doświadczenia z decyzji użytkownika, korekt
      ekstrakcji, kalibracji prognoz i wyników podatkowych; wpływ tylko
      na priorytet ustaleń w jawnych granicach (±15 pkt, critical nigdy
      nieobniżane), mierniki skuteczności, ekran /agents/memory;
      szczegóły w docs/COLLECTIVE_LEARNING.md
- [ ] Collective: embeddingi/Qdrant, tryb shadow i API Composer (Etap III);
      wzajemna krytyka decyzji i Strategy Engine dostarczone w fundamencie
      Etapu III poniżej
- [x] Tax Engine z wersjonowanymi regułami ze źródłami prawnymi
      (2025/2026): kalendarz obowiązków z przesunięciami terminów,
      obliczenia VAT (z ekstrakcją FA XML zakupów)/PIT/ryczałt/CIT/ZUS,
      agent TAX, ekran /taxes; szczegóły i research w docs/TAX_ENGINE.md
- [x] Autonomous Daily Briefing: sekcje zmian/przyszłości/działań/uwagi/
      możliwości z twina, prognozy, Tax Engine i agentów; idempotentny per
      dzień i strefę, endpoint cron z sekretem, dostawa in-app i email SMTP,
      ekran /briefing; szczegóły w docs/DAILY_BRIEFING.md
- [x] Księgowość i dekretacja: plan kont (pełny zespoły 0–8 / uproszczony
      JDG), propozycje dekretacji regułami deterministycznymi z uzasadnieniem
      i dowodami, zatwierdzanie przez człowieka, reguły kontrahent → konto
      kosztu, księga z korektami odwracającymi, zamykanie okresów, rejestry
      VAT/KPiR z eksportem CSV, rozrachunki z wiekowaniem, zestawienie
      obrotów i sald, agent ACCOUNTANT; szczegóły w docs/ACCOUNTING.md
- [x] NGO PRO i projekty grantowe: projekty z budżetem i transzami,
      alokacje kosztów z deterministyczną kwalifikowalnością (okres,
      kategoria, potwierdzone źródło, limity źródła i linii), wkład
      własny (środki własne/darowizny/wolontariat), Grant Firewall
      w twinie/prognozie/briefingu (gotówka swobodna vs zastrzeżona),
      rejestr darowizn z jawną alokacją do projektów, raporty dla
      grantodawców CSV/HTML, terminy sprawozdawcze w briefingu, agent
      NGO, ekran /ngo; szczegóły w docs/NGO.md
- [ ] NGO: sprawozdania OPP/KRS, 1,5% podatku, zbiórki publiczne
- [x] Raporty finansowe (Autonomous Reporting): rachunek wyników
      uproszczony z ksiąg (fallback dokumentowy jawnie oznaczony), bilans
      uproszczony z pozycją wyrównującą, przepływy z transakcji, struktura
      kosztów i próg rentowności, DSO/DPO, porównanie okresów, seria
      12-miesięczna, raport miesięczny autonomiczny (cron, idempotentny,
      powiadomienie w briefingu), eksport CSV/HTML, ekran /reports,
      ustalenia CFO o marży/koncentracji/rozjeździe wyniku z gotówką;
      szczegóły w docs/REPORTS.md
- [ ] Push notifications i SMS
- [ ] Wykrywanie anomalii (poza regułami Guardian)

## Etap III — SALDO COLLECTIVE (fundament koordynacji dostarczony)

- [x] CEO i STRATEGIST: scenariusze what-if (ceny, koszty, DSO, bufor,
      tempo dotacji NGO) z założeniami, rankingiem i pewnością danych,
      krytyka RED TEAM z danych i pamięci doświadczeń, weryfikacja pakietu
      GUARDIAN (przeliczenie liczb, Grant Firewall, brak mandatów),
      koordynacja CEO: deduplikacja ustaleń, konflikty z rozstrzygnięciem
      bezpieczeństwa, Top 3 priorytety w briefingu, pakiety decyzyjne
      z decyzją człowieka zasilającą pamięć (strategy_outcome), ekran
      /strategy; szczegóły w docs/COLLECTIVE.md
- [x] SCOUT i LEGAL: sygnały okazji z danych wewnętrznych (rosnący
      i uśpieni kontrahenci, koszty vs przychody, sezonowość, nadwyżka,
      miękka windykacja), kursy NBP tabela A z oficjalnego API (cache,
      odświeżanie na żądanie, jawne błędy), rejestr źródeł zewnętrznych
      (GUS BDL/MF/ZUS zarejestrowane bez pobierania), kalendarz compliance
      per rodzaj organizacji z podstawą prawną (sprawozdania, CIT-8/PIT,
      CRBR, KRS, OPP, KSeF, RODO), rejestr zmian prawnych ze źródłami,
      flagi ryzyka umów z danych w systemie, konflikty CEO SCOUT/FUTURE
      i LEGAL/wzrost, ekran /scout-legal; szczegóły w docs/SCOUT_LEGAL.md
- [x] OPERATOR i LEARNING (kolektyw 14 agentów z HR/PAYROLL): kolejka bezpiecznych
      zadań wewnętrznych z harmonogramami, claimem atomowym, retry
      z backoffem i dead-letter, ślad PCAFE-lite, odrzucanie operacji
      mandatowych; karty skuteczności, wykrywanie dryfu, propozycje
      strojenia priorytetów w trybie shadow z backtestem, decyzja
      człowieka, wersjonowane parametry ±15 pkt z rollbackiem, raport
      tygodniowy w briefingu, ekrany /operator i /learning; szczegóły
      w docs/OPERATOR_LEARNING.md
- [x] BANKING jako osobny agent (15. w kolektywie, migracja 0024):
      wygasające zgody, nieudane synchronizacje, anomalie transakcji,
      rosnące opłaty, nieaktywne rachunki, dopasowania ≥85 do mandatu
- [ ] API ARCHITECT jako osobny agent
- [ ] Negocjacje między agentami LLM, embeddingi/Qdrant, API Composer

## Droga na produkcję

Audyt gotowości produkcyjnej, blokady P0/P1/P2, plan stagingu, pilota
i harmonogram: [docs/PRODUCTION_PLAN.md](PRODUCTION_PLAN.md)
(2026-12-12). Etapy I–III mają fundamenty; przed pierwszym płacącym
klientem zamykamy listę P0 (migracje, wdrożenie, backupy, S3, auth,
bezpieczeństwo, observability, płatności, dokumenty prawne, CI, test
KSeF, scheduler, onboarding).

## Etap IV — SALDO AUTONOMOUS (rozpoczęty: mandaty i PCAFE)

- [x] Mandaty właściciela z MFA: zakres akcji (allow-lista), limity
      pojedynczy/miesięczny z rezerwacją transakcyjną, listy
      kontrahentów, okno godzin Europe/Warsaw, wymagana pewność,
      ważność, wstrzymanie/odwołanie natychmiastowe z anulowaniem
      oczekujących operacji; kill switch organizacji (domyślnie
      wyłączona autonomia) sprawdzany przy planowaniu i wykonaniu
- [x] Pełny protokół PCAFE: plan z uzasadnieniem, pakiet dowodów
      z Evidence ID, symulacja wpływu na twin, kontrola GUARDIAN
      (duplikaty, podmiot wykonany, Grant Firewall, integracje),
      akceptacja automatyczna tylko w mandacie albo człowieka,
      wykonanie OPERATORA z jednorazowym tokenem (TTL 5 min, hash
      pakietu), ewaluacja rezultatu w źródle, nieudana ewaluacja
      wstrzymuje mandat z alertem, doświadczenie pcafe_outcome
- [x] Akcje: księgowanie propozycji w mandacie, wysyłka faktury do
      KSeF w mandacie, przypomnienie o należności e-mailem tylko
      z mandatem i SMTP, pakiet płatności wyłącznie do akceptacji
      człowieka (IBAN szyfrowany, SALDO nie wykonuje przelewów)
- [x] CEO proponuje operacje księgowania, briefing raportuje
      wykonania, zużycie limitów i alerty, ekran /autonomy, status
      autonomii w Intelligence Status; szczegóły
      w docs/AUTONOMY_PCAFE.md
- [ ] Prawdziwe płatności bankowe (licencjonowany dostawca, ocena
      prawna), mandaty 4-eyes, automatyczne uzgadnianie
      i interwencje zapobiegawcze poza powyższymi akcjami

## Etap V — SALDO GLOBAL

Kolejne państwa UE, waluty, lokalne systemy podatkowe, więksi klienci.

Rozpoczęty: i18n EN i wielowalutowość (migracja 0010, szczegóły
w docs/I18N_CURRENCIES.md).

- [x] Framework i18n: typowane słowniki PL/EN (brak klucza = błąd
      kompilacji), wykrywanie preferencja użytkownika > cookie >
      Accept-Language > PL, przełącznik języka, formatowanie Intl,
      pluralizacja; rdzeń UI przetłumaczony (pulpit/nawigacja, auth;
      częściowo billing, onboarding, ustawienia), błędy API rdzenia
      z kodem i językiem, e-maile transakcyjne PL/EN; pokrycie ekranów
      raportowane uczciwie w docs (3/32 w pełni, 6/32 częściowo)
- [x] Waluty PLN/EUR/USD: faktury sprzedażowe i zakupowe w walucie
      z kursem NBP tabela A wg art. 31a ustawy o VAT, przeliczenie PLN
      dla VAT/księgowości, brak kursu = jawny błąd/brak wyceny,
      zrealizowane różnice kursowe z propozycją dekretacji, raporty
      z sekcją ekspozycji walutowej, twin gotówka per waluta
      z ekwiwalentem PLN i datą kursu
- [x] Organizacja: waluta bazowa (domyślnie PLN, zmiana tylko przed
      pierwszą transakcją), język organizacji dla dokumentów/briefingu
- [x] Generowanie JPK_V7M(3)/JPK_V7K(3) (migracja 0011, docs/JPK_V7.md):
      ewidencja z NrKSeF/OFF/BFK/DI, GTU, procedury, deklaracja
      VAT-7(23)/VAT-7K(17), walidacja kompletności, korekty, historia
      z Evidence ID, ręczne oznaczenie złożenia + UPO; bez udawania
      wysyłki do MF, walidacja strukturalna (nie XSD)
- [ ] Tłumaczenie pozostałych ekranów, walidacja FA(3) walutowego
      wobec XSD/KSeF test, różnice kursowe płatności PLN, raport
      w całości w walucie bazowej innej niż PLN, kolejne państwa UE
      i lokalne systemy podatkowe


## MASTER AUDIT & TRANSFORMATION (2026-12-14)

- [x] Etap A: audyt kodu i macierz integracji (`docs/MASTER_AUDIT.md`)
- [x] Etap B: plan transformacji P0/P1/P2 (`docs/TRANSFORMATION_PLAN.md`)
- [x] Etap D: cennik brutto (zastąpiony cennikiem 3.0 poniżej);
      snapshot cen subskrypcji chroni historię
- [x] Etap C1 fundament (migracja 0025, `docs/CASES_MAILBOX.md`): konto
      osoby prywatnej, sprawy z terminami typowanymi i planem działań,
      klasyfikacja dokumentu, SALDO MAILBOX z rejestrem operacji wysyłki,
      ALERT ENGINE in-app/e-mail/push, UI `/cases` i `/mailbox` PL/EN
- [x] C2 PIT osoby prywatnej (migracja 0026, `docs/PERSONAL_PIT.md`):
      PIT-37/36/38/39, PIT-11 wielu płatników, ulgi, małżonkowie,
      korekty, pisma do urzędu jako sprawy, kreator `/personal/tax`
- [x] C3 ZUS obywatela (migracja 0027, `docs/PERSONAL_ZUS.md`):
      historia ubezpieczenia z lukami i brakami dokumentów, import
      PIT-11 za zgodą, kalkulator emerytury z dzielnikiem GUS 2026,
      świadczenia i zasiłki, wnioski EMP/ERN/ZAS-53/ZAM/Z-15,
      decyzje z terminem odwołania, ekran `/personal/zus`
- [x] C4 szablony spraw i pism (migracja 0028, `docs/CASE_TEMPLATES.md`):
      rejestr 32 procedur administracja/konsument/mieszkanie/cywilne
      z podstawą prawną, źródłem i datą weryfikacji, kreator sprawy
      z terminem deterministycznym i checklistą, analiza decyzji
      administracyjnej, szablony własne z wersjonowaniem, UI
      `/cases/templates` PL/EN
- [ ] C5 dashboard obywatela
- [ ] e-Doręczenia i Poczta Polska po umowach, IDENTITY, LEGAL
      INTELLIGENCE, CONTRACT+SIGN (AutoSignly), autonomia spraw

## MASTER BUILD PROMPT 3.0 (2026-12-14)

- [x] Etap A pamięć i fundament (migracja 0029,
      `docs/knowledge/`): cennik profili PRIVATE 99 / JDG 149 /
      COMPANY 499 / FOUNDATION 499 zł brutto, EXPERIENCE & MEMORY
      ENGINE z rejestrem decyzji i wykrywaniem konfliktów,
      propozycje uczenia PROPOSE→ROLLBACK, Learning Quality
      Score, UI `/memory` PL/EN, rejestr własności/IP
- [x] Etap B produkt (migracja 0030, `docs/COMMAND_CENTER.md`):
      COMMAND CENTER głównym ekranem po zalogowaniu, rozmowa z
      rozpoznaniem intencji z dowodami i sugestią do zatwierdzenia,
      kolejka zatwierdzeń PCAFE/dekretacji/dopasowań/uczenia,
      dashboardy PRIVATE/JDG/COMPANY/FOUNDATION z przełącznikiem
      profili i izolacją, poziomy autonomii LEVEL 0–5 z kill
      switchem i odwoływaniem mandatów, centrum powiadomień
      (deduplikacja/cooldown/cisza nocna, SMS JustSend od Etapu D)
- [x] Etap C inteligencja (migracja 0031, `docs/SALDO_BRAIN.md`):
      kolektyw 21 agentów z kontraktami walidowanymi przy
      przebiegu, MEMORY/GOVERNMENT/DOCUMENT/PAYMENT/SUPPLIER/GRANT,
      RED TEAM niezależne przeliczenie, GUARDIAN bramki,
      konflikty CEO nowych agentów, kompetencje uczenia
- [x] LEGAL INTELLIGENCE i IDENTITY (migracja 0032,
      `docs/LEGAL_IDENTITY.md`): rejestr aktów ELI API Sejmu i ręczne
      zmiany MF/ZUS/RCL z etapem legislacyjnym (projekt nigdy jako
      obowiązujące prawo), wpływ na profile regułami z dowodami,
      alerty 90/30/7/0 dni, agent LEGAL, profil tożsamości
      (PESEL szyfrowany/maskowany), reprezentacja z KRS, CEIDG za
      tokenem, pełnomocnictwa z blokadą wygasłych, mojeID/mObywatel
      ACCESS_REQUIRES_AGREEMENT, UI `/legal` i `/identity` PL/EN
- [x] CONTRACT INTELLIGENCE (migracja 0033, `docs/CONTRACTS.md`):
      rejestr umów 13 typów z cyklem życia i wersjonowaniem,
      generator z szablonów szkicowych do weryfikacji prawnika,
      analiza ryzyk z cytatem i paragrafem, terminy wypowiedzenia
      i płatności cykliczne do prognozy twin, agent LEGAL,
      SignProvider AutoSignly (podpis tylko z dowodem),
      UI `/contracts` PL/EN
- [x] Etap D SIGN+SMS (migracja 0034, `docs/SIGN_SMS.md`):
      koperty AutoSignly SES/SES_SMS (nie eIDAS AES)/QES z webhookami
      HMAC i podpisanym PDF z Evidence ID, anulowanie/przypomnienie
      przez panel (brak endpointów API v1), SMS JustSend za zgodą
      z limitem i postbackami; IMPLEMENTED_BUT_UNVERIFIED do kluczy
      właściciela, UI `/settings/integrations` PL/EN
- [ ] Etap D pozostałe integracje: e-Deklaracje/JPK bramka,
      e-Doręczenia/Poczta po umowach
- [ ] Etap E autonomia i skalowanie: staging UE, CI, pilot, DR
- [x] MASTER AUDIT & EXCELLENCE (2026-12-14,
      `docs/MASTER_EXCELLENCE_AUDIT.md`): forensic audit A–N, naprawy
      F-01 floor poufności AI, CSRF Origin, PIT F-11A/B, harmonogram
      agentów, AI poza transakcją, PCAFE blocked→planned, skaner cen
- [x] Naprawy P1 z audytu (2026-12-14): F-02 polityka AI per model
      z rejestrem decyzji operatora (migracja 0035), API-01 wrapper
      błędów na 268 handlerach, FE-01 słownik EN async chunk,
      CI-01 workflow w docs/CI.md (aktywacja właścicielska),
      IP-01 rejestr licencji i LICENSE szkic
- [x] Future Engine + RED TEAM (2026-12-14, migracja 0036,
      `docs/FUTURE_ENGINE.md`): prognoza 30/90/180 ze
      zobowiązaniami zakupowymi, zaliczkami, podatkami/ZUS, płacami,
      umowami/ratami, sezonowością i luką płynności (F-13); RED TEAM
      przelicza prognozę, podatki, płace, pakiety, sprawozdania i
      zeznania, rejestr weryfikacji, blokada rozbieżności (F-04)
- [x] HOUSEHOLD budżet domowy PRIVATE (2026-12-14, migracja 0037,
      `docs/HOUSEHOLD.md`): plan vs wykonanie z transakcji bankowych
      (import idempotentny, kategoryzacja ucząca się z korekt) i
      wpisów ręcznych z dowodem, rachunki cykliczne z wykrywaniem
      duplikatów, subskrypcje z kosztem rocznym i alertami
      odnowienia/podwyżki, cele i fundusz awaryjny w miesiącach
      wydatków, zobowiązania kredytowe, stopa oszczędzania,
      anomalie i rekomendacje z dowodami, prognoza końca miesiąca
      Future Engine, ustalenia CFO/FUTURE w briefingu, UI
      `/household` PL/EN
- [x] GOVERNANCE COMPANY i FOUNDATION (2026-12-14, migracja 0038,
      `docs/GOVERNANCE.md`): organy i kadencje z alertami, wspólnicy
      i udziały z kapitałem i flagą beneficjenta >25%, zgromadzenia
      z porządkiem i protokołami, uchwały z kworum/wiekszością
      z umowy spółki/statutu i zadaniami KRS 7 dni / CRBR 14 dni /
      sprawozdanie do rejestru 15 dni, kalendarz terminów typowanych,
      statut fundacji wersjonowany, rozdzielenie działalności
      z mapowania kont i zapisów księgowych, sprawozdanie do ministra
      (termin oficjalny, nie ustawowy) i OPP do 15 lipca, wolontariat
      z porozumieniem pisemnym >30 dni, konflikty interesów, pożyczki
      wspólników, ustalenia LEGAL/GOVERNMENT, UI `/governance` PL/EN
- [x] Naprawy P2 bezpieczeństwa i idempotencji (2026-12-14,
      migracja 0039): SEC-02/DB-01 composite FK między tabelami
      tenanta (RLS odroczone z planem), SEC-04 safeFetchHttps
      fail-closed z pinowaniem IP dla e-commerce i webhooków,
      SEC-05 rate limiting w PostgreSQL z domyślnym sufitem zapisów
      API, IDEM-01 claim-first (faktury, public API, koperty, SMS),
      IDEM-02 atomowy claim wysyłki mailbox, BILL-02 watermarki
      zdarzeń Stripe przeciw out-of-order
- [x] CONTROLLING budżetowanie i kontroling (2026-12-14,
      migracja 0040, `docs/CONTROLLING.md`): budżety roczne/miesięczne
      z wersjami, rewizjami i akceptacją, centra kosztów/projekty/
      działy, plan przychodów/kosztów/wyniku/capex, import CSV planu,
      wykonanie z zaksięgowanych zapisów (mapowanie kont na centra)
      i wpisów dokumentowych, wariancja plan kontra wykonanie kwota
      i %, prognoza końca roku run-rate i zobowiązania, alerty progów,
      miękka blokada wydatku ponad budżet z uzasadnieniem, KPI marża/
      EBITDA przybliżona/koszty stałe i zmienne/break-even/płynność/
      DSO/DPO/rentowność centrów, ustalenia CFO/STRATEGIST, UI
      `/controlling` PL/EN
- [x] PROJECTS & TIME projekty i czas pracy (2026-12-14,
      migracja 0042, `docs/PROJECTS_TIME.md`): projekty z klientem/
      kontrahentem, budżetem godzin i kosztów z alertami, kamienie
      milowe i zadania z przypisaniem i terminami, link do centrum
      kosztów kontrolingu i projektu grantowego NGO bez dublowania,
      czas pracy timer i ręczny ze stawkami per osoba/projekt
      (snapshot), zatwierdzanie czasu, faktura z zatwierdzonego
      czasu istniejącym silnikiem faktur co do grosza, koszty
      bezpośrednie i przychody, rentowność i marża projektu,
      podstawowa ewidencja czasu pracy KP z nieobecnościami HR,
      ustalenia CFO/STRATEGIST, UI `/projects` PL/EN
- [x] Etap E autonomia i skalowanie (2026-12-14, migracja 0041,
      `docs/AUTONOMY_SCALING.md`): proaktywna detekcja schedulerem
      co 15 min (terminy, wygasające umowy/kadencje, anomalie, luka
      płynności) z deduplikacją detection_events, priorytetami
      i ciszą nocną; autonomia delegowana poziom 4-5 tylko dla
      bezpiecznych akcji w mandacie auto_execute z limitami
      dziennymi/miesięcznymi i kill switchem nadrzędnym, raport
      wykonań i skuteczność z rzeczywistych wyników; kolejka
      OPERATORA z priorytetami i backpressure, cache TTL
      z inwalidacją, paginacja kursorowa, indeksy, health
      queue/detection, graceful shutdown workera, load test
      z p95 i restore test (jawnie unavailable bez narzędzi PG);
      UI sekcja Etapu E na `/autonomy` PL/EN. Staging UE/CI/PITR/
      pilot nadal właścicielskie
- [x] Audyt braków produkcyjnych, czysta produkcja i innowacje
      (2026-12-14, `docs/PRODUCTION_GAPS_AUDIT.md`, bez migracji):
      strażnik produkcji (bramki fixture jedną definicją, blokada
      środowiska testowego GUS na produkcji, walidacja startowa
      konfiguracji produkcyjnej fail-fast, kokpit gotowości
      w panelu admina), skaner demo/test w testach, wykrywanie
      oszczędności subskrypcji w budżecie domowym, „Co nowego”
      w centrum pomocy (instrukcja 1.2)
- [x] Uzupełnienie braków kodowych z audytu produkcyjnego
      (2026-12-14, migracja 0047, `docs/OPERATIONS_MODULES.md`,
      `docs/TAX_RULES_2027.md`): F-03 rezerwacje budżetu AI,
      F-05 egzekwowanie timeoutów/retry kontraktów agentów,
      F-11C twardy limit ulgi na jedno dziecko (art. 27f),
      F-15 ogłoszone parametry 2027 (reszta jawnie bez reguł),
      SEC-06 skan AV uploadów z kwarantanną, F-18 reaper zadań,
      job retencji z dry-run w panelu admina, rejestr naruszeń
      RODO 72 h, month-close one-click, tygodniowy raport wartości,
      aktywacja per profil, CSP nonce; XSD — decyzja z powodem,
      RLS — krok przygotowawczy (SET LOCAL app.organization_id)
- [x] Klauzule AI i monitoring grantów (2026-12-14, migracja 0049,
      `docs/LIABILITY_AI.md`, `docs/GRANTS_MONITORING.md`):
      oznaczenia „AI · niezweryfikowane” przy wynikach AI, stopka
      globalna i stopki generowanych dokumentów, klauzule AI
      w regulaminie pkt 6 (szkice dla prawnika, z granicami ochrony);
      monitoring dotacji/grantów/konkursów: rejestr prawdziwych
      źródeł (portale bez udawanych feedów, RSS operatora),
      kandydatury promowane przez człowieka z terminem z regulaminu,
      deterministyczne dopasowanie z alertami, komplety wniosków
      z blokującą checklistą, pakiet ZIP z manifestem, złożenie
      wyłącznie ręczne z potwierdzeniem człowieka
- [x] TEST-01 testy serwisów (2026-12-14, `docs/TEST_COVERAGE.md`):
      tests/services-db.test.ts — 19 testów integracyjnych wywołujących
      serwisy DB bezpośrednio na prawdziwej bazie (household, projects,
      controlling, governance, operator, billing, privacy, payroll,
      tax, sign-sms, scheduler, accounting, banking, ksef, cases, crm);
      loader aliasu `@/` w tests/helpers usuwa blokadę importów Node;
      mapa pokrycia 52/115 plików src/server z testem bezpośrednim,
      reszta jawnie e2e + testy domenowe
- [x] Centrum pomocy, RODO i ciasteczka w aplikacji (2026-12-14,
      migracja 0043, `docs/HELP_PRIVACY_COOKIES.md`): `/help`
      z instrukcją krok po kroku pogrupowaną zadaniami, zrzutami
      ekranu z danymi przykładowymi, wyszukiwarką bez diakrytyków
      i rozdziałem instalacji PWA (Android/iOS/desktop + push);
      kontekstowe linki „Jak to zrobić?” z głównych ekranów; baner
      zgody na ciasteczka z kategoriami według rzeczywistego
      rejestru (niezbędne/funkcjonalne; analityczne i marketingowe
      obecnie nieużywane — nic opcjonalnego nie ładuje się przed
      zgodą), zmiana wyboru w stopce i `/settings/privacy`, rejestr
      ciasteczek; centrum RODO rozbudowane o sprostowanie danych
      kontaktowych, historię zgód prawnych i ciasteczkowych
      z eksportem CSV oraz kontakt administratora/IOD
      z konfiguracji operatora (placeholder właściciela)
- [x] Przegląd kompletności pomocy/RODO/cookies (2026-12-14,
      migracja 0044, `docs/HELP_PRIVACY_COOKIES.md`): zrzuty
      /help osadzone jako WebP data URI (działają z czystego
      klona), 6 nowych zadań pomocy (bank, kadry, raporty,
      projekty, budżet domowy, NGO) i linki kontekstowe na tych
      ekranach oraz onboardingu i prywatności, wersja instrukcji
      i druk rozdziału, baner cookies jako dialog WCAG (fokus,
      Esc), rejestr żądań RODO (migracja 0044) ze statusami
      i terminem odpowiedzi 30 dni dla wszystkich praw,
      EXPECTED_MIGRATION_VERSION naprawione na 44; 682 testy,
      e2e PASS 338 kroków
- [x] Panel administratora platformy premium i tożsamości profili
      (2026-12-14, migracja 0045, `docs/ADMIN_PANEL.md`,
      `docs/PROFILE_THEMES.md`): `/admin` tylko dla
      PLATFORM_ADMIN_EMAILS — kokpit (użytkownicy, organizacje per
      profil, MRR brutto ze snapshotów subskrypcji, triale, past
      due, nieudane płatności, zdrowie), podgląd wsparcia wyłącznie
      metadane, subskrypcje i webhooki Stripe, kolejka obsługi
      żądań RODO (status, notatka, termin 30 dni), 26 integracji
      ze statusami rejestru i flagą konfiguracji env, agenci
      i dead-letter z ponowieniem, koszty AI/SMS/podpisów,
      komunikaty systemowe z banerem dla zalogowanych, globalny
      kill switch; każde wejście i akcja w platform_audit_log,
      akcje niebezpieczne z potwierdzeniem i powodem; każdy profil
      (PRIVATE turkus, JDG błękit, COMPANY grafit-złoto,
      FOUNDATION zieleń) ma własny akcent, ikonę i etykietę —
      pasek profilu stale widoczny, data-profile na <html>,
      poziomy autonomii 0–5 z kolorem i nazwą, kontrasty ≥4,5:1
      testowane automatycznie, kolor nigdy jedyną informacją;
      705 testów, e2e PASS 358 kroków
- [x] Integracja magazynowa Base + import plików i kolory UI per
      organizacja (2026-12-14, migracja 0051,
      `docs/WAREHOUSE_BASE_IMPORT.md`, `docs/PROFILE_THEMES.md`):
      adapter Base API (connector.php, token szyfrowany, limit
      100/min), zamówienia i faktury Base → faktury SALDO bez
      duplikatów, stany dwukierunkowe ze źródłem prawdy
      i jawnymi konfliktami, import CSV/XLSX (presety Base,
      Subiekt, Optima) z podglądem i raportem błędów; każda
      organizacja ma własny kolor z rodziny profilu (3 warianty
      AA per rodzina, rotacja przy tworzeniu, zmiana
      w ustawieniach, kropki kolorów i nazwa koloru w UI);
      samouczek /help 1.3 i instrukcja użytkownika 1.3;
      828 testów, e2e PASS 390 kroków

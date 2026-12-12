# SALDO SCOUT i SALDO LEGAL (Etap III)

Dwóch kolejnych agentów kolektywu (łącznie 11): **SCOUT** wykrywa okazje
i sygnały, **LEGAL** prowadzi kalendarz compliance i rejestr zmian
prawnych. Obaj tylko analizują i rekomendują — niczego nie wykonują.

Zasada źródeł: informacje zewnętrzne pochodzą wyłącznie z oficjalnych
źródeł, z linkiem i datą pobrania. Brak źródła oznacza jawny brak —
nigdy wymyśloną „wiadomość rynkową" ani kurs zastępczy. **LEGAL nie jest
poradą prawną ani podatkową**; komunikaty są informacyjne, z podstawą
prawną i zaleceniem konsultacji z księgowym/prawnikiem.

## Źródła zweryfikowane 2026-12-12

| Źródło | URL | Co zweryfikowano |
|---|---|---|
| NBP Web API | https://api.nbp.pl | Publiczne API kursów (tabele A/B/C) i cen złota, JSON/XML, baza `https://api.nbp.pl/api/`; od 1 sierpnia 2025 r. wyłącznie HTTPS; zapytanie o zakres maks. 93 dni; dane kursowe od 2 stycznia 2002 r. |
| MF / KAS — KSeF | https://www.gov.pl/web/ias-opole/ostatni-etap-wdrozenia-ksef--zmiany-od-1-stycznia-2027-r | Harmonogram: 1 lutego 2026 r. podatnicy ze sprzedażą > 200 mln zł (2024) i odbieranie przez wszystkich; 1 kwietnia 2026 r. pozostali; 1 stycznia 2027 r. najmniejsi (sprzedaż dokumentowana fakturami ≤ 10 000 zł/mies.) i kasy rejestrujące |
| MF — KSeF wyjaśnienia | https://ksef.podatki.gov.pl/wyjasnienia/obowiazkowy-ksef-odroczony-do-1-lutego-2026-r/ | Odroczenie obowiązku do 1 lutego 2026 r., etapowanie 1 lutego / 1 kwietnia 2026 r. |
| MF — CIT | https://podatki.gov.pl/en/information-for-entrepreneurs/corporate-income-tax | CIT-8 do końca 3. miesiąca po roku podatkowym, wyłącznie elektronicznie; zapłata podatku w tym samym terminie |
| MF — JPK_V7 | https://podatki.gov.pl/podatki-firmowe/jednolity-plik-kontrolny/jpk_vat-z-deklaracja/jpk_vat-z-deklaracja | JPK_V7 do 25. dnia miesiąca po okresie; struktury JPK_V7M(3)/JPK_V7K(3) od 1 lutego 2026 r. |
| MF — CRBR | https://www.gov.pl/web/finanse/zgloszenie-informacji-o-beneficjentach | Zgłoszenie wyłącznie przez osobę uprawnioną do reprezentacji, bezpłatnie elektronicznie (crbr.podatki.gov.pl); dla wpisów do KRS po 10 listopada 2022 r. termin 14 dni od wpisu i 14 dni od zmiany (art. 60 ustawy AML) |
| ZUS | https://www.zus.pl/en/-/jak-sporzadzic-dokumenty-rozliczeniowe-deklaracje-rozliczeniowe-i-lub-imienne-raporty-miesieczne- | Terminy dokumentów rozliczeniowych: 15. dzień następnego miesiąca — płatnicy z osobowością prawną (spółki kapitałowe, stowarzyszenia, fundacje); 20. dzień — pozostali (m.in. JDG); termin w sobotę/święto przesuwa się na następny dzień roboczy |
| GUS BDL API | https://api.stat.gov.pl/Home/BdlApi | Publiczne API Banku Danych Lokalnych; limity anonimowe 5/s, 100/15 min, 1 000/12 h, 10 000/7 d; wyższe limity z darmowym kluczem w nagłówku `X-ClientId`; licencja CC BY 4.0 |
| Ustawa o rachunkowości | (tekst ustawy; art. 52, 53, 69) | Sporządzenie sprawozdania finansowego ≤ 3 miesiące od dnia bilansowego, zatwierdzenie ≤ 6 miesięcy, złożenie do KRS w 15 dni od zatwierdzenia (brak zatwierdzenia w terminie nie zwalnia ze złożenia) |
| Ustawa o działalności pożytku publicznego | (tekst ustawy; art. 23) | OPP publikuje zatwierdzone sprawozdania finansowe i merytoryczne w BIP NIW do 15 lipca roku następnego (rok obrotowy inny niż kalendarzowy: do 30 listopada); brak publikacji = pominięcie w wykazie OPP |
| Ustawa o KRS | (tekst ustawy; art. 22 ust. 1) | Zgłoszenie zmian danych rejestrowych w 7 dni od zdarzenia |
| RODO | rozporządzenie (UE) 2016/679 | Podstawowe obowiązki administratora: informacje (art. 13–14), odpowiedzialność (art. 24), powierzenie (art. 28), rejestr czynności (art. 30, gdy wymagany), bezpieczeństwo (art. 32), naruszenia (art. 33, co do zasady 72 h) |

## SALDO SCOUT (`src/domain/scout.ts`)

Sygnały wewnętrzne — reguły deterministyczne na danych organizacji,
każdy z dowodami i szacunkową wartością okazji, gdy jest policzalna
(z jawną podstawą szacunku):

1. **Rosnący kontrahent** — przychody netto od odbiorcy w ostatnich
   90 dniach ≥ 130% poprzednich 90 dni, przyrost ≥ 500 zł, min. 2 faktury.
2. **Uśpiony klient** — min. 3 faktury w 12 miesiącach na przestrzeni
   ≥ 60 dni, ostatnia ponad 90 dni temu (i nie dawniej niż rok).
3. **Koszty rosnące szybciej niż przychody** — kategoria obciążeń
   bankowych rośnie o ponad 20 pkt proc. szybciej niż przychody
   (90 vs 90 dni), przyrost ≥ 500 zł; kandydat do renegocjacji.
4. **Sezonowość przychodów** — min. 6 miesięcy faktur, szczyt ≥ 1,5×
   mediany miesięcznej.
5. **Nadwyżka gotówki ponad bufor** — gotówka **swobodna** (Grant
   Firewall) minus obciążenia 90 dni; bez rekomendacji produktów
   finansowych.
6. **Należności do miękkiej windykacji** — przeterminowane należności
   z Digital Twin.
7. **Ekspozycja walutowa** — faktury zakupowe w walutach obcych
   wycenione kursem średnim NBP z cache (data kursu przy dowodzie);
   waluta bez kursu w cache jest jawnie niewyceniona.

### Adapter NBP i rejestr źródeł

- `POST /api/scout/refresh-fx` pobiera tabelę A z
  `https://api.nbp.pl/api/exchangerates/tables/a/?format=json`
  (timeout 8 s), waliduje odpowiedź i zapisuje kursy do cache
  (`fx_rates`, unikalność waluta+data, numer tabeli i data obowiązywania
  przy każdym kursie). Pobieranie **wyłącznie na jawne żądanie**.
- Błąd sieci/HTTP/formatu = jawny błąd 502 po polsku; cache pozostaje
  bez zmian, kursy zastępcze nie istnieją.
- Rejestr źródeł zewnętrznych (`GET /api/scout/signals` → `sources`):
  NBP (aktywne), GUS BDL, MF/KSeF, ZUS (zarejestrowane — SALDO nie
  pobiera z nich danych automatycznie i mówi to wprost, wraz z limitami
  BDL). Brak automatycznego pobierania komunikatów MF/ZUS jest świadomy:
  rejestr zmian prawnych zasilają tylko wpisy ze zweryfikowanym źródłem.

## SALDO LEGAL (`src/domain/legal.ts`)

### Kalendarz compliance

Obowiązki per rodzaj organizacji i reżim, z podstawą prawną, zakresem
podmiotowym i statusem (przeterminowany / wkrótce ≤ 30 dni / nadchodzący
/ stały / obowiązuje). Terminy datowane liczone od końca roku obrotowego
(parametr profilu prawnego, domyślnie grudzień) i przesuwane na następny
dzień roboczy, gdy wypadają w sobotę lub święto (kalendarz Tax Engine).

- **Spółka / NGO (księgi rachunkowe):** sporządzenie sprawozdania
  (+3 mies., art. 52), zatwierdzenie (+6 mies., art. 53), złożenie do
  KRS (15 dni od zatwierdzenia, art. 69 — pokazywana data to najpóźniejszy
  termin przy zatwierdzeniu w ostatnim dniu ustawowym), CIT-8 (koniec
  3. miesiąca, art. 27 ustawy o CIT).
- **NGO ze statusem OPP** (oznaczanym w profilu): publikacja sprawozdań
  w BIP NIW do 15 lipca / 30 listopada (art. 23 ustawy o pożytku).
- **JDG:** zeznanie roczne PIT do 30 kwietnia; przy dobrowolnych
  księgach rachunkowych także sprawozdanie i przekazanie Szefowi KAS
  (art. 45 ust. 5 ustawy o PIT).
- **Odniesienia, nie duplikaty:** JPK_V7 (25. dzień) i ZUS (15./20. dzień)
  pokazywane jako terminy prawne z odesłaniem do Tax Engine, który liczy
  kwoty i generuje ostrzeżenia podatkowe.
- **KSeF:** stan obowiązku wg harmonogramu MF (od 1 kwietnia 2026 r.
  obowiązuje; najmniejsi od 1 stycznia 2027 r.).
- **Obowiązki stałe (termin od zdarzenia):** CRBR (14 dni od wpisu/zmiany),
  zmiany KRS (7 dni od zdarzenia), podstawy RODO. SALDO nie obserwuje
  tych zdarzeń i mówi to wprost przy każdym obowiązku.

Profil prawny (`legal_profiles`, `GET/PUT /api/legal/profile`): miesiąc
końca roku obrotowego i status OPP. Uprawnienia `legal:read` /
`legal:manage` w `can()`.

### Rejestr zmian prawnych

`legal_changes`: wpisy globalne (seed) zweryfikowane w oficjalnych
źródłach — harmonogram KSeF (1 kwietnia 2026 r., 1 stycznia 2027 r.),
struktury JPK_V7M(3)/K(3) — oraz wpisy ręczne organizacji. Wpis ręczny
wymaga linku https do źródła, podstawy prawnej, daty wejścia w życie,
zakresu organizacji i wpływu; bez źródła walidacja odrzuca wpis.
Agent LEGAL ostrzega o zmianach wchodzących w życie w ciągu 90 dni,
dotyczących rodzaju organizacji.

### Flagi ryzyka dokumentów

Tylko z danych obecnych w systemie: dokument sklasyfikowany jako umowa
albo którego wyekstrahowana treść wyraźnie jest umową jest sprawdzany
pod kątem terminu płatności i — przy umowie długoterminowej — klauzuli
waloryzacyjnej. Brak treści umowy = brak flag; LEGAL nie zgaduje treści
kontraktów. Pełna ocena umowy wymaga prawnika.

### Ustalenia LEGAL

Termin prawny ≤ 30 dni (≤ 14 dni: warning), przeterminowany (critical,
do 45 dni wstecz), zmiana prawna wchodząca w życie w ciągu 90 dni,
flagi ryzyka dokumentów. Miesięczne terminy JPK/ZUS celowo pomijane —
należą do agenta TAX.

## Integracja kolektywu

- Rejestr agentów: 11 agentów; cykl CEO odświeża 8 agentów analitycznych
  (w tym SCOUT i LEGAL).
- Tematy CEO: `opportunities` (SCOUT) i `compliance` (LEGAL);
  miękka windykacja trafia do tematu należności.
- Konflikty CEO: okazja SCOUT kontra ryzyko płynności FUTURE
  (bezpieczeństwo najpierw, okazja działaniami niskokosztowymi);
  przeterminowany obowiązek prawny kontra scenariusz wzrostu
  (legalność najpierw).
- Briefing: top sygnały SCOUT w sekcji „Możliwości", terminy LEGAL
  (≤ 30 dni / przeterminowane) w sekcji „Wymaga uwagi".
- Pamięć doświadczeń: kompetencje SCOUT (potwierdzone/odrzucone sygnały,
  wyniki strategii) i LEGAL (własne ostrzeżenia, wyniki podatkowe).

## API i UI

- `GET /api/scout/signals` (`twin:read`) — sygnały, kursy z cache,
  rejestr źródeł.
- `POST /api/scout/refresh-fx` (`agents:run`) — jawne pobranie NBP,
  audyt `scout.fx.refresh`.
- `GET /api/legal/obligations` (`legal:read`) — kalendarz + profil +
  disclaimer.
- `GET/POST /api/legal/changes` (`legal:read`/`legal:manage`) — rejestr.
- `GET/PUT /api/legal/profile` — profil prawny, audyt.
- Ekran `/scout-legal` po polsku: sygnały z wartością i dowodami, kursy
  NBP z datą źródła i przyciskiem odświeżenia, rejestr źródeł, kalendarz
  compliance, rejestr zmian z formularzem, disclaimer. Link z pulpitu.
- Granica tenanta: obca organizacja = 404 na wszystkich endpointach.

## Pominięcia (świadome)

- Pobieranie danych GUS BDL (źródło zarejestrowane z limitami; adapter
  danych poza tym przyrostem), automatyczne komunikaty MF/ZUS/ISAP
  (rejestr zasilany seedem i ręcznie, zawsze ze źródłem).
- Monitorowanie KRS/CRBR (brak publicznego API odczytu stanu podmiotu
  w zakresie tego przyrostu) — obowiązki stałe z jawnym ograniczeniem.
- Analiza umów poza dwiema flagami tekstowymi; porady prawne, opinie,
  reprezentacja — poza produktem.
- Kursy NBP tabel B/C i ceny złota; automatyczne odświeżanie kursów
  (tylko na żądanie); przeliczenia podatkowe walut (Tax Engine).

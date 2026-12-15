# Cykl życia firmy (migracja 0057)

Moduł prowadzi sprawy: **zawieszenie i wznowienie JDG**, **zamknięcie
JDG**, **likwidacja spółki z o.o.** oraz **rozwiązanie fundacji
i fundacji rodzinnej** — jako sprawy (cases) z checklistą etapów,
terminami typowanymi i dokumentami generowanymi z danych.

Silnik reguł: `src/domain/lifecycle.ts` (wersja `LIFECYCLE-2026.1`),
serwis: `src/server/lifecycle/service.ts`, ekran: `/lifecycle`,
API: `/api/lifecycle` (uprawnienia `lifecycle:read/manage`).

## Granica uczciwości

- SALDO **prowadzi i przygotowuje** — wnioski do CEIDG/KRS/ZUS/urzędu
  skarbowego składa **człowiek** oficjalnymi kanałami. CEIDG i S24 nie
  mają API składania, KRS ma wyłącznie odczyt.
- Status złożenia `submitted_confirmed` istnieje **wyłącznie z dowodem
  ręcznego złożenia**: data złożenia + sygnatura/UPO/numer wniosku
  (wymuszone w serwisie i w bazie przez przepływ). Bez dowodu złożenie
  pozostaje `prepared`, a etap — zablokowany.
- Dokumenty generują się z danych sprawy i rzeczywistych sald
  (magazyn, rejestr środków trwałych, dane organizacji). Brak danych
  (adres do ogłoszenia, likwidatorzy, przechowawca ksiąg,
  przeznaczenie majątku ze statutu) = blokada z powodem, nigdy
  wymyślona wartość.
- Terminy trafiają do `case_deadlines` sprawy z typem
  (ustawowy/urzędowy/umowny/wewnętrzny) i źródłem. Żaden termin nie
  jest „przewidywany przez AI”.
- Sprawa może korzystać z zadań mózgu CORE (0056) jak każda inna
  sprawa, ale moduł **nie jest od CORE zależny**.

## Zawieszenie i wznowienie JDG

Przepisy zweryfikowane 2026-12-15:

- Warunek: przedsiębiorca niezatrudniający pracowników; wyjątek —
  wyłącznie pracownicy na urlopach macierzyńskim / na warunkach
  macierzyńskiego / uzupełniającym macierzyńskim / wychowawczym /
  opiekuńczym / rodzicielskim, niełączący urlopu z pracą
  (art. 22 ust. 1–2 ustawy z 6.03.2018 r. — Prawo przedsiębiorców).
  Umowy cywilnoprawne warunku nie naruszają.
- Okres: co najmniej 30 dni, bez limitu maksymalnego dla CEIDG
  (limit 24 miesięcy dotyczy KRS); wyjątek — zawieszenie obejmujące
  wyłącznie cały luty: 28/29 dni (art. 23 ust. 1). Dopuszczalne
  zawieszenie na czas nieokreślony.
- Skutki: brak obowiązkowych ubezpieczeń społecznych i składek
  (art. 36 ust. 4a ustawy o systemie ubezpieczeń społecznych;
  wyrejestrowanie na podstawie danych z CEIDG), składka zdrowotna za
  okres zawieszenia nienależna, brak zaliczek PIT (art. 44 ust. 10
  ustawy o PIT), brak odpisów amortyzacyjnych za okres zawieszenia
  (art. 22c pkt 5 ustawy o PIT), wykreślenie z rejestru VAT po
  zawieszeniu ≥ 6 miesięcy (art. 96 ust. 9a pkt 1 ustawy o VAT),
  zakaz wykonywania działalności i osiągania bieżących przychodów
  (art. 25 Prawa przedsiębiorców). Ulgi ZUS (ulga na start,
  preferencyjny ZUS) biegną w trakcie zawieszenia dalej.
- Termin wznowienia z datą ze zgłoszenia jest w sprawie terminem
  **urzędowym** (art. 24 Prawa przedsiębiorców).
- Spis z natury przy wznowieniu: wymagany, gdy zawieszenie obejmuje
  przełom roku (spis roczny) albo zmienił się stan towarów
  (art. 24 ust. 3 ustawy o PIT i przepisy o PKPiR) — bramka etapu
  wznowienia liczona przez silnik.

## Zamknięcie JDG

- Remanent (spis z natury) liczony z sald magazynu (`stock_balances`)
  co do grosza; wykaz składników majątku na dzień likwidacji
  (art. 24 ust. 3a ustawy o PIT) z magazynu i rejestru środków
  trwałych. Wykazu nie wysyła się do urzędu.
- VAT: podatek należny od towarów objętych spisem, przy których
  nabyciu przysługiwało prawo do odliczenia (art. 14 ust. 1 i 5
  ustawy o VAT), liczony wiersz po wierszu ze stawką towaru;
  produkty wskazane w parametrze `vatExcludedProductIds` są wyłączone
  i wykazane osobno. Kwota trafia do JPK_V7 za ostatni okres;
  dostawa towarów ze spisu zwolniona z VAT przez 12 miesięcy.
  Zgłoszenie VAT-Z w 7 dni od zaprzestania.
- ZUS: dane do ZUS ZWUA/ZWPA przygotowane przez SALDO; złożenie przez
  PUE ZUS w 7 dni (art. 36 ust. 11 ustawy o systemie ubezpieczeń
  społecznych).
- CEIDG: wniosek o wykreślenie w 7 dni od trwałego zaprzestania
  (ustawa o CEIDG i PIP) — składa człowiek.
- Ostatni PIT: zeznanie roczne do 30 kwietnia następnego roku
  (art. 45 ust. 1 ustawy o PIT) — termin ustawowy w sprawie.
  Sprzedaż składników po likwidacji w ciągu 6 lat = przychód
  z działalności (art. 14 ust. 2 pkt 17 ustawy o PIT).
- Archiwizacja: co najmniej 5 lat (art. 74 ust. 1 ustawy
  o rachunkowości; art. 86 § 1 Ordynacji podatkowej). Po ukończeniu
  procesu organizacja ma `lifecycle_state='closed'` — strażnik API
  zamraża zapisy jak przy karencji usunięcia; odczyt, eksport (RODO)
  i billing pozostają otwarte.

## Likwidacja spółki z o.o. (KSH, art. 270–290)

- Uchwała wspólników o rozwiązaniu: większość 2/3 głosów, protokół
  w formie aktu notarialnego (art. 246 § 1, art. 270 pkt 2 KSH);
  zapis uchwały z Governance albo z danych sprawy (numer, data,
  likwidatorzy — podaje użytkownik).
- Zgłoszenie otwarcia likwidacji do KRS w 7 dni (art. 274 KSH;
  art. 22 ustawy o KRS) — termin ustawowy w sprawie od daty uchwały.
- Ogłoszenie w Monitorze Sądowym i Gospodarczym z wezwaniem
  wierzycieli: zgłoszenie wierzytelności w **3 miesiące** od
  ogłoszenia (art. 279 KSH). Treść ogłoszenia generuje się z danych
  spółki (nazwa, NIP, siedziba z parametrów, likwidatorzy).
- Bilans otwarcia likwidacji: pakiet danych SALDO (zapasy, środki
  trwałe); bilans sporządza likwidator po zamknięciu ksiąg na dzień
  poprzedzający otwarcie (art. 281 KSH; art. 12 ust. 2 ustawy
  o rachunkowości).
- Podział majątku: **nie wcześniej niż 6 miesięcy** od ogłoszenia
  i po zaspokojeniu/zabezpieczeniu wierzycieli (art. 286 § 1 KSH);
  silnik wymaga sumy udziałów równej kwocie do podziału co do grosza
  i daty podziału ≥ terminowi — etap ma dodatkową bramkę czasową.
- Sprawozdanie likwidacyjne (art. 288 § 1 KSH) — szkic z danych
  sprawy; wykreślenie z KRS po zakończeniu likwidacji (PRS).
- Księgi rozwiązanej spółki: przechowanie przez osobę wskazaną
  w umowie/uchwale (art. 287 KSH) — bez wskazania przechowawcy etap
  archiwizacji jest zablokowany.
- **CIT: jawny brak zakresu.** Tax Engine nie ma zweryfikowanych
  reguł CIT okresu likwidacji ani rozliczeń wspólników z podziału
  majątku — moduł pokazuje `no_scope` z wyjaśnieniem zamiast liczyć.

## Rozwiązanie fundacji i fundacji rodzinnej

- Fundacja: likwidacja w przypadkach ze statutu/ustawy, majątek po
  likwidacji na cele ze statutu (art. 15 ustawy o fundacjach).
  Przeznaczenie majątku zapisuje się ze statutu (podaje użytkownik).
- Fundacja rodzinna: rozwiązanie i likwidacja wg art. 102–107 ustawy
  o fundacji rodzinnej (uchwała zgromadzenia beneficjentów,
  likwidator, mienie wg statutu).
- Etapy: uchwała organu → przeznaczenie majątku → zgłoszenie do KRS
  → sprawozdanie z likwidacji → wykreślenie z KRS → archiwizacja;
  po ukończeniu organizacja `closed` jak wyżej.

## Tabele (migracja 0057)

`lifecycle_processes` (sprawa + rodzaj + parametry użytkownika),
`lifecycle_stages` (etapy z bramkami i powodem blokady),
`lifecycle_artifacts` (dokumenty generowane z danych, z treścią
i danymi źródłowymi JSON), `lifecycle_filings` (złożenia: prepared /
submitted_confirmed z dowodem). Organizacje: `lifecycle_state`
(active/suspended/closed), `lifecycle_closed_at`,
`lifecycle_retention_until`.

## Weryfikacja przepisów

Stan prawny sprawdzony 2026-12-15 w publikacjach prawniczych
i poradnikach opartych o teksty ustaw (Prawo przedsiębiorców
art. 22–25, KSH art. 246/270–290, ustawa o VAT art. 14 i 96,
ustawa o PIT art. 14/22c/24/44/45, ustawa o systemie ubezpieczeń
społecznych art. 36, ustawa o fundacjach art. 15, ustawa o fundacji
rodzinnej art. 102–107, ustawa o rachunkowości art. 74).
Dokumentacja modułu nie jest poradą prawną.

## Weryfikacja automatyzacji urzędowej, pisma i poradniki (2026-12-15)

Dla każdego rodzaju złożenia (`filingKind`) sprawdzono w oficjalnych
źródłach, czy istnieje publiczne API albo integracja pozwalająca
programowi księgowemu złożyć wniosek za podatnika. Werdykt jest
jednoznaczny: **żadne złożenie nie jest automatyzowalne** — CEIDG,
KRS, ZUS i MF nie udostępniają API składania programom księgowym.
Publiczne API KRS (api-krs.ms.gov.pl) służy wyłącznie do pobierania
odpisów i biuletynu informacyjnego, a usługi publiczne CEIDG tylko
do pobierania danych. Rejestr poradników:
`src/domain/lifecycle-guides.ts`, wersja `FILING-GUIDES-2026.1`,
data weryfikacji 2026-12-15; każde złożenie ma jawny status
(`semi_letter` = półautomatyczna z pismem, `manual_guide` = ręczna
z poradnikiem), źródło weryfikacji i bezpośredni link do usługi.

| Złożenie | Status | Kanał i opłata | Źródło weryfikacji |
| --- | --- | --- | --- |
| `ceidg-suspension` | półautomatyczna — pismo | Konto Przedsiębiorcy na biznes.gov.pl (kreator CEIDG-1), urząd gminy albo poczta; bez opłaty | biznes.gov.pl/pl/portal/00141 |
| `ceidg-resumption` | półautomatyczna — pismo | jak wyżej; przy dacie wznowienia podanej przy zawieszeniu wznowienie następuje automatycznie, bez wniosku | biznes.gov.pl/pl/portal/00141 |
| `ceidg-closure` | półautomatyczna — pismo | jak wyżej; bez opłaty | biznes.gov.pl/pl/portal/03155 |
| `krs-liquidation-opening` | ręczna — poradnik | e-formularze PRS (250 zł) albo S24 dla spółek ze wzorca (200 zł) | prs.ms.gov.pl, ekrs.ms.gov.pl/s24 |
| `krs-removal` | ręczna — poradnik | e-formularze PRS; 300 zł | prs.ms.gov.pl |
| `msig-announcement` | półautomatyczna — pismo | moduł MSiG w PRS albo punkt przyjęć przy sądzie (formularz MSiG-M1); 0,70 zł/znak, min. 60 zł | wyszukiwarka-msig.ms.gov.pl |
| `zus-deregistration` | półautomatyczna — pismo | ePłatnik na eZUS/PUE albo program Płatnik; wobec przedsiębiorcy CEIDG ZUS sporządza ZWPA/ZWUA z urzędu z danych CEIDG | zus.pl (poradnik „ABC płatnika składek") |
| `vat-z` | półautomatyczna — pismo | e-Urząd Skarbowy / e-Deklaracje / papier VAT-Z(6); od 1.01.2027 podatnicy wykreślani z CEIDG/KRS co do zasady bez VAT-Z (art. 96 ust. 6a–6b ustawy o VAT) | podatki.gov.pl/poradniki-i-informatory/zakonczenie-dzialalnosci-gospodarczej |

**Pisma.** Akcja `generate-letter` (API `/api/lifecycle`) generuje
deterministyczne pismo/wniosek z prawdziwych danych organizacji
(nazwa, NIP, REGON, KRS, adres) i parametrów sprawy, jako artefakt
`letter-<filingKind>` w sprawie. Brak danych (np. adresu organizacji,
KRS przy sprawach rejestrowych, likwidatorów przy otwarciu
likwidacji) blokuje generowanie z listą braków (422) — SALDO nigdy
nie dopisuje wartości. Pola, których SALDO nie przechowuje (np.
nazwa naczelnika urzędu skarbowego w części A druku VAT-Z, sposób
reprezentacji), są w piśmie oznaczone nawiasami do uzupełnienia
przez użytkownika przed podpisaniem i wysyłką.

**Poradniki.** Szczegóły sprawy (`getProcess`) zwracają pole
`guides`: dla każdego wymaganego złożenia kroki PL/EN, status
automatyzacji, portal, opłatę, notę weryfikacyjną oraz link do
usługi i źródła. Ekran `/lifecycle` pokazuje poradnik przy etapie
sprawy (zwijana sekcja „Poradnik krok po kroku") wraz z prawdziwymi
zrzutami publicznych stron urzędowych pobranymi 2026-12-15
(`public/guide/lifecycle/`: Biznes.gov.pl — opis zawieszenia
i serwis CEIDG, PRS, S24, podatki.gov.pl, ZUS, wyszukiwarka MSiG).
Ekrany dostępne dopiero po zalogowaniu do portali (kreator CEIDG-1,
e-formularze PRS, ePłatnik) nie mają zrzutów — kroki opisują je
tekstowo i poradnik oznacza to wprost (`screenshot: null`).

**Dowód złożenia.** Potwierdzenie złożenia przyjmuje opcjonalny
plik dowodu: `lifecycle_filings.evidence_document_id` (kolumna
z migracji 0057 — bez nowej migracji) wskazuje dokument
z archiwum tej samej organizacji; serwis waliduje własność
dokumentu i odrzuca dokument spoza organizacji (422). Ekran sprawy
pozwala wybrać plik z archiwum organizacji przy potwierdzaniu
i pokazuje dołączony dowód na liście złożeń.

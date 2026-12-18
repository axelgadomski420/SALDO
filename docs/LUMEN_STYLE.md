# LUMEN X — autorski styl wizualny SALDO (2026-12-15)

## LUMEN X — Adaptive Context Color Identity

Dyrektywa właściciela (2026-12-15 12:35): **ONE DESIGN LANGUAGE.
MULTIPLE RECOGNIZABLE IDENTITIES.** Jeden język wizualny (typografia,
układ, geometria, szkło, światło, ikonografia, język animacji,
interakcje) w całym ekosystemie, a na nim adaptacyjny system
tożsamości kolorystycznej: użytkownik natychmiast rozpoznaje
(1) aplikację, (2) podmiot, (3) moduł.

- **Rejestr centralny:** `src/domain/identity.ts`
  (`IDENTITY_REGISTRY`) — jedyne źródło prawdy o tożsamościach.
  `src/domain/profileThemes.ts` jest projekcją rejestru na profile,
  a bloki `data-profile`/`data-org-variant` w `globals.css` są
  projekcją do CSS; `tests/identity.test.ts` porównuje wszystkie
  trzy warstwy i wykrywa dryf. Komponenty nie hardkodują kolorów
  tożsamości — biorą je z aktywnego kontekstu (`--accent`).
- **Tożsamości:** PRIVATE — szafir i lód `#0b4fa8`/`#93d4ff`;
  JDG — elektryczny turkus `#0a6e61`/`#4fd8c8`; COMPANY — głęboki
  fiolet i ultrafiolet `#5e2b97`/`#c9a7ff`; FOUNDATION — szmaragd
  i nefryt `#0a6e4f`/`#3fe0a8`; kontekst CORE — kosmiczne indygo
  `#3d348b`/`#a5a0ff`; HALO — różana aureola `#c2185b`/`#ff9eb5`
  (dopisana 2026-12-15 w CF-22: HALO ma własną tożsamość zamiast
  pożyczanego morskiego `#39d0c4`, a CORE wdraża z rejestru indygo —
  decyzja rekonsyliacji w CORE `docs/UI_SYSTEM.md` §10). RADAR
  (bursztyn/pomarańcz sygnałowa) i MUSE (magenta) są wpisane do
  rejestru jako tożsamości **rezerwowe** — bez produktów, żeby
  przyszła aplikacja nie wymyślała koloru.
  Każdy akcent ma kontrast ≥ 4,5:1 (WCAG 2.2 AA) w trybie jasnym,
  ciemnym i wysokiego kontrastu; kolor nigdy nie jest jedynym
  nośnikiem (ikona + etykieta tekstowa + nazwa podmiotu).
- **Warianty organizacji (0051)** żyją jako dane rejestru: organizacja
  może wybrać odcień wyłącznie w rodzinie swojego typu podmiotu
  (kontrola odcienia testem odcienia HSL). Migracja 0062 (PG) / 0002
  (D1) przemapowała identyfikatory wariantów, których odcień opuścił
  rodzinę po zmianie palet (`ORG_VARIANT_REMAP` w rejestrze).
- **Hierarchia (nigdy odwracana):** tożsamość główna (podmiot)
  > akcent modułu (`MODULE_ACCENTS` — podrzędny znacznik: kropka
  `.module-dot` przy nazwie modułu w nawigacji ekranu Spokój, kolor
  podawany zmiennymi `--mod`/`--mod-dark` z rejestru; moduł CORE
  świadomie pożycza tożsamość CORE) > kolory semantyczne
  (`SEMANTIC_COLORS`: sukces/ostrzeżenie/błąd/info/oczekujące) —
  stałe, odzwierciedlone w tokenach `--success`/`--warning`/
  `--danger`/`--info`/`--pending` i **nigdy** niereużywane jako
  kolory tożsamości ani modułów (test pilnuje odrębności heksów
  i minimalnej odległości RGB od rodzin szmaragdowej i bursztynowej).
- **Wskaźnik kontekstu:** pasek profilu (`ProfileBar.tsx`) jest
  widoczny zawsze i niesie nazwę podmiotu, typ prawny, ikonę oraz
  `data-identity` z rejestru. Kontekst jest tym samym oznaczony na
  operacjach finansowych, dokumentach i w panelu CORE (chip
  tożsamości CORE w `/core-brain`); niebezpieczne operacje na innym
  podmiocie przechodzą istniejącą bramkę akceptacji PCAFE — LUMEN X
  jej nie dubluje, tylko oznacza kontekst.
- **Przejście kontekstu:** zmiana podmiotu to prawdziwe zdarzenie
  (katalog ruchu UI_SYSTEM §11): akcenty i ambient przechodzą
  płynnie (rejestracja `@property --accent` + transition 450 ms;
  bez wsparcia przeglądarki zmiana jest natychmiastowa, nigdy
  błędna), a `ContextNotice` pokazuje jednorazowe, krótkie
  potwierdzenie „Aktywny kontekst: <nazwa> · <typ>” — wyłącznie po
  faktycznej zmianie (klucz kontekstu w sessionStorage), nigdy przy
  pierwszym wejściu ani zwykłej nawigacji. `prefers-reduced-motion`
  = wersja statyczna bez animacji.
- **Bez kontekstu:** neutralna marka SALDO (turkus ikony PWA
  i powłoki offline) zostaje bez zmian — tożsamości LUMEN X dotyczą
  aktywnego kontekstu podmiotu/aplikacji.

Poniżej: wcześniejszy standard LUMEN ULTIMATE PRO (linia, światło,
pieczęć), który LUMEN X przejmuje w całości jako język formy.

Dyrektywa właściciela (2026-12-15): SALDO ma własny, rozpoznawalny
styl zamiast języka wizualnego zapożyczonego od Apple. Nazwa i koncept:
**LUMEN — światło przechodzące przez księgę.** Aktualizacja Ultimate
Pro przenosi standard wykonania znany z CORE (żywa linia karmiona
prawdziwymi danymi, typografia świetlna, głębia szkła, pieczęć po
decyzjach, wysoki kontrast i reduced-motion) na wszystkie główne
powierzchnie SALDO, bez kopiowania znaku CORE. Implementacja:
`src/app/LumenLine.tsx` (komponent), `src/domain/lumen.ts` (geometria),
sekcje LUMEN i LUMEN ULTIMATE PRO w `src/app/globals.css` (tokeny),
kontrakt: `tests/lumen.test.ts`. Bez zmian logiki biznesowej i API,
bez migracji, bez nowych zależności i bez plików graficznych —
czysty SVG/CSS oraz jeden oszczędny timer ruchu linii.

## Zasada nadrzędna

Grafitowa baza; hierarchię niesie **luminancja, nie farba**. Kolor
profilu/organizacji (system 0051) zostaje jedynym kolorem marki —
LUMEN dokłada światło: poświatę, świetlną typografię kwot i jedną
żywą linię, która jest znakiem SALDO.

## Zasada prostoty SALDO × CORE (wspólny standard, 2026-12-15)

Decyzja właściciela: jeden standard prostoty dla SALDO i CORE —
„mało na widoku, dużo w aplikacji; klient nie zastanawia się nad
niczym; bez wpisywania i zaznaczania; proste, łatwe i potężne;
kombajn ukryty w środku, natłoku nie widać na starcie; sterowanie
przez okno czatu/CORE”. CORE stosuje tę samą zasadę w swojej PWA
(por. przegląd CF-19/20); SALDO wdrożyło ją przeglądem
upraszczającym (migracja 0060, docs/SIMPLICITY_REVIEW.md):

- **Mało na widoku:** widok domyślny pokazuje tylko to, co
  potrzebne dziś — najważniejsze liczby i jedną oczywistą akcję
  główną. Reszta (formularze, szczegóły, ustawienia) mieszka pod
  „Pokaż więcej” ze stanem zapamiętanym per użytkownik
  (`user_view_preferences`). Żadna funkcja nie znika.
- **Zero wpisywania:** formularze wypełniają się z danych, które
  aplikacja już ma (kontrahent po NIP, termin z karty CRM albo
  mediany historii, waluta z historii, adres z danych
  organizacji). Każda automatyczna wartość jest widoczna,
  edytowalna i ma podpisane źródło — nigdy ukryta magia. Wybory
  (listy, przełączniki, gotowe okresy) zamiast pisania, gdzie się da.
- **Zero zastanawiania:** jeden oczywisty następny krok na ekranie,
  puste stany z pojedynczym przyciskiem, komunikaty prostym
  językiem bez żargonu na powierzchniach klienta.
- **Nigdy nie ukrywamy decyzji:** akceptacje, kolejki zatwierdzeń,
  kill switch, mandaty i akcje wymagane prawnie zostają zawsze
  w widoku domyślnym — pilnują tego testy kontraktowe
  (`tests/simplicity.test.ts`) i budżety elementów interaktywnych
  per powierzchnia.
- **Wspólny język z CORE:** duże elementy dotykowe (min. 44 px),
  proste etykiety PL/EN, ta sama hierarchia „jedna myśl na ekran”
  co ekran Spokój i PWA CORE.

## 1. Żywa linia płynności (sygnatura)

- Linia na dashboardzie każdego profilu i na `/future` to **prawdziwy
  wykres cashflow**: bazowy scenariusz prognozy (`dailyBalanceMinor`
  z `/api/future/cashflow`, te same liczby co hero-metric), rysowany
  wygładzoną ścieżką SVG z gradientem światła w barwie akcentu
  profilu/organizacji i skalą zawsze obejmującą zero — jak wykres
  prognozy na `/future`.
- **Brak danych = linia w stanie spoczynku.** Gdy saldo początkowe
  jest nieznane (brak wyciągu/banku), linia przechodzi w stałą,
  spokojną falę (`lumenRestingPath` — deterministyczna, zawsze ta
  sama), a podpis mówi wprost „brak danych — wgraj wyciąg albo
  podłącz bank”. Nigdy nie rysujemy wymyślonego wykresu.
- **Punkt terminu ustawowego:** najbliższy termin o rodzaju
  `statutory` (typowany; przewidywane terminy nigdy nie udają
  ustawowych) dostaje ciepły punkt świetlny na linii w swojej dacie
  i tekstową etykietę w podpisie. Termin poza horyzontem prognozy
  ma tylko etykietę z dopiskiem „poza horyzontem linii” — znacznik
  nie wisi poza wykresem.
- **Przepływ światła Ultimate Pro:** punkt światła przechodzi po
  kolejnych PRAWDZIWYCH punktach serii dziennej. Nie jest to belka
  ani animowana dekoracja nad wykresem: wysokość punktu w każdej
  chwili jest saldem konkretnego dnia. Przy `prefers-reduced-motion`
  timer nie rusza i linia pozostaje statyczna; bez danych nie ma
  przepływu.
- **Punkt zdarzenia:** najwcześniejsze nadchodzące zdarzenie z tej
  samej prognozy (dokument/zobowiązanie, które zmieniło serię) ma
  pierścień w barwie organizacji i pełną etykietę tekstową pod linią
  z datą, nazwą i kwotą. Jest niezależny od ciepłego punktu terminu
  ustawowego. Zdarzenie spoza horyzontu nie dostaje znacznika.
- Ta sama spoczywająca linia jest **znakiem** na ekranie logowania
  i w pustym Centrum dowodzenia (bez organizacji), przygaszona maską
  na krawędziach. Bez logo-wynalazków i plików binarnych.

## 2. Światło zamiast farby (tokeny `--lumen-*`)

| Token | Znaczenie |
| --- | --- |
| `--lumen-warm` | ciepły błysk terminów ustawowych: ciemny `#ffb454`, jasny `#9a5200`, kontrast `#ffff66` (źródło prawdy: `LUMEN_WARM` w `src/domain/lumen.ts`, test kontrastu AA) |
| `--lumen-line-width` | grubość linii: 2,5; w wysokim kontraście 4 |
| `--lumen-line-filter` | glow linii (drop-shadow w barwie akcentu) — tylko tryb ciemny |
| `--lumen-amount-shadow` | poświata kluczowych kwot — tylko tryb ciemny |
| `--lumen-warm-shadow` | poświata dat terminów ustawowych — tylko tryb ciemny |
| `--lumen-halo` | poświata kolejki oczekujących akceptacji PCAFE (ciemny: glow; jasny: pierścień koloru; kontrast: obrys) |
| `--lumen-seal-shadow` | poświata pieczęci dowodu — tylko tryb ciemny |

- **Tryb jasny nie ma glow** — odpowiednikiem jest ciężar i kolor
  (pierścień akcentu, ciepła data terminów, pieczęć obrysem).
- **Tryb wysokiego kontrastu:** linia pogrubiona do 4 px, wszystkie
  poświaty wyłączone, strukturę niosą obrysy — jak reszta systemu.
- Kwoty kluczowe (`.hero-metric .money-hero`): lekki krój (340),
  tabularne cyfry, ciasny tracking; poświata tylko w ciemnym trybie.
- Terminy ustawowe (`.lumen-deadline-text`): ciepły kolor + tekst —
  nigdy sam kolor; rodzaj terminu nadal niesie chip z nazwą.

## 3. Papier i szkło

Wiersze list dokumentów i faktur (`.lumen-sheets`) to karty księgi
pod szkłem: warstwowy gradient tła i świetlna górna krawędź
(`inset 0 1px 0 var(--hairline)` + cień spoczynkowy). Dane finansowe
pozostają „nad” dokumentami (hero-metric, panele).

**Świetlna pieczęć dowodu** (`.lumen-seal`): okrągły znacznik ✓
w barwie akcentu z poświatą (ciemny tryb) przy **potwierdzonym**
statusie — dokument z ekstrakcją `confirmed` oraz faktura z UPO
(`upoDocumentId`). Pieczęć zawsze występuje obok tekstowej etykiety
statusu i ma własną etykietę ARIA („Dowód potwierdzony”) — nigdy nie
jest samą grafiką.

## 4. Ruch jak światło

- Wejście ekranu (`ultimate-in`, 340 ms): fade i przesunięcie 10 px
  w pionie; sekcje `.page-stack` wchodzą w krótkiej, stałej kolejności.
- Puls punktu terminu i zdarzenia: wyłącznie `transform`/`opacity`
  (pierścień skalowany 0,55 → 2,4), 2,6 s.
- Punkt przepływu nie ma keyframes: jego pozycję wyznacza indeks
  bieżącego punktu prawdziwej serii, aktualizowany timerem.
- `prefers-reduced-motion`: globalne reguły systemu + jawne reguły
  LUMEN wyłączają puls, wejścia i timer przepływu — linia jest
  statyczna, treść pełna.

## 5. Ultimate Pro — standard rodziny SALDO × CORE

Ultimate Pro jest standardem wykonania, nie trzecim motywem. SALDO
i CORE mają wyglądać jak jedna rodzina, ale każdy produkt zachowuje
własny znak: SALDO — linię płynności z cashflow, CORE — linię sygnału
mózgu z Mission Control.

- **Materiał:** wspólne tokeny `--ultimate-*` porządkują krawędź
  światła, powierzchnie papieru pod szkłem (`--ultimate-surface`
  i `--ultimate-surface-raised`), cień wewnętrznej krawędzi oraz
  wagę liczb. Panele, karty, sekcje `.page-stack`, statystyki,
  oferty, hero-metric, zespół, tryb skupienia i ustawienia korzystają
  z tego samego materiału; kolor nadal należy do profilu/organizacji.
- **Liczby jak rzeźba:** kluczowe kwoty mają lekki krój
  (`--ultimate-number-weight`), tabularne cyfry, ciasny tracking
  i skalę clamp. Etykieta cofa się przed liczbą; liczba nigdy nie
  niesie stanu samym kolorem.
- **Jeden język ruchu:** wejścia i przejścia View Transitions to
  fade + przesunięcie w pionie (opacity/transform), kontrolki unoszą
  się co najwyżej o 1–2 px i wracają skalą 0,98 przy naciśnięciu.
  Ruch zawsze odpowiada na wejście, zmianę widoku albo zmianę danych;
  nie ma animacji wyłącznie dekoracyjnych.
- **Pieczęć:** potwierdzony dokument i faktura z UPO dostają tę samą
  pieczęć Ultimate: pierścień wewnętrzny, świetlną krawędź i znak ✓,
  zawsze obok tekstowego statusu. W wysokim kontraście pieczęć jest
  czarnym znakiem z grubym obrysem, bez cienia.
- **Tryb skupienia:** jedna decyzja jest pojedynczą kartką pod
  światłem lektury — większa typografia, szeroki oddech i akcje
  minimum 52 px; kolejka nadal jest kompletna i niczego nie ukrywa.
- **Kontrast i ruch:** wysoki kontrast usuwa szkło, cienie i poświatę,
  zostawiając czarne powierzchnie i 2 px obrysy. `forced-colors`
  oddaje granice systemowi. Reduced motion zatrzymuje wejścia,
  pulsowanie, przejścia oraz podróż punktu światła.

## Dostępność — kontrakt

- `tests/lumen.test.ts` przypina: kontrast `--lumen-warm` ≥ 4,5:1
  wobec teł każdego motywu; zgodność wartości CSS ze stałymi
  domenowymi; brak glow w motywach jasnym i kontrastowym; grubszą
  linię w kontraście; puls tylko na transform/opacity; etykietę
  „brak danych” w komponencie.
- Wykres ma `role="img"` i etykietę ARIA z saldem początkowym
  i końcowym; podpis pod wykresem powtarza treść tekstowo.
- Audyt a11y całego zestawu stron: 0 naruszeń (jak w poprzednich
  przyrostach).

## Reguły użycia

1. Linii LUMEN nie wolno rysować z danych przykładowych ani
   częściowych — albo prawdziwa seria prognozy, albo spoczynek
   z etykietą.
2. Punkt świetlny tylko dla terminów `statutory`; terminy
   `predicted` nie dostają punktu ani ciepłego koloru.
3. Pieczęć tylko przy potwierdzonym dowodzie (ekstrakcja
   `confirmed`, UPO) — nigdy przy statusach oczekujących.
4. Nowe powierzchnie świetlne definiuj tokenami `--lumen-*`,
   nie twardymi kolorami; każda nowa wartość tekstowa przechodzi
   test kontrastu AA w `tests/lumen.test.ts`.
5. Nowe wspólne powierzchnie i liczby definiuj tokenami
   `--ultimate-*`; nie twórz lokalnego szkła, cieni ani wag liczb
   dla pojedynczego ekranu.

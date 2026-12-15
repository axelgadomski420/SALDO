# LUMEN — autorski styl wizualny SALDO (2026-12-15)

Dyrektywa właściciela (2026-12-15): SALDO ma własny, rozpoznawalny
styl zamiast języka wizualnego zapożyczonego od Apple. Nazwa i koncept:
**LUMEN — światło przechodzące przez księgę.** Implementacja:
`src/app/LumenLine.tsx` (komponent), `src/domain/lumen.ts` (geometria),
sekcja LUMEN na końcu `src/app/globals.css` (tokeny), kontrakt:
`tests/lumen.test.ts`. Bez zmian logiki biznesowej i API, bez migracji,
bez nowych zależności i bez plików graficznych — czysty SVG/CSS.

## Zasada nadrzędna

Grafitowa baza; hierarchię niesie **luminancja, nie farba**. Kolor
profilu/organizacji (system 0051) zostaje jedynym kolorem marki —
LUMEN dokłada światło: poświatę, świetlną typografię kwot i jedną
żywą linię, która jest znakiem SALDO.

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

- Wejście ekranu (`lumen-in`, 260 ms): szybki rozbłysk lewej krawędzi
  panelu w barwie akcentu + fade i przesunięcie 10 px.
- Puls punktu terminu: wyłącznie `transform`/`opacity` (pierścień
  skalowany 0,55 → 2,4), 2,6 s.
- `prefers-reduced-motion`: globalne reguły systemu + jawne reguły
  LUMEN wyłączają puls i wejścia — linia jest statyczna, treść pełna.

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

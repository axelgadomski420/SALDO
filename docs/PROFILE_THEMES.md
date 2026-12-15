# PROFILE THEMES — tożsamości wizualne profili i poziomów autonomii

LUMEN X (2026-12-15): źródłem prawdy o tożsamościach jest centralny
rejestr `src/domain/identity.ts` (`IDENTITY_REGISTRY`); ten dokument
opisuje jego projekcję na profile. `src/domain/profileThemes.ts`
(`PROFILE_THEMES`, `AUTONOMY_LEVEL_THEMES`) musi być zgodny
z rejestrem co do wartości — pilnuje tego `tests/identity.test.ts`
(porównuje rejestr, profileThemes i bloki CSS w `globals.css`).
Weryfikacja: `tests/profile-themes.test.ts`, `tests/org-colors.test.ts`,
`tests/identity.test.ts`. Pasek profilu: `src/app/ProfileBar.tsx`
(niesie też `data-identity`); atrybut `data-profile` na `<html>`
ustawia `src/app/layout.tsx`; reguły CSS w sekcji LUMEN X
`src/app/globals.css`.

## Zasady

1. **Kolor nigdy nie jest jedyną informacją** (WCAG 2.2, 1.4.1).
   Każdy profil ma — oprócz akcentu — odrębny **znak tekstowy**
   (ikona) i **etykietę tekstową** PL/EN. Każdy poziom autonomii ma
   numer i nazwę tekstową; kolor chipu jest tylko sygnałem
   redundantnym.
2. **Kontrast ≥ 4.5:1** (WCAG 2.2 AA, 1.4.3) dla akcentu jako tekstu:
   wariant jasny na tle jasnym `#f6f7f9` i na białej powierzchni
   `#ffffff`; wariant ciemny na tle ciemnym `#0a0c10` i na czerni
   `#000000` (tryb kontrastu). Liczby poniżej pochodzą z
   `contrastRatio()` z `profileThemes.ts` i są egzekwowane testem.
3. Paleta premium spójna z kierunkiem interfejsu SALDO (grafit,
   głęboka czerń, chłodna biel, srebro + jeden akcent na profil).

## Profile

| Profil | kind | Ikona | Etykieta PL | Akcent jasny | Akcent ciemny | Rodzina |
|---|---|---|---|---|---|---|
| PRIVATE | personal | ● | Osoba prywatna | `#0b4fa8` | `#93d4ff` | szafir i lód |
| JDG | jdg | ▲ | Jednoosobowa działalność gospodarcza | `#0a6e61` | `#4fd8c8` | elektryczny turkus |
| COMPANY | company | ■ | Spółka | `#5e2b97` | `#c9a7ff` | głęboki fiolet / ultrafiolet |
| FOUNDATION | ngo | ◆ | Fundacja | `#0a6e4f` | `#3fe0a8` | szmaragd i nefryt |

`accentOnLight` = akcent jasny (na białej powierzchni `#ffffff`),
`accentOnDark` = akcent ciemny (na ciemnej powierzchni `#0a0c10`) —
te same wartości, zweryfikowane osobno na obu tłach. `softLight` /
`softDark` to przytłumione tła (odpowiedniki `--accent-dim`).

### Zmierzony kontrast profili

| Profil | jasny na `#f6f7f9` | jasny na `#ffffff` | ciemny na `#0a0c10` | ciemny na `#000000` |
|---|---|---|---|---|
| PRIVATE `#0b4fa8` / `#93d4ff` | 7.26 | 7.78 | 12.21 | 13.10 |
| JDG `#0a6e61` / `#4fd8c8` | 5.74 | 6.15 | 11.17 | 11.99 |
| COMPANY `#5e2b97` / `#c9a7ff` | 8.64 | 9.26 | 9.74 | 10.45 |
| FOUNDATION `#0a6e4f` / `#3fe0a8` | 5.84 | 6.26 | 11.59 | 12.44 |

## Charakter dashboardu per profil (redesign premium, 2026-12-15)

Od redesignu premium każdy profil ma nie tylko kolor, lecz własny
**charakter dashboardu** w Centrum dowodzenia: sekcja dashboardu ma
atrybut `data-dash="<PROFIL>"`, a reguły `.dash-profile[data-dash=…]`
w `globals.css` ustawiają zmienne `--dash-radius / --dash-pad /
--dash-gap / --dash-cols`. Charakter to układ, gęstość i rytm —
kolor pozostaje w całości domeną systemu profili i wariantów
organizacji opisanego w tym dokumencie. Pełna specyfikacja:
`docs/DESIGN_SYSTEM.md`.

| Profil | Charakter | Promień kart | Padding kart | Min. kolumna siatki |
|---|---|---|---|---|
| PRIVATE | ciepły i osobisty — najmiększe narożniki, najwięcej powietrza | 28 px | 28 px | 250 px |
| JDG | szybki i zadaniowy — zwarty, gęsty, następna akcja bez przewijania | 14 px | 18/20 px | 200 px |
| COMPANY | korpo-premium — najgęstsza siatka danych, nagłówki kart wersalikami, liczby na pierwszym planie | 10 px | 18 px | 185 px |
| FOUNDATION | spokojny i misyjny — hojna interlinia (1,65) i przestrzeń | 24 px | 26 px | 240 px |

## Poziomy autonomii

Kolory rosnącej intensywności: szary → turkus → błękit → bursztyn →
zieleń → grafit/złoty. Chip (`.autonomy-chip`) dostaje kolor przez
zmienne inline `--lvl` (tryb jasny) i `--lvl-dark` (tryb
ciemny/kontrast); CSS wybiera właściwą per tryb.

| Poziom | Nazwa PL | Name EN | Jasny | Ciemny | na `#f6f7f9` / `#ffffff` | na `#0a0c10` / `#000000` |
|---|---|---|---|---|---|---|
| 0 | Obserwacja | Observation | `#4d5665` | `#9aa3b2` | 6.91 / 7.41 | 7.69 / 8.26 |
| 1 | Doradztwo | Advice | `#0a6e61` | `#4fd8c8` | 5.74 / 6.15 | 11.17 / 11.99 |
| 2 | Przygotowanie | Preparation | `#0a5cb0` | `#79b8ff` | 6.18 / 6.62 | 9.43 / 10.11 |
| 3 | Akceptacja | Approval | `#7a4d00` | `#f2c94c` | 6.78 / 7.27 | 12.33 / 13.23 |
| 4 | Delegowane wykonanie | Delegated execution | `#136f2f` | `#6fdc8c` | 5.86 / 6.28 | 11.46 / 12.29 |
| 5 | Monitorowanie i optymalizacja | Monitoring & optimization | `#7a5c00` | `#e3b341` | 5.83 / 6.25 | 10.06 / 10.79 |

## Warianty kolorów per organizacja (przyrost 0051)

Każda organizacja ma własny kolor tożsamości z palety wariantów swojej
rodziny profilu (`ORG_COLOR_VARIANTS` w `profileThemes.ts`, kolumna
`organizations.color_variant`, migracja 0051). Trzy spółki jednego
właściciela mają trzy różne kolory; tak samo fundacje, JDG i profile
prywatne.

| Rodzina | Warianty (id, nazwa PL, akcent jasny / ciemny) |
|---|---|
| PRIVATE | `private-morski` Morski `#083d7a`/`#7ab8ff`; `private-szafir` Szafir `#0a3d91`/`#8fb0ff`; `private-lodowy` Lodowy `#0e6394`/`#a8dcff` |
| JDG | `jdg-turkus` Turkus `#076e7e`/`#5adce8`; `jdg-morski` Morski `#065a6e`/`#5ec8dc`; `jdg-petrol` Petrol `#084c61`/`#4fc3d8` |
| COMPANY | `company-ametyst` Ametyst `#6d28a8`/`#d3a6ff`; `company-ultrafiolet` Ultrafiolet `#4a1e8f`/`#b79aff`; `company-sliwka` Śliwka `#73266d`/`#e8a0d8` |
| FOUNDATION | `foundation-lesna` Leśna `#0a4d3a`/`#4fd8ae`; `foundation-nefryt` Nefryt `#0b7263`/`#5ee8c8`; `foundation-mieta` Mięta `#0d7a5f`/`#5ee8b5` |

LUMEN X: warianty, których odcień opuścił rodzinę po zmianie palet,
dostały nowe identyfikatory w nowej rodzinie; zapisane wartości
`organizations.color_variant` przemapowała migracja 0062 (PG) / 0002
(D1) wg `ORG_VARIANT_REMAP` z rejestru tożsamości. Odcień każdego
wariantu musi zostać w oknie odcienia HSL swojej rodziny — pilnuje
tego `tests/identity.test.ts`.

Zasady:

- Wariant `null` = bazowy kolor rodziny profilu (np. złoto spółki);
  kolumna nie przyjmuje wariantu spoza rodziny (walidacja w API
  ustawień organizacji i w `orgColorVariantFor`).
- **Przypisanie przy tworzeniu**: kolejne organizacje tego samego
  właściciela w tej samej rodzinie dostają kolejne warianty rotacyjnie
  (1. = bazowy, 2. = wariant 1, 3. = wariant 2, 4. = bazowy itd.).
- **Zmiana**: Ustawienia organizacji → „Kolor organizacji” (select
  z kropkami kolorów); zapis przez `PUT /api/organizations/[id]/settings`
  (pole `colorVariant`, obca rodzina = 400).
- **Prezentacja**: atrybut `data-org-variant` na `<html>` obok
  `data-profile`; reguły CSS `[data-org-variant="…"]` nadpisują
  `--accent`/`--accent-dim` po regułach profilu (jasny/ciemny/kontrast).
  Pasek profilu pokazuje nazwę koloru obok nazwy organizacji; lista
  organizacji w `/command` pokazuje kropkę koloru każdej organizacji
  (klasa `.org-color-dot`, kolor inline z rejestru), a przełącznik
  aktywnej organizacji w Centrum ma kropkę przy aktywnej.
- **Kontrast**: każdy wariant spełnia ≥ 4.5:1 w tych samych czterech
  parach tła co profile — egzekwowane `tests/org-colors.test.ts`
  (akcent jako tekst) wraz z regułą „każdy wariant ma reguły CSS we
  wszystkich trybach” i „warianty w rodzinie są wzajemnie różne”.
  Kolor nigdy nie jest jedyną informacją: nazwa organizacji i nazwa
  koloru są tekstowe (PL/EN w `profileThemes.ts` i słownikach UI).

## Tryby

- **Jasny** (media `prefers-color-scheme: light` albo
  `[data-theme="light"]`): reguły `:root[data-profile="…"]` ustawiają
  `--accent`, `--accent-dim`, `--on-accent` (`#ffffff`) i `--focus`
  na warianty jasne.
- **Ciemny** (domyślny `:root`, także `[data-theme="dark"]`):
  warianty ciemne; `--on-accent` to `#0a0c10`.
- **Kontrast** (`[data-theme="contrast"]`): warianty ciemne na
  czarnym tle `#000000`, `--on-accent: #000000`, mocniejsze
  `--accent-dim` (0.25 alpha). `--focus` zostaje żółty `#ffff00`
  z bazowego trybu kontrastu.

## Pasek profilu

`ProfileBar` (komponent serwerowy) pokazuje się tylko zalogowanemu
użytkownikowi z aktywną organizacją (`user_active_organization`):
chip z ikoną i etykietą profilu, nazwę organizacji, chip poziomu
autonomii — gdy istnieje wiersz `autonomy_settings` (kolumna
`autonomy_level`; bez wiersza chip jest pomijany, pasek nie zgaduje
poziomu) — oraz link „Zmień profil” do `/command`, gdzie działa
przełącznik profili. Opcje przełącznika w `/command` mają prefiks
ikony profilu. Bez bazy, sesji albo aktywnej organizacji pasek
zwraca `null`, a `<html>` nie dostaje atrybutu `data-profile`
(interfejs wraca do bazowego akcentu SALDO).

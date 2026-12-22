# WYGLĄD 3 „Meta Muse Apple" w SALDO — wdrożenie (2026-12-22)

Decyzja właściciela z 2026-12-22 01:11 (standard AETHER
`UI-STANDARD-AETHER-FINAL-2026-12-16.md` §13.1): Wygląd 3 jest motywem
**głównym i domyślnym** rodziny AXUI. Ten dokument opisuje, jak
przyrost wdraża go w SALDO: mechanizm, pliki, domyślność, kontrasty
i granice zakresu — w pełni, bo skrócona wersja tego przyrostu
gubiłaby dokładnie te decyzje, które odróżniają wdrożenie od skórki.

## 1. Mechanizm motywów w SALDO — stan zastany (rozpoznanie)

SALDO nie miało przełącznika Wygląd 1 / Wygląd 2. Zastany mechanizm
motywów to **wariant** (systemowy / jasny / ciemny / wysoki kontrast):

- rejestr i normalizacja: `THEMES`, `normalizeTheme`, `THEME_COOKIE`
  (`saldo_theme`) w `src/domain/pwa.ts`,
- zapis: strona „Aplikacja i dostępność" (`src/app/settings/app/page.tsx`)
  — radio, cookie na rok, atrybut `data-theme` ustawiany na żywo,
- odczyt serwerowy: `src/app/layout.tsx` stawia `data-theme` na `<html>`,
- powierzchnia bazowa (globals.css + aether.css + surface.css,
  przyrosty z 2026-12-16) pełni w praktyce rolę **Wyglądu 1
  „spokój i praca"**. Wygląd 2 „energia i gry" nie miał w SALDO
  własnej warstwy — i ten przyrost jej nie udaje (patrz §5).

Zgodnie z §13.8 pkt 4 standardu przyrost **dopasowuje się do tego
mechanizmu**, zamiast go burzyć albo stawiać równoległy system.

## 2. Co dokłada przyrost

| Plik | Rola |
|---|---|
| `src/domain/looks.ts` | Rejestr wyglądów (`LOOKS`, `LOOK_DEFINITIONS`), `DEFAULT_LOOK = "look3"`, cookie `LOOK_COOKIE = "saldo_look"`, `normalizeLook()`, tokeny podmiotu SALDO z §5.4, powierzchnie szkła `LOOK3_SURFACES`, siatka `LOOK3_GRID`, `compositeOver()` do liczenia tła efektywnego. |
| `src/app/look3.css` | Cała warstwa wizualna Wyglądu 3, scoped do `[data-look="look3"]` (oraz braku atrybutu = profil sprzed przyrostu). Import po `surface.css`; globals.css nietknięty (jego tokeny pinują testy tożsamości). |
| `src/app/layout.tsx` | Odczyt cookie `saldo_look`, atrybut `data-look` na `<html>`, import `look3.css`. |
| `src/app/settings/app/page.tsx` | Wybór wyglądu w karcie „Motyw" — ten sam wzór co wariant: radio, cookie, `data-look` na żywo, potwierdzenie „Wygląd zapisany na tym urządzeniu." |
| `src/domain/i18n-phrases-ui.ts` / `-en.ts` | Frazy PL/EN dla wyboru wyglądu (etykiety i podpowiedzi z rejestru). |
| `tests/looks.test.ts` | Bramki przyrostu: domyślność, zachowanie wyboru, tokeny §5.4, kontrasty na szkle, siatka 8 pt, obecność warstwy i mechanizmu. |
| `docs/LOOK3.md` | Ten dokument. |

## 3. Domyślność i zachowanie wyboru (§13.8 pkt 3)

- Brak cookie, wartość nieznana albo profil bez wyboru →
  `normalizeLook` zwraca `look3`. Nowy użytkownik startuje w Wyglądzie 3;
  wariant jasny/ciemny nadal rozstrzyga dotychczasowy mechanizm
  (system / cookie `saldo_theme`).
- Zapisane `look1` albo `look2` przechodzi bez zmian — wdrożenie nie
  przestawia nikogo siłą. Warstwa `look3.css` jest w całości scoped,
  więc `data-look="look1"` i `data-look="look2"` wyłączają ją w pełni
  i powierzchnia wraca do stanu sprzed przyrostu.
- Zmiana jest odwracalna tą samą drogą (ponowny wybór w karcie motywu).

Uwaga o §3 standardu (brak ekranu ustawień, konfiguracja rozmową
z CORE): SALDO ma zastaną stronę „Aplikacja i dostępność", która już
obsługuje wariant motywu — przyrost jej nie rozbudowuje o nowy ekran,
tylko dokłada pole do istniejącej karty motywu, bo §13.8 pkt 4 każe
dopasować się do istniejącego mechanizmu. Czat CORE w SALDO nie
zapisuje jeszcze preferencji wyglądu do profilu; dokument nie twierdzi,
że rozmowa zmienia wygląd — gdy CORE dostanie zapis preferencji,
cookie `saldo_look` jest gotowym punktem podpięcia (ta sama wartość,
ta sama normalizacja).

## 4. Forma Wyglądu 3 w SALDO (§13.3–§13.6)

- **Muse = struktura rozmowy:** strumień rozmowy dostaje większy
  oddech (gap 32 px, siatka 8 pt); wypowiedzi są miękkimi dymkami
  (promień 24 px, ogon 8 px po stronie mówiącego); dymek asystenta to
  neutralne szkło, dymek użytkownika niesie szmaragd SALDO z białym
  tekstem.
- **Meta = kształty społeczne:** akcja główna i przyciski jako
  wypełnione piguły, znaczniki podmiotów jako kręgi, pasek nawigacji
  jako **pływający dock** (piguła szkła unosząca się 8 px nad górną
  krawędzią, aktywna destynacja w szmaragdzie z białą etykietą),
  composer rozmowy jako druga pływająca wyspa-dock (promień 32 px).
- **Apple = wykończenie:** aura gradient-mesh wyłącznie za treścią
  (dwa przygaszone promienie w tonacji szmaragdu i indygo, niskie
  krycie; tekst pracy nigdy nie stoi na aurze), szkło = blur 18 px +
  saturacja 1.4 + krawędź 1 px, nagłówki z ciasnym trackingiem
  (-0.03 em), wszystkie promienie i odstępy warstwy w siatce 8 pt,
  zero dekoracji bez funkcji.
- **Karty-wyspy:** panele, karty, pozycje list i karta decyzji stają
  się wyspami szkła o promieniu 24 px nad aurą; linia sygnatury
  podmiotu płynie górną krawędzią karty decyzji (wstawiany cień
  2 px w kolorze znaku: akcent w ciemnym, kolor główny w jasnym).
- **Wariant ciemny:** baza `#101613` — grafit w tonacji
  szmaragdu/indygo, **nie** czysta czerń `#000000` (zakaz §13.5);
  szkło `#161c18` o kryciu 0,88. **Wariant jasny:** baza `#f4f6f5`,
  szkło białe o kryciu 0,90. **Wariant kontrastowy:** szkło i aura
  wyłączone, powierzchnie pełne — jak w warstwie AETHER.
- **Znak orientacji SALDO:** szmaragd `#0a6e4f` / akcent `#3fe0a8`
  (§5.4) — aura, dymek użytkownika, akcja główna, aktywny stan docka,
  sygnatura decyzji, obrys fokusu. Akcenty profili
  (PRIVATE/JDG/COMPANY/FOUNDATION) to osobna oś tożsamości
  (`docs/PROFILE_THEMES.md`) i pozostają bez zmian.

## 5. Granice zakresu — uczciwie

- **Wygląd 2:** rejestr zna wartość `look2` i zachowuje wybór, ale
  SALDO nie ma własnej warstwy gamingowej/HUD — `hasOwnSurface: false`
  w rejestrze, a podpowiedź przy opcji mówi to wprost. Wybór look2
  wyłącza Wygląd 3 i pokazuje powierzchnię bazową. Osobna warstwa
  Wyglądu 2 to osobny przyrost, nie część tego.
- **Zakazy §13.7:** warstwa jest czysto wizualna — nie dokłada
  liczników, plakietek, streaków ani mechanik wciągania; karty
  decyzji nie dostają żadnej presji czasu. SALDO jako aplikacja
  finansowa PRO nie ma w tym przyroście żadnych dark patternów.
- **Deploy:** ten przyrost to kod + testy + push do repo. Deploy na
  produkcję (Cloudflare) nie jest częścią zadania i nie został
  wykonany; werdykt o wyglądzie należy do właściciela na żywej wersji
  po deployu (§10 standardu).

## 6. Kontrasty na szkle — policzone (§13.5, §9 pkt 4)

Kontrast liczony dla tła **efektywnego**: szkło składane funkcją
`compositeOver()` nad bazą wariantu; metoda WCAG 2.x z
`contrastRatio()` (`src/domain/profileThemes.ts`). Egzekwuje
`tests/looks.test.ts`.

| Para | Tło efektywne | Kontrast |
|---|---|---|
| Tekst ciemny `#f2f4f8` / ciemne szkło | `#151b17` | 15,88:1 |
| Przygaszony `#9aa3b2` / ciemne szkło | `#151b17` | 6,87:1 |
| Akcent `#3fe0a8` / ciemne szkło | `#151b17` | 10,36:1 |
| Akcent `#3fe0a8` / ciemna baza `#101613` | `#101613` | 10,85:1 |
| Tekst jasny `#10131a` / jasne szkło | `#fefefe` | 18,43:1 |
| Przygaszony `#4d5665` / jasne szkło | `#fefefe` | 7,35:1 |
| Szmaragd `#0a6e4f` jako tekst / jasne szkło | `#fefefe` | 6,20:1 |
| Biały tekst / szmaragd `#0a6e4f` (dymek, akcja, dock) | `#0a6e4f` | 6,26:1 |
| Ciemny tekst `#1a1a1a` / akcent `#3fe0a8` | `#3fe0a8` | 10,31:1 |

Wszystkie pary ≥ 4,5:1. Akcent nie występuje jako tekst na jasnym
tle (zakaz P-2) — w wariancie jasnym znakiem tekstowym jest kolor
główny, akcent pracuje jako wypełnienie z ciemnym tekstem i jako
tekst wyłącznie na ciemnych tłach (P-3).

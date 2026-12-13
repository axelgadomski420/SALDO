# SALDO FIXED ASSETS — środki trwałe i amortyzacja

Ewidencja środków trwałych i wartości niematerialnych i prawnych (WNiP)
z deterministycznym planem amortyzacji w dwóch osobnych torach:
**podatkowym** (ustawy PIT/CIT + Wykaz stawek KŚT) i **bilansowym**
(ustawa o rachunkowości). Księgowanie zawsze przez propozycję
dekretacji zatwierdzaną przez człowieka albo mandat `post-proposal`
(PCAFE); naliczenie odpisów samo w sobie niczego nie księguje.

## Źródła oficjalne (zweryfikowane 2026-12-13)

- Ustawa o podatku dochodowym od osób fizycznych, art. 22a–22o
  (środki trwałe, wartość początkowa, metody, jednorazowy odpis)
  — tekst jednolity ISAP (Dz.U. 2026 poz. 592).
- Ustawa o podatku dochodowym od osób prawnych, art. 16a–16o
  — ISAP.
- **Wykaz rocznych stawek amortyzacyjnych** — załącznik nr 1 do ustawy
  o PIT i załącznik nr 1 do ustawy o CIT (stawki wg symboli KŚT).
- Klasyfikacja Środków Trwałych (KŚT): rozporządzenie Rady Ministrów
  z 3 października 2016 r. (Dz.U. 2016 poz. 1864) — ISAP.
- Ustawa o rachunkowości, art. 3 ust. 1 pkt 15 (definicja środka
  trwałego), art. 28 ust. 1 pkt 1 (wycena), art. 32 (amortyzacja
  bilansowa: okres/stawka ustalane przez jednostkę, wartość
  rezydualna, weryfikacja okresu użyteczności), art. 26
  (inwentaryzacja: co najmniej raz na 4 lata dla środków na terenie
  strzeżonym, corocznie w pozostałych przypadkach) — tekst jednolity
  ISAP (Dz.U. 2026 poz. 522).
- Limit de minimis na 2026 r.: 213 000 zł (równowartość 50 000 euro
  po kursie NBP z pierwszego dnia roboczego października 2025 r.,
  zaokrąglenie do 1 000 zł) — komunikaty MF/interpretacje; w kodzie
  tylko zweryfikowane lata, dla pozostałych SALDO odmawia zgadywania
  kursu.

### Korekta względem briefu

Jednorazowy odpis dla małych podatników i rozpoczynających
działalność to **50 000 euro rocznie** (pomoc de minimis,
art. 22k ust. 7 PIT / 16k ust. 7 CIT), a nie 100 000 euro.
Osobna ścieżka: fabrycznie nowe środki z grup 3–6 i 8 KŚT —
jednorazowo do **100 000 zł rocznie** (art. 22k ust. 14 / 16k
ust. 14), przy wartości początkowej co najmniej 10 000 zł.

## Reguły zakodowane

- **Start odpisów**: liniowa/degresywna/indywidualna od miesiąca
  następującego po miesiącu przyjęcia do ewidencji (art. 22h ust. 1
  pkt 1 / 16h); jednorazowa w miesiącu przyjęcia.
- **Niska wartość**: wartość początkowa ≤ 10 000 zł — odpis
  jednorazowy albo koszt w miesiącu oddania do używania
  (art. 22d ust. 1 / 16d ust. 1).
- **Degresywna**: grupy 3–6 i 8 oraz środki transportu poza
  samochodami osobowymi; współczynnik do 2,0; pierwszy rok od
  wartości początkowej, kolejne od wartości netto na początek roku;
  przejście na liniową, gdy roczny odpis liniowy osiąga degresywny
  (art. 22k ust. 1–2 / 16k ust. 1–2).
- **Indywidualna**: okres w miesiącach podawany przez użytkownika
  (art. 22j / 16j — minimalne okresy ustawowe nie są jeszcze
  zakodowane jako walidacja; patrz pominięcia).
- **Ulepszenie**: zwiększa wartość początkową; odpisy od miesiąca po
  zakończeniu ulepszenia liczone od podwyższonej podstawy
  (art. 22g ust. 17 / 16g ust. 17). Plan jest przeliczany, przyszłe
  niezaksięgowane odpisy materializowane od nowa.
- **Zawieszenie**: miesiące zawieszenia bez odpisu, plan wydłużony.
- **Zbycie/likwidacja**: odpisy do miesiąca zbycia włącznie, potem
  stop; wynik na zbyciu = przychód − wartość netto (osobno podatkowy
  i bilansowy); protokół LT przy likwidacji.
- **Zaokrąglenia**: groszowe, half-up (BigInt), ostatni odpis
  wyrównuje sumę do podstawy co do grosza.
- **Tor bilansowy**: własna metoda/stawka/okres i wartość rezydualna;
  może różnić się od podatkowego (różnica przejściowa nie jest
  jeszcze liczona jako podatek odroczony).

## Stawki KŚT — seed, nie cały Wykaz

W kodzie (`src/domain/fixedAssets.ts`) jest tylko zweryfikowany seed
najczęstszych pozycji Wykazu: 11 (1,5%), 10 (2,5%), grupa 2 (4,5%),
grupa 3 (7%), grupa 4 (10%), 487 zespoły komputerowe (30%), grupa 5
(14%), grupa 6 (10%), 741 samochody osobowe (20%), 742 ciężarowe
(20%), 743 ciągniki (14%), grupa 8 (20%). Symbol spoza seeda albo
stawka inna niż w Wykazie wymaga ręcznej stawki z pisemnym
uzasadnieniem (np. obniżenie/podwyższenie z art. 22i ust. 2 i 5) —
SALDO nie zgaduje stawek. Brak automatycznej klasyfikacji KŚT.

## Integracje

- **Przyjęcie z faktury zakupowej** jednym kliknięciem (potwierdzona
  ekstrakcja, wartość netto PLN); ten sam dokument nie może być
  przyjęty drugi raz. Generowany dokument **OT** z Evidence ID.
  Faktura przyjęta jako środek trwały znika z kosztów dokumentowanych
  Tax Engine i KPiR (kosztem są odpisy), ale zostaje w rejestrze VAT.
- **Księgowanie**: propozycje przyjęcia (Wn 010/020, Ma 201), odpisu
  miesięcznego bilansowego (Wn 400 Amortyzacja / Ma 070 Umorzenie),
  zbycia/likwidacji (Wn 070, Wn 200 przychód, Wn 761 strata /
  Ma 010/020, Ma 760 zysk). Konta 010/020/070/400/760/761 są w planie
  pełnym i uproszczonym JDG.
- **OPERATOR**: zadanie `depreciation-monthly` nalicza odpisy i
  tworzy propozycje; księgowanie nadal wymaga człowieka albo mandatu
  `post-proposal`.
- **Tax Engine**: odpisy podatkowe narastająco w kosztach PIT/CIT
  (wiersz „Amortyzacja podatkowa narastająco”) i w podstawie składki
  zdrowotnej; KPiR pokazuje odpis jako koszt okresu.
- **Raporty/twin**: bilans raportu pokazuje środki trwałe netto
  (bilansowo) z ewidencji, bez podwójnego liczenia kont 010/020/070;
  Digital Twin niesie wartość netto/brutto i liczbę aktywnych
  środków z proweniencją.
- **Agent ACCOUNTANT**: brak odpisu za zamknięty miesiąc, środek w
  pełni zamortyzowany nadal w użyciu, inwentaryzacja do wykonania.
- **Inwentaryzacja**: lista aktywnych środków, oznaczenie stanu
  (obecny/brak/uszkodzony/nadwyżka), zamknięcie protokołem różnic
  z Evidence ID; niesprawdzone pozycje blokują zamknięcie.
- **RODO**: tabele ewidencji w eksporcie organizacji i w kategorii
  legal hold `accounting-tax` przy usuwaniu.

## Pominięcia (uczciwie)

- Brak pełnego Wykazu stawek — tylko seed; reszta ręcznie z
  uzasadnieniem.
- Minimalne okresy amortyzacji indywidualnej (art. 22j) nie są
  walidowane automatycznie.
- Brak limitów kosztowych samochodów osobowych (150 000 / 225 000 zł
  wg emisji CO₂) i proporcji użytku mieszanego.
- Brak przeszacowania, odpisów aktualizujących (impairment), zbycia
  częściowego, leasingu/prawa do użytkowania, podatku odroczonego
  od różnic bilansowo-podatkowych.
- Tor bilansowy używa tej samej arytmetyki planu co podatkowy
  (start miesiąc po przyjęciu); zmiany okresu użyteczności w trakcie
  życia środka nie są modelowane.
- Protokoły OT/LT/inwentaryzacji są generowane jako XML z Evidence ID
  (pipeline dokumentów przyjmuje PDF/JPEG/PNG/WebP/XML), nie jako PDF.

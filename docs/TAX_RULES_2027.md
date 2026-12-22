# Reguły podatkowe 2027 — raport weryfikacji (F-15)

Data weryfikacji: 2026-12-14; uzupełnienie i rejestracja zestawu
rocznego: 2026-12-22. Zasada SALDO: reguła istnieje tylko
ze źródłem prawnym i datą ogłoszenia; brak ogłoszenia = jawny brak
reguł w silniku, nigdy ekstrapolacja z poprzedniego roku.

## Rejestracja zestawu rocznego 2027 (2026-12-22)

`taxYearRules(2027)` jest zarejestrowany (znacznik weryfikacji
2026-12-22, wersja reguł 2026.12.22). Od weryfikacji F-15 zmieniły
się dwie rzeczy:

1. **Weto Prezydenta z 27.11.2026 r.** — ustawa z 5.11.2026 r.
   (druk sejmowy 3293: trzystopniowa skala PIT 12/24/32 z progami
   130/150 tys. zł, CIT 22% dla największych, limit ryczałtu
   250 tys. EUR, danina solidarnościowa 5%) została zawetowana
   i nie weszła w życie. Na 2027 r. obowiązują więc dotychczasowe
   parametry: skala PIT 12%/32% z progiem 120 000 zł i kwotą
   wolną 30 000 zł, liniowy 19%, CIT 19%/9%, stawki ryczałtu
   bez zmian (potwierdzenie: Deloitte HR News z 27.11.2026,
   Fakturownia, ATA Tax).
2. **Limity EUR 2027 zweryfikowane**: kurs średni NBP z pierwszego
   dnia roboczego października 2026 r. (1.10.2026) = 4,3770 zł
   (tabela nr 191/A/NBP/2026). Limit małego podatnika CIT
   (sprzedaż z VAT za 2026 r.) = 8 754 000 zł; limit przychodów
   za 2026 r. dla ryczałtu w 2027 r. = 8 754 000 zł.

Kwoty kontrolne silnika dla 2027 r. (składki społeczne z dobrowolną
chorobową): pełny ZUS 2 052,15 zł/mies., preferencyjne 469,85 zł/mies.;
minimalna składka zdrowotna 432,54 zł (styczeń 2027) i 445,50 zł
(od lutego 2027). Prognoza płynności i kalendarz obowiązków dla
stycznia–lutego 2027 liczą od tego przyrostu stawkami 2027 zamiast
zwracać brak reguł.

W zestawie rocznym dwa parametry pozostają **null** (jawna luka,
silnik ich nie potwierdza i nie ekstrapoluje): kwoty składki
zdrowotnej ryczałtu 2027 oraz limit przychodów bieżącego roku dla
CIT 9% — patrz sekcja „Nieogłoszone" poniżej.

## Ogłoszone i wdrożone

| Parametr 2027 | Wartość | Źródło | Ogłoszono |
|---|---|---|---|
| Minimalne wynagrodzenie | 4 950 zł/mies. | Rozporządzenie RM z 14.09.2026 r. (Dz.U. 2026 poz. 1213) | 15.09.2026 |
| Minimalna stawka godzinowa | 32,30 zł | jw. | 15.09.2026 |
| Prognozowane przeciętne wynagrodzenie | 10 033 zł | Obwieszczenie MRPiPS z 3.11.2026 r. (M.P. 2026 poz. 1098) | 3.11.2026 |
| Limit 30-krotności (ZUS) | 300 990 zł | pochodna: 30 × 10 033 zł (art. 19 ustawy o sus) | — |
| Podstawa pełnych składek JDG | 6 019,80 zł (60% prognozowanego) | art. 18 ust. 8 ustawy o sus + obwieszczenie | — |
| Podstawa preferencyjnych składek JDG | 1 485 zł (30% płacy minimalnej) | art. 18a ustawy o sus + rozporządzenie | — |
| Minimalna składka zdrowotna (skala/liniowy) | styczeń 2027: 432,54 zł; od lutego 2027: 445,50 zł (9% × 4 950 zł) | rok składkowy luty–styczeń; rozporządzenie o płacy minimalnej | — |
| Limity IKZE (osobisty PIT) | 12 039,60 zł; samozatrudnieni 18 059,40 zł | 1,2× / 1,8× prognozowanego przeciętnego wynagrodzenia (M.P. 2026 poz. 1098) | 3.11.2026 |

Wdrożenie: `payrollParams(2027)` (lista płac; test: netto z płacy
minimalnej 3 703,93 zł zgodne z wyliczeniami publikowanymi na
podstawie rozporządzenia), `PERSONAL_PIT_PARAMS[2027]`,
`healthMinimumMinor` dla 2027-02…2028-01 oraz rejestr
`ANNOUNCED_2027` w `src/domain/tax/rules.ts`.

Skala PIT 12%/32% z progiem 120 000 zł pozostaje w brzmieniu
obowiązującym ustawy o PIT — ustawa zmieniająca skalę od 2027 r.
została zawetowana przez Prezydenta (listopad 2026) i nie jest
prawem; SALDO stosuje prawo obowiązujące, nie projekty.

## Nieogłoszone — silnik zwraca jawny brak reguł

W zarejestrowanym zestawie 2027 parametrami bez ogłoszenia
(wartość `null`, jawna luka w obliczeniach) pozostają:

1. składka zdrowotna ryczałtu na 2027 r. — zależy od przeciętnego
   wynagrodzenia w sektorze przedsiębiorstw za IV kwartał 2026 r.;
   obwieszczenie GUS spodziewane w styczniu 2027 r.;
2. limit przychodów bieżącego roku dla stawki CIT 9% w 2027 r. —
   równowartość 2 mln EUR po kursie NBP z pierwszego dnia
   roboczego 2027 r. (4.01.2027), nieznanym w dniu rejestracji;
3. limit odliczenia składki zdrowotnej na podatku liniowym 2027 —
   obwieszczenie MF (poza zestawem rocznym Tax Engine).

Limity EUR oparte na kursie z 1.10.2026 r. (mały podatnik CIT,
limit ryczałtu) zostały zweryfikowane i zarejestrowane 2026-12-22
— patrz sekcja rejestracji powyżej.

Po ogłoszeniu każdego parametru: dopisanie do `ANNOUNCED_2027`,
podstawienie w zestawie rocznym i test regresji — w tej
kolejności, bez zmiany historycznych reguł 2025/2026.

## F-11C przy okazji (osobisty PIT)

Limit ulgi na jedno dziecko (art. 27f ust. 1 i 2a ustawy o PIT)
jest od tego przyrostu TWARDĄ walidacją: dochód (skala + kapitałowe
z art. 30b, pomniejszony o zapłacone składki społeczne; małżonkowie
łącznie) powyżej 56 000 zł (indywidualnie) / 112 000 zł (wspólnie
i samotny rodzic) zeruje ulgę i zgłasza blokadę w wyniku
(`childReliefBlocked`), zamiast dotychczasowego ostrzeżenia przy
testowaniu samej podstawy opodatkowania. Konsekwencja: historyczny
scenariusz C2 (dochód 67 984 zł, jedno dziecko, rozliczenie
indywidualne) — wcześniej liczony z ulgą 1 112,04 zł wbrew ustawie —
jest teraz blokowany; testy jednostkowe i e2e zaktualizowano do
stanu zgodnego z ustawą. Wyjątek dla jedynaka z niepełnosprawnością
(art. 27f ust. 2e, brak limitu) nie jest jeszcze liczony — formularz
nie zbiera danej o niepełnosprawności dziecka; do uzupełnienia przy
rozbudowie formularza ulg.

# Reguły podatkowe 2027 — raport weryfikacji (F-15)

Data weryfikacji: 2026-12-14. Zasada SALDO: reguła istnieje tylko
ze źródłem prawnym i datą ogłoszenia; brak ogłoszenia = jawny brak
reguł w silniku, nigdy ekstrapolacja z poprzedniego roku.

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

Pełny zestaw reguł rocznych `taxYearRules(2027)` NIE jest
zarejestrowany (zwraca `null`, jak wcześniej dla lat bez reguł),
ponieważ nie ogłoszono jeszcze:

1. składki zdrowotnej ryczałtu na 2027 r. — zależy od przeciętnego
   wynagrodzenia w sektorze przedsiębiorstw za IV kwartał 2026 r.;
   obwieszczenie GUS spodziewane w styczniu 2027 r.;
2. limitów EUR 2027 (mały podatnik CIT, limit przychodów ryczałtu) —
   kurs NBP z pierwszego dnia roboczego października 2026 r. do
   weryfikacji w obwieszczeniu MF przed rejestracją reguł;
3. limitu odliczenia składki zdrowotnej na podatku liniowym 2027 —
   obwieszczenie MF.

Po ogłoszeniu każdego parametru: dopisanie do `ANNOUNCED_2027`,
rejestracja pełnych reguł rocznych i test regresji — w tej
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

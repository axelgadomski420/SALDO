# Pojazdy, paliwo, kilometrówka i delegacje (migracja 0055)

Moduł `/vehicles` (Pojazdy i paliwo) oraz `/trips` (Delegacje).
Uprawnienia: `vehicles:read` / `vehicles:manage`. Obliczenia wykonuje
wyłącznie deterministyczny silnik reguł `src/domain/vehicles.ts`
(arytmetyka całkowita w groszach / jednostkach minor waluty obcej) —
żaden LLM nie liczy podatków, kilometrówki ani diet. Brak reguły dla
roku albo kraju oznacza **jawny brak** (status `no_rules` / odmowa
z powodem), nigdy ekstrapolację.

## Wersje reguł i źródła (zweryfikowano 2026-12-15)

| Reguła | Wersja | Źródło |
|---|---|---|
| Odliczenia VAT/PIT-CIT pojazdów | `VEHICLES-TAX-2026.1` (lata 2019–2026) | art. 86a ustawy o VAT; art. 23 ust. 1 pkt 46 ustawy o PIT; art. 16 ust. 1 pkt 51 ustawy o CIT |
| Kilometrówka | `MILEAGE-2023.1` | Rozporządzenie Ministra Infrastruktury z 25.03.2002 r. (Dz.U. nr 27 poz. 271), stawki od 17.01.2023 po nowelizacji (Dz.U. 2023 poz. 5) |
| Diety i ryczałty | `PERDIEM-2023.1` | Rozporządzenie MPiPS z 29.01.2013 r. w sprawie należności z tytułu podróży służbowej (t.j. Dz.U. 2023 poz. 2190) wraz z załącznikiem stawek zagranicznych |

Weryfikacja stawek kilometrówki i diet: publikacje stawek na 2026 r.
zgodne w wielu niezależnych źródłach branżowych (m.in. kalkulatory
podróży służbowych cytujące t.j. Dz.U. 2023 poz. 2190); dieta krajowa
45 zł obowiązuje od 1.01.2023 i pozostaje aktualna w 2026 r. Projekt
podwyżki diet na 2027 r. nie wszedł w życie — silnik dla 2027 r.
zwraca jawny brak reguł podatkowych pojazdów do czasu weryfikacji.

## Odliczenia pojazdów (samochód osobowy)

| Sposób używania | VAT | Koszt PIT/CIT | Warunki |
|---|---|---|---|
| wyłącznie firmowy | 100% | 100% | zgłoszenie VAT-26 **i** pełna ewidencja przebiegu; brak któregokolwiek = **blokada z powodem** (silnik nie obniża po cichu do 50%) |
| mieszany | 50% | 75% | podstawa kosztu = netto + nieodliczony VAT |
| prywatny używany firmowo | 50% | 20% | ewidencja przebiegu |

Pojazd ciężarowy (inny niż samochód osobowy): VAT 100%, koszt 100%.
Pozostałe rodzaje pojazdów: brak zweryfikowanej reguły — odmowa.

Koszt pojazdu istnieje wyłącznie jako prawdziwa faktura kosztowa
z KSeF/OCR (`purchase_invoice_data`). Numer rejestracyjny znaleziony
w treści dokumentu daje jedynie **propozycję** przypisania —
zatwierdza ją człowiek. Potwierdzony koszt może dostać **propozycję**
dekretacji (Wn 401 część kosztowa po limitach / Wn 222 VAT odliczony /
Wn 761 część poza limitem / Ma 240 brutto faktury), którą zatwierdza
człowiek w silniku dekretacji. SALDO nie księguje samo.

## Kilometrówka

Stawki maksymalne za 1 km: samochód osobowy do 900 cm³ — 0,89 zł,
powyżej 900 cm³ — 1,15 zł, motocykl — 0,69 zł, motorower — 0,42 zł
(przed 17.01.2023 odpowiednio 0,52/0,84/0,23/0,14 zł po zaokrągleniu
do grosza). Kwota = km × stawka, half-up co do grosza. Trasy
powtarzalne jako szablony; zestawienie miesięczne generowane jest
jako dokument tekstowy do rozliczenia z pracownikiem/właścicielem
(rozliczenie następuje poza modułem: lista płac albo rozliczenie JDG).

## Karty paliwowe i anomalie spalania

Import CSV (nagłówki PL/EN: data, stacja, litry, kwota brutto,
licznik, rejestracja); duplikaty po śladzie wiersza pomijane
i raportowane. Spalanie liczone z potwierdzonych faktur paliwowych
i transakcji kart oraz przebiegu (ewidencja albo rozpiętość licznika).
Odchylenie > 20% od normy pojazdu to **alert liczbowy do weryfikacji**
(styl jazdy, stan techniczny, błąd danych) — nie oskarżenie i nie
dowód nadużycia.

## Delegacje

Polecenie wyjazdu powstaje jako **sprawa** z terminem rozliczenia
+14 dni typowanym jako **wewnętrzny** — rozporządzenie o podróżach
służbowych wiąże wprost jednostki budżetowe; dla pracodawcy
prywatnego 14 dni to przyjęta praktyka, nie termin ustawowy wobec
pracownika (SALDO typuje uczciwie).

Dieta krajowa 45,00 zł/dobę (§ 7): podróż do 24 h — <8 h: 0,
8–12 h: 50%, >12 h: 100%; dłuższa — pełne doby 100%, ostatnia
rozpoczęta doba do 8 h: 50%, ponad 8 h: 100%. Pomniejszenia za
bezpłatne posiłki: śniadanie 25%, obiad 50%, kolacja 25%.
Nocleg: zwrot do 900,00 zł/dobę (20 × dieta) na rachunek; bez
rachunku ryczałt 67,50 zł (150% diety) za noc z odpoczynkiem
min. 6 h między 21:00 a 7:00. Ryczałt na dojazdy miejscowe:
9,00 zł (20% diety) za każdą rozpoczętą dobę.

Diety zagraniczne (§ 13–14 i załącznik): tabela SALDO obejmuje
kraje zweryfikowane 2026-12-15 w dwóch niezależnych publikacjach
stawek (DE 49 EUR, CZ 41 EUR, AT 57 EUR, FR 55 EUR, IT 53 EUR,
GB 45 GBP, SK 47 EUR, LT 45 EUR, SI 45 EUR, BE 55 EUR, ES 50 EUR,
PT 49 EUR, US 59 USD; limity noclegowe tylko tam, gdzie
zweryfikowane: DE 170, CZ 120, AT 150, FR 200, IT 192 EUR, GB 220 GBP).
Niepełna doba: do 8 h — 1/3, 8–12 h — 50%, >12 h — 100%.
Pomniejszenia za posiłki: 15%/30%/30%. Ryczałt noclegowy bez
rachunku: 25% limitu (gdy limit niezweryfikowany — jawna nota
i koszt przyjęty bez kontroli limitu). Kraj spoza tabeli =
rozliczenie odrzucone z jawnym brakiem reguły.

Rozliczenie pokazuje różnicę wobec zaliczki: dodatnia = dopłata
dla podróżującego, ujemna = zwrot do organizacji. Przeliczenie na
PLN tylko po kursie podanym przez rozliczającego (parametr
`fxRateMillionths`) — SALDO nie zgaduje kursu.

## Ograniczenia

- Rozliczenie delegacji zagranicznej przyjmuje zaliczkę i koszty
  w walucie delegacji; zaliczka w innej walucie wymaga rozliczenia
  poza modułem albo podania kursu.
- Zestawienie kilometrówki jest dokumentem informacyjnym —
  wypłata zwrotu następuje przez listę płac / rozliczenie JDG.
- Tabela diet zagranicznych to podzbiór załącznika do
  rozporządzenia; rozszerzenie wymaga weryfikacji stawki u źródła
  i podbicia wersji reguły.

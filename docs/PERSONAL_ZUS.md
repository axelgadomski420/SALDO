# C3 ZUS obywatela

Migracja 0027, UI `/personal/zus` PL/EN, API `/api/personal-zus`,
uprawnienia `zus:read` / `zus:manage` (agent tylko odczyt).

## Zasada integracji

eZUS nie ma publicznego API dla obywatela (macierz w
`docs/MASTER_AUDIT.md`: `ACCESS_REQUIRES_AGREEMENT` — EWD po
certyfikacji oprogramowania w ZUS). SALDO pracuje wyłącznie na danych
legalnie dostarczonych przez użytkownika: dokumentach, eksportach
i wpisach ręcznych. Wnioski są przygotowane jako sprawy kategorii
`zus` ze szkicem pisma w SALDO MAILBOX i oficjalną ścieżką złożenia
(eZUS, placówka, poczta). Status „wysłane” istnieje tylko po
zarejestrowaniu rzeczywistego potwierdzenia przez użytkownika.
Szacunki są oznaczone jako szacunki z założeniami — nie obietnica
świadczenia. Pisma nie są poradą prawną ani reprezentacją; działanie
w imieniu wymaga pełnomocnictwa ZUS-PEL.

## Zakres

1. **Historia ubezpieczenia** (`zus_periods`, `zus_contributions`,
   `zus_profiles`): okresy zatrudnienia/działalności/zlecenia/
   bezrobocia/opieki nad dzieckiem/nauki/służby/przerw, składki roczne,
   kapitał początkowy i subkonto OFE z datą i źródłem stanu.
   Wykrywanie luk (>1 miesiąc), brakujących dokumentów i okresów
   sprzed 1999 r. bez dowodu (ryzyko kapitału początkowego).
   Okresy nieskładkowe powyżej 1/3 składkowych z ostrzeżeniem.
   Import z PIT-11 (moduł C2) wyłącznie za wyraźną zgodą
   (`consent: true`); składka emerytalna szacowana 19,52% przychodu
   z limitem rocznej podstawy i oznaczona `estimated`.
2. **Kalkulator emerytury** deterministyczny w groszach: kapitał
   (konto + kapitał początkowy + subkonto) waloryzowany scenariuszowo,
   przyszłe składki 19,52% z limitem podstawy 282 600 zł (2026),
   dzielnik z tablicy GUS 2026 dla wieku przejścia, porównanie wieku
   ustawowego/+1/+2/+5, przerwa w składkach jako scenariusz 0 zł,
   gwarancja najniższej emerytury tylko przy wieku i stażu 20/25 lat,
   netto szacunkowe (zdrowotna 9% + PIT ze skalą i kwotą wolną).
3. **Świadczenia**: kwalifikowalność chorobowy (wyczekiwanie 30/90
   dni, 80/100/70%), macierzyński (100% albo 81,5%), opiekuńczy
   (80%, limity 60/14/30 dni), 800+ (dziecko do 18 lat, wniosek
   elektroniczny), renta z tytułu niezdolności (staż 1–5 lat wg wieku
   powstania niezdolności). Kalkulator zasiłku: podstawa =
   przeciętne wynagrodzenie 12 mies. − 13,71%, stawka dzienna /30.
4. **Wnioski i pisma** jako sprawy/MAILBOX: EMP emerytura, ERN renta,
   ZAS-53 chorobowy, ZAM macierzyński, Z-15 opiekuńczy (formularze po
   rozporządzeniu MRPiPS z 27.09.2026 r.), ponowne przeliczenie,
   zaświadczenie o ubezpieczeniu, odwołanie od decyzji.
5. **Decyzje ZUS** (`zus_decisions`): deterministyczna analiza tekstu
   (rodzaj, znak, data, pouczenie o odwołaniu — z dowodami),
   termin odwołania miesiąc od doręczenia przesunięty na dzień
   roboczy; termin `statutory` tylko przy potwierdzonej dacie
   doręczenia, inaczej `predicted`. Alerty przez ALERT ENGINE spraw.

## Źródła (weryfikacja 2026-12-14)

- Ustawa z 17.12.1998 r. o emeryturach i rentach z FUS: wiek
  emerytalny 60/65 (art. 24), wzór emerytury kapitał/dzielnik
  (art. 26), renta art. 57–58, najniższa emerytura art. 87,
  przeliczenie art. 110–113.
- ZUS, „Emerytura w wieku powszechnym” i „Przygotuj się na swoją
  emeryturę” (zus.pl): składka 19,52%, kapitał początkowy za okresy
  sprzed 1999 r., waloryzacja roczna od 1 czerwca i kwartalna,
  podstawa = składki + kapitał początkowy + subkonto.
- Komunikat Prezesa GUS z 25.03.2026 r. w sprawie tablicy średniego
  dalszego trwania życia (M.P. 2026 poz. 319): 60 lat = 268,9 mies.,
  65 lat = 222,7 mies.; tablica w kodzie dla wieku 55–75, wnioski
  1.04.2026–31.03.2027.
- Najniższa emerytura od 1.03.2026: 1 978,49 zł brutto (obwieszczenie
  Prezesa ZUS, M.P. 2026 poz. 220; waloryzacja świadczeń 105,3%,
  M.P. 2026 poz. 202). Staż gwarancji: kobieta 20 lat, mężczyzna
  25 lat okresów składkowych i nieskładkowych.
- Wskaźnik rocznej waloryzacji składek i kapitału początkowego
  w 2026 r.: 109,81%; subkonta: 110,61% (komunikat Prezesa GUS
  z 14.05.2026 r., M.P. 2026 poz. 487).
- Ustawa zasiłkowa z 25.06.1999 r.; rozporządzenie MRPiPS
  z 27.09.2026 r. (Dz.U. poz. 1316) — od 24.10.2026 jeden Z-15,
  jeden ZAM, nowe ZAS-53/Z-3, likwidacja Z-3b.
- ZUS, renta z tytułu niezdolności do pracy (zus.pl): staż 1/2/3/4/5
  lat wg wieku powstania niezdolności, po 30. roku życia zasadniczo
  w ostatnim dziesięcioleciu; formularz ERN, OL-9.
- ZUS, świadczenie wychowawcze 800+ (zus.pl): 800 zł na dziecko do
  18 lat, wniosek wyłącznie elektronicznie (eZUS/Emp@tia/bankowość),
  okres świadczeniowy od 1 czerwca, ciągłość przy wniosku do
  30 kwietnia; ustawa z 11.02.2016 r.
- Odwołanie: art. 477^9 KPC — miesiąc od doręczenia, za pośrednictwem
  oddziału ZUS do sądu okręgowego, sądu pracy i ubezpieczeń
  społecznych; wniesienie bezpłatne (ZUS, karty usług).

## Ograniczenia (jawne)

- Brak API eZUS: stan konta, kapitał początkowy i subkonto użytkownik
  przepisuje z informacji ZUS; SALDO ich nie pobiera ani nie zgaduje.
- Dzielnik tylko z tablicy GUS 2026 (wiek 55–75); przyszłe tablice
  i waloryzacje zmienią wynik — scenariusz waloryzacji wybiera
  użytkownik (100–120%).
- Netto emerytury uproszczone (bez ulg, wspólnego rozliczenia,
  trzynastki/czternastki, potrąceń).
- Termin odwołania przesuwa soboty/niedziele i święta stałe; święta
  ruchome wymagają weryfikacji pouczenia w decyzji.
- Analiza decyzji jest deterministyczna (słowa kluczowe z dowodami),
  nie zastępuje przeczytania decyzji; data doręczenia wymaga
  potwierdzenia użytkownika.
- Import PIT-11: okres roczny i szacunkowa składka; dokładne daty
  zatrudnienia i składki potwierdza dokument/ZUS. Import z płac
  (payroll) dotyczy płatnika, nie historii obywatela — poza zakresem.
- RODO: eksport obejmuje profil/okresy/składki/szacunki/decyzje;
  purge usuwa je jako dane osobiste (dokumenty wg legal hold).

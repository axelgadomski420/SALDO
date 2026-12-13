# Korekty KSeF i faktury korygujące (FA(3) KOR)

Migracja `0012_ksef_corrections.sql`. Ten dokument opisuje zasady
i tylko to, co jest zaimplementowane.

## Źródła oficjalne (zweryfikowano 2026-12-13)

Stan prawny po wejściu w życie obowiązkowego KSeF/FA(3), tj. od
**1 lutego 2026 r.** FA(3) stosuje się także do korekt faktur
pierwotnie wystawionych w FA(1)/FA(2); do korekt wystawionych przed
1.02.2026 stosuje się dotychczasowe brzmienie art. 29a i 86 ustawy
o VAT.

1. MF, *Podręcznik KSeF 2.0 cz. II* (wystawianie i otrzymywanie faktur
   w KSeF), stan prawny 1.02.2026:
   https://ksef.podatki.gov.pl/media/rronoxyt/podrecznik-ksef-20-cz-ii-wystawianie-i-otrzymywanie-faktur-w-ksef-06082026.pdf
2. MF, *Information sheet on the FA(3) logical structure* (broszura
   informacyjna struktury FA(3)), sierpień 2026:
   https://ksef.podatki.gov.pl/media/f2hnwjk2/information-sheet-on-the-fa-3-logical-structure.pdf
3. MF/KSeF, *Dobre praktyki w KSeF*:
   https://ksef.podatki.gov.pl/dobre-praktyki-w-ksef/
4. Ustawa o podatku od towarów i usług, tekst jednolity Dz.U. 2026
   poz. 1263 (art. 29a, 86, 106j, 106na):
   https://eli.gov.pl/api/acts/DU/2026/1263/text.pdf
5. MF, zakres obowiązkowego KSeF / noty korygujące:
   https://ksef.podatki.gov.pl/informacje-ogolne-ksef-20/zakres-obowiazkowego-ksef/
6. Struktura FA(3): namespace
   `http://crd.gov.pl/wzor/2025/06/25/13775/` (patrz docs/KSEF.md).

## Pola FA(3) korekty

- `RodzajFaktury`: `KOR` (faktura podstawowa/uproszczona), `KOR_ZAL`
  (zaliczkowa), `KOR_ROZ` (rozliczająca). SALDO generuje `KOR`;
  faktur zaliczkowych/rozliczających jeszcze nie wystawia, więc
  `KOR_ZAL`/`KOR_ROZ` są poza zakresem (rozpoznawane przy zakupach).
- `PrzyczynaKorekty` — fakultatywna w FA(3) (art. 106j ust. 2a pkt 2:
  korekta *może* zawierać przyczynę); SALDO wymaga jej produktowo,
  bo ustala okres rozliczenia, zwłaszcza in plus.
- `TypKorekty` — fakultatywny, informacyjny skutek w ewidencji VAT:
  `1` data faktury pierwotnej, `2` data wystawienia korekty,
  `3` inna data (też różne daty per pozycja). Nie zastępuje reguł
  ustawowych z art. 29a/86 — SALDO nie wyprowadza okresu wyłącznie
  z tego pola.
- `DaneFaKorygowanej` (powtarzalny, maks. 50 000): 
  `DataWystFaKorygowanej`, `NrFaKorygowanej` oraz albo `NrKSeF=1` +
  `NrKSeFFaKorygowanej` (oryginał w KSeF), albo `NrKSeFN=1`
  (oryginał poza KSeF). Kolejne korekty nadal wskazują fakturę
  pierwotną, nie wcześniejsze korekty. `OkresFaKorygowanej` dotyczy
  korekty zbiorczej (art. 106j ust. 3), `NrFaKorygowany` błędnego
  numeru, `Podmiot1K`/`Podmiot2K` danych stron przed korektą.
  Błędnego NIP nie koryguje się przez Podmiot1K/2K — korekta do zera
  i nowa faktura na właściwy podmiot.
- `P_13_*`/`P_14_*`/`P_15` — zawsze **różnica ze znakiem** wg stawek
  (art. 106j ust. 2 pkt 5), nigdy stan po korekcie. Korekta do zera
  ma ujemne różnice równe kwotom pierwotnym, nie `0.00`. Wyjątek:
  korekta wyłącznie danych niekwotowych — pomija się P_13/P_14,
  `P_15 = 0.00`.
- Wiersze: SALDO używa metody przed/po — wiersz `StanPrzed=1`
  z wartościami pierwotnymi i wiersz po korekcie; podsumowania
  pozostają różnicami.

## Moment rozliczenia VAT

Sprzedawca, korekta in minus (art. 29a ust. 10, 13–15c):

- ustrukturyzowana online: okres wystawienia = przesłania do KSeF
  (art. 29a ust. 13, art. 106na ust. 1); bez dawnego warunku
  dokumentacji uzgodnienia/potwierdzenia odbioru;
- offline24/niedostępność/awaryjna udostępniona przez KSeF: okres
  przesłania do KSeF (ust. 13c); udostępniona poza KSeF określonym
  nabywcom: sprzedawca może obniżyć w okresie przesłania (ust. 13b);
- inna niż ustrukturyzowana: okres otrzymania potwierdzenia odbioru
  przez nabywcę (ust. 13a), z wyjątkami ust. 15.

Sprzedawca, korekta in plus (art. 29a ust. 17): okres zaistnienia
przyczyny zwiększenia podstawy — przyczyna pierwotna (zaniżona cena/
ilość/stawka) cofa rozliczenie do okresu pierwotnego (korekta
ewidencji/JPK za ten okres), przyczyna późniejsza rozlicza się
w okresie jej zaistnienia.

Nabywca (korekta zakupu):

- in minus: obowiązek zmniejszenia VAT naliczonego w okresie
  otrzymania korekty (art. 86 ust. 19a); dla KSeF dzień otrzymania =
  dzień nadania numeru KSeF (art. 106na ust. 3). Jeśli VAT z oryginału
  jeszcze nie odliczono, zmniejszenie w okresie odliczenia;
- in plus: zasady ogólne art. 86 ust. 10/10b — dodatkowe odliczenie
  nie wcześniej niż w okresie otrzymania korekty.

Nota korygująca: od 1.02.2026 art. 106k uchylony — not nie wystawia
się ani w KSeF, ani poza nim; błąd poprawia sprzedawca fakturą
korygującą. Faktury przyjętej w KSeF nie można anulować/edytować/
usunąć.

## Implementacja w SALDO

### Korekta sprzedaży

- Tworzenie z istniejącej faktury (albo dowolnego dokumentu łańcucha):
  przyczyna, TypKorekty, pozycje po korekcie albo różnice ilościowe,
  opcjonalna korekta nazwy/adresu nabywcy (Podmiot2K, bez zmiany NIP).
  Numeracja `KOR/<rok>/<n>` (osobna seria). Kwoty wiersza faktury to
  różnice ze znakiem; pozycje to stan po korekcie; stan przed jest
  snapshotowany (`correction_before`). Korekta do zera, częściowa,
  in plus, in minus, formalna (tylko dane stron).
- Łańcuch: kolejna korekta odnosi się do ostatniego skutecznego stanu
  (przyjęta/wystawiona offline), `DaneFaKorygowanej` wskazuje korzeń.
  Oczekująca korekta w łańcuchu blokuje równoległą.
- Blokady: szkic (popraw szkic), wysyłana/nieuzgodniona (brak numeru
  KSeF — najpierw uzgodnij), odrzucona (wystaw nową). Faktura
  importowana bez numeru KSeF: wyłącznie jawnie oznaczona ścieżka
  poza KSeF (`issued_offline`, XML KOR z Evidence ID, nigdy ponowna
  wysyłka do KSeF); przy in minus rozliczenie VAT dopiero po zapisaniu
  potwierdzenia odbioru przez nabywcę.
- Wysyłka istniejącym adapterem KSeF: idempotencja, claim przed
  wysyłką, `needs_reconciliation` przy niejednoznacznym wyniku, UPO.
  Po przyjęciu korekty in minus okres rozliczenia aktualizuje się na
  dzień nadania numeru KSeF (acquisitionDate, Europe/Warsaw).
- Waluta obca: korekta dziedziczy walutę i kurs NBP faktury
  pierwotnej; różnica PLN liczona tym kursem (P_14_xW ze znakiem).

### Korekta zakupu

- Rozpoznawana z XML FA(3) przy synchronizacji KSeF i uploadzie
  (`RodzajFaktury=KOR/KOR_ZAL/KOR_ROZ`, DaneFaKorygowanej, przyczyna,
  TypKorekty). Powiązanie z oryginałem po numerze KSeF, potem po
  NIP sprzedawcy + numerze faktury korygowanej.
- Kolejka potwierdzenia: oczekująca korekta nie rusza VAT naliczonego,
  rejestrów, JPK ani dekretacji. Potwierdzenie ustala datę otrzymania
  (z metadanych KSeF albo podaną przez użytkownika) i okres
  rozliczenia = okres otrzymania. Duplikat (ten sam sprzedawca +
  numer potwierdzonej korekty) blokuje ponowne potwierdzenie.

### Rozliczenie i rozrachunki

- Tax Engine, rejestry VAT i JPK_V7 biorą korekty sprzedaży w okresie
  `vat_settlement_date` (tylko skuteczne: przyjęte/wystawione
  offline/importowane), a korekty zakupu potwierdzone w okresie
  otrzymania. JPK pokazuje różnicę per stawka (K_* ze znakiem),
  numer korekty i jej numer KSeF/BFK; oczekująca korekta zakupowa
  w okresie blokuje generowanie JPK, niepotwierdzona korekta offline
  in minus daje ostrzeżenie.
- Dekretacja: propozycje `sales-correction`/`purchase-correction`
  z liniami ze znakiem różnicy (in minus odwraca strony), data wpisu
  = okres rozliczenia. Korekta formalna (zero) nie ma propozycji.
- Rozrachunki/twin/raporty: skuteczne korekty agregowane do należności
  korzenia / zobowiązania oryginału; wiersze korekt nie są osobnymi
  pozycjami otwartymi (bez podwójnego liczenia). Kandydaci dopasowań
  bankowych: kwota korzenia po korektach.
- Mandat PCAFE: akcja `send-correction-ksef` z limitami jak faktura
  (wartość bezwzględna różnicy brutto; symulacja ze znakiem).
  ACCOUNTANT/GUARDIAN: ustalenia o korektach oczekujących,
  niepowiązanych i bez potwierdzenia odbioru.
- UI faktur PL/EN: wystaw korektę, podgląd przed/po z różnicami per
  stawka, łańcuch korekt, status KSeF, pobranie XML, kolejka korekt
  zakupowych.

## Pominięcia / ograniczenia

- Korekta zbiorcza (wiele DaneFaKorygowanej, OkresFaKorygowanej)
  rozpoznawana przy zakupach (liczba powiązań), ale nie generowana
  przy sprzedaży.
- `KOR_ZAL`/`KOR_ROZ`: brak faktur zaliczkowych/rozliczających
  w SALDO.
- Korekta błędnego numeru faktury (`NrFaKorygowany`) i danych
  sprzedawcy przez UI (API przyjmuje dane sprzedawcy; UI tylko
  nabywcy).
- Ścieżki offline24/awaryjna KSeF (art. 29a ust. 13b/13c) — SALDO
  wysyła wyłącznie online; korekta do oryginału spoza KSeF idzie
  ścieżką poza KSeF, mimo że FA(3) dopuszcza `NrKSeFN` w KSeF.
- Korekta walutowa: kurs faktury pierwotnej dla całej różnicy;
  osobny kurs dla przyczyny in plus z późniejszej daty nie jest
  rozróżniany. XML walutowy nadal bez walidacji XSD.
- Zakup in minus, gdy VAT z oryginału jeszcze nie odliczono
  (art. 86 ust. 19a zd. 2), import usług/WNT/reverse charge
  (ust. 19c) oraz eksport/WDT in plus (art. 29a ust. 18) — okres
  otrzymania/przyczyny podaje użytkownik, SALDO nie rozróżnia tych
  przypadków automatycznie.
- Brak testu na prawdziwym tokenie KSeF (środowisko testowe MF) —
  jak cała wysyłka KSeF, czeka na token właściciela.

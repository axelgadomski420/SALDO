# Magazyn i faktury zaliczkowe (migracja 0018)

Moduł SALDO INVENTORY: produkty, magazyny, dokumenty magazynowe
PZ/WZ/RW/PW/MM i korekty inwentaryzacyjne, wycena FIFO albo średnia
ważona, koszt własny sprzedaży (COGS) propozycją dekretacji, zamówienia
oraz faktury zaliczkowe ZAL i rozliczeniowe ROZ w strukturze FA(3)
z wysyłką do KSeF i korektami KOR_ZAL/KOR_ROZ. UI `/inventory` PL/EN,
API `/api/inventory`, wybór produktu na pozycjach faktur (`/invoices`).

## Magazyn

- **Produkty**: SKU unikalne per organizacja, nazwa, jednostka, stawka
  VAT (23/8/5/0/zw), cena sprzedaży netto, kod GTU (GTU_01–GTU_13),
  poziom alarmowy stanu, aktywność. Import CSV (separator `;` albo `,`,
  nagłówki PL/EN, kwoty `12,34`/`12.34`, błędy per wiersz, istniejące
  SKU aktualizowane).
- **Magazyny**: kod i nazwa; pierwszy magazyn jest domyślny.
- **Dokumenty magazynowe**: PZ (przyjęcie), WZ (wydanie), RW (rozchód
  wewnętrzny), PW (przychód wewnętrzny), COUNT (korekta
  inwentaryzacyjna do stanu docelowego), MM (przesunięcie
  międzymagazynowe, obie nogi pod jednym numerem). Numeracja
  `<TYP>/<rok>/<seq>` per organizacja. Każdy ruch generuje dokument
  z Evidence ID i — poza MM — propozycję dekretacji.
- **Wycena per organizacja**: FIFO (warstwy kosztowe, ostatnia jednostka
  warstwy bierze całą pozostałą wartość — grosze nie zostają w pustej
  warstwie) albo średnia ważona (wydanie całości bierze całą wartość
  stanu). Ilości w mili-jednostkach, pieniądze w groszach, obliczenia
  deterministyczne (BigInt, zaokrąglenie half-up). Zmiana metody wpływa
  na kolejne wydania; istniejące warstwy i wartości nie są przeliczane
  wstecznie.
- **Stan ujemny**: domyślnie blokowany (409 z polskim komunikatem);
  organizacja może go jawnie zezwolić w ustawieniach. Niedobór przy
  wycenie jest jawny (shortage), nigdy cicho zerowany.
- **PZ z faktury zakupowej**: tylko z potwierdzonej ekstrakcji faktury
  zwykłej albo rozliczeniowej (zaliczka ZAL nie jest dostawą); pozycje
  mapuje użytkownik (ekstrakcja nie ma pozycji), wartość PZ nie może
  przekroczyć netto faktury, drugie PZ z tego samego dokumentu jest
  blokowane (409). Propozycja zakupu jest wtedy kierowana na konto 300
  Rozliczenie zakupu, żeby nie zdublować towaru i zobowiązania.
- **WZ do faktury sprzedażowej**: pozycje faktury powiązane z produktami
  (wybór produktu na fakturze), tylko faktura zwykła albo rozliczeniowa,
  idempotentnie (istniejące WZ jest zwracane). Opcjonalne automatyczne
  WZ po przyjęciu faktury przez KSeF (ustawienie organizacji; błąd WZ
  zapisuje się w `last_error`, nie cofa przyjęcia w KSeF).
- **Alerty niskiego stanu**: stan ≤ poziom alarmowy → sygnał SCOUT
  (ustalenie z dowodem `inventory-item`, deduplikacja per produkt)
  i lista w podsumowaniu magazynu/twinie.
- **Wartość zapasów** w bilansie raportów (linia Zapasy z ewidencji
  magazynowej), Digital Twin (`inventory` z proweniencją calculated)
  i podsumowaniu `/inventory`.

### Schematy dekretacji (propozycje — księguje człowiek albo mandat)

| Dokument | Wn | Ma |
| --- | --- | --- |
| PZ | 330 Towary | 300 Rozliczenie zakupu |
| WZ (COGS) | 731 Koszt własny sprzedaży | 330 Towary |
| RW | 401 Zużycie materiałów | 330 Towary |
| PW | 330 Towary | 760 Pozostałe przychody operacyjne |
| COUNT niedobór | 761 Pozostałe koszty operacyjne | 330 Towary |
| COUNT nadwyżka | 330 Towary | 760 Pozostałe przychody operacyjne |
| MM | — (bez propozycji) | — |

Nowe konta w planie kont: 241 Zaliczki otrzymane, 242 Zaliczki
wpłacone (oba plany) oraz 300 i 731 także w uproszczonym planie JDG
(26 → 30 kont).

Uwaga KPiR: ścieżka dokumentowa nadal ujmuje koszt zakupu towarów przy
dostawie; ścieżka księgowa ujmuje zaksięgowany COGS z WZ. Przy
jednoczesnym używaniu obu ścieżek pilnuj, by koszt nie był liczony
dwukrotnie — raporty preferują księgi, gdy istnieją zaksięgowane wpisy.

## Zamówienia i faktury zaliczkowe

- **Zamówienie** `ZAM/<rok>/<seq>`: nabywca, pozycje (opcjonalnie
  powiązane z produktami), waluta PLN/EUR/USD, podstawa zwolnienia dla
  stawki zw. Anulowanie tylko bez faktur zaliczkowych/rozliczeniowych.
- **ZAL** `ZAL/<rok>/<seq>`: po otrzymaniu zaliczki. Kwoty nagłówka
  i pozycji są **przyrostowe** (tylko ta zaliczka), więc rejestry/JPK
  sumują je bez podwójnego liczenia. VAT z kwoty brutto wg wzoru
  art. 106f ust. 1 pkt 3: `KP = ZB × SP / (100 + SP)`. Podział jednej
  zaliczki brutto między stawki VAT: MF nie określa algorytmu — decyzja
  produktowa SALDO: proporcjonalnie do brutto zamówienia per stawka,
  reszta największych reszt co do grosza; zaliczka domykająca do 100%
  alokuje dokładnie zamówienie minus wcześniejsze zaliczki per stawka.
  Kolejne zaliczki do tego samego zamówienia są obsługiwane; zaliczka
  domykająca z więcej niż jedną zaliczką niesie `FakturaZaliczkowa`
  do wcześniejszych (art. 106f ust. 4).
- **ROZ** `ROZ/<rok>/<seq>`: po dostawie, wymaga co najmniej jednej
  wcześniejszej zaliczki (bez zaliczki zwykła faktura VAT). Nagłówek
  tylko reszta (pełna sprzedaż minus zaliczki per stawka), pozycje
  pełne wartości końcowe (mogą różnić się od zamówienia), dopłata albo
  zwrot w `amountDueMinor`. ROZ zerowa po zaliczce 100% jest dozwolona
  (P_15 = 0, bez podsumowań VAT).
- **Korekty**: KOR_ZAL (nowa kwota brutto zaliczki, 0 = do zera;
  `StanPrzedZ`, P_15ZK, `WartoscZamowienia` po korekcie) i KOR_ROZ
  (pozycje końcowe po korekcie, różnica przyrostu, powtórzone
  `FakturaZaliczkowa`). Rozliczenie VAT korekt wg art. 29a/86 jak dla
  korekt zwykłych (docs/KSEF_CORRECTIONS.md).
- **Okresy VAT bez podwójnego liczenia**: ZAL w okresie otrzymania
  zaliczki (art. 19a ust. 8), ROZ tylko reszta w okresie dostawy.
  Przychód: ZAL 0, ROZ pełne netto przy dostawie. Rozrachunki: ZAL
  opłacona (nie jest należnością), ROZ należność = dopłata.
  Zakupowo lustrzanie: zaliczka wpłacona nie jest kosztem, ROZ pełny
  koszt przy dostawie.
- **Dekretacja**: ZAL Wn 200 (brutto) / Ma 241 (netto) / Ma 221 (VAT);
  ROZ Wn 200 (dopłata) + Wn 241 (netto zaliczek) / Ma 700 (pełne netto)
  / Ma 221 (VAT od reszty). Zakup: Wn 242 + Wn 222 / Ma 201; ROZ
  zakupowa Wn koszt/300 (pełne netto) + Wn 222 (reszta) / Ma 201
  (dopłata) + Ma 242 (netto zaliczek).
- **KSeF**: wysyłka ZAL/ROZ/KOR_ZAL/KOR_ROZ istniejącą ścieżką faktur
  (UPO, `needs_reconciliation` przy niejednoznacznym wyniku, nigdy
  automatyczna ponowna wysyłka); mandaty `send-invoice-ksef` obejmują
  ZAL/ROZ, `send-correction-ksef` KOR_ZAL/KOR_ROZ. Dopasowanie bankowe:
  wpłata zaliczki pasuje do ZAL, dopłata do ROZ.

### FA(3) — zasady zaimplementowane

- `RodzajFaktury`: ZAL / ROZ / KOR_ZAL / KOR_ROZ (art. 106b ust. 1
  pkt 4, 106f, 106j). Kolejność elementów `Fa`: …, Adnotacje,
  RodzajFaktury, blok korekty, `FakturaZaliczkowa`, `FaWiersz`, …,
  `Zamowienie` jako ostatni element.
- ZAL: data otrzymania w `P_6`, gdy różna od `P_1`; P_13/P_14/P_15
  tylko zaliczka; `FaWiersz` pominięty; `Zamowienie` z
  `WartoscZamowienia` (z VAT) i wierszami `P_7Z/P_8AZ/P_8BZ/P_9AZ/
  P_11NettoZ/P_11VatZ/P_12Z/GTUZ`.
- ROZ: P_13/P_14/P_15 tylko reszta; `FaWiersz` pełne wartości;
  `Zamowienie` pominięte; `FakturaZaliczkowa` do wszystkich zaliczek
  (`NrKSeFFaZaliczkowej` albo `NrKSeFZN=1` + `NrFaZaliczkowej`).
- Terminy: ZAL do 15. dnia miesiąca po miesiącu otrzymania, nie
  wcześniej niż 60 dni przed otrzymaniem (art. 106i ust. 2 i 7 pkt 2);
  ROZ analogicznie od dostawy. Zaliczka i dostawa w tym samym miesiącu:
  brak obowiązku ZAL (art. 106b ust. 1a).

## Źródła (oficjalne MF, dostęp 2026-12-13)

- MF, *Podręcznik KSeF 2.0 cz. II — Wystawianie i otrzymywanie faktur
  w KSeF* (stan prawny 1.02.2026):
  https://ksef.podatki.gov.pl/media/rronoxyt/podrecznik-ksef-20-cz-ii-wystawianie-i-otrzymywanie-faktur-w-ksef-06082026.pdf
- MF, *Information sheet on the FA(3) logical structure*:
  https://ksef.podatki.gov.pl/media/f2hnwjk2/information-sheet-on-the-fa-3-logical-structure.pdf
- Ustawa o podatku od towarów i usług, tekst jednolity Dz.U. 2026
  poz. 1263: https://eli.gov.pl/api/acts/DU/2026/1263/text.pdf
  (art. 19a ust. 8, 29a, 86, 106b, 106e, 106f, 106i, 106j, 106na)
- MF KSeF 2.0, faktura ustrukturyzowana i struktura logiczna FA:
  https://ksef.podatki.gov.pl/informacje-ogolne-ksef-20/faktura-ustrukturyzowana-i-struktura-logiczna-fa/
- MF KSeF 2.0, numer KSeF i zbiorczy identyfikator:
  https://ksef.podatki.gov.pl/informacje-ogolne-ksef-20/numer-ksef-i-zbiorczy-identyfikator/

## Ograniczenia (jawne)

- Brak wariantu tego samego miesiąca z `ZaliczkaCzesciowa` na ROZ
  (art. 106b ust. 1a + 106e ust. 1a) i brak jednej ZAL na wiele
  zaliczek (`ZaliczkaCzesciowa`, maks. 31) — każda zaliczka ma własną
  fakturę ZAL.
- Pozycje PZ mapuje użytkownik (ekstrakcja zakupowa nie przechowuje
  pozycji faktury); wartość PZ jest walidowana wobec netto faktury.
- Rozliczeniowa faktura zakupowa: netto wcześniejszych zaliczek jest
  przybliżane sumą zaliczek tego samego sprzedawcy (NIP) ograniczoną
  do pełnego netto — brak powiązania zakupu z zamówieniem zakupowym.
- XML FA(3) nie jest walidowany wobec XSD; KSeF nie był testowany
  z prawdziwym tokenem MF (jak reszta integracji KSeF).
- Zaliczka na WDT nie jest fakturowana (brak obowiązku podatkowego) —
  SALDO nie blokuje tego automatycznie; nie wystawiaj ZAL do WDT.
- Eksport RODO obejmuje produkty/magazyny/ruchy/zamówienia/ustawienia;
  purge usuwa je w kolejności dzieci przed rodzicami, a przy legal
  hold odłącza osoby (created_by/updated_by).

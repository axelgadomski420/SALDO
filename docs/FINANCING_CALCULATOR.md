# Kalkulator finansowania (faktoring, pożyczka, ubezpieczenia)

Moduł `/financing` (migracja 0052, `src/domain/financing.ts`,
`src/server/financing/`, `src/app/api/financing/`). Decyzja właściciela
2026-12-14/15: kalkulator działa w aplikacji, finalnie klient przechodzi
do dostawcy. **SALDO nie ma umowy partnerskiej z żadnym dostawcą
finansowania, nie ma ich API i niczego nie wysyła ani nie składa wniosku
w imieniu klienta.** Przekierowanie to zwykły link zewnętrzny
(`window.open` z `noopener` po stronie klienta); kliknięcie zapisujemy
w audycie wyłącznie jako fakt kliknięcia (dostawca, rodzaj produktu,
czas) — bez kwot i danych faktur (`financing_redirect_clicks`).

## Zasady obliczeń

- Deterministycznie, w groszach, arytmetyka całkowita (BigInt),
  zaokrąglenie half-up. Żaden LLM nie liczy finansów.
- Każda taryfa ma źródło i datę weryfikacji. Taryfa starsza niż 180 dni
  (`TARIFF_FRESHNESS_DAYS`) pokazuje się jako „do potwierdzenia
  u dostawcy” i **nie jest liczona**.
- Stawki „od …” i koszty ustalane indywidualnie mają status
  `estimate_minimum` (szacunek przy stawce minimalnej) albo
  `individual` (bez kwoty) — nigdy udawanej dokładnej ceny.
- Oferta niespełniająca warunków brzegowych jest pokazana jako
  odrzucona z wyszczególnionymi powodami, nie ukrywana.
- Ranking: oferty policzone (po koszcie rosnącym), potem szacunki,
  potem „do potwierdzenia”, na końcu odrzucone.

## Taryfy — faktoring (weryfikacja 2026-12-14)

Źródła: opublikowane taryfy i strony produktowe dostawców oraz
porównania rynku faktoringu z grudnia 2026 r. (m.in. ranking
Hack'celeration i faktoringdlafirm.com); URL źródła zapisany przy
każdej taryfie w kodzie.

| Dostawca | Model kosztu w kalkulatorze | Warunki brzegowe |
|---|---|---|
| mBank — Finansowanie faktur | 2% wartości faktury, flat | termin 14–30 dni; wymaga konta w mBanku (ostrzeżenie — SALDO nie weryfikuje konta); wypłata deklarowana ok. 15 min |
| ING — Faktoring online | 2,1% wartości faktury, flat; pierwsza faktura 0 zł (flaga użytkownika) | termin do 30 dni; limit 400 000 zł |
| NFG — eFaktoring | od 2,49% za każdy rozpoczęty okres 30 dni → status `estimate_minimum` | termin 7–90 dni; faktura od 200 zł; limit startowy do 120 000 zł; zaliczka do 100%; cesja cicha albo jawna |
| SMEO — Faktoring online | prowizja 0,12%/dzień + odsetki 0,037%/dzień + 99 zł/mies. za utrzymanie limitu (za każdy rozpoczęty miesiąc finansowania) | limit do 5 000 000 zł; koszt bez VAT od prowizji/opłat |
| PragmaGO — Faktoring | od 0,95%/mies. → status `estimate_minimum`, bez opłaty wstępnej (0–5%) | faktury do 120 dni; limit współpracy od 100 000 zł (ostrzeżenie przy mniejszej fakturze); koszt finalny indywidualny |

## Taryfy — pożyczka (weryfikacja 2026-12-14)

| Dostawca | Model | Uwagi |
|---|---|---|
| PragmaCash / Brutto.pl (PragmaGO) | od 3,3%/mies. od kwoty początkowej → harmonogram przy stawce minimalnej, raty równe kapitałowo z korektą groszową w ostatniej racie | kwota 3 000–250 000 zł, do 12 mies.; status `estimate_minimum` |
| SMEO — Pożyczka ratalna | brak policzalnej taryfy publicznej → status `individual`, bez kwoty | limit do 200 000 zł; wycena wyłącznie u dostawcy |

## Ubezpieczenia

Katalog zakresów (OC działalności, majątkowe, cyber, D&O, NNW grupowe,
OC zawodowe) z odesłaniem do PZU, Warty, UNIQA, AXA i porównywarki
Rankomat. **SALDO nie sprzedaje polis i nie pośredniczy w ich zawarciu
(brak statusu agenta ubezpieczeniowego w rejestrze KNF)** — składki nie
pokazujemy, bo żaden z tych dostawców nie publikuje policzalnej taryfy
dla tych produktów; przy każdym produkcie widnieje „wycena u dostawcy”.

## Granice prawne (widoczne w UI)

„SALDO nie jest pośrednikiem kredytowym, firmą faktoringową ani agentem
ubezpieczeniowym. Kalkulator ma charakter informacyjny i nie stanowi
oferty w rozumieniu Kodeksu cywilnego ani rekomendacji; warunki finalne
ustala dostawca po własnej ocenie. Przekierowanie prowadzi na stronę
dostawcy — SALDO nie przekazuje mu Twoich danych.”

## Powiązania

- **Sugestia faktoringu**: deterministyczna reguła — co najmniej jedna
  należność przeterminowana ≥ 14 dni z saldem otwartym (ta sama
  definicja salda co w COLLECTIONS: brutto − potwierdzone dopasowania
  bankowe − alokacje wpłat). Oznaczona jako sugestia, nie rekomendacja.
- **Koszt po fakcie**: użytkownik rejestruje faktycznie poniesiony koszt
  z dokumentu dostawcy; powstaje wyłącznie **propozycja** dekretacji
  Wn 751 Koszty finansowe / Ma 130 Rachunek bankowy
  (`posting_proposals.source_type = 'financing-cost'`), zatwierdzana
  przez człowieka w istniejącym silniku dekretacji. Organizacja bez
  pełnej księgowości (brak kont 751/130) dostaje jawną odmowę z
  wyjaśnieniem, nie fałszywą propozycję.

## Aktualizacja taryf

1. Zweryfikuj stawkę u źródła (strona produktowa/cennik dostawcy).
2. Zmień wpis w `FACTORING_TARIFFS` / `LOAN_TARIFFS`
   w `src/domain/financing.ts` wraz z `source.name` i `source.verifiedAt`.
3. Zaktualizuj tabelę w tym dokumencie i testy w `tests/financing.test.ts`.
4. Taryfy niezweryfikowane > 180 dni same przechodzą w status
   „do potwierdzenia” — to celowy bezpiecznik, nie błąd.

## Ograniczenia uczciwie

- Kalkulator liczy koszt finansowania, nie zdolność ani decyzję
  dostawcy; ocena kontrahenta może zmienić stawkę (NFG, PragmaGO).
- SMEO: opłata za utrzymanie limitu jest kosztem współpracy, nie jednej
  faktury — w wyliczeniu jednofakturowym liczona za rozpoczęte miesiące
  finansowania, co zawyża koszt jednostkowy przy wielu fakturach.
- Zaliczka: gdy dostawca nie publikuje % zaliczki, przyjmujemy do 100%
  i oznaczamy to w wyniku.
- Brak integracji zwrotnej: SALDO nie wie, czy klient zawarł umowę
  u dostawcy; koszt księgowany jest tylko po ręcznej rejestracji.

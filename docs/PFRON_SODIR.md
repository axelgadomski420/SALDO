# PFRON / SODiR — etap 1 (migracja 0050)

Moduł dofinansowań PFRON dla pracodawców zatrudniających osoby
z niepełnosprawnościami oraz refundacji Wn-U-G dla osoby
niepełnosprawnej prowadzącej działalność. Etap 1 obejmuje rejestr
orzeczeń, kalkulator dofinansowań, pakiety Wn-D + INF-D-P jako dane
przygotowawcze i termin w kalendarzu obowiązków. **Etap 2
(kalkulator wpłat DEK na PFRON) jest poza zakresem.**

## Źródła prawne (zweryfikowane 2026-12-14)

Ustawa z 27.08.1997 r. o rehabilitacji zawodowej i społecznej oraz
zatrudnianiu osób niepełnosprawnych, tekst jednolity Dz.U. z 2026 r.
poz. 884 (odczyt pełnego tekstu art. 25a i 26a):

| Reguła | Podstawa | Wartość |
| --- | --- | --- |
| Stawka miesięczna za pełny etat: znaczny / umiarkowany / lekki | art. 26a ust. 1 | 2760 / 1550 / 575 zł |
| Zwiększenie za schorzenie specjalne (choroba psychiczna, upośledzenie umysłowe, całościowe zaburzenia rozwojowe, epilepsja, niewidomi) | art. 26a ust. 1b | +1380 / +1035 / +690 zł |
| Proporcja do wymiaru czasu pracy | art. 26a ust. 6 | etat × okres zatrudnienia w miesiącu |
| Limit kosztów płacy (definicja kosztów: art. 2 pkt 4a) | art. 26a ust. 4 | 75% kosztów u pracodawcy wykonującego działalność gospodarczą, 90% u pozostałych |
| Blokada przy ≥25 etatach i wskaźniku OzN < 6% | art. 26a ust. 1a | brak dofinansowania |
| Blokada: umiarkowany/lekki z prawem do emerytury | art. 26a ust. 1a1 pkt 1 | brak dofinansowania |
| Blokada: wynagrodzenie niewypłacone na rachunek pracownika | art. 26a ust. 1a1 pkt 2 | brak dofinansowania |
| Refundacja Wn-U-G składek emerytalnych i rentowych OzN na działalności | art. 25a ust. 1 pkt 1, ust. 1a | 100% (znaczny) / 60% (umiarkowany) / 30% (lekki) |
| Termin Wn-D + INF-D-P | art. 26c ust. 1 + rozporządzenie (wzory) | do 25. dnia miesiąca po okresie |

Uwaga o limicie kosztów: ustawa mówi 90% jako zasadę i 75% dla
pracodawcy wykonującego działalność gospodarczą — tak jest
zaimplementowane (parametr `businessActivity`, domyślnie prawda).

Stawki obowiązują za okresy od lipca 2024 r.; parametry zakodowane
dla 2025 i 2026 (`PFRON-26A-<rok>.1`, `PFRON-25A-<rok>.1`). Rok bez
zweryfikowanych parametrów zwraca jawny brak reguł — bez ekstrapolacji.

## Rejestr orzeczeń (RODO — szczególna kategoria danych)

- Tabela `employee_disability_certificates`: stopień, flaga
  schorzenia specjalnego, daty ważności, organ orzekający.
- **Symbol przyczyny i numer orzeczenia wyłącznie jako szyfrogram**
  AES-256-GCM (klucz HR, ten sam mechanizm co PESEL/IBAN). Symbol
  jest przechowywany tylko wtedy, gdy jest potrzebny do zwiększenia
  (art. 26a ust. 1b); w odpowiedziach API występuje wyłącznie flaga
  `hasCauseSymbol`, a odsłonięcie wymaga osobnej akcji
  (`payroll:run`) i pisze zdarzenie audytu
  `pfron.certificate.cause_symbol_revealed`.
- Dostęp: odczyty `hr:read`, zapisy i wyliczenia `payroll:run`
  (guard organizacji, jak w kadrach). Każdy odczyt rejestru pisze
  audyt (`pfron.certificates.read`).
- Nowe orzeczenie zastępuje poprzednie aktywne (status
  `superseded`, historia zostaje).
- Alerty ważności 30/14/3 dni przed końcem ważności: detekcja
  proaktywna (job `proactive-detection`) tworzy sygnały z kluczem
  dedupe `pfron:certificate-expiry:<id>:<etap>` — jeden alert na etap.

## Kalkulator dofinansowań (Wn-D)

`POST /api/pfron action=calculate-subsidy` liczy z zatwierdzonej
listy płac okresu: koszty płacy per pracownik z wyniku listy
(brutto + składki pracodawcy z definicji art. 2 pkt 4a, bez PPK),
etat z umowy, dni zatrudnienia jako część wspólna umowy i ważności
orzeczenia w miesiącu, wskaźnik OzN z etatów listy płac. Wynik to
wyliczenie z rozbiciem i podstawą prawną zapisane w
`pfron_subsidy_calculations` (snapshot wejść i wyniku z wersją
reguły) — **nie obietnica wypłaty**; decyzję podejmuje PFRON.

## Pakiet Wn-D + INF-D-P — dane przygotowawcze

`build-package` tworzy kolejną wersję pakietu (`pfron_packages`;
korekta = nowa wersja, poprzednie zostają) z sumą dofinansowań
i pozycjami per pracownik (PESEL wyłącznie w masce). Statusy:
`prepared` → `submitted_manually` → `paid_confirmed`.

Złożenie rejestruje człowiek po faktycznym złożeniu w SODiR:
wymagany dowód (np. numer UPO), system tworzy sprawę
(`SPRAWA/...`, instytucja PFRON) powiązaną z pakietem. **SALDO nie
wysyła wniosków do SODiR** — brak zweryfikowanego publicznego API
PFRON; status nigdy nie udaje wysyłki.

## Kalendarz obowiązków

Organizacje z aktywnymi orzeczeniami dostają miesięczny termin
`pfron-wn-d` (25. dzień następnego miesiąca, typ ustawowy, reguła
`pl.pfron.wn-d-deadline`) z przesunięciem na dzień roboczy
(25.12 → następny dzień roboczy).

## Digital Twin / Future

Pakiety `prepared` i `submitted_manually` występują w prognozie jako
`expectedInflows` (wpływy oczekiwane) — raportowane na ekranie
Future, **nie wchodzą do wolnej gotówki ani żadnego scenariusza**.
Dopiero `paid_confirmed` znika z oczekiwanych (wpływ jest wtedy
rzeczywistym saldem bankowym).

## Wn-U-G

`create-wnug` liczy refundację z opłaconych składek emerytalnych
i rentowych (100/60/30% wg stopnia, art. 25a) jako dane
przygotowawcze per miesiąc; warunek opłacenia w całości i terminie
(uchybienie >14 dni blokuje — art. 25a ust. 4). Wniosek składa
człowiek w SODiR.

## F-11C — domknięcie

Rejestr orzeczeń zasila wyjątek jedynaka z niepełnosprawnością
w PIT: flaga `onlyChildDisabled` przy uldze na dzieci (kolumna
`personal_reliefs.only_child_disabled`) wyłącza twardy limit
dochodu ulgi na jedno dziecko zgodnie z art. 27f ust. 2e ustawy
o PIT. Wcześniej (migracja 0047) wyjątek nie był liczony, bo
formularz nie zbierał tej danej.

## Testy

- `tests/pfron.test.ts` — stawki i limity art. 26a co do grosza,
  proporcje, blokady, Wn-U-G, alerty 30/14/3, termin Wn-D,
  kalendarz z flagą, wyjątek F-11C.
- `tests/services-db.test.ts` — pełny przepływ na prawdziwej bazie:
  orzeczenie szyfrowane → lista płac → blokada przed wypłatą →
  4140 zł po wypłacie → pakiet → sprawa → Wn-U-G → izolacja tenanta.
- E2E HTTP — scenariusz PFRON przy liście płac 2026-11.

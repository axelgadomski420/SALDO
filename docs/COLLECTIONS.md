# SALDO COLLECTIONS — windykacja i przypomnienia

Moduł należności przeterminowanych: sekwencje przypomnień, odsetki,
rekompensata, noty odsetkowe, alokacja wpłat, obietnice, spory, plany
ratalne, wezwania przedsądowe, pakiety eskalacji i ulga na złe długi
VAT. Ekran `/collections` (PL/EN), API `/api/collections`, migracja
`0021_collections.sql`, uprawnienia `collections:read/manage`.

## Zasada bezpieczeństwa wysyłki

- Windykacja jest **wyłączona domyślnie**; włączenie to jawna decyzja
  organizacji.
- Automatyczny skan (OPERATOR `collections-run`, harmonogramowalny)
  **nie wysyła e-maili**. Tworzy wyłącznie operacje PCAFE
  `send-receivable-reminder` z gotowym szablonem i kwotą — wykonanie
  następuje mandatem (limity, godziny, kill switch) albo decyzją
  człowieka w kolejce autonomii. Dziennik przypomnień synchronizuje
  status po wykonaniu operacji.
- Ręczna wysyłka przez człowieka idzie istniejącą ścieżką SMTP
  (`sendAuthEmail`); brak SMTP to jawne 503 i wpis `failed` w
  dzienniku, nigdy atrapa sukcesu.
- Sekwencja zatrzymuje się po: spłacie, aktywnej obietnicy płatności,
  sporze, wstrzymaniu, planie ratalnym i eskalacji. Tylko najpóźniejszy
  wymagalny krok jest akcjonowany — zaległe kroki są oznaczane
  `skipped`, bez hurtowej wysyłki. Unikalny `(case_id, step_offset)`
  blokuje podwójną wysyłkę tego samego kroku.

## Sekwencje i szablony

Konfigurowalne per organizacja i per kontrahent (kontrahent wygrywa).
Domyślnie: −3 dni (friendly), dzień terminu (friendly), +7 (firm),
+21 (firm), +45 (final). Szablony PL/EN z polami `{numer} {kwota}
{termin} {kontrahent} {dni} {odsetki} {razem}`; język wg organizacji.
1–12 kroków, offset −60..365, unikalne offsety.

## Odsetki — źródła i stawki

Stawki zaszyte wyłącznie z oficjalnych obwieszczeń, z datami
obowiązywania w `src/domain/collections.ts`. Dzień poza zakresem =
jawny brak stawki i blokada noty; SALDO nie ekstrapoluje stawek
ustawowych. Naliczanie: od dnia po terminie do dnia obliczenia/wpłaty
włącznie, podział na segmenty przy każdej zmianie stawki,
`kapitał × stawka × dni / 365`, zaokrąglenie half-up do grosza
(BigInt). Kapitał maleje w czasie o wpłaty bankowe i ręczne
(alokacja kapitałowa).

### Transakcje handlowe

Ustawa z 8 marca 2013 r. o przeciwdziałaniu nadmiernym opóźnieniom w
transakcjach handlowych (tekst jednolity Dz.U. 2023 poz. 1790):
odsetki ustawowe za opóźnienie w transakcjach handlowych = stopa
referencyjna NBP + 10 pp, a gdy dłużnikiem jest podmiot leczniczy
publiczny + 8 pp. Ustalane na półrocze wg stopy referencyjnej z 1
stycznia / 1 lipca (art. 11b), ogłaszane obwieszczeniem ministra
(art. 11c):

| Okres | zwykłe | podmiot leczniczy | źródło |
|---|---|---|---|
| I poł. 2025 | 15,75% | 13,75% | stopa ref. 5,75% + 10/8 pp |
| II poł. 2025 | 15,25% | 13,25% | M.P. 2025 poz. 602 |
| I poł. 2026 | 14,00% | 12,00% | M.P. 2025 poz. 1257 |
| II poł. 2026 | 13,75% | 11,75% | M.P. 2026 poz. 642 |

### Odsetki ustawowe za opóźnienie (konsument / umowa cywilna)

Art. 481 §2 Kodeksu cywilnego: stopa referencyjna NBP + 5,5 pp,
zmienia się z każdą zmianą stopy referencyjnej; obwieszczenia
Ministra Sprawiedliwości (ostatnie: M.P. 2026 poz. 367 — 9,25% od
5.03.2026). Zaszyta historia 2025-01-01 → 2026-12-31: 11,25 / 10,75 /
10,50 / 10,25 / 10,00 / 9,75 / 9,50 / 9,25% z datami granicznymi w
kodzie. Stawki na 2027 wymagają weryfikacji kolejnego obwieszczenia —
do tego czasu jawny brak.

### Rekompensata kosztów odzyskiwania należności

Art. 10 ust. 1 ustawy z 2013 r., ryczałt per transakcja handlowa wg
wartości świadczenia pieniężnego: **40 EUR** do 5 000 zł, **70 EUR**
powyżej 5 000 i poniżej 50 000 zł, **100 EUR** od 50 000 zł.
Przeliczenie (art. 10 ust. 1a): średni kurs EUR NBP z ostatniego dnia
roboczego miesiąca poprzedzającego miesiąc, w którym świadczenie
stało się wymagalne. SALDO używa ostatniej zapisanej tabeli A NBP z
tego miesiąca (moduł SCOUT); brak kursu = jawna blokada, bez kursu
zastępczego. Jedna rekompensata na fakturę; tylko B2B (nabywca z
NIP), po terminie, gdy włączona w ustawieniach.

## Nota odsetkowa i alokacja wpłat

Nota odsetkowa to dokument XML z Evidence ID (segmenty stawek,
okres, rekompensata z kursem i numerem tabeli) oraz propozycja
dekretacji Wn 200 / Ma 750 — księgowanie człowieka albo mandatem
`post-proposal`. Wpłaty częściowe alokowane w konfigurowalnej
kolejności (domyślnie koszty → odsetki → kapitał, wzorem praktyki
art. 451 KC); alokowane odsetki nienałożone materializują się jako
opłacone obciążenie. Nadpłata raportowana jako niealokowana.

## Obietnice, spory, raty, wezwanie, eskalacja

- Obietnica płatności: termin i kwota; po terminie SALDO porównuje
  wpłaty z obietnicą i oznacza kept/broken; niedotrzymane trafiają do
  ustaleń CFO i briefingu.
- Spór i wstrzymanie (z datą końca) zatrzymują sekwencję.
- Plan ratalny: równe raty miesięczne z salda całkowitego, reszta w
  ostatniej racie, maks. 60; wpłaty rozliczają raty.
- Wezwanie przedsądowe: HTML do druku/PDF (przeglądarka) z
  zestawieniem kapitał/odsetki/koszty i terminem zapłaty oraz
  dokument XML z Evidence ID. Natywny PDF nie jest generowany.
- Eskalacja do windykacji zewnętrznej / prawnika / sądu: pakiet
  dowodów PCAFE (faktura, dłużnik, odsetki, dziennik przypomnień,
  obciążenia, wpłaty, obietnice, ulga) jako dokument z Evidence ID.
  SALDO przygotowuje pakiet — wysyłka do podmiotu zewnętrznego jest
  decyzją człowieka.

## Ulga na złe długi VAT (art. 89a)

Wykrywanie: wierzytelność nieuregulowana i niezbyta w ciągu 90 dni od
terminu płatności = nieściągalność uprawdopodobniona (art. 89a ust.
1a); korekta możliwa od dnia 91, w okresie uprawdopodobnienia, do 3
lat od końca roku wystawienia faktury; po późniejszym uregulowaniu
obowiązek odwrócenia (ust. 4). SALDO pokazuje kwalifikowalność i VAT
proporcjonalny do otwartego kapitału, a po oznaczeniu zastosowania
zwraca dane do korekty JPK_V7: faktury korygowane pojedynczo, kwoty
ujemne wg stawek, `KorektaPodstawyOpodt=1`, bez kodów GTU i bez WEW
(Q&A MF do JPK_VAT). SALDO nie składa korekty samo i nie weryfikuje
wszystkich warunków prawnych (status VAT dłużnika, dla dłużnika
nieczynnego VAT: prawomocny wyrok + egzekucja, wpis do rejestru
długów albo upadłość konsumencka) — weryfikacja człowieka wymagana.

## Analityka i agenci

Aging (bieżące / 1–30 / 31–60 / 61–90 / >90), otwarte i
przeterminowane sumy, skuteczność przypomnień (wpłata w 14 dni od
wysyłki), odzyskane wpłaty ręczne, obietnice kept/broken, bieżący
DSO (otwarte należności vs sprzedaż 90 dni — bez historycznych
snapshotów trend DSO nie jest udawany), kwalifikowalność ulgi 89a.
CFO: ulga do wykorzystania, niedotrzymane obietnice; GUARDIAN:
należności >90 dni (critical). Briefing: linie ulgi i >90 dni.

## Ograniczenia

- Stawki zaszyte do 2026-12-31; 2027+ wymaga weryfikacji obwieszczeń.
- Ręczne wpłaty windykacyjne zmniejszają kapitał w module
  windykacji; bliźniak/księgowość widzą spłatę przez dopasowania
  bankowe i dekretacje — ręczna wpłata gotówkowa wymaga wpisu w
  księgowości osobno.
- DSO bieżący, nie trend historyczny (brak snapshotów należności).
- Wezwanie HTML/PDF przez druk przeglądarki; brak natywnego PDF.
- Brak wysyłki SMS/push, brak integracji z e-Sąd / rejestrami
  długów, brak automatycznego pozwu.
- Rekompensata wymaga zapisanego kursu NBP z właściwego miesiąca
  (pobranie tabeli A w SCOUT).
- Warunki ulgi 89a poza 90 dniami i limitem 3 lat weryfikuje człowiek.

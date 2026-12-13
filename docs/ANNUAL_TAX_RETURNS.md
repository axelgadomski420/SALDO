# Deklaracje roczne CIT-8 i PIT (SALDO ANNUAL TAX RETURNS)

Migracja `0017_annual_tax_returns.sql`, ekran `/taxes/annual` (PL/EN),
API `/api/tax/annual`. Obliczenia deterministyczne w groszach
(`src/domain/tax/annual.ts`); LLM nie liczy podatku.

## Źródła oficjalne (zweryfikowane 2026-12-13)

- MF podatki.gov.pl: formularze CIT — CIT-8(34) za rok podatkowy
  rozpoczynający się w 2025 r., CIT-8(35) za 2026 r.; termin do końca
  trzeciego miesiąca następnego roku (art. 27 ust. 1 ustawy o CIT).
- MF gov.pl: wzór CIT-8(35) (pozycje D–I: przychody/koszty/dochód
  w podziale na zyski kapitałowe i inne źródła, dochody wolne z
  CIT-8/O poz. 76/77, inne odliczenia z CIT-8/O poz. 156/157, razem
  odliczenia poz. 158/159, podstawa poz. 114/120/131/138, podstawy
  19%/9% poz. 139/140, podatek poz. 143/144/146/148, suma wpłaconych
  zaliczek poz. 246, suma wpłat poz. 250, do zapłaty poz. 259,
  nadpłata poz. 260).
- MF broszura PIT-36 za 2025 r. (podatki.gov.pl): termin 15 lutego –
  30 kwietnia (art. 45 ustawy o PIT), formularz PIT-36(32), przychód/
  koszty/dochód działalności poz. 87/88/89, podstawa poz. 295,
  obliczony podatek poz. 296, załącznik PIT/B poz. 516.
- MF broszura PIT-36L za 2025 r.: formularz PIT-36L(21), część E
  poz. 28–32, straty poz. 39, składki społeczne poz. 40, PIT/O
  poz. 42, dochód po odliczeniach poz. 50, podstawa poz. 73, podatek
  poz. 74/78/79/81, zaliczki i różnica poz. 82–84; załączniki PIT/B,
  PIT/O.
- PIT/B(22): przychód/koszty/dochód/strata poz. 7/8, łączne
  poz. 22–25, po doliczeniu poz. 30–33.
- PIT-28(27) za 2025 r., PIT-28(28) za 2026 r.; stawki ryczałtu
  art. 12 ustawy o zryczałtowanym podatku; odliczenia proporcjonalne
  art. 11 ust. 3 (składki społeczne 100%, zdrowotna 50%).
- Straty: art. 7 ust. 5 ustawy o CIT i art. 9 ust. 3–3a ustawy o PIT
  — 5 kolejnych lat, co do zasady maks. 50% straty rocznie, albo
  jednorazowo do 5 000 000 zł dla strat z lat rozpoczynających się po
  31.12.2018; tylko to samo źródło przychodów.
- Stawka CIT 9%: art. 19 ust. 1 pkt 2 ustawy o CIT — mały podatnik
  albo rozpoczynający działalność, dochody inne niż zyski kapitałowe,
  limit przychodów 2 mln EUR (parametry lat w Tax Engine).
- NKUP: art. 16 ust. 1 ustawy o CIT (m.in. reprezentacja pkt 28,
  kary pkt 19, odsetki budżetowe pkt 21, darowizny pkt 14, limity
  samochodowe pkt 4/49, nieopłacone wynagrodzenia pkt 57).
- Dochody wolne: art. 17 ustawy o CIT (m.in. cele statutowe NGO
  ust. 1 pkt 4), wykazywane w CIT-8/O.
- Składka zdrowotna na podatku liniowym odliczana od dochodu do
  limitu rocznego (2025: 12 900 zł, 2026: 14 100 zł).
- Zaokrąglenia do pełnych złotych: art. 63 § 1 Ordynacji podatkowej.
- e-Deklaracje: XML z podpisem kwalifikowanym albo e-Urząd Skarbowy;
  SALDO nie wysyła deklaracji.

## Zakres

### CIT-8 (spółka / NGO)

- Przychody i koszty z zaksięgowanych zapisów kont przychodowych
  i kosztowych roku podatkowego (rok kalendarzowy).
- Korekty ręczne z kategorią, uzasadnieniem i opcjonalnym Evidence
  ID: NKUP (wyłączane z kosztów podatkowych), dochody wolne,
  inne odliczenia, przychody/koszty zysków kapitałowych (domyślnie
  operacyjne = inne źródła), zaliczki potwierdzone ręcznie.
- Dochód/strata osobno dla zysków kapitałowych i innych źródeł;
  strata z jednego źródła nie pomniejsza dochodu z drugiego.
- Rejestr strat z lat ubiegłych (źródło, kwota, już odliczono,
  jednorazowe rozliczenie); odliczenie z limitami 5 lat/50%/5 mln zł;
  zatwierdzenie deklaracji dopisuje wykorzystane odliczenie do
  rejestru; agent TAX ostrzega o stratach wygasających.
- Stawka 9%/19% z weryfikacją: deklarowany status małego podatnika
  albo rok rozpoczęcia działalności, przychód roku poprzedniego
  z ksiąg wobec limitu, przychód bieżący wobec limitu 9%; brak
  potwierdzenia = 19% z jawną notą.
- Zaliczki wpłacone z kalendarza podatkowego (obowiązki
  `cit-advance` oznaczone jako wykonane z kwotą rzeczywistą) plus
  korekty ręczne; dopłata/nadpłata.
- Dane załącznika CIT-8/O: dochody wolne (poz. 76/77), inne
  odliczenia w tym straty (poz. 156/157), razem (poz. 158/159).

### PIT roczny JDG

- PIT-36 (skala 12/32%, kwota zmniejszająca), PIT-36L (19%),
  PIT-28 (ryczałt per stawka z ewidencji korekt `revenue-rate`,
  fallback: stawka z ustawień podatkowych z ostrzeżeniem).
- Przychody/koszty z Tax Engine (faktury, potwierdzone zakupy,
  koszty bankowe, amortyzacja podatkowa); PIT/B z pozycjami
  7/8/22–25/30–33.
- Składki społeczne i zdrowotna jako korekty ręczne (zdrowotna:
  liniowy do limitu rocznego, ryczałt 50%, skala nieodliczana),
  ulgi PIT/O z katalogiem (darowizny, IKZE, termomodernizacja,
  rehabilitacyjna, internet, prorodzinna od podatku), straty
  z działalności z rejestru, zaliczki z kalendarza/korekt,
  dopłata/nadpłata.
- Wspólne rozliczenie małżonków i samotne wychowywanie dzieci:
  jawnie poza zakresem — zeznanie indywidualne.

### Workflow i kontrole

- Statusy draft/approved/filed; zatwierdzenie wyłącznie owner+MFA;
  korekta jako nowa wersja do deklaracji zatwierdzonej/złożonej
  z uzasadnieniem (`CelZlozenia=2` w XML); UPO ręczne jako dokument
  organizacji przy oznaczeniu złożenia.
- Kontrole kompletności: zamknięte okresy 12/12, zgodność przychodów
  ze sprawozdaniem finansowym, brakujące zaliczki, straty
  wygasające, dokumenty bez ekstrakcji (PIT), brak NIP (blokada),
  brak parametrów roku (blokada — bez ekstrapolacji).
- Terminy w kalendarzu podatkowym (CIT-8 koniec marca, PIT
  30 kwietnia) oraz finding agenta TAX i linia briefingu.
- Eksport XML e-Deklaracji (strukturalny: `Deklaracja/Naglowek/
  Podmiot1/PozSzczegolowe/Zalaczniki`, tylko zweryfikowane pozycje
  P_*) i HTML podgląd. Dla PIT-28 pozycje liczbowe formularza nie
  zostały zweryfikowane w źródle MF, więc XML PIT-28 zawiera
  nagłówek i dane podatnika, a kwoty per stawka są w podglądzie
  HTML/pozycjach opisowych — nie zgadujemy numerów pól.
- RODO: eksport pakietu obejmuje deklaracje, korekty i rejestr
  strat; purge/legal hold `accounting-tax`; anonimizacja odwołań
  do użytkowników.

## Ograniczenia

- XML strukturalny, **nie walidowano XSD MF**; przed złożeniem
  zwaliduj w narzędziach MF. Podpis kwalifikowany i wysyłka
  e-Deklaracje / e-Urząd Skarbowy poza SALDO; UPO wgrywane ręcznie.
- Rok podatkowy równy kalendarzowemu; niekalendarzowy rok CIT
  poza zakresem.
- CIT: bez estońskiego CIT, podatku minimalnego, CIT/M, CIT/PD,
  IP Box, ulgi B+R (CIT/BR), darowizn CIT-D jako załącznika,
  art. 18f (ulga na złe długi), przychodów zagranicznych i odliczeń
  od podatku z CIT-8/O poz. 187 — takie pozycje wymagają ręcznej
  korekty poza SALDO albo kolejnych przyrostów.
- Przychód roku poprzedniego do limitu małego podatnika liczony
  z ksiąg bez VAT (przybliżenie jawnie oznaczone w nocie stawki);
  status małego podatnika potwierdza użytkownik w ustawieniach.
- Zaliczki z kalendarza tylko po oznaczeniu obowiązku jako
  wykonanego z kwotą rzeczywistą; transakcje bankowe `tax_office`
  nie są automatycznie zaliczkami CIT/PIT (mieszają VAT).
- PIT: bez innych źródeł przychodów (etat, najem prywatny, kapitały),
  bez PIT/ZG, PIT/IP, PIT/BR; składki ZUS i ulgi ręczne, nie
  pobierane z ZUS.
- Parametry tylko dla lat 2025–2026 (Tax Engine); inny rok = jawna
  blokada zamiast ekstrapolacji.

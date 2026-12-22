# SALDO TAX ENGINE

Deterministyczny silnik podatkowy Etapu II. Obliczenia wykonują wyłącznie
czyste funkcje domenowe na wersjonowanych regułach ze źródłami prawnymi —
LLM nigdy nie oblicza podatku i nie rozstrzyga kwestii prawnych. Każde
obliczenie zwraca kwotę, użyte reguły (id, wersja, podstawa prawna, URL
źródła), dane wejściowe, kompletność, ostrzeżenia i dowody (Evidence ID).
Wynik jest **szacunkiem do weryfikacji księgowej, nie deklaracją**.

Zasada: **reguła bez źródła prawnego nie istnieje w systemie**. Parametry
roczne są zarejestrowane tylko dla lat zweryfikowanych w oficjalnych
źródłach (2025 i 2026). Dla innego roku silnik zwraca jawny brak reguł
i kwotę `null`, zamiast ekstrapolować stawki. Reguły wybierane są po
dacie/okresie zdarzenia, nie po dacie obliczenia.

## Research i źródła (zweryfikowano 2026-12-12)

| Obszar | Ustalenia | Źródła oficjalne |
| --- | --- | --- |
| PIT skala 2025/2026 | 12% do 120 000 zł minus kwota zmniejszająca 3 600 zł; powyżej 10 800 zł + 32% nadwyżki; kwota wolna 30 000 zł. W zaliczkach kwota zmniejszająca proporcjonalnie (300 zł/miesiąc). Zeznanie PIT-36/PIT-36L/PIT-28 do 30 kwietnia. | podatki.gov.pl „Rozliczenie dochodów opodatkowanych skalą podatkową”; broszura MF do PIT-36 za 2025 r. |
| PIT liniowy | 19% dochodu (art. 30c ustawy o PIT). | podatki.gov.pl |
| Ryczałt | Stawki 2–17% wg rodzaju przychodu (art. 12 ustawy o zryczałtowanym podatku): 17, 15, 14, 12,5, 12, 10, 8,5, 5,5, 3, 2%. Dla wybranych przychodów 8,5% do 100 000 zł i 12,5% od nadwyżki. Limit przychodów poprzedniego roku 2 mln EUR (2025: 8 569 200 zł, 2026: 8 517 200 zł). Zaliczki do 20. dnia następnego miesiąca, kwartalnie dla uprawnionych. | ustawa o zryczałtowanym podatku dochodowym; podatki.gov.pl |
| CIT | 19% podstawowa; 9% dla małych podatników i rozpoczynających działalność, dochody inne niż zyski kapitałowe, przychody roku do 2 mln EUR. Status małego podatnika wg przychodów ze sprzedaży z VAT poprzedniego roku: 2025 do 8 569 000 zł, 2026 do 8 517 000 zł (kurs EUR NBP z 1.10.2025: 4,2586 zł). Zaliczki do 20. dnia, kwartalnie mali podatnicy i pierwszy rok. CIT-8 do końca 3. miesiąca następnego roku. | podatki.gov.pl „Informacje podstawowe CIT klasyczny”, „Stawki i limity” |
| VAT/JPK | JPK_V7M miesięcznie; JPK_V7K kwartalnie (ewidencja co miesiąc, deklaracja kwartalnie). Termin złożenia i zapłaty: 25. dzień miesiąca po okresie. | art. 99 i 103 ustawy o VAT; podatki.gov.pl JPK_VAT z deklaracją |
| Przesuwanie terminów | Ostatni dzień terminu w sobotę lub dzień ustawowo wolny → następny dzień po dniach wolnych. | art. 12 § 5 Ordynacji podatkowej (ELI, Dz.U. 2026 poz. 622) |
| Zaokrąglenia | Podstawy opodatkowania i kwoty podatków do pełnych złotych: <50 gr pomija się, ≥50 gr w górę. | art. 63 § 1 Ordynacji podatkowej |
| Święta | Katalog dni wolnych; Wigilia (24.12) od 2025 r. Wielkanoc/Poniedziałek Wielkanocny/Zielone Świątki/Boże Ciało liczone algorytmicznie (computus). | ustawa o dniach wolnych od pracy (Dz.U. 2025 poz. 296, ELI) |
| ZUS terminy | JDG (bez osobowości prawnej): do 20. dnia następnego miesiąca. Osoby prawne (spółki kapitałowe, fundacje, stowarzyszenia): do 15. dnia. Przesunięcie przy weekendzie/święcie. | ZUS „Jak wypełnić polecenie przelewu…”, art. 47 ustawy o systemie ubezpieczeń społecznych |
| ZUS społeczne 2026 | Podstawa pełna 5 652 zł (60% prognozowanego przeciętnego 9 420 zł); składki z chorobową i FP 1 926,76 zł (emerytalna 19,52%, rentowa 8%, wypadkowa 1,67%, chorobowa 2,45%, FP/FS 2,45%). Preferencyjna podstawa 1 441,80 zł (30% minimalnego 4 806 zł), składki 456,18 zł z chorobową, bez FP. | ZUS „ABC płatnika składek”, „Składki preferencyjne” |
| ZUS społeczne 2027 | Podstawa pełna 6 019,80 zł (60% prognozowanego przeciętnego 10 033 zł, M.P. 2026 poz. 1098); składki z chorobową i FP 2 052,15 zł. Preferencyjna podstawa 1 485 zł (30% minimalnego 4 950 zł, Dz.U. 2026 poz. 1213), składki 469,85 zł z chorobową, bez FP. Stawki PIT/CIT/ryczałtu na 2027 bez zmian po wecie Prezydenta z 27.11.2026 r. (druk 3293); limity EUR 2027: 8 754 000 zł (kurs NBP 4,3770 zł z 1.10.2026 r.). | M.P. 2026 poz. 1098; Dz.U. 2026 poz. 1213; tabela NBP nr 191/A/NBP/2026; szczegóły: docs/TAX_RULES_2027.md |
| ZUS społeczne 2025 | Minimalne wynagrodzenie 4 666 zł; podstawa pełna 5 203,80 zł, składki z chorobową i FP 1 773,96 zł; preferencyjna 1 399,80 zł, składki 442,90 zł z chorobową. | ZUS (materiały edukacyjne i kalkulatory) |
| Ulgi ZUS | Ulga na start: 6 miesięcy bez składek społecznych (tylko zdrowotna); start w trakcie miesiąca liczy okres od następnego miesiąca. Potem składki preferencyjne 24 miesiące. | ZUS „Składki preferencyjne”, art. 18a/18c ustawy o systemie ubezpieczeń społecznych |
| Zdrowotna skala/liniowy | 9% / 4,9% dochodu z poprzedniego miesiąca; rok składkowy 1.02–31.01. Minimum: styczeń 2025 286,34 zł; luty 2025–styczeń 2026 314,96 zł (75% minimalnego); luty 2026–styczeń 2027 432,54 zł (pełne minimalne 4 806 zł); od lutego 2027 445,50 zł (pełne minimalne 4 950 zł). Roczne rozliczenie w dokumentach za kwiecień, do 20 maja. | ZUS kalkulator składki zdrowotnej; ZUS roczne rozliczenie za 2025 r. |
| Zdrowotna ryczałt | 9% podstawy wg przychodu narastająco: ≤60 tys. / 60–300 tys. / >300 tys. zł. 2025: 461,66 / 769,43 / 1 384,97 zł. 2026: 498,35 / 830,58 / 1 495,04 zł. 2027: kwoty jeszcze nieogłoszone (obwieszczenie GUS o przeciętnym wynagrodzeniu za IV kw. 2026, spodziewane w styczniu 2027) — silnik zwraca jawną lukę, nie ekstrapoluje kwot 2026. | ZUS kalkulator składki zdrowotnej |

Dokładne adresy URL źródeł są zapisane przy każdej regule w
`src/domain/tax/rules.ts` i zwracane w API/UI przy obliczeniach.

### Niezweryfikowane / świadomie niezaimplementowane jako reguły

- Parametry lat innych niż 2025/2026/2027 — brak obliczeń, jawny
  komunikat. W zestawie 2027 (rejestracja 2026-12-22) dwa parametry
  pozostają nieogłoszone i są zakodowane jako jawne luki: kwoty
  składki zdrowotnej ryczałtu oraz limit przychodów bieżącego roku
  dla CIT 9% (kurs NBP z 4.01.2027 r.) — patrz docs/TAX_RULES_2027.md.
- Limit przychodów bieżącego roku dla CIT 9% w złotych (2025: 8 534 000 zł,
  2026: 8 431 000 zł) pochodzi z przeliczeń kursów NBP publikowanych przez
  źródła wtórne; używany wyłącznie do ostrzeżenia, nie do automatycznej
  zmiany stawki.
- Klasyfikacja przychodu do stawki ryczałtu (PKWiU) — stawkę wybiera
  i potwierdza użytkownik; SALDO nie rozstrzyga, która stawka jest właściwa.
- Uprawnienie do zaliczek kwartalnych, VAT kwartalnego, ulgi na start,
  składek preferencyjnych i statusu małego podatnika — potwierdza
  użytkownik w ustawieniach; silnik liczy daty końca preferencji z daty
  rozpoczęcia działalności.

## Architektura

- `src/domain/tax/rules.ts` — rejestr reguł: reguły stałe (terminy,
  przesunięcia, święta, zaokrąglenia) i parametry roczne 2025/2026/2027;
  typy ustawień podatkowych i wartości domyślne per rodzaj organizacji.
- `src/domain/tax/calendar.ts` — święta PL (computus Wielkanocy),
  przesuwanie terminów, generowanie obowiązków: VAT/JPK miesięczny lub
  kwartalny (z ewidencją miesięczną), zaliczki PIT/CIT, ZUS, zeznania
  roczne, roczne rozliczenie zdrowotnej. Okno: od miesiąca przed `asOf`
  do 12 miesięcy w przód; czysta funkcja, idempotentna po (kind, period).
- `src/domain/tax/calculations.ts` — czyste obliczenia VAT/PIT/CIT/ZUS
  (grosze, zaokrąglenia podatkowe) oraz parser XML FA faktur zakupowych
  (Podmiot1/Podmiot2, P_1/P_6/P_2, P_13_x/P_14_x, P_15; kwoty muszą się
  uzgadniać netto + VAT = brutto, inaczej ekstrakcja kończy się błędem).
- `src/server/tax/extraction.ts` — ekstrakcja przy przyjęciu dokumentu
  (upload, synchronizacja KSeF, dokumenty generowane) i leniwy backfill
  dla starszych XML; własna faktura sprzedażowa i faktura podmiotu
  trzeciego nie są zakupami; porażki zapisywane jako `failed` z powodem.
- `src/server/tax/service.ts` — ustawienia (walidacja per rodzaj/reżim),
  dane wejściowe z faktur sprzedażowych, ekstrakcji zakupowych, transakcji
  bankowych i dokumentów; generowanie/listowanie/oznaczanie obowiązków
  z audytem; kontekst podatkowy dla Digital Twin i agenta TAX.

## Dane wejściowe i kompletność

- **VAT okresu**: należny z faktur sprzedażowych SALDO (w tym roboczych
  i wysyłanych — z ostrzeżeniem o braku potwierdzenia KSeF), naliczony
  wyłącznie z ekstrakcji FA XML faktur zakupowych. Dokumenty okresu bez
  ekstrakcji oznaczają wynik jako niekompletny; kwoty nigdy nie są
  zgadywane. Wynik: do zapłaty albo nadwyżka do zwrotu/przeniesienia,
  zaokrąglone do pełnych złotych, z dowodami Evidence ID.
- **PIT skala/liniowy**: dochód narastająco = przychód z faktur − koszty
  udokumentowane (netto zakupów) − obciążenia bankowe bez dokumentu
  (brutto, kategorie payroll/bank_fees/other, z ostrzeżeniem). Skala
  z progiem i proporcjonalną kwotą zmniejszającą. Zaliczki już wpłacone
  nie są znane SALDO — wynik to podatek narastająco z jawnym
  ostrzeżeniem; kwota obowiązku w kalendarzu to przyrost względem
  poprzedniego okresu.
- **Ryczałt**: przychód okresu × stawka z ustawień; ostrzeżenie przy
  przekroczeniu progu 100 000 zł dla stawki 8,5%.
- **CIT**: dochód narastająco × 9%/19% wg ustawień, ostrzeżenia o
  warunkach stawki 9% i limicie przychodów.
- **ZUS**: składki społeczne z podstaw i stawek komponentów (chorobowa
  opcjonalna, FP tylko pełny wariant), zdrowotna per forma opodatkowania
  (dochód poprzedniego miesiąca albo próg przychodu ryczałtu), efektywny
  wariant z daty rozpoczęcia działalności i datą końca preferencji.
  Nie uwzględniono pomniejszenia podstawy zdrowotnej o zapłacone składki
  społeczne (SALDO nie zna ich podziału) — ostrzeżenie w wyniku.

Nie uwzględniono m.in. amortyzacji, różnic kursowych, strat z lat
ubiegłych, odliczeń i ulg, proporcji VAT, korekt, samochodów, sprzedaży
środków trwałych w podstawie zdrowotnej ani wakacji składkowych — każde
obliczenie mówi o tym w ostrzeżeniach.

## Baza danych

- `tax_settings` — potwierdzone przez użytkownika ustawienia (forma,
  stawka ryczałtu, VAT miesięczny/kwartalny i status podatnika, okres
  zaliczek, mały podatnik CIT, wariant ZUS, chorobowa, płatnik za
  ubezpieczonych, data rozpoczęcia działalności).
- `tax_obligations` — kalendarz (kind, period, termin ustawowy
  i przesunięty, status upcoming/due/overdue/done, szacowana kwota
  nullable, kompletność kwoty, rule_id); unikalność
  (organization_id, kind, period); oznaczanie wykonanych z audytem.
- `purchase_invoice_data` — ekstrakcja FA XML powiązana z dokumentem
  (sprzedawca/nabywca, numer, daty, waluta, netto/VAT/brutto w groszach,
  rozbicie P_13/P_14, status extracted/failed, wersja parsera).
- `agent_runs`/`agent_findings` — dopuszczony agent `tax`.

## API i UI

Uprawnienia `tax:read` (wszystkie role) i `tax:manage`
(owner/admin/accountant). Granica tenanta: nie-członek dostaje 404.

- `GET/PUT /api/tax/settings` — ustawienia; zapis odświeża kalendarz.
- `GET /api/tax/obligations`, `POST` generowanie 12 mies.,
  `PATCH` oznaczanie wykonane/otwarte.
- `GET /api/tax/calculation?kind=vat|pit|cit|zus&period=RRRR-MM|RRRR-Qn`.
- Ekran `/taxes` (PL): ustawienia, kalendarz z kwotami szacunkowymi,
  karty obliczeń z rozbiciem, regułami/źródłami i ostrzeżeniami.
  Link z pulpitu.

## Integracje

- **Digital Twin** używa Tax Engine: VAT należny/naliczony/do zapłaty,
  kompletność, ostrzeżenia i najbliższy obowiązek; bufor podatkowy
  Health Score i prognoza płynności używają VAT do zapłaty po
  odliczeniu naliczonego.
- **Agent TAX** (rejestr agentów): przeterminowane obowiązki (critical),
  terminy w ciągu 14 dni z kwotą (ostrzeżenie, gdy gotówka < szacunek),
  niepotwierdzone ustawienia, braki danych, koniec ulgi/preferencji ZUS.
  Agent tylko ostrzega — nie składa, nie płaci, nie rozstrzyga prawnie.
  Dawny finding VAT agenta FUTURE zastąpiono ustaleniami TAX.

## Poza zakresem tego przyrostu

Generowanie pliku JPK_V7(3) działa (docs/JPK_V7.md, migracja 0011);
wysyłka deklaracji do MF poza SALDO (podpis użytkownika). Deklaracje roczne (tylko
terminy w kalendarzu), kadry/płace i składki pracownicze (tylko termin
dla osób prawnych), VAT UE/OSS, korekty faktur zakupowych poza kwotami
ujemnymi w XML, waluty obce w obliczeniach (faktury zakupowe w walucie
obcej są pomijane z ostrzeżeniem), mały ZUS plus, karta podatkowa,
estoński CIT, zaliczki uproszczone.

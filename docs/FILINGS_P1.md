# SALDO FILINGS — paczka P1 generatorów pism i deklaracji (2026-12-16)

Moduły w `src/domain/filings/` domykają paczkę P1 z audytu
`SALDO-lista-brakow-pisma-2026-12-16.md`. Wszystkie generatory są
czystymi funkcjami deterministycznymi: dane profilu/payroll wchodzą,
zwalidowany dokument wychodzi. Zero LLM w liczbach i w prawie —
każda reguła ma źródło prawne (`LegalSource` przy module i dokumencie).

Wspólna granica uczciwości (jak przy JPK): walidacja jest
STRUKTURALNA (układ formularza, wymagalność pól, cyfry kontrolne
NIP/PESEL, sumy kontrolne między dokumentami). Schematy XSD MF ani
schemat KEDU ZUS nie są osadzone w repo (licencja/redystrybucja
niezweryfikowane), więc bramka docelowa (e-Deklaracje, Płatnik/eZUS,
portal CRBR) pozostaje ostateczną instancją. SALDO niczego nie
składa samo: żaden urząd nie udostępnia API składania programom
księgowym; dokument kończy w statusie „gotowy" z nazwanym kanałem
oficjalnym i terminem typowanym (ustawowy).

## Moduły

| Plik | Pozycja audytu | Zakres |
| --- | --- | --- |
| `common.ts` | — | XML, walidacja pól, źródła prawne, wersjonowanie schematów formularzy, typy tożsamości/adresu |
| `dates.ts` | — | terminy w miesiącach z klamrowaniem końca miesiąca (art. 112 KC / art. 12 § 3 Ordynacji) |
| `zus-dra.ts` | 2 (P1) | DRA w XML KEDU 5.0: bloki DRA + raporty RCA/RZA/RSA, identyfikatory pierwotna/korekta, agregacja sum z raportów, suma kontrolna, blok XI (płatnik tylko za siebie), termin art. 47 ust. 1 u.s.u.s. (5./15./20.) |
| `pit-payer.ts` | 13 (P1) | PIT-11(29) i PIT-4R(15) w kopercie e-Deklaracje; mapa pozycji wersjonowana; kwoty w pełnych złotych (art. 63 Ordynacji); kontrola krzyżowa sum zaliczek PIT-4R ↔ PIT-11 |
| `vat-r.ts` | 18 (P1) | VAT-R(18): zgłoszenie i aktualizacja, status czynny/zwolniony (kontrola limitu art. 113 = 200 000 zł), VAT-UE, OSS/IOSS, okres deklaracji; XML + podsumowanie tekstowe; terminy art. 96 ust. 4 i 7 |
| `pcc-sd.ts` | 21 (P1), 22 (P2) | PCC-3: katalog czynności ze stawkami art. 7, podstawa = wartość rynkowa, zwolnienia art. 9 (ruchomości ≤ 1 000 zł; pożyczka rodzinna do 36 120 zł z podatkiem tylko od nadwyżki), termin 14 dni. SD-Z2/SD-3: grupy art. 14, kwoty wolne art. 9 (36 120 / 27 090 / 5 733 zł), skala art. 15, kumulacja 5 lat od tej samej osoby, zwolnienie art. 4a z warunkami (SD-Z2 w 6 mies., przelew przy darowiznach pieniężnych) |
| `certificates.ts` | 7 (P1), 26 (P1) | Wnioski o zaświadczenie o niezaleganiu: ZUS (art. 218 KPA, bez opłaty, wydanie ≤ 7 dni, kanał PUE/RWN) i US (art. 306a Ordynacji, opłata 21 zł, wariant ze stanem zaległości) — gotowe pisma z danych profilu |
| `zus-reliefs.ts` | 1 (część), P1 | Kalkulatory uprawnień z nazwanymi powodami odmowy: wakacje składkowe (art. 17a: ≤ 9 ubezpieczonych, przychód ≤ 2 mln EUR, wniosek RWS miesiąc wcześniej), ulga na start (art. 18: 6 pełnych miesięcy, przerwa 60 mies.), mały ZUS plus (art. 18c: przychód ≤ 120 000 zł, ≥ 60 dni, podstawa = 50% przeciętnego miesięcznego dochodu z klamrą 30% płacy minimalnej / 60% prognozowanego przeciętnego — parametry z zweryfikowanych zestawów payroll) |
| `crbr.ts` | 37 (P1) | Przygotowanie zgłoszenia/aktualizacji CRBR: determinacja beneficjenta (>25% udziałów/głosów, inna kontrola, fallback wyższego stanowiska kierowniczego), termin 14 dni (art. 60 ustawy AML), podsumowanie tekstowe do portalu CRBR |
| `relief-applications.ts` | 8 (P1), 27 (P2) | Ulgi w spłacie ZUS (art. 29 u.s.u.s.): układ ratalny, odroczenie, umorzenie — z nazwana opłatą prolongacyjną; ORD-IN (art. 14b Ordynacji): opłata 40 zł × liczba stanów faktycznych, termin interpretacji 3 miesiące |

## Testy

`tests/filings-dra.test.ts`, `tests/filings-pit.test.ts`,
`tests/filings-vat-pcc-sd.test.ts`, `tests/filings-applications.test.ts`
— 42 testy: agregacje i sumy kontrolne, korekty, zaokrąglenia
art. 63, progi zwolnień (1 000 zł PCC, 36 120 zł, 200 000 zł VAT,
120 000 zł mały ZUS), klamry podstawy małego ZUS plus, skala SD na
progach, kumulacja 5 lat, warunki art. 4a, terminy (14 dni PCC/CRBR,
7 dni zaświadczeń i VAT-R, 6 mies. SD-Z2, 3 mies. ORD-IN), walidacje
checksum i spójności.

## Czego świadomie nie ma

- Wysyłki: brak autoryzowanych integracji składania (stan jak w audycie).
- Warstwy serwisowej/API dla nowych generatorów: moduły domenowe są
  gotowe do podpięcia pod istniejące serwisy (payroll `declarationData`
  ma już kształt danych dla DRA/PIT-11/PIT-4R) — podpięcie po domknięciu
  przyrostu UI, żeby nie wchodzić w kolizję plików.
- XSD: decyzja o silniku walidacji XSD MF pozostaje otwarta
  (PRODUCTION_GAPS_AUDIT).

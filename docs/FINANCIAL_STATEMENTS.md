# SALDO — sprawozdania finansowe

Moduł `/statements` (migracja `0016_financial_statements.sql`) buduje
sprawozdanie finansowe deterministycznie z zaksięgowanych wpisów
dziennika (tylko `posted`/`reversed`, kwoty w groszach). LLM nie liczy
żadnej kwoty.

## Zakres

- Warianty: jednostka mikro (załącznik nr 4), mała (załącznik nr 5),
  inna (załącznik nr 1), NGO/OPP (załącznik nr 6 do ustawy
  o rachunkowości).
- RZiS w wariancie porównawczym i kalkulacyjnym (NGO: układ załącznika
  nr 6). Dane porównawcze roku poprzedniego z sald na dzień bilansowy
  roku poprzedniego i obrotów kont wynikowych tego roku.
- Mapowanie planu kont na pozycje bilansu/RZiS z nadpisaniem per konto
  (`statement_account_mappings`); `ignore` jawnie pomija konto i zwykle
  rozjeżdża kontrolę bilansu. Konta rozrachunkowe dzielone są wg salda
  Wn/Ma (należności/zobowiązania).
- Kontrole: aktywa = pasywa, wynik RZiS zgodny z kapitałem i kontami
  wynikowymi, kompletność zamkniętych okresów, niezatwierdzone
  propozycje dekretacji, kompletność mapowania, wpisany podatek
  dochodowy, uzgodnienie przepływów ze zmianą środków pieniężnych.
  Kontrole blokujące uniemożliwiają zatwierdzenie.
- Informacja dodatkowa: szablon edytowalny (zasady rachunkowości,
  zdarzenia po dniu bilansowym — ręczne, zobowiązania warunkowe,
  pożyczki organom, udziały własne, podatek dochodowy, zatrudnienie)
  oraz dane z SALDO: ruch środków trwałych i amortyzacja bilansowa,
  należności, struktura przychodów, zatrudnienie z kadr/płac, dla NGO
  projekty grantowe, koszty kwalifikowane i darowizny.
- Zestawienie zmian w kapitale własnym i rachunek przepływów
  (metoda pośrednia) liczone z ksiąg dla jednostek zobowiązanych;
  mikro/małe/NGO mogą ich nie sporządzać, SALDO pokazuje je jako
  mechanizm kontrolny.
- Zamknięcie roku: plan i zaksięgowanie przeksięgowania wyniku
  (konta wynikowe → 860 → 820) oraz bilans otwarcia kont bilansowych.
  Zaksięgowane zamknięcie jest jednorazowe; ostatni okres roku musi być
  otwarty.
- Workflow: `draft → approved → filed`, wersje i korekty jako nowe
  wersje szkicu z powiązaniem do poprzednika. Zatwierdzenie wyłącznie
  właściciel + MFA (TOTP/kod odzyskiwania). Oznaczenie złożenia może
  powiązać wgrane potwierdzenie KRS (dokument z Evidence ID).
- Eksport: XML strukturalny, HTML drukowalny, CSV pozycji.
- Agenci: ACCOUNTANT zgłasza gotowość/braki i terminy, LEGAL prowadzi
  kalendarz terminów, briefing pokazuje linię gotowości.
- JDG na KPiR/ryczałcie: jawny komunikat braku obowiązku pełnego
  sprawozdania i odesłanie do raportu zarządczego zamiast atrapy.

## Progi i terminy (źródła)

- Definicje jednostki mikro/małej: art. 3 ust. 1 pkt 1a–1b ustawy
  o rachunkowości, progi od 1.01.2025 (ustawa z 6.12.2024, Dz.U. 2024
  poz. 1863): mikro — suma aktywów 2 000 000 zł, przychody netto ze
  sprzedaży 4 000 000 zł, zatrudnienie 10 etatów; mała —
  33 000 000 zł, 66 000 000 zł, 50 etatów; zasada nieprzekroczenia co
  najmniej dwóch z trzech w roku bieżącym i poprzednim. O uproszczeniach
  decyduje organ zatwierdzający (art. 49c) — SALDO tylko podpowiada.
- Zakres załączników: art. 45 ustawy o rachunkowości (załącznik nr 1
  inne, nr 4 mikro, nr 5 małe, nr 6 organizacje pożytku publicznego).
- Sporządzenie: 3 miesiące od dnia bilansowego (art. 52 ust. 1),
  zatwierdzenie: 6 miesięcy (art. 53 ust. 1), złożenie do KRS: 15 dni
  od zatwierdzenia (art. 69 ust. 1; brak zatwierdzenia nie zwalnia —
  art. 69 ust. 2). Jednostki spoza rejestru przedsiębiorców KRS będące
  podatnikami CIT przekazują sprawozdanie Szefowi KAS w 15 dni od
  zatwierdzenia.
- CIT-8: do końca trzeciego miesiąca po roku podatkowym (art. 27 ust. 1
  ustawy o CIT; podatki.gov.pl, „Corporate income tax” oraz poradniki
  CIT-8). SALDO nie generuje CIT-8 w tym module; obciążenie podatkowe
  w RZiS wpisuje się ręcznie z rozliczenia.
- Struktury logiczne e-sprawozdań MF (art. 45 ust. 1g):
  https://www.gov.pl/web/kas/struktury-e-sprawozdan — wzory CRWDE dla
  sprawozdań sporządzanych od 1.01.2026: SFJINZ(2) `2025/08/07/13817`,
  SFJMAZ(2) `2025/08/07/13818`, SFJMIZ(2) `2025/08/12/13821`,
  SFJOPZ(2) `2025/08/12/13822` (w złotych). Informacje o sporządzaniu
  i składaniu: https://www.podatki.gov.pl/e-sprawozdania-finansowe/.
- Tekst ustawy o rachunkowości: ISAP/ELI (Dz.U. 1994 nr 121 poz. 591
  z późn. zm.); nowelizacja progów Dz.U. 2024 poz. 1863.

## Ograniczenia (jawne)

- **XML jest strukturalny, nie XSD-zwalidowany.** Generator odwzorowuje
  układ struktury MF (nagłówek, informacje ogólne, bilans, RZiS,
  informacja dodatkowa, kwoty bieżące/poprzednie), ale nazwy i kolejność
  elementów szczegółowych pozycji nie były weryfikowane względem
  aktualnego XSD z CRWDE. Przed złożeniem zweryfikuj plik w aplikacji
  e-Sprawozdania Finansowe MF; pola, których SALDO nie potrafi
  udowodnić (np. szczegółowe pozycje informacji dodatkowej załącznika
  nr 1, rezerwy, zobowiązania długoterminowe odrębnie od
  krótkoterminowych, forma prawna kodem słownikowym), są pomijane albo
  agregowane — nie są wymyślane.
- **Podpis i złożenie poza systemem.** SALDO nie podpisuje podpisem
  kwalifikowanym/profilem zaufanym i nie wysyła do KRS/RDF ani Szefa
  KAS. Status `filed` jest ręcznym oznaczeniem z opcjonalnym
  potwierdzeniem.
- Pozycje bilansu są na poziomie szczegółowości planu kont SALDO
  (zespoły 0–8). Jednostka inna (załącznik nr 1) zwykle wymaga
  większej szczegółowości informacji dodatkowej niż szablon SALDO.
- Wariant kalkulacyjny zakłada, że koszty rodzajowe nie są jednocześnie
  księgowane na kontach zespołu 5 w sposób dublujący; przy obu
  układach jednocześnie zweryfikuj mapowanie ręcznie.
- Podatek dochodowy, zdarzenia po dniu bilansowym i część informacji
  dodatkowej są ręczne. Brak wpisu podatku jest ostrzeżeniem kontroli,
  nie zerem podatkowym z urzędu.
- Klasyfikacja progów używa zatrudnienia z umów o pracę w SALDO albo
  wartości ręcznej; bez niej jest niepełna i tak oznaczona.
- Badanie sprawozdania (art. 64), sprawozdanie z działalności i
  sprawozdawczość OPP poza sprawozdaniem finansowym nie są generowane.

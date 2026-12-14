# FOUNDATION — podtypy: fundacja rodzinna, fundacje, stowarzyszenia

Profil **FOUNDATION pozostaje jeden** (499 zł brutto/mies., bez zmian
ceny i bez nowego slotu). Podtyp organizacji zmienia reguły, ekrany
i obowiązki w ramach tego profilu:

| Podtyp | Kod | Główne powierzchnie |
|---|---|---|
| Fundacja zwykła | `foundation` | projekty grantowe i Grant Firewall (`/ngo`), governance, sprawozdanie roczne do ministra |
| Fundacja rodzinna | `family_foundation` | beneficjenci, spis mienia, świadczenia CIT/PIT, audyt (`/foundation`) |
| Stowarzyszenie rejestrowe | `association_registered` | składki członkowskie (`/foundation`), organy i walne w governance |
| Stowarzyszenie zwykłe | `association_ordinary` | składki członkowskie (`/foundation`), organy w governance |

OPP jest **cechą** organizacji (governance `opp_status`), nie podtypem.
Podtyp wybiera się w onboardingu (krok tworzenia organizacji NGO),
w ustawieniach organizacji oraz na ekranie `/foundation`.

## Fundacja rodzinna — reguły i źródła

Każda reguła zakodowana w `src/domain/family-foundation.ts`
(wersja reguł `FR-2026.1`) ma artykuł ustawy. Weryfikacja źródeł:
14.12.2026 (teksty jednolite ustaw podatkowych: Dz.U. z 2026 r.
poz. 554 — CIT, poz. 592 — PIT; ustawa o fundacji rodzinnej
z 26.01.2023 r.).

| Reguła | Wartość w SALDO | Źródło |
|---|---|---|
| Zwolnienie podmiotowe CIT | dochody z dozwolonej działalności bez bieżącego CIT | art. 6 ust. 1 pkt 25 ustawy o CIT; wyjątki: art. 6 ust. 6 (art. 24b, 24q) i ust. 7 |
| CIT od świadczeń, mienia przy rozwiązaniu i ukrytych zysków | **15% wartości świadczenia** (podstawa = wartość, nie dochód po kosztach) | art. 24q ust. 1 ustawy o CIT |
| Termin wpłaty CIT/PIT od świadczenia | 20. dzień miesiąca po miesiącu świadczenia | art. 24q ust. 6 ustawy o CIT |
| PIT beneficjenta — fundator i grupa zero | zwolnienie w części proporcji mienia właściwego fundatora | art. 21 ust. 1 pkt 157 ustawy o PIT |
| PIT beneficjenta — grupy I i II poza grupą zero | 10% części proporcji, 15% reszty | art. 30 ust. 1 pkt 17 ustawy o PIT |
| PIT beneficjenta — pozostali | 15% całości | art. 30 ust. 1 pkt 17 ustawy o PIT |
| Proporcja mienia | spis mienia, aktualizacja przy każdym wniesieniu; proporcja ze stanu na dzień uzyskania przychodu | art. 27 ustawy o fundacji rodzinnej |
| Fundusz założycielski | min. **100 000 zł** mienia wniesionego na fundusz | art. 17 ustawy o fundacji rodzinnej |
| Dozwolona działalność gospodarcza | zamknięty katalog (zbywanie mienia, najem/dzierżawa, uczestnictwo w spółkach i funduszach, papiery wartościowe i instrumenty pochodne, pożyczki dla wskazanych podmiotów, obrót walutą, produkcja rolna przetworzona, gospodarka leśna) | art. 5 ustawy o fundacji rodzinnej |
| Działalność poza katalogiem | ostrzeżenie przy kwalifikacji przychodu; dochód bez zwolnienia, stawka **25%** | art. 6 ust. 7 i art. 24r ustawy o CIT |
| Audyt | co najmniej raz na **4 lata**; corocznie, gdy sprawozdanie podlega badaniu ustawowemu | art. 77 i nast. ustawy o fundacji rodzinnej |
| Organy | zarząd, rada nadzorcza, zgromadzenie beneficjentów (governance: organ `beneficiaries_assembly`, uchwały o świadczeniach i audycie) | ustawa o fundacji rodzinnej |
| Lista beneficjentów | rejestr z grupą podatkową, relacją, proporcją i udziałem; dokument generowany z `/foundation` | ustawa o fundacji rodzinnej |

Grupa zero wobec fundatora: małżonek, zstępni, wstępni, pasierb,
rodzeństwo, ojczym i macocha (grupy z ustawy o podatku od spadków
i darowizn). Świadczenia z fundacji rodzinnej nie podlegają podatkowi
od spadków i darowizn (art. 3 pkt 9 tej ustawy).

### Przykład policzony ręcznie (test `tests/family-foundation.test.ts`)

Świadczenie 100 000 zł dla beneficjenta z grupy I przy proporcji 80%:
CIT fundacji 15 000 zł; PIT = 80 000 zł × 10% + 20 000 zł × 15%
= 8 000 + 3 000 = **11 000 zł**; łączny wypływ z fundacji
115 000 zł (PIT pobiera fundacja ze świadczenia jako płatnik).

### Czego świadomie NIE zakodowano

- **Stawka 19% od 2027 r.** Ustawa z 5.11.2026 r. (druk sejmowy 3148)
  podnosząca stawkę z art. 24q do 19% została uchwalona i podpisana
  przez Prezydenta 27.11.2026 r., ale na dzień weryfikacji
  (14.12.2026) **nie została ogłoszona w Dzienniku Ustaw** (stan
  potwierdzony w źródłach na 30.11.2026). Zgodnie z zasadą SALDO
  prawo nieogłoszone nie jest prawem obowiązującym: silnik ma reguły
  zweryfikowane dla lat 2023–2026, a dla świadczeń od 2027-01-01
  zwraca jawny brak reguł (API: 422; scenariusz planowania oznacza
  brak). Po ogłoszeniu regułę doda LEGAL INTELLIGENCE jako nową
  wersję reguł, bez zmiany historycznych wyliczeń (snapshot stawek
  jest zapisywany przy każdym świadczeniu).
- Pozostałe elementy nowelizacji 2026 (test 2 lat dla zbycia mienia
  wniesionego, najem krótkoterminowy, CFC/exit tax, rozszerzony
  katalog ukrytych zysków) — z tego samego powodu niekodowane;
  po ogłoszeniu wymagają osobnej analizy i wersji reguł.
- Szczegółowe zasady sprawozdawczości fundacji rodzinnej (badanie
  sprawozdania wg ustawy o rachunkowości) — SALDO prowadzi termin
  audytu ustawowego fundacji rodzinnej; badanie sprawozdania
  finansowego pozostaje w module sprawozdań i u biegłego rewidenta.
- Rozwiązanie i likwidacja fundacji rodzinnej jako proces (rejestr
  fundacji rodzinnych prowadzi Sąd Okręgowy w Piotrkowie
  Trybunalskim) — SALDO liczy podatek od mienia przy rozwiązaniu
  (rodzaj świadczenia `dissolution`, ta sama stawka art. 24q),
  ale nie prowadzi postępowania likwidacyjnego.

## Fundacje zwykłe i stowarzyszenia — reguły

| Reguła | Źródło |
|---|---|
| Zwolnienie celowe CIT dochodów przeznaczonych na cele statutowe z katalogu | art. 17 ust. 1 pkt 4 ustawy o CIT (z wyjątkami ustawowymi) |
| Składki członkowskie stowarzyszeń — zwolnienie w części nieprzeznaczonej na działalność gospodarczą | art. 17 ust. 1 pkt 40 ustawy o CIT |
| Sprawozdanie roczne fundacji do właściwego ministra (corocznie; termin w governance typowany `official`) | art. 12 ustawy z 6.04.1984 r. o fundacjach |
| OPP i 1,5% podatku | ustawa z 24.04.2003 r. o działalności pożytku publicznego i o wolontariacie; status OPP jako cecha w governance |
| Organy stowarzyszenia: walne zgromadzenie, zarząd, organ kontroli wewnętrznej; uchwały w governance | ustawa z 7.04.1989 r. — Prawo o stowarzyszeniach |

## Optymalizacja — uczciwe granice

Planowanie świadczeń (`benefit-plan`) pokazuje wyłącznie scenariusze
policzone silnikiem z podstawą prawną: wariant bieżący, skutek
proporcji 100% oraz wariant roku następnego (albo jawny brak reguł).
Każdy scenariusz ma dopisek informacyjny — SALDO nie obiecuje
oszczędności bez wyliczenia i nie wydaje porad podatkowych.

# SALDO REPORTING — raporty finansowe

Fundament Autonomous Reporting z master promptu: deterministyczne raporty
zarządcze liczone z potwierdzonych danych organizacji, z jawnym źródłem,
okresem, walutą i kompletnością każdej sekcji. Brak danych to jawny brak
(`null` + uwaga), nigdy zero udające wynik.

> **Raport SALDO nie jest sprawozdaniem finansowym w rozumieniu ustawy
> o rachunkowości.** Bilans uproszczony równoważy się pozycją „kapitał /
> wynik skumulowany (wyrównanie)”, a kwoty podatkowe są szacunkami Tax
> Engine, nie deklaracjami.

## Sekcje raportu

Za wybrany okres (miesiąc, kwartał, rok, dowolny zakres do 366 dni)
z porównaniem do okresu poprzedniego o tej samej długości:

- **Rachunek wyników uproszczony** — przychody (konto 700 i pokrewne konta
  przychodowe) i koszty per konto z **zaksięgowanych wpisów** okresu.
  Gdy w okresie nie ma zaksięgowanych wpisów przychodowo-kosztowych,
  raport przechodzi na **fallback dokumentowy** (faktury sprzedażowe
  i potwierdzone faktury zakupowe) i oznacza to wprost jako źródło —
  źródeł nigdy nie miesza się po cichu. Wynik operacyjny jest przed
  podatkiem dochodowym; marża operacyjna w %. Dla JDG dodatkowo wariant
  KPiR (przychody/koszty/dochód) z tym samym oznaczeniem źródła.
- **Bilans uproszczony na dzień końca okresu** — aktywa: gotówka (salda
  rachunków bankowych, a gdy ich brak — saldo kont 130/100 z ksiąg,
  oznaczone jako takie), należności otwarte, nadwyżka VAT do odliczenia,
  pozostałe aktywa z ksiąg; pasywa: zobowiązania wobec dostawców, VAT do
  zapłaty (szacunek Tax Engine za miesiące okresu), zobowiązania
  publicznoprawne PIT/CIT/ZUS (niewykonane obowiązki Tax Engine
  z szacunkami; VAT nie jest liczony drugi raz), pozostałe pasywa z ksiąg.
  Konta rdzeniowe reprezentowane operacyjnie (100/130/200/201/221/222)
  są wyłączone z „pozostałych”, aby nie liczyć ich podwójnie. Dla NGO
  gotówka zastrzeżona Grant Firewall jest pokazana osobno obok swobodnej.
  Gdy gotówka jest nieznana, sumy bilansu są `null`, a nie wymyślone.
- **Przepływy pieniężne** — wpływy i obciążenia z transakcji bankowych
  okresu, per kategoria, przepływ netto i saldo końcowe (gotówka
  z bilansu). Saldo początkowe jest jawnie nieznane — SALDO nie przechowuje
  jeszcze historii sald, a wyliczanie go z być może niepełnej historii
  transakcji udawałoby kompletność.
- **Struktura kosztów i rentowność** — koszty per konto z udziałem %,
  top kontrahenci kosztowi z faktur zakupowych, koncentracja top 1/top 3,
  podział stałe/zmienne wg jawnej klasyfikacji kont (stałe:
  403/404/405/406/550; zmienne: 330/401/500/711/731; pozostałe:
  nieklasyfikowane) oraz szacunkowy próg rentowności
  (koszty stałe / marża kontrybucji) z wypisanymi założeniami; przy
  niedodatniej marży kontrybucji próg jest `null` z powodem.
- **Należności i zobowiązania** — otwarte pozycje po potwierdzonych
  dopasowaniach bankowych, wiekowanie, przeterminowane, DSO i DPO
  (tylko gdy przychody/koszty zakupowe okresu pozwalają je policzyć).
  Termin zobowiązań dostawców pochodzi z ekstrakcji faktury; gdy go
  brak, używana jest data faktury (przybliżenie oznaczone w raporcie).
- **Seria miesięczna** — przychody i koszty ostatnich 12 miesięcy
  (wykres SVG w UI), liczona tą samą regułą źródła co rachunek wyników.

Kompletność raportu uwzględnia m.in. propozycje dekretacji oczekujące na
zatwierdzenie, potwierdzone dokumenty zakupowe bez dekretacji, niepełne
szacunki podatkowe i nieznane salda rachunków.

## Raporty zapisywane i miesięczny raport autonomiczny

Tabela `reports` przechowuje pełny payload JSON raportu z chwili
generowania — historia nie zmienia się, gdy dane źródłowe zostaną później
poprawione. Unikalność per organizacja + rodzaj + okres daje idempotencję:
ponowne generowanie bez `force` zwraca istniejący raport.

Miesięczny raport autonomiczny za **poprzedni miesiąc kalendarzowy**
(Europe/Warsaw) generuje endpoint cron — ten sam mechanizm i sekret co
briefingi:

```bash
curl -X POST -H "Authorization: Bearer $CRON_SECRET" …/api/cron/reports
```

Wystarczy pokazać go codziennie (albo 1. dnia miesiąca): tylko pierwsze
wywołanie w miesiącu tworzy raporty, kolejne są pomijane. Bez
`CRON_SECRET` endpoint odpowiada uczciwe 503. Wygenerowanie raportu
miesięcznego jest zgłaszane w sekcji działań Autonomous Daily Briefingu.

## API

| Endpoint | Uprawnienie | Opis |
| --- | --- | --- |
| `GET /api/reports/summary?organizationId&from&to` | `reports:read` | raport za okres (JSON, wszystkie sekcje) |
| `GET /api/reports?organizationId` | `reports:read` | historia zapisanych raportów |
| `POST /api/reports/generate` | `reports:manage` | generuj i zapisz (`kind`, `force`) |
| `GET /api/reports/[id]/export?organizationId&format=csv\|html` | `reports:read` | eksport zapisanego raportu |
| `POST /api/cron/reports` | `CRON_SECRET` | miesięczny raport autonomiczny |

Granica tenanta jak wszędzie: nie-członek dostaje 404. Generowanie
i eksport są audytowane. Role: `reports:read` — owner/admin/accountant/
viewer/agent; `reports:manage` — owner/admin/accountant.

## Eksporty

- **CSV** — polski Excel (średniki, przecinek dziesiętny), wszystkie sekcje
  z kolumną źródła i uwagami o kompletności.
- **HTML** — drukowalny raport; PDF świadomie poza zakresem: wydrukuj
  HTML do PDF z przeglądarki.
- **JSON** — przez API (`summary` i payload zapisanych raportów).

## Agent CFO

Kontekst raportowy (poprzedni zamknięty miesiąc) zasila agenta CFO
nowymi ustaleniami: marża spadająca o ponad 5 punktów procentowych okres
do okresu, koncentracja kosztów zakupowych na jednym dostawcy (>50%),
ujemny przepływ pieniężny przy dodatnim wyniku operacyjnym (rozjazd
wyniku i gotówki).

## Ograniczenia (świadome)

- Nie jest to sprawozdanie finansowe ani rachunek przepływów pieniężnych
  w rozumieniu ustawy o rachunkowości; brak m.in. środków trwałych
  i amortyzacji, zapasów, rozliczeń międzyokresowych i rezerw.
- Wynik operacyjny jest przed podatkiem dochodowym; podatek dochodowy
  występuje wyłącznie jako szacowane zobowiązanie w bilansie.
- Waluta raportu: PLN (faktury sprzedażowe są dziś tylko PLN; transakcje
  i rachunki w innych walutach nie są przeliczane po kursie z sufitu).
- Brak natywnego PDF (druk HTML do PDF) i brak historii sald bankowych
  (saldo początkowe przepływów nieznane).
- Raport ładuje zaksięgowane linie do końca okresu; przy bardzo dużych
  księgach kolejnym krokiem będą agregacje SQL zamiast ładowania linii.

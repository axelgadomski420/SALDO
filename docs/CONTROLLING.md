# SALDO CONTROLLING — budżetowanie i kontroling

Moduł budżetowania i kontrolingu (migracja 0040) dla profili JDG,
COMPANY i FOUNDATION. Kwoty w groszach (integer minor units), obliczenia
deterministyczne w `src/domain/controlling.ts`, bez LLM.

## Model

- **Centra kosztów** (`cost_centers`): kod, nazwa, rodzaj
  (kosztowe / wynikowe / projekt / dział), osoba odpowiedzialna.
- **Budżety** (`budgets`): rok, nazwa, wersja, status
  `draft → approved → archived`, próg alertu w bps (domyślnie 90%).
  Rewizja kopiuje linie zatwierdzonego budżetu do nowej wersji draft
  z `parent_budget_id`; zatwierdzenie archiwizuje poprzednią wersję
  zatwierdzoną o tej samej nazwie i roku. Linie edytowalne tylko
  w drafcie.
- **Linie budżetu** (`budget_lines`): centrum (opcjonalne = cała
  organizacja), kategoria (`revenue`, `operating_cost`, `capex`,
  `other_income`, `other_cost`), konto (opcjonalne), miesiąc 1–12,
  kwota planowana, zachowanie kosztu (stały / zmienny / n/d).
  Plan wyniku jest wyliczany: przychody + pozostałe przychody
  − koszty operacyjne − pozostałe koszty; capex raportowany osobno
  (nie obciąża wyniku).
- **Import CSV planu**: nagłówek
  `center_code;category;account_code;month;amount;cost_behavior`
  (separator `;` albo `,`), kwoty polskie (`1 000,50`), centra
  tworzone po kodzie, błędy raportowane per linia, import tylko
  do draftu.
- **Mapowanie kont** (`budget_account_mappings`): konto → centrum,
  kategoria, zachowanie kosztu. Bez mapowania wykonanie z ksiąg
  trafia do kategorii wg rodzaju konta (przychód/koszt) i centrum
  „cała organizacja”.
- **Wpisy wykonania** (`budget_actual_entries`): ręczne/dokumentowe
  wykonanie poza księgami (np. capex z faktury), opcjonalny dokument
  dowodowy; jeden dokument co najwyżej raz (anty-duplikat).

## Wykonanie i wariancja

Wykonanie = zaksięgowane zapisy księgowe (`journal_entries` status
`posted`, przychody Ma−Wn, koszty Wn−Ma) zmapowane na centra
i kategorie + wpisy wykonania. Wariancja YTD per centrum i kategoria:
kwota (dodatnia = korzystna: przychody wykonanie−plan, koszty
plan−wykonanie) i procent planu YTD; `usedPercent` = wykonanie/plan.
Alert `threshold` od progu budżetu (domyślnie 90% planu YTD),
`over` powyżej 100% (dla kosztów/capex).

## Prognoza końca roku

Per kategoria: wykonanie YTD + pozostała część roku. Koszty:
maksimum z (pozostały plan, run-rate z miesięcy YTD, zobowiązania).
Przychody: pozostały plan, a od 3 miesięcy YTD konserwatywnie
minimum z planu i run-rate. Wynik prognozowany bez capex.
Zobowiązania: otwarte faktury zakupowe z terminem w przyszłości
(netto) jako zobowiązanie kosztowe — oznaczone w odpowiedzi API.

## Miękka blokada wydatku

`check-expense`: wydatek, po którym wykonanie YTD centrum/kategorii
przekroczy plan YTD, wymaga uzasadnienia (min. 10 znaków) — bez niego
422. Każda kontrola zapisywana w `budget_expense_checks` z planem,
wykonaniem i pozostałą kwotą (ślad decyzyjny, nie blokada księgowania).

## KPI

Marża wyniku, EBITDA przybliżona (wynik + amortyzacja z konta 400,
gdy zaksięgowana; inaczej `null` z notatką), udział kosztów stałych,
próg rentowności (koszty stałe / marża kontrybucji), DSO/DPO
z otwartych należności/zobowiązań, płynność w miesiącach kosztów
(gotówka z sald bankowych, gdy znana), rentowność centrów.
Brak danych = `null` + notatka, nigdy zgadywanie.

## Agenci

CFO zgłasza alerty progów i przekroczeń budżetu, STRATEGIST ujemną
wariancję wyniku z prognozą końca roku i progiem rentowności.
Ustalenia trafiają do briefingu przez kontekst twin
(`loadControllingAgentContext`), tylko przy zatwierdzonym budżecie
bieżącego roku.

## Ograniczenia (uczciwie)

- Wykonanie z ksiąg tylko PLN i tylko zapisy zaksięgowane; dokumenty
  niezaksięgowane wchodzą wyłącznie jako wpisy wykonania ręczne
  albo zobowiązania w prognozie.
- Amortyzacja do EBITDA z konta 400 — plan kont bez tego konta daje
  EBITDA `null`.
- DSO/DPO liczone z otwartych faktur i przychodów/kosztów YTD;
  bez danych `null`.
- Miękka blokada nie zatrzymuje księgowania ani płatności — to
  kontrola decyzyjna z uzasadnieniem i śladem.
- Uprawnienia `controlling:read/manage` (owner/admin/accountant
  pełne, viewer/agent odczyt), eksport/purge RODO obejmują tabele
  modułu, izolacja tenanta composite FK (SEC-02).

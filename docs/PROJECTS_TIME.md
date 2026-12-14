# SALDO PROJECTS & TIME — projekty i czas pracy

Migracja 0042. Kwoty w groszach (integer minor units), czas
w minutach (integer). UI `/projects` PL/EN, API `/api/projects`,
uprawnienia `projects:read` / `projects:manage` (owner/admin/
accountant zarządzają, viewer/agent tylko odczyt).

## Projekty

- Projekt ma klienta/kontrahenta z CRM (`counterparty_id`, null =
  projekt wewnętrzny), statusy planned/active/on_hold/completed/
  cancelled, daty, budżet godzin (minuty) i budżet kosztów (grosze)
  oraz próg alertu zużycia budżetu (domyślnie 90%).
- Powiązania bez dublowania: `cost_center_id` wskazuje centrum
  kosztów kontrolingu (budżet firmy żyje w CONTROLLING), a
  `grant_project_id` projekt grantowy NGO (budżet grantu, transze
  i rozliczenia żyją w `grant_projects`). Projekty nie kopiują
  tych budżetów.
- Kamienie milowe z terminami i statusem; zadania z przypisaniem
  (pracownik HR i/lub użytkownik), terminem i szacunkiem czasu.
- Alert budżetu: zużycie czasu (wpisy zgłoszone i zatwierdzone)
  oraz kosztów (zatwierdzony czas po stawkach kosztowych + koszty
  bezpośrednie) wobec budżetu; `threshold` od progu, `over` po
  przekroczeniu.

## Czas pracy i stawki

- Wpisy ręczne oraz timer (start/stop; jeden aktywny timer
  użytkownika, stop liczy minuty w górę do pełnej minuty, minimum 1).
- Stawki godzinowe (fakturowalna i kosztowa, grosze/godz.) per
  osoba i projekt w `project_rates`; rozstrzygnięcie snapshotu
  przy zapisie wpisu: pracownik w projekcie > stawka projektowa >
  domyślne stawki projektu. Zmiana stawek nie przepisuje historii.
- Cykl zatwierdzania: draft → submitted → approved/rejected;
  zatwierdzenie tylko ze zgłoszonego, odrzucenie zeruje znacznik
  zatwierdzenia, wpis na fakturze nie zmienia statusu.
- Kwota wpisu: `floor((minuty × stawka + 30) / 60)` — arytmetyka
  całkowita, zaokrąglenie połówkowe, odtwarzalne co do grosza.

## Fakturowanie czasu

- Akcja `bill-time` bierze zatwierdzony, fakturowalny,
  niezafakturowany czas projektu i grupuje go w pozycje faktury
  per stawka (ilość w milli-godzinach, netto tą samą formułą
  BigInt co `computeLine` faktur — bez rozjazdu groszy).
- Faktura powstaje istniejącym `createInvoice` (numeracja,
  CRM guard limitu kredytowego, audyt); sprzedawca z profilu
  organizacji, nabywca z karty kontrahenta projektu. Projekt
  bez klienta albo organizacja bez kompletu danych sprzedawcy
  dostaje jawny 422.
- Wpisy oznaczane `invoice_id` dokładnie raz; blokada sesyjna
  per projekt uniemożliwia równoległe podwójne zafakturowanie,
  a ponowne wywołanie bez nowego czasu zwraca 422.
- Wpis bez stawki fakturowalnej blokuje fakturowanie z komunikatem
  (najpierw ustaw stawkę), nie jest po cichu pomijany.

## Rentowność

- Przychód: netto faktur wygenerowanych z czasu projektu + jawne
  wpisy przychodu (`project_costs` kind=revenue).
- Koszty: zatwierdzony czas po stawkach kosztowych (fakturowalny
  i niefakturowalny) + jawne koszty bezpośrednie.
- Marża i marża % (null bez przychodu), czas fakturowalny /
  niefakturowalny i ich udział, wartość czasu zatwierdzonego
  jeszcze bez faktury (`unbilledMinor`).
- Agenci: CFO — przekroczenie/prog budżetu projektu i czas
  niezafakturowany; STRATEGIST — ujemna marża i zadania po
  terminie. Ustalenia trafiają do briefingu przez kontekst twin
  (`loadProjectsAgentContext`).

## Ewidencja czasu pracy (KP)

- Podstawowa ewidencja miesięczna per pracownik: minuty per dzień
  ze zgłoszonego i zatwierdzonego czasu, minuty ponad normę
  dobową 8 godz. (informacyjnie) oraz nieobecności z HR
  (`employee_absences`: urlop/chorobowe/bezpłatne/inne) z liczbą
  dni roboczych. Ewidencja nie zastępuje rozliczenia płacowego
  w module PAYROLL.

## Ograniczenia (uczciwie)

- Fakturowanie czasu tylko w PLN i jedną stawką VAT podaną przy
  wywołaniu; czas walutowy nie istnieje w tym przyroście.
- Koszt czasu bez stawki kosztowej liczony jest jako 0 (minuty są
  raportowane), SALDO nie zgaduje kosztu pracownika z płac.
- Timer jest znacznikiem po stronie serwera (start/stop), bez
  heartbeatów klienta; zamknięcie przeglądarki nie zatrzymuje
  timera — użytkownik zatrzymuje go ręcznie.
- Zadania nie mają podzadań ani zależności; kamienie milowe nie
  generują faktur częściowych (faktura zawsze z czasu).

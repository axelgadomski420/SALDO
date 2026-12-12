# SALDO COLLECTIVE LEARNING — pamięć doświadczeń agentów

Agenci wymieniają **zweryfikowane doświadczenia**, nie opinie modelu.
Doświadczenie powstaje wyłącznie z prawdziwego zdarzenia o znanym wyniku
i niesie: problem, założenia, podjęte działanie, przewidywany i
rzeczywisty rezultat, ocenę skuteczności (0–1), koszt, odwołania do
źródeł, wiarygodność, status weryfikacji i wersję zapisu.

## Źródła doświadczeń

| Rodzaj | Zdarzenie | Wynik |
| --- | --- | --- |
| `finding_outcome` | użytkownik potwierdza/odrzuca ustalenie agenta | confirmed / refuted (możliwy fałszywy alarm) |
| `match_outcome` | potwierdzenie/odrzucenie propozycji dopasowania transakcji | skuteczność scoringu |
| `extraction_correction` | korekta pola w kolejce weryfikacji | błąd ekstrakcji (pole, metoda, przed→po, bez treści dokumentu) |
| `forecast_outcome` | predykcja minimum salda +30 dni zapisana przy briefingu/snapshocie, oceniona po horyzoncie względem transakcji bankowych | kalibracja prognozy |
| `tax_outcome` | obowiązek oznaczony jako wykonany, opcjonalnie z kwotą faktycznie zapłaconą | trafność szacunku Tax Engine |

Zapis jest idempotentny per `(organizacja, rodzaj, subject_key)` —
powtórka zdarzenia aktualizuje wynik zamiast dublować pamięć. Cofnięcie
decyzji (ponowne otwarcie ustalenia/obowiązku) cofa doświadczenie do
stanu oczekującego i niezweryfikowanego.

## Warstwy pamięci

- **Krótkoterminowa:** otwarte ustalenia i ostatnie przebiegi agentów
  (istniejące tabele `agent_findings` / `agent_runs`).
- **Długoterminowa:** zweryfikowane doświadczenia
  (widok `agent_memory_long_term`).
- **Pamięć błędów:** doświadczenia obalone (`agent_memory_errors`).
- **Skuteczne strategie:** potwierdzone o skuteczności ≥ 0,8
  (`agent_memory_effective_strategies`).

Widoki są zapytaniami nad tymi samymi rekordami, nie osobnymi silosami.

## Współdzielenie i wpływ na priorytet

Mapa kompetencji określa, z których doświadczeń agent może korzystać:
FUTURE z kalibracji prognoz i wyników ustaleń CFO/FUTURE, GUARDIAN
z korekt ekstrakcji i dopasowań, TAX z wyników podatkowych, CFO
z własnych ustaleń, prognoz i dopasowań. Niezweryfikowane doświadczenia
(np. predykcja przed horyzontem) nigdy nie wpływają na innych agentów.

Jedyny wpływ uczenia na zachowanie systemu: **priorytet ustalenia**
może się zmienić o co najwyżej ±15 pkt na podstawie zweryfikowanych
wyników ustaleń tego samego agenta i typu (często odrzucane toną, często
potwierdzane rosną). Zmiana jest zawsze jawna — ustalenie niesie
adnotację i odwołania do doświadczeń, które na nią wpłynęły. Ustalenia
**critical nigdy nie są obniżane ani ukrywane**.

## Granice samodoskonalenia

System **nie** zmienia samodzielnie: reguł podatkowych, progów
księgowych, uprawnień, polityki danych AI ani kodu produkcyjnego.
Takie zmiany wymagają wersjonowania, testów regresji i kontrolowanego
wdrożenia przez człowieka. Doświadczenia są danymi organizacji i nie
wychodzą poza jej granicę tenanta; treść dokumentów nie jest zapisywana
w doświadczeniach (korekta ekstrakcji przechowuje tylko wartość pola).

## Mierniki

`GET /api/agents/metrics` zwraca per agent: liczbę ustaleń,
potwierdzonych/odrzuconych, **False Intervention Rate**,
**Error Recurrence Rate** (udział obalonych doświadczeń powtarzających
wcześniejszy wzorzec błędu), a zbiorczo **Forecast Calibration**
(średni błąd bezwzględny i ze znakiem minimum salda) oraz
**Collective Learning Gain** (trafność ustaleń z odwołaniem do
doświadczeń vs bez, z flagą małej próby). Brak danych to `null`,
nigdy zero udające pomiar.

## API i UI

- `GET /api/agents/experiences?organizationId=&agentId=&kind=&outcome=`
- `GET /api/agents/metrics?organizationId=`
- `POST /api/agents/experiences/evaluate-forecasts` (opcjonalne `asOf`
  do symulacji upływu czasu w testach; rzeczywiste saldo wyłącznie
  z zapisanych transakcji)
- Ekran `/agents/memory`: doświadczenia, mierniki i zasady uczenia.

## Pominięte w tym przyroście

Embeddingi i wyszukiwanie wektorowe (Qdrant), tryb shadow dla nowych
strategii, automatyczne strojenie reguł/thresholdów, uczenie między
organizacjami (wymagałoby osobnej analizy prywatności i zgód).

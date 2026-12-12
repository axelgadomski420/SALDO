# Digital Twin, Future i agenci (Etap II)

Pierwszy przyrost Etapu II: deterministyczny rdzeń inteligencji. AI (przez
AI Router) jest wyłącznie warstwą opcjonalnych wyjaśnień oznaczonych
`verified: false`. Żaden agent nie wykonuje operacji finansowych — agenci
analizują, ostrzegają i rekomendują. Wykonanie to Etap IV, za mandatami
i weryfikacją Guardian.

## Digital Twin (`src/domain/twin.ts`)

Agregacja stanu organizacji z potwierdzonych danych: salda rachunków,
przepływy 30/90 dni, należności otwarte z wiekowaniem, szacowany VAT
bieżącego okresu, koszty per kategoria, dokumenty oczekujące, status
integracji. Każda wartość ma **provenance**: źródło
(`bank`/`ksef`/`invoice`/`document`/`calculated`), datę aktualności
i pewność. Brak źródła = jawny brak wartości (np. `cash.totalMinor: null`),
nigdy liczba zgadnięta.

Należność otwarta to faktura wysłana/przyjęta w KSeF pomniejszona
o potwierdzone dopasowania wpływów. Termin płatności pochodzi z faktury
(`payment_due_date`); dla starszych faktur bez terminu twin przyjmuje
14 dni od wystawienia i mówi o tym w provenance.

Szacowany VAT to VAT należny z faktur bieżącego okresu, **bez** VAT
naliczonego z zakupów (ekstrakcja dokumentów jeszcze nie istnieje).
Służy planowaniu płynności i jest wszędzie oznaczony jako szacunek,
nie deklaracja.

Snapshoty (`POST /api/twin/snapshot`) zapisują pełny twin z provenance
do `twin_snapshots` — historia kondycji firmy do porównań w czasie.

## Company Health Score

Przejrzysta formuła wagowa 0–100, rozbicie zawsze widoczne:

| Składnik | Waga | Reguła |
| --- | --- | --- |
| Płynność | 35 | miesiące przeciętnych obciążeń pokryte gotówką; 3+ mies. = 100 |
| Przeterminowane należności | 25 | 100 − udział przeterminowanych w otwartych |
| Regularność wpływów | 20 | miesiące z wpływem spośród ostatnich 3 |
| Bufor na VAT | 20 | gotówka względem szacowanego VAT okresu |

Składnik bez danych jest wyłączany, a wagi renormalizowane. Brak danych
w ogóle = wynik `null`, nie zero i nie zgadywanie. Ten sam zestaw danych
zawsze daje ten sam wynik — to nie jest „wynik AI”.

## SALDO FUTURE (`src/domain/forecast.ts`)

Prognoza płynności (domyślnie 90 dni) jako arytmetyka jawnych założeń:

- wpływy: otwarte należności w terminie powiększonym o historyczne
  opóźnienie kontrahenta (z potwierdzonych płatności),
- obciążenia: wykryte płatności cykliczne (ten sam kontrahent, podobna
  kwota ±15%, co najmniej 2 wystąpienia w różnych miesiącach) rzutowane
  miesięcznie,
- szacowany VAT w ustawowym terminie (25. dzień następnego miesiąca).

Cztery scenariusze: bazowy, optymistyczny (−7 dni), pesymistyczny
(+14 dni, wpływy 90%), kryzysowy (+30 dni, wpływy 70%, obciążenia 110%).
Odpowiedź API zawiera założenia każdego scenariusza, dzień minimum,
pierwszą datę salda ujemnego i zakres niepewności
(optymistyczny − kryzysowy). Bez salda startowego prognoza liczona jest
od zera i mówi o tym wprost (`startingKnown: false`).

Ograniczenia: prognoza nie zna przyszłych sprzedaży, jednorazowych
wydatków ani VAT naliczonego; wykrywanie cykliczności wymaga historii
transakcji. To narzędzie wczesnego ostrzegania, nie gwarancja.

## Agenci (`src/domain/agents.ts`, `src/server/agents/`)

Czyste funkcje regułowe twin + prognoza → ustalenia (findings) z dowodami
(odwołania do faktur/transakcji/dokumentów) i rekomendacją:

- **SALDO CFO** — bufor płynności < 1 mies., wzrost kosztów kategorii
  > 30% (30 vs 30 dni), koncentracja > 50% należności na kontrahencie.
- **SALDO FUTURE** — saldo ujemne w scenariuszu bazowym (krytyczne) lub
  pesymistycznym (ostrzeżenie), przeterminowane należności, termin VAT
  w ciągu 14 dni.
- **SALDO GUARDIAN** — duże transakcje bez dopasowania, faktury
  odrzucone/do uzgodnienia, dokumenty oczekujące > 7 dni lub odrzucone,
  KSeF/bank niepołączony lub synchronizacja starsza niż 7 dni.

Uruchomienie zapisuje `agent_runs`; ustalenia deduplikowane są po
`dedupe_key`, dopóki są otwarte/potwierdzone (drugi przebieg nie tworzy
kopii). Odrzucone ustalenie może wrócić, jeśli warunek nadal występuje.
Opcjonalne wyjaśnienie AI (`explainWithAi`) wysyła wyłącznie agregaty
ustalenia z wrażliwością `internal` przez AI Router; brak dostawcy lub
budżetu pomija wyjaśnienie bez błędu, a koszt trafia do księgi użycia
i `agent_runs.cost_micro_usd`.

## API

- `GET /api/twin?organizationId=` — twin liczony na żywo (`twin:read`)
- `POST /api/twin/snapshot` — zapis snapshotu (`agents:run`)
- `GET /api/future/cashflow?organizationId=&days=90` — prognoza (`twin:read`)
- `POST /api/agents/run` — uruchomienie agentów (`agents:run`)
- `GET /api/agents/findings?organizationId=&status=open` — katalog i ustalenia
- `PATCH /api/agents/findings` — potwierdź/odrzuć/otwórz ponownie

Granica tenanta jak wszędzie: nieczłonek dostaje 404.

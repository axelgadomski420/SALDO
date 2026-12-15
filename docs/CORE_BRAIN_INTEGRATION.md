# Integracja SALDO ↔ CORE — „CORE jako mózg aplikacji” (migracja 0056)

Dyrektywa właściciela 2026-12-15: „weź CORE umieść w sobie jako mózg całej
aplikacji”. Ten dokument opisuje, jak SALDO łączy się z CORE, jakie dane
wychodzą i dlaczego, oraz jak integracja degraduje się przy braku
konfiguracji lub awarii CORE.

**Stan po domknięciu 2026-12-15 (audyt kontraktu po poprawkach CORE
CF-17/CF-18/CF-19/CF-10):** CORE **jest wdrożone na żywo**:
`https://core.axelgadomski.workers.dev`. Diagnostyka tylko do odczytu
(bez klucza) zweryfikowana 2026-12-15: `GET /healthz` → 200
`{status: "ok", runtime: "cloudflare-workers", version:
"0.20.0-cf10-reliability-wired"}`; `GET /readyz` → 200
`{status: "ready", db: true, schema_tables: 14}`; trasa Brain API bez
klucza → 401 `unauthorized` w kształcie `{error: {code, message}}`.
Połączenie SALDO→CORE na żywo wymaga jeszcze WŁASNEGO klucza aplikacji
SALDO w CORE (patrz „Akcja właścicielska”) — klucz osobisty właściciela
(`rdr_…`) nie jest i nie będzie używany przez SALDO.

## Kontrakt (audyt pole po polu, 2026-12-15)

Klient SALDO (`src/server/coreBrain/client.ts`) implementuje Brain API
z edycji Cloudflare CORE (`~/workspace/core/apps/cloudflare/src/brain.ts`,
`src/findings.ts`, `src/missions.ts`, trasy w `src/index.ts`). Audyt po
poprawkach CORE (CF-17 llmOptimizer, CF-18 LEARN+CONTEXT, CF-19 głos,
CF-10 niezawodność) porównał klienta z bieżącym kodem CORE punkt po
punkcie. **Kontrakt w częściach używanych przez SALDO się nie zmienił** —
zweryfikowane punkty:

| Punkt kontraktu | Stan w CORE (bieżący kod) | Klient SALDO |
|---|---|---|
| Wersja koperty | `BRAIN_CONTRACT = 'radar-brain/1'` | `CORE_BRAIN_CONTRACT = "radar-brain/1"`; od tego przyrostu klient **waliduje** kopertę (niżej) |
| Kształt koperty | `{contract, request_id, data, provenance{organization_id, application_id, sources, generated_by, verification}}` | czyta `data`/`provenance`; pola wersjonowane w `CORE_BRAIN_CONTRACT_FIELDS` |
| Kształt błędu | `{error: {code, message}}` (HttpError) | parsowany wprost |
| `GET /healthz` | `{status, runtime, version}`, bez koperty i bez klucza | `coreHealth` |
| `GET /readyz` | `{status, db, schema_tables}`, 200 albo 503 | `coreReadyz` (503 = odpowiedź „niegotowe”, nie błąd) |
| `POST /v1/brain/tasks` | scope `brain:tasks:write`; `Idempotency-Key` 8–128 znaków; body `template_key, goal, title, input, person_links`; 201 (nowe) / 200 (replay) | wysyła dokładnie te pola; klucz `saldo-<uuid>` |
| DTO zadania | `id, template_key, template_version, goal, input_data_class, person_links, status, mission, findings, forecast, created_at, updated_at`; `status` DTO = status misji, gdy misja istnieje | mapuje przez `mission.status ?? status` |
| Statusy misji | `queued, running, waiting_approval, blocked, done, failed, needs_reconciliation` | `mapBrainTaskStatus` pokrywa wszystkie |
| Findings | `findingDto`: id, mission_id, step_id, agent_id, kind, title, detail, severity, confidence, status, evidence, dedupe_key, claim, producer_model, producer_tier, created_at, updated_at | propozycja budowana z title/detail/status/kind |
| Prognoza zadania | `forecastDto`: id, task_type, outcomes, consequences, risks, forecast_hash, calibration_status (`insufficient_data`/`tracking`), history_sample, status, settled_outcome_key, brier_score, settled_at, created_at | przechowywana jako jsonb, pokazywana ze statusem kalibracji |
| `GET /v1/brain/forecast/accuracy` | scope `brain:tasks:read`; `by_task_type[{task_type, settled_count, mean_brier_score, calibration_status}], total_settled, min_sample_for_calibration (10), note` | interfejs `ForecastAccuracy` zgodny co do pola |
| `POST /v1/brain/feedback` | scope `brain:feedback:write`; body `task_id, outcome (success/partial/failure), outcome_code, actual_result, person_updates, idempotency_key (min 8)`; odpowiedź 201 `{feedback_id, task_id, outcome, forecast_settlement, learning}`; replay po `idempotency_key` | wysyła dokładnie te pola; treść odpowiedzi nie jest wymagana do decyzji |
| Szablony | seedy migracji 0003 CORE: `company-research`, `market-scan` (status active); brak szablonu = 404 `template_not_found` | `CORE_BRAIN_TEMPLATES` = te dwa klucze |
| Limit aplikacji | dzienny limit zadań aplikacji: 429 `application_task_quota_exceeded` (CF-8 aplikacje) | błąd przepuszczany z kodem; ponowienia odczytów obejmują 429, tworzenie zadania 429 nie ponawia w pętli |

### Wersjonowanie kontraktu (od tego przyrostu)

Każda odpowiedź z tras `/v1/brain/*` musi nieść kopertę z
`contract = "radar-brain/1"`. Inna wersja albo brak pola to **jawny błąd
kontraktu**: klient rzuca `CoreBrainError` z kodem `contract_mismatch`,
zapisuje go w `core_brain_calls`, a panel `/core-brain` pokazuje
ostrzeżenie z liczbą i czasem ostatniego wystąpienia. Klient nigdy nie
mapuje niezgodnej odpowiedzi na puste dane — dryf kontraktu nie może
udawać „mózg nic nie znalazł”. Trasy bez koperty (`/healthz`, `/readyz`)
walidacji nie podlegają.

Lista pól kontraktu jest wersjonowana w kodzie
(`CORE_BRAIN_CONTRACT_FIELDS` w `src/domain/coreBrain.ts`), a test
kontraktowy (`tests/core-brain.test.ts`) porównuje ją ze złotymi
próbkami z kodu CORE oraz z odpowiedziami fixture
(`tests/integration/core-fixture.mjs`, zaktualizowanego do bieżącego
kontraktu: DTO zadania z misją i zamrożoną prognozą, feedback 201
z rozliczeniem, `template_not_found` 404, `/readyz`). Zmiana kształtu
po którejkolwiek stronie ma najpierw oblać test, nie produkcję.

### Co poprawki CORE oznaczają dla zadań SALDO

- **CF-17 (llmOptimizer):** CORE pilnuje budżetów i limitów kroków
  wywołań modeli; zadanie mózgu może zakończyć się błędem dostawcy albo
  limitu mimo poprawnego żądania SALDO. SALDO pokazuje wtedy prawdziwy
  kod błędu z CORE i ponawia odczyty statusu z backoffem — nie zgaduje
  wyniku.
- **CF-18 (LEARN + CONTEXT):** przed turą/zadaniem CORE składa pakiet
  kontekstu organizacji (brief DREAMS, delty LEARN, retrieval), a
  feedback SALDO zasila ten cykl: decyzje człowieka przy propozycjach
  są dowodem, z którego mózg uczy się o organizacji. Kontrakt Brain API
  bez zmian; zmienia się jakość kontekstu po stronie CORE.
- **CF-19 (głos):** warstwa głosowa CORE nie zmienia kontraktu Brain
  API używanego przez SALDO. Kanał głosowy eskalacji alertów SALDO to
  osobna ścieżka (nadal `voice_not_configured`, dopóki mostek głosowy
  CF-14 nie ruszy) — zadania mózgu nie dzwonią.
- **CF-10 (niezawodność):** feedback o porażce tworzy po stronie CORE
  incydent i obciąża budżet błędów agenta BRAIN; misja może wejść
  w status `needs_reconciliation` — SALDO mapuje go na `failed`
  z zachowaniem oryginalnego statusu misji w `mission_status`.

## Diagnostyka żywego wdrożenia (panel /core-brain)

Panel wykonuje samymi odczytami: `GET /healthz` i `GET /readyz`
(publiczne) oraz — gdy klucz aplikacji jest ustawiony — sondę
`GET /v1/brain/forecast/accuracy`. Wynik klasyfikuje
`classifyCoreDiagnostics`:

| Stan | Znaczenie | Akcja |
|---|---|---|
| `core_not_configured` | brak `SALDO_CORE_URL` | ustaw env na serwerze SALDO |
| `core_url_invalid` | adres niedozwolony w tym środowisku (np. HTTP/loopback na produkcji) | popraw `SALDO_CORE_URL` (HTTPS, host publiczny) |
| `core_unreachable` | healthz nie odpowiada | sprawdź adres i dostępność wdrożenia CORE |
| `core_not_ready` | healthz żyje, readyz zgłasza niegotowość (baza/tabele) | problem po stronie wdrożenia CORE |
| `core_alive_key_missing` | **CORE żyje i jest gotowe, ale SALDO nie ma własnego klucza aplikacji** | utwórz klucz aplikacji SALDO (akcja właścicielska niżej) i ustaw `SALDO_CORE_API_KEY` |
| `core_key_rejected` | CORE żyje, sonda z kluczem SALDO dostaje 401/403 | klucz wygasł/odwołany albo ma za wąskie scope'y |
| `core_ready` | healthz + readyz + sonda z kluczem przechodzą | integracja gotowa do zadań |

Diagnostyka działa także przy samym `SALDO_CORE_URL` (bez klucza) —
healthz/readyz nie wymagają autoryzacji. Adres jest konfigurowalny
wyłącznie przez env; produkcyjne wdrożenie CORE to
`https://core.axelgadomski.workers.dev`.

## Obserwowalność

Panel pokazuje statystyki z istniejącego rozliczenia `core_brain_calls`
(ostatnie 30 dni, bez nowej migracji): liczbę wywołań i błędów per
operacja, odsetek błędów oraz percentyle czasu odpowiedzi p50/p95/max
liczone w SQL (`percentile_cont`) z kolumny `latency_ms`, a także
najczęstsze kody błędów i osobno licznik `contract_mismatch`.
Rozliczenie nadal nie zawiera treści wywołań ani klucza.

## Ponowienia

Odczyty (status zadania, trafność prognoz, sonda) ponawiają się do
4 prób przy błędach przejściowych (sieć, timeout, HTTP 408/429/502/
503/504) z wykładniczym backoffem 300 → 900 → 2700 ms (sufit 5 s;
`brainRetryDelayMs`, podstawa nadpisywalna przez
`SALDO_CORE_RETRY_BASE_MS`). Zapisy (utworzenie zadania, feedback)
ponawiają się do 2 prób przy sieci/502/503/504 — oba są idempotentne
po stronie CORE (klucz idempotencji zadania i feedbacku), więc
ponowienie nie tworzy duplikatów.

## Architektura

- **Konfiguracja wyłącznie przez env:** `SALDO_CORE_URL`,
  `SALDO_CORE_API_KEY` (WŁASNY klucz aplikacji SALDO w CORE). Klucz
  występuje tylko w nagłówku `Authorization` wychodzących wywołań —
  nigdy w bazie, logach ani audycie. Brak konfiguracji = status
  `core_not_configured` w panelu i pełna samodzielność SALDO.
  Integracja jest warstwą, nie zależnością krytyczną.
- **Mapowanie granic:** organizacja SALDO = osobna organizacja w CORE.
  Wiersz `core_brain_links` (migracja 0056) przechowuje mapowanie;
  identyfikator organizacji CORE jest potwierdzany z `provenance`
  koperty Brain API przy pierwszym wywołaniu (klucz API niesie
  organizację po stronie CORE — SALDO jej nie wybiera i nie wysyła).
  W identyfikatorach nie ma danych osobowych.
- **Wysyłka sprawy:** `sendCaseToBrain` buduje cel zadania wyłącznie
  z numeru i tytułu sprawy po przejściu przez `scrubBrainText`
  (usuwa e-maile, PESEL w obu zapisach, NIP w obu zapisach, telefony
  PL) oraz `input = {data_class: "task_internal", subject_ref: numer
  sprawy, case_category, institution_kind}`. `person_links` jest zawsze
  puste — profile ludzi w CORE nie są zasilane z SALDO tą integracją.
- **Wynik = propozycja:** odświeżanie statusów (panel ręcznie, job
  `core-brain-sync` co 15 minut) zamienia ukończone zadanie w wiersz
  `core_brain_proposals` — propozycję w kolejce akceptacji Centrum
  dowodzenia (źródło `core`, href `/core-brain`) i na ekranie
  `/core-brain`. Mózg niczego w SALDO nie wykonuje. Dopiero
  zatwierdzenie przez człowieka tworzy zwykłe zadanie `command_tasks`
  (source `core-brain`) — dalej obowiązują standardowe bramki SALDO.
- **Feedback:** decyzja człowieka wraca do CORE przez
  `POST /v1/brain/feedback` (approve → `success`/`human_accepted_result`,
  reject → `failure`/`human_rejected_result`), co rozlicza zamrożoną
  prognozę zadania w FORECAST CORE. Błąd wysyłki feedbacku nie cofa
  decyzji — propozycja dostaje `feedback_status = failed` i przycisk
  ponowienia w panelu.
- **FORECAST:** ekran `/future` pokazuje trafność prognoz mózgu
  z endpointu `/v1/brain/forecast/accuracy` — liczbę z CORE (średni
  Brier, status kalibracji, liczba rozliczonych prognoz). SALDO nie
  liczy tej trafności lokalnie; bez połączenia sekcja mówi wprost, że
  jest niedostępna.
- **Kill switch:** `core_brain_links.enabled = false` odcina wysyłkę
  zadań i feedbacku (409), bez wpływu na resztę SALDO.
- **Audyt:** każde wywołanie Brain API zapisuje wiersz
  `core_brain_calls` (operacja, status HTTP, kod błędu, czas) — bez
  treści zadań i bez klucza. Linkowanie i kill switch mają wpisy
  w `audit_log` (`core_brain.linked`, `core_brain.enabled/disabled`).

## Jakie dane wychodzą do CORE i dlaczego

| Dane | Dlaczego | Czego NIE wysyłamy |
|---|---|---|
| Numer i tytuł sprawy (po scrubberze) | cel zadania dla piramidy | PESEL, NIP osób, e-maile, telefony — usuwane deterministycznie przed wysyłką |
| Kategoria sprawy, rodzaj instytucji | kontekst klasyfikacji zadania | treści dokumentów, kwot, danych księgowych |
| Wynik decyzji człowieka (success/failure + kod) | rozliczenie prognozy i uczenie mózgu na błędach | treści decyzji, danych osoby decydującej poza id w audycie SALDO |

## Bezpieczeństwo i degradacja

- Timeout 10 s na próbę; ponowienia z backoffem jak wyżej; brak retry
  przy pozostałych 4xx (poza 408/429 przy odczytach).
- Na produkcji (`SALDO_ENV=production`) `SALDO_CORE_URL` musi być HTTPS
  i nie może wskazywać loopbacka ani sieci prywatnych — inaczej status
  `core_url_invalid` i brak wysyłek.
- Błąd CORE nigdy nie blokuje operacji SALDO: panel pokazuje stan
  diagnostyki z powodem, odświeżanie zapisuje błąd na wierszu zadania
  i kontynuuje resztę, a `/future` pokazuje sekcję jako niedostępną.
- Izolacja tenanta: wszystkie zapytania są scoped do organizacji;
  obca organizacja dostaje 403/404 przez `guardOrganization`
  (uprawnienia `core:read` / `core:manage`).

## Akcja właścicielska (jedyna): własny klucz aplikacji SALDO w CORE

Bez tego kroku diagnostyka SALDO pokaże `core_alive_key_missing`
(CORE żyje — zweryfikowane 2026-12-15 — ale SALDO nie ma czym się
przedstawić). Klucz osobisty właściciela nie może zostać użyty:
niesie pełne scope'y właściciela i należy do człowieka, nie do
aplikacji.

1. W CORE utwórz aplikację Brain o nazwie `saldo` w organizacji
   właściciela oraz klucz API przypięty do tej aplikacji, ze scope'ami
   wyłącznie: `brain:tasks:read`, `brain:tasks:write`,
   `brain:feedback:write`. CORE nie ma dziś samoobsługowego tworzenia
   kluczy w PWA — klucz powstaje na poziomie bazy D1 wdrożenia (tak
   powstał klucz właściciela przy deployu); najprościej polecić jego
   utworzenie Muse'owi z dostępem do połączonego konta Cloudflare.
2. Wartość klucza wklej **jednorazowo** jako `SALDO_CORE_API_KEY`
   w env serwera SALDO (razem z `SALDO_CORE_URL=https://core.axelgadomski.workers.dev`).
   Nigdy przez czat, nigdy do bazy ani repo.
3. W panelu SALDO `/core-brain` diagnostyka ma przejść w stan
   `core_ready`; wtedy połącz organizację przyciskiem „Połącz
   organizację z CORE”.

## Testy

- Jednostkowe: `tests/core-brain.test.ts` — scrubber, mapowanie
  statusów, walidacja URL produkcji, budowa propozycji, lista
  szablonów = seed CORE, walidacja koperty (odrzucenie obcej wersji),
  backoff, klasyfikacja diagnostyki, złote próbki kontraktu oraz
  dwukierunkowy test kontraktu na żywym fixture (pola odpowiedzi =
  `CORE_BRAIN_CONTRACT_FIELDS`; klient odrzuca kopertę `radar-brain/2`
  jako `contract_mismatch`).
- Serwisowe (realny PostgreSQL + fixture HTTP):
  `tests/services-db.test.ts`, blok „CORE-BRAIN” — brak konfiguracji =
  zero wysyłek; zadanie → propozycja i zero wykonań; feedback po
  decyzji (approve i reject); kill switch; awaria CORE nie psuje
  SALDO; diagnostyka (żyje-bez-klucza / klucz odrzucony / gotowe)
  i statystyki wywołań z percentylami.
- E2E HTTP: sekcja „CORE BRAIN” w `tests/integration/e2e.mjs`,
  bramkowana `SALDO_E2E_CORE_FIXTURE=1`, fixture
  `tests/integration/core-fixture.mjs` implementuje bieżący kontrakt
  Brain API (koperta, idempotencja, feedback z rozliczeniem prognozy,
  forecast accuracy, `/healthz`, `/readyz`, `/__test__/state`).

## Ograniczenia (uczciwie)

- Brak żywego połączenia SALDO→CORE: CORE jest wdrożone i zdrowe
  (zweryfikowane odczytami 2026-12-15), ale SALDO nie ma jeszcze
  własnego klucza aplikacji — integracja jest zweryfikowana na
  fixture zgodnym z bieżącym kontraktem CORE, nie na żywym CORE
  z prawdziwym zadaniem.
- CORE nie zwraca listy zadań przy linkowaniu — identyfikator
  organizacji CORE potwierdza się dopiero przy pierwszym zadaniu.
- Status zadania jest odpytywany (polling co 15 minut przez scheduler
  albo ręcznie w panelu); CORE nie ma webhooka zwrotnego do SALDO.
- Szablony zadań to wyłącznie dwa seedy CORE; nowe szablony wymagają
  seedu po stronie CORE i dopisania do `CORE_BRAIN_TEMPLATES`.

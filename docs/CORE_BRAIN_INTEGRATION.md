# Integracja SALDO ↔ CORE — „CORE jako mózg aplikacji” (migracja 0056)

Dyrektywa właściciela 2026-12-15: „weź CORE umieść w sobie jako mózg całej
aplikacji”. Ten dokument opisuje, jak SALDO łączy się z CORE, jakie dane
wychodzą i dlaczego, oraz jak integracja degraduje się przy braku
konfiguracji lub awarii CORE. Stan: kod kompletny i przetestowany na
fixture zgodnym z kontraktem; **połączenie na żywo nie istnieje**, bo
CORE nie jest jeszcze wdrożony na Cloudflare właściciela (konto
Cloudflare zostało połączone 2026-12-15, ale Worker `core` i baza D1
nie zostały jeszcze utworzone).

## Kontrakt (zweryfikowany w kodzie CORE, nie zgadywany)

Klient SALDO (`src/server/coreBrain/client.ts`) implementuje Brain API
z edycji Cloudflare CORE (`~/workspace/core/apps/cloudflare/src/brain.ts`,
trasy w `src/index.ts`):

| Operacja | Endpoint CORE | Scope klucza | Uwagi |
|---|---|---|---|
| Zdrowie | `GET /healthz` | — | bez koperty, zwraca `{status, version}` |
| Utwórz zadanie | `POST /v1/brain/tasks` | `brain:tasks:write` | nagłówek `Idempotency-Key` (8–128 znaków); koperta `radar-brain/1` |
| Status zadania | `GET /v1/brain/tasks/{id}` | `brain:tasks:read` | DTO: status misji, findings, forecast, `provenance.verification.status` |
| Trafność prognoz | `GET /v1/brain/forecast/accuracy` | `brain:tasks:read` | rozliczenia FORECAST: `by_task_type[]`, `mean_brier_score`, `calibration_status`, `total_settled` |
| Feedback | `POST /v1/brain/feedback` | `brain:feedback:write` | `idempotency_key` w body (min 8 znaków); rozlicza zamrożoną prognozę Brierem |

Szablony zadań seedowane w CORE (migracja 0003 CORE): `company-research`,
`market-scan`. SALDO nie wysyła innych szablonów
(`CORE_BRAIN_TEMPLATES` w `src/domain/coreBrain.ts`).

## Architektura

- **Konfiguracja wyłącznie przez env:** `SALDO_CORE_URL`,
  `SALDO_CORE_API_KEY` (klucz aplikacji SALDO w CORE). Klucz występuje
  tylko w nagłówku `Authorization` wychodzących wywołań — nigdy w bazie,
  logach ani audycie. Brak konfiguracji = status `core_not_configured`
  w panelu i pełna samodzielność SALDO. Integracja jest warstwą, nie
  zależnością krytyczną.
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
  zadań i feedbacku (409), bez wpływu na resztę SALDO. Odświeżanie
  statusów działa dalej, żeby kolejka nie zastygała.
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

- Timeout 10 s, maksymalnie 2 próby przy błędach sieciowych i
  502/503/504; brak retry przy 4xx.
- Na produkcji (`SALDO_ENV=production`) `SALDO_CORE_URL` musi być HTTPS
  i nie może wskazywać loopbacka ani sieci prywatnych — inaczej status
  `core_url_invalid` i brak wysyłek.
- Błąd CORE nigdy nie blokuje operacji SALDO: status panelu pokazuje
  `reachable: false` z powodem, odświeżanie zapisuje błąd na wierszu
  zadania i kontynuuje resztę, a `/future` pokazuje sekcję jako
  niedostępną.
- Izolacja tenanta: wszystkie zapytania są scoped do organizacji;
  obca organizacja dostaje 403/404 przez `guardOrganization`
  (uprawnienia `core:read` / `core:manage`).

## Testy

- Jednostkowe: `tests/core-brain.test.ts` (scrubber, mapowanie statusów,
  walidacja URL produkcji, budowa propozycji, lista szablonów = seed CORE).
- Serwisowe (realny PostgreSQL + fixture HTTP):
  `tests/services-db.test.ts`, blok „CORE-BRAIN” — brak konfiguracji =
  zero wysyłek; zadanie → propozycja i zero wykonań; feedback po
  decyzji (approve i reject); kill switch; awaria CORE nie psuje SALDO.
- E2E HTTP: sekcja „CORE BRAIN” w `tests/integration/e2e.mjs`,
  bramkowana `SALDO_E2E_CORE_FIXTURE=1`, fixture
  `tests/integration/core-fixture.mjs` implementuje kontrakt Brain API
  (koperta, idempotencja, feedback, forecast accuracy, `/__test__/state`).

## Ograniczenia (uczciwie)

- Brak żywego połączenia: CORE nie jest wdrożony na Cloudflare
  właściciela; integracja jest zweryfikowana na fixture zgodnym
  z kontraktem odczytanym z kodu CORE, nie na produkcji CORE.
- CORE nie zwraca listy zadań przy linkowaniu — identyfikator
  organizacji CORE potwierdza się dopiero przy pierwszym zadaniu.
- Status zadania jest odpytywany (polling co 15 minut przez scheduler
  albo ręcznie w panelu); CORE nie ma webhooka zwrotnego do SALDO.
- Szablony zadań to wyłącznie dwa seedy CORE; nowe szablony wymagają
  seedu po stronie CORE i dopisania do `CORE_BRAIN_TEMPLATES`.

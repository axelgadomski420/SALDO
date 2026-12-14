# AUTONOMY & SCALING — Etap E (migracja 0041)

Proaktywna detekcja schedulerem, autonomia delegowana w mandatach
i skalowanie kolejki/zapytań. Ceny bez zmian (99/149/499/499 zł brutto).
Kill switch (`autonomy_settings.enabled`) jest nadrzędny wobec
wszystkiego poniżej; poziom autonomii 0–5 pochodzi z COMMAND CENTER.

## 1. Proaktywna detekcja (scheduler, co 15 min)

Job `proactive-detection` w rejestrze schedulera
(`src/domain/scheduler.ts`, handler w `src/server/scheduler/service.ts`)
woła `runProactiveDetection` (`src/server/scaling/service.ts`) dla
wszystkich organizacji — bez odświeżania UI. Sygnały
(`src/domain/autonomy-scaling.ts`, deterministyczne, z dowodami):

- terminy spraw otwarte ≤ 7 dni (po terminie `critical`, ≤ 2 dni
  `high`); termin przewidywany nigdy nie jest nazywany ustawowym,
- umowy signed/active/expiring: koniec lub termin wypowiedzenia
  ≤ 30 dni,
- kadencje organów governance ≤ 90 dni,
- otwarte ustalenia agentów critical/warning (anomalie),
- luka płynności z prognozy Digital Twin (timeout 30 s/org; błąd
  pomija tylko ten sygnał i jest liczony jako `skippedLiquidity`).

Deduplikacja: `detection_events` z `unique(organization_id,
dedupe_key)` — ten sam sygnał tworzy powiadomienia tylko raz.
Powiadomienia dla owner/admin respektują preferencje, priorytet
minimalny, cooldown i ciszę nocną (`notificationDecision`);
w aplikacji dostarczane od razu, kanały e-mail/push/SMS zapisują
status decyzji, a realna wysyłka zostaje w ścieżce centrum
powiadomień — nic nie twierdzi, że wiadomość wyszła. Detekcja
kolejkuje też zadanie OPERATORA `refresh-findings` (idempotencja
per organizacja i dzień), więc propozycje agentów odświeżają się
bez użytkownika.

Ograniczenie znane: dedupe ustaleń detekcji (`anomaly:{id}`) różni
się od dedupe centrum powiadomień (`finding:{id}`), więc to samo
ustalenie krytyczne może dać dwa powiadomienia z dwóch ścieżek.

## 2. Autonomia delegowana (poziom 4–5, co 5 min)

Job `delegated-autonomy` woła `runDelegatedAutonomy`. Wykonanie
delegowane dotyczy wyłącznie:

- organizacji z włączoną autonomią (kill switch), bez pauzy,
  poziom ≥ 4,
- mandatu aktywnego z `auto_execute = true` (domyślnie false —
  istniejące mandaty zachowują akceptację człowieka),
- bezpiecznych akcji allow-listy: `post-proposal`,
  `confirm-bank-match`, `prepare-payment-package`. Wysyłka faktury
  KSeF, przypomnienia e-mail i wszystko spoza listy nigdy nie
  wykonują się delegowanie; przelewów SALDO nie wykonuje wcale.

Limity mandatu: pojedynczy, dzienny kwotowy
(`daily_limit_minor`, ≥ pojedynczego), dzienny liczby wykonań
(`daily_execution_limit`) i miesięczny. Bramka `delegatedGate`
zbiera wszystkie powody blokady po polsku; baza zużycia wyklucza
kandydatury bieżącego przebiegu, więc rezerwacja własnej operacji
nie jest liczona podwójnie, a suma przebiegu nie przekroczy limitu.
Operacja zatwierdzona jest kolejkowana jako OPERATOR `pcafe-execute`
z rotowanym jednorazowym tokenem (jak po auto-akceptacji w PCAFE);
żywe zadanie z ważnym tokenem nie jest dublowane. Blokady trafiają
do raportu i audytu `autonomy.delegated.blocked`. Cofnięcie lub
wstrzymanie mandatu działa natychmiast jak dotąd (anuluje operacje
przed wykonaniem i zwalnia rezerwacje); wyłączenie `auto_execute`
zatrzymuje kolejne przebiegi.

Raport wykonań i skuteczność: `GET /api/autonomy/scaling` zwraca
operacje PCAFE z paginacją kursorową oraz skuteczność
(evaluated/(evaluated+failed)) z rzeczywistych wyników — brak
wykonań to jawny `null`, nie zgadywana liczba. UI: sekcja Etapu E
na `/autonomy` (poziom, mandaty z limitami dziennymi, wykrycia,
raport wykonań, kolejka, cache, przyciski ręcznego uruchomienia
i przełącznik delegowania per mandat).

## 3. Skalowanie

- Kolejka OPERATORA z priorytetami: `operator_tasks.priority`
  0–100 wg rodzaju zadania (`pcafe-execute` 90, `case-alerts` 80,
  `collections-run` 70, …), claim `order by priority desc,
  scheduled_for, created_at` z `skip locked`. Backpressure:
  `OPERATOR_CONCURRENCY` (domyślnie 4) — przy pełnym limicie
  równoległości przebieg nie pobiera kolejnych zadań i raportuje
  decyzję `backpressureDecision`. Zawieszone `running` wykrywa
  health (stuck > 30 min); automatycznego reclaimu nie ma.
- Cache: `TtlCache` 15 s dla overview Etapu E per
  organizacja/kursor/limit, inwalidacja po detekcji, przebiegu
  delegowanym i zmianie mandatu; statystyki hits/misses w API/UI.
- Paginacja kursorowa `(created_at, id)` dla wykonań, limit
  przycinany 1–100.
- Indeksy migracji 0041: kolejka wg priorytetu (partial queued),
  ustalenia wg wagi, wygasanie umów i kadencji, operacje PCAFE wg
  mandatu, wykrycia per organizacja. Dwa indeksy pokrywają kolumny
  istniejących (0033/0038) — świadomie `if not exists`.
- Migracja domyka też constraint rodzajów zadań OPERATORA
  o `case-alerts` (istniało w domenie, brakowało w bazie).

### Pomiary (lokalnie, 2026-12-14)

`node scripts/load-test.mjs` — symulacja warstwy decyzyjnej bez
bazy i HTTP, reguły jak domena; 10 000 sygnałów:

| Scenariusz | Wynik |
| --- | --- |
| Klasyfikacja 10 000 sygnałów | 6 136 zaklasyfikowanych, 589 duplikatów odrzuconych dedupe |
| Klasyfikacja per sygnał | p50 0,0003 ms, **p95 0,0008 ms**, p99 0,0021 ms |
| Sort kolejki 10 000 zadań | 4,43 ms |
| Strona kursorowa (25 z 10 000, 400 stron) | p50 0,22 ms, **p95 0,67 ms**, max 1,81 ms |
| Cache TTL (10 000 odczytów) | 9 750 hits / 250 misses, p95 0,0006 ms |
| Backpressure (concurrency 4) | 4 945 run / 5 055 wait |

Tryb HTTP tego samego skryptu (`LOAD_TEST_BASE_URL`,
`LOAD_TEST_REQUESTS`, `LOAD_TEST_CONCURRENCY`) mierzy `/api/health`
pod współbieżnością i kończy się błędem przy odpowiedziach != 200.
To pomiar warstwy decyzyjnej i health, nie pełny load test
produkcyjny — ten wymaga stagingu UE z realistycznymi danymi.

Przed/po indeksów na żywej bazie nie mierzono (brak lokalnego
PostgreSQL poza harnessem e2e); indeksy dobrano pod kształt zapytań
detekcji, kolejki i overview, a e2e potwierdza poprawność na
migracjach od zera.

## 4. Niezawodność

- Health readiness: nowe komponenty `queue` (oczekujące/w trakcie,
  najstarsze zadanie due; degraded > 30 min lub running stuck) i
  `detection` (ostatnie wykrycie; degraded brak/> 60 min). Brak
  tabeli przed migracją degraduje tylko komponent detection.
  `EXPECTED_MIGRATION_VERSION` zaktualizowane 10 → 41.
- Worker: graceful shutdown bez wycieku listenerów,
  `WORKER_SHUTDOWN_TIMEOUT_SECONDS` (domyślnie 120) kończy
  in-flight dispatch, ale nie wisi wiecznie; drugi sygnał kończy
  natychmiast. Zweryfikowane: idle SIGTERM ~10 ms, zawieszony
  dispatch przy limicie 2 s kończy się po ~2 s z logiem timeoutu.
- Test odtwarzania backupu: `node scripts/restore-test.mjs`.
  Na tej maszynie brak `pg_dump`/`pg_restore`/`psql`, więc wynik
  jest jawnie `unavailable` z listą brakujących narzędzi (exit 0).
  Z narzędziami i `RESTORE_TEST_DATABASE_URL` skrypt robi dump
  źródła (tylko odczyt), odtwarza do świeżej bazy tymczasowej,
  weryfikuje liczbę tabel i wersję migracji, po czym usuwa bazę
  tymczasową i plik. Poświadczenia tylko przez środowisko PG*.

## 5. RODO i uprawnienia

`detection_events` wchodzi do eksportu danych i purge organizacji.
API Etapu E: odczyt `autonomy:read`, akcje `autonomy:manage`
(owner). Zmiana delegowania mandatu zapisuje audit
`autonomy.mandate.delegation_updated`.

## Ograniczenia / dalej

- Staging UE, CI, PITR i pilot pozostają właścicielskie; load test
  produkcyjny i restore test na żywym PostgreSQL do wykonania tam.
- `loadTwinBundle` per organizacja co 15 min jest ciężki; timeout
  chroni przebieg, ale zapytania w tle dalej obciążają pulę —
  kandydat do cache prognozy per organizacja.
- Audit blokad delegowanych co 5 min dla trwale zablokowanej
  operacji może zalewać łańcuch audytu — do dedupe w kolejnym
  przyroście, jeśli staging pokaże skalę.

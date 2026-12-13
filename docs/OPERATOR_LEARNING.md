# SALDO OPERATOR i LEARNING — dokończenie kolektywu (Etap III)

Kolektyw liczy **14 agentów**. OPERATOR i LEARNING zamykają listę ról
Etapu III; **BANKING** (agent operacji bankowych) i **API ARCHITECT**
(projektowanie integracji API) pozostają przyszłymi rolami — BANKING
wymaga mandatów Etapu IV, API ARCHITECT katalogu możliwości API
(API FABRIC).

## Granica bezpieczeństwa OPERATORA

OPERATOR wykonuje **wyłącznie bezpieczne operacje wewnętrzne**, odwracalne
i bez skutku finansowego ani prawnego. Lista rodzajów zadań jest zamknięta
(allow-list w `src/domain/operator.ts` i check w bazie):

| Kind | Działanie | Weryfikacja wyniku |
|---|---|---|
| `refresh-findings` | Przebieg 8 agentów analitycznych | Przebiegi zakończone, ustalenia deduplikowane |
| `generate-posting-proposals` | Propozycje dekretacji | Propozycje istnieją; księgowanie nadal wymaga człowieka |
| `generate-briefing` | Daily Briefing | Briefing na dany dzień istnieje (idempotencja) |
| `monthly-report` | Raport miesięczny | Raport zapisany (idempotencja) |
| `evaluate-forecasts` | Ocena dojrzałych prognoz | Liczba ocenionych predykcji |
| `refresh-fx` | Kursy NBP tabela A | Tabela z datą zapisana w cache |
| `ksef-sync` | Synchronizacja zakupów KSeF (read-only) | Raport found/stored/duplicates; bez połączenia zadanie jest `blocked`, nie udaje sukcesu |
| `internal-reminders` | Przypomnienia wewnętrzne z liczników bazy | Nic nie wysłano na zewnątrz |
| `learning-review` | Karty skuteczności + propozycje strojenia | Żaden parametr nie zmienił się bez człowieka |
| `ceo-cycle` | Cykl CEO (priorytety, pakiety decyzyjne) | Pakiety czekają na decyzję człowieka |
| `backup-database` | Kopia zapasowa bazy (pg_dump + manifest + retencja) | Obiekt i manifest w magazynie backupów, rozmiar zgodny |
| `verify-storage` | Próbka integralności dokumentów (checksumy baza vs magazyn) | Raport checked/ok/failures; dokumentów nie modyfikuje |

**Poza zakresem, odrzucane po nazwie (422):** płatności, wysyłka faktur
(w tym do KSeF), księgowanie bez człowieka, e-maile do kontrahentów,
podpisywanie umów, kredyty. Te operacje wymagają mandatu Etapu IV
(PCAFE z limitem, tokenem wykonawczym i weryfikacją GUARDIAN).

## Kolejka, harmonogramy, niezawodność

- `operator_tasks`: kind, payload, status
  (`queued/running/done/failed/blocked/cancelled`), `scheduled_for`,
  próby, klucz idempotencji (unikalny per organizacja — duplikat zwraca
  istniejące zadanie), wynik, błąd, ślad kroków, pochodzenie
  (`human/agent/schedule`).
- **Claim atomowy**: `UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED)`
  — dwóch workerów nigdy nie wykona tego samego zadania.
- **Retry z backoffem wykładniczym** (60 s, 120 s, 240 s … maks. 1 h),
  domyślnie 3 próby; po wyczerpaniu **dead-letter** (`failed`) z powodem.
  Zadanie zablokowane konfiguracją (np. brak połączenia KSeF) kończy jako
  `blocked` bez bezsensownych ponowień.
- `operator_schedules`: kind + cadence (`daily/weekly/monthly`) + godzina
  Europe/Warsaw (odporna na DST), włącz/wyłącz. Cron materializuje
  zadania z kluczem idempotencji slotu harmonogramu.
- **PCAFE-lite** na każdym przebiegu: plan → kontrola (allow-list, aktor,
  brak operacji mandatowej) → działanie → weryfikacja wyniku → dowód
  (wynik, kroki, audyt, doświadczenie `operator_outcome`).
- Endpointy: `GET/POST /api/operator/tasks`,
  `POST /api/operator/tasks/[id]/cancel` (tylko oczekujące, inaczej 409),
  `GET/PUT /api/operator/schedules`, `POST /api/operator/process`
  (organizacja, ręcznie), `POST /api/cron/operator` (sekret `CRON_SECRET`
  jak inne crony; bez sekretu uczciwe 503, zły sekret 401).
- Uprawnienia: `operator:read` / `operator:manage` w `can()`; granica
  tenanta to 404 jak wszędzie; mutacje audytowane.
- Ekran `/operator`: kolejkowanie dozwolonych kindów, przetwarzanie,
  harmonogramy, historia ze śladem PCAFE-lite i błędami, anulowanie.

## LEARNING: scorecardy, dryf, strojenie w trybie shadow

- **Karty skuteczności** per agent: ustalenia, rozstrzygnięte, trafność,
  fałszywe alarmy (False Intervention Rate), zweryfikowane doświadczenia,
  średnia skuteczność, kalibracja prognoz (FUTURE), trend trafności
  ostatnie 30 dni vs poprzednie 60, flaga małej próby. Brak danych to
  `null`, nigdy zero udające wynik.
- **Dryf**: trafność spada o ≥ 20 pp przy co najmniej 3 rozstrzygnięciach
  w każdym oknie. Dryf trafia do priorytetów CEO i na ekran `/learning`.
- **Propozycje strojenia** (`tuning_proposals`): typ ustalenia (lub cały
  agent) głównie odrzucany → propozycja −10 pkt priorytetu; typ prawie
  zawsze potwierdzany → +10 pkt. Parametr `finding_priority:<agent>:<typ>`
  jest ograniczony do **±15 pkt** (check w bazie i clamp w domenie).
- **Tryb shadow / backtest**: propozycja jest oceniana na historycznych
  rozstrzygniętych ustaleniach — ile odrzuconych spadłoby poniżej progu
  uwagi, ile potwierdzonych zostałoby niesłusznie obniżonych, bilans i
  werdykt (`beneficial/neutral/risky/insufficient-data`). Ustaleń
  krytycznych strojenie nigdy nie obniża, w backteście ani w produkcji.
- **Decyzja człowieka**: zatwierdzenie aktywuje parametr jako nową wersję
  (`learning_parameters`, jedna aktywna wersja per klucz), odrzucenie nic
  nie zmienia; ponowna decyzja to 409. **Rollback** zapisuje nową wersję
  z wartością poprzedniej — historia zostaje. Decyzja zasila pamięć
  doświadczeń (`learning_outcome`) i audyt.
- Aktywne parametry wpływają na priorytet ustaleń w `runAgents` z jawną
  adnotacją na ustaleniu, w tych samych granicach ±15 co wpływ pamięci
  doświadczeń.
- **Raport tygodniowy** uczenia (skuteczność 7 dni vs poprzednie 7,
  mała próba oznaczona) trafia do poniedziałkowego Daily Briefingu i na
  ekran `/learning`.
- Endpointy: `GET /api/learning/scorecards`,
  `GET/POST /api/learning/proposals` (POST = przegląd LEARNING),
  `POST /api/learning/proposals/[id]/decide`,
  `POST /api/learning/parameters/rollback`. Uprawnienia
  `learning:read` / `learning:manage`, tenant 404, audyt.

## Integracja kolektywu

- CEO uwzględnia zadania OPERATORA `failed/blocked` z ostatnich 7 dni oraz
  dryf i otwarte propozycje LEARNING jako ustalenia kolektywu (tematy
  `operations` i `learning`) w Top 3 priorytetach.
- Briefing pokazuje błędy zadań OPERATORA z ostatnich 36 h w sekcji
  „Wymaga uwagi” i raport tygodniowy LEARNING w poniedziałki.
- Kompetencje doświadczeń: OPERATOR uczy się z `operator_outcome`,
  LEARNING czyta wszystkie zweryfikowane wyniki (meta-analityk).

## Granice i pominięcia

- Brak operacji mandatowych (Etap IV), brak BANKING i API ARCHITECT jako
  agentów, brak embeddingów/Qdrant, brak automatycznego strojenia reguł
  podatkowych/uprawnień/kodu — LEARNING zmienia wyłącznie parametry
  priorytetów za decyzją człowieka.
- Backtest jest regułowy i oparty o próg uwagi; przy małej próbie werdykt
  to jawne `insufficient-data`, nie pozorna pewność.
- Nadal bez prawdziwych poświadczeń KSeF/Salt Edge/AI/SMTP i bez stagingu:
  synchronizacja KSeF z kolejki zadziała dopiero po podłączeniu tokenu,
  do tego czasu zadanie kończy jako `blocked` z powodem.

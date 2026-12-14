# Moduły operacyjne — uzupełnienie braków kodowych (migracja 0047)

Przyrost domykający otwarte braki KODOWE z
`docs/PRODUCTION_GAPS_AUDIT.md` (2026-12-14). Pozycje właścicielskie
(staging, CI, klucze, prawnik, pilot) bez zmian — patrz audyt.

## F-03 — rezerwacja budżetu AI

`ai_budget_reservations` + `reserveAiBudget` w `src/server/ai/service.ts`:
przed wywołaniem dostawcy, w jednej transakcji z blokadą advisory
per organizacja, liczona jest suma: wydatki miesiąca + aktywne
rezerwacje + estymacja najdroższej kandydatury. Przekroczenie limitu
= 402 przed wywołaniem. Po sukcesie rezerwacja jest rozliczana
faktycznym kosztem, po błędzie zwalniana; TTL 10 min, wygasłe
rezerwacje są oznaczane `expired` i nie blokują budżetu. Matematyka:
`checkWithReservations` w `src/domain/runtime-guards.ts`.

## F-05 — egzekwowanie kontraktów agentów

`runWithContract` (domain/runtime-guards): każde uruchomienie agenta
w `runAgents` działa pod limitem `timeoutMs` kontraktu i polityką
`retry` (próby + backoff). Timeout po wyczerpaniu prób = jawny
`ContractTimeoutError`, przebieg oznaczony `failed` ORAZ finding
`contract_timeout` dla operatora — nigdy wiszenie.

## F-18 — reaper zadań operatora

Job schedulera `task-reaper` (co 5 min): zadania `running` po
lease 15 min wracają do kolejki, gdy mają próby, albo lądują
w dead-letter (`failed`) z powodem w `error` i wpisem audytu
(`src/server/operator/reaper.ts`, decyzja: `decideReap`).

## SEC-06 — skanowanie antywirusowe uploadów

`src/server/documents/antivirus.ts`: ClamAV przez clamd INSTREAM
(TCP, `CLAMAV_HOST`/`CLAMAV_PORT`) albo bramka REST (`AV_SCANNER_URL`).
Wynik zapisywany na dokumencie (`av_scan_status`, `av_scanned_at`,
`av_engine`, `av_detail`) jako dowód skanu. Zainfekowany plik:
odrzucenie 422, bajty nie trafiają do storage (kwarantanna).
Bez skonfigurowanego skanera status to jawne `not_configured`;
polityka operatora `AV_UNSCANNED_POLICY`: `block` (domyślnie,
odrzucenie) albo `accept_flagged` (zapis z flagą
`accepted_unscanned` — nigdy prezentowany jako czysty).

## Retencja w praktyce

Kategorie i okresy: `RETENTION_CLEANUP_CATEGORIES`
(domain/operations) — sesje i tokeny po wygaśnięciu, cache AI,
historia jobów > 90 dni, przeczytane powiadomienia > 180 dni,
zakończone zadania operatora > 365 dni. Job `retention-cleanup`
(codziennie 3:50) + akcje admina `retention-dry-run` (podgląd,
bez usuwania) i `retention-execute` (akcja niebezpieczna:
confirm + powód, audyt platformy). Każdy przebieg zapisuje
`retention_runs`. Aktywny legal hold dla kategorii pomija
organizacje objęte holdem — hold zawsze wygrywa.

## Rejestr naruszeń RODO (72 h)

`gdpr_breach_incidents` + `/api/privacy/breaches` (GET/POST/PATCH):
termin 72 h od wykrycia liczony serwerowo (`deadline_at`),
przekroczenie oznaczane dla statusów otwartych. Założenie procesowe
(decyzja właściciela o procesie nadal otwarta): status `notified`
wymaga oceny ryzyka `high` i oznacza zgłoszenie złożone przez
właściciela POZA SALDO — system niczego nie wysyła do UODO;
`no_notification_needed` dokumentuje ocenę, że zgłoszenie nie jest
wymagane.

## Month-close, raport tygodniowy, aktywacja

- `/api/operations/month-close?organizationId&podpis=YYYY-MM`:
  checklista zamknięcia miesiąca z rzeczywistych liczników
  (dekretacje, ekstrakcje, dopasowania bankowe, zaległe
  zobowiązania, otwarte sprawy, zamknięcie okresu). Brak danych
  = pozycja `unknown`, nigdy „wykonana”.
- Job `weekly-value-report` (poniedziałki): raport wartości dla
  właściciela z prawdziwych danych tygodnia (zadania, ustalenia,
  dokumenty, użycie AI), zapis w `weekly_value_reports`
  i powiadomienie istniejącym kanałem. Terminy pomijane (null),
  dopóki nie ma tabeli wyników terminów — bez wymyślonych 0/0.
- `/api/operations/activation?organizationId`: adaptacyjna
  checklista aktywacji — kroki zależą od profilu organizacji
  (PRIVATE/JDG/COMPANY/FOUNDATION), wykonanie czytane ze stanu
  organizacji.

## CSP nonce

Middleware generuje nonce per żądanie; `script-src` w produkcji to
`'self' 'nonce-…' 'strict-dynamic'` (bez `'unsafe-inline'` —
Next.js stempluje swoje skrypty inline nonce'm z nagłówka CSP).
`style-src` zachowuje `'unsafe-inline'` (style inline nie są
wektorem wykonania skryptu, a Next/React emitują je bez nonce).

## XSD — decyzja: NIE wdrożono, z powodem

Walidacja XSD dla FA(3)/JPK wymagałaby silnika XSD: w repo nie ma
biblioteki XML/XSD, `xmllint`/Java nie ma na maszynie, a dodanie
natywnej zależności (libxml) łamałoby zasadę wąskich, własnych
klientów i powtarzalnego builda. Półśrodek (regex/schemat własny
udający XSD) byłby gorszy niż brak. Stan obecny: XML generowany
deterministycznie z typowanych danych, a walidację schematu po
stronie KSeF/MF wykonuje sam urząd przy przyjęciu (błąd = jawny
status odrzucenia, UPO tylko po akceptacji). Decyzja do rewizji na
stagingu, gdy będzie można dodać zweryfikowany silnik XSD.

## RLS / Redis / embeddingi — kroki przygotowawcze

- RLS: dodano `withOrganizationContext` w `src/server/db.ts` —
  transakcja z `SET LOCAL app.organization_id` (GUC umiera
  z transakcją). Polityki nadal wyłączone świadomie (plan:
  `docs/SECURITY.md`); nowe transakcyjne ścieżki tenantów powinny
  używać helpera, by włączenie polityk nie wymagało zmian wywołań.
- Redis: bez kroku kodowego — rate limiting w PostgreSQL wystarcza
  jednej instancji; Redis dopiero z decyzją o skali wieloinstancyjnej.
- Embeddingi pamięci: bez kroku kodowego — brak zatwierdzonego
  providera embeddingów (polityka AI/DPA); wyszukiwanie pełnotekstowe
  działa, semantyczne czeka na decyzję właściciela o providerze.

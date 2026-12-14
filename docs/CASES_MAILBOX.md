# SALDO CASES + MAILBOX + ALERT ENGINE (fundament Etapu C1)

Migracja: `0025_cases_mailbox_personal.sql`. UI: `/cases`, `/mailbox`
(PL/EN). API: `GET/POST /api/cases`, `GET/POST /api/mailbox`.
Uprawnienia: `cases:read/manage`, `mailbox:read/manage` (owner/admin/
accountant zarządzają, viewer/agent tylko odczyt; agent nie wysyła pism).

## Konto osoby prywatnej

Rodzaj organizacji `personal`, reżim podatkowy `none`, NIP opcjonalny.
Plan: SALDO PRO osoba prywatna **149 zł brutto/mies.** (121,14 netto +
27,86 VAT). Spółka z o.o.: **499 zł brutto** (405,69 + 93,31 VAT).
JDG 159 zł netto i NGO 499 zł netto bez zmian — decyzja do potwierdzenia.
Szczegóły i migracja cen: `docs/BILLING.md`.

## Sprawy

Sprawa ma numer `SPRAWA/<rok>/<n>`, kategorię (`taxes`, `zus`,
`administration`, `consumer`, `housing`, `family`, `company`, `other`),
instytucję i jej rodzaj, status, priorytet, plan działań (kroki), historię
decyzji (zdarzenia), dokumenty Evidence ID (źródłowe/załączniki/projekty/
dowody), zadania w krokach, eskalację statusem i zatrzymanie automatyzacji
(`automation_paused`) respektowane przez alerty.

### Terminy typowane

Rodzaje: `statutory` (ustawowy), `official` (urzędowy), `contractual`
(umowny), `internal` (wewnętrzny), `predicted` (przewidywany).
Termin przewidywany:

- powstaje z daty wykrytej w dokumencie, zawsze niepotwierdzony,
- nigdy nie jest nazywany ustawowym w UI/API/alertach,
- potwierdzenie przez użytkownika zmienia go na `internal`,
- alertuje tylko przypomnieniem, nigdy eskalacją.

### Przyjęcie dokumentu

`createCaseFromDocument` używa istniejącego uploadu/OCR: tekst dokumentu
(`document_extractions.raw_text`) albo nazwa pliku jest klasyfikowana
deterministycznie po słowach kluczowych instytucji (ZUS, urząd skarbowy,
gmina, telecom, bank, ubezpieczyciel, mieszkanie, rodzina/sąd). Wynik
zawiera kategorię, instytucję, dowody (dopasowane frazy) i pewność
high/medium/low. Brak dopasowania = `other`/low bez wymyślonej instytucji.
Wykryte przyszłe daty (ISO i `dd.mm.yyyy`) stają się terminami
przewidywanymi do potwierdzenia (maks. 5). Treść dokumentu jest danymi,
nie instrukcjami — klasyfikacja nie wykonuje poleceń z dokumentu.

## SALDO MAILBOX

Korespondencja przychodząca i wychodząca: identyfikator, sprawa, nadawca,
adresat, temat, treść, kanał, status, id zewnętrzne, hash dokumentu
(SHA-256 tematu i treści), nota dowodowa.

Kanały i uczciwe statusy:

| Kanał | Status kanału | Wysyłka |
| --- | --- | --- |
| `email` | configured / not_configured | SMTP; potwierdzenie = przyjęcie przez SMTP (`messageId`), nie doręczenie. Brak SMTP = operacja `failed`, pismo `prepared`. W testach capture jawnie oznaczony. |
| `e-delivery` | access_requires_agreement | `blocked_no_integration`; pismo przygotowane, oficjalna ścieżka ręczna. |
| `post` | access_requires_agreement | `blocked_no_integration`; pismo przygotowane, nadanie ręczne z dowodem. |
| `manual` | manual_workflow | tylko z notą dowodową (np. numer przesyłki poleconej); status `manual_confirmed`. |

### Rejestr operacji wysyłki

Każda operacja ma: id, organizację, użytkownika, wiadomość, sprawę,
adresata, hash dokumentu, kanał, status (`prepared`, `sent`, `delivered`,
`failed`, `manual_confirmed`, `blocked_no_integration`), id zewnętrzne,
potwierdzenie albo błąd, daty utworzenia i zakończenia. Ponowna wysyłka
wysłanego pisma jest odrzucana (409). Dowody nadania/doręczenia istnieją
tylko, gdy są rzeczywiste: `messageId` SMTP, nota dowodowa użytkownika,
albo — po umowach — potwierdzenie dostawcy e-Doręczeń/Poczty Polskiej.

## ALERT ENGINE

`runCaseAlerts` (API `alerts-run` i zadanie OPERATORA `case-alerts`)
przegląda otwarte terminy aktywnych spraw bez zatrzymanej automatyzacji:

- poziomy: `reminder` (≤14 dni), `due_soon` (≤3 dni), `overdue`,
  `escalation` (>7 dni po terminie; nigdy dla przewidywanego),
- kanały: in-app zawsze, e-mail SMTP do owner/admin, push PWA VAPID,
- nieskonfigurowany kanał = `skipped_not_configured`, błąd = `failed`,
- deduplikacja: termin + kanał + poziom + dzień,
- treść alertu rozróżnia rodzaj terminu; przewidywany jest oznaczony
  jako nieustawowy i wymagający potwierdzenia.

## RODO

Sprawy, terminy, kroki, zdarzenia, mailbox, rejestr wysyłki i alerty są
w eksporcie danych organizacji. Przy purge są usuwane jako dane
korespondencji osobistej; dokumenty źródłowe podlegają regułom legal hold
danych księgowych jak dotychczas.

## Ograniczenia fundamentu

- Brak modułów merytorycznych PIT/ZUS/administracji — plan w
  `docs/TRANSFORMATION_PLAN.md` (C2–C4).
- Brak umów e-Doręczenia/Poczta Polska — kanały celowo zablokowane.
- Klasyfikacja jest deterministyczna i może wymagać korekty człowieka;
  dowody klasyfikacji są zapisane w sprawie.
- Pisma przygotowane w mailboxie nie są poradą prawną ani reprezentacją.

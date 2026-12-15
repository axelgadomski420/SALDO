# LUMEN+ — styl podkręcony, centrum powiadomień, zespół agentów, eskalacja głosowa

Przyrost z 2026-12-15 (migracja `0058_lumen_plus.sql`, instrukcja 1.12).
Rozszerza styl LUMEN (`docs/LUMEN_STYLE.md` — jego reguły nadal wiążą)
o warstwę ruchu i trzy funkcje: centrum powiadomień z digestem,
ekran „Zespół SALDO” oraz politykę eskalacji alertów krytycznych.
Do tego paczka miesiąca dla klienta biura i biblioteka szablonów
szybkich odpowiedzi w ściganiu dokumentów.

> Aktualizacja 2026-12-15 (Ultimate Pro, instrukcja 1.13):
> prostokątny snop `.lumen-flow-beam` został zastąpiony punktem
> światła podróżującym po prawdziwych punktach serii cashflow,
> a standard powierzchni opisuje teraz `docs/LUMEN_STYLE.md`.
> Poniższy opis LUMEN+ pozostaje historycznym zapisem przyrostu 0058.

## 1. Styl LUMEN+

- **Przepływ światła** (`.lumen-flow-beam` w `LumenLine`): delikatny
  snop światła przesuwa się wzdłuż żywej linii płynności. Animacja
  używa wyłącznie `transform`/`opacity`, jest widoczna tylko w trybie
  ciemnym (w jasnym beam jest ukryty — bez glow poza dark), znika przy
  `prefers-reduced-motion` i w trybie wysokiego kontrastu /
  `forced-colors`. Linia nadal pokazuje wyłącznie prawdziwy cashflow
  albo spoczynek z etykietą — beam jest dekoracją linii, nie danymi.
- **Przejścia między ekranami**: `ViewTransitions` przechwytuje
  kliknięcia w linki tej samej domeny i używa View Transitions API
  tylko, gdy platforma je wspiera i użytkownik nie ograniczył ruchu;
  w pozostałych przypadkach nawigacja działa jak dotąd (graceful
  degradation). Animacje `::view-transition-old/new(root)` to
  wyłącznie opacity/transform.
- **Oddychające skeletony**: `skeleton-breathe` + `skeleton-sheen`
  zastępują pulsowanie rytmem światła; przy reduced-motion skeleton
  jest statyczny.
- **Mikrotypografia**: wyrównany rytm nagłówków i liczb (`.shell h1/h2`,
  `.num`) na głównych trasach.
- **Tryb skupienia kolejki akceptacji** (`/command`): jedna pozycja
  naraz, duże liczby, nawigacja strzałkami ←/→, Esc wychodzi, jeden
  przycisk wyjścia. Kolejność ustala `focusQueueOrder` — pozycje są
  PRZESTAWIONE (decyzje najpierw, najdłużej czekające w przód), nigdy
  odfiltrowane: tryb skupienia pokazuje całą kolejkę (kontrakt
  przypięty testem jednostkowym i usługowym).

## 2. Centrum powiadomień (`/notifications`)

Reguły „nie przeszkadzać” per użytkownik i organizacja
(`notification_preferences`, migracja 0058):

- godziny ciszy (jak dotąd) + **kategorie przebijające ciszę**
  (`break_quiet_categories`, domyślnie `security` i
  `statutory_deadline`). Alert krytyczny przebija ciszę zawsze.
  Kategoria sygnału wynika z jego rodzaju: termin ustawowy tylko dla
  terminów `kind='statutory'` (termin przewidywany przez AI kategorii
  ustawowej NIE dostaje), ustalenia agentów, zatwierdzenia,
  bezpieczeństwo, ogólne.
- **Podsumowanie dzienne (digest)** — opcja, domyślnie WYŁĄCZONA
  (`digest_enabled=false`). Po włączeniu: alerty niekrytyczne trafiają
  do aplikacji od razu, a kanały zewnętrzne (e-mail/push/SMS) dostają
  status `digest` i jedno podsumowanie dziennie o ustawionej godzinie
  (`digest_hour`). Digest buduje się wyłącznie z powiadomień, które
  już istnieją (`buildDigestSummary` — deterministyczna kolejność:
  krytyczne → wysokie → najnowsze), jest idempotentny per dzień
  (tabela `notification_digests`, unique org+user+data) i dostarcza
  się jedną notyfikacją kategorii `digest`. Zadanie schedulera
  `notification-digest` (co 60 min) buduje digesty dla użytkowników
  z włączoną opcją, gdy nadejdzie ich godzina.

## 3. Zespół SALDO (`/team`) — księgowa na agentach

Wszyscy agenci kolektywu (21, rejestr `AGENTS`) jako żywa wizytówka
na prawdziwych danych bieżącej organizacji, tydzień warszawski
(poniedziałek–dziś):

- per agent: ustalenia tygodnia (łącznie/otwarte/krytyczne) z
  `agent_findings`, przebiegi z `agent_runs`, ostatnie ustalenia;
- RED TEAM: liczba weryfikacji i rozbieżności z
  `red_team_verifications`; GUARDIAN: pakiety decyzyjne i werdykty
  (block/warn) z `decision_packages`;
- **zero aktywności = jawny stan** „brak zdarzeń w tym tygodniu” —
  żadnych wymyślonych statystyk (kontrakt w testach);
- **tryb pokazu dla klienta**: ten sam ekran, kwoty w tekstach
  ustaleń zamaskowane (`maskAmountsForPresentation`), tylko dane tej
  organizacji; **link pokazu** tylko do odczytu: token 32 B losowy,
  w bazie wyłącznie SHA-256, ważność 7 dni, odwoływalny
  (`team_show_links`). Widok z tokenu: `/team/view?token=…` oraz
  `GET /api/team?token=…` bez sesji i bez członkostwa.
- Uprawnienie `team:read` (owner/admin/accountant/viewer; rola
  `agent` celowo bez dostępu). Link tworzy owner/admin/accountant.

## 4. Eskalacja alertów krytycznych (głos przez CORE)

Polityka per organizacja (`escalation_policies`, domyślnie:
termin ustawowy < 24 h, akceptacja PCAFE oczekująca > 8 h,
zdarzenia bezpieczeństwa włączone, maks. 3 próby/dzień, cisza
połączeń 22:00–7:00; zdarzenia bezpieczeństwa przebijają ciszę).

Wyzwalacze z prawdziwych rejestrów: otwarte terminy ustawowe spraw,
operacje PCAFE `awaiting_approval`, incydenty RODO
(`detected`/`assessing`), zdarzenia wykryć o priorytecie critical.
Zadanie schedulera `escalation-watch` (co 15 min) + ręczna ewaluacja
z ekranu powiadomień.

**Kanał głosowy jest dziś nieskonfigurowany — uczciwie.** Mostek
głosowy CORE (CF-14, SIP/RTP) nie działa, więc stała
`CORE_VOICE_BRIDGE_AVAILABLE = false` w `src/domain/lumenPlus.ts`
(jedyne miejsce do przełączenia, gdy mostek ruszy). Dopóki tak jest:

- zdarzenie eskalacji dostaje status `voice_not_configured`
  (albo `bridge_unavailable`, gdy CORE jest połączone, a mostek nie),
- realnie działa **fallback**: krytyczne powiadomienie do
  właścicieli/adminów istniejącymi kanałami (push/SMS/e-mail wg
  preferencji), ze statusami kanałów jak w zwykłym pipeline,
- SALDO **nigdy nie wykonuje ani nie udaje połączenia**. Gdy mostek
  ruszy, połączenie z założenia tylko informuje i zbiera decyzję —
  nie wykonuje akcji.

## 5. Paczka miesiąca (biuro → klient)

`GET /api/automation/package?organizationId&…&period=RRRR-MM` buduje
jeden ZIP (tylko dane tej organizacji; rola owner/admin/accountant):

- `faktury-sprzedazy/rejestr-sprzedazy.csv` + XML FA(3) per faktura,
- `faktury-zakupu/rejestr-zakupu.csv`, `bank/transakcje.csv`,
- dokumenty okresu z magazynu dokumentów, `obowiazki/obowiazki.csv`,
- `manifest.json` (`saldo-month-package/1`): lista plików z rozmiarem
  i SHA-256 każdego pliku + sumy; plików, których nie dało się
  odczytać, manifest wymienia w `missing` — nigdy po cichu.
- Operacja trafia do audytu (`office_package.exported`).

## 6. Szablony szybkich odpowiedzi (ściganie dokumentów)

Biblioteka per użytkownik (`chase_reply_templates`) + 5 szablonów
wbudowanych (3 PL, 2 EN, tylko do odczytu). Pola sprawy podstawiane
z danych: `{klient}`, `{okres}`, `{pozycja}`, `{biuro}`; nieznany
token zostaje widoczny celowo (błąd w szablonie ma być widoczny
przed wysyłką). Wysyłka istniejącą ścieżką `office-remind`
z opcjonalnym `templateId` — kanały i statusy jak dotąd (szkic przy
kanale ręcznym, e-mail gdy skonfigurowany).

## Ograniczenia (uczciwie)

- Kanał głosowy: brak mostka CF-14 po stronie CORE — eskalacja działa
  fallbackiem push/SMS, status jest jawny w UI i w zdarzeniach.
- Digest jest opt-in (domyślnie wyłączony), bo włączenie zmienia
  semantykę wysyłek zewnętrznych przypiętą kontraktami e2e.
- Paczka miesiąca zawiera dokumenty, które da się odczytać ze
  skonfigurowanego magazynu; brakujące lądują w `manifest.missing`.

# PROGRAM PRODUKCYJNY — etap kodowy + sterowanie przez czat/CORE

Data: 2026-12-15. Polecenie właściciela (2026-12-15 08:18 CET):
„Przeanalizuj całą aplikację, zamień demo na produkcję, zaimplementuj
CORE; styl minimalistyczny, sterowanie poprzez okno czatu/CORE;
kombajn w środku, prostota na zewnątrz — klient nie zastanawia się
nad niczym”. Migracja 0059, instrukcja w aplikacji 1.15.

Dokument zamyka analizę pozycja po pozycji: co było brakiem KODOWYM
i zostało zamknięte w tym przyroście, a co jest brakiem
WŁAŚCICIELSKIM/PRAWNYM i świadomie NIE zostało „zamknięte” w kodzie
— udawanie zamknięcia byłoby gorsze niż jawna lista.

## Część A — braki kodowe zamknięte w tym przyroście

| # | Brak | Zamknięcie | Dowód |
|---|---|---|---|
| 1 | Brak publicznej strony startowej dla klientów (root `/` był pulpitem zalogowanego użytkownika) | Minimalistyczny landing LUMEN Ultimate Pro: jak działa SALDO (3 kroki), cztery profile PRO z cenami wyłącznie z rejestru `PLANS` (`src/domain/pricing.ts`), wejścia do logowania, rejestracji, statusu usług i dokumentów prawnych. Zalogowany członek organizacji jest przekierowywany na `/home`. Zero wymyślonych opinii, statystyk i liczb marketingowych | `src/app/page.tsx`; test skanujący `tests/production-program.test.ts` (ceny tylko z PLANS, regexy fikcji) |
| 2 | Brak własnej strony 404 i segmentowych stanów błędów w stylu aplikacji | `src/app/not-found.tsx` (404 w stylu LUMEN, dwujęzyczna, bez zgadywania intencji) i `src/app/error.tsx` (granica błędu segmentu: przeprosiny, zapewnienie o danych, ponowienie; bez stosu i treści błędów serwera). `global-error.tsx` pozostaje ostatnią linią obrony | `src/app/not-found.tsx`, `src/app/error.tsx`; e2e: własna 404 |
| 3 | Brak publicznej strony statusu usług | `/status`: bieżący stan komponentów z tych samych kontroli zdrowia, które raportuje `/api/health` (`checkReadiness`: baza, migracje, magazyn, scheduler, kopie, kolejka OPERATORA, detekcja) + czas sprawdzenia. Jawna nota: SALDO nie publikuje procentów dostępności ani historii uptime, dopóki nie mierzy ich zewnętrzny monitoring | `src/app/status/page.tsx`; test domenowy (źródło czyta checkReadiness, brak wzorca uptime) |
| 4 | Brak procedury obsługi sporów płatniczych/chargebacków Stripe | Rejestr platformowy `billing_disputes` + kroki `billing_dispute_steps` (migracja 0059). Webhook `charge.dispute.*` zapisuje spór w tej samej transakcji co zdarzenie rozliczeniowe (duplikat zdarzenia = brak duplikatu sporu). Procedura: 6 kroków w stałej kolejności (przyjęcie → zabezpieczenie zapisów → zebranie dowodów → złożenie dowodów → monitoring rozstrzygnięcia → zamknięcie). Termin dowodowy z `evidence_details.due_by` Stripe, typowany **official (urzędowy)** — nigdy statutory ani predicted. Panel admina: lista sporów z krokami (akcja `dispute-step`) i statusem wewnętrznym (akcja `dispute-status`); status `evidence_submitted` jest bramkowany regułą `canSubmitEvidence` (najpierw kroki porządkowe). Dowody składa się w panelu Stripe — SALDO nie udaje wysyłki dowodów przez API, którego nie skonfigurowano | `src/domain/billingDisputes.ts`, `src/server/billing/disputes.ts`, gałąź webhooka w `src/server/billing/service.ts`, panel admina; testy domenowe + scenariusz services-db (webhook → rejestr, duplikat bez duplikatu) |
| 5 | Brak przekazania własności organizacji innemu właścicielowi | Transfer własności (migracja 0059): inicjuje tylko aktualny owner; adresat rozstrzyga WŁASNYM zalogowanym kontem o zgodnym adresie e-mail (token z linku albo identyfikator z listy „adresowane do mnie” — serwis zawsze weryfikuje zgodność adresu); akceptacja jest atomowa: adresat → owner, dotychczasowy owner → admin, więc organizacja ma zawsze dokładnie jednego właściciela. Token jednorazowy (w bazie tylko SHA-256), TTL 7 dni, anulowanie przez inicjatora, pełny ślad w `audit_events`. UI: sekcja w Ustawienia → Członkowie + strona `/accept-transfer` | `src/domain/ownershipTransfer.ts`, `src/server/organizations/transfer.ts`, trasy `/api/organizations/[id]/transfer` i `/api/organizations/transfer`; testy domenowe + scenariusz services-db (odrzucenie bez zmian, akceptacja zamienia role, obcy nie rozstrzyga, audyt) |
| 6 | Analityka produktu | **Jawna decyzja: bez osobnego pipeline'u zdarzeń produktowych i bez zewnętrznych trackerów.** Uzasadnienie: panel admina już liczy z prawdziwych danych operacyjnych (MRR z subskrypcji, aktywacja z onboardingu, koszty AI/SMS/podpisów, kolejki) — to jest analityka, której operator potrzebuje do prowadzenia produktu. Zbieranie zdarzeń behawioralnych per użytkownik wymagałoby osobnej podstawy prawnej, zgód i retencji nieproporcjonalnych do skali pilota; zewnętrzne trackery są sprzeczne z zasadą minimalizacji danych SALDO. Decyzja do rewizji po starcie pilota, nie przed nim | niniejszy dokument + wpis w `docs/PRODUCTION_GAPS_AUDIT.md` |

## Część B — minimalistyczne sterowanie przez czat/CORE (serce przyrostu)

Zasada właściciela: kombajn w środku, prostota na zewnątrz. Po
zalogowaniu użytkownik widzi ekran **Spokój** (`/home`, domyślny
kierunek przekierowania z landingu dla członków organizacji):

- linia LUMEN (płynność z prawdziwych danych, jak w Centrum),
- **dokładnie jedna** najważniejsza rzecz na dziś — pierwsza pozycja
  briefu dnia z Centrum dowodzenia (reguły priorytetu: termin
  ustawowy → akceptacja → ryzyko płynności → zaległości); brak
  pozycji = jawny stan spokoju, nie lista zastępcza,
- okno rozmowy,
- cała reszta aplikacji pod jednym wejściem „Więcej” (istniejąca
  nawigacja — nic nie usunięto; Centrum dowodzenia i pozostałe
  ekrany działają jak wcześniej).

### Kontrakt okna rozmowy

- **Klasyfikacja deterministyczna** (`src/domain/chat.ts`): reguły
  słów kluczowych PL (normalizacja diakrytyków) rozstrzygają, czy
  wiadomość jest zapytaniem tylko-do-odczytu, poleceniem akcji czy
  nierozpoznana. Żaden model językowy o tym nie decyduje.
- **Zapytania odpowiadają wprost** — wyłącznie liczbami i pozycjami
  z danych SALDO: kolejka akceptacji (te same pozycje co Centrum),
  zaległości (DOKŁADNIE ten sam agregat co brief dnia: brutto
  z korektami − potwierdzone dopasowania bankowe − alokacje
  windykacji), terminy spraw z rodzajem terminu, prognoza Twin,
  aktywne sprawy, fokus dnia. Odpowiedź jest składana z figur —
  nie ma gotowych szablonów odpowiedzi na pytania o stan.
- **Polecenia akcji idą do mózgu CORE** jako zadanie ze
  strukturalnym kontekstem agregatów organizacji, przepuszczonym
  przez ten sam scrubber co integracja Brain (PESEL/NIP/e-mail/
  telefon nie wychodzą). Wynik wraca jako PROPOZYCJA do kolejki
  PCAFE. Czat niczego nie wykonuje i niczego nie zatwierdza.
  Ograniczenie uczciwie: CORE przyjmuje dziś szablony zadań
  analitycznych (`company-research`, `market-scan`) — polecenie
  z czatu idzie szablonem `company-research` z celem = polecenie
  użytkownika + kontekst agregatów; propozycja wraca standardową
  ścieżką propozycji mózgu.
- **Bez konfiguracji CORE** okno działa w trybie zapytań lokalnych
  z jawnym statusem nad rozmową (`core_not_configured` /
  `not_linked` / `disabled` z powodem); polecenia akcji są
  niedostępne z powodem, nigdy po cichu ignorowane.
- **Kontrolowalność**: przy wiadomości z zadaniem mózgu widać jego
  status i link do powstałej propozycji; historia rozmowy jest
  zapisana per użytkownik/organizacja (`chat_conversations`,
  `chat_messages`, migracja 0059) i odświeżana przy otwarciu okna
  (statusy zadań i propozycji dociągane z integracji Brain).
- **Przyciski-skróty prowadzą do pytań**, nie do odpowiedzi
  (5 pytań: fokus, akceptacje, zaległości, terminy, płynność).
- **Wskaźnik pisania**: wysyłka wyłącznie jawnym przyciskiem albo
  Enterem (submit formularza); podczas pisania system niczego nie
  wysyła i nie przerywa; przycisk jest nieaktywny przy pustej lub
  zbyt krótkiej wiadomości i podczas oczekiwania na odpowiedź.

### Granice (świadome, udokumentowane)

- Czat nie zastępuje kolejki akceptacji: decyzje zapadają tam,
  gdzie zawsze (Centrum dowodzenia / panel Mózgu CORE).
- Polecenia spoza katalogu zapytań i czasowników akcji dostają
  uczciwe „nie rozpoznałem” z listą tego, o co można zapytać.
- Historia rozmowy podlega tym samym regułom retencji i eksportu
  RODO co pozostałe dane użytkownika (tabele w organizacji,
  usuwanie kaskadowe z organizacją).

## Braki właścicielskie/prawne — NIE zamknięte w kodzie

W kolejności odblokowania produkcji (bez zmian względem audytu 30x;
ten przyrost ich nie rusza i nie udaje, że rusza):

1. Hosting UE + domena (Cloudflare hybrid przygotowany; Workers Free
   nie uniesie monolitu — potrzebny origin UE z aplikacją i PostgreSQL).
2. Prawnik: regulamin / polityka prywatności / DPA są szkicami
   z placeholderami; szablony prawne wymagają przeglądu.
3. Forma prawna sprzedawcy (JDG/spółka) — warunkuje Stripe, faktury
   i regulamin.
4. Stripe live + BLIK; zasady odstąpienia 14 dni i polityka zwrotów.
5. SMTP produkcyjne + SPF/DKIM/DMARC (bez tego: zaproszenia,
   transfery własności i powiadomienia nie wychodzą mailem —
   linki działają po przekazaniu ręcznym, co UI mówi wprost).
6. CI: aplikacja GitHub Muse nie ma uprawnienia Workflows —
   `ci.yml` istnieje tylko lokalnie; właściciel włącza ręcznie
   albo nadaje uprawnienie.
7. Token testowy KSeF MF i weryfikacja na żywo przed obowiązkowym
   KSeF 2026.
8. Klucz aplikacji SALDO w CORE (scope'y brain) jako
   `SALDO_CORE_API_KEY` + `SALDO_CORE_URL` — bez niego czat działa
   w trybie lokalnym (zaprojektowane zachowanie, nie awaria).
9. Konta i umowy integracji: Salt Edge / Kontomatik, AutoSignly
   sandbox, JustSend (doładowanie ≥ 50 zł), e-Doręczenia / Poczta
   Polska / eZUS / mojeID (umowy), ePUAP zablokowane od 2026.
10. Pilot: definicja 1–3 firm i kryteria wejścia.

## Weryfikacja przyrostu

Testy jednostkowe (w tym: landing bez fikcji i ceny z PLANS, status
z healthchecków, spór jako procedura z terminem urzędowym, transfer
wymaga akceptacji obu stron, klasyfikacja czatu, odpowiedź z figur,
fokus = dokładnie jedna pozycja), scenariusze services-db (webhook
sporu → rejestr; transfer: odrzucenie/akceptacja/audyt; czat lokalny:
liczby z bazy i zero zadań; czat z CORE na fixture: zadanie →
propozycja, zero wykonań), typecheck, build, perf budget, a11y,
pełne e2e od migracji 0001. Liczby w raporcie końcowym przyrostu.

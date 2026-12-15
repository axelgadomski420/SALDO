# PRODUCTION GAPS AUDIT — czego brakuje do czystej produkcji

Data: 2026-12-14. Metoda: weryfikacja w kodzie backlogu
`docs/MASTER_EXCELLENCE_AUDIT.md` (P2/P3), `docs/knowledge/KNOWN_ISSUES.md`
i `docs/knowledge/NEXT_ACTIONS.md` oraz skan ścieżek produkcyjnych pod
demo/mock/fixture/placeholder. Każde znalezisko ma podział: **kod**
(naprawialne w repo) albo **właściciel** (decyzja/konto/umowa poza repo).

## Werdykt

Kod nie jest wąskim gardłem produkcji. Otwarte braki kodowe po tym
audycie to głównie jakość i skala (P2/P3 poniżej), a nie funkcje.
Produkcję blokują wyłącznie pozycje właścicielskie z checklisty
stagingu (`~/workspace/proactivity/SALDO-staging-checklista-2026-12-14.md`):
hosting UE, CI, token KSeF, klucze dostawców, prawnik, pilot.

## Naprawione w tym audycie (kod)

| ID | Znalezisko | Dowód przed | Naprawa |
|---|---|---|---|
| GAP-01 | Bramka fixture CRM kluczowała tylko na `NODE_ENV`, bez flagi opt-in — niespójna z bramkami legal/sign-sms | `crm/service.ts fixturePayload` | Centralny `src/server/productionGuard.ts`: `fixturesAllowed` = `SALDO_ALLOW_FIXTURES=1` i nigdy `SALDO_ENV=production`; wszystkie bramki fixture (CRM, legal-identity, sign-sms) i zlew testowy e-maila używają jednej definicji |
| GAP-02 | `GUS_BIR_ENV=test` działałby także na produkcji — publiczny klucz testowy GUS i baza z 2014 r. jako źródło danych firmy | `crm/service.ts gusConfig` | Na produkcji strażnik wymusza środowisko produkcyjne GUS; `GUS_BIR_ENV=test` trafia też na listę zakazanych zmiennych walidacji startowej |
| GAP-03 | Brak walidacji startowej konfiguracji produkcyjnej — brakujący lub współdzielony klucz szyfrowania objawiał się dopiero błędem 503 przy pierwszej operacji | brak `register()` w `src/instrumentation.ts` | `validateProductionConfig` + fail-fast w `register()`: wymagane sekrety obecne, każdy klucz 32-bajtowy i odrębny, `APP_BASE_URL` https, sesja Secure, zero zmiennych testowych. Raport zawiera wyłącznie nazwy zmiennych |
| GAP-04 | Brak skanera regresji demo w ścieżkach produkcyjnych | — | `tests/production-hygiene.test.ts`: skaner pilnuje, że zmienne fixture/test występują tylko za strażnikiem oraz że w `src/` nie ma zakodowanych kont demo ani haseł startowych |

## Innowacje wdrożone w tym audycie

1. **Wykrywanie oszczędności subskrypcji** (budżet domowy PRIVATE):
   `subscriptionSavings` w `src/domain/household.ts` wykrywa aktywne
   subskrypcje o tej samej znormalizowanej nazwie oraz tę samą kwotę
   i okres pod różnymi nazwami (podwójna opłata po zmianie nazwy
   dostawcy), liczy redundantny koszt roczny co do grosza i zgłasza
   rekomendację z dowodem. SALDO niczego nie anuluje samodzielnie.
2. **„Co nowego” w centrum pomocy**: `src/domain/changelog.ts` —
   dwujęzyczny changelog powiązany z wersją instrukcji (1.2),
   renderowany na `/help`. Domyka rekomendację P3 z przeglądu
   kompletności pomocy.
3. **Kokpit gotowości produkcyjnej** w panelu admina: `/admin`
   pokazuje wynik `validateProductionConfig` (brakujące, nieprawidłowe
   i zakazane zmienne po nazwach, ostrzeżenia) — operator widzi, co
   blokuje czystą produkcję, bez ujawniania wartości sekretów.

## Otwarte braki kodowe (zweryfikowane, nadal otwarte)

### Uzupełnione 2026-12-14 (migracja 0047, docs/OPERATIONS_MODULES.md)

- **F-03 ZROBIONE**: rezerwacja budżetu AI przed wywołaniem
  (rezerwacja → rozliczenie faktycznym kosztem / zwrot, TTL,
  blokada advisory per organizacja) — równoległe wywołania nie
  przekroczą limitu.
- **F-05 ZROBIONE**: `runWithContract` egzekwuje timeout/retry
  kontraktów agentów; timeout = failed run + finding
  `contract_timeout`.
- **F-11C ZROBIONE**: limit ulgi na jedno dziecko to twarda
  walidacja wg art. 27f ust. 1 i 2a (dochód: skala + kapitałowe
  minus składki społeczne; małżonkowie łącznie). Skutek uboczny:
  historyczny scenariusz C2 był sprzeczny z ustawą — testy
  zaktualizowane (docs/TAX_RULES_2027.md). Otwarte: wyjątek dla
  jedynaka z niepełnosprawnością (brak danej w formularzu).
- **F-15 CZĘŚCIOWO**: ogłoszone parametry 2027 wdrożone (płaca
  minimalna 4 950 zł Dz.U. 2026 poz. 1213; prognozowane przeciętne
  10 033 zł M.P. 2026 poz. 1098; zdrowotne minimum od lutego 2027;
  IKZE; lista płac 2027). Pełny zestaw reguł rocznych 2027 nadal
  jawnie niedostępny do ogłoszenia zdrowotnego ryczałtu (GUS,
  styczeń 2027) i limitów EUR — raport: docs/TAX_RULES_2027.md.
- **SEC-06 ZROBIONE**: skan AV uploadów (ClamAV/REST za
  konfiguracją), kwarantanna zainfekowanych, polityka operatora
  dla nieskanowanych, dowód skanu w metadanych dokumentu.
  SEC-07 (limity ciała przy chunked) — nadal otwarte.
- **F-18 ZROBIONE**: reaper zadań operatora (job `task-reaper`,
  lease 15 min, requeue/dead-letter z audytem).
- **Retencja ZROBIONE**: job czyszczący + dry-run/wykonanie
  w panelu admina z audytem; legal hold zawsze wygrywa.
- **Procedura naruszeń ZROBIONA jako rejestr**: incydenty z liczeniem
  72 h i statusami; założenie procesowe udokumentowane (zgłoszenie
  po ocenie ryzyka, właściciel poza systemem; brak wysyłek do UODO).
  Decyzja właściciela o procesie nadal formalnie otwarta.
- **CSP nonce ZROBIONE** dla script-src (nonce per żądanie
  + strict-dynamic); style-src bez zmian (uzasadnienie w
  docs/OPERATIONS_MODULES.md).
- **Rekomendacje NEXT_ACTIONS ZROBIONE**: month-close one-click,
  tygodniowy raport wartości, adaptacyjna aktywacja per profil.
- **RLS**: krok przygotowawczy wykonany (`withOrganizationContext`,
  SET LOCAL app.organization_id); polityki nadal świadomie
  wyłączone wg planu w docs/SECURITY.md.
- **XSD**: decyzja udokumentowana — nie wdrożono (brak silnika XSD
  w stacku; półśrodek gorszy od braku), rewizja na stagingu.
- **Redis / embeddingi**: bez kroków kodowych, z powodami
  w docs/OPERATIONS_MODULES.md.

### Nadal otwarte (kod)

- **SEC-07** limity ciała żądania przy chunked w webhookach/multipart.
- **F-14/F-22** ścieżki float w pobocznych obliczeniach, duplikacje
  SCOUT vs twin.
- **FE-02…FE-05** loading/error boundaries per sekcja, duplikacja
  `fetchJson`, parsowanie kwot w formularzach.
- **A11Y-01 / TEST** weryfikacje wymagające stagingu (axe, czytnik
  ekranu, load test, test przeglądarkowy banera cookies).
- **Powiadomienia**: alert o żądaniach RODO po terminie tylko jako
  licznik w kokpicie admina, bez kanału do administratora.
- Zrzuty pomocy dla 6 nowszych zadań z konta szkoleniowego.

## Demo — inwentaryzacja po audycie

Legalne i zostają (tylko testy, nigdy produkcja): fixture providerów
CRM/legal/sign-sms za `fixturesAllowed`, fake Stripe wyłącznie w
`tests/integration` (env `SALDO_E2E_STRIPE_FAKE_URL` nie występuje
w `src/`), zlew testowy e-maila, konta i dane e2e, zrzuty w `/help`
oznaczone jako dane przykładowe konta szkoleniowego. W ścieżkach
produkcyjnych nie ma kont demo, seedów ani haseł startowych (skaner
w `tests/production-hygiene.test.ts`). Środowisko testowe GUS jest
jawnie etykietowane w UI jako archiwalne (2014) i zablokowane
na produkcji przez GAP-02.

## Program produkcyjny 2026-12-15 (migracja 0059) — statusy pozycji

Pełna analiza: `docs/PRODUCTION_PROGRAM.md`. Zamknięte kodowo:

- **Landing publiczny ZROBIONY**: minimalistyczny `/` w stylu LUMEN,
  ceny wyłącznie z `PLANS`, test skanujący bez fikcji marketingowej.
- **Własna 404 i stany błędów ZROBIONE**: `not-found.tsx` + `error.tsx`
  w stylu aplikacji, bez internals.
- **Strona statusu usług ZROBIONA**: `/status` z `checkReadiness`;
  świadomie bez procentów uptime (brak zewnętrznego monitoringu =
  brak publikowanej historii, zamiast wymyślonej).
- **Spory płatnicze/chargebacki ZROBIONE**: rejestr `billing_disputes`
  z webhooka Stripe, procedura 6 kroków w panelu admina, termin
  dowodowy typowany official; dowody składa się w Stripe (SALDO nie
  udaje wysyłki). Procedura: `docs/BILLING.md`.
- **Transfer własności organizacji ZROBIONY**: akceptacja obu stron,
  atomowa zamiana ról (zawsze dokładnie jeden owner), audyt, token
  SHA-256, TTL 7 dni.
- **Analityka produktu — DECYZJA**: bez osobnego pipeline'u zdarzeń
  i bez zewnętrznych trackerów; panel admina liczy MRR/aktywację/
  koszty z prawdziwych danych operacyjnych. Rewizja po pilocie.
- **Sterowanie przez czat/CORE ZROBIONE**: ekran Spokój `/home`
  (jedna rzecz główna + okno rozmowy + wejście „Więcej”), zapytania
  z danych SALDO, akcje jako zadania mózgu → propozycje PCAFE,
  tryb lokalny z jawnym powodem bez konfiguracji CORE.

## Właściciel (bez zmian, kolejność odblokowywania)

Staging UE + domena → CI (Workflows) → token KSeF testowy →
AutoSignly sandbox → JustSend (min. 50 zł) → Stripe live →
Salt Edge/Kontomatik → klucze AI z DPA → SMTP/Sentry/VAPID →
prawnik → pilot 1–3 firmy. Szczegóły:
`docs/CLOUDFLARE_DEPLOY.md` i checklista stagingu w workspace.

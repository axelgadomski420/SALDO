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

### P1/P2 — przed lub tuż po starcie pilota

- **F-03** budżet AI bez rezerwacji kosztu przed wywołaniem
  (przekroczenie możliwe przy współbieżności) — `docs/MASTER_EXCELLENCE_AUDIT.md`.
- **F-05** kontrakty agentów: timeout/retry z kontraktu nieegzekwowane
  w runtime.
- **F-11C** limit ulgi na jedno dziecko w PIT tylko ostrzega zamiast
  blokować zawyżoną ulgę.
- **F-15** horyzont reguł podatkowych 2026; brak procesu alertu na
  reguły 2027 (LEGAL INTELLIGENCE częściowo pokrywa monitoring).
- **SEC-06/07** brak skanowania antywirusowego uploadów; limity ciała
  żądania omijane przy chunked w webhookach/multipart.
- **RLS** odroczone świadomie (plan w `docs/SECURITY.md`): composite
  FK z migracji 0039 jest drugą linią obrony; RLS wymaga osobnej roli
  aplikacji i kontekstu per transakcja.
- **Rate limiting** jest w PostgreSQL (SEC-05 naprawione), ale cache
  i kolejki wieloinstancyjne przed skalą wymagają Redisa.
- **CSP** z `unsafe-inline` do czasu przejścia na nonce.
- **Powiadomienia**: alert o żądaniach RODO po terminie tylko jako
  licznik w kokpicie admina, bez kanału do administratora.
- **Procedura naruszenia ochrony danych** (72 h do UODO, rejestr
  naruszeń) — wymaga decyzji właściciela o procesie, potem moduł.
- **Retencja w praktyce**: brak joba czyszczącego po okresach
  retencji poza legal hold (polityka i hold istnieją).

### P3 — jakość i skala

- **F-18** workflow bez lease/reapera zawieszonych zadań `running`
  (health wykrywa, brak automatycznego reclaimu).
- **F-14/F-22** ścieżki float w pobocznych obliczeniach, duplikacje
  SCOUT vs twin.
- **FE-02…FE-05** loading/error boundaries per sekcja, duplikacja
  `fetchJson` w komponentach klienckich, parsowanie kwot w formularzach.
- **A11Y-01** audyt a11y to statyczny skan; axe i czytnik ekranu do
  weryfikacji na stagingu.
- **TEST** testy obciążeniowe tylko lokalna symulacja warstwy
  decyzyjnej; produkcyjny load test wymaga stagingu.
- **XSD** brak walidacji XSD dla JPK/e-sprawozdań/e-Deklaracji/FA(3).
- **Pamięć** wyszukiwanie semantyczne bez providera embeddingów.
- Test przeglądarkowy banera cookies (zachowanie klienta) na stagingu;
  zrzuty pomocy dla 6 nowszych zadań z konta szkoleniowego.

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

## Właściciel (bez zmian, kolejność odblokowywania)

Staging UE + domena → CI (Workflows) → token KSeF testowy →
AutoSignly sandbox → JustSend (min. 50 zł) → Stripe live →
Salt Edge/Kontomatik → klucze AI z DPA → SMTP/Sentry/VAPID →
prawnik → pilot 1–3 firmy. Szczegóły:
`docs/CLOUDFLARE_DEPLOY.md` i checklista stagingu w workspace.

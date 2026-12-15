# SALDO — płatności i subskrypcje (P0-8)

Subskrypcje PRO przez Stripe Billing: Checkout, Customer Portal,
webhooki z weryfikacją podpisu, okres próbny, okres łaski po nieudanej
płatności i bramkowanie zapisu. Brak kluczy Stripe to jawny status
nieskonfigurowania (503 przy próbie checkoutu, komunikat w UI) — SALDO
nigdy nie udaje płatności.

## Cennik (decyzja właściciela 2026-12-14)

Ceny w groszach w kodzie (`src/domain/pricing.ts`, wersja cennika
`2026-12-14-v3`, MASTER BUILD PROMPT 3.0). Jeden produkt, cztery
profile PRO; prezentacja i obciążenie brutto, rozliczenie
netto/VAT/brutto jawne:

| Plan | Konto | Podstawa | Netto | VAT 23% | Brutto |
| --- | --- | --- | ---: | ---: | ---: |
| SALDO PRIVATE | `personal` | **brutto** | 80,49 zł | 18,51 zł | **99,00 zł** |
| SALDO JDG | `jdg` | **brutto** | 121,14 zł | 27,86 zł | **149,00 zł** |
| SALDO COMPANY (sp. z o.o.) | `company` | **brutto** | 405,69 zł | 93,31 zł | **499,00 zł** |
| SALDO FOUNDATION (fundacja) | `ngo` | **brutto** | 405,69 zł | 93,31 zł | **499,00 zł** |

Profil wynika z rodzaju konta; zmiana na profil innego rodzaju jest
odrzucana. Wszystkie profile są obciążane kwotą brutto z
`tax_behavior=inclusive` — Stripe Tax dzieli netto/VAT wewnątrz ceny
brutto. Identyfikatory planów (`personal-pro` itd.) zachowano dla
ciągłości historycznych subskrypcji; snapshot ceny chroni aktywne
subskrypcje przed cichą zmianą.
Wiążąca kwota VAT pochodzi z faktury Stripe i zależy od sytuacji
podatkowej klienta (np. odwrotne obciążenie w UE); podział 23% powyżej
jest polską stawką standardową. Wyłączenie Stripe Tax
(`STRIPE_AUTOMATIC_TAX=false`) jest możliwe technicznie, ale wtedy VAT
nie jest naliczany — nie używać w produkcji bez decyzji podatkowej.

Cena w Checkout pochodzi z `price_data` budowanego z cennika w kodzie
(`stripePriceForPlan`), więc nie da się jej rozjechać z cennikiem w
panelu Stripe. Opcjonalnie można wskazać gotowe ceny Stripe
(`STRIPE_PRICE_PERSONAL_PRO`, `STRIPE_PRICE_JDG_PRO`,
`STRIPE_PRICE_SPOLKA_PRO`, `STRIPE_PRICE_NGO_PRO`); przed użyciem kod
weryfikuje je przez `GET /v1/prices/:id` (kwota wg podstawy planu,
waluta PLN, okres miesięczny, zgodny `tax_behavior`) i odmawia
checkoutu przy niezgodności z cennikiem.

### Migracja cen

Historyczne płatności i aktywne subskrypcje nie są zmieniane cicho:
`subscriptions` przechowuje snapshot ceny (`price_net_minor`,
`price_gross_minor`, `price_basis`, `price_version`, `stripe_price_id`),
a webhooki Stripe aktualizują snapshot wyłącznie kwotą zgłoszoną przez
Stripe dla pozycji subskrypcji — nigdy bieżącym cennikiem z kodu.
Przejście aktywnego klienta na nowy cennik wymaga jawnego procesu:
1. nowa cena Stripe (Price) dla planu,
2. poinformowanie klienta i zgoda/wymóg prawny zmiany ceny,
3. zmiana pozycji subskrypcji w Stripe (proration wg decyzji),
4. webhook zapisze nowy snapshot z ceną zgłoszoną przez Stripe.
Do tego czasu klient płaci cenę ze swojego snapshotu. Trial, okres
łaski, kupony/rabaty Stripe i odnowienia działają bez zmian mechaniki;
rabat procentowy liczony jest od ceny pozycji subskrypcji, więc dla
planów brutto obniża kwotę brutto.

## Przepływ

1. Właściciel/admin otwiera `/billing` i klika „Aktywuj subskrypcję"
   (`POST /api/billing/checkout`, uprawnienie `billing:manage`).
2. Serwer tworzy/odnajduje klienta Stripe (`POST /v1/customers`,
   idempotency key per organizacja) i Checkout Session
   (`POST /v1/checkout/sessions`, `mode=subscription`, locale `pl`,
   zbieranie NIP/VAT ID, `automatic_tax`). Klient płaci na stronie Stripe.
3. Stripe wysyła webhooki na `POST /api/billing/webhook`. Podpis
   `Stripe-Signature` jest weryfikowany HMAC-SHA256 na surowym ciele
   żądania z tolerancją 300 s; zły podpis = 400 i zero zmian. Zdarzenia
   są idempotentne po `event.id` (tabela `billing_events`).
4. Obsługiwane zdarzenia: `checkout.session.completed`,
   `customer.subscription.created/updated/deleted`,
   `invoice.paid`, `invoice.payment_failed` (pozostałe zapisywane
   i potwierdzane bez akcji). Stan subskrypcji i faktury abonamentowe
   (netto/VAT/brutto, link do faktury i PDF) lądują w bazie w jednej
   transakcji z audytem.
5. Kolejność zdarzeń (BILL-02, reguła doprecyzowana 2026-12-14):
   Stripe nie gwarantuje kolejności doręczeń, a zdarzenia potrafią
   dotrzeć z wielodniowym opóźnieniem. Watermark `last_stripe_event_at`
   chroni wyłącznie *snapshoty obiektów*: starsze zdarzenie nie cofa
   zapisanego stanu tego samego obiektu (subskrypcji ani faktury),
   a status terminalny (`canceled`, faktura `paid`) nie jest
   wskrzeszany zdarzeniem, które nie jest ściśle nowsze dla tego
   obiektu. Natomiast *przejścia statusu subskrypcji sterowane
   fakturami* zapadają na podstawie aktualnego stanu faktury
   i subskrypcji oraz grafu przejść — nigdy przez porównanie daty
   zdarzenia z watermarkiem subskrypcji
   (`subscriptionStatusAfterInvoiceEvent` w `src/domain/billing.ts`):
   - `invoice.payment_failed` ustawia `past_due` z każdego stanu
     aktywnego (active/trialing/past_due), gdy niepowodzenie jest
     nadal nierozwiązanym faktem: zdarzenie zostało zastosowane do
     faktury (nie jest dla niej nieaktualne) i faktura nie jest
     opłacona. Niepowodzenie sprzed 8 dni ląduje więc mimo nowszego
     snapshota subskrypcji; `past_due_since` = czas faktycznego
     niepowodzenia, więc okres łaski biegnie od niepowodzenia, nie
     od doręczenia webhooka. Powiadomienie o nieudanej płatności
     wysyłane jest tylko, gdy przejście faktycznie zapadło.
   - `invoice.paid` przywraca `past_due → active` tylko, gdy opłacona
     faktura jest zapisanym stanem i żadna inna faktura subskrypcji
     nie pozostaje nierozwiązanym niepowodzeniem wystawionym nie
     wcześniej niż opłacona — opóźniona płatność za starą fakturę nie
     kasuje po cichu nowszego niepowodzenia.
   - Statusy terminalne subskrypcji (canceled, incomplete_expired,
     unpaid) nigdy nie są ruszane przez zdarzenia faktur.
6. Zarządzanie: portal klienta Stripe (`POST /v1/billing_portal/sessions`),
   anulowanie na koniec okresu (`POST /v1/subscriptions/:id` z
   `cancel_at_period_end=true`) i cofnięcie anulowania.

Klient REST jest własny i wąski (`src/server/billing/stripe.ts`, sześć
operacji, form-encoded v1, `Idempotency-Key` na każdym POST) zamiast
oficjalnego SDK — ta sama decyzja co przy kliencie SigV4 S3. Koszt:
kodowanie żądań, mapowanie błędów i weryfikacja podpisu są nasze;
weryfikacja podpisu jest napisana wg oficjalnej specyfikacji i pokryta
testami (tamper, replay, rotacja sekretu).

## Okres próbny, łaska i bramkowanie

- **Trial** liczony od utworzenia organizacji, domyślnie 14 dni
  (`BILLING_TRIAL_DAYS`, 0 wyłącza). Wartość jest tymczasowa — decyzja
  właściciela, zmiana przez env bez kodu. Checkout w trakcie triala
  ustawia `trial_end` na koniec pozostałego triala (bez podwójnych
  darmowych dni). `BILLING_TRIAL_REQUIRES_PAYMENT_METHOD=true` wymaga
  karty przy aktywacji; domyślnie `payment_method_collection=if_required`
  i subskrypcja kasuje się po trialu bez metody płatności.
- **Dunning:** `invoice.payment_failed` ustawia `past_due` od czasu
  zdarzenia, wysyła email do ownerów/adminów (SMTP; brak SMTP jest
  jawnie logowany, nie udawany) i alert w Daily Briefingu. Pełny dostęp
  trwa przez okres łaski (domyślnie 7 dni, `BILLING_GRACE_DAYS`).
- **Read-only:** po łasce, po trialu bez subskrypcji albo przy statusach
  `canceled/unpaid/incomplete` zapisy organizacji zwracają **402** z
  komunikatem PL (guard organizacji i dokumentów). Odczyt, eksport,
  ustawienia, billing i zarządzanie członkami działają zawsze. **Dane
  nigdy nie są kasowane za brak płatności.**
- **Bypass:** `BILLING_ENFORCEMENT=off` wyłącza bramkowanie tylko poza
  produkcją (dev/pilot) z ostrzeżeniem w UI; w produkcji jest ignorowany.

## Konfiguracja (env)

| Zmienna | Znaczenie |
| --- | --- |
| `STRIPE_SECRET_KEY` | klucz sekretny Stripe (test/live); brak = billing nieskonfigurowany |
| `STRIPE_WEBHOOK_SECRET` | sekret endpointu webhooka (`whsec_...`) |
| `STRIPE_API_BASE_URL` | tylko testy (fake protokołu); produkcja pomija |
| `STRIPE_PRICE_JDG_PRO` / `STRIPE_PRICE_SPOLKA_PRO` / `STRIPE_PRICE_NGO_PRO` | opcjonalne gotowe ceny, weryfikowane przeciw cennikowi |
| `STRIPE_AUTOMATIC_TAX` | domyślnie włączone; `false` wyłącza Stripe Tax (nie w produkcji bez decyzji podatkowej) |
| `STRIPE_ENABLE_BLIK` | `true` dodaje BLIK do Checkout (wymaga aktywnych capability na koncie Stripe) |
| `BILLING_TRIAL_DAYS` | długość triala (domyślnie 14, decyzja właściciela) |
| `BILLING_TRIAL_REQUIRES_PAYMENT_METHOD` | `true` = karta wymagana przy aktywacji |
| `BILLING_GRACE_DAYS` | okres łaski po nieudanej płatności (domyślnie 7) |
| `BILLING_ENFORCEMENT` | `off` tylko poza produkcją |

Webhook w panelu Stripe kieruj na `https://<domena>/api/billing/webhook`
ze zdarzeniami: `checkout.session.completed`,
`customer.subscription.created`, `customer.subscription.updated`,
`customer.subscription.deleted`, `invoice.paid`,
`invoice.payment_failed`.

## BLIK

BLIK w Stripe Billing działa dla subskrypcji w PLN (mandat Model O,
limit 2000 zł na obciążenie off-session — wszystkie plany SALDO mieszczą
się w limicie), ale wymaga włączenia na koncie: capability
`blik_payments` i `blik_recurring_payments` muszą być aktywne (Dashboard
→ Payment methods → BLIK → recurring; dla Billing może być potrzebny
kontakt ze wsparciem Stripe). Dlatego BLIK jest za flagą
`STRIPE_ENABLE_BLIK=true` — włącz dopiero po potwierdzeniu capability,
inaczej Checkout odrzuci sesję.

## Spory płatnicze (chargebacki) — procedura operatora (migracja 0059)

Spór dotyczy obciążenia karty klienta za subskrypcję SALDO, więc
właścicielem procedury jest operator platformy, nie klient.

- **Rejestr**: webhooki `charge.dispute.created/updated/closed`
  zapisują spór do `billing_disputes` w tej samej transakcji co
  zdarzenie rozliczeniowe (`recordStripeDispute`); duplikat
  zdarzenia nie tworzy duplikatu sporu. Organizacja jest ustawiana
  tylko, gdy da się ją ustalić ze zdarzenia (metadata / klient /
  subskrypcja) — inaczej `organization_id` zostaje puste, nigdy
  zgadywane. Przy pierwszym zapisie powstaje 6 kroków procedury
  (`billing_dispute_steps`).
- **Kroki** (kolejność jest częścią procedury): 1) przyjęcie sporu
  i właściciel sprawy, 2) zabezpieczenie zapisów (faktura, zdarzenia,
  audyt), 3) zebranie dowodów (regulamin i cennik zaakceptowane przez
  klienta, potwierdzenie świadczenia usługi, korespondencja),
  4) złożenie dowodów w Stripe, 5) monitoring rozstrzygnięcia banku,
  6) zamknięcie (przy `lost`: aktualizacja rozliczenia subskrypcji).
- **Termin dowodowy**: `evidence_details.due_by` ze Stripe, w SALDO
  typowany **official (urzędowy)** — wyznacza go Stripe w imieniu
  banku wydawcy karty w konkretnej sprawie; nie jest ustawowy ani
  przewidywany. Brak pola w zdarzeniu = brak terminu (null), nigdy
  data wyliczona.
- **Panel admina**: sekcja „Spory płatnicze (chargebacki)” — odhaczanie
  kroków (akcja `dispute-step`, audyt platformy) i status wewnętrzny
  `new → in_preparation → evidence_submitted → closed` (akcja
  `dispute-status`). Przejście do `evidence_submitted` wymaga
  odhaczonych kroków 1–3 (reguła `canSubmitEvidence` w
  `src/domain/billingDisputes.ts`).
- **Granica uczciwości**: dowody składa się w panelu Stripe przed
  terminem — SALDO rejestruje procedurę i pilnuje kroków, ale nie
  wysyła dowodów do Stripe (brak skonfigurowanej integracji
  dowodowej; udawanie wysyłki byłoby fałszywym statusem).

## Co musi zrobić właściciel / prawnik

- Konto Stripe (podmiot sprzedający), weryfikacja firmy, wypłaty.
- Stripe Tax: rejestracja podatkowa PL (i ewentualnie VAT OSS dla UE),
  kod podatkowy produktu (usługi SaaS), ustawienia faktur.
- Customer Portal: konfiguracja w Dashboardzie (metody płatności,
  anulowanie, dane firmy).
- Ewentualnie BLIK recurring (capability) i decyzja o trialu/łasce.
- Regulamin sprzedaży, polityka zwrotów, informacje o cenie brutto dla
  konsumentów (jeśli sprzedaż B2C), umowa powierzenia — P0-9.
- Test na kluczach testowych Stripe (`sk_test_...` + Stripe CLI
  `stripe listen --forward-to localhost:3000/api/billing/webhook`)
  przed włączeniem live. Kod był testowany przeciw fake'owi protokołu
  Stripe, nie przeciw prawdziwemu kontu.

## Źródła (oficjalna dokumentacja Stripe, zweryfikowane 2026-12-12)

- Checkout Sessions i subskrypcje:
  https://docs.stripe.com/payments/checkout/how-checkout-works?locale=en-GB
  https://docs.stripe.com/payments/subscriptions
  https://docs.stripe.com/api/checkout/sessions?api-version=2026-10-28.endive
- Trial w Checkout (`trial_period_days`/`trial_end`,
  `payment_method_collection=if_required`, zachowanie bez metody płatności):
  https://docs.stripe.com/payments/checkout/free-trials
- Customer Portal Sessions (`POST /v1/billing_portal/sessions`):
  https://docs.stripe.com/api/customer_portal/sessions
- Anulowanie na koniec okresu (`cancel_at_period_end`):
  https://docs.stripe.com/billing/subscriptions/cancel?locale=en-GB
- Idempotency-Key (API v1, retencja min. 24 h):
  https://docs.stripe.com/api/idempotent_requests?lang=ruby
- Stripe Tax (`automatic_tax[enabled]`, `tax_behavior` exclusive/inclusive,
  rejestracje jurysdykcji):
  https://docs.stripe.com/tax/set-up?dashboard-or-api=api
  https://docs.stripe.com/tax/products-prices-tax-codes-tax-behavior
- BLIK recurring (Model O, PLN, limit 2000 zł, capability):
  https://docs.stripe.com/payments/blik/recurring-payments
  https://docs.stripe.com/changelog/dahlia/2026-04-22/stripe-billing-blik-recurring-payments
- Podpis webhooka (`t`/`v1`, HMAC-SHA256 z `t.rawBody`, tolerancja 5 min,
  rotacja sekretu) — specyfikacja z dokumentacji webhooków Stripe
  (docs.stripe.com/webhooks), zaimplementowana i testowana lokalnie.

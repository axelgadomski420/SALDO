# SALDO — MASTER AUDIT (Etap A)

Data audytu: **2026-12-14**. Zakres: kod w repozytorium (nie tylko README),
migracje do `0025_cases_mailbox_personal.sql`, 194 trasy API, 49 ekranów,
42 dokumenty modułów. Punkt odniesienia przed tym przyrostem: zdalny head
`e5f9a4349d7ddad2e5fc44f830210f60584cbf7d`, 485 testów, e2e 260 kroków,
15 agentów. Ten dokument opisuje stan po fundamencie Etapu C1 (sprawy,
mailbox, osoba prywatna, nowy cennik).

Zasada audytu: status wynika z kodu i testów, nie z deklaracji. Brak
poświadczeń, umowy albo oficjalnego API jest nazywany wprost. Mocki są
dozwolone wyłącznie w testach; w produkcji brak integracji oznacza jawny
status, przygotowany dokument i oficjalną ścieżkę ręczną.

## 1. Co działa (kod + testy + e2e na żywej bazie)

- **Fundament i bezpieczeństwo**: organizacje (JDG, spółka, NGO, od tego
  przyrostu osoba prywatna), role i uprawnienia, izolacja tenantów,
  scrypt, sesje hashowane, MFA TOTP z kodami odzyskiwania, zaproszenia,
  audyt z łańcuchem hashy, limity żądań, nagłówki bezpieczeństwa/CSP.
- **Dokumenty i Evidence ID**: walidacja magic-byte, SHA-256, deduplikacja,
  storage lokalny/S3 (własny klient SigV4), OCR tekstu lokalnie, skany tylko
  przez zatwierdzonego dostawcę, kolejka weryfikacji człowieka.
- **Księgowość deterministyczna**: plan kont, propozycje dekretacji Wn/Ma
  z dowodem, akceptacja człowieka, korekty odwracające, zamknięte okresy
  niemutowalne, rejestry VAT, KPiR, rozrachunki, bilans próbny.
- **Podatki**: Tax Engine z wersjonowanymi regułami i źródłem prawnym
  (2025/2026; rok bez reguł = jawny brak, bez ekstrapolacji), kalendarz
  zobowiązań, VAT/PIT/CIT/ZUS, JPK_V7M/V7K(3), CIT-8 i PIT roczne jako XML
  strukturalny do ręcznego złożenia, korekty KSeF FA(3) KOR.
- **KSeF 2.0 w kodzie**: pobieranie faktur zakupowych i wysyłka sprzedażowych
  (FA(3), zaliczkowe ZAL/ROZ, korekty), UPO jako Evidence ID, status
  `needs_reconciliation` przy wyniku niejednoznacznym, zakaz ślepego resendu.
  **Niezweryfikowane na prawdziwym tokenie MF** — patrz macierz.
- **Bankowość read-only**: adaptery Salt Edge i Kontomatik, import
  MT940/CSV bez dostawcy, IBAN maskowany + hash, propozycje dopasowań
  potwierdzane przez człowieka, alerty wygasania zgody PSD2, agent BANKING.
- **Kolektyw 15 agentów**: CFO, FUTURE, GUARDIAN, TAX, ACCOUNTANT, NGO,
  SCOUT, LEGAL, CEO, STRATEGIST, RED TEAM, OPERATOR, LEARNING, HR/PAYROLL,
  BANKING; doświadczenia weryfikowane wynikiem, wpływ ograniczony,
  krytyczne ustalenia nigdy nie są tłumione uczeniem.
- **Autonomia w granicach mandatu (PCAFE)**: mandaty właściciela z MFA,
  limity z rezerwacją, kill switch, jednorazowy token wykonania, ewaluacja
  rezultatu; płatności bankowe i kredyty poza zakresem autonomii.
- **Płatności SALDO (Stripe)**: Checkout, Portal, webhooki z podpisem
  i idempotencją, trial, okres łaski, read-only z eksportem po grace,
  snapshot ceny subskrypcji (historia bez cichej migracji). Cennik od
  2026-12-14: osoba prywatna **149 zł brutto**, spółka z o.o. **499 zł
  brutto**; JDG 159 zł netto i NGO 499 zł netto bez zmian, do potwierdzenia
  przez właściciela.
- **RODO**: eksport ZIP z manifestem checksum i jednorazowym linkiem,
  usuwanie z okresem łaski, legal hold dla danych księgowych, anonimizacja
  audytu z zachowaniem łańcucha, zgody wersjonowane, rejestr subprocesorów.
- **Operacje**: scheduler Europe/Warsaw, worker, kopie zapasowe szyfrowane,
  metryki Prometheus, raportowanie błędów zgodne z Sentry, PWA z Web Push,
  motywy jasny/ciemny/wysoki kontrast, UI PL/EN.
- **Fundament Etapu C1 (ten przyrost)**: konto osoby prywatnej, system spraw
  z terminami typowanymi, klasyfikacja dokumentu po słowach kluczowych
  z dowodami, SALDO MAILBOX z rejestrem operacji wysyłki, ALERT ENGINE
  terminów (in-app/e-mail/push), zadanie OPERATORA `case-alerts`.

## 2. Co istnieje częściowo

- **Integracje zewnętrzne bez poświadczeń produkcyjnych**: KSeF, Salt Edge,
  Kontomatik, Stripe live, Allegro/Shopify/WooCommerce, AI providers, OCR,
  SMTP, S3, Sentry, VAPID — kod i testy z fiksturami istnieją, ale żaden
  przepływ nie był zweryfikowany na koncie produkcyjnym właściciela.
- **Deklaracje urzędowe**: JPK_V7, CIT-8, PIT, e-sprawozdanie generują XML
  strukturalny; złożenie i podpis są ręczne, walidacja XSD po stronie
  narzędzi MF. SALDO nie udaje wysyłki.
- **HR/płace**: silnik deterministyczny i dane przygotowawcze DRA/PIT-4R/
  PIT-11; brak wysyłki do ZUS/US.
- **LEGAL/SCOUT**: kalendarz zgodności, rejestr zmian prawnych wymagający
  źródła, kursy NBP pobierane naprawdę; monitoring Dz.U./RCL nie jest
  automatyczny — wpisy wymagają źródła i człowieka.
- **Sprawy obywatelskie**: fundament (sprawa, plan, terminy, mailbox,
  alerty) działa, ale moduły merytoryczne PIT osoby prywatnej, ZUS,
  administracja, konsument, rodzina/mieszkanie to plan (Etap B), nie kod.
- **Dashboard osoby prywatnej**: konto, cennik brutto, nawigacja do spraw
  i mailboxa; dedykowany widok obywatelski z terminami jest następnym krokiem.
- **Stos docelowy ze specyfikacji**: faktycznie Next.js/React/TypeScript +
  PostgreSQL z własnymi wąskimi klientami. Prisma, Python/LangGraph, Redis
  i Qdrant **nie są** działającymi komponentami; kolejki i scheduler są
  w bazie i procesie workera. To świadomy modularny monolit, ale dokumentacja
  nie może twierdzić inaczej.

## 3. Tylko dokumentacja / plany

- Moduły obywatelskie (PIT osobisty, ZUS, administracja, konsument,
  rodzina, mieszkanie), POST OFFICE, IDENTITY, LEGAL INTELLIGENCE,
  CONTRACT+SIGN — opisane w `docs/TRANSFORMATION_PLAN.md`, bez kodu.
- AutoSignly/SALDO SIGN: **brak implementacji w repo** (zweryfikowano
  przeszukaniem kodu 2026-12-14). Istnieje publiczne API dostawcy, ale
  SALDO nie ma konta, DPA ani adaptera.
- Produkcja: staging/hosting UE, domena, CI na GitHubie (brak uprawnienia
  Workflows dla aplikacji Muse — `ci.yml` tylko lokalnie), prawnik dla
  dokumentów prawnych, konta dostawców. Szczegóły: `docs/PRODUCTION_PLAN.md`.

## 4. Mocki i atrapy

- Przeszukanie `src` pod kątem mock/fake/placeholder/TODO (2026-12-14):
  znaleziono placeholdery pól formularzy, status `todo` onboardingu,
  placeholdery w **projektach** dokumentów prawnych oznaczonych jako szkice
  dla prawnika oraz komentarze „no fake…”. Nie znaleziono mock API
  w produkcji ani fikcyjnych potwierdzeń.
- Fikstury i fake Stripe istnieją wyłącznie w testach (`tests/helpers`).
- Stany „nieskonfigurowane” są jawne: e-Doręczenia i Poczta Polska zwracają
  `blocked_no_integration`, brak SMTP = operacja `failed` i pismo nadal
  `prepared`, brak dostawcy OCR = status „wymagany dostawca”, brak reguł
  podatkowych na rok = jawny brak zamiast ekstrapolacji.

## 5. Niebezpieczne / ryzyka

- **Wysyłka urzędowa bez podstawy**: każde przyszłe złożenie dokumentu
  wymaga pełnomocnictwa/zgody i rejestru operacji; fundament mailboxa to
  wymusza, ale moduły merytoryczne muszą to respektować.
- **Terminy przewidywane**: wykryta data z dokumentu jest `predicted`
  i niepotwierdzona; UI/API/alerty nigdy nie nazywają jej ustawową,
  a potwierdzenie zmienia ją na `internal`, nie `statutory`. Ryzyko
  pomylenia terminu istnieje, dopóki użytkownik nie potwierdzi źródła.
- **Klasyfikacja słów kluczowych** może się mylić; dlatego zwraca dowody
  i pewność, a nie tworzy zobowiązań prawnych.
- **Dane poufne do AI**: router blokuje dane finansowe do modeli darmowych
  i niezatwierdzonych (DPA); domyślnie żaden dostawca nie jest zatwierdzony.
  Naruszenie tej polityki w konfiguracji byłoby krytyczne.
- **PESEL/IBAN**: szyfrowane i maskowane, odczyt audytowany; PESEL nie jest
  traktowany jako dowód tożsamości ani klucz do pobierania danych.
- **Ceny historyczne**: snapshot subskrypcji chroni przed cichą zmianą;
  migracja aktywnych klientów wymaga jawnego procesu (docs/BILLING.md).
- **Brak CI i stagingu**: testy biegną lokalnie; regresja może przejść
  niezauważona do czasu włączenia CI i środowiska testowego.
- **Dokumenty prawne** są szkicami; regulamin z nowym cennikiem wymaga
  przeglądu prawnika przed sprzedażą osobom prywatnym (konsument: prawo
  odstąpienia, informacje przedumowne).

## 6. Braki (najważniejsze)

1. Moduły obywatelskie merytoryczne: PIT osobisty, ZUS, administracja,
   konsument, rodzina/mieszkanie — szablony spraw, pisma ze źródłem prawnym,
   routing instytucji, terminy odwoławcze.
2. e-Doręczenia i Poczta Polska: umowy/dostęp i adaptery; dziś tylko
   przygotowane pismo + ścieżka ręczna z dowodem.
3. IDENTITY: profil tożsamości, pełnomocnictwa, mojeID/e-dowód przez
   uprawnionego dostawcę.
4. LEGAL INTELLIGENCE: automatyczny monitoring źródeł urzędowych.
5. CONTRACT+SIGN: umowy, wersjonowanie, podpis (AutoSignly po umowie/DPA).
6. Weryfikacja integracji na prawdziwych kontach: KSeF token testowy MF,
   Stripe live, banki, SMTP, S3, Sentry, VAPID, AI DPA.
7. Staging UE, CI, prawnik, pilot.

## 7. Do przebudowy / uporządkowania

- Onboarding osoby prywatnej nadal pokazuje pola biznesowe w profilu;
  docelowo uproszczony przepływ obywatelski.
- Dashboard: widok osoby prywatnej oparty o sprawy/terminy/mailbox,
  a nie moduły księgowe.
- Dokumentacja stosu: usunąć sugerowanie Przymy/Redis/Qdrant/LangGraph
  jako działających komponentów, dopóki nie zostaną wdrożone.
- API ARCHITECT jako rola kolektywu — nadal przyszłość, nie agent.

## 8. Macierz integracji (weryfikacja 2026-12-14)

Statusy: `IMPLEMENTED_AND_VERIFIED`, `IMPLEMENTED_BUT_UNVERIFIED`,
`DOCUMENTED_NOT_IMPLEMENTED`, `ACCESS_REQUIRES_AGREEMENT`, `NO_PUBLIC_API`,
`MANUAL_WORKFLOW`, `BLOCKED`. Status dotyczy SALDO: kod + realność dostępu.

| Integracja | Status | Oficjalne API / pobieranie / wysyłka / potwierdzenia | Koszt | Wymagania / umowy / pełnomocnictwa | Test | Limity | Źródło |
| --- | --- | --- | --- | --- | --- | --- | --- |
| KSeF 2.0 | IMPLEMENTED_BUT_UNVERIFIED | API MF 2.11.0; pobieranie zakupów, wysyłka FA(3)/KOR/ZAL/ROZ, UPO | bez opłat MF | token/certyfikat podmiotu, uprawnienia w KSeF | środowisko testowe MF | limity MF per podmiot | ksef.mf.gov.pl, dokumentacja API MF |
| e-Deklaracje | MANUAL_WORKFLOW | XML generowany w SALDO; złożenie podpisem w bramce MF | bez opłat | podpis kwalifikowany/zaufany, UPL-1 dla pełnomocnika | bramka testowa MF | — | podatki.gov.pl |
| e-Urząd Skarbowy / Twój e-PIT | NO_PUBLIC_API | brak publicznego API dla podmiotów trzecich; SALDO przygotowuje dane/pismo | bez opłat | logowanie obywatela (login.gov.pl), pełnomocnictwo w e-US | brak | — | podatki.gov.pl |
| eZUS (PUE ZUS) | NO_PUBLIC_API | brak publicznego API; wnioski przez konto płatnika/ubezpieczonego | bez opłat | konto eZUS, pełnomocnictwo ZUS-PEL | brak | — | zus.pl |
| ePUAP | ACCESS_REQUIRES_AGREEMENT | skrzynka podawcza ESP/SOAP dla podmiotów publicznych i integracji po zgłoszeniu | bez opłat | rejestracja podmiotu, certyfikat, zgłoszenie integracji | środowisko testowe ePUAP | limity platformy | epuap.gov.pl |
| e-Doręczenia | ACCESS_REQUIRES_AGREEMENT | API dostawcy usługi rejestrowanego doręczenia; w SALDO dziś `blocked_no_integration` | wg dostawcy | umowa z kwalifikowanym dostawcą / operatorem wyznaczonym, adres do doręczeń | wg dostawcy | wg dostawcy | gov.pl/web/e-doreczenia |
| Poczta Polska (nadawanie/śledzenie) | ACCESS_REQUIRES_AGREEMENT | Elektroniczny Nadawca / API śledzenia po umowie; w SALDO ścieżka ręczna z dowodem | cennik PP | umowa biznesowa, konto nadawcy | wg umowy | wg umowy | poczta-polska.pl |
| mObywatel | NO_PUBLIC_API | brak API dla podmiotów komercyjnych do danych obywatela | — | — | brak | — | gov.pl/web/mobywatel |
| mojeID | ACCESS_REQUIRES_AGREEMENT | identyfikacja przez KIR/banki | wg KIR | umowa z KIR, certyfikacja | środowisko testowe KIR | wg umowy | mojeid.pl |
| e-dowód | ACCESS_REQUIRES_AGREEMENT | SDK/certyfikaty do usług publicznych | — | rejestracja usługi, certyfikaty | środowisko testowe MC | — | gov.pl/web/e-dowod |
| CEIDG | MANUAL_WORKFLOW | dane publiczne przez dane.biznes.gov.pl; wniosek o wpis ręcznie przez przedsiębiorcę | bez opłat | podpis zaufany/kwalifikowany przedsiębiorcy | — | limity API danych | biznes.gov.pl |
| KRS | DOCUMENTED_NOT_IMPLEMENTED | publiczne API odpisów MS | bez opłat | brak | produkcja publiczna | limity MS | api-krs.ms.gov.pl |
| REGON / GUS BIR | IMPLEMENTED_BUT_UNVERIFIED | SOAP BIR1.1, dane podmiotów | bez opłat | klucz API GUS | środowisko testowe GUS | limity klucza | api.stat.gov.pl |
| Biała lista VAT | IMPLEMENTED_AND_VERIFIED | REST MF, weryfikacja podatnika i rachunku; zweryfikowana żywym żądaniem w e2e (requestId) | bez opłat | brak | produkcja publiczna | limity MF | wl-api.mf.gov.pl |
| VIES | IMPLEMENTED_BUT_UNVERIFIED | SOAP KE, weryfikacja VAT UE | bez opłat | brak | środowisko testowe KE | limity KE | ec.europa.eu/taxation_customs/vies |
| CRBR | MANUAL_WORKFLOW | brak publicznego API zgłoszeń; zgłoszenie przez uprawnionego | bez opłat | reprezentant spółki, podpis | — | — | crbr.podatki.gov.pl |
| Salt Edge AIS | IMPLEMENTED_BUT_UNVERIFIED | Open Banking Gateway v6; konta/transakcje, callbacki podpisane | niepublikowana, sprzedażowa | licencja AISP własna albo Partner Programme, RSA, go-live | Fake/Sandbox, do 10 połączeń pending | wybrane endpointy 5–10 req/s, widget ≤10 sesji | docs.saltedge.com/v6 |
| Kontomatik AIS | IMPLEMENTED_BUT_UNVERIFIED | AIS API v1 (XML/JSON), widget, import; brak PIS | niepublikowana, umowa | umowa + DPA, whitelist IP, Client ID/klucz | test.api.kontomatik.com, mock KontoBank | 16 równoległych importów, Multiple Access ≤4 pobrania/dobę, token ≤180 dni | developer.kontomatik.com |
| Stripe Billing | IMPLEMENTED_BUT_UNVERIFIED | REST, Checkout/Portal, webhooki podpisane, idempotencja | Billing PAYG 0,7% wolumenu (PL), przetwarzanie osobno | konto Stripe, KYC, VAT/Tax | test mode, test clocks | 100 req/s live, 25 req/s sandbox (większość endpointów) | stripe.com/en-pl/billing/pricing, docs.stripe.com |
| Allegro REST | IMPLEMENTED_BUT_UNVERIFIED | REST JSON, OAuth2, zamówienia/oferty/stany | brak opłaty za API; prowizje marketplace | aplikacja, konto sprzedawcy, zgoda OAuth | sandbox Allegro | raportowane 9000 req/min per Client ID (źródło wtórne) | developer.allegro.pl |
| Shopify Admin | IMPLEMENTED_BUT_UNVERIFIED | GraphQL Admin (REST legacy), webhooki HMAC | plan sklepu, brak osobnej opłaty API | sklep + aplikacja, scopes/OAuth | dev store | punkty kosztu GraphQL wg planu | shopify.dev |
| WooCommerce REST | IMPLEMENTED_BUT_UNVERIFIED | REST v3 self-hosted, klucze, webhooki HMAC | wtyczka darmowa; hosting/płatności osobno | własny WP+Woo, HTTPS, klucze per sklep | własny staging | brak limitu dostawcy; limity hosta | developer.woocommerce.com |
| AutoSignly / SALDO SIGN | DOCUMENTED_NOT_IMPLEMENTED | publiczne REST API v1, webhooki HMAC; w SALDO brak kodu | PAYG netto/podpisującego: SES 0,30 zł, weryfikacja tożsamości 0,70 zł, QES 1,99 zł (progi niższe) | konto + portfel/pakiet, DPA; QES wymaga certyfikatu podpisującego | darmowe klucze sandbox | brak opublikowanego limitu API | docs.16it.eu, autosignly.eu |
| NBP API | IMPLEMENTED_AND_VERIFIED | publiczne GET, tabele A/B/C i złoto; pobierane naprawdę w e2e | bez opłat, bez klucza | HTTPS | produkcja publiczna | zapytanie ≤93 dni | api.nbp.pl |
| AI providers | IMPLEMENTED_BUT_UNVERIFIED | OpenRouter/Gemini/Groq/Mistral/Cerebras/Cloudflare za routerem, budżety, circuit breaker | wg dostawcy/modelu | klucze + DPA/ZDR przed danymi poufnymi | klucze testowe dostawców | limity dostawców | dokumentacja dostawców |
| SMTP | IMPLEMENTED_BUT_UNVERIFIED | protokół wysyłki; akceptacja SMTP ≠ doręczenie, DSN dla odbić | wg dostawcy/self-host | SPF/DKIM/DMARC, reputacja | capture lokalny w testach | wg dostawcy | RFC 5321/6409 |
| S3-compatible | IMPLEMENTED_BUT_UNVERIFIED | własny klient SigV4, checksum, presigned URL | wg dostawcy/regionu (AWS od 0,023 USD/GB-mies.) | konto chmurowe, IAM, DPA, region UE | osobny bucket testowy | presigned ≤7 dni (SigV4) | docs.aws.amazon.com |
| Sentry | IMPLEMENTED_BUT_UNVERIFIED | SDK/DSN, REST, alerty; quota 429 | Developer free, Team 29 USD/mies., Business 89 USD/mies. (nagłówkowo) | konto, DPA, region danych, scrubbing PII | osobny projekt/DSN | quota per DSN | sentry.io |

Uwagi do macierzy:

- `IMPLEMENTED_AND_VERIFIED` mają tylko integracje zweryfikowane żywym
  żądaniem do oficjalnego źródła (biała lista VAT, NBP). Reszta kodu jest
  przetestowana lokalnie/fiksturami i czeka na konta właściciela.
- AutoSignly: dokumentacja API mówi SES/AES/QES, ale strony cenowe definiują
  środkowy poziom jako „SES + weryfikacja tożsamości” i wskazują brak formy
  pisemnej. Nie wolno marketingować go jako eIDAS AES bez pisemnego
  potwierdzenia dostawcy i prawnika.
- e-Doręczenia i Poczta Polska w SALDO celowo blokują wysyłkę
  (`blocked_no_integration`) do czasu umowy; pismo jest przygotowane,
  a nadanie ręczne wymaga dowodu wpisanego przez użytkownika.

## 9. Wniosek audytu

SALDO jest szerokim, przetestowanym lokalnie systemem finansowo-księgowym
z uczciwymi stanami integracji, ale **nie jest jeszcze produktem
produkcyjnym**: brakuje stagingu, CI, kont dostawców, prawnika i pilota.
Transformacja obywatelska ma fundament (konto, sprawy, mailbox, alerty,
cennik brutto), natomiast merytoryka obywatelska i kanały urzędowe są
planem etapowym, nie gotową funkcją. Następny krok: Etap C2 (PIT osoby
prywatnej) albo odblokowanie produkcyjne — decyzja właściciela.

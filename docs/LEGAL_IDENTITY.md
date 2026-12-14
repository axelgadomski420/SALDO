# LEGAL INTELLIGENCE i IDENTITY — SALDO

Wersja: 2026-12-14. Migracja 0032. UI `/legal` i `/identity` PL/EN,
API `/api/legal-intelligence` i `/api/identity`. Cennik bez zmian:
PRIVATE 99 / JDG 149 / COMPANY 499 / FOUNDATION 499 zł brutto.

Zasady: projekt ≠ publikacja ≠ obowiązujące prawo; każda zmiana ma
źródło i daty; wpływ na profil jest deterministyczny (reguły słów
kluczowych, dopasowane terminy zapisane jako dowód); PESEL nie jest
dowodem tożsamości ani kluczem do danych; dane tylko legalnie;
integracja bez klucza/umowy ma jawny status, nigdy atrapę.

## Źródła oficjalne (zweryfikowane 2026-12-14)

| Źródło | Dostęp | Status w SALDO |
| --- | --- | --- |
| ISAP / ELI API Sejmu RP (`api.sejm.gov.pl/eli`, OpenAPI „ELI for Polish acts") | publiczne, bez klucza; akt po adresie publikacyjnym (`/acts/{address}`, np. WDU20240000123) albo ELI (`DU/2024/123` → `/acts/DU/2024/volumes/0/123`, tom 0 po 2012 r.); pola: tytuł, typ, status, `inForce`, `promulgation`, `announcementDate`, `entryIntoForce`, `validFrom`, `repealDate`, słowa kluczowe, organ wydający, powiązania | IMPLEMENTED_BUT_UNVERIFIED (adapter + parser + fixture; pobranie tylko na żądanie użytkownika) |
| Dziennik Ustaw / Monitor Polski (dziennikustaw.gov.pl) | oficjalna publikacja; metadane przez ELI | przez ELI |
| RCL legislacja (legislacja.rcl.gov.pl) | projekty aktów; brak publicznego API do rejestru SALDO | ręczne dodawanie ze źródłem https, etap `draft` |
| MF/KAS (podatki.gov.pl, mf.gov.pl), ZUS (zus.pl), GUS | komunikaty i wyjaśnienia | ręczne dodawanie ze źródłem https; REGON BIR istniejący (klucz GUS_BIR_KEY) |
| KRS otwarte API MS (`api-krs.ms.gov.pl/api/krs/OdpisAktualny/{krs}?rejestr=P\|S&format=json`, dokumentacja prs.ms.gov.pl/krs/openApi) | publiczne, bez klucza; odpis aktualny/pełny, biuletyny zmian; nazwiska i PESEL osób fizycznych pseudonimizowane w źródle | IMPLEMENTED_BUT_UNVERIFIED (reprezentacja dzial2: organ, sposób reprezentacji, zarząd, prokurenci; wcześniej podstawowy odpis w CRM) |
| CEIDG API v3 (Hurtownia Danych, dane.biznes.gov.pl/api/ceidg/v3/firmy) | bezpłatny token JWT po koncie Biznes.gov.pl i Profilu Zaufanym; statusy AKTYWNY/ZAWIESZONY/WYKRESLONY/OCZEKUJE_NA_ROZPOCZECIE_DZIALANOSCI/WYLACZNIE_W_FORMIE_SPOLKI; limit wg dokumentacji hurtowni | IMPLEMENTED_BUT_UNVERIFIED za tokenem `CEIDG_API_TOKEN`; bez tokenu jawny `not_configured` z instrukcją |
| mojeID (KIR) | umowa z KIR + akceptacja dostawców tożsamości, węzeł krajowy login.gov.pl | ACCESS_REQUIRES_AGREEMENT |
| mObywatel / mDowód | zgoda ministra ds. informatyzacji na usługę w aplikacji albo certyfikowany integrator; mDowód działa twarzą w twarz, nie zdalnie | ACCESS_REQUIRES_AGREEMENT |
| e-dowód (warstwa elektroniczna) | strona ufająca przez węzeł krajowy za zgodą ministra, testy integracyjne i warunki bezpieczeństwa | ACCESS_REQUIRES_AGREEMENT |

## LEGAL INTELLIGENCE

- Rejestr `legal_acts` per organizacja: ELI/adres publikacyjny,
  tytuł, typ, status źródła, etap (`draft`,
  `published-not-in-force`, `in-force`, `repealed`, `unknown`),
  daty ogłoszenia/publikacji/wejścia w życie/obowiązywania/uchylenia,
  słowa kluczowe, źródło https. Etap liczony deterministycznie z pól
  ELI i daty; projekt ręczny nie może mieć daty wejścia w życie
  (walidacja odrzuca), więc nigdy nie udaje obowiązującego prawa.
- Wpływ `legal_act_impacts`: reguły słów kluczowych per profil
  PRIVATE/JDG/COMPANY/FOUNDATION (`src/domain/legal-intelligence.ts`),
  dopasowane terminy i uzasadnienie zapisane jako dowód. Brak
  dopasowania = brak twierdzonego wpływu.
- Zadania `legal_tasks`: alerty 90/30/7/0 dni przed wejściem w życie
  (nigdy dla projektów i aktów uchylonych), deduplikacja, oznaczanie
  wykonania. Agent LEGAL dostaje akty wpływające na profil organizacji
  i zgłasza ustalenia `legal-act-entry-upcoming` z dowodem `legal-act`.
- Przepisy przejściowe potwierdza człowiek (`confirm-transitional`
  z opisem ze źródła); ELI API ich nie rozstrzyga i SALDO tego nie
  zgaduje. Briefing: liczby projektów/opublikowanych/obowiązujących,
  wpływ na profil, otwarte zadania, najbliższe wejście w życie.
- Ręczne zmiany MF/ZUS/RCL wymagają źródła https i etapu; informacja,
  nie porada prawna (LEGAL_DISCLAIMER).

## IDENTITY

- `identity_profiles` (osoba/organizacja): dane, adresy (JSON),
  identyfikatory; PESEL wyłącznie szyfrowany AES-256-GCM
  (`SALDO_IDENTITY_KEY`, awaryjnie HR/AUTH_SECRET_KEY), maskowany i
  hashowany HMAC — bez klucza zapis PESEL jest odrzucany (503), nigdy
  jawny. Źródło, metoda i data weryfikacji, dokument dowodowy
  (Evidence ID przez `documents`).
- Reprezentacja spółki/fundacji z KRS: migawki
  `representation_snapshots` (organ, sposób reprezentacji, skład
  zarządu z funkcjami i zawieszeniem, prokurenci, data odpisu,
  rejestr P/S z fallbackiem). Nazwiska pseudonimizowane w źródle są
  zapisywane jak opublikowano i oznaczone `namesMaskedBySource`.
- CEIDG: status działalności po NIP za tokenem; bez tokenu jawny
  `not_configured`. REGON BIR działa jak wcześniej w CRM/onboardingu.
- Pełnomocnictwa `powers_of_attorney`: mocodawca, pełnomocnik, zakres
  (opis + kody), ważność od/do, odwołanie, dokument/Evidence ID.
  `poa-check`: wygasłe/odwołane/jeszcze nieważne pełnomocnictwo
  blokuje powoływanie się na nie z jawnym powodem.
- Weryfikacja kontrahenta (CRM) rozszerzona: KRS zwraca też
  reprezentację w dowodzie weryfikacji; nowe źródło `ceidg` zapisuje
  status działalności (albo `not_configured` bez tokenu) jako dowód
  append-only.
- Uprawnienia: `identity:read` (właściciel/admin/księgowy/viewer/
  agent), `identity:manage` (właściciel/admin); LEGAL jak wcześniej
  `legal:read/manage`. Audyt każdej zmiany.

## Konfiguracja

- `CEIDG_API_TOKEN` — token Hurtowni Danych CEIDG (opcjonalny).
- `SALDO_IDENTITY_KEY` — 32 bajty base64 do szyfrowania PESEL
  (opcjonalny, jeśli ustawiono HR/AUTH_SECRET_KEY).
- `SALDO_ELI_API_URL`, `SALDO_KRS_API_URL`, `SALDO_CEIDG_API_URL` —
  nadpisanie baz (testy/staging).
- `SALDO_LEGAL_FIXTURE_FILE` + `SALDO_ALLOW_FIXTURES=1` — tylko testy, nigdy przy `SALDO_ENV=production`; fixture o
  kształcie dokumentacji (`tests/fixtures/legal-identity-fixture.json`),
  odpowiedzi oznaczane `fixture=true`.

## Ograniczenia (uczciwie)

- Adaptery ELI/KRS/CEIDG nie były w tym przyroście wywołane na żywo
  z produkcji; parsery zweryfikowano na fixture o kształcie z
  oficjalnej dokumentacji. Pierwsze pobranie na stagingu potwierdzi
  zgodność pól.
- Klasyfikacja wpływu to reguły słów kluczowych, nie analiza prawna:
  może pominąć akt o nietypowym tytule; rejestr pokazuje dowody
  dopasowania, a człowiek może dodać zmianę ręcznie.
- KRS otwarte API nie pozwala nazwać osób (pseudonimizacja) — do
  weryfikacji tożsamości reprezentanta potrzebny jest dokument albo
  usługa identyfikacji po umowie.

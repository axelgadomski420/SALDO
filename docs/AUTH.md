# Uwierzytelnianie i członkowie organizacji (P0-5)

Dokończenie auth przed pierwszym płacącym klientem: enrollment MFA
z kodami odzyskiwania, weryfikacja adresu email, reset hasła, zaproszenia
i zarządzanie członkami, sesje z metadanymi i limitem bezczynności.
Migracja: `db/migrations/0004_auth_completion.sql`. Ekrany:
`/settings/security`, `/settings/members`, `/verify-email`,
`/reset-password`, `/accept-invite`.

## Zasady wspólne

- **Tokeny jednorazowe** (weryfikacja 24 h, reset hasła 1 h, zaproszenie
  7 dni) istnieją w bazie wyłącznie jako hash SHA-256 (`auth_tokens`).
  Jawna wartość jest tylko w linku email. Wydanie nowego tokenu odwołuje
  poprzednie dla tej samej tożsamości; zużycie jest atomowe w transakcji.
- **Email** idzie przez istniejącą konfigurację SMTP (`SMTP_*`), tę samą
  co Daily Briefing. Bez SMTP status dostawy to jawnie `not_configured` —
  system nie udaje, że link został wysłany. Linki z tokenami nigdy nie są
  logowane. Adres bazowy linków: `APP_BASE_URL`, inaczej origin żądania.
- **Tryb testowy poczty**: `SALDO_EMAIL_TEST_CAPTURE_FILE` dopisuje
  wiadomości jako JSON Lines do lokalnego pliku, żeby e2e mógł podążyć za
  linkiem. W produkcji (`NODE_ENV=production`) zmienna jest ignorowana —
  plik z żywymi tokenami byłby wyciekiem.
- **Audyt**: zdarzenia konta lądują w `auth_audit_events` (bez tokenów,
  kodów i haseł w szczegółach), a zdarzenia organizacyjne dodatkowo
  w łańcuchu audytu organizacji (`member.invited`,
  `member.invitation_accepted`, `member.role_changed`, `member.removed`,
  `organization.auth_settings_updated`).
- Endpointy wrażliwe mają rate limiting (middleware): ponowna wysyłka
  weryfikacji per sesja, potwierdzenia tokenów per IP, operacje MFA
  i zmiana hasła per sesja, reset hasła per IP i per konto.

## MFA (TOTP + kody odzyskiwania)

- Enrollment jest dwufazowy i wymaga hasła konta (przy ponownej
  konfiguracji także bieżącego kodu). Sekret pending jest szyfrowany
  AES-256-GCM (`AUTH_SECRET_KEY`), ważny 15 minut i nie zastępuje
  aktywnego sekretu do czasu potwierdzenia kodem z aplikacji.
- Kod QR generuje lokalnie biblioteka `qrcode` na serwerze — URI
  `otpauth://` zawiera sekret i nigdy nie trafia do zewnętrznego serwisu
  QR. Obok QR pokazywany jest kod do wpisania ręcznego.
- Po potwierdzeniu powstaje 10 jednorazowych kodów odzyskiwania,
  pokazywanych jeden raz; w bazie są tylko ich hashe. Użycie kodu przy
  logowaniu zużywa go atomowo i zapisuje audyt `mfa.recovery_code_used`.
- Weryfikacja TOTP zapisuje ostatni przyjęty licznik kroku czasu, więc
  ten sam kod nie zadziała drugi raz w oknie tolerancji zegara (replay).
- Wyłączenie MFA i regeneracja kodów wymagają hasła + kodu. Włączenie,
  wyłączenie i zmiana hasła wylogowują pozostałe sesje.
- **Polityka organizacji**: właściciel/administrator może wymagać MFA dla
  ról uprzywilejowanych (owner/admin) z okresem łaski 0–90 dni liczonym
  od włączenia polityki albo dołączenia członka (późniejsze z nich).
  Po terminie dostęp do danych organizacji zwraca 403
  `mfaEnrollmentRequired`; ustawienia bezpieczeństwa i członków pozostają
  dostępne, żeby właściciel mógł włączyć MFA albo zmienić politykę.
  Wyłączenie MFA jest blokowane, gdy organizacja go wymaga.

## Weryfikacja email

Rejestracja wysyła link weryfikacyjny (status dostawy w odpowiedzi);
ponowna wysyłka z `/settings/security` ma rate limit. Status widać
w profilu (`/api/auth/me`, ekran bezpieczeństwa). Organizacja może
wymagać zweryfikowanego adresu dla ról uprzywilejowanych — wtedy
zaproszenie na taką rolę przyjmie tylko zweryfikowane konto (konto
tworzone z linku zaproszenia startuje jako zweryfikowane, bo link dowodzi
kontroli skrzynki), a awans na rolę uprzywilejowaną jest blokowany do
czasu weryfikacji.

## Reset i zmiana hasła

- Żądanie resetu odpowiada zawsze identycznie (202 + ten sam komunikat),
  niezależnie od istnienia konta i konfiguracji SMTP — anty-enumeracja.
  Token powstaje tylko dla istniejącego konta przy skonfigurowanej
  dostawie.
- Potwierdzenie resetu ustawia nowe hasło (polityka: min. 12 znaków,
  litera i cyfra), unieważnia **wszystkie** sesje i wysyła powiadomienie
  o zmianie.
- Zmiana hasła po zalogowaniu wymaga bieżącego hasła i wylogowuje
  pozostałe sesje.

## Zaproszenia i członkowie

- Owner/admin zaprasza adres email z rolą admin/accountant/viewer/agent.
  **Zaproszenie nigdy nie nadaje roli właściciela**; rolę właściciela może
  nadać tylko właściciel przez zmianę roli istniejącego członka.
- Akceptacja: zalogowany na zaproszony adres dołącza od razu; istniejące
  konto bez zalogowania dostaje odmowę z instrukcją (token zostaje ważny);
  brak konta tworzy konto (email zweryfikowany linkiem) i sesję.
- Lista członków pokazuje rolę, status MFA i weryfikacji; zmiana roli
  i usunięcie są audytowane. Administrator nie rusza właściciela, własnej
  roli nie zmienisz, a ostatniego właściciela nie da się usunąć ani
  zdegradować. Zaproszenie można odwołać; ponowne zaproszenie tego samego
  adresu odwołuje poprzedni link.
- **Limit miejsc** to mechanizm (`seat_limit`, null = bez limitu;
  oczekujące zaproszenia rezerwują miejsce). Wartość limitu dla pakietu
  jest decyzją właściciela produktu — kod jej nie wymyśla.

## Sesje

Sesja trwa maks. 30 dni, token w bazie tylko jako hash. Lista sesji
(`/settings/security`) pokazuje urządzenie (user-agent), IP (tylko za
zaufanym proxy, `TRUST_PROXY=true` — inaczej uczciwie nieznane) i ostatnią
aktywność; można wylogować pojedynczą sesję albo wszystkie poza bieżącą.
Limit bezczynności: ustawienie użytkownika (15 min – 7 dni) albo
`SESSION_IDLE_TIMEOUT_MINUTES` w środowisku; domyślnie wyłączony.

## Zmienne środowiskowe

| Zmienna | Znaczenie |
| --- | --- |
| `AUTH_SECRET_KEY` | 32 bajty base64; szyfrowanie sekretów TOTP (wymagane do MFA) |
| `SMTP_HOST/PORT/USER/PASS/FROM/SECURE` | dostawa emaili auth i briefingu |
| `APP_BASE_URL` | publiczny adres aplikacji do linków email |
| `SESSION_IDLE_TIMEOUT_MINUTES` | domyślny limit bezczynności sesji |
| `SALDO_EMAIL_TEST_CAPTURE_FILE` | tylko testy: plik przechwytujący pocztę |

# SALDO — centrum pomocy, centrum RODO i ciasteczka (w aplikacji)

Przyrost na prośbę właściciela: instrukcja użytkowania ma być **w aplikacji**
(a nie tylko jako zewnętrzny plik HTML), a razem z nią zarządzanie RODO
i ciasteczkami w aplikacji. Migracja 0043, domeny `src/domain/help.ts`
i `src/domain/cookies.ts`.

## Centrum pomocy `/help`

- Instrukcja krok po kroku pogrupowana zadaniami w 6 działach: start
  (konto, onboarding, Centrum dowodzenia), dokumenty i faktury,
  księgowość i podatki, sprawy/umowy/podpis, powiadomienia/bezpieczeństwo/
  dane oraz PWA.
- 12 zadań, każde: opis, numerowane kroki PL/EN, link „Otwórz ten ekran”
  oraz — tam, gdzie istnieje — zrzut ekranu z przewodnika
  (`public/guide/`, konto demonstracyjne „Anna Przykładowa”, dane wyraźnie
  oznaczone jako przykładowe w podpisie zrzutu).
- Rozdział PWA: instalacja na Androidzie (Chrome ⋮ → Zainstaluj aplikację),
  iPhonie (Safari → Udostępnij → Do ekranu początkowego) i komputerze
  (ikona instalacji w pasku adresu), zgoda na push, aktualizacja
  (propozycja odświeżenia, nigdy wymuszone przeładowanie) i odinstalowanie.
  Menu systemowe telefonu opisane tekstowo — to ekrany systemu, nie aplikacji.
- Wyszukiwarka pomocy: serwerowa (`/help?q=`), bez JavaScriptu, dopasowanie
  bez znaków diakrytycznych w tytule/opisie/krokach/słowach kluczowych PL+EN.
- Linki kontekstowe „Jak to zrobić? Instrukcja krok po kroku” na ekranach:
  faktury, dokumenty, Centrum dowodzenia, briefing, sprawy, umowy, podatki,
  księgowość, bezpieczeństwo — każdy prowadzi do kotwicy właściwego zadania
  (`HELP_LINKS_BY_SCREEN` w domenie). Link do pomocy także w nawigacji
  strony głównej i w globalnej stopce.

## Ciasteczka — rejestr zgodny z kodem, nie z deklaracjami

Audyt rzeczywistego użycia (`saldo_session` w `src/server/http.ts`,
`saldo_locale` w `src/app/api/settings/locale/route.ts`, `saldo_theme`
w ustawieniach aplikacji, `saldo-install-dismissed` w PwaClient) wykazał:

| Nazwa | Kategoria | Cel | Okres |
|---|---|---|---|
| `saldo_session` | niezbędna | sesja logowania (httpOnly) | 30 dni |
| `saldo-cookie-consent` | niezbędna | zapis decyzji o kategoriach (localStorage) | do zmiany decyzji |
| `saldo_locale` | funkcjonalna | język interfejsu | 12 mies. |
| `saldo_theme` | funkcjonalna | motyw wyglądu | 12 mies. |
| `saldo-install-dismissed` | funkcjonalna | odrzucenie propozycji instalacji PWA (localStorage) | do wyczyszczenia przeglądarki |

**SALDO nie ładuje żadnych skryptów analitycznych ani marketingowych**
i nie ustawia takich ciasteczek. Kategorie analityczna i marketingowa
istnieją w modelu zgody wyłącznie jako bramka na przyszłość:
`optionalScriptsAllowed()` zwraca zgodę tylko po świadomym opt-in dla
bieżącej wersji polityki — przed zgodą nie ładuje się nic opcjonalnego.

- Baner przy pierwszej wizycie (i po zmianie wersji polityki cookies):
  „Akceptuję wszystkie” / „Tylko niezbędne” / „Wybieram sam” (checkboxy
  kategorii z uczciwym opisem, że analityka/marketing niczego dziś nie
  włączają). Decyzja zapisywana w przeglądarce (localStorage) z wersją
  polityki i datą; u zalogowanego użytkownika także na serwerze
  (tabela `cookie_consent_records`, migracja 0043).
- Zmiana w każdej chwili: sekcja „Ciasteczka” w `/settings/privacy`
  (panel wyboru + rejestr ciasteczek) oraz przycisk „Ustawienia ciasteczek”
  w globalnej stopce (otwiera panel zgody). Wycofanie kategorii
  funkcjonalnej usuwa `saldo_locale`, `saldo_theme`
  i `saldo-install-dismissed`.
- Polityka cookies (`/legal/cookies`, `docs/legal/cookies.md`) zaktualizowana
  do rzeczywistego rejestru — wcześniej deklarowała wyłącznie cookie sesji.
  Nadal szkic do weryfikacji prawnika.

## Centrum RODO `/settings/privacy` — rozbudowa

Oprócz istniejących eksportu/usuwania/zgód/podprocesorów/retencji:

- **Twoje dane i sprostowanie** (art. 16): podgląd e-maila konta
  (identyfikator logowania — zmiana tylko procedurą z potwierdzeniem
  własności) i formularz korekty imienia i nazwiska
  (`PATCH /api/privacy/profile`, audyt `profile.rectified`).
- **Kontakt w sprawach prywatności**: administrator i inspektor ochrony
  danych z konfiguracji operatora (`PRIVACY_ADMIN_NAME/EMAIL`,
  `PRIVACY_DPO_NAME/EMAIL` w `.env.example`). Brak konfiguracji = jawny
  placeholder „do uzupełnienia przez właściciela”; IOD jest „powołany”
  tylko, gdy właściciel poda jego dane — SALDO nie wymyśla kontaktu.
- **Historia zgód**: pełna historia decyzji o dokumentach prawnych
  (`consent_records`) i o ciasteczkach (`cookie_consent_records`)
  z wersją, decyzją, źródłem i datą oraz **eksport CSV**
  (`GET /api/privacy/cookie-consents?format=csv`, obie historie w jednym
  pliku, polski CSV z BOM).
- Eksport pakietu danych użytkownika zawiera `data/cookie-consents.json`;
  purge konta usuwa wpisy `cookie_consent_records`.

## Testy

- `tests/help-cookies.test.ts` (10 testów): rejestr ciasteczek zgodny
  z rzeczywistym użyciem w kodzie, kategorie analityczne/marketingowe
  uczciwie nieużywane, round-trip zapisu decyzji i bramka wersji,
  zakaz ładowania skryptów przed zgodą, czyszczenie po wycofaniu
  funkcjonalnych, konfiguracja operatora bez wymyślania, kompletność
  pomocy (zadania dwujęzyczne, zrzuty istnieją), wyszukiwarka,
  linki kontekstowe.
- E2E (+7 kroków, łącznie PASS 336 w harnessie bez fixture Stripe/CRM):
  strona pomocy i wyszukiwarka, decyzja z banera „tylko niezbędne”,
  zmiana w ustawieniach, anonimowa decyzja tylko w przeglądarce (401),
  przegląd prywatności z historią i kontaktem operatora, sprostowanie,
  eksport CSV historii zgód.
- `npm test` 679 zaliczonych / 0 błędów (19 pominiętych services-db bez
  bazy), typecheck czysty, build OK, a11y 63 strony bez naruszeń.

## Przegląd kompletności 2026-12-14 (po wdrożeniu) i poprawki

Przegląd przyrostu z dowodami w kodzie; wdrożone poprawki:

- **Zrzuty ekranu /help działają z czystego klona.** 15 PNG
  z `public/guide/` nie przeszło kanałem snapshotu (tylko pliki
  tekstowe). Generator `scripts/generate-guide-images.mjs` (sharp,
  WebP szer. 900, q55) tworzy moduły TS z data URI w `src/guide-images/`
  (~552 KB łącznie); `/help` renderuje osadzone obrazy, PNG zostają
  lokalnie jako oryginały. Test pilnuje, że każdy zrzut zadania ma
  osadzony odpowiednik.
- **Pokrycie pomocy rozszerzone.** Brakowało zadań i linków
  kontekstowych dla bankowości, kadr/płac, raportów, projektów,
  budżetu domowego i NGO — dodana sekcja „Codzienna praca”
  (6 zadań, na razie bez zrzutów) oraz `HelpLink` na tych ekranach
  i dodatkowo na onboardingu i `/settings/privacy`, które mapa
  pomocy obejmowała bez renderowanego linku. Test sprawdza zgodność
  mapy z faktycznie renderowanymi linkami.
- **Wersja instrukcji i druk.** `/help` pokazuje wersję instrukcji
  (`HELP_GUIDE_VERSION`) i datę aktualizacji, każde zadanie ma
  kotwicę `#id` z linkiem, przycisk „Drukuj instrukcję” i reguły
  `@media print` ukrywają baner/stopkę/nawigację.
- **Baner cookies — WCAG.** Baner jest teraz `role="dialog"`
  z `aria-labelledby/describedby`, po pokazaniu fokus przechodzi na
  nagłówek; Esc wychodzi z widoku wyboru kategorii albo zamyka baner
  ponownie otwarty z ustawień (gdy decyzja już istnieje). Esc nigdy
  nie zamyka pierwszego, nierozstrzygniętego banera — zgoda ma być
  wyborem, nie zniknięciem. Zasoby zewnętrzne: audyt kodu potwierdził
  brak fontów/skryptów/osadzeń zewnętrznych ładowanych przed zgodą
  (jedyne googleapis to serwerowy endpoint AI, nie zasób strony).
  Decyzja cookies jest per urządzenie/przeglądarka (localStorage);
  serwer zapisuje dodatkowo historię per zalogowane konto — zmiana
  użytkownika na tym samym urządzeniu nie kasuje decyzji urządzenia,
  co jest zgodne z modelem zgody na urządzenie; opis w rejestrze.
- **Rejestr żądań RODO (migracja 0044).** Prawa ograniczenia
  przetwarzania, sprzeciwu i wycofania zgody istniały tylko jako
  opis. Teraz każde prawo (dostęp, sprostowanie, usunięcie,
  ograniczenie, przenoszenie, sprzeciw, wycofanie zgody) ma składalne
  żądanie: `privacy_requests` ze statusem i terminem odpowiedzi
  30 dni od wpływu (art. 12 RODO, liczony w domenie), API
  `GET/POST /api/privacy/requests`, sekcja „Żądania RODO”
  w `/settings/privacy`, wpis w przeglądzie prywatności i eksport
  `data/privacy-requests.json` w pakiecie użytkownika.
- **`EXPECTED_MIGRATION_VERSION` było nieaktualne** (41 przy
  migracji 0043) — health check mógł nie zgłosić rozjazdu schematu;
  zaktualizowane do 44.

Weryfikacja przeglądu: `npm test` 682 zaliczone / 0 błędów
(19 services-db pominiętych bez bazy; z bazą 19/19), typecheck
czysty, build OK, a11y 63 strony bez naruszeń, e2e PASS 338 kroków
(+2: wersja instrukcji, rejestr żądań RODO z terminem 30 dni).

## Ograniczenia

- Baner jest komponentem klienckim (decyzja żyje w przeglądarce);
  weryfikacja zachowania banera w prawdziwej przeglądarce (pokazuje się
  raz, po decyzji znika) pozostaje do smoke testu na stagingu — e2e
  pokrywa warstwę API i zapis decyzji.
- Dokumenty prawne nadal są szkicami do akceptacji prawnika; dane
  administratora/IOD uzupełnia właściciel przez zmienne środowiskowe.

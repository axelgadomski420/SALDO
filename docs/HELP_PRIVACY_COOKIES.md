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

## Ograniczenia

- Baner jest komponentem klienckim (decyzja żyje w przeglądarce);
  weryfikacja zachowania banera w prawdziwej przeglądarce (pokazuje się
  raz, po decyzji znika) pozostaje do smoke testu na stagingu — e2e
  pokrywa warstwę API i zapis decyzji.
- Dokumenty prawne nadal są szkicami do akceptacji prawnika; dane
  administratora/IOD uzupełnia właściciel przez zmienne środowiskowe.

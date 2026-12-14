# SALDO COMMAND CENTER — Etap B (MASTER BUILD PROMPT 3.0)

Wersja: 2026-12-14. Migracja: `0030_command_center.sql`.
Kod: `src/domain/command.ts`, `src/server/command/service.ts`,
`src/app/api/command/route.ts`, `src/app/command/page.tsx`.

## Zasada

COMMAND CENTER jest głównym ekranem po zalogowaniu (przekierowanie
z `/` dla użytkownika z organizacją; landing publiczny zostaje dla
anonimowych). Rozmowa z SALDO nie wykonuje niczego: polecenie
tekstowe albo dokument daje deterministyczne rozpoznanie intencji i
instytucji z dowodami (słowa kluczowe + klasyfikacja dokumentu z
modułu spraw) i tworzy **sugestię oczekującą zgody**. Dopiero
zatwierdzenie człowieka tworzy sprawę albo zadanie; wykryta data
staje się terminem `predicted` do potwierdzenia, nigdy ustawowym.
Wyjaśnienie AI nie jest częścią rozpoznania (`aiVerified: false`).

## Co agreguje

Wyłącznie prawdziwe kolejki i dane organizacji:

- kolejka zatwierdzeń: propozycje COMMAND CENTER, operacje PCAFE
  (`awaiting_approval`/`needs_reconciliation`/`blocked`), propozycje
  dekretacji, dopasowania bankowe, propozycje uczenia i reguł;
- ostatnie operacje PCAFE i OPERATOR ze stanami: sugestia /
  przygotowane / oczekuje zgody / w toku / potwierdzone / błąd /
  wymaga Twojej decyzji;
- aktywne sprawy, zadania (własne + kroki spraw), terminy typowane,
  dokumenty do przeglądu (ekstrakcja), ustalenia agentów, historia
  uruchomień agentów;
- prognoza płynności Digital Twin (scenariusz bazowy, Grant
  Firewall: środki ograniczone osobno; brak salda = jawny brak).

## Dashboardy profili

Jeden design system, cztery profile z licznikami z prawdziwych
danych i pustymi stanami z konkretnym następnym krokiem (zero demo):

- PRIVATE: sprawy, PIT, ZUS, terminy, budżet/płynność;
- JDG: twin/płynność, podatki/JPK, należności, faktury/KSeF, sprawy;
- COMPANY: księgi/dekretacja, CIT, obowiązki zarządu, kadry/płace,
  sprawozdania;
- FOUNDATION: granty, Grant Firewall, księgowość, sprawozdawczość,
  sprawy.

Przełącznik profili zapisuje aktywny profil użytkownika
(`user_active_organization`); dostęp do cudzej organizacji to 404
jak dla nieistniejącej — dane profili są izolowane tenant boundary.

## Poziomy autonomii i kill switch

LEVEL 0 OBSERVE, 1 ADVISE, 2 PREPARE (domyślny), 3 APPROVAL,
4 DELEGATED EXECUTION, 5 MONITOR & OPTIMIZE — każdy z opisem
konsekwencji w UI. Bramka `autonomyGate`: kill switch
(`autonomy_settings.enabled = false`, domyślnie) blokuje wszystko
poza obserwacją niezależnie od poziomu; wykonanie delegowane
wymaga dodatkowo aktywnego mandatu — sam poziom nie nadaje praw.
Z COMMAND CENTER: włączenie/wyłączenie kill switcha, zmiana
poziomu, odwołanie mandatu (anuluje operacje w toku i zwalnia
rezerwacje limitów, jak w module autonomii). LEVEL 0/1 blokuje
przygotowanie propozycji z rozmowy.

## Centrum powiadomień

Sygnały z prawdziwych danych: terminy spraw (≤7 dni, przeterminowane
= krytyczne), krytyczne ustalenia agentów, kolejka zatwierdzeń.
Deduplikacja kluczem, cooldown per użytkownik, cisza nocna
Europe/Warsaw (krytyczne zawsze w aplikacji), minimalny priorytet,
preferencje kanałów in-app/e-mail/push. Dostawa zapisywana uczciwie
per kanał: `delivered` tylko po rzeczywistej wysyłce SMTP/push,
`not_configured` bez konfiguracji, `quiet_hours` przy odroczeniu,
`skipped_preference` przy wyłączonym kanale. **SMS JustSend**
(Etap D, docs/SIGN_SMS.md) dostarcza tylko przy konfiguracji
i zgodzie użytkownika z numerem telefonu; bez konfiguracji status
kanału to `not_configured`, bez zgody `skipped_no_consent`,
a doręczenie potwierdza postback dostawcy.

## Uprawnienia i RODO

`command:read` (wszyscy członkowie, agent tylko odczyt),
`command:manage` (owner/admin/accountant). Eksport RODO obejmuje
propozycje, zadania i powiadomienia; purge usuwa je wraz z
preferencjami i aktywnym profilem. Każda decyzja ma ślad audytowy.

## Ograniczenia

- Rozpoznanie intencji jest regułowe (PL); niskie dopasowanie daje
  uczciwie niską pewność i sprawę „do wyjaśnienia”, nie zgadywanie.
- Powiadomienia generuje akcja odświeżenia (i przyszły scheduler);
  e-mail/push wymagają konfiguracji SMTP/VAPID właściciela.
- Dashboardy pokazują liczniki i następny krok; szczegóły żyją w
  modułach docelowych, COMMAND CENTER ich nie duplikuje.

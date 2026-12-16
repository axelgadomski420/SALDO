# PROGRESS — SALDO: prawdziwa przebudowa powierzchni (nie skórka)

Start: 2026-12-16 ~13:35 CET. Werdykt właściciela o AETHER: „tylko kolor
zmieniony" — poprzedni przyrost był warstwą CSS na starym układzie.
Ten przyrost zmienia STRUKTURĘ powierzchni. Logika, API, cennik i reguły
podatkowe NIETKNIĘTE. Nie wchodzę w src/domain/filings/** (paczka P1)
ani w cudze niezacommitowane zmiany spoza warstwy frontowej
(globals.css +1948 linii cudzej pracy — NIE edytuję; nowe style idą
do osobnego pliku, wzorem aether.css).

## Kroki
- [x] Rozpoznanie: /home = stos paneli .panel (org / fokus dnia / czat /
      „Więcej"); nawigacja = ProfileBar (kontekst) + własne topbary stron;
      CommandPalette istnieje globalnie w layout.
- [x] Testy pinujące: identity.test.ts wymaga ProfileBar z
      data-identity + ContextNotice → ProfileBar ZOSTAJE jako pasek
      kontekstu wewnątrz AppNav (plik nietknięty). Słowniki i18n:
      nowe frazy dopisane do i18n-phrases-ui.ts + -en.ts (8 fraz).
- [x] Lokalny stack: wrangler dev + lokalne D1 (migracje 0001/0002),
      konto testowe przez API, zrzuty Playwright (headless shell).
      Zrzuty PRZED: shots-surface/before-home-{desktop,mobile}.png —
      obejrzane: pasek profilu + topbar strony + trzy szklane panele
      w stosie (org+linia / fokus / czat jako pudełko).
- [x] Implementacja: AppNav.tsx (serwer: ProfileBar + etykiety) +
      AppNavClient.tsx (5 kierunków, szukajka → paleta, menu Więcej
      z pełną listą modułów) w layout zamiast samego ProfileBar;
      /home przebudowane na strumień (nagłówek kontekstu, karta
      decyzji dnia z pieczęcią, 4 karty funkcji, wątek rozmowy,
      composer-dock sticky u dołu); style w nowym surface.css
      (globals.css nietknięty); deep linki i API bez zmian.
- [x] Typecheck czysty; pełna suita: 1090 testów, 1021 pass,
      0 fail, 69 skipped (zastane pominięcia).
- [ ] Zrzuty PO + porównanie PRZED/PO obejrzane.
- [ ] Deploy drogą konektora (drzewo saldo-deploy) + weryfikacja na żywo.
- [ ] Jeden push, długi opis, tylko pliki tego przyrostu.

## Stan wznowienia
Krok bieżący: inwentaryzacja testów i lokalny stack do zrzutów.
Następny krok: zrzuty PRZED na lokalnym buildzie bieżącego drzewa.
Znane blokady: deploy P1 może iść równolegle tym samym drzewem
saldo-deploy i tabelami stagingu D1 — przed stagingiem sprawdzić
stan PROGRESS.md drzewa deploya; kolizję raportować, nie rozwiązywać.

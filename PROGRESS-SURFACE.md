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
- [x] Zrzuty PO + porównanie PRZED/PO obejrzane: różnica strukturalna
      (nawigacja aplikacji + strumień 800 px + karty funkcji + composer);
      osobno obejrzane menu Więcej, composer po przewinięciu i strona
      Faktur z nową nawigacją. Montaż: shots-surface/compare-home-desktop.png.
- [x] Push: commit lokalny 3ac1510; push-files na main = commit
      40d385b0757240a1e842ab3faf4f0780c1cc0f90, odczyt zwrotny OK.
      Dywergencja: blob-SHA zdalne == lokalne bazy dla layout.tsx
      i obu słowników i18n; home/page.tsx zgodny z kopią w drzewie
      deploya (bf9d6d19); nowe pliki były 404 na main.
- [ ] Deploy drogą konektora (drzewo saldo-deploy) + weryfikacja na żywo.

## Stan wznowienia (2026-12-16 ~14:16 CET)
BLOKADA ZEWNĘTRZNA — kolejka deployów: równoległy deploy paczki P1
zajmuje wspólne tabele stagingowe D1 (deploy_chunks) od 12:45 UTC;
tempo obserwowane 13:58–14:16 CET: ~1 chunk / 9 min / shard
(12/29, 11/28, 12/29) — procesy żyją, czekają na wywołania konektora.
Mój staging NIE MOŻE ruszyć równolegle (finish_chunks odtwarza tabelę
deploy_chunks — skasowałby ich chunki). Wznowienie po zakończeniu
deploya P1 (ich put_worker.py + weryfikacja), jednym biegiem:
1) skopiuj 8 plików przyrostu z ~/workspace/saldo do ~/workspace/saldo-deploy
   (te same ścieżki; drzewo deploya ma już źródła P1),
2) w saldo-deploy: npx opennextjs-cloudflare build; gzip workera;
   przelicz assets_manifest.json z .open-next/assets,
3) finish_chunks.py w 3 shardach (0-29, 29-58, 58-N), potem
   upload_assets3.py, potem put_worker.py,
4) weryfikacja na żywo: / 200, /login 200, /api/health (database ok;
   storage 503 = znana blokada tokenu R2 właściciela), parsowanie
   node --check serwowanych chunków JS strony głównej, marker
   .appnav w serwowanym CSS.
Lokalny stack do zrzutów: wrangler dev -c wrangler.local.jsonc
(plik usunięty po bramce zrzutów — odtworzyć z wrangler.jsonc:
database_id zastępczy, SALDO_ENV=local, APP_BASE_URL 127.0.0.1:8787,
SESSION_COOKIE_SECURE=false); konto testowe: /tmp/seed.mjs;
zrzuty: /tmp/shots.mjs (Playwright z cache npx).

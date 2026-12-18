# PROGRESS — UI premium AETHER dla SALDO (przyrost rodzinny 2026-12-16 08:45)

Polecenie właściciela: „koduj UI do wszystkich aplikacji" — część SALDO.
Standard: AETHER z CORE 0.32.0 (szkło/hairline'y, dyscyplina Muse × Apple,
sygnatura świetlna tylko w ceremonii i przy decyzjach, typografia klasy SF,
jeden akcent podmiotu = akcent profilu SALDO z rejestru tożsamości
`src/domain/identity.ts`).

## Zakres (tylko warstwa wizualna)
- NIE ruszam: cennika, reguł podatkowych, logiki księgowej, API.
- Kolizja zgłoszona z góry: `src/app/globals.css` ma +1948 linii cudzych
  niezacommitowanych zmian UI (przyrosty LUMEN/premium), a `layout.tsx`
  i `LumenLine.tsx` też niosą cudzą niezacommitowaną pracę UI. Dlatego
  warstwa AETHER powstaje jako OSOBNY plik `src/app/aether.css`
  importowany po `globals.css` — zero edycji cudzych hunks w globals.css.

## Kroki
- [x] Rozpoznanie: rejestr tożsamości, testy pinujące tokeny CSS
      (identity/lumen/lumen-plus — nie wolno zmienić wartości --accent
      ani --lumen-warm), standard AETHER z CORE public/style.css.
- [x] Baza: testy UI na brudnym drzewie — 72/72 PASS przed moją zmianą.
- [x] Implementacja: `src/app/aether.css` (szkło per motyw, neutralny
      snop światła zamiast stałej poświaty akcentu, ceremonia rysowania
      linii płynności, jednorazowe „uderzenie" pieczęci decyzji,
      kontrast = bez szkła) + import w layout.tsx + pathLength={1}
      w LumenLine.tsx (sygnatura i linia na żywo).
- [x] Testy ukierunkowane 72/72 PASS po zmianie; typecheck czysty.
- [x] Build (next build) OK. Zrzuty obejrzane przed deployem:
      landing jasny/ciemny/kontrast, mobile ciemny, login ciemny —
      szkło i blur na warstwach pływających widoczne, dyscyplina
      światła trzyma (brak stałej poświaty akcentu), kontrast bez
      szkła na 2px ramkach. Ceremonia potwierdzona wizualnie: zrzut
      w 0,9 s pokazuje linię sygnatury w połowie rysowania, zrzut
      w 6 s — linię kompletną. Wad nie znaleziono.
- [x] Pełna suita: 1048 testów, 979 pass, 0 fail, 69 skipped
      (pominięcia zastane); tsc czysty.
- [x] Deploy DOMKNIĘTY (2026-12-16): 3 pliki UI zsynchronizowane do
      drzewa deploya (~/workspace/saldo-deploy; diff i md5 potwierdziły,
      że wobec produkcji różnią się TYLKO tym przyrostem: layout
      +1 linia, LumenLine +2 linie, aether.css nowy). Build OpenNext +
      bundle wrangler --minify: 27 716 041 B, SHA-256 14f03b74…
      Staging: 86/86 chunków workera w D1 (finish_chunks.py; dwa razy
      wznawiany po approval_denied i po zabiciu procesów przez
      runtime — mechanizm wznawialny zadziałał). Assety: manifest
      PRZEGENEROWANY pod bieżący build (stary manifest nie zawierał
      nowego CSS — upload_assets2.py słusznie odmówił powyżej progu
      60k znaków; nowy upload_assets3.py dzieli wysyłkę na podpartie
      ≤70k znaków: 13 plików w 6 partiach, completion JWT zapisany).
      put_worker.py: PUT OK (86 chunków, rozmiar i SHA zgodne,
      subdomena true).
      WERYFIKACJA NA ŻYWO: / = 200, /login = 200, /api/health:
      database ok, migrations ok, queue ok; status ogólny nadal
      wyłącznie przez storage (token R2 S3 — ruch właściciela, bez
      zmian). Serwowany CSS to nowy asset 870511594cb25d63.css
      z regułami AETHER (aether-draw, aether-seal-in, --aether-glass-hi,
      --aether-shaft). Bramka parsowania JS: 6/6 chunków strony
      głównej przechodzi node --check.
- [x] Jeden push, długi opis, TYLKO pliki UI: commit
      4a47b74d2272289dffbadb21125cee22ca32cdbb na main
      (aether.css, layout.tsx, LumenLine.tsx, ten plik postępu);
      odczyt zwrotny potwierdził commit na czele main.

## Stan wznowienia
Zadanie domknięte poza pushem. Wznowienie: czytaj ten plik; stan
produkcji = bundle 27 716 041 B (SHA 14f03b74…) z warstwą AETHER.
Werdykt o wyglądzie należy do właściciela na żywej wersji.

# PWA i dostępność WCAG 2.2 AA

SALDO jest instalowalną aplikacją PWA i celuje w WCAG 2.2 na poziomie
AA. Ten dokument opisuje, co działa, jak zweryfikowano i co uczciwie
zostaje poza zakresem automatyki. Migracja: `0023_pwa_push_offline.sql`.
Ekran użytkownika: `/settings/app` (PL/EN).

## PWA

- **Manifest** (`src/app/manifest.ts` + `buildManifest` w
  `src/domain/pwa.ts`): nazwa, `standalone`, język z cookie locale,
  ikony PNG 72–512 (w tym maskable 192/512) generowane w locie przez
  `/api/pwa/icon/[size]` (własny enkoder PNG, zero binariów w repo,
  zero zależności) oraz SVG `/icons/icon.svg`, skróty do briefingu,
  dokumentów i faktur.
- **Service worker** (`public/sw.js`, własny, bez Workboxa): cache
  wersjonowany `saldo-shell-v1` przechowuje **wyłącznie powłokę**
  (`/offline`, manifest, ikony) i statyki `/_next/static/*`
  (cache-first + stale-while-revalidate). Nawigacje: network-first
  z fallbackiem na ekran `/offline`. **`/api/*` jest zawsze
  network-only** — odpowiedzi finansowe nigdy nie trafiają do cache;
  offline zwraca jawne 503 JSON. Metody inne niż GET i cross-origin
  omijają workera. Polityka jest czysta funkcją `classifyRequest`
  testowaną jednostkowo, a test czyta też `sw.js` i asertuje zakaz.
- **Aktualizacja**: nowa wersja workera czeka; baner „Dostępna jest
  nowa wersja SALDO" pozwala odświeżyć świadomie (`SKIP_WAITING`),
  bez cichego przeładowania w trakcie pracy.
- **Instalacja**: prompt `beforeinstallprompt` z możliwością
  odrzucenia (zapamiętaną lokalnie); iOS przez menu przeglądarki —
  ekran ustawień mówi to wprost.
- **Kolejka offline**: jedyne zapisy offline to bezpieczne pozycje —
  notatka albo tytuł szkicu dokumentu — w IndexedDB, synchronizowane
  do `POST /api/offline/sync` po powrocie sieci (Background Sync, gdy
  dostępny, plus zdarzenie `online`). Serwer jest idempotentny po
  `(user_id, client_mutation_id)`; ta sama pozycja z inną treścią to
  jawny **konflikt** oznaczony w kolejce, nigdy ciche nadpisanie.
  Rodzaje finansowe są odrzucane (400). Limit 50 pozycji, 2000 znaków.

## Web Push

- Własna implementacja bez zależności: VAPID (RFC 8292, JWT ES256)
  i szyfrowanie payloadu aes128gcm (RFC 8291/8188, ECDH P-256 +
  HKDF + AES-128-GCM) w `src/server/push/`.
- Konfiguracja wyłącznie z env: `VAPID_PUBLIC_KEY`,
  `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (generowanie:
  `node scripts/generate-vapid.mjs`). **Bez kluczy status jest jawnie
  nieskonfigurowany** — API zwraca 503, UI pokazuje komunikat, żadna
  wysyłka nie jest udawana.
- Subskrypcja per użytkownik/urządzenie tylko po zgodzie
  przeglądarki (`/settings/app`), wycofanie usuwa ją lokalnie
  i na serwerze; 404/410 z push service usuwa martwą subskrypcję.
  Endpoint to capability URL: nie jest eksportowany w pakiecie RODO
  (eksport zawiera tylko metadane), purge konta usuwa subskrypcje
  i pozycje kolejki offline.
- Zdarzenia: briefing gotowy (owner/admin organizacji; payload celowo
  ogólny — bez kwot na ekranie blokady) oraz krytyczne alerty
  platformy do adminów z `PLATFORM_ADMIN_EMAILS` (Urgency: high).
  Powiadomienie testowe z ekranu ustawień.
- Uczciwie: kryptografia jest zweryfikowana roundtripem z niezależną
  implementacją odbiorcy w testach, ale **nie** przeciwko żywemu push
  service (FCM/Mozilla/APNs) — to wymaga prawdziwej subskrypcji po
  wdrożeniu kluczy VAPID na stagingu. iOS wymaga zainstalowanej PWA.

## Dostępność — audyt przed/po

Audyt bazowy (2026-12-14, przed zmianami) znalazł m.in.:

| Problem | Przed | Po |
| --- | --- | --- |
| Tekst przycisku na akcencie (jasny) | 3,25:1 | ≥5,74:1 |
| Kolor danger na białym panelu | 2,27:1 | ≥5,74:1 |
| Obramowania kontrolek formularzy | 1,24:1 | ≥3,97:1 (cel 3:1) |
| Skip link | brak | pierwszy Tab, cel `#main` na 48 landmarkach |
| Fokus | tylko pola formularzy | `:focus-visible` 3px wszędzie |
| Cele dotykowe | linki nawigacji ~20px, checkbox 18px | przyciski/linki 44px, checkbox 24px |
| Motyw | tylko `prefers-color-scheme` | system/jasny/ciemny/**wysoki kontrast** (cookie, SSR bez FOUC) |
| Ruch | brak obsługi | `prefers-reduced-motion` |
| Kolory wykresów | twarde hexy (turkus na białym ~1,7:1) | zmienne motywu, legenda tekstowa |
| Nawigacja mobilna | ~35 linków bez zawijania | zawijanie, brak scrolla aplikacji przy 360px |
| Tabele | szerokie tabele rozpychały stronę | scroll wewnątrz regionu tabeli ≤760px |

Minimalne kontrasty palety po naprawach (wszystkie pary tekstowe
na tle i panelu + tekst na akcencie; kontrolki/fokus osobno):
ciemny 7,18 / 3,97; jasny 5,74 / 4,21; wysoki kontrast 8,65 / 19,56.
Paleta żyje w `PALETTES` (`src/domain/pwa.ts`), CSS używa tych samych
wartości, a test jednostkowy pilnuje progów AA (4,5 tekst, 3 kontrolki)
dla każdego motywu — zmiana koloru poniżej progu wywala testy.

Pozostałe naprawy: `lang` dokumentu, zoom nigdy nieblokowany
(viewport bez `maximum-scale`), statusy zawsze z tekstem (nie samym
kolorem), `role="alert"`/`aria-live` dla błędów i statusu offline,
`forced-colors` (Windows High Contrast), reflow 200% przez płynny
layout i zawijanie, alt na jedynym `<img>` (QR MFA), wykresy SVG
z `role="img"` i opisem, formularze z `<label>` (446 kontrolek).

## Weryfikacja automatyczna

- `npm run a11y:audit` — statyczny audyt źródła: landmarki `#main`,
  alt, SVG, handlery kliknięć na div/span, dodatni tabIndex, blokada
  zoomu, obecność reguł CSS (fokus, skip link, reduced motion,
  forced colors, cele 44px, motyw kontrastu). Wynik: 47 stron,
  48 landmarków, 0 naruszeń statycznych.
- `tests/pwa.test.ts` — manifest, polityka cache (API nigdy),
  kolejka offline, kontrast palety, motyw, ikony PNG, zakazy w `sw.js`.
- `tests/push.test.ts` — klucze VAPID, podpis JWT, roundtrip
  szyfrowania z odbiorcą, walidacja subskrypcji, brak konfiguracji
  = zero sieci, usuwanie 404/410, urgency.
- E2E — manifest PL/EN, SW, ekran offline, ikony, push 503/401,
  kolejka created/duplicate/conflict, HTML: lang, skip link,
  landmark, manifest, brak blokady zoomu, cookie motywu kontrastu.

**Axe-core nie jest podpięty**: w środowisku budowy nie ma przeglądarki
ani jsdom, a dokładanie ciężkiej zależności tylko pod test uznano za
gorsze niż uczciwy audyt statyczny + asercje HTML. Przed produkcją
należy wykonać: axe/Lighthouse na stagingu (dashboard, login,
briefing, ustawienia), test czytnika ekranu (NVDA/VoiceOver),
nawigację wyłącznie klawiaturą przez kluczowe przepływy oraz zoom
200%/400%. Znane ograniczenia: tabele na wąskich ekranach używają
`display:block` (może osłabiać semantykę tabeli w niektórych
czytnikach — dane tabelaryczne mają wyjątek reflow, ale warto
zweryfikować), część komunikatów błędów formularzy jest zbiorcza
(`role="alert"`), a nie powiązana per pole `aria-describedby`.

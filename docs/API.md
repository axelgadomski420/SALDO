# SALDO — API publiczne i webhooki

Wersja API: **v1** (`/api/v1`), specyfikacja OpenAPI 3.1 generowana z
definicji tras w kodzie (`src/server/publicApi/routes.ts` — jedno źródło
prawdy; test zgodności specyfikacji z trasami w `tests/public-api.test.ts`):

- `GET /api/openapi.json` — publiczna specyfikacja OpenAPI 3.1,
- `/developers` — dokumentacja PL/EN z przykładami curl/JavaScript/Python,
- `/settings/api` — klucze, webhooki i log dostaw (owner/admin).

## Klucze API

- Format `saldo_live_<prefix>_<secret>`; SALDO przechowuje wyłącznie
  SHA-256 sekretu. Sekret pokazuje się **tylko raz** przy utworzeniu.
- Tworzenie: tylko owner/admin organizacji i tylko z kodem MFA
  (TOTP lub kod odzyskiwania). Odwołanie działa natychmiast.
- Zakresy (scopes): `documents:read/write`, `invoices:read/write`,
  `twin:read`, `reports:read`, `accounting:read`, `agents:read`,
  `integrations:read`.
- Obszary wrażliwe są **niedostępne dla kluczy API w v1**: kadry i płace,
  billing, autonomia, prywatność, członkowie i zarządzanie organizacją.
  Próba nadania takiego zakresu kończy się błędem 400, a baza dodatkowo
  blokuje ich zapis (check constraint w migracji 0015).
- Opcjonalna data wygaśnięcia i lista dozwolonych adresów IP. Lista IP
  wymaga `TRUST_PROXY=true` za zaufanym reverse proxy (bez tego SALDO nie
  zna adresu klienta i klucz z listą IP będzie odrzucany).
- Limit: 600 zapytań/minutę na klucz (licznik w pamięci procesu — przy
  wielu instancjach wymaga Redisa, jak pozostałe limity) oraz 1200/minutę
  na adres IP w middleware.
- Zapisy przez API są audytowane (`api.document.uploaded`,
  `api.invoice.draft_created`, aktor `api-key:<prefix>`).
- Organizacja klucza wynika z klucza, nie z parametru — klucz nie może
  sięgnąć danych innej organizacji.

## Endpointy v1

| Metoda i ścieżka | Zakres | Opis |
| --- | --- | --- |
| `GET /api/v1/twin` | `twin:read` | Digital Twin organizacji |
| `GET /api/v1/documents` | `documents:read` | lista dokumentów (kursor) |
| `POST /api/v1/documents` | `documents:write` | wgranie dokumentu (multipart, maks. 25 MB, walidacja magic bytes, dedupe SHA-256, Evidence ID) |
| `GET /api/v1/invoices` | `invoices:read` | lista faktur sprzedażowych (kursor) |
| `POST /api/v1/invoices` | `invoices:write` | utworzenie **szkicu** faktury (wysyłka do KSeF niedostępna dla kluczy) |
| `GET /api/v1/reports/summary` | `reports:read` | raport finansowy za okres (`from`/`to`) |
| `GET /api/v1/agents/findings` | `agents:read` | ustalenia agentów (kursor, filtr `status`) |
| `GET /api/v1/accounting/summary` | `accounting:read` | zestawienie obrotów i sald (`period=YYYY-MM`) |
| `GET /api/v1/integrations/status` | `integrations:read` | uczciwy status KSeF/banku/AI/SMTP/magazynu |

Szkic faktury: dane sprzedawcy (nazwa, NIP, adres) pochodzą z profilu
organizacji; pozycje przyjmują `quantity` (sztuki) albo `quantityMilli`,
kwoty w groszach (`unitNetMinor`), stawkę `vatRate` (`"23"`, `"8"`, `"5"`,
`"0"`, `"zw"`). Walidacja i sumy VAT są deterministyczne — te same co w UI.

### Konwencje

- Błędy: `{ "error": "...", "code": "error.…", "locale": "pl|en" }`,
  język z `Accept-Language`.
- Paginacja kursorowa: `?limit=50&cursor=…`, odpowiedź zawiera
  `nextCursor` (null na końcu). Limit maks. 100.
- Odczyty zwracają silny `ETag`; `If-None-Match` daje `304`.
- Zapisy przyjmują `Idempotency-Key` (8–200 znaków ASCII): powtórka z tą
  samą treścią zwraca pierwszą odpowiedź, inna treść daje `409`.
  Wykonanie nie jest transakcyjne z zapisem biznesowym — równoległe
  identyczne żądania mogą wykonać się dwa razy; dedupe dokumentów po
  SHA-256 i numeracja faktur ograniczają skutki.
- Limity rozmiaru: JSON jak w pozostałym API, multipart dokumentów 26 MB
  w middleware (plik maks. 25 MB).
- Brak aktywnego planu (po okresie karencji) blokuje zapisy v1 błędem
  402; odczyty działają jak eksport.

## Webhooki wychodzące

- Endpointy tylko `https://`, port 443, bez poświadczeń w URL.
- Zdarzenia: `document.created`, `invoice.accepted`, `finding.created`,
  `briefing.ready`, `payment.package_ready` (bez IBAN w payloadzie).
- Payload: `{ id, type, createdAt, organizationId, data }`.
- Podpis w nagłówku `saldo-signature: t=<unix>,v1=<hex>` — HMAC-SHA256
  z `"<timestamp>.<body>"` sekretem `whsec_…` (pokazywany raz,
  przechowywany zaszyfrowany AES-256-GCM). Weryfikuj timestamp
  (tolerancja 5 minut) i porównuj w czasie stałym.
- Dostawa: timeout 10 s, bez podążania za przekierowaniami; 2xx =
  dostarczone. Ponowienia z backoffem 1 min, 5 min, 15 min, 1 h, 6 h,
  24 h (łącznie 7 prób), potem dead-letter. Log dostaw w `/settings/api`,
  test ping wysyła zdarzenie `ping`. Zadanie schedulera
  `webhook-deliveries` co 5 minut obsługuje ponowienia.
- Ochrona SSRF: walidacja URL przy zapisie i przy każdej dostawie,
  rozwiązanie DNS i odrzucenie, gdy dowolny adres jest prywatny /
  link-local / metadata (m.in. 169.254.169.254). Ograniczenie: `fetch`
  rozwiązuje nazwę ponownie, więc teoretyczny DNS-rebinding TOCTOU nie
  jest w pełni zamknięty — docelowo pinned resolution.
- Tryb testowy: `SALDO_WEBHOOK_ALLOW_LOOPBACK_TEST=true` dopuszcza
  `http://127.0.0.1` wyłącznie do e2e z capture serverem. **Nigdy na
  produkcji.**

## Wersjonowanie i changelog

- v1 jest stabilne: dodajemy pola i endpointy, nie usuwamy ani nie
  zmieniamy znaczenia istniejących.
- Zmiany łamiące trafią do `/api/v2`; v1 działa równolegle co najmniej
  6 miesięcy, a przed usunięciem zwraca nagłówki `Deprecation`/`Sunset`.
- Changelog:
  - **1.0.0 (2026-12-13)** — pierwsze wydanie: klucze API ze zakresami,
    9 endpointów v1, OpenAPI 3.1, webhooki z podpisem HMAC i retry.

## Pominięcia (uczciwie)

- Brak zakresów zapisu dla księgowości/raportów/agentów (tylko odczyt),
  brak wysyłki faktur do KSeF kluczem API, brak OAuth2 (tylko klucze).
- Paginacja faktur i ustaleń działa na zbiorze ograniczonym przez
  istniejące serwisy (100 faktur / 200 ustaleń).
- Rate limit per klucz jest per-proces (Redis przy skali wieloinstancyjnej).
- Dostawy webhooków nie są atomowo „claimowane” — scheduler i dostawa
  natychmiastowa mogą w wyścigu wysłać to samo zdarzenie dwa razy;
  odbiorca powinien deduplikować po `saldo-event-id`.

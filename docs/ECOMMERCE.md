# SALDO E-COMMERCE — Allegro, Shopify, WooCommerce, OSS/WSTO

Integracja sklepów internetowych: import zamówień z deduplikacją,
automatyczna faktura B2B/B2C, WZ i koszt własny (COGS) z magazynu,
prowizje platformy jako koszt z dokumentem dowodowym, rozliczenie wypłat
platformy propozycjami dopasowania do transakcji bankowych, synchronizacja
stanów magazynowych, webhooki z weryfikacją podpisu, polling jako fallback
oraz ewidencja OSS/WSTO z danymi do deklaracji VIU-DO.

Zasada nadrzędna: **bez poświadczeń połączenie jest jawnie
`not_configured`** — polling i wysyłka stanów odmawiają jawnie (409 /
status `blocked`), nic nie jest udawane. Poświadczenia zapisujemy
wyłącznie zaszyfrowane AES-256-GCM (`ECOMMERCE_SECRET_KEY`, awaryjnie
`AUTH_SECRET_KEY`); API nigdy ich nie zwraca. Konta developerskie
Allegro/Shopify i klucze WooCommerce są po stronie właściciela sklepu —
adaptery napisano według oficjalnej dokumentacji, testy na fixture
z dokumentacji, bez testu na żywych kontach.

## Źródła (dostęp 2026-12-13)

### Allegro REST API

- Portal developerski: https://developer.allegro.pl/ (tutoriale
  „Lista metod REST API Allegro”, „Najważniejsze procesy Allegro
  w pigułce”, FAQ, changelog). Rejestracja aplikacji:
  https://apps.developer.allegro.pl
- Środowiska: produkcja `https://api.allegro.pl`, OAuth
  `https://allegro.pl/auth/oauth/`; sandbox
  `https://api.allegro.pl.allegrosandbox.pl`, OAuth
  `https://allegro.pl.allegrosandbox.pl/auth/oauth/`.
- OAuth2 authorization code (zalecany PKCE); token dostępu 12 h, refresh
  token jednorazowy/rotujący, 3 miesiące; endpoint tokenu tylko POST.
- Nagłówki: `Authorization: Bearer {token}`,
  `Accept: application/vnd.allegro.public.v1+json` (i taki Content-Type
  przy body), `User-Agent` w formacie `NazwaAplikacji/Wersja (+URL)` —
  wymagany, żądania bez poprawnego User-Agenta odrzucane (FAQ portalu;
  SALDO wysyła `SALDO/1.0 (+https://saldo.example)` — właściciel powinien
  podmienić URL na własną domenę aplikacji przed rejestracją).
- Zamówienia: `GET /order/events` (dziennik zdarzeń), `GET
  /order/checkout-forms`, `GET /order/checkout-forms/{id}`.
  **Allegro nie ma webhooków zamówień** — zmiany pobieramy pollingiem
  dziennika zdarzeń, potem szczegóły checkout-form; zdarzenia mogą
  przychodzić poza kolejnością, dlatego deduplikacja po `id`
  checkout-form i aktualizacja statusów przy ponownym imporcie.
- Prowizja nie jest częścią checkout-form (przychodzi w wpisach
  rozliczeniowych Allegro Billing), więc parser trzyma prowizję 0, dopóki
  payload jej nie zawiera — SALDO nie zgaduje prowizji.
- Limit główny wg portalu: 9000 żądań/min na Client ID, maks. 20
  otwartych sesji. Stany ofert: `PATCH /sale/product-offers/{id}`
  `{stock:{available}}`.

Poświadczenia Allegro (JSON): `accessToken`, opcjonalnie `refreshToken`,
`clientId`, `clientSecret`, `sandbox: "true"`. Odświeżanie tokenu OAuth
wymaga zarejestrowanej aplikacji właściciela — SALDO nie przechowuje
zgody sprzedawcy poza zapisanymi tokenami.

### Shopify Admin API

- Dokumentacja: https://shopify.dev/docs (Admin GraphQL API; REST Admin
  API legacy od 2024-10-01, nowe aplikacje publiczne GraphQL-only od
  2025-04-01; wersje kwartalne wspierane min. 12 miesięcy).
- Zamówienia: zapytanie GraphQL `orders` z paginacją kursorową; webhooki
  `orders/create`, `orders/paid`, `orders/fulfilled`, `orders/cancelled`.
  Zalecany wzorzec Shopify: webhook jako powiadomienie → pobranie
  zamówienia → okresowy polling na wypadek zgubionych zdarzeń.
- Weryfikacja webhooka: `X-Shopify-Hmac-SHA256` to **base64** HMAC-SHA256
  surowego body kluczem sekretu aplikacji (albo sekretu podpisu sklepu
  dla webhooków z panelu); weryfikacja przed parsowaniem JSON, porównanie
  constant-time. Odpowiedź 2xx w ok. 5 s; ponowienia 8× przez 4 h.
  Payload webhooka zamówienia ma kształt REST (`line_items`, `tax_lines`,
  `shipping_lines`, `total_price`, `refunds`, adresy, `note_attributes`
  — NIP często tam).
- Stany: mutacja GraphQL `inventorySetQuantities` (absolutne
  `available`), wymaga scope `write_inventory`; compare-and-swap przez
  `changeFromQuantity`; dyrektywa `@idempotent` dostępna od wersji
  2026-01 i wymagana dla mutacji stanów od 2026-04 — SALDO ją wysyła.

Poświadczenia Shopify (JSON): `accessToken`, `shopDomain`
(np. `sklep.myshopify.com`), `webhookSecret` (albo `clientSecret`),
opcjonalnie `apiVersion` (domyślnie `2026-01`). Mapowanie produktu:
zewnętrzne ID produktu + wariant w formacie
`inventoryItemId@locationId`.

### WooCommerce REST API v3

- Dokumentacja: https://developer.woocommerce.com/docs/apis/rest-api/v3/
  oraz https://woocommerce.github.io/woocommerce-rest-api-docs/v3.html
- Baza `/wp-json/wc/v3/`, HTTPS Basic auth parą consumer key/secret
  (WooCommerce → Ustawienia → Zaawansowane → REST API).
- Zamówienia/produkty/webhooki; reprezentacja zamówienia w webhooku jest
  identyczna z odpowiedzią REST. Tematy `order.created/updated/deleted`
  itd.; pierwszy zapis aktywnego webhooka wysyła ping, nie zasób; po 5
  kolejnych odpowiedziach nie-2xx webhook jest wyłączany.
- Podpis: `X-WC-Webhook-Signature` — HMAC-SHA256 **base64** surowego body
  sekretem webhooka (bez sekretu fallback do consumer secret — ustaw
  jawny sekret). Brak ogólnego klucza idempotencji w REST API.
- Polskie sklepy zwykle trzymają NIP w `meta_data` (`nip`,
  `_billing_nip`, `billing_nip`, `tax_id`, `_nip`) — parser je czyta.

Poświadczenia WooCommerce (JSON): `consumerKey`, `consumerSecret`,
`webhookSecret`; adres sklepu w polu połączenia (HTTPS).

## Model danych (migracja 0019)

- `ecommerce_settings` — tryb dokumentu B2C (`b2c_invoice` /
  `b2c_receipt` = paragon, faktura na żądanie), auto-faktura, auto-WZ,
  intencja wysyłki KSeF mandatem, rejestracja OSS, próg (domyślnie
  42 000 zł), sprzedaż WSTO roku poprzedniego.
- `shop_connections` — platforma, zaszyfrowane poświadczenia, status
  (`not_configured/configured/connected/error/disabled`), ostatnia
  synchronizacja i błąd.
- `shop_orders` + `shop_order_lines` + `shop_order_refunds` — zamówienie
  z deduplikacją `unique (connection_id, external_id)`, kupujący/kraj/
  waluta/koszt dostawy/prowizja/zwroty, powiązana faktura i status
  automatyzacji. Ponowny import aktualizuje statusy, nie tworzy duplikatu
  ani drugiej faktury.
- `shop_product_mappings` — produkt SALDO ↔ oferta/produkt platformy
  (fallback: dopasowanie po SKU).
- `oss_vat_rates` — rejestr stawek VAT krajów UE ze źródłem i datą
  sprawdzenia; `oss_records` — ewidencja WSTO/OSS per zamówienie.
- `stock_sync_queue` — kolejka wysyłki stanów z kluczem idempotencji,
  statusami `queued/sent/failed/conflict/blocked` i błędami.
- `shop_sync_events` — dziennik importów/webhooków/wysyłek (ok, duplicate,
  error, ignored).
- `sales_invoices.vat_treatment` (`domestic/wsto_pl/oss/wdt/export`),
  `buyer_country`, `oss_country`, `oss_rate_bps`; stawka pozycji może być
  zagraniczna (`19`, `25.5`) dla OSS.

## Automatyzacja zamówienia

`POST /api/ecommerce` akcja `order-automate` (albo automatycznie po
imporcie opłaconego zamówienia przy `autoInvoice`):

1. Anulowane zamówienie — jawna blokada. B2C bez NIP w trybie paragonu —
   pominięcie z notatką, faktura tylko na żądanie (`forceInvoice`).
2. Rozstrzygnięcie VAT (niżej), faktura sprzedażowa o brutto równym
   zamówieniu (pozycje + dostawa, rabat skalowany proporcjonalnie),
   waluty PLN/EUR/USD, przeliczenie progowe po kursie NBP z cache —
   brak kursu to jawna blokada, nie zgadywanie.
3. WZ i COGS z magazynu (`issueForInvoice`, idempotentnie), gdy
   `autoWz` albo `issueWz`; pozycje bez produktu magazynowego nie
   generują WZ.
4. Prowizja platformy: dokument dowodowy XML z Evidence ID + propozycja
   dekretacji Wn 402 / Ma 240 (`shop-commission`). Księgowanie nadal
   wymaga człowieka albo mandatu `post-proposal`.
5. Rozliczenie wypłaty: oczekiwana wypłata (payout albo brutto minus
   prowizja) dopasowywana propozycją do niezaksięgowanej transakcji
   bankowej o tej samej kwocie/walucie w oknie −3…+21 dni — propozycja,
   nie automatyczne księgowanie.
6. Wysyłka do KSeF **nie** następuje w automatyzacji sklepu; ustawienie
   `ksefViaMandate` jest intencją — wysyłka idzie ścieżką mandatu PCAFE
   (`send-invoice-ksef`), jak każda faktura.

Webhooki: `POST /api/ecommerce/webhook/[connectionId]` — surowe body,
podpis per platforma, ping WooCommerce obsługiwany, zły podpis 401
i wpis w dzienniku. Polling: akcja `poll` albo zadanie OPERATOR
`ecommerce-sync` (bez poświadczeń `blocked`). Stany: akcje
`stock-sync-enqueue` / `stock-sync-process` albo zadanie OPERATOR
`ecommerce-stock-sync`; wysyłka z ochroną SSRF (HTTPS, blokada adresów
prywatnych/metadata po rozwiązaniu DNS, timeout 15 s, bez przekierowań);
409 platformy = `conflict`, brak mapowania/poświadczeń = `blocked`.

## OSS / WSTO

- WSTO = wewnątrzwspólnotowa sprzedaż towarów na odległość konsumentom
  w innym kraju UE. Próg UE **10 000 EUR netto**, w polskim prawie
  **42 000 zł** dla dostawcy z siedzibą tylko w Polsce (art. 22a ustawy
  o VAT); próg łączny dla wszystkich krajów UE i WSTO + usług TBE,
  nie per kraj ani per platforma. Źródło: podatki.gov.pl, procedura
  szczególna SME / OSS (dostęp 2026-12-13):
  https://podatki.gov.pl/pozostale/procedura-szczegolna-sme/pytania-i-odpowiedzi
- Poniżej progu w roku bieżącym i poprzednim: opodatkowanie w Polsce
  polskim VAT; w JPK_V7 oznaczenie procedury **WSTO_EE** (od 2022-01-01).
- Transakcja przekraczająca próg jest już opodatkowana w kraju
  konsumenta. Powyżej progu albo po wyborze OSS: VAT kraju konsumenta,
  kwartalna deklaracja **VIU-DO** przez polską administrację podatkową,
  termin koniec miesiąca po kwartale (30.04, 31.07, 31.10, 31.01),
  płatność w EUR; rejestracja VIU-R. OSS dobrowolny, ale po wyborze
  obejmuje całą kwalifikowaną sprzedaż B2C do UE.
- **Korekta częstego błędu:** oznaczenie WSTO_EE dotyczy wyłącznie WSTO
  poniżej progu opodatkowanego w Polsce. Sprzedaż OSS opodatkowana za
  granicą **nie wchodzi do JPK_V7** ani do polskiego VAT należnego —
  trafia do ewidencji OSS i VIU-DO. SALDO tak to implementuje (faktury
  `vat_treatment='oss'` są pomijane w JPK i rejestrze VAT, przychód
  netto nadal liczy się do PIT/CIT).
- B2B z numerem VAT UE → WDT 0% (dowody wywozu i weryfikacja VIES poza
  modułem — obecność numeru nie jest weryfikowana w VIES). Poza UE →
  eksport 0% przy dowodach wywozu.
- Stawki: seed stawek podstawowych wszystkich 27 państw UE i podzbioru
  obniżonych (DE 7, CZ 12, FR 10, AT 10, NL 9, ES 10, IT 10) wg
  European Commission Your Europe / Taxes in Europe Database (TEDB),
  sprawdzone 2026-12-13, źródło w migracji:
  https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm
  Kategoria stawki wynika z polskiej stawki produktu (23 → podstawowa,
  8/5 → obniżona). **Brak stawki w rejestrze = jawna blokada faktury**,
  SALDO nie zgaduje stawek obniżonych ani kategorii towarów.
- FA(3): stawka zagraniczna w `P_12`, sumy OSS w `P_13_5/P_14_5`
  (procedura szczególna działu XII rozdziału 6a ustawy o VAT). XML nadal
  bez walidacji XSD; faktura B2C OSS nie jest automatycznie wysyłana do
  KSeF.
- UI `/ecommerce` pokazuje ewidencję per kwartał/kraj/rozliczenie,
  wykorzystanie progu i dane VIU-DO z terminem. Deklarację składa
  właściciel w e-Urzędzie Skarbowym — SALDO przygotowuje dane, nie
  wysyła deklaracji.

## Ograniczenia

- Brak żywych kont Allegro/Shopify/WooCommerce — adaptery wg
  dokumentacji, testy fixture + e2e na payloadzie testowym; przed
  produkcją wymagany test na koncie właściciela (OAuth Allegro, custom
  app Shopify ze scope'ami, klucze Woo).
- Odświeżanie tokenu Allegro (rotujący refresh) wymaga zarejestrowanej
  aplikacji i zgody sprzedawcy; zapisany accessToken wygasa po 12 h.
- Prowizja Allegro z wpisów rozliczeniowych (Billing API) nie jest
  pobierana — prowizja tylko z payloadu (Woo fee lines) albo ręcznie.
- Zwroty są ewidencjonowane, ale korekta faktury po zwrocie idzie
  istniejącą ścieżką korekt ręcznie/mandatem; automatyczna korekta
  z webhooka zwrotu — poza zakresem.
- Stawki obniżone tylko podzbiór; mapowanie kategorii towaru na stawkę
  kraju konsumenta jest uproszczeniem przez polską stawkę produktu.
- Dostawa na fakturze dziedziczy rodzaj stawki pierwszej pozycji.
- Korekty faktur OSS (zagraniczna stawka) ścieżką korekt nie są
  obsługiwane automatycznie.
- Weryfikacja VIES numeru VAT UE nabywcy i dowody WDT/eksportu poza
  modułem.
- Cennik SALDO bez zmian; uprawnienia `ecommerce:read/manage`.

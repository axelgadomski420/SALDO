# Magazyn: integracja Base (BaseLinker) i import plików — przyrost 0051

Data: 2026-12-14. Migracja `0051_warehouse_base_org_colors.sql`.
Ceny bez zmian; moduł dostępny w każdym profilu PRO (uprawnienia
`inventory:read` / `inventory:write`, plan nie ogranicza integracji).

## 1. Adapter Base API

Wg oficjalnej dokumentacji (api.baselinker.com): jeden endpoint
`POST https://api.baselinker.com/connector.php`, nagłówek `X-BLToken`,
parametr `method` + `parameters` (JSON). SALDO używa metod:
`getOrders`, `getInvoices`, `getInventoryProductsStock`,
`updateInventoryProductsStock`. Odpowiedź `status: ERROR` jest błędem
jawnie raportowanym w dzienniku przebiegu — nigdy nie udaje sukcesu.

- **Token użytkownika**: wklejany w UI, zapisywany wyłącznie jako
  szyfrogram AES-256-GCM (klucz `WAREHOUSE_SECRET_KEY`, awaryjnie
  `ECOMMERCE_SECRET_KEY`/`AUTH_SECRET_KEY`); API zwraca tylko maskę.
  Bez tokenu status połączenia to `not_configured`, a synchronizacja
  odmawia kodem 409 — niczego nie tworzy.
- **Limit 100 zapytań/min**: kolejka w procesie ogranicza do ≤90/min na
  token (throttle w `src/server/warehouse/service.ts`).
- **Webhooki**: dokumentacja Base nie przewiduje webhooków dla tych
  zasobów — SALDO działa na żądanie użytkownika (przyciski synchronizacji)
  i zapisuje każdy przebieg w `base_sync_runs` (dziennik zdarzeń:
  utworzone/duplikaty/konflikty/błąd). Brak udawanego „live sync”.

## 2. Mapowanie i idempotencja

- Zamówienie Base → faktura sprzedaży SALDO przez istniejący serwis
  faktur (`createInvoice`), z zewnętrznym rekordem
  `base_external_records` (unikalność org+rodzaj+external_id) —
  ponowna synchronizacja zwraca `duplicates`, nie tworzy drugiej faktury.
  Kwoty brutto z Base są przeliczane deterministycznie (reguła VAT
  z cen brutto, jak w imporcie e-commerce); nabywca bez NIP dostaje
  jawny status `needs_review` na rekordzie zewnętrznym, ale faktura
  powstaje z danymi z zamówienia.
- Faktura Base do zamówienia już zsynchronizowanego = duplikat
  (pomijana), pozostałe faktury Base są importowane jako faktury SALDO.
- Stany: `planStockSync` (domena) porównuje ilości w milli-sztukach:
  - źródło prawdy `saldo` → różnice wysyłane do Base
    (`updateInventoryProductsStock`),
  - źródło prawdy `base` → różnice zapisywane w SALDO jako korekta COUNT,
  - źródło `manual` → każda różnica trafia do `base_stock_conflicts`
    i czeka na jawne rozstrzygnięcie w UI (`base` = COUNT do stanu Base,
    `saldo` = wysyłka stanu SALDO do Base). Nic nie nadpisuje się po cichu.

## 3. Import plików CSV/XLSX

Ta sama droga dla systemów bez API. Presety mapowań kolumn: `base`,
`subiekt`, `optima`, `generic` (aliasy PL/EN: SKU/kod, nazwa, ilość/stan,
cena). XLSX czytany własnym, minimalnym czytnikiem (ZIP+XML, bez nowej
zależności). Przepływ dwuetapowy:

1. `import-validate` — parsowanie i walidacja: raport błędów per wiersz
   (wiersz, komunikat), duplikaty SKU w pliku odrzucane; podgląd niczego
   nie zapisuje (wsad `validated` z raportem w `warehouse_import_batches`).
2. `import-apply` — tworzy produkty (przez serwis katalogu) i ustawia
   stany COUNT w domyślnym magazynie; wsad przechodzi w `applied`
   z liczbami utworzonych/zaktualizowanych. Ponowne zastosowanie = 409.

## 4. Testy i bramki

- Jednostkowe: `tests/warehouse-sync.test.ts` (parsery odpowiedzi Base na
  fixture, plan synchronizacji i konflikty, parser CSV z presetami
  i raportem błędów), `tests/org-colors.test.ts`.
- E2E (sekcja na końcu `tests/integration/e2e.mjs`, bramka
  `SALDO_E2E_BASE_FIXTURE=1` + fixture `SALDO_BASE_FIXTURE_FILE`):
  brak tokenu = `not_configured` i odmowa 409 → import CSV z błędnym
  wierszem (podgląd → zastosowanie) → token fixture → zamówienie staje się
  fakturą → resync bez duplikatu → konflikt stanów 5 vs 3 → rozstrzygnięcie
  na korzyść Base → stan 3. Fixture zastępuje wyłącznie transport HTTP
  i tylko poza produkcją (`SALDO_BASE_FIXTURE_FILE` jest na liście
  zmiennych zakazanych w produkcji); prawdziwe połączenie wymaga tokenu
  użytkownika i żywego API Base.
- Kolory organizacji: patrz `docs/PROFILE_THEMES.md` § warianty.

## 5. Ograniczenia (uczciwie)

- Synchronizacja jest na żądanie (brak webhooków Base dla tych zasobów);
  harmonogram cykliczny można dołożyć do schedulera SALDO w kolejnym
  przyroście.
- Mapowanie produktów Base↔SALDO odbywa się po SKU; produkt Base bez SKU
  jest pomijany z wpisem w dzienniku przebiegu.
- Ceny z Base traktowane są jako brutto (jak w kanale e-commerce);
  dokumenty przechodzą standardową ścieżkę faktur SALDO.

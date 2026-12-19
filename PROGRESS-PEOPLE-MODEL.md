# Zadanie C — SALDO: model ludzi w organizacji (COMPANY + FOUNDATION)

Start: 2026-12-19 21:09 CET. NIE commitować, NIE deployować — zmiany zostają w drzewie.

## Weryfikacja stanu (krok 1 — UKOŃCZONY 21:10)
- governance (0038): bodies/members/shareholders/obligations ISTNIEJĄ; source manual|krs|resolution ISTNIEJE w schemacie.
- (a) Import zarządu z KRS do governance_members: BRAK — jest tylko representation_snapshots (legal-identity/service.ts zapisuje snapshot, nic nie tworzy members). BUDUJĘ.
- (b) beneficial_owners: BRAK tabeli (jest tylko obligation kind 'crbr_update' + crbrObligation w domain). BUDUJĘ.
- (c) organization_service_firms: BRAK. BUDUJĘ.
- (d) organization_people: BRAK (powers_of_attorney w legal-identity to osobny rejestr pełnomocnictw, nie osoby współpracujące z poziomami dostępu). BUDUJĘ.
- (e) Widok zbiorczy + endpoint: BRAK. BUDUJĘ (route src/app/api/governance/people/route.ts, guard governance:read/manage jak sąsiednia trasa).
- schema-meta.json: generowany z introspekcji PG (scripts/gen-d1-schema.mjs); nowe tabele TRZEBA dopisać ręcznie w tym samym formacie (inaczej adapter D1 nie rzutuje typów).

## Kroki
1. [x] Weryfikacja kodu
2. [x] Migracja PG 0063 + D1 0003 + schema-meta.json (D1 zwalidowane na sqlite3 in-memory)
3. [x] Domain: planner importu KRS, draft obligation CRBR dla beneficjenta, etykiety rodzajów/poziomów dostępu
4. [x] Serwis src/server/governance/people.ts (import KRS, CRUD BO/firmy/osoby, listOrganizationPeople)
5. [x] API route governance/people
6. [x] Testy tests/organization-people.test.ts (7 testów) + npm test + typecheck

## Wynik (2026-12-19 21:17 CET)
- typecheck: CZYSTY.
- npm test: 1104 testów, 1035 pass, 0 fail, 69 skipped (bramkowane PostgreSQL).
  (W pierwszym przebiegu był 1 fail w env-template.test.ts z równoległego
  zadania backup-D1 — po domknięciu ich .env.example test przechodzi 2/2,
  a pełna suita jest zielona; moje pliki nie dotykają backup/env.)
- NIE commitowano, NIE deployowano — zmiany w drzewie roboczym.

Stan wznowienia: ZADANIE UKOŃCZONE. Poza zakresem świadomie: UI (brak
frontendu — tylko API), testy serwisów na żywym PG (69 skipped jak reszta
repo; logika krytyczna pokryta testami domenowymi plannera).

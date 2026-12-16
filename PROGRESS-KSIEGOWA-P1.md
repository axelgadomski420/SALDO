# PROGRESS — rozbudowa księgowości SALDO, paczka P1 (audyt pism 2026-12-16)

Start: 2026-12-16 09:03 CET. Wykonawca: agent księgowy (backend + testy).
Równolegle w repo pracuje agent UI — zasada: TYLKO nowe pliki w
`src/domain/filings/` + nowe testy; brak edycji plików frontowych i cudzych;
brak deploya i pusha (sekwencję domyka koordynator). Koniec: lokalny commit.

## Kroki

- [x] Lektura audytu pism (64 pozycje) i konwencji repo (jpk.ts, payroll,
      tax/rules, case-templates, money) — 09:05.
- [x] `filings/common.ts` — wspólne: XML, walidacja, źródła prawne, wersje schematów.
- [x] `filings/zus-dra.ts` — DRA XML (KEDU/Płatnik) + RCA/RZA/RSA, korekty.
- [x] `filings/pit-payer.ts` — PIT-11 i PIT-4R XML e-Deklaracje.
- [x] `filings/vat-r.ts` — VAT-R zgłoszenie/aktualizacja (dane + XML + walidacja).
- [x] `filings/pcc-sd.ts` — PCC-3 oraz SD-Z2/SD-3: kalkulatory + deklaracje.
- [x] `filings/certificates.ts` — zaświadczenia o niezaleganiu ZUS i US.
- [x] `filings/zus-reliefs.ts` — wakacje składkowe, ulga na start, mały ZUS plus.
- [x] `filings/crbr.ts` — zgłoszenie/aktualizacja beneficjenta rzeczywistego.
- [x] `filings/relief-applications.ts` (bonus P1 z audytu poz. 8 + ORD-IN):
      ulgi w spłacie ZUS (raty/odroczenie/umorzenie), wniosek ORD-IN.
- [x] Testy: tests/filings-*.test.ts (4 pliki, przypadki brzegowe).
- [x] Pełna suita: 1090 testów, 1021 pass, 0 fail, 69 skipped (42 nowe testy
      filings). Typecheck bez błędów w nowych plikach.
- [x] Dokumentacja: docs/FILINGS_P1.md.
- [x] Commit długim opisem: 012ba80 (16 plików, wyłącznie nowe). Bez pusha
      i deploya — domyka koordynator po raporcie UI.
- [x] Domknięcie sekwencji (koordynator, po przyroście UI AETHER 4a47b74d):
      minimalne podpięcie API — src/app/api/filings/route.ts wystawia
      kalkulatory ulg ZUS (wakacje składkowe, ulga na start, mały ZUS plus)
      za bramką organizacji (tax:read/tax:manage); reszta generatorów
      zostaje biblioteką domenową do podpięcia pod serwisy (payroll
      declarationData) w osobnym przyroście. Potem: suita na drzewie
      zintegrowanym (012ba80 + UI + trasa), jeden push, deploy konektorem
      i weryfikacja na żywo (/api/health + GET /api/filings).

## Stan wznowienia

Wszystkie moduły są czyste funkcje domenowe (bez DB) — wznowienie = kolejny
plik z listy powyżej. Następny krok: filings/common.ts.

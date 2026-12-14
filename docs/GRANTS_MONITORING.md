# Monitoring dotacji, grantów i konkursów (rozbudowa agenta GRANT)

Status: wdrożone 2026-12-14, migracja 0049. Rozszerza istniejące
nabory ręczne (`grant_calls`, migracja 0031) o monitoring źródeł,
dopasowanie do profilu i komplety wniosków. UI: sekcja „Monitoring
dotacji, grantów i konkursów” na stronie `/ngo` (dostępna dla każdego
profilu), API: `/api/grants/*`.

## Źródła — tylko prawdziwe, bez atrap

Rejestr źródeł (`src/domain/grants.ts`, `GRANT_SOURCES`):

| Źródło | Kanał | Pobieranie |
|---|---|---|
| Portal Funduszy Europejskich (Wyszukiwarka Dotacji) | portal | brak zweryfikowanego oficjalnego RSS/API naborów (stan 2026-12-14) — katalog do sprawdzenia ręcznego |
| NIW-CRSO | portal | konkursy na portalu; wnioski w Systemie Obsługi Dotacji grantodawcy; brak feeda RSS |
| gov.pl / BIP urzędów | portal | kanał zależy od urzędu; operator może dodać zweryfikowany feed |
| PARP | portal | harmonogram na portalu; brak zweryfikowanego feeda |
| NCBR | portal | konkursy na portalu grantodawcy |
| Konkursy samorządowe (BIP JST) | portal | brak agregacji — nabór dodaje się ręcznie z linkiem |

Zasada: **SALDO nie scrapuje portali i nie udaje automatycznego
pobierania tam, gdzie oficjalnego kanału nie ma.** Automatyczne
pobieranie działa dla:

- feedów RSS/Atom skonfigurowanych przez operatora w `SALDO_GRANT_FEEDS`
  (JSON: id, name, grantor, feedUrl https) — adapter `parseFeedItems`,
- feeda fixture w testach (`SALDO_GRANT_FIXTURE_FILE`, tylko poza
  produkcją, za strażnikiem `fixturesAllowed`).

Każde odświeżenie zapisuje przebieg w `grant_feed_runs` (ok / error /
not_configured) — UI pokazuje prawdziwy stan źródła.

## Kandydatury → nabory

Pozycja z feeda trafia do `grant_feed_candidates` jako **kandydatura**
(tytuł, link, data publikacji). Dopiero człowiek — po lekturze
regulaminu — promuje ją do monitorowanego naboru, podając grantodawcę,
**prawdziwy termin** i link do regulaminu. Promocja bez terminu jest
odrzucana (422): SALDO nie zgaduje terminów, budżetów ani kryteriów
z opisów feedów. Nabór ręczny (istniejąca droga w module NGO) działa
jak dotąd i również wymaga linku do regulaminu.

## Dopasowanie do profilu

Deterministyczna punktacja 0–100 (`scoreGrantMatch`) z uzasadnieniem
każdej składowej:

- grupa docelowa vs profil (PRIVATE/JDG/COMPANY/FOUNDATION + podtyp
  NGO: fundacja/stowarzyszenie) — 40 pkt; brak zgodności = niekwalifikowalny,
- region (preferencje grantowe organizacji; pusty zakres naboru =
  ogólnopolski) — 20 pkt; niezgodność regionu = niekwalifikowalny,
- branża/temat (preferencje vs zakres naboru) — 20 pkt,
- czas do terminu — 10 pkt; budżet znany z regulaminu — 10 pkt.

Wyniki zapisywane w `grant_matches` (score, eligible, reasons,
days_to_deadline). Termin naboru jest typowany `official` (urzędowy
z regulaminu) — nigdy nie jest terminem ustawowym ani przewidywanym.
Dla dopasowania ≥50 i terminu ≤14 dni SALDO wysyła powiadomienie
alertowe do właścicieli/adminów organizacji (deduplikacja 7 dni).

## Komplet wniosku

`grant_applications` + `grant_application_items`:

- kreator tworzy komplet z naboru: dane organizacji z profilu,
  checklistę zależną od profilu (m.in. formularz grantodawcy, budżet
  projektu, oświadczenie ZUS/US, statut i wypis KRS dla NGO, wypis
  CEIDG dla JDG), wnioskowaną kwotę,
- pozycję checklisty oznacza się jako obecną, opcjonalnie podpinając
  dokument z modułu Dokumenty jako dowód (Evidence ID),
- **kompletność blokuje status „gotowy”**: brak wymaganej pozycji =
  422 z listą braków; edycja pozycji cofa status `ready` do `draft`,
- kontrola spójności budżetu: wnioskowana kwota + wkład własny nie
  mogą przekroczyć budżetu projektu,
- pismo przewodnie generowane z szablonu z danymi organizacji;
  dokumenty ze wsparciem AI mają stopkę AI (patrz LIABILITY_AI.md).

## Wysyłka — uczciwie

Nie istnieje autoryzowana integracja wysyłkowa SALDO z portalami
grantodawców. Dlatego:

- pakiet pobierasz jako **ZIP z manifestem** (`/package`): manifest
  JSON (kompletność, pozycje z dowodami, termin i kanał złożenia),
  pismo przewodnie, lista kontrolna, wykaz dokumentów w SALDO,
- status kompletu to **„do złożenia ręcznie”**; po faktycznym
  złożeniu oficjalną drogą użytkownik oznacza `submitted_manual`
  — wyłącznie ze świadomym potwierdzeniem człowieka (`confirm=true`),
- status `submitted_integration` istnieje w schemacie na przyszłość:
  zostanie użyty dopiero, gdy pojawi się autoryzowana integracja
  i akceptacja człowieka w PCAFE. SALDO nigdy nie zapisuje wysyłki,
  której nie było.

## Testy

- Jednostkowe `tests/grants.test.ts`: parser RSS/Atom, walidacja
  feedów operatora, punktacja i niekwalifikowalność, alert terminu,
  checklista per profil, blokada kompletności, stopka pisma, kanał
  wysyłki.
- E2E (sekcja GRANTS): katalog źródeł → (fixture) kandydatura →
  promocja z terminem → dopasowanie → komplet z brakami (422) →
  uzupełnienie → gotowy → pakiet ZIP → złożenie ręczne z confirm.

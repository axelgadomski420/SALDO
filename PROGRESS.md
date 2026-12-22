# MAGAZYN TREŚCI W SALDO — przyrost E0+E1 (gałąź `magazyn-e1`)

Zlecenie: zaimplementować Z GŁOWĄ (CORE = sędzia na 3 bramkach) etapy E0
(pomiary-bramka) i E1 (magazyn kawałków w trybie cienia) z planu
`~/workspace/axui-audyt-2026-12-22/MAGAZYN-w-SALDO-plan.md`.
Worktree: `~/workspace/saldo-magazyn`, gałąź `magazyn-e1` od HEAD `ab9446f`.
ZERO deployu, ZERO pusha, ZERO merge — wysyłka należy do czatu głównego.

## Stan kroków

- [x] **Krok 0 — rozpoznanie** (2026-12-22 ~14:30): przeczytane plan wdrożenia,
  projekt magazynu i analiza konwertera. Ustalony przepływ zapisu dokumentu:
  `storeDocumentBytes` w `src/server/documents/ingest.ts` (walidacja →
  sha256 → dedup per org → `storage.put` → INSERT `documents` → audyt →
  ekstrakcja fire-and-forget). Magazyn w E1 wiesza się w tym samym miejscu
  co ekstrakcja: po zapisie, w cieniu, bez wpływu na przyjęcie.
  Magazyn obiektów: interfejs `DocumentStorage` (`src/server/documents/storage.ts`),
  prefiks docelowy `chunks/<org_id>/<sha256>` w istniejącym buckecie.
  Migracje: pliki `db/migrations/NNNN_*.sql`, ostatnia 0063 → magazyn = 0064.
  Kanał sędziego: CORE `POST /v1/core/sessions` + `.../turns`, klucz aplikacji
  „muse" z `~/workspace/saldo-keys/core-muse-key.env` (wartość klucza nigdy
  nie trafia do tego pliku ani raportów).
  Środowisko pomiarowe: node v24.22.1 (ma `node:zlib` zstd + słownik),
  `/usr/bin/zstd` dostępny.

- [x] **Krok 1 — kanał sędziego CORE** (2026-12-22 ~14:40): healthz ok
  (produkcja CORE 0.47.0), sesja tekstowa kluczem „muse" działa (silnik DO),
  tura testowa obsłużona (groq gpt-oss-120b, brain_mode full). Pomocnik:
  `/tmp/core-judge.mjs` (klucz z pliku env, nigdy niewypisywany).
- [x] **Krok 2 — E0 pomiary** (2026-12-22 ~14:55): moduł `src/domain/docStore.ts`
  (FastCDC gear 512/2048/8192, cięcie sekcyjne, Merkle, delty) + harness
  `scripts/doc-store-e0.mjs`; raport `docs/DOC-STORE-E0-POMIARY.md`.
  Liczby: kompresja zstd+słownik **3,81× FastCDC / 2,78× sekcje** (bramka
  ≥2,5× spełniona); dedup na próbce mieszanej **12,5% (bramka ≥20%
  NIESPEŁNIONA)**, w rodzinie szablonowej 74,8–77,9%, na małych XML
  0–9%; delty lokalne 10–18% wersji. Próbka bez prawdziwych dokumentów
  organizacji (nie istnieją jeszcze) — F/F2 syntetyczne, U symulowane,
  wszystko oznaczone w raporcie.

- [x] **Krok 3 — bramka CORE nr 1** (2026-12-22 ~15:00): werdykt
  **BUDOWAĆ PO POPRAWKACH** (dosłownie w sekcji bramek niżej). Warunki
  1–4 odebrane; warunek 1 domknięty przeliczeniem: próbka reprezentatywna
  (rodziny szablonowe + wersje) = dedup **59,4%** ≥ 20%.

**Następny krok:** bramka CORE nr 3 — przegląd końcowy przyrostu;
potem commity na gałęzi `magazyn-e1` i raport końcowy.
**Stan wznowienia:** WSZYSTKO DOMKNIĘTE: E0, bramki CORE 1–3 (werdykty
dosłownie w sekcji bramek), budowa E1, testy 16/16 magazynu i pełna
suita 1152/1083/0 fail, typecheck czysty, commity na gałęzi
`magazyn-e1`. Czeka na czat główny: (a) bramka wdrożeniowa z bramki 3
pkt 1 — migracje 0001–0064 na prawdziwym PostgreSQL + test integracyjny
magazynu na PG PRZED włączeniem flagi; (b) wybór organizacji
pilotażowej i ustawienie DOC_STORE_SHADOW/DOC_STORE_SHADOW_ORGS;
(c) merge i deploy paczki. ZERO deployu/pusha z tego worktree.

## Bramki CORE (werdykty dosłownie)

### Bramka 1 — werdykt E0 (sesja CORE 4764f868, 2026-12-22 ~15:00, groq gpt-oss-120b, brain_mode full)

> **Werdykt:** BUDOWAĆ PO POPRAWKACH.
>
> **Uzasadnienie liczbowe:**
> - Całkowita deduplikacja na próbce wyniosła 12,5 % – poniżej wymaganego progu 20 %, więc etap E0 nie spełnia bramki.
> - Jednak w grupie dokumentów szablonowych (umowy) dedup sięga 74,8 % (FastCDC) i 77,9 % (sekcje), co wskazuje, że przy odpowiednim profilu danych magazyn może przynieść znaczne oszczędności.
> - Koszt wersji‑delta w typowych aneksach to 11,5‑17,8 % (FastCDC) / 10,4‑14,0 % (sekcje) – akceptowalny poziom, ale przy rozproszonych edycjach rośnie do 58,9‑84,2 % (FastCDC), co wymaga kontroli.
> - Indeks sekcji generuje znaczny narzut (≈224 KB) w porównaniu z FastCDC (≈38 KB), co może obniżyć korzyści dedup przy dużej liczbie małych kawałków.
>
> **Warunki / poprawki (do spełnienia przed uruchomieniem E1):**
> 1. **Przeliczyć bramkę dedup na próbce reprezentatywnej dla docelowego scenariusza** – wykluczyć unikalne dokumenty (M) i mikro‑XML (F, F2); skoncentrować się na rodzinach szablonowych i wersjach, aby uzyskać realny wskaźnik dedup.
> 2. **Dostosować parametry chunkingu** – rozważyć większy minimalny rozmiar kawałka (>512 B) lub hybrid‑chunking, aby zwiększyć skuteczność dedup w małych plikach XML.
> 3. **Zredukować narzut indeksu** – wybrać FastCDC jako domyślny algorytm w trybie cienia lub wprowadzić kompresję indeksu, aby ograniczyć koszt ~224 KB przy sekcjach.
> 4. **Przeprowadzić test pilota z jedną organizacją** z flagą wyłączającą dostęp do cienia, aby zebrać rzeczywiste dane o dedup i kosztach delty przed pełnym wdrożeniem.
>
> **Największe ryzyko:** wynik dedup oparty na syntetycznej próbce może znacznie zawyżać rzeczywistą efektywność w środowisku produkcyjnym, prowadząc do nieuzasadnionych inwestycji w magazyn.

**Odpowiedź wykonawcy na warunki (co zrobiono / jak spełnione):**
1. Przeliczone: próbka reprezentatywna (rodzina szablonowa U + para wersji
   v1/v2 dokumentu z edycją lokalną, 8 dokumentów, 276 553 B) daje dedup
   **59,4%** (FastCDC) — bramka ≥20% spełniona na próbce docelowego
   scenariusza. Liczby syntetyczne nadal oznaczone jako syntetyczne;
   prawdziwą weryfikacją jest warunek 4 (pilot).
2. Rozważone i rozstrzygnięte pomiarowo: podniesienie CDC_MIN pogorszyłoby
   delty dokumentów średnich; zamiast tego w E1 wchodzi reguła
   **dokument < 4096 B treści kanonicznej = jeden kawałek** (dedup małych
   XML i tak robi dedup całych plików w `documents`). Hybryda sekcji —
   przedmiot bramki 2.
3. Spełnione kierunkowo: rekomendacja FastCDC jako metody domyślnej E1
   (rozstrzyga bramka 2); indeks kawałków to wiersze D1, nie osobny blob.
4. Spełnione konstrukcyjnie w E1: flaga `DOC_STORE_SHADOW` (off domyślnie)
   + lista organizacji pilotażowych `DOC_STORE_SHADOW_ORGS`; wybór
   organizacji pilota należy do wdrożenia (czat główny), nie do tego
   przyrostu.

### Bramka 2 — wybór metody cięcia (sesja CORE efac3914 + dogrywka 8de7b228, 2026-12-22 ~15:10)

Odpowiedź główna (dosłownie; odpowiedź urwała się w połowie ostatniego
punktu uzasadnienia — pełna treść tury pobrana z zapisu sesji, urwanie
jest w samym zapisie CORE, nie w odczycie):

> **Werdykt: C – hybryda (FastCDC jako metoda magazynowa + sekcje zachowane wyłącznie jako metadane kotwic w manifeście).**
>
> **Uzasadnienie liczbowo**
> - **Kompresja:** FastCDC osiąga 3,81‑× (z słownikiem) vs 2,78‑× dla sekcji; bez słownika 2,19‑× vs 1,38‑× (sekcje nie spełniają wymogu 2,5‑×).
> - **Deduplication:** przy typowej próbce docelowej FastCDC daje 59,4 % redukcji, sekcje 77,9 % tylko w rodzinie szablonowej; przy rozproszonych edycjach (co 10‑ty akapit) FastCDC zachowuje 58,9‑84,2 % dedup przeciwko 16,6‑63,2 % sekcji – więc w najgorszych scenariuszach edycji FastCDC jest równy lub lepszy. [uwaga wykonawcy: CORE przestawił tu etykiety — 58,9–84,2% to KOSZT delty FastCDC, a 16,6–63,2% koszt delty sekcji; wniosek werdyktu mimo to spójny z resztą uzasadnienia: kompresja i indeks]
> - **Rozmiar indeksu:** FastCDC → ~38 KB (531 kawałków, 12,6 % < 512 B); sekcje → ~224 KB (3106 kawałków [tekst urwany w zapisie sesji]

Dogrywka (pytania 2 i 3 z bramki 2; dosłownie):

> 1. Nie mam danych o konkretnym progu liczby sekcji, więc nie mogę podać dokładnego limitu, przy którym miałaby zmienić się metoda cięcia; hybryda C jest zazwyczaj wystarczająca, ponieważ łączy szybkie rozpoznawanie (FastCDC) z lekkimi metadanymi w manifeście, eliminując potrzebę dodatkowego podziału.
> 2. W pakiecie nie ma określonych mierników E1/E2; typowo potrzebne byłyby np. średni czas dostępu, zużycie pamięci i wskaźnik fragmentacji, ale nie mam ich w dostępnych danych.

**Decyzje wykonawcy w miejscach, gdzie sędzia się wstrzymał** (do oceny
na bramce 3):
- Próg przełączania metody: BRAK w E1. Hybryda C obowiązuje dla wszystkich
  klas dokumentów; drobnoziarniste akty prawne należą do strefy wspólnej
  operatora (etap E5 planu), nie do cienia E1. Reguła <4096 B = jeden
  kawałek załatwia mikro-dokumenty.
- Mierniki pilota (E1 zapisuje je konstrukcyjnie w rekordzie wersji):
  (1) dedup % na prawdziwych dokumentach organizacji (nowe kawałki /
  wszystkie kawałki per wersja), (2) koszt delty na prawdziwych kolejnych
  wersjach, (3) udział dokumentów `brak_tresci` i narzut czasu przyjęcia.
  Rekord wersji ma kolumny `chunk_count`, `new_chunk_count`, `new_bytes`
  dokładnie po to, by te liczby dało się policzyć z produkcji cienia
  bez dodatkowej instrumentacji.

- [x] **Krok 4 — budowa E1** (2026-12-22 ~15:20–15:50): migracja
  `db/migrations/0064_doc_store.sql` (5 tabel obok `documents`:
  org_keys — tylko projekt pól pod E3/E4, chunks, versions, chunk_refs,
  journal; dedup konstrukcyjnie wewnątrz organizacji: PK
  (organization_id, sha256) + prefiks klucza `chunks/<org_id>/`);
  `src/server/documents/docStoreShadow.ts` (zapis cienia nigdy nie
  rzuca na zewnątrz, odtworzenie z pełną weryfikacją hashy i Merklego,
  flaga `DOC_STORE_SHADOW` + `DOC_STORE_SHADOW_ORGS`, treść kanoniczna
  z tego, co SALDO już czyta: XML/CSV/MT940 wprost, PDF przez
  extractPdfText, obrazy uczciwie `brak_tresci`); hak fire-and-forget
  w `storeDocumentBytes` na ścieżce świeżego zapisu i duplikatu.
  Decyzja wykonawcy (do bramki 3): kawałki zapisywane BEZ kompresji
  (compression='none') — hash liczony przed kompresją, więc włączenie
  zstd ze słownikiem produkcyjnym nie wymaga migracji danych; słownik
  z E0 jest artefaktem pomiarowym, nie produkcyjnym.
  `schema-meta.json` uzupełniony o 5 tabel ręcznie, wzorem dopisania
  migracji 0063 (regeneracja z PG przy wdrożeniu). Typy kolumn
  dopasowane do rejestru globalnego (hashe jako text jak audit_events,
  details jsonb, sequence int8, size_bytes int8).
  Znane ograniczenie: migracja niezweryfikowana na żywym PostgreSQL
  (brak PG w piaskownicy; DDL idzie wzorcami migracji 0063, pełne
  zastosowanie 0001–0064 robi CI czatu głównego).

- [x] **Krok 5 — testy** (2026-12-22 ~15:50, finalny bieg ~16:10):
  `tests/doc-store.test.ts` — 16/16 (determinizm i granice CDC,
  lokalność edycji <5%, kotwice, delta roundtrip, Merkle, izolacja
  orgów w kluczu, łańcuch dziennika, pełny przepływ cienia na fake
  pool + LocalDocumentStorage: dedup między dokumentami, odtworzenie
  bit w bit, TEST SABOTAŻOWY — podmiana bajtu kawałka wykrywana przy
  odczycie, flaga off = zero zapisów, brak_tresci dla obrazu,
  ogłoszenie aktywacji cienia w logach). Typecheck czysty. Pełna suita
  worktree po wszystkich zmianach: **1152 testy, 1083 pass, 0 fail,
  69 skip** wobec bazy HEAD **1136 / 1067 / 0 / 69** — przyrost to
  dokładnie +16 nowych testów magazynu, zero regresji. Po drodze suita
  wyłapała brak wpisów DOC_STORE_SHADOW* w `.env.example` (test
  env-template) — dopisane.

### Bramka 3 — przegląd końcowy przyrostu (sesja CORE d6775c43, 2026-12-22 ~16:00, groq gpt-oss-120b, brain_mode full)

Odpowiedź dosłownie z zapisu sesji (uwaga: zapis tury w CORE kończy
się w połowie zdania punktu 4 — urwanie jest w samym zapisie sesji,
identycznie jak na bramce 2; dalszej części nie ma):

> **Werdyt:** **POPRAWIĆ** – przyrost nie jest jeszcze kompletny, ponieważ wymaga kilku niezbędnych poprawek przed przyjęciem do SALDO.
>
> **Konkretne poprawki (lista):**
>
> 1. **Weryfikacja migracji na żywym PostgreSQL**
>    - Uruchomić pełny zestaw testów integracyjnych (sprawdzenie DDL, integralności danych, odtworzenia wersji) na rzeczywistym klastrze PostgreSQL, a nie tylko w środowisku CI.
>    - Zweryfikować, że wszystkie tabele (`doc_store_chunks`, `doc_store_versions`, `doc_store_chunk_refs`, `doc_store_journal`, `doc_store_org_keys`) zostały utworzone z prawidłowymi indeksami i kluczami, a migracja danych zachowuje spójność pomiędzy organizacjami.
>
> 2. **Planowane włączenie kompresji w module cienia**
>    - Choć brak kompresji w fazie cienia nie blokuje przyrostu (hash jest liczony przed kompresją), warto przygotować mechanizm przełączania na zstd + FastCDC po zatwierdzeniu cienia, aby nie powielać niepotrzebnie nie‑skompresowanych danych w produkcji.
>
> 3. **Monitorowanie flagi `DOC_STORE_SHADOW`**
>    - Dodać logowanie i alerty, które wykryją przypadkowe włączenie flagi w środowisku produkcyjnym (obecnie „domyślnie wyłączona").
>    - Zapewnić, że przy wyłączonej fladze nie dochodzi do zapisu w podwójnym trybie, co mogłoby zwiększyć zużycie I/O.
>
> 4. **Opcjonalny próg cięcia dla dużych dokumentów**
>    - Aktualnie reguła `<4096 B = jeden kawałek` obowiązuje dla wszystkich klas, co może powodować nadmierną liczbę małych fragmentów przy bardzo dużych plikach. Rozważ wprowadzenie progu (np. 64 KB) po którym stosuje się pod [zapis urwany w sesji CORE]

**Rozstrzygnięcia wykonawcy wobec poprawek:**
1. **PRZYJĘTA jako warunek wdrożeniowy, niewykonalna w tym przyroście:**
   w piaskownicy wykonawcy nie ma PostgreSQL, a zakres zadania to kod
   w worktree bez deployu. Zapisane jako twarda bramka dla czatu
   głównego przed włączeniem flagi gdziekolwiek: zastosowanie migracji
   0001–0064 na prawdziwym PG + test integracyjny magazynu na PG
   (repo ma w CI krok „migrations and e2e on PostgreSQL"). Kod przyrostu
   tego nie zastępuje i nie udaje, że zastępuje.
2. **PRZYJĘTA na poziomie projektu, plan przełączenia zapisany:**
   mechanizm jest przygotowany konstrukcyjnie (hash przed kompresją,
   kolumny compression/dict_version/size_stored, stare kawałki 'none'
   zostają ważne). Plan: (a) słownik produkcyjny jako osobny,
   wersjonowany artefakt budowany z korpusu pilota; (b) zstd w runtime
   Workera (wasm) jako osobny przyrost z własnymi testami; (c) przełączenie
   per organizacja pilotażowa, bez przepisywania istniejących kawałków.
   Implementacja zstd w tym przyroście byłaby pozorem (brak zweryfikowanej
   ścieżki wasm w tym repo) — nie wchodzi.
3. **WDROŻONA w tym przyroście:** pierwsze użycie cienia dla organizacji
   ogłasza się w logach środowiska (`console.warn` z id organizacji,
   raz na organizację na proces; console trafia do logów Workera),
   a trwały ślad aktywności dają wpisy dziennika magazynu. Gwarancja
   „flaga off = zero zapisów" jest pokryta testem. Test ogłoszenia
   dopisany (16. test magazynu).
4. **ODRZUCONA z uzasadnieniem:** przesłanka jest odwrócona — reguła
   <4096 B dotyczy MAŁYCH dokumentów, a duże tnie FastCDC z twardym
   sufitem kawałka 8192 B, więc rozmiar fragmentu jest ograniczony
   przy każdej wielkości dokumentu; patologia małych fragmentów
   należała do metody sekcyjnej (3106 kawałków, 83% <512 B) i była
   powodem jej odrzucenia na bramce 2. Próg 64 KB z większymi kawałkami
   pogorszyłby granulację dedup dokładnie w największych dokumentach.
   Zamiast progu: liczba kawałków i nowe bajty każdej wersji są
   zapisywane w rekordzie wersji, więc pilot zmierzy realną fragmentację.

Na pytanie 2 bramki CORE odpowiedział wprost w punkcie 2 listy:
brak kompresji w fazie cienia NIE blokuje przyrostu. Pytanie 3
(zagrożenia dla potoku przyjęcia) nie dostało osobnej odpowiedzi;
konstrukcyjnie: cień jest fire-and-forget po zapisie, nigdy nie rzuca
do potoku, flaga domyślnie wyłączona — a jedyny nowy kod na ścieżce
przyjęcia to dwa wołania `void maybeShadowDocument(...)`.

## Dziennik

- 2026-12-22 ~14:30 — start: worktree utworzony, rozpoznanie zrobione.
- 2026-12-22 ~14:40 — kanał CORE zweryfikowany na żywo.
- 2026-12-22 ~14:55 — E0 domknięte pomiarowo; raport w docs/. Bramka
  dedup nie przechodzi na próbce mieszanej — decyzja idzie do sędziego.

## Bramka wdrożeniowa 1 — DOMKNIĘTA na prawdziwym PostgreSQL (2026-12-22, paczka B programu „Duma")

Warunek z bramki CORE nr 3 pkt 1 („migracje 0001–0064 na prawdziwym
PostgreSQL + test integracyjny magazynu na PG — PRZED włączeniem flagi
gdziekolwiek") został wykonany i udowodniony:

- **Środowisko:** prawdziwy PostgreSQL 19.0 (lokalne binaria w VM,
  baza testowa `saldo_doc_store_test` na 127.0.0.1:54329, użytkownik
  testowy, auth trust; koszt 0 zł, żaden dostawca zewnętrzny).
- **Migracje:** 0001–0064 zastosowane PRAWDZIWYM runnerem SALDO
  (`scripts/migrate.mjs`, transakcja per migracja, checksumy SHA-256):
  `schema_migrations` = 64 wiersze, bieżąca wersja 64 (`doc_store`),
  `migrationStatus` = 0 oczekujących; istnieje komplet 5 tabel
  `doc_store_*` (chunks, chunk_refs, versions, journal, org_keys).
- **Nowy test:** `tests/doc-store-pg.test.ts` (uruchomienie:
  `SALDO_DOC_STORE_TEST_DATABASE_URL=... npm run test:doc-store-pg`) —
  **9/9 pass** na prawdziwym PG (poprzednio magazyn miał wyłącznie
  FakePool w pamięci): zapis w cieniu end-to-end na PG + dysk,
  odtworzenie bit w bit, duplikat idempotentny, mała edycja drugiego
  dokumentu = delta <5% treści i ≤2 nowe kawałki (dedup wewnątrz
  organizacji), ta sama treść w drugiej organizacji = komplet nowych
  kawałków (izolacja), `brak_tresci` bez kawałków, **podmieniony bajt
  kawałka wykryty** przy odtworzeniu (DocStoreIntegrityError),
  **podmieniony wpis dziennika w bazie wykryty** (verifyOrgJournal=false),
  flaga domyślnie OFF.
- **Brak regresji:** pełna suita worktree po zmianie: 1161 testów,
  1083 pass, **0 fail**, 78 skipped (w tym 9 testów PG pominiętych
  uczciwie bez env — domyślny `npm test` bez bazy zostaje zielony);
  testy magazynu na FakePool nadal 16/16; typecheck czysty.
- **Flaga:** `DOC_STORE_SHADOW` zostaje WYŁĄCZONA wszędzie
  (wrangler.jsonc jej nie ustawia; `.env.example` ma puste wartości).

**Co zostaje do włączenia pilota (nazwane wprost, NIE zrobione tu):**
(1) bramka 2 CORE — wybór organizacji pilotażowej (organizacja testowa
właściciela, nie płacący klient); (2) bramka 3 CORE / decyzja właściciela
— ustawienie `DOC_STORE_SHADOW=on` + `DOC_STORE_SHADOW_ORGS=<org_id>`
w środowisku pilota; (3) merge `magazyn-e1` do `main` i deploy w paczce
czatu głównego drogą bez kart. Do tego czasu dotychczasowy przepływ
`documents` działa bez zmian, a magazyn jest martwą, nieszkodliwą
dokładką (migracja 0064 + tabele + prefiks `chunks/`).

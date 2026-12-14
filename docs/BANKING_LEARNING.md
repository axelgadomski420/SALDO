# SALDO BANKING + LEARNING — połączenia bankowe i samouczenie

Stan na **2026-12-14** (migracja `0024`). Rozbudowa bankowości read-only
i samouczenia. **Płatności nadal są poza zakresem** — SALDO nie wykonuje
przelewów; wymagałoby to licencji/dostawcy płatniczego i osobnej oceny
prawnej. SALDO nigdy nie przechowuje danych logowania do bankowości
internetowej — zgoda odbywa się w banku, przez dostawcę Open Banking.

## Źródła oficjalne (weryfikacja 2026-12-14)

- Kontomatik: https://developer.kontomatik.com/docs/,
  https://developer.kontomatik.com/first-steps/ais-multiple-access/,
  https://developer.kontomatik.com/first-steps/signin-widget/,
  https://developer.kontomatik.com/first-steps/api-limitations/,
  https://developer.kontomatik.com/faq/,
  https://developer.kontomatik.com/coverage
- Salt Edge Account Information API v6: https://docs.saltedge.com/,
  https://docs.saltedge.com/v6/changelog/,
  https://blog.saltedge.com/salt-edge-gateway-api-ais-update-version-6/
- PSD2 SCA: rozporządzenie delegowane (UE) 2018/389 zmienione
  rozporządzeniem 2022/2360 (stosowane od 25.07.2023); EBA/RTS/2022/03.

## PSD2 SCA — 90/180 dni

Pierwotnie RTS (2018/389) wymagały SCA przy pierwszym dostępie do
informacji o rachunku i co najmniej co 90 dni. Zmiana 2022/2360 wprowadziła
obowiązkowe zwolnienie SCA przy dostępie przez AISP (art. 10a, przy
spełnieniu warunków) i wydłużyła odnowienie SCA z 90 do **180 dni** — zarówno
przez AISP, jak i bezpośrednio. Bank może zastosować SCA przy obiektywnie
uzasadnionym podejrzeniu nieautoryzowanego dostępu.

Wniosek projektowy: zgoda AIS trwa maks. 180 dni, a jej odnowienie wymaga
SCA właściciela rachunku w banku. **SALDO nie może odnowić zgody
samodzielnie** — dlatego system alertuje przed wygaśnięciem (poziomy:
`notice` ≤30 dni, `warning` ≤14 dni, `critical` ≤3 dni, `expired`), a agent
BANKING zgłasza wygasające zgody jako ustalenia.

## Dostawcy za wspólnym interfejsem

Interfejs `BankingProvider` obsługuje dwa kształty zgody:

- `redirect-list` (Salt Edge): po zgodzie w Connect SALDO listuje połączenia
  klienta i importuje rachunki/transakcje.
- `session-import` (Kontomatik): powrót z `redirectionId` jest wymieniany na
  sesję i pierwszy import (Default Import), a token Multiple Access jest
  przechowywany wyłącznie jako zaszyfrowany sekret połączenia.

Wybór dostawcy jest per połączenie; domyślnie pierwszy skonfigurowany
(Salt Edge, potem Kontomatik). Bez kluczy dostawca jest **jawnie
nieskonfigurowany** — UI i API mówią to wprost, import wyciągów MT940/CSV
działa dalej. Żaden adapter nie jest atrapą: bez poświadczeń nie udaje
połączenia.

### Kontomatik (drugi adapter)

Wg oficjalnej dokumentacji:

- Dostęp do API wymaga podpisanej umowy z umową powierzenia danych; potem
  dostęp do Insight, Client ID, klucze API i whitelist serwerów. To decyzja
  i formalność po stronie właściciela — kod jej nie zastąpi.
- Środowiska: test `https://test.api.kontomatik.com`, produkcja
  `https://api.kontomatik.com`, prefiks `/v1/`; auth nagłówkiem `X-Api-Key`,
  wywołania tylko z whitelisted serwerów.
- SignIn Redirection: `POST /v1/signin/redirection` (JSON, `redirectUri`,
  `ownerExternalId`, `country=pl`, `locale=pl`, `psd2.accessMode=MULTIPLE`),
  zwraca `redirectionId` i `redirectionLink`; status przez
  `GET /v1/signin/redirection-status`. Pierwszy import to jedyna okazja na
  historię >90 dni (maks. 5 lat wstecz); kolejne importy ograniczone do
  ostatnich 90 dni.
- Default Import: `POST /v1/command/default-import.xml`, polling
  `GET /v1/command/{id}.xml` co 3 s (maks. ~90 s) do stanu finalnego.
  Wynik to XML Owner Data Model (konta i transakcje; dane właścicieli celowo
  nie są persistowane). Kwoty decimal string → grosze bez floatów.
- AIS Multiple Access: dane do 4×/dobę przez maks. 6 miesięcy / token ważny
  do 180 dni (limit PSD2; przekroczenie = `MultipleAccessLimitExceeded`).
  Reuse: `POST /v1/command/reuse-multiple-access.xml`; odwołanie:
  `POST /v1/command/delete-multiple-access.xml` (204).
- Brak stabilnego ID transakcji u dostawcy — `externalId` jest hashem treści,
  więc ponowny import jest idempotentny.
- **Brak webhooków AIS w oficjalnej dokumentacji** — model to polling
  i redirection status. SALDO świadomie nie tworzy endpointu webhook
  Kontomatika.
- Mock bank KontoBank istnieje tylko w środowisku testowym; Kontomatik nie
  dostarcza prawdziwych kont do testów produkcyjnych. Testy adaptera są na
  fixture w kształcie udokumentowanego modelu + mockowanym `fetch`.
- Dokładny termin wygaśnięcia zgody nie jest wystawiany przez API — SALDO
  zapisuje `teraz + 180 dni` i flaguje datę jako szacunkową
  (`consent_expires_estimated`); bank może ją skrócić, a martwa zgoda ujawnia
  się przy imporcie i połączenie przechodzi w `expired`.
- `createCustomer` zwraca identyfikator SALDO jako `ownerExternalId` — API
  nie ma wywołania tworzenia klienta; jest to opisane uczciwie w kodzie.
- Cache importu w pamięci adaptera (10 min), żeby listowanie kont/transakcji
  nie zużywało limitu 4/dobę. Błędy mapowane: limit → 429
  `banking_sync_limit`, martwa zgoda/sesja → 409 `banking_consent_expired`.

Konfiguracja: `KONTOMATIK_API_KEY`, `KONTOMATIK_CLIENT_ID`,
`KONTOMATIK_BASE_URL` (domyślnie `https://api.kontomatik.com`).

### Salt Edge v6 (uzupełnienia)

- Zgoda: `consent.period_days`, scopes `holder_info|accounts|transactions`;
  w v6 okres zgody w Europie do 180 dni; odwołanie
  `PUT /api/v6/consents/{consent_id}/revoke`.
- Callbacki: POST JSON z polem `data`, nagłówek `Signature` = base64
  RSA-SHA256 z `callback_url|post_body`, podpisane kluczem prywatnym
  Salt Edge; `Signature-key-version` wskazuje wersję klucza publicznego.
  Callbacki tylko na porty 80/HTTP (test/pending) i 443/HTTPS.
- Webhook SALDO: `POST /api/banking/webhooks/saltedge/[event]`
  (`success|failure|notify|destroy`). Weryfikacja podpisu jest obowiązkowa:
  bez `SALT_EDGE_CALLBACK_PUBLIC_KEY` endpoint odmawia 503, zły podpis → 401
  i zapis zdarzenia; `success`/`notify` → synchronizacja połączenia,
  `failure` → błąd i licznik, `destroy` → `revoked`. Idempotencja po hashu
  payloadu. Klucz publiczny callbacków trzeba pobrać z panelu Salt Edge
  (dla v6 zaktualizowany) — po stronie właściciela.

## Synchronizacja, zgody, salda

- Harmonogram OPERATORA: zadanie `banking-sync` synchronizuje aktywne
  połączenia z wymagalnym `next_sync_at`; interwał per połączenie 6–168 h
  (min. 6 h z limitu PSD2 4/dobę). Błędy per połączenie nie przerywają
  całości; nieskonfigurowani dostawcy są pomijani jawnie. Po błędzie
  `next_sync_at = +6 h`, licznik `sync_failures++`; martwa zgoda → `expired`.
  Każda próba zapisuje `bank_sync_runs`.
- Odwołanie zgody (`POST /api/banking/connections/[id]/revoke`) woła
  dostawcę i zatrzymuje synchronizację; status `revoked`.
- Saldo bieżące z datą i źródłem (`balance_source`, `balance_updated_at`),
  wykrywanie rachunków walutowych (`is_foreign_currency`), data ostatniej
  transakcji. IBAN nadal tylko maskowany + SHA-256 hash.

## Deduplikacja między źródłami

Ta sama transakcja z dostawcy i z importu wyciągu zwija się w jeden wiersz:
canonical bez `externalId` (konto, data, kwota, waluta, złożony tytuł,
złożony kontrahent) + porównanie z istniejącymi wierszami tego samego
dnia/kwoty/waluty dla danych legacy bez `cross_source_hash`.

**Znane ograniczenie:** dwie naprawdę identyczne transakcje tego samego
dnia/konta/kwoty/tytułu zwijają się w jedną — ten sam kompromis co
dotychczasowy dedupe wyciągów. Anomalia duplikatu płatności łapie więc
powtórki z innych dni (≤7 dni) lub innych kont/tytułów.

## Kategoryzacja ucząca się z korekt

- Korekta kategorii transakcji **z kontrahentem** tworzy/aktualizuje od razu
  jawną aktywną regułę `counterparty_name` (widoczną w `/banking`, usuwalną) —
  kolejna transakcja tego kontrahenta klasyfikuje się automatycznie.
- Korekta **tylko tytułowa** (bez kontrahenta) zapisuje dowód; reguła
  `title_contains` jest szersza, więc proponuje ją LEARNING po progu dowodów
  i akceptacji człowieka.
- Kategorie ustawowe (`zus`, `tax_office`) zawsze wygrywają z regułą
  uczącą się. Pochodzenie kategorii jest jawne (`category_source`:
  builtin/learned-rule/user).
- Reguły mają statusy `active|shadow|disabled`; shadow tylko liczy trafienia
  (hit/shadow liczniki) bez stosowania.

## Agent BANKING (15. w kolektywie)

Deterministyczne ustalenia (bez LLM): zgoda wygasła/wygasająca, nieudane
synchronizacje (≥2 z rzędu), anomalie transakcji, rosnące opłaty bankowe,
nieaktywne rachunki (>90 dni bez transakcji, tylko konta z połączeniem),
dopasowania o wysokiej pewności (score ≥85) gotowe do mandatu.

Anomalie: kwota ≥3× mediana wcześniejszych wypłat do kontrahenta (min. 3
płatności, min. 1000 zł; ≥5× = critical), nowy odbiorca ≥5000 zł bez
historii, duplikat tej samej kwoty do kontrahenta w ≤7 dni (critical).
Opłaty bankowe rosnące: ostatnie 30 dni ≥ +50% i ≥ +50 zł vs poprzednie 30.

Nowa akcja mandatowa **`confirm-bank-match`** (wykonalna w PCAFE, odwracalna,
nie rusza gotówki, confidence = score/100). BANKING zgłasza dopasowania ≥85
jako gotowe do mandatu; **mandat tworzy wyłącznie właściciel**.

## Samouczenie wzmocnione

Sześć pętli sprzężenia mierzonych 30 dni vs poprzednie 30 dni z prawdziwych
wyników: kategoryzacja, dopasowania, ekstrakcja, prognozy, windykacja
(wpłata ≤14 dni po wysłanym przypomnieniu), oferty (konwersja). Małe próby
są oznaczane, nie udawane wnioski. Dryf skuteczności agentów (spadek ≥20 pp
przy wystarczającej próbie) zgłasza alert; raport tygodniowy w briefingu
pokazuje linie pętli i alerty dryfu.

Propozycje reguł LEARNING (`learning_rule_proposals`):

- próg dowodów `RULE_PROPOSAL_EVIDENCE_THRESHOLD = 3`; sprzeczne korekty
  blokują propozycję kontrahentową;
- shadow mode przed aktywacją z porównaniem na historii
  (wouldMatch/Agree/Change; nadpisanie kategorii ustawionej przez użytkownika
  = `risky`);
- akceptacja człowieka wymagana zawsze; akceptacja propozycji kategoryzacji
  tworzy regułę, akceptacja doradczej (matching ≥90% potwierdzeń przy próbie
  ≥3 → propozycja mandatu z progiem 0,85; collections <30% przy próbie ≥5 →
  wcześniejsze/stanowcze kroki; offers konwersja <30% przy próbie ≥5 →
  przypomnienie przed wygaśnięciem) tylko zapisuje decyzję.

Granice bez zmian: **nigdy reguły podatkowe, uprawnienia ani kod**; wpływ
ograniczony i jawny; krytyczne ustalenia nigdy nie są obniżane przez tuning.

## UI

- `/banking` PL/EN: wybór dostawcy per połączenie ze statusem konfiguracji,
  alerty zgody (poziom, dni, szacunkowość), odnowienie/odwołanie zgody,
  interwał synchronizacji, reguły kategoryzacji (status, liczniki, usuwanie),
  korekta kategorii per transakcja, provenance salda konta, ostatnie sync
  runs.
- `/learning` PL/EN: skuteczność 6 pętli, propozycje reguł do
  akceptacji/odrzucenia (shadow porównanie i dowody), istniejące scorecards
  i tuning.

## Ograniczenia i decyzje właściciela

- Konta/umowy dostawców po stronie właściciela: Salt Edge (App-id/Secret,
  klucz prywatny Live, klucz publiczny callbacków) oraz Kontomatik (umowa
  z powierzeniem danych, Client ID, klucze API, whitelist serwerów).
  Bez nich adaptery są jawnie nieskonfigurowane; testy są fixture.
- Data zgody Kontomatika jest szacunkowa (maksimum PSD2 180 dni).
- Dedupe identycznych transakcji — ograniczenie opisane wyżej.
- Płatności poza zakresem bez licencji; `execute-payment` pozostaje
  zakazane w autonomii.
- Cennik PRO: osoba prywatna 149 zł brutto, spółka z o.o. 499 zł brutto, JDG 159 zł netto, NGO 499 zł netto (decyzja 2026-12-14)
  miesięcznie.

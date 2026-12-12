# SALDO — prywatność i RODO (P0-9)

Mechanizm eksportu danych, usuwania z karencją, legal hold, zgód
wersjonowanych, rejestru podprocesorów i szablonów dokumentów prawnych.
**Treści prawne są szkicami do weryfikacji prawnika** (`docs/legal/`,
strony `/legal/*`) — kod nie udaje porady prawnej, a placeholdery
`[PODMIOT]` i okresy retencji musi uzupełnić/potwierdzić właściciel
z prawnikiem przed produkcją.

## Eksport danych

- Organizacja: wyłącznie właściciel. Konto: użytkownik dla siebie.
  Eksport działa także w billingowym read-only (prawo do przenoszenia
  danych nie zależy od płatności).
- Generowanie jako zadanie OPERATORA `export-data` (konto bez
  organizacji: inline, ten sam mechanizm zadania eksportu).
- Pakiet ZIP (własny writer, wpisy stored): `README.txt`,
  `manifest.json` z sumami SHA-256, JSON per obszar (`data/*.json`:
  organizacja, członkowie, dokumenty, faktury, księgowość, podatki,
  bankowość maskowana, agenci/ustalenia/doświadczenia, briefingi,
  raporty, NGO, billing bez danych karty, audyt, zgody, legal hold),
  rejestry CSV (`csv/*.csv`, separator `;`), pliki dokumentów
  (`documents/<Evidence ID>-<nazwa>`) z `documents/manifest.json`.
- Link pobrania jednorazowy, ważny 24 h od gotowości; token zwracany
  raz przy zleceniu, w bazie wyłącznie hash SHA-256. Pobranie wymaga
  sesji zlecającego i tokenu; plik pakietu jest kasowany po pobraniu
  albo wygaśnięciu (`expireExportPackages` w purge sweep).
- Minimalizacja: zapytania wybierają jawne kolumny, a `scrubForExport`
  usuwa klucze sekretopodobne na każdej głębokości. Nigdy w eksporcie:
  hashe haseł/tokenów/kodów odzyskiwania, zaszyfrowane poświadczenia
  KSeF/banku, sekret MFA, klucze API, URL-e faktur Stripe z tokenami,
  surowy tekst ekstrakcji, dane karty. Pełne IBAN nie są przechowywane
  (maska + hash), eksport zawiera wyłącznie maskę, bez hasha.
  Sumy SHA-256 dokumentów zostają jako dowód integralności.
- Limit rozmiaru pakietu: `PRIVACY_EXPORT_MAX_BYTES` (domyślnie 512 MB);
  przekroczenie kończy zadanie jawnym błędem, nie uciętym pakietem.
- Rate limiting eksportu i usuwania (sesja + IP) w middleware.

## Usuwanie konta i organizacji

- Potwierdzenie hasłem i kodem MFA (gdy włączone). Organizacja:
  dodatkowo wpisanie dokładnie jej nazwy; wyłącznie właściciel.
- Karencja domyślnie 14 dni (`PRIVACY_DELETION_GRACE_DAYS`, 0–90)
  z cofnięciem w ustawieniach prywatności. W karencji zapisy
  organizacji są zamrożone (409), odczyt/eksport/billing działają.
- Konto jedynego właściciela organizacji nie może zostać usunięte —
  najpierw przekazanie własności albo usunięcie organizacji
  (sprawdzane przy żądaniu i ponownie przy purge).
- Przed usunięciem UI proponuje eksport. Subskrypcja Stripe jest
  anulowana natychmiast przy purge (`DELETE /v1/subscriptions/:id`);
  subskrypcja istniejąca przy nieskonfigurowanym Stripe wstrzymuje
  purge jawnym błędem, zamiast ryzykować obciążenie usuniętej firmy.
- Purge wykonuje OPERATOR `purge-deleted` (cron operatora robi też
  sweep dla kont bez organizacji) i zapisuje raport przy żądaniu:
  liczby usuniętych wierszy per tabela, pliki, anulowanie Stripe,
  kategorie zatrzymane legal hold.
- Organizacja i użytkownik zostają jako **tombstone**: nazwa/email
  zanonimizowane, NIP i hasło usunięte, członkostwa i sesje skasowane,
  referencje do użytkownika wyzerowane. Dziennik audytu jest
  anonimizowany (aktor `deleted`, szczegóły oczyszczone, oryginalny
  hash zachowany w szczegółach), a hashe przeliczane tak, że łańcuch
  nadal weryfikuje się w całości.

## Legal hold i retencja

- Przy żądaniu usunięcia organizacji kategorie z obowiązkiem
  przechowywania dostają legal hold, jeśli takie dane istnieją:
  `accounting-tax` (dokumenty, faktury, księgi, podatki, bankowość,
  NGO grantowe) i `billing` (faktury abonamentowe, subskrypcja).
  Podstawa i data końca są jawne w UI; orientacyjnie 5 lat od końca
  roku podatkowego — **do potwierdzenia przez prawnika/księgowość**
  per rodzaj klienta.
- Purge kasuje dane operacyjne od razu, a kategorie pod holdem dopiero
  po `retain_until` (status `completed_with_legal_hold`, kolejny purge
  zaplanowany po dacie końca). Poświadczenia (token KSeF, sekrety
  bankowe) kasowane są zawsze, także pod holdem.
- Polityka retencji per kategoria jest w kodzie
  (`RETENTION_POLICY` w `src/domain/privacy.ts`), UI
  `/settings/privacy` i tym dokumencie; kopie zapasowe rotują
  7/4/6 (docs/BACKUP_RESTORE.md), więc usunięte dane znikają z kopii
  po rotacji — informacja dla klienta w polityce prywatności.

## Zgody i dokumenty prawne

- Rejestracja i akceptacja zaproszenia tworząca konto wymagają
  akceptacji regulaminu i polityki prywatności; marketing jest osobną,
  opcjonalną i odwoływalną zgodą. Wpisy `consent_records` mają wersję
  dokumentu, czas, źródło, IP i user-agent.
- Bieżąca wersja dokumentów: `LEGAL_DOCUMENT_VERSION` w kodzie +
  rejestr `legal_documents` (migracja 0006). Nowa wersja wymusza
  ponowną akceptację: logowanie zwraca `legalAcceptanceRequired`,
  guard organizacji blokuje pracę (403) do akceptacji, ale prywatność,
  billing i odczyt dokumentów prawnych pozostają dostępne.
- Szablony: `docs/legal/regulamin.md`, `prywatnosc.md`, `dpa.md`,
  `cookies.md` (generowane z `src/domain/legalDocuments.ts`, test
  pilnuje zgodności kopii) i strony `/legal/regulamin`,
  `/legal/prywatnosc`, `/legal/dpa`, `/legal/cookies` z wersją
  i oznaczeniem szkicu.

## Rejestr podprocesorów

Tabela `subprocessors` z seedem faktycznych kategorii integracji:
hosting, magazyn S3, Stripe, SMTP, dostawcy AI (opcjonalnie, po DPA),
Salt Edge (opcjonalnie), KSeF MF jako odbiorca ustawowy. Wpisy są
oznaczone `to_complete` — właściciel uzupełnia konkretnego dostawcę,
kraj i status DPA przed produkcją. Rejestr jest widoczny
w `/settings/privacy`.

## API

| Endpoint | Opis |
| --- | --- |
| `GET /api/privacy?organizationId=` | przegląd: zgody, eksporty, usunięcia, podprocesorzy, retencja, legal hold |
| `POST /api/privacy/consents` | decyzja zgody (regulamin/prywatność/marketing) |
| `POST /api/privacy/exports` | zlecenie eksportu (organization = właściciel, user = konto) |
| `GET /api/privacy/exports/download?token=` | jednorazowe pobranie ZIP |
| `POST /api/privacy/deletion` | żądanie usunięcia konta/organizacji |
| `POST /api/privacy/deletion/:id/cancel` | cofnięcie w karencji |

Role: `privacy:read` (owner/admin), `privacy:manage` (owner);
eksport/usunięcie organizacji dodatkowo wymaga roli owner w serwisie.
Obca organizacja odpowiada 404. Audyt: zdarzenia konta
(`privacy.export_*`, `privacy.deletion_*`, `consent.*`) i łańcuch
organizacji dla usunięcia organizacji.

## Co musi zrobić właściciel / prawnik

- Uzupełnić podmiot, adresy, kontakt RODO/IOD, terminy i limity
  odpowiedzialności w szablonach; zatwierdzić treści i wersję.
- Potwierdzić okresy retencji i podstawy legal hold per rodzaj klienta
  (JDG/spółka/NGO, OPP, granty) oraz zasady kopii zapasowych.
- Uzupełnić rejestr podprocesorów (dostawca, kraj, DPA, transfery EOG).
- Procedura incydentów i realizacji praw osób (terminy, weryfikacja
  tożsamości przy żądaniach spoza aplikacji), rejestr czynności.
- Decyzje: długość karencji usunięcia, limit rozmiaru eksportu,
  ewentualna analityka/cookies (obecnie tylko cookie sesji).

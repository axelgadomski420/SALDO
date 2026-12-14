# SALDO BANKING — bankowość w trybie odczytu

Stan na **2026-12-12**. Rozbudowa 2026-12-14 (drugi dostawca Kontomatik,
harmonogram synchronizacji, alerty zgody PSD2, webhooki, dedupe między
źródłami, kategoryzacja ucząca się, agent BANKING, pętle samouczenia):
[docs/BANKING_LEARNING.md](BANKING_LEARNING.md). Moduł czyta rachunki, salda i transakcje. **Płatności
są poza zakresem** tego przyrostu (Etap IV, po mandatach i Guardianie).
SALDO nigdy nie przechowuje danych logowania do bankowości internetowej —
zgoda odbywa się w banku, przez dostawcę Open Banking.

## Wybór dostawcy: Salt Edge (Account Information API v6)

Porównanie na podstawie oficjalnych dokumentacji (weryfikacja 2026-12-12):

| Kryterium | Salt Edge | Kontomatik | Tink |
| --- | --- | --- | --- |
| Pokrycie Polski | AIS dla UE/PSD2; lista banków w katalogu po zalogowaniu — oficjalnie nie zweryfikowano liczby polskich banków (źródła wtórne wskazują m.in. PKO BP, Pekao, mBank, ING, Millennium, Alior, VeloBank, Revolut; wymaga potwierdzenia w katalogu i na żywych kontach firmowych) | Oficjalna strona coverage: PL 32 instytucje (Single Access), 25 (Multiple Access); mocne pokrycie polskie, w tym konta korporacyjne (część banków wymaga włączenia PSD2 przez właściciela) | Transakcje dla PL; szczegóły rachunków (Account Check) bez PL wg źródeł wtórnych — do potwierdzenia |
| Model zgody | Redirect do Connect (hostowana strona dostawcy), consent scopes `accounts`/`transactions`, okres zgody w dniach, powrót na `return_to` | SignIn Widget; Multiple Access: zgoda do 180 dni, token `multipleAccessId`, odświeżanie do 4×/dobę przez 6 mies. | Tink Link, OAuth 2.0, `redirect_uri` z kodem autoryzacyjnym |
| Licencja | **Partner Programme**: podmiot bez własnej licencji AIS korzysta z API pod licencją Salt Edge — kluczowe na obecnym etapie SALDO | Wymagana podpisana umowa i umowa powierzenia danych, whitelista serwerów | Konto/konsola, warunki komercyjne enterprise |
| Sandbox | Fake providery (kraj XF, `include_sandboxes`), demo | Środowisko testowe z mock bankiem | Sandbox po rejestracji |
| API | JSON REST v6, nagłówki `App-id`/`Secret`, podpisywanie RSA-SHA256 dla klientów Live, paginacja `from_id`/`per_page` | Częściowo XML, klucz `X-Api-Key` | JSON, OAuth |
| Ceny | Niepubliczne — onboarding przez dashboard/sprzedaż | Niepubliczne — przez sprzedaż/demo | Niepubliczne |

**Decyzja:** Salt Edge jako pierwszy adapter — program partnerski usuwa barierę
licencji AIS, JSON API v6 jest publicznie udokumentowane, a model zgody przez
redirect pasuje do architektury SALDO. Kontomatik pozostaje mocnym kandydatem
na drugiego dostawcę (najlepsze pokrycie PL) — interfejs `BankingProvider`
pozwala dodać go bez przebudowy aplikacji. Przed produkcją: potwierdzić w
katalogu Salt Edge pokrycie banków firmowych klientów i warunki cenowe;
jeśli pokrycie okaże się niewystarczające, dodać adapter Kontomatik.

Źródła oficjalne:

- Salt Edge: https://docs.saltedge.com/ (Account Information API, v6),
  https://docs.saltedge.com/v6/changelog/
- Kontomatik: https://developer.kontomatik.com/docs/,
  https://developer.kontomatik.com/coverage,
  https://developer.kontomatik.com/first-steps/ais-multiple-access/
- Tink: https://docs.tink.com/resources/tink-link-web/tink-link-web-api-reference-transactions

## Co działa w kodzie

- **Adapter Salt Edge v6** (`src/server/banking/saltedge.ts`) za interfejsem
  `BankingProvider`: customer per organizacja, `POST /connections/connect`
  (consent scopes accounts+transactions, 180 dni, fetch scopes
  accounts/balance/transactions, locale pl), listowanie połączeń, rachunki
  i transakcje z paginacją `from_id`, refresh/reconnect. Żądania podpisywane
  RSA-SHA256, gdy ustawiono klucz prywatny (wymóg klientów Live).
- **Przepływ zgody**: `POST /api/banking/connections` tworzy pending
  connection z hashem jednorazowego `state` i zwraca `connect_url`; po
  powrocie użytkownika `/banking` wywołuje callback, który listuje połączenia
  u dostawcy i aktywuje tylko połączenie potwierdzone przez dostawcę —
  status `active` nigdy nie powstaje lokalnie „na wiarę”. Po aktywacji od
  razu synchronizowane są rachunki i transakcje.
- **Import wyciągów bez dostawcy**: MT940 (`:25: :60F:/:60M: :61: :86:
  :62F:/:62M:`, structured subfields `~20`–`~38`) i CSV (mapowanie nagłówków
  PL/EN, separatory `;`/`,`/tab, kwoty PL `1 234,56` i EN `1,234.56`,
  osobne kolumny obciążenie/uznanie). Plik przechodzi pipeline dokumentów
  (Evidence ID, SHA-256, `source='bank-statement'`), transakcje zapisywane
  idempotentnie (dedupe-hash), raport: nowe/duplikaty/błędy per wiersz.
  Ponowny import tego samego wyciągu nie dubluje transakcji.
- **Model**: `bank_connections`, `bank_accounts` (IBAN tylko maskowany +
  SHA-256 pełnego IBAN do dedupe; pełny IBAN nie jest przechowywany),
  `bank_transactions` (kwoty integer grosze ze znakiem, unikalność
  `(account_id, external_id)` i `(account_id, dedupe_hash)`),
  `transaction_matches`. Walidacja IBAN mod-97 w domenie.
- **Kategoryzacja deterministyczna** (czysta funkcja): ZUS, urząd skarbowy,
  wynagrodzenia, opłaty bankowe, przelewy własne (po IBAN własnych
  rachunków), inne. AI-kategoryzacja później.
- **Dopasowania do faktur**: wpływy ↔ faktury sprzedażowe, obciążenia ↔
  dokumenty zakupowe KSeF (kwota/numer/sprzedawca z XML FA). Scoring:
  dokładna kwota brutto 50 pkt (warunek konieczny), numer faktury w tytule
  +35, zgodność nazwy kontrahenta do +15, odległa data −20. Propozycje
  `proposed` potwierdza/odrzuca użytkownik; **nic nie księguje się
  automatycznie**.
- **Bezpieczeństwo**: poświadczenia dostawcy wyłącznie z env; brak
  konfiguracji = uczciwe 503 „dostawca bankowy nie jest skonfigurowany”,
  import wyciągów działa dalej. Sekret per połączenie (jeśli dostawca go
  zwróci) szyfrowany AES-256-GCM kluczem `BANKING_CREDENTIAL_KEY` (ten sam
  mechanizm co KSeF); bez klucza zapis jest odmawiany. Granica tenanta 404,
  role przez `can()`, audyt każdej zmiany.

## Konfiguracja

```bash
SALT_EDGE_APP_ID=        # z dashboardu Salt Edge
SALT_EDGE_SECRET=        # z dashboardu Salt Edge
SALT_EDGE_PRIVATE_KEY=   # PEM RSA; wymagany dla klientów Live (podpis żądań)
SALT_EDGE_BASE_URL=      # opcjonalnie; domyślnie https://www.saltedge.com/api/v6
BANKING_CREDENTIAL_KEY=  # 32 bajty base64: openssl rand -base64 32
APP_BASE_URL=            # opcjonalnie; adres powrotu ze zgody (inaczej origin żądania)
```

## Ograniczenia i niezweryfikowane części

- **Brak testu end-to-end**: nie ma żywej bazy PostgreSQL ani konta Salt
  Edge w środowisku deweloperskim. Adapter przetestowano na mockowanym
  fetch według publicznie udokumentowanego kontraktu v6; SQL nie był
  wykonywany na żywej bazie.
- Pola kontrahenta w transakcjach Salt Edge (`extra.payer`/`payee` itp.)
  czytane defensywnie — do potwierdzenia na żywym koncie; opis transakcji
  zawsze trafia do tytułu.
- Callbacki Salt Edge (webhooki z podpisem) nie są jeszcze odbierane;
  przepływ opiera się na powrocie użytkownika i listowaniu połączeń.
  Harmonogram automatycznej synchronizacji — kolejny przyrost.
- Wygaśnięcie zgody czytane best-effort z listy consentów dostawcy.
- MT940: warianty polskich banków różnią się szczegółami `:86:`; parser
  obsługuje structured subfields i raportuje nieparsowalne wpisy zamiast
  przerywać import. Data waluty z `:61:` nie jest jeszcze rozdzielana od
  daty księgowania.
- Płatności, zlecenia stałe i inicjowanie przelewów: poza zakresem.

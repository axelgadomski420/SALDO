# Onboarding klienta (P0-13)

Ścieżka pierwszego uruchomienia SALDO: kreator `/onboarding`, checklista
aktywacji na pulpicie, import historycznych faktur CSV, puste stany
z przewodnikiem, e-mail powitalny i wewnętrzne metryki aktywacji.
Zasada nadrzędna: **zero danych demo** — onboarding prowadzi do prawdziwych
danych klienta, a każdy status (KSeF, bank, SMTP, billing) jest uczciwy.

## Kreator `/onboarding`

Pięć kroków, postęp zapisywany w `onboarding_state` (migracja 0007)
i wznawialny; pomijanie kroku jest jawne, z konsekwencją opisaną w UI,
i odwracalne. Profilu firmy pominąć nie można.

1. **Profil firmy** — nazwa, NIP (suma kontrolna), adres, forma/reżim
   podatkowy wg rodzaju organizacji (JDG: KPiR/ryczałt/pełna księgowość;
   spółka/NGO: pełna księgowość), forma opodatkowania (PIT skala/liniowy/
   ryczałt ze stawką albo CIT), VAT (czynny podatnik, okres), okres zaliczek,
   wariant ZUS i data rozpoczęcia działalności (JDG), miesiąc końca roku
   obrotowego, status OPP (NGO). Rodzaju organizacji nie da się zmienić po
   utworzeniu. Ustawienia podatkowe walidowane są przed zapisem profilu,
   więc błędny formularz nie zostawia połowicznego stanu.
2. **Bezpieczeństwo** — status weryfikacji e-mail (ponowna wysyłka linku)
   i MFA, z przejściem do `/settings/security`.
3. **Integracje** — KSeF z instrukcją uzyskania tokenu w aplikacji
   podatnika MF i statusem klucza szyfrowania poświadczeń; bank Salt Edge
   albo import wyciągu CSV/MT940 (gdy dostawca nieskonfigurowany, kreator
   mówi to wprost i prowadzi do importu wyciągu); status SMTP z jawnym
   komunikatem braku i statusem e-maila powitalnego.
4. **Dane startowe** — import wyciągu, pierwszy dokument, import
   historycznych faktur CSV (niżej), link do pierwszej faktury oraz
   **saldo początkowe jawnie deklarowane**: zapisywane jako rachunek
   `declared-opening-balance`, w Digital Twin oznaczone niższą pewnością
   (medium) i notą „niezweryfikowane w banku”, usuwalne. Po podłączeniu
   banku/wyciągu deklarację należy usunąć, aby nie liczyć gotówki podwójnie.
5. **Aktywacja** — seed planu kont dla reżimu organizacji, pierwszy
   przebieg agentów analitycznych (CFO, FUTURE, GUARDIAN, TAX, ACCOUNTANT,
   dla NGO także NGO; bez AI), ustawienia briefingu, wygenerowanie
   pierwszego briefingu oraz status okresu próbnego/subskrypcji PRO
   (cennik 2026-12-14: osoba prywatna 149 zł brutto, spółka z o.o. 499 zł brutto, JDG 159 zł netto, NGO 499 zł netto).

## Checklista aktywacji

Na pulpicie i w kreatorze. 14 pozycji wykrywanych z prawdziwego stanu
systemu (profil, e-mail, MFA, ustawienia podatkowe, KSeF, bank/wyciąg,
pierwszy dokument, pierwsza faktura, transakcje, zatwierdzona dekretacja,
przebieg agentów, briefing, zaproszony współpracownik, trial/subskrypcja).
Nie da się ich odhaczyć ręcznie. Pominięte pozycje **nie** podnoszą procentu
ukończenia i nie są zalecane jako następny krok. Checklista znika po
ukończeniu albo po ukryciu przez ownera (tylko owner).

## Import historycznych faktur CSV

Ekran w kroku „Dane startowe”, API `POST /api/import/invoices`
(multipart: `organizationId`, `file`, `kind=sales|purchase`,
`mode=all-or-nothing|partial`, `preview=1`, opcjonalnie `mapping`
JSON `{pole: nagłówek}`).

- Szablon nagłówków: `numer;data wystawienia;kontrahent;nip;netto;vat;brutto`
  (separator `;`, `,` albo tabulator wykrywany automatycznie; BOM i
  windows-1250 obsługiwane). Aliasy polskich nagłówków mapują się same;
  ręczne mapowanie kolumn nadpisuje automatyczne.
- Podgląd przed importem: mapowanie, brakujące kolumny, próbka wierszy,
  raport błędów per wiersz (numer linii), duplikaty w pliku i w bazie.
- Walidacja: numer, data wystawienia (ISO albo DD.MM.RRRR), kontrahent,
  NIP z sumą kontrolną, co najmniej dwie kwoty z netto/VAT/brutto (trzecia
  wyliczana, zgodność do 1 gr), stawka VAT 23/8/5/0/zw jawna albo
  wywnioskowana z kwot, tylko PLN. Kwoty polskie (`1 234,56`) parsowane
  do groszy bez floatów. Sprzedażowe korekty ujemne są odrzucane
  z wyjaśnieniem; zakupowe korekty ujemne są dopuszczalne. Maks. 5000
  wierszy na plik.
- Deduplikacja: sprzedaż po numerze faktury; zakup po NIP/nazwie
  sprzedawcy + numerze. Importy tej samej organizacji i rodzaju są
  serializowane advisory lockiem, duplikaty sprawdzane ponownie w
  transakcji.
- Tryby: `all-or-nothing` — dowolny błąd/duplikat wstrzymuje całość
  (HTTP 422 z podglądem); `partial` — poprawne wiersze importują się,
  reszta trafia do raportu. Plik importu zawsze przechodzi przez pipeline
  dokumentów i otrzymuje **Evidence ID** (także przy wstrzymanym imporcie),
  a raport zapisuje się w `onboarding_imports` z audytem.
- Faktury sprzedażowe lądują ze statusem **`imported`** i źródłem
  `csv-import`, z oryginalnym numerem — nigdy nie są przedstawiane jako
  przyjęte przez KSeF i nie da się ich wysłać do KSeF (409 z wyjaśnieniem).
  Liczone są w należnościach, rejestrach VAT, raportach, dopasowaniach
  bankowych i propozycjach dekretacji. Faktury zakupowe stają się
  dokumentami dowodowymi per wiersz (kanoniczny CSV SALDO; oryginalny plik
  zachowany osobno) zasilającymi `purchase_invoice_data`, więc widzi je
  Tax Engine, księgowość i bankowość jak potwierdzoną fakturę zakupową.

## Puste stany

Wspólny komponent `EmptyState` (co brakuje, dlaczego to ważne, następny
konkretny krok) na pulpicie (Intelligence Status bez danych), w dokumentach,
księgowości (propozycje i księga), agentach i raportach.

## E-mail powitalny i metryki

Przy utworzeniu organizacji wysyłany jest e-mail powitalny/aktywacyjny
przez SMTP; status (`sent`, `captured-test`, `not_configured`, `failed`)
zapisuje się w `onboarding_state` i jest widoczny w kreatorze — brak SMTP
to jawny status, nie udawana wysyłka. Ponowna wysyłka: akcja
`send-welcome-email`.

Metryki wewnętrzne (bez analityki zewnętrznej): czas od utworzenia
organizacji do pierwszego dokumentu, pierwszej dekretacji i pierwszego
briefingu, liczone z prawdziwych znaczników czasu; każda akcja kreatora
i importu trafia do audytu.

## API i uprawnienia

- `GET /api/onboarding/state?organizationId=…` — `onboarding:read`
- `POST /api/onboarding/step` — `onboarding:manage`; akcje: `goto`,
  `skip`, `unskip`, `hide-checklist`, `show-checklist`, `save-profile`,
  `opening-balance`, `activate`, `send-welcome-email`
- `POST /api/import/invoices` — `import:write` (owner/admin/księgowa;
  viewer tylko odczyt stanu)

Obca organizacja zwraca 404 (granica tenanta). Zapisy podlegają
bramkowaniu billingowemu jak inne zapisy (402 w read-only).

## Dane i RODO

Eksport organizacji zawiera `data/onboarding.json` i
`data/onboarding-imports.json`. Przy purge `onboarding_state` jest daną
operacyjną, a `onboarding_imports` podlega legal hold księgowemu
jak dokumenty źródłowe.

## Ograniczenia

- Import historyczny tylko PLN, bez korekt sprzedażowych i bez pozycji
  szczegółowych (jedna pozycja zbiorcza na fakturę sprzedażową).
- Saldo deklarowane nie zastępuje wyciągu — prognoza pokazuje niższą
  pewność, a podwójne liczenie po podłączeniu banku wymaga usunięcia
  deklaracji przez użytkownika.
- Prawdziwa dostawa e-mail wymaga produkcyjnego SMTP operatora;
  połączenie KSeF wymaga tokenu klienta, a bank — konta Salt Edge
  (do tego czasu działa import wyciągu).

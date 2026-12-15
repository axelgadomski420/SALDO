# PRZEGLĄD UPRASZCZAJĄCY UI — SALDO (migracja 0060, 2026-12-15)

Wdrożenie zasady właściciela z 2026-12-15: **„mało na widoku, dużo
w aplikacji; klient nie zastanawia się nad niczym; bez wpisywania
i zaznaczania; proste, łatwe i potężne; jeden standard UI dla SALDO
i CORE”**. Przegląd objął każdą główną powierzchnię roboczą. Żadna
funkcja nie została usunięta — zmieniła się tylko domyślna
ekspozycja: to, co potrzebne dziś, jest na wierzchu; reszta mieszka
pod przyciskiem „Pokaż więcej”, którego stan aplikacja pamięta
per użytkownik i organizacja.

## Mechanizm

- `src/app/ShowMore.tsx` — sekcja zwijana: domyślnie zwinięta
  i **treść nie renderuje się w DOM**, dopóki użytkownik jej nie
  rozwinie. Stan: najpierw localStorage (natychmiast), potem serwer.
- Migracja 0060: tabela `user_view_preferences`
  (organization_id, user_id, view_key, expanded) — preferencja jest
  własnością użytkownika w kontekście organizacji; cudza
  organizacja zwraca 404 jak wszędzie w SALDO.
- API: `GET/PUT /api/preferences` (klucze walidowane wobec katalogu
  `VIEW_PREFERENCE_KEYS` w `src/domain/simplicity.ts`; nieznany
  klucz = 400).
- Katalog obejmuje 22 sekcje na 6 powierzchniach (faktury,
  dokumenty, Centrum dowodzenia, CRM, magazyn, kadry i płace).

## Pomiar: elementy interaktywne w widoku domyślnym

Pomiar skryptem `scripts/simplicity-audit.mjs` (te same reguły
przed i po: button/input/select/textarea/link w źródle strony,
z podziałem na wnętrze `ShowMore` i widok domyślny) oraz kontrakt
w `tests/simplicity.test.ts` (budżety per powierzchnia).

| Powierzchnia | Przed | Po (widok domyślny) | Pod „Pokaż więcej” | Razem po |
|---|---:|---:|---:|---:|
| /home (Spokój) | 11 | 11 | 0 | 11 |
| /invoices | 47 | 24 | 23 | 47 |
| /documents | 3 | 3 | 0 | 3 |
| /command | 31 | 22 | 9 | 31 |
| /crm | 41 | 12 | 29 | 41 |
| /inventory | 67 | 4 | 63 | 67 |
| /payroll | 32 | 7 | 25 | 32 |
| **Razem** | **232** | **83** | **149** | **232** |

Widok domyślny głównych powierzchni roboczych: **−64%** elementów
interaktywnych. Nic nie zniknęło z aplikacji — suma przed i po jest
identyczna.

## Powierzchnia po powierzchni

### Faktury (/invoices)
- Na wierzchu: pasek podsumowania prostym językiem (szkice do
  wysłania, faktury w tym miesiącu, razem brutto) i lista faktur
  z akcjami.
- Pod „Pokaż więcej”: formularz wystawiania („Wystaw fakturę”)
  i łańcuch korekt.
- **Autofill (zero wpisywania):** po wpisaniu NIP nabywcy formularz
  sam uzupełnia termin płatności (najpierw karta kontrahenta w CRM,
  inaczej mediana terminów z historii faktur tego nabywcy), walutę
  (dominująca z historii) i adres sprzedawcy (dane organizacji).
  Każda podpowiedź ma widoczne źródło pod polem („Termin z karty
  kontrahenta w CRM (21 dni) — możesz zmienić.”) i nigdy nie
  nadpisuje pola, które użytkownik już dotknął. Logika sugestii:
  `suggestInvoiceDefaults` (czysta funkcja, testowana); dane:
  `GET /api/invoices/defaults`.
- Widoczne zawsze: potwierdzenia korekt zakupowych (akceptacje)
  i akcje na fakturach (m.in. wysyłka do KSeF).

### Dokumenty (/documents)
- Krótszy wstęp i pusty stan z jedną akcją (wgraj dokument).
- Nad listą licznik „Do potwierdzenia / Wszystkie” — jedna liczba,
  która mówi, czy jest coś do zrobienia.
- Pod „Pokaż więcej”: objaśnienie rozpoznawania i Evidence ID.

### Centrum dowodzenia (/command)
- Zawsze widoczne (decyzje i bezpieczeństwo): okno poleceń, Dzień
  w SALDO, sugestie z rozmowy, **kolejka zatwierdzeń**, **kill
  switch i mandaty**.
- Pod „Pokaż więcej”: pulpit profilu i prognoza, sprawy/zadania/
  terminy, objaśnienie poziomów autonomii, historia działań
  agentów, ustawienia i lista powiadomień.

### CRM (/crm)
- Na wierzchu: wyszukiwarka i lista kontrahentów z kluczowymi
  danymi karty.
- Pod „Pokaż więcej”: formularz kontrahenta i import CSV, szczegóły
  karty (weryfikacje, historia, dokumenty), pipeline ofert,
  zadania i przypomnienia.

### Magazyn (/inventory)
- Na wierzchu: stany i wartość zapasów.
- Pod „Pokaż więcej”: ustawienia magazynu, formularz produktu
  i import CSV, formularz magazynu, dokument magazynowy (WZ/PZ…),
  ruchy magazynowe, formularze zamówień/zaliczek/rozliczeń.
  Największa redukcja przeglądu: 67 → 4 elementy w widoku
  domyślnym.

### Kadry i płace (/payroll)
- Na wierzchu: lista płac z zatwierdzaniem (akceptacja zawsze
  widoczna) i pracownicy.
- Pod „Pokaż więcej”: formularz pracownika, formularz umowy,
  nieobecności, zestawienia do deklaracji.

### Spokój (/home)
- Bez zmian — ekran od początku budowany pod tę zasadę (jedna
  najważniejsza rzecz + okno rozmowy); przegląd to potwierdził
  pomiarem (11 elementów, brak sekcji do zwinięcia).

## Czego przegląd świadomie NIE ukrywa

Testy kontraktowe (`tests/simplicity.test.ts`) pilnują, że poza
`ShowMore` pozostają: kolejka zatwierdzeń i sugestie w Centrum
dowodzenia, kill switch i odwołanie mandatu, potwierdzenia korekt
zakupowych, akcje wysyłki do KSeF oraz zatwierdzanie i oznaczanie
wypłaty listy płac. Uproszczenie nigdy nie chowa akceptacji ani
akcji wymaganych prawnie.

## Prosty język

Wstępy (lede) głównych powierzchni przepisane na prosty PL bez
żargonu księgowo-programistycznego („Wystawiasz fakturę, a SALDO
wysyła ją do KSeF i pilnuje potwierdzenia. Formularz wypełnia się
sam tym, co SALDO już wie o Tobie i kontrahencie.”); żargon zostaje
w widokach specjalistycznych. Nowe frazy mają tłumaczenia EN
w słowniku UI (parytet pilnuje test pokrycia i18n).

## Uczciwe ograniczenia

- Sugestie autofill obejmują termin, walutę i adres sprzedawcy;
  konta księgowe z wcześniejszych dekretacji nie są jeszcze
  podpowiadane w formularzu faktury (dekretacja dzieje się na
  dokumencie zakupowym w kolejce weryfikacji, nie przy wystawianiu).
- Preferencja „Pokaż więcej” synchronizuje się między urządzeniami
  przez serwer, ale pierwsze wyrenderowanie strony używa stanu
  lokalnego urządzenia — po zalogowaniu na nowym urządzeniu sekcje
  startują zwinięte, dopóki klient nie pobierze preferencji.
- Pomiar liczy elementy w źródle strony (kontrakt regresji), nie
  piksele — rzeczywista liczba kontrolek zależy od danych (np.
  liczba wierszy listy).

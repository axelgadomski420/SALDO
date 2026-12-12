# SALDO AUTONOMOUS — mandaty i protokół PCAFE (Etap IV, fundament)

SALDO działa autonomicznie wyłącznie w granicach mandatu udzielonego
przez właściciela organizacji. Ten dokument opisuje model, granice
i procedury awaryjne. Implementacja: `src/domain/autonomy.ts` (czyste
reguły), `src/server/autonomy/service.ts` (stan i efekty), migracja
`0009_autonomy_pcafe.sql`, ekran `/autonomy`.

## Granice twarde

Nigdy, w żadnym mandacie:

- samodzielne kredyty ani inne zobowiązania finansowe,
- swobodne dysponowanie pieniędzmi — **SALDO nie wykonuje przelewów**;
  płatności są wyłącznie przygotowywane jako pakiet (odbiorca, IBAN
  szyfrowany AES-256-GCM, kwota, tytuł, termin) do akceptacji człowieka,
  który płaci we własnym banku; nie ma API płatności,
- omijanie zabezpieczeń (mandat wymaga MFA właściciela, kill switch
  działa natychmiast, token wykonania jest jednorazowy),
- ukrywanie operacji — każda operacja ma plan, pakiet dowodów,
  symulację, werdykt GUARDIAN, zapis akceptacji, wynik ewaluacji,
  audyt z łańcuchem hashy i doświadczenie `pcafe_outcome`.

Akcje zakazane (`execute-payment`, `take-loan`, `sign-contract`,
`change-permissions`, …) są odrzucane po nazwie w walidacji mandatu
i w kolejce OPERATORA.

## Akcje autonomiczne w tym przyroście

| Akcja | Skutek | Warunki |
|---|---|---|
| `post-proposal` | księgowanie propozycji dekretacji | mandat, limity, pewność, okno godzin |
| `send-invoice-ksef` | wysyłka faktury sprzedażowej do KSeF | jak wyżej + połączony KSeF |
| `send-receivable-reminder` | e-mail przypomnienia o należności | mandat jawnie obejmuje akcję + SMTP + adres podany w planie |
| `prepare-payment-package` | zapis pakietu płatności | zawsze akceptacja człowieka; przelew poza SALDO |

## Mandat

Tworzy wyłącznie właściciel (`autonomy:manage`) po podaniu hasła
i kodu MFA; bez włączonego MFA mandatu utworzyć nie można. Mandat
określa: zakres akcji (allow-lista), limit pojedynczej operacji
i miesięczny (grosze), listy kontrahentów dozwolonych/zablokowanych
(NIP), okno godzin i dni (Europe/Warsaw), wymaganą pewność danych,
ważność od–do. Zużycie limitu miesięcznego jest rezerwowane
transakcyjnie przy automatycznej akceptacji (advisory lock per mandat),
konsumowane po ewaluacji i zwalniane po niepowodzeniu/zatrzymaniu —
równoległe operacje nie przekroczą limitu wspólnie.

Wstrzymanie albo odwołanie mandatu działa natychmiast: operacje
zatwierdzone, ale jeszcze niewykonane, są anulowane, a rezerwacje
limitów zwalniane. Odwołanego mandatu nie można reaktywować.

## Kill switch

`autonomy_settings` per organizacja, domyślnie **wyłączona**. Właściciel
może wyłączyć autonomię natychmiast albo wstrzymać ją do wskazanej
daty z powodem. Kill switch jest sprawdzany przy planowaniu
i **ponownie przy wykonaniu**: operacja zatwierdzona automatycznie nie
wykona się po wyłączeniu autonomii. Akceptacja człowieka pozostaje
możliwa (to decyzja właściciela), ale jest audytowana jako taka.

## Protokół PCAFE

1. **Plan** — akcja, podmiot, kwota, kontrahent, uzasadnienie agenta
   CEO albo użytkownika; parametry zamrożone w pakiecie.
2. **Check** — pakiet dowodów (Evidence ID dokumentów, źródła),
   symulacja wpływu na twin (gotówka swobodna, należności,
   zobowiązania) i kontrola GUARDIAN: dowody, duplikat aktywnej
   operacji, podmiot już wykonany, Grant Firewall, konfiguracja
   integracji, kwota, pewność, płynność. Werdykt `block` zatrzymuje
   operację przed akceptacją.
3. **Approve** — automatycznie tylko, gdy mandat spełnia wszystkie
   kryteria (decyzja `auto`); przekroczenie limitu, niska pewność,
   kontrahent spoza allow-listy albo okno godzin → `human`, operacja
   czeka na decyzję człowieka; odwołany mandat, deny-lista, akcja poza
   zakresem, wygaśnięcie, kill switch → `blocked` dla automatyki.
4. **Fetch/execute** — OPERATOR (`pcafe-execute`) wykonuje wyłącznie
   operacje `approved` z jednorazowym tokenem (TTL 5 minut, w bazie
   tylko hash SHA-256 powiązany z hashem pakietu; zmiana parametrów po
   akceptacji unieważnia token). Token jest konsumowany atomowo
   z przejęciem operacji.
5. **Evaluate** — rezultat weryfikowany w źródle: wpis księgowy
   istnieje w księdze, status KSeF znany, SMTP przyjął wiadomość
   (messageId), pakiet płatności zapisany. Nieudana ewaluacja albo
   niejednoznaczny wynik zewnętrzny (`needs_reconciliation`, np. timeout
   KSeF po wysyłce) **wstrzymuje mandat** do przeglądu właściciela
   i wysyła alert (`autonomy-suspended`); ślepy retry nie istnieje.

Idempotencja: unikalny klucz idempotencji per organizacja oraz jeden
aktywny wpis per podmiot (indeks częściowy) — duplikat planu zwraca
istniejącą operację.

## Integracja kolektywu

CEO po cyklu proponuje operacje księgowania dla propozycji, które
aktywny mandat mógłby zaksięgować. Briefing raportuje wykonane
i zweryfikowane operacje, zużycie limitów oraz alerty (operacje
czekające na człowieka, wstrzymane mandaty, uzgodnienia). Wyniki
zasilają pamięć doświadczeń (`pcafe_outcome`) dla OPERATORA, GUARDIANA,
CEO i LEARNING.

## Procedury awaryjne

- **Stop wszystkiego:** ekran Autonomia → „WYŁĄCZ AUTONOMIĘ TERAZ”.
  Zatwierdzone automatycznie operacje nie wykonają się; rezerwacje
  limitów zostaną zwolnione przy próbie wykonania.
- **Stop jednego mandatu:** wstrzymaj albo odwołaj mandat — oczekujące
  operacje anulują się natychmiast.
- **Operacja `needs_reconciliation`:** sprawdź status w źródle (KSeF)
  ręcznie; nie wysyłaj ponownie w ciemno. Mandat jest wstrzymany do
  czasu wznowienia przez właściciela po przeglądzie.
- **Mandat wstrzymany po błędzie ewaluacji:** przeczytaj powód na
  ekranie Autonomia i w briefingu, usuń przyczynę, wznów mandat.

## Poza zakresem tego przyrostu

Prawdziwe płatności bankowe (API przelewów), mandaty wieloosobowe
4-eyes jako opcja, autonomiczne korekty faktur, negocjacje
z kontrahentami, wykonywanie operacji podatkowych. Każde z nich
wymaga osobnej decyzji właściciela i — dla płatności — licencjonowanego
dostawcy oraz oceny prawnej.

# Pakiet automatyzacji klasy mainstream (migracja 0053)

Ekran: `/automation` (PL/EN). API: `GET/POST /api/automation`.
Uprawnienia: `automation:read` / `automation:manage` (owner, admin,
accountant). Wszystkie dane firm pochodzą wyłącznie z prawdziwych,
już zintegrowanych źródeł: otwarte API KRS Ministerstwa Sprawiedliwości,
GUS BIR, biała lista VAT MF, CEIDG (wymaga tokenu), VIES. Brak źródła =
jawny status, nigdy zgadywanie.

## 1. Przejęcie firmy jednym numerem (NIP/KRS)

`POST /api/automation {action: "takeover-fetch", lookupKind, value}` pobiera
odpis KRS (nazwa, forma, adres, kapitał zakładowy, PKD, organ reprezentacji
i sposób reprezentacji), profil GUS oraz status białej listy VAT i zapisuje
**propozycję** (`automation_takeovers`, status `draft`) z diffem: co zostanie
zapisane, z jakich źródeł (status + requestId/odpis z datą) i czego brakuje.
Akceptacja człowieka (`takeover-accept`) tworzy organizację z właścicielem,
planem kont wg typu, profilem tożsamości i — gdy odpis KRS zawiera skład
organu — snapshotem reprezentacji w module IDENTITY oraz sprawą
onboardingową z zadaniami braków (salda otwarcia, historia, dokumenty).
Gdy żaden rejestr nie potwierdza nazwy firmy, propozycja kończy się
statusem `failed` z jawnym powodem i **nie powstaje żadna organizacja**.
JDG: ścieżka CEIDG (za tokenem) / GUS analogicznie.

## 2. Salda otwarcia

Kreator zapisuje zestaw linii Wn/Ma na kontach planu kont organizacji
(`opening_balance_sets/lines`). Walidacja deterministyczna: suma Wn = suma
Ma co do grosza, inaczej odmowa 422 z dokładną różnicą. Zaksięgowanie
tworzy wpis dziennika „Bilans otwarcia" w okresie daty sald; przy podanym
dokumencie źródłowym wpis dostaje Evidence ID. Okres zamknięty blokuje
księgowanie.

## 3. Kreator nowej spółki „S24-ready"

Formacja (`company_formations`) zbiera dane pod wzorzec S24: wspólnicy,
udziały, kapitał (min. 5 000 zł — art. 154 § 1 KSH; udział min. 50 zł —
art. 154 § 2 KSH; kapitał = suma udziałów), PKD, adres, reprezentacja.
Przy komplecie generuje: projekt umowy spółki z jawną notą, że jest to
dokument przygotowawczy, a umowa zawierana jest w systemie S24 na
urzędowym wzorcu albo przed notariuszem, oraz sprawę z checklistą złożenia
(terminy typowane: urzędowe/wewnętrzne). Status `ready` = „gotowa do
złożenia w S24". SALDO **nie składa** wniosku — S24 nie udostępnia API do
składania; złożenie odnotowuje człowiek z dowodem (sygnatura/nota),
status `filed_manually`.

## 4. Monitoring zmian KRS kontrahentów

Użytkownik dodaje kontrahentów do obserwacji (`counterparty_watches`);
pierwszy odpis KRS zapisuje snapshot (nazwa, adres, status, kapitał,
reprezentacja, skład organu). Job schedulera `counterparty-watch`
(codziennie 05:40) pobiera świeży odpis i przy prawdziwym diffie tworzy
alert (`counterparty_change_alerts`, ze źródłem i datą odpisu) oraz
finding GUARDIAN. Brak odpisu/źródła = zapis błędu przy obserwacji,
**brak alertu** — system nie zgaduje zmian.

## 5. Cykliczna re-weryfikacja

Job `registry-reverification` (codziennie 05:50; efektywnie miesięcznie
per organizacja — przebiegi zapisywane w `reverification_runs`) wykonuje
weryfikację łączoną CRM (biała lista / CEIDG / VIES / GUS) dla wszystkich
kontrahentów z NIP. Alert powstaje tylko przy zmianie statusu względem
poprzedniej weryfikacji albo wykreśleniu z VAT (dowód: odpowiedź API
z datą i requestId w `counterparty_verifications`). Bez zmiany = brak
alertu.

## 6. Ściganie dokumentów od klientów biura

`office_document_requests`: dla organizacji, w których użytkownik ma rolę
owner/admin/accountant, system wylicza z prawdziwych liczników braki per
klient i okres (brak wyciągów bankowych, faktur kosztowych, faktur
sprzedaży, dokumentów). Przypomnienie idzie skonfigurowanym kanałem
e-mail (SMTP); bez konfiguracji powstaje **szkic** z notą, że nic nie
zostało wysłane. Eskalacja rośnie z liczbą przypomnień i wiekiem braku
(poziomy 0–2, job `office-document-chase` 08:15). Pozycję można oznaczyć
jako niedotyczącą (`waived`).

## 7. Zamykanie miesiąca w tle

Job `month-close-prepare` (06:40) i akcja ręczna przygotowują paczkę
(`month_close_packages`): oczekujące dekretacje, nierozliczone transakcje,
braki dokumentów, zaksięgowane wpisy oraz wstępne zobowiązania podatkowe
z Tax Engine dla okresu. Paczka niczego nie zamyka — miesiąc zamyka
wyłącznie zatwierdzenie paczki przez człowieka, które wywołuje istniejący
silnik `closePeriod` (jego odmowa, np. niezaksięgowane propozycje,
zostawia paczkę w stanie `prepared` z powodem).

## 8. Onboarding / offboarding pracownika jednym obiegiem

`hr_lifecycle_flows` tworzy sprawę z checklistą i terminami typowanymi:
onboarding — umowa przed rozpoczęciem pracy, badania wstępne i szkolenie
BHP (ustawowe, dzień startu), zgłoszenie ZUS ZUA/ZZA (ustawowe, +7 dni,
art. 36 ust. 2 u.s.u.s.) jako **dane przygotowawcze** — zgłoszenie do ZUS
nadal odbywa się ręcznie przez PUE, co krok mówi wprost; offboarding —
świadectwo pracy w ostatnim dniu zatrudnienia (art. 97 § 1 KP),
wyrejestrowanie ZWUA (+7 dni), rozliczenie sprzętu i dostępów.

## 9. Roczny PIT wstępnie wypełniony

`pit-prefill` rozszerza moduł C2 (personal-tax): znajduje szkic PIT-37
roku albo go tworzy, dołącza zebrane w SALDO dokumenty z rozpoznanym
PIT-11 jako **niepotwierdzone** źródła PIT-11 (do weryfikacji przez
człowieka), przelicza kalkulację silnika i zwraca wyszczególnione braki
(np. brak zebranych PIT-11, źródła niepotwierdzone, brak ulg). SALDO nie
składa zeznania.

## Konfiguracja i ograniczenia (uczciwie)

- GUS BIR bez produkcyjnego klucza użytkownika: status `not_configured`
  (klucz bezpłatny: regon_bir@stat.gov.pl).
- CEIDG bez tokenu organizacji: `not_configured` z instrukcją.
- Przypomnienia biura bez SMTP: szkice, nic nie jest wysyłane. Kanał SMS
  (JustSend) nie jest podpięty do ścigania dokumentów w tym przyroście.
- Przejęcie nie przenosi historii księgowej — braki są zadaniami sprawy
  onboardingowej; salda otwarcia wprowadza człowiek kreatorem.
- Re-weryfikacja VIES dotyczy tylko kontrahentów z numerem VAT-UE.

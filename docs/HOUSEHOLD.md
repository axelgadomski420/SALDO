# SALDO HOUSEHOLD — budżet domowy PRIVATE

Migracja `0037_household.sql`, domena `src/domain/household.ts`,
serwis `src/server/household/service.ts`, API `/api/household`,
UI `/household` PL/EN. Profil PRIVATE 99 zł brutto/mies. (cennik bez
zmian). Kwoty w groszach (integer minor units), obliczenia
deterministyczne, dane tylko z prawdziwych źródeł użytkownika.

## Zakres

- **Kategorie:** dochody, mieszkanie, media, żywność, transport,
  zdrowie, dzieci, rozrywka, subskrypcje, raty, oszczędności, inne.
- **Plan miesięczny kontra wykonanie** per kategoria (plan,
  wykonanie, odchylenie, wykorzystanie planu %), saldo miesiąca,
  stopa oszczędzania (null bez dochodów — SALDO nie zgaduje),
  wydatki stałe (mieszkanie/media/subskrypcje/raty) kontra zmienne.
- **Wpisy ręczne** z opcjonalnym dokumentem dowodowym (Evidence ID
  z Document Vault, walidacja tenanta dokumentu).
- **Import transakcji bankowych** istniejącym pipeline bankowości
  (AIS Salt Edge/Kontomatik, import wyciągów MT940/CSV): transakcja
  staje się wpisem co najwyżej raz (unikalny indeks
  `bank_transaction_id`), więc import jest idempotentny i wykonanie
  nigdy nie liczy się podwójnie. Przelew własny (`own_transfer`)
  jest pomijany. Kategoryzacja: reguły uczone z korekt użytkownika
  wygrywają z wbudowanymi słowami kluczowymi; korekta kategorii
  wpisu zapisuje regułę (`household_category_rules`) z licznikiem
  dowodów.
- **Rachunki cykliczne** (miesięczne/kwartalne/roczne) z terminami,
  wykrywaniem duplikatów (ten sam znormalizowany tytuł/odbiorca,
  kwota i termin/dzień terminu → 409) i oznaczaniem opłacenia
  (tworzy wydatek i przesuwa termin kalendarzowo, z przycięciem do
  końca miesiąca).
- **Subskrypcje:** rejestr z kosztem rocznym (miesięczna × 12),
  alertem odnowienia (≤14 dni) i alertem podwyżki (poprzednia kwota
  zachowana jako dowód), anulowanie w rejestrze.
- **Cele oszczędnościowe** z postępem %, kwotą pozostałą i wymaganą
  wpłatą miesięczną do terminu; **fundusz awaryjny** w miesiącach
  przeciętnych wydatków z pełnych miesięcy historii (null bez
  historii — bez zgadywania).
- **Zobowiązania kredytowe:** saldo, rata, dzień raty, oprocentowanie
  (bps, opcjonalne), opłacenie raty obniża saldo, księguje wydatek
  kategorii raty i zamyka zobowiązanie przy saldzie zero.
- **Analiza:** anomalie wydatków (≥50% i ≥100 zł ponad średnią
  poprzednich miesięcy), rekomendacje deterministyczne z dowodami
  liczbowymi (deficyt, niska stopa oszczędzania, kategoria ponad
  plan, fundusz <3 mies., subskrypcje >5% dochodu, podwyżki,
  anomalie).
- **Prognoza końca miesiąca Future Engine** (`forecastCashflow`):
  rachunki, subskrypcje i raty do końca miesiąca jako zobowiązania
  pewne; saldo startowe z rachunków bankowych, gdy znane, inaczej
  saldo budżetu miesiąca do dziś — źródło oznaczone jawnie; wpływy
  nieuwzględnione, dopóki nie są znane. Scenariusz bazowy i
  pesymistyczny, data pierwszego salda poniżej zera.
- **Agenci CFO/FUTURE:** ustalenia z budżetu domowego (deficyt,
  odnowienia/podwyżki subskrypcji, anomalie, fundusz awaryjny,
  rachunki po terminie, prognoza poniżej zera) wchodzą do kolektywu
  przez kontekst twin, więc trafiają do briefingu PRIVATE.
- **Uprawnienia:** `household:read` / `household:manage`
  (owner/admin/accountant pełne, viewer/agent tylko odczyt).
- **RODO:** eksport ZIP i purge obejmują wszystkie tabele household.

## Ograniczenia (uczciwie)

- Tylko PLN w wykonaniu budżetu (transakcje walutowe pomijane do
  czasu kursu z dowodem; bez wymyślania przeliczeń).
- Kategoryzacja słowami kluczowymi jest regułowa; korekty użytkownika
  uczą reguł, ale nie ma modelu ML.
- Prognoza końca miesiąca nie zakłada przyszłych wpływów ani
  wydatków zmiennych — pokazuje zobowiązania pewne; to projekcja
  z założeniami, nie gwarancja salda.
- SALDO nie wykonuje płatności rachunków ani rat (brak licencji
  PIS); „opłacony” jest zapisem użytkownika.

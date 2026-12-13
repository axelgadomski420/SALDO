# Oferty i zamówienia sprzedaży (migracja 0022)

Ekran: `/sales` (PL/EN). Publiczna strona akceptacji: `/offer?token=…`.
Uprawnienia: `sales:read` / `sales:manage` (owner, admin, księgowy:
pełne; viewer i agent: odczyt). Cennik PRO bez zmian.

## Oferty (OFE)

- Numeracja `OFE/<rok>/<n>` pod blokadą advisory, wersja od 1.
- Pozycje z produktów magazynowych albo usług ręcznych; waluty
  PLN/EUR/USD. Kwoty w groszach, ilości w mili-jednostkach, rabaty
  w punktach bazowych — bez floatów.
- Rabat pozycyjny, potem rabat całościowy alokowany proporcjonalnie
  metodą największych reszt, więc suma alokacji równa się rabatowi
  co do grosza. VAT zaokrąglany per pozycja jak na fakturze, dlatego
  zaakceptowana oferta przechodzi w zamówienie/fakturę bez dryfu.
- Statusy: `draft → sent → viewed → accepted / rejected / expired`.
  Data ważności jest ostatnim dniem obowiązywania (włącznie); oferty
  `sent/viewed` po dacie przechodzą w `expired` przy odczycie.
- Warunki płatności (dni z karty kontrahenta albo ręczne), warunki
  dostawy, podstawa zwolnienia dla stawki `zw`.
- HTML do druku (PDF przez druk przeglądarki) z brandingiem
  organizacji: nazwa, NIP, adres, pozycje, rabaty, sumy.
- Wysyłka e-mail przez istniejący SMTP (`sendAuthEmail`): bez
  konfiguracji status jest jawnie `not_configured`, a link akceptacji
  i tak powstaje i jest zwracany sprzedawcy. W testach działa capture
  `SALDO_EMAIL_TEST_CAPTURE_FILE` (nigdy w produkcji).
- Przypomnienia o wygasaniu: akcja ręczna wysyła do ofert
  `sent/viewed` wygasających w oknie `reminder_days_before`
  (domyślnie 3 dni), raz na ofertę; przypomnienie rotuje token, więc
  link z przypomnienia zawsze działa. Brak adresu = jawny
  `no_recipient`, brak SMTP = jawny status, oferta nie jest
  oznaczana jako przypomniana.

## Publiczny link akceptacji

- Token 32 bajty losowe (base64url); w bazie wyłącznie hash SHA-256
  i data wygaśnięcia (koniec dnia ważności oferty).
- Podgląd przez POST `/api/public-offer` (token nie trafia do logów
  API jako parametr GET) oznacza ofertę jako `viewed`.
- Akceptacja/odrzucenie zapisuje dowód: czas, IP (pierwszy
  `x-forwarded-for`), user agent, zadeklarowane imię i e-mail oraz
  powód odrzucenia. Odpowiedź jest jednorazowa (druga = 409),
  nieznany/wygasły token = jeden generyczny 404.
- Edycja oferty `sent/viewed` snapshotuje poprzednią wersję do
  `sales_offer_versions`, podbija wersję, wraca do `draft`
  i unieważnia token — klient nigdy nie akceptuje treści innej niż
  wysłana. Oferty zaakceptowane/odrzucone/wygasłe edytuje się przez
  klonowanie do nowego szkicu.

## Cenniki i strażnik marży

- Cenniki per segment kontrahentów (segment z karty CRM) albo ogólne,
  per waluta; pozycje z progiem ilościowym (rabat ilościowy) i oknem
  promocji (daty od/do).
- Rozstrzyganie ceny deterministycznie: segment wygrywa z ogólnym,
  promocja z datami z ceną stałą, wyższy próg ilościowy z niższym,
  potem niższa cena. Brak ceny w walucie oferty = jawny błąd 422;
  SALDO nie przelicza cen zgadywanym kursem. Dla PLN fallbackiem jest
  cena z karty produktu.
- Strażnik marży: koszt jednostkowy to snapshot średniej wartości
  magazynowej produktu w momencie zapisu; brak stanu = koszt
  nieznany (`null`, nigdy wymyślony) i strażnik pomija pozycję.
  Minimum i tryb `warn`/`block` w ustawieniach sprzedaży; ostrzeżenia
  zapisują się na ofercie.

## Zamówienia sprzedaży

Zamówienia rozszerzają istniejące `sales_orders` (ZAM, migracja 0018)
— te same wiersze niosą faktury zaliczkowe ZAL/ROZ. Migracja 0022
dodaje powiązania oferta/szansa CRM, warunki, planowaną dostawę,
rabaty oraz per pozycja ilości wydane/zafakturowane i rezerwacje.

- Z zaakceptowanej oferty jednym kliknięciem (idempotentnie — druga
  konwersja zwraca to samo zamówienie) albo ręcznie z tego samego
  formularza. Szansa CRM przechodzi w `won` z powiązaniem zamówienia;
  oferta powiązana ze szansą podnosi ją do etapu `offer`, a odpowiedź
  klienta do `negotiation`/`lost`.
- Pozycje zamówienia niosą cenę efektywną po rabatach, więc ZAL/ROZ
  i faktury częściowe przeliczane z pozycji zgadzają się z sumami
  zamówienia (zaokrąglenie ceny efektywnej może dać grosz różnicy
  na pozycji przy ilościach ułamkowych).
- Rezerwacja stanu: `dostępne = stan − aktywne rezerwacje`, pod
  blokadą magazynową organizacji. Brak wolnego stanu = 409 z nazwą
  pozycji i brakiem; rezerwacja częściowa jest jawna i raportuje
  braki. Rezerwacja nie rusza stanu ani wartości zapasów.
- Realizacja częściowa WZ przez silnik ruchów magazynowych
  (FIFO/średnia, propozycja dekretacji COGS), konsumpcja rezerwacji
  najstarszych najpierw, status `partially_delivered → completed`
  wyprowadzany z ilości wydanych (usługi nie blokują zakończenia).
- Faktura częściowa przez silnik faktur (limit kredytowy CRM, FX
  NBP, numeracja FV), z powiązaniem pozycji faktury do pozycji
  zamówienia i backlogiem netto liczonym z niezafakturowanej reszty.
- Faktura zaliczkowa ZAL istniejącą ścieżką zamówienia; po ROZ
  faktura częściowa jest blokowana. Anulowanie zwalnia rezerwacje
  i jest blokowane przy zaliczkach, WZ albo fakturach.

## Analityka i agenci

Konwersja ofert (zaakceptowane / zamknięte), średnia wartość brutto,
średni czas akceptacji, powody utraty, backlog netto, otwarte
i przeterminowane zamówienia. Agent SCOUT zgłasza oferty wygasające
w oknie przypomnienia i zamówienia po terminie dostawy; briefing
pokazuje obie linie. SCOUT nigdy nie kontaktuje klientów sam —
wysyłka przypomnień jest akcją człowieka.

## RODO

Eksport obejmuje oferty (bez hasha tokenu, z dowodem akceptacji),
pozycje, cenniki, rezerwacje, realizacje i ustawienia. Purge:
cenniki/rezerwacje/realizacje/ustawienia zawsze; oferty i zamówienia
pod legal hold księgowym; hash tokenu akceptacji czyszczony zawsze.

## Ograniczenia (jawne)

- Brak natywnego PDF (HTML do druku), brak podpisu elektronicznego
  akceptacji — dowód to czas/IP/dane zadeklarowane, nie podpis
  kwalifikowany.
- Przypomnienia wysyła człowiek z UI/API; nie ma automatycznego
  schedulera ani akcji mandatowej PCAFE dla ofert.
- Rezerwacja w jednym magazynie (domyślnym albo wskazanym);
  brak rezerwacji wielomagazynowej i dat ważności rezerwacji.
- Cena z cennika jest ceną netto w walucie cennika; brak przeliczania
  walutowego cen i brak cenników brutto.
- Marża liczona od średniego kosztu magazynowego, nie od kosztu
  zakupu konkretnej partii FIFO.

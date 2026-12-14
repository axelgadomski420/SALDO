# SALDO NGO PRO i projekty grantowe

Pakiet **SALDO FOUNDATION PRO — 499 zł brutto/mies.** dla fundacji i stowarzyszeń.
Funkcje działają wyłącznie dla organizacji `kind=ngo`; organizacja innego
rodzaju dostaje jawny komunikat (HTTP 422), nigdy atrapę modułu. Dane
projektów pochodzą wyłącznie z danych wprowadzonych przez użytkownika
i z dokumentów — SALDO nie wymyśla budżetów ani transz. Kwoty w groszach
(integer), każda mutacja audytowana, granica tenanta 404, uprawnienia
`ngo:read` / `ngo:manage` (owner/admin/accountant: manage; viewer/agent:
read).

## Projekty grantowe

`grant_projects`: nazwa, grantodawca, numer umowy, okres realizacji,
wartość dotacji, wymagany wkład własny (kwota w groszach i/lub procent
wartości całkowitej projektu w punktach bazowych — obowiązuje wyższe
wymaganie; procent `p` wartości całkowitej przeliczany jest jako
`dotacja × p / (1 − p)`), limit kosztów pośrednich (% kosztów
bezpośrednich), status `draft/active/settling/closed`.

`grant_budget_lines`: kategoria budżetowa, nazwa, limit w groszach,
oznaczenie kosztów pośrednich. `grant_tranches`: harmonogram transz —
planowana data/kwota oraz, po wpływie, data/kwota otrzymania (opcjonalnie
powiązana z transakcją bankową).

## Alokacje kosztów i kwalifikowalność

`project_cost_allocations` wiąże koszt z projektem i linią budżetową.
Źródło kosztu jest rozwiązywane po stronie serwera z prawdziwych danych:

- **dokument zakupu** — potwierdzone dane faktury (`purchase_invoice_data`:
  XML KSeF albo ekstrakcja potwierdzona przez człowieka), kwota brutto,
  data wystawienia, Evidence ID;
- **wpis księgowy** — tylko zaksięgowany (`posted`), suma Wn, data wpisu;
- **transakcja bankowa** — tylko obciążenie, kwota bezwzględna, data
  księgowania;
- **manual** — wyłącznie ręczna wycena wolontariatu (wkład niepieniężny,
  wymagany opis wyceny).

Reguły kwalifikowalności są deterministyczne i zwracają powody odrzucenia
po polsku (`checkAllocation` w `src/domain/ngo.ts`):

- projekt zamknięty blokuje alokację;
- data kosztu poza okresem realizacji blokuje (przed i po okresie);
- niepotwierdzone źródło blokuje;
- kwota alokowana nie może przekraczać kwoty źródła, a suma alokacji
  źródła nie może przekroczyć 100% jego kwoty;
- przekroczenie limitu linii budżetowej **blokuje** alokację (budżet
  grantowy jest twardym limitem, nie sugestią);
- zadeklarowana kategoria niezgodna z kategorią linii blokuje;
- wolontariat tylko ze źródła manual, źródło manual tylko dla
  wolontariatu;
- ostrzeżenia (nieblokujące): wykorzystanie linii powyżej 90%, koszty
  pośrednie powyżej limitu % kosztów bezpośrednich.

Odrzucona próba jest zapisywana ze statusem `rejected` wraz z powodami,
API odpowiada 422, a agent NGO pokazuje ją jako koszt niekwalifikowalny.
Sumy i limity liczą wyłącznie alokacje `eligible`. Sprawdzenia limitów są
serializowane per organizacja (advisory lock), więc równoległe alokacje
nie przekroczą limitów.

Wkład własny jest śledzony osobno według źródła finansowania: środki
własne (`own`), darowizny (`donation`), wolontariat (`volunteer`,
niepieniężny). Podsumowanie projektu pokazuje wkład wymagany, wniesiony
i brakujący.

## Grant Firewall

Środki dotacji o określonym przeznaczeniu nie są ogólną gotówką
organizacji.

- Saldo projektu = transze otrzymane − koszty zakwalifikowane finansowane
  z dotacji. Ujemne saldo to prefinansowanie ze środków własnych.
- Gotówka zastrzeżona projektu jest podłogowana do zera **per projekt**,
  aby prefinansowanie jednego projektu nie maskowało środków
  zastrzeżonych innego. Projekty zamknięte nie wchodzą do firewalla.
- Do środków zastrzeżonych doliczane są niewykorzystane darowizny celowe.
- Digital Twin pokazuje gotówkę całkowitą, zastrzeżoną i swobodną
  (`cash.totalMinor/restrictedMinor/freeMinor`) oraz sekcję
  `grantFirewall` z projektami i provenance. Health Score (płynność,
  bufor VAT) jest liczony od gotówki **swobodnej**.
- Prognoza płynności startuje od gotówki swobodnej i jawnie raportuje
  wyłączoną kwotę zastrzeżoną (`restrictedExcludedMinor`).
- Daily Briefing pokazuje podział gotówki, ostrzega o prefinansowaniu
  i liczy „nadwyżkę gotówki” wyłącznie od środków swobodnych. Pulpit
  (SALDO INTELLIGENCE STATUS) pokazuje Grant Firewall, gdy organizacja
  ma projekty.

Bez salda bankowego gotówka swobodna jest `null` (nieznana) — kwota
zastrzeżona nadal jest znana z transz i darowizn.

## Darowizny

`donations`: darczyńca (opcjonalnie anonimowy — wtedy nazwisko nie jest
przechowywane), kwota, data, cel/przeznaczenie, oznaczenie darowizny
celowej (wymaga przeznaczenia), opcjonalne powiązanie z transakcją
bankową. Zestawienie roczne: suma, celowe/bez przeznaczenia, rozbicie
według przeznaczenia (`GET /api/ngo/donations?year=`).

Darowizna zasila wkład własny projektu tylko po **jawnej alokacji**
(`donation_allocations`, `POST /api/ngo/donations/:id/allocate`); suma
alokacji nie może przekroczyć kwoty darowizny. Niewykorzystana część
darowizny celowej pozostaje za Grant Firewall.

## Raporty dla grantodawców i terminy

Rozliczenie projektu za okres (`GET /api/ngo/projects/:id/report`):
budżet vs wykonanie per linia (w okresie i łącznie, % wykorzystania),
wkład własny wymagany/wniesiony/brakujący według źródeł, transze, lista
kosztów zakwalifikowanych z Evidence ID. Eksport CSV (średniki, przecinek
dziesiętny — polski Excel) i samodzielny widok drukowalny HTML
(`?format=csv|html`).

Terminy sprawozdawcze (`grant_deadlines`) są terminami **umownymi**, nie
podatkowymi, dlatego żyją w osobnej tabeli zamiast w `tax_obligations`
(mieszanie ich z kalendarzem podatkowym myliłoby podstawę prawną i
przesunięcia terminów). Są zintegrowane z Daily Briefingiem (sekcja
przyszłości: termin w ciągu 14 dni, przeterminowane jako krytyczne)
i z agentem NGO.

## Agent NGO

Regułowy agent `ngo` w rejestrze agentów (ustalenia z dowodami,
deduplikowane, niczego nie wykonuje sam):

- linia budżetowa wykorzystana powyżej 90% (100% = krytyczne),
- koniec okresu projektu w ciągu 30 dni przy niewykorzystanej dotacji,
- wkład własny poniżej 80% proporcjonalnie oczekiwanego tempa,
- prefinansowanie projektu (koszty z dotacji powyżej transz),
- termin sprawozdania przeterminowany lub w ciągu 14 dni,
- odrzucona alokacja jako koszt niekwalifikowalny,
- niewykorzystana darowizna celowa starsza niż 30 dni.

Dla organizacji innych niż NGO agent nie ma kontekstu i nie zgłasza
ustaleń.

## API i UI

- `GET/POST /api/ngo/projects`, `GET/PATCH /api/ngo/projects/:id`
- `POST /api/ngo/projects/:id/budget-lines`,
  `PATCH/DELETE .../budget-lines/:lineId`
- `POST /api/ngo/projects/:id/tranches`, `PATCH .../tranches/:trancheId`
- `POST /api/ngo/projects/:id/allocations` (422 + powody przy
  niekwalifikowalności), `DELETE .../allocations/:allocationId`
- `GET /api/ngo/projects/:id/report?format=json|csv|html&from=&to=`
- `GET/POST /api/ngo/donations`, `PATCH /api/ngo/donations/:id`,
  `POST /api/ngo/donations/:id/allocate`
- `GET/POST /api/ngo/deadlines`, `PATCH /api/ngo/deadlines/:id`
- `GET /api/ngo/summary` — Grant Firewall, projekty, darowizny, terminy,
  gotówka i Health Score z twina

Wszystkie endpointy: sesja, `organizationId` w query, granica tenanta
404, `ngo:read`/`ngo:manage`, 503 bez bazy, błędy po polsku, audyt
mutacji.

UI `/ngo` po polsku: Grant Firewall, projekty z paskami budżetu, linie
budżetowe, transze, alokacja kosztu z dokumentu lub wycena wolontariatu,
darowizny z alokacją do projektu, terminy sprawozdawcze, linki do raportu
CSV/HTML. Link z pulpitu; Grant Firewall widoczny też w SALDO
INTELLIGENCE STATUS.

## Świadome pominięcia

Sprawozdania OPP/KRS, rozliczenie 1,5% podatku, zbiórki publiczne,
generowanie sprawozdań w formatach wymaganych przez konkretnych
grantodawców (np. generator wniosków) oraz automatyczne dopasowywanie
transz/darowizn do transakcji bankowych (powiązanie jest dziś jawne,
ręczne).

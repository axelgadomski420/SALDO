# SALDO COLLECTIVE — CEO, STRATEGIST, RED TEAM, OPERATOR, LEARNING (Etap III)

Etap III zaczyna się od koordynacji: agenci analityczni (CFO, FUTURE, TAX,
GUARDIAN, ACCOUNTANT, NGO, SCOUT, LEGAL) zgłaszają ustalenia, role kolektywu zamieniają
je w decyzje przygotowane dla człowieka, OPERATOR wykonuje bezpieczne
zadania wewnętrzne, a LEARNING mierzy skuteczność kolektywu. **Nikt
w kolektywie nie wykonuje operacji finansowych** — wykonanie wymaga
mandatu z Etapu IV. Kolektyw liczy 14 agentów (z HR/PAYROLL); BANKING i API ARCHITECT
pozostają przyszłymi rolami. Opcjonalny
komentarz LLM może dotyczyć wyłącznie agregatów i jest oznaczony
`verified:false`; obliczenia są deterministyczne.

## Role

| Agent | Odpowiedzialność |
|---|---|
| SALDO STRATEGIST | Scenariusze what-if na Digital Twin, prognozie płynności i raporcie finansowym, z jawnymi założeniami i rankingiem |
| SALDO RED TEAM | Regułowa krytyka scenariuszy z danych: koncentracja kontrahentów, odrzucenia podobnych rekomendacji z pamięci doświadczeń, braki danych, niewidoczna sezonowość, matematyka utraty klientów |
| SALDO GUARDIAN | Weryfikacja pakietu: przeliczenie liczb ze źródeł, Grant Firewall, brak rekomendacji wymagających mandatu, kompletność założeń i pewności |
| SALDO CEO | Koordynator: deduplikacja ustaleń agentów, wykrywanie konfliktów, Top 3 priorytety, pakiety decyzyjne z rekomendacją |
| SALDO SCOUT | Okazje i sygnały z danych wewnętrznych, kursy NBP z oficjalnego źródła, rejestr źródeł zewnętrznych (szczegóły: docs/SCOUT_LEGAL.md) |
| SALDO LEGAL | Kalendarz compliance z podstawą prawną i rejestr zmian prawnych ze źródłami; informacyjnie, nie porada prawna (szczegóły: docs/SCOUT_LEGAL.md) |
| SALDO OPERATOR | Kolejka bezpiecznych zadań wewnętrznych z harmonogramami, retry/dead-letter i śladem PCAFE-lite; operacje mandatowe odrzuca (szczegóły: docs/OPERATOR_LEARNING.md) |
| SALDO LEARNING | Karty skuteczności, dryf, propozycje strojenia priorytetów w trybie shadow z backtestem; parametry aktywuje człowiek, wersjonowane i odwracalne (szczegóły: docs/OPERATOR_LEARNING.md) |

## Scenariusze STRATEGIST (`src/domain/strategy.ts`)

Każdy scenariusz: założenia jawne, przewidywany wpływ 90 dni na gotówkę,
wynik i marżę (grosze, przed podatkiem dochodowym), ryzyka, koszt
wdrożenia, odwracalność, pewność z kompletności danych.

1. **Podwyżka cen o X%** — wariant stałego wolumenu i wariant utraty
   klientów; baza przychodów z raportu poprzedniego miesiąca × 3 albo,
   przy jego braku, jawnie oznaczone przybliżenie wpływami bankowymi.
2. **Redukcja kosztów kategorii o X%** — domyślnie największa kategoria
   obciążeń 90 dni z transakcji bankowych.
3. **Skrócenie DSO o N dni** — uwolniona gotówka = dzienna sprzedaż × dni,
   ograniczona saldem otwartych należności; efekt gotówkowy, nie wynikowy.
4. **Nadwyżka powyżej bufora** — gotówka **swobodna** minus bufor
   (domyślnie 3 miesiące obciążeń) minus rezerwa podatkowa. SALDO wskazuje
   wyłącznie kwotę i horyzont; **nie rekomenduje konkretnych produktów
   finansowych** i nie zakłada żadnego przychodu z lokowania.
5. **Tempo wydatkowania dotacji (NGO)** — niewykorzystana dotacja i
   wymagane tempo miesięczne do końca okresu projektu; środki pozostają
   zastrzeżone (Grant Firewall).

Scenariusz niedostępny na danych (np. brak salda, brak należności) jest
zgłaszany z powodem, nigdy liczony na wymyślonych liczbach.

### Ranking

Ocena 0–100 z rozbiciem: wpływ 0–40 (efekt 90 dni względem miesięcznych
obciążeń), bezpieczeństwo 0–25 (poziom ryzyka i werdykt RED TEAM),
odwracalność 0–15, pewność danych 0–20. Ta sama baza danych zawsze daje
ten sam ranking.

## RED TEAM

Werdykt `survived` (przetrwał krytykę) albo `caution` (wymaga
ostrożności) z kontrargumentami wyłącznie z danych, m.in.:

- największy odbiorca > 40% otwartych należności przy podwyżce cen,
- ujemny wariant utraty klientów,
- podobne rekomendacje odrzucane wcześniej (`strategy_outcome` w pamięci
  doświadczeń),
- pewność danych < 60% i krótka historia transakcji (sezonowość),
- prognoza ujemna przy scenariuszu nadwyżki.

## GUARDIAN — weryfikacja pakietu

Kontrole z wynikiem `pass`/`warn`/`block`:

1. **Liczby przeliczone ze źródeł** — ponowna symulacja z tego samego
   kontekstu musi dać identyczne wpływy i kwoty; niezgodność blokuje.
2. **Grant Firewall** — nadwyżka nie może przekraczać gotówki swobodnej
   powyżej bufora i rezerwy; tempo dotacji nie może przekraczać
   niewykorzystanej dotacji.
3. **Brak rekomendacji wymagających mandatu** — żaden scenariusz nie
   nakazuje płatności, kredytu ani konkretnego produktu finansowego.
4. **Kompletność założeń i pewności** oraz **pewność danych** (ostrzeżenie
   poniżej 50%).

Werdykt `block` sprawia, że CEO rekomenduje odroczenie decyzji.

## CEO — protokół koordynacji

1. Cykl zaczyna się od odświeżenia ustaleń agentów analitycznych.
2. **Deduplikacja tematyczna**: ustalenia kilku agentów o tym samym
   temacie (np. FUTURE „przeterminowane należności” + ACCOUNTANT
   „przeterminowane rozrachunki”) stają się jednym priorytetem ze
   wszystkimi źródłami; potwierdzenie przez kilku agentów podnosi ocenę
   w jawnych granicach.
3. **Konflikty jawne**: np. ryzyko płynności FUTURE kontra nadwyżka
   STRATEGIST, prefinansowanie projektu kontra nadwyżka, przeterminowany
   obowiązek podatkowy kontra scenariusz wzrostu. Rozstrzygnięcie zawsze
   stawia bezpieczeństwo i legalność przed optymalizacją.
4. **Top 3 priorytety** z uzasadnieniem trafiają do Daily Briefingu
   (sekcja „Priorytety CEO”, gdy istnieją pakiety do decyzji).
5. **Pakiety decyzyjne** (`decision_packages`): problem, opcje
   STRATEGIST (zawsze też „bez zmian / odroczenie”), krytyka RED TEAM,
   weryfikacja GUARDIAN, rekomendacja CEO, status
   `proposed/accepted/rejected/deferred`. Jeden otwarty pakiet na
   temat+rekomendację — powtarzane cykle nie piętrzą duplikatów.
6. Przebieg CEO zapisuje się w `agent_runs` jak każdy przebieg agenta;
   cykl i decyzje są audytowane.

Decyzja człowieka (z powodem) zasila pamięć doświadczeń jako
zweryfikowane `strategy_outcome` — RED TEAM czyta odrzucenia przed
kolejnym podobnym scenariuszem, a STRATEGIST/CEO uczą się w granicach
opisanych w [COLLECTIVE_LEARNING.md](COLLECTIVE_LEARNING.md). Uczenie
nadal nie zmienia reguł podatkowych, uprawnień ani kodu.

## API i UI

- `POST /api/agents/ceo/run` — pełny cykl kolektywu (`agents:run`)
- `GET /api/strategy/packages` — pakiety decyzyjne (`twin:read`)
- `POST /api/strategy/packages/[id]/decide` — decyzja człowieka
  (`agents:run`, audyt, doświadczenie; ponowna decyzja 409)
- `GET /api/strategy/scenarios` — symulacje na żądanie z parametrami
  (`twin:read`, przeliczanie serwerowe)
- Ekran `/strategy`: priorytety CEO, konflikty, pakiety z przyciskami
  decyzji, symulator z suwakami parametrów, historia decyzji.

Granica tenanta: obca organizacja zwraca 404; bez bazy endpointy
odpowiadają uczciwe 503.

## Granice i pominięcia

- BANKING i API ARCHITECT jako osobni agenci — przyszłe role (BANKING
  wymaga mandatów Etapu IV).
- Negocjacje między agentami prowadzone przez LLM — krytyka i koordynacja
  są regułowe i deterministyczne; LLM może co najwyżej komentować
  agregaty (`verified:false`).
- Embeddingi/Qdrant — nadal zaplanowane, nie udawane. Tryb shadow działa
  dla propozycji strojenia LEARNING (backtest na historii).
- Scenariusze są symulacjami z założeniami, nie prognozami gwarantowanymi
  ani rekomendacjami inwestycyjnymi.

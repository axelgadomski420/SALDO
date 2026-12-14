# SALDO BRAIN — Etap C MASTER BUILD PROMPT 3.0

Wersja: 2026-12-14. Migracja: `0031_saldo_brain.sql`.
Kod: `src/domain/brain.ts`, `src/server/agents/brain-context.ts`,
UI: `/agents` PL/EN.

## Kolektyw 21 agentów

Do dotychczasowych 15 agentów dołączyło sześć deterministycznych
agentów regułowych. Każdy zgłasza ustalenia z dowodami i
rekomendacją; żaden nie wykonuje operacji finansowych ani urzędowych.

- **MEMORY** — konflikty aktywnych decyzji tego samego tematu,
  rekordy nieaktualne i ważne niezweryfikowane. Nie wybiera wersji
  samodzielnie i nie zapisuje hipotez jako faktów.
- **GOVERNMENT** — sprawy urzędowe: brak właściwego organu,
  brakujące dokumenty z checklisty, zablokowane kroki oraz terminy.
  Termin niepotwierdzony jest jawnie oznaczony i nigdy nie jest
  prezentowany jako ustawowy.
- **DOCUMENT** — dokumenty bez klasyfikacji, niekompletne ekstrakcje
  czekające na potwierdzenie człowieka, możliwe duplikaty nazw
  plików (inna treść SHA-256) i wygasające terminy umowne spraw.
- **PAYMENT** — przygotowane pakiety płatności czekające na
  akceptację, blokada identycznego duplikatu (odbiorca + kwota +
  tytuł), przeterminowane zobowiązania zakupowe. SALDO nie wykonuje
  przelewu: bez licencji PIS płatność wykonuje człowiek w banku.
  Blokada duplikatu działa też w planowaniu operacji PCAFE
  `prepare-payment-package` (409 przed utworzeniem operacji).
- **SUPPLIER** — rosnące zakupy u dostawcy (sygnał z faktur, nie
  dowód podwyżki cen jednostkowych), koncentracja zakupów i
  wygasające terminy umowne.
- **GRANT** — nabory dodane ręcznie z linkiem https do regulaminu
  (`grant_calls`, API `/api/ngo/calls`), tempo wydatkowania projektu
  przy Grant Firewall i terminy rozliczeń. SALDO nie wymyśla
  konkursów; wyszukiwanie naborów to przyszły GRANT INTELLIGENCE.

## Kontrakty agentów

Każdy z 21 agentów ma wersjonowany kontrakt
(`buildAgentContracts`): wejście, wyjście, zakres danych wyłącznie
własnej organizacji, uprawnienia, narzędzia, limity ustaleń i
dowodów, timeout, retry i politykę błędów. Kontrakt jest
walidowany przy rejestracji każdego przebiegu
(`contractForAgent`); przebieg zapisuje `contract_version` i
`contract_hash`. Zakazane uprawnienia (wykonanie płatności,
składanie deklaracji, zmiana reguł podatkowych, rozszerzanie
własnych uprawnień) odrzucają kontrakt. Tylko OPERATOR może
wykonywać autoryzowane operacje, zawsze za mandatem PCAFE.

## RED TEAM i GUARDIAN

- RED TEAM przelicza sumy niezależną ścieżką (BigInt, odwrotna
  kolejność składników) i terminy z daty zdarzenia, sprawdzając
  źródło i jego aktualność. Nie powtarza odpowiedzi pierwszego
  agenta.
- GUARDIAN gate sprawdza zgodę, aktywny mandat dla operacji
  nieodwracalnych, limity, kill switch i listę akcji zakazanych
  (przelew, kredyt, zmiana uprawnień).

## CEO, briefing, COMMAND CENTER, uczenie

CEO grupuje ustalenia nowych agentów w tematy (sprawy urzędowe,
płatności, dostawcy, pamięć) i wykrywa konflikty: duplikat
płatności kontra zaległe zobowiązania, termin urzędowy kontra
scenariusz wzrostu, konflikt pamięci kontra strategia — zawsze
priorytet bezpieczeństwa i legalności. Ustalenia trafiają do
briefingu i COMMAND CENTER istniejącymi ścieżkami. Nowi agenci
mają kompetencje uczenia z zweryfikowanych wyników własnych
ustaleń (DOCUMENT także z korekt ekstrakcji, PAYMENT z wyników
PCAFE, GRANT z ustaleń NGO).

## Ograniczenia

Agenci są regułowi, nie LLM. SUPPLIER widzi wzrost zakupów, nie
cen jednostkowych. DOCUMENT wykrywa wygasanie z terminów umownych
spraw, nie z OCR dat ważności. PAYMENT nie inicjuje przelewu.
GRANT nie wyszukuje konkursów. Skuteczność w UI to odsetek
potwierdzonych ustaleń spośród rozstrzygniętych; brak decyzji =
jawny brak, nie wymyślona liczba.

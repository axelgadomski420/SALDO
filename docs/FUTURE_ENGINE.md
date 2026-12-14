# FUTURE ENGINE i RED TEAM w obliczeniach

Wersja: 2026-12-14. Naprawia znaleziska audytu F-13 (prognoza bez
zobowiązań i zaliczek) i F-04 (RED TEAM martwy poza testami) z
`docs/MASTER_EXCELLENCE_AUDIT.md`. Migracja 0036.

## Prognoza płynności (F-13)

Deterministyczna arytmetyka w groszach, horyzonty 30/90/180 dni
(`GET /api/future/cashflow?days=30|90|180`), cztery scenariusze
bazowy/optymistyczny/pesymistyczny/kryzysowy z jawnymi założeniami.
Każde zdarzenie ma źródło i pewność (confirmed/estimated/planned).
Zobowiązania nie są skalowane scenariuszami — podatki i faktury nie
maleją w scenariuszu optymistycznym; skalowane są wpływy (opóźnienie
i udział ściągalności) oraz wykryte obciążenia cykliczne.

Źródła przepływów:

- należności sprzedażowe w terminach, przesunięte o historyczne
  opóźnienie kontrahenta; zaliczki otrzymane są już w saldzie
  startowym, a reszta rozliczeniowa jest należnością;
- zobowiązania zakupowe i zaliczki do dostawców z potwierdzonych
  dokumentów: kwota otwarta = brutto − potwierdzone dopasowania
  bankowe, termin z dokumentu (`payment_due_date`, migracja 0036;
  ekstrakcja PDF i XML FA `Platnosc/TerminPlatnosci/Termin`) albo
  jawne założenie sprzedaż + 14 dni oznaczone jako szacunek;
  korekty zakupowe nie są wpływem i nie wchodzą do prognozy;
- podatki VAT/PIT/CIT i ZUS z kalendarza obowiązków Tax Engine
  (VAT liczony raz, z kalendarza; PIT płatnika i ZUS z płac bez
  podwójnego liczenia względem kalendarza);
- płace z zatwierdzonych list (netto, PIT płatnika, ZUS);
- umowy cykliczne, w tym raty kredytów i leasingu jako zobowiązania
  umowne typu loan/leasing;
- raty ugód windykacyjnych jako wpływy;
- obciążenia cykliczne wykryte z historii transakcji;
- sezonowość tylko przy co najmniej 12 pełnych miesiącach historii:
  resztowy wpływ miesięczny ponad należności już wystawione na dany
  miesiąc, liczony 50/100/25/0% w scenariuszach. Poniżej 12 miesięcy
  prognoza jawnie nie zgaduje sezonowości;
- transze grantów są środkami zastrzeżonymi (Grant Firewall):
  raportowane osobno, nigdy nie zasilają gotówki swobodnej.

Luka płynności: pierwsza data poniżej zera w scenariuszu bazowym,
głębokość, dni do luki i konkretne działania zapobiegawcze (kwota do
zabezpieczenia, przyspieszenie przeterminowanych należności,
negocjacje zobowiązań zakupowych; podatków/ZUS/płac nie przesuwa się
bez formalnej decyzji). Agent FUTURE i briefing zgłaszają lukę z
działaniami. UI `/future`: wybór horyzontu, luka, źródła przepływów,
status RED TEAM, transze zastrzeżone.

## RED TEAM w produkcji (F-04)

`src/domain/redteam.ts` przelicza krytyczne wyniki drugą ścieżką
(BigInt, składniki w odwrotnej kolejności, salda dzienne odtwarzane z
surowych zdarzeń). Rejestr `red_team_verifications` zapisuje wynik,
różnicę i dowody obu ścieżek (`GET /api/red-team`). Rozbieżność
blokuje zatwierdzenie albo oznacza wynik do wyjaśnienia — nigdy nie
przechodzi po cichu.

Wpięcia produkcyjne:

- prognoza płynności: przeliczenie każdego scenariusza co do grosza,
  zapis przy odczycie `/api/future/cashflow`, status w odpowiedzi i UI;
- obliczenie podatkowe `/api/tax/calculation`: tożsamość rozbicia,
  znak VAT należny/naliczony, reguły ze źródłem prawnym;
- zatwierdzenie listy płac: sumy runa vs niezależne sumy pozycji,
  rozbieżność blokuje (422), wpis rejestru przetrwa rollback;
- akceptacja pakietu płatności: kwota pakietu = kwota operacji PCAFE,
  rozbieżność blokuje akceptację;
- zatwierdzenie sprawozdania: aktywa = pasywa, blokuje przed MFA;
- zatwierdzenie zeznania rocznego: do zapłaty − nadpłata =
  podatek − zaliczki, blokuje przed MFA.

RED TEAM weryfikuje arytmetykę i spójność wewnętrzną; nie wymyśla
reguł i nie zmienia wyników. Rejestr obejmuje eksport i purge RODO.

## Ograniczenia

- Zobowiązania zakupowe bez terminu na dokumencie używają założenia
  +14 dni (oznaczonego jako szacunek); dokumenty niepotwierdzone nie
  wchodzą do prognozy.
- Prognoza jest projekcją z założeniami, nie gwarancją; kwoty
  podatkowe są szacunkami Tax Engine, nie deklaracjami.
- Sezonowość wymaga 12 miesięcy historii bankowej w PLN.

# C2 — PIT osoby prywatnej

Migracja 0026. Kreator `/personal/tax` PL/EN, API `/api/personal-tax`,
silnik deterministyczny `src/domain/personal-tax.ts` (grosze),
serwis `src/server/personal-tax/service.ts`.

## Zakres

- PIT-37 i PIT-36 (skala), PIT-38 (kapitały 19%), PIT-39
  (nieruchomości 19%); najem prywatny jako źródło ryczałtowe
  (powiązanie PIT-28, stawka 8,5%/12,5% podawana per źródło).
- PIT-11 wielu płatników: ręcznie z walidacją albo z dokumentu
  (deterministyczny parser tekstu ekstrakcji, kolejka potwierdzenia —
  niepotwierdzone źródło nie wchodzi do obliczenia).
- Źródła: praca, zlecenie, emerytura/renta, inne skalowe, najem,
  kapitały, nieruchomości.
- Ulgi z limitami: dzieci (miesiące, limit dochodu przy 1 dziecku,
  zwrot niewykorzystanej części do składek), rehabilitacyjna,
  darowizny 6% dochodu, internet 760 zł / 2 lata,
  termomodernizacyjna 53 000 zł, IKZE z limitem rocznym.
- Wspólne rozliczenie małżonków z porównaniem osobno vs wspólnie
  i rekomendacją; samotny rodzic (podwójny podatek od połowy podstawy).
- Korekty jako wersje z uzasadnieniem i różnicą podatku.
- Pisma jako sprawy kategorii `taxes` + szkice MAILBOX z podstawą
  prawną: zwrot nadpłaty (art. 73 Ordynacji), raty i odroczenie
  (art. 67a), czynny żal (art. 16 KKS), wyjaśnienie korekty
  (art. 81). Termin ustawowy 30 kwietnia w alertach sprawy.
- Eksport XML e-Deklaracji strukturalny (pozycje podsumowujące,
  CelZlozenia 1/2) i HTML z instrukcją złożenia. Statusy
  draft/approved/filed; `filed` tylko z rzeczywistym UPO wgranym
  przez użytkownika. Zatwierdzenie: właściciel konta, MFA gdy
  włączone.

## Parametry i źródła (weryfikacja 2026-12-14)

Lata 2025 i 2026: skala 12%/32%, próg 120 000 zł, kwota
zmniejszająca 3 600 zł (kwota wolna 30 000 zł), KUP 250/300 zł
mies. z limitami 3 000/4 500/3 600/5 400 zł, ulga na dzieci
92,67/92,67/166,67/225,00 zł mies., limity dochodu 112 000 /
56 000 zł, darowizny 6%, internet 760 zł, termomodernizacja
53 000 zł, IKZE 2025: 10 407,60 / 15 611,40 zł, 2026: 11 304 /
16 956 zł, PIT-38/39 19%, straty kapitałowe 5 lat / 50% /
jednorazowo 5 mln zł, ulga mieszkaniowa proporcjonalna 3 lata,
termin 30 kwietnia.

Źródła oficjalne: ustawa o PIT (t.j. Dz.U. 2026 poz. 592),
podatki.gov.pl — broszury PIT-36/PIT-38 za 2025, strony ulg
(ulga na dziecko, rehabilitacyjna, darowizny, internet,
termomodernizacyjna), gov.pl IKZE, Ordynacja podatkowa,
KKS (Dz.U. 2025 poz. 633). Formularze za 2025: PIT-37(31),
PIT-36(32), PIT-38(18), PIT-39(12), PIT-11(29), PIT/O(30),
PIT/D(31).

Rok bez zweryfikowanych parametrów zwraca jawny brak
(`missingRulesYear`) — SALDO nie ekstrapoluje stawek.

## Ograniczenia (uczciwie)

- e-Urząd Skarbowy / Twój e-PIT: brak publicznego API
  (macierz w `docs/MASTER_AUDIT.md`) — SALDO przygotowuje
  deklarację i oficjalną ścieżkę, nie udaje wysyłki.
- XML strukturalny, nie walidowany XSD; pozycje szczegółowe
  formularzy do uzupełnienia w Twój e-PIT/e-Deklaracjach.
- Ulga rehabilitacyjna bez katalogu kategorii i limitów
  szczegółowych (przewodnik/pies 2 280 zł w dokumentacji);
  kwota wpisywana przez użytkownika z ostrzeżeniem w kreatorze.
- PIT-36L i pełny PIT-28 działalności obsługuje moduł deklaracji
  rocznych JDG; tu najem prywatny jako źródło ryczałtowe.
- Pisma nie są poradą prawną ani reprezentacją; decyzje
  uznaniowe (raty/odroczenie) podejmuje organ.

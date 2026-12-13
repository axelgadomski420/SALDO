# SALDO HR / PAYROLL — kadry i płace

Moduł kadr i płac (migracja `0014_payroll.sql`, UI `/payroll`, API
`/api/payroll`, agent **SALDO HR / PAYROLL** — czternasty w kolektywie).
Obliczenia są deterministyczne (grosze, stawki w punktach bazowych),
parametry roczne istnieją tylko dla lat zweryfikowanych w oficjalnych
źródłach — rok bez parametrów to jawny błąd, nigdy zgadywanie stawek
(ta sama reguła co Tax Engine). Obsługiwane lata: **2025 i 2026**.

## Dane pracownicze (szczególnie wrażliwe)

- PESEL i IBAN przechowywane wyłącznie jako szyfrogram AES-256-GCM
  (`HR_SECRET_KEY`, awaryjnie `AUTH_SECRET_KEY`; klucz 32-bajtowy base64
  poza bazą). Bez klucza moduł odmawia zapisu — nigdy plaintext.
- Deduplikacja PESEL przez HMAC-SHA256 z kluczem serwerowym (nie goły hash).
- API zwraca wyłącznie maski (`44*******59`, `PL61 **** … 2874`).
  Pełny PESEL opuszcza serwis tylko w jawnym eksporcie deklaracyjnym
  z `revealPesel=1`.
- Dostęp: `hr:read` / `hr:manage` / `payroll:run` (owner/admin wszystkie,
  accountant `hr:read` + `payroll:run`; viewer i agent — brak).
  Obca organizacja = 404.
- Każdy odczyt danych pracowniczych, eksport i mutacja piszą zdarzenie
  audytu (`payroll.*`) w łańcuchu hashy.
- Eksport RODO zawiera wyłącznie maski; purge usuwa tabele płacowe,
  a przy legal hold odłącza osoby od zachowanych rekordów.

## Parametry i źródła (zweryfikowane 2026-12-13)

| Parametr | 2025 | 2026 | Źródło |
|---|---|---|---|
| Płaca minimalna | 4 666 zł | 4 806 zł (31,40 zł/h) | rozporządzenie RM: Dz.U. 2024 poz. 1362; Dz.U. 2025 poz. 1242 |
| Limit podstawy emerytalno-rentowej (30×) | 260 190 zł | 282 600 zł (30 × 9 420 zł) | art. 19 ustawy systemowej; obwieszczenie MRPiPS M.P. 2025 poz. 1206 |
| Emerytalna | 19,52% (9,76 + 9,76) | jw. | art. 22 ustawy o systemie ubezpieczeń społecznych |
| Rentowa | 8% (1,50 + 6,50) | jw. | jw. |
| Chorobowa | 2,45% pracownik | jw. | jw. |
| Wypadkowa | pracodawca; domyślnie 1,67% (płatnik ≤ 9 ubezpieczonych), zakres 0,67–3,33%, konfigurowalna per organizacja | jw. | ustawa wypadkowa + rozporządzenie ws. stóp |
| Zdrowotna | 9% podstawy po składkach społecznych; limit art. 83 | jw. | art. 79, 81, 83 ustawy zdrowotnej |
| Fundusz Pracy + Solidarnościowy | 2,45% | 2,45% (1,00 + 1,45) | ustawa budżetowa 2026 art. 25–27 (Dz.U. 2026 poz. 62) |
| FGŚP | 0,10% | 0,10% | jw. |
| PIT skala | 12% do 120 000 zł, 32% powyżej; kwota wolna 30 000 zł | jw. | art. 27 ustawy o PIT |
| PIT-2 miesięcznie | 300 zł (podział 150/100) | jw. | art. 31b ustawy o PIT |
| KUP umowa o pracę | 250 zł/mies. (3 000/rok), dojazd 300 zł (3 600/rok) | jw. | art. 22 ust. 2 ustawy o PIT |
| KUP zlecenie/dzieło | 20%, autorskie 50% do 120 000 zł/rok | jw. | art. 22 ust. 9 ustawy o PIT |
| Ulga dla młodych | do 85 528 zł/rok | jw. | art. 21 ust. 1 pkt 148 ustawy o PIT |
| PPK | pracownik 2%, pracodawca 1,5% (podstawowe) | jw. | art. 27 ustawy o PPK |
| Ryczałt PIT umowy cywilne ≤ 200 zł | 12% bez KUP | jw. | art. 30 ust. 1 pkt 5a ustawy o PIT |

Terminy: DRA i składki do **15. dnia** następnego miesiąca (płatnicy
z osobowością prawną) albo **20. dnia** (pozostali, m.in. JDG) — art. 47
ustawy systemowej, ZUS. Zaliczka PIT płatnika do **20. dnia** — art. 38
ustawy o PIT. **PIT-4R** do urzędu skarbowego do końca stycznia,
**PIT-11** do US do końca stycznia i do pracownika do końca lutego —
art. 39 i 42 ustawy o PIT (MF, podatki.gov.pl). Terminy w sobotę/święto
przesuwają się na następny dzień roboczy.

Zasady umów: student/uczeń do 26 lat na zleceniu bez składek społecznych
i zdrowotnej (art. 6 ust. 4 ustawy systemowej); zlecenie przy innym tytule
co najmniej płacy minimalnej — tylko zdrowotna; chorobowa przy zleceniu
dobrowolna; dzieło co do zasady poza składkami. Limit zdrowotnej art. 83:
składka nie wyższa niż zaliczka wg zasad z 31.12.2021 r. (17% podstawy
minus 43,76 zł) — wiąże tylko przy niskich wynagrodzeniach
(np. 1 000 zł brutto → 60,45 zł zamiast 77,66 zł).

## Zakres funkcjonalny

- Pracownicy, umowy (o pracę / zlecenie / o dzieło / B2B jawnie poza
  listą płac), nieobecności podstawowe.
- Miesięczna lista płac per umowa: brutto, składki pracownika
  i pracodawcy, zdrowotna, KUP, zaliczka PIT (z progiem narastająco),
  netto, koszt pracodawcy; narastające podstawy z zatwierdzonych list
  i sald otwarcia umowy.
- Pasek płac HTML do druku/PDF dla pracownika.
- Zatwierdzenie listy tworzy propozycję dekretacji
  Wn 404/405, Ma 230/224/223/240 (bilans co do grosza); księgowanie
  człowiek albo mandat `post-proposal`.
- Zobowiązania ZUS i PIT płatnika w kalendarzu podatkowym z kwotami
  z zatwierdzonych list; PIT-4R/PIT-11 w kalendarzu i LEGAL.
- Twin: zatrudnienie, miesięczny koszt pracy, zobowiązania netto/ZUS/PIT;
  prognoza: zaplanowane wypływy netto/ZUS/PIT; raporty: sekcja kosztu
  pracy (P&L z ksiąg 404/405, bez podwójnego liczenia).
- Agent HR/PAYROLL: koniec umowy, brak IBAN, niewypłacona lista,
  terminy DRA/PIT, brak listy za poprzedni miesiąc.
- Zestawienia przygotowawcze DRA / PIT-4R / PIT-11 w CSV/JSON.

## Ograniczenia (jawne)

- **SALDO nie wysyła deklaracji** do ZUS ani urzędu skarbowego i nie
  wykonuje przelewów wynagrodzeń — dane są przygotowawcze, złożenie
  przez PUE ZUS / e-Deklaracje, wypłata z banku, potem oznaczenie listy
  jako wypłaconej.
- Brak pełnej ewidencji czasu pracy, nadgodzin, dodatków stażowych
  i świadczeń pozapłacowych; nieobecności to model uproszczony
  (urlop płatny bez wpływu, bezpłatna proporcjonalnie, chorobowe 80%
  podstawy/30 — bez średniej z 12 miesięcy, okresu zasiłkowego
  i zasiłku ZUS po 33/14 dniach).
- PPK: tylko wpłaty podstawowe w naliczeniu; brak rozliczeń
  z instytucją finansową, deklaracji PPK i wpłat dodatkowych.
- Brak rozliczenia zlecenia z własnym pracodawcą, zbiegu tytułów
  w jednej organizacji, dzieła z własnym pracodawcą, wynagrodzeń
  członków zarządu/prokurentów, świadczeń emerytalnych, zajęć
  komorniczych (poza ręcznym potrąceniem), urlopów macierzyńskich
  i świadectw pracy.
- Zwolnienia z FP/FGŚP (wiek, powrót z urlopu) i stawka wypadkowa
  wymagają potwierdzenia płatnika; podstawa poniżej płacy minimalnej
  nie nalicza funduszy i pokazuje ostrzeżenie.
- Parametry tylko 2025/2026; kolejny rok wymaga weryfikacji źródeł
  i dopisania zestawu parametrów.

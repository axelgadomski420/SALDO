# SALDO GOVERNANCE — COMPANY i FOUNDATION

Migracja 0038, UI `/governance` PL/EN, API `/api/governance`,
uprawnienia `governance:read/manage` (owner/admin pełne,
accountant/viewer/agent tylko odczyt). Ceny bez zmian:
PRIVATE 99, JDG 149, COMPANY 499, FOUNDATION 499 zł brutto/mies.

## Zakres

### COMPANY (sp. z o.o.)

- Organy (zgromadzenie wspólników, zarząd, rada nadzorcza, inne)
  i kadencje członków z alertem wygaśnięcia ≤90 dni i kadencji
  wygasłej; koniec kadencji liczony z lat kadencji organu, jeśli
  nie podano daty.
- Wspólnicy i udziały: liczba udziałów, wartość udziału, głosy na
  udział, kapitał z udziałów kontra zadeklarowany kapitał
  zakładowy, flaga potencjalnego beneficjenta rzeczywistego
  (>25% udziałów albo głosów — próg z ustawy AML, wskazówka, nie
  ustalenie beneficjenta).
- Zgromadzenia z porządkiem obrad, statusem i protokołem
  (dokument z Evidence ID albo tekst protokołu).
- Uchwały: numer, przedmiot, rok obrotowy, głosowanie ważone
  głosami; kworum i większość z umowy spółki wpisane w ustawieniach
  (bps), snapshot głosów uprawnionych (wspólnicy albo aktywni
  członkowie organu). Brak kworum = uchwała odrzucona; kworum
  niezweryfikowane jest oznaczone jawnie, nigdy zgadywane.
  Głosy wstrzymujące są obecne, ale nie są głosami oddanymi.
- Uchwała przyjęta tworzy obowiązki i zadania COMMAND CENTER:
  zmiana zarządu/rady/statutu/kapitału/reprezentacji → zgłoszenie
  do KRS w 7 dni; zmiana kapitału/zarządu → aktualizacja CRBR
  w 14 dni; zatwierdzenie sprawozdania → złożenie do rejestru
  sądowego w 15 dni od zatwierdzenia i zamknięcie obowiązków
  zatwierdzenia/zwyczajnego zgromadzenia za ten rok.
- Kalendarz roczny: sporządzenie sprawozdania finansowego
  3 miesiące od dnia bilansowego, zwyczajne zgromadzenie
  6 miesięcy po roku obrotowym, złożenie do rejestru 15 dni od
  zatwierdzenia (wpis kalendarza pokazuje datę graniczną).
  Rok obrotowy inny niż kalendarzowy z ustawień profilu.
- Pożyczki wspólników (kierunek, kapitał, saldo, oprocentowanie,
  termin), rejestr konfliktów interesów.
- Reprezentacja wyłącznie z IDENTITY/migawki KRS (odczyt).

### FOUNDATION (fundacja)

- Statut: wersje z datą obowiązywania, celami statutowymi,
  rodzajami działalności (nieodpłatna/odpłatna/gospodarcza)
  i dokumentem z Evidence ID.
- Organy: zarząd fundacji, rada fundacji, komisja rewizyjna,
  fundator; kadencje jak w COMPANY.
- Rozdzielenie działalności księgowe: mapowanie kont na rodzaj
  działalności, podsumowanie przychodów/kosztów/wyniku
  z zaksięgowanych zapisów bieżącego roku (konta zespołu 7
  przychody, 4/5 koszty). Konta przychodowe/kosztowe z obrotami
  bez mapowania są wykazane jawnie — SALDO nie przypisuje ich
  automatycznie. To kontrola rozdzielenia, nie osobna ewidencja;
  księgi prowadzi moduł księgowości.
- Sprawozdanie roczne: do ministra właściwego wskazanego
  w profilu (nadzór wg KRS), elektronicznie na formularzu
  z BIP Ministra Sprawiedliwości, udostępnione publicznie.
  **Ustawa nie określa terminu** („corocznie") — termin końca
  roku następnego jest typowany `official` (wskazanie
  ministerstw), nigdy `statutory`. Częsty błąd „31 marca"
  nie jest terminem ustawowym tego sprawozdania.
- OPP: status jawny (`unknown`/`none`/`opp`, deklaracja
  użytkownika). OPP publikuje sprawozdanie merytoryczne
  i finansowe w bazie NIW do 15 lipca (termin ustawowy);
  wtedy zwolniona ze sprawozdania do ministra. Bez statusu OPP
  nie ma środków z 1,5% podatku. Darowizny podsumowane z modułu
  NGO (w tym celowe za Grant Firewall).
- Wolontariat: rejestr porozumień (zakres, okres, forma pisemna,
  dokument); alert, gdy współpraca ponad 30 dni bez porozumienia
  pisemnego.
- Uchwały organów fundacji z kworum/wiekszością ze statutu,
  konflikty interesów.

### Agenci i alerty

Agent GOVERNMENT zgłasza obowiązki governance po terminie
(krytyczne) i zbliżające się ≤30 dni; agent LEGAL kadencje
wygasające/wygasłe i wolontariat bez porozumienia pisemnego.
Ustalenia trafiają do briefingu przez kontekst twin. Zadania
z uchwał trafiają do COMMAND CENTER (`command_tasks`,
source `governance`, deduplikowane po tytule).

## Granice uczciwości

- SALDO **nie składa** wniosków do KRS, CRBR, ministra ani NIW.
  CRBR zgłasza wyłącznie osoba uprawniona do reprezentacji;
  SALDO tworzy zadanie i przypomnienie, wykonanie oznacza
  użytkownik, opcjonalnie z dokumentem dowodowym złożenia.
- Kworum/wiekszość pochodzą z umowy spółki/statutu wpisanych
  przez użytkownika; domyślna większość bezwzględna >50% głosów
  oddanych. SALDO nie czyta umowy spółki automatycznie.
- Flaga beneficjenta rzeczywistego to próg >25%, nie ustalenie
  beneficjenta w rozumieniu ustawy AML.
- Status OPP jest deklaracją użytkownika, nie weryfikacją
  w wykazie NIW.
- Terminy typowane: `statutory` tylko z przepisu, `official`
  dla wskazania organu, nigdy termin przewidywany jako ustawowy.

## Źródła oficjalne (zweryfikowane 2026-12-14)

- Kodeks spółek handlowych (ELI, Dz.U. 2000 nr 103 poz. 1037):
  art. 228 (uchwały wspólników), art. 231 § 1 (zwyczajne
  zgromadzenie w 6 miesięcy), art. 245 (bezwzględna większość
  głosów oddanych), organy art. 201–254.
  https://api.sejm.gov.pl/eli/acts/DU/2000/1037/text.html
- Ustawa o rachunkowości: art. 52 ust. 1 (sporządzenie
  3 miesiące), art. 53 ust. 1 (zatwierdzenie 6 miesięcy),
  art. 69 ust. 1–2 (złożenie do rejestru sądowego 15 dni od
  zatwierdzenia; niezatwierdzone także w 15 dni po terminie).
- Ustawa o Krajowym Rejestrze Sądowym: art. 22 (zgłoszenie
  zmiany w 7 dni).
- Ustawa AML (1.03.2018): art. 60–61 (CRBR 14 dni od wpisu/
  zmiany; zgłasza wyłącznie reprezentant), art. 2 ust. 2 pkt 1
  (beneficjent rzeczywisty, próg >25%). Ministerstwo Finansów:
  https://www.gov.pl/web/finanse/zgloszenie-informacji-o-beneficjentach
- Ustawa o fundacjach (t.j. Dz.U. 2023 poz. 166): art. 12 ust. 2
  (sprawozdanie corocznie właściwemu ministrowi), ust. 2a
  (zwolnienie OPP publikującej w bazie NIW), ust. 2b (forma
  elektroniczna, formularz BIP MS), ust. 3 (udostępnienie
  publiczne). https://eli.gov.pl/api/acts/DU/2023/166/text.html
  Termin: przepisy nie określają; ministerstwa wskazują koniec
  roku następnego, np. MON:
  https://www.gov.pl/web/obrona-narodowa/sprawozdanie-z-dzialalnosci-fundacji
- Ustawa o działalności pożytku publicznego i o wolontariacie:
  art. 23 ust. 6 (OPP: sprawozdania w bazie NIW do 15 lipca;
  rok obrotowy inny niż kalendarzowy do 30 listopada — SALDO
  przyjmuje rok kalendarzowy fundacji), art. 44 ust. 4
  (porozumienie pisemne przy współpracy ponad 30 dni),
  działalność nieodpłatna/odpłatna/gospodarcza i rozdzielenie.
  https://www.gov.pl/web/pozytek/6-obowiazki-sprawozdawcze-organizacji-pozytku-publicznego

## Ograniczenia

- Rok obrotowy fundacji przyjmowany jako kalendarzowy
  (sprawozdanie z działalności obejmuje rok kalendarzowy);
  termin OPP 30 listopada dla innego roku obrotowego poza zakresem.
- Rozdzielenie działalności tylko bieżący rok i konta zespołów
  4/5/7; konta analityczne mapowane pojedynczo.
- Brak automatycznego odczytu umowy spółki/statutu (kworum
  wpisywane ręcznie), brak weryfikacji statusu OPP w NIW,
  brak składania dokumentów do rejestrów (ścieżka ręczna).

# JPK_V7 — generowanie pliku JPK_VAT z deklaracją

SALDO generuje plik **JPK_V7M(3)** (rozliczenie miesięczne) albo
**JPK_V7K(3)** (kwartalne) z potwierdzonych faktur sprzedaży i zakupu,
zapisuje go jako dokument z Evidence ID i śledzi status złożenia.
SALDO **nie wysyła** pliku do Ministerstwa Finansów i nie udaje wysyłki:
podpisanie i złożenie odbywa się poza SALDO, a użytkownik oznacza
złożenie i wgrywa UPO w ekranie `/taxes/jpk`.

## Źródła oficjalne (dostęp: 2026-12-13)

- MF, pliki do pobrania JPK_VAT (struktury, broszura informacyjna
  JPK_VAT(3), specyfikacja interfejsów, przykłady):
  http://podatki.gov.pl/podatki-firmowe/jednolity-plik-kontrolny/jpk_vat/pliki-do-pobrania-jpk-vat
- MF, „Wypełnij i wyślij JPK_VAT” (podpis: Profil Zaufany, podpis
  kwalifikowany albo dane autoryzujące; Klient JPK_WEB; status 200 =
  poprawne przesłanie; UPO):
  https://podatki.gov.pl/podatki-firmowe/jednolity-plik-kontrolny/jpk_vat/wypelnij-i-wyslij-jpk_vat
- MF, pytania i odpowiedzi JPK_VAT (m.in. zaliczenie zwrotu P_54–P_62):
  http://podatki.gov.pl/podatki-firmowe/jednolity-plik-kontrolny/jpk_vat-z-deklaracja/pytania-i-odpowiedzi
  oraz https://podatki.gov.pl/podatki-firmowe/jednolity-plik-kontrolny/jpk_vat/pytania-i-odpowiedzi-jpk_vat
- KSeF, numer KSeF i zbiorczy identyfikator (struktury (3) od
  2026-02-01, obowiązek numeru KSeF w ewidencji sprzedaży i zakupów):
  https://ksef.podatki.gov.pl/informacje-ogolne-ksef-20/numer-ksef-i-zbiorczy-identyfikator/
- KSeF, pliki do pobrania (przypadki stosowania oznaczeń w ewidencji
  JPK_VAT): https://ksef.podatki.gov.pl/pliki-do-pobrania-ksef-20/
- MF, rozporządzenia wykonawcze do KSeF (nowelizacja zakresu danych
  JPK_VAT, Dz.U. 2025 poz. 1800, okresy od 2026-02-01):
  https://podatki.gov.pl/aktualnosci/rozporzadzenia-wykonawcze-do-krajowego-systemu-e-faktur
- Schemat XSD JPK_V7M(3), CRD 2025/12/19/14090:
  https://crd.gov.pl/wzor/2025/12/19/14090/schemat.xsd
  (przestrzeń nazw `http://crd.gov.pl/wzor/2025/12/19/14090/`)
- Schemat XSD JPK_V7K(3), CRD 2025/12/19/14089, przestrzeń nazw
  `http://crd.gov.pl/wzor/2025/12/19/14089/`; dokumentacja schematu
  (kolejność i opcjonalność elementów, enumeracje):
  https://www.gov.pl/attachment/81e286db-d2bc-4452-a526-853ce3967e18

Struktury (3) obowiązują dla okresów rozliczeniowych od **2026-02-01**.
Deklaracja: **VAT-7(23)** dla V7M, **VAT-7K(17)** dla V7K.
Termin: do 25. dnia miesiąca następującego po okresie (przesunięcie na
dzień roboczy wg Ordynacji podatkowej — kalendarz Tax Engine).

## Co generuje SALDO

- Nagłówek (`KodFormularza` JPK_V7M/V7K (3), `WariantFormularza` 3,
  `CelZlozenia` poz. P_7: 1 złożenie / 2 korekta, `KodUrzedu`, `Rok`,
  `Miesiac`), `Podmiot1` (osoba fizyczna dla JDG: NIP, imię, nazwisko,
  data urodzenia; osoba niefizyczna: NIP, pełna nazwa; e-mail, telefon).
- Ewidencja sprzedaży i zakupów za miesiąc: kontrahent (kod kraju,
  NIP albo `BRAK` dla konsumenta, nazwa do 512 znaków), numer i daty
  dokumentu, **numer KSeF albo dokładnie jedno oznaczenie OFF/BFK/DI**
  w każdym wierszu, typ dokumentu (sprzedaż RO/WEW/FP; zakup
  MK/VAT_RR/WEW, flaga IMP), kody **GTU_01–GTU_13** i oznaczenia
  procedur (WSTO_EE, IED, TP, TT_WNT, TT_D, MR_T, MR_UZ, I_42, I_63,
  B_SPV, B_SPV_DOSTAWA, B_MPV_PROWIZJA) oznaczone na fakturze,
  kwoty K_* co do grosza, sumy kontrolne i liczby wierszy.
- Deklaracja (V7M co miesiąc; V7K tylko z trzecim miesiącem kwartału,
  kwoty za cały kwartał, ewidencja za trzeci miesiąc): pola P_10–P_53,
  P_54 + termin zwrotu (P_540/P_55/P_56/P_560/P_58), P_62, przy
  korekcie P_ORDZU, `Pouczenia` = 1. Kwoty deklaracji w pełnych
  złotych, zaokrąglenie wg art. 63 § 1 Ordynacji podatkowej
  (≥ 50 gr w górę). P_39 (nadwyżka z poprzedniej deklaracji) z
  poprzedniego pliku w SALDO albo ręcznie; domyślnie zwrot nie jest
  wnioskowany — nadwyżka przechodzi na następny okres (P_62).
- Mapowanie stawek sprzedaży: 23% → K_19/K_20, 8% → K_17/K_18,
  5% → K_15/K_16, 0% → K_13, zw → K_10. Zakupy: środki trwałe
  K_40/K_41, pozostałe K_42/K_43 (klasyfikacja na dokumencie zakupu).
  Wiersze FP wchodzą do ewidencji, ale nie do sumy kontrolnej ani
  deklaracji (sprzedaż z paragonu jest już w raporcie RO).
- Pliki w tabeli `jpk_files`: okres, rodzaj, wersja struktury, status
  generated/validated/submitted/accepted/rejected, checksum SHA-256,
  dokument XML z Evidence ID, numer i powód korekty, dokument UPO.
  Generowanie idempotentne per organizacja + rodzaj + okres + numer
  korekty. Historia, pobranie XML, ręczne oznaczenie złożenia,
  wgranie UPO (status accepted) — wszystko audytowane.
- Agent TAX raportuje gotowość JPK (blokady, termin, status), briefing
  przypomina o terminie. Ekran `/taxes/jpk` PL/EN: ustawienia, wybór
  okresu, podgląd deklaracji i ewidencji, ostrzeżenia, generowanie,
  korekta, UPO, historia. Oznaczenia GTU/procedur/typu dokumentu
  ustawia się przez API (`sales-markers` / `purchase-markers`).

## Walidacja przed generowaniem

Błędy blokujące (generowanie wstrzymane): brak kodu urzędu, e-maila,
NIP organizacji albo danych osoby fizycznej (JDG); organizacja nie
jest czynnym podatnikiem VAT; okres przed 2026-02 (struktura (2) nie
jest generowana); faktury sprzedaży draft/sending/needs_reconciliation
w okresie; zakupy bez potwierdzonej ekstrakcji, bez przeliczenia PLN
(waluta obca bez kursu NBP) albo z niekompletnymi danymi dostawcy;
nieprawidłowe kody GTU/procedur; zwrot bez terminu; korekta bez
uzasadnienia.

Ostrzeżenia: niepotwierdzone ustawienia podatkowe; faktury
rejected/error pominięte; sprzedaż bez NIP nabywcy (`BRAK`); faktura
wysłana do KSeF bez numeru (oznaczona BFK); stawka 0% w K_13 (WDT/
eksport K_21/K_22 nie są rozróżniane automatycznie); dokumenty
czekające na weryfikację ekstrakcji; P_39 przyjęte jako 0; rozjazd
rejestr–deklaracja większy niż zaokrąglenia pól.

Walidacja SALDO jest **strukturalna** (własne sprawdzenie kolejności
sekcji, jednego identyfikatora KSeF na wiersz, sum kontrolnych i
arytmetyki deklaracji na wygenerowanym XML) — **nie jest walidacją
XSD**. Schemat MF nie jest osadzony (nie zweryfikowano licencji na
redystrybucję), więc ostateczną walidacją schematu pozostaje bramka
MF przy złożeniu. Status pliku `validated` oznacza przejście
walidacji strukturalnej SALDO.

## Złożenie pliku (poza SALDO)

Zgodnie z MF plik podpisuje się Profilem Zaufanym, kwalifikowanym
podpisem elektronicznym albo danymi autoryzującymi (NIP, imię,
nazwisko, data urodzenia, kwota przychodu — dla osób fizycznych) i
wysyła przez Klient JPK_WEB, e-mikrofirmę albo program księgowy ze
specyfikacją interfejsów JPK. Status **200** oznacza poprawne
przesłanie; UPO pobiera się po przyjęciu pliku. Korekta to ponowne
złożenie pliku za ten sam okres z `CelZlozenia` = 2 i uzasadnieniem
P_ORDZU. SALDO nie integruje się z bramką wysyłki, dopóki nie ma
zweryfikowanej integracji podpisu — statusy submitted/accepted/
rejected są zapisem zewnętrznego złożenia dokonanym przez
użytkownika, a UPO jest dokumentem wgranym przez użytkownika.

## Pola i kategorie nieobsługiwane (jawnie)

- Transakcje specjalne sprzedaży poza mapowaniem stawek: WDT (K_21),
  eksport (K_22), WNT (K_23/K_24), import towarów art. 33a
  (K_25/K_26), import usług (K_27–K_30), odwrotne obciążenie
  art. 17 ust. 1 pkt 5 (K_31/K_32), spis z natury (K_33), zwrot za
  kasę (K_34), środki transportu (K_35/K_36), system kaucyjny
  (K_360), sprzedaż poza krajem (K_11/K_12), art. 129 (K_14),
  procedura marży (SprzedazVAT_Marza/ZakupVAT_Marza), korekta ulgi na
  złe długi art. 89a/89b (K_46/K_47, P_68/P_69) i korekty podatku
  naliczonego art. 90a–91 (K_44/K_45). Pola deklaracji dla tych
  kategorii wychodzą jako 0; transakcje tego typu wymagają ręcznej
  weryfikacji/uzupełnienia poza SALDO.
- P_49/P_50/P_52 (ulga na zakup kas, zaniechanie poboru) = 0;
  zaliczenie zwrotu na poczet przyszłych zobowiązań (P_59–P_61) i
  informacje dodatkowe (P_63–P_67) nie są wypełniane.
- Korekta tylko części ewidencyjnej albo tylko deklaracyjnej
  (plik częściowy) — SALDO generuje zawsze pełny plik właściwy dla
  miesiąca (V7K: ewidencja w miesiącach 1–2, pełny w miesiącu 3).
- Okresy przed 2026-02 (struktura (2)), deklaracje roczne, VAT-UE/OSS.
- Automatyczne nadawanie GTU/procedur z treści faktury — oznaczenia
  ustawia użytkownik (API); brak oznaczenia nie jest zgadywany.
- Data wpływu zakupu (DataWplywu) tylko gdy ustawiona na dokumencie;
  okres odliczenia zakupu wg daty sprzedaży/wystawienia jak w Tax
  Engine — termin odliczenia zweryfikuj księgowo.

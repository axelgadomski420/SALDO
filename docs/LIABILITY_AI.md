# Odpowiedzialność za wyniki AI — klauzule, oznaczenia i granice ochrony

Status: wdrożone 2026-12-14 (migracja 0049 nie dotyczy tej części —
oznaczenia i klauzule nie wymagają zmian schematu). Teksty prawne są
**szkicami dla prawnika** i tak są oznaczone w aplikacji.

## Gdzie są oznaczenia (widoczne, nie ukryte)

Użytkownik poprosił o informację „małym druczkiem”. SALDO pokazuje ją
**czytelnie przy wyniku**, bo klauzula ukryta albo nieczytelna bywa
nieskuteczna prawnie i jest nieuczciwa wobec użytkownika:

| Miejsce | Forma |
|---|---|
| Każdy wynik AI w UI (AI Router, briefing, wyjaśnienia agentów) | komponent `AiBadge`: „AI · niezweryfikowane — sprawdź przed decyzją finansową” |
| Stopka każdej strony | pełna informacja o charakterze wyników AI + link do klauzul w regulaminie |
| Dokumenty i pisma generowane | stopka z `appendDocumentFooter`: przy wsparciu AI — „treść niezweryfikowana…”, bez AI — „reguły deterministyczne…” (stopka nie udaje udziału AI, gdy go nie było) |
| Regulamin `/legal/regulamin` pkt 6 | pełny zestaw klauzul AI (PL; EN informacyjnie) |
| Polityka prywatności pkt 3 | zasady danych u dostawców AI (DPA, floor poufności, brak treści zapytań w dzienniku użycia) |
| `/help` zadanie `ai-liability` | wyjaśnienie po ludzku: co sprawdzić, kto decyduje, jak zgłosić błąd |

Źródło tekstów: `src/domain/aiDisclosure.ts` (jedno miejsce; testy
`tests/ai-disclosure.test.ts` pilnują kompletności klauzul).

## Zestaw klauzul (regulamin pkt 6)

1. Charakter informacyjny wyników AI — nie są poradą podatkową,
   prawną, księgową ani doradztwem inwestycyjnym.
2. Obowiązek weryfikacji użytkownika przed decyzją finansową,
   podatkową lub prawną; wynik AI jest oznaczony jako niezweryfikowany.
3. Obliczenia wykonuje deterministyczny silnik reguł ze źródłami
   prawnymi, nie LLM; wyniki silnika to szacunki z danych klienta.
4. Akcje wymagające akceptacji: nigdy z samego wyniku AI — decyzja
   człowieka w protokole PCAFE (kto, kiedy, na jakich dowodach).
   SALDO nie odpowiada za decyzje z pominięciem wymaganej akceptacji.
5. Dane u dostawców AI tylko wg zatwierdzonych polityk DPA i flooru
   poufności; dane finansowe wysokiej poufności nigdy do modeli
   darmowych ani dostawców bez zatwierdzonej polityki.
6. Ograniczenie odpowiedzialności w granicach prawa — z uczciwym
   zastrzeżeniem: nie dotyczy winy umyślnej ani odpowiedzialności
   niedającej się wyłączyć; wobec konsumentów klauzule gorsze niż
   przepisy nie wiążą.
7. Procedura zgłaszania błędów AI (reklamacja: wynik, data, opis)
   i poprawianie reguł pod nadzorem człowieka.

## Wzmocnienie techniczne (zweryfikowane w kodzie)

- **PCAFE**: operacje finansowe mają stany propozycja → weryfikacja
  GUARDIAN → akceptacja człowieka (`autonomy.operation.human_approved`
  w audycie, z aktorem i czasem) → wykonanie wyłącznie dla statusu
  `approved`; kill switch zatrzymuje także zatwierdzone operacje
  automatyczne. Akceptacja jest dowodem w sporze, że decyzję podjął
  człowiek, a nie model.
- **AI Router**: odpowiedź modelu jest z definicji niezweryfikowaną
  propozycją (`src/domain/ai.ts`); router nie liczy finansów i nie
  wykonuje operacji. Budżet AI z rezerwacjami (F-03) ogranicza koszty.
- **Floor poufności**: per-model polityki; dane poufne tylko do
  modeli z zatwierdzoną polityką/DPA; dziennik użycia bez treści
  zapytań.
- **Stopki dokumentów**: generatory kompletów grantowych (i briefing)
  dopisują stopkę automatycznie; funkcja jest idempotentna.

## Czego klauzule NIE chronią (uczciwie)

- Nie wyłączają odpowiedzialności za winę umyślną ani rażące
  niedbalstwo, ani odpowiedzialności bezwzględnie obowiązującej
  (m.in. wobec konsumentów, za produkt niebezpieczny, z RODO).
- Nie zastępują poprawności silnika: błędna reguła podatkowa to błąd
  SALDO, a nie „halucynacja AI” — dlatego reguły mają źródła i testy.
- Nie chronią przed skutkami wycieku danych: ochroną są środki
  techniczne (szyfrowanie, izolacja tenantów, DPA, floor poufności),
  a klauzula jedynie opisuje zasady.
- Nie zastępują prawnika ani ubezpieczenia.

## Rekomendacje właścicielskie

1. **Prawnik**: przegląd klauzul AI (regulamin pkt 6) względem ustawy
   o świadczeniu usług drogą elektroniczną, przepisów konsumenckich
   i rozporządzenia AI Act (obowiązki transparentności systemów AI).
2. **Ubezpieczenie OC działalności** obejmujące szkody z oprogramowania
   i błędów obliczeniowych — klauzule nie zastępują polisy.
3. **DPA z dostawcami AI** przed włączeniem jakiegokolwiek modelu dla
   danych poufnych (rejestr podprocesorów w ustawieniach prywatności).
4. Decyzja o zakresie B2C: profil PRIVATE może obejmować konsumentów —
   klauzule konsumenckie wymagają osobnego przeglądu prawnika.

# SALDO — prototyp Startu Adaptacyjnego

Samodzielny, lokalny prototyp pierwszego uruchomienia SALDO według specyfikacji `INNOWACJA-START-ADAPTACYJNY-specyfikacja-2026-12-17.md`. Moduł nie jest podłączony do produkcyjnego SALDO, CORE, banku ani KSeF. Nie wykonano deployu ani pusha.

## Co pokazuje prototyp

1. **Krok 0 — polityki i zgody**
   - wymagane potwierdzenia polityki prywatności/RODO, regulaminu oraz informacji o ciasteczkach i pamięci lokalnej;
   - bez wymaganych akceptacji nie można przejść dalej;
   - osobna, domyślnie wyłączona zgoda na uczenie dopasowania tylko dla użytkownika;
   - osobna, domyślnie wyłączona zgoda na uczenie wspólnych modeli wyłącznie na danych zanonimizowanych.

2. **Krok 1 — samouczek ustawiania**
   - trzy krótkie karty o konfigurowaniu rozmową zamiast ekranu ustawień;
   - możliwość pominięcia i późniejszego wznowienia przyciskiem albo poleceniem `pokaż samouczek`.

3. **Krok 2 — formularz podstawowy SALDO**
   - wybór profilu PRO: PRIVATE, JDG, COMPANY albo FOUNDATION;
   - wybór celu: podstawowa obsługa, bank, KSeF albo bank + KSeF;
   - dynamiczne pola ograniczone do wybranego profilu i celu;
   - jedno zdanie „po co” przy każdym polu;
   - możliwość oznaczenia formularza jako kompletnego dopiero po uzupełnieniu pól wymaganych;
   - możliwość przerwania formularza z jawną listą braków na ekranie startowym.

4. **Krok 3 — gęstość powierzchni**
   - dokładne pytanie o PODSTAWY albo PEŁNĄ;
   - podsumowanie skutków przed zmianą;
   - brak cichej zmiany: wymagane potwierdzenie albo anulowanie;
   - przełączanie przyciskiem i deterministycznymi poleceniami czatu;
   - polecenie `cofnij` odwraca ostatnią potwierdzoną zmianę gęstości.

5. **Krok 4 — ekran startowy**
   - linia sygnatury płynności SALDO;
   - przy braku przekazanych danych linia pokazuje jawny stan „brak danych” i nie generuje przykładowego przebiegu;
   - PODSTAWY pokazują czat, linię i jedną główną funkcję „Dokumenty i faktury”;
   - PEŁNA pokazuje wszystkie funkcje prototypu;
   - decyzje, terminy ustawowe i ostrzeżenia bezpieczeństwa są osobną, zawsze widoczną sekcją w obu postawach.

## Zakazy wymuszone w kodzie

- `DESIGN_SYSTEM` jest zamrożony w `app.js`: jeden akcent SALDO `#0a6e4f`, stały promień, wysokość kontrolek, bazowa czcionka i geometria.
- Polecenia próbujące zmienić kształt na bardziej kwadratowy lub okrągły zwracają `GEOMETRY_LOCKED`.
- Zmiana gęstości nie ukrywa decyzji, terminów ustawowych ani ostrzeżeń bezpieczeństwa.
- Prototyp nie zgaduje nieznanych poleceń; zwraca jawny komunikat o braku rozpoznania.

## Polecenia czatu w prototypie

- `pokaż wszystko`
- `przełącz mnie na podstawy`
- `potwierdź`
- `anuluj`
- `cofnij`
- `pokaż samouczek`
- `co o mnie wiesz?`
- `zapomnij mnie`

Polecenia są regułami deterministycznymi. Nie ma tu prawdziwego LLM ani połączenia z CORE.

## Uruchomienie podglądu lokalnie

Z katalogu repozytorium SALDO:

```bash
cd ~/workspace/saldo/prototyp-start-adaptacyjny
python3 -m http.server 8765 --bind 127.0.0.1
```

Następnie otwórz w przeglądarce:

```text
http://127.0.0.1:8765/
```

Można też otworzyć `index.html` bezpośrednio z dysku. Stan prototypu zapisuje się w `localStorage` przeglądarki; przycisk „Reset prototypu” wraca do pierwszego uruchomienia.

## Testy

```bash
cd ~/workspace/saldo/prototyp-start-adaptacyjny
npm test
```

Polecenie `npm test` wykonuje `node --check app.js` oraz zestaw Node obejmujący m.in. blokadę bez polityk, domyślnie wyłączone zgody opcjonalne, dynamiczne pola formularza, przerwanie formularza, potwierdzanie i odwracanie gęstości, zakaz zmiany geometrii oraz pustą serię płynności.

## Świadome ograniczenia

- brak prawdziwego CORE/LLM;
- brak prawdziwych integracji bankowych i KSeF;
- brak backendu i kont użytkowników;
- brak rzeczywistych danych płynności — seria jest pusta, dopóki nie zostanie przekazana do stanu prototypu;
- brak trybu paniki z aneksu B, bo zakres zadania obejmował kroki 0–4;
- teksty polityk są prototypowymi etykietami zgód, a nie publikowalnym pakietem prawnym;
- prototyp nie rozstrzyga decyzji właściciela z sekcji 8 specyfikacji.

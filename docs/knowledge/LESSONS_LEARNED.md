# LESSONS_LEARNED — SALDO

Wersja: 2026-12-14.

- Push snapshotu: wygasła karta akceptacji = nic nie wysłano;
  ponawiać dokładnie ten sam manifest po akceptacji i nigdy nie
  raportować jako wypchnięte bez weryfikacji zdalnej.
- Pełny snapshot powyżej limitu GitHub odrzuca (413): wysyłać
  pliki przyrostu i aktualizować sync record po potwierdzeniu SHA.
- ci.yml w pushu blokuje całość bez uprawnienia Workflows:
  zawsze wykluczać z manifestu.
- Agent kończący bez raportu nie oznacza ukończenia: weryfikować
  repo i zdalny head, dopiero potem raportować.
- E2E na żywej bazie wykrywa błędy niewidoczne w unit testach
  (constrainty, kolumny, env w buildzie Next) — każdy przyrost
  rozszerza e2e.
- Ceny i reguły podatkowe tylko z decyzji/źródła z datą; skaner
  w testach pilnuje, by stare ceny nie wróciły do UI/docs.
- Fikstury i fake protokoły tylko w testach; produkcja pokazuje
  jawny status nieskonfigurowania zamiast atrapy sukcesu.
- Słowniki fraz i18n zamyka `} as const;` (PL) i `};` (EN):
  wstawianie nowych fraz musi celować w zamknięcie linii, nie
  pierwszy `};` — frazy zawierają `{0};` w treści.
- Rozmowa z SALDO tworzy wyłącznie sugestię do zatwierdzenia;
  rozpoznanie intencji jest deterministyczne z dowodami, a kill
  switch i poziom autonomii bramkują przygotowanie i wykonanie
  niezależnie od siebie.

- Etap C: nowy agent wymaga jednocześnie definicji, kontraktu,
  kontekstu z bazy, kompetencji uczenia, tematu CEO i ograniczeń
  CHECK w migracji — pominięcie jednego miejsca daje agenta, który
  istnieje w UI, ale nie działa albo nie uczy się.
- CONTRACT INTELLIGENCE: ryzyko bez cytatu z dokumentu jest
  twierdzeniem bez dowodu — brak klauzuli to obserwacja, a podpis
  bez dokumentu dowodowego blokuje constraint w bazie, nie tylko UI.
  Nowe tabele muszą wejść jednocześnie do eksportu RODO i purge;
  LEGAL/IDENTITY pominięto w poprzednim przyroście i naprawiono tu.
- Audyt forensic: polityka routera AI była poprawna, ale klasyfikacja
  w miejscach wywołania ją omijała — bezpieczeństwo egzekwować floor
  po stronie serwera, nie etykietą klienta. Skaner cen musi obejmować
  wszystkie stare warianty (netto), nie tylko jedną kwotę.

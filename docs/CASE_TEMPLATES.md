# C4 — Szablony spraw i pism

Kontynuacja MASTER AUDIT & TRANSFORMATION (docs/TRANSFORMATION_PLAN.md,
sekcja C4). Migracja 0028, UI `/cases/templates` PL/EN, API
`/api/cases/templates`.

## Zasady

- Każda procedura ma podstawę prawną, oficjalne źródło i datę
  weryfikacji **2026-12-14**. Rejestr jest wersjonowany w kodzie
  (`src/domain/case-templates.ts`, wersja 1).
- Terminy są typowane (ustawowy/urzędowy/umowny/wewnętrzny/
  przewidywany). Termin ustawowy liczony deterministycznie z daty
  zdarzenia, doręczenia albo złożenia pisma i przesuwany na dzień
  roboczy wg kalendarza świąt polskich. Termin przewidywany nigdy nie
  jest prezentowany jako ustawowy.
- Pismo z szablonu **nie jest poradą prawną ani reprezentacją**.
  SALDO przygotowuje projekt, wskazuje instytucję, kanał oficjalny i
  termin; wysyłka wyłącznie rzeczywistymi kanałami MAILBOX (SMTP albo
  ręczna z dowodem). e-Doręczenia i Poczta Polska wymagają umów —
  do tego czasu szkic przygotowany i oficjalna ścieżka ręczna, bez
  atrap nadania (docs/MASTER_AUDIT.md).

## Rejestr procedur (32)

Administracja: odwołanie od decyzji (art. 129 KPA, 14 dni), skarga
dział VIII KPA (art. 237, miesiąc), skarga do WSA (art. 53 PPSA,
30 dni), zaświadczenie (art. 217 KPA, 7 dni), meldunek (30 dni),
podatek od nieruchomości (14 dni), opłata śmieciowa (uchwała gminy —
termin wewnętrzny), ponaglenie (art. 37 KPA), informacja publiczna
(14 dni), dowód osobisty, prawo jazdy.

Konsument: reklamacja towaru (art. 43a–43g i 7a ustawy o prawach
konsumenta — odpowiedzialność 2 lata, odpowiedź 14 dni, brak
odpowiedzi = uznanie), reklamacja usługi (art. 7a), odstąpienie od
umowy na odległość (art. 27, 14 dni; wyłączenia art. 38), telekom
(Prawo komunikacji elektronicznej i rozporządzenie Dz.U. 2025
poz. 1371 od 14.03.2026 — rozpatrzenie 30 dni), bank i
ubezpieczyciel (ustawa o rozpatrywaniu reklamacji przez podmioty
rynku finansowego — odpowiedź 30 dni), energia (Prawo energetyczne,
termin umowny), UOKiK/rzecznik konsumentów (zbiorowe interesy vs
pomoc indywidualna), Rzecznik Finansowy, UODO (art. 77 RODO), PIP,
gwarancja (art. 577–581 KC, 14 dni).

Mieszkanie: wypowiedzenie najmu (art. 688 KC, ustawa o ochronie praw
lokatorów), zwrot kaucji (art. 6 ust. 4 — miesiąc od opróżnienia),
sprzeciw wobec podwyżki czynszu (art. 8a — 2 miesiące), usterki
(art. 662–664 KC).

Cywilne i rodzinne: wezwanie do zapłaty (art. 455/481 KC), ugoda
(art. 917 KC), wypowiedzenie pożyczki (art. 723 KC — 6 tygodni),
rękojmia kupno-sprzedaż (art. 556–576 KC), alimenty (KRiO),
pełnomocnictwo (art. 98–109 KC).

Źródła: ISAP/ELI (teksty jednolite ustaw), UOKiK, UKE, URE, UODO,
Rzecznik Finansowy, gov.pl — zweryfikowane 2026-12-14. Szczegółowe
podstawy i źródła przy każdej procedurze w rejestrze i UI.

## Kreator sprawy

Wyszukiwarka prostym językiem → procedura → pytania o dane z walidacją
kompletności (brak wymaganych danych = 422 z listą braków) → sprawa z
planem działań procedury, checklistą załączników, terminem
deterministycznym i szkicem pisma w MAILBOX wraz z adresatem/kopertą.
Dane kreatora zapisane w sprawie (`procedure_id`, `procedure_version`,
`template_data`).

## Analiza decyzji administracyjnej

Deterministyczne rozpoznanie organu, znaku, daty i pouczenia z tekstu
dokumentu (z dowodami dopasowania). Termin odwołania 14 dni albo
skargi do WSA 30 dni liczony od daty doręczenia podanej przez
użytkownika; **ustawowy tylko przy potwierdzonej dacie doręczenia**,
inaczej przewidywany. Opcjonalnie tworzy sprawę odwołania z alertami.

## Szablony własne użytkownika

Biblioteka szablonów ze zmiennymi `{{klucz}}`, wersjonowaniem
(snapshot poprzedniej wersji przy edycji) i renderem do szkicu
MAILBOX; brakujące zmienne blokują render (422).

## Ograniczenia

- Szablony wymagają weryfikacji prawnika przed produkcją (plan C4:
  ryzyko średnie/wysokie); przepisy szczególne mogą zmieniać terminy
  (np. uchwały gmin ws. opłaty śmieciowej, umowy energetyczne) —
  oznaczone jawnie w procedurach.
- Analiza decyzji jest deterministyczna i może wymagać korekty
  człowieka; pouczenie w decyzji ma pierwszeństwo.
- Brak natywnego PDF (pismo jako tekst w MAILBOX), brak podpisu
  kwalifikowanego i reprezentacji procesowej.
- RODO: eksport obejmuje checklistę i szablony; purge usuwa je wraz
  ze sprawami (korespondencja osobista nie przetrwa purge).

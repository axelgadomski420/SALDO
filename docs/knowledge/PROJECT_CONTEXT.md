# PROJECT_CONTEXT — SALDO

Wersja: 2026-12-14 (MASTER BUILD PROMPT 3.0, Etap A).
Źródła: rozmowy projektowe 2026-12-12…14, repozytorium
(github.com/axelgadomski420/SALDO), `docs/MASTER_AUDIT.md`.
Zakres historii: pełna historia budowy w tej współpracy od
2026-12-12; rozmowy spoza niej nie były dostępne i nie są
przywoływane jako przeczytane.

SALDO to autonomiczna inteligencja finansowo-administracyjna:
jeden produkt, cztery profile PRO — PRIVATE 99 zł, JDG 149 zł,
COMPANY 499 zł, FOUNDATION 499 zł brutto miesięcznie.
System czyta dokumenty, prowadzi sprawy do końca, liczy
deterministycznie, pilnuje terminów typowanych, działa tylko w
mandacie (PCAFE) i dokumentuje każdą czynność. Zero atrap:
integracja niedostępna = jawny status i oficjalna ścieżka.

Stan: szeroki, przetestowany lokalnie system (modularny monolit
Next.js/React/TypeScript + PostgreSQL), nie produkt produkcyjny —
brak stagingu UE, CI, kont dostawców, prawnika i pilota.
Następna sesja zaczyna od tego katalogu i rejestru decyzji
w aplikacji (`/memory`), nie od odkrywania aplikacji.

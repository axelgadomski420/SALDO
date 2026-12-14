# NEXT_ACTIONS — SALDO

Wersja: 2026-12-14. Kolejność wg promptu 3.0 Część XIV.

1. Etap B (produkt) ZROBIONY 2026-12-14: COMMAND CENTER głównym
   ekranem po zalogowaniu, dashboardy czterech profili z
   przełącznikiem i izolacją, poziomy autonomii LEVEL 0–5 z kill
   switchem, centrum powiadomień (docs/COMMAND_CENTER.md).
2. Etap C (inteligencja) ZROBIONY 2026-12-14: kolektyw 21 agentów
   z kontraktami, MEMORY/GOVERNMENT/DOCUMENT/PAYMENT/SUPPLIER/GRANT,
   RED TEAM niezależna weryfikacja, GUARDIAN bramki
   (docs/SALDO_BRAIN.md). Future 4 scenariusze dla obywatela jako
   dalsze rozszerzenie.
3. Etap D (integracje): adapter AutoSignly SIGN, adapter JustSend
   SMS, CEIDG/KRS odczyt, bramka e-Deklaracje/JPK, e-Doręczenia i
   Poczta po umowach, KSeF na tokenie testowym.
4. Etap E (autonomia i skalowanie): staging UE, CI, monitoring,
   backup PITR, pilot, disaster recovery.

Plan P0–P3: P0 bezpieczeństwo/dane/błędy finansowe (staging, CI,
KSeF test, prawnik); P1 kluczowe funkcje profili i COMMAND
CENTER; P2 kompletność operacyjna (SIGN, SMS, rejestry);
P3 optymalizacja (embeddingi, Redis, wydajność).

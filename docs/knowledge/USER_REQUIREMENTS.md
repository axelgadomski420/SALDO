# USER_REQUIREMENTS — SALDO

Wersja: 2026-12-14. Klasyfikacja wg promptu 3.0 Część II.

- EXPLICIT_DECISION: cennik 3.0 — PRIVATE 99, JDG 149, COMPANY
  499, FOUNDATION 499 zł brutto/mies.; bez planu darmowego i
  okrojonego; nie zmieniać bez zgody właściciela.
- EXPLICIT_DECISION: dostawcy — AutoSignly (podpis), JustSend
  (SMS), Salt Edge + Kontomatik (banki AIS), Stripe (billing).
- EXPLICIT_DECISION: staging odroczony 2026-12-13 na rzecz budowy
  w kodzie; pozostaje blokerem produkcyjnym właściciela.
- REQUIREMENT: zero atrap/mocków produkcyjnych/fikcyjnych
  potwierdzeń; status integracji tylko ze słownika audytu.
- REQUIREMENT: obliczenia deterministyczne ze źródłem prawnym;
  LLM nie liczy finansów; brak reguł = jawny brak.
- REQUIREMENT: autonomia tylko w mandacie z limitami i kill
  switchem; nigdy kredyty, swobodne dysponowanie pieniędzmi,
  obchodzenie zabezpieczeń; terminy typowane.
- REQUIREMENT: pamięć typowana z pochodzeniem i pewnością;
  sekrety nigdy w pamięci; dane tenantów nie mieszają się.
- PREFERENCE: komunikacja po polsku, zwięźle i dyrektywnie;
  raport konkretny: co powstało, testy/e2e, commit, ograniczenia,
  następny krok jako opcje.
- REJECTED_IDEA: plan Start/Basic, nowa integracja ePUAP,
  Twilio jako domyślny SMS, przepisywanie systemu od zera.

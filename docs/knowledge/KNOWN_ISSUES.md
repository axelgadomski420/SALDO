# KNOWN_ISSUES — SALDO

Wersja: 2026-12-14.

- Brak stagingu/produkcji w UE, CI (uprawnienie Workflows GitHub
  albo ręczny ci.yml), kont dostawców, prawnika i pilota —
  system nie jest produktem produkcyjnym.
- Integracje zweryfikowane żywym żądaniem: tylko biała lista VAT
  i NBP. KSeF bez tokenu testowego MF; XML strukturalne bez
  walidacji XSD (JPK, e-sprawozdanie, e-Deklaracje).
- Rate limiting per proces (Redis przed skalą wieloinstancyjną),
  CSP z unsafe-inline do czasu nonce, brak rotacji kluczy.
- Axe-core/czytnik ekranu niezweryfikowane (brak przeglądarki w
  środowisku budowy); push niezweryfikowany na żywym FCM/APNs.
- Pamięć: wyszukiwanie semantyczne niedostępne bez providera
  embeddingów; klasyfikacja dokumentów deterministyczna może
  wymagać korekty człowieka.
- Szablony pism i dokumenty prawne wymagają weryfikacji prawnika
  przed produkcją; pisma nie są poradą prawną ani reprezentacją.

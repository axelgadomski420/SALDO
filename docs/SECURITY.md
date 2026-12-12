# Bezpieczeństwo SALDO

Bezpieczeństwo jest częścią architektury, nie dodatkiem.

- Izolacja danych klientów na poziomie każdej tabeli (`organization_id`)
  i każdej operacji; testy izolacji tenantów są obowiązkowe.
- Szyfrowanie w transmisji i w spoczynku; sekrety wyłącznie w menedżerze
  sekretów, nigdy w kodzie ani repozytorium.
- MFA dla użytkowników; RBAC + ABAC; agenci bez stałych uprawnień
  płatniczych — wykonanie tylko przez krótkotrwały token mandatu.
- Audyt append-only z łańcuchem hashy; eksport audytu dla właściciela.
- Ochrona przed prompt injection: treść dokumentów i API to dane, nie
  instrukcje; plany agentów weryfikuje niezależny Guardian.
- Dane osobowe i finansowe trafiają do dostawcy AI tylko przy odpowiedniej
  podstawie, umowie i ocenie warunków przetwarzania; darmowe modele nie są
  domyślnie dopuszczone do poufnych dokumentów.
- Minimalizacja danych, polityki retencji, kontrola eksportu, kopie zapasowe
  i procedury awaryjne; przygotowanie do RODO.
- Zmiany reguł podatkowych, uprawnień i mechanizmów bezpieczeństwa wymagają
  wersjonowania, testów regresji i kontrolowanego wdrożenia — agenci nie
  zmieniają ich samodzielnie.

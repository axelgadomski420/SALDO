# INTEGRATION_REGISTER — SALDO

Wersja: 2026-12-14. Pełna macierz 26 integracji ze źródłami,
kosztami, limitami i wymaganiami: `docs/MASTER_AUDIT.md`.
Statusy wyłącznie ze słownika audytu.

- IMPLEMENTED_AND_VERIFIED: biała lista VAT, NBP API.
- KSeF: środowisko TEST zweryfikowane na żywo 2026-12-15
  (pełny cykl SALDO: auth tokenem, wysyłka FA(3), status, UPO,
  odczyt; numer KSeF faktury testowej
  1182236802-20261215-67588A000000-FE; docs/KSEF.md).
  Produkcja niezweryfikowana — wymaga kontekstu podatnika
  per organizacja.
- IMPLEMENTED_BUT_UNVERIFIED: REGON/GUS BIR (od migracji
  0046 pełne pobieranie po NIP + weryfikacja łączona rejestrów;
  środowisko testowe zweryfikowane na żywo 2026-12-14, produkcja
  czeka na klucz właściciela; docs/NIP_GUS_VERIFICATION.md), VIES,
  Salt Edge, Kontomatik, Stripe, Allegro, Shopify, WooCommerce,
  AI providers, SMTP, S3, Sentry, ELI API Sejmu (ISAP), KRS otwarte
  API (reprezentacja), CEIDG API v3 (za tokenem; bez tokenu jawny
  not_configured), AutoSignly/SALDO SIGN i JustSend SMS (Etap D,
  migracja 0034; bez kluczy właściciela jawny not_configured).
- DOCUMENTED_NOT_IMPLEMENTED: e-Deklaracje (bramka).
- ACCESS_REQUIRES_AGREEMENT: eZUS, e-Doręczenia, Poczta Polska,
  mObywatel, mojeID, e-dowód.
- NO_PUBLIC_API: e-Urząd Skarbowy/Twój e-PIT, CRBR.
- BLOCKED: ePUAP (korespondencja ogólna od 1.01.2026).

AutoSignly (zweryfikowano oficjalnie 2026-12-14, autosignly.eu):
publiczne REST API v1 (`app.autosignly.eu/api/publics/v1`),
sandbox, webhooki; PAYG netto/podpisującego: SES od 0,25–0,30 zł,
SES z weryfikacją SMS 0,60–0,70 zł (+ SMS od 0,18 zł), QES
0,99–1,99 zł własnym certyfikatem. Środkowy poziom to nie eIDAS
AES bez pisemnego potwierdzenia. W SALDO (Etap D, docs/SIGN_SMS.md):
adapter, koperty, webhooki HMAC, podpisany PDF z Evidence ID;
anulowanie/przypomnienie tylko panel (brak endpointów API v1).
Status IMPLEMENTED_BUT_UNVERIFIED do kluczy właściciela.

JustSend (zweryfikowano oficjalnie 2026-12-14, justsend.pl):
API wysyłki/odbioru SMS i raportów doręczenia, klucz API z panelu,
prepaid min. 50 zł, 50 SMS na start. Ceny netto/SMS: BASIC 0,07
(nadawca numeryczny), UNIQUE 0,08, DYNAMIC 0,09 (własny nadpis do
11 znaków), zagraniczny UE/UK 0,35, Voice 0,15; VAT 23% doliczany.
Historyczne „ok. 0,09 zł” odpowiada wariantowi DYNAMIC. W SALDO
(Etap D, docs/SIGN_SMS.md): adapter singlemessage, zgoda SMS
z telefonem szyfrowanym, limit miesięczny, postbacki doręczenia
za własnym sekretem operatora. Status IMPLEMENTED_BUT_UNVERIFIED
do kluczy właściciela.

LEGAL INTELLIGENCE i IDENTITY (2026-12-14, migracja 0032,
docs/LEGAL_IDENTITY.md): ELI API Sejmu publiczne bez klucza (akt po
adresie publikacyjnym/ELI, status i daty ogłoszenia/wejścia w życie);
KRS otwarte API MS bez klucza (odpis aktualny P/S, reprezentacja
dzial2, nazwiska pseudonimizowane w źródle); CEIDG API v3 za
bezpłatnym tokenem Hurtowni Danych (CEIDG_API_TOKEN), bez tokenu
jawny not_configured; mojeID/mObywatel/e-dowód
ACCESS_REQUIRES_AGREEMENT z instrukcjami. Projekt ustawy nigdy jako
obowiązujące prawo; wpływ na profil regułami słów kluczowych z
dowodami; PESEL tylko szyfrowany/maskowany, nie dowód tożsamości.

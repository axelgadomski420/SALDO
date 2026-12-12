# Mapa etapów

## Etap I — SALDO FOUNDATION (bieżący)

- [x] Rdzeń domenowy: pieniądze, cennik PRO, role/uprawnienia
- [x] Walidacja podwójnego zapisu z wymogiem dowodów i otwartych okresów
- [x] Audyt append-only z łańcuchem hashy
- [x] Schemat bazy danych (organizacje, członkostwa, dokumenty, księgi, audyt)
- [x] Pulpit ze stanem pustym (bez fikcyjnych danych) i endpoint health
- [x] Uwierzytelnianie: rejestracja, logowanie, sesje (hash tokenu w bazie),
      hasła scrypt, weryfikacja TOTP MFA przy logowaniu
- [x] Tworzenie organizacji (JDG/spółka/NGO, walidacja NIP, reżim podatkowy,
      membership owner i wpis audytu w jednej transakcji)
- [ ] Włączenie MFA przez użytkownika (enrollment TOTP + kody odzyskiwania)
- [ ] Weryfikacja adresu email i reset hasła
- [ ] Zaproszenia do organizacji i zarządzanie członkami
- [x] Dokumenty: przyjęcie (PDF/JPEG/PNG/WebP/XML, typ po magic bytes,
      limit 25 MB), Evidence ID, deduplikacja po SHA-256 w organizacji,
      magazyn lokalny za interfejsem DocumentStorage, wpis audytu
- [ ] OCR i ekstrakcja danych z dokumentów, klasyfikacja rodzaju dokumentu
- [ ] Magazyn S3-compatible, skan antywirusowy, polityki retencji dokumentów
- [x] Adapter KSeF 2.0 — odczyt: uwierzytelnienie tokenem (challenge,
      RSA-OAEP, redeem), token szyfrowany AES-256-GCM, synchronizacja faktur
      zakupowych do pipeline'u dokumentów (idempotencja po numerze KSeF),
      ekran podłączenia; źródła i limity w docs/KSEF.md
- [x] KSeF: wysyłka faktur sprzedażowych FA(3) w sesji interaktywnej
      (AES-256-CBC, klucz RSA-OAEP), status i UPO do pipeline'u dokumentów,
      idempotencja i uzgadnianie niejednoznacznych wyników, ekran faktur;
      szczegóły w docs/KSEF.md
- [ ] KSeF: sesje wsadowe, korekty (KOR/ZAL/ROZ), waluty obce, załączniki,
      tryb offline, harmonogram synchronizacji
- [x] Adapter bankowy w trybie odczytu: Salt Edge AIS v6 za interfejsem
      BankingProvider (zgoda przez redirect, rachunki/salda/transakcje),
      import wyciągów MT940/CSV przez pipeline dokumentów, kategoryzacja
      regułami, dopasowania transakcji do faktur z potwierdzeniem
      użytkownika, ekran bankowości; wybór dostawcy i źródła w
      docs/BANKING.md
- [ ] Bankowość: webhooki dostawcy z weryfikacją podpisu, harmonogram
      synchronizacji, drugi dostawca (Kontomatik), AI-kategoryzacja;
      płatności dopiero w Etapie IV
- [ ] AI Router z katalogiem modeli i limitami kosztów

## Etap II — SALDO INTELLIGENCE

Agenci, Digital Twin, pamięć doświadczeń, Future Engine ze scenariuszami,
wykrywanie anomalii, raporty, Tax Engine z wersjonowanymi regułami.

## Etap III — SALDO COLLECTIVE

Współdzielenie doświadczeń agentów, wzajemna krytyka decyzji, uczenie na
zweryfikowanych wynikach, Strategy Engine, API Composer, symulacje what-if.

## Etap IV — SALDO AUTONOMOUS

Mandaty i tokeny wykonawcze, kontrolowane płatności, automatyczne
uzgadnianie, interwencje zapobiegawcze, monitoring skutków.

## Etap V — SALDO GLOBAL

Kolejne państwa UE, waluty, lokalne systemy podatkowe, więksi klienci.

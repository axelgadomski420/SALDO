# SALDO — TRANSFORMATION PLAN (Etap B)

Data: **2026-12-14**. Plan po audycie (`docs/MASTER_AUDIT.md`). Priorytety:
P0 = blokuje sprzedaż/produkcję albo bezpieczeństwo, P1 = rdzeń transformacji
obywatel + spółka, P2 = rozszerzenia. Nakład: S ≤1 przyrost, M = 2–3
przyrosty, L = >3 przyrosty (przyrost = moduł z testami, e2e i pushem).

Zasady każdego zadania: zero atrap, deterministyczne obliczenia, źródło
prawne albo jawny brak, rejestr operacji wysyłki, termin przewidywany nigdy
jako ustawowy, pełnomocnictwo przed działaniem urzędowym, UI PL/EN,
migracja + testy + e2e.

## P0 — odblokowanie produkcji i bezpieczeństwa

| Zadanie | Pliki / obszar | Zależności | Migracje | Ryzyko | Testy | Nakład | Dostęp zewnętrzny |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Staging UE + domena + smoke | infra, `docs/OPERATIONS.md`, `.env.example` | decyzja właściciela | — | wysokie (dane) | smoke, backup/restore drill | M | hosting, domena, PostgreSQL PITR, S3 |
| CI na GitHubie | `.github/workflows/ci.yml` (lokalnie istnieje) | uprawnienie Workflows albo ręczne dodanie | — | średnie | CI green | S | GitHub owner |
| Prawnik: regulamin konsumenta, RODO, retencja, pełnomocnictwa | `docs/legal/*`, `src/domain/legalDocuments.ts` | cennik 2026-12-14 | ewentualnie zgody | wysokie (prawne) | snapshoty dokumentów | M | prawnik |
| KSeF weryfikacja na tokenie testowym MF | `src/server/ksef/*`, `docs/KSEF.md` | token MF | — | wysokie (duplikaty) | cykl wysyłka→UPO→odczyt | S | MF środowisko testowe |
| Stripe live + Tax/VAT + Portal + BLIK | `src/server/billing/*`, `docs/BILLING.md` | konto Stripe, VAT PL/OSS | snapshot już jest | wysokie (pieniądze) | webhooki live/test clocks | S | Stripe |
| SMTP produkcyjny SPF/DKIM/DMARC | `src/server/mail*`, alerty | domena | — | średnie | dostarczenie, DSN | S | dostawca SMTP |
| Sentry/GlitchTip + alerty + uptime | monitoring | DSN | — | niskie | alert testowy | S | konto Sentry |
| VAPID Web Push produkcyjny | PWA push | klucze VAPID | — | niskie | push e2e | S | — |
| Decyzja cenowa JDG/NGO (netto vs brutto) | `src/domain/pricing.ts`, docs | właściciel | snapshot chroni historię | średnie | skaner starych cen | S | właściciel |

## P1 — obywatel (rdzeń transformacji)

### C2. PIT osoby prywatnej
- Zakres: PIT-37/36/36L/28/38/39, analiza PIT-11, ulgi (dzieci, rehabilitacja,
  darowizny, internet, termomodernizacja), wspólne rozliczenie małżonków,
  korekty, nadpłata, raty/odroczenie, czynny żal, odpowiedzi na wezwania.
- Pliki: `src/domain/personal-tax/*`, `src/server/personal-tax/*`,
  `src/app/personal-tax/page.tsx`, API, sprawa kategorii `taxes`.
- Zależności: sprawy/mailbox (C1), Tax Engine, dokumenty/OCR.
- Migracje: 0026 (rozliczenia osobiste, źródła dochodu, ulgi, załączniki).
- Ryzyko: wysokie — reguły muszą mieć źródło MF/ISAP i rok; brak reguły =
  jawny brak. Złożenie: XML + ręczna ścieżka e-Deklaracje/Twój e-PIT
  (brak publicznego API), rejestr wysyłki.
- Testy: obliczenia w groszach, progi, ulgi, korekta, e2e sprawa→pismo.
- Nakład: L. Dostęp: brak (ścieżka ręczna), prawnik/księgowy do reguł.

### C3. ZUS obywatela
- Zakres: analiza decyzji/pism, historia ubezpieczeń z danych legalnie
  dostarczonych przez użytkownika, emerytura/renta/zasiłki chorobowy,
  macierzyński, opiekuńczy, świadczenia rodzinne, wnioski i odwołania
  z terminami, ścieżka eZUS ręczna.
- Pliki: `src/domain/zus-citizen/*`, sprawa kategorii `zus`, szablony pism.
- Migracje: 0027 (okresy ubezpieczenia, świadczenia, decyzje).
- Ryzyko: wysokie — terminy odwoławcze typowane, źródło prawne przy piśmie.
- Testy: klasyfikacja decyzji, terminy, generowanie odwołania, e2e.
- Nakład: L. Dostęp: brak API eZUS; pełnomocnictwo ZUS-PEL przy działaniu
  w imieniu.

### C4. Administracja / konsument / rodzina / mieszkanie
- Zakres: szablony spraw i pism ze źródłem prawnym, routing instytucji
  (urząd gminy, UOKiK/Rzecznik Konsumentów, sąd, spółdzielnia/wspólnota,
  dostawcy mediów/telecom), terminy odwoławcze, reklamacje, wypowiedzenia,
  kaucja, alimenty/świadczenia rodzinne jako sprawy z planem.
- Pliki: `src/domain/case-templates/*`, `src/server/cases/*` (rozszerzenie),
  UI `/cases`.
- Migracje: 0028 (szablony, pola sprawy).
- Ryzyko: średnie/wysokie — pisma nie są poradą prawną bez uprawnionego
  reprezentanta; disclaimer i eskalacja do prawnika.
- Testy: szablon→sprawa→termin→pismo→rejestr, e2e.
- Nakład: M–L. Dostęp: brak; prawnik do szablonów.

### C5. Dashboard i onboarding osoby prywatnej
- Zakres: widok obywatelski (sprawy, terminy, mailbox, alerty, PIT/ZUS),
  onboarding bez pól biznesowych, checklisty z rzeczywistego stanu.
- Pliki: `src/app/page.tsx`, `src/app/onboarding/page.tsx`,
  `src/server/onboarding/*`.
- Migracje: brak lub drobna. Ryzyko: niskie. Testy: UI/a11y/i18n, e2e.
- Nakład: S–M. Dostęp: brak.

## P1 — kanały i tożsamość

### POST OFFICE (Poczta Polska)
- Zakres: po umowie — Elektroniczny Nadawca, etykiety, śledzenie, dowody
  nadania/doręczenia w mailboxie; przed umową przygotowane pismo + dowód
  ręczny (już działa).
- Pliki: `src/server/mailbox/post.ts`, rejestr operacji.
- Migracje: 0029 (przesyłki, statusy śledzenia).
- Ryzyko: średnie — status śledzenia ≠ doręczenie prawne bez potwierdzenia.
- Testy: adapter na fiksturach umowy, webhook/polling, e2e ręczny.
- Nakład: M. Dostęp: **umowa biznesowa Poczty Polskiej**.

### e-Doręczenia / MAILBOX pełny
- Zakres: adapter kwalifikowanego dostawcy, adres do doręczeń, odbiór
  i wysyłka z dowodami, powiązanie ze sprawą, archiwum dowodowe.
- Pliki: `src/server/mailbox/edoreczenia.ts`, UI `/mailbox`.
- Migracje: 0030 (adresy, dowody doręczenia).
- Ryzyko: wysokie — skutki prawne doręczenia, terminy od doręczenia.
- Testy: sandbox dostawcy, dedupe, rejestr, e2e.
- Nakład: M–L. Dostęp: **umowa z dostawcą e-Doręczeń**.

### IDENTITY
- Zakres: profil tożsamości osoby/spółki, dokumenty zweryfikowane,
  pełnomocnictwa (zakres, ważność, odwołanie), mojeID/e-dowód tylko przez
  uprawnionego dostawcę; PESEL minimalizacja, szyfrowanie, audyt odczytu.
- Pliki: `src/domain/identity/*`, `src/server/identity/*`, UI ustawień.
- Migracje: 0031 (tożsamość, pełnomocnictwa).
- Ryzyko: wysokie (dane wrażliwe, podszycie). Testy: uprawnienia, odwołanie,
  audyt. Nakład: M. Dostęp: umowa KIR/mojeID lub rejestracja e-dowód.

### ALERT ENGINE rozszerzenie
- Zakres: harmonogram OPERATORA dla `case-alerts` domyślnie, eskalacje
  wielokanałowe, briefing ze sprawami, SMS przez dostawcę (opcjonalnie).
- Pliki: `src/server/cases/service.ts`, briefing, scheduler.
- Migracje: ewentualnie preferencje alertów. Ryzyko: niskie/średnie
  (spam, fałszywe terminy). Testy: dedupe, eskalacja, cisza nocna.
- Nakład: S–M. Dostęp: dostawca SMS (opcjonalnie).

## P1 — spółka z o.o. i autonomia spraw

### Spółka z o.o. kompletna
- Zakres: KRS/CRBR ścieżki ręczne z terminami, uchwały, zgromadzenie
  wspólników, zarząd, sprawozdanie i CIT-8 (już częściowo), beneficy
  rzeczywiści, zmiany umowy spółki jako sprawy z planem i pismami.
- Pliki: `src/domain/company/*`, sprawy kategorii `company`, LEGAL.
- Migracje: 0032 (organy, uchwały, terminy korporacyjne).
- Ryzyko: wysokie (prawne). Testy: terminy, dokumenty, e2e.
- Nakład: M–L. Dostęp: brak API CRBR/KRS zgłoszeń; prawnik.

### AUTONOMY spraw
- Zakres: mandaty dla spraw (przygotuj/wyślij pismo w granicach), PCAFE dla
  wysyłki, stop automatyzacji per sprawa (już jest), limity, 4-eyes dla
  działań prawnych, ewaluacja rezultatu w źródle.
- Pliki: `src/domain/autonomy.ts`, `src/server/autonomy/*`, mailbox.
- Migracje: rozszerzenie mandatów. Ryzyko: wysokie.
- Testy: mandat odrzuca poza zakresem, kill switch, e2e.
- Nakład: M. Dostęp: kanały wysyłki (e-mail działa; urzędowe po umowach).

### LEGAL INTELLIGENCE
- Zakres: monitoring Dz.U./ISAP/RCL/MF/KAS/ZUS/GUS/UODO/UOKiK, daty
  publikacji/wejścia w życie/przejściowe, wpływ na użytkownika, rejestr
  zmian wymagający źródła (fundament w LEGAL).
- Pliki: `src/server/legal/*`, SCOUT/LEGAL, briefing.
- Migracje: 0033 (źródła, obserwacje). Ryzyko: średnie — błędna interpretacja;
  informacja, nie porada prawna. Testy: parser źródeł, dedupe, wpływ.
- Nakład: M. Dostęp: publiczne źródła; ewentualnie API ISAP.

### CONTRACT + SIGN
- Zakres: szablony i analiza umów, wersjonowanie, terminy umowne jako
  sprawy, podpis przez AutoSignly (SES/weryfikacja/QES) po umowie i DPA,
  archiwum podpisanych dokumentów z Evidence ID.
- Pliki: `src/domain/contracts/*`, `src/server/sign/*`, UI.
- Migracje: 0034 (umowy, wersje, podpisy).
- Ryzyko: wysokie — forma pisemna vs SES; nie marketingować AES bez
  potwierdzenia. Testy: sandbox AutoSignly, webhook HMAC, dedupe eventId.
- Nakład: M. Dostęp: **konto AutoSignly + DPA + potwierdzenie prawne**.

## P2 — rozszerzenia

| Zadanie | Uwagi | Nakład | Dostęp |
| --- | --- | --- | --- |
| CEIDG/KRS/REGON odczyt w CRM | KRS API publiczne bez klucza, BIR klucz GUS, CEIDG token JWT (regulamin SaaS do weryfikacji) | S–M | klucz GUS, token CEIDG |
| Bramka e-Deklaracje/JPK | SOAP We-Wy + UBD, JPK REST e-dokumenty; podpis/UPL-1, UPO jako Evidence | M | certyfikat podpisu |
| Banki: Salt Edge/Kontomatik live | umowy, whitelist IP, go-live | M | dostawcy |
| E-commerce live | konta Allegro/Shopify/Woo | S–M | konta sprzedawców |
| AI providers DPA + klucze | zatwierdzenie per dostawca | S | dostawcy AI |
| Kolejne państwa UE | lokalne podatki/instytucje | L | prawnicy lokalni |
| API ARCHITECT agent | rola kolektywu po stabilizacji API | M | — |
| Płatności bankowe | licencjonowany dostawca + ocena prawna; poza autonomią bez mandatu | L | licencja/partner |

## Kolejność rekomendowana

1. P0 produkcyjne (staging, CI, prawnik, KSeF test, Stripe live) — równolegle
   z kodem, decyzje właściciela.
2. C2 PIT osoby prywatnej (największa wartość obywatelska).
3. C5 dashboard/onboarding osoby prywatnej.
4. C3 ZUS obywatela, C4 szablony spraw.
5. e-Doręczenia/POST OFFICE po umowach; IDENTITY; CONTRACT+SIGN.
6. LEGAL INTELLIGENCE, autonomia spraw, spółka kompletna.

Uwagi z weryfikacji źródeł 2026-12-14: ePUAP jest `BLOCKED` dla ogólnej
korespondencji (zastępują go e-Doręczenia) i nie ma go w planie; wysyłka
do ZUS programowo wymaga certyfikacji EWD w ZUS (alternatywa: eksport
KEDU do ePłatnika/Płatnika); e-Deklaracje/JPK mają oficjalne bramki
z UPO i nadają się do wdrożenia bez umowy handlowej, zawsze z podpisem
uprawnionej osoby lub pełnomocnika (UPL-1).

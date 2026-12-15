# UDOSKONALONY SAMOUK (migracja 0061)

Dyrektywa właściciela 2026-12-15: instrukcja w aplikacji ma prowadzić
użytkownika krok po kroku ludzkim językiem — od pierwszego logowania
do pierwszej wartości — a nie być dokumentacją funkcji.

## Co powstało

- **Droga samouka** (`src/domain/tutorial.ts`): 7 kroków w kolejności
  pierwszej wartości: (a) ekran Spokój i linia płynności, (b) dodanie
  firmy samym NIP-em (autofill z rejestrów), (c) bank read-only albo
  wyciąg, (d) pierwsza faktura (autofill z karty kontrahenta),
  (e) pierwsza akceptacja PCAFE, (f) terminy i alerty, (g) paczka
  miesiąca ZIP. Każdy krok: jedno zdanie „co się stanie”, jedna akcja,
  link wprost do ekranu. Teksty PL/EN, prosty język bez żargonu.
- **Panel na /help** (`src/app/help/TutorialPanel.tsx`): licznik
  świetlny postępu (wielka liczba + pasek `progressbar`, komponent
  wspólny UI_SYSTEM), lista kroków ze statusami, pomijanie kroków
  i odkładanie samouka. Panel pokazuje się tylko zalogowanym; pomoc
  pozostaje publiczna.
- **Sekcja „Jesteś w ekosystemie”** na /help (widoczna dla wszystkich):
  CORE to podstawa/mózg, SALDO = finanse i księgowość, Halo = głosowa
  sekretarka; kolejne aplikacje jak klocki; „mamy tu wszystko”.
  Bez cen aplikacji poza SALDO; zdanie o Halo uczciwie mówi, że jej
  rozmowy telefoniczne czekają na mostek głosowy.

## Postęp liczony z prawdy

Status kroku wykrywa serwer (`src/server/tutorial/service.ts`)
z prawdziwych danych organizacji — nigdy z ręcznego odhaczania:

| Krok | Dowód w danych |
| --- | --- |
| calm-home | członkostwo w organizacji (Spokój to ekran startowy) |
| organization | `organizations.nip` wpisany |
| bank | `bank_accounts` albo `bank_transactions` |
| first-invoice | `sales_invoices` poza statusem rejected |
| first-approval | `decision_packages` z decyzją człowieka (`decided_by`) |
| deadlines | `tax_obligations` albo `notifications` |
| month-package | `audit_events.action = 'office_package.exported'` |

Tabela `tutorial_progress` (migracja 0061) trzyma wyłącznie to, czego
z danych nie widać: pominięte kroki i `dismissed_at`, per
(organizacja, użytkownik). Krok wykonany naprawdę zawsze wygrywa
z pominięciem. Pominięcie niczego nie blokuje — samouk jest
przewodnikiem, nie bramką.

## Relacja do instrukcji zadaniowej

Samouk uzupełnia instrukcję 1.17 (/help, `src/domain/help.ts`):
instrukcja odpowiada „jak zrobić X”, samouk prowadzi „od zera do
wartości”. Wpis „Co nowego” 1.17 w `src/domain/changelog.ts`.

## API

- `GET /api/tutorial?organizationId=` — stan (postęp + dismissed).
- `PUT /api/tutorial { organizationId, stepId, skipped }` — pominięcie.
- `PUT /api/tutorial { organizationId, dismissed }` — odłożenie/powrót.

Dostęp: członek organizacji; cudza organizacja = 404.

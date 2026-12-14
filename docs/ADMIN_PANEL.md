# SALDO — Panel administratora platformy (premium)

Panel `/admin` jest kokpitem operatora platformy SALDO. Dostęp mają
wyłącznie użytkownicy z allowlisty `PLATFORM_ADMIN_EMAILS`
(`isPlatformAdmin`); zwykły użytkownik — także właściciel organizacji —
dostaje 403, anonim 401. Panel **nie jest** panelem organizacji:
organizacji dotyczą ekrany w aplikacji, platformy dotyczy `/admin`
oraz `/settings/system` (scheduler i monitoring).

## Zasady bezpieczeństwa

- **Audyt każdego wejścia i akcji.** `GET /api/admin/overview`
  zapisuje `admin.overview.view`, a każda akcja wpis do
  `platform_audit_log` (administrator, akcja, cel, powód, czas).
- **Podgląd wsparcia = metadane.** Lista organizacji pokazuje liczbę
  członków i dokumentów, nigdy dane finansowe klientów. Panel nie ma
  wglądu w faktury, księgi ani dokumenty organizacji.
- **Akcje niebezpieczne** (włącz/wyłącz komunikat, ponowienie zadania
  dead-letter, globalny kill switch) wymagają `confirm: true` oraz
  powodu ≥ 10 znaków; bez tego API zwraca 400 i nic nie wykonuje.
- Powód i potwierdzenie są częścią wpisu audytu.

## Sekcje kokpitu

1. **Wskaźniki:** użytkownicy, organizacje (łącznie i per profil
   PRIVATE/JDG/COMPANY/FOUNDATION), MRR brutto (suma `price_gross_minor`
   subskrypcji `active` i `past_due` — snapshot cennika, nie bieżący
   cennik), aktywne subskrypcje, triale, past due, nieudane płatności
   z 30 dni, otwarte i przeterminowane żądania RODO, zadania
   dead-letter, zdrowie systemu (`checkReadiness`).
2. **Użytkownicy i organizacje:** wyszukiwanie po e-mailu, nazwie
   i nazwie prawnej; statusy MFA i weryfikacji e-mail.
3. **Subskrypcje i płatności:** ostatnie subskrypcje ze statusami
   Stripe oraz ostatnie zdarzenia webhooków (`billing_events`).
4. **Kolejka żądań RODO:** żądania z `privacy_requests`, najpierw
   otwarte i po terminie (termin = 30 dni od wpływu, art. 12 RODO).
   Obsługa: zmiana statusu (`submitted → in_progress → completed /
   rejected`) z notatką rozstrzygnięcia; zakończenie ustawia
   `resolved_at`. To jest panel obsługi z przeglądu kompletności
   RODO (P1 w `docs/knowledge/NEXT_ACTIONS.md`).
5. **Integracje:** rejestr 26 integracji ze statusami zgodnymi z
   `docs/knowledge/INTEGRATION_REGISTER.md` oraz flagą konfiguracji
   (obecność wymaganych zmiennych środowiskowych — same nazwy,
   nigdy wartości).
6. **Agenci, kolejki i scheduler:** rozkład statusów `operator_tasks`,
   lista dead-letter (`failed`/`blocked`) z błędem i akcją ponowienia
   (status → `queued`, próby od zera). Szczegóły harmonogramu pozostają
   w `/settings/system`.
7. **Koszty operacyjne miesiąca:** SMS (JustSend) i podpisy
   (AutoSignly) w groszach z rejestrów kosztów; AI — zużycie z
   `ai_usage` raportowane zgodnie z tym, co rejestr faktycznie
   przechowuje (bez wymyślonych cen tokenów).
8. **Komunikaty systemowe:** administrator publikuje komunikat
   (info/warning/critical) widoczny dla zalogowanych użytkowników
   jako baner z etykietą tekstową poziomu; wyłączenie komunikatu jest
   akcją niebezpieczną. Baner renderuje `/api/announcements`
   (tylko zalogowani, aktywne w oknie czasu, maks. 5).
9. **Globalny kill switch:** `platform_settings.global_autonomy_disabled`.
   Włączenie dodatkowo wyłącza `autonomy_settings.enabled` we
   wszystkich organizacjach z powodem „Globalny kill switch
   administratora platformy”. Wyłączenie switcha **nie** włącza
   autonomii organizacjom z powrotem — to świadoma decyzja
   właściciela każdej organizacji na ekranie Autonomia.
10. **Audyt platformy:** ostatnie wpisy `platform_audit_log`.

## Dane i migracja

Migracja `0045_admin_panel.sql`: `platform_settings`,
`platform_announcements`, `platform_audit_log`. Tabele platformowe
nie mają `organization_id` — nie są danymi tenanta i nie podlegają
composite FK z migracji 0039; dostęp ogranicza wyłącznie warstwa
platform-admin. Eksport/purge RODO użytkownika nie obejmuje audytu
platformy (wpisy dotyczą administratora, nie klienta).

## Testy

- `tests/admin.test.ts` — logika domeny: MRR, termin RODO, walidacja
  akcji niebezpiecznych, rejestr integracji (26, unikalne id).
- `tests/profile-themes.test.ts` — kontrasty palet profili.
- E2E (`tests/integration/e2e.mjs`, blok ADMIN PANEL): zwykły
  użytkownik 403, admin widzi kokpit, obsługuje żądanie RODO,
  publikuje komunikat widoczny w `/api/announcements`, przełączenie
  profilu zmienia `data-profile` i etykietę paska profilu.

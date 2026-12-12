# Autonomous Daily Briefing

Codzienny raport właściciela firmy, generowany deterministycznie z danych
organizacji — Digital Twin, prognoza płynności SALDO FUTURE, kalendarz
Tax Engine, ustalenia agentów i ślad audytu. Żadna liczba nie jest
wymyślona: prognozy i kwoty podatkowe są oznaczone jako szacunki z jawnymi
założeniami, a brak danych daje jawną sekcję „brak danych”.

## Sekcje

1. **Co się zmieniło** — diff względem poprzedniego briefingu (saldo,
   należności, Health Score) i nowe dokumenty/faktury/transakcje z 24 h.
2. **Co może się wydarzyć** — minimum prognozy bazowej, ryzyko salda
   ujemnego (scenariusz bazowy i kryzysowy), terminy podatkowe ≤14 dni
   z kwotami szacunkowymi, przeterminowane obowiązki i należności.
3. **Działania wykonane przez SALDO** — przebiegi agentów, synchronizacje,
   ekstrakcje i inne działania z audytu z ostatnich 24 h.
4. **Wymaga uwagi** — otwarte ustalenia critical/warning, kolejka
   weryfikacji dokumentów, faktury „do uzgodnienia”, nieświeże integracje.
5. **Możliwości** — przeterminowane należności do przypomnienia, rosnące
   kategorie kosztów (30 dni vs poprzednie 30), nadwyżka VAT, gotówka
   powyżej bufora 3 miesięcy obciążeń.

Nagłówek (SALDO INTELLIGENCE STATUS) jest generowany regułami, nie przez
LLM. Opcjonalne podsumowanie AI przez AI Router działa wyłącznie na
agregatach (wrażliwość `internal`), jest oznaczone `verified:false`
i pomijane bez błędu, gdy żaden dostawca nie jest skonfigurowany.

Formaty: struktura JSON (źródło prawdy, tabela `briefings.content`),
Markdown (`briefings.markdown`) i HTML email z escapowaniem.

## Persystencja i idempotencja

Jeden briefing na organizację i datę lokalną — unikalny indeks
`(organization_id, briefing_date)`. Ponowne generowanie tego samego dnia
zwraca zapisany briefing; `force` regeneruje i jest audytowane.
Ustawienia (`briefing_settings`): włączony, godzina lokalna, strefa
czasowa (domyślnie `Europe/Warsaw`), kanały `in_app`/`email`.

## Harmonogram

SALDO nie planuje samo siebie w środowisku serverless — zewnętrzny
harmonogram musi wywoływać endpoint cron, np. co 15 minut:

```bash
curl -X POST -H "Authorization: Bearer $CRON_SECRET" \
  https://twoja-domena/api/cron/briefings
```

Przykłady: systemd timer, klasyczny cron, Vercel Cron, GitHub Actions
schedule. Endpoint wybiera organizacje, których lokalna godzina minęła,
a dzisiejszego briefingu jeszcze nie ma (strefa każdej organizacji
osobno). Bez `CRON_SECRET` w env endpoint odpowiada uczciwe 503; zły
sekret to 401 (porównanie timing-safe).

## Dostawa

- **In-app** — zawsze; briefing jest dostępny na `/briefing` i jako skrót
  na pulpicie.
- **Email** — opcjonalnie, przez SMTP z env (`SMTP_HOST`, `SMTP_PORT`,
  `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, opcjonalnie `SMTP_SECURE`),
  klientem nodemailer. Odbiorcy: właściciele i admini organizacji.
  Bez konfiguracji SMTP kanał jest jawnie niedostępny w ustawieniach,
  a briefing i tak powstaje w aplikacji; błąd SMTP zapisuje się jako
  `delivery_error` i nie kasuje briefingu.

Uprawnienia: `briefing:read` dla każdego członka, `briefing:manage`
(generowanie, ustawienia) tylko owner/admin — dostawa email zmienia
odbiorców danych firmy.

## Ograniczenia

- Brak push notifications i SMS (kanały przyszłych etapów).
- Diff liczony względem poprzedniego briefingu, nie snapshotu twina
  spoza briefingu.
- Aktywność z 24 h pochodzi z audytu i liczników tabel; działania
  zewnętrzne bez wpisu audytu nie są raportowane.
- Briefing nie wykonuje operacji finansowych — rekomenduje i ostrzega.

# OWNERSHIP_IP — rejestr własności i praw SALDO

Wersja: 2026-12-14. Szablon z rzeczywistymi danymi repo; bez
fikcyjnej wyceny i bez dokumentów sprzedaży. Przyszła transakcja
wymaga analizy prawnej, podatkowej i wyceny.

## Podmiot i role (rozdzielone, mogą się zmieniać bez przebudowy)
- Właściciel produktu: osoba fizyczna (rozwój od 2026-12-12).
- Docelowo: spółka z o.o. właściciela przejmuje platformę.
- Sprzedawca usługi / operator techniczny / administrator danych
  / procesor: do ustalenia przy wdrożeniu produkcyjnym; kod nie
  zakłada jednego podmiotu (konfiguracja przez env i dokumenty).

## Prawa autorskie i komponenty
- Kod SALDO: repozytorium prywatne github.com/axelgadomski420/SALDO,
  historia commitów jako ewidencja wersji i autorstwa.
- Zależności runtime (package.json): next, react, react-dom, pg,
  nodemailer, qrcode, unpdf; dev: typescript i typy.
- Licencje zależności: zweryfikować przed produkcją (rejestr
  licencji do uzupełnienia z lockfile; typowo MIT/Apache-2.0).

## Dostawcy (wybrani, konta po stronie właściciela)
AutoSignly (podpis), JustSend (SMS), Salt Edge i Kontomatik
(banki AIS), Stripe (billing), dostawcy AI za routerem, SMTP,
S3-compatible, Sentry. Statusy: INTEGRATION_REGISTER.md.

## Koszty rozwoju, marka, domeny, infrastruktura, umowy
- Ewidencja kosztów rozwoju: do prowadzenia przez właściciela
  (czas, narzędzia, usługi); brak danych w repo.
- Marka: nazwa SALDO; rejestracja znaku towarowego do decyzji.
- Domeny: brak zarejestrowanej domeny produkcyjnej w repo.
- Infrastruktura: brak stagingu/produkcji; hosting UE do wyboru.
- Umowy: brak umów dostawców w repo; lista w OPEN_QUESTIONS.md.

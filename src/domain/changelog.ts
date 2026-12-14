/**
 * "Co nowego" — the in-app changelog shown on /help.
 *
 * Innovation from the 2026-12-14 production-gaps audit: users learn
 * about new capabilities where they already look for help, and every
 * entry is tied to the guide version so support can ask "which
 * version of the instructions do you see". Entries are product facts
 * (what a user can now do), never marketing claims about unverified
 * integrations — an integration appears here only with its honest
 * status. Newest first; PL is the source text, EN mirrors it.
 */
export interface ChangelogEntry {
  readonly version: string;
  readonly date: string;
  readonly titlePl: string;
  readonly titleEn: string;
  readonly pointsPl: readonly string[];
  readonly pointsEn: readonly string[];
}

export const CHANGELOG: readonly ChangelogEntry[] = [
  {
    version: "1.2",
    date: "2026-12-14",
    titlePl: "Czysta produkcja i wykrywanie oszczędności",
    titleEn: "Clean production and savings detection",
    pointsPl: [
      "Budżet domowy wykrywa zduplikowane subskrypcje i pokazuje, ile rocznie można zaoszczędzić.",
      "Tryby testowe i dane przykładowe są twardo zablokowane w środowisku produkcyjnym.",
      "Panel administratora pokazuje gotowość produkcyjną konfiguracji (bez wartości sekretów).",
    ],
    pointsEn: [
      "The household budget detects duplicate subscriptions and shows the yearly saving.",
      "Test modes and sample data are hard-blocked in the production environment.",
      "The admin panel shows configuration production readiness (never secret values).",
    ],
  },
  {
    version: "1.1",
    date: "2026-12-14",
    titlePl: "Dane firmy po NIP z GUS",
    titleEn: "Company data by NIP from GUS",
    pointsPl: [
      "Wpisz NIP kontrahenta, organizacji albo nabywcy na fakturze — SALDO pobierze dane z rejestru REGON i pokaże różnice przed zapisem.",
      "Weryfikacja łączona sprawdza REGON, białą listę VAT, VIES, KRS i CEIDG oraz sygnalizuje rozbieżności między rejestrami.",
    ],
    pointsEn: [
      "Enter a counterparty, organization or invoice buyer NIP — SALDO fetches REGON data and shows differences before saving.",
      "Combined verification checks REGON, the VAT white list, VIES, KRS and CEIDG and flags mismatches between registers.",
    ],
  },
  {
    version: "1.0",
    date: "2026-12-14",
    titlePl: "Pomoc, prywatność i panel administratora",
    titleEn: "Help, privacy and the admin panel",
    pointsPl: [
      "Centrum pomocy z instrukcją krok po kroku i zrzutami ekranu (dane przykładowe konta szkoleniowego).",
      "Baner zgody na ciasteczka z rejestrem zgodnym z kodem oraz centrum RODO z żądaniami i terminem odpowiedzi 30 dni.",
      "Każdy profil ma własny kolor, ikonę i etykietę: PRIVATE, JDG, COMPANY i FOUNDATION nie da się pomylić.",
    ],
    pointsEn: [
      "Help centre with step-by-step instructions and screenshots (sample data of a training account).",
      "Cookie consent banner with a register matching the code, and a GDPR centre with requests and a 30-day response deadline.",
      "Each profile has its own colour, icon and label: PRIVATE, JDG, COMPANY and FOUNDATION cannot be confused.",
    ],
  },
];

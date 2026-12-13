/**
 * SALDO i18n foundation (Etap V).
 *
 * Polish is the source locale and English is a complete translation of the
 * core dictionary. `en` is typed as Record<MessageKey,string>, so adding a
 * Polish key without its English counterpart is a compile-time error.
 * Screens outside the core still contain Polish copy; their coverage is
 * reported honestly in docs/I18N_CURRENCIES.md instead of pretending that
 * this dictionary already covers every string in the product.
 */

export const SUPPORTED_LOCALES = ["pl-PL", "en-GB"] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];
export type Language = "pl" | "en";
export const LOCALE_COOKIE = "saldo_locale";

export const pl = {
  "nav.account": "Konto",
  "nav.invoices": "Faktury",
  "nav.documents": "Dokumenty",
  "nav.banking": "Bankowość",
  "nav.taxes": "Podatki",
  "nav.accounting": "Księgowość",
  "nav.reports": "Raporty",
  "nav.agents": "Agenci",
  "nav.strategy": "Strategia",
  "nav.autonomy": "Autonomia",
  "nav.briefing": "Briefing",
  "nav.onboarding": "Onboarding",
  "nav.billing": "Rozliczenia",
  "nav.security": "Bezpieczeństwo",
  "nav.members": "Członkowie",
  "nav.privacy": "Prywatność",
  "nav.system": "System",
  "nav.api": "API",
  "nav.login": "Zaloguj się",
  "nav.register": "Załóż konto",
  "nav.dashboard": "Pulpit",
  "nav.language": "Język",
  "home.metaDescription": "Autonomiczna platforma finansowo-księgowa. Zanim problem się pojawi, SALDO już zna rozwiązanie.",
  "home.stage": "Etap V · Global",
  "home.headline": "Zanim problem się pojawi, SALDO już zna rozwiązanie.",
  "home.lede": "Cyfrowa inteligencja finansowa przedsiębiorstwa: obserwuje, rozumie, przewiduje i działa w granicach udzielonych uprawnień — z dowodami dla każdej operacji.",
  "home.plans": "Pakiety PRO",
  "home.netMonthly": "netto / miesiąc",
  "home.modules": "Moduły rdzenia",
  "home.foundationReady": "Fundament gotowy",
  "home.stageLabel": "Etap {stage}",
  "home.footer": "SALDO nie obiecuje absolutnej bezbłędności. Projektujemy system tak, aby błędy były wykrywane, ograniczane, naprawiane i nie powtarzały się bez analizy przyczyny.",
  "auth.login": "Logowanie",
  "auth.newAccount": "Nowe konto",
  "auth.welcomeBack": "Witaj ponownie",
  "auth.loginLede": "Zaloguj się, aby zobaczyć finanse swojej firmy.",
  "auth.email": "Email",
  "auth.password": "Hasło",
  "auth.mfaCode": "Kod z aplikacji uwierzytelniającej albo kod odzyskiwania",
  "auth.loggingIn": "Logowanie…",
  "auth.loginFailed": "Logowanie nie powiodło się.",
  "auth.connectionFailed": "Brak połączenia z serwerem SALDO. Spróbuj ponownie.",
  "auth.forgotPassword": "Nie pamiętasz hasła?",
  "auth.resetPassword": "Zresetuj hasło",
  "auth.noAccount": "Nie masz konta?",
  "auth.createAccount": "Załóż konto SALDO",
  "auth.registerLede": "Jedno konto właściciela, potem dodasz swoją firmę lub organizację.",
  "auth.fullName": "Imię i nazwisko",
  "auth.passwordHint": "Hasło (min. 12 znaków, litera i cyfra)",
  "auth.acceptTermsBefore": "Akceptuję",
  "auth.terms": "regulamin SALDO",
  "auth.legalDraft": "(szkic do weryfikacji prawnika)",
  "auth.acceptPrivacyBefore": "Akceptuję",
  "auth.privacyPolicy": "politykę prywatności",
  "auth.marketingConsent": "Zgadzam się na informacje marketingowe (opcjonalnie, odwoływalne)",
  "auth.creatingAccount": "Tworzenie konta…",
  "auth.registerFailed": "Rejestracja nie powiodła się.",
  "auth.haveAccount": "Masz już konto?",
  "onboarding.title": "Onboarding klienta",
  "onboarding.lede": "Prawdziwe dane, prawdziwy stan integracji i checklista wykrywana z systemu — bez danych demonstracyjnych.",
  "onboarding.profile": "Profil firmy",
  "onboarding.security": "Bezpieczeństwo",
  "onboarding.integrations": "Integracje",
  "onboarding.startingData": "Dane startowe",
  "onboarding.activation": "Aktywacja",
  "onboarding.save": "Zapisz",
  "onboarding.skip": "Pomiń krok",
  "onboarding.continue": "Dalej",
  "onboarding.complete": "Ukończono {percent}%",
  "billing.title": "Rozliczenia i subskrypcja",
  "billing.lede": "Plan PRO dopasowany do rodzaju organizacji, płatności Stripe, faktury za abonament i status dostępu.",
  "billing.organization": "Organizacja",
  "billing.noOrganization": "Nie należysz jeszcze do żadnej organizacji.",
  "billing.netMonthly": "netto / miesiąc",
  "billing.totalGross": "razem {amount} brutto",
  "billing.accessStatus": "Status dostępu:",
  "billing.activate": "Aktywuj subskrypcję",
  "billing.portal": "Portal klienta Stripe",
  "billing.cancel": "Anuluj na koniec okresu",
  "billing.undoCancel": "Cofnij anulowanie",
  "billing.invoices": "Faktury za abonament",
  "billing.noInvoices": "Brak faktur. Pierwsza pojawi się po aktywacji subskrypcji.",
  "billing.invoice": "Faktura",
  "billing.operationFailed": "Operacja nie powiodła się.",
  "settings.title": "Ustawienia",
  "settings.language": "Język interfejsu",
  "settings.baseCurrency": "Waluta bazowa organizacji",
  "settings.organizationLanguage": "Język dokumentów i briefingu",
  "settings.save": "Zapisz ustawienia",
  "settings.saved": "Ustawienia zapisane.",
  "common.loading": "Ładowanie…",
  "common.error": "Wystąpił błąd.",
  "common.retry": "Spróbuj ponownie",
  "common.cancel": "Anuluj",
  "common.confirm": "Potwierdź",
  "common.documents.one": "{count} dokument",
  "common.documents.few": "{count} dokumenty",
  "common.documents.many": "{count} dokumentów",
  "common.documents.other": "{count} dokumentu",
  "error.databaseNotConfigured": "Baza danych nie jest skonfigurowana (brak DATABASE_URL). SALDO nie może jeszcze zapisać tych danych.",
  "error.unauthorized": "Zaloguj się, aby kontynuować.",
  "error.forbidden": "Brak uprawnień do tej operacji.",
  "error.notFound": "Nie znaleziono zasobu.",
  "error.validation": "Dane zawierają błędy.",
  "error.rateLimited": "Zbyt wiele prób. Spróbuj ponownie później.",
  "error.fxRateMissing": "Brak kursu NBP dla waluty {currency} z dnia {date}. Odśwież kursy NBP albo poczekaj na publikację tabeli — SALDO nie zgaduje kursu.",
  "error.unsupportedCurrency": "Obsługiwane waluty: PLN, EUR, USD.",
  "error.baseCurrencyLocked": "Waluty bazowej nie można zmienić po pierwszej transakcji organizacji.",
  "email.verify.subject": "SALDO — potwierdź adres email",
  "email.verify.heading": "Potwierdź adres email",
  "email.verify.body": "Kliknij link, aby potwierdzić adres email konta SALDO.",
  "email.reset.subject": "SALDO — ustaw nowe hasło",
  "email.reset.heading": "Ustaw nowe hasło",
  "email.reset.body": "Kliknij link, aby ustawić nowe hasło konta SALDO.",
  "email.invite.subject": "SALDO — zaproszenie do organizacji {organization}",
  "email.invite.heading": "Zaproszenie do SALDO",
  "email.invite.body": "Zostałeś zaproszony do organizacji {organization}. Kliknij link, aby dołączyć.",
  "email.passwordChanged.subject": "SALDO — hasło zostało zmienione",
  "email.passwordChanged.body": "Hasło konta SALDO zostało zmienione. Jeśli to nie Ty, skontaktuj się z administratorem organizacji.",
  "email.welcome.subject": "SALDO — witamy",
  "email.welcome.body": "Organizacja {organization} jest gotowa. Rozpocznij onboarding, aby podłączyć prawdziwe dane firmy.",
  "email.linkValidity": "Link jest ważny {validity} i działa tylko raz.",
  "email.ignore": "Jeśli to nie Ty inicjowałeś tę operację, zignoruj tę wiadomość.",
} as const;

export type MessageKey = keyof typeof pl;

export const en: Record<MessageKey, string> = {
  "nav.account": "Account",
  "nav.invoices": "Invoices",
  "nav.documents": "Documents",
  "nav.banking": "Banking",
  "nav.taxes": "Taxes",
  "nav.accounting": "Accounting",
  "nav.reports": "Reports",
  "nav.agents": "Agents",
  "nav.strategy": "Strategy",
  "nav.autonomy": "Autonomy",
  "nav.briefing": "Briefing",
  "nav.onboarding": "Onboarding",
  "nav.billing": "Billing",
  "nav.security": "Security",
  "nav.members": "Members",
  "nav.privacy": "Privacy",
  "nav.system": "System",
  "nav.api": "API",
  "nav.login": "Sign in",
  "nav.register": "Create account",
  "nav.dashboard": "Dashboard",
  "nav.language": "Language",
  "home.metaDescription": "Autonomous financial and accounting platform. Before a problem appears, SALDO already knows the solution.",
  "home.stage": "Stage V · Global",
  "home.headline": "Before a problem appears, SALDO already knows the solution.",
  "home.lede": "Digital financial intelligence for your company: it observes, understands, predicts and acts within granted permissions — with evidence for every operation.",
  "home.plans": "PRO plans",
  "home.netMonthly": "net / month",
  "home.modules": "Core modules",
  "home.foundationReady": "Foundation ready",
  "home.stageLabel": "Stage {stage}",
  "home.footer": "SALDO does not promise absolute infallibility. We design the system so errors are detected, contained, corrected and do not recur without root-cause analysis.",
  "auth.login": "Sign in",
  "auth.newAccount": "New account",
  "auth.welcomeBack": "Welcome back",
  "auth.loginLede": "Sign in to see your company finances.",
  "auth.email": "Email",
  "auth.password": "Password",
  "auth.mfaCode": "Authenticator code or recovery code",
  "auth.loggingIn": "Signing in…",
  "auth.loginFailed": "Sign-in failed.",
  "auth.connectionFailed": "Could not connect to the SALDO server. Try again.",
  "auth.forgotPassword": "Forgot your password?",
  "auth.resetPassword": "Reset password",
  "auth.noAccount": "No account yet?",
  "auth.createAccount": "Create a SALDO account",
  "auth.registerLede": "One owner account first; then add your company or organization.",
  "auth.fullName": "Full name",
  "auth.passwordHint": "Password (at least 12 characters, a letter and a digit)",
  "auth.acceptTermsBefore": "I accept the",
  "auth.terms": "SALDO terms",
  "auth.legalDraft": "(draft for legal review)",
  "auth.acceptPrivacyBefore": "I accept the",
  "auth.privacyPolicy": "privacy policy",
  "auth.marketingConsent": "I agree to marketing information (optional, revocable)",
  "auth.creatingAccount": "Creating account…",
  "auth.registerFailed": "Registration failed.",
  "auth.haveAccount": "Already have an account?",
  "onboarding.title": "Customer onboarding",
  "onboarding.lede": "Real data, real integration status and a checklist detected from the system — no demo data.",
  "onboarding.profile": "Company profile",
  "onboarding.security": "Security",
  "onboarding.integrations": "Integrations",
  "onboarding.startingData": "Starting data",
  "onboarding.activation": "Activation",
  "onboarding.save": "Save",
  "onboarding.skip": "Skip step",
  "onboarding.continue": "Continue",
  "onboarding.complete": "{percent}% complete",
  "billing.title": "Billing and subscription",
  "billing.lede": "The PRO plan matched to your organization type, Stripe payments, subscription invoices and access status.",
  "billing.organization": "Organization",
  "billing.noOrganization": "You do not belong to any organization yet.",
  "billing.netMonthly": "net / month",
  "billing.totalGross": "total {amount} gross",
  "billing.accessStatus": "Access status:",
  "billing.activate": "Activate subscription",
  "billing.portal": "Stripe customer portal",
  "billing.cancel": "Cancel at period end",
  "billing.undoCancel": "Undo cancellation",
  "billing.invoices": "Subscription invoices",
  "billing.noInvoices": "No invoices yet. The first one will appear after subscription activation.",
  "billing.invoice": "Invoice",
  "billing.operationFailed": "The operation failed.",
  "settings.title": "Settings",
  "settings.language": "Interface language",
  "settings.baseCurrency": "Organization base currency",
  "settings.organizationLanguage": "Document and briefing language",
  "settings.save": "Save settings",
  "settings.saved": "Settings saved.",
  "common.loading": "Loading…",
  "common.error": "An error occurred.",
  "common.retry": "Try again",
  "common.cancel": "Cancel",
  "common.confirm": "Confirm",
  "common.documents.one": "{count} document",
  "common.documents.few": "{count} documents",
  "common.documents.many": "{count} documents",
  "common.documents.other": "{count} documents",
  "error.databaseNotConfigured": "The database is not configured (DATABASE_URL is missing). SALDO cannot save this data yet.",
  "error.unauthorized": "Sign in to continue.",
  "error.forbidden": "You do not have permission for this operation.",
  "error.notFound": "Resource not found.",
  "error.validation": "The data contains errors.",
  "error.rateLimited": "Too many attempts. Try again later.",
  "error.fxRateMissing": "No NBP rate for {currency} dated {date}. Refresh NBP rates or wait for the table to be published — SALDO does not guess exchange rates.",
  "error.unsupportedCurrency": "Supported currencies: PLN, EUR, USD.",
  "error.baseCurrencyLocked": "The base currency cannot be changed after the organization's first transaction.",
  "email.verify.subject": "SALDO — confirm your email address",
  "email.verify.heading": "Confirm your email address",
  "email.verify.body": "Click the link to confirm the email address for your SALDO account.",
  "email.reset.subject": "SALDO — set a new password",
  "email.reset.heading": "Set a new password",
  "email.reset.body": "Click the link to set a new password for your SALDO account.",
  "email.invite.subject": "SALDO — invitation to {organization}",
  "email.invite.heading": "SALDO invitation",
  "email.invite.body": "You have been invited to {organization}. Click the link to join.",
  "email.passwordChanged.subject": "SALDO — your password was changed",
  "email.passwordChanged.body": "Your SALDO account password was changed. If this was not you, contact your organization administrator.",
  "email.welcome.subject": "SALDO — welcome",
  "email.welcome.body": "Organization {organization} is ready. Start onboarding to connect your company's real data.",
  "email.linkValidity": "The link is valid for {validity} and works only once.",
  "email.ignore": "If you did not initiate this operation, ignore this message.",
};

export const dictionaries: Record<Language, Record<MessageKey, string>> = {
  pl,
  en,
};

export function normalizeLocale(value: string | null | undefined): Locale | null {
  if (!value) return null;
  const normalized = value.trim().replace("_", "-").toLowerCase();
  if (normalized === "pl" || normalized.startsWith("pl-")) return "pl-PL";
  if (normalized === "en" || normalized.startsWith("en-")) return "en-GB";
  return null;
}

export function languageOf(locale: Locale): Language {
  return locale.startsWith("en") ? "en" : "pl";
}

/**
 * Locale precedence required by the product: saved user preference,
 * then the explicit cookie, then Accept-Language, then Polish.
 */
export function resolveLocale(input: {
  readonly userPreference?: string | null;
  readonly cookie?: string | null;
  readonly acceptLanguage?: string | null;
}): Locale {
  return (
    normalizeLocale(input.userPreference) ??
    normalizeLocale(input.cookie) ??
    parseAcceptLanguage(input.acceptLanguage) ??
    "pl-PL"
  );
}

export function parseAcceptLanguage(header: string | null | undefined): Locale | null {
  if (!header) return null;
  const candidates = header
    .split(",")
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(";");
      const qParam = params.find((p) => p.trim().startsWith("q="));
      const quality = qParam ? Number(qParam.trim().slice(2)) : 1;
      return { tag, index, quality: Number.isFinite(quality) ? quality : 0 };
    })
    .filter((candidate) => candidate.quality > 0)
    .sort((a, b) => b.quality - a.quality || a.index - b.index);
  for (const candidate of candidates) {
    const locale = normalizeLocale(candidate.tag);
    if (locale) return locale;
  }
  return null;
}

export function t(
  locale: Locale,
  key: MessageKey,
  values: Record<string, string | number> = {},
): string {
  return dictionaries[languageOf(locale)][key].replace(
    /\{([a-zA-Z0-9_]+)\}/g,
    (match, name: string) =>
      values[name] === undefined ? match : String(values[name]),
  );
}

export function formatNumber(
  locale: Locale,
  value: number,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(locale, options).format(value);
}

export function formatDate(
  locale: Locale,
  value: Date | string,
  options: Intl.DateTimeFormatOptions = { dateStyle: "medium" },
): string {
  const date = typeof value === "string" ? new Date(value) : value;
  return new Intl.DateTimeFormat(locale, options).format(date);
}

export function plural(
  locale: Locale,
  count: number,
  forms: Partial<Record<Intl.LDMLPluralRule, string>> & { other: string },
): string {
  const rule = new Intl.PluralRules(locale).select(count);
  return (forms[rule] ?? forms.other).replace("{count}", formatNumber(locale, count));
}

export function documentCountLabel(locale: Locale, count: number): string {
  const language = languageOf(locale);
  const rule = new Intl.PluralRules(locale).select(count);
  const key = `common.documents.${rule}` as MessageKey;
  const template =
    key in dictionaries[language]
      ? dictionaries[language][key]
      : dictionaries[language]["common.documents.other"];
  return template.replace("{count}", formatNumber(locale, count));
}

export interface ApiErrorBody {
  readonly error: string;
  readonly code: string;
  readonly locale: Locale;
}

export function localizedError(
  locale: Locale,
  code: MessageKey,
  values: Record<string, string | number> = {},
): ApiErrorBody {
  return { error: t(locale, code, values), code, locale };
}

/** Intl currency formatting from integer minor units (PLN/EUR/USD: 2). */
export function formatMoneyMinor(
  locale: Locale,
  amountMinor: number,
  currency: string,
): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
  }).format(amountMinor / 100);
}

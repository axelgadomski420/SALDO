/**
 * Cookie consent domain (HELP/PRIVACY/COOKIES increment).
 *
 * The registry below is built from what the code ACTUALLY sets — audited
 * in src/server/http.ts (session), src/app/api/settings/locale/route.ts
 * (locale), src/app/settings/app/page.tsx (theme) and src/app/PwaClient.tsx
 * (localStorage install dismissal). SALDO loads NO analytics or marketing
 * scripts and sets NO analytics/marketing cookies today; those categories
 * exist in the consent model so a future script can only ever load after
 * an explicit opt-in (`optionalScriptsAllowed`), and the registry states
 * plainly that they are currently unused. Declaring cookies the app does
 * not set would be a false registry — this module is the single source
 * the banner, the privacy centre and docs/legal/cookies.md render from.
 */

import { LEGAL_DOCUMENT_VERSION } from "./privacy.ts";

/** Cookie-policy version a consent decision refers to. */
export const COOKIE_POLICY_VERSION = LEGAL_DOCUMENT_VERSION;

export const COOKIE_CONSENT_STORAGE_KEY = "saldo-cookie-consent";
export const COOKIE_CONSENT_EVENT = "saldo-cookie-consent-changed";
export const COOKIE_SETTINGS_EVENT = "saldo-open-cookie-settings";

export type CookieCategory =
  | "necessary"
  | "functional"
  | "analytics"
  | "marketing";

export type OptionalCookieCategory = Exclude<CookieCategory, "necessary">;

export const OPTIONAL_COOKIE_CATEGORIES: readonly OptionalCookieCategory[] = [
  "functional",
  "analytics",
  "marketing",
];

export interface CookieRegistryEntry {
  readonly name: string;
  readonly category: CookieCategory;
  /** "cookie" (document.cookie / Set-Cookie) or browser local storage. */
  readonly storage: "cookie" | "localStorage";
  readonly purposePl: string;
  readonly purposeEn: string;
  readonly retentionPl: string;
  readonly retentionEn: string;
  readonly provider: string;
}

export const COOKIE_REGISTRY: readonly CookieRegistryEntry[] = [
  {
    name: "saldo_session",
    category: "necessary",
    storage: "cookie",
    purposePl:
      "Sesja logowania: identyfikuje zalogowanego użytkownika. Bez niej logowanie nie działa. HttpOnly, SameSite=Lax, hash tokenu po stronie serwera.",
    purposeEn:
      "Sign-in session: identifies the signed-in user. Sign-in does not work without it. HttpOnly, SameSite=Lax, token hash stored server-side.",
    retentionPl: "30 dni (albo do wylogowania)",
    retentionEn: "30 days (or until sign-out)",
    provider: "SALDO (pierwsza strona)",
  },
  {
    name: "saldo-cookie-consent",
    category: "necessary",
    storage: "localStorage",
    purposePl:
      "Zapis Twojej decyzji o kategoriach ciasteczek (wersja polityki i data), żeby baner nie pytał przy każdej wizycie. Bez danych osobowych.",
    purposeEn:
      "Stores your cookie-category decision (policy version and date) so the banner does not ask on every visit. No personal data.",
    retentionPl: "Do zmiany decyzji albo wyczyszczenia danych przeglądarki",
    retentionEn: "Until the decision changes or browser data is cleared",
    provider: "SALDO (pierwsza strona)",
  },
  {
    name: "saldo_locale",
    category: "functional",
    storage: "cookie",
    purposePl:
      "Zapamiętuje wybrany język interfejsu (PL/EN). Ustawiane dopiero po świadomym wyborze języka przez użytkownika.",
    purposeEn:
      "Remembers the interface language you picked (PL/EN). Set only after you deliberately choose a language.",
    retentionPl: "12 miesięcy",
    retentionEn: "12 months",
    provider: "SALDO (pierwsza strona)",
  },
  {
    name: "saldo_theme",
    category: "functional",
    storage: "cookie",
    purposePl:
      "Zapamiętuje wybrany motyw wyglądu (jasny/ciemny/wysoki kontrast/systemowy) z ustawień aplikacji.",
    purposeEn:
      "Remembers the appearance theme you picked (light/dark/high contrast/system) in app settings.",
    retentionPl: "12 miesięcy",
    retentionEn: "12 months",
    provider: "SALDO (pierwsza strona)",
  },
  {
    name: "saldo-install-dismissed",
    category: "functional",
    storage: "localStorage",
    purposePl:
      "Zapamiętuje odrzucenie propozycji instalacji aplikacji (PWA), żeby nie pokazywać jej ponownie.",
    purposeEn:
      "Remembers that you dismissed the app-install (PWA) prompt so it is not shown again.",
    retentionPl: "Do wyczyszczenia danych przeglądarki",
    retentionEn: "Until browser data is cleared",
    provider: "SALDO (pierwsza strona)",
  },
];

/** Categories with at least one real entry today. */
export function categoriesInUse(): readonly CookieCategory[] {
  return [...new Set(COOKIE_REGISTRY.map((entry) => entry.category))];
}

/** True when a category is offered in the banner but nothing uses it yet. */
export function categoryIsUnused(category: CookieCategory): boolean {
  return !COOKIE_REGISTRY.some((entry) => entry.category === category);
}

/* --------------------------- Consent model --------------------------- */

export interface CookieConsentChoice {
  readonly functional: boolean;
  readonly analytics: boolean;
  readonly marketing: boolean;
}

export interface CookieConsentRecord extends CookieConsentChoice {
  readonly version: string;
  readonly decidedAt: string; // ISO timestamp
}

export const NO_OPTIONAL_CONSENT: CookieConsentChoice = {
  functional: false,
  analytics: false,
  marketing: false,
};

export const ALL_OPTIONAL_CONSENT: CookieConsentChoice = {
  functional: true,
  analytics: true,
  marketing: true,
};

export function normalizeCookieChoice(input: unknown): CookieConsentChoice {
  const source =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : {};
  return {
    functional: source.functional === true,
    analytics: source.analytics === true,
    marketing: source.marketing === true,
  };
}

export function serializeCookieConsent(
  choice: CookieConsentChoice,
  decidedAt: Date = new Date(),
  version: string = COOKIE_POLICY_VERSION,
): CookieConsentRecord {
  return {
    ...normalizeCookieChoice(choice),
    version,
    decidedAt: decidedAt.toISOString(),
  };
}

/** Parse a stored consent value; null = no valid decision stored. */
export function parseCookieConsent(raw: string | null | undefined): CookieConsentRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.version !== "string" || typeof parsed.decidedAt !== "string") {
      return null;
    }
    if (Number.isNaN(Date.parse(parsed.decidedAt))) return null;
    return {
      ...normalizeCookieChoice(parsed),
      version: parsed.version,
      decidedAt: parsed.decidedAt,
    };
  } catch {
    return null;
  }
}

/** A stored decision is current only for the current policy version. */
export function consentNeedsDecision(
  record: CookieConsentRecord | null,
  version: string = COOKIE_POLICY_VERSION,
): boolean {
  return record === null || record.version !== version;
}

/**
 * Gate for any future optional script: it may load only when the user
 * explicitly opted into that category for the current policy version.
 * Today no optional scripts exist, so this always returns false in
 * practice until a script is registered AND consent is given.
 */
export function optionalScriptsAllowed(
  record: CookieConsentRecord | null,
  category: OptionalCookieCategory,
  version: string = COOKIE_POLICY_VERSION,
): boolean {
  if (!record || record.version !== version) return false;
  return record[category] === true;
}

/**
 * Storage keys/cookies to delete when functional consent is withdrawn:
 * the functional registry entries (the consent record itself and the
 * session cookie are necessary and always stay).
 */
export function functionalCleanupTargets(): {
  cookies: string[];
  localStorageKeys: string[];
} {
  const cookies: string[] = [];
  const localStorageKeys: string[] = [];
  for (const entry of COOKIE_REGISTRY) {
    if (entry.category !== "functional") continue;
    if (entry.storage === "cookie") cookies.push(entry.name);
    else localStorageKeys.push(entry.name);
  }
  return { cookies, localStorageKeys };
}

/* --------------------- Operator privacy contacts --------------------- */

export interface PrivacyOperatorConfig {
  /** Controller (administrator danych) contact e-mail; null = owner has not filled it in yet. */
  readonly adminEmail: string | null;
  readonly adminName: string | null;
  /** Data protection officer — appointed is false until the owner says so. */
  readonly dpo: { appointed: boolean; name: string | null; email: string | null };
}

const clean = (value: string | undefined): string | null => {
  const trimmed = (value ?? "").trim();
  return trimmed.length > 0 ? trimmed : null;
};

/**
 * Operator-configured privacy contacts (env). Nothing is invented: unset
 * values surface in the UI as an explicit "to be completed by the owner"
 * placeholder, never as a fabricated address or a fictitious DPO.
 */
export function privacyOperatorConfig(
  env: NodeJS.ProcessEnv = process.env,
): PrivacyOperatorConfig {
  const dpoName = clean(env.PRIVACY_DPO_NAME);
  const dpoEmail = clean(env.PRIVACY_DPO_EMAIL);
  return {
    adminEmail: clean(env.PRIVACY_ADMIN_EMAIL),
    adminName: clean(env.PRIVACY_ADMIN_NAME),
    dpo: {
      appointed: Boolean(dpoName || dpoEmail),
      name: dpoName,
      email: dpoEmail,
    },
  };
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ALL_OPTIONAL_CONSENT,
  COOKIE_CONSENT_EVENT,
  COOKIE_CONSENT_STORAGE_KEY,
  COOKIE_SETTINGS_EVENT,
  NO_OPTIONAL_CONSENT,
  consentNeedsDecision,
  functionalCleanupTargets,
  normalizeCookieChoice,
  parseCookieConsent,
  serializeCookieConsent,
  type CookieConsentChoice,
  type CookieConsentRecord,
} from "@/domain/cookies";
import { ph } from "./i18n-client";

/**
 * Cookie consent (HELP/PRIVACY/COOKIES increment).
 *
 * Reality first: SALDO sets only necessary (session) and — after a
 * deliberate user choice — functional (language/theme) cookies, and loads
 * NO analytics or marketing scripts at all. The banner therefore never
 * gates a hidden tracker: optional categories default to off, nothing
 * optional runs before a decision, and withdrawing functional consent
 * deletes the functional cookies/storage. The decision is stored in the
 * browser (localStorage) and, for signed-in users, also recorded on the
 * server (consent history in the privacy centre). A new cookie-policy
 * version re-asks.
 */

function readStoredConsent(): CookieConsentRecord | null {
  try {
    return parseCookieConsent(localStorage.getItem(COOKIE_CONSENT_STORAGE_KEY));
  } catch {
    return null;
  }
}

function applyFunctionalCleanup(): void {
  const { cookies, localStorageKeys } = functionalCleanupTargets();
  for (const name of cookies) {
    document.cookie = `${name}=; path=/; max-age=0; samesite=lax`;
  }
  try {
    for (const key of localStorageKeys) localStorage.removeItem(key);
  } catch {
    /* storage unavailable — nothing to clean */
  }
}

export function saveCookieConsent(
  choice: CookieConsentChoice,
  source: "banner" | "settings" | "footer",
): CookieConsentRecord {
  const record = serializeCookieConsent(choice);
  try {
    localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY, JSON.stringify(record));
  } catch {
    /* storage unavailable — the decision applies to this visit only */
  }
  if (!record.functional) applyFunctionalCleanup();
  window.dispatchEvent(
    new CustomEvent(COOKIE_CONSENT_EVENT, { detail: record }),
  );
  // Best effort server record for signed-in users; anonymous visitors and
  // signed-out sessions simply keep the browser-side decision.
  void fetch("/api/privacy/cookie-consents", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...record, source }),
  }).catch(() => undefined);
  return record;
}

function CategoryCheckboxes({
  choice,
  onChange,
}: {
  choice: CookieConsentChoice;
  onChange: (next: CookieConsentChoice) => void;
}) {
  return (
    <fieldset className="cookie-categories">
      <legend>{ph("Kategorie opcjonalne")}</legend>
      <label className="field">
        <span>
          <input
            type="checkbox"
            checked={choice.functional}
            onChange={(e) => onChange({ ...choice, functional: e.target.checked })}
          />{" "}
          {ph("Funkcjonalne — język interfejsu, motyw wyglądu, odrzucenie propozycji instalacji aplikacji.")}
        </span>
      </label>
      <label className="field">
        <span>
          <input
            type="checkbox"
            checked={choice.analytics}
            onChange={(e) => onChange({ ...choice, analytics: e.target.checked })}
          />{" "}
          {ph("Analityczne — obecnie SALDO nie używa żadnych narzędzi analitycznych; zgoda nie włączy niczego, dopóki takie narzędzie nie zostanie dodane i wpisane do rejestru ciasteczek.")}
        </span>
      </label>
      <label className="field">
        <span>
          <input
            type="checkbox"
            checked={choice.marketing}
            onChange={(e) => onChange({ ...choice, marketing: e.target.checked })}
          />{" "}
          {ph("Marketingowe — obecnie SALDO nie używa ciasteczek marketingowych ani reklamowych.")}
        </span>
      </label>
      <p className="status-empty">
        {ph("Ciasteczka niezbędne (sesja logowania) działają zawsze — bez nich logowanie jest niemożliwe i nie wymagają zgody.")}
      </p>
    </fieldset>
  );
}

/** Settings panel reused by the banner and the privacy centre. */
export function CookieSettingsPanel({
  source,
  onSaved,
}: {
  source: "banner" | "settings" | "footer";
  onSaved?: () => void;
}) {
  const [choice, setChoice] = useState<CookieConsentChoice>(NO_OPTIONAL_CONSENT);
  const [savedAt, setSavedAt] = useState<string | null>(null);

  useEffect(() => {
    const stored = readStoredConsent();
    if (stored) {
      setChoice(normalizeCookieChoice(stored));
      setSavedAt(stored.decidedAt);
    }
  }, []);

  const save = useCallback(
    (next: CookieConsentChoice) => {
      const record = saveCookieConsent(next, source);
      setChoice(normalizeCookieChoice(record));
      setSavedAt(record.decidedAt);
      onSaved?.();
    },
    [source, onSaved],
  );

  return (
    <div>
      <CategoryCheckboxes choice={choice} onChange={setChoice} />
      <div>
        <button className="button-secondary" onClick={() => save(choice)}>
          {ph("Zapisz wybór ciasteczek")}
        </button>{" "}
        <button className="button-secondary" onClick={() => save(ALL_OPTIONAL_CONSENT)}>
          {ph("Akceptuję wszystkie")}
        </button>{" "}
        <button className="button-secondary" onClick={() => save(NO_OPTIONAL_CONSENT)}>
          {ph("Tylko niezbędne")}
        </button>
      </div>
      {savedAt && (
        <p className="status-empty" role="status">
          {ph("Twój wybór zapisano: {0}. Zmienisz go w każdej chwili w tej sekcji albo w stopce strony.", new Date(savedAt).toLocaleString())}
        </p>
      )}
    </div>
  );
}

export default function CookieConsent() {
  const [visible, setVisible] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const [choice, setChoice] = useState<CookieConsentChoice>(NO_OPTIONAL_CONSENT);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // True when the banner was re-opened from settings/footer and a valid
  // decision already exists — then Esc may close it without deciding.
  const reopenedRef = useRef(false);

  useEffect(() => {
    if (consentNeedsDecision(readStoredConsent())) setVisible(true);
    const openSettings = () => {
      const stored = readStoredConsent();
      if (stored) setChoice(normalizeCookieChoice(stored));
      reopenedRef.current = !consentNeedsDecision(stored);
      setCustomizing(true);
      setVisible(true);
    };
    window.addEventListener(COOKIE_SETTINGS_EVENT, openSettings);
    return () => window.removeEventListener(COOKIE_SETTINGS_EVENT, openSettings);
  }, []);

  // Accessibility: move focus to the banner heading when it appears so
  // keyboard and screen-reader users meet the dialog instead of having
  // to hunt for it; Esc leaves the customise view, or closes the banner
  // when it was only re-opened (a decision already exists). Esc never
  // dismisses a first, undecided banner — consent must be a choice.
  useEffect(() => {
    if (visible) headingRef.current?.focus();
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (customizing) setCustomizing(false);
      else if (reopenedRef.current) setVisible(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible, customizing]);

  if (!visible) return null;

  const decide = (next: CookieConsentChoice) => {
    saveCookieConsent(next, "banner");
    setVisible(false);
  };

  return (
    <section
      className="cookie-banner"
      role="dialog"
      aria-modal="false"
      aria-labelledby="cookie-banner-heading"
      aria-describedby="cookie-banner-desc"
    >
      <h2 id="cookie-banner-heading" ref={headingRef} tabIndex={-1}>
        {ph("Ciasteczka w SALDO")}
      </h2>
      <p id="cookie-banner-desc">
        {ph("Używamy ciasteczek niezbędnych do logowania oraz — tylko za Twoją zgodą — funkcjonalnych (język i wygląd). Nie używamy ciasteczek analitycznych ani marketingowych. Szczegóły:")}{" "}
        <a href="/legal/cookies">{ph("polityka cookies")}</a>{" "}
        {ph("oraz rejestr ciasteczek w ustawieniach prywatności.")}
      </p>
      {customizing && (
        <CategoryCheckboxes choice={choice} onChange={setChoice} />
      )}
      <div className="cookie-banner-actions">
        <button className="button" onClick={() => decide(ALL_OPTIONAL_CONSENT)}>
          {ph("Akceptuję wszystkie")}
        </button>{" "}
        <button className="button-secondary" onClick={() => decide(NO_OPTIONAL_CONSENT)}>
          {ph("Tylko niezbędne")}
        </button>{" "}
        {customizing ? (
          <button className="button-secondary" onClick={() => decide(choice)}>
            {ph("Zapisz wybór ciasteczek")}
          </button>
        ) : (
          <button className="button-secondary" onClick={() => setCustomizing(true)}>
            {ph("Wybieram sam")}
          </button>
        )}
      </div>
    </section>
  );
}

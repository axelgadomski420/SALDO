"use client";

import { createElement, useEffect, useState, type ReactNode } from "react";
import {
  LOCALE_COOKIE,
  languageOf,
  normalizeLocale,
  t,
  type Locale,
  type MessageKey,
} from "@/domain/i18n";
import type { UiPhraseKey } from "@/domain/i18n-phrases-ui";

export type { UiPhraseKey };

let phraseLocale: Locale = "pl-PL";
/**
 * English UI dictionary, loaded on demand (audit FE-01). Polish needs
 * no dictionary at runtime — the source text is the key and the Polish
 * map is the identity — so neither locale ships in the initial client
 * bundle; English users fetch the EN chunk once via LocaleProvider.
 */
let enUiPhrases: Record<UiPhraseKey, string> | null = null;
let enLoad: Promise<void> | null = null;

export function setPhraseLocale(locale: Locale): void {
  phraseLocale = locale;
}

export function currentPhraseLocale(): Locale {
  return phraseLocale;
}

/** Load the English dictionary chunk (no-op for Polish / when loaded). */
export function loadUiPhrases(locale: Locale): Promise<void> {
  if (languageOf(locale) !== "en" || enUiPhrases) return Promise.resolve();
  enLoad ??= import("@/domain/i18n-phrases-ui-en").then((mod) => {
    enUiPhrases = mod.enUiPhrases;
  });
  return enLoad;
}

/** UI phrase in the active locale; Polish source text is the key. */
export function ph(key: UiPhraseKey, ...values: readonly unknown[]): string {
  const template =
    languageOf(phraseLocale) === "en" ? (enUiPhrases?.[key] ?? key) : key;
  return template.replace(/\{(\d+)\}/g, (match, index: string) => {
    const value = values[Number(index)];
    return value === undefined ? match : String(value);
  });
}

/**
 * Sets the phrase-dictionary locale for the whole client tree.
 * The server resolves the locale with full precedence (user preference
 * > cookie > Accept-Language > PL) and passes it in; the first client
 * render matches the server-rendered Polish, then — for English — the
 * EN dictionary chunk loads and the subtree remounts once with the
 * phrase locale set, so every ph(...) string renders in English
 * without hydration mismatches. The language switcher reloads the
 * page, so no live switching state is needed.
 */
export function LocaleProvider({
  initialLocale,
  children,
}: {
  initialLocale: Locale;
  children: ReactNode;
}) {
  const [applied, setApplied] = useState<Locale>("pl-PL");
  useEffect(() => {
    document.documentElement.lang = languageOf(initialLocale);
    if (initialLocale === "pl-PL") {
      setPhraseLocale(initialLocale);
      return;
    }
    let cancelled = false;
    void loadUiPhrases(initialLocale).then(() => {
      if (cancelled) return;
      setPhraseLocale(initialLocale);
      setApplied(initialLocale);
    });
    return () => {
      cancelled = true;
    };
  }, [initialLocale]);
  return createElement(
    "div",
    { key: applied, style: { display: "contents" } },
    children,
  );
}

/**
 * Client locale: cookie set by the language switcher (which also persists
 * the signed-in user's preference server-side), then browser language,
 * then Polish. Server components use requestLocale() with the full
 * precedence user preference > cookie > Accept-Language > PL.
 */
export function useLocale(initialLocale: Locale = "pl-PL"): Locale {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  useEffect(() => {
    const cookie = document.cookie
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${LOCALE_COOKIE}=`))
      ?.slice(LOCALE_COOKIE.length + 1);
    setLocale(
      normalizeLocale(cookie ? decodeURIComponent(cookie) : null) ??
        normalizeLocale(navigator.language) ??
        "pl-PL",
    );
  }, []);
  return locale;
}

export function useT(initialLocale?: Locale): {
  locale: Locale;
  t: (key: MessageKey, values?: Record<string, string | number>) => string;
} {
  const locale = useLocale(initialLocale);
  return { locale, t: (key, values) => t(locale, key, values) };
}

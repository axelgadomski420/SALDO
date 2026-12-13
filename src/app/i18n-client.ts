"use client";

import { useEffect, useState } from "react";
import {
  LOCALE_COOKIE,
  normalizeLocale,
  t,
  type Locale,
  type MessageKey,
} from "@/domain/i18n";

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

"use client";

import { useState } from "react";
import type { Locale } from "@/domain/i18n";
import { useLocale } from "./i18n-client";

/** PL/EN switcher: persists cookie + signed-in user preference, reloads. */
export default function LanguageSwitcher() {
  const locale = useLocale();
  const [busy, setBusy] = useState(false);

  async function choose(next: Locale) {
    if (next === locale || busy) return;
    setBusy(true);
    try {
      await fetch("/api/settings/locale", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ locale: next }),
      });
    } catch {
      // Cookie may not be set; reload still shows the previous language.
    }
    window.location.reload();
  }

  return (
    <span className="language-switcher" aria-label="Language / Język">
      <button
        type="button"
        aria-pressed={locale === "pl-PL"}
        disabled={busy}
        onClick={() => void choose("pl-PL")}
      >
        PL
      </button>
      <button
        type="button"
        aria-pressed={locale === "en-GB"}
        disabled={busy}
        onClick={() => void choose("en-GB")}
      >
        EN
      </button>
    </span>
  );
}

"use client";

import { languageOf } from "@/domain/i18n";
import type { UiPhraseKey } from "@/domain/i18n-phrases-ui";
import { useLocale } from "./i18n-client";

/**
 * Last-resort error page. Deliberately free of internals: no stack, no
 * error message from the server — only an apology and a retry, in the
 * user's language.
 */
// Only the three phrases this page renders, so the last-resort error
// page does not pull the full UI dictionary into its bundle (FE-01).
// Polish is the key itself; English mirrors i18n-phrases-ui-en.ts.
const EN: Partial<Record<UiPhraseKey, string>> = {
  "Coś poszło nie tak": "Something went wrong",
  "SALDO napotkało nieoczekiwany błąd. Twoje dane nie zostały zmienione przez tę operację. Spróbuj ponownie za chwilę.":
    "SALDO encountered an unexpected error. Your data was not changed by this operation. Try again in a moment.",
  "Spróbuj ponownie": "Try again",
};

function phraseForUi(language: "pl" | "en", key: UiPhraseKey): string {
  return language === "en" ? (EN[key] ?? key) : key;
}

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const locale = useLocale();
  const language = languageOf(locale);
  return (
    <html lang={language}>
      <body>
        <main id="main" tabIndex={-1} style={{ padding: "2rem", fontFamily: "system-ui, sans-serif" }}>
          <h1>{phraseForUi(language, "Coś poszło nie tak")}</h1>
          <p>
            {phraseForUi(
              language,
              "SALDO napotkało nieoczekiwany błąd. Twoje dane nie zostały zmienione przez tę operację. Spróbuj ponownie za chwilę.",
            )}
          </p>
          <button type="button" onClick={() => reset()}>
            {phraseForUi(language, "Spróbuj ponownie")}
          </button>
        </main>
      </body>
    </html>
  );
}

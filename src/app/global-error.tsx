"use client";

import { languageOf } from "@/domain/i18n";
import { enUiPhrases, plUiPhrases, type UiPhraseKey } from "@/domain/i18n-phrases-ui";
import { useLocale } from "./i18n-client";

/**
 * Last-resort error page. Deliberately free of internals: no stack, no
 * error message from the server — only an apology and a retry, in the
 * user's language.
 */
function phraseForUi(language: "pl" | "en", key: UiPhraseKey): string {
  return language === "en" ? enUiPhrases[key] : plUiPhrases[key];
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

import { languageOf } from "@/domain/i18n";
import { translatePhrase } from "@/domain/phrase";
import { getPool } from "@/server/db";
import { requestLocale } from "@/server/i18n";

/**
 * Offline shell page, precached by the service worker. It contains no
 * financial data by design — SALDO never caches API responses — and
 * says so plainly instead of pretending the app works offline.
 */
export default async function OfflinePage() {
  const locale = await requestLocale(getPool() ?? undefined).catch(
    () => "pl-PL" as const,
  );
  const language = languageOf(locale);
  return (
    <main id="main" tabIndex={-1} className="auth-shell">
      <p className="wordmark">SALDO</p>
      <h1>{translatePhrase(language, "Jesteś offline")}</h1>
      <p className="lede">
        {translatePhrase(
          language,
          "SALDO nie przechowuje danych finansowych offline. Po powrocie połączenia odśwież stronę; notatki z kolejki zsynchronizują się automatycznie.",
        )}
      </p>
      <p>
        <a className="button" href="/">
          {translatePhrase(language, "Spróbuj ponownie")}
        </a>
      </p>
    </main>
  );
}

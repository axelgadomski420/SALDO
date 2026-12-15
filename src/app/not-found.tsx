import { languageOf } from "@/domain/i18n";
import { translatePhrase } from "@/domain/phrase";
import { getPool } from "@/server/db";
import { requestLocale } from "@/server/i18n";
import LumenLine from "./LumenLine";

/**
 * Własna strona 404 w stylu LUMEN (PROGRAM PRODUKCYJNY, 2026-12-15)
 * — zamiast domyślnej strony Next.js, niespójnej z aplikacją.
 * Mówi wprost, że adres nie istnieje, i daje dwie drogi dalej:
 * stronę główną i pomoc. Bez zgadywania, dokąd użytkownik chciał
 * trafić, i bez podsuwania podobnych adresów.
 */
export default async function NotFound() {
  const locale = await requestLocale(getPool() ?? undefined).catch(
    () => "pl-PL" as const,
  );
  const lang = languageOf(locale);
  const ph = (text: string) => translatePhrase(lang, text);
  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
      </header>
      <section className="hero">
        <p className="eyebrow">404</p>
        <h1>{ph("Nie ma takiej strony")}</h1>
        <p className="lede">
          {ph("Adres, który otworzyłeś, nie istnieje w SALDO — mógł zostać przeniesiony albo wpisany z błędem. Twoje dane są bezpieczne; nic nie zostało zmienione.")}
        </p>
        <p>
          <a className="btn" href="/">{ph("Wróć na stronę główną")}</a>{" "}
          <a className="btn" href="/help">{ph("Pomoc i instrukcja obsługi")}</a>
        </p>
      </section>
      <LumenLine variant="signature" />
    </main>
  );
}

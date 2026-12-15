import { languageOf } from "@/domain/i18n";
import { translatePhrase } from "@/domain/phrase";
import { getPool } from "@/server/db";
import { checkReadiness, type ComponentHealth } from "@/server/health";
import { requestLocale } from "@/server/i18n";
import LanguageSwitcher from "../LanguageSwitcher";

/**
 * Publiczna strona statusu usług (PROGRAM PRODUKCYJNY, 2026-12-15).
 *
 * Pokazuje WYŁĄCZNIE bieżący stan z kontroli zdrowia tej instancji
 * (checkReadiness — te same kontrole, które raportuje /api/health):
 * baza danych, migracje, magazyn dokumentów, scheduler, kopie
 * zapasowe, kolejka OPERATORA i detekcja proaktywna. Bez danych
 * klientów, bez sekretów.
 *
 * SALDO nie publikuje procentów uptime ani historii dostępności,
 * dopóki nie istnieje zewnętrzny monitoring, który by je mierzył —
 * wymyślona historia byłaby gorsza niż jej brak.
 */
export const dynamic = "force-dynamic";

function componentLabels(
  ph: (text: string) => string,
): readonly { key: string; label: string }[] {
  return [
    { key: "database", label: ph("Baza danych") },
    { key: "migrations", label: ph("Migracje schematu") },
    { key: "storage", label: ph("Magazyn dokumentów") },
    { key: "scheduler", label: ph("Scheduler zadań") },
    { key: "backup", label: ph("Kopie zapasowe") },
    { key: "queue", label: ph("Kolejka OPERATORA") },
    { key: "detection", label: ph("Detekcja proaktywna") },
  ];
}

function statusLabel(status: string, ph: (text: string) => string): string {
  if (status === "ok") return ph("działa");
  if (status === "down") return ph("niedostępny");
  return ph("pogorszony");
}

export default async function StatusPage() {
  const locale = await requestLocale(getPool() ?? undefined).catch(
    () => "pl-PL" as const,
  );
  const lang = languageOf(locale);
  const ph = (text: string) => translatePhrase(lang, text);
  const report = await checkReadiness(getPool()).catch(() => null);
  const checkedAt = new Date().toISOString();
  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Status usług")}>
          <a href="/">{ph("Strona główna")}</a>
          <a href="/help">{ph("Pomoc i instrukcja obsługi")}</a>
          <LanguageSwitcher />
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">{ph("Status usług")}</p>
        <h1>
          {report
            ? report.status === "ok"
              ? ph("Wszystkie sprawdzone komponenty działają")
              : report.status === "down"
                ? ph("Część usług jest niedostępna")
                : ph("Usługa działa z pogorszeniami")
            : ph("Nie udało się wykonać kontroli zdrowia")}
        </h1>
        <p className="lede">
          {ph("Stan bieżący z kontroli zdrowia tej instancji, sprawdzony o")}
          {" "}
          {checkedAt.slice(0, 16).replace("T", " ")} UTC.
        </p>
      </section>

      {report ? (
        <section className="panel" aria-labelledby="components-heading">
          <h2 id="components-heading">{ph("Komponenty")}</h2>
          <ul className="list-rows">
            {componentLabels(ph).map(({ key, label }) => {
              const component = (report.components as Record<string, ComponentHealth>)[key];
              if (!component) return null;
              return (
                <li key={key}>
                  <span className="row-main">
                    <strong>{label}</strong>
                    <br />
                    <small className="row-meta">
                      {translatePhrase(lang, component.detail)}
                    </small>
                  </span>
                  <span className="chip">{statusLabel(component.status, ph)}</span>
                </li>
              );
            })}
          </ul>
          <p>
            {ph("Ta strona pokazuje wyłącznie stan bieżący. SALDO nie publikuje procentów dostępności ani historii uptime, dopóki nie mierzy ich zewnętrzny monitoring.")}
          </p>
        </section>
      ) : (
        <section className="panel">
          <p role="alert">
            {ph("Kontrola zdrowia nie odpowiedziała — potraktuj to jako pogorszenie i spróbuj ponownie za chwilę.")}
          </p>
        </section>
      )}
    </main>
  );
}

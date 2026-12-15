import Link from "next/link";
import { languageOf } from "@/domain/i18n";
import { phraseFor } from "@/domain/phrase";
import {
  HELP_GUIDE_UPDATED_AT,
  HELP_GUIDE_VERSION,
  HELP_SECTIONS,
  searchHelp,
} from "@/domain/help";
import { GUIDE_IMAGE_DATA } from "@/guide-images/index";
import { CHANGELOG } from "@/domain/changelog";
import {
  ECOSYSTEM_APPS,
  ECOSYSTEM_INTRO_EN,
  ECOSYSTEM_INTRO_PL,
  ECOSYSTEM_SUMMARY_EN,
  ECOSYSTEM_SUMMARY_PL,
} from "@/domain/tutorial";
import PrintButton from "./PrintButton";
import TutorialPanel from "./TutorialPanel";
import { getPool } from "@/server/db";
import { requestLocale } from "@/server/i18n";

/**
 * Help centre: task-based step-by-step instructions with screenshots
 * (example data from a demo account, marked as such), full-text search
 * and deep links — main screens link here contextually ("Jak to zrobić?").
 * Server-rendered: search works without JavaScript via ?q=.
 */
export default async function HelpPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const locale = await requestLocale(getPool() ?? undefined).catch(
    () => "pl-PL" as const,
  );
  const lang = languageOf(locale);
  const { q } = await searchParams;
  const query = (q ?? "").trim();
  const results = query ? searchHelp(query) : null;
  const resultIds = results ? new Set(results.map((task) => task.id)) : null;

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ textDecoration: "none", color: "inherit" }}>
          SALDO
        </Link>
        <nav className="nav-links" aria-label={phraseFor(lang, "Pomoc i instrukcja obsługi")}>
          <Link href="/command">{phraseFor(lang, "Centrum dowodzenia")}</Link>
          <Link href="/settings/privacy">{phraseFor(lang, "Prywatność i dane (RODO)")}</Link>
          <Link href="/legal/cookies">{phraseFor(lang, "Polityka cookies")}</Link>
          <Link href="/">{phraseFor(lang, "Pulpit")}</Link>
        </nav>
      </header>

      <h1>{phraseFor(lang, "Pomoc i instrukcja obsługi")}</h1>
      <p className="lede">
        {phraseFor(lang, "Instrukcje krok po kroku do najczęstszych zadań w SALDO — z prawdziwymi zrzutami ekranu aplikacji. Zrzuty pokazują przykładowe dane konta demonstracyjnego; Twoje dane będą wyglądać inaczej.")}
      </p>
      <p className="status-empty">
        {phraseFor(lang, "Wersja instrukcji: {0}, ostatnia aktualizacja: {1}.", HELP_GUIDE_VERSION, HELP_GUIDE_UPDATED_AT)}{" "}
        <PrintButton />
      </p>

      <TutorialPanel />

      <section className="panel" aria-labelledby="help-ecosystem-heading">
        <h2 id="help-ecosystem-heading">{phraseFor(lang, "Jesteś w ekosystemie")}</h2>
        <p>{lang === "en" ? ECOSYSTEM_INTRO_EN : ECOSYSTEM_INTRO_PL}</p>
        <ul>
          {ECOSYSTEM_APPS.map((app) => (
            <li key={app.name}>
              <strong>{app.name}</strong> — {lang === "en" ? app.roleEn : app.rolePl}
            </li>
          ))}
        </ul>
        <p>{lang === "en" ? ECOSYSTEM_SUMMARY_EN : ECOSYSTEM_SUMMARY_PL}</p>
      </section>

      <section aria-label={phraseFor(lang, "Co nowego w SALDO")} className="no-print">
        <h2>{phraseFor(lang, "Co nowego w SALDO")}</h2>
        {CHANGELOG.map((entry) => (
          <article key={entry.version}>
            <h3>
              {lang === "en" ? entry.titleEn : entry.titlePl} · {entry.date}
            </h3>
            <ul>
              {(lang === "en" ? entry.pointsEn : entry.pointsPl).map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          </article>
        ))}
      </section>

      <form method="get" action="/help" role="search">
        <label className="field">
          <span>{phraseFor(lang, "Szukaj w pomocy")}</span>
          <input
            type="search"
            name="q"
            defaultValue={query}
            placeholder={phraseFor(lang, "np. faktura, podatek, instalacja aplikacji, MFA")}
          />
        </label>
        <button className="button" type="submit">
          {phraseFor(lang, "Szukaj")}
        </button>{" "}
        {query && (
          <Link href="/help">{phraseFor(lang, "Pokaż wszystkie zadania")}</Link>
        )}
      </form>

      {results && (
        <p role="status">
          {results.length > 0
            ? phraseFor(lang, "Wyniki wyszukiwania: {0}", results.length)
            : phraseFor(lang, "Brak wyników dla zapytania „{0}”. Spróbuj prostszych słów, np. faktura, podatek, instalacja.", query)}
        </p>
      )}

      {HELP_SECTIONS.map((section) => {
        const tasks = section.tasks.filter(
          (task) => !resultIds || resultIds.has(task.id),
        );
        if (tasks.length === 0) return null;
        return (
          <section key={section.id} aria-labelledby={`help-section-${section.id}`}>
            <h2 id={`help-section-${section.id}`} className="section-title">
              {lang === "en" ? section.titleEn : section.titlePl}
            </h2>
            {tasks.map((task) => (
              <article key={task.id} id={task.id} className="panel">
                <h3>
                  {lang === "en" ? task.titleEn : task.titlePl}{" "}
                  <a href={`#${task.id}`} className="help-anchor" aria-label={phraseFor(lang, "Link do tego zadania")}>
                    #
                  </a>
                </h3>
                <p>{lang === "en" ? task.summaryEn : task.summaryPl}</p>
                <ol className="help-steps">
                  {(lang === "en" ? task.stepsEn : task.stepsPl).map((step, index) => (
                    <li key={index}>{step}</li>
                  ))}
                </ol>
                {task.screenshot && (
                  <figure>
                    {/* Screenshots are static guide assets with example data. */}
                    <img
                      className="help-screenshot"
                      src={GUIDE_IMAGE_DATA[task.screenshot] ?? task.screenshot}
                      alt={lang === "en" ? task.screenshotAltEn : task.screenshotAltPl}
                      loading="lazy"
                    />
                    <figcaption className="status-empty">
                      {phraseFor(lang, "Zrzut ekranu pokazuje przykładowe dane konta demonstracyjnego.")}
                    </figcaption>
                  </figure>
                )}
                <p>
                  <Link href={task.screenPath}>{phraseFor(lang, "Otwórz ten ekran")}</Link>
                </p>
              </article>
            ))}
          </section>
        );
      })}

      <section className="panel" aria-labelledby="help-privacy-heading">
        <h2 id="help-privacy-heading">{phraseFor(lang, "Prywatność, RODO i ciasteczka")}</h2>
        <p>
          {phraseFor(lang, "Eksport i usunięcie danych, historia zgód, rejestr ciasteczek i zmiana wyboru kategorii ciasteczek znajdują się w centrum prywatności.")}
        </p>
        <p>
          <Link href="/settings/privacy">{phraseFor(lang, "Otwórz centrum prywatności")}</Link>
        </p>
      </section>
    </main>
  );
}

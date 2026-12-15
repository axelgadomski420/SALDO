import { languageOf, t } from "@/domain/i18n";
import { translatePhrase } from "@/domain/phrase";
import { formatMoney } from "@/domain/money";
import { getPool } from "@/server/db";
import { requestLocale } from "@/server/i18n";
import LanguageSwitcher from "./LanguageSwitcher";
import LumenLine from "./LumenLine";
import { PLANS } from "@/domain/pricing";
import { redirect } from "next/navigation";
import { currentUser } from "@/server/currentUser";

/**
 * Publiczna strona startowa (PROGRAM PRODUKCYJNY, 2026-12-15).
 *
 * Minimalistyczna z założenia właściciela: kombajn w środku,
 * prostota na zewnątrz. Zalogowany członek organizacji trafia na
 * ekran Spokój (/home); gość widzi wyłącznie: czym jest SALDO, jak
 * działa sterowanie rozmową, cztery profile z cenami z kodu
 * (PLANS — jedyne źródło cen) i wejścia do rejestracji, logowania,
 * statusu usług i dokumentów prawnych.
 *
 * Zasada uczciwości: żadnych opinii klientów, statystyk skuteczności
 * ani liczb, których nie da się wskazać w systemie — pilnuje jej
 * test skanujący w tests/production-program.test.ts.
 */
export default async function HomePage() {
  const pool = getPool();
  if (pool) {
    const user = await currentUser(pool).catch(() => null);
    if (user) {
      const { rows } = await pool.query(
        "select 1 from memberships where user_id = $1 limit 1",
        [user.id],
      ).catch(() => ({ rows: [] as unknown[] }));
      if (rows.length > 0) redirect("/home");
    }
  }
  const locale = await requestLocale(getPool() ?? undefined).catch(
    () => "pl-PL" as const,
  );
  const lang = languageOf(locale);
  const tr = (key: Parameters<typeof t>[1], values?: Record<string, string | number>) =>
    t(locale, key, values);
  const ph = (text: string) => translatePhrase(lang, text);
  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={tr("nav.account")}>
          <a href="/status">{ph("Status usług")}</a>
          <a href="/help">{ph("Pomoc i instrukcja obsługi")}</a>
          <a href="/login">{tr("nav.login")}</a>
          <a href="/register">{tr("nav.register")}</a>
          <LanguageSwitcher />
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">Autonomous Financial Intelligence</p>
        <h1>{tr("home.headline")}</h1>
        <p className="lede">{tr("home.lede")}</p>
        <p>
          <a className="btn" href="/register">{ph("Załóż konto")}</a>{" "}
          <a className="btn" href="/login">{tr("nav.login")}</a>
        </p>
      </section>

      <LumenLine variant="signature" />

      <section aria-labelledby="how-heading">
        <h2 id="how-heading" className="section-title">
          {ph("Jak działa SALDO")}
        </h2>
        <div className="plans">
          <article className="plan">
            <h3>{ph("1. Widzisz jedną rzecz i rozmawiasz")}</h3>
            <p className="audience">
              {ph("Po zalogowaniu czeka ekran Spokój: jedna najważniejsza sprawa na dziś i okno rozmowy. Piszesz własnymi słowami — SALDO odpowiada liczbami z Twoich danych albo przygotowuje propozycję.")}
            </p>
          </article>
          <article className="plan">
            <h3>{ph("2. Zatwierdzasz propozycje")}</h3>
            <p className="audience">
              {ph("Agenci i mózg CORE proponują, człowiek decyduje. Żadna akcja zmieniająca stan — faktura, księgowanie, wysyłka — nie dzieje się bez Twojej akceptacji w kolejce.")}
            </p>
          </article>
          <article className="plan">
            <h3>{ph("3. Każda operacja ma dowód")}</h3>
            <p className="audience">
              {ph("Terminy mają rodzaj (ustawowy, urzędowy, umowny, wewnętrzny albo przewidywany) i źródło. Przewidywany termin nigdy nie udaje ustawowego, a każda decyzja zostawia ślad w audycie.")}
            </p>
          </article>
        </div>
      </section>

      <section aria-labelledby="plans-heading">
        <h2 id="plans-heading" className="section-title">
          {tr("home.plans")}
        </h2>
        <div className="plans">
          {PLANS.map((plan) => (
            <article key={plan.id} className="plan">
              <h3>{plan.name}</h3>
              <p className="audience">{translatePhrase(lang, plan.audience)}</p>
              <p className="price">
                {formatMoney(plan.monthlyPrice, locale)}
                <span>
                  {" "}
                  {plan.priceBasis === "gross"
                    ? ph("brutto / miesiąc")
                    : tr("home.netMonthly")}
                </span>
              </p>
              <p className="audience">
                {ph("netto")}{" "}
                {formatMoney(plan.monthlyNet, locale)} · VAT{" "}
                {formatMoney(plan.monthlyVat, locale)} ·{" "}
                {ph("brutto")}{" "}
                {formatMoney(plan.monthlyGross, locale)}
              </p>
            </article>
          ))}
        </div>
        <p className="audience">
          {ph("Każdy profil to pełny zakres PRO — pakiety różnią się rodzajem organizacji, zakresem i odpowiedzialnością, nie okrojoną funkcjonalnością.")}
        </p>
      </section>

      <footer className="footer">
        <p>
          <a href="/status">{ph("Status usług")}</a> ·{" "}
          <a href="/legal/regulamin">{ph("Regulamin")}</a> ·{" "}
          <a href="/legal/prywatnosc">{ph("Polityka prywatności")}</a> ·{" "}
          <a href="/legal/cookies">{ph("Polityka cookies")}</a>
        </p>
        <p>{tr("home.footer")}</p>
      </footer>
    </main>
  );
}

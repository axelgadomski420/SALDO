import { languageOf, t } from "@/domain/i18n";
import { translatePhrase } from "@/domain/phrase";
import { formatMoney } from "@/domain/money";
import { getPool } from "@/server/db";
import { requestLocale } from "@/server/i18n";
import LanguageSwitcher from "./LanguageSwitcher";
import { PLANS } from "@/domain/pricing";
import { MODULES } from "@/modules/registry";
import ActivationChecklist from "./ActivationChecklist";
import { redirect } from "next/navigation";
import { currentUser } from "@/server/currentUser";
import IntelligenceStatus from "./IntelligenceStatus";

/**
 * Dashboard. The intelligence status is live Digital Twin data when the
 * user is logged in and the organization has data; otherwise an honest
 * empty state — never invented balances or forecasts.
 */
export default async function HomePage() {
  // COMMAND CENTER is the main screen after login (Etap B, prompt 3.0);
  // the public landing stays for anonymous visitors.
  const pool = getPool();
  if (pool) {
    const user = await currentUser(pool).catch(() => null);
    if (user) {
      const { rows } = await pool.query(
        "select 1 from memberships where user_id = $1 limit 1",
        [user.id],
      ).catch(() => ({ rows: [] as unknown[] }));
      if (rows.length > 0) redirect("/command");
    }
  }
  const locale = await requestLocale(getPool() ?? undefined).catch(
    () => "pl-PL" as const,
  );
  const tr = (key: Parameters<typeof t>[1], values?: Record<string, string | number>) =>
    t(locale, key, values);
  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={tr("nav.account")}>
          <span className="stage">{tr("home.stage")}</span>
          <a href="/command">{translatePhrase(languageOf(locale), "Centrum dowodzenia")}</a>
          <a href="/cases">{translatePhrase(languageOf(locale), "Moje sprawy")}</a>
          <a href="/cases/templates">{translatePhrase(languageOf(locale), "Szablony spraw i pism")}</a>
          <a href="/personal/tax">{translatePhrase(languageOf(locale), "PIT osoby prywatnej")}</a>
          <a href="/personal/zus">{translatePhrase(languageOf(locale), "ZUS obywatela")}</a>
          <a href="/memory">{translatePhrase(languageOf(locale), "Pamięć i uczenie")}</a>
          <a href="/mailbox">{translatePhrase(languageOf(locale), "Skrzynka korespondencji")}</a>
          <a href="/invoices">{tr("nav.invoices")}</a>
          <a href="/documents">{tr("nav.documents")}</a>
          <a href="/integrations/ksef">KSeF</a>
          <a href="/banking">{tr("nav.banking")}</a>
          <a href="/future">Future</a>
          <a href="/taxes">{tr("nav.taxes")}</a>
          <a href="/accounting">{tr("nav.accounting")}</a>
          <a href="/assets">{translatePhrase(languageOf(locale), "Środki trwałe")}</a>
          <a href="/payroll">{translatePhrase(languageOf(locale), "Kadry i płace")}</a>
          <a href="/inventory">{translatePhrase(languageOf(locale), "Magazyn i zaliczki")}</a>
          <a href="/crm">{translatePhrase(languageOf(locale), "CRM i kontrahenci")}</a>
          <a href="/sales">{translatePhrase(languageOf(locale), "Oferty i zamówienia")}</a>
          <a href="/collections">{translatePhrase(languageOf(locale), "Windykacja i przypomnienia")}</a>
          <a href="/financing">{translatePhrase(languageOf(locale), "Finansowanie i faktoring")}</a>
          <a href="/automation">{translatePhrase(languageOf(locale), "Automatyzacja")}</a>
          <a href="/vehicles">{translatePhrase(languageOf(locale), "Pojazdy i paliwo")}</a>
          <a href="/core-brain">{translatePhrase(languageOf(locale), "Mózg CORE")}</a>
          <a href="/lifecycle">{translatePhrase(languageOf(locale), "Cykl życia firmy")}</a>
          <a href="/team">{translatePhrase(languageOf(locale), "Zespół SALDO")}</a>
          <a href="/notifications">{translatePhrase(languageOf(locale), "Centrum powiadomień")}</a>
          <a href="/trips">{translatePhrase(languageOf(locale), "Delegacje")}</a>
          <a href="/ecommerce">{translatePhrase(languageOf(locale), "E-commerce i OSS")}</a>
          <a href="/reports">{tr("nav.reports")}</a>
          <a href="/statements">{translatePhrase(languageOf(locale), "Sprawozdania finansowe")}</a>
          <a href="/taxes/annual">{translatePhrase(languageOf(locale), "Deklaracje roczne")}</a>
          <a href="/ngo">SALDO FOUNDATION</a>
          <a href="/foundation">{translatePhrase(languageOf(locale), "Fundacja rodzinna i podtypy")}</a>
          <a href="/agents">{tr("nav.agents")}</a>
          <a href="/strategy">{tr("nav.strategy")}</a>
          <a href="/scout-legal">{translatePhrase(languageOf(locale), "SCOUT i LEGAL")}</a>
          <a href="/legal">{translatePhrase(languageOf(locale), "Prawo i zmiany prawne")}</a>
          <a href="/identity">{translatePhrase(languageOf(locale), "Tożsamość i reprezentacja")}</a>
          <a href="/contracts">{translatePhrase(languageOf(locale), "Umowy")}</a>
          <a href="/household">{translatePhrase(languageOf(locale), "Budżet domowy")}</a>
          <a href="/governance">{translatePhrase(languageOf(locale), "Governance")}</a>
          <a href="/controlling">{translatePhrase(languageOf(locale), "Budżetowanie i kontroling")}</a>
          <a href="/projects">{translatePhrase(languageOf(locale), "Projekty i czas pracy")}</a>
          <a href="/operator">OPERATOR</a>
          <a href="/autonomy">{tr("nav.autonomy")}</a>
          <a href="/learning">LEARNING</a>
          <a href="/briefing">{tr("nav.briefing")}</a>
          <a href="/onboarding">{tr("nav.onboarding")}</a>
          <a href="/ai">AI Router</a>
          <a href="/billing">{tr("nav.billing")}</a>
          <a href="/settings/security">{tr("nav.security")}</a>
          <a href="/settings/members">{tr("nav.members")}</a>
          <a href="/settings/privacy">{tr("nav.privacy")}</a>
          <a href="/help">{translatePhrase(languageOf(locale), "Pomoc i instrukcja obsługi")}</a>
          <a href="/settings/system">{tr("nav.system")}</a>
          <a href="/settings/api">{tr("nav.api")}</a>
          <a href="/developers">Developers</a>
          <a href="/settings/app">{translatePhrase(languageOf(locale), "Aplikacja i dostępność")}</a>
          <a href="/login">{tr("nav.login")}</a>
          <a href="/register">{tr("nav.register")}</a>
          <LanguageSwitcher />
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">Autonomous Financial Intelligence</p>
        <h1>{tr("home.headline")}</h1>
        <p className="lede">{tr("home.lede")}</p>
      </section>

      <section className="panel" aria-labelledby="status-heading">
        <h2 id="status-heading">SALDO INTELLIGENCE STATUS</h2>
        <IntelligenceStatus />
      </section>

      <ActivationChecklist />

      <section aria-labelledby="plans-heading">
        <h2 id="plans-heading" className="section-title">
          {tr("home.plans")}
        </h2>
        <div className="plans">
          {PLANS.map((plan) => (
            <article key={plan.id} className="plan">
              <h3>{plan.name}</h3>
              <p className="audience">{translatePhrase(languageOf(locale), plan.audience)}</p>
              <p className="price">
                {formatMoney(plan.monthlyPrice, locale)}
                <span>
                  {" "}
                  {plan.priceBasis === "gross"
                    ? translatePhrase(languageOf(locale), "brutto / miesiąc")
                    : tr("home.netMonthly")}
                </span>
              </p>
              <p className="audience">
                {translatePhrase(languageOf(locale), "netto")}{" "}
                {formatMoney(plan.monthlyNet, locale)} · VAT{" "}
                {formatMoney(plan.monthlyVat, locale)} ·{" "}
                {translatePhrase(languageOf(locale), "brutto")}{" "}
                {formatMoney(plan.monthlyGross, locale)}
              </p>
            </article>
          ))}
        </div>
      </section>

      <section aria-labelledby="modules-heading">
        <h2 id="modules-heading" className="section-title">
          {tr("home.modules")}
        </h2>
        <ul className="modules">
          {MODULES.map((mod) => (
            <li key={mod.id}>
              <div>
                <strong>{translatePhrase(languageOf(locale), mod.name)}</strong>
                <span>{translatePhrase(languageOf(locale), mod.responsibility)}</span>
              </div>
              <span className={`badge badge-${mod.status}`}>
                {mod.status === "foundation"
                  ? tr("home.foundationReady")
                  : tr("home.stageLabel", { stage: mod.stage })}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <footer className="footer">{tr("home.footer")}</footer>
    </main>
  );
}

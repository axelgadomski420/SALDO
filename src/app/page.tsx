import { formatMoney } from "@/domain/money";
import { PLANS } from "@/domain/pricing";
import { MODULES } from "@/modules/registry";
import ActivationChecklist from "./ActivationChecklist";
import IntelligenceStatus from "./IntelligenceStatus";

/**
 * Dashboard. The intelligence status is live Digital Twin data when the
 * user is logged in and the organization has data; otherwise an honest
 * empty state — never invented balances or forecasts.
 */
export default function HomePage() {
  return (
    <main className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label="Konto">
          <span className="stage">Etap IV · Autonomous</span>
          <a href="/invoices">Faktury</a>
          <a href="/documents">Dokumenty</a>
          <a href="/integrations/ksef">KSeF</a>
          <a href="/banking">Bankowość</a>
          <a href="/future">Future</a>
          <a href="/taxes">Podatki</a>
          <a href="/accounting">Księgowość</a>
          <a href="/reports">Raporty</a>
          <a href="/ngo">NGO PRO</a>
          <a href="/agents">Agenci</a>
          <a href="/strategy">Strategia</a>
          <a href="/scout-legal">SCOUT i LEGAL</a>
          <a href="/operator">OPERATOR</a>
          <a href="/autonomy">Autonomia</a>
          <a href="/learning">LEARNING</a>
          <a href="/briefing">Briefing</a>
          <a href="/onboarding">Onboarding</a>
          <a href="/ai">AI Router</a>
          <a href="/billing">Rozliczenia</a>
          <a href="/settings/security">Bezpieczeństwo</a>
          <a href="/settings/members">Członkowie</a>
          <a href="/settings/privacy">Prywatność</a>
          <a href="/settings/system">System</a>
          <a href="/login">Zaloguj się</a>
          <a href="/register">Załóż konto</a>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">Autonomous Financial Intelligence</p>
        <h1>Zanim problem się pojawi, SALDO już zna rozwiązanie.</h1>
        <p className="lede">
          Cyfrowa inteligencja finansowa przedsiębiorstwa: obserwuje, rozumie,
          przewiduje i działa w granicach udzielonych uprawnień — z dowodami
          dla każdej operacji.
        </p>
      </section>

      <section className="panel" aria-labelledby="status-heading">
        <h2 id="status-heading">SALDO INTELLIGENCE STATUS</h2>
        <IntelligenceStatus />
      </section>

      <ActivationChecklist />

      <section aria-labelledby="plans-heading">
        <h2 id="plans-heading" className="section-title">
          Pakiety PRO
        </h2>
        <div className="plans">
          {PLANS.map((plan) => (
            <article key={plan.id} className="plan">
              <h3>{plan.name}</h3>
              <p className="audience">{plan.audience}</p>
              <p className="price">
                {formatMoney(plan.monthlyNet)}
                <span> netto / miesiąc</span>
              </p>
            </article>
          ))}
        </div>
      </section>

      <section aria-labelledby="modules-heading">
        <h2 id="modules-heading" className="section-title">
          Moduły rdzenia
        </h2>
        <ul className="modules">
          {MODULES.map((mod) => (
            <li key={mod.id}>
              <div>
                <strong>{mod.name}</strong>
                <span>{mod.responsibility}</span>
              </div>
              <span className={`badge badge-${mod.status}`}>
                {mod.status === "foundation"
                  ? "Fundament gotowy"
                  : `Etap ${mod.stage}`}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <footer className="footer">
        SALDO nie obiecuje absolutnej bezbłędności. Projektujemy system tak, aby
        błędy były wykrywane, ograniczane, naprawiane i nie powtarzały się bez
        analizy przyczyny.
      </footer>
    </main>
  );
}

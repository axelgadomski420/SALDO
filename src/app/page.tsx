import { formatMoney } from "@/domain/money";
import { PLANS } from "@/domain/pricing";
import { MODULES } from "@/modules/registry";

/**
 * Foundation dashboard. Until real data sources are connected it shows an
 * honest empty state — never invented balances or forecasts.
 */
export default function HomePage() {
  return (
    <main className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label="Konto">
          <span className="stage">Etap I · Foundation</span>
          <a href="/invoices">Faktury</a>
          <a href="/documents">Dokumenty</a>
          <a href="/integrations/ksef">KSeF</a>
          <a href="/banking">Bankowość</a>
          <a href="/ai">AI Router</a>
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
        <p className="status-empty">
          Brak połączonych źródeł danych. Po podłączeniu KSeF i rachunków
          bankowych zobaczysz tu kondycję firmy, prognozę płynności,
          najbliższe zobowiązania i działania przygotowane przez SALDO.
          Do tego czasu nie pokazujemy żadnych liczb — SALDO nie zgaduje
          finansów Twojej firmy.
        </p>
      </section>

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

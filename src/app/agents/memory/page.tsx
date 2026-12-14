"use client";

import { ph, currentPhraseLocale } from "@/app/i18n-client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

interface Organization {
  id: string;
  legalName: string;
  role: string;
}

interface Experience {
  id: string;
  agentId: string;
  kind: string;
  problem: string;
  action: string;
  outcome: string;
  effectiveness: number | null;
  reliability: number;
  verificationStatus: string;
  createdAt: string;
  verifiedAt: string | null;
}

interface AgentMetrics {
  agentId: string;
  findingsTotal: number;
  acknowledged: number;
  dismissed: number;
  falseInterventionRate: number | null;
  confirmedRate: number | null;
  errorRecurrenceRate: number | null;
  experiencesTotal: number;
  experiencesVerified: number;
}

interface Metrics {
  perAgent: AgentMetrics[];
  forecastCalibration: {
    evaluated: number;
    meanAbsoluteErrorMinor: number | null;
    meanSignedErrorMinor: number | null;
  };
  collectiveLearningGain: {
    withExperiencesRate: number | null;
    withoutExperiencesRate: number | null;
    gain: number | null;
    withExperiencesCount: number;
    withoutExperiencesCount: number;
    smallSample: boolean;
  };
}

const KIND_LABELS: Record<string, string> = {
  get finding_outcome() { return ph("Wynik ustalenia"); },
  get forecast_outcome() { return ph("Kalibracja prognozy"); },
  get match_outcome() { return ph("Dopasowanie transakcji"); },
  get extraction_correction() { return ph("Korekta ekstrakcji"); },
  get tax_outcome() { return ph("Wynik podatkowy"); },
};

const OUTCOME_LABELS: Record<string, string> = {
  get pending() { return ph("Oczekuje na wynik"); },
  get confirmed() { return ph("Potwierdzone"); },
  get refuted() { return ph("Obalone"); },
  get partial() { return ph("Częściowe"); },
};

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

function percent(value: number | null): string {
  return value === null ? ph("brak danych") : `${Math.round(value * 100)}%`;
}

function zl(minor: number | null): string {
  if (minor === null) return ph("brak danych");
  return ph("{0} zł", (minor / 100).toLocaleString(currentPhraseLocale(), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }));
}

export default function AgentMemoryPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [experiences, setExperiences] = useState<Experience[]>([]);
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [kindFilter, setKindFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string, kind: string) => {
    if (!orgId) return;
    const query = kind ? `&kind=${encodeURIComponent(kind)}` : "";
    const [expData, metricsData] = await Promise.all([
      fetchJson<{ experiences: Experience[] }>(
        `/api/agents/experiences?organizationId=${encodeURIComponent(orgId)}${query}`,
      ),
      fetchJson<{ metrics: Metrics }>(
        `/api/agents/metrics?organizationId=${encodeURIComponent(orgId)}`,
      ),
    ]);
    setExperiences(expData.experiences);
    setMetrics(metricsData.metrics);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const data = await fetchJson<{ organizations: Organization[] }>(
          "/api/organizations",
        );
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        const orgId = orgs[0]?.id ?? "";
        setOrganizationId(orgId);
        if (orgId) await load(orgId, "");
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : ph("Brak połączenia z serwerem SALDO."),
        );
      }
    })();
  }, [load]);

  async function evaluateForecasts() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const data = await fetchJson<{ evaluated: number; stillPending: number }>(
        "/api/agents/experiences/evaluate-forecasts",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ organizationId }),
        },
      );
      setNotice(
        ph("Oceniono prognoz: {0}. Nadal oczekuje na horyzont: {1}.", data.evaluated, data.stillPending),
      );
      await load(organizationId, kindFilter);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Ocena nie powiodła się."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/agents">{ph("Agenci")}</Link>
          <Link href="/future">Future</Link>
          <Link href="/briefing">Briefing</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">{ph("SALDO COLLECTIVE LEARNING")}</p>
        <h1>{ph("Pamięć doświadczeń agentów.")}</h1>
        <p className="lede">
          {ph("Agenci wymieniają wyłącznie zweryfikowane doświadczenia: Twoje decyzje o ustaleniach i dopasowaniach, korekty ekstrakcji, kalibrację prognoz i kwoty podatków faktycznie zapłacone. Uczenie zmienia tylko priorytet rekomendacji w jawnych granicach (±15 pkt, zawsze z adnotacją) — nigdy reguł podatkowych, uprawnień ani kodu, a ustaleń krytycznych nie ukrywa ani nie obniża.")}</p>
      </section>

      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="form-ok">{notice}</p> : null}

      {organizations.length > 1 ? (
        <label className="field" style={{ maxWidth: 420, marginBottom: 16 }}>
          <span>{ph("Organizacja")}</span>
          <select
            value={organizationId}
            onChange={(e) => {
              setOrganizationId(e.target.value);
              void load(e.target.value, kindFilter);
            }}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>
                {org.legalName}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <section className="panel">
        <h2>{ph("MIERNIKI SKUTECZNOŚCI")}</h2>
        {!metrics ? (
          <p className="status-empty">{ph("Brak danych — wybierz organizację.")}</p>
        ) : (
          <>
            <ul className="modules">
              {metrics.perAgent.map((agent) => (
                <li key={agent.agentId} style={{ alignItems: "flex-start" }}>
                  <div style={{ display: "grid", gap: 4 }}>
                    <strong>{agent.agentId.toUpperCase()}</strong>
                    <span>
                      {ph("Ustaleń:")}{" "}{agent.findingsTotal} {" "}{ph("(potwierdzone")}{" "}
                      {agent.acknowledged}{ph(", odrzucone")}{" "}{agent.dismissed}{ph(") · fałszywe interwencje:")}{" "}{percent(agent.falseInterventionRate)}{" "}
                      {ph("· trafność:")}{" "}{percent(agent.confirmedRate)}
                    </span>
                    <span>
                      {ph("Powtarzalność błędów:")}{" "}{percent(agent.errorRecurrenceRate)} {" "}{ph("· doświadczeń:")}{" "}{agent.experiencesVerified} {" "}{ph("zweryfikowanych z")}{" "}{agent.experiencesTotal}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
            <p style={{ marginTop: 16 }}>
              {ph("Kalibracja prognoz: ocenionych")}{" "}
              {metrics.forecastCalibration.evaluated}{ph(", średni błąd bezwzględny")}{" "}
              {zl(metrics.forecastCalibration.meanAbsoluteErrorMinor)}{ph(", błąd ze znakiem")}{" "}{zl(metrics.forecastCalibration.meanSignedErrorMinor)}.
            </p>
            <p>
              {ph("Zysk z uczenia zbiorowego: trafność ustaleń z odwołaniem do doświadczeń")}{" "}{percent(metrics.collectiveLearningGain.withExperiencesRate)}{" "}
              ({metrics.collectiveLearningGain.withExperiencesCount}{ph(") vs bez")}{" "}
              {percent(metrics.collectiveLearningGain.withoutExperiencesRate)} (
              {metrics.collectiveLearningGain.withoutExperiencesCount})
              {metrics.collectiveLearningGain.smallSample
                ? ph("— próba zbyt mała, aby wyciągać wnioski.")
                : "."}
            </p>
            <button
              className="button"
              onClick={() => void evaluateForecasts()}
              disabled={busy || !organizationId}
            >
              {busy ? "Oceniam…" : ph("Oceń dojrzałe prognozy")}
            </button>
          </>
        )}
      </section>

      <section className="panel">
        <h2>{ph("DOŚWIADCZENIA (")}{experiences.length})</h2>
        <label className="field" style={{ minWidth: 220, marginBottom: 16 }}>
          <span>{ph("Rodzaj")}</span>
          <select
            value={kindFilter}
            onChange={(e) => {
              setKindFilter(e.target.value);
              void load(organizationId, e.target.value);
            }}
          >
            <option value="">{ph("Wszystkie")}</option>
            {Object.entries(KIND_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {experiences.length === 0 ? (
          <p className="status-empty">
            {ph("Brak doświadczeń. Powstaną automatycznie, gdy potwierdzisz lub odrzucisz ustalenie agenta, rozstrzygniesz dopasowanie transakcji, poprawisz pole ekstrakcji albo oznaczysz obowiązek podatkowy jako wykonany.")}</p>
        ) : (
          <ul className="modules">
            {experiences.map((exp) => (
              <li key={exp.id} style={{ alignItems: "flex-start" }}>
                <div style={{ display: "grid", gap: 4 }}>
                  <strong>
                    [{KIND_LABELS[exp.kind] ?? exp.kind}] {exp.problem}
                  </strong>
                  <span>{exp.action}</span>
                  <span>
                    {exp.agentId} {" "}{ph("· wynik:")}{" "}{OUTCOME_LABELS[exp.outcome] ?? exp.outcome}{" "}
                    {ph("· weryfikacja:")}{" "}
                    {exp.verificationStatus === "verified"
                      ? "zweryfikowane"
                      : "oczekuje"}
                    {exp.effectiveness !== null
                      ? ph("· skuteczność {0}%", Math.round(exp.effectiveness * 100))
                      : ""}{" "}
                    {ph("· wiarygodność")}{" "}{Math.round(exp.reliability * 100)}% ·{" "}
                    {exp.createdAt.slice(0, 10)}
                  </span>
                </div>
                <span className="badge">
                  {OUTCOME_LABELS[exp.outcome] ?? exp.outcome}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

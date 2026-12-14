"use client";

import { ph, currentPhraseLocale } from "@/app/i18n-client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

interface Organization {
  id: string;
  legalName: string;
  role: string;
}

interface Impact {
  cash90Minor: number | null;
  result90Minor: number | null;
  revenue90Minor: number | null;
  marginDeltaPp: number | null;
}

interface Scenario {
  id: string;
  kind: string;
  title: string;
  assumptions: string[];
  impact: Impact;
  variants: { id: string; label: string; impact: Impact }[];
  risks: string[];
  implementationCostMinor: number;
  reversibility: string;
  riskLevel: string;
  confidence: number;
  confidenceNotes: string[];
  amountMinor: number | null;
  redTeam: { verdict: string; counterarguments: string[] };
  score: {
    impact: number;
    safety: number;
    reversibility: number;
    confidence: number;
    total: number;
    explanation: string;
  };
}

interface Guardian {
  verdict: string;
  checks: { id: string; label: string; status: string; detail: string }[];
}

interface Priority {
  rank: number;
  topic: string;
  title: string;
  justification: string;
  severity: string;
  agents: string[];
  score: number;
}

interface Conflict {
  id: string;
  title: string;
  description: string;
  resolution: string;
  agents: string[];
}

interface DecisionPackage {
  id: string;
  topic: string;
  problem: string;
  options: {
    id: string;
    label: string;
    scenarioKind: string | null;
    impact: Impact | null;
    risks: string[];
    score: number | null;
  }[];
  redTeam: { verdict: string; counterarguments: string[] };
  guardian: Guardian;
  ceoRecommendation: string;
  recommendedOptionId: string;
  priorities: Priority[];
  conflicts: Conflict[];
  status: string;
  decisionReason: string | null;
  createdAt: string;
}

const STATUS_LABELS: Record<string, string> = {
  get proposed() { return ph("Do decyzji"); },
  get accepted() { return ph("Zaakceptowany"); },
  get rejected() { return ph("Odrzucony"); },
  get deferred() { return ph("Odroczony"); },
};

function zl(minor: number | null): string {
  if (minor === null) return ph("brak danych");
  return ph("{0} zł", (minor / 100).toLocaleString(currentPhraseLocale(), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }));
}

function signedZl(minor: number | null): string {
  if (minor === null) return ph("brak danych");
  return minor > 0 ? `+${zl(minor)}` : zl(minor);
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

export default function StrategyPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [packages, setPackages] = useState<DecisionPackage[]>([]);
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [unavailable, setUnavailable] = useState<
    { kind: string; reason: string }[]
  >([]);
  const [guardian, setGuardian] = useState<Guardian | null>(null);
  const [priorities, setPriorities] = useState<Priority[]>([]);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  // Simulator parameters (server-side recomputation).
  const [priceIncrease, setPriceIncrease] = useState(5);
  const [churn, setChurn] = useState(5);
  const [costReduction, setCostReduction] = useState(10);
  const [dsoDays, setDsoDays] = useState(7);
  const [bufferMonths, setBufferMonths] = useState(3);

  const loadPackages = useCallback(async (orgId: string) => {
    const data = await fetchJson<{ packages: DecisionPackage[] }>(
      `/api/strategy/packages?organizationId=${encodeURIComponent(orgId)}`,
    );
    setPackages(data.packages);
    const proposed = data.packages.find((p) => p.status === "proposed");
    if (proposed) {
      setPriorities(proposed.priorities ?? []);
      setConflicts(proposed.conflicts ?? []);
    }
  }, []);

  const loadScenarios = useCallback(
    async (orgId: string) => {
      const query = new URLSearchParams({
        organizationId: orgId,
        priceIncreasePercent: String(priceIncrease),
        churnPercent: String(churn),
        costReductionPercent: String(costReduction),
        dsoReductionDays: String(dsoDays),
        bufferMonths: String(bufferMonths),
      });
      const data = await fetchJson<{
        scenarios: Scenario[];
        unavailable: { kind: string; reason: string }[];
        guardian: Guardian;
      }>(`/api/strategy/scenarios?${query.toString()}`);
      setScenarios(data.scenarios);
      setUnavailable(data.unavailable);
      setGuardian(data.guardian);
    },
    [priceIncrease, churn, costReduction, dsoDays, bufferMonths],
  );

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
        if (orgId) {
          await loadPackages(orgId);
          await loadScenarios(orgId);
        }
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : ph("Brak połączenia z serwerem SALDO."),
        );
      }
    })();
    // Initial load only; parameter changes recompute via the button.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function runCeo() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const data = await fetchJson<{
        priorities: Priority[];
        conflicts: Conflict[];
        packages: DecisionPackage[];
        packagesProposed: number;
        guardian: Guardian;
      }>("/api/agents/ceo/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId,
          params: {
            priceIncreasePercent: priceIncrease,
            churnPercent: churn,
            costReductionPercent: costReduction,
            dsoReductionDays: dsoDays,
            bufferMonths,
          },
        }),
      });
      setPriorities(data.priorities);
      setConflicts(data.conflicts);
      setGuardian(data.guardian);
      setNotice(
        ph("Cykl kolektywu zakończony: {0} priorytetów CEO, {1} konfliktów, {2} nowych pakietów decyzyjnych (z {3} przygotowanych; duplikaty pominięto). Weryfikacja GUARDIAN: {4}.", data.priorities.length, data.conflicts.length, data.packages.length, data.packagesProposed, data.guardian.verdict),
      );
      await loadPackages(organizationId);
      await loadScenarios(organizationId);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : ph("Cykl CEO nie powiódł się."),
      );
    } finally {
      setBusy(false);
    }
  }

  async function decide(packageId: string, decision: string) {
    setError(null);
    try {
      await fetchJson(`/api/strategy/packages/${packageId}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId,
          decision,
          reason: reason.trim() || null,
        }),
      });
      setReason("");
      setNotice(
        ph("Decyzja zapisana i dodana do pamięci doświadczeń kolektywu (strategy_outcome)."),
      );
      await loadPackages(organizationId);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : ph("Decyzja nie została zapisana."),
      );
    }
  }

  const proposed = packages.filter((p) => p.status === "proposed");
  const history = packages.filter((p) => p.status !== "proposed");

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/agents">{ph("Agenci")}</Link>
          <Link href="/agents/memory">{ph("Pamięć agentów")}</Link>
          <Link href="/reports">{ph("Raporty")}</Link>
          <Link href="/future">Future</Link>
          <Link href="/briefing">Briefing</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">{ph("SALDO COLLECTIVE · Etap III")}</p>
        <h1>{ph("CEO i STRATEGIST przygotowują decyzje.")}</h1>
        <p className="lede">
          {ph("STRATEGIST symuluje scenariusze na Digital Twin, prognozie i raportach, RED TEAM krytykuje je z danych, GUARDIAN weryfikuje pakiet, a CEO ustala Top 3 priorytety i rekomendację. Agenci niczego nie wykonują finansowo — decyzja i wykonanie należą do Ciebie.")}</p>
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
              void loadPackages(e.target.value);
              void loadScenarios(e.target.value);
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
        <h2>{ph("PRIORYTETY CEO (TOP 3)")}</h2>
        {priorities.length === 0 ? (
          <p className="status-empty">
            {ph("Brak priorytetów — uruchom cykl kolektywu, aby CEO zebrał ustalenia agentów, wykrył konflikty i przygotował pakiety decyzyjne.")}</p>
        ) : (
          <ul className="modules">
            {priorities.map((priority) => (
              <li key={priority.rank} style={{ alignItems: "flex-start" }}>
                <div style={{ display: "grid", gap: 6 }}>
                  <strong>
                    {priority.rank}. {priority.title}
                  </strong>
                  <span>{priority.justification}</span>
                  <span>
                    {ph("Agenci:")}{" "}{priority.agents.map((a) => a.toUpperCase()).join(", ")}{" "}
                    {ph("· ocena CEO")}{" "}{priority.score}
                  </span>
                </div>
                <span className="badge">{priority.severity}</span>
              </li>
            ))}
          </ul>
        )}
        {conflicts.length > 0 ? (
          <>
            <h3 style={{ marginTop: 20 }}>{ph("Konflikty w kolektywie")}</h3>
            <ul className="modules">
              {conflicts.map((conflict) => (
                <li key={conflict.id} style={{ alignItems: "flex-start" }}>
                  <div style={{ display: "grid", gap: 6 }}>
                    <strong>{conflict.title}</strong>
                    <span>{conflict.description}</span>
                    <span>{ph("Rozstrzygnięcie CEO:")}{" "}{conflict.resolution}</span>
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        <div style={{ marginTop: 20 }}>
          <button
            className="button"
            onClick={() => void runCeo()}
            disabled={busy || !organizationId}
          >
            {busy ? ph("Kolektyw pracuje…") : ph("Uruchom cykl CEO")}
          </button>
        </div>
      </section>

      <section className="panel">
        <h2>{ph("PAKIETY DECYZYJNE (")}{proposed.length})</h2>
        {proposed.length === 0 ? (
          <p className="status-empty">
            {ph("Brak pakietów do decyzji. Cykl CEO przygotuje pakiety z opcjami STRATEGIST, krytyką RED TEAM i weryfikacją GUARDIAN.")}</p>
        ) : (
          <>
            <label className="field" style={{ maxWidth: 560, marginBottom: 16 }}>
              <span>{ph("Powód decyzji (opcjonalnie, zasila pamięć doświadczeń)")}</span>
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={ph("np. akceptuję, bo marża spada od dwóch miesięcy")}
              />
            </label>
            <ul className="modules">
              {proposed.map((pkg) => (
                <li key={pkg.id} style={{ alignItems: "flex-start" }}>
                  <div style={{ display: "grid", gap: 8 }}>
                    <strong>Problem: {pkg.problem}</strong>
                    <span>
                      <strong>Opcje:</strong>
                    </span>
                    {pkg.options.map((option) => (
                      <span key={option.id}>
                        {option.id === pkg.recommendedOptionId ? "★ " : "· "}
                        {option.label}
                        {option.impact
                          ? ph("— gotówka 90 dni {0}, wynik {1}", signedZl(option.impact.cash90Minor), signedZl(option.impact.result90Minor))
                          : ""}
                        {option.score !== null ? ` · ocena ${option.score}/100` : ""}
                      </span>
                    ))}
                    <span>
                      {ph("RED TEAM (")}{pkg.redTeam.verdict === "survived" ? ph("przetrwał krytykę") : ph("wymaga ostrożności")}):{" "}
                      {pkg.redTeam.counterarguments.join(" ")}
                    </span>
                    <span>
                      GUARDIAN: {pkg.guardian.verdict} —{" "}
                      {pkg.guardian.checks
                        .map((check) => `${check.label}: ${check.status}`)
                        .join(" · ")}
                    </span>
                    <span>{pkg.ceoRecommendation}</span>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        className="button"
                        onClick={() => void decide(pkg.id, "accepted")}
                      >
                        {ph("Akceptuję rekomendację")}</button>
                      <button
                        className="button"
                        onClick={() => void decide(pkg.id, "rejected")}
                      >
                        {ph("Odrzucam")}</button>
                      <button
                        className="button"
                        onClick={() => void decide(pkg.id, "deferred")}
                      >
                        {ph("Odraczam")}</button>
                    </div>
                  </div>
                  <span className="badge">{STATUS_LABELS[pkg.status]}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="panel">
        <h2>{ph("SYMULATOR SCENARIUSZY (STRATEGIST)")}</h2>
        <div
          style={{
            display: "grid",
            gap: 12,
            gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
            marginBottom: 16,
          }}
        >
          <label className="field">
            <span>{ph("Podwyżka cen:")}{" "}{priceIncrease}%</span>
            <input
              type="range"
              min={0}
              max={30}
              value={priceIncrease}
              onChange={(e) => setPriceIncrease(Number(e.target.value))}
            />
          </label>
          <label className="field">
            <span>{ph("Utrata klientów po podwyżce:")}{" "}{churn}%</span>
            <input
              type="range"
              min={0}
              max={50}
              value={churn}
              onChange={(e) => setChurn(Number(e.target.value))}
            />
          </label>
          <label className="field">
            <span>{ph("Redukcja największej kategorii kosztów:")}{" "}{costReduction}%</span>
            <input
              type="range"
              min={0}
              max={50}
              value={costReduction}
              onChange={(e) => setCostReduction(Number(e.target.value))}
            />
          </label>
          <label className="field">
            <span>{ph("Skrócenie DSO:")}{" "}{dsoDays} dni</span>
            <input
              type="range"
              min={0}
              max={60}
              value={dsoDays}
              onChange={(e) => setDsoDays(Number(e.target.value))}
            />
          </label>
          <label className="field">
            <span>{ph("Bufor gotówki:")}{" "}{bufferMonths} mies.</span>
            <input
              type="range"
              min={0}
              max={12}
              value={bufferMonths}
              onChange={(e) => setBufferMonths(Number(e.target.value))}
            />
          </label>
        </div>
        <button
          className="button"
          onClick={() => void loadScenarios(organizationId)}
          disabled={!organizationId}
        >
          {ph("Przelicz scenariusze (serwer)")}</button>
        {guardian ? (
          <p style={{ marginTop: 16 }}>
            {ph("Weryfikacja GUARDIAN pakietu scenariuszy:")}{" "}<strong>{guardian.verdict}</strong>{" "}
            — {guardian.checks.map((c) => `${c.label}: ${c.status}`).join(" · ")}
          </p>
        ) : null}
        {scenarios.length === 0 ? (
          <p className="status-empty" style={{ marginTop: 16 }}>
            {ph("Brak scenariuszy do policzenia na dostępnych danych.")}</p>
        ) : (
          <ul className="modules" style={{ marginTop: 16 }}>
            {scenarios.map((scenario) => (
              <li key={scenario.id} style={{ alignItems: "flex-start" }}>
                <div style={{ display: "grid", gap: 6 }}>
                  <strong>
                    {scenario.title} {" "}{ph("· ocena")}{" "}{scenario.score.total}/100
                  </strong>
                  <span>
                    {ph("Wpływ 90 dni: gotówka")}{" "}{signedZl(scenario.impact.cash90Minor)}{ph(", wynik")}{" "}{signedZl(scenario.impact.result90Minor)}
                    {scenario.impact.marginDeltaPp !== null
                      ? ph(", marża {0}{1} pp", scenario.impact.marginDeltaPp > 0 ? "+" : "", scenario.impact.marginDeltaPp)
                      : ""}
                    {scenario.amountMinor !== null
                      ? ph("· kwota scenariusza {0}", zl(scenario.amountMinor))
                      : ""}
                  </span>
                  {scenario.variants.map((variant) => (
                    <span key={variant.id}>
                      {ph("Wariant „")}{variant.label}{ph("”: wynik")}{" "}
                      {signedZl(variant.impact.result90Minor)}
                    </span>
                  ))}
                  <span>{ph("Założenia:")}{" "}{scenario.assumptions.join(" ")}</span>
                  <span>
                    Ryzyko: {scenario.riskLevel} {" "}{ph("· odwracalność:")}{" "}
                    {scenario.reversibility} {" "}{ph("· koszt wdrożenia:")}{" "}
                    {zl(scenario.implementationCostMinor)} {" "}{ph("· pewność danych:")}{" "}
                    {Math.round(scenario.confidence * 100)}%
                  </span>
                  <span>
                    {ph("RED TEAM (")}{scenario.redTeam.verdict === "survived" ? ph("przetrwał krytykę") : ph("wymaga ostrożności")}):{" "}
                    {scenario.redTeam.counterarguments.join(" ")}
                  </span>
                  <span>Ranking: {scenario.score.explanation}</span>
                </div>
                <span className="badge badge-foundation">{scenario.kind}</span>
              </li>
            ))}
          </ul>
        )}
        {unavailable.length > 0 ? (
          <p className="status-empty" style={{ marginTop: 16 }}>
            {ph("Niedostępne scenariusze:")}{" "}
            {unavailable.map((u) => `${u.kind} (${u.reason})`).join("; ")}
          </p>
        ) : null}
      </section>

      <section className="panel">
        <h2>{ph("HISTORIA DECYZJI (")}{history.length})</h2>
        {history.length === 0 ? (
          <p className="status-empty">
            {ph("Brak rozstrzygniętych pakietów. Decyzje z powodami zapiszą się tu i w pamięci doświadczeń kolektywu.")}</p>
        ) : (
          <ul className="modules">
            {history.map((pkg) => (
              <li key={pkg.id} style={{ alignItems: "flex-start" }}>
                <div style={{ display: "grid", gap: 6 }}>
                  <strong>{pkg.problem}</strong>
                  <span>{pkg.ceoRecommendation}</span>
                  {pkg.decisionReason ? (
                    <span>{ph("Powód decyzji:")}{" "}{pkg.decisionReason}</span>
                  ) : null}
                  <span>{pkg.createdAt.slice(0, 10)}</span>
                </div>
                <span className="badge">
                  {STATUS_LABELS[pkg.status] ?? pkg.status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

"use client";

import { ph } from "@/app/i18n-client";
import AiBadge from "@/app/AiBadge";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import EmptyState from "../EmptyState";

interface Organization {
  id: string;
  legalName: string;
  role: string;
}

interface AgentInfo {
  id: string;
  name: string;
  responsibility: string;
  tools: string[];
  contract: {
    version: number;
    input: string[];
    output: string[];
    dataScope: string[];
    permissions: string[];
    limits: { maxFindings: number; maxEvidencePerFinding: number };
    timeoutMs: number;
    retry: { maxAttempts: number; backoffMs: number };
    errorPolicy: string;
    canExecute: boolean;
    requiresMandateForExecution: boolean;
  } | null;
}

interface Effectiveness {
  agentId: string;
  open: number;
  acknowledged: number;
  dismissed: number;
  acceptanceRate: number | null;
}

interface Finding {
  id: string;
  agentId: string;
  severity: string;
  title: string;
  description: string;
  evidence: { kind: string; id: string; label: string }[];
  recommendation: string;
  status: string;
  aiExplanation: string | null;
  priority: number;
  priorityNote: string | null;
  experienceRefs: string[];
  createdAt: string;
}

const SEVERITY_LABELS: Record<string, string> = {
  get info() { return ph("Informacja"); },
  get warning() { return ph("Ostrzeżenie"); },
  get critical() { return ph("Krytyczne"); },
};

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

export default function AgentsPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [findings, setFindings] = useState<Finding[]>([]);
  const [effectiveness, setEffectiveness] = useState<Effectiveness[]>([]);
  const [statusFilter, setStatusFilter] = useState("open");
  const [explainWithAi, setExplainWithAi] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string, status: string) => {
    if (!orgId) return;
    const data = await fetchJson<{ agents: AgentInfo[]; findings: Finding[]; effectiveness?: Effectiveness[] }>(
      `/api/agents/findings?organizationId=${encodeURIComponent(orgId)}&status=${status}`,
    );
    setAgents(data.agents);
    setFindings(data.findings);
    setEffectiveness(data.effectiveness ?? []);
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
        if (orgId) await load(orgId, "open");
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : ph("Brak połączenia z serwerem SALDO."),
        );
      }
    })();
  }, [load]);

  async function runAgents() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const data = await fetchJson<{
        runs: {
          agentId: string;
          status: string;
          findingsCount: number;
          newFindingsCount: number;
          error: string | null;
        }[];
      }>("/api/agents/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, explainWithAi }),
      });
      const summary = data.runs
        .map(
          (run) =>
            `${run.agentId}: ${run.status === "completed" ? ph("{0} nowych z {1} ustaleń", run.newFindingsCount, run.findingsCount) : ph("błąd — {0}", run.error)}`,
        )
        .join("; ");
      setNotice(ph("Agenci zakończyli analizę. {0}", summary));
      await load(organizationId, statusFilter);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Uruchomienie nie powiodło się."));
    } finally {
      setBusy(false);
    }
  }

  async function decide(findingId: string, status: string) {
    setError(null);
    try {
      await fetchJson("/api/agents/findings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, findingId, status }),
      });
      await load(organizationId, statusFilter);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Operacja nie powiodła się."));
    }
  }

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/future">Future</Link>
          <Link href="/taxes">{ph("Podatki")}</Link>
          <Link href="/banking">{ph("Bankowość")}</Link>
          <Link href="/invoices">{ph("Faktury")}</Link>
          <Link href="/agents/memory">{ph("Pamięć agentów")}</Link>
          <Link href="/strategy">{ph("Strategia CEO")}</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">{ph("SALDO BRAIN · Etap C")}</p>
        <h1>{ph("Kolektyw 21 agentów z kontraktami.")}</h1>
        <p className="lede">
          {ph("CFO, FUTURE, TAX, GUARDIAN i ACCOUNTANT analizują Digital Twin, Tax Engine i księgi regułami deterministycznymi i zgłaszają ustalenia z dowodami. Nie wykonują operacji finansowych — decyzja zawsze należy do Ciebie.")}</p>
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
              void load(e.target.value, statusFilter);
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
        <h2>{ph("AGENCI")}</h2>
        <ul className="modules">
          {agents.map((agent) => (
            <li key={agent.id}>
              <div>
                <strong>{agent.name}</strong>
                <span>
                  {agent.responsibility} {" "}{ph("· narzędzia:")}{" "}{agent.tools.join(", ")}
                </span>
                {agent.contract ? (
                  <span>
                    {ph("Kontrakt v{0}: wejście {1}; zakres {2}; uprawnienia {3}; limit {4} ustaleń; timeout {5} ms; retry {6}; wykonanie {7}.",
                      agent.contract.version,
                      agent.contract.input.join(", "),
                      agent.contract.dataScope.join(", "),
                      agent.contract.permissions.join(", "),
                      agent.contract.limits.maxFindings,
                      agent.contract.timeoutMs,
                      agent.contract.retry.maxAttempts,
                      agent.contract.canExecute ? ph("tylko OPERATOR za mandatem PCAFE") : ph("brak — analiza i rekomendacje"))}
                  </span>
                ) : null}
                {(() => {
                  const eff = effectiveness.find((e) => e.agentId === agent.id);
                  return eff ? (
                    <span>
                      {ph("Skuteczność: otwarte {0}, potwierdzone {1}, odrzucone {2}, akceptacja {3}.",
                        eff.open, eff.acknowledged, eff.dismissed,
                        eff.acceptanceRate === null ? ph("brak decyzji") : `${eff.acceptanceRate}%`)}
                    </span>
                  ) : null;
                })()}
              </div>
              <span className="badge badge-foundation">{ph("regułowy")}</span>
            </li>
          ))}
        </ul>
        <div style={{ display: "flex", gap: 16, alignItems: "center", marginTop: 20, flexWrap: "wrap" }}>
          <button className="button" onClick={() => void runAgents()} disabled={busy || !organizationId}>
            {busy ? ph("Agenci analizują…") : ph("Uruchom agentów")}
          </button>
          <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
            <input
              type="checkbox"
              checked={explainWithAi}
              onChange={(e) => setExplainWithAi(e.target.checked)}
            />
            {ph("Wyjaśnienia AI (tylko agregaty, niezweryfikowane)")}</label>
          <label className="field" style={{ minWidth: 180 }}>
            <span>{ph("Status ustaleń")}</span>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                void load(organizationId, e.target.value);
              }}
            >
              <option value="open">{ph("Otwarte")}</option>
              <option value="acknowledged">{ph("Potwierdzone")}</option>
              <option value="dismissed">{ph("Odrzucone")}</option>
            </select>
          </label>
        </div>
      </section>

      <section className="panel">
        <h2>{ph("USTALENIA (")}{findings.length})</h2>
        {findings.length === 0 ? (
          <EmptyState
            title={ph("Brak ustaleń o tym statusie")}
            description={ph("Uruchom agentów przyciskiem powyżej, aby przeanalizowali bieżący Digital Twin. Jeśli organizacja nie ma jeszcze danych, agenci uczciwie zgłoszą braki zamiast wniosków — zacznij od onboardingu.")}
            actionHref="/onboarding?step=activation"
            actionLabel={ph("Pierwszy przebieg agentów w onboardingu")}
            secondaryHref="/onboarding?step=data"
            secondaryLabel={ph("Dodaj dane startowe")}
          />
        ) : (
          <ul className="modules">
            {findings.map((finding) => (
              <li key={finding.id} style={{ alignItems: "flex-start" }}>
                <div style={{ display: "grid", gap: 6 }}>
                  <strong>
                    [{SEVERITY_LABELS[finding.severity] ?? finding.severity}]{" "}
                    {finding.title}
                  </strong>
                  <span>{finding.description}</span>
                  <span>Rekomendacja: {finding.recommendation}</span>
                  {finding.evidence.length > 0 ? (
                    <span>
                      Dowody:{" "}
                      {finding.evidence.map((e) => e.label).join(" · ")}
                    </span>
                  ) : null}
                  {finding.priorityNote ? (
                    <span>
                      {finding.priorityNote} (priorytet {finding.priority}{ph(", doświadczeń:")}{" "}{finding.experienceRefs.length})
                    </span>
                  ) : null}
                  {finding.aiExplanation ? (
                    <span>
                      {ph("Wyjaśnienie AI (niezweryfikowane):")}{" "}{finding.aiExplanation}
                      <AiBadge />
                    </span>
                  ) : null}
                  <span>
                    {finding.agentId} · {finding.createdAt.slice(0, 10)}
                  </span>
                </div>
                {finding.status === "open" ? (
                  <div style={{ display: "flex", gap: 8, flex: "none" }}>
                    <button
                      className="button"
                      onClick={() => void decide(finding.id, "acknowledged")}
                    >
                      {ph("Potwierdź")}</button>
                    <button
                      className="button"
                      onClick={() => void decide(finding.id, "dismissed")}
                    >
                      {ph("Odrzuć")}</button>
                  </div>
                ) : (
                  <span className="badge">{finding.status}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

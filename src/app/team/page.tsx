"use client";

import { ph } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";
import Skeleton from "@/app/Skeleton";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface FindingView { title: string; severity: string; status: string; createdAt: string }
interface AgentView {
  id: string; name: string; responsibility: string; tools: string[];
  weekFindings: number; weekOpen: number; weekCritical: number;
  weekRuns: number; lastRunAt: string | null; lastRunStatus: string | null;
  latestFindings: FindingView[]; hasActivity: boolean;
}
interface Showcase {
  organization: { id: string; legalName: string; kind: string };
  mode: string;
  weekStart: string;
  agents: AgentView[];
  totals: { findings: number; open: number; critical: number; runs: number; activeAgents: number };
  verifications: {
    redTeamChecked: number; redTeamDiscrepancies: number;
    decisionPackages: number; guardianBlocks: number; guardianWarnings: number;
  };
}
interface ShowLink {
  id: string; expiresAt: string; revokedAt: string | null;
  createdAt: string; active: boolean;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}

function severityLabel(severity: string): string {
  switch (severity) {
    case "critical": return ph("krytyczne");
    case "warning": return ph("ostrzeżenie");
    default: return ph("informacja");
  }
}

export default function TeamPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [mode, setMode] = useState<"internal" | "presentation">("internal");
  const [data, setData] = useState<Showcase | null>(null);
  const [links, setLinks] = useState<ShowLink[]>([]);
  const [newToken, setNewToken] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string, viewMode: "internal" | "presentation") => {
    setData(
      await fetchJson<Showcase>(
        `/api/team?organizationId=${orgId}&mode=${viewMode}`,
      ),
    );
    const linkData = await fetchJson<{ links: ShowLink[] }>("/api/team", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId: orgId, action: "list-links" }),
    }).catch(() => ({ links: [] as ShowLink[] }));
    setLinks(linkData.links);
  }, []);

  useEffect(() => {
    fetchJson<{ organizations: Organization[] }>("/api/organizations")
      .then(async (result) => {
        setOrganizations(result.organizations);
        const first = result.organizations[0];
        if (first) {
          setOrganizationId(first.id);
          await load(first.id, "internal");
        }
      })
      .catch((e: Error) => setError(e.message));
  }, [load]);

  async function changeOrg(orgId: string) {
    setOrganizationId(orgId);
    setNewToken("");
    setError("");
    try {
      await load(orgId, mode);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function changeMode(next: "internal" | "presentation") {
    setMode(next);
    setError("");
    try {
      await load(organizationId, next);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function createLink() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const created = await fetchJson<{ token: string }>("/api/team", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, action: "create-link" }),
      });
      setNewToken(created.token);
      setNotice(ph("Utworzono link pokazu. Skopiuj go teraz — token jest pokazywany tylko raz."));
      await load(organizationId, mode);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revokeLink(linkId: string) {
    setBusy(true);
    setError("");
    try {
      const result = await fetchJson<{ links: ShowLink[] }>("/api/team", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, action: "revoke-link", linkId }),
      });
      setLinks(result.links);
      setNotice(ph("Link pokazu został odwołany."));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main id="main" className="page-stack">
      <header>
        <h1>{ph("Zespół SALDO")}</h1>
        <p>
          {ph("Księgowa na agentach: 21 agentów kolektywu na prawdziwych danych Twojej organizacji — co każdy pilnuje, co znalazł w tym tygodniu i co proponuje. Brak aktywności to jawny stan, nie wymyślona liczba.")}
        </p>
        <HelpLink taskId="team-showcase" />
      </header>

      {error ? <p role="alert" className="error">{error}</p> : null}
      {notice ? <p role="status" className="notice">{notice}</p> : null}

      <section aria-label={ph("Wybór organizacji i trybu")}>
        <div className="field">
          <label htmlFor="team-org">{ph("Organizacja")}</label>
          <select
            id="team-org"
            value={organizationId}
            onChange={(e) => void changeOrg(e.target.value)}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>{org.legalName}</option>
            ))}
          </select>
        </div>
        <div className="field" role="group" aria-label={ph("Tryb widoku")}>
          <button
            type="button"
            className="btn"
            aria-pressed={mode === "internal"}
            onClick={() => void changeMode("internal")}
          >
            {ph("Widok wewnętrzny")}
          </button>
          <button
            type="button"
            className="btn"
            aria-pressed={mode === "presentation"}
            onClick={() => void changeMode("presentation")}
          >
            {ph("Tryb pokazu dla klienta")}
          </button>
        </div>
        {mode === "presentation" ? (
          <p>
            {ph("Tryb pokazu maskuje kwoty w tekstach ustaleń i pokazuje wyłącznie dane tej organizacji — bezpieczny na spotkaniu z klientem.")}
          </p>
        ) : null}
      </section>

      {!data ? (
        <Skeleton rows={6} />
      ) : (
        <>
          <section aria-label={ph("Podsumowanie tygodnia")}>
            <h2>{ph("Ten tydzień od {0}", data.weekStart)}</h2>
            <div className="team-stats" role="list">
              <p>
                {ph("Aktywni agenci: {0} z 21", data.totals.activeAgents)}
              </p>
              <p>
                {ph("Ustalenia: {0} (otwarte: {1}, krytyczne: {2})",
                  data.totals.findings, data.totals.open, data.totals.critical)}
              </p>
              <p>{ph("Przebiegi agentów: {0}", data.totals.runs)}</p>
              <p>
                {ph("RED TEAM sprawdził w tym tygodniu: {0} (rozbieżności: {1})",
                  data.verifications.redTeamChecked, data.verifications.redTeamDiscrepancies)}
              </p>
              <p>
                {ph("Pakiety decyzyjne: {0} (blokady GUARDIAN: {1}, ostrzeżenia: {2})",
                  data.verifications.decisionPackages,
                  data.verifications.guardianBlocks,
                  data.verifications.guardianWarnings)}
              </p>
            </div>
            {data.totals.findings === 0 && data.totals.runs === 0 ? (
              <p className="team-zero">
                {ph("Brak zdarzeń w tym tygodniu — kolektyw nie zgłosił jeszcze żadnych ustaleń ani przebiegów dla tej organizacji.")}
              </p>
            ) : null}
          </section>

          <section aria-label={ph("Agenci kolektywu")}>
            <div className="team-grid">
              {data.agents.map((agent) => (
                <article key={agent.id} className="team-card">
                  <h3>{agent.name}</h3>
                  <p className="team-role">{agent.responsibility}</p>
                  {agent.hasActivity ? (
                    <>
                      <div className="team-stats">
                        <span>{ph("Ustalenia: {0}", agent.weekFindings)}</span>
                        <span>{ph("Otwarte: {0}", agent.weekOpen)}</span>
                        <span>{ph("Krytyczne: {0}", agent.weekCritical)}</span>
                        <span>{ph("Przebiegi: {0}", agent.weekRuns)}</span>
                      </div>
                      {agent.latestFindings.length > 0 ? (
                        <ul className="list-rows">
                          {agent.latestFindings.map((finding, index) => (
                            <li key={`${agent.id}-${index}`}>
                              <strong>{finding.title}</strong>
                              <br />
                              <span>
                                {severityLabel(finding.severity)}
                                {" · "}
                                {finding.status}
                                {" · "}
                                {finding.createdAt.slice(0, 10)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </>
                  ) : (
                    <p className="team-zero">
                      {ph("Brak zdarzeń w tym tygodniu")}
                    </p>
                  )}
                  {agent.lastRunAt ? (
                    <p className="team-role">
                      {ph("Ostatni przebieg: {0} ({1})",
                        agent.lastRunAt.slice(0, 10), agent.lastRunStatus ?? "")}
                    </p>
                  ) : null}
                </article>
              ))}
            </div>
          </section>

          <section aria-label={ph("Link pokazu dla klienta")}>
            <h2>{ph("Link pokazu dla klienta")}</h2>
            <p>
              {ph("Link tylko do odczytu otwiera ten sam ekran w trybie pokazu, wyłącznie dla tej organizacji. Wygasa po 7 dniach; możesz go odwołać w każdej chwili.")}
            </p>
            <button
              type="button"
              className="btn"
              disabled={busy || !organizationId}
              onClick={() => void createLink()}
            >
              {ph("Utwórz link pokazu")}
            </button>
            {newToken ? (
              <p>
                <code>{`/team/view?token=${newToken}`}</code>
              </p>
            ) : null}
            {links.length > 0 ? (
              <ul className="list-rows">
                {links.map((link) => (
                  <li key={link.id}>
                    <span>
                      {ph("Wygasa: {0}", link.expiresAt.slice(0, 10))}
                      {" · "}
                      {link.active ? ph("aktywny") : ph("nieaktywny")}
                    </span>
                    {link.active ? (
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        onClick={() => void revokeLink(link.id)}
                      >
                        {ph("Odwołaj link")}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            <p>
              <Link href="/agents">{ph("Szczegóły techniczne agentów i przebiegów")}</Link>
            </p>
          </section>
        </>
      )}
    </main>
  );
}

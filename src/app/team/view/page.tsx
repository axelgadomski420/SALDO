"use client";

import { ph } from "@/app/i18n-client";
import Skeleton from "@/app/Skeleton";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

interface FindingView { title: string; severity: string; status: string; createdAt: string }
interface AgentView {
  id: string; name: string; responsibility: string;
  weekFindings: number; weekOpen: number; weekCritical: number;
  weekRuns: number; latestFindings: FindingView[]; hasActivity: boolean;
}
interface Showcase {
  organization: { legalName: string };
  weekStart: string;
  agents: AgentView[];
  totals: { findings: number; open: number; critical: number; runs: number; activeAgents: number };
  verifications: {
    redTeamChecked: number; redTeamDiscrepancies: number;
    decisionPackages: number; guardianBlocks: number; guardianWarnings: number;
  };
}

function severityLabel(severity: string): string {
  switch (severity) {
    case "critical": return ph("krytyczne");
    case "warning": return ph("ostrzeżenie");
    default: return ph("informacja");
  }
}

function TeamViewInner() {
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const [data, setData] = useState<Showcase | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!token) {
      setError(ph("Link pokazu jest nieważny, wygasł albo został odwołany."));
      return;
    }
    fetch(`/api/team?token=${encodeURIComponent(token)}`)
      .then(async (response) => {
        const payload = (await response.json().catch(() => ({}))) as Showcase & { error?: string };
        if (!response.ok) {
          throw new Error(payload.error ?? `HTTP ${response.status}`);
        }
        setData(payload);
      })
      .catch((e: Error) => setError(e.message));
  }, [token]);

  return (
    <main id="main" className="page-stack">
      <header>
        <h1>{ph("Zespół SALDO")}</h1>
        <p>
          {ph("Tak pracuje księgowa na agentach: kolektyw 21 agentów pilnuje finansów tej organizacji przez cały tydzień. Widok prezentacyjny — kwoty w tekstach są zamaskowane.")}
        </p>
      </header>
      {error ? <p role="alert" className="error">{error}</p> : null}
      {!data && !error ? <Skeleton rows={6} /> : null}
      {data ? (
        <>
          <section aria-label={ph("Podsumowanie tygodnia")}>
            <h2>{ph("{0} — tydzień od {1}", data.organization.legalName, data.weekStart)}</h2>
            <p>
              {ph("Aktywni agenci: {0} z 21", data.totals.activeAgents)}
              {" · "}
              {ph("Ustalenia: {0} (otwarte: {1}, krytyczne: {2})",
                data.totals.findings, data.totals.open, data.totals.critical)}
              {" · "}
              {ph("Przebiegi agentów: {0}", data.totals.runs)}
            </p>
            <p>
              {ph("RED TEAM sprawdził w tym tygodniu: {0} (rozbieżności: {1})",
                data.verifications.redTeamChecked, data.verifications.redTeamDiscrepancies)}
              {" · "}
              {ph("Pakiety decyzyjne: {0} (blokady GUARDIAN: {1}, ostrzeżenia: {2})",
                data.verifications.decisionPackages,
                data.verifications.guardianBlocks,
                data.verifications.guardianWarnings)}
            </p>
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
                    <p className="team-zero">{ph("Brak zdarzeń w tym tygodniu")}</p>
                  )}
                </article>
              ))}
            </div>
          </section>
        </>
      ) : null}
    </main>
  );
}

export default function TeamViewPage() {
  return (
    <Suspense fallback={<Skeleton rows={6} />}>
      <TeamViewInner />
    </Suspense>
  );
}

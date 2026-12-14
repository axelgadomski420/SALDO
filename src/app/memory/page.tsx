"use client";

import { ph } from "@/app/i18n-client";
import { useCallback, useEffect, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface RecordItem {
  id: string; memoryType: string; classification: string; topic: string;
  content: string; sourceType: string; sourceReference: string;
  confidence: number; verificationStatus: string; importance: number;
  validFrom: string | null; validUntil: string | null; status: string;
  supersededBy: string | null; seedKey: string | null;
}
interface Proposal {
  id: string; title: string; problem: string; proposal: string;
  scope: string; stage: string; cycle_step: string; test_result: string;
}
interface MemoryData {
  records: RecordItem[];
  conflicts: { topic: string; recordIds: string[]; contents: string[] }[];
  stale: string[];
  unverified: string[];
  currentDecisions: RecordItem[];
  proposals: Proposal[];
  quality: { score: number | null; components: Record<string, number | null> };
  searchNotePl: string;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

const NEXT_STAGE: Record<string, string> = {
  propose: "review", review: "test", test: "approve", approve: "deploy",
  deploy: "monitor", monitor: "done",
};

export default function MemoryPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [data, setData] = useState<MemoryData | null>(null);
  const [query, setQuery] = useState("");
  const [topic, setTopic] = useState("");
  const [content, setContent] = useState("");
  const [proposalTitle, setProposalTitle] = useState("");
  const [proposalProblem, setProposalProblem] = useState("");
  const [proposalText, setProposalText] = useState("");
  const [testResult, setTestResult] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string, q = "") => {
    const result = await fetchJson<MemoryData>(
      `/api/memory?organizationId=${orgId}&q=${encodeURIComponent(q)}`,
    );
    setData(result);
  }, []);

  useEffect(() => {
    fetchJson<{ organizations: Organization[] }>("/api/organizations")
      .then(async (result) => {
        setOrganizations(result.organizations);
        const first = result.organizations[0];
        if (first) {
          setOrganizationId(first.id);
          await load(first.id);
        }
      })
      .catch((e: Error) => setError(e.message));
  }, [load]);

  async function act(body: Record<string, unknown>, okMessage: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      await fetchJson("/api/memory", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      setNotice(okMessage);
      await load(organizationId, query);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Pamięć i uczenie")}>
          <a href="/">{ph("Pulpit")}</a>
          <a href="/learning">{ph("Uczenie agentów")}</a>
          <a href="/cases">{ph("Moje sprawy")}</a>
        </nav>
      </header>

      <section className="panel">
        <p className="eyebrow">{ph("SALDO MEMORY · EXPERIENCE ENGINE")}</p>
        <h1>{ph("Pamięć i uczenie")}</h1>
        <p>
          {ph("Co SALDO pamięta, jakie decyzje uznaje za aktualne, czego się nauczyło i które informacje są niezweryfikowane albo nieaktualne. Historia decyzji nie jest kasowana — zastąpione decyzje zostają czytelne.")}
        </p>
        {data ? <p>{data.searchNotePl}</p> : null}
        <label>
          {ph("Organizacja")}
          <select
            value={organizationId}
            onChange={async (e) => {
              setOrganizationId(e.target.value);
              await load(e.target.value, query).catch((err: Error) => setError(err.message));
            }}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>{org.legalName}</option>
            ))}
          </select>
        </label>
        <label>
          {ph("Szukaj w pamięci")}
          <input value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <button
          type="button"
          disabled={busy || !organizationId}
          onClick={() => load(organizationId, query).catch((e: Error) => setError(e.message))}
        >
          {ph("Szukaj")}
        </button>
        {error ? <p role="alert">{error}</p> : null}
        {notice ? <p role="status">{notice}</p> : null}
      </section>

      {data ? (
        <>
          <section className="panel" aria-labelledby="quality-heading">
            <h2 id="quality-heading">{ph("Jakość uczenia")}</h2>
            <p>
              {ph("Learning Quality Score")}:{" "}
              <strong>{data.quality.score == null ? ph("brak danych do oceny") : `${data.quality.score}/100`}</strong>
            </p>
            <ul>
              {Object.entries(data.quality.components).map(([key, value]) => (
                <li key={key}>{key}: {value == null ? ph("brak danych") : value}</li>
              ))}
            </ul>
            <p>
              {ph("Konflikty")}: {data.conflicts.length} · {ph("Nieaktualne")}: {data.stale.length} · {ph("Niezweryfikowane")}: {data.unverified.length}
            </p>
            {data.conflicts.map((conflict) => (
              <div key={conflict.topic} role="alert">
                <strong>{ph("Konflikt decyzji")}: {conflict.topic}</strong>
                <ul>
                  {conflict.contents.map((text) => <li key={text}>{text}</li>)}
                </ul>
              </div>
            ))}
          </section>

          <section className="panel" aria-labelledby="decisions-heading">
            <h2 id="decisions-heading">{ph("Aktualne decyzje")}</h2>
            <ul>
              {data.currentDecisions.map((record) => (
                <li key={record.id}>
                  <strong>{record.topic}</strong> ({record.classification}): {record.content}
                  <br />
                  <small>{record.sourceType} · {record.sourceReference} · {ph("pewność")} {record.confidence}%</small>
                </li>
              ))}
            </ul>
          </section>

          <section className="panel" aria-labelledby="records-heading">
            <h2 id="records-heading">{ph("Rekordy pamięci")}</h2>
            <ul>
              {data.records.map((record) => (
                <li key={record.id}>
                  <strong>{record.topic}</strong> [{record.memoryType} · {record.classification} · {record.status} · {record.verificationStatus}]
                  <br />{record.content}
                  <br />
                  <small>
                    {record.sourceType} · {record.sourceReference}
                    {record.validFrom ? ` · ${ph("od")} ${record.validFrom}` : ""}
                    {record.validUntil ? ` · ${ph("do")} ${record.validUntil}` : ""}
                  </small>
                  {!record.seedKey && record.status === "active" ? (
                    <>
                      {" "}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => act(
                          { action: "update", updateAction: "verify", id: record.id, verificationStatus: "verified" },
                          ph("Oznaczono jako zweryfikowane."),
                        )}
                      >
                        {ph("Oznacz jako zweryfikowane")}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => act(
                          { action: "update", updateAction: "archive", id: record.id },
                          ph("Zarchiwizowano rekord."),
                        )}
                      >
                        {ph("Archiwizuj")}
                      </button>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
            <h3>{ph("Dodaj rekord pamięci")}</h3>
            <label>
              {ph("Temat")}
              <input value={topic} onChange={(e) => setTopic(e.target.value)} />
            </label>
            <label>
              {ph("Treść (bez sekretów i haseł)")}
              <textarea value={content} onChange={(e) => setContent(e.target.value)} />
            </label>
            <button
              type="button"
              disabled={busy || !topic.trim() || !content.trim()}
              onClick={() => act(
                {
                  action: "create", memoryType: "feedback",
                  classification: "PREFERENCE", topic, content,
                  sourceType: "user", sourceReference: "memory-panel",
                  confidence: 80, verificationStatus: "unverified",
                  importance: 3,
                },
                ph("Zapisano rekord pamięci jako niezweryfikowany."),
              )}
            >
              {ph("Zapisz w pamięci")}
            </button>
          </section>

          <section className="panel" aria-labelledby="proposals-heading">
            <h2 id="proposals-heading">{ph("Propozycje usprawnień")}</h2>
            <p>{ph("Cykl: PROPOSE → REVIEW → TEST → APPROVE → DEPLOY → MONITOR → ROLLBACK. Zatwierdzenie wymaga wyniku testu; zakresy chronione nie przechodzą zatwierdzenia.")}</p>
            <ul>
              {data.proposals.map((proposal) => (
                <li key={proposal.id}>
                  <strong>{proposal.title}</strong> [{proposal.stage} · {proposal.scope}]
                  <br />{proposal.problem}
                  <br />{proposal.proposal}
                  {proposal.test_result ? <><br /><small>{ph("Wynik testu")}: {proposal.test_result}</small></> : null}
                  {NEXT_STAGE[proposal.stage] ? (
                    <>
                      {" "}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => act(
                          {
                            action: "proposal-transition", id: proposal.id,
                            stage: NEXT_STAGE[proposal.stage],
                            testResult: proposal.stage === "test" ? testResult : "",
                          },
                          ph("Przesunięto propozycję do kolejnego etapu."),
                        )}
                      >
                        {ph("Kolejny etap")}: {NEXT_STAGE[proposal.stage]}
                      </button>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
            <label>
              {ph("Wynik testu (wymagany przed zatwierdzeniem)")}
              <input value={testResult} onChange={(e) => setTestResult(e.target.value)} />
            </label>
            <h3>{ph("Nowa propozycja")}</h3>
            <label>
              {ph("Tytuł propozycji")}
              <input value={proposalTitle} onChange={(e) => setProposalTitle(e.target.value)} />
            </label>
            <label>
              {ph("Problem")}
              <textarea value={proposalProblem} onChange={(e) => setProposalProblem(e.target.value)} />
            </label>
            <label>
              {ph("Proponowane rozwiązanie")}
              <textarea value={proposalText} onChange={(e) => setProposalText(e.target.value)} />
            </label>
            <button
              type="button"
              disabled={busy || !proposalTitle.trim() || !proposalProblem.trim() || !proposalText.trim()}
              onClick={() => act(
                {
                  action: "proposal-create", title: proposalTitle,
                  problem: proposalProblem, proposal: proposalText,
                  scope: "process",
                },
                ph("Utworzono propozycję uczenia."),
              )}
            >
              {ph("Utwórz propozycję")}
            </button>
          </section>
        </>
      ) : (
        <section className="panel"><p>{ph("Wczytywanie pamięci…")}</p></section>
      )}
    </main>
  );
}

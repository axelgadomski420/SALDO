"use client";

import { ph } from "@/app/i18n-client";
import { useCallback, useEffect, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface Impact { profile: string; matchedTerms: string[]; rationale: string }
interface Act {
  id: string; eli: string | null; displayAddress: string | null;
  title: string; stage: string; stageLabel: string; sourceName: string;
  sourceUrl: string; announcementDate: string | null;
  entryIntoForceDate: string | null; impacts: Impact[];
  transitionalNotes: string | null;
}
interface LegalTask {
  id: string; title: string; dueDate: string; status: string;
  thresholdDays: number | null;
}
interface LegalData {
  disclaimer: string; profile: string; acts: Act[]; tasks: LegalTask[];
  briefing: {
    drafts: number; publishedNotInForce: number; inForce: number;
    affectingProfile: number; openTasks: number;
    nextEntryIntoForce: string | null;
  };
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

export default function LegalIntelligencePage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [data, setData] = useState<LegalData | null>(null);
  const [identifier, setIdentifier] = useState("");
  const [form, setForm] = useState({
    title: "", description: "", stage: "draft", sourceName: "RCL",
    sourceUrl: "", entryIntoForceDate: "",
  });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string) => {
    setData(await fetchJson<LegalData>(
      `/api/legal-intelligence?organizationId=${encodeURIComponent(orgId)}`,
    ));
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const result = await fetchJson<{ organizations: Organization[] }>(
          "/api/organizations",
        );
        const orgs = result.organizations ?? [];
        setOrganizations(orgs);
        const orgId = orgs[0]?.id ?? "";
        setOrganizationId(orgId);
        if (orgId) await load(orgId);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : ph("Brak połączenia z serwerem SALDO."));
      }
    })();
  }, [load]);

  async function act(body: Record<string, unknown>, done: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      await fetchJson("/api/legal-intelligence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      setNotice(done);
      await load(organizationId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Żądanie nie powiodło się."));
    } finally { setBusy(false); }
  }

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Prawo i zmiany prawne")}>
          <a href="/">{ph("Start")}</a>
          <a href="/scout-legal">{ph("SCOUT i LEGAL")}</a>
          <a href="/identity">{ph("Tożsamość i reprezentacja")}</a>
        </nav>
      </header>

      <section className="panel">
        <h1>{ph("LEGAL INTELLIGENCE — zmiany prawa")}</h1>
        <p>
          {ph("Rejestr aktów z ELI API Sejmu (ISAP) i ręcznych źródeł MF/ZUS/RCL. Projekt ustawy nigdy nie jest pokazywany jako obowiązujące prawo; wpływ na profil wynika z reguł słów kluczowych z dowodami.")}
        </p>
        <label>
          {ph("Organizacja")}
          <select
            value={organizationId}
            onChange={(event) => {
              setOrganizationId(event.target.value);
              void load(event.target.value).catch((caught) =>
                setError(caught instanceof Error ? caught.message : String(caught)),
              );
            }}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>{org.legalName}</option>
            ))}
          </select>
        </label>
        {error ? <p role="alert">{error}</p> : null}
        {notice ? <p role="status">{notice}</p> : null}
        {data ? (
          <p>
            {ph("Profil: {0}. Projekty: {1}, opublikowane przed wejściem w życie: {2}, obowiązujące: {3}, wpływające na profil: {4}, otwarte zadania: {5}.",
              data.profile, data.briefing.drafts,
              data.briefing.publishedNotInForce, data.briefing.inForce,
              data.briefing.affectingProfile, data.briefing.openTasks)}
            {data.briefing.nextEntryIntoForce
              ? ` ${ph("Najbliższe wejście w życie: {0}.", data.briefing.nextEntryIntoForce)}`
              : ""}
          </p>
        ) : null}
        {data ? <p><small>{data.disclaimer}</small></p> : null}
      </section>

      <section className="panel">
        <h2>{ph("Pobierz akt z ELI API Sejmu")}</h2>
        <label>
          {ph("Identyfikator ELI albo adres publikacyjny")}
          <input
            value={identifier}
            onChange={(event) => setIdentifier(event.target.value)}
            placeholder="DU/2024/123"
          />
        </label>
        <button
          type="button" disabled={busy || !identifier.trim()}
          onClick={() => void act(
            { action: "fetch-eli", identifier },
            ph("Pobrano metadane aktu z ELI API i sklasyfikowano wpływ na profile."),
          )}
        >
          {ph("Pobierz z ELI")}
        </button>
      </section>

      <section className="panel">
        <h2>{ph("Dodaj zmianę ręcznie (MF / ZUS / RCL)")}</h2>
        <label>{ph("Tytuł")}
          <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        </label>
        <label>{ph("Opis")}
          <textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </label>
        <label>{ph("Etap legislacyjny")}
          <select value={form.stage} onChange={(e) => setForm({ ...form, stage: e.target.value })}>
            <option value="draft">{ph("projekt — nie jest obowiązującym prawem")}</option>
            <option value="published-not-in-force">{ph("opublikowany, jeszcze nie obowiązuje")}</option>
            <option value="in-force">{ph("obowiązuje")}</option>
            <option value="repealed">{ph("uchylony / wygasł")}</option>
          </select>
        </label>
        <label>{ph("Nazwa źródła")}
          <input value={form.sourceName} onChange={(e) => setForm({ ...form, sourceName: e.target.value })} />
        </label>
        <label>{ph("Adres źródła (https)")}
          <input value={form.sourceUrl} onChange={(e) => setForm({ ...form, sourceUrl: e.target.value })} placeholder="https://legislacja.rcl.gov.pl/…" />
        </label>
        <label>{ph("Data wejścia w życie")}
          <input type="date" value={form.entryIntoForceDate}
            onChange={(e) => setForm({ ...form, entryIntoForceDate: e.target.value })} />
        </label>
        <button
          type="button" disabled={busy}
          onClick={() => void act(
            { action: "manual-change", ...form,
              entryIntoForceDate: form.entryIntoForceDate || null },
            ph("Dodano zmianę do rejestru z etapem legislacyjnym i źródłem."),
          )}
        >
          {ph("Dodaj do rejestru")}
        </button>
      </section>

      <section className="panel">
        <h2>{ph("Akty i zmiany w rejestrze")}</h2>
        {data && data.acts.length === 0
          ? <p>{ph("Brak aktów w rejestrze. Pobierz akt z ELI albo dodaj zmianę ręcznie.")}</p>
          : null}
        <ul>
          {(data?.acts ?? []).map((item) => (
            <li key={item.id}>
              <strong>{item.title}</strong>
              {item.displayAddress ? ` (${item.displayAddress})` : ""}
              <br />
              {ph("Etap: {0}. Źródło: {1}.", item.stageLabel, item.sourceName)}{" "}
              <a href={item.sourceUrl}>{item.sourceUrl}</a>
              {item.entryIntoForceDate
                ? <><br />{ph("Wejście w życie: {0}.", item.entryIntoForceDate)}</>
                : null}
              {item.impacts.length > 0 ? (
                <ul>
                  {item.impacts.map((impact) => (
                    <li key={impact.profile}>
                      {ph("Wpływ na profil {0}: {1}", impact.profile, impact.rationale)}
                    </li>
                  ))}
                </ul>
              ) : <><br />{ph("Brak dopasowanego wpływu na profile według reguł słów kluczowych.")}</>}
              {item.transitionalNotes
                ? <><br />{ph("Przepisy przejściowe (potwierdzone ręcznie): {0}", item.transitionalNotes)}</>
                : null}
            </li>
          ))}
        </ul>
      </section>

      <section className="panel">
        <h2>{ph("Zadania i alerty przed wejściem w życie")}</h2>
        {data && data.tasks.length === 0
          ? <p>{ph("Brak zadań. Alerty 90/30/7/0 dni powstają dla aktów z datą wejścia w życie (nigdy dla projektów).")}</p>
          : null}
        <ul>
          {(data?.tasks ?? []).map((task) => (
            <li key={task.id}>
              {task.title} — {ph("termin: {0}, status: {1}", task.dueDate, task.status)}
              {task.status === "open" ? (
                <button
                  type="button" disabled={busy}
                  onClick={() => void act(
                    { action: "task-done", taskId: task.id },
                    ph("Oznaczono zadanie jako wykonane."),
                  )}
                >
                  {ph("Wykonane")}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

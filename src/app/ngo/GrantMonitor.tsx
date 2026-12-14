"use client";

import { useCallback, useEffect, useState } from "react";
import { ph } from "@/app/i18n-client";

/**
 * GRANTS MONITORING (GRANT agent extension): official source
 * directory, feed candidates, deterministic matching with reasons and
 * application packages with a blocking completeness checklist.
 * Submission is manual by design — no authorized grantor integration
 * exists, and the UI says so instead of faking a submission.
 */

interface Source {
  id: string; name: string; grantor: string; channel: string;
  feedUrl: string | null; portalUrl: string; notePl: string;
}
interface Candidate {
  id: string; source_id: string; title: string; link: string;
  published_at: string | null; description: string | null; status: string;
}
interface CallRow {
  id: string; title: string; grantor: string; deadline: string;
  deadline_type: string; status: string; source: string;
  regulation_url: string | null; max_amount_minor: number | null;
  score: number | null; eligible: boolean | null;
  reasons: { textPl: string; points: number }[] | null;
  days_to_deadline: number | null;
}
interface AppItem {
  id: string; label: string; required: boolean; status: string;
}
interface Application {
  id: string; title: string; grantor: string; deadline: string;
  status: string; items: AppItem[];
  completeness: { percent: number; missingRequired: string[]; ready: boolean };
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

export default function GrantMonitor({ organizationId }: { organizationId: string }) {
  const [sources, setSources] = useState<Source[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [calls, setCalls] = useState<CallRow[]>([]);
  const [applications, setApplications] = useState<Application[]>([]);
  const [region, setRegion] = useState("");
  const [industries, setIndustries] = useState("");
  const [voivodeships, setVoivodeships] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [promote, setPromote] = useState<Record<string, { grantor: string; deadline: string; regulationUrl: string }>>({});
  const q = `organizationId=${encodeURIComponent(organizationId)}`;

  const load = useCallback(async () => {
    if (!organizationId) return;
    const [src, match, apps, prefs] = await Promise.all([
      fetchJson<{ sources: Source[]; candidates: Candidate[] }>(`/api/grants/sources?${q}`),
      fetchJson<{ calls: CallRow[] }>(`/api/grants/matches?${q}`),
      fetchJson<{ applications: Application[] }>(`/api/grants/applications?${q}`),
      fetchJson<{ profile: { region: string | null; industries: string[] }; voivodeships: string[] }>(`/api/grants/preferences?${q}`),
    ]);
    setSources(src.sources);
    setCandidates(src.candidates.filter((c) => c.status === "new"));
    setCalls(match.calls);
    setApplications(apps.applications);
    setRegion(prefs.profile.region ?? "");
    setIndustries(prefs.profile.industries.join(", "));
    setVoivodeships(prefs.voivodeships);
  }, [organizationId, q]);

  useEffect(() => {
    load().catch(() => undefined);
  }, [load]);

  const act = async (fn: () => Promise<string>) => {
    setBusy(true);
    try {
      setMessage(await fn());
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : ph("Żądanie nie powiodło się."));
    } finally {
      setBusy(false);
    }
  };

  if (!organizationId) return null;

  return (
    <section className="panel">
      <h2>{ph("Monitoring dotacji, grantów i konkursów")}</h2>
      <p className="status-empty">
        {ph("SALDO monitoruje wyłącznie prawdziwe źródła i nigdy nie wymyśla naborów. Portale bez oficjalnego kanału RSS/API są katalogiem do sprawdzenia ręcznego; nabór z feeda staje się monitorowany dopiero po uzupełnieniu terminu z regulaminu przez człowieka.")}
      </p>
      {message ? <p className="form-ok" role="status">{message}</p> : null}

      <h3>{ph("Źródła naborów")}</h3>
      <ul className="modules">
        {sources.map((source) => (
          <li key={source.id} className="module-card">
            <div>
              <strong>{source.name}</strong>{" "}
              <span className="badge">{source.channel === "portal" ? ph("portal — brak feeda") : source.channel.toUpperCase()}</span>
              <p>{source.notePl}</p>
              <a href={source.portalUrl} target="_blank" rel="noreferrer">{ph("Otwórz źródło")}</a>
            </div>
          </li>
        ))}
      </ul>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button className="button" disabled={busy} onClick={() => void act(async () => {
          const result = await fetchJson<{ results: { status: string; itemsNew: number }[] }>(`/api/grants/sources?${q}`, { method: "POST" });
          const fresh = result.results.reduce((sum, r) => sum + r.itemsNew, 0);
          return ph("Odświeżono feedy: {0} nowych kandydatur.", fresh);
        })}>{ph("Odśwież feedy RSS")}</button>
        <button className="button" disabled={busy} onClick={() => void act(async () => {
          const result = await fetchJson<{ matched: number; alerts: number }>(`/api/grants/matches?${q}`, { method: "POST" });
          return ph("Przeliczono dopasowania: {0} naborów, {1} alertów terminowych.", result.matched, result.alerts);
        })}>{ph("Przelicz dopasowania")}</button>
      </div>

      <h3>{ph("Preferencje grantowe organizacji")}</h3>
      <div style={{ display: "grid", gap: 12, maxWidth: 640 }}>
        <label className="field"><span>{ph("Województwo")}</span>
          <select value={region} onChange={(e) => setRegion(e.target.value)}>
            <option value="">{ph("— nieustawione —")}</option>
            {voivodeships.map((v) => <option key={v} value={v}>{v}</option>)}
          </select></label>
        <label className="field"><span>{ph("Branże i tematy (po przecinku)")}</span>
          <input value={industries} onChange={(e) => setIndustries(e.target.value)} /></label>
        <button className="button" disabled={busy} onClick={() => void act(async () => {
          await fetchJson(`/api/grants/preferences?${q}`, {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ region: region || null, industries: industries.split(",").map((s) => s.trim()).filter(Boolean) }),
          });
          return ph("Zapisano preferencje grantowe.");
        })}>{ph("Zapisz preferencje")}</button>
      </div>

      {candidates.length > 0 ? (
        <>
          <h3>{ph("Kandydatury z feedów — do decyzji człowieka")}</h3>
          <ul className="modules">
            {candidates.map((candidate) => (
              <li key={candidate.id} className="module-card">
                <div>
                  <strong>{candidate.title}</strong>
                  <p>{candidate.description ?? ""}</p>
                  <a href={candidate.link} target="_blank" rel="noreferrer">{ph("Ogłoszenie u grantodawcy")}</a>
                  <div style={{ display: "grid", gap: 8, maxWidth: 520, marginTop: 8 }}>
                    <label className="field"><span>{ph("Grantodawca")}</span>
                      <input value={promote[candidate.id]?.grantor ?? ""} onChange={(e) => setPromote({ ...promote, [candidate.id]: { grantor: e.target.value, deadline: promote[candidate.id]?.deadline ?? "", regulationUrl: promote[candidate.id]?.regulationUrl ?? candidate.link } })} /></label>
                    <label className="field"><span>{ph("Termin z regulaminu")}</span>
                      <input type="date" value={promote[candidate.id]?.deadline ?? ""} onChange={(e) => setPromote({ ...promote, [candidate.id]: { grantor: promote[candidate.id]?.grantor ?? "", deadline: e.target.value, regulationUrl: promote[candidate.id]?.regulationUrl ?? candidate.link } })} /></label>
                    <label className="field"><span>{ph("Link do regulaminu")}</span>
                      <input value={promote[candidate.id]?.regulationUrl ?? candidate.link} onChange={(e) => setPromote({ ...promote, [candidate.id]: { grantor: promote[candidate.id]?.grantor ?? "", deadline: promote[candidate.id]?.deadline ?? "", regulationUrl: e.target.value } })} /></label>
                  </div>
                  <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                    <button className="button" disabled={busy} onClick={() => void act(async () => {
                      await fetchJson(`/api/grants/candidates?${q}`, {
                        method: "POST", headers: { "content-type": "application/json" },
                        body: JSON.stringify({ candidateId: candidate.id, action: "promote", grantor: promote[candidate.id]?.grantor ?? "", deadline: promote[candidate.id]?.deadline ?? "", regulationUrl: promote[candidate.id]?.regulationUrl ?? candidate.link }),
                      });
                      return ph("Kandydatura promowana do monitorowanych naborów.");
                    })}>{ph("Monitoruj nabór")}</button>
                    <button className="button" disabled={busy} onClick={() => void act(async () => {
                      await fetchJson(`/api/grants/candidates?${q}`, {
                        method: "POST", headers: { "content-type": "application/json" },
                        body: JSON.stringify({ candidateId: candidate.id, action: "dismiss" }),
                      });
                      return ph("Kandydatura odrzucona.");
                    })}>{ph("Odrzuć")}</button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      <h3>{ph("Monitorowane nabory i dopasowanie")}</h3>
      {calls.length === 0 ? (
        <p className="status-empty">{ph("Brak monitorowanych naborów. Dodaj nabór ręcznie w module NGO albo promuj kandydaturę z feeda.")}</p>
      ) : (
        <ul className="modules">
          {calls.map((call) => (
            <li key={call.id} className="module-card">
              <div>
                <strong>{call.title}</strong>{" "}
                {call.score !== null ? (
                  <span className="badge">{ph("dopasowanie")} {call.score}/100</span>
                ) : null}
                {call.days_to_deadline !== null && call.days_to_deadline <= 14 && call.eligible ? (
                  <span className="badge">{ph("ALERT: termin za {0} dni", call.days_to_deadline)}</span>
                ) : null}
                <p>{call.grantor} · {ph("termin")} {call.deadline} ({ph("urzędowy z regulaminu")})</p>
                {call.reasons ? (
                  <ul>
                    {call.reasons.map((reason, idx) => (
                      <li key={idx}>{reason.textPl} (+{reason.points})</li>
                    ))}
                  </ul>
                ) : null}
                <button className="button" disabled={busy} onClick={() => void act(async () => {
                  await fetchJson(`/api/grants/applications?${q}`, {
                    method: "POST", headers: { "content-type": "application/json" },
                    body: JSON.stringify({ callId: call.id }),
                  });
                  return ph("Utworzono komplet wniosku z checklistą.");
                })}>{ph("Utwórz komplet wniosku")}</button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <h3>{ph("Komplety wniosków")}</h3>
      <p className="status-empty">
        {ph("Wysyłka: brak autoryzowanej integracji z portalami grantodawców — komplet pobierasz jako pakiet ZIP i składasz oficjalną drogą z regulaminu. SALDO nie udaje wysyłki; złożenie oznaczasz ręcznie po faktycznym złożeniu.")}
      </p>
      {applications.length === 0 ? (
        <p className="status-empty">{ph("Brak kompletów wniosków.")}</p>
      ) : (
        <ul className="modules">
          {applications.map((application) => (
            <li key={application.id} className="module-card">
              <div>
                <strong>{application.title}</strong>{" "}
                <span className="badge">{application.status}</span>{" "}
                <span className="badge">{ph("kompletność")} {application.completeness.percent}%</span>
                {application.completeness.missingRequired.length > 0 ? (
                  <p>{ph("Brakuje:")} {application.completeness.missingRequired.join("; ")}</p>
                ) : null}
                <ul>
                  {application.items.map((item) => (
                    <li key={item.id}>
                      <label>
                        <input
                          type="checkbox"
                          checked={item.status === "present"}
                          disabled={busy}
                          onChange={(e) => void act(async () => {
                            await fetchJson(`/api/grants/applications/${application.id}?${q}`, {
                              method: "PATCH", headers: { "content-type": "application/json" },
                              body: JSON.stringify({ itemId: item.id, present: e.target.checked }),
                            });
                            return ph("Zaktualizowano checklistę kompletu.");
                          })}
                        />{" "}
                        {item.label}{item.required ? ` (${ph("wymagane")})` : ""}
                      </label>
                    </li>
                  ))}
                </ul>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                  <a className="button" href={`/api/grants/applications/${application.id}/package?${q}`}>{ph("Pobierz pakiet ZIP")}</a>
                  <button className="button" disabled={busy} onClick={() => void act(async () => {
                    await fetchJson(`/api/grants/applications/${application.id}?${q}`, {
                      method: "POST", headers: { "content-type": "application/json" },
                      body: JSON.stringify({ action: "ready" }),
                    });
                    return ph("Komplet oznaczony jako gotowy.");
                  })}>{ph("Oznacz jako gotowy")}</button>
                  <button className="button" disabled={busy} onClick={() => void act(async () => {
                    await fetchJson(`/api/grants/applications/${application.id}?${q}`, {
                      method: "POST", headers: { "content-type": "application/json" },
                      body: JSON.stringify({ action: "submit-manual", confirm: true, note: ph("Złożono oficjalną drogą przez użytkownika.") }),
                    });
                    return ph("Oznaczono złożenie ręczne kompletu.");
                  })}>{ph("Oznacz złożenie ręczne")}</button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

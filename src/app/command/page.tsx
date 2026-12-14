"use client";

import { ph } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";
import {
  ORG_COLOR_VARIANTS,
  PROFILE_THEMES,
} from "@/domain/profileThemes";
import type { ProfileId } from "@/domain/pricing";
import { useCallback, useEffect, useState } from "react";

interface Profile {
  id: string; kind: string; profile: string; legalName: string;
  colorVariant: string | null;
  role: string; active: boolean;
}
interface Proposal {
  id: string; kind: string; inputText: string; intent: string;
  category: string; institution: string | null; confidence: number;
  evidence: string[]; detectedDates: string[]; suggestedTitle: string;
  status: string; state: string; createdCaseId: string | null;
}
interface Approval {
  source: string; id: string; title: string; state: string;
  createdAt: string; href: string;
}
interface Center {
  organization: { id: string; kind: string; legalName: string; profile: string };
  profiles: Profile[];
  dashboard: {
    profile: string;
    sections: { id: string; titlePl: string; href: string; emptyNextStepPl: string; count: number | null }[];
    counts: Record<string, number>;
  };
  autonomy: {
    enabled: boolean; killSwitch: boolean; level: number;
    levels: { level: number; name: string; descriptionPl: string; consequencePl: string }[];
    mandates: { id: string; name: string; status: string; actions: string[] }[];
  };
  approvals: { items: Approval[]; summary: { total: number; byState: Record<string, number> } };
  operations: { source: string; id: string; title: string; state: string; stateLabelPl: string; error: string | null; at: string }[];
  cases: { id: string; number: string; title: string; status: string; institution: string | null }[];
  deadlines: { id: string; title: string; dueDate: string; kind: string; confirmed: boolean; caseNumber: string }[];
  tasks: { id: string; title: string; dueDate: string | null; status: string; source: string; caseNumber: string | null }[];
  documentsToReview: { documentId: string; status: string; evidenceId: string; filename: string }[];
  findings: { id: string; agentId: string; severity: string; title: string; recommendation: string }[];
  proposals: Proposal[];
  agentHistory: { id: string; agentId: string; status: string; findingsCount: number; startedAt: string }[];
  forecast: {
    startingKnown: boolean; startingMinor: number; baseEndingMinor: number | null;
    firstNegativeDate: string | null; healthScore: number | null;
    freeCashMinor: number | null; restrictedCashMinor: number; note: string;
  } | null;
  notifications: {
    id: string; priority: string; title: string; body: string;
    href: string | null; status: string; suppressedReason: string | null;
    channels: { channel: string; status: string }[];
  }[];
  notificationPreferences: {
    inApp: boolean; email: boolean; push: boolean; sms: boolean;
    quietFromHour: number; quietToHour: number; cooldownMinutes: number;
    minPriority: string; smsStatus: string;
  };
  smsNotePl: string;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

function zl(minor: number | null): string {
  if (minor == null) return ph("brak danych");
  return new Intl.NumberFormat("pl-PL", { style: "currency", currency: "PLN" }).format(minor / 100);
}

export default function CommandPage() {
  const [organizationId, setOrganizationId] = useState("");
  const [data, setData] = useState<Center | null>(null);
  const [command, setCommand] = useState("");
  const [kind, setKind] = useState("case");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string) => {
    setData(await fetchJson<Center>(`/api/command?organizationId=${orgId}`));
  }, []);

  useEffect(() => {
    fetchJson<{ organizations: { id: string }[] }>("/api/organizations")
      .then(async (result) => {
        const first = result.organizations[0];
        if (first) {
          setOrganizationId(first.id);
          await load(first.id);
        }
      })
      .catch((e: Error) => setError(e.message));
  }, [load]);

  async function act(body: Record<string, unknown>, okMessage: string, reloadOrg?: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      await fetchJson("/api/command", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      setNotice(okMessage);
      await load(reloadOrg ?? organizationId);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const prefs = data?.notificationPreferences;

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Centrum dowodzenia")}>
          <a href="/">{ph("Pulpit")}</a>
          <a href="/cases">{ph("Moje sprawy")}</a>
          <a href="/autonomy">{ph("Autonomia i mandaty")}</a>
          <a href="/memory">{ph("Pamięć i uczenie")}</a>
          <a href="/briefing">{ph("Briefing")}</a>
        </nav>
      </header>

      <section className="panel">
        <p className="eyebrow">{ph("SALDO COMMAND CENTER")}</p>
        <h1>{ph("Centrum dowodzenia")}</h1>
      <HelpLink taskId="command-center" />
        <p>
          {ph("Opisz sprawę własnymi słowami. SALDO rozpozna intencję i instytucję z dowodami i zaproponuje sprawę — nic nie wykona bez Twojej zgody.")}
        </p>
        {data ? (
          <label>
            {ph("Aktywny profil")}
            <select
              value={organizationId}
              onChange={async (e) => {
                const target = e.target.value;
                setOrganizationId(target);
                await act(
                  { action: "switch-profile", targetOrganizationId: target },
                  ph("Przełączono profil. Dane profili są izolowane."),
                  target,
                );
              }}
            >
              {data.profiles.map((profile) => {
                const theme = PROFILE_THEMES[profile.profile as ProfileId];
                return (
                  <option key={profile.id} value={profile.id}>
                    {theme ? `${theme.icon} ` : ""}{profile.profile} · {profile.legalName}
                  </option>
                );
              })}
            </select>
          </label>
        ) : null}
        {data && data.profiles.length > 1 ? (
          <ul aria-label={ph("Kolory organizacji")}>
            {data.profiles.map((profile) => {
              const variant = ORG_COLOR_VARIANTS.find(
                (v) => v.id === profile.colorVariant,
              );
              const theme = PROFILE_THEMES[profile.profile as ProfileId];
              const accent = variant?.accentLight ?? theme?.accentLight;
              return (
                <li key={profile.id}>
                  <span
                    className="org-color-dot"
                    style={accent ? { background: accent, borderColor: accent } : undefined}
                    aria-hidden="true"
                  />
                  {profile.legalName}
                  {variant ? ` — ${variant.namePl}` : ""}
                </li>
              );
            })}
          </ul>
        ) : null}
        <label>
          {ph("Polecenie dla SALDO")}
          <textarea
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder={ph("Np. Dostałem pismo z ZUS o zasiłku i nie wiem, co robić")}
          />
        </label>
        <label>
          {ph("Rodzaj propozycji")}
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="case">{ph("Sprawa")}</option>
            <option value="task">{ph("Zadanie")}</option>
          </select>
        </label>
        <button
          type="button"
          disabled={busy || !organizationId || command.trim().length < 3}
          onClick={() =>
            act(
              { action: "propose", text: command, kind },
              ph("Utworzono sugestię do zatwierdzenia. Nic jeszcze nie wykonano."),
            )
          }
        >
          {ph("Zaproponuj sprawę")}
        </button>
        {error ? <p role="alert">{error}</p> : null}
        {notice ? <p role="status">{notice}</p> : null}
      </section>

      {data ? (
        <>
          <section className="panel" aria-labelledby="dashboard-heading">
            <h2 id="dashboard-heading">
              {ph("Dashboard profilu")} {data.dashboard.profile} · {data.organization.legalName}
            </h2>
            <div className="plans">
              {data.dashboard.sections.map((section) => (
                <article key={section.id} className="plan">
                  <h3><a href={section.href}>{section.titlePl}</a></h3>
                  <p className="price">{section.count ?? "—"}</p>
                  <p className="audience">{section.emptyNextStepPl}</p>
                </article>
              ))}
            </div>
            {data.forecast ? (
              <p>
                {ph("Prognoza płynności (scenariusz bazowy)")}:{" "}
                {data.forecast.startingKnown
                  ? `${zl(data.forecast.freeCashMinor)} → ${zl(data.forecast.baseEndingMinor)}`
                  : ph("brak salda początkowego — wgraj wyciąg albo podłącz bank")}
                {data.forecast.firstNegativeDate
                  ? ` · ${ph("pierwsze ujemne saldo")}: ${data.forecast.firstNegativeDate}`
                  : ""}
                {data.forecast.restrictedCashMinor > 0
                  ? ` · ${ph("środki ograniczone (Grant Firewall)")}: ${zl(data.forecast.restrictedCashMinor)}`
                  : ""}
              </p>
            ) : (
              <p>{ph("Prognoza niedostępna — brak danych Digital Twin.")}</p>
            )}
          </section>

          <section className="panel" aria-labelledby="proposals-heading">
            <h2 id="proposals-heading">{ph("Sugestie z rozmowy")}</h2>
            {data.proposals.length === 0 ? (
              <p>{ph("Brak sugestii. Opisz sprawę powyżej, aby SALDO zaproponowało plan.")}</p>
            ) : (
              <ul>
                {data.proposals.map((proposal) => (
                  <li key={proposal.id}>
                    <strong>{proposal.suggestedTitle}</strong> [{proposal.state} · {proposal.intent} · {ph("pewność")} {proposal.confidence}%]
                    <br />{proposal.inputText}
                    <br />
                    <small>
                      {proposal.institution ?? ph("instytucja do ustalenia")} · {proposal.evidence.join("; ")}
                      {proposal.detectedDates.length > 0
                        ? ` · ${ph("wykryte daty")}: ${proposal.detectedDates.join(", ")}`
                        : ""}
                    </small>
                    {proposal.status === "awaiting_approval" ? (
                      <>
                        {" "}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => act(
                            { action: "decide", id: proposal.id, decision: "approve" },
                            ph("Zatwierdzono — utworzono sprawę albo zadanie."),
                          )}
                        >
                          {ph("Zatwierdź")}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => act(
                            { action: "decide", id: proposal.id, decision: "reject" },
                            ph("Odrzucono sugestię."),
                          )}
                        >
                          {ph("Odrzuć")}
                        </button>
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel" aria-labelledby="approvals-heading">
            <h2 id="approvals-heading">
              {ph("Kolejka zatwierdzeń")} ({data.approvals.summary.total})
            </h2>
            {data.approvals.items.length === 0 ? (
              <p>{ph("Kolejka pusta — nic nie czeka na Twoją decyzję.")}</p>
            ) : (
              <ul>
                {data.approvals.items.map((item) => (
                  <li key={`${item.source}-${item.id}`}>
                    [{item.source} · {item.state}] <a href={item.href}>{item.title}</a>
                  </li>
                ))}
              </ul>
            )}
            <h3>{ph("Ostatnie operacje")}</h3>
            <ul>
              {data.operations.map((op) => (
                <li key={`${op.source}-${op.id}`}>
                  [{op.stateLabelPl}] {op.title}
                  {op.error ? ` — ${op.error}` : ""}
                </li>
              ))}
            </ul>
          </section>

          <section className="panel" aria-labelledby="work-heading">
            <h2 id="work-heading">{ph("Sprawy, zadania i terminy")}</h2>
            <h3>{ph("Aktywne sprawy")}</h3>
            <ul>
              {data.cases.map((item) => (
                <li key={item.id}>
                  <a href="/cases">{item.number}: {item.title}</a> [{item.status}]
                  {item.institution ? ` · ${item.institution}` : ""}
                </li>
              ))}
            </ul>
            <h3>{ph("Zadania")}</h3>
            <ul>
              {data.tasks.map((task) => (
                <li key={task.id}>
                  {task.title} [{task.status}]
                  {task.dueDate ? ` · ${task.dueDate}` : ""}
                  {task.caseNumber ? ` · ${task.caseNumber}` : ""}
                  {" "}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => act(
                      { action: "task-complete", id: task.id, status: "done" },
                      ph("Oznaczono zadanie jako wykonane."),
                    )}
                  >
                    {ph("Wykonane")}
                  </button>
                </li>
              ))}
            </ul>
            <h3>{ph("Terminy")}</h3>
            <ul>
              {data.deadlines.map((deadline) => (
                <li key={deadline.id}>
                  {deadline.dueDate} · {deadline.caseNumber}: {deadline.title}
                  {" "}[{deadline.kind}{deadline.confirmed ? "" : ` · ${ph("niepotwierdzony")}`}]
                </li>
              ))}
            </ul>
            <h3>{ph("Dokumenty do przeglądu")}</h3>
            <ul>
              {data.documentsToReview.map((doc) => (
                <li key={doc.documentId}>
                  <a href="/documents/review">{doc.evidenceId}: {doc.filename}</a> [{doc.status}]
                </li>
              ))}
            </ul>
            <h3>{ph("Ustalenia agentów")}</h3>
            <ul>
              {data.findings.map((finding) => (
                <li key={finding.id}>
                  [{finding.agentId} · {finding.severity}] {finding.title}
                  <br /><small>{finding.recommendation}</small>
                </li>
              ))}
            </ul>
          </section>

          <section className="panel" aria-labelledby="autonomy-heading">
            <h2 id="autonomy-heading">{ph("Autonomia i kill switch")}</h2>
            <p role={data.autonomy.killSwitch ? "alert" : "status"}>
              {data.autonomy.killSwitch
                ? ph("Kill switch WŁĄCZONY — autonomia wstrzymana. Agenci tylko obserwują.")
                : ph("Autonomia włączona w granicach poziomu i mandatów.")}
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => act(
                { action: "kill-switch", enabled: data.autonomy.killSwitch },
                data.autonomy.killSwitch
                  ? ph("Wyłączono kill switch.")
                  : ph("Włączono kill switch — autonomia zatrzymana."),
              )}
            >
              {data.autonomy.killSwitch ? ph("Wyłącz kill switch") : ph("Włącz kill switch")}
            </button>
            <label>
              {ph("Poziom autonomii")}
              <select
                value={data.autonomy.level}
                onChange={(e) => act(
                  { action: "autonomy-level", level: Number(e.target.value) },
                  ph("Zmieniono poziom autonomii."),
                )}
              >
                {data.autonomy.levels.map((level) => (
                  <option key={level.level} value={level.level}>
                    LEVEL {level.level} — {level.name}
                  </option>
                ))}
              </select>
            </label>
            <ul>
              {data.autonomy.levels.map((level) => (
                <li key={level.level}>
                  <strong>LEVEL {level.level} {level.name}</strong>: {level.descriptionPl}{" "}
                  <small>{level.consequencePl}</small>
                </li>
              ))}
            </ul>
            <h3>{ph("Mandaty")}</h3>
            {data.autonomy.mandates.length === 0 ? (
              <p>{ph("Brak mandatów. Mandat tworzy właściciel z MFA na ekranie Autonomia.")}</p>
            ) : (
              <ul>
                {data.autonomy.mandates.map((mandate) => (
                  <li key={mandate.id}>
                    {mandate.name} [{mandate.status}] · {mandate.actions.join(", ")}
                    {mandate.status === "active" ? (
                      <>
                        {" "}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => act(
                            { action: "revoke-mandate", mandateId: mandate.id },
                            ph("Odwołano mandat — operacje w toku anulowane."),
                          )}
                        >
                          {ph("Odwołaj mandat")}
                        </button>
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            <h3>{ph("Historia działań agentów")}</h3>
            <ul>
              {data.agentHistory.map((run) => (
                <li key={run.id}>
                  {run.agentId} [{run.status}] · {ph("ustaleń")}: {run.findingsCount} · {run.startedAt}
                </li>
              ))}
            </ul>
          </section>

          <section className="panel" aria-labelledby="notifications-heading">
            <h2 id="notifications-heading">{ph("Centrum powiadomień")}</h2>
            <p>{data.smsNotePl}</p>
            {prefs ? (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={prefs.email}
                    onChange={(e) => act(
                      { action: "notification-preferences", email: e.target.checked },
                      ph("Zapisano preferencje powiadomień."),
                    )}
                  />
                  {ph("E-mail")}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={prefs.push}
                    onChange={(e) => act(
                      { action: "notification-preferences", push: e.target.checked },
                      ph("Zapisano preferencje powiadomień."),
                    )}
                  />
                  {ph("Push PWA")}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={prefs.sms}
                    onChange={(e) => act(
                      { action: "notification-preferences", sms: e.target.checked },
                      ph("Zapisano preferencje powiadomień."),
                    )}
                  />
                  {ph("SMS (nieskonfigurowany)")}
                </label>
                <p>
                  {ph("Cisza nocna")}: {prefs.quietFromHour}:00–{prefs.quietToHour}:00 ·{" "}
                  {ph("cooldown")}: {prefs.cooldownMinutes} {ph("min")} ·{" "}
                  {ph("minimalny priorytet")}: {prefs.minPriority}
                </p>
              </>
            ) : null}
            <button
              type="button"
              disabled={busy}
              onClick={() => act(
                { action: "refresh-notifications" },
                ph("Odświeżono powiadomienia z terminów, ustaleń i kolejki."),
              )}
            >
              {ph("Odśwież powiadomienia")}
            </button>
            <ul>
              {data.notifications.map((notification) => (
                <li key={notification.id}>
                  [{notification.priority} · {notification.status}]{" "}
                  <strong>{notification.title}</strong>: {notification.body}
                  <br />
                  <small>
                    {notification.channels.map((c) => `${c.channel}: ${c.status}`).join(" · ")}
                    {notification.suppressedReason ? ` · ${notification.suppressedReason}` : ""}
                  </small>
                  {notification.status === "unread" ? (
                    <>
                      {" "}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => act(
                          { action: "notification-read", id: notification.id },
                          ph("Oznaczono powiadomienie jako przeczytane."),
                        )}
                      >
                        {ph("Przeczytane")}
                      </button>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : (
        <section className="panel"><p>{ph("Wczytywanie centrum dowodzenia…")}</p></section>
      )}
    </main>
  );
}

"use client";

import { ph } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";
import LumenLine from "@/app/LumenLine";
import ShowMore from "@/app/ShowMore";
import Skeleton from "@/app/Skeleton";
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
interface DayBriefItem {
  kind: string; ruleRank: number; titlePl: string; detailPl: string;
  amountMinor: number | null; date: string | null; href: string;
  sourcePl: string;
}
interface Center {
  organization: { id: string; kind: string; legalName: string; profile: string };
  dayBrief: DayBriefItem[];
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
  approvals: { items: Approval[]; focusItems: Approval[]; summary: { total: number; byState: Record<string, number> } };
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
  const [noOrgs, setNoOrgs] = useState(false);
  const [data, setData] = useState<Center | null>(null);
  const [command, setCommand] = useState("");
  const [kind, setKind] = useState("case");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Focus mode (LUMEN+): one approval at a time from the SAME queue
  // (focusItems is the full queue, decision-first) — nothing hidden.
  const [focusMode, setFocusMode] = useState(false);
  const [focusIndex, setFocusIndex] = useState(0);

  useEffect(() => {
    if (!focusMode) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setFocusMode(false);
      if (event.key === "ArrowRight") {
        setFocusIndex((index) => index + 1);
      }
      if (event.key === "ArrowLeft") {
        setFocusIndex((index) => Math.max(0, index - 1));
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusMode]);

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
        } else {
          setNoOrgs(true);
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

  /**
   * Optimistic task completion: the row leaves the list immediately,
   * the server confirms, and any failure restores the previous state
   * with the error shown. Tasks are not financial writes — postings
   * and payments never use this pattern (always server-first).
   */
  async function completeTaskOptimistic(taskId: string) {
    const previous = data;
    if (!previous) return;
    setData({
      ...previous,
      tasks: previous.tasks.filter((task) => task.id !== taskId),
    });
    setBusy(true); setError(null); setNotice(null);
    try {
      await fetchJson("/api/command", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          organizationId,
          action: "task-complete",
          id: taskId,
          status: "done",
        }),
      });
      setNotice(ph("Oznaczono zadanie jako wykonane."));
      await load(organizationId);
    } catch (e) {
      setData(previous);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const prefs = data?.notificationPreferences;

  /* LUMEN: the nearest statutory deadline (typed kind, never a
     prediction) marks a warm light point on the liquidity line. */
  const todayIso = new Date().toISOString().slice(0, 10);
  const nearestStatutory = data
    ? (data.deadlines
        .filter((d) => d.kind === "statutory" && d.dueDate >= todayIso)
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0] ?? null)
    : null;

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
          <label className="field">
            <span>{ph("Aktywny profil")}</span>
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
        <label className="field">
          <span>{ph("Polecenie dla SALDO")}</span>
          <textarea
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder={ph("Np. Dostałem pismo z ZUS o zasiłku i nie wiem, co robić")}
          />
        </label>
        <label className="field">
          <span>{ph("Rodzaj propozycji")}</span>
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="case">{ph("Sprawa")}</option>
            <option value="task">{ph("Zadanie")}</option>
          </select>
        </label>
        <button
          className="button"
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
          <section className="panel day-brief" aria-labelledby="day-brief-heading">
            <h2 id="day-brief-heading">{ph("Dzień w SALDO")}</h2>
            <p>
              {ph("Najważniejsze dziś według stałych reguł: termin ustawowy, akceptacja, ryzyko płynności, przeterminowane należności. Bez losowości i bez modeli językowych.")}
            </p>
            {data.dayBrief.length === 0 ? (
              <p>{ph("Dziś bez pilnych pozycji: brak terminów ustawowych, oczekujących akceptacji, ryzyka płynności i przeterminowanych należności.")}</p>
            ) : (
              <ol className="list-rows">
                {data.dayBrief.map((item) => (
                  <li key={item.kind}>
                    <span className="chip" data-tone="accent">{item.ruleRank}</span>
                    <span className="row-main">
                      <a href={item.href}>{item.titlePl}</a>
                      <br />
                      <small className="row-meta">
                        {item.detailPl} · {ph("Źródło")}: {item.sourcePl}
                      </small>
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <ShowMore
            prefKey="command.dashboard"
            organizationId={organizationId}
            label={ph("Pulpit profilu i prognoza")}
          >
          <section className="panel dash-profile" data-dash={data.dashboard.profile} aria-labelledby="dashboard-heading">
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
              <div className="hero-metric">
                <p className="hero-metric-label">
                  {ph("Prognoza płynności (scenariusz bazowy)")}
                </p>
                {data.forecast.startingKnown ? (
                  <>
                    <p className="money-hero">
                      {zl(data.forecast.freeCashMinor)} → {zl(data.forecast.baseEndingMinor)}
                    </p>
                    {data.forecast.firstNegativeDate ? (
                      <p className="hero-metric-note">
                        {ph("pierwsze ujemne saldo")}: <strong>{data.forecast.firstNegativeDate}</strong>
                      </p>
                    ) : null}
                    {data.forecast.restrictedCashMinor > 0 ? (
                      <p className="hero-metric-note">
                        {ph("środki ograniczone (Grant Firewall)")}:{" "}
                        <strong>{zl(data.forecast.restrictedCashMinor)}</strong>
                      </p>
                    ) : null}
                  </>
                ) : (
                  <p className="hero-metric-note">
                    {ph("brak salda początkowego — wgraj wyciąg albo podłącz bank")}
                  </p>
                )}
              </div>
            ) : (
              <p>{ph("Prognoza niedostępna — brak danych Digital Twin.")}</p>
            )}
            <LumenLine
              organizationId={organizationId}
              deadline={
                nearestStatutory
                  ? {
                      date: nearestStatutory.dueDate,
                      title: `${nearestStatutory.caseNumber}: ${nearestStatutory.title}`,
                    }
                  : null
              }
            />
          </section>

          </ShowMore>

          <section className="panel" aria-labelledby="proposals-heading">
            <h2 id="proposals-heading">{ph("Sugestie z rozmowy")}</h2>
            {data.proposals.length === 0 ? (
              <p>{ph("Brak sugestii. Opisz sprawę powyżej, aby SALDO zaproponowało plan.")}</p>
            ) : (
              <ul className="list-rows">
                {data.proposals.map((proposal) => (
                  <li key={proposal.id}>
                    <span className="row-main">
                      <strong>{proposal.suggestedTitle}</strong>{" "}
                      <span className="chip">{proposal.state} · {proposal.intent} · {ph("pewność")} {proposal.confidence}%</span>
                      <br />{proposal.inputText}
                      <br />
                      <small className="row-meta">
                        {proposal.institution ?? ph("instytucja do ustalenia")} · {proposal.evidence.join("; ")}
                        {proposal.detectedDates.length > 0
                          ? ` · ${ph("wykryte daty")}: ${proposal.detectedDates.join(", ")}`
                          : ""}
                      </small>
                    </span>
                    {proposal.status === "awaiting_approval" ? (
                      <span className="row-actions">
                        <button
                          className="button button-sm"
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
                          className="button-secondary button-sm"
                          type="button"
                          disabled={busy}
                          onClick={() => act(
                            { action: "decide", id: proposal.id, decision: "reject" },
                            ph("Odrzucono sugestię."),
                          )}
                        >
                          {ph("Odrzuć")}
                        </button>
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section
            className={data.approvals.summary.total > 0 ? "panel lumen-halo-panel" : "panel"}
            aria-labelledby="approvals-heading"
          >
            <h2 id="approvals-heading">
              {ph("Kolejka zatwierdzeń")} ({data.approvals.summary.total})
            </h2>
            {data.approvals.items.length === 0 ? (
              <p>{ph("Kolejka pusta — nic nie czeka na Twoją decyzję.")}</p>
            ) : focusMode ? (
              (() => {
                const items = data.approvals.focusItems;
                const index = Math.min(focusIndex, items.length - 1);
                const item = items[index];
                return (
                  <div className="focus-mode" role="group" aria-label={ph("Tryb skupienia")}>
                    <p className="focus-progress">
                      {ph("Pozycja {0} z {1}", index + 1, items.length)}
                    </p>
                    <p className="focus-title">{item.title}</p>
                    <p className="focus-meta">
                      {item.source} · {item.state} · {item.createdAt.slice(0, 10)}
                    </p>
                    <div className="focus-actions">
                      <a className="btn" href={item.href}>
                        {ph("Przejdź do decyzji")}
                      </a>
                      <button
                        type="button"
                        className="btn"
                        disabled={index === 0}
                        onClick={() => setFocusIndex(index - 1)}
                      >
                        {ph("Poprzednia")}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        disabled={index >= items.length - 1}
                        onClick={() => setFocusIndex(index + 1)}
                      >
                        {ph("Następna")}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => setFocusMode(false)}
                      >
                        {ph("Wyjdź z trybu skupienia")}
                      </button>
                    </div>
                    <p className="focus-meta">
                      {ph("Strzałki ← → przechodzą między pozycjami, Esc wychodzi z trybu. Tryb skupienia pokazuje całą kolejkę — po jednej pozycji, niczego nie ukrywa.")}
                    </p>
                  </div>
                );
              })()
            ) : (
              <>
                <p>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => { setFocusIndex(0); setFocusMode(true); }}
                  >
                    {ph("Tryb skupienia: jedna decyzja naraz")}
                  </button>
                </p>
                <ul className="list-rows">
                  {data.approvals.items.map((item) => (
                    <li key={`${item.source}-${item.id}`}>
                      <span className="chip" data-tone="accent">{item.source} · {item.state}</span>
                      <span className="row-main"><a href={item.href}>{item.title}</a></span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <h3>{ph("Ostatnie operacje")}</h3>
            <ul className="list-rows">
              {data.operations.map((op) => (
                <li key={`${op.source}-${op.id}`}>
                  <span className="chip">{op.stateLabelPl}</span>
                  <span className="row-main">
                    {op.title}
                    {op.error ? <span className="row-meta"> — {op.error}</span> : ""}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <ShowMore
            prefKey="command.work"
            organizationId={organizationId}
            label={ph("Sprawy, zadania i terminy")}
          >
          <section className="panel" aria-labelledby="work-heading">
            <h2 id="work-heading">{ph("Sprawy, zadania i terminy")}</h2>
            <h3>{ph("Aktywne sprawy")}</h3>
            <ul className="list-rows">
              {data.cases.map((item) => (
                <li key={item.id}>
                  <span className="row-main">
                    <a href="/cases">{item.number}: {item.title}</a>
                    {item.institution ? <span className="row-meta"> · {item.institution}</span> : ""}
                  </span>
                  <span className="chip">{item.status}</span>
                </li>
              ))}
            </ul>
            <h3>{ph("Zadania")}</h3>
            <ul className="list-rows">
              {data.tasks.map((task) => (
                <li key={task.id}>
                  <span className="row-main">
                    {task.title}
                    <span className="row-meta">
                      {task.dueDate ? ` · ${task.dueDate}` : ""}
                      {task.caseNumber ? ` · ${task.caseNumber}` : ""}
                    </span>
                  </span>
                  <span className="chip">{task.status}</span>
                  <span className="row-actions">
                    <button
                      className="button-secondary button-sm"
                      type="button"
                      disabled={busy}
                      onClick={() => void completeTaskOptimistic(task.id)}
                    >
                      {ph("Wykonane")}
                    </button>
                  </span>
                </li>
              ))}
            </ul>
            <h3>{ph("Terminy")}</h3>
            <ul className="list-rows">
              {data.deadlines.map((deadline) => (
                <li key={deadline.id}>
                  <span className="row-main">
                    <strong className={deadline.kind === "statutory" ? "money lumen-deadline-text" : "money"}>{deadline.dueDate}</strong> · {deadline.caseNumber}: {deadline.title}
                  </span>
                  <span className="chip">
                    {deadline.kind}{deadline.confirmed ? "" : ` · ${ph("niepotwierdzony")}`}
                  </span>
                </li>
              ))}
            </ul>
            <h3>{ph("Dokumenty do przeglądu")}</h3>
            <ul className="list-rows">
              {data.documentsToReview.map((doc) => (
                <li key={doc.documentId}>
                  <span className="row-main">
                    <a href="/documents/review">{doc.evidenceId}: {doc.filename}</a>
                  </span>
                  <span className="chip">{doc.status}</span>
                </li>
              ))}
            </ul>
            <h3>{ph("Ustalenia agentów")}</h3>
            <ul className="list-rows">
              {data.findings.map((finding) => (
                <li key={finding.id}>
                  <span className="row-main">
                    {finding.title}
                    <br /><small className="row-meta">{finding.recommendation}</small>
                  </span>
                  <span className="chip">{finding.agentId} · {finding.severity}</span>
                </li>
              ))}
            </ul>
          </section>

          </ShowMore>

          <section className="panel" aria-labelledby="autonomy-heading">
            <h2 id="autonomy-heading">{ph("Autonomia i kill switch")}</h2>
            <p role={data.autonomy.killSwitch ? "alert" : "status"}>
              {data.autonomy.killSwitch
                ? ph("Kill switch WŁĄCZONY — autonomia wstrzymana. Agenci tylko obserwują.")
                : ph("Autonomia włączona w granicach poziomu i mandatów.")}
            </p>
            <button
              className={data.autonomy.killSwitch ? "button-secondary" : "button-danger"}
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
            <label className="field">
              <span>{ph("Poziom autonomii")}</span>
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
            <ShowMore
              prefKey="command.autonomy-details"
              organizationId={organizationId}
              label={ph("Co znaczą poziomy autonomii?")}
            >
            <ul className="list-rows">
              {data.autonomy.levels.map((level) => (
                <li key={level.level}>
                  <span className="row-main">
                    <strong>LEVEL {level.level} {level.name}</strong>: {level.descriptionPl}{" "}
                    <small className="row-meta">{level.consequencePl}</small>
                  </span>
                </li>
              ))}
            </ul>
            </ShowMore>
            <h3>{ph("Mandaty")}</h3>
            {data.autonomy.mandates.length === 0 ? (
              <p>{ph("Brak mandatów. Mandat tworzy właściciel z MFA na ekranie Autonomia.")}</p>
            ) : (
              <ul className="list-rows">
                {data.autonomy.mandates.map((mandate) => (
                  <li key={mandate.id}>
                    <span className="row-main">
                      {mandate.name} <span className="row-meta">· {mandate.actions.join(", ")}</span>
                    </span>
                    <span className="chip">{mandate.status}</span>
                    {mandate.status === "active" ? (
                      <span className="row-actions">
                        <button
                          className="button-danger button-sm"
                          type="button"
                          disabled={busy}
                          onClick={() => act(
                            { action: "revoke-mandate", mandateId: mandate.id },
                            ph("Odwołano mandat — operacje w toku anulowane."),
                          )}
                        >
                          {ph("Odwołaj mandat")}
                        </button>
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            <ShowMore
              prefKey="command.agent-history"
              organizationId={organizationId}
              label={ph("Historia działań agentów")}
            >
            <ul className="list-rows">
              {data.agentHistory.map((run) => (
                <li key={run.id}>
                  <span className="row-main">
                    {run.agentId}
                    <span className="row-meta"> · {ph("ustaleń")}: {run.findingsCount} · {run.startedAt}</span>
                  </span>
                  <span className="chip">{run.status}</span>
                </li>
              ))}
            </ul>
            </ShowMore>
          </section>

          <section className="panel" aria-labelledby="notifications-heading">
            <h2 id="notifications-heading">{ph("Centrum powiadomień")}</h2>
            <ShowMore
              prefKey="command.notifications"
              organizationId={organizationId}
              label={ph("Ustawienia i lista powiadomień")}
            >
            <p>{data.smsNotePl}</p>
            {prefs ? (
              <>
                <label className="checkbox-field">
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
                <label className="checkbox-field">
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
                <label className="checkbox-field">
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
              className="button-secondary"
              type="button"
              disabled={busy}
              onClick={() => act(
                { action: "refresh-notifications" },
                ph("Odświeżono powiadomienia z terminów, ustaleń i kolejki."),
              )}
            >
              {ph("Odśwież powiadomienia")}
            </button>
            <ul className="list-rows">
              {data.notifications.map((notification) => (
                <li key={notification.id}>
                  <span className="row-main">
                    <strong>{notification.title}</strong>: {notification.body}
                    <br />
                    <small className="row-meta">
                      {notification.channels.map((c) => `${c.channel}: ${c.status}`).join(" · ")}
                      {notification.suppressedReason ? ` · ${notification.suppressedReason}` : ""}
                    </small>
                  </span>
                  <span className="chip">{notification.priority} · {notification.status}</span>
                  {notification.status === "unread" ? (
                    <span className="row-actions">
                      <button
                        className="button-secondary button-sm"
                        type="button"
                        disabled={busy}
                        onClick={() => act(
                          { action: "notification-read", id: notification.id },
                          ph("Oznaczono powiadomienie jako przeczytane."),
                        )}
                      >
                        {ph("Przeczytane")}
                      </button>
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
            </ShowMore>
          </section>
        </>
      ) : noOrgs ? (
        <section className="panel">
          <h2>{ph("Nie masz jeszcze organizacji.")}</h2>
          <LumenLine variant="signature" />
          <p>
            <a href="/onboarding">{ph("Dodaj firmę lub organizację")}</a>
            {ph(", aby zobaczyć swoją linię płynności i centrum dowodzenia.")}
          </p>
        </section>
      ) : (
        <section className="panel">
          <Skeleton rows={6} label={ph("Wczytywanie centrum dowodzenia…")} />
        </section>
      )}
    </main>
  );
}

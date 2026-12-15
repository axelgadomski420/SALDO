"use client";

import { ph, currentPhraseLocale } from "@/app/i18n-client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

/**
 * Platform admin cockpit (premium): users, organizations, MRR,
 * subscriptions, GDPR request queue, integrations, agents/queues,
 * AI/SMS/signing costs, system announcements, global kill switch and
 * the platform audit trail. Platform admins only (PLATFORM_ADMIN_EMAILS);
 * every view and action is written to platform_audit_log server-side.
 * Dangerous actions require an explicit confirmation and a reason.
 */

interface Overview {
  generatedAt: string;
  cockpit: {
    users: number;
    organizations: number;
    organizationsByProfile: Record<string, number>;
    members: number;
    mrrGrossMinor: number;
    activeSubscriptions: number;
    trials: number;
    pastDue: number;
    canceled: number;
    failedPayments30d: number;
    openPrivacyRequests: number;
    overduePrivacyRequests: number;
    deadLetterTasks: number;
    queuedTasks: number;
    healthStatus: string;
  };
  users: { id: string; email: string; displayName: string; createdAt: string; mfaEnabled: boolean; emailVerified: boolean }[];
  organizations: { id: string; legalName: string; kind: string; profile: string; createdAt: string; members: number; documents: number }[];
  subscriptions: { id: string; organizationId: string; organizationName: string; planId: string; status: string; priceGrossMinor: number; currentPeriodEnd: string | null; trialEnd: string | null }[];
  billingEvents: { id: string; type: string; processedAt: string }[];
  privacyRequests: { id: string; type: string; status: string; dueAt: string; createdAt: string; overdue: boolean; userEmail: string; organizationId: string | null; note: string | null }[];
  integrations: { id: string; label: string; status: string; configured: boolean }[];
  agents: {
    operatorTasksByStatus: Record<string, number>;
    deadLetter: { id: string; kind: string; status: string; error: string | null; organizationId: string }[];
  };
  costs: { aiMonth: string; smsMonthMinor: number; signMonthMinor: number };
  announcements: { id: string; title: string; body: string; level: string; active: boolean; startsAt: string; endsAt: string | null; createdAt: string }[];
  killSwitch: { globalDisabled: boolean };
  productionReadiness: {
    production: boolean;
    ok: boolean;
    missing: string[];
    invalid: string[];
    forbiddenSet: string[];
    warnings: string[];
  };
  audit: { id: string; adminEmail: string; action: string; targetType: string | null; targetId: string | null; reason: string | null; createdAt: string }[];
  disputes: {
    id: string; stripeDisputeId: string; organizationId: string | null;
    organizationName: string | null; amountMinor: number; currency: string;
    reason: string | null; stripeStatus: string; internalStatus: string;
    evidenceDueBy: string | null; evidenceDueDate: string | null;
    deadlineKind: string; outcome: string | null; createdAt: string;
    steps: { key: string; title: string; sortOrder: number; done: boolean; doneAt: string | null }[];
  }[];
}

function money(minor: number): string {
  return new Intl.NumberFormat(currentPhraseLocale(), {
    style: "currency",
    currency: "PLN",
  }).format(minor / 100);
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleString(currentPhraseLocale(), { timeZone: "Europe/Warsaw" });
}

const PROFILE_ORDER = ["PRIVATE", "JDG", "COMPANY", "FOUNDATION"] as const;

export default function AdminPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [requestStatus, setRequestStatus] = useState<Record<string, string>>({});
  const [resolutionNote, setResolutionNote] = useState<Record<string, string>>({});
  const [annTitle, setAnnTitle] = useState("");
  const [annBody, setAnnBody] = useState("");
  const [annLevel, setAnnLevel] = useState("info");

  const load = useCallback(async (q: string) => {
    try {
      const response = await fetch(`/api/admin/overview${q ? `?q=${encodeURIComponent(q)}` : ""}`);
      const payload = (await response.json().catch(() => ({}))) as Overview & { error?: string };
      if (!response.ok) throw new Error(payload.error ?? ph("Brak dostępu."));
      setData(payload);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Błąd ładowania."));
    }
  }, []);

  useEffect(() => {
    void load("");
  }, [load]);

  async function act(body: Record<string, unknown>, key: string) {
    setBusy(key);
    setNotice(null);
    setError(null);
    try {
      const response = await fetch("/api/admin/actions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(payload.error ?? ph("Akcja nie powiodła się."));
      setNotice(ph("Akcja wykonana i zapisana w audycie platformy."));
      setConfirmed(false);
      await load(query);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Akcja nie powiodła się."));
    } finally {
      setBusy(null);
    }
  }

  const dangerProps = { reason, confirm: confirmed };

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/settings/system">{ph("Scheduler i monitoring")}</Link>
          <Link href="/operator">OPERATOR</Link>
          <Link href="/settings/privacy">{ph("Prywatność i RODO")}</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">{ph("SALDO PLATFORM ADMIN · PREMIUM")}</p>
        <h1>{ph("Panel administratora platformy")}</h1>
        <p className="lede">
          {ph("Kokpit platformy: użytkownicy, organizacje, przychody, subskrypcje, kolejka RODO, integracje, agenci i koszty. Każde wejście i akcja trafiają do audytu platformy, a działania niebezpieczne wymagają potwierdzenia i powodu.")}
        </p>
      </section>

      {error ? <p role="alert" className="form-error">{error}</p> : null}
      {notice ? <p role="status" className="form-notice">{notice}</p> : null}
      {!data && !error ? <p>{ph("Ładowanie kokpitu…")}</p> : null}

      {data ? (
        <>
          <section className="panel" aria-labelledby="admin-search-heading">
            <h2 id="admin-search-heading">{ph("Wyszukiwanie")}</h2>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void load(query);
              }}
            >
              <label>
                {ph("Szukaj użytkownika lub organizacji")}
                <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={ph("adres e-mail, nazwa, NIP…")}
                />
              </label>
              <button type="submit">{ph("Szukaj")}</button>
            </form>
            <p className="status-empty">
              {ph("Podgląd wsparcia obejmuje wyłącznie metadane (bez danych finansowych klientów).")}
            </p>
          </section>

          <section className="panel" aria-labelledby="admin-readiness-heading">
            <h2 id="admin-readiness-heading">{ph("Gotowość produkcyjna konfiguracji")}</h2>
            {data.productionReadiness.production ? (
              data.productionReadiness.ok ? (
                <p role="status">{ph("Konfiguracja produkcyjna kompletna: wymagane sekrety obecne i odrębne, brak trybów testowych.")}</p>
              ) : (
                <>
                  {data.productionReadiness.missing.length > 0 ? (
                    <p role="alert">{ph("Brakuje wymaganych zmiennych")}: {data.productionReadiness.missing.join(", ")}</p>
                  ) : null}
                  {data.productionReadiness.invalid.length > 0 ? (
                    <p role="alert">{ph("Nieprawidłowe zmienne")}: {data.productionReadiness.invalid.join("; ")}</p>
                  ) : null}
                  {data.productionReadiness.forbiddenSet.length > 0 ? (
                    <p role="alert">{ph("Tryby testowe ustawione na produkcji")}: {data.productionReadiness.forbiddenSet.join(", ")}</p>
                  ) : null}
                </>
              )
            ) : (
              <p>{ph("Środowisko nieprodukcyjne (SALDO_ENV nie jest production) — walidacja produkcyjna nieaktywna.")}</p>
            )}
            {data.productionReadiness.warnings.map((warning) => (
              <p key={warning} className="status-empty">{warning}</p>
            ))}
          </section>

          <section className="admin-grid" aria-label={ph("Wskaźniki platformy")}>
            {[
              [ph("Użytkownicy"), String(data.cockpit.users)],
              [ph("Organizacje"), String(data.cockpit.organizations)],
              [ph("MRR (brutto)"), money(data.cockpit.mrrGrossMinor)],
              [ph("Aktywne subskrypcje"), String(data.cockpit.activeSubscriptions)],
              [ph("Okresy próbne"), String(data.cockpit.trials)],
              [ph("Po terminie płatności"), String(data.cockpit.pastDue)],
              [ph("Nieudane płatności (30 dni)"), String(data.cockpit.failedPayments30d)],
              [ph("Żądania RODO otwarte"), String(data.cockpit.openPrivacyRequests)],
              [ph("Żądania RODO po terminie"), String(data.cockpit.overduePrivacyRequests)],
              [ph("Zadania dead-letter"), String(data.cockpit.deadLetterTasks)],
              [ph("Zdrowie systemu"), data.cockpit.healthStatus],
            ].map(([label, value]) => (
              <article key={label} className="admin-stat">
                <p className="admin-stat-value">{value}</p>
                <p className="admin-stat-label">{label}</p>
              </article>
            ))}
          </section>

          <section className="panel" aria-labelledby="admin-profiles-heading">
            <h2 id="admin-profiles-heading">{ph("Organizacje według profilu")}</h2>
            <ul className="admin-profile-list">
              {PROFILE_ORDER.map((profile) => (
                <li key={profile} data-profile-chip={profile}>
                  <span className="profile-chip" data-profile={profile}>
                    {profile}
                  </span>{" "}
                  {data.cockpit.organizationsByProfile[profile] ?? 0}
                </li>
              ))}
            </ul>
          </section>

          <section className="panel" aria-labelledby="admin-users-heading">
            <h2 id="admin-users-heading">{ph("Użytkownicy")}</h2>
            <table className="admin-table">
              <thead>
                <tr><th>{ph("E-mail")}</th><th>{ph("Nazwa")}</th><th>{ph("MFA")}</th><th>{ph("Zweryfikowany")}</th><th>{ph("Utworzony")}</th></tr>
              </thead>
              <tbody>
                {data.users.map((user) => (
                  <tr key={user.id}>
                    <td>{user.email}</td>
                    <td>{user.displayName}</td>
                    <td>{user.mfaEnabled ? ph("Tak") : ph("Nie")}</td>
                    <td>{user.emailVerified ? ph("Tak") : ph("Nie")}</td>
                    <td>{formatDate(user.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="panel" aria-labelledby="admin-orgs-heading">
            <h2 id="admin-orgs-heading">{ph("Organizacje")}</h2>
            <table className="admin-table">
              <thead>
                <tr><th>{ph("Nazwa")}</th><th>{ph("Profil")}</th><th>{ph("Członkowie")}</th><th>{ph("Dokumenty")}</th><th>{ph("Utworzona")}</th></tr>
              </thead>
              <tbody>
                {data.organizations.map((org) => (
                  <tr key={org.id}>
                    <td>{org.legalName}</td>
                    <td><span className="profile-chip" data-profile={org.profile}>{org.profile}</span></td>
                    <td>{org.members}</td>
                    <td>{org.documents}</td>
                    <td>{formatDate(org.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="panel" aria-labelledby="admin-subs-heading">
            <h2 id="admin-subs-heading">{ph("Subskrypcje i płatności")}</h2>
            <table className="admin-table">
              <thead>
                <tr><th>{ph("Organizacja")}</th><th>{ph("Plan")}</th><th>{ph("Status")}</th><th>{ph("Kwota brutto")}</th><th>{ph("Koniec okresu")}</th></tr>
              </thead>
              <tbody>
                {data.subscriptions.map((sub) => (
                  <tr key={sub.id}>
                    <td>{sub.organizationName}</td>
                    <td>{sub.planId}</td>
                    <td>{sub.status}</td>
                    <td>{money(sub.priceGrossMinor)}</td>
                    <td>{formatDate(sub.currentPeriodEnd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <h3>{ph("Ostatnie zdarzenia webhooków Stripe")}</h3>
            <ul>
              {data.billingEvents.map((event) => (
                <li key={event.id}>{event.type} · {formatDate(event.processedAt)}</li>
              ))}
            </ul>
          </section>

          <section className="panel" aria-labelledby="admin-disputes-heading">
            <h2 id="admin-disputes-heading">{ph("Spory płatnicze (chargebacki)")}</h2>
            <p>
              {ph("Spór trafia tu automatycznie z webhooka Stripe. Termin dowodowy wyznacza Stripe (rodzaj terminu: urzędowy) — dowody wysyła się w panelu Stripe przed jego upływem; tu zaznaczasz wykonane kroki procedury.")}
            </p>
            {data.disputes.length === 0 ? (
              <p className="status-empty">{ph("Brak zarejestrowanych sporów płatniczych.")}</p>
            ) : (
              <ul className="list-rows">
                {data.disputes.map((dispute) => (
                  <li key={dispute.id}>
                    <div>
                      <strong>
                        {dispute.organizationName ?? dispute.stripeDisputeId} ·{" "}
                        {money(dispute.amountMinor)} {dispute.currency}
                      </strong>
                      <br />
                      <small className="row-meta">
                        {ph("Status Stripe")}: {dispute.stripeStatus} · {ph("Status wewnętrzny")}: {dispute.internalStatus}
                        {dispute.evidenceDueBy
                          ? ` · ${ph("Termin dowodowy (urzędowy)")}: ${formatDate(dispute.evidenceDueBy)}`
                          : ` · ${ph("Stripe nie podał terminu dowodowego")}`}
                        {dispute.reason ? ` · ${dispute.reason}` : ""}
                      </small>
                      <ul>
                        {dispute.steps.map((step) => (
                          <li key={step.key}>
                            <label className="checkbox-field">
                              <input
                                type="checkbox"
                                checked={step.done}
                                disabled={busy !== null}
                                onChange={(e) => void act({
                                  action: "dispute-step",
                                  disputeId: dispute.id,
                                  stepKey: step.key,
                                  done: e.target.checked,
                                }, dispute.id)}
                              />
                              <span>{step.title}</span>
                            </label>
                          </li>
                        ))}
                      </ul>
                      <label className="field">
                        <span>{ph("Status wewnętrzny")}</span>
                        <select
                          value={dispute.internalStatus}
                          disabled={busy !== null}
                          onChange={(e) => void act({
                            action: "dispute-status",
                            disputeId: dispute.id,
                            status: e.target.value,
                          }, dispute.id)}
                        >
                          <option value="new">{ph("nowy")}</option>
                          <option value="in_preparation">{ph("w opracowaniu")}</option>
                          <option value="evidence_submitted">{ph("dowody wysłane")}</option>
                          <option value="closed">{ph("zamknięty")}</option>
                        </select>
                      </label>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel" aria-labelledby="admin-privacy-heading">
            <h2 id="admin-privacy-heading">{ph("Kolejka żądań RODO")}</h2>
            <p className="status-empty">
              {ph("Termin odpowiedzi to 30 dni od wpływu. Obsługa żądania wymaga powodu i jest zapisywana w audycie.")}
            </p>
            <table className="admin-table">
              <thead>
                <tr><th>{ph("Rodzaj")}</th><th>{ph("Użytkownik")}</th><th>{ph("Status")}</th><th>{ph("Termin")}</th><th>{ph("Akcja")}</th></tr>
              </thead>
              <tbody>
                {data.privacyRequests.map((request) => (
                  <tr key={request.id} data-overdue={request.overdue || undefined}>
                    <td>{request.type}</td>
                    <td>{request.userEmail}</td>
                    <td>{request.status}{request.overdue ? ` · ${ph("PO TERMINIE")}` : ""}</td>
                    <td>{formatDate(request.dueAt)}</td>
                    <td>
                      <label>
                        {ph("Nowy status")}
                        <select
                          value={requestStatus[request.id] ?? request.status}
                          onChange={(event) => setRequestStatus({ ...requestStatus, [request.id]: event.target.value })}
                        >
                          <option value="submitted">{ph("Złożone")}</option>
                          <option value="in_progress">{ph("W trakcie")}</option>
                          <option value="completed">{ph("Zakończone")}</option>
                          <option value="rejected">{ph("Odrzucone")}</option>
                        </select>
                      </label>
                      <label>
                        {ph("Notatka rozstrzygnięcia")}
                        <input
                          value={resolutionNote[request.id] ?? ""}
                          onChange={(event) => setResolutionNote({ ...resolutionNote, [request.id]: event.target.value })}
                        />
                      </label>
                      <button
                        type="button"
                        disabled={busy === request.id}
                        onClick={() => void act({
                          action: "privacy-request-status",
                          requestId: request.id,
                          status: requestStatus[request.id] ?? request.status,
                          resolutionNote: resolutionNote[request.id] ?? "",
                          ...dangerProps,
                        }, request.id)}
                      >
                        {ph("Zapisz obsługę żądania")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="panel" aria-labelledby="admin-integrations-heading">
            <h2 id="admin-integrations-heading">{ph("Integracje")}</h2>
            <table className="admin-table">
              <thead>
                <tr><th>{ph("Integracja")}</th><th>{ph("Status")}</th><th>{ph("Skonfigurowana")}</th></tr>
              </thead>
              <tbody>
                {data.integrations.map((integration) => (
                  <tr key={integration.id}>
                    <td>{integration.label}</td>
                    <td>{integration.status}</td>
                    <td>{integration.configured ? ph("Tak") : ph("Nie")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="panel" aria-labelledby="admin-agents-heading">
            <h2 id="admin-agents-heading">{ph("Agenci, kolejki i scheduler")}</h2>
            <p>
              {Object.entries(data.agents.operatorTasksByStatus)
                .map(([status, count]) => `${status}: ${count}`)
                .join(" · ")}
            </p>
            <h3>{ph("Zadania dead-letter")}</h3>
            {data.agents.deadLetter.length === 0 ? (
              <p className="status-empty">{ph("Brak zadań dead-letter.")}</p>
            ) : (
              <ul>
                {data.agents.deadLetter.map((task) => (
                  <li key={task.id}>
                    {task.kind} · {task.status} · {task.error ?? "—"}{" "}
                    <button
                      type="button"
                      disabled={busy === task.id}
                      onClick={() => void act({ action: "task-retry", taskId: task.id, ...dangerProps }, task.id)}
                    >
                      {ph("Ponów zadanie")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p>
              <Link href="/settings/system">{ph("Otwórz scheduler i monitoring")}</Link>
            </p>
          </section>

          <section className="panel" aria-labelledby="admin-costs-heading">
            <h2 id="admin-costs-heading">{ph("Koszty operacyjne (bieżący miesiąc)")}</h2>
            <ul>
              <li>{ph("AI")}: {data.costs.aiMonth}</li>
              <li>{ph("SMS (JustSend)")}: {money(data.costs.smsMonthMinor)}</li>
              <li>{ph("Podpisy (AutoSignly)")}: {money(data.costs.signMonthMinor)}</li>
            </ul>
          </section>

          <section className="panel" aria-labelledby="admin-announcements-heading">
            <h2 id="admin-announcements-heading">{ph("Komunikaty systemowe do użytkowników")}</h2>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void act({ action: "announcement-create", title: annTitle, body: annBody, level: annLevel, active: true }, "announcement-create");
              }}
            >
              <label>{ph("Tytuł komunikatu")}<input value={annTitle} onChange={(event) => setAnnTitle(event.target.value)} required /></label>
              <label>{ph("Treść komunikatu")}<textarea value={annBody} onChange={(event) => setAnnBody(event.target.value)} required /></label>
              <label>
                {ph("Poziom komunikatu")}
                <select value={annLevel} onChange={(event) => setAnnLevel(event.target.value)}>
                  <option value="info">{ph("Informacja")}</option>
                  <option value="warning">{ph("Ostrzeżenie")}</option>
                  <option value="critical">{ph("Krytyczny")}</option>
                </select>
              </label>
              <button type="submit" disabled={busy === "announcement-create"}>{ph("Opublikuj komunikat")}</button>
            </form>
            <ul>
              {data.announcements.map((announcement) => (
                <li key={announcement.id}>
                  <strong>{announcement.title}</strong> · {announcement.level} · {announcement.active ? ph("aktywny") : ph("nieaktywny")}
                  {" "}
                  <button
                    type="button"
                    disabled={busy === announcement.id}
                    onClick={() => void act({ action: "announcement-set-active", announcementId: announcement.id, active: !announcement.active, ...dangerProps }, announcement.id)}
                  >
                    {announcement.active ? ph("Wyłącz komunikat") : ph("Włącz komunikat")}
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="panel" aria-labelledby="admin-retention-heading">
            <h2 id="admin-retention-heading">{ph("Retencja danych")}</h2>
            <p>{ph("Podgląd dry-run liczy rekordy po okresach retencji; wykonanie usuwa je z audytem. Aktywny legal hold zawsze wygrywa — chronione kategorie są pomijane.")}</p>
            <button
              type="button"
              disabled={busy === "retention-dry-run"}
              onClick={() => void act({ action: "retention-dry-run" }, "retention-dry-run")}
            >
              {ph("Podgląd czyszczenia (dry-run)")}
            </button>{" "}
            <button
              type="button"
              disabled={busy === "retention-execute"}
              onClick={() => void act({ action: "retention-execute", ...dangerProps }, "retention-execute")}
            >
              {ph("Wykonaj czyszczenie retencyjne")}
            </button>
          </section>

          <section className="panel" aria-labelledby="admin-danger-heading">
            <h2 id="admin-danger-heading">{ph("Strefa niebezpieczna")}</h2>
            <label>
              {ph("Powód akcji (min. 10 znaków, zapisywany w audycie)")}
              <input value={reason} onChange={(event) => setReason(event.target.value)} />
            </label>
            <label>
              <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />{" "}
              {ph("Potwierdzam wykonanie akcji niebezpiecznej")}
            </label>
            <p>
              {ph("Globalny kill switch autonomii")}: {data.killSwitch.globalDisabled ? ph("WŁĄCZONY (autonomia zatrzymana)") : ph("wyłączony")}
            </p>
            <button
              type="button"
              disabled={busy === "kill-switch"}
              onClick={() => void act({ action: "global-kill-switch", disabled: !data.killSwitch.globalDisabled, ...dangerProps }, "kill-switch")}
            >
              {data.killSwitch.globalDisabled ? ph("Wyłącz globalny kill switch") : ph("Włącz globalny kill switch")}
            </button>
          </section>

          <section className="panel" aria-labelledby="admin-audit-heading">
            <h2 id="admin-audit-heading">{ph("Audyt platformy (ostatnie wpisy)")}</h2>
            <table className="admin-table">
              <thead>
                <tr><th>{ph("Czas")}</th><th>{ph("Administrator")}</th><th>{ph("Akcja")}</th><th>{ph("Cel")}</th><th>{ph("Powód")}</th></tr>
              </thead>
              <tbody>
                {data.audit.map((entry) => (
                  <tr key={entry.id}>
                    <td>{formatDate(entry.createdAt)}</td>
                    <td>{entry.adminEmail}</td>
                    <td>{entry.action}</td>
                    <td>{entry.targetType ?? ""} {entry.targetId ?? ""}</td>
                    <td>{entry.reason ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      ) : null}
    </main>
  );
}

"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

interface JobStatus {
  id: string;
  label: string;
  schedule: string;
  missedPolicy: string;
  timeoutSeconds: number;
  configured: boolean;
  nextSlotAt: string;
  lastRun: {
    slotAt: string;
    status: string;
    trigger: string;
    finishedAt: string | null;
    durationMs: number | null;
    error: string | null;
  } | null;
}

interface SystemState {
  jobs: JobStatus[];
  recentRuns: Record<string, unknown>[];
  recentAlerts: Record<string, unknown>[];
  lastDispatchAt: string | null;
  monitoring: Record<string, string>;
  health: {
    status: string;
    components: Record<string, { status: string; detail: string }>;
  };
}

const MONITORING_LABELS: Record<string, string> = {
  sentry: "Raportowanie błędów (Sentry)",
  alertWebhook: "Alerty webhook",
  alertEmail: "Alerty e-mail",
  metricsToken: "Metryki Prometheus",
};

function formatDate(value: unknown): string {
  if (!value) return "—";
  const date = new Date(String(value));
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleString("pl-PL", { timeZone: "Europe/Warsaw" });
}

export default function SystemPage() {
  const [state, setState] = useState<SystemState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/settings/system");
      const data = (await response.json().catch(() => ({}))) as SystemState & {
        error?: string;
      };
      if (!response.ok) throw new Error(data.error ?? "Brak dostępu.");
      setState(data);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Błąd ładowania.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(action: string, jobId?: string) {
    setBusy(jobId ?? action);
    setNotice(null);
    try {
      const response = await fetch("/api/settings/system", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, jobId }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        outcome?: { action: string; error: string | null };
        alert?: { channels: Record<string, string> };
      };
      if (!response.ok) throw new Error(data.error ?? "Akcja nie powiodła się.");
      setNotice(
        data.outcome
          ? `Zadanie: ${data.outcome.action}${data.outcome.error ? ` — ${data.outcome.error}` : ""}`
          : `Alert testowy: ${Object.entries(data.alert?.channels ?? {})
              .map(([channel, status]) => `${channel}=${status}`)
              .join(", ")}`,
      );
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Błąd akcji.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label="Nawigacja">
          <Link href="/">Pulpit</Link>
          <Link href="/operator">OPERATOR</Link>
          <Link href="/settings/security">Bezpieczeństwo</Link>
        </nav>
      </header>
      <section className="hero">
        <p className="eyebrow">SALDO OPERATIONS · P0-12</p>
        <h1>Scheduler i monitoring</h1>
        <p className="lede">
          Zunifikowany harmonogram zadań systemowych, historia przebiegów,
          alerty i stan monitoringu. Widoczne wyłącznie dla administratorów
          platformy (PLATFORM_ADMIN_EMAILS).
        </p>
      </section>
      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="form-ok">{notice}</p> : null}
      {state ? (
        <>
          <section className="card">
            <h2>Stan komponentów: {state.health.status}</h2>
            <ul>
              {Object.entries(state.health.components).map(([name, component]) => (
                <li key={name}>
                  <strong>{name}</strong>: {component.status} — {component.detail}
                </li>
              ))}
            </ul>
            <p>
              Ostatni dispatch: {formatDate(state.lastDispatchAt)}. Dispatcher
              musi być wywoływany co minutę przez zewnętrzny harmonogram albo
              workera (docs/OPERATIONS.md).
            </p>
            <h3>Monitoring</h3>
            <ul>
              {Object.entries(state.monitoring).map(([name, status]) => (
                <li key={name}>
                  {MONITORING_LABELS[name] ?? name}:{" "}
                  {status === "configured" ? "skonfigurowane" : status}
                </li>
              ))}
            </ul>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void act("test-alert")}
            >
              Wyślij alert testowy
            </button>
          </section>

          <section className="card">
            <h2>Zadania systemowe</h2>
            <ul>
              {state.jobs.map((job) => (
                <li key={job.id} style={{ marginBottom: 12 }}>
                  <strong>{job.label}</strong> ({job.id})<br />
                  Harmonogram: {job.schedule}; polityka pominiętych slotów:{" "}
                  {job.missedPolicy}; limit: {job.timeoutSeconds} s
                  {job.configured ? "" : "; NIESKONFIGUROWANE (integracja opcjonalna)"}
                  <br />
                  Następny slot: {formatDate(job.nextSlotAt)}
                  <br />
                  Ostatni przebieg:{" "}
                  {job.lastRun
                    ? `${job.lastRun.status} (${job.lastRun.trigger}), slot ${formatDate(job.lastRun.slotAt)}${job.lastRun.durationMs !== null ? `, ${job.lastRun.durationMs} ms` : ""}${job.lastRun.error ? ` — ${job.lastRun.error}` : ""}`
                    : "brak"}
                  <br />
                  <button
                    type="button"
                    disabled={busy !== null || !job.configured}
                    onClick={() => void act("run-job", job.id)}
                  >
                    Uruchom teraz
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="card">
            <h2>Ostatnie przebiegi</h2>
            <ul>
              {state.recentRuns.map((run, index) => (
                <li key={index}>
                  {String(run.job_id)} · {String(run.status)} ·{" "}
                  {String(run.trigger)} · slot {formatDate(run.slot_at)}
                  {run.error ? ` — ${String(run.error)}` : ""}
                </li>
              ))}
            </ul>
            <h2>Ostatnie alerty</h2>
            <ul>
              {state.recentAlerts.map((alert, index) => (
                <li key={index}>
                  [{String(alert.severity)}] {String(alert.title)} ·{" "}
                  {formatDate(alert.created_at)}
                  {alert.suppressed ? " · wyciszony (cooldown)" : ""} · kanały:{" "}
                  {JSON.stringify(alert.channels)}
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : error ? null : (
        <p>Ładowanie stanu systemu…</p>
      )}
    </main>
  );
}

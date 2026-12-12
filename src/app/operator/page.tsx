"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

interface Organization {
  id: string;
  legalName: string;
  role: string;
}

interface Task {
  id: string;
  kind: string;
  label: string;
  status: string;
  scheduledFor: string;
  attempts: number;
  maxAttempts: number;
  error: string | null;
  result: Record<string, unknown> | null;
  steps: { phase: string; ok: boolean; note: string }[];
  createdByKind: string;
  createdAt: string;
}

interface Schedule {
  id: string;
  kind: string;
  label: string;
  cadence: string;
  hour: number;
  enabled: boolean;
  nextRunAt: string;
  lastRunAt: string | null;
}

const STATUS_LABELS: Record<string, string> = {
  queued: "oczekuje",
  running: "wykonuje się",
  done: "wykonane",
  failed: "dead-letter (błąd po wszystkich próbach)",
  blocked: "zablokowane",
  cancelled: "anulowane",
};

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok) throw new Error(data.error ?? "Żądanie nie powiodło się.");
  return data;
}

export default function OperatorPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [tasks, setTasks] = useState<Task[]>([]);
  const [kinds, setKinds] = useState<{ kind: string; label: string }[]>([]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [boundary, setBoundary] = useState("");
  const [kind, setKind] = useState("refresh-findings");
  const [cadence, setCadence] = useState("daily");
  const [hour, setHour] = useState(7);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string) => {
    const query = `organizationId=${encodeURIComponent(orgId)}`;
    const [queue, scheduleData] = await Promise.all([
      fetchJson<{
        tasks: Task[];
        kinds: { kind: string; label: string }[];
        boundary: string;
      }>(`/api/operator/tasks?${query}`),
      fetchJson<{ schedules: Schedule[] }>(`/api/operator/schedules?${query}`),
    ]);
    setTasks(queue.tasks);
    setKinds(queue.kinds);
    setBoundary(queue.boundary);
    setSchedules(scheduleData.schedules);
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
        if (orgId) await load(orgId);
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : "Brak połączenia z serwerem SALDO.",
        );
      }
    })();
  }, [load]);

  async function act(action: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await action());
      await load(organizationId);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Operacja nie powiodła się.",
      );
    } finally {
      setBusy(false);
    }
  }

  const post = (url: string, body: Record<string, unknown>) =>
    fetchJson<Record<string, unknown>>(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId, ...body }),
    });

  return (
    <main className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label="Nawigacja">
          <Link href="/">Pulpit</Link>
          <Link href="/agents">Agenci</Link>
          <Link href="/learning">LEARNING</Link>
          <Link href="/strategy">Strategia</Link>
          <Link href="/briefing">Briefing</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">SALDO COLLECTIVE · Etap III</p>
        <h1>OPERATOR robi bezpieczną robotę w tle.</h1>
        <p className="lede">
          Kolejka zadań wewnętrznych z harmonogramami, ponownymi próbami i
          śladem PCAFE-lite (plan, kontrola, działanie, weryfikacja, dowód).
          {boundary ? ` ${boundary}` : ""}
        </p>
      </section>

      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="form-ok">{notice}</p> : null}

      {organizations.length > 1 ? (
        <label className="field" style={{ maxWidth: 420, marginBottom: 16 }}>
          <span>Organizacja</span>
          <select
            value={organizationId}
            onChange={(e) => {
              setOrganizationId(e.target.value);
              void load(e.target.value);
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
        <h2>ZAKOLEJKUJ ZADANIE</h2>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
          <label className="field" style={{ minWidth: 320 }}>
            <span>Rodzaj zadania (tylko bezpieczne, wewnętrzne)</span>
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              {kinds.map((item) => (
                <option key={item.kind} value={item.kind}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <button
            className="button"
            disabled={busy || !organizationId}
            onClick={() =>
              void act(async () => {
                const data = await post("/api/operator/tasks", {
                  kind,
                  idempotencyKey: `${kind}:manual:${Date.now()}`,
                });
                return data.created
                  ? "Zadanie zakolejkowane."
                  : "Zadanie o tym kluczu idempotencji już istnieje.";
              })
            }
          >
            Zakolejkuj
          </button>
          <button
            className="button"
            disabled={busy || !organizationId}
            onClick={() =>
              void act(async () => {
                const data = await post("/api/operator/process", { limit: 20 });
                return `Przetworzono kolejkę: wykonane ${String(data.done)}, do ponowienia ${String(data.retried)}, dead-letter ${String(data.failed)}, zablokowane ${String(data.blocked)}.`;
              })
            }
          >
            Przetwórz kolejkę teraz
          </button>
        </div>
      </section>

      <section className="panel">
        <h2>HARMONOGRAMY CYKLICZNE</h2>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginBottom: 16 }}>
          <label className="field" style={{ minWidth: 200 }}>
            <span>Częstotliwość</span>
            <select value={cadence} onChange={(e) => setCadence(e.target.value)}>
              <option value="daily">codziennie</option>
              <option value="weekly">co tydzień</option>
              <option value="monthly">co miesiąc</option>
            </select>
          </label>
          <label className="field" style={{ minWidth: 140 }}>
            <span>Godzina (Europe/Warsaw)</span>
            <input
              type="number"
              min={0}
              max={23}
              value={hour}
              onChange={(e) => setHour(Number(e.target.value))}
            />
          </label>
          <button
            className="button"
            disabled={busy || !organizationId}
            onClick={() =>
              void act(async () => {
                await fetchJson("/api/operator/schedules", {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    organizationId,
                    kind,
                    cadence,
                    hour,
                    enabled: true,
                  }),
                });
                return "Harmonogram zapisany; cron OPERATORA materializuje zadania w terminie.";
              })
            }
          >
            Zapisz harmonogram dla wybranego zadania
          </button>
        </div>
        {schedules.length === 0 ? (
          <p className="status-empty">Brak harmonogramów cyklicznych.</p>
        ) : (
          <ul className="modules">
            {schedules.map((schedule) => (
              <li key={schedule.id} style={{ alignItems: "flex-start" }}>
                <div style={{ display: "grid", gap: 4 }}>
                  <strong>{schedule.label}</strong>
                  <span>
                    {schedule.cadence} o {schedule.hour}:00 ·{" "}
                    {schedule.enabled ? "włączony" : "wyłączony"} · następny:{" "}
                    {schedule.nextRunAt.slice(0, 16).replace("T", " ")} UTC
                    {schedule.lastRunAt
                      ? ` · ostatni: ${schedule.lastRunAt.slice(0, 10)}`
                      : ""}
                  </span>
                </div>
                <button
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await fetchJson("/api/operator/schedules", {
                        method: "PUT",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          organizationId,
                          kind: schedule.kind,
                          cadence: schedule.cadence,
                          hour: schedule.hour,
                          enabled: !schedule.enabled,
                        }),
                      });
                      return schedule.enabled
                        ? "Harmonogram wyłączony."
                        : "Harmonogram włączony.";
                    })
                  }
                >
                  {schedule.enabled ? "Wyłącz" : "Włącz"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <h2>KOLEJKA I HISTORIA ZADAŃ</h2>
        {tasks.length === 0 ? (
          <p className="status-empty">
            Brak zadań. Zakolejkuj pierwsze bezpieczne zadanie wewnętrzne albo
            ustaw harmonogram.
          </p>
        ) : (
          <ul className="modules">
            {tasks.map((task) => (
              <li key={task.id} style={{ alignItems: "flex-start" }}>
                <div style={{ display: "grid", gap: 6 }}>
                  <strong>
                    {task.label} · {STATUS_LABELS[task.status] ?? task.status}
                  </strong>
                  <span>
                    Próby: {task.attempts}/{task.maxAttempts} · źródło:{" "}
                    {task.createdByKind} · termin:{" "}
                    {task.scheduledFor.slice(0, 16).replace("T", " ")} UTC
                  </span>
                  {task.error ? <span>Błąd: {task.error}</span> : null}
                  {task.steps.length > 0 ? (
                    <span>
                      PCAFE-lite:{" "}
                      {task.steps
                        .map((step) => `${step.phase}${step.ok ? " ✓" : " ✗"}`)
                        .join(" → ")}
                    </span>
                  ) : null}
                  {task.steps.map((step, index) => (
                    <span key={index}>
                      [{step.phase}] {step.note}
                    </span>
                  ))}
                </div>
                {task.status === "queued" ? (
                  <button
                    className="button"
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        await post(`/api/operator/tasks/${task.id}/cancel`, {});
                        return "Zadanie anulowane.";
                      })
                    }
                  >
                    Anuluj
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

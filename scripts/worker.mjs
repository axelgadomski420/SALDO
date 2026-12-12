#!/usr/bin/env node
/**
 * SALDO scheduler worker (P0-12): long-running process for hostings
 * that offer a worker dyno/process instead of cron. It pokes the
 * unified dispatcher endpoint on an interval; all claiming,
 * idempotency and alerting live server-side in job_runs, so running
 * several workers (or a worker plus hosting cron) is safe.
 *
 * Required env:
 *   CRON_SECRET   — same secret the app verifies
 *   APP_BASE_URL  — e.g. https://app.saldo.example (default http://127.0.0.1:3000)
 * Optional:
 *   WORKER_INTERVAL_SECONDS — dispatch interval (default 60, min 10)
 *
 * Graceful shutdown on SIGTERM/SIGINT: finishes the in-flight dispatch,
 * then exits 0. Failed dispatches are logged as JSON and retried on
 * the next interval — the dispatcher itself records job failures and
 * raises alerts; a worker that cannot reach the app at all should be
 * caught by the platform's process monitoring (docs/OPERATIONS.md).
 */

const secret = process.env.CRON_SECRET?.trim();
const baseUrl = (process.env.APP_BASE_URL ?? "http://127.0.0.1:3000").replace(
  /\/+$/,
  "",
);
const intervalSeconds = Math.max(
  10,
  Number(process.env.WORKER_INTERVAL_SECONDS ?? "60") || 60,
);

function log(level, event, fields = {}) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    event,
    service: "saldo-worker",
    ...fields,
  });
  if (level === "error" || level === "warn") console.error(line);
  else console.log(line);
}

if (!secret) {
  log("error", "worker_not_configured", {
    detail:
      "Brak CRON_SECRET — worker nie może wywoływać dispatchera. Ustaw ten sam sekret co w aplikacji.",
  });
  process.exit(1);
}

let stopping = false;
let inFlight = null;

async function dispatchOnce() {
  const started = Date.now();
  try {
    const response = await fetch(`${baseUrl}/api/cron/dispatch`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(10 * 60 * 1000),
    });
    const data = await response.json().catch(() => null);
    const outcomes = Array.isArray(data?.outcomes) ? data.outcomes : [];
    const ran = outcomes.filter((o) => o.action === "ran").length;
    const failed = outcomes.filter((o) => o.action === "failed").length;
    log(response.ok ? "info" : "warn", "worker_dispatch", {
      status: response.status,
      durationMs: Date.now() - started,
      ran,
      failed,
    });
  } catch (error) {
    log("error", "worker_dispatch_failed", {
      durationMs: Date.now() - started,
      errorName: error instanceof Error ? error.name : "UnknownError",
      detail:
        "Dispatcher nieosiągalny; ponowna próba w kolejnym interwale. Sloty zostaną nadrobione wg polityki zadań.",
    });
  }
}

async function loop() {
  log("info", "worker_started", { baseUrl, intervalSeconds });
  while (!stopping) {
    inFlight = dispatchOnce();
    await inFlight;
    inFlight = null;
    if (stopping) break;
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, intervalSeconds * 1000);
      const wake = () => {
        clearTimeout(timer);
        resolve();
      };
      process.once("SIGTERM", wake);
      process.once("SIGINT", wake);
    });
  }
  log("info", "worker_stopped", {});
}

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    stopping = true;
    log("info", "worker_shutdown_requested", { signal });
  });
}

await loop();

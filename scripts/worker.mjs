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
 *   WORKER_SHUTDOWN_TIMEOUT_SECONDS — max wait for the in-flight
 *     dispatch after SIGTERM/SIGINT (default 120, min 1); past it the
 *     worker exits anyway instead of hanging until the platform kills
 *     it. The dispatcher slot stays idempotent server-side, so an
 *     abandoned dispatch is safely re-run by the next worker/cron.
 *
 * Graceful shutdown on SIGTERM/SIGINT: finishes the in-flight dispatch
 * (bounded by the shutdown timeout), then exits 0. A second signal
 * forces immediate exit. Failed dispatches are logged as JSON and retried on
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
const shutdownTimeoutSeconds = Math.max(
  1,
  Number(process.env.WORKER_SHUTDOWN_TIMEOUT_SECONDS ?? "120") || 120,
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
// Single wake slot for the sleep between dispatches. The previous
// version registered a fresh process.once(SIGTERM/SIGINT) pair on
// every sleep and never removed it when the timer fired first, so
// listeners accumulated for the life of the process.
let wakeSleep = null;

function sleep(seconds) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      wakeSleep = null;
      resolve();
    }, seconds * 1000);
    wakeSleep = () => {
      clearTimeout(timer);
      wakeSleep = null;
      resolve();
    };
  });
}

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
  log("info", "worker_started", {
    baseUrl,
    intervalSeconds,
    shutdownTimeoutSeconds,
  });
  while (!stopping) {
    inFlight = dispatchOnce();
    await inFlight;
    inFlight = null;
    if (stopping) break;
    await sleep(intervalSeconds);
  }
  log("info", "worker_stopped", {});
}

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    if (stopping) {
      log("warn", "worker_shutdown_forced", { signal });
      process.exit(0);
    }
    stopping = true;
    log("info", "worker_shutdown_requested", { signal });
    // Wake the sleep so an idle worker exits immediately; an
    // in-flight dispatch is awaited by the loop, but only up to the
    // shutdown timeout — after that we exit rather than hang.
    wakeSleep?.();
    if (inFlight) {
      const timer = setTimeout(() => {
        log("warn", "worker_shutdown_timeout", {
          shutdownTimeoutSeconds,
          detail:
            "Dispatch w toku nie zakończył się w limicie; worker kończy pracę, slot dispatchera pozostaje idempotentny.",
        });
        process.exit(0);
      }, shutdownTimeoutSeconds * 1000);
      // Do not keep the process alive just for this timer: if the
      // dispatch finishes first, the loop exits on its own.
      timer.unref();
    }
  });
}

await loop();

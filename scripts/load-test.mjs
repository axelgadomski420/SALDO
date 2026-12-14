#!/usr/bin/env node
/**
 * SALDO load test (Etap E) — local benchmark, no database needed.
 *
 * Default mode (simulation): classifies 10 000 synthetic detection
 * signals with the same rules as src/domain/autonomy-scaling.ts
 * (re-implemented in plain JS because this script must run standalone),
 * dedupes them, orders a priority queue, walks cursor pagination over
 * 10 000 executions, exercises a TTL cache and backpressure decisions.
 * This measures the pure decision layer, not PostgreSQL or HTTP.
 *
 * HTTP mode: set LOAD_TEST_BASE_URL (e.g. http://127.0.0.1:3000) to
 * hammer GET /api/health instead:
 *   LOAD_TEST_REQUESTS    total requests (default 200)
 *   LOAD_TEST_CONCURRENCY parallel workers (default 10)
 *
 * Both modes print one JSON report with p50/p95/p99 latencies.
 * Simulation always exits 0; HTTP mode exits 1 when any request fails
 * or returns non-2xx, so it can gate a staging smoke check.
 */

function percentile(values, p) {
  const sorted = values
    .filter((v) => Number.isFinite(v))
    .sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const clamped = Math.min(100, Math.max(0, p));
  if (sorted.length === 1) return sorted[0];
  const rank = (clamped / 100) * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return sorted[low];
  return sorted[low] + (sorted[high] - sorted[low]) * (rank - low);
}

function summarize(values) {
  const clean = values.filter((v) => Number.isFinite(v) && v >= 0);
  // 4 decimals: per-signal latencies are sub-millisecond and would
  // round to a useless 0.00 at 2 decimals.
  const round2 = (n) => Math.round(n * 10_000) / 10_000;
  if (clean.length === 0) {
    return { count: 0, minMs: null, p50Ms: null, p95Ms: null, p99Ms: null, maxMs: null, meanMs: null };
  }
  return {
    count: clean.length,
    minMs: round2(Math.min(...clean)),
    p50Ms: round2(percentile(clean, 50)),
    p95Ms: round2(percentile(clean, 95)),
    p99Ms: round2(percentile(clean, 99)),
    maxMs: round2(Math.max(...clean)),
    meanMs: round2(clean.reduce((sum, v) => sum + v, 0) / clean.length),
  };
}

/** Deterministic PRNG so runs are comparable (mulberry32). */
function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* Classification mirrors the domain signal rules (priority windows). */
function classify(raw) {
  switch (raw.kind) {
    case "deadline":
      if (raw.days > 7) return null;
      return raw.days < 0 ? "critical" : raw.days <= 2 ? "high" : "normal";
    case "contract-expiry":
      if (raw.days > 30) return null;
      return raw.days < 0 ? "critical" : raw.days <= 7 ? "high" : "normal";
    case "term-expiry":
      if (raw.days > 90) return null;
      return raw.days < 0 ? "critical" : raw.days <= 30 ? "high" : "normal";
    case "anomaly":
      return raw.severity === "critical" ? "critical" : "high";
    case "liquidity-gap":
      if (raw.depthMinor <= 0) return null;
      return raw.days <= 14 ? "critical" : "high";
    default:
      return null;
  }
}

const OPERATOR_PRIORITY = {
  "pcafe-execute": 90,
  "refresh-findings": 60,
  "ksef-sync": 50,
  "generate-briefing": 40,
  "monthly-report": 20,
  "refresh-fx": 10,
};

function runSimulation() {
  const total = 10_000;
  const random = rng(20261214);
  const kinds = ["deadline", "contract-expiry", "term-expiry", "anomaly", "liquidity-gap"];
  const rawSignals = [];
  for (let i = 0; i < total; i += 1) {
    const kind = kinds[Math.floor(random() * kinds.length)];
    rawSignals.push({
      kind,
      // ~10% deliberate dedupe collisions, like repeated scheduler passes.
      dedupeKey: `${kind}:${Math.floor(random() * total * 0.9)}`,
      days: Math.floor(random() * 140) - 20,
      severity: random() < 0.3 ? "critical" : "warning",
      depthMinor: Math.floor(random() * 500_000),
    });
  }

  // Phase 1: classification + dedupe, timed in chunks of 100.
  const classifyLatencies = [];
  const byPriority = { low: 0, normal: 0, high: 0, critical: 0 };
  const seen = new Set();
  let signals = 0;
  let duplicates = 0;
  let filtered = 0;
  for (let start = 0; start < total; start += 100) {
    const chunkStart = performance.now();
    for (const raw of rawSignals.slice(start, start + 100)) {
      const priority = classify(raw);
      if (priority === null) {
        filtered += 1;
        continue;
      }
      if (seen.has(raw.dedupeKey)) {
        duplicates += 1;
        continue;
      }
      seen.add(raw.dedupeKey);
      signals += 1;
      byPriority[priority] += 1;
    }
    classifyLatencies.push((performance.now() - chunkStart) / 100);
  }

  // Phase 2: priority queue ordering (priority desc, scheduled, FIFO).
  const queueKinds = Object.keys(OPERATOR_PRIORITY);
  const queue = Array.from({ length: total }, (_, i) => ({
    priority: OPERATOR_PRIORITY[queueKinds[Math.floor(random() * queueKinds.length)]],
    scheduledFor: Math.floor(random() * 86_400_000),
    createdAt: i,
  }));
  const queueStart = performance.now();
  queue.sort(
    (a, b) =>
      b.priority - a.priority ||
      a.scheduledFor - b.scheduledFor ||
      a.createdAt - b.createdAt,
  );
  const queueSortMs = performance.now() - queueStart;

  // Phase 3: cursor pagination over 10 000 executions, page size 25.
  const executions = Array.from({ length: total }, (_, i) => ({
    createdAt: new Date(1_700_000_000_000 + (total - i) * 1000).toISOString(),
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  }));
  const encodeCursor = (cursor) =>
    Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
  const decodeCursor = (raw) => JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  const pageLatencies = [];
  let pages = 0;
  let cursor = null;
  for (;;) {
    const pageStart = performance.now();
    const after = cursor ? decodeCursor(cursor) : null;
    const page = executions
      .filter(
        (row) =>
          after === null ||
          row.createdAt < after.createdAt ||
          (row.createdAt === after.createdAt && row.id < after.id),
      )
      .slice(0, 26);
    const hasNext = page.length > 25;
    const items = page.slice(0, 25);
    cursor = hasNext
      ? encodeCursor({ createdAt: items[items.length - 1].createdAt, id: items[items.length - 1].id })
      : null;
    pageLatencies.push(performance.now() - pageStart);
    pages += 1;
    if (!hasNext) break;
  }

  // Phase 4: TTL cache (15 s) hit/miss behaviour under repeated reads.
  const cache = new Map();
  let hits = 0;
  let misses = 0;
  const cacheLatencies = [];
  for (let start = 0; start < total; start += 100) {
    const chunkStart = performance.now();
    for (let i = start; i < start + 100; i += 1) {
      const key = `overview:org-${i % 250}:`;
      const entry = cache.get(key);
      if (entry && entry.expiresAt > Date.now()) {
        hits += 1;
      } else {
        misses += 1;
        cache.set(key, { value: i, expiresAt: Date.now() + 15_000 });
      }
    }
    cacheLatencies.push((performance.now() - chunkStart) / 100);
  }

  // Phase 5: backpressure decisions (running vs concurrency 4).
  let run = 0;
  let wait = 0;
  for (let i = 0; i < total; i += 1) {
    const running = Math.floor(random() * 8);
    if (running < 4) run += 1;
    else wait += 1;
  }

  return {
    mode: "simulation",
    note: "Czysta symulacja warstwy decyzyjnej (bez bazy i HTTP); reguły jak src/domain/autonomy-scaling.ts.",
    signals: { total, classified: signals, filtered, duplicates, byPriority },
    queue: { items: total, sortMs: Math.round(queueSortMs * 100) / 100 },
    pagination: { items: total, pageSize: 25, pages },
    cache: { hits, misses, size: cache.size },
    backpressure: { concurrency: 4, run, wait },
    latenciesMs: {
      classifyPerSignal: summarize(classifyLatencies),
      cursorPage: summarize(pageLatencies),
      cachePerRead: summarize(cacheLatencies),
    },
  };
}

async function runHttp(baseUrl) {
  const requests = Math.max(1, Number(process.env.LOAD_TEST_REQUESTS ?? "200") || 200);
  const concurrency = Math.max(
    1,
    Math.min(100, Number(process.env.LOAD_TEST_CONCURRENCY ?? "10") || 10),
  );
  const url = `${baseUrl.replace(/\/+$/, "")}/api/health`;
  const latencies = [];
  const statusCounts = {};
  let errors = 0;
  let next = 0;
  const started = performance.now();
  async function worker() {
    while (next < requests) {
      next += 1;
      const requestStart = performance.now();
      try {
        const response = await fetch(url, {
          signal: AbortSignal.timeout(30_000),
        });
        await response.text();
        statusCounts[response.status] = (statusCounts[response.status] ?? 0) + 1;
        if (!response.ok) errors += 1;
      } catch {
        errors += 1;
        statusCounts.network_error = (statusCounts.network_error ?? 0) + 1;
      }
      latencies.push(performance.now() - requestStart);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, requests) }, () => worker()),
  );
  const durationMs = performance.now() - started;
  return {
    report: {
      mode: "http",
      url,
      requests,
      concurrency,
      durationMs: Math.round(durationMs * 100) / 100,
      requestsPerSecond: Math.round((requests / (durationMs / 1000)) * 100) / 100,
      statusCounts,
      errors,
      latenciesMs: { health: summarize(latencies) },
    },
    errors,
  };
}

const baseUrl = process.env.LOAD_TEST_BASE_URL?.trim();
if (baseUrl) {
  const { report, errors } = await runHttp(baseUrl);
  console.log(JSON.stringify(report, null, 2));
  process.exit(errors > 0 ? 1 : 0);
} else {
  console.log(JSON.stringify(runSimulation(), null, 2));
}

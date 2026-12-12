/**
 * In-process HTTP metrics registry. Stored on globalThis so the
 * middleware bundle and route handlers share one instance in a single
 * Node process. Counts are per-instance by design (Prometheus scrapes
 * each instance); database-derived gauges in the metrics endpoint are
 * the authoritative cross-instance view.
 */

interface Registry {
  requests: Map<string, number>; // "METHOD|statusClass" -> count
  errors: Map<string, number>; // routePath -> count
  durationBuckets: Map<string, number>; // le label -> cumulative count
  durationSumMs: number;
  durationCount: number;
  startedAt: number;
}

export const DURATION_BUCKETS_MS = [
  10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000,
] as const;

const KEY = "__saldo_metrics_registry__";

function registry(): Registry {
  const holder = globalThis as Record<string, unknown>;
  let current = holder[KEY] as Registry | undefined;
  if (!current) {
    current = {
      requests: new Map(),
      errors: new Map(),
      durationBuckets: new Map(),
      durationSumMs: 0,
      durationCount: 0,
      startedAt: Date.now(),
    };
    holder[KEY] = current;
  }
  return current;
}

export function recordHttpRequest(input: {
  method: string;
  status: number | null;
  durationMs: number | null;
}): void {
  const reg = registry();
  const statusClass = input.status
    ? `${Math.floor(input.status / 100)}xx`
    : "unknown";
  const key = `${input.method}|${statusClass}`;
  reg.requests.set(key, (reg.requests.get(key) ?? 0) + 1);
  if (input.durationMs !== null && Number.isFinite(input.durationMs)) {
    reg.durationSumMs += input.durationMs;
    reg.durationCount += 1;
    for (const bucket of DURATION_BUCKETS_MS) {
      if (input.durationMs <= bucket) {
        const label = String(bucket / 1000);
        reg.durationBuckets.set(
          label,
          (reg.durationBuckets.get(label) ?? 0) + 1,
        );
      }
    }
  }
}

export function recordHttpError(routePath: string): void {
  const reg = registry();
  const key = routePath.slice(0, 120) || "unknown";
  reg.errors.set(key, (reg.errors.get(key) ?? 0) + 1);
}

export interface RegistrySnapshot {
  readonly requests: readonly {
    method: string;
    statusClass: string;
    count: number;
  }[];
  readonly errors: readonly { route: string; count: number }[];
  readonly durationBuckets: readonly { le: string; count: number }[];
  readonly durationSumSeconds: number;
  readonly durationCount: number;
  readonly uptimeSeconds: number;
}

export function registrySnapshot(now = Date.now()): RegistrySnapshot {
  const reg = registry();
  return {
    requests: [...reg.requests.entries()].map(([key, count]) => {
      const [method, statusClass] = key.split("|");
      return { method, statusClass, count };
    }),
    errors: [...reg.errors.entries()].map(([route, count]) => ({
      route,
      count,
    })),
    durationBuckets: DURATION_BUCKETS_MS.map((bucket) => ({
      le: String(bucket / 1000),
      count: reg.durationBuckets.get(String(bucket / 1000)) ?? 0,
    })),
    durationSumSeconds: reg.durationSumMs / 1000,
    durationCount: reg.durationCount,
    uptimeSeconds: Math.max(0, (now - reg.startedAt) / 1000),
  };
}

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkReadiness } from "../src/server/health.ts";

// Regresja 2026-12-19: job forecast-evaluation padał na D1 błędem
// „no such table: organization_members" — prawdziwa tabela to
// `memberships` (tak używa jej reszta kodu: auth/members, organizations).
test("scheduler/projects: brak odwołań do nieistniejącej tabeli organization_members", () => {
  for (const file of [
    "src/server/scheduler/service.ts",
    "src/server/projects/service.ts",
  ]) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.ok(
      !source.includes("organization_members"),
      `${file} nadal odwołuje się do organization_members`,
    );
    assert.ok(
      source.includes("memberships"),
      `${file} powinien odwoływać się do memberships`,
    );
  }
});

/* ---------------- health: detection ---------------- */

function readinessPool(detectionRow: {
  last_detection: string | null;
  last_detection_run: string | null;
}) {
  const nowIso = new Date().toISOString();
  return {
    async query(sql: string) {
      if (sql.includes("detection_events")) return { rows: [detectionRow] };
      if (sql.includes("to_regclass")) return { rows: [{ version: 59 }] };
      if (sql.includes("last_job_run")) {
        return { rows: [{ last_job_run: nowIso, last_backup: nowIso }] };
      }
      if (sql.includes("operator_tasks")) {
        return {
          rows: [
            {
              queued: "0",
              running: "0",
              stuck_running: "0",
              oldest_queued_at: null,
            },
          ],
        };
      }
      return { rows: [{ "?column?": 1 }] };
    },
  };
}

test("health detection: przebieg done bez zdarzeń = ok 'brak sygnałów', nie 'nigdy nie uruchomiona'", async () => {
  const now = new Date();
  const pool = readinessPool({
    last_detection: null,
    last_detection_run: new Date(now.getTime() - 5 * 60_000).toISOString(),
  });
  const report = await checkReadiness(pool as never, now);
  assert.equal(report.components.detection.status, "ok");
  assert.match(report.components.detection.detail, /brak sygnałów/);
  assert.ok(!report.components.detection.detail.includes("nie była jeszcze uruchomiona"));
});

test("health detection: job nigdy nie przebiegł = degraded 'nie była jeszcze uruchomiona'", async () => {
  const now = new Date();
  const pool = readinessPool({ last_detection: null, last_detection_run: null });
  const report = await checkReadiness(pool as never, now);
  assert.equal(report.components.detection.status, "degraded");
  assert.match(report.components.detection.detail, /nie była jeszcze uruchomiona/);
});

test("health detection: stary przebieg done bez zdarzeń = degraded z czasem przebiegu", async () => {
  const now = new Date();
  const pool = readinessPool({
    last_detection: null,
    last_detection_run: new Date(now.getTime() - 180 * 60_000).toISOString(),
  });
  const report = await checkReadiness(pool as never, now);
  assert.equal(report.components.detection.status, "degraded");
  assert.match(report.components.detection.detail, /ostatni przebieg detekcji/);
  assert.ok(!report.components.detection.detail.includes("nie była jeszcze uruchomiona"));
});

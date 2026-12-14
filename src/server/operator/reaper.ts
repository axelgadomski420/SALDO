import type { Pool } from "pg";
import {
  OPERATOR_TASK_LEASE_MS,
  decideReap,
} from "@/domain/runtime-guards";
import { appendAudit } from "@/server/audit";

/**
 * F-18 reaper: operator tasks stuck in `running` past their lease are
 * reclaimed — requeued while attempts remain, otherwise moved to
 * dead-letter (`failed`) with the reason in `error` and an audit
 * entry. Previously the health check only *detected* stuck tasks.
 */
export async function reapStuckOperatorTasks(
  pool: Pool,
  now: Date,
): Promise<{ scanned: number; requeued: number; deadLettered: number }> {
  const { rows } = await pool.query(
    `select id, organization_id, status, claimed_at, attempts, max_attempts
       from operator_tasks
      where status = 'running'
        and claimed_at is not null
        and claimed_at < $1::timestamptz - ($2 || ' milliseconds')::interval`,
    [now.toISOString(), String(OPERATOR_TASK_LEASE_MS)],
  );
  let requeued = 0;
  let deadLettered = 0;
  for (const row of rows as {
    id: string;
    organization_id: string;
    status: string;
    claimed_at: string;
    attempts: number;
    max_attempts: number;
  }[]) {
    const decision = decideReap({
      status: row.status,
      claimedAt: row.claimed_at,
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
      now,
    });
    if (decision.action === "leave") continue;
    if (decision.action === "requeue") {
      await pool.query(
        `update operator_tasks
            set status = 'queued', claimed_at = null,
                scheduled_for = now(), error = $2, updated_at = now()
          where id = $1 and status = 'running'`,
        [row.id, decision.reason],
      );
      requeued += 1;
    } else {
      await pool.query(
        `update operator_tasks
            set status = 'failed', claimed_at = null,
                finished_at = now(), error = $2, updated_at = now()
          where id = $1 and status = 'running'`,
        [row.id, decision.reason],
      );
      deadLettered += 1;
    }
    const auditClient = await pool.connect();
    try {
      await appendAudit(auditClient, {
      organizationId: row.organization_id,
      actor: "system:reaper",
      action:
        decision.action === "requeue"
          ? "operator_task.reaped_requeue"
          : "operator_task.reaped_dead_letter",
      subject: row.id,
      occurredAt: now.toISOString(),
        details: { reason: decision.reason },
      });
    } catch {
      // Audit failure must not stop the reaper; the task row itself
      // carries the reap reason in `error`.
    } finally {
      auditClient.release();
    }
  }
  return { scanned: rows.length, requeued, deadLettered };
}

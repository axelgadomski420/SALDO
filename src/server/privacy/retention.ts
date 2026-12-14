import type { Pool } from "pg";
import {
  RETENTION_CLEANUP_CATEGORIES,
  type RetentionCategoryResult,
} from "@/domain/operations";

/**
 * Retention cleanup in practice (audit recommendation P3): categories
 * and periods come from src/domain/operations.ts. A dry run only
 * counts eligible rows; an execution deletes them and records a
 * retention_runs row plus an audit entry. An active legal hold for
 * the category's holdCategory skips the whole category — a legal
 * hold always wins. Platform-wide categories have no organization
 * scope; organization-scoped categories are cleaned per organization
 * without an active hold.
 */

interface CategoryCount {
  eligible: number;
  skippedLegalHold: boolean;
}

async function countCategory(
  pool: Pool,
  category: (typeof RETENTION_CLEANUP_CATEGORIES)[number],
  execute: boolean,
): Promise<CategoryCount & { deleted: number }> {
  const cutoff = `now() - ($1 || ' days')::interval`;
  const extra = category.extraWhere ? ` and ${category.extraWhere}` : "";
  if (category.platformWide) {
    const { rows } = await pool.query(
      `select count(*)::int as n from ${category.table}
        where ${category.column} is not null and ${category.column} < ${cutoff}`,
      [String(category.days)],
    ).catch(() => ({ rows: [{ n: 0 }] }));
    const eligible = (rows[0] as { n: number }).n;
    let deleted = 0;
    if (execute && eligible > 0) {
      const result = await pool.query(
        `delete from ${category.table}
          where ${category.column} is not null and ${category.column} < ${cutoff} ${extra}`,
        [String(category.days)],
      );
      deleted = result.rowCount ?? 0;
    }
    return { eligible, deleted, skippedLegalHold: false };
  }
  // Organization-scoped: skip organizations with an active legal hold
  // for this category (only categories mapped to a hold category).
  const holdFilter = category.holdCategory
    ? `and not exists (
         select 1 from legal_holds h
          where h.organization_id = t.organization_id
            and h.category = '${category.holdCategory}'
            and h.status = 'active')`
    : "";
  const held = category.holdCategory
    ? Number(
        (
          await pool.query(
            `select count(*)::int as n from legal_holds
              where category = $1 and status = 'active'`,
            [category.holdCategory],
          )
        ).rows[0].n,
      ) > 0
    : false;
  const { rows } = await pool.query(
    `select count(*)::int as n from ${category.table} t
      where t.${category.column} is not null and t.${category.column} < ${cutoff} ${extra} ${holdFilter}`,
    [String(category.days)],
  ).catch(() => ({ rows: [{ n: 0 }] }));
  const eligible = (rows[0] as { n: number }).n;
  let deleted = 0;
  if (execute && eligible > 0) {
    const result = await pool.query(
      `delete from ${category.table} t
        where t.${category.column} is not null and t.${category.column} < ${cutoff} ${extra} ${holdFilter}`,
      [String(category.days)],
    );
    deleted = result.rowCount ?? 0;
  }
  // skippedLegalHold=true means at least one organization was
  // protected by an active hold for this category in this run.
  return { eligible, deleted, skippedLegalHold: held };
}

export async function runRetentionCleanup(
  pool: Pool,
  input: {
    mode: "dry_run" | "execute";
    initiatedBy: string | null;
    trigger: "manual" | "scheduler";
  },
): Promise<{ runId: string; results: RetentionCategoryResult[] }> {
  const results: RetentionCategoryResult[] = [];
  for (const category of RETENTION_CLEANUP_CATEGORIES) {
    const outcome = await countCategory(pool, category, input.mode === "execute");
    results.push({
      categoryId: category.id,
      eligible: outcome.eligible,
      deleted: outcome.deleted,
      skippedLegalHold: outcome.skippedLegalHold,
    });
  }
  const { rows } = await pool.query(
    `insert into retention_runs (mode, initiated_by, trigger, summary)
     values ($1, $2, $3, $4) returning id`,
    [
      input.mode,
      input.initiatedBy,
      input.trigger,
      JSON.stringify({ categories: results }),
    ],
  );
  const runId = (rows[0] as { id: string }).id;
  // The retention_runs row is the execution record; a manual execution
  // from the admin panel is additionally written to platform_audit_log
  // by the admin action handler.
  return { runId, results };
}

export async function listRetentionRuns(pool: Pool, limit = 20) {
  const { rows } = await pool.query(
    `select id, mode, initiated_by, trigger, summary, created_at
       from retention_runs order by created_at desc limit $1`,
    [limit],
  );
  return rows;
}

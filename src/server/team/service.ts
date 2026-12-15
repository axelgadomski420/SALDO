import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { AGENTS, type AgentId } from "../../domain/agents.ts";
import {
  maskAmountsForPresentation,
  warsawWeekStart,
} from "../../domain/lumenPlus.ts";
import { warsawWallToUtc } from "../../domain/scheduler.ts";
import { appendAudit } from "../audit.ts";

/**
 * TEAM SHOWCASE (LUMEN+, migracja 0058): „Zespół SALDO” — all 21
 * collective agents as a live showcase on the REAL data of the
 * current organization: role, what the agent watches, this week's
 * findings from agent_findings, this week's runs from agent_runs,
 * RED TEAM verifications and GUARDIAN verdicts from the decision
 * packages. Nothing is invented: an agent without activity shows
 * the explicit state „brak zdarzeń w tym tygodniu”.
 *
 * Presentation mode (for a client meeting) shows the same screen
 * with money amounts masked in free text and counts aggregated;
 * it is reachable inside the organization or through a read-only
 * share link (SHA-256 of the token in the DB, expiry + revoke).
 */

export class TeamError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "TeamError";
    this.status = status;
  }
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value ?? "");
}

async function audit(
  client: PoolClient,
  organizationId: string,
  actor: string,
  action: string,
  subject: string,
  details: Record<string, string> = {},
): Promise<void> {
  await appendAudit(client, {
    organizationId,
    actor,
    action,
    subject,
    occurredAt: new Date().toISOString(),
    details,
  });
}

export interface TeamFindingView {
  readonly title: string;
  readonly severity: string;
  readonly status: string;
  readonly createdAt: string;
}

export interface TeamAgentView {
  readonly id: AgentId;
  readonly name: string;
  readonly responsibility: string;
  readonly tools: readonly string[];
  readonly weekFindings: number;
  readonly weekOpen: number;
  readonly weekCritical: number;
  readonly weekRuns: number;
  readonly lastRunAt: string | null;
  readonly lastRunStatus: string | null;
  /** Empty means the honest zero state — never a fabricated number. */
  readonly latestFindings: readonly TeamFindingView[];
  readonly hasActivity: boolean;
}

export interface TeamShowcase {
  readonly organization: { id: string; legalName: string; kind: string };
  readonly mode: "internal" | "presentation";
  readonly weekStart: string;
  readonly agents: readonly TeamAgentView[];
  readonly totals: {
    readonly findings: number;
    readonly open: number;
    readonly critical: number;
    readonly runs: number;
    readonly activeAgents: number;
  };
  readonly verifications: {
    readonly redTeamChecked: number;
    readonly redTeamDiscrepancies: number;
    readonly decisionPackages: number;
    readonly guardianBlocks: number;
    readonly guardianWarnings: number;
  };
}

export async function getTeamShowcase(
  pool: Pool,
  organizationId: string,
  mode: "internal" | "presentation",
): Promise<TeamShowcase> {
  const { rows: orgRows } = await pool.query(
    `select id, legal_name, kind from organizations where id = $1`,
    [organizationId],
  );
  const org = orgRows[0] as
    | { id: string; legal_name: string; kind: string }
    | undefined;
  if (!org) throw new TeamError(404, "Organizacja nie istnieje.");
  const weekStart = warsawWeekStart(new Date());
  // Początek tygodnia warszawskiego jako chwila UTC, liczona po stronie
  // aplikacji — porównanie chwil działa identycznie na PostgreSQL i D1
  // (wcześniej: (… at time zone 'Europe/Warsaw')::date, tylko PG).
  const [wy, wm, wd] = weekStart.split("-").map(Number);
  const weekStartInstant = warsawWallToUtc(wy, wm, wd, 0, 0).toISOString();
  const inWeek = `created_at >= $2`;

  const { rows: findingStats } = await pool.query(
    `select agent_id,
            count(*)::int as total,
            count(*) filter (where status = 'open')::int as open_count,
            count(*) filter (where severity = 'critical')::int as critical_count
       from agent_findings
      where organization_id = $1 and ${inWeek}
      group by agent_id`,
    [organizationId, weekStartInstant],
  );
  const statsByAgent = new Map<string, Record<string, unknown>>(
    (findingStats as Record<string, unknown>[]).map((row) => [
      row.agent_id as string,
      row,
    ]),
  );
  const { rows: runStats } = await pool.query(
    `select agent_id, count(*)::int as runs,
            max(started_at) as last_run_at
       from agent_runs
      where organization_id = $1
        and started_at >= $2
      group by agent_id`,
    [organizationId, weekStartInstant],
  );
  const runsByAgent = new Map<string, Record<string, unknown>>(
    (runStats as Record<string, unknown>[]).map((row) => [
      row.agent_id as string,
      row,
    ]),
  );
  const { rows: lastRuns } = await pool.query(
    // distinct on → row_number(): przenośne między PostgreSQL a D1
    // (port D1, docs/D1_PORT.md) — ostatni przebieg per agent.
    `select agent_id, status, started_at
       from (select agent_id, status, started_at,
                    row_number() over (
                      partition by agent_id order by started_at desc) as rn
               from agent_runs
              where organization_id = $1) latest
      where rn = 1
      order by agent_id`,
    [organizationId],
  );
  const lastRunByAgent = new Map<string, Record<string, unknown>>(
    (lastRuns as Record<string, unknown>[]).map((row) => [
      row.agent_id as string,
      row,
    ]),
  );
  const { rows: latest } = await pool.query(
    `select agent_id, title, severity, status, created_at
       from (
         select agent_id, title, severity, status, created_at,
                row_number() over (
                  partition by agent_id order by created_at desc
                ) as rn
           from agent_findings
          where organization_id = $1 and ${inWeek}
       ) ranked
      where rn <= 3
      order by agent_id, created_at desc`,
    [organizationId, weekStartInstant],
  );
  const latestByAgent = new Map<string, TeamFindingView[]>();
  for (const row of latest as Record<string, unknown>[]) {
    const agentId = row.agent_id as string;
    const title = row.title as string;
    const view: TeamFindingView = {
      title:
        mode === "presentation"
          ? maskAmountsForPresentation(title)
          : title,
      severity: row.severity as string,
      status: row.status as string,
      createdAt: iso(row.created_at),
    };
    const list = latestByAgent.get(agentId) ?? [];
    list.push(view);
    latestByAgent.set(agentId, list);
  }

  const agents: TeamAgentView[] = AGENTS.map((agent) => {
    const stats = statsByAgent.get(agent.id);
    const runs = runsByAgent.get(agent.id);
    const last = lastRunByAgent.get(agent.id);
    const weekFindings = Number(stats?.total ?? 0);
    const weekRuns = Number(runs?.runs ?? 0);
    return {
      id: agent.id,
      name: agent.name,
      responsibility: agent.responsibility,
      tools: agent.tools,
      weekFindings,
      weekOpen: Number(stats?.open_count ?? 0),
      weekCritical: Number(stats?.critical_count ?? 0),
      weekRuns,
      lastRunAt: last ? iso(last.started_at) : null,
      lastRunStatus: (last?.status as string | null) ?? null,
      latestFindings: latestByAgent.get(agent.id) ?? [],
      hasActivity: weekFindings > 0 || weekRuns > 0,
    };
  });

  const { rows: redTeam } = await pool.query(
    `select count(*)::int as checked,
            count(*) filter (where status = 'discrepancy')::int as discrepancies
       from red_team_verifications
      where organization_id = $1
        and checked_at >= $2`,
    [organizationId, weekStartInstant],
  );
  const { rows: packages } = await pool.query(
    `select count(*)::int as total,
            count(*) filter (
              where guardian->>'verdict' = 'block')::int as blocks,
            count(*) filter (
              where guardian->>'verdict' = 'warn')::int as warnings
       from decision_packages
      where organization_id = $1 and ${inWeek}`,
    [organizationId, weekStartInstant],
  );

  return {
    organization: { id: org.id, legalName: org.legal_name, kind: org.kind },
    mode,
    weekStart,
    agents,
    totals: {
      findings: agents.reduce((sum, a) => sum + a.weekFindings, 0),
      open: agents.reduce((sum, a) => sum + a.weekOpen, 0),
      critical: agents.reduce((sum, a) => sum + a.weekCritical, 0),
      runs: agents.reduce((sum, a) => sum + a.weekRuns, 0),
      activeAgents: agents.filter((a) => a.hasActivity).length,
    },
    verifications: {
      redTeamChecked: Number(redTeam[0]?.checked ?? 0),
      redTeamDiscrepancies: Number(redTeam[0]?.discrepancies ?? 0),
      decisionPackages: Number(packages[0]?.total ?? 0),
      guardianBlocks: Number(packages[0]?.blocks ?? 0),
      guardianWarnings: Number(packages[0]?.warnings ?? 0),
    },
  };
}

/* ---------------------------- share links --------------------------- */

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface TeamShowLinkView {
  readonly id: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
  readonly createdAt: string;
  readonly active: boolean;
}

export async function createTeamShowLink(
  pool: Pool,
  organizationId: string,
  userId: string,
): Promise<{ token: string; link: TeamShowLinkView }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000);
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into team_show_links (organization_id, token_hash, created_by, expires_at)
       values ($1,$2,$3,$4)
       returning id, expires_at, revoked_at, created_at`,
      [organizationId, tokenHash(token), userId, expiresAt.toISOString()],
    );
    await audit(client, organizationId, userId, "team.show_link_created", rows[0].id as string, {
      expiresAt: expiresAt.toISOString(),
    });
    await client.query("commit");
    const row = rows[0] as Record<string, unknown>;
    return {
      token,
      link: {
        id: row.id as string,
        expiresAt: iso(row.expires_at),
        revokedAt: null,
        createdAt: iso(row.created_at),
        active: true,
      },
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function listTeamShowLinks(
  pool: Pool,
  organizationId: string,
): Promise<TeamShowLinkView[]> {
  const { rows } = await pool.query(
    `select id, expires_at, revoked_at, created_at from team_show_links
      where organization_id = $1
      order by created_at desc limit 10`,
    [organizationId],
  );
  const now = Date.now();
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    expiresAt: iso(row.expires_at),
    revokedAt: row.revoked_at ? iso(row.revoked_at) : null,
    createdAt: iso(row.created_at),
    active:
      !row.revoked_at && new Date(row.expires_at as string).getTime() > now,
  }));
}

export async function revokeTeamShowLink(
  pool: Pool,
  organizationId: string,
  userId: string,
  linkId: string,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rowCount } = await client.query(
      `update team_show_links set revoked_at = now()
        where id = $1 and organization_id = $2 and revoked_at is null`,
      [linkId, organizationId],
    );
    if (!rowCount) {
      throw new TeamError(404, "Link pokazu nie istnieje albo był już odwołany.");
    }
    await audit(client, organizationId, userId, "team.show_link_revoked", linkId);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Resolve a share token to its organization, or null when invalid. */
export async function resolveTeamShowLink(
  pool: Pool,
  token: string,
): Promise<{ organizationId: string } | null> {
  if (!token || token.length < 20 || token.length > 200) return null;
  const { rows } = await pool.query(
    `select organization_id from team_show_links
      where token_hash = $1 and revoked_at is null and expires_at > now()`,
    [tokenHash(token)],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  return row ? { organizationId: row.organization_id as string } : null;
}

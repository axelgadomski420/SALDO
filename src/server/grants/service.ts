import { readFile } from "node:fs/promises";
import type { Pool } from "pg";
import {
  allGrantSources,
  applicationCompleteness,
  buildCoverLetter,
  defaultApplicationChecklist,
  parseFeedItems,
  scoreGrantMatch,
  submissionChannel,
  type GrantCallProfile,
  type GrantChecklistItem,
  type OrgGrantProfile,
} from "@/domain/grants";
import { createZip, type ZipEntry } from "@/domain/privacy";
import { appendAudit } from "@/server/audit";

/** appendAudit needs a transaction client (advisory lock + hash chain). */
async function audit(
  pool: Pool,
  organizationId: string,
  userId: string,
  action: string,
  subject: string,
  details: Record<string, string>,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await appendAudit(client, {
      organizationId,
      actor: userId,
      action,
      subject,
      occurredAt: new Date().toISOString(),
      details,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
import { fixturesAllowed } from "@/server/productionGuard";

/**
 * GRANTS MONITORING service (GRANT agent extension).
 *
 * Feeds: only RSS/API sources that actually exist — operator-configured
 * feeds (SALDO_GRANT_FEEDS) and, in non-production, a fixture feed file
 * (SALDO_GRANT_FIXTURE_FILE, labelled source 'fixture'). Portal sources
 * have no verified feed and are never fetched; their runs are recorded
 * as not_configured so the UI shows the honest state. Feed items land
 * as candidates: a human promotes a candidate into a call after reading
 * the regulation and entering the real deadline — SALDO never guesses
 * deadlines, budgets or eligibility from feed descriptions.
 */

export class GrantsError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const PROFILE_BY_KIND: Record<string, OrgGrantProfile["profile"]> = {
  personal: "PRIVATE",
  jdg: "JDG",
  company: "COMPANY",
  ngo: "FOUNDATION",
};

export async function orgGrantProfile(
  pool: Pool,
  organizationId: string,
): Promise<OrgGrantProfile & { legalName: string }> {
  const { rows } = await pool.query(
    `select o.kind, o.legal_name, np.subtype, gp.region, gp.industries
       from organizations o
       left join ngo_profiles np on np.organization_id = o.id
       left join grant_preferences gp on gp.organization_id = o.id
      where o.id = $1`,
    [organizationId],
  );
  const row = rows[0] as
    | {
        kind: string;
        legal_name: string;
        subtype: OrgGrantProfile["ngoSubtype"];
        region: string | null;
        industries: string[] | null;
      }
    | undefined;
  if (!row) throw new GrantsError(404, "Nie znaleziono organizacji.");
  return {
    profile: PROFILE_BY_KIND[row.kind] ?? "COMPANY",
    ngoSubtype: row.subtype ?? null,
    region: row.region ?? null,
    industries: Array.isArray(row.industries) ? row.industries : [],
    legalName: row.legal_name,
  };
}

async function fetchFeedXml(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { accept: "application/rss+xml, application/atom+xml, text/xml" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

export interface FeedRefreshResult {
  readonly sourceId: string;
  readonly status: "ok" | "error" | "not_configured";
  readonly itemsNew: number;
  readonly error?: string;
}

export async function refreshGrantFeeds(
  pool: Pool,
  organizationId: string,
  userId: string,
): Promise<readonly FeedRefreshResult[]> {
  const results: FeedRefreshResult[] = [];
  const sources = allGrantSources(process.env.SALDO_GRANT_FEEDS);
  const feedSources = sources.filter((s) => s.channel === "rss" && s.feedUrl);
  // Fixture feed (tests/dev only, hard-blocked on production).
  const fixturePath = process.env.SALDO_GRANT_FIXTURE_FILE?.trim();
  const work: { sourceId: string; load: () => Promise<string> }[] =
    feedSources.map((s) => ({
      sourceId: s.id,
      load: () => fetchFeedXml(s.feedUrl as string),
    }));
  if (fixturePath && fixturesAllowed()) {
    work.push({
      sourceId: "fixture-rss",
      load: () => readFile(fixturePath, "utf8"),
    });
  }
  if (work.length === 0) {
    for (const source of sources) {
      await pool.query(
        `insert into grant_feed_runs (organization_id, source_id, status, created_by)
         values ($1,$2,'not_configured',$3)`,
        [organizationId, source.id, userId],
      );
      results.push({ sourceId: source.id, status: "not_configured", itemsNew: 0 });
    }
    return results;
  }
  for (const item of work) {
    try {
      const xml = await item.load();
      const candidates = parseFeedItems(xml);
      let itemsNew = 0;
      for (const candidate of candidates) {
        const inserted = await pool.query(
          `insert into grant_feed_candidates
             (organization_id, source_id, title, link, published_at, description)
           values ($1,$2,$3,$4,$5,$6)
           on conflict (organization_id, source_id, link) do nothing
           returning id`,
          [organizationId, item.sourceId, candidate.title, candidate.link,
           candidate.publishedAt, candidate.description],
        );
        if (inserted.rows.length > 0) itemsNew += 1;
      }
      await pool.query(
        `insert into grant_feed_runs (organization_id, source_id, status, items_new, created_by)
         values ($1,$2,'ok',$3,$4)`,
        [organizationId, item.sourceId, itemsNew, userId],
      );
      results.push({ sourceId: item.sourceId, status: "ok", itemsNew });
    } catch (error) {
      const message = error instanceof Error ? error.message : "feed error";
      await pool.query(
        `insert into grant_feed_runs (organization_id, source_id, status, error, created_by)
         values ($1,$2,'error',$3,$4)`,
        [organizationId, item.sourceId, message.slice(0, 300), userId],
      );
      results.push({ sourceId: item.sourceId, status: "error", itemsNew: 0, error: message });
    }
  }
  await audit(pool, organizationId, userId, "grants.feeds.refresh",
    organizationId, { sources: String(results.length) });
  return results;
}

interface CallRow {
  id: string;
  title: string;
  grantor: string;
  deadline: string;
  deadline_type: GrantCallProfile["deadlineType"];
  target_groups: GrantCallProfile["targetGroups"];
  regions: string[];
  industries: string[];
  max_amount_minor: string | number | null;
  status: string;
}

export async function recomputeGrantMatches(
  pool: Pool,
  organizationId: string,
  userId: string,
): Promise<{ matched: number; alerts: number }> {
  const org = await orgGrantProfile(pool, organizationId);
  const today = new Date().toISOString().slice(0, 10);
  const { rows } = await pool.query(
    `select id, title, grantor, deadline::text as deadline, deadline_type,
            target_groups, regions, industries, max_amount_minor, status
       from grant_calls
      where organization_id = $1 and status = 'open'`,
    [organizationId],
  );
  let alerts = 0;
  for (const row of rows as CallRow[]) {
    const match = scoreGrantMatch(org, {
      targetGroups: row.target_groups ?? [],
      regions: row.regions ?? [],
      industries: row.industries ?? [],
      maxAmountMinor: row.max_amount_minor === null ? null : Number(row.max_amount_minor),
      deadline: row.deadline,
      deadlineType: row.deadline_type,
    }, today);
    await pool.query(
      `insert into grant_matches
         (organization_id, call_id, score, eligible, reasons, days_to_deadline, computed_at)
       values ($1,$2,$3,$4,$5,$6, now())
       on conflict (organization_id, call_id) do update
         set score = excluded.score, eligible = excluded.eligible,
             reasons = excluded.reasons,
             days_to_deadline = excluded.days_to_deadline,
             computed_at = now()`,
      [organizationId, row.id, match.score, match.eligible,
       JSON.stringify(match.reasons), match.daysToDeadline],
    );
    if (match.alert) {
      const { rows: owners } = await pool.query(
        `select user_id from memberships
          where organization_id = $1 and role in ('owner', 'admin')`,
        [organizationId],
      );
      for (const owner of owners as { user_id: string }[]) {
        const inserted = await pool.query(
          `insert into notifications
             (organization_id, user_id, dedupe_key, priority, title, body, href)
           select $1, $2, $3, 'high', $4, $5, '/ngo'
            where not exists (
              select 1 from notifications
               where organization_id = $1 and user_id = $2 and dedupe_key = $3
                 and created_at > now() - interval '7 days')
           returning id`,
          [organizationId, owner.user_id, `grant-deadline-${row.id}`,
           `Nabór grantowy kończy się za ${match.daysToDeadline} dni`,
           `„${row.title}” (${row.grantor}) — dopasowanie ${match.score}/100, termin ${row.deadline} (termin urzędowy z regulaminu).`],
        );
        if (inserted.rows.length > 0) alerts += 1;
      }
    }
  }
  await audit(pool, organizationId, userId, "grants.matches.recompute",
    organizationId, { matched: String(rows.length), alerts: String(alerts) });
  return { matched: rows.length, alerts };
}

/* --------------------------- applications ---------------------------- */

export async function createGrantApplication(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: { callId: string; requestedMinor?: number | null },
): Promise<{ applicationId: string; items: number }> {
  const org = await orgGrantProfile(pool, organizationId);
  const { rows } = await pool.query(
    `select id, title from grant_calls where organization_id = $1 and id = $2`,
    [organizationId, input.callId],
  );
  const call = rows[0] as { id: string; title: string } | undefined;
  if (!call) throw new GrantsError(404, "Nie znaleziono naboru.");
  const client = await pool.connect();
  try {
    await client.query("begin");
    const created = await client.query(
      `insert into grant_applications
         (organization_id, call_id, title, requested_minor, created_by)
       values ($1,$2,$3,$4,$5) returning id`,
      [organizationId, call.id, call.title,
       input.requestedMinor ?? null, userId],
    );
    const applicationId = (created.rows[0] as { id: string }).id;
    const checklist = defaultApplicationChecklist(org);
    let sort = 0;
    for (const item of checklist) {
      sort += 1;
      await client.query(
        `insert into grant_application_items
           (application_id, organization_id, label, kind, required, sort)
         values ($1,$2,$3,$4,$5,$6)`,
        [applicationId, organizationId, item.label, item.kind, item.required, sort],
      );
    }
    await appendAudit(client, {
      organizationId,
      actor: userId,
      action: "grants.application.create",
      subject: applicationId,
      occurredAt: new Date().toISOString(),
      details: { callId: call.id, items: String(checklist.length) },
    });
    await client.query("commit");
    return { applicationId, items: checklist.length };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

async function loadApplication(
  pool: Pool,
  organizationId: string,
  applicationId: string,
): Promise<{
  application: Record<string, unknown>;
  items: GrantChecklistItem[];
}> {
  const { rows } = await pool.query(
    `select id, call_id, title, status, requested_minor, project_budget_minor,
            own_contribution_minor, ai_assisted, package_generated_at,
            submitted_at, submission_note, created_at
       from grant_applications
      where organization_id = $1 and id = $2`,
    [organizationId, applicationId],
  );
  const application = rows[0] as Record<string, unknown> | undefined;
  if (!application) throw new GrantsError(404, "Nie znaleziono kompletu wniosku.");
  const itemsResult = await pool.query(
    `select id, label, kind, required, status, document_id
       from grant_application_items
      where application_id = $1 order by sort`,
    [applicationId],
  );
  const items = (itemsResult.rows as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    label: String(r.label),
    kind: r.kind as GrantChecklistItem["kind"],
    required: Boolean(r.required),
    status: r.status as GrantChecklistItem["status"],
    documentId: (r.document_id as string | null) ?? null,
  }));
  return { application, items };
}

export async function markApplicationReady(
  pool: Pool,
  organizationId: string,
  userId: string,
  applicationId: string,
): Promise<void> {
  const { application, items } = await loadApplication(pool, organizationId, applicationId);
  const completeness = applicationCompleteness(items);
  if (!completeness.ready) {
    throw new GrantsError(
      422,
      `Komplet niegotowy — brakuje wymaganych pozycji: ${completeness.missingRequired.join("; ")}. Status „gotowy” jest blokowany do czasu uzupełnienia.`,
    );
  }
  // Budget coherence: requested + own contribution must not exceed the
  // declared project budget when all three are known.
  const requested = application.requested_minor === null ? null : Number(application.requested_minor);
  const own = application.own_contribution_minor === null ? null : Number(application.own_contribution_minor);
  const budget = application.project_budget_minor === null ? null : Number(application.project_budget_minor);
  if (requested !== null && own !== null && budget !== null && requested + own > budget) {
    throw new GrantsError(
      422,
      "Budżet niespójny: wnioskowana kwota + wkład własny przekraczają budżet projektu. Popraw kwoty przed oznaczeniem kompletu jako gotowy.",
    );
  }
  await pool.query(
    `update grant_applications set status = 'ready', updated_at = now()
      where organization_id = $1 and id = $2 and status = 'draft'`,
    [organizationId, applicationId],
  );
  await audit(pool, organizationId, userId, "grants.application.ready",
    applicationId, {});
}

export async function buildApplicationPackage(
  pool: Pool,
  organizationId: string,
  userId: string,
  applicationId: string,
): Promise<{ zip: Buffer; filename: string }> {
  const org = await orgGrantProfile(pool, organizationId);
  const { application, items } = await loadApplication(pool, organizationId, applicationId);
  const completeness = applicationCompleteness(items);
  const { rows: callRows } = await pool.query(
    `select title, grantor, deadline::text as deadline, regulation_url, submission_url
       from grant_calls where organization_id = $1 and id = $2`,
    [organizationId, application.call_id],
  );
  const call = callRows[0] as {
    title: string; grantor: string; deadline: string;
    regulation_url: string | null; submission_url: string | null;
  };
  const letter = buildCoverLetter({
    organizationName: org.legalName,
    callTitle: call.title,
    grantor: call.grantor,
    requestedMinor: application.requested_minor === null
      ? null
      : Number(application.requested_minor),
    language: "pl",
    aiAssisted: Boolean(application.ai_assisted),
  });
  const channel = submissionChannel();
  const manifest = {
    package: "SALDO grant application package",
    generatedAt: new Date().toISOString(),
    organization: org.legalName,
    call: {
      title: call.title,
      grantor: call.grantor,
      deadline: call.deadline,
      deadlineType: "official",
      regulationUrl: call.regulation_url,
      submissionUrl: call.submission_url,
    },
    completeness: {
      percent: completeness.percent,
      requiredPresent: completeness.requiredPresent,
      requiredTotal: completeness.requiredTotal,
      missingRequired: completeness.missingRequired,
      ready: completeness.ready,
    },
    submission: {
      mode: channel.mode,
      reason: channel.reasonPl,
      status: application.status,
    },
    items: items.map((i) => ({
      label: i.label, kind: i.kind, required: i.required,
      status: i.status, documentId: i.documentId,
    })),
  };
  const entries: ZipEntry[] = [
    { name: "manifest.json", data: Buffer.from(JSON.stringify(manifest, null, 2)) },
    { name: "pismo-przewodnie.txt", data: Buffer.from(letter) },
    {
      name: "lista-kontrolna.txt",
      data: Buffer.from(
        items.map((i) => `[${i.status === "present" ? "x" : " "}] ${i.label}${i.required ? " (wymagane)" : ""}`).join("\n") + "\n",
      ),
    },
  ];
  // Linked documents stay in the SALDO document store (bytes are not
  // duplicated into the package); the package lists them with their
  // Evidence IDs so the human attaches the originals when submitting.
  const docIds = items.map((i) => i.documentId).filter(Boolean) as string[];
  if (docIds.length > 0) {
    const { rows: docs } = await pool.query(
      `select id, evidence_id, original_filename, sha256 from documents
        where organization_id = $1 and id = any($2::uuid[])`,
      [organizationId, docIds],
    );
    const lines = (docs as { evidence_id: string; original_filename: string | null; sha256: string }[])
      .map((d) => `${d.evidence_id}  ${d.original_filename ?? "(bez nazwy)"}  sha256:${d.sha256}`);
    entries.push({
      name: "zalaczniki/DOKUMENTY-W-SALDO.txt",
      data: Buffer.from(
        "Dokumenty powiazane z kompletem znajduja sie w module Dokumenty SALDO:\n"
        + lines.join("\n")
        + "\nDolacz oryginaly przy skladaniu wniosku oficjalna droga.\n",
      ),
    });
  }
  const zip = createZip(entries, new Date());
  await pool.query(
    `update grant_applications set package_generated_at = now(), updated_at = now()
      where organization_id = $1 and id = $2`,
    [organizationId, applicationId],
  );
  await audit(pool, organizationId, userId, "grants.application.package",
    applicationId, { completenessPercent: String(completeness.percent) });
  return { zip, filename: `saldo-wniosek-${applicationId.slice(0, 8)}.zip` };
}

export async function markApplicationSubmittedManual(
  pool: Pool,
  organizationId: string,
  userId: string,
  applicationId: string,
  note: string,
): Promise<void> {
  const { items } = await loadApplication(pool, organizationId, applicationId);
  const completeness = applicationCompleteness(items);
  if (!completeness.ready) {
    throw new GrantsError(
      422,
      `Nie można oznaczyć złożenia — brakuje wymaganych pozycji: ${completeness.missingRequired.join("; ")}.`,
    );
  }
  const { rows } = await pool.query(
    `update grant_applications
        set status = 'submitted_manual', submitted_at = now(),
            submission_note = $3, updated_at = now()
      where organization_id = $1 and id = $2 and status = 'ready'
      returning id`,
    [organizationId, applicationId, note || null],
  );
  if (rows.length === 0) {
    throw new GrantsError(
      409,
      "Komplet musi mieć status „gotowy” przed oznaczeniem złożenia ręcznego. SALDO nie zapisuje złożenia bez kompletu i akceptacji człowieka.",
    );
  }
  await audit(pool, organizationId, userId,
    "grants.application.submitted_manual", applicationId,
    { note: note.slice(0, 200) });
}

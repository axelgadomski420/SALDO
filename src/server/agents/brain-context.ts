import type { Pool } from "pg";
import type { BrainContext } from "@/domain/brain";

/**
 * Loads real organization data for the SALDO BRAIN agents. Every query
 * is tenant-scoped; missing tables in older deployments degrade to
 * empty context via the caller's catch, never to invented data.
 */
export async function loadBrainContext(
  pool: Pool,
  organizationId: string,
  asOf: string,
): Promise<BrainContext> {
  const [
    memory, cases, deadlines, documents, extractions, duplicateNames,
    packages, payables, supplierGrowth, supplierConcentration,
    grantCalls, grantProjects, grantDeadlines, expiringCases,
  ] = await Promise.all([
    pool.query(
      `select id, topic, content, verification_status, importance,
              valid_until::text as valid_until, status
         from memory_records
        where organization_id = $1 and status in ('active', 'expired')
        order by importance desc, created_at desc limit 500`,
      [organizationId],
    ),
    pool.query(
      `select c.id, c.number, c.title, c.institution, c.status,
              count(distinct i.id) filter (
                where i.required and i.status = 'missing')::int as missing,
              count(distinct s.id) filter (
                where s.status = 'blocked')::int as blocked
         from cases c
         left join case_checklist_items i on i.case_id = c.id
         left join case_steps s on s.case_id = c.id
        where c.organization_id = $1
          and c.status not in ('completed', 'rejected')
        group by c.id order by c.updated_at desc limit 100`,
      [organizationId],
    ),
    pool.query(
      `select d.id, d.case_id, c.number as case_number, d.title,
              d.due_date::text as due_date, d.kind, d.confirmed
         from case_deadlines d join cases c on c.id = d.case_id
        where d.organization_id = $1 and d.status = 'open'
          and c.status not in ('completed', 'rejected')
        order by d.due_date limit 100`,
      [organizationId],
    ),
    pool.query(
      `select id, evidence_id, received_at from documents
        where organization_id = $1 and kind = 'unclassified'
          and status <> 'rejected'
        order by received_at limit 100`,
      [organizationId],
    ),
    pool.query(
      `select e.id, d.evidence_id, e.status
         from document_extractions e join documents d on d.id = e.document_id
        where e.organization_id = $1
          and e.status in ('pending', 'needs_review', 'needs_ocr_provider')
        order by e.created_at limit 100`,
      [organizationId],
    ),
    pool.query(
      `select original_filename as filename, count(*)::int as n,
              array_agg(id::text) as ids
         from documents
        where organization_id = $1 and original_filename is not null
          and status <> 'rejected'
        group by original_filename having count(*) > 1
        order by count(*) desc limit 20`,
      [organizationId],
    ),
    pool.query(
      `select id, recipient_name, amount_minor, title,
              due_date::text as due_date, status
         from payment_packages
        where organization_id = $1 and status in ('prepared', 'accepted_by_human')
        order by created_at desc limit 100`,
      [organizationId],
    ),
    pool.query(
      `select document_id as id, seller_name, invoice_number, gross_minor,
              (sale_date + interval '14 days')::date::text as due_date
         from purchase_invoice_data
        where organization_id = $1 and gross_minor is not null
          and sale_date is not null
          and sale_date + interval '14 days' < $2::date
        order by sale_date limit 50`,
      [organizationId, asOf],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] })),
    pool.query(
      `select seller_name,
              coalesce(sum(gross_minor) filter (
                where issue_date > $2::date - interval '90 days'), 0)::bigint as recent,
              coalesce(sum(gross_minor) filter (
                where issue_date <= $2::date - interval '90 days'
                  and issue_date > $2::date - interval '180 days'), 0)::bigint as previous
         from purchase_invoice_data
        where organization_id = $1 and seller_name is not null
          and gross_minor is not null and issue_date is not null
        group by seller_name`,
      [organizationId, asOf],
    ),
    pool.query(
      `select seller_name, sum(gross_minor)::bigint as total
         from purchase_invoice_data
        where organization_id = $1 and seller_name is not null
          and gross_minor is not null
          and issue_date > $2::date - interval '365 days'
        group by seller_name order by total desc limit 20`,
      [organizationId, asOf],
    ),
    pool.query(
      `select id, title, grantor, deadline::text as deadline, status,
              eligibility_notes
         from grant_calls where organization_id = $1
        order by deadline limit 100`,
      [organizationId],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] })),
    pool.query(
      `select p.id, p.name, p.status, p.period_end::text as period_end,
              p.grant_amount_minor,
              coalesce(sum(a.allocated_minor), 0)::bigint as allocated
         from grant_projects p
         left join project_cost_allocations a
           on a.project_id = p.id and a.funding_source = 'grant'
           and a.eligibility_status = 'eligible'
        where p.organization_id = $1
        group by p.id order by p.period_end limit 100`,
      [organizationId],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] })),
    pool.query(
      `select d.id, p.name as project_name, d.title,
              d.due_date::text as due_date, d.status
         from grant_deadlines d join grant_projects p on p.id = d.project_id
        where d.organization_id = $1 and d.status <> 'done'
        order by d.due_date limit 100`,
      [organizationId],
    ),
    pool.query(
      `select d.id, c.title as label, d.due_date::text as due_date
         from case_deadlines d join cases c on c.id = d.case_id
        where d.organization_id = $1 and d.status = 'open'
          and d.kind = 'contractual'
        order by d.due_date limit 50`,
      [organizationId],
    ),
  ]);

  // MEMORY conflicts: same topic, distinct active contents.
  const byTopic = new Map<string, { ids: string[]; contents: Set<string> }>();
  const stale: BrainContext["memory"]["stale"][number][] = [];
  const unverifiedImportant: BrainContext["memory"]["unverifiedImportant"][number][] = [];
  for (const row of memory.rows) {
    const topic = row.topic as string;
    if (row.status === "active") {
      const entry = byTopic.get(topic.toLowerCase()) ?? { ids: [], contents: new Set() };
      entry.ids.push(row.id as string);
      entry.contents.add(row.content as string);
      byTopic.set(topic.toLowerCase(), entry);
    }
    if (
      row.status === "expired" ||
      row.verification_status === "stale" ||
      (row.valid_until !== null && (row.valid_until as string) < asOf)
    ) {
      stale.push({
        id: row.id as string, topic,
        validUntil: (row.valid_until as string | null) ?? null,
      });
    }
    if (row.verification_status === "unverified" && Number(row.importance) >= 4) {
      unverifiedImportant.push({
        id: row.id as string, topic, importance: Number(row.importance),
      });
    }
  }
  const conflicts = [...byTopic.entries()]
    .filter(([, entry]) => entry.contents.size > 1)
    .map(([topic, entry]) => ({
      topic, recordIds: entry.ids, contents: [...entry.contents],
    }));

  // PAYMENT duplicates among prepared/accepted packages.
  const normalize = (value: string) =>
    value.trim().toLowerCase().replace(/\s+/g, " ");
  const seen = new Map<string, string>();
  const packagesMapped = packages.rows.map((row) => {
    const key = `${normalize(row.recipient_name as string)}|${Number(row.amount_minor)}|${normalize(row.title as string)}`;
    const duplicateOf = seen.get(key) ?? null;
    if (!duplicateOf) seen.set(key, row.id as string);
    return {
      id: row.id as string,
      recipientName: row.recipient_name as string,
      amountMinor: Number(row.amount_minor),
      title: row.title as string,
      dueDate: (row.due_date as string | null) ?? null,
      status: row.status as string,
      duplicateOf,
    };
  });

  const supplierTotal = supplierConcentration.rows.reduce(
    (sum, row) => sum + Number(row.total), 0,
  );

  return {
    asOf,
    memory: { conflicts, stale, unverifiedImportant },
    government: {
      cases: cases.rows.map((row) => ({
        id: row.id as string, number: row.number as string,
        title: row.title as string,
        institution: (row.institution as string | null) ?? null,
        status: row.status as string,
        missingDocuments: Number(row.missing),
        blockedSteps: Number(row.blocked),
      })),
      deadlines: deadlines.rows.map((row) => ({
        id: row.id as string, caseId: row.case_id as string,
        caseNumber: row.case_number as string, title: row.title as string,
        dueDate: row.due_date as string, kind: row.kind as string,
        confirmed: row.confirmed === true,
      })),
    },
    document: {
      unclassified: documents.rows.map((row) => ({
        id: row.id as string, evidenceId: row.evidence_id as string,
        receivedAt: new Date(row.received_at as string | Date).toISOString(),
      })),
      incompleteExtractions: extractions.rows.map((row) => ({
        id: row.id as string, evidenceId: row.evidence_id as string,
        status: row.status as string,
      })),
      duplicateNames: duplicateNames.rows.map((row) => ({
        filename: row.filename as string, count: Number(row.n),
        ids: (row.ids as string[]) ?? [],
      })),
      expiring: expiringCases.rows.map((row) => ({
        id: row.id as string, label: row.label as string,
        dueDate: row.due_date as string,
      })),
    },
    payment: {
      packages: packagesMapped,
      overduePayables: payables.rows.map((row) => ({
        id: row.id as string,
        sellerName: (row.seller_name as string | null) ?? null,
        invoiceNumber: (row.invoice_number as string | null) ?? null,
        grossMinor: row.gross_minor === null ? null : Number(row.gross_minor),
        dueDate: (row.due_date as string | null) ?? null,
      })),
    },
    supplier: {
      priceGrowth: supplierGrowth.rows
        .map((row) => ({
          sellerName: row.seller_name as string,
          recentMinor: Number(row.recent),
          previousMinor: Number(row.previous),
        }))
        .filter((item) =>
          item.previousMinor >= 100_00 &&
          item.recentMinor > item.previousMinor * 1.3)
        .map((item) => ({
          ...item,
          growthPercent: Math.round(
            ((item.recentMinor - item.previousMinor) / item.previousMinor) * 100,
          ),
        })),
      expiringContracts: expiringCases.rows.map((row) => ({
        id: row.id as string, label: row.label as string,
        endDate: row.due_date as string,
      })),
      concentration: supplierConcentration.rows.map((row) => ({
        sellerName: row.seller_name as string,
        totalMinor: Number(row.total),
        sharePercent: supplierTotal > 0
          ? Math.round((Number(row.total) / supplierTotal) * 100) : 0,
      })),
    },
    grant: {
      calls: grantCalls.rows.map((row) => ({
        id: row.id as string, title: row.title as string,
        grantor: row.grantor as string, deadline: row.deadline as string,
        status: row.status as string,
        eligibilityNotes: (row.eligibility_notes as string | null) ?? null,
      })),
      projects: grantProjects.rows.map((row) => ({
        id: row.id as string, name: row.name as string,
        status: row.status as string, periodEnd: row.period_end as string,
        grantAmountMinor: Number(row.grant_amount_minor),
        allocatedMinor: Number(row.allocated),
      })),
      deadlines: grantDeadlines.rows.map((row) => ({
        id: row.id as string, projectName: row.project_name as string,
        title: row.title as string, dueDate: row.due_date as string,
        status: row.status as string,
      })),
    },
  };
}

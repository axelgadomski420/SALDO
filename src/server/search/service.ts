import type { Pool } from "pg";
import {
  SEARCH_RESULTS_PER_CATEGORY,
  escapeLikePattern,
  normalizeSearchQuery,
  type SearchCategory,
} from "../../domain/search.ts";

export interface SearchResultItem {
  category: SearchCategory;
  id: string;
  title: string;
  detail: string | null;
  href: string;
}

export interface SearchResponse {
  query: string;
  results: SearchResultItem[];
  counts: Record<SearchCategory, number>;
}

/**
 * Org-scoped global search for the Command Palette. Every query is
 * bound to the guarded organization — the palette can never surface
 * another tenant's data. Matching is a plain ILIKE over the fields
 * users actually remember (invoice number, buyer, counterparty name
 * or NIP, case number/title, task title, document filename/Evidence
 * ID); prefix matches sort first inside each category.
 */
export async function searchOrganization(
  pool: Pool,
  organizationId: string,
  rawQuery: unknown,
): Promise<SearchResponse> {
  const query = normalizeSearchQuery(rawQuery);
  const counts: Record<SearchCategory, number> = {
    invoice: 0,
    counterparty: 0,
    case: 0,
    task: 0,
    document: 0,
  };
  if (query === null) {
    return { query: "", results: [], counts };
  }
  const pattern = `%${escapeLikePattern(query)}%`;
  const prefix = `${escapeLikePattern(query)}%`;
  const limit = SEARCH_RESULTS_PER_CATEGORY;
  const results: SearchResultItem[] = [];

  const invoices = await pool.query(
    `select id, number, buyer_name, status, gross_minor, currency
       from sales_invoices
      where organization_id = $1
        and (number ilike $2 escape '\\' or buyer_name ilike $2 escape '\\')
      order by case when number ilike $3 escape '\\' then 0 else 1 end,
               issue_date desc
      limit $4`,
    [organizationId, pattern, prefix, limit],
  );
  for (const row of invoices.rows as Record<string, unknown>[]) {
    counts.invoice += 1;
    results.push({
      category: "invoice",
      id: row.id as string,
      title: row.number as string,
      detail: `${row.buyer_name} · ${row.status}`,
      href: "/invoices",
    });
  }

  const counterparties = await pool.query(
    `select id, name, nip, kind
       from counterparties
      where organization_id = $1 and merged_into_id is null
        and (name ilike $2 escape '\\' or coalesce(nip, '') ilike $2 escape '\\')
      order by case when name ilike $3 escape '\\' then 0 else 1 end, name asc
      limit $4`,
    [organizationId, pattern, prefix, limit],
  );
  for (const row of counterparties.rows as Record<string, unknown>[]) {
    counts.counterparty += 1;
    results.push({
      category: "counterparty",
      id: row.id as string,
      title: row.name as string,
      detail: row.nip ? `NIP ${row.nip}` : (row.kind as string),
      href: "/crm",
    });
  }

  const cases = await pool.query(
    `select id, number, title, status, institution
       from cases
      where organization_id = $1
        and (number ilike $2 escape '\\' or title ilike $2 escape '\\')
      order by case when number ilike $3 escape '\\' then 0 else 1 end,
               updated_at desc
      limit $4`,
    [organizationId, pattern, prefix, limit],
  );
  for (const row of cases.rows as Record<string, unknown>[]) {
    counts.case += 1;
    results.push({
      category: "case",
      id: row.id as string,
      title: `${row.number}: ${row.title}`,
      detail: (row.institution as string | null) ?? (row.status as string),
      href: "/cases",
    });
  }

  const tasks = await pool.query(
    `select id, title, status, due_date::text as due_date
       from command_tasks
      where organization_id = $1
        and status in ('pending', 'in_progress', 'blocked')
        and title ilike $2 escape '\\'
      order by due_date nulls last, created_at desc
      limit $3`,
    [organizationId, pattern, limit],
  );
  for (const row of tasks.rows as Record<string, unknown>[]) {
    counts.task += 1;
    results.push({
      category: "task",
      id: row.id as string,
      title: row.title as string,
      detail: row.due_date ? `${row.status} · ${row.due_date}` : (row.status as string),
      href: "/command",
    });
  }

  const documents = await pool.query(
    `select id, evidence_id, original_filename, status
       from documents
      where organization_id = $1
        and (coalesce(original_filename, '') ilike $2 escape '\\'
             or evidence_id ilike $2 escape '\\')
      order by received_at desc
      limit $3`,
    [organizationId, pattern, limit],
  );
  for (const row of documents.rows as Record<string, unknown>[]) {
    counts.document += 1;
    results.push({
      category: "document",
      id: row.id as string,
      title: (row.original_filename as string | null) ?? (row.evidence_id as string),
      detail: row.evidence_id as string,
      href: "/documents",
    });
  }

  return { query, results, counts };
}

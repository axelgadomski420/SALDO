/**
 * Global search (Command Palette, Premium Masterpiece 2026-12-15).
 *
 * The palette searches ONLY data that already exists in the user's
 * organization — invoices, counterparties, cases, tasks, documents —
 * through one org-scoped API. This module holds the pure rules:
 * query normalization and the per-category result cap. No indexing of
 * anything outside the organization, no cross-tenant results, ever:
 * the server query always carries organization_id of the guarded org.
 */

export const SEARCH_MIN_QUERY_LENGTH = 2;
export const SEARCH_MAX_QUERY_LENGTH = 100;
export const SEARCH_RESULTS_PER_CATEGORY = 8;

export type SearchCategory =
  | "invoice"
  | "counterparty"
  | "case"
  | "task"
  | "document";

export const SEARCH_CATEGORIES: readonly SearchCategory[] = [
  "invoice",
  "counterparty",
  "case",
  "task",
  "document",
];

/**
 * Normalize a raw palette query: trim, collapse whitespace, cap the
 * length. Returns null when the query is too short to search with —
 * the API answers an empty result set instead of scanning everything.
 */
export function normalizeSearchQuery(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const query = raw.trim().replace(/\s+/g, " ").slice(0, SEARCH_MAX_QUERY_LENGTH);
  return query.length >= SEARCH_MIN_QUERY_LENGTH ? query : null;
}

/** Escape a user query for a PostgreSQL ILIKE pattern (with `\`). */
export function escapeLikePattern(query: string): string {
  return query.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

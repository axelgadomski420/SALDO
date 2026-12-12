/**
 * Append-only audit trail with a hash chain: every event commits to the hash
 * of the previous one, so silent edits or deletions are detectable.
 * The hash function is injected (SHA-256 in production) to keep this module
 * environment-agnostic and unit-testable.
 */
export interface AuditEventInput {
  readonly organizationId: string;
  readonly actor: string; // user id or agent id
  readonly action: string;
  readonly subject: string;
  readonly occurredAt: string; // ISO 8601
  readonly details?: Readonly<Record<string, string>>;
}

export interface AuditEvent extends AuditEventInput {
  readonly sequence: number;
  readonly previousHash: string;
  readonly hash: string;
}

export type HashFn = (canonical: string) => string;

export const GENESIS_HASH = "0".repeat(64);

export function canonicalEvent(
  input: AuditEventInput,
  sequence: number,
  previousHash: string,
): string {
  const details = Object.entries(input.details ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join(";");
  return [
    sequence,
    previousHash,
    input.organizationId,
    input.actor,
    input.action,
    input.subject,
    input.occurredAt,
    details,
  ].join("|");
}

export function appendAuditEvent(
  chain: readonly AuditEvent[],
  input: AuditEventInput,
  hash: HashFn,
): AuditEvent {
  const previous = chain[chain.length - 1];
  const sequence = previous ? previous.sequence + 1 : 1;
  const previousHash = previous ? previous.hash : GENESIS_HASH;
  return {
    ...input,
    sequence,
    previousHash,
    hash: hash(canonicalEvent(input, sequence, previousHash)),
  };
}

export function verifyAuditChain(
  chain: readonly AuditEvent[],
  hash: HashFn,
): boolean {
  let previousHash = GENESIS_HASH;
  for (const [index, event] of chain.entries()) {
    if (event.sequence !== index + 1) return false;
    if (event.previousHash !== previousHash) return false;
    if (event.hash !== hash(canonicalEvent(event, event.sequence, previousHash))) {
      return false;
    }
    previousHash = event.hash;
  }
  return true;
}

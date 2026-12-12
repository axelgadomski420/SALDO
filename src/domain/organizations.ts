/**
 * Organization kinds drive which accounting engine, tax obligations and
 * reporting apply. There is no single universal posting scheme for everyone.
 */
export type OrganizationKind = "jdg" | "company" | "ngo";

export type TaxRegime =
  | "kpir" // podatkowa księga przychodów i rozchodów
  | "ryczalt" // ryczałt od przychodów ewidencjonowanych
  | "full-accounting"; // księgi rachunkowe

export type Role = "owner" | "admin" | "accountant" | "viewer" | "agent";

export type Permission =
  | "organization:manage"
  | "members:manage"
  | "documents:read"
  | "documents:write"
  | "ledger:read"
  | "ledger:post"
  | "payments:prepare"
  | "payments:execute"
  | "audit:read"
  | "autonomy:manage";

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: [
    "organization:manage",
    "members:manage",
    "documents:read",
    "documents:write",
    "ledger:read",
    "ledger:post",
    "payments:prepare",
    "payments:execute",
    "audit:read",
    "autonomy:manage",
  ],
  admin: [
    "members:manage",
    "documents:read",
    "documents:write",
    "ledger:read",
    "audit:read",
  ],
  accountant: [
    "documents:read",
    "documents:write",
    "ledger:read",
    "ledger:post",
    "payments:prepare",
    "audit:read",
  ],
  viewer: ["documents:read", "ledger:read"],
  // Agents never hold standing payment or autonomy rights. Execution requires
  // a short-lived, scoped mandate token issued after Guardian verification.
  agent: ["documents:read", "ledger:read", "payments:prepare"],
};

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function defaultTaxRegime(kind: OrganizationKind): TaxRegime {
  switch (kind) {
    case "jdg":
      return "kpir";
    case "company":
    case "ngo":
      return "full-accounting";
  }
}

/**
 * Organization kinds drive which accounting engine, tax obligations and
 * reporting apply. There is no single universal posting scheme for everyone.
 */
export type OrganizationKind = "personal" | "jdg" | "company" | "ngo";

export type TaxRegime =
  | "none" // osoba prywatna: brak ewidencji działalności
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
  | "autonomy:manage"
  | "autonomy:read"
  | "ai:use"
  | "ai:manage"
  | "twin:read"
  | "agents:run"
  | "tax:read"
  | "tax:manage"
  | "briefing:read"
  | "briefing:manage"
  | "ngo:read"
  | "ngo:manage"
  | "reports:read"
  | "reports:manage"
  | "legal:read"
  | "legal:manage"
  | "identity:read"
  | "identity:manage"
  | "contracts:read"
  | "contracts:manage"
  | "operator:read"
  | "operator:manage"
  | "learning:read"
  | "learning:manage"
  | "billing:read"
  | "billing:manage"
  | "privacy:read"
  | "privacy:manage"
  | "onboarding:read"
  | "onboarding:manage"
  | "import:write"
  | "assets:read"
  | "assets:manage"
  | "hr:read"
  | "hr:manage"
  | "payroll:run"
  | "api:read"
  | "api:manage"
  | "statements:read"
  | "statements:manage"
  | "inventory:read"
  | "inventory:manage"
  | "ecommerce:read"
  | "ecommerce:manage"
  | "crm:read"
  | "crm:manage"
  | "collections:read"
  | "collections:manage"
  | "sales:read"
  | "sales:manage"
  | "cases:read"
  | "cases:manage"
  | "mailbox:read"
  | "mailbox:manage"
  | "zus:read"
  | "zus:manage"
  | "memory:read"
  | "memory:manage"
  | "command:read"
  | "command:manage"
  | "household:read"
  | "household:manage"
  | "governance:read"
  | "governance:manage"
  | "controlling:read"
  | "controlling:manage"
  | "projects:read"
  | "projects:manage"
  | "financing:read"
  | "financing:manage"
  | "automation:read"
  | "automation:manage"
  | "vehicles:read"
  | "vehicles:manage"
  | "core:read"
  | "core:manage"
  | "lifecycle:read"
  | "lifecycle:manage"
  | "team:read";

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
    "autonomy:read",
    "ai:use",
    "ai:manage",
    "twin:read",
    "agents:run",
    "tax:read",
    "tax:manage",
    "briefing:read",
    "briefing:manage",
    "ngo:read",
    "ngo:manage",
    "reports:read",
    "reports:manage",
    "statements:read",
    "statements:manage",
    "legal:read",
    "legal:manage",
    "identity:read",
    "identity:manage",
    "contracts:read",
    "contracts:manage",
    "operator:read",
    "operator:manage",
    "autonomy:read",
    "learning:read",
    "learning:manage",
    "billing:read",
    "billing:manage",
    "privacy:read",
    "privacy:manage",
    "onboarding:read",
    "onboarding:manage",
    "import:write",
    "assets:read",
    "assets:manage",
    "inventory:read",
    "inventory:manage",
    "ecommerce:read",
    "ecommerce:manage",
    "crm:read",
    "crm:manage",
    "collections:read",
    "collections:manage",
    "sales:read",
    "sales:manage",
    "cases:read",
    "cases:manage",
    "mailbox:read",
    "mailbox:manage",
    "zus:read",
    "zus:manage",
    "memory:read",
    "memory:manage",
    "command:read",
    "command:manage",
    "household:read",
    "household:manage",
    "governance:read",
    "governance:manage",
    "controlling:read",
    "controlling:manage",
    "projects:read",
    "projects:manage",
    "financing:read",
    "financing:manage",
    "automation:read",
    "automation:manage",
    "vehicles:read",
    "vehicles:manage",
    "core:read",
    "core:manage",
    "lifecycle:read",
    "team:read",
    "lifecycle:manage",
    "hr:read",
    "hr:manage",
    "payroll:run",
    "api:read",
    "api:manage",
  ],
  admin: [
    "members:manage",
    "documents:read",
    "documents:write",
    "ledger:read",
    "audit:read",
    "ai:use",
    "ai:manage",
    "twin:read",
    "agents:run",
    "tax:read",
    "tax:manage",
    "briefing:read",
    "briefing:manage",
    "ngo:read",
    "ngo:manage",
    "reports:read",
    "reports:manage",
    "statements:read",
    "statements:manage",
    "legal:read",
    "legal:manage",
    "identity:read",
    "identity:manage",
    "contracts:read",
    "contracts:manage",
    "operator:read",
    "operator:manage",
    "autonomy:read",
    "learning:read",
    "learning:manage",
    "billing:read",
    "billing:manage",
    "privacy:read",
    "onboarding:read",
    "onboarding:manage",
    "import:write",
    "assets:read",
    "assets:manage",
    "inventory:read",
    "inventory:manage",
    "ecommerce:read",
    "ecommerce:manage",
    "crm:read",
    "crm:manage",
    "collections:read",
    "collections:manage",
    "sales:read",
    "sales:manage",
    "cases:read",
    "cases:manage",
    "mailbox:read",
    "mailbox:manage",
    "zus:read",
    "zus:manage",
    "memory:read",
    "memory:manage",
    "command:read",
    "command:manage",
    "household:read",
    "household:manage",
    "governance:read",
    "governance:manage",
    "controlling:read",
    "controlling:manage",
    "projects:read",
    "projects:manage",
    "financing:read",
    "financing:manage",
    "automation:read",
    "automation:manage",
    "vehicles:read",
    "vehicles:manage",
    "core:read",
    "core:manage",
    "lifecycle:read",
    "team:read",
    "lifecycle:manage",
    "hr:read",
    "hr:manage",
    "payroll:run",
    "api:read",
    "api:manage",
  ],
  accountant: [
    "documents:read",
    "documents:write",
    "ledger:read",
    "ledger:post",
    "payments:prepare",
    "audit:read",
    "ai:use",
    "twin:read",
    "agents:run",
    "tax:read",
    "tax:manage",
    "briefing:read",
    "ngo:read",
    "ngo:manage",
    "reports:read",
    "reports:manage",
    "statements:read",
    "statements:manage",
    "legal:read",
    "legal:manage",
    "identity:read",
    "contracts:read",
    "operator:read",
    "operator:manage",
    "autonomy:read",
    "learning:read",
    "learning:manage",
    "billing:read",
    "onboarding:read",
    "import:write",
    "assets:read",
    "assets:manage",
    "inventory:read",
    "inventory:manage",
    "ecommerce:read",
    "ecommerce:manage",
    "crm:read",
    "crm:manage",
    "collections:read",
    "collections:manage",
    "sales:read",
    "sales:manage",
    "cases:read",
    "cases:manage",
    "mailbox:read",
    "mailbox:manage",
    "zus:read",
    "zus:manage",
    "memory:read",
    "memory:manage",
    "command:read",
    "command:manage",
    "household:read",
    "household:manage",
    "governance:read",
    "controlling:read",
    "controlling:manage",
    "projects:read",
    "projects:manage",
    "financing:read",
    "financing:manage",
    "automation:read",
    "automation:manage",
    "vehicles:read",
    "vehicles:manage",
    "core:read",
    "core:manage",
    "lifecycle:read",
    "team:read",
    "lifecycle:manage",
        "hr:read",
    "payroll:run",
  ],
  viewer: ["command:read", "memory:read", "zus:read", "cases:read", "mailbox:read", "sales:read", "collections:read", "crm:read", "ecommerce:read", "inventory:read", "statements:read", "assets:read", "documents:read", "ledger:read", "twin:read", "tax:read", "briefing:read", "ngo:read", "reports:read", "legal:read", "identity:read", "contracts:read", "household:read", "governance:read", "controlling:read", "projects:read", "financing:read", "automation:read", "vehicles:read", "core:read", "lifecycle:read", "team:read", "operator:read", "learning:read", "onboarding:read", "autonomy:read"],
  // Agents never hold standing payment or autonomy rights. Execution requires
  // a short-lived, scoped mandate token issued after Guardian verification.
  agent: ["command:read", "memory:read", "zus:read", "cases:read", "mailbox:read", "sales:read", "collections:read", "crm:read", "ecommerce:read", "inventory:read", "statements:read", "assets:read", "documents:read", "ledger:read", "payments:prepare", "ai:use", "twin:read", "tax:read", "ngo:read", "reports:read", "legal:read", "identity:read", "contracts:read", "household:read", "governance:read", "controlling:read", "projects:read", "financing:read", "automation:read", "vehicles:read", "core:read", "lifecycle:read", "operator:read", "learning:read", "autonomy:read"],
};

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function defaultTaxRegime(kind: OrganizationKind): TaxRegime {
  switch (kind) {
    case "personal":
      return "none";
    case "jdg":
      return "kpir";
    case "company":
    case "ngo":
      return "full-accounting";
  }
}

/** Tax regimes a kind may legally run in this product model. */
export function allowedTaxRegimes(kind: OrganizationKind): readonly TaxRegime[] {
  // A sole trader may choose KPiR, ryczałt or voluntarily full accounting.
  // Companies and NGOs in SALDO run full accounting (księgi rachunkowe).
  if (kind === "personal") return ["none"];
  return kind === "jdg"
    ? ["kpir", "ryczalt", "full-accounting"]
    : ["full-accounting"];
}

export function normalizeNip(raw: string): string {
  return raw.replace(/[\s-]/g, "");
}

/**
 * Polish NIP checksum: weights 6,5,7,2,3,4,5,6,7 over the first nine
 * digits; the sum mod 11 must equal the tenth digit (remainder 10 is
 * never a valid NIP).
 */
export function isValidNip(raw: string): boolean {
  const nip = normalizeNip(raw);
  if (!/^\d{10}$/.test(nip)) return false;
  const weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  const sum = weights.reduce((acc, w, i) => acc + w * Number(nip[i]), 0);
  const remainder = sum % 11;
  return remainder !== 10 && remainder === Number(nip[9]);
}

export interface OrganizationInput {
  readonly kind: OrganizationKind;
  readonly legalName: string;
  readonly nip: string | null;
  readonly taxRegime: TaxRegime;
}

export type OrganizationValidation =
  | { readonly ok: true; readonly value: OrganizationInput }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

const KINDS: readonly string[] = ["personal", "jdg", "company", "ngo"];
const REGIMES: readonly string[] = ["none", "kpir", "ryczalt", "full-accounting"];

export function validateOrganizationInput(input: {
  kind?: unknown;
  legalName?: unknown;
  nip?: unknown;
  taxRegime?: unknown;
}): OrganizationValidation {
  const errors: Record<string, string> = {};

  const kind = typeof input.kind === "string" ? input.kind : "";
  if (!KINDS.includes(kind)) {
    errors.kind = "Wybierz rodzaj konta: osoba prywatna, JDG, spółka albo NGO.";
  }

  const legalName = typeof input.legalName === "string" ? input.legalName.trim() : "";
  if (legalName.length < 2) errors.legalName = "Podaj nazwę organizacji.";
  if (legalName.length > 200) errors.legalName = "Nazwa może mieć najwyżej 200 znaków.";

  // Companies and NGOs always hold a NIP (required for tax and KSeF), so it
  // is mandatory at onboarding. A sole trader may register before their NIP
  // is confirmed in SALDO, so it is optional here and required before any
  // tax/KSeF operation.
  const nipRaw = typeof input.nip === "string" ? normalizeNip(input.nip) : "";
  let nip: string | null = null;
  if (nipRaw) {
    if (isValidNip(nipRaw)) nip = nipRaw;
    else errors.nip = "NIP jest nieprawidłowy (błędna suma kontrolna).";
  } else if (kind === "company" || kind === "ngo") {
    errors.nip = "NIP jest wymagany dla spółki i organizacji NGO.";
  }

  let taxRegime: TaxRegime | undefined;
  if (input.taxRegime !== undefined && input.taxRegime !== null && input.taxRegime !== "") {
    if (typeof input.taxRegime === "string" && REGIMES.includes(input.taxRegime)) {
      taxRegime = input.taxRegime as TaxRegime;
      if (
        KINDS.includes(kind) &&
        !allowedTaxRegimes(kind as OrganizationKind).includes(taxRegime)
      ) {
        errors.taxRegime = "Ten reżim podatkowy nie jest dostępny dla tego rodzaju organizacji.";
      }
    } else {
      errors.taxRegime = "Nieznany reżim podatkowy.";
    }
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const validKind = kind as OrganizationKind;
  return {
    ok: true,
    value: {
      kind: validKind,
      legalName,
      nip,
      taxRegime: taxRegime ?? defaultTaxRegime(validKind),
    },
  };
}

export function isValidEmail(raw: string): boolean {
  const email = raw.trim();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

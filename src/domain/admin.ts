/**
 * Panel administratora platformy — czysta logika (bez DB, testowalna).
 *
 * Kokpit operacyjny SALDO: MRR z aktywnych subskrypcji, zaległe żądania
 * RODO, walidacja akcji administratorskich i rejestr integracji.
 * Akcje niebezpieczne (globalny kill switch, ponowienie martwego
 * zadania, publikacja komunikatu) wymagają jawnego potwierdzenia
 * i powodu ≥10 znaków — powód trafia do platform_audit_log.
 */

export const PRIVACY_REQUEST_STATUSES = [
  "submitted",
  "in_progress",
  "completed",
  "rejected",
] as const;
export type PrivacyRequestStatus = (typeof PRIVACY_REQUEST_STATUSES)[number];

export const ANNOUNCEMENT_LEVELS = ["info", "warning", "critical"] as const;
export type AnnouncementLevel = (typeof ANNOUNCEMENT_LEVELS)[number];

/** Akcje wymagające confirm=true i powodu ≥10 znaków. */
export const DANGEROUS_ADMIN_ACTIONS = [
  "announcement-set-active",
  "task-retry",
  "global-kill-switch",
  "retention-execute",
] as const;

export const ADMIN_ACTIONS = [
  "privacy-request-status",
  "announcement-create",
  "retention-dry-run",
  "dispute-step",
  "dispute-status",
  ...DANGEROUS_ADMIN_ACTIONS,
] as const;
export type AdminAction = (typeof ADMIN_ACTIONS)[number];

/**
 * MRR w groszach: suma cen brutto subskrypcji, które realnie płacą
 * (active) albo są w okresie łaski po nieudanej płatności (past_due).
 * Trial, anulowane i niekompletne subskrypcje nie są przychodem.
 */
export function computeMrr(
  subscriptions: readonly { status: string; priceGrossMinor: number | null }[],
): number {
  let total = 0;
  for (const sub of subscriptions) {
    if (sub.status === "active" || sub.status === "past_due") {
      total += sub.priceGrossMinor ?? 0;
    }
  }
  return total;
}

/** Żądanie RODO po terminie: otwarte (submitted/in_progress) i due_at < now. */
export function isPrivacyRequestOverdue(
  req: { status: string; dueAt: Date | string },
  now: Date,
): boolean {
  if (req.status !== "submitted" && req.status !== "in_progress") return false;
  return new Date(req.dueAt).getTime() < now.getTime();
}

export type AdminActionValidation =
  | { ok: true; action: AdminAction }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Walidacja akcji panelu admina. Zwraca błąd po polsku (komunikat dla
 * administratora) albo znormalizowaną akcję. Zasady:
 * - akcje niebezpieczne: confirm === true i reason ≥ 10 znaków;
 * - announcement-create: title/body ≥ 3 znaki, level ze słownika;
 * - privacy-request-status: status ze słownika, a przy zamknięciu
 *   (completed/rejected) resolutionNote ≥ 3 znaki;
 * - global-kill-switch: jawne disabled: boolean.
 */
export function validateAdminAction(input: unknown): AdminActionValidation {
  if (!isRecord(input)) return { ok: false, error: "Oczekiwano danych JSON akcji." };
  const action = input.action;
  if (typeof action !== "string" || !(ADMIN_ACTIONS as readonly string[]).includes(action)) {
    return {
      ok: false,
      error: `Nieznana akcja (dozwolone: ${ADMIN_ACTIONS.join(", ")}).`,
    };
  }

  if ((DANGEROUS_ADMIN_ACTIONS as readonly string[]).includes(action)) {
    if (input.confirm !== true) {
      return {
        ok: false,
        error: "Akcja niebezpieczna wymaga jawnego potwierdzenia (confirm: true).",
      };
    }
    if (trimmed(input.reason).length < 10) {
      return {
        ok: false,
        error: "Akcja niebezpieczna wymaga powodu o długości co najmniej 10 znaków.",
      };
    }
  }

  switch (action) {
    case "announcement-create": {
      if (trimmed(input.title).length < 3) {
        return { ok: false, error: "Tytuł komunikatu musi mieć co najmniej 3 znaki." };
      }
      if (trimmed(input.body).length < 3) {
        return { ok: false, error: "Treść komunikatu musi mieć co najmniej 3 znaki." };
      }
      if (
        typeof input.level !== "string" ||
        !(ANNOUNCEMENT_LEVELS as readonly string[]).includes(input.level)
      ) {
        return {
          ok: false,
          error: `Poziom komunikatu musi być jednym z: ${ANNOUNCEMENT_LEVELS.join(", ")}.`,
        };
      }
      return { ok: true, action };
    }
    case "announcement-set-active": {
      if (typeof input.announcementId !== "string" || !input.announcementId) {
        return { ok: false, error: "Wymagany identyfikator komunikatu (announcementId)." };
      }
      if (typeof input.active !== "boolean") {
        return { ok: false, error: "Wymagana wartość active (true/false)." };
      }
      return { ok: true, action };
    }
    case "task-retry": {
      if (typeof input.taskId !== "string" || !input.taskId) {
        return { ok: false, error: "Wymagany identyfikator zadania (taskId)." };
      }
      return { ok: true, action };
    }
    case "global-kill-switch": {
      if (typeof input.disabled !== "boolean") {
        return { ok: false, error: "Wymagana wartość disabled (true/false)." };
      }
      return { ok: true, action };
    }
    case "privacy-request-status": {
      if (typeof input.requestId !== "string" || !input.requestId) {
        return { ok: false, error: "Wymagany identyfikator żądania (requestId)." };
      }
      if (
        typeof input.status !== "string" ||
        !(PRIVACY_REQUEST_STATUSES as readonly string[]).includes(input.status)
      ) {
        return {
          ok: false,
          error: `Status żądania musi być jednym z: ${PRIVACY_REQUEST_STATUSES.join(", ")}.`,
        };
      }
      if (
        (input.status === "completed" || input.status === "rejected") &&
        trimmed(input.resolutionNote).length < 3
      ) {
        return {
          ok: false,
          error:
            "Zamknięcie żądania (completed/rejected) wymaga notatki rozstrzygnięcia o długości co najmniej 3 znaków.",
        };
      }
      return { ok: true, action };
    }
    case "dispute-step": {
      if (typeof input.disputeId !== "string" || !input.disputeId) {
        return { ok: false, error: "Wymagany identyfikator sporu (disputeId)." };
      }
      if (typeof input.stepKey !== "string" || !input.stepKey) {
        return { ok: false, error: "Wymagany klucz kroku procedury (stepKey)." };
      }
      if (typeof input.done !== "boolean") {
        return { ok: false, error: "Wymagana wartość done (true/false)." };
      }
      return { ok: true, action };
    }
    case "dispute-status": {
      if (typeof input.disputeId !== "string" || !input.disputeId) {
        return { ok: false, error: "Wymagany identyfikator sporu (disputeId)." };
      }
      if (
        typeof input.status !== "string" ||
        !["new", "in_preparation", "evidence_submitted", "closed"].includes(
          input.status,
        )
      ) {
        return {
          ok: false,
          error:
            "Status wewnętrzny sporu musi być jednym z: new, in_preparation, evidence_submitted, closed.",
        };
      }
      // Przejście do evidence_submitted jest bramkowane regułą
      // canSubmitEvidence w serwisie (kroki porządkowe odhaczone).
      return { ok: true, action };
    }
    case "retention-dry-run":
    case "retention-execute": {
      // No payload fields: categories and periods come from the
      // retention registry in code. retention-execute is a dangerous
      // action (confirm + reason enforced above).
      return { ok: true, action };
    }
    default:
      return { ok: false, error: "Nieznana akcja." };
  }
}

/* ------------------------- rejestr integracji ------------------------ */

export type IntegrationStatus =
  | "IMPLEMENTED_AND_VERIFIED"
  | "IMPLEMENTED_BUT_UNVERIFIED"
  | "DOCUMENTED_NOT_IMPLEMENTED"
  | "ACCESS_REQUIRES_AGREEMENT"
  | "NO_PUBLIC_API"
  | "BLOCKED";

export interface IntegrationRegisterEntry {
  readonly id: string;
  readonly label: string;
  readonly status: IntegrationStatus;
  /** Klucze env, które muszą być obecne, aby integracja była skonfigurowana. */
  readonly envKeys: readonly string[];
}

/**
 * Rejestr 26 integracji — odwzorowanie docs/knowledge/INTEGRATION_REGISTER.md
 * (statusy wyłącznie ze słownika audytu, por. docs/MASTER_AUDIT.md §8).
 * Odstępstwa liczenia wobec wyliczeń w dokumentach (które wymieniają
 * więcej nazw systemów): AutoSignly + JustSend to jeden moduł sign-sms
 * (jeden punkt rejestru w INTEGRATION_REGISTER.md), mojeID / mObywatel /
 * e-dowód to jedna pozycja tożsamości (wspólny akapit rejestru, ten sam
 * status), a ePUAP (BLOCKED — „nowej integracji nie budować") nie jest
 * liczony jako integracja. envKeys puste = integracja bez klucza
 * (publiczne API) albo niedostępna niezależnie od konfiguracji.
 */
export const INTEGRATION_REGISTER: readonly IntegrationRegisterEntry[] = [
  { id: "vat-whitelist", label: "Biała lista VAT", status: "IMPLEMENTED_AND_VERIFIED", envKeys: [] },
  { id: "nbp", label: "NBP API (kursy walut)", status: "IMPLEMENTED_AND_VERIFIED", envKeys: [] },
  { id: "ksef", label: "KSeF 2.0", status: "IMPLEMENTED_BUT_UNVERIFIED", envKeys: ["KSEF_CREDENTIAL_KEY"] },
  { id: "regon-gus-bir", label: "REGON / GUS BIR", status: "IMPLEMENTED_BUT_UNVERIFIED", envKeys: ["GUS_BIR_KEY"] },
  { id: "vies", label: "VIES (VAT UE)", status: "IMPLEMENTED_BUT_UNVERIFIED", envKeys: [] },
  { id: "salt-edge", label: "Salt Edge AIS (Open Banking)", status: "IMPLEMENTED_BUT_UNVERIFIED", envKeys: ["SALT_EDGE_APP_ID", "SALT_EDGE_SECRET"] },
  { id: "kontomatik", label: "Kontomatik AIS (Open Banking)", status: "IMPLEMENTED_BUT_UNVERIFIED", envKeys: ["KONTOMATIK_CLIENT_ID", "KONTOMATIK_API_KEY"] },
  { id: "stripe", label: "Stripe Billing", status: "IMPLEMENTED_BUT_UNVERIFIED", envKeys: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"] },
  { id: "allegro", label: "Allegro REST", status: "IMPLEMENTED_BUT_UNVERIFIED", envKeys: ["ECOMMERCE_SECRET_KEY"] },
  { id: "shopify", label: "Shopify Admin", status: "IMPLEMENTED_BUT_UNVERIFIED", envKeys: ["ECOMMERCE_SECRET_KEY"] },
  { id: "woocommerce", label: "WooCommerce REST", status: "IMPLEMENTED_BUT_UNVERIFIED", envKeys: ["ECOMMERCE_SECRET_KEY"] },
  { id: "ai-providers", label: "AI providers (router LLM)", status: "IMPLEMENTED_BUT_UNVERIFIED", envKeys: ["OPENROUTER_API_KEY"] },
  { id: "smtp", label: "SMTP (poczta wychodząca)", status: "IMPLEMENTED_BUT_UNVERIFIED", envKeys: ["SMTP_HOST"] },
  { id: "s3", label: "S3-compatible (magazyn dokumentów)", status: "IMPLEMENTED_BUT_UNVERIFIED", envKeys: ["S3_BUCKET"] },
  { id: "sentry", label: "Sentry (monitoring błędów)", status: "IMPLEMENTED_BUT_UNVERIFIED", envKeys: ["SENTRY_DSN"] },
  { id: "eli-api", label: "ELI API Sejmu (ISAP)", status: "IMPLEMENTED_BUT_UNVERIFIED", envKeys: [] },
  { id: "krs", label: "KRS otwarte API (reprezentacja)", status: "IMPLEMENTED_BUT_UNVERIFIED", envKeys: [] },
  { id: "ceidg", label: "CEIDG API v3", status: "IMPLEMENTED_BUT_UNVERIFIED", envKeys: ["CEIDG_API_TOKEN"] },
  { id: "sign-sms", label: "AutoSignly / SALDO SIGN + JustSend SMS", status: "IMPLEMENTED_BUT_UNVERIFIED", envKeys: ["AUTOSIGNLY_API_KEY", "JUSTSEND_APP_KEY"] },
  { id: "e-deklaracje", label: "e-Deklaracje (bramka MF)", status: "DOCUMENTED_NOT_IMPLEMENTED", envKeys: [] },
  { id: "ezus", label: "eZUS (PUE ZUS)", status: "ACCESS_REQUIRES_AGREEMENT", envKeys: [] },
  { id: "e-doreczenia", label: "e-Doręczenia", status: "ACCESS_REQUIRES_AGREEMENT", envKeys: [] },
  { id: "poczta-polska", label: "Poczta Polska (nadawanie/śledzenie)", status: "ACCESS_REQUIRES_AGREEMENT", envKeys: [] },
  { id: "identity-providers", label: "Tożsamość: mojeID / mObywatel / e-dowód", status: "ACCESS_REQUIRES_AGREEMENT", envKeys: [] },
  { id: "e-urzad-skarbowy", label: "e-Urząd Skarbowy / Twój e-PIT", status: "NO_PUBLIC_API", envKeys: [] },
  { id: "crbr", label: "CRBR", status: "NO_PUBLIC_API", envKeys: [] },
];

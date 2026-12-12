import type { Pool, PoolClient } from "pg";
import type { AgentId } from "@/domain/agents";
import {
  CHECKLIST_ITEMS,
  WIZARD_STEP_INFO,
  evaluateChecklist,
  isWizardStep,
  nextWizardStep,
  onboardingMetrics,
  parseAmountMinor,
  parseImportDate,
  type ChecklistItemId,
  type OnboardingFacts,
  type WizardStep,
} from "@/domain/onboarding";
import {
  allowedTaxRegimes,
  validateOrganizationInput,
  type OrganizationKind,
  type Role,
  type TaxRegime,
} from "@/domain/organizations";
import { seedAccounts } from "@/server/accounting/service";
import { runAgents } from "@/server/agents/service";
import { appendAudit } from "@/server/audit";
import { sendAuthEmail, authEmailConfigured } from "@/server/auth/email";
import { bankingProviderConfigured } from "@/server/banking/service";
import { getBillingStatus } from "@/server/billing/service";
import { smtpConfigured } from "@/server/briefing/email";
import {
  generateBriefing,
  getBriefingSettings,
  saveBriefingSettings,
} from "@/server/briefing/service";
import type { CurrentUser } from "@/server/currentUser";
import { isUniqueViolation } from "@/server/db";
import { getConnection, connectionStatus } from "@/server/ksef/connections";
import { credentialKey } from "@/server/ksef/credentials";
import {
  getLegalProfile,
  updateLegalProfile,
} from "@/server/scout-legal/service";
import {
  getTaxSettings,
  organizationContext,
  saveTaxSettings,
  validateTaxSettings,
} from "@/server/tax/service";

/**
 * Onboarding service (P0-13). The checklist is derived from real tables
 * on every read; onboarding_state holds only wizard navigation,
 * explicit skips, checklist hiding, the welcome-email status and the
 * declared opening balance. Nothing here invents client data.
 */

export class OnboardingError extends Error {
  readonly status: number;
  readonly extra: Record<string, unknown>;
  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.name = "OnboardingError";
    this.status = status;
    this.extra = extra;
  }
}

type Queryable = Pool | PoolClient;

interface OrganizationRow {
  id: string;
  kind: OrganizationKind;
  tax_regime: TaxRegime;
  legal_name: string;
  nip: string | null;
  address_line1: string | null;
  address_line2: string | null;
  created_at: Date | string;
}

interface StateRow {
  current_step: WizardStep;
  skipped: string[];
  checklist_hidden_at: Date | string | null;
  welcome_email_status: string | null;
  welcome_email_at: Date | string | null;
  opening_balance_minor: string | number | null;
  opening_balance_date: string | Date | null;
  opening_balance_account_id: string | null;
  activation_completed_at: Date | string | null;
}

async function loadOrganization(
  db: Queryable,
  organizationId: string,
): Promise<OrganizationRow> {
  const { rows } = await db.query(
    `select id, kind, tax_regime, legal_name, nip, address_line1,
            address_line2, created_at
       from organizations where id = $1`,
    [organizationId],
  );
  const row = rows[0] as OrganizationRow | undefined;
  if (!row) throw new OnboardingError(404, "Nie znaleziono organizacji.");
  return row;
}

export async function ensureOnboardingState(
  db: Queryable,
  organizationId: string,
): Promise<StateRow> {
  await db.query(
    `insert into onboarding_state (organization_id) values ($1)
     on conflict (organization_id) do nothing`,
    [organizationId],
  );
  const { rows } = await db.query(
    `select current_step, skipped, checklist_hidden_at, welcome_email_status,
            welcome_email_at, opening_balance_minor,
            opening_balance_date::text as opening_balance_date,
            opening_balance_account_id, activation_completed_at
       from onboarding_state where organization_id = $1`,
    [organizationId],
  );
  return rows[0] as StateRow;
}

async function audit(
  client: PoolClient,
  organizationId: string,
  actor: string,
  action: string,
  details: Record<string, string> = {},
): Promise<void> {
  await appendAudit(client, {
    organizationId,
    actor,
    action,
    subject: organizationId,
    occurredAt: new Date().toISOString(),
    details,
  });
}

async function loadFacts(
  pool: Pool,
  organization: OrganizationRow,
  user: CurrentUser,
): Promise<{
  facts: OnboardingFacts;
  milestones: {
    firstDocumentAt: string | null;
    firstPostingAt: string | null;
    firstBriefingAt: string | null;
  };
  integrations: Record<string, unknown>;
}> {
  const orgId = organization.id;
  const counts = await pool.query(
    `select
       (select count(*)::int from documents where organization_id = $1) as documents,
       (select count(*)::int from sales_invoices where organization_id = $1) as sales,
       (select count(*)::int from purchase_invoice_data
         where organization_id = $1 and extraction_status = 'extracted') as purchases,
       (select count(*)::int from bank_transactions where organization_id = $1) as transactions,
       (select count(*)::int from posting_proposals
         where organization_id = $1 and status in ('approved', 'posted')) as postings,
       (select count(*)::int from journal_entries
         where organization_id = $1 and status in ('posted', 'reversed')) as journal,
       (select count(*)::int from agent_runs
         where organization_id = $1 and status = 'completed') as agent_runs,
       (select count(*)::int from briefings where organization_id = $1) as briefings,
       (select count(*)::int from memberships where organization_id = $1) as members,
       (select count(*)::int from auth_tokens
         where organization_id = $1 and purpose = 'invitation'
           and consumed_at is null and revoked_at is null
           and expires_at > now()) as invitations,
       (select count(*)::int from tax_settings where organization_id = $1) as tax_settings,
       (select count(*)::int from bank_connections
         where organization_id = $1 and status = 'active') as bank_active,
       (select count(*)::int from bank_transactions
         where organization_id = $1 and source = 'statement-import') as statement_tx,
       (select min(received_at) from documents where organization_id = $1) as first_document_at,
       (select min(created_at) from journal_entries
         where organization_id = $1 and status in ('posted', 'reversed')) as first_posting_at,
       (select min(generated_at) from briefings where organization_id = $1) as first_briefing_at`,
    [orgId],
  );
  const c = counts.rows[0] as Record<string, unknown>;
  const num = (key: string) => Number(c[key] ?? 0);
  const iso = (key: string) =>
    c[key] ? new Date(c[key] as string | Date).toISOString() : null;

  const ksefRow = await getConnection(pool, orgId).catch(() => null);
  const ksef = connectionStatus(ksefRow);
  let ksefKeyConfigured = true;
  try {
    credentialKey();
  } catch {
    ksefKeyConfigured = false;
  }
  const billing = await getBillingStatus(pool, orgId).catch(() => null);

  const facts: OnboardingFacts = {
    profileComplete: Boolean(
      organization.legal_name && organization.nip && organization.address_line1,
    ),
    emailVerified: user.emailVerified,
    mfaEnabled: user.mfaEnabled,
    taxSettingsConfigured: num("tax_settings") > 0,
    ksefConnected: ksef.connected,
    bankConnectedOrStatementImported:
      num("bank_active") > 0 || num("statement_tx") > 0,
    documentsCount: num("documents"),
    salesInvoicesCount: num("sales"),
    purchaseInvoicesCount: num("purchases"),
    transactionsCount: num("transactions"),
    approvedPostingsCount: num("postings") + num("journal"),
    agentRunsCount: num("agent_runs"),
    briefingsCount: num("briefings"),
    membersCount: num("members"),
    pendingInvitationsCount: num("invitations"),
    billingWritable: billing?.access.writable ?? false,
  };

  return {
    facts,
    milestones: {
      firstDocumentAt: iso("first_document_at"),
      firstPostingAt: iso("first_posting_at"),
      firstBriefingAt: iso("first_briefing_at"),
    },
    integrations: {
      ksef: {
        ...ksef,
        credentialKeyConfigured: ksefKeyConfigured,
        organizationNip: organization.nip,
        instructions:
          "Token KSeF wygenerujesz w aplikacji podatnika KSeF (MF): Zaloguj się profilem zaufanym lub podpisem kwalifikowanym → Tokeny → Generuj token z uprawnieniami do wystawiania i odbierania faktur. Token wklej w SALDO w ekranie KSeF — przechowujemy go wyłącznie zaszyfrowanego.",
      },
      banking: {
        providerConfigured: bankingProviderConfigured(),
        activeConnections: num("bank_active"),
        statementImported: num("statement_tx") > 0,
        instructions: bankingProviderConfigured()
          ? "Połącz bank przez zgodę Salt Edge (tylko odczyt) albo zaimportuj wyciąg CSV/MT940."
          : "Dostawca Open Banking (Salt Edge) nie jest jeszcze skonfigurowany przez operatora SALDO — działającą ścieżką jest import wyciągu CSV/MT940 z bankowości internetowej.",
      },
      smtp: {
        configured: smtpConfigured(),
        emailDeliveryConfigured: authEmailConfigured(),
        note: smtpConfigured()
          ? "Poczta transakcyjna skonfigurowana (SMTP)."
          : "SMTP nie jest skonfigurowane przez operatora — e-maile powitalne, weryfikacyjne i briefing e-mail nie zostaną wysłane; SALDO pokazuje ten status wprost zamiast udawać wysyłkę.",
      },
    },
  };
}

export async function getOnboardingState(
  pool: Pool,
  user: CurrentUser,
  organizationId: string,
  role: Role,
) {
  const organization = await loadOrganization(pool, organizationId);
  const state = await ensureOnboardingState(pool, organizationId);
  const { facts, milestones, integrations } = await loadFacts(
    pool,
    organization,
    user,
  );
  const skipped = new Set(state.skipped ?? []);
  const checklist = evaluateChecklist(facts, skipped);
  const context = await organizationContext(pool, organizationId);
  const [taxSettings, legalProfile, briefingSettings, billing, imports] =
    await Promise.all([
      context ? getTaxSettings(pool, context) : null,
      getLegalProfile(pool, organizationId),
      getBriefingSettings(pool, organizationId),
      getBillingStatus(pool, organizationId).catch(() => null),
      pool.query(
        `select id, kind, mode, document_id, original_filename, rows_total,
                rows_imported, rows_skipped_duplicate, rows_error, errors,
                created_at
           from onboarding_imports where organization_id = $1
          order by created_at desc limit 10`,
        [organizationId],
      ),
    ]);

  return {
    organization: {
      id: organization.id,
      kind: organization.kind,
      legalName: organization.legal_name,
      nip: organization.nip,
      taxRegime: organization.tax_regime,
      addressLine1: organization.address_line1,
      addressLine2: organization.address_line2,
      createdAt: new Date(organization.created_at).toISOString(),
      role,
    },
    wizard: {
      currentStep: state.current_step,
      skipped: [...skipped],
      steps: WIZARD_STEP_INFO,
      activationCompletedAt: state.activation_completed_at
        ? new Date(state.activation_completed_at).toISOString()
        : null,
    },
    checklist: {
      ...checklist,
      hidden: state.checklist_hidden_at !== null,
      hiddenAt: state.checklist_hidden_at
        ? new Date(state.checklist_hidden_at).toISOString()
        : null,
    },
    facts,
    security: {
      email: user.email,
      emailVerified: user.emailVerified,
      mfaEnabled: user.mfaEnabled,
    },
    profile: { taxSettings, legalProfile },
    integrations,
    openingBalance:
      state.opening_balance_minor !== null
        ? {
            minor: Number(state.opening_balance_minor),
            date: state.opening_balance_date
              ? String(state.opening_balance_date).slice(0, 10)
              : null,
            accountId: state.opening_balance_account_id,
            declared: true,
            note: "Saldo zadeklarowane przez użytkownika — niezweryfikowane w banku. Po podłączeniu banku lub imporcie wyciągu usuń deklarację, aby nie liczyć gotówki podwójnie.",
          }
        : null,
    briefingSettings,
    billing: billing
      ? {
          configured: billing.configured,
          plan: billing.plan,
          access: billing.access,
          subscription: billing.subscription,
          trialDays: billing.trialDays,
        }
      : null,
    welcomeEmail: {
      status: state.welcome_email_status,
      at: state.welcome_email_at
        ? new Date(state.welcome_email_at).toISOString()
        : null,
      smtpConfigured: smtpConfigured(),
    },
    metrics: onboardingMetrics({
      organizationCreatedAt: new Date(organization.created_at).toISOString(),
      ...milestones,
    }),
    imports: (imports.rows as Record<string, unknown>[]).map((row) => ({
      id: row.id,
      kind: row.kind,
      mode: row.mode,
      documentId: row.document_id,
      originalFilename: row.original_filename,
      rowsTotal: row.rows_total,
      rowsImported: row.rows_imported,
      rowsSkippedDuplicate: row.rows_skipped_duplicate,
      rowsError: row.rows_error,
      errors: row.errors,
      createdAt: new Date(row.created_at as string).toISOString(),
    })),
  };
}

/* ------------------------------ wizard actions --------------------------- */

export async function updateWizard(
  pool: Pool,
  user: CurrentUser,
  organizationId: string,
  role: Role,
  input: Record<string, unknown>,
): Promise<void> {
  const action = typeof input.action === "string" ? input.action : "";
  const client = await pool.connect();
  try {
    await client.query("begin");
    const state = await ensureOnboardingState(client, organizationId);
    const skipped = new Set(state.skipped ?? []);

    if (action === "goto") {
      if (!isWizardStep(input.step)) {
        throw new OnboardingError(400, "Nieznany krok kreatora.");
      }
      await client.query(
        "update onboarding_state set current_step = $2, updated_at = now() where organization_id = $1",
        [organizationId, input.step],
      );
      await audit(client, organizationId, user.id, "onboarding.step", {
        step: input.step,
      });
    } else if (action === "skip" || action === "unskip") {
      const target = typeof input.target === "string" ? input.target : "";
      const isStep = isWizardStep(target);
      const isItem = (CHECKLIST_ITEMS as readonly string[]).includes(target);
      if (!isStep && !isItem) {
        throw new OnboardingError(400, "Nieznany krok lub pozycja checklisty.");
      }
      if (isStep && target === "profile" && action === "skip") {
        throw new OnboardingError(
          400,
          "Profilu firmy nie można pominąć — od niego zależy silnik podatkowy. Uzupełnij go albo wróć później; postęp jest zapisany.",
        );
      }
      if (action === "skip") skipped.add(target);
      else skipped.delete(target);
      const next =
        action === "skip" && isStep
          ? (nextWizardStep(target as WizardStep) ?? state.current_step)
          : state.current_step;
      await client.query(
        `update onboarding_state
            set skipped = $2, current_step = $3, updated_at = now()
          where organization_id = $1`,
        [organizationId, JSON.stringify([...skipped]), next],
      );
      await audit(
        client,
        organizationId,
        user.id,
        action === "skip" ? "onboarding.skipped" : "onboarding.unskipped",
        { target },
      );
    } else if (action === "hide-checklist" || action === "show-checklist") {
      if (role !== "owner") {
        throw new OnboardingError(
          403,
          "Tylko właściciel organizacji może ukryć checklistę aktywacji.",
        );
      }
      await client.query(
        `update onboarding_state
            set checklist_hidden_at = $2, checklist_hidden_by = $3,
                updated_at = now()
          where organization_id = $1`,
        [
          organizationId,
          action === "hide-checklist" ? new Date().toISOString() : null,
          action === "hide-checklist" ? user.id : null,
        ],
      );
      await audit(client, organizationId, user.id, `onboarding.checklist_${action === "hide-checklist" ? "hidden" : "shown"}`);
    } else {
      throw new OnboardingError(400, "Nieznana akcja kreatora.");
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* -------------------------------- profile -------------------------------- */

export async function saveOnboardingProfile(
  pool: Pool,
  user: CurrentUser,
  organizationId: string,
  input: Record<string, unknown>,
): Promise<void> {
  const organization = await loadOrganization(pool, organizationId);
  const kind = typeof input.kind === "string" ? input.kind : organization.kind;
  if (kind !== organization.kind) {
    throw new OnboardingError(
      400,
      "Rodzaju organizacji nie można zmienić po utworzeniu — silnik księgowy i pakiet PRO zależą od niego. Załóż nową organizację właściwego rodzaju.",
    );
  }
  const validation = validateOrganizationInput({
    kind: organization.kind,
    legalName: input.legalName ?? organization.legal_name,
    nip: input.nip ?? organization.nip ?? undefined,
    taxRegime: input.taxRegime ?? organization.tax_regime,
  });
  if (!validation.ok) {
    throw new OnboardingError(400, "Popraw dane profilu firmy.", {
      errors: validation.errors,
    });
  }
  const value = validation.value;
  if (!allowedTaxRegimes(organization.kind).includes(value.taxRegime)) {
    throw new OnboardingError(400, "Ten reżim podatkowy nie jest dostępny dla tego rodzaju organizacji.");
  }
  const addressLine1 =
    typeof input.addressLine1 === "string" ? input.addressLine1.trim() : "";
  const addressLine2 =
    typeof input.addressLine2 === "string" ? input.addressLine2.trim() : "";
  if (addressLine1.length > 200 || addressLine2.length > 200) {
    throw new OnboardingError(400, "Adres może mieć najwyżej 200 znaków w linii.");
  }

  // Validate tax settings and fiscal year BEFORE writing anything, so a
  // bad payload cannot leave a half-saved profile behind.
  let validatedTax: ReturnType<typeof validateTaxSettings> | null = null;
  if (input.taxSettings && typeof input.taxSettings === "object") {
    validatedTax = validateTaxSettings(
      {
        id: organizationId,
        kind: organization.kind,
        taxRegime: value.taxRegime,
        legalName: value.legalName,
        nip: value.nip,
      },
      input.taxSettings as Record<string, unknown>,
    );
    if (!validatedTax.ok) {
      throw new OnboardingError(400, "Popraw ustawienia podatkowe.", {
        errors: validatedTax.errors,
      });
    }
  }
  if (input.fiscalYearEndMonth !== undefined) {
    const month = Number(input.fiscalYearEndMonth);
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new OnboardingError(
        400,
        "Miesiąc końca roku obrotowego musi być liczbą od 1 do 12.",
      );
    }
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update organizations
          set legal_name = $2, nip = $3, tax_regime = $4,
              address_line1 = $5, address_line2 = $6
        where id = $1`,
      [
        organizationId,
        value.legalName,
        value.nip,
        value.taxRegime,
        addressLine1 || null,
        addressLine2 || null,
      ],
    );
    await ensureOnboardingState(client, organizationId);
    await client.query(
      "update onboarding_state set current_step = 'security', updated_at = now() where organization_id = $1",
      [organizationId],
    );
    await audit(client, organizationId, user.id, "onboarding.profile_saved", {
      taxRegime: value.taxRegime,
      nipProvided: value.nip ? "true" : "false",
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if (isUniqueViolation(error)) {
      throw new OnboardingError(409, "Organizacja z tym NIP już istnieje w SALDO.");
    }
    throw error;
  } finally {
    client.release();
  }

  // Tax settings + fiscal year: reuse the existing validated services.
  if (validatedTax?.ok) {
    const context = await organizationContext(pool, organizationId);
    if (context) {
      await saveTaxSettings(pool, context, user.id, validatedTax.value);
    }
  }
  if (input.fiscalYearEndMonth !== undefined || input.oppStatus !== undefined) {
    const current = await getLegalProfile(pool, organizationId);
    await updateLegalProfile(pool, {
      organizationId,
      actorUserId: user.id,
      fiscalYearEndMonth:
        input.fiscalYearEndMonth === undefined
          ? current.fiscalYearEndMonth
          : Number(input.fiscalYearEndMonth),
      oppStatus:
        input.oppStatus === undefined
          ? current.oppStatus
          : input.oppStatus === true,
    });
  }
}

/* ---------------------------- opening balance ---------------------------- */

export async function saveOpeningBalance(
  pool: Pool,
  user: CurrentUser,
  organizationId: string,
  input: Record<string, unknown>,
): Promise<void> {
  const clear = input.clear === true;
  let minor: number | null = null;
  let date: string | null = null;
  if (!clear) {
    const rawAmount =
      typeof input.amount === "string"
        ? input.amount
        : typeof input.amountMinor === "number"
          ? null
          : "";
    minor =
      typeof input.amountMinor === "number"
        ? input.amountMinor
        : parseAmountMinor(rawAmount ?? "");
    if (minor === null || !Number.isSafeInteger(minor) || minor < 0) {
      throw new OnboardingError(
        400,
        "Saldo początkowe musi być nieujemną kwotą, np. 12 500,00.",
      );
    }
    date =
      typeof input.date === "string" && input.date
        ? parseImportDate(input.date)
        : new Date().toISOString().slice(0, 10);
    if (!date) throw new OnboardingError(400, "Nieprawidłowa data salda początkowego.");
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    const state = await ensureOnboardingState(client, organizationId);
    if (clear) {
      // Null the FK first, then delete the declared account.
      await client.query(
        `update onboarding_state
            set opening_balance_minor = null, opening_balance_date = null,
                opening_balance_account_id = null, updated_at = now()
          where organization_id = $1`,
        [organizationId],
      );
      if (state.opening_balance_account_id) {
        await client.query(
          "delete from bank_accounts where id = $1 and organization_id = $2 and nature = 'declared-opening-balance'",
          [state.opening_balance_account_id, organizationId],
        );
      }
      await audit(client, organizationId, user.id, "onboarding.opening_balance_cleared");
    } else {
      let accountId = state.opening_balance_account_id;
      if (accountId) {
        const updated = await client.query(
          `update bank_accounts
              set balance_minor = $3, available_balance_minor = $3,
                  balance_updated_at = $4::date, updated_at = now()
            where id = $1 and organization_id = $2
              and nature = 'declared-opening-balance'
            returning id`,
          [accountId, organizationId, minor, date],
        );
        if (updated.rows.length === 0) accountId = null;
      }
      if (!accountId) {
        const { rows } = await client.query(
          `insert into bank_accounts
             (organization_id, name, nature, currency, balance_minor,
              available_balance_minor, balance_updated_at)
           values ($1, 'Saldo początkowe (deklarowane)',
                   'declared-opening-balance', 'PLN', $2, $2, $3::date)
           returning id`,
          [organizationId, minor, date],
        );
        accountId = (rows[0] as { id: string }).id;
      }
      await client.query(
        `update onboarding_state
            set opening_balance_minor = $2, opening_balance_date = $3,
                opening_balance_account_id = $4, updated_at = now()
          where organization_id = $1`,
        [organizationId, minor, date, accountId],
      );
      await audit(client, organizationId, user.id, "onboarding.opening_balance_declared", {
        amountMinor: String(minor),
        date: date as string,
        declared: "true",
      });
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ------------------------------- activation ------------------------------ */

export async function activateOnboarding(
  pool: Pool,
  user: CurrentUser,
  organizationId: string,
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const organization = await loadOrganization(pool, organizationId);
  const accountsSeeded = await seedAccounts(pool, organizationId);

  let briefingSettings = await getBriefingSettings(pool, organizationId);
  if (input.briefing && typeof input.briefing === "object") {
    const saved = await saveBriefingSettings(
      pool,
      organizationId,
      user.id,
      input.briefing,
    );
    if (!saved.ok) {
      throw new OnboardingError(400, "Popraw ustawienia briefingu.", {
        errors: saved.errors,
      });
    }
    briefingSettings = saved.settings;
  }

  const agentIds: AgentId[] = [
    "cfo",
    "future",
    "guardian",
    "tax",
    "accountant",
    ...(organization.kind === "ngo" ? (["ngo"] as AgentId[]) : []),
  ];
  const runs = await runAgents(pool, {
    organizationId,
    actorUserId: user.id,
    agentIds,
    explainWithAi: false,
  });

  let briefing: { created: boolean; headline: string } | null = null;
  if (input.generateBriefing !== false) {
    const generated = await generateBriefing(pool, {
      organizationId,
      actorUserId: user.id,
      explainWithAi: false,
    });
    briefing = {
      created: generated.created,
      headline: generated.briefing.headline,
    };
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    await ensureOnboardingState(client, organizationId);
    await client.query(
      `update onboarding_state
          set activation_completed_at = coalesce(activation_completed_at, now()),
              current_step = 'activation', updated_at = now()
        where organization_id = $1`,
      [organizationId],
    );
    await audit(client, organizationId, user.id, "onboarding.activated", {
      accountsSeeded: String(accountsSeeded),
      agentRuns: String(runs.length),
      briefingGenerated: briefing ? "true" : "false",
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  return { accountsSeeded, runs, briefingSettings, briefing };
}

/* ------------------------------ welcome email ---------------------------- */

export async function sendWelcomeEmail(
  pool: Pool,
  user: CurrentUser,
  organizationId: string,
  origin: string,
): Promise<{ status: string }> {
  const organization = await loadOrganization(pool, organizationId);
  const delivery = await sendAuthEmail({
    to: user.email,
    subject: `Witaj w SALDO — ${organization.legal_name}`,
    text: [
      `Witaj ${user.displayName},`,
      "",
      `Organizacja „${organization.legal_name}” jest utworzona w SALDO.`,
      "Dokończ aktywację w kreatorze onboardingu: profil firmy, bezpieczeństwo, integracje (KSeF/bank), dane startowe i pierwszy przebieg agentów.",
      "",
      `${origin}/onboarding`,
      "",
      "SALDO nie pokazuje wymyślonych liczb — checklistę aktywacji zobaczysz na pulpicie, opartą o prawdziwy stan Twoich danych.",
      "",
      "SALDO — Autonomous Financial Intelligence",
    ].join("\n"),
  });
  const client = await pool.connect();
  try {
    await client.query("begin");
    await ensureOnboardingState(client, organizationId);
    await client.query(
      `update onboarding_state
          set welcome_email_status = $2, welcome_email_at = now(),
              updated_at = now()
        where organization_id = $1`,
      [organizationId, delivery.status],
    );
    await audit(client, organizationId, user.id, "onboarding.welcome_email", {
      status: delivery.status,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return { status: delivery.status };
}

export type { ChecklistItemId };

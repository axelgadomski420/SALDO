import type { Pool, PoolClient } from "pg";
import {
  isInvitableRole,
  isPrivilegedRole,
  seatLimitReached,
} from "../../domain/auth.ts";
import {
  can,
  isValidEmail,
  type Role,
} from "../../domain/organizations.ts";
import { appendAudit } from "../audit.ts";
import { hashPassword, validatePassword } from "./passwords.ts";
import { appendAuthAudit, type RequestMetadata } from "./audit.ts";
import {
  appBaseUrl,
  authEmailConfigured,
  authLinkEmail,
  sendAuthEmail,
  type AuthEmailDelivery,
} from "./email.ts";
import { AuthFlowError } from "./account.ts";
import {
  consumeAuthToken,
  findAuthToken,
  issueAuthToken,
} from "./tokens.ts";
import { authTokenState } from "../../domain/auth.ts";
import { LEGAL_DOCUMENT_VERSION } from "../../domain/privacy.ts";
import { t } from "../../domain/i18n.ts";

/**
 * Organization members, invitations and auth policy settings (P0-5).
 * Invitations never grant owner. Seat limit is a mechanism only — the
 * numeric cap per package is the product owner's decision, so the default
 * is null (unlimited) until explicitly configured.
 */

export interface ActorContext {
  readonly userId: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly role: Role;
}

export async function actorInOrganization(
  pool: Pool,
  userId: string,
  organizationId: string,
): Promise<ActorContext | null> {
  const { rows } = await pool.query(
    `select u.email, u.email_verified_at, m.role
       from memberships m
       join users u on u.id = m.user_id
      where m.organization_id = $1 and m.user_id = $2`,
    [organizationId, userId],
  );
  const row = rows[0] as
    | { email: string; email_verified_at: Date | string | null; role: Role }
    | undefined;
  if (!row) return null;
  return {
    userId,
    email: row.email,
    emailVerified: row.email_verified_at !== null,
    role: row.role,
  };
}

function requireMembersManage(actor: ActorContext): void {
  if (!can(actor.role, "members:manage")) {
    throw new AuthFlowError(
      403,
      "Twoja rola nie pozwala zarządzać członkami tej organizacji.",
    );
  }
}

interface AuthSettingsRow {
  require_mfa_privileged: boolean;
  mfa_required_since: Date | string | null;
  mfa_grace_days: number;
  require_verified_email_privileged: boolean;
  seat_limit: number | null;
}

async function loadSettings(
  db: Pool | PoolClient,
  organizationId: string,
): Promise<AuthSettingsRow> {
  const { rows } = await db.query(
    `select require_mfa_privileged, mfa_required_since, mfa_grace_days,
            require_verified_email_privileged, seat_limit
       from organization_auth_settings where organization_id = $1`,
    [organizationId],
  );
  return (
    (rows[0] as AuthSettingsRow | undefined) ?? {
      require_mfa_privileged: false,
      mfa_required_since: null,
      mfa_grace_days: 14,
      require_verified_email_privileged: false,
      seat_limit: null,
    }
  );
}

export async function getAuthSettings(pool: Pool, organizationId: string) {
  const settings = await loadSettings(pool, organizationId);
  return {
    requireMfaPrivileged: settings.require_mfa_privileged,
    mfaRequiredSince: settings.mfa_required_since
      ? new Date(settings.mfa_required_since).toISOString()
      : null,
    mfaGraceDays: settings.mfa_grace_days,
    requireVerifiedEmailPrivileged:
      settings.require_verified_email_privileged,
    seatLimit: settings.seat_limit,
  };
}

export async function updateAuthSettings(
  pool: Pool,
  actor: ActorContext,
  organizationId: string,
  input: {
    requireMfaPrivileged?: unknown;
    mfaGraceDays?: unknown;
    requireVerifiedEmailPrivileged?: unknown;
    seatLimit?: unknown;
  },
  metadata?: RequestMetadata,
) {
  requireMembersManage(actor);
  const current = await loadSettings(pool, organizationId);
  const requireMfa =
    typeof input.requireMfaPrivileged === "boolean"
      ? input.requireMfaPrivileged
      : current.require_mfa_privileged;
  const graceDays =
    input.mfaGraceDays === undefined
      ? current.mfa_grace_days
      : Number(input.mfaGraceDays);
  if (!Number.isInteger(graceDays) || graceDays < 0 || graceDays > 90) {
    throw new AuthFlowError(400, "Okres łaski MFA musi wynosić od 0 do 90 dni.");
  }
  const requireVerified =
    typeof input.requireVerifiedEmailPrivileged === "boolean"
      ? input.requireVerifiedEmailPrivileged
      : current.require_verified_email_privileged;
  let seatLimit = current.seat_limit;
  if (input.seatLimit !== undefined) {
    if (input.seatLimit === null || input.seatLimit === "") {
      seatLimit = null;
    } else {
      const parsed = Number(input.seatLimit);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new AuthFlowError(400, "Limit miejsc musi być dodatnią liczbą całkowitą albo pusty.");
      }
      seatLimit = parsed;
    }
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into organization_auth_settings
         (organization_id, require_mfa_privileged, mfa_required_since,
          mfa_grace_days, require_verified_email_privileged, seat_limit, updated_by)
       values ($1, $2, case when $2 then now() else null end, $3, $4, $5, $6)
       on conflict (organization_id) do update set
         require_mfa_privileged = excluded.require_mfa_privileged,
         mfa_required_since = case
           when excluded.require_mfa_privileged
             and not organization_auth_settings.require_mfa_privileged
           then now()
           when excluded.require_mfa_privileged
           then organization_auth_settings.mfa_required_since
           else null end,
         mfa_grace_days = excluded.mfa_grace_days,
         require_verified_email_privileged =
           excluded.require_verified_email_privileged,
         seat_limit = excluded.seat_limit,
         updated_by = excluded.updated_by,
         updated_at = now()`,
      [organizationId, requireMfa, graceDays, requireVerified, seatLimit, actor.userId],
    );
    await appendAudit(client, {
      organizationId,
      actor: actor.userId,
      action: "organization.auth_settings_updated",
      subject: organizationId,
      occurredAt: new Date().toISOString(),
      details: {
        requireMfaPrivileged: String(requireMfa),
        mfaGraceDays: String(graceDays),
        requireVerifiedEmailPrivileged: String(requireVerified),
        seatLimit: seatLimit === null ? "none" : String(seatLimit),
      },
    });
    await appendAuthAudit(client, {
      userId: actor.userId,
      organizationId,
      action: "organization.auth_settings_updated",
      subject: organizationId,
      metadata,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  return getAuthSettings(pool, organizationId);
}

export async function listMembers(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select m.user_id, u.email, u.display_name, m.role, m.created_at,
            u.mfa_enabled, u.email_verified_at
       from memberships m
       join users u on u.id = m.user_id
      where m.organization_id = $1
      order by case m.role when 'owner' then 0 when 'admin' then 1 else 2 end,
               u.email`,
    [organizationId],
  );
  const { rows: inviteRows } = await pool.query(
    `select id, email, payload, expires_at, created_at, created_by
       from auth_tokens
      where organization_id = $1 and purpose = 'invitation'
        and consumed_at is null and revoked_at is null and expires_at > now()
      order by created_at desc`,
    [organizationId],
  );
  return {
    members: (rows as Record<string, unknown>[]).map((row) => ({
      userId: row.user_id as string,
      email: row.email as string,
      displayName: row.display_name as string,
      role: row.role as string,
      joinedAt: new Date(row.created_at as string).toISOString(),
      mfaEnabled: row.mfa_enabled === true,
      emailVerified: row.email_verified_at !== null,
    })),
    invitations: (inviteRows as Record<string, unknown>[]).map((row) => ({
      id: row.id as string,
      email: row.email as string,
      role: (row.payload as { role?: string })?.role ?? "viewer",
      expiresAt: new Date(row.expires_at as string).toISOString(),
      createdAt: new Date(row.created_at as string).toISOString(),
    })),
    settings: await getAuthSettings(pool, organizationId),
    emailDeliveryConfigured: authEmailConfigured(),
  };
}

async function seatCounts(
  client: PoolClient,
  organizationId: string,
): Promise<{ members: number; pending: number }> {
  const { rows } = await client.query(
    `select
       (select count(*)::int from memberships where organization_id = $1) as members,
       (select count(*)::int from auth_tokens
         where organization_id = $1 and purpose = 'invitation'
           and consumed_at is null and revoked_at is null
           and expires_at > now()) as pending`,
    [organizationId],
  );
  const row = rows[0] as { members: number; pending: number };
  return { members: row.members, pending: row.pending };
}

export async function inviteMember(
  pool: Pool,
  actor: ActorContext,
  organizationId: string,
  input: { email: string; role: unknown },
  request: Request,
  metadata?: RequestMetadata,
): Promise<{ invitationId: string; delivery: AuthEmailDelivery }> {
  requireMembersManage(actor);
  const email = input.email.trim().toLowerCase();
  if (!isValidEmail(email)) {
    throw new AuthFlowError(400, "Podaj prawidłowy adres email zapraszanej osoby.");
  }
  if (!isInvitableRole(input.role)) {
    throw new AuthFlowError(
      400,
      "Zaproszenie nie może nadawać roli właściciela. Wybierz rolę: admin, księgowość, podgląd albo agent.",
    );
  }
  const role = input.role;
  const client = await pool.connect();
  let invitationId: string;
  let token: string;
  let organizationName: string;
  let organizationLanguage = "pl";
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `members:${organizationId}`,
    ]);
    const { rows: orgRows } = await client.query(
      "select legal_name, language from organizations where id = $1",
      [organizationId],
    );
    organizationName = (orgRows[0] as { legal_name: string }).legal_name;
    organizationLanguage =
      (orgRows[0] as { language: string | null }).language ?? "pl";
    const { rows: existing } = await client.query(
      `select 1 from memberships m join users u on u.id = m.user_id
        where m.organization_id = $1 and u.email = $2`,
      [organizationId, email],
    );
    if (existing.length > 0) {
      throw new AuthFlowError(409, "Ta osoba jest już członkiem organizacji.");
    }
    const settings = await loadSettings(client, organizationId);
    const counts = await seatCounts(client, organizationId);
    // A re-invite to the same address replaces its pending token and does
    // not consume another seat.
    const { rows: pendingSame } = await client.query(
      `select count(*)::int as n from auth_tokens
        where organization_id = $1 and purpose = 'invitation' and email = $2
          and consumed_at is null and revoked_at is null and expires_at > now()`,
      [organizationId, email],
    );
    const effectivePending =
      counts.pending - Number((pendingSame[0] as { n: number }).n);
    if (
      seatLimitReached({
        seatLimit: settings.seat_limit,
        memberCount: counts.members,
        pendingInvitationCount: effectivePending,
      })
    ) {
      throw new AuthFlowError(
        409,
        "Osiągnięto limit miejsc organizacji. Zwiększ limit w ustawieniach albo usuń członka.",
      );
    }
    const issued = await issueAuthToken(client, {
      purpose: "invitation",
      email,
      organizationId,
      payload: { role },
      createdBy: actor.userId,
    });
    invitationId = issued.id;
    token = issued.token;
    await appendAudit(client, {
      organizationId,
      actor: actor.userId,
      action: "member.invited",
      subject: invitationId,
      occurredAt: new Date().toISOString(),
      details: { role },
    });
    await appendAuthAudit(client, {
      userId: actor.userId,
      organizationId,
      action: "member.invited",
      subject: invitationId,
      details: { role },
      metadata,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  const link = `${appBaseUrl(request)}/accept-invite?token=${token}`;
  const locale = organizationLanguage === "en" ? "en-GB" : "pl-PL";
  const delivery = await sendAuthEmail({
    to: email,
    subject: t(locale, "email.invite.subject", { organization: organizationName }),
    text: authLinkEmail({
      heading: t(locale, "email.invite.heading"),
      body: t(locale, "email.invite.body", { organization: organizationName }),
      link,
      validity: locale === "en-GB" ? "7 days" : "7 dni",
      locale,
    }),
  });
  return { invitationId, delivery };
}

export async function revokeInvitation(
  pool: Pool,
  actor: ActorContext,
  organizationId: string,
  invitationId: string,
  metadata?: RequestMetadata,
): Promise<void> {
  requireMembersManage(actor);
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update auth_tokens set revoked_at = now()
        where id = $1 and organization_id = $2 and purpose = 'invitation'
          and consumed_at is null and revoked_at is null
        returning id`,
      [invitationId, organizationId],
    );
    if (rows.length === 0) {
      throw new AuthFlowError(404, "Nie znaleziono aktywnego zaproszenia.");
    }
    await appendAudit(client, {
      organizationId,
      actor: actor.userId,
      action: "member.invitation_revoked",
      subject: invitationId,
      occurredAt: new Date().toISOString(),
      details: {},
    });
    await appendAuthAudit(client, {
      userId: actor.userId,
      organizationId,
      action: "member.invitation_revoked",
      subject: invitationId,
      metadata,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function changeMemberRole(
  pool: Pool,
  actor: ActorContext,
  organizationId: string,
  targetUserId: string,
  newRole: unknown,
  metadata?: RequestMetadata,
): Promise<void> {
  requireMembersManage(actor);
  const roles: Role[] = ["owner", "admin", "accountant", "viewer", "agent"];
  if (typeof newRole !== "string" || !roles.includes(newRole as Role)) {
    throw new AuthFlowError(400, "Nieznana rola.");
  }
  const role = newRole as Role;
  if (role === "owner" && actor.role !== "owner") {
    throw new AuthFlowError(403, "Tylko właściciel może nadać rolę właściciela.");
  }
  if (targetUserId === actor.userId && role !== actor.role) {
    throw new AuthFlowError(
      409,
      "Nie możesz zmienić własnej roli. Poproś innego właściciela albo administratora.",
    );
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `members:${organizationId}`,
    ]);
    const { rows } = await client.query(
      `select m.role, u.email_verified_at from memberships m
         join users u on u.id = m.user_id
        where m.organization_id = $1 and m.user_id = $2 for update of m`,
      [organizationId, targetUserId],
    );
    const target = rows[0] as
      | { role: Role; email_verified_at: Date | string | null }
      | undefined;
    if (!target) throw new AuthFlowError(404, "Nie znaleziono członka organizacji.");
    if (target.role === "owner" && actor.role !== "owner") {
      throw new AuthFlowError(403, "Administrator nie może zmieniać roli właściciela.");
    }
    if (target.role === "owner" && role !== "owner") {
      const { rows: owners } = await client.query(
        `select count(*)::int as n from memberships
          where organization_id = $1 and role = 'owner'`,
        [organizationId],
      );
      if (Number((owners[0] as { n: number }).n) <= 1) {
        throw new AuthFlowError(409, "Organizacja musi mieć co najmniej jednego właściciela.");
      }
    }
    const settings = await loadSettings(client, organizationId);
    if (
      settings.require_verified_email_privileged &&
      isPrivilegedRole(role) &&
      !target.email_verified_at
    ) {
      throw new AuthFlowError(
        409,
        "Organizacja wymaga zweryfikowanego adresu email dla ról uprzywilejowanych.",
      );
    }
    await client.query(
      "update memberships set role = $3 where organization_id = $1 and user_id = $2",
      [organizationId, targetUserId, role],
    );
    await appendAudit(client, {
      organizationId,
      actor: actor.userId,
      action: "member.role_changed",
      subject: targetUserId,
      occurredAt: new Date().toISOString(),
      details: { from: target.role, to: role },
    });
    await appendAuthAudit(client, {
      userId: targetUserId,
      organizationId,
      actorUserId: actor.userId,
      action: "member.role_changed",
      subject: targetUserId,
      details: { from: target.role, to: role },
      metadata,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function removeMember(
  pool: Pool,
  actor: ActorContext,
  organizationId: string,
  targetUserId: string,
  metadata?: RequestMetadata,
): Promise<void> {
  requireMembersManage(actor);
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `members:${organizationId}`,
    ]);
    const { rows } = await client.query(
      `select role from memberships
        where organization_id = $1 and user_id = $2 for update`,
      [organizationId, targetUserId],
    );
    const target = rows[0] as { role: Role } | undefined;
    if (!target) throw new AuthFlowError(404, "Nie znaleziono członka organizacji.");
    if (target.role === "owner" && actor.role !== "owner") {
      throw new AuthFlowError(403, "Administrator nie może usunąć właściciela.");
    }
    if (target.role === "owner") {
      const { rows: owners } = await client.query(
        `select count(*)::int as n from memberships
          where organization_id = $1 and role = 'owner'`,
        [organizationId],
      );
      if (Number((owners[0] as { n: number }).n) <= 1) {
        throw new AuthFlowError(409, "Nie można usunąć ostatniego właściciela organizacji.");
      }
    }
    await client.query(
      "delete from memberships where organization_id = $1 and user_id = $2",
      [organizationId, targetUserId],
    );
    await appendAudit(client, {
      organizationId,
      actor: actor.userId,
      action: "member.removed",
      subject: targetUserId,
      occurredAt: new Date().toISOString(),
      details: { role: target.role },
    });
    await appendAuthAudit(client, {
      userId: targetUserId,
      organizationId,
      actorUserId: actor.userId,
      action: "member.removed",
      subject: targetUserId,
      details: { role: target.role },
      metadata,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function previewInvitation(pool: Pool, token: string) {
  const row = await findAuthToken(pool, "invitation", token);
  if (!row?.organization_id) return null;
  const state = authTokenState({
    expiresAt: new Date(row.expires_at),
    consumedAt: row.consumed_at ? new Date(row.consumed_at) : null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at) : null,
  });
  if (state !== "active") return null;
  const { rows } = await pool.query(
    `select o.legal_name,
            exists(select 1 from users u where u.email = $2) as account_exists
       from organizations o where o.id = $1`,
    [row.organization_id, row.email],
  );
  const org = rows[0] as
    | { legal_name: string; account_exists: boolean }
    | undefined;
  if (!org) return null;
  return {
    organizationId: row.organization_id,
    organizationName: org.legal_name,
    email: row.email,
    role: (row.payload as { role?: string })?.role ?? "viewer",
    expiresAt: new Date(row.expires_at).toISOString(),
    accountExists: org.account_exists,
  };
}

/**
 * Accept an invitation. Three paths:
 *  - logged in with the invited email: join immediately;
 *  - account exists but not logged in as that email: refuse (login first),
 *    the token stays valid;
 *  - no account: create one (the invitation link proves mailbox control,
 *    so the email starts verified) and return a session to start.
 */
export async function acceptInvitation(
  pool: Pool,
  token: string,
  input: {
    currentUserId?: string | null;
    currentUserEmail?: string | null;
    displayName?: string;
    password?: string;
    acceptTerms?: boolean;
    acceptPrivacy?: boolean;
    marketingConsent?: boolean;
  },
  metadata?: RequestMetadata,
): Promise<{
  organizationId: string;
  role: Role;
  userId: string;
  createdAccount: boolean;
}> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const row = await consumeAuthToken(client, "invitation", token);
    if (!row?.organization_id) {
      throw new AuthFlowError(400, "Zaproszenie jest nieprawidłowe albo wygasło.");
    }
    const organizationId = row.organization_id;
    const role = ((row.payload as { role?: string })?.role ?? "viewer") as Role;
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `members:${organizationId}`,
    ]);
    const settings = await loadSettings(client, organizationId);
    const counts = await seatCounts(client, organizationId);
    // The consumed invitation no longer counts as pending; the seat check
    // therefore compares members + other pending against the limit.
    if (
      seatLimitReached({
        seatLimit: settings.seat_limit,
        memberCount: counts.members,
        pendingInvitationCount: counts.pending,
      })
    ) {
      throw new AuthFlowError(409, "Organizacja osiągnęła limit miejsc.");
    }

    const { rows: existingRows } = await client.query(
      `select id, email, email_verified_at from users where email = $1`,
      [row.email],
    );
    const existing = existingRows[0] as
      | { id: string; email: string; email_verified_at: Date | string | null }
      | undefined;

    let userId: string;
    let createdAccount = false;
    if (existing) {
      if (
        !input.currentUserId ||
        input.currentUserEmail?.toLowerCase() !== row.email.toLowerCase()
      ) {
        throw new AuthFlowError(
          409,
          "Konto z tym adresem już istnieje. Zaloguj się na nie i otwórz link zaproszenia ponownie.",
          { loginRequired: true },
        );
      }
      userId = existing.id;
      if (
        settings.require_verified_email_privileged &&
        isPrivilegedRole(role) &&
        !existing.email_verified_at
      ) {
        throw new AuthFlowError(
          409,
          "Organizacja wymaga zweryfikowanego adresu email dla tej roli. Zweryfikuj adres w ustawieniach bezpieczeństwa i spróbuj ponownie.",
        );
      }
    } else {
      const displayName = input.displayName?.trim() ?? "";
      const password = input.password ?? "";
      if (displayName.length < 2) {
        throw new AuthFlowError(400, "Podaj imię i nazwisko lub nazwę.", {
          accountCreationRequired: true,
        });
      }
      if (input.acceptTerms !== true || input.acceptPrivacy !== true) {
        throw new AuthFlowError(
          400,
          "Zaakceptuj regulamin i politykę prywatności SALDO, aby założyć konto.",
          { accountCreationRequired: true },
        );
      }
      const errors = validatePassword(password);
      if (errors.length > 0) {
        throw new AuthFlowError(400, errors.join(" "), {
          accountCreationRequired: true,
        });
      }
      const passwordHash = await hashPassword(password);
      const { rows: created } = await client.query(
        `insert into users (email, display_name, password_hash, email_verified_at)
         values ($1, $2, $3, now()) returning id`,
        [row.email, displayName, passwordHash],
      );
      userId = (created[0] as { id: string }).id;
      createdAccount = true;
    }

    const { rows: memberRows } = await client.query(
      `select role from memberships where organization_id = $1 and user_id = $2`,
      [organizationId, userId],
    );
    if (memberRows.length > 0) {
      throw new AuthFlowError(409, "Jesteś już członkiem tej organizacji.");
    }
    if (createdAccount || input.acceptTerms === true) {
      const consentEntries: [string, boolean][] = [
        ["terms", true],
        ["privacy", true],
      ];
      if (typeof input.marketingConsent === "boolean") {
        consentEntries.push(["marketing", input.marketingConsent]);
      }
      for (const [kind, granted] of consentEntries) {
        await client.query(
          `insert into consent_records
             (user_id, organization_id, document_kind, document_version,
              granted, source, ip_address, user_agent)
           values ($1, $2, $3, $4, $5, 'invitation', $6, $7)`,
          [
            userId,
            organizationId,
            kind,
            LEGAL_DOCUMENT_VERSION,
            granted,
            metadata?.ipAddress ?? null,
            metadata?.userAgent ?? null,
          ],
        );
      }
    }
    await client.query(
      `insert into memberships (organization_id, user_id, role, invited_by)
       values ($1, $2, $3, $4)`,
      [organizationId, userId, role, row.created_by],
    );
    await appendAudit(client, {
      organizationId,
      actor: userId,
      action: "member.invitation_accepted",
      subject: userId,
      occurredAt: new Date().toISOString(),
      details: { role, createdAccount: String(createdAccount) },
    });
    await appendAuthAudit(client, {
      userId,
      organizationId,
      action: "member.invitation_accepted",
      subject: userId,
      details: { role, createdAccount },
      metadata,
    });
    await client.query("commit");
    return { organizationId, role, userId, createdAccount };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

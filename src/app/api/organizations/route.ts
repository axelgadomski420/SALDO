import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { appendAuditEvent } from "@/domain/audit";
import { normalizeCurrency } from "@/domain/currencies";
import { validateOrganizationInput } from "@/domain/organizations";
import {
  orgColorVariantsFor,
  themeForKind,
} from "@/domain/profileThemes";
import { currentUser } from "@/server/currentUser";
import { appBaseUrl } from "@/server/auth/email";
import { getPool, isUniqueViolation } from "@/server/db";
import { sendWelcomeEmail } from "@/server/onboarding/service";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export const GET = withApiErrors(async function GET() {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const user = await currentUser(pool);
  if (!user) return await jsonError(401, "Nie jesteś zalogowany.");

  const { rows } = await pool.query(
    `select o.id, o.kind, o.legal_name, o.nip, o.tax_regime, m.role, o.created_at,
            o.base_currency, o.language, o.locale, o.color_variant
       from memberships m
       join organizations o on o.id = m.organization_id
      where m.user_id = $1
      order by o.created_at asc`,
    [user.id],
  );
  return NextResponse.json(await localizePayload({
    organizations: (
      rows as {
        id: string;
        kind: string;
        legal_name: string;
        nip: string | null;
        tax_regime: string;
        role: string;
        created_at: string;
        base_currency: string;
        language: string;
        locale: string;
        color_variant: string | null;
      }[]
    ).map((row) => ({
      id: row.id,
      kind: row.kind,
      legalName: row.legal_name,
      nip: row.nip,
      taxRegime: row.tax_regime,
      role: row.role,
      createdAt: row.created_at,
      baseCurrency: row.base_currency,
      language: row.language,
      locale: row.locale,
      colorVariant: row.color_variant,
    })),
  }));
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const user = await currentUser(pool);
  if (!user) return await jsonError(401, "Zaloguj się, aby utworzyć organizację.");

  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane żądania.");

  const validation = validateOrganizationInput(body);
  if (!validation.ok) {
    return await jsonError(400, "Popraw dane organizacji.", { errors: validation.errors });
  }
  const input = validation.value;
  const baseCurrency = normalizeCurrency(body.baseCurrency ?? "PLN");
  if (!baseCurrency) return await jsonError(400, "Obsługiwane waluty bazowe: PLN, EUR, USD.");
  const language = body.language === "en" ? "en" : "pl";
  const locale = language === "en" ? "en-GB" : "pl-PL";

  const client = await pool.connect();
  try {
    await client.query("begin");
    // Per-organization colour: consecutive organizations of the same
    // profile family rotate through the family variants, so three
    // companies of one owner start with three different colours
    // (docs/PROFILE_THEMES.md). Changeable later in settings.
    const family = orgColorVariantsFor(themeForKind(input.kind).profile);
    const siblings = await client.query(
      `select count(*)::int as n from organizations o
         join memberships m on m.organization_id = o.id
        where m.user_id = $1 and o.kind = $2`,
      [user.id, input.kind],
    );
    const siblingCount = (siblings.rows[0] as { n: number }).n;
    const colorVariant =
      siblingCount === 0
        ? null
        : (family[(siblingCount - 1) % family.length]?.id ?? null);
    const { rows } = await client.query(
      `insert into organizations
         (kind, tax_regime, legal_name, nip, base_currency, language, locale, color_variant)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       returning id, kind, legal_name, nip, tax_regime, created_at,
                 base_currency, language, locale`,
      [input.kind, input.taxRegime, input.legalName, input.nip, baseCurrency, language, locale, colorVariant],
    );
    const organization = rows[0] as {
      id: string;
      kind: string;
      legal_name: string;
      nip: string | null;
      tax_regime: string;
      created_at: string;
      base_currency: string;
      language: string;
      locale: string;
    };

    await client.query(
      "insert into memberships (organization_id, user_id, role) values ($1, $2, 'owner')",
      [organization.id, user.id],
    );
    await client.query(
      "insert into organization_auth_settings (organization_id) values ($1)",
      [organization.id],
    );
    await client.query(
      "insert into onboarding_state (organization_id) values ($1)",
      [organization.id],
    );

    const audit = appendAuditEvent(
      [],
      {
        organizationId: organization.id,
        actor: user.id,
        action: "organization.created",
        subject: organization.id,
        occurredAt: new Date().toISOString(),
        details: { kind: input.kind, taxRegime: input.taxRegime },
      },
      sha256,
    );
    await client.query(
      `insert into audit_events
         (organization_id, sequence, actor, action, subject, details,
          previous_hash, hash, occurred_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        audit.organizationId,
        audit.sequence,
        audit.actor,
        audit.action,
        audit.subject,
        JSON.stringify(audit.details ?? {}),
        audit.previousHash,
        audit.hash,
        audit.occurredAt,
      ],
    );

    await client.query("commit");
    // Welcome email with honest delivery status recorded on the
    // onboarding state; a missing SMTP never blocks organization
    // creation and is never reported as sent.
    const welcomeEmail = await sendWelcomeEmail(
      pool,
      user,
      organization.id,
      appBaseUrl(request),
    ).catch(() => ({ status: "failed" }));
    return NextResponse.json(
      await localizePayload({
        organization: {
          id: organization.id,
          kind: organization.kind,
          legalName: organization.legal_name,
          nip: organization.nip,
          taxRegime: organization.tax_regime,
          role: "owner",
          createdAt: organization.created_at,
          baseCurrency: organization.base_currency,
          language: organization.language,
          locale: organization.locale,
        },
        welcomeEmail,
        onboardingUrl: "/onboarding",
      }),
      { status: 201 },
    );
  } catch (error) {
    await client.query("rollback");
    if (isUniqueViolation(error)) {
      return await jsonError(409, "Organizacja z tym NIP już istnieje w SALDO.");
    }
    throw error;
  } finally {
    client.release();
  }
});

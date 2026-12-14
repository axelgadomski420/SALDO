import { NextResponse } from "next/server";
import { normalizeCurrency } from "@/domain/currencies";
import { localizedError, normalizeLocale } from "@/domain/i18n";
import {
  isOrgColorVariantFor,
  orgColorVariantsFor,
  themeForKind,
} from "@/domain/profileThemes";
import { appendAudit } from "@/server/audit";
import { getPool } from "@/server/db";
import { databaseNotConfigured, readJsonBody, localizePayload } from "@/server/http";
import { localeFromRequest } from "@/server/i18n";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Organization language (documents/briefing) and base currency.
 * Base currency defaults to PLN and may change only before the first
 * financial transaction; afterwards the change is explicitly blocked
 * rather than silently re-denominating history.
 */
export const GET = withApiErrors(async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const { id } = await context.params;
  const guard = await guardOrganization(pool, id, "twin:read");
  if (!guard.ok) return guard.response;
  const { rows } = await pool.query(
    "select base_currency, locale, language, color_variant, kind from organizations where id = $1",
    [id],
  );
  const row = rows[0] as {
    base_currency: string;
    locale: string;
    language: string;
    color_variant: string | null;
    kind: "personal" | "jdg" | "company" | "ngo";
  };
  const profile = themeForKind(row.kind).profile;
  return NextResponse.json(await localizePayload({
    settings: {
      organizationId: id,
      baseCurrency: row.base_currency,
      locale: row.locale,
      language: row.language,
      colorVariant: row.color_variant,
      colorVariants: orgColorVariantsFor(profile).map((variant) => ({
        id: variant.id,
        namePl: variant.namePl,
        nameEn: variant.nameEn,
        accentLight: variant.accentLight,
        accentDark: variant.accentDark,
      })),
    },
  }));
});

export const PUT = withApiErrors(async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const { id } = await context.params;
  const guard = await guardOrganization(pool, id, "organization:manage");
  if (!guard.ok) return guard.response;
  const locale = localeFromRequest(request, guard.user.preferredLocale);
  const body = await readJsonBody(request);
  if (!body) {
    return NextResponse.json(localizedError(locale, "error.validation"), {
      status: 400,
    });
  }

  const language =
    body.language === "pl" || body.language === "en" ? body.language : null;
  const orgLocale = normalizeLocale(
    typeof body.locale === "string"
      ? body.locale
      : language === "en"
        ? "en-GB"
        : language === "pl"
          ? "pl-PL"
          : null,
  );
  const baseCurrency =
    body.baseCurrency === undefined
      ? undefined
      : normalizeCurrency(body.baseCurrency);
  const colorVariant =
    body.colorVariant === undefined
      ? undefined
      : body.colorVariant === null
        ? null
        : typeof body.colorVariant === "string"
          ? body.colorVariant
          : undefined;
  if (baseCurrency === null) {
    return NextResponse.json(
      localizedError(locale, "error.unsupportedCurrency"),
      { status: 400 },
    );
  }
  if (!orgLocale && baseCurrency === undefined && colorVariant === undefined) {
    return NextResponse.json(localizedError(locale, "error.validation"), {
      status: 400,
    });
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    const current = await client.query(
      "select base_currency, locale, language, color_variant, kind from organizations where id = $1 for update",
      [id],
    );
    const row = current.rows[0] as {
      base_currency: string;
      locale: string;
      language: string;
      color_variant: string | null;
      kind: "personal" | "jdg" | "company" | "ngo";
    };
    if (
      colorVariant !== undefined &&
      colorVariant !== null &&
      !isOrgColorVariantFor(colorVariant, themeForKind(row.kind).profile)
    ) {
      await client.query("rollback");
      return NextResponse.json(localizedError(locale, "error.validation"), {
        status: 400,
      });
    }
    if (baseCurrency && baseCurrency !== row.base_currency) {
      const activity = await client.query(
        `select
           exists(select 1 from bank_transactions where organization_id = $1) or
           exists(select 1 from sales_invoices where organization_id = $1) or
           exists(select 1 from purchase_invoice_data where organization_id = $1) or
           exists(select 1 from journal_entries where organization_id = $1)
           as has_activity`,
        [id],
      );
      if ((activity.rows[0] as { has_activity: boolean }).has_activity) {
        await client.query("rollback");
        return NextResponse.json(
          localizedError(locale, "error.baseCurrencyLocked"),
          { status: 409 },
        );
      }
    }
    const nextLocale = orgLocale ?? row.locale;
    const nextLanguage = language ?? (nextLocale.startsWith("en") ? "en" : "pl");
    const nextCurrency = baseCurrency ?? row.base_currency;
    const nextColorVariant =
      colorVariant === undefined ? row.color_variant : colorVariant;
    await client.query(
      `update organizations
          set base_currency = $2, locale = $3, language = $4, color_variant = $5
        where id = $1`,
      [id, nextCurrency, nextLocale, nextLanguage, nextColorVariant],
    );
    await appendAudit(client, {
      organizationId: id,
      actor: guard.user.id,
      action: "organization.settings.updated",
      subject: id,
      occurredAt: new Date().toISOString(),
      details: {
        baseCurrency: nextCurrency,
        locale: nextLocale,
        language: nextLanguage,
      },
    });
    await client.query("commit");
    return NextResponse.json(await localizePayload({
      settings: {
        organizationId: id,
        baseCurrency: nextCurrency,
        locale: nextLocale,
        language: nextLanguage,
      },
    }));
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
});

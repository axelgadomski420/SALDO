import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { bankingErrorResponse } from "@/server/banking/http";
import {
  deleteCategoryRule,
  setCategoryRuleStatus,
} from "@/server/banking/service";
import { withApiErrors } from "@/server/apiErrors";

const STATUSES = ["active", "shadow", "disabled"] as const;

/** Change a learned rule's status: active / shadow (counted only) / disabled. */
export const PATCH = withApiErrors(async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "documents:write",
  );
  if (!guard.ok) return guard.response;
  if (
    typeof body.status !== "string" ||
    !(STATUSES as readonly string[]).includes(body.status)
  ) {
    return await jsonError(400, "Status reguły: active, shadow albo disabled.");
  }
  try {
    const { id } = await context.params;
    const rule = await setCategoryRuleStatus(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      ruleId: id,
      status: body.status as (typeof STATUSES)[number],
    });
    return NextResponse.json(await localizePayload({ rule }));
  } catch (error) {
    return await bankingErrorResponse(error);
  }
});

/** Delete a learned rule. Past categorisations keep their provenance. */
export const DELETE = withApiErrors(async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "documents:write");
  if (!guard.ok) return guard.response;
  try {
    const { id } = await context.params;
    await deleteCategoryRule(pool, {
      organizationId: organizationId as string,
      actorUserId: guard.user.id,
      ruleId: id,
    });
    return NextResponse.json(await localizePayload({ deleted: true }));
  } catch (error) {
    return await bankingErrorResponse(error);
  }
});

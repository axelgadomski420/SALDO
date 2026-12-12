import { NextResponse } from "next/server";
import { can } from "@/domain/organizations";
import { currentUser } from "@/server/currentUser";
import { mfaPolicyBlock } from "@/server/auth/policy";
import { getPool } from "@/server/db";
import { membershipRole } from "@/server/documents/documents";
import { listReviewQueue } from "@/server/documents/extraction";
import { databaseNotConfigured, jsonError } from "@/server/http";

export async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const user = await currentUser(pool);
  if (!user) return jsonError(401, "Nie jesteś zalogowany.");
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  if (!organizationId) {
    return jsonError(400, "Podaj organizację (organizationId).");
  }
  const role = await membershipRole(pool, user.id, organizationId);
  if (!role || !can(role, "documents:read")) {
    return jsonError(404, "Nie znaleziono organizacji.");
  }
  const policyBlock = await mfaPolicyBlock(pool, user, organizationId, role);
  if (policyBlock) return jsonError(403, policyBlock, { mfaEnrollmentRequired: true });
  const queue = await listReviewQueue(pool, organizationId);
  return NextResponse.json({ queue });
}

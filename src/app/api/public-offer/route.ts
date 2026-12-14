import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import {
  SalesError,
  decidePublicOffer,
  publicOffer,
} from "@/server/sales/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Public offer acceptance link. The token travels in the POST body
 * (not in API logs); only its SHA-256 hash is stored server-side.
 * POST { action: "preview", token }
 * POST { action: "decide", token, decision, name, email, reason }
 * Unknown/expired tokens get one generic 404.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const token = typeof body.token === "string" ? body.token : "";
  try {
    if (body.action === "preview") {
      const data = await publicOffer(pool, token);
      return NextResponse.json(await localizePayload(data));
    }
    if (body.action === "decide") {
      const decision = body.decision === "rejected" ? "rejected" : "accepted";
      const forwarded = request.headers.get("x-forwarded-for");
      const ip = forwarded?.split(",")[0]?.trim() || null;
      const data = await decidePublicOffer(pool, token, {
        decision,
        name: typeof body.name === "string" ? body.name : null,
        email: typeof body.email === "string" ? body.email : null,
        reason: typeof body.reason === "string" ? body.reason : null,
        ip,
        userAgent: request.headers.get("user-agent"),
      });
      return NextResponse.json(await localizePayload(data));
    }
    return await jsonError(400, "Nieznana akcja oferty.");
  } catch (error) {
    if (error instanceof SalesError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});

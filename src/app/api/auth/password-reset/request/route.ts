import { NextResponse } from "next/server";
import { PASSWORD_RESET_GENERIC_RESPONSE } from "@/domain/auth";
import { requestPasswordReset } from "@/server/auth/account";
import { str } from "@/server/auth/http";
import { getPool } from "@/server/db";
import { readJsonBody, localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

// Anti-enumeration: identical status and body whether the account exists,
// delivery is configured, or the address is malformed.
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  const body = await readJsonBody(request);
  if (pool && body) {
    await requestPasswordReset(pool, str(body.email), request).catch(() => undefined);
  }
  return NextResponse.json(await localizePayload(PASSWORD_RESET_GENERIC_RESPONSE), { status: 202 });
});

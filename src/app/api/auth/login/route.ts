import { NextResponse } from "next/server";
import { verifyAgainstDummy, verifyPassword } from "@/server/auth/passwords";
import { verifySecondFactor } from "@/server/auth/account";
import { appendAuthAudit, requestMetadata } from "@/server/auth/audit";
import { SecretBoxError } from "@/server/auth/totpSecret";
import { startSession } from "@/server/currentUser";
import { loadConsentStatus } from "@/server/privacy/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, setSessionCookie, localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

const INVALID = "Nieprawidłowy email lub hasło.";

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();

  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane żądania.");

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const totpCode = typeof body.totpCode === "string" ? body.totpCode.trim() : "";
  if (!email || !password) return await jsonError(400, "Podaj email i hasło.");

  const { rows } = await pool.query(
    `select id, email, display_name, password_hash, mfa_enabled
       from users where email = $1`,
    [email],
  );
  const user = rows[0] as
    | {
        id: string;
        email: string;
        display_name: string;
        password_hash: string | null;
        mfa_enabled: boolean;
      }
    | undefined;

  // Same answer and similar timing whether the email exists or not.
  const passwordOk = user?.password_hash
    ? await verifyPassword(password, user.password_hash)
    : await verifyAgainstDummy(password).then(() => false);
  if (!user || !passwordOk) return await jsonError(401, INVALID);

  const metadata = requestMetadata(request);
  if (user.mfa_enabled) {
    if (!totpCode) {
      return await jsonError(401, "Podaj kod z aplikacji uwierzytelniającej albo kod odzyskiwania.", {
        mfaRequired: true,
      });
    }
    let factor: "totp" | "recovery" | null;
    try {
      // TOTP secret decrypts AES-256-GCM; a legacy plaintext row is
      // re-encrypted in place. Missing AUTH_SECRET_KEY is an explicit
      // 503 — verification never falls back to plaintext storage.
      // Recovery codes are consumed atomically and audited.
      factor = await verifySecondFactor(pool, user.id, totpCode, metadata);
    } catch (error) {
      if (error instanceof SecretBoxError) {
        return await jsonError(error.status, error.message);
      }
      throw error;
    }
    if (!factor) {
      return await jsonError(401, "Kod MFA jest nieprawidłowy.", { mfaRequired: true });
    }
  }

  const token = await startSession(pool, user.id, metadata);
  await appendAuthAudit(pool, {
    userId: user.id,
    action: "auth.login",
    subject: user.id,
    details: { mfa: user.mfa_enabled },
    metadata,
  });
  const consents = await loadConsentStatus(pool, user.id).catch(() => null);
  const response = NextResponse.json(await localizePayload({
    user: { id: user.id, email: user.email, displayName: user.display_name },
    legalAcceptanceRequired: consents?.acceptanceRequired ?? false,
    legalDocumentsMissing: consents?.missing ?? [],
  }));
  setSessionCookie(response, token);
  return response;
});

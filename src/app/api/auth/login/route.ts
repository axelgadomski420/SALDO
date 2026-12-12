import { NextResponse } from "next/server";
import { verifyAgainstDummy, verifyPassword } from "@/server/auth/passwords";
import { verifyTotpCode } from "@/server/auth/totp";
import { startSession } from "@/server/currentUser";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, setSessionCookie } from "@/server/http";

const INVALID = "Nieprawidłowy email lub hasło.";

export async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();

  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "Nieprawidłowe dane żądania.");

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const totpCode = typeof body.totpCode === "string" ? body.totpCode.trim() : "";
  if (!email || !password) return jsonError(400, "Podaj email i hasło.");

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
  if (!user || !passwordOk) return jsonError(401, INVALID);

  if (user.mfa_enabled) {
    if (!totpCode) {
      return jsonError(401, "Podaj kod z aplikacji uwierzytelniającej.", {
        mfaRequired: true,
      });
    }
    const secretRows = (
      await pool.query("select totp_secret_base32 from mfa_secrets where user_id = $1", [
        user.id,
      ])
    ).rows as { totp_secret_base32: string }[];
    const secret = secretRows[0]?.totp_secret_base32;
    if (!secret) {
      return jsonError(
        503,
        "MFA jest włączone, ale brakuje sekretu TOTP. Skontaktuj się z pomocą SALDO.",
      );
    }
    if (!verifyTotpCode(secret, totpCode)) {
      return jsonError(401, "Kod MFA jest nieprawidłowy.", { mfaRequired: true });
    }
  }

  const token = await startSession(pool, user.id);
  const response = NextResponse.json({
    user: { id: user.id, email: user.email, displayName: user.display_name },
  });
  setSessionCookie(response, token);
  return response;
}

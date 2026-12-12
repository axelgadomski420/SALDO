import { NextResponse } from "next/server";
import { isValidEmail } from "@/domain/organizations";
import { hashPassword, validatePassword } from "@/server/auth/passwords";
import { sendEmailVerification } from "@/server/auth/account";
import { appendAuthAudit, requestMetadata } from "@/server/auth/audit";
import { startSession } from "@/server/currentUser";
import { getPool, isUniqueViolation } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, setSessionCookie } from "@/server/http";

export async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();

  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "Nieprawidłowe dane żądania.");

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const displayName =
    typeof body.displayName === "string" ? body.displayName.trim() : "";

  const errors: Record<string, string> = {};
  if (!isValidEmail(email)) errors.email = "Podaj prawidłowy adres email.";
  if (displayName.length < 2) errors.displayName = "Podaj imię i nazwisko lub nazwę.";
  const passwordErrors = validatePassword(password);
  if (passwordErrors.length > 0) errors.password = passwordErrors.join(" ");
  if (Object.keys(errors).length > 0) {
    return jsonError(400, "Popraw dane formularza.", { errors });
  }

  try {
    const passwordHash = await hashPassword(password);
    const { rows } = await pool.query(
      `insert into users (email, display_name, password_hash)
       values ($1, $2, $3)
       returning id, email, display_name`,
      [email, displayName, passwordHash],
    );
    const user = rows[0] as { id: string; email: string; display_name: string };
    const metadata = requestMetadata(request);
    const token = await startSession(pool, user.id, metadata);
    await appendAuthAudit(pool, {
      userId: user.id,
      action: "auth.registered",
      subject: user.id,
      metadata,
    });
    // Verification link by email; without SMTP the status says so plainly
    // instead of pretending the link was sent.
    const delivery = await sendEmailVerification(
      pool, { id: user.id, email: user.email }, request,
    ).catch(() => ({ status: "failed" as const }));
    const response = NextResponse.json(
      {
        user: {
          id: user.id, email: user.email, displayName: user.display_name,
          emailVerified: false,
        },
        emailVerification: { deliveryStatus: delivery.status },
      },
      { status: 201 },
    );
    setSessionCookie(response, token);
    return response;
  } catch (error) {
    if (isUniqueViolation(error)) {
      return jsonError(409, "Konto z tym adresem email już istnieje. Zaloguj się.");
    }
    throw error;
  }
}

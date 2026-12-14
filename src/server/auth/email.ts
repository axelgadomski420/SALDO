import { appendFile } from "node:fs/promises";
import nodemailer from "nodemailer";
import { smtpConfig } from "../briefing/email.ts";
import { t, type Locale } from "../../domain/i18n.ts";
import { logEvent } from "../logger.ts";

/**
 * Transactional auth email (verification, password reset, invitation)
 * over the same SMTP configuration as the Daily Briefing.
 *
 * Honesty rules:
 *  - without SMTP the status is explicitly "not_configured" — callers
 *    surface it instead of pretending a link was sent;
 *  - links (which carry one-time tokens) are never logged;
 *  - SALDO_EMAIL_TEST_CAPTURE_FILE is a test-only sink: it appends the
 *    message as JSON lines to a local file so e2e can follow the link.
 *    It is refused in production, where it would persist live tokens.
 */
export type AuthEmailDelivery =
  | { readonly status: "sent" }
  | { readonly status: "captured-test" }
  | { readonly status: "not_configured" }
  | { readonly status: "failed" };

export function emailTestCaptureFile(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const file = env.SALDO_EMAIL_TEST_CAPTURE_FILE?.trim();
  if (!file) return null;
  if (env.NODE_ENV === "production" || env.SALDO_ENV === "production") return null;
  return file;
}

export function authEmailConfigured(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return emailTestCaptureFile(env) !== null || smtpConfig(env) !== null;
}

/** Public base URL for emailed links: APP_BASE_URL wins over request origin. */
export function appBaseUrl(
  request: Request,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const configured = env.APP_BASE_URL?.trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      // Invalid APP_BASE_URL: in production fail closed (audit SEC-03) —
      // deriving the origin of emailed one-time-token links from the
      // Host header lets an attacker poison reset/invite links.
      if (env.NODE_ENV === "production") {
        throw new Error("APP_BASE_URL jest nieprawidłowe; linki email wymagają poprawnej konfiguracji.");
      }
    }
  } else if (env.NODE_ENV === "production") {
    throw new Error("Brak APP_BASE_URL; linki email wymagają jawnej konfiguracji w produkcji.");
  }
  return new URL(request.url).origin;
}

export async function sendAuthEmail(input: {
  to: string;
  subject: string;
  text: string;
}): Promise<AuthEmailDelivery> {
  const captureFile = emailTestCaptureFile();
  if (captureFile) {
    await appendFile(
      captureFile,
      `${JSON.stringify({
        to: input.to,
        subject: input.subject,
        text: input.text,
        capturedAt: new Date().toISOString(),
        testOnly: true,
      })}\n`,
      "utf8",
    );
    return { status: "captured-test" };
  }
  const config = smtpConfig();
  if (!config) return { status: "not_configured" };
  try {
    const transport = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      auth:
        config.user && config.pass
          ? { user: config.user, pass: config.pass }
          : undefined,
    });
    await transport.sendMail({
      from: config.from,
      to: input.to,
      subject: input.subject,
      text: input.text,
    });
    return { status: "sent" };
  } catch (error) {
    // Error name only: SMTP errors can embed addresses or message content.
    logEvent("error", "auth_email_failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return { status: "failed" };
  }
}

export function authLinkEmail(input: {
  heading: string;
  body: string;
  link: string;
  validity: string;
  locale?: Locale;
}): string {
  const locale = input.locale ?? "pl-PL";
  return [
    input.heading,
    "",
    input.body,
    "",
    input.link,
    "",
    t(locale, "email.linkValidity", { validity: input.validity }),
    t(locale, "email.ignore"),
    "",
    "SALDO — Autonomous Financial Intelligence",
  ].join("\n");
}

import nodemailer from "nodemailer";

/**
 * Email delivery for the Daily Briefing via SMTP configured purely by env
 * (SMTP_HOST/PORT/USER/PASS/FROM). nodemailer is the standard, maintained
 * SMTP client for Node — writing a hand-rolled SMTP/TLS client for a
 * financial product would be a liability, not a saving.
 *
 * Without configuration the channel is honestly unavailable: the briefing
 * is still generated and delivered in-app, and settings report the
 * missing SMTP configuration instead of pretending email works.
 */

export interface SmtpConfig {
  readonly host: string;
  readonly port: number;
  readonly user: string | null;
  readonly pass: string | null;
  readonly from: string;
  readonly secure: boolean;
}

export function smtpConfig(
  env: NodeJS.ProcessEnv = process.env,
): SmtpConfig | null {
  const host = env.SMTP_HOST?.trim();
  const from = env.SMTP_FROM?.trim();
  if (!host || !from) return null;
  const port = Number(env.SMTP_PORT ?? "587");
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return {
    host,
    port,
    user: env.SMTP_USER?.trim() || null,
    pass: env.SMTP_PASS || null,
    from,
    secure: env.SMTP_SECURE === "true" || port === 465,
  };
}

export function smtpConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return smtpConfig(env) !== null;
}

export async function sendBriefingEmail(input: {
  recipients: readonly string[];
  subject: string;
  markdown: string;
  html: string;
}): Promise<void> {
  const config = smtpConfig();
  if (!config) {
    throw new Error(
      "Kanał email niedostępny: brak konfiguracji SMTP (SMTP_HOST/SMTP_FROM).",
    );
  }
  if (input.recipients.length === 0) {
    throw new Error("Brak odbiorców email (właściciele/admini organizacji).");
  }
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
    to: [...input.recipients],
    subject: input.subject,
    text: input.markdown,
    html: input.html,
  });
}

import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  AUTH_TOKEN_TTL_MS,
  PASSWORD_RESET_GENERIC_RESPONSE,
  authTokenState,
  isInvitableRole,
  mfaPolicyState,
  seatLimitReached,
  sessionIdleExpired,
  validateSessionIdleTimeout,
} from "../src/domain/auth.ts";
import { authEmailConfigured, emailTestCaptureFile, sendAuthEmail } from "../src/server/auth/email.ts";
import {
  generateRecoveryCodes,
  hashRecoveryCode,
  looksLikeRecoveryCode,
  normalizeRecoveryCode,
} from "../src/server/auth/recoveryCodes.ts";
import { rateLimitRulesFor } from "../src/server/security/rateLimit.ts";
import { hashAuthToken } from "../src/server/auth/tokens.ts";
import { totpCode, verifyTotpCounter } from "../src/server/auth/totp.ts";

test("auth token TTLs and states: active, expired, consumed, revoked", () => {
  assert.equal(AUTH_TOKEN_TTL_MS.email_verification, 24 * 3600_000);
  assert.equal(AUTH_TOKEN_TTL_MS.password_reset, 3600_000);
  assert.equal(AUTH_TOKEN_TTL_MS.invitation, 7 * 24 * 3600_000);
  const now = new Date("2026-12-12T12:00:00Z");
  const base = { expiresAt: new Date(now.getTime() + 1000), consumedAt: null, revokedAt: null };
  assert.equal(authTokenState(base, now), "active");
  assert.equal(authTokenState({ ...base, expiresAt: now }, now), "expired");
  assert.equal(authTokenState({ ...base, consumedAt: now }, now), "consumed");
  assert.equal(authTokenState({ ...base, revokedAt: now }, now), "revoked");
  // Consumed wins over expiry: a spent token never becomes usable again.
  assert.equal(
    authTokenState({ expiresAt: now, consumedAt: now, revokedAt: null }, now),
    "consumed",
  );
  const token = "sekretny-token-testowy";
  assert.notEqual(hashAuthToken(token), token);
  assert.match(hashAuthToken(token), /^[0-9a-f]{64}$/);
});

test("recovery codes: 10 unique, hashed, normalization tolerant", () => {
  const codes = generateRecoveryCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const code of codes) {
    assert.match(code, /^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
    assert.equal(looksLikeRecoveryCode(code), true);
    assert.equal(
      hashRecoveryCode(code.toLowerCase().replace("-", " ")),
      hashRecoveryCode(code),
    );
    assert.notEqual(hashRecoveryCode(code), normalizeRecoveryCode(code));
  }
  assert.equal(looksLikeRecoveryCode("123456"), false);
  assert.equal(looksLikeRecoveryCode("krotki"), false);
});

test("TOTP counter supports replay rejection", () => {
  const secret = "JBSWY3DPEHPK3PXP";
  const at = 1_700_000_000_000;
  const code = totpCode(secret, at);
  const counter = verifyTotpCounter(secret, code, at);
  assert.equal(counter, Math.floor(at / 1000 / 30));
  // Same code one step later still verifies (drift) but with the old
  // counter, so a persisted last counter rejects the replay.
  assert.equal(verifyTotpCounter(secret, code, at + 30_000), counter);
  assert.equal(verifyTotpCounter(secret, "000000", at), null);
});

test("invitation roles never include owner; seat limit mechanism", () => {
  assert.equal(isInvitableRole("owner"), false);
  assert.equal(isInvitableRole("admin"), true);
  assert.equal(isInvitableRole("accountant"), true);
  assert.equal(isInvitableRole("superuser"), false);
  // No configured limit = no cap invented by code.
  assert.equal(seatLimitReached({ seatLimit: null, memberCount: 999, pendingInvitationCount: 9 }), false);
  assert.equal(seatLimitReached({ seatLimit: 3, memberCount: 2, pendingInvitationCount: 0 }), false);
  // Pending invitations reserve seats.
  assert.equal(seatLimitReached({ seatLimit: 3, memberCount: 2, pendingInvitationCount: 1 }), true);
  assert.equal(seatLimitReached({ seatLimit: 3, memberCount: 3, pendingInvitationCount: 0 }), true);
});

test("MFA policy: grace period then blocked, only privileged roles", () => {
  const joined = new Date("2026-12-01T00:00:00Z");
  const base = {
    role: "admin" as const,
    mfaEnabled: false,
    requireMfaPrivileged: true,
    mfaRequiredSince: new Date("2026-12-10T00:00:00Z"),
    mfaGraceDays: 14,
    membershipCreatedAt: joined,
  };
  assert.equal(mfaPolicyState(base, new Date("2026-12-20T00:00:00Z")).state, "grace");
  assert.equal(mfaPolicyState(base, new Date("2026-12-25T00:00:00Z")).state, "blocked");
  assert.equal(mfaPolicyState({ ...base, mfaEnabled: true }).state, "satisfied");
  assert.equal(mfaPolicyState({ ...base, role: "accountant" }).state, "not-required");
  assert.equal(mfaPolicyState({ ...base, requireMfaPrivileged: false }).state, "not-required");
  // A member joining after the policy starts gets grace from joining.
  const lateJoiner = { ...base, membershipCreatedAt: new Date("2026-12-20T00:00:00Z") };
  assert.equal(mfaPolicyState(lateJoiner, new Date("2026-12-25T00:00:00Z")).state, "grace");
});

test("password reset response is generic; idle timeout validation", () => {
  assert.match(PASSWORD_RESET_GENERIC_RESPONSE.message, /Jeśli konto/);
  assert.equal(validateSessionIdleTimeout(null).ok, true);
  assert.equal(validateSessionIdleTimeout(60).minutes, 60);
  assert.equal(validateSessionIdleTimeout(5).ok, false);
  assert.equal(validateSessionIdleTimeout(999_999).ok, false);
  const created = new Date("2026-12-12T10:00:00Z");
  assert.equal(sessionIdleExpired({
    lastSeenAt: created, createdAt: created, idleTimeoutMinutes: 60,
    now: new Date("2026-12-12T10:59:00Z"),
  }), false);
  assert.equal(sessionIdleExpired({
    lastSeenAt: created, createdAt: created, idleTimeoutMinutes: 60,
    now: new Date("2026-12-12T11:01:00Z"),
  }), true);
  assert.equal(sessionIdleExpired({
    lastSeenAt: created, createdAt: created, idleTimeoutMinutes: null,
    now: new Date("2027-01-12T11:01:00Z"),
  }), false);
});

test("auth email: explicit not-configured, test capture refused in production", async () => {
  const noSmtp = { NODE_ENV: "test" } as NodeJS.ProcessEnv;
  assert.equal(authEmailConfigured(noSmtp), false);
  const prodCapture = {
    NODE_ENV: "production",
    SALDO_EMAIL_TEST_CAPTURE_FILE: "/tmp/capture.jsonl",
  } as NodeJS.ProcessEnv;
  assert.equal(emailTestCaptureFile(prodCapture), null);

  const dir = await mkdtemp(join(tmpdir(), "saldo-email-capture-"));
  const file = join(dir, "capture.jsonl");
  const previous = process.env.SALDO_EMAIL_TEST_CAPTURE_FILE;
  process.env.SALDO_EMAIL_TEST_CAPTURE_FILE = file;
  try {
    const delivery = await sendAuthEmail({
      to: "test@example.invalid",
      subject: "SALDO — test",
      text: "link testowy",
    });
    assert.equal(delivery.status, "captured-test");
    const captured = JSON.parse((await readFile(file, "utf8")).trim());
    assert.equal(captured.to, "test@example.invalid");
    assert.equal(captured.testOnly, true);
  } finally {
    if (previous === undefined) delete process.env.SALDO_EMAIL_TEST_CAPTURE_FILE;
    else process.env.SALDO_EMAIL_TEST_CAPTURE_FILE = previous;
  }
});

test("rate limits cover resend, token confirm and sensitive auth actions", () => {
  assert.ok(rateLimitRulesFor("/api/auth/email-verification/resend", "POST")
    .some((rule) => rule.keyKind === "session"));
  assert.ok(rateLimitRulesFor("/api/auth/password-reset/request", "POST")
    .some((rule) => rule.keyKind === "account"));
  assert.ok(rateLimitRulesFor("/api/auth/invitations/accept", "POST").length > 0);
  assert.ok(rateLimitRulesFor("/api/auth/mfa/enroll/confirm", "POST").length > 0);
  assert.deepEqual(rateLimitRulesFor("/api/auth/security", "GET"), []);
});

test("audit SEC-03: production emailed-link origin fails closed without APP_BASE_URL", async () => {
  const { appBaseUrl } = await import("../src/server/auth/email.ts");
  const req = new Request("https://attacker.example/reset");
  assert.throws(() => appBaseUrl(req, { NODE_ENV: "production" } as NodeJS.ProcessEnv), /APP_BASE_URL/);
  assert.throws(
    () => appBaseUrl(req, { NODE_ENV: "production", APP_BASE_URL: "not a url" } as NodeJS.ProcessEnv),
    /APP_BASE_URL/,
  );
  assert.equal(
    appBaseUrl(req, { NODE_ENV: "production", APP_BASE_URL: "https://saldo.example/app" } as NodeJS.ProcessEnv),
    "https://saldo.example",
  );
  assert.equal(appBaseUrl(req, {} as NodeJS.ProcessEnv), "https://attacker.example");
});

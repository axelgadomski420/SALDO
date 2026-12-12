import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isValidNip,
  validateOrganizationInput,
} from "../src/domain/organizations.ts";
import {
  hashPassword,
  validatePassword,
  verifyPassword,
} from "../src/server/auth/passwords.ts";
import {
  createSessionToken,
  hashSessionToken,
  isSessionExpired,
} from "../src/server/auth/sessions.ts";
import {
  base32Encode,
  generateTotpSecret,
  otpauthUri,
  totpCode,
  verifyTotpCode,
} from "../src/server/auth/totp.ts";

test("password hash verifies, wrong password and tampered hash do not", async () => {
  const stored = await hashPassword("poprawne-haslo-123");
  assert.match(stored, /^scrypt\$16384\$8\$1\$/);
  assert.equal(await verifyPassword("poprawne-haslo-123", stored), true);
  assert.equal(await verifyPassword("bledne-haslo-123", stored), false);
  assert.equal(await verifyPassword("poprawne-haslo-123", "nie-hash"), false);
  // Same password, different salt.
  assert.notEqual(await hashPassword("poprawne-haslo-123"), stored);
});

test("password policy requires length, a letter and a digit", () => {
  assert.ok(validatePassword("krotkie1").length > 0);
  assert.ok(validatePassword("same-litery-bez-cyfr").length > 0);
  assert.deepEqual(validatePassword("dlugie-haslo-123"), []);
});

test("TOTP matches the RFC 6238 test vector", () => {
  // RFC 6238 Appendix B: secret "12345678901234567890" (SHA-1), T=59s
  // gives the 8-digit code 94287082.
  const secret = base32Encode(Buffer.from("12345678901234567890", "ascii"));
  assert.equal(secret, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.equal(totpCode(secret, 59_000, 8), "94287082");
  assert.equal(totpCode(secret, 59_000), "287082");
  assert.equal(verifyTotpCode(secret, "287082", 59_000), true);
  // ±1 step window accepts the neighbouring step, rejects far ones.
  assert.equal(verifyTotpCode(secret, "287082", 89_000), true);
  assert.equal(verifyTotpCode(secret, "287082", 300_000), false);
  assert.equal(verifyTotpCode(secret, "000000", 59_000), false);
});

test("generated TOTP secret produces a usable otpauth URI", () => {
  const secret = generateTotpSecret();
  assert.match(secret, /^[A-Z2-7]+$/);
  const uri = otpauthUri(secret, "jan@example.pl");
  assert.ok(uri.startsWith("otpauth://totp/SALDO%3Ajan%40example.pl?"));
  assert.ok(uri.includes(`secret=${secret}`));
  assert.equal(verifyTotpCode(secret, totpCode(secret)), true);
});

test("session token hash is not the token and expiry works", () => {
  const now = new Date("2026-12-12T18:00:00Z");
  const session = createSessionToken(now);
  assert.notEqual(session.tokenHash, session.token);
  assert.equal(session.tokenHash, hashSessionToken(session.token));
  assert.match(session.tokenHash, /^[0-9a-f]{64}$/);
  assert.equal(isSessionExpired(session.expiresAt, now), false);
  assert.equal(
    isSessionExpired(session.expiresAt, new Date(now.getTime() + 31 * 86400_000)),
    true,
  );
});

test("NIP checksum accepts a valid NIP and rejects invalid ones", () => {
  // 5261040828 is the well-known example of a checksum-valid Polish NIP.
  assert.equal(isValidNip("5261040828"), true);
  assert.equal(isValidNip("526-104-08-28"), true);
  assert.equal(isValidNip("5261040829"), false);
  assert.equal(isValidNip("1234567890"), false);
  assert.equal(isValidNip("526104082"), false);
  assert.equal(isValidNip("abcdefghij"), false);
});

test("organization validation enforces kind, NIP and regime rules", () => {
  const jdg = validateOrganizationInput({ kind: "jdg", legalName: "Jan Kowalski" });
  assert.equal(jdg.ok, true);
  if (jdg.ok) {
    assert.equal(jdg.value.nip, null);
    assert.equal(jdg.value.taxRegime, "kpir");
  }

  const companyNoNip = validateOrganizationInput({
    kind: "company",
    legalName: "Przykład Sp. z o.o.",
  });
  assert.equal(companyNoNip.ok, false);

  const company = validateOrganizationInput({
    kind: "company",
    legalName: "Przykład Sp. z o.o.",
    nip: "526-104-08-28",
  });
  assert.equal(company.ok, true);
  if (company.ok) {
    assert.equal(company.value.nip, "5261040828");
    assert.equal(company.value.taxRegime, "full-accounting");
  }

  const badRegime = validateOrganizationInput({
    kind: "ngo",
    legalName: "Fundacja Przykład",
    nip: "5261040828",
    taxRegime: "ryczalt",
  });
  assert.equal(badRegime.ok, false);

  const badNip = validateOrganizationInput({
    kind: "jdg",
    legalName: "Jan Kowalski",
    nip: "5261040829",
  });
  assert.equal(badNip.ok, false);

  assert.equal(validateOrganizationInput({ kind: "x", legalName: "Y" }).ok, false);
});

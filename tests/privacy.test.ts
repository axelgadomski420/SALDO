import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { canonicalEvent, GENESIS_HASH, verifyAuditChain } from "../src/domain/audit.ts";
import { permissionRequiresBilling } from "../src/domain/billing.ts";
import { can } from "../src/domain/organizations.ts";
import { validateOperatorTaskKind } from "../src/domain/operator.ts";
import { rateLimitRulesFor } from "../src/server/security/rateLimit.ts";
import {
  LEGAL_DOCUMENT_VERSION,
  crc32,
  createZip,
  deletionScheduledFor,
  evaluateConsents,
  exportContainsSecret,
  exportTokenState,
  legalHoldActive,
  legalHoldRetainUntil,
  scrubForExport,
  toCsv,
  tombstoneAuditChain,
} from "../src/domain/privacy.ts";
import {
  LEGAL_DOCUMENTS,
  renderLegalDocumentMarkdown,
} from "../src/domain/legalDocuments.ts";

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

test("consents: required kinds need current version, marketing separate", () => {
  const now = new Date("2026-12-12T10:00:00Z");
  const empty = evaluateConsents([]);
  assert.equal(empty.acceptanceRequired, true);
  assert.deepEqual(empty.missing, ["terms", "privacy"]);

  const old = evaluateConsents([
    { documentKind: "terms", documentVersion: "old.1", granted: true, createdAt: now },
    { documentKind: "privacy", documentVersion: LEGAL_DOCUMENT_VERSION, granted: true, createdAt: now },
    { documentKind: "marketing", documentVersion: LEGAL_DOCUMENT_VERSION, granted: true, createdAt: now },
  ]);
  assert.equal(old.terms.accepted, false, "old terms version forces re-acceptance");
  assert.equal(old.marketing.granted, true);
  assert.deepEqual(old.missing, ["terms"]);

  const current = evaluateConsents([
    { documentKind: "terms", documentVersion: LEGAL_DOCUMENT_VERSION, granted: true, createdAt: now },
    { documentKind: "privacy", documentVersion: LEGAL_DOCUMENT_VERSION, granted: true, createdAt: now },
    { documentKind: "marketing", documentVersion: LEGAL_DOCUMENT_VERSION, granted: true, createdAt: now },
    {
      documentKind: "marketing",
      documentVersion: LEGAL_DOCUMENT_VERSION,
      granted: false,
      createdAt: new Date(now.getTime() + 1000),
    },
  ]);
  assert.equal(current.acceptanceRequired, false);
  assert.equal(current.marketing.granted, false, "latest marketing decision wins");
});

test("export scrubbing drops secrets at any depth, keeps evidence checksums", () => {
  const scrubbed = scrubForExport({
    email: "a@example.invalid",
    password_hash: "scrypt$secret",
    nested: {
      token_hash: "abc",
      encrypted_token: "cipher",
      consent_state_hash: "state",
      iban_hash: "hash",
      iban_masked: "PL** **** 1234",
      hosted_invoice_url: "https://invoice.stripe.com/i/token",
      storage_key: "org/secret",
      raw_text: "full document text",
      sha256: "a".repeat(64),
      evidence_id: "EV-2026-AAAA",
    },
    list: [{ code_hash: "x", amount_minor: 15900 }],
  }) as Record<string, unknown>;
  const serialized = JSON.stringify(scrubbed);
  assert.equal(exportContainsSecret(serialized), false);
  assert.ok(!serialized.includes("scrypt$"));
  assert.ok(!serialized.includes("invoice.stripe.com"));
  assert.ok(serialized.includes("PL** **** 1234"), "masked IBAN stays");
  assert.ok(serialized.includes("a".repeat(64)), "document checksum stays");
  assert.ok(serialized.includes("15900"));
});

test("csv: Polish Excel separator and quoting", () => {
  const csv = toCsv(
    ["nazwa", "kwota_grosze", "uwagi"],
    [["Firma;Test", 15900, 'cudzysłów "x"'], ["Prosta", null, ""]],
  );
  assert.ok(csv.startsWith("nazwa;kwota_grosze;uwagi\r\n"));
  assert.ok(csv.includes('"Firma;Test";15900;"cudzysłów ""x"""'));
});

test("zip writer: stored entries, crc32 and central directory", () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
  const zip = createZip(
    [
      { name: "README.txt", data: Buffer.from("cześć", "utf8") },
      { name: "documents/EV-1-faktura.pdf", data: Buffer.from("%PDF-fake") },
    ],
    new Date("2026-12-12T10:00:00Z"),
  );
  assert.equal(zip.readUInt32LE(0), 0x04034b50, "local file header");
  const eocd = zip.length - 22;
  assert.equal(zip.readUInt32LE(eocd), 0x06054b50, "end of central directory");
  assert.equal(zip.readUInt16LE(eocd + 10), 2, "two entries");
  assert.ok(zip.includes(Buffer.from("documents/EV-1-faktura.pdf")));
  assert.throws(
    () => createZip([{ name: "../escape.txt", data: Buffer.from("x") }]),
    /Niebezpieczna nazwa/,
  );
});

test("download token: one-time, 24h expiry states", () => {
  const now = new Date("2026-12-12T10:00:00Z");
  assert.equal(
    exportTokenState({
      status: "ready",
      expiresAt: new Date(now.getTime() + 1000),
      downloadedAt: null,
      now,
    }),
    "active",
  );
  assert.equal(
    exportTokenState({
      status: "ready",
      expiresAt: new Date(now.getTime() - 1000),
      downloadedAt: null,
      now,
    }),
    "expired",
  );
  assert.equal(
    exportTokenState({
      status: "downloaded",
      expiresAt: new Date(now.getTime() + 1000),
      downloadedAt: now,
      now,
    }),
    "downloaded",
  );
  assert.equal(
    exportTokenState({ status: "queued", expiresAt: null, downloadedAt: null, now }),
    "missing",
  );
});

test("deletion grace and legal hold dates", () => {
  const now = new Date("2026-12-12T10:00:00Z");
  assert.equal(
    deletionScheduledFor(now, 14).toISOString(),
    "2026-12-26T10:00:00.000Z",
  );
  assert.equal(legalHoldRetainUntil(now), "2031-12-31");
  assert.equal(
    legalHoldActive({ status: "active", retainUntil: "2031-12-31" }, now),
    true,
  );
  assert.equal(
    legalHoldActive({ status: "active", retainUntil: "2026-12-11" }, now),
    false,
    "expired hold no longer blocks purge",
  );
  assert.equal(
    legalHoldActive({ status: "released", retainUntil: "2031-12-31" }, now),
    false,
  );
});

test("audit tombstone anonymizes actor/details and chain still verifies", () => {
  const base = [
    {
      organizationId: "org-1",
      sequence: 1,
      actor: "user-secret-id",
      action: "organization.created",
      subject: "org-1",
      occurredAt: "2026-12-12T10:00:00.000Z",
      details: { kind: "jdg", email: "owner@example.invalid" },
      previousHash: GENESIS_HASH,
      hash: "",
    },
    {
      organizationId: "org-1",
      sequence: 2,
      actor: "user-secret-id",
      action: "privacy.organization_purged",
      subject: "req-1",
      occurredAt: "2026-12-26T10:00:00.000Z",
      details: { legalHold: "accounting-tax" },
      previousHash: "",
      hash: "",
    },
  ];
  base[0].hash = sha256(canonicalEvent(base[0], 1, GENESIS_HASH));
  base[1].previousHash = base[0].hash;
  base[1].hash = sha256(canonicalEvent(base[1], 2, base[0].hash));
  assert.equal(verifyAuditChain(base, sha256), true);

  const tombstoned = tombstoneAuditChain(
    base,
    (event, previousHash) =>
      sha256(
        canonicalEvent(
          { ...event, details: event.details as Record<string, string> },
          event.sequence,
          previousHash,
        ),
      ),
    GENESIS_HASH,
  );
  assert.equal(verifyAuditChain(tombstoned, sha256), true);
  const serialized = JSON.stringify(tombstoned);
  assert.ok(!serialized.includes("user-secret-id"));
  assert.ok(!serialized.includes("owner@example.invalid"));
  assert.ok(serialized.includes(base[0].hash), "original hash kept as provenance");
});

test("privacy permissions: owner manages, billing read-only never blocks", () => {
  assert.equal(can("owner", "privacy:manage"), true);
  assert.equal(can("admin", "privacy:read"), true);
  assert.equal(can("admin", "privacy:manage"), false);
  assert.equal(can("viewer", "privacy:read"), false);
  assert.equal(permissionRequiresBilling("privacy:manage"), false);
  assert.equal(permissionRequiresBilling("privacy:read"), false);
  assert.equal(permissionRequiresBilling("documents:write"), true);
});

test("operator allow-list includes export-data and purge-deleted", () => {
  assert.equal(validateOperatorTaskKind("export-data").ok, true);
  assert.equal(validateOperatorTaskKind("purge-deleted").ok, true);
  assert.equal(validateOperatorTaskKind("payment").ok, false);
});

test("rate limits cover privacy export and deletion", () => {
  const exportRules = rateLimitRulesFor("/api/privacy/exports", "POST");
  assert.ok(exportRules.some((rule) => rule.name === "privacy-export-session"));
  const deletionRules = rateLimitRulesFor("/api/privacy/deletion", "POST");
  assert.ok(deletionRules.some((rule) => rule.name === "privacy-deletion-session"));
});

test("legal templates are marked drafts and docs/legal copies match", async () => {
  for (const doc of LEGAL_DOCUMENTS) {
    assert.match(doc.draftNotice, /SZKIC DO WERYFIKACJI PRAWNIKA/);
    const file = await readFile(
      new URL(`../docs/legal/${doc.slug}.md`, import.meta.url),
      "utf8",
    );
    assert.equal(file, renderLegalDocumentMarkdown(doc), `${doc.slug} copy in sync`);
    assert.ok(file.includes("[PODMIOT") || doc.kind === "cookies");
  }
});

test("audit SEC-09: CSV formula injection neutralized", () => {
  const csv = toCsv(["name"], [["=2+2"], ["+cmd"], ["@SUM(A1)"], ["-1"], ["normal"]]);
  assert.ok(csv.includes("'=2+2"));
  assert.ok(csv.includes("'+cmd"));
  assert.ok(csv.includes("'@SUM(A1)"));
  assert.ok(csv.includes("'-1"));
  assert.ok(csv.includes("normal"));
});

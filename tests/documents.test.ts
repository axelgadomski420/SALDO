import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  MAX_DOCUMENT_BYTES,
  decideUpload,
  detectDocumentType,
  generateEvidenceId,
  isValidEvidenceId,
  sanitizeOriginalFilename,
  storageKeyFor,
  validateDocumentBytes,
} from "../src/domain/documents.ts";
import { LocalDocumentStorage } from "../src/server/documents/storage.ts";

const bytes = (...values: number[]) => new Uint8Array(values);
const text = (value: string) => new TextEncoder().encode(value);

test("evidence IDs have a readable format and are unique", () => {
  const ids = new Set<string>();
  for (let i = 0; i < 1000; i += 1) {
    const id = generateEvidenceId(2026, randomBytes(10));
    assert.match(id, /^EV-2026-[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
    assert.equal(isValidEvidenceId(id), true);
    ids.add(id);
  }
  assert.equal(ids.size, 1000);
  assert.equal(generateEvidenceId(2026, new Uint8Array(10)), "EV-2026-0000-0000-0000-0000");
  assert.equal(isValidEvidenceId("EV-2026-IOU1-0000-0000-0000"), false);
  assert.equal(isValidEvidenceId("../../etc/passwd"), false);
});

test("type detection trusts magic bytes, not the file name", () => {
  assert.equal(detectDocumentType(text("%PDF-1.7\n..."))?.type, "pdf");
  assert.equal(detectDocumentType(bytes(0xff, 0xd8, 0xff, 0xe0))?.type, "jpeg");
  assert.equal(
    detectDocumentType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))?.type,
    "png",
  );
  assert.equal(
    detectDocumentType(text("RIFF\x24\x00\x00\x00WEBPVP8 "))?.type,
    "webp",
  );
  assert.equal(
    detectDocumentType(text('<?xml version="1.0"?><Faktura/>'))?.type,
    "xml",
  );
  assert.equal(detectDocumentType(text("<Faktura><P_1>1</P_1></Faktura>"))?.type, "xml");
  // A Windows executable renamed to .pdf is still an executable.
  assert.equal(detectDocumentType(bytes(0x4d, 0x5a, 0x90, 0x00)), null);
  assert.equal(detectDocumentType(text("<!DOCTYPE html><html></html>")), null);
  assert.equal(detectDocumentType(text("zwykły tekst")), null);
});

test("intake validation rejects empty, oversized and unsupported files", () => {
  assert.equal(validateDocumentBytes(new Uint8Array(0)).ok, false);
  const oversized = new Uint8Array(MAX_DOCUMENT_BYTES + 1);
  oversized.set(text("%PDF-"));
  const tooBig = validateDocumentBytes(oversized);
  assert.equal(tooBig.ok, false);
  if (!tooBig.ok) assert.equal(tooBig.status, 413);
  const exe = validateDocumentBytes(bytes(0x4d, 0x5a, 0x90, 0x00));
  assert.equal(exe.ok, false);
  if (!exe.ok) assert.equal(exe.status, 415);
  assert.equal(validateDocumentBytes(text("%PDF-1.7")).ok, true);
});

test("storage keys cannot traverse and never contain the file name", () => {
  const org = "123e4567-e89b-12d3-a456-426614174000";
  const hash = "a".repeat(64);
  const key = storageKeyFor(org, hash, "pdf");
  assert.equal(key, `organizations/${org}/documents/aa/${hash}.pdf`);
  assert.throws(() => storageKeyFor("../../etc", hash, "pdf"));
  assert.throws(() => storageKeyFor(org, "../".repeat(21) + "a", "pdf"));
  assert.throws(() => storageKeyFor(org, hash, "exe"));
  assert.equal(sanitizeOriginalFilename("../../etc/passwd"), "passwd");
  assert.equal(sanitizeOriginalFilename("faktura\\2026.pdf"), "2026.pdf");
});

test("local storage writes atomically and refuses traversal keys", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "saldo-docs-"));
  try {
    const storage = new LocalDocumentStorage(root);
    const key = storageKeyFor(
      "123e4567-e89b-12d3-a456-426614174000",
      "b".repeat(64),
      "pdf",
    );
    assert.equal(await storage.put(key, text("%PDF-1.7")), true);
    assert.equal(await storage.put(key, text("%PDF-1.7")), false);
    assert.equal((await storage.get(key)).toString(), "%PDF-1.7");
    await assert.rejects(() => storage.put("../escape.pdf", text("x")));
    await assert.rejects(() => storage.get("../../etc/passwd"));
    await storage.delete(key);
    assert.equal(await storage.exists(key), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("deduplication decision reuses the existing document", () => {
  assert.deepEqual(decideUpload(null), { action: "store" });
  const existing = { evidenceId: "EV-2026-0000-0000-0000-0000" };
  assert.deepEqual(decideUpload(existing), { action: "duplicate", existing });
});

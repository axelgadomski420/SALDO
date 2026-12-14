import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AI_TERMS_CLAUSES_EN,
  AI_TERMS_CLAUSES_PL,
  aiBadgeLabel,
  aiDocumentFooter,
  aiLiabilitySmallPrint,
  aiUnverifiedNotice,
  appendDocumentFooter,
} from "../src/domain/aiDisclosure.ts";

test("ai disclosure: badge and notice are explicit in both languages", () => {
  assert.ok(aiUnverifiedNotice("pl").includes("niezweryfikowany"));
  assert.ok(aiUnverifiedNotice("en").includes("unverified"));
  assert.ok(aiBadgeLabel("pl").includes("niezweryfikowane"));
  const small = aiLiabilitySmallPrint("pl");
  assert.ok(small.includes("nie są poradą podatkową"));
  assert.ok(small.includes("PCAFE"));
});

test("ai disclosure: document footer is appended once and only claims AI when assisted", () => {
  const once = appendDocumentFooter("Treść pisma.", "pl", { aiAssisted: true });
  const twice = appendDocumentFooter(once, "pl", { aiAssisted: true });
  assert.equal(once, twice);
  assert.ok(once.includes("przy wsparciu AI"));
  const plain = aiDocumentFooter("pl", { aiAssisted: false });
  assert.ok(!plain.includes("przy wsparciu AI"));
  assert.ok(plain.includes("deterministycznych"));
  const en = aiDocumentFooter("en", { aiAssisted: true });
  assert.ok(en.includes("AI assistance"));
  assert.ok(en.includes("unverified"));
});

test("ai disclosure: clause set states its own legal limits honestly", () => {
  assert.equal(AI_TERMS_CLAUSES_PL.length, 7);
  assert.equal(AI_TERMS_CLAUSES_EN.length, 7);
  const joined = AI_TERMS_CLAUSES_PL.join(" ");
  // Informational character + no advice.
  assert.ok(joined.includes("Nie stanowią porady podatkowej"));
  // User verification duty.
  assert.ok(joined.includes("obowiązek zweryfikować"));
  // Human approval trail (PCAFE) for financial operations.
  assert.ok(joined.includes("PCAFE"));
  // AI providers only under DPA / confidentiality floor.
  assert.ok(joined.includes("DPA"));
  assert.ok(joined.includes("modeli darmowych"));
  // Honest limits: intentional harm and consumers are NOT excluded.
  assert.ok(joined.includes("umyślnie"));
  assert.ok(joined.includes("konsumenta"));
  // Complaint route for AI errors.
  assert.ok(joined.includes("reklamacyjną"));
});

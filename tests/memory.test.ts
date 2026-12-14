import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  SEED_MEMORY,
  canTransitionProposal,
  detectConflicts,
  isForbiddenLearningScope,
  isStale,
  learningQualityScore,
  memoryDedupeHash,
  scanForSecrets,
  validateMemoryInput,
  type MemoryRecord,
} from "../src/domain/memory.ts";
import { PLANS, planByProfile } from "../src/domain/pricing.ts";
import { can } from "../src/domain/organizations.ts";

function record(partial: Partial<MemoryRecord>): MemoryRecord {
  return {
    id: "r1",
    memoryType: "decision",
    classification: "EXPLICIT_DECISION",
    topic: "cennik",
    content: "PRIVATE 99 zł brutto",
    sourceType: "conversation",
    sourceReference: "test",
    confidence: 100,
    verificationStatus: "verified",
    importance: 5,
    validFrom: "2026-12-14",
    validUntil: null,
    status: "active",
    supersededBy: null,
    seedKey: null,
    createdAt: "2026-12-14T00:00:00Z",
    updatedAt: "2026-12-14T00:00:00Z",
    ...partial,
  };
}

test("pricing 3.0: four profiles gross, exact net/VAT splits", () => {
  assert.deepEqual(
    PLANS.map((p) => [
      p.profile,
      p.organizationKind,
      p.priceBasis,
      p.monthlyGross.minor,
      p.monthlyNet.minor,
      p.monthlyVat.minor,
    ]),
    [
      ["PRIVATE", "personal", "gross", 9900, 8049, 1851],
      ["JDG", "jdg", "gross", 14900, 12114, 2786],
      ["COMPANY", "company", "gross", 49900, 40569, 9331],
      ["FOUNDATION", "ngo", "gross", 49900, 40569, 9331],
    ],
  );
  for (const plan of PLANS) {
    assert.equal(plan.monthlyNet.minor + plan.monthlyVat.minor, plan.monthlyGross.minor);
  }
  assert.equal(planByProfile("PRIVATE").name, "SALDO PRIVATE");
  assert.equal(planByProfile("FOUNDATION").name, "SALDO FOUNDATION");
});

test("no superseded prices in current UI, API, docs or config", () => {
  const roots = ["src", "docs", "README.md", ".env.example"];
  // Historical records may name old prices only as superseded history:
  // the decision log and the dated master audit.
  const historical = new Set([
    "src/domain/memory.ts", // seed decision registry: superseded history
    "docs/knowledge/DECISION_LOG.md",
    "docs/MASTER_AUDIT.md",
    "docs/PRODUCTION_PLAN.md",
  ]);
  const offenders: string[] = [];
  const walk = (path: string) => {
    const stat = statSync(path);
    if (stat.isDirectory()) {
      for (const entry of readdirSync(path)) walk(join(path, entry));
      return;
    }
    if (historical.has(path)) return;
    if (!/\.(ts|tsx|md|example)$/.test(path) && !path.endsWith(".env.example")) {
      return;
    }
    const text = readFileSync(path, "utf8");
    if (
      /699\s*zł|859,77|159\s*zł netto|613,77|osoba prywatna 149|NGO PRO 499|JDG PRO 159/.test(
        text,
      )
    ) {
      offenders.push(path);
    }
  };
  for (const root of roots) walk(root);
  assert.deepEqual(offenders, []);
});

test("memory validation: classification, provenance, assumption never verified", () => {
  const base = {
    memoryType: "decision" as const,
    classification: "EXPLICIT_DECISION" as const,
    topic: "cennik",
    content: "PRIVATE 99 zł brutto",
    sourceType: "conversation",
    sourceReference: "prompt 3.0",
    confidence: 100,
    verificationStatus: "verified" as const,
    importance: 5,
  };
  assert.deepEqual(validateMemoryInput(base), []);
  assert.ok(
    validateMemoryInput({
      ...base,
      classification: "ASSUMPTION",
    }).includes("assumptionCannotBeVerified"),
  );
  assert.ok(validateMemoryInput({ ...base, sourceReference: "" }).includes("sourceReference"));
  assert.ok(validateMemoryInput({ ...base, confidence: 101 }).includes("confidence"));
});

test("secret scanner rejects credentials, keys, IBAN and PESEL", () => {
  assert.deepEqual(scanForSecrets("Decyzja: cennik PRIVATE 99 zł brutto"), []);
  assert.ok(scanForSecrets("password: hunter2secret").includes("credential-assignment"));
  assert.ok(scanForSecrets("klucz sk_live_1234567890abcdef").includes("stripe-secret"));
  assert.ok(scanForSecrets("Bearer abcdefghijklmnop1234").includes("bearer-token"));
  assert.ok(scanForSecrets("konto PL61 1090 1014 0000 0712 1981 2874").includes("iban-full"));
  assert.ok(scanForSecrets("PESEL: 44051401359").includes("pesel-like"));
});

test("dedupe hash is stable under whitespace and case", () => {
  const a = memoryDedupeHash({ memoryType: "decision", topic: "Cennik", content: "PRIVATE  99 zł" });
  const b = memoryDedupeHash({ memoryType: "decision", topic: "cennik", content: "private 99 zł" });
  assert.equal(a, b);
});

test("conflicts: two active decisions same topic, superseded excluded", () => {
  const conflicts = detectConflicts(
    [
      record({ id: "a" }),
      record({ id: "b", content: "PRIVATE 149 zł brutto" }),
      record({ id: "c", content: "PRIVATE 149 zł brutto", status: "superseded" }),
      record({ id: "d", topic: "staging", content: "odroczony" }),
    ],
    "2026-12-14",
  );
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].topic, "cennik");
  assert.deepEqual(conflicts[0].recordIds, ["a", "b"]);
});

test("stale detection by validity and status", () => {
  assert.equal(isStale(record({ validUntil: "2026-12-13" }), "2026-12-14"), true);
  assert.equal(isStale(record({ validUntil: "2026-12-14" }), "2026-12-14"), false);
  assert.equal(
    isStale(record({ verificationStatus: "stale" }), "2026-12-14"),
    true,
  );
  assert.equal(
    isStale(record({ status: "superseded", validUntil: "2020-01-01" }), "2026-12-14"),
    false,
  );
});

test("seed registry: pricing chain supersedes, current decision is 3.0", () => {
  const pricing = SEED_MEMORY.filter((s) => s.topic === "cennik");
  assert.equal(pricing.length, 3);
  const current = pricing.find((s) => s.classification === "EXPLICIT_DECISION");
  assert.match(current?.content ?? "", /PRIVATE 99 zł/);
  assert.match(current?.content ?? "", /FOUNDATION \(fundacja\) 499 zł/);
  assert.equal(current?.supersedesSeedKey, "pricing-v2-2026-12-14");
  for (const seed of SEED_MEMORY) {
    assert.deepEqual(validateMemoryInput(seed), [], seed.seedKey);
    assert.deepEqual(scanForSecrets(seed.content), [], seed.seedKey);
  }
});

test("learning cycle gates and forbidden scopes", () => {
  assert.equal(canTransitionProposal("propose", "review"), true);
  assert.equal(canTransitionProposal("propose", "deploy"), false);
  assert.equal(canTransitionProposal("test", "approve"), true);
  assert.equal(canTransitionProposal("monitor", "rollback"), true);
  assert.equal(canTransitionProposal("done", "review"), false);
  assert.equal(isForbiddenLearningScope("pricing"), true);
  assert.equal(isForbiddenLearningScope("tax-rules"), true);
  assert.equal(isForbiddenLearningScope("process"), false);
});

test("learning quality score: null without evidence, real components", () => {
  const empty = learningQualityScore({
    evaluatedExperiences: 0,
    meanEffectiveness: null,
    repeatedErrors: 0,
    conflicts: 0,
    staleRecords: 0,
    unverifiedRecords: 0,
    totalRecords: 0,
    reportedRegressions: 0,
    proposalsDone: 0,
    proposalsRolledBack: 0,
  });
  assert.equal(empty.score, null);
  const scored = learningQualityScore({
    evaluatedExperiences: 10,
    meanEffectiveness: 0.8,
    repeatedErrors: 1,
    conflicts: 0,
    staleRecords: 1,
    unverifiedRecords: 2,
    totalRecords: 20,
    reportedRegressions: 0,
    proposalsDone: 3,
    proposalsRolledBack: 1,
  });
  assert.equal(scored.components.recommendationEffectiveness, 80);
  assert.equal(scored.components.repeatedErrorRate, 90);
  assert.equal(scored.components.deploymentStability, 75);
  assert.ok(scored.score != null && scored.score > 0 && scored.score <= 100);
});

test("memory permissions: agent and viewer read-only", () => {
  assert.equal(can("owner", "memory:manage"), true);
  assert.equal(can("viewer", "memory:read"), true);
  assert.equal(can("viewer", "memory:manage"), false);
  assert.equal(can("agent", "memory:read"), true);
  assert.equal(can("agent", "memory:manage"), false);
});

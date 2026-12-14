import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

/**
 * CI-01 regression: the workflow documented in docs/CI.md (the file
 * the owner pastes into .github/workflows/ci.yml once the Workflows
 * permission exists) must install before testing and must run unit
 * tests, typecheck, a11y, build, migrations and e2e on PostgreSQL.
 */
test("CI-01 documented workflow installs first and covers e2e/a11y", () => {
  const docs = fs.readFileSync(
    path.join(process.cwd(), "docs/CI.md"),
    "utf8",
  );
  const match = docs.match(/```yaml\n([\s\S]*?)```/);
  assert.ok(match, "docs/CI.md must embed the workflow YAML");
  const yaml = match[1];
  const order = [
    "npm ci",
    "npm test",
    "npm run typecheck",
    "npm run a11y:audit",
    "npm run build",
    "npm run db:migrate",
    "npm run test:integration",
  ].map((step) => {
    const index = yaml.indexOf(step);
    assert.ok(index >= 0, `workflow must run: ${step}`);
    return index;
  });
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(yaml, /postgres:16/);
  assert.match(yaml, /services:/);
  // Local checkout copy, when present, must be identical to the docs.
  const local = path.join(process.cwd(), ".github/workflows/ci.yml");
  if (fs.existsSync(local)) {
    assert.equal(fs.readFileSync(local, "utf8"), yaml);
  }
});

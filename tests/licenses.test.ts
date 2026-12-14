import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

// @ts-expect-error plain-JS generator shared with the CLI
import { buildLicenseRegister, licenseRows } from "../scripts/license-register.mjs";

test("IP-01 license register matches package-lock exactly", () => {
  const root = process.cwd();
  const lock = JSON.parse(
    fs.readFileSync(path.join(root, "package-lock.json"), "utf8"),
  );
  const pkg = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  );
  const register = fs.readFileSync(
    path.join(root, "docs/LICENSES.md"),
    "utf8",
  );
  assert.equal(register, buildLicenseRegister(lock, pkg));
  const rows = licenseRows(lock) as { license: string }[];
  assert.ok(rows.length > 100);
  assert.ok(
    rows.every((row) => row.license !== "UNKNOWN"),
    "every dependency must declare a license",
  );
  assert.match(register, /LGPL-3\.0-or-later/);
});

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

/**
 * Audyt Cloudflare 2026-12-14: każda zmienna env czytana przez kod musi
 * istnieć w .env.example, inaczej operator nie dowie się o niej przy
 * wdrożeniu. Skanuje process.env.X oraz env.X (parametr env = process.env
 * w serwisach) w src/ i scripts/.
 */

// Zmienne runtime Node/Next, nie konfiguracja operatora.
const RUNTIME_ONLY = new Set(["NODE_ENV", "NEXT_RUNTIME"]);
// Ustawiane programowo dla pg_dump/pg_restore, nie przez operatora.
const SET_PROGRAMMATICALLY = new Set(["PGPASSWORD", "PGSSLMODE"]);
// Klucz API użytkownika w przykładach /developers, nie sekret serwera.
const EXAMPLE_ONLY = new Set(["SALDO_API_KEY"]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx|mjs)$/.test(entry)) out.push(path);
  }
  return out;
}

test("env template: every env var read by code exists in .env.example", () => {
  const root = join(import.meta.dirname, "..");
  const template = readFileSync(join(root, ".env.example"), "utf8");
  const documented = new Set(
    [...template.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]),
  );

  const used = new Map<string, string>();
  for (const dir of ["src", "scripts"]) {
    for (const file of sourceFiles(join(root, dir))) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(
        /\b(?:process\.env|env)\.([A-Z][A-Z0-9_]*)/g,
      )) {
        if (!used.has(match[1])) used.set(match[1], file);
      }
    }
  }

  const missing = [...used.entries()]
    .filter(
      ([name]) =>
        !documented.has(name) &&
        !RUNTIME_ONLY.has(name) &&
        !SET_PROGRAMMATICALLY.has(name) &&
        !EXAMPLE_ONLY.has(name),
    )
    .map(([name, file]) => `${name} (${file})`);

  assert.deepEqual(
    missing,
    [],
    `Zmienne env używane w kodzie, a nieobecne w .env.example: ${missing.join(", ")}`,
  );
});

test("env template: no real-looking secrets in .env.example", () => {
  const root = join(import.meta.dirname, "..");
  const template = readFileSync(join(root, ".env.example"), "utf8");
  for (const line of template.split("\n")) {
    const match = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
    if (!match) continue;
    const [, name, value] = match;
    if (!/(SECRET|KEY|TOKEN|PASS|DSN)/.test(name)) continue;
    assert.ok(
      value === "" || /^(false|true|\d+)$/.test(value),
      `${name} wygląda na prawdziwy sekret w .env.example`,
    );
  }
});

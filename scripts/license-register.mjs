/**
 * Dependency license register generator (audit IP-01).
 *
 * Reads package-lock.json (the exact resolved tree) and renders
 * docs/LICENSES.md: every package with version, SPDX license, and
 * runtime/dev scope. Run after any dependency change:
 *   node scripts/license-register.mjs
 * tests/licenses.test.ts fails when the register drifts from the
 * lockfile, so a new dependency cannot ship unregistered.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function licenseRows(lock) {
  const rows = [];
  for (const [pkgPath, meta] of Object.entries(lock.packages ?? {})) {
    if (!pkgPath) continue;
    rows.push({
      name: pkgPath.split("node_modules/").pop(),
      version: meta.version ?? "?",
      license: meta.license ?? "UNKNOWN",
      scope: meta.dev ? "dev" : "runtime",
    });
  }
  rows.sort(
    (a, b) =>
      a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
  return rows;
}

export function buildLicenseRegister(lock, pkg) {
  const rows = licenseRows(lock);
  const byLicense = new Map();
  for (const row of rows) {
    byLicense.set(row.license, (byLicense.get(row.license) ?? 0) + 1);
  }
  const direct = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
  ]);
  const lines = [
    "# Rejestr licencji zależności SALDO",
    "",
    "Generowany z `package-lock.json` skryptem",
    "`scripts/license-register.mjs` (audyt IP-01). Nie edytuj ręcznie —",
    "po zmianie zależności uruchom skrypt; test `tests/licenses.test.ts`",
    "wykrywa rozjazd rejestru z lockfile.",
    "",
    `Pakietów w drzewie: **${rows.length}** ` +
      `(runtime: ${rows.filter((r) => r.scope === "runtime").length}, ` +
      `dev: ${rows.filter((r) => r.scope === "dev").length}).`,
    "",
    "## Podsumowanie licencji",
    "",
    "| Licencja (SPDX) | Pakietów |",
    "| --- | ---: |",
    ...[...byLicense.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([license, count]) => `| ${license} | ${count} |`),
    "",
    "## Uwagi prawne (do weryfikacji prawnika przed dystrybucją)",
    "",
    "- Pakiety `@img/sharp-libvips-*` i część `@img/sharp-*` (transytywne",
    "  zależności `next`/`sharp`) są na **LGPL-3.0-or-later**. SALDO jest",
    "  usługą SaaS (brak dystrybucji binarnej do klientów), ale przy",
    "  ewentualnej dystrybucji/on-premise trzeba spełnić warunki LGPL",
    "  (m.in. możliwość wymiany biblioteki, tekst licencji, źródła).",
    "- Pozostałe licencje (MIT, Apache-2.0, ISC, BSD, 0BSD, CC-BY-4.0)",
    "  wymagają zachowania informacji o prawach autorskich i licencji",
    "  przy dystrybucji; CC-BY-4.0 wymaga atrybucji.",
    "- Rejestr opisuje licencje zadeklarowane w metadanych npm; nie jest",
    "  opinią prawną ani audytem kodu zależności.",
    "",
    "## Pakiety",
    "",
    "| Pakiet | Wersja | Licencja | Zakres | Bezpośrednia |",
    "| --- | --- | --- | --- | --- |",
    ...rows.map(
      (row) =>
        `| ${row.name} | ${row.version} | ${row.license} | ${row.scope} | ` +
        `${direct.has(row.name) ? "tak" : "nie"} |`,
    ),
    "",
  ];
  return lines.join("\n");
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const lock = JSON.parse(
    fs.readFileSync(path.join(root, "package-lock.json"), "utf8"),
  );
  const pkg = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  );
  const out = path.join(root, "docs", "LICENSES.md");
  fs.writeFileSync(out, buildLicenseRegister(lock, pkg));
  console.log(`Wrote ${out}`);
}

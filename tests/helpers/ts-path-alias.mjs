/**
 * TEST-01 helper: ESM resolve hook that lets `node --test` load the
 * DB-backed services under src/server, which import each other through
 * the Next.js "@/..." path alias (tsconfig paths) and sometimes through
 * extensionless relative specifiers. Next resolves both at build time;
 * plain Node does not, which is exactly why the service layer had no
 * direct unit/integration tests before TEST-01.
 *
 * Usage (from a test file, before any dynamic import of a service):
 *   import { register } from "node:module";
 *   register("./helpers/ts-path-alias.mjs", import.meta.url);
 * and run node with --experimental-transform-types (some services use
 * TypeScript parameter properties in their error classes).
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const srcRoot = fileURLToPath(new URL("../../src/", import.meta.url));

export async function resolve(specifier, context, next) {
  if (specifier.startsWith("@/")) {
    const rel = specifier.slice(2);
    const target = path.join(
      srcRoot,
      rel.endsWith(".ts") ? rel : `${rel}.ts`,
    );
    if (existsSync(target)) {
      return { url: pathToFileURL(target).href, shortCircuit: true };
    }
  }
  if (
    specifier.startsWith(".") &&
    !/\.(ts|js|mjs|cjs|json)$/.test(specifier) &&
    typeof context.parentURL === "string" &&
    context.parentURL.startsWith("file:")
  ) {
    const base = path.dirname(fileURLToPath(context.parentURL));
    const target = path.join(base, `${specifier}.ts`);
    if (existsSync(target)) {
      return { url: pathToFileURL(target).href, shortCircuit: true };
    }
  }
  return next(specifier, context);
}

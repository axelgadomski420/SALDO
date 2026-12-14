import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  apiErrorShape,
  createApiErrorWrapper,
} from "../src/domain/apiErrors.ts";

const logged: unknown[] = [];
const withApiErrors = createApiErrorWrapper(
  (shape) =>
    Response.json(
      { error: shape.message, code: shape.code, locale: "pl-PL" },
      { status: shape.status },
    ),
  (entry) => logged.push(entry),
);

class DomainError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

test("API-01 error shape: domain status kept, unknown becomes generic 500", () => {
  assert.deepEqual(apiErrorShape(new DomainError("Brak zgody.", 422)), {
    status: 422,
    message: "Brak zgody.",
    code: "error.domain",
  });
  const unknown = apiErrorShape(new Error("connect postgres://secret@host"));
  assert.equal(unknown.status, 500);
  assert.equal(unknown.code, "error.internal");
  assert.doesNotMatch(unknown.message, /secret/);
  assert.equal(apiErrorShape("boom").status, 500);
  assert.equal(apiErrorShape(new DomainError("x", 200)).status, 500);
  assert.equal(apiErrorShape(new DomainError("x", 999)).status, 500);
});

test("API-01 wrapper returns JSON contract instead of throwing", async () => {
  const ok = withApiErrors(async () => Response.json({ ok: true }));
  assert.equal((await ok(new Request("http://x/api/a"))).status, 200);

  const domain = withApiErrors(async () => {
    throw new DomainError("Konflikt wersji.", 409);
  });
  const domainResponse = await domain(new Request("http://x/api/a"));
  assert.equal(domainResponse.status, 409);
  const domainBody = (await domainResponse.json()) as Record<string, unknown>;
  assert.equal(domainBody.error, "Konflikt wersji.");
  assert.equal(domainBody.code, "error.domain");
  assert.equal(domainBody.locale, "pl-PL");

  const broken = withApiErrors(async () => {
    throw new Error("password=hunter2 at db.internal");
  });
  const brokenResponse = await broken(
    new Request("http://x/api/b?token=abc", { method: "POST" }),
  );
  assert.equal(brokenResponse.status, 500);
  const brokenBody = (await brokenResponse.json()) as Record<string, unknown>;
  assert.equal(brokenBody.code, "error.internal");
  assert.doesNotMatch(JSON.stringify(brokenBody), /hunter2|db\.internal/);
  // Log carries method/path/status/error class only — no message, no query.
  assert.doesNotMatch(JSON.stringify(logged), /hunter2|token=abc/);
});

test("API-01 every route handler is wrapped with withApiErrors", () => {
  const root = path.join(process.cwd(), "src/app/api");
  const unwrapped: string[] = [];
  let handlers = 0;
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "route.ts") {
        const source = fs.readFileSync(full, "utf8");
        const exported = source.match(
          /export (?:async function|const) (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g,
        );
        handlers += exported?.length ?? 0;
        if (/export async function (GET|POST|PUT|PATCH|DELETE)\b/.test(source)) {
          unwrapped.push(path.relative(process.cwd(), full));
        }
        if (
          exported &&
          !source.includes('from "@/server/apiErrors"')
        ) {
          unwrapped.push(`${path.relative(process.cwd(), full)} (no import)`);
        }
      }
    }
  };
  walk(root);
  assert.ok(handlers >= 268, `expected >=268 handlers, got ${handlers}`);
  assert.deepEqual(unwrapped, []);
});

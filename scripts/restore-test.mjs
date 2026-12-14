#!/usr/bin/env node
/**
 * SALDO restore test (Etap E): proves a pg_dump of a real database can
 * be restored, without ever touching the source data.
 *
 *   RESTORE_TEST_DATABASE_URL=postgres://user:pass@host:5432/saldo \
 *     node scripts/restore-test.mjs
 *
 * The URL names the SOURCE database (dumped read-only). The script
 * creates a throwaway database saldo_restore_test_<random> on the same
 * server, restores the dump into it, verifies table count and schema
 * migration version, then drops the throwaway database and the dump
 * file. It never restores over the source and never drops anything it
 * did not create in this run.
 *
 * Honest unavailable states (exit 0, JSON report):
 *   - pg_dump / pg_restore / psql missing from PATH -> missing tools;
 *   - RESTORE_TEST_DATABASE_URL not set -> nothing is attempted.
 * A real dump/restore/verify failure reports status "failed", exit 1.
 * Credentials are passed via PG* env, never printed or put in argv.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TOOLS = ["pg_dump", "pg_restore", "psql"];
const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;

function report(payload, exitCode) {
  console.log(JSON.stringify(payload, null, 2));
  process.exit(exitCode);
}

function toolAvailable(tool) {
  const result = spawnSync(tool, ["--version"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  return !result.error && result.status === 0;
}

const missing = TOOLS.filter((tool) => !toolAvailable(tool));
if (missing.length > 0) {
  report(
    {
      status: "unavailable",
      missing,
      reason:
        "Brak narzędzi PostgreSQL w PATH — zainstaluj postgresql-client " +
        "w wersji zgodnej z serwerem, aby wykonać test odtworzenia.",
    },
    0,
  );
}

const sourceUrlRaw = process.env.RESTORE_TEST_DATABASE_URL?.trim();
if (!sourceUrlRaw) {
  report(
    {
      status: "unavailable",
      missing: [],
      reason:
        "Brak RESTORE_TEST_DATABASE_URL — test odtworzenia celowo nie " +
        "zgaduje bazy źródłowej. Ustaw URL bazy, którą wolno zrzucić " +
        "(dump jest tylko do odczytu; odtwarzanie trafia do bazy tymczasowej).",
    },
    0,
  );
}

let sourceUrl;
try {
  sourceUrl = new URL(sourceUrlRaw);
} catch {
  report(
    {
      status: "unavailable",
      missing: [],
      reason: "RESTORE_TEST_DATABASE_URL nie jest poprawnym URL-em.",
    },
    0,
  );
}
const sourceDatabase = decodeURIComponent(sourceUrl.pathname.replace(/^\//, ""));
if (!sourceDatabase) {
  report(
    {
      status: "unavailable",
      missing: [],
      reason: "RESTORE_TEST_DATABASE_URL nie nazywa bazy źródłowej.",
    },
    0,
  );
}

function pgEnv(database) {
  return {
    ...process.env,
    PGHOST: sourceUrl.hostname,
    PGPORT: sourceUrl.port || "5432",
    PGUSER: decodeURIComponent(sourceUrl.username),
    PGPASSWORD: decodeURIComponent(sourceUrl.password),
    PGDATABASE: database,
    // Honour sslmode from the URL when present.
    ...(sourceUrl.searchParams.get("sslmode")
      ? { PGSSLMODE: sourceUrl.searchParams.get("sslmode") }
      : {}),
  };
}

function run(tool, args, database) {
  const started = Date.now();
  const result = spawnSync(tool, args, {
    encoding: "utf8",
    timeout: COMMAND_TIMEOUT_MS,
    env: pgEnv(database),
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    ok: !result.error && result.status === 0,
    status: result.status,
    stdout: result.stdout ?? "",
    // stderr may echo connection details; keep only the first line and
    // never the URL/password (we never pass them in argv).
    error: result.error
      ? result.error.message
      : result.status === 0
        ? null
        : (result.stderr ?? "").trim().split("\n")[0]?.slice(0, 300) ||
          `${tool} zakończył się kodem ${result.status}`,
    durationMs: Date.now() - started,
  };
}

const tempDatabase = `saldo_restore_test_${randomBytes(6).toString("hex")}`;
const workDir = mkdtempSync(join(tmpdir(), "saldo-restore-test-"));
const dumpPath = join(workDir, "dump.custom");
const timings = {};
let tempCreated = false;
// Outcome is reported only after cleanup: process.exit inside the try
// would skip the finally block and leak the temp database/dump file.
let outcome = null;
let exitCode = 1;

try {
  const dump = run(
    "pg_dump",
    ["--format=custom", "--no-owner", "--no-privileges", `--file=${dumpPath}`],
    sourceDatabase,
  );
  timings.dumpMs = dump.durationMs;
  if (!dump.ok) {
    outcome = { status: "failed", step: "pg_dump", sourceDatabase, error: dump.error, timings };
  } else {
    // Maintenance database "postgres" hosts CREATE/DROP DATABASE.
    const create = run(
      "psql",
      ["-v", "ON_ERROR_STOP=1", "-c", `create database "${tempDatabase}"`],
      "postgres",
    );
    timings.createMs = create.durationMs;
    if (!create.ok) {
      outcome = {
        status: "failed",
        step: "create-temp-database",
        sourceDatabase,
        tempDatabase,
        error: create.error,
        hint: "Użytkownik z RESTORE_TEST_DATABASE_URL potrzebuje uprawnienia CREATEDB.",
        timings,
      };
    } else {
      tempCreated = true;
      const restore = run(
        "pg_restore",
        ["--no-owner", "--no-privileges", `--dbname=${tempDatabase}`, dumpPath],
        tempDatabase,
      );
      timings.restoreMs = restore.durationMs;
      if (!restore.ok) {
        outcome = { status: "failed", step: "pg_restore", sourceDatabase, tempDatabase, error: restore.error, timings };
      } else {
        const verify = run(
          "psql",
          [
            "-tA",
            "-v",
            "ON_ERROR_STOP=1",
            "-c",
            `select count(*) from information_schema.tables
              where table_schema = 'public'`,
          ],
          tempDatabase,
        );
        timings.verifyMs = verify.durationMs;
        if (!verify.ok) {
          outcome = { status: "failed", step: "verify", sourceDatabase, tempDatabase, error: verify.error, timings };
        } else {
          const tables = Number(verify.stdout.trim());
          // schema_migrations may not exist in an arbitrary source DB;
          // probe first instead of referencing a possibly missing table.
          let migrationVersion = null;
          const probe = run(
            "psql",
            ["-tA", "-c", "select to_regclass('public.schema_migrations') is not null"],
            tempDatabase,
          );
          if (probe.ok && probe.stdout.trim() === "t") {
            const version = run(
              "psql",
              ["-tA", "-c", "select coalesce(max(version), -1) from schema_migrations"],
              tempDatabase,
            );
            const parsed = Number(version.stdout.trim());
            if (version.ok && Number.isFinite(parsed) && parsed >= 0) {
              migrationVersion = parsed;
            }
          }
          outcome = {
            status: "ok",
            sourceDatabase,
            tempDatabase,
            tables: Number.isFinite(tables) ? tables : null,
            migrationVersion,
            timings,
            note: "Dump odtworzony do bazy tymczasowej i zweryfikowany; baza źródłowa nietknięta, baza tymczasowa usunięta.",
          };
          exitCode = 0;
        }
      }
    }
  }
} finally {
  if (tempCreated) {
    const drop = run(
      "psql",
      ["-v", "ON_ERROR_STOP=1", "-c", `drop database if exists "${tempDatabase}" with (force)`],
      "postgres",
    );
    if (!drop.ok) {
      // Older servers without WITH (FORCE): plain drop as fallback.
      run("psql", ["-c", `drop database if exists "${tempDatabase}"`], "postgres");
    }
  }
  rmSync(workDir, { recursive: true, force: true });
}

report(
  outcome ?? { status: "failed", step: "unknown", sourceDatabase, timings },
  exitCode,
);

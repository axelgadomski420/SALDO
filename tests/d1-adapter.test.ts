import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { register } from "node:module";
import path from "node:path";
import { test } from "node:test";

register("./helpers/ts-path-alias.mjs", import.meta.url);

// Importy modułów src/server idą dynamicznie PO rejestracji loadera
// aliasów (jak w tests/services-db.test.ts) — moduły wewnętrznie
// importują się bezrozszerzeniowo w stylu Next.
/* eslint-disable @typescript-eslint/no-explicit-any */
const { DialectError, translatePgToSqlite } = await import(
  "../src/server/db/dialect.ts"
);
const { createLocalD1Database } = await import("../src/server/db/d1binding.ts");
const { D1Pool } = await import("../src/server/db/d1pool.ts");
const { isUniqueViolation, withOrganizationContext } = await import(
  "../src/server/db.ts"
);
type D1Pool = InstanceType<typeof D1Pool>;

/**
 * Testy kontraktowe portu D1 (docs/D1_PORT.md): translator dialektu oraz
 * adapter D1Pool na lokalnym wiązaniu node:sqlite ze schematem
 * wygenerowanym z PostgreSQL (db/d1/0001_baseline.sql). Bez envów —
 * biegają w domyślnej suicie, bo port ma być stale pilnowany regresją.
 */

function t(sql: string): string {
  return translatePgToSqlite(sql).sql;
}

test("translator: parametry $n → ? z zachowaniem kolejności i powtórzeń", () => {
  const { sql, bindings } = translatePgToSqlite(
    "select * from users where id = $2 or email = $1 or id = $2",
  );
  assert.equal(sql, "select * from users where id = ? or email = ? or id = ?");
  assert.deepEqual(
    bindings.map((b) => b.index),
    [1, 0, 1],
  );
});

test("translator: rzutowania ::date / ::int / ::text / ::jsonb / ::uuid", () => {
  assert.equal(t("select created_at::date from t"), "select date(created_at) from t");
  assert.equal(t("select x::int from t"), "select CAST(x AS INTEGER) from t");
  assert.equal(t("select x::text from t"), "select CAST(x AS TEXT) from t");
  assert.equal(t("select x::jsonb from t"), "select x from t");
  assert.equal(t("select $1::uuid from t"), "select ? from t");
  assert.equal(
    t("select date_trunc('month', $2::date) from t"),
    "select strftime('%Y-%m-01T00:00:00.000Z', date(?)) from t",
  );
});

test("translator: now(), interval, extract, to_char", () => {
  assert.match(t("select now()"), /strftime\('%Y-%m-%dT%H:%M:%fZ', 'now'\)/);
  assert.equal(
    t("select created_at + interval '7 days' from t"),
    "select datetime(created_at, '7 days') from t",
  );
  assert.equal(
    t("select created_at - interval '36 hours' from t"),
    "select datetime(created_at, '-36 hours') from t",
  );
  assert.equal(
    t("select extract(year from entry_date) from t"),
    "select CAST(strftime('%Y', entry_date) AS INTEGER) from t",
  );
  assert.equal(
    t("select to_char(issue_date, 'YYYY-MM') from t"),
    "select strftime('%Y-%m', issue_date) from t",
  );
});

test("translator: filter (where …) → case when", () => {
  assert.equal(
    t("select count(*) filter (where status = 'open'), sum(amount) filter (where status <> 'x') from t"),
    "select count(case when status = 'open' then 1 end), sum(case when status <> 'x' then amount end) from t",
  );
});

test("translator: any($n) → in (token), any(kolumna) → json_each", () => {
  const { sql, bindings } = translatePgToSqlite(
    "select * from t where id = any($2::uuid[]) and x = $1",
  );
  assert.match(sql, /id in \(\/\*saldo-array\*\/\)/);
  assert.equal(bindings[0].kind, "arrayParam");
  assert.equal(
    t("select * from t where $1 = any(tags)"),
    "select * from t where exists (select 1 from json_each(tags) where json_each.value = ?)",
  );
});

test("translator: ilike, for update, boolean, funkcje json", () => {
  assert.equal(t("select * from t where name ilike $1"), "select * from t where name like ?");
  assert.equal(
    t("select * from t where id = $1 for update").trim(),
    "select * from t where id = ?",
  );
  assert.equal(
    t("select * from t where id = $1 for update skip locked").trim(),
    "select * from t where id = ?",
  );
  assert.equal(t("select * from t where enabled = true"), "select * from t where enabled = 1");
  assert.equal(t("select * from t where enabled is not true"), "select * from t where enabled is not true");
  assert.equal(
    t("select jsonb_agg(jsonb_build_object('a', x)) from t"),
    "select json_group_array(json_object('a', x)) from t",
  );
});

test("translator: distinct on i lateral rzucają DialectError", () => {
  assert.throws(() => t("select distinct on (a) a from t"), DialectError);
  assert.throws(() => t("select * from t left join lateral (select 1) s on true"), DialectError);
});

test("translator: literały nie są tłumaczone", () => {
  assert.equal(
    t("select 'now() ::text $1' as x, a from t where b = $1"),
    "select 'now() ::text $1' as x, a from t where b = ?",
  );
});

async function freshPool(): Promise<D1Pool> {
  const db = await createLocalD1Database();
  const baseline = await readFile(
    path.join(process.cwd(), "db", "d1", "0001_baseline.sql"),
    "utf8",
  );
  await db.exec(baseline.replace(/^PRAGMA .*$/m, ""));
  return new D1Pool(db);
}

test("adapter: typy wyników jak sterownik pg (bool/int8/jsonb/timestamptz/text[])", async () => {
  const pool = await freshPool();
  await pool.query(
    "insert into users (id, email, display_name, mfa_enabled) values ($1, $2, $3, $4)",
    ["u1", "a@b.pl", "A", true],
  );
  const { rows } = await pool.query(
    "select id, mfa_enabled, created_at from users where id = $1",
    ["u1"],
  );
  const row = rows[0] as { mfa_enabled: unknown; created_at: unknown };
  assert.equal(row.mfa_enabled, true);
  assert.ok(row.created_at instanceof Date);

  await pool.query(
    "insert into organizations (id, kind, legal_name, tax_regime) values ($1, $2, $3, $4)",
    ["o1", "company", "Org", "general"],
  );
  await pool.query(
    `insert into audit_events (organization_id, sequence, actor, action, subject, details, previous_hash, hash, occurred_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    ["o1", 7, "u1", "x", "y", JSON.stringify({ a: 1 }), "p", "h", new Date().toISOString()],
  );
  const audit = await pool.query(
    "select sequence, details from audit_events where organization_id = $1",
    ["o1"],
  );
  const arow = audit.rows[0] as { sequence: unknown; details: unknown };
  assert.equal(arow.sequence, "7"); // int8 → string, jak pg
  assert.deepEqual(arow.details, { a: 1 }); // jsonb → obiekt, jak pg
});

test("adapter: naruszenie UNIQUE ma kod 23505 (isUniqueViolation)", async () => {
  const pool = await freshPool();
  await pool.query("insert into users (id, email, display_name) values ($1,$2,$3)", [
    "u1",
    "a@b.pl",
    "A",
  ]);
  let caught: unknown;
  try {
    await pool.query("insert into users (id, email, display_name) values ($1,$2,$3)", [
      "u2",
      "A@B.PL", // citext: ta sama skrzynka inną wielkością liter
      "B",
    ]);
  } catch (error) {
    caught = error;
  }
  assert.ok(isUniqueViolation(caught));
});

test("adapter: transakcja — buforowane INSERT-y są atomowe (rollback je cofa)", async () => {
  const pool = await freshPool();
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("insert into users (id, email, display_name) values ($1,$2,$3)", [
      "u1",
      "a@b.pl",
      "A",
    ]);
    await client.query("insert into users (id, email, display_name) values ($1,$2,$3)", [
      "u2",
      "c@d.pl",
      "C",
    ]);
    await client.query("rollback");
  } finally {
    client.release();
  }
  const { rows } = await pool.query("select count(*) as c from users");
  assert.equal(Number((rows[0] as { c: number }).c), 0);
});

test("adapter: transakcja — commit flushuje bufor jednym batch, read-your-writes działa", async () => {
  const pool = await freshPool();
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("insert into users (id, email, display_name) values ($1,$2,$3)", [
      "u1",
      "a@b.pl",
      "A",
    ]);
    const inside = await client.query("select email from users where id = $1", ["u1"]);
    assert.equal((inside.rows[0] as { email: string }).email, "a@b.pl");
    await client.query("commit");
  } finally {
    client.release();
  }
  const { rows } = await pool.query("select count(*) as c from users");
  assert.equal(Number((rows[0] as { c: number }).c), 1);
});

test("adapter: batch przy commicie jest atomowy — błąd cofa wszystkie buforowane INSERT-y", async () => {
  const pool = await freshPool();
  const client = await pool.connect();
  let caught: unknown;
  try {
    await client.query("begin");
    await client.query("insert into users (id, email, display_name) values ($1,$2,$3)", [
      "u1",
      "a@b.pl",
      "A",
    ]);
    await client.query("insert into users (id, email, display_name) values ($1,$2,$3)", [
      "u2",
      "a@b.pl", // duplikat e-mail — batch ma paść w całości
      "B",
    ]);
    await client.query("commit");
  } catch (error) {
    caught = error;
    await client.query("rollback").catch(() => undefined);
  } finally {
    client.release();
  }
  assert.ok(isUniqueViolation(caught));
  const { rows } = await pool.query("select count(*) as c from users");
  assert.equal(Number((rows[0] as { c: number }).c), 0);
});

test("adapter: advisory try-lock (wzorzec schedulera) blokuje drugiego klienta", async () => {
  const pool = await freshPool();
  const c1 = await pool.connect();
  const c2 = await pool.connect();
  try {
    const first = await c1.query(
      "select pg_try_advisory_lock(hashtext($1)) as locked",
      ["saldo-job:x"],
    );
    assert.equal((first.rows[0] as { locked: boolean }).locked, true);
    const second = await c2.query(
      "select pg_try_advisory_lock(hashtext($1)) as locked",
      ["saldo-job:x"],
    );
    assert.equal((second.rows[0] as { locked: boolean }).locked, false);
    await c1.query("select pg_advisory_unlock(hashtext($1))", ["saldo-job:x"]);
    const third = await c2.query(
      "select pg_try_advisory_lock(hashtext($1)) as locked",
      ["saldo-job:x"],
    );
    assert.equal((third.rows[0] as { locked: boolean }).locked, true);
  } finally {
    c1.release();
    c2.release();
  }
});

test("adapter: withOrganizationContext (set_config) działa na D1", async () => {
  const pool = await freshPool();
  await pool.query("insert into organizations (id, kind, legal_name, tax_regime) values ($1,$2,$3,$4)", [
    "o1",
    "company",
    "Org",
    "general",
  ]);
  const result = await withOrganizationContext(
    pool as never,
    "o1",
    async (client) => {
      await client.query(
        "insert into audit_events (organization_id, sequence, actor, action, subject, details, previous_hash, hash, occurred_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        ["o1", 1, "u", "a", "s", "{}", "p", "h", new Date().toISOString()],
      );
      return "ok";
    },
  );
  assert.equal(result, "ok");
  const { rows } = await pool.query("select count(*) as c from audit_events");
  assert.equal(Number((rows[0] as { c: number }).c), 1);
});

test("adapter: pętla retry numeracji na UNIQUE (wzorzec faktur) nie duplikuje", async () => {
  const pool = await freshPool();
  await pool.query("insert into organizations (id, kind, legal_name, tax_regime) values ($1,$2,$3,$4)", [
    "o1",
    "company",
    "Org",
    "general",
  ]);
  // Uproszczony odpowiednik wzorca z invoices.ts: advisory lock +
  // insert z unikalnym numerem + retry po 23505 z kolejnym numerem.
  async function createWithRetry(sequence: number): Promise<number> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query("select pg_advisory_xact_lock(hashtext($1))", [
          "audit:o1",
        ]);
        const { rows } = await client.query(
          "select coalesce(max(sequence), 0) as max_seq from audit_events where organization_id = $1",
          ["o1"],
        );
        const next = Number((rows[0] as { max_seq: unknown }).max_seq) + 1;
        await client.query(
          "insert into audit_events (organization_id, sequence, actor, action, subject, details, previous_hash, hash, occurred_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
          ["o1", next, "u", "a", "s", "{}", "p", `h${sequence}-${next}`, new Date().toISOString()],
        );
        await client.query("commit");
        return next;
      } catch (error) {
        await client.query("rollback").catch(() => undefined);
        if (isUniqueViolation(error) && attempt < 4) continue;
        throw error;
      } finally {
        client.release();
      }
    }
    throw new Error("retry exhausted");
  }
  const results = await Promise.all([createWithRetry(1), createWithRetry(2), createWithRetry(3)]);
  assert.deepEqual([...results].sort(), [1, 2, 3]);
  const { rows } = await pool.query(
    "select sequence from audit_events where organization_id = $1 order by sequence",
    ["o1"],
  );
  assert.deepEqual(
    rows.map((r) => (r as { sequence: string }).sequence),
    ["1", "2", "3"],
  );
});

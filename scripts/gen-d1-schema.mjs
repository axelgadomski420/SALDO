#!/usr/bin/env node
/**
 * Generator schematu Cloudflare D1 z żywego, zmigrowanego PostgreSQL
 * (docs/D1_PORT.md). Źródłem prawdy są migracje db/migrations (0001–0061)
 * zastosowane na PostgreSQL; ten skrypt introspektuje wynikowy schemat
 * (information_schema + pg_catalog) i emituje:
 *
 *   db/d1/0001_baseline.sql        — pełny DDL SQLite/D1 (292 tabele),
 *   src/server/db/schema-meta.json — mapa typów kolumn PG, której adapter
 *                                    D1 używa do wiernego odwzorowania
 *                                    typów sterownika `pg` na wynikach
 *                                    (int8→string, bool→boolean,
 *                                    jsonb→obiekt, timestamptz→Date).
 *
 * Użycie:
 *   DATABASE_URL=postgres://… node scripts/gen-d1-schema.mjs
 *
 * Mapowanie typów (konwencja portu, docs/D1_PORT.md):
 *   uuid → TEXT (domyślny gen_random_uuid() → wyrażenie printf/randomblob)
 *   text/varchar/char/citext → TEXT (citext z COLLATE NOCASE)
 *   bigint → INTEGER (meta: int8; zakres SQLite to pełne int64)
 *   integer/smallint → INTEGER
 *   boolean → INTEGER 0/1
 *   timestamptz/timestamp/date → TEXT ISO (jedna konwencja: UTC ISO-8601)
 *   jsonb/json → TEXT (JSON)
 *   numeric → TEXT (pg zwraca string; arytmetyka SQL koercjuje — patrz doc)
 *   double precision/real → REAL
 *   text[] → TEXT (JSON; meta: textarray)
 *   bytea → BLOB
 */
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL jest wymagane (zmigrowana baza PostgreSQL).");
  process.exit(1);
}

const UUID_DEFAULT =
  "(lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6)))))";
const NOW_DEFAULT = "(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";

const warnings = [];
const warn = (msg) => warnings.push(msg);

export function mapDefault(raw, table, column) {
  if (raw == null) return null;
  let d = String(raw).trim();
  if (/^gen_random_uuid\(\)$/i.test(d)) return UUID_DEFAULT;
  if (/^now\(\)$/i.test(d) || /^CURRENT_TIMESTAMP$/i.test(d)) return NOW_DEFAULT;
  if (/^true$/i.test(d)) return "1";
  if (/^false$/i.test(d)) return "0";
  // nextval('seq'::regclass) — sekwencji w schemacie nie ma poza ewentualnymi
  // serialami; jeżeli się pojawi, zgłaszamy zamiast zgadywać.
  if (/nextval/i.test(d)) {
    warn(`DEFAULT nextval pominięty: ${table}.${column} = ${d}`);
    return null;
  }
  // Tablica jako default kolumny text[]: ARRAY['a','b'] → JSON '["a","b"]'.
  const arrayMatch = /^ARRAY\[([^\]]*)\]$/i.exec(d);
  if (arrayMatch) {
    const items = [...arrayMatch[1].matchAll(/'((?:[^']|'')*)'/g)].map((m) =>
      m[1].replace(/''/g, "'"),
    );
    return `'${JSON.stringify(items).replace(/'/g, "''")}'`;
  }
  // Rzutowania w literałach: 'x'::text, '{}'::jsonb, '[]'::text[] itd.
  d = d.replace(/('(?:[^']|'')*')::[a-zA-Z0-9_]+(\[\])?/g, "$1");
  d = d.replace(/::(double precision|timestamp with time zone|timestamp without time zone|character varying|bit varying)\b/gi, "");
  d = d.replace(/::[a-zA-Z0-9_]+(\[\])?/g, "");
  if (/^'.*'$/.test(d) || /^-?\d+(\.\d+)?$/.test(d)) return d;
  warn(`DEFAULT nieprzetłumaczony, pominięty: ${table}.${column} = ${raw}`);
  return null;
}

export function stripCasts(sql) {
  return sql
    .replace(/('(?:[^']|'')*')::[a-zA-Z0-9_]+(\[\])?/g, "$1")
    // Typy wielowyrazowe najpierw, inaczej ogólny strip zostawia resztki.
    .replace(/::(double precision|timestamp with time zone|timestamp without time zone|character varying|bit varying)\b/gi, "")
    .replace(/::[a-zA-Z0-9_]+(\[\])?/g, "")
    .replace(/\bpublic\./g, "");
}

/**
 * Konwerter prostych regexów PG (klasy znaków, \d, {n}, {n,m}, grupy z
 * alternatywą, grupy opcjonalne) na listę wzorców GLOB SQLite.
 * Zwraca null, gdy wzorca nie da się wyrazić — wtedy CHECK jest pomijany
 * z ostrzeżeniem (regułę i tak wymusza warstwa aplikacji).
 */
export function regexToGlobs(pattern) {
  let p = pattern.replace(/^\^/, "").replace(/\$$/, "");
  // Tokenizacja na atomy: klasa [...], grupa (...), escape \x, literał.
  function tokenize(s) {
    const atoms = [];
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === "[") {
        const end = s.indexOf("]", i);
        if (end < 0) return null;
        let cls = s.slice(i, end + 1).replace(/\\d/g, "0-9");
        atoms.push({ kind: "atom", text: cls });
        i = end + 1;
      } else if (ch === "(") {
        let depth = 1;
        let j = i + 1;
        while (j < s.length && depth > 0) {
          if (s[j] === "(") depth += 1;
          else if (s[j] === ")") depth -= 1;
          j += 1;
        }
        if (depth !== 0) return null;
        const inner = s.slice(i + 1, j - 1);
        const alternatives = splitAlternatives(inner);
        if (alternatives == null) return null;
        const expanded = [];
        for (const alt of alternatives) {
          const sub = tokenize(alt);
          if (sub == null) return null;
          expanded.push(sub);
        }
        atoms.push({ kind: "group", alternatives: expanded });
        i = j;
      } else if (ch === "\\") {
        const nxt = s[i + 1];
        if (nxt === "d") atoms.push({ kind: "atom", text: "[0-9]" });
        else if (nxt != null) atoms.push({ kind: "atom", text: nxt });
        else return null;
        i += 2;
      } else if (ch === "{") {
        const end = s.indexOf("}", i);
        if (end < 0) return null;
        const spec = s.slice(i + 1, end);
        const m = /^(\d+)(?:,(\d*))?$/.exec(spec);
        if (!m || atoms.length === 0) return null;
        const prev = atoms[atoms.length - 1];
        const min = Number(m[1]);
        const max = m[2] === undefined ? min : m[2] === "" ? null : Number(m[2]);
        if (max == null || max - min > 3) return null;
        prev.repeat = { min, max };
        i = end + 1;
      } else if (ch === "?") {
        if (atoms.length === 0) return null;
        const prev = atoms[atoms.length - 1];
        prev.repeat = { min: 0, max: 1 };
        i += 1;
      } else if (ch === "+" || ch === "*") {
        return null; // nieograniczone powtórzenia — poza zakresem CHECK-ów SALDO
      } else if (ch === ".") {
        atoms.push({ kind: "atom", text: "?" });
        i += 1;
      } else {
        atoms.push({ kind: "atom", text: ch });
        i += 1;
      }
    }
    return atoms;
  }
  function splitAlternatives(s) {
    const parts = [];
    let depth = 0;
    let cur = "";
    for (const ch of s) {
      if (ch === "(") depth += 1;
      if (ch === ")") depth -= 1;
      if (ch === "|" && depth === 0) {
        parts.push(cur);
        cur = "";
      } else cur += ch;
    }
    parts.push(cur);
    return parts;
  }
  function expandAtoms(atoms) {
    let results = [""];
    for (const atom of atoms) {
      const variants = [];
      if (atom.kind === "atom") variants.push(atom.text);
      else for (const alt of atom.alternatives) variants.push(...expandAtoms(alt));
      const rep = atom.repeat ?? { min: 1, max: 1 };
      const withRep = [];
      for (let count = rep.min; count <= rep.max; count += 1) {
        for (const v of variants) withRep.push(v.repeat(count));
      }
      const next = [];
      for (const r of results) for (const v of withRep) next.push(r + v);
      if (next.length > 32) return null;
      results = next;
    }
    return results;
  }
  const atoms = tokenize(p);
  if (atoms == null) return null;
  return expandAtoms(atoms);
}

/** Tłumaczy wyrażenia PG (CHECK, WHERE indeksów) na dialekt SQLite. */
export function translateExpression(expr, table) {
  let out = expr;
  // TRIM(BOTH 'x' FROM col) / TRIM(BOTH FROM col) / LEADING / TRAILING
  out = out.replace(
    /trim\(\s*(both|leading|trailing)\s+(?:'((?:[^']|'')*)'\s+)?from\s+([^)]+)\)/gi,
    (_m, mode, chars, col) => {
      const fn = mode.toLowerCase() === "leading" ? "ltrim" : mode.toLowerCase() === "trailing" ? "rtrim" : "trim";
      return chars ? `${fn}(${col.trim()}, '${chars}')` : `${fn}(${col.trim()})`;
    },
  );
  out = out.replace(/char_length\s*\(/gi, "length(");
  // ~~ to LIKE w PG; ~~* to ILIKE — LIKE w SQLite jest niewrażliwe na
  // wielkość liter ASCII, więc oba mapujemy na LIKE.
  out = out.replace(/~~\*?/g, " LIKE ");
  out = out.replace(/!~~\*?/g, " NOT LIKE ");
  // x ~ 'regex' → (x GLOB 'p1' OR x GLOB 'p2' …); ~* tak samo (GLOB jest
  // wrażliwy na wielkość liter — wzorce w schemacie są jednoznaczne).
  const regexRe = /([a-zA-Z0-9_."]+)\s*~\*?\s*'((?:[^']|'')*)'/g;
  let failed = false;
  out = out.replace(regexRe, (_m, col, pattern) => {
    const globs = regexToGlobs(pattern.replace(/''/g, "'"));
    if (globs == null) {
      failed = true;
      return "1 = 1";
    }
    return `(${globs.map((g) => `${col} GLOB '${g.replace(/'/g, "''")}'`).join(" OR ")})`;
  });
  if (failed) {
    warn(`CHECK z regexem spoza konwertera (${table}): ${expr}`);
    return null;
  }
  return out;
}

export function translateCheck(def, table) {
  // CHECK (x = ANY (ARRAY['a','b'])) → CHECK (x IN ('a','b'))
  let out = def.replace(
    /(\(*)([a-zA-Z0-9_."]+)\s*=\s*ANY\s*\(\s*ARRAY\s*\[([^\]]*)\]\s*\)/gi,
    (_m, paren, col, items) => `${paren}${col} IN (${items})`,
  );
  out = stripCasts(out);
  out = translateExpression(out, table);
  if (out == null) return null;
  out = out.replace(/cardinality\(\s*([a-zA-Z0-9_."]+)\s*\)/gi, "json_array_length($1)");
  if (/&&|<@|>\s*ARRAY|any\s*\(/i.test(out)) {
    // Operatory tablicowe (&&, <@) nie mają odpowiednika w CHECK SQLite
    // bez podzapytań (zakazanych w CHECK). Zwracamy null — generator
    // pomija więz i odnotowuje to jako jawną różnicę portu (docs/D1_PORT.md);
    // walidacja tych reguł żyje w warstwie aplikacji (scopes/mandaty).
    warn(`CHECK tablicowy pominięty (${table}): ${def}`);
    return null;
  }
  return out;
}

const TYPE_MAP = {
  uuid: { sql: "TEXT", meta: "uuid" },
  text: { sql: "TEXT", meta: "text" },
  "character varying": { sql: "TEXT", meta: "text" },
  character: { sql: "TEXT", meta: "text" },
  citext: { sql: "TEXT COLLATE NOCASE", meta: "citext" },
  bigint: { sql: "INTEGER", meta: "int8" },
  integer: { sql: "INTEGER", meta: "int4" },
  smallint: { sql: "INTEGER", meta: "int2" },
  boolean: { sql: "INTEGER", meta: "bool" },
  "timestamp with time zone": { sql: "TEXT", meta: "timestamptz" },
  "timestamp without time zone": { sql: "TEXT", meta: "timestamp" },
  date: { sql: "TEXT", meta: "date" },
  jsonb: { sql: "TEXT", meta: "jsonb" },
  json: { sql: "TEXT", meta: "json" },
  numeric: { sql: "TEXT", meta: "numeric" },
  "double precision": { sql: "REAL", meta: "float8" },
  real: { sql: "REAL", meta: "float4" },
  bytea: { sql: "BLOB", meta: "bytea" },
  ARRAY: { sql: "TEXT", meta: "textarray" },
  "USER-DEFINED": { sql: "TEXT", meta: "citext" }, // citext w tym schemacie
};

async function main() {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows: tables } = await client.query(
      `select table_name from information_schema.tables
        where table_schema = 'public' and table_type = 'BASE TABLE'
          and table_name <> 'schema_migrations'
        order by table_name`,
    );
    const { rows: columns } = await client.query(
      `select table_name, column_name, ordinal_position, data_type, udt_name,
              is_nullable, column_default
         from information_schema.columns
        where table_schema = 'public'
        order by table_name, ordinal_position`,
    );
    const { rows: constraints } = await client.query(
      `select conrelid::regclass::text as table_name, conname,
              pg_get_constraintdef(oid) as def, contype
         from pg_constraint
        where connamespace = 'public'::regnamespace
        order by conrelid::regclass::text, contype desc, conname`,
    );
    const { rows: indexes } = await client.query(
      `select indexname, indexdef from pg_indexes
        where schemaname = 'public' order by indexname`,
    );

    const colsByTable = new Map();
    for (const c of columns) {
      if (!colsByTable.has(c.table_name)) colsByTable.set(c.table_name, []);
      colsByTable.get(c.table_name).push(c);
    }
    const consByTable = new Map();
    const constraintNames = new Set();
    for (const k of constraints) {
      const t = k.table_name.replace(/^public\./, "").replace(/"/g, "");
      if (!consByTable.has(t)) consByTable.set(t, []);
      consByTable.get(t).push(k);
      constraintNames.add(k.conname);
    }

    const meta = {
      generatedFrom: "pg introspection of migrations 0001-0061",
      tables: {},
      // Globalna mapa nazwa_kolumny → typ PG po rozstrzygnięciu konfliktów
      // między tabelami (większość; remis → typ "bogatszy": jsonb > text,
      // int8 > int4 > int2, timestamptz > date). Adapter D1 nie widzi
      // tabeli pochodzenia kolumny w wynikach, więc wierność typów
      // sterownika pg odtwarza po tej mapie (docs/D1_PORT.md).
      columns: {},
      columnTypeConflicts: [],
    };
    const out = [];
    out.push(
      "-- SALDO — schemat bazowy Cloudflare D1 (SQLite), wygenerowany z",
      "-- PostgreSQL po migracjach 0001–0061 skryptem scripts/gen-d1-schema.mjs.",
      "-- NIE edytuj ręcznie: regeneruj ze zmigrowanej bazy PG.",
      "-- Konwencje typów: docs/D1_PORT.md.",
      "",
      "PRAGMA foreign_keys = ON;",
      "",
    );

    for (const { table_name: table } of tables) {
      const cols = colsByTable.get(table) ?? [];
      const lines = [];
      meta.tables[table] = {};
      for (const c of cols) {
        const key =
          c.data_type === "USER-DEFINED" ? c.udt_name : c.data_type;
        const mapped = TYPE_MAP[key] ?? TYPE_MAP[c.data_type];
        if (!mapped) {
          warn(`Nieznany typ ${c.data_type}/${c.udt_name}: ${table}.${c.column_name}`);
          continue;
        }
        meta.tables[table][c.column_name] = mapped.meta;
        let line = `  "${c.column_name}" ${mapped.sql}`;
        const def = mapDefault(c.column_default, table, c.column_name);
        if (def != null) line += ` DEFAULT ${def}`;
        if (c.is_nullable === "NO") line += " NOT NULL";
        lines.push(line);
      }
      for (const k of consByTable.get(table) ?? []) {
        let def = k.def.trim();
        if (k.contype === "c") {
          def = translateCheck(def, table);
          if (def == null) continue; // pominięty CHECK tablicowy (ostrzeżenie wyżej)
        } else def = stripCasts(def);
        def = def.replace(/\s+DEFERRABLE( INITIALLY \w+)?/gi, "");
        def = def.replace(/\s+NOT DEFERRABLE/gi, "");
        lines.push(`  CONSTRAINT "${k.conname}" ${def}`);
      }
      out.push(`CREATE TABLE "${table}" (\n${lines.join(",\n")}\n);`, "");
    }

    let skippedIndexes = 0;
    for (const ix of indexes) {
      if (constraintNames.has(ix.indexname)) continue; // PK/UNIQUE z definicji tabeli
      let def = ix.indexdef;
      if (/USING (gin|gist|brin|hash)/i.test(def)) {
        skippedIndexes += 1;
        warn(`Indeks pominięty (typ PG ${def.match(/USING (\w+)/i)[1]}): ${ix.indexname}`);
        continue;
      }
      def = def
        .replace(/^CREATE (UNIQUE )?INDEX ([a-zA-Z0-9_]+) ON public\./i,
          (_m, u, name) => `CREATE ${u ?? ""}INDEX "${name}" ON `)
        .replace(/USING btree /i, "");
      def = stripCasts(def);
      // Warunki częściowe indeksów: = ANY (ARRAY[…]) → IN (…), funkcje PG.
      def = def.replace(
        /([a-zA-Z0-9_."]+)\s*=\s*ANY\s*\(\s*ARRAY\s*\[([^\]]*)\]\s*\)/gi,
        (_m, col, items) => `${col} IN (${items})`,
      );
      def = translateExpression(def, ix.indexname) ?? def;
      out.push(`${def};`);
    }
    out.push("");

    // Rozstrzygnięcie globalnej mapy typów kolumn.
    const RICHNESS = {
      jsonb: 90, json: 89, timestamptz: 80, timestamp: 79, date: 70,
      int8: 60, int4: 59, int2: 58, float8: 55, float4: 54, numeric: 50,
      bool: 40, textarray: 35, citext: 31, text: 30, uuid: 20, bytea: 10,
    };
    const byName = new Map();
    for (const cols of Object.values(meta.tables)) {
      for (const [name, type] of Object.entries(cols)) {
        if (!byName.has(name)) byName.set(name, new Map());
        const m = byName.get(name);
        m.set(type, (m.get(type) ?? 0) + 1);
      }
    }
    for (const [name, m] of byName) {
      const ranked = [...m.entries()].sort(
        (a, b) => b[1] - a[1] || (RICHNESS[b[0]] ?? 0) - (RICHNESS[a[0]] ?? 0),
      );
      meta.columns[name] = ranked[0][0];
      if (m.size > 1) {
        meta.columnTypeConflicts.push({
          column: name,
          chosen: ranked[0][0],
          seen: Object.fromEntries(m),
        });
      }
    }

    await mkdir(path.join(ROOT, "db", "d1"), { recursive: true });
    await writeFile(path.join(ROOT, "db", "d1", "0001_baseline.sql"), out.join("\n"), "utf8");
    await mkdir(path.join(ROOT, "src", "server", "db"), { recursive: true });
    await writeFile(
      path.join(ROOT, "src", "server", "db", "schema-meta.json"),
      JSON.stringify(meta, null, 1),
      "utf8",
    );

    const tableCount = tables.length;
    const colCount = columns.length;
    console.log(`Tabele: ${tableCount}, kolumny: ${colCount}, indeksy pominięte (PG-specyficzne): ${skippedIndexes}`);
    if (warnings.length) {
      console.log(`Ostrzeżenia (${warnings.length}):`);
      for (const w of warnings) console.log(`  - ${w}`);
    } else {
      console.log("Bez ostrzeżeń.");
    }
  } finally {
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

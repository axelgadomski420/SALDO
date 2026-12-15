#!/usr/bin/env node
/**
 * Inwentaryzacja przepływów transakcyjnych dla portu D1
 * (docs/D1_PORT.md, faza 3). Skanuje src/ w poszukiwaniu miejsc
 * pool.connect() i klasyfikuje każdy przepływ wg tego, jak adapter D1
 * (src/server/db/d1pool.ts) go realizuje:
 *
 *   - "mutex+batch": transakcja z co najmniej jednym INSERT-em bez
 *     RETURNING i bez natychmiastowych zapisów — przy commicie adapter
 *     wykonuje zapisy JEDNYM atomowym batch() D1.
 *   - "eager-tainted": transakcja zawiera UPDATE/DELETE albo
 *     INSERT ... RETURNING — te zapisy wykonują się natychmiast pod
 *     mutexem bazy (serializacja zastępuje izolację); rollback ich nie
 *     cofa, co adapter loguje. Integralność przepływów pieniężnych
 *     trzymają ograniczenia UNIQUE i pętle retry, jak na PG.
 *   - "odczyt": klient bez jawnej transakcji albo transakcja tylko do
 *     odczytu.
 *
 * Wyjście: tabela Markdown na stdout (do wklejenia do docs/D1_PORT.md).
 * Uruchomienie: node scripts/classify-d1-txn.mjs
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const srcDir = join(root, "src");

function files(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...files(path));
    else if (entry.endsWith(".ts")) out.push(path);
  }
  return out;
}

const rows = [];
for (const file of files(srcDir)) {
  const text = readFileSync(file, "utf8");
  const connectCount = (text.match(/\.connect\(\)/g) ?? []).length;
  if (connectCount === 0) continue;
  const hasBegin = /"begin"|'begin'|`begin`/.test(text);
  const hasReturningInsert = /insert into[\s\S]{0,400}?returning/i.test(text);
  const hasUpdateDelete = /\bupdate [a-z_]+\s+set\b|\bdelete from\b/i.test(text);
  const hasInsert = /\binsert into\b/i.test(text);
  let pattern = "odczyt / brak jawnej transakcji";
  if (hasBegin && hasInsert && !hasReturningInsert && !hasUpdateDelete) {
    pattern = "mutex + atomowy batch przy commicie";
  } else if (hasBegin) {
    pattern = "mutex + zapisy natychmiastowe (eager; rollback ich nie cofa)";
  }
  rows.push({
    file: relative(root, file),
    connects: connectCount,
    pattern,
    advisory: (text.match(/pg_(try_)?advisory/g) ?? []).length,
    forUpdate: (text.match(/for update/gi) ?? []).length,
  });
}

rows.sort((a, b) => a.file.localeCompare(b.file));
console.log("| Plik | pool.connect() | Wzorzec D1 | Advisory | FOR UPDATE |");
console.log("|---|---:|---|---:|---:|");
let totalConnects = 0;
for (const row of rows) {
  totalConnects += row.connects;
  console.log(
    `| ${row.file} | ${row.connects} | ${row.pattern} | ${row.advisory || ""} | ${row.forUpdate || ""} |`,
  );
}
console.log(`\nPlików z pool.connect(): ${rows.length}; miejsc: ${totalConnects}.`);

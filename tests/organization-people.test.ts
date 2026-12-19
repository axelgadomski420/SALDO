import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import {
  BENEFICIAL_OWNER_CRBR_LABELS_PL,
  ORG_PERSON_ACCESS_LABELS_PL,
  ORG_PERSON_KIND_LABELS_PL,
  SERVICE_FIRM_KIND_LABELS_PL,
  beneficialOwnerCrbrObligation,
  planKrsBoardImport,
} from "../src/domain/governance.ts";
import { parseKrsFull } from "../src/domain/mainstream.ts";

/**
 * Model ludzi w organizacji (migracja 0063): planner importu zarządu
 * z odpisu KRS, obowiązek CRBR beneficjenta, etykiety rodzajów osób /
 * podmiotów obsługi / poziomów dostępu oraz zgodność migracji
 * PG ↔ D1 ↔ schema-meta. Testy serwisów DB są w
 * tests/services-db.test.ts (bramkowane PostgreSQL).
 */

const fixture = JSON.parse(
  await readFile(
    new URL("./fixtures/legal-identity-fixture.json", import.meta.url),
    "utf8",
  ),
) as { krs: unknown };

test("people: KRS fixture parses to a board with one suspended member", () => {
  const full = parseKrsFull(fixture.krs, "P");
  assert.equal(full.found, true);
  assert.equal(full.representation.bodyName, "ZARZĄD");
  assert.equal(full.representation.members.length, 2);
  assert.equal(full.representation.members[0]?.role, "PREZES ZARZĄDU");
  assert.equal(full.representation.members[1]?.suspended, true);
  assert.equal(full.representation.prokurenci.length, 1);
  assert.equal(full.representation.namesMaskedBySource, true);
  assert.equal(full.representation.extractDate, "2026-12-14");
});

test("people: import plan inserts new krs members and skips suspended", () => {
  const full = parseKrsFull(fixture.krs, "P");
  const plan = planKrsBoardImport(full.representation.members, []);
  assert.equal(plan.insert.length, 1);
  assert.equal(plan.insert[0]?.role, "PREZES ZARZĄDU");
  assert.deepEqual(plan.skippedExtract, [full.representation.members[1]?.name]);
  assert.equal(plan.end.length, 0);
  assert.equal(plan.updateRole.length, 0);
});

test("people: import plan never overwrites manual records", () => {
  const full = parseKrsFull(fixture.krs, "P");
  const president = full.representation.members[0] as { name: string };
  const plan = planKrsBoardImport(full.representation.members, [
    {
      id: "m-manual", personName: president.name, role: "prezes zarządu",
      source: "manual", status: "active", termStart: "2025-01-01",
    },
    {
      id: "m-old", personName: "Osoba Odwołana", role: "członek zarządu",
      source: "krs", status: "active", termStart: "2024-06-01",
    },
  ]);
  // Manual record wins: no insert, no role update for the president.
  assert.deepEqual(plan.skippedManual, [president.name]);
  assert.equal(plan.insert.length, 0);
  assert.equal(plan.updateRole.length, 0);
  // The krs-sourced member absent from the extract is ended.
  assert.deepEqual(plan.end, [
    { id: "m-old", personName: "Osoba Odwołana", termStart: "2024-06-01" },
  ]);
});

test("people: import plan updates role only for krs-sourced members", () => {
  const plan = planKrsBoardImport(
    [{ name: "Jan Kowalski", role: "PREZES ZARZĄDU" }],
    [
      {
        id: "m1", personName: "jan  kowalski", role: "CZŁONEK ZARZĄDU",
        source: "krs", status: "active", termStart: "2024-01-01",
      },
      {
        id: "m2", personName: "Anna Nowak", role: "członek zarządu",
        source: "resolution", status: "active", termStart: "2024-01-01",
      },
    ],
  );
  assert.deepEqual(plan.updateRole, [{ id: "m1", role: "PREZES ZARZĄDU" }]);
  assert.equal(plan.insert.length, 0);
  // Resolution-sourced member absent from extract is NOT ended.
  assert.equal(plan.end.length, 0);
});

test("people: CRBR obligation for a beneficial owner is statutory +14 days, deduped per record", () => {
  const draft = beneficialOwnerCrbrObligation("bo-1", "Jan Kowalski", "2026-12-01");
  assert.equal(draft.kind, "crbr_update");
  assert.equal(draft.dueDate, "2026-12-15");
  assert.equal(draft.deadlineKind, "statutory");
  assert.match(draft.legalBasis, /art\. 60/);
  assert.equal(draft.dedupeKey, "gov:crbr-owner:bo-1");
  const other = beneficialOwnerCrbrObligation("bo-2", "Anna Nowak", "2026-12-01");
  assert.notEqual(other.dedupeKey, draft.dedupeKey);
});

test("people: domain labels cover firms, person kinds, access levels, CRBR states", () => {
  assert.equal(SERVICE_FIRM_KIND_LABELS_PL.tax_office, "Kancelaria podatkowa");
  assert.equal(SERVICE_FIRM_KIND_LABELS_PL.accounting_office, "Biuro rachunkowe");
  assert.equal(ORG_PERSON_KIND_LABELS_PL.prokurent, "Prokurent");
  assert.equal(ORG_PERSON_KIND_LABELS_PL.pelnomocnik, "Pełnomocnik");
  assert.equal(ORG_PERSON_KIND_LABELS_PL.contractor_b2b, "Współpracownik B2B");
  assert.equal(ORG_PERSON_ACCESS_LABELS_PL.none, "brak dostępu");
  assert.equal(ORG_PERSON_ACCESS_LABELS_PL.view, "podgląd");
  assert.equal(ORG_PERSON_ACCESS_LABELS_PL.entry, "wprowadzanie");
  assert.equal(ORG_PERSON_ACCESS_LABELS_PL.approve, "akceptacja");
  assert.equal(BENEFICIAL_OWNER_CRBR_LABELS_PL.filed, "zgłoszono do CRBR");
});

test("people: PG 0063, D1 0003 and schema-meta define the same three tables", async () => {
  const tables = [
    "beneficial_owners",
    "organization_service_firms",
    "organization_people",
  ];
  const pg = await readFile(
    new URL("../db/migrations/0063_organization_people_model.sql", import.meta.url),
    "utf8",
  );
  const d1 = await readFile(
    new URL("../db/d1/0003_organization_people_model.sql", import.meta.url),
    "utf8",
  );
  const meta = JSON.parse(
    await readFile(
      new URL("../src/server/db/schema-meta.json", import.meta.url),
      "utf8",
    ),
  ) as { tables: Record<string, Record<string, string>> };
  for (const table of tables) {
    assert.match(pg, new RegExp(`create table ${table} \\(`), `PG: ${table}`);
    assert.match(d1, new RegExp(`CREATE TABLE "${table}" \\(`), `D1: ${table}`);
    assert.ok(meta.tables[table], `schema-meta: ${table}`);
  }
  // Kluczowe kolumny i typy adaptera D1.
  assert.equal(meta.tables.beneficial_owners?.share_bps, "int4");
  assert.equal(meta.tables.beneficial_owners?.valid_from, "date");
  assert.equal(meta.tables.beneficial_owners?.crbr_filed_at, "timestamptz");
  assert.equal(meta.tables.organization_people?.linked_user_id, "uuid");
  assert.equal(meta.tables.organization_people?.access_level, "text");
  assert.equal(meta.tables.organization_service_firms?.firm_nip, "text");
  // Ograniczenia domenowe obecne w obu dialektach.
  for (const sql of [pg, d1]) {
    assert.match(sql, /tax_office/);
    assert.match(sql, /prokurent/);
    assert.match(sql, /pelnomocnik/);
    assert.match(sql, /approve/);
  }
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { register } from "node:module";
import path from "node:path";
import { after, before, test } from "node:test";

/**
 * Odpowiednik tests/services-db.test.ts dla backendu Cloudflare D1
 * (docs/D1_PORT.md): te same klasy scenariuszy usług — budżety co do
 * grosza, plan kont, numeracja faktur (też współbieżnie), scalanie
 * kontrahentów z unią tagów, status schedulera i ekran zespołu — ale na
 * adapterze D1Pool z lokalnym wiązaniem node:sqlite i schematem
 * wygenerowanym z PostgreSQL (db/d1/0001_baseline.sql).
 *
 * Bramkowane jak services-db: bez SALDO_D1_SERVICE_TEST=1 suite jest
 * pomijana, żeby domyślny `npm test` nie udawał pokrycia:
 *
 *   SALDO_D1_SERVICE_TEST=1 \
 *     node --experimental-transform-types --test tests/services-d1.test.ts
 */
register("./helpers/ts-path-alias.mjs", import.meta.url);

const ENABLED = process.env.SALDO_D1_SERVICE_TEST === "1";
const opts = {
  skip: ENABLED
    ? false
    : ("SALDO_D1_SERVICE_TEST unset — testy usług D1 pominięte (patrz docs/D1_PORT.md)" as string),
};

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyService = Record<string, any>;

let pool: AnyService;
let userId: string;
let personalOrg: string;
let companyOrg: string;

let household: AnyService;
let accounting: AnyService;
let crm: AnyService;
let scheduler: AnyService;
let team: AnyService;
let invoices: AnyService;
let invoiceDomain: AnyService;
let lifecycle: AnyService;

const runId = `${Date.now().toString(36)}`;

async function makeOrg(
  kind: string,
  taxRegime: string,
  legalName: string,
  nip: string | null = null,
): Promise<string> {
  const { rows } = await pool.query(
    `insert into organizations (kind, tax_regime, legal_name, nip, address_line1)
     values ($1::organization_kind, $2::tax_regime, $3, $4, 'ul. Testowa 1')
     returning id`,
    [kind, taxRegime, legalName, nip],
  );
  return rows[0].id as string;
}

before(async () => {
  if (!ENABLED) return;
  const { createLocalD1Database } = await import("../src/server/db/d1binding.ts");
  const { D1Pool } = await import("../src/server/db/d1pool.ts");
  const db = await createLocalD1Database();
  const baseline = await readFile(
    path.join(process.cwd(), "db", "d1", "0001_baseline.sql"),
    "utf8",
  );
  await db.exec(baseline.replace(/^PRAGMA .*$/m, ""));
  pool = new D1Pool(db) as AnyService;

  household = await import("../src/server/household/service.ts");
  accounting = await import("../src/server/accounting/service.ts");
  crm = await import("../src/server/crm/service.ts");
  scheduler = await import("../src/server/scheduler/service.ts");
  team = await import("../src/server/team/service.ts");
  invoices = await import("../src/server/invoices.ts");
  lifecycle = await import("../src/server/lifecycle/service.ts");
  invoiceDomain = await import("../src/domain/invoices.ts");

  const { rows } = await pool.query(
    `insert into users (email, display_name, password_hash, email_verified_at)
     values ($1, 'D1 Service Tester', 'scrypt$test-only', now())
     returning id`,
    [`d1svc-${runId}@example.invalid`],
  );
  userId = rows[0].id as string;
  personalOrg = await makeOrg("personal", "kpir", "D1 Osoba Prywatna");
  companyOrg = await makeOrg("company", "full-accounting", "D1 Sp. z o.o.", "5261040828");
  for (const orgId of [personalOrg, companyOrg]) {
    await pool.query(
      `insert into memberships (organization_id, user_id, role)
       values ($1, $2, 'owner')`,
      [orgId, userId],
    );
  }
});

after(async () => {
  if (pool) await pool.end();
});

test("d1/household: plan vs wykonanie co do grosza + walidacja", opts, async () => {
  const month = "2026-12";
  await household.setBudgetPlan(pool, {
    organizationId: personalOrg, actorUserId: userId, month,
    category: "food", plannedMinor: 200_000,
  });
  await household.addHouseholdEntry(pool, {
    organizationId: personalOrg, actorUserId: userId, kind: "income",
    category: "income", amountMinor: 850_000, entryDate: "2026-12-05",
    title: "Wynagrodzenie", documentId: null,
  });
  await household.addHouseholdEntry(pool, {
    organizationId: personalOrg, actorUserId: userId, kind: "expense",
    category: "food", amountMinor: 123_456, entryDate: "2026-12-06",
    title: "Zakupy spożywcze", documentId: null,
  });
  const view = await household.getHousehold(pool, personalOrg, month, "2026-12-14");
  const food = view.summary.categories.find((r: AnyService) => r.category === "food");
  assert.equal(food.plannedMinor, 200_000);
  assert.equal(food.actualMinor, 123_456);
  assert.equal(view.summary.incomeActualMinor, 850_000);
  await assert.rejects(
    household.addHouseholdEntry(pool, {
      organizationId: personalOrg, actorUserId: userId, kind: "expense",
      category: "food", amountMinor: -5, entryDate: "2026-12-06",
      title: "X", documentId: null,
    }),
    (error: unknown) => (error as { status?: number }).status === 400,
  );
});

test("d1/accounting: seedAccounts idempotentne, duplikat konta odrzucony", opts, async () => {
  const insertedFirst = await accounting.seedAccounts(pool, companyOrg);
  const countAfterFirst = (await accounting.listAccounts(pool, companyOrg)).length;
  const insertedSecond = await accounting.seedAccounts(pool, companyOrg);
  const countAfterSecond = (await accounting.listAccounts(pool, companyOrg)).length;
  assert.ok(countAfterFirst > 0);
  assert.equal(countAfterSecond, countAfterFirst);
  assert.equal(insertedSecond, 0);
  assert.ok(insertedFirst > 0);
  const accounts = await accounting.listAccounts(pool, companyOrg);
  const existing = accounts[0];
  await assert.rejects(
    accounting.createAccount(pool, {
      organizationId: companyOrg,
      actorUserId: userId,
      code: existing.code,
      name: "Duplikat",
      kind: existing.kind,
    }),
  );
});

function invoiceInput(buyerName: string) {
  const lines = [
    {
      name: "Usługa testowa",
      unit: "szt",
      quantityMilli: 1000,
      unitNetMinor: 10_000,
      vatRate: "23",
      productId: null,
    },
  ];
  return {
    invoice: {
      sellerName: "D1 Sp. z o.o.",
      sellerNip: "5261040828",
      sellerAddressLine1: "ul. Testowa 1",
      sellerAddressLine2: null,
      buyerName,
      buyerNip: "5252642433",
      buyerAddressLine1: "ul. Kupiecka 2",
      buyerAddressLine2: null,
      issueDate: "2026-12-10",
      saleDate: null,
      paymentDueDate: null,
      currency: "PLN",
      exemptionBasis: null,
      lines,
    },
    totals: invoiceDomain.computeInvoice(lines),
  };
}

test("d1/invoices: numeracja sekwencyjna i bez duplikatów przy współbieżności", opts, async () => {
  const first = await invoices.createInvoice(pool, {
    organizationId: companyOrg,
    actorUserId: userId,
    ...invoiceInput("Nabywca A"),
  });
  const second = await invoices.createInvoice(pool, {
    organizationId: companyOrg,
    actorUserId: userId,
    ...invoiceInput("Nabywca B"),
  });
  assert.notEqual(first.number, second.number);
  const concurrent = await Promise.all([
    invoices.createInvoice(pool, {
      organizationId: companyOrg,
      actorUserId: userId,
      ...invoiceInput("Nabywca C"),
    }),
    invoices.createInvoice(pool, {
      organizationId: companyOrg,
      actorUserId: userId,
      ...invoiceInput("Nabywca D"),
    }),
    invoices.createInvoice(pool, {
      organizationId: companyOrg,
      actorUserId: userId,
      ...invoiceInput("Nabywca E"),
    }),
  ]);
  const numbers = new Set([
    first.number,
    second.number,
    ...concurrent.map((r: AnyService) => r.number),
  ]);
  assert.equal(numbers.size, 5);
  const listed = await invoices.listInvoices(pool, companyOrg);
  assert.ok(listed.length >= 5);
});

test("d1/crm: scalanie kontrahentów łączy tagi bez duplikatów", opts, async () => {
  const a = await crm.createCounterparty(pool, companyOrg, userId, {
    kind: "customer",
    name: "Tag A",
    nip: "1111111111",
    tags: ["vip", "hurt"],
  });
  const b = await crm.createCounterparty(pool, companyOrg, userId, {
    kind: "customer",
    name: "Tag B",
    nip: "2222222222",
    tags: ["hurt", "nowy"],
  });
  await crm.mergeCounterparties(pool, companyOrg, userId, b.id, a.id);
  const { rows } = await pool.query(
    "select tags from counterparties where id = $1",
    [a.id],
  );
  const tags = (rows[0] as { tags: unknown }).tags as string[];
  assert.deepEqual([...tags].sort(), ["hurt", "nowy", "vip"]);
});

test("d1/scheduler + team: zapytania po przepisaniu (row_number, tydzień warszawski)", opts, async () => {
  const status = await scheduler.schedulerStatus(pool, new Date());
  assert.ok(status !== null && typeof status === "object");
  const showcase = await team.getTeamShowcase(pool, companyOrg, "internal");
  assert.equal(showcase.organization.id, companyOrg);
  assert.ok(Array.isArray(showcase.agents));
});

test("d1/lifecycle: pismo CEIDG z danych sprawy, poradnik w szczegółach, dowód z plikiem dokumentu", opts, async () => {
  const jdgOrg = await makeOrg("jdg", "kpir", "D1 JDG Testowa", "8567346215");
  await pool.query(
    `insert into memberships (organization_id, user_id, role)
     values ($1, $2, 'owner')`,
    [jdgOrg, userId],
  );
  const created = await lifecycle.createProcess(pool, {
    organizationId: jdgOrg, userId,
    kind: "jdg_suspension",
    params: {
      startDate: "2026-04-01", endDate: "2026-06-30",
      employeesOnEmploymentContracts: 0, employeesAllOnProtectedLeave: false,
    },
  });
  // Poradnik złożenia jest częścią szczegółów sprawy, ze zweryfikowanym
  // statusem automatyzacji (brak API składania CEIDG = semi_letter).
  let detail = await lifecycle.getProcess(pool, jdgOrg, created.id);
  const guide = (detail.guides as AnyService[]).find(
    (g) => g.filingKind === "ceidg-suspension",
  );
  assert.ok(guide, "poradnik ceidg-suspension w szczegółach sprawy");
  assert.equal(guide.automation, "semi_letter");
  assert.ok(guide.steps.length >= 3);
  // Pismo powstaje z prawdziwych danych organizacji i sprawy.
  await lifecycle.generateLetter(pool, {
    organizationId: jdgOrg, userId, processId: created.id,
    filingKind: "ceidg-suspension",
  });
  detail = await lifecycle.getProcess(pool, jdgOrg, created.id);
  const letter = (detail.artifacts as AnyService[]).find(
    (a) => a.artifactKind === "letter-ceidg-suspension",
  );
  assert.ok(letter, "artefakt pisma do CEIDG");
  assert.match(letter.content, /D1 JDG Testowa/);
  assert.match(letter.content, /8567346215/);
  assert.match(letter.content, /2026-04-01/);
  assert.match(letter.content, /ul\. Testowa 1/);
  // Dowód z dokumentem spoza organizacji jest odrzucany.
  await assert.rejects(
    lifecycle.confirmFiling(pool, {
      organizationId: jdgOrg, userId, processId: created.id,
      filingKind: "ceidg-suspension", submittedOn: "2026-03-30",
      reference: "CEIDG/2026/1",
      evidenceDocumentId: "00000000-0000-4000-8000-000000000000",
    }),
    /nie istnieje w tej organizacji/,
  );
  // Dokument tej organizacji domyka złożenie jako plik dowodu.
  const { rows: docRows } = await pool.query(
    `insert into documents
       (organization_id, evidence_id, kind, original_filename, mime_type,
        storage_key, sha256, source, uploaded_by)
     values ($1, $2, 'other', 'potwierdzenie-ceidg.pdf', 'application/pdf',
             'd1-test/potwierdzenie-ceidg.pdf', $3, 'upload', $4)
     returning id`,
    [jdgOrg, `d1-lifecycle-${runId}`, "a".repeat(64), userId],
  );
  const docId = (docRows[0] as { id: string }).id;
  await lifecycle.confirmFiling(pool, {
    organizationId: jdgOrg, userId, processId: created.id,
    filingKind: "ceidg-suspension", submittedOn: "2026-03-30",
    reference: "CEIDG/2026/1", evidenceDocumentId: docId,
  });
  detail = await lifecycle.getProcess(pool, jdgOrg, created.id);
  const filing = (detail.filings as AnyService[]).find(
    (f) => f.filingKind === "ceidg-suspension",
  );
  assert.equal(filing.status, "submitted_confirmed");
  assert.equal(filing.evidenceDocumentId, docId);
});

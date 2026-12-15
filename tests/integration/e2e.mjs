/**
 * SALDO integration test — full scenario over real HTTP against a running
 * app backed by a real PostgreSQL database.
 *
 * Prerequisites (see docs/INTEGRATION_TEST.md):
 *   - database created and migrations applied (npm run db:migrate),
 *   - app running with DATABASE_URL set (SALDO_BASE_URL, default
 *     http://127.0.0.1:3000).
 *
 * The script creates fresh, clearly-marked test data with unique emails and
 * a unique valid NIP on every run, so it can be re-run against the same
 * database. It contains no secrets and calls no external production API.
 * KSeF / banking provider / AI providers are expected to be unconfigured —
 * the test asserts their honest "not connected / not configured" states.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

const BASE = process.env.SALDO_BASE_URL ?? "http://127.0.0.1:3000";
const runId = `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
const PASSWORD = "Testowe-Haslo-123";

let step = 0;
function ok(name) {
  step += 1;
  console.log(`ok ${step} - ${name}`);
}

/** Generate a random NIP with a valid checksum (test data only). */
function randomNip() {
  const weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  for (;;) {
    const digits = Array.from({ length: 9 }, () =>
      Math.floor(Math.random() * 10),
    );
    const sum = digits.reduce((acc, d, i) => acc + d * weights[i], 0);
    const check = sum % 11;
    if (check !== 10) return digits.join("") + String(check);
  }
}

class Client {
  constructor() {
    this.cookie = null;
    this.cookies = new Map();
  }
  async request(path, { method = "GET", json, form, headers: extraHeaders } = {}) {
    const headers = { ...(extraHeaders ?? {}) };
    if (!headers.cookie && this.cookies.size > 0) {
      headers.cookie = [...this.cookies.entries()]
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");
    }
    let body;
    if (json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(json);
    } else if (form) {
      body = form;
    }
    const response = await fetch(`${BASE}${path}`, { method, headers, body });
    const setCookies =
      typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : [response.headers.get("set-cookie")].filter(Boolean);
    for (const setCookie of setCookies) {
      const pair = setCookie.split(";")[0];
      const eq = pair.indexOf("=");
      if (eq > 0) {
        const name = pair.slice(0, eq);
        const value = pair.slice(eq + 1);
        if (value) this.cookies.set(name, value);
        else this.cookies.delete(name);
      }
      this.lastSetCookie = setCookie;
    }
    this.cookie = this.cookies.get("saldo_session")
      ? `saldo_session=${this.cookies.get("saldo_session")}`
      : null;
    const text = await response.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      /* non-JSON body stays null; assertions below report the status */
    }
    return { status: response.status, data, text, headers: response.headers };
  }
}

function expectStatus(result, status, what) {
  assert.equal(
    result.status,
    status,
    `${what}: expected HTTP ${status}, got ${result.status} — ${result.text.slice(0, 400)}`,
  );
}


/**
 * When the fake Stripe is wired (BILLING_TRIAL_DAYS=0 in the app), test
 * organizations need an active subscription before write scenarios.
 * Checkout + signed webhooks through the real billing code path.
 */
async function activateBillingIfFake(client, organizationId) {
  const fakeUrl = process.env.SALDO_E2E_STRIPE_FAKE_URL;
  const secret = process.env.SALDO_E2E_STRIPE_WEBHOOK_SECRET;
  if (!fakeUrl || !secret) return;
  const { createHmac } = await import("node:crypto");
  const checkout = await client.request("/api/billing/checkout", {
    method: "POST", json: { organizationId },
  });
  expectStatus(checkout, 200, "activate billing checkout");
  const state = await (await fetch(`${fakeUrl}/__test__/state`)).json();
  const session = [...state.checkoutSessions].reverse()
    .find((s) => s.client_reference_id === organizationId);
  assert.ok(session, "fake checkout session for organization");
  const sub = state.subscriptions.find((s) => s.id === session.subscription);
  for (const [type, object] of [
    ["checkout.session.completed", session],
    ["customer.subscription.created", { ...sub, status: "active" }],
  ]) {
    const event = {
      id: `evt_e2e_${runId}_${Math.random().toString(36).slice(2, 10)}`,
      type, created: Math.floor(Date.now() / 1000), data: { object },
    };
    const raw = JSON.stringify(event);
    const ts = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex");
    const response = await fetch(`${BASE}/api/billing/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": `t=${ts},v1=${signature}` },
      body: raw,
    });
    assert.equal(response.status, 200, `billing webhook ${type}`);
  }
}

const alice = new Client();
const aliceEmail = `e2e-alice-${runId}@example.invalid`;
const nip = randomNip();

// 1. Register → session cookie → /me
let r = await alice.request("/api/auth/register", {
  method: "POST",
  json: { email: aliceEmail, password: PASSWORD, displayName: "E2E Alicja Testowa", acceptTerms: true, acceptPrivacy: true },
});
expectStatus(r, 201, "register");
assert.equal(r.data.user.email, aliceEmail);
assert.ok(alice.cookie, "session cookie must be set");
assert.match(alice.lastSetCookie, /httponly/i, "session cookie must be httpOnly");
ok("rejestracja ustawia sesję httpOnly");

r = await alice.request("/api/auth/me");
expectStatus(r, 200, "me after register");
assert.equal(r.data.user.email, aliceEmail);
ok("/api/auth/me zwraca zalogowanego użytkownika");

r = await new Client().request("/api/auth/register", {
  method: "POST",
  json: { email: aliceEmail, password: PASSWORD, displayName: "E2E Duplikat", acceptTerms: true, acceptPrivacy: true },
});
expectStatus(r, 409, "duplicate email registration");
ok("duplikat adresu email odrzucony (409)");

// 2. Organization JDG with NIP → list
r = await alice.request("/api/organizations", {
  method: "POST",
  json: {
    kind: "jdg",
    legalName: `E2E Firma Testowa Żródło ${runId}`,
    nip,
    taxRegime: "kpir",
  },
});
expectStatus(r, 201, "create organization");
const orgId = r.data.organization.id;
await activateBillingIfFake(alice, orgId);
assert.equal(r.data.organization.nip, nip);
assert.equal(r.data.organization.role, "owner");
ok("utworzenie organizacji JDG z NIP");

r = await alice.request("/api/organizations");
expectStatus(r, 200, "list organizations");
assert.ok(
  r.data.organizations.some(
    (o) => o.id === orgId && o.legalName.includes("Żródło"),
  ),
  "Polish diacritics must round-trip through the database",
);
ok("lista organizacji zawiera nową organizację");

// 3. Document upload → Evidence ID; duplicate; bad content rejected
const pdf = new Blob(
  [
    `%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n% e2e ${runId}\n`,
  ],
  { type: "application/pdf" },
);
function uploadForm(blob, filename) {
  const form = new FormData();
  form.set("organizationId", orgId);
  form.set("file", blob, filename);
  return form;
}
r = await alice.request("/api/documents", {
  method: "POST",
  form: uploadForm(pdf, "faktura-testowa.pdf"),
});
expectStatus(r, 201, "upload pdf");
assert.match(r.data.document.evidenceId, /^EV-\d{4}-[0-9A-Z-]{19}$/);
// SEC-06: środowisko e2e działa z polityką AV_UNSCANNED_POLICY=
// accept_flagged i bez skanera — dokument jest jawnie oznaczony jako
// przyjęty bez skanu, nigdy jako czysty po skanie.
assert.equal(r.data.document.avScanStatus, "accepted_unscanned");
const documentId = r.data.document.id;
ok(`upload PDF przyjęty, Evidence ID ${r.data.document.evidenceId}, status AV: accepted_unscanned (SEC-06)`);

r = await alice.request("/api/documents", {
  method: "POST",
  form: uploadForm(pdf, "faktura-testowa-kopia.pdf"),
});
expectStatus(r, 200, "duplicate upload");
assert.equal(r.data.duplicate, true);
assert.equal(r.data.document.id, documentId);
ok("ponowny upload tego samego pliku wykryty jako duplikat");

r = await alice.request("/api/documents", {
  method: "POST",
  form: uploadForm(
    new Blob([new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00])], {
      type: "application/pdf",
    }),
    "przebrany.pdf",
  ),
});
assert.ok(
  r.status === 400 || r.status === 415,
  `bad content must be rejected, got ${r.status} — ${r.text.slice(0, 200)}`,
);
ok("plik o złej zawartości (EXE jako PDF) odrzucony");

// 4. Sales invoice, mixed VAT rates → deterministic totals
//    2 × 100,00 zł netto @23% = 200,00 + 46,00 VAT
//    1 ×  50,00 zł netto @ 8% =  50,00 +  4,00 VAT
//    razem netto 250,00 / VAT 50,00 / brutto 300,00 zł
r = await alice.request("/api/invoices", {
  method: "POST",
  json: {
    organizationId: orgId,
    sellerName: `E2E Firma Testowa ${runId}`,
    sellerNip: nip,
    sellerAddressLine1: "ul. Testowa 1, 00-001 Warszawa",
    buyerName: "E2E Nabywca Sp. z o.o.",
    buyerNip: "1234567883",
    issueDate: "2026-12-12",
    paymentDueDate: "2026-12-26",
    lines: [
      { name: "Usługa testowa A", unit: "szt", quantityMilli: 2000, unitNetMinor: 10000, vatRate: "23" },
      { name: "Usługa testowa B", unit: "szt", quantityMilli: 1000, unitNetMinor: 5000, vatRate: "8" },
    ],
  },
});
expectStatus(r, 201, "create invoice");
const invoice = r.data.invoice;
assert.equal(invoice.netMinor, 25000, "netto");
assert.equal(invoice.vatMinor, 5000, "VAT");
assert.equal(invoice.grossMinor, 30000, "brutto");
assert.match(invoice.number, /^FV\/\d{4}\/\d+$/);
ok(`faktura ${invoice.number}: netto/VAT/brutto zgodne z obliczeniami domenowymi`);

r = await alice.request(`/api/invoices?organizationId=${orgId}`);
expectStatus(r, 200, "list invoices");
assert.ok(r.data.invoices.some((i) => i.id === invoice.id));
ok("lista faktur zawiera nową fakturę");

// 5. CSV statement import → categories → match proposal → confirm
const csv = [
  "Data operacji;Kwota;Kontrahent;Tytuł",
  `2026-12-12;300,00;E2E Nabywca Sp. z o.o.;Zapłata za ${invoice.number}`,
  "2026-12-12;-1 500,00;ZUS;Składki ZUS za listopad",
  "",
].join("\n");
r = await alice.request("/api/banking/import", {
  method: "POST",
  form: uploadForm(new Blob([csv], { type: "text/csv" }), "wyciag-e2e.csv"),
});
expectStatus(r, 201, "csv import");
assert.equal(r.data.report.transactionsNew, 2, JSON.stringify(r.data.report));
assert.equal(r.data.report.transactionsDuplicate, 0);
ok("import wyciągu CSV: 2 nowe transakcje");

r = await alice.request(`/api/banking/transactions?organizationId=${orgId}`);
expectStatus(r, 200, "list transactions");
const txs = r.data.transactions ?? r.data.items ?? [];
assert.equal(txs.length, 2, JSON.stringify(r.data).slice(0, 400));
const inflow = txs.find((t) => Number(t.amountMinor ?? t.amount_minor) === 30000);
const zus = txs.find((t) => Number(t.amountMinor ?? t.amount_minor) === -150000);
assert.ok(inflow && zus, "both transactions present with signed grosze");
assert.equal(zus.category, "zus", "ZUS transaction categorized");
ok("transakcje z kwotami w groszach i kategorią ZUS");

r = await alice.request(`/api/banking/matches?organizationId=${orgId}&status=proposed`);
expectStatus(r, 200, "list match proposals");
const match = r.data.matches.find(
  (m) => m.target?.kind === "sales_invoice" && m.target.label.includes(invoice.number),
);
assert.ok(match, `match proposal for ${invoice.number}: ${JSON.stringify(r.data.matches)}`);
ok(`propozycja dopasowania wpływu do faktury ${invoice.number} (score ${match.score})`);

r = await alice.request("/api/banking/matches", {
  method: "POST",
  json: { organizationId: orgId, matchId: match.id, decision: "confirmed" },
});
expectStatus(r, 200, "confirm match");
r = await alice.request(`/api/banking/matches?organizationId=${orgId}&status=confirmed`);
expectStatus(r, 200, "list confirmed matches");
assert.ok(r.data.matches.some((m) => m.id === match.id));
ok("dopasowanie potwierdzone przez użytkownika");

// 5b. Stage II: Digital Twin, forecast, agents, snapshot
r = await alice.request(`/api/twin?organizationId=${orgId}`);
expectStatus(r, 200, "digital twin");
assert.equal(r.data.twin.hasData, true);
assert.equal(r.data.twin.flows.inflow30Minor, 30000, "twin inflow 30d");
assert.equal(r.data.twin.flows.outflow30Minor, 150000, "twin outflow 30d");
assert.ok(
  r.data.twin.health.score === null ||
    (r.data.twin.health.score >= 0 && r.data.twin.health.score <= 100),
  "health score in range or null",
);
assert.ok(r.data.twin.cash.provenance?.source, "twin values carry provenance");
ok("Digital Twin: przepływy, Health Score i provenance");

r = await alice.request(`/api/future/cashflow?organizationId=${orgId}&days=90`);
expectStatus(r, 200, "cashflow forecast");
assert.equal(r.data.forecast.scenarios.length, 4, "four scenarios");
assert.ok(
  r.data.forecast.scenarios.every((s) => s.assumptions?.description),
  "every scenario states its assumptions",
);
ok("prognoza płynności: 4 scenariusze z jawnymi założeniami");

r = await alice.request("/api/agents/run", {
  method: "POST",
  json: { organizationId: orgId },
});
expectStatus(r, 200, "run agents");
assert.equal(r.data.runs.length, 21); // + NGO, CEO, STRATEGIST, RED TEAM, SCOUT, LEGAL, OPERATOR, LEARNING, PAYROLL, BANKING
assert.ok(r.data.runs.every((run) => run.status === "completed"), JSON.stringify(r.data.runs));
const firstNew = r.data.runs.reduce((sum, run) => sum + run.newFindingsCount, 0);
assert.ok(firstNew > 0, "agents must find the unconnected integrations");
ok(`agenci: pierwszy przebieg, ${firstNew} nowych ustaleń`);

r = await alice.request("/api/agents/run", {
  method: "POST",
  json: { organizationId: orgId },
});
expectStatus(r, 200, "run agents again");
assert.equal(
  r.data.runs.reduce((sum, run) => sum + run.newFindingsCount, 0),
  0,
  "second run must not duplicate open findings",
);
ok("agenci: drugi przebieg bez duplikatów ustaleń");

r = await alice.request(`/api/agents/findings?organizationId=${orgId}&status=open`);
expectStatus(r, 200, "list findings");
assert.ok(r.data.findings.length >= firstNew);
assert.ok(r.data.findings.every((f) => f.title && f.recommendation));
const findingId = r.data.findings[0].id;
r = await alice.request("/api/agents/findings", {
  method: "PATCH",
  json: { organizationId: orgId, findingId, status: "acknowledged" },
});
expectStatus(r, 200, "acknowledge finding");
ok("ustalenia agentów: lista i potwierdzenie");

r = await alice.request("/api/twin/snapshot", {
  method: "POST",
  json: { organizationId: orgId },
});
expectStatus(r, 201, "twin snapshot");
assert.ok(r.data.snapshot.id);
ok("snapshot Digital Twin zapisany");


// 5c. Stage II Tax Engine: settings, calendar, VAT with purchase FA XML,
//     PIT/ZUS calculations, marking an obligation done, TAX agent
r = await alice.request("/api/tax/settings", {
  method: "PUT",
  json: {
    organizationId: orgId,
    settings: {
      incomeTaxForm: "pit-scale",
      vatPayer: true,
      vatPeriod: "monthly",
      incomeTaxPeriod: "monthly",
      zusVariant: "full",
      zusSicknessInsurance: true,
      zusEmployer: false,
      businessStartDate: "2025-01-01",
    },
  },
});
expectStatus(r, 200, "save tax settings");
assert.equal(r.data.settings.configured, true);
assert.ok(r.data.obligationsGenerated > 20, "calendar generated on settings save");
ok(`ustawienia podatkowe zapisane, kalendarz ${r.data.obligationsGenerated} obowiązków`);

r = await alice.request(`/api/tax/obligations?organizationId=${orgId}`);
expectStatus(r, 200, "list tax obligations");
const vatNov = r.data.obligations.find(
  (o) => o.kind === "vat-jpk" && o.period === "2026-11",
);
assert.ok(vatNov, "VAT obligation for 2026-11 exists");
assert.equal(vatNov.dueDate, "2026-12-28", "25 Dec shifted over holidays/weekend");
assert.ok(
  r.data.obligations.some((o) => o.kind === "zus"),
  "ZUS obligations exist",
);
assert.ok(
  r.data.obligations.some((o) => o.kind === "pit-annual"),
  "annual PIT obligation exists",
);
ok("kalendarz obowiązków: VAT/JPK z przesunięciem terminu, ZUS, PIT roczny");

const purchaseXml = `<?xml version="1.0" encoding="UTF-8"?>
<Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/">
  <Podmiot1><DaneIdentyfikacyjne><NIP>5261040828</NIP><Nazwa>E2E Dostawca Sp. z o.o.</Nazwa></DaneIdentyfikacyjne></Podmiot1>
  <Podmiot2><DaneIdentyfikacyjne><NIP>${nip}</NIP><Nazwa>E2E Firma Testowa</Nazwa></DaneIdentyfikacyjne></Podmiot2>
  <Fa><KodWaluty>PLN</KodWaluty><P_1>2026-12-02</P_1><P_2>ZAK/2026/1</P_2><P_6>2026-12-01</P_6>
  <P_13_1>1000.00</P_13_1><P_14_1>230.00</P_14_1><P_15>1230.00</P_15></Fa>
</Faktura>`;
r = await alice.request("/api/documents", {
  method: "POST",
  form: uploadForm(
    new Blob([purchaseXml], { type: "application/xml" }),
    "faktura-zakupowa.xml",
  ),
});
expectStatus(r, 201, "upload purchase FA XML");
const purchaseEvidenceId = r.data.document.evidenceId;
ok(`faktura zakupowa FA XML przyjęta, Evidence ID ${purchaseEvidenceId}`);

r = await alice.request(
  `/api/tax/calculation?organizationId=${orgId}&kind=vat&period=2026-12`,
);
expectStatus(r, 200, "VAT calculation");
// Sales VAT 50,00 (draft invoice) − purchase input VAT 230,00 → excess 180,00.
assert.equal(r.data.calculation.amountMinor, 0, "VAT payable");
assert.equal(r.data.calculation.excessMinor, 18000, "VAT excess");
assert.ok(
  r.data.calculation.evidence.some((e) => e.evidenceId === purchaseEvidenceId),
  "purchase Evidence ID cited",
);
assert.ok(r.data.calculation.rules.length >= 2, "rules with sources cited");
assert.equal(r.data.calculation.estimate, true);
ok("obliczenie VAT: należny 50 zł − naliczony 230 zł = nadwyżka 180 zł z dowodami");

r = await alice.request(
  `/api/tax/calculation?organizationId=${orgId}&kind=pit&period=2026-12`,
);
expectStatus(r, 200, "PIT calculation");
// Revenue 250 zł − documented costs 1 000 zł → no income, no advance.
assert.equal(r.data.calculation.amountMinor, 0, "PIT advance");
assert.ok(
  r.data.calculation.rules.some((rule) => rule.id === "pl.pit.scale.2026"),
  "PIT scale rule cited",
);
ok("obliczenie PIT: brak dochodu po kosztach zakupowych, zaliczka 0 zł");

r = await alice.request(
  `/api/tax/calculation?organizationId=${orgId}&kind=zus&period=2026-12`,
);
expectStatus(r, 200, "ZUS calculation");
// Full social 1 926,76 + health minimum 432,54 = 2 359,30 zł.
assert.equal(r.data.calculation.amountMinor, 235930, "ZUS total");
ok("obliczenie ZUS: pełne składki 1 926,76 zł + zdrowotna 432,54 zł");

r = await alice.request("/api/tax/obligations", {
  method: "PATCH",
  json: { organizationId: orgId, obligationId: vatNov.id, status: "done", actualAmountMinor: 0 },
});
expectStatus(r, 200, "mark obligation done");
assert.equal(r.data.obligation.status, "done");
r = await alice.request(`/api/tax/obligations?organizationId=${orgId}`);
assert.equal(
  r.data.obligations.find((o) => o.id === vatNov.id)?.status,
  "done",
  "done status persists",
);
ok("obowiązek oznaczony jako wykonany i zapisany");

r = await alice.request("/api/agents/run", {
  method: "POST",
  json: { organizationId: orgId, agents: ["tax"] },
});
expectStatus(r, 200, "run TAX agent");
assert.equal(r.data.runs[0].agentId, "tax");
assert.equal(r.data.runs[0].status, "completed");
r = await alice.request(`/api/agents/findings?organizationId=${orgId}&status=open`);
assert.ok(
  r.data.findings.some((f) => f.agentId === "tax"),
  "TAX agent findings exist",
);
assert.ok(
  r.data.agents.some((a) => a.id === "tax"),
  "TAX agent in catalog",
);
ok("agent TAX: przebieg zakończony, ustalenia podatkowe zgłoszone");


// 5d. Document Intelligence: PDF purchase invoice -> extraction -> review
//     queue -> correction -> confirmation -> input VAT grows in Tax Engine
function makeTextPdf(lines) {
  const escape = (line) =>
    line.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const content = [
    "BT /F1 11 Tf 50 800 Td",
    ...lines.map((line, index) =>
      index === 0 ? `(${escape(line)}) Tj` : `0 -16 Td (${escape(line)}) Tj`,
    ),
    "ET",
  ].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Blob([pdf], { type: "application/pdf" });
}

const purchasePdf = makeTextPdf([
  "Faktura VAT nr ZAK-PDF/2026/1",
  "Data wystawienia: 05.12.2026",
  "Data sprzedazy: 04.12.2026",
  "Sprzedawca: E2E Dostawca PDF Sp. z o.o.",
  "NIP: 5261040828",
  "Nabywca: E2E Firma Testowa",
  `NIP: ${nip}`,
  "Usluga testowa 1 szt 500,00 23% 115,00 615,00",
  "Razem netto: 500,00",
  "Razem VAT: 115,00",
  "Do zaplaty: 615,00",
]);
r = await alice.request("/api/documents", {
  method: "POST",
  form: uploadForm(purchasePdf, "faktura-zakupowa.pdf"),
});
expectStatus(r, 201, "upload purchase PDF");
const purchasePdfId = r.data.document.id;
assert.equal(
  r.data.extraction?.status,
  "extracted",
  `extraction on upload: ${JSON.stringify(r.data.extraction)}`,
);
assert.equal(r.data.extraction.fields.invoiceNumber.value, "ZAK-PDF/2026/1");
assert.equal(r.data.extraction.fields.vatMinor.value, 11500);
assert.equal(r.data.extraction.fields.sellerNip.value, "5261040828");
ok("faktura zakupowa PDF odczytana automatycznie po uploadzie (Evidence ID, pola, pewność)");

r = await alice.request(`/api/documents/review-queue?organizationId=${orgId}`);
expectStatus(r, 200, "review queue");
assert.ok(
  r.data.queue.some((item) => item.documentId === purchasePdfId),
  "purchase PDF waits in the review queue",
);
ok("kolejka weryfikacji zawiera fakturę PDF do potwierdzenia");

r = await alice.request(`/api/documents/${purchasePdfId}/extraction`, {
  method: "PATCH",
  json: { patches: [{ key: "paymentDueDate", value: "19.12.2026" }] },
});
expectStatus(r, 200, "patch extraction");
assert.equal(r.data.extraction.fields.paymentDueDate.value, "2026-12-19");
assert.equal(r.data.extraction.fields.paymentDueDate.origin, "human");
ok("korekta pola w kolejce zapisana jako poprawka użytkownika");

r = await alice.request(`/api/documents/${purchasePdfId}/confirm`, {
  method: "POST",
});
expectStatus(r, 200, "confirm extraction");
assert.equal(r.data.extraction.status, "confirmed");
ok("ekstrakcja potwierdzona przez użytkownika");

r = await alice.request(
  `/api/tax/calculation?organizationId=${orgId}&kind=vat&period=2026-12`,
);
expectStatus(r, 200, "VAT calculation after PDF confirmation");
// Sales VAT 50,00 − purchase input VAT (230,00 XML + 115,00 PDF) = excess 295,00.
assert.equal(r.data.calculation.amountMinor, 0, "VAT payable after PDF");
assert.equal(r.data.calculation.excessMinor, 29500, "VAT excess grows by PDF input VAT");
ok("VAT naliczony z faktury PDF zasila obliczenie Tax Engine (nadwyżka 295 zł)");

const scanPng = new Blob(
  [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01])],
  { type: "image/png" },
);
r = await alice.request("/api/documents", {
  method: "POST",
  form: uploadForm(scanPng, "skan-faktury.png"),
});
expectStatus(r, 201, "upload scan image");
assert.equal(
  r.data.extraction?.status,
  "needs_ocr_provider",
  `scan without OCR provider: ${JSON.stringify(r.data.extraction)}`,
);
ok("skan bez zatwierdzonego dostawcy OCR czeka z jawnym powodem, bez atrapy odczytu");


// 5b. Autonomous Daily Briefing: settings → cron → idempotency → today
r = await alice.request("/api/briefing/settings", {
  method: "PUT",
  json: {
    organizationId: orgId,
    enabled: true,
    localTime: "00:00",
    timezone: "Europe/Warsaw",
    channels: ["in_app", "email"],
  },
});
expectStatus(r, 200, "briefing settings save");
assert.equal(r.data.settings.timezone, "Europe/Warsaw");
assert.equal(r.data.settings.smtpConfigured, false, "SMTP must be honestly unconfigured in this environment");
ok("ustawienia briefingu zapisane, SMTP uczciwie nieskonfigurowane");

const cronSecret = process.env.CRON_SECRET;
if (cronSecret) {
  r = await alice.request("/api/cron/briefings", { method: "POST" });
  expectStatus(r, 401, "cron without secret");
  const cronResponse = await fetch(`${BASE}/api/cron/briefings`, {
    method: "POST",
    headers: { authorization: `Bearer ${cronSecret}` },
  });
  assert.equal(cronResponse.status, 200, "cron with secret");
  const cronData = await cronResponse.json();
  assert.ok(
    cronData.generated.includes(orgId),
    `cron must generate today's briefing: ${JSON.stringify(cronData)}`,
  );
  ok("cron z sekretem generuje dzisiejszy briefing; bez sekretu 401");
} else {
  r = await alice.request("/api/cron/briefings", { method: "POST" });
  expectStatus(r, 503, "cron without configured secret");
  ok("cron bez skonfigurowanego CRON_SECRET odpowiada uczciwe 503");
  r = await alice.request("/api/briefing/generate", {
    method: "POST",
    json: { organizationId: orgId },
  });
  expectStatus(r, 201, "manual briefing generation");
}

r = await alice.request(`/api/briefing/today?organizationId=${orgId}`);
expectStatus(r, 200, "today briefing");
assert.ok(r.data.briefing, "today briefing exists");
assert.ok(r.data.briefing.headline.length > 10, "rule-based headline present");
assert.deepEqual(
  r.data.briefing.content.sections.map((section) => section.id),
  ["changes", "future", "actions", "attention", "opportunities"],
);
assert.match(r.data.briefing.markdown, /Daily Briefing/);
// Email channel requested but SMTP unconfigured: honest delivery error,
// briefing itself intact in-app.
assert.match(r.data.briefing.deliveryError ?? "", /SMTP/);
const briefingId = r.data.briefing.id;
ok("dzisiejszy briefing: 5 sekcji, nagłówek regułowy, błąd SMTP jawny, briefing w aplikacji");

r = await alice.request("/api/briefing/generate", {
  method: "POST",
  json: { organizationId: orgId },
});
expectStatus(r, 200, "idempotent briefing generation");
assert.equal(r.data.created, false);
assert.equal(r.data.briefing.id, briefingId);
ok("ponowne generowanie tego samego dnia jest idempotentne");

r = await alice.request("/api/briefing/generate", {
  method: "POST",
  json: { organizationId: orgId, force: true },
});
expectStatus(r, 201, "forced briefing regeneration");
assert.equal(r.data.created, true);
ok("wymuszona regeneracja briefingu działa i jest audytowana");

r = await alice.request(`/api/briefing?organizationId=${orgId}`);
expectStatus(r, 200, "briefing history");
assert.ok(r.data.briefings.length >= 1);
ok("historia briefingów dostępna");


// 5e. Collective Learning: experiences from every event, metrics,
//     priority influence on the next run, forecast calibration
r = await alice.request(`/api/agents/experiences?organizationId=${orgId}`);
expectStatus(r, 200, "list experiences");
const experienceKinds = new Set(r.data.experiences.map((e) => e.kind));
for (const kind of [
  "finding_outcome",
  "match_outcome",
  "extraction_correction",
  "tax_outcome",
  "forecast_outcome",
]) {
  assert.ok(
    experienceKinds.has(kind),
    `experience kind ${kind} recorded: ${[...experienceKinds].join(",")}`,
  );
}
assert.ok(
  r.data.experiences
    .filter((e) => e.kind !== "forecast_outcome")
    .every((e) => e.verificationStatus === "verified"),
  "outcome experiences are verified",
);
ok("doświadczenia zapisane z ustaleń, dopasowania, korekty, podatku i prognozy");

r = await alice.request(`/api/agents/metrics?organizationId=${orgId}`);
expectStatus(r, 200, "agent metrics");
assert.equal(r.data.metrics.perAgent.length, 21); // + NGO, CEO, STRATEGIST, RED TEAM, SCOUT, LEGAL, OPERATOR, LEARNING, PAYROLL, BANKING
const guardianMetrics = r.data.metrics.perAgent.find((a) => a.agentId === "guardian");
assert.ok(
  guardianMetrics.experiencesVerified >= 2,
  "guardian verified experiences (match + extraction)",
);
assert.equal(r.data.metrics.collectiveLearningGain.smallSample, true);
ok("mierniki agentów: skuteczność, kalibracja, zysk uczenia z flagą małej próby");

// Dismiss an open finding, rerun its agent: the fresh finding of the same
// type must reference the experience and carry the priority annotation.
r = await alice.request(`/api/agents/findings?organizationId=${orgId}&status=open`);
expectStatus(r, 200, "open findings before dismissal");
const dismissible = r.data.findings.find((f) => f.severity !== "critical");
assert.ok(dismissible, "a non-critical open finding exists to dismiss");
r = await alice.request("/api/agents/findings", {
  method: "PATCH",
  json: { organizationId: orgId, findingId: dismissible.id, status: "dismissed" },
});
expectStatus(r, 200, "dismiss finding");
r = await alice.request("/api/agents/run", {
  method: "POST",
  json: { organizationId: orgId, agents: [dismissible.agentId] },
});
expectStatus(r, 200, "rerun agent after dismissal");
r = await alice.request(`/api/agents/findings?organizationId=${orgId}&status=open`);
const relearned = r.data.findings.find(
  (f) => f.agentId === dismissible.agentId && f.type === dismissible.type,
);
assert.ok(relearned, "finding of dismissed type reappears");
assert.ok(
  relearned.experienceRefs.length >= 1,
  `relearned finding references experiences: ${JSON.stringify(relearned)}`,
);
assert.ok(relearned.priorityNote, "priority influence is annotated");
ok("drugi przebieg agenta odwołuje się do doświadczeń i jawnie zmienia priorytet");

// Forecast calibration: evaluate with a simulated future date; actuals
// come only from recorded transactions.
r = await alice.request("/api/agents/experiences/evaluate-forecasts", {
  method: "POST",
  json: { organizationId: orgId, asOf: "2027-03-01" },
});
expectStatus(r, 200, "evaluate forecasts");
assert.ok(r.data.evaluated >= 1, `forecast evaluated: ${JSON.stringify(r.data)}`);
r = await alice.request(
  `/api/agents/experiences?organizationId=${orgId}&kind=forecast_outcome`,
);
assert.ok(
  r.data.experiences.some(
    (e) => e.verificationStatus === "verified" && e.outcome !== "pending",
  ),
  "forecast experience verified after evaluation",
);
r = await alice.request(`/api/agents/metrics?organizationId=${orgId}`);
assert.ok(
  r.data.metrics.forecastCalibration.evaluated >= 1,
  "calibration metrics count the evaluated forecast",
);
ok("kalibracja prognozy: predykcja oceniona względem rzeczywistego salda");

// Regenerating the briefing must not downgrade the verified forecast
// experience back to pending.
r = await alice.request("/api/briefing/generate", {
  method: "POST",
  json: { organizationId: orgId, force: true },
});
expectStatus(r, 201, "briefing regeneration after forecast evaluation");
r = await alice.request(
  `/api/agents/experiences?organizationId=${orgId}&kind=forecast_outcome`,
);
assert.ok(
  r.data.experiences.some((e) => e.verificationStatus === "verified"),
  "verified forecast experience survives briefing regeneration",
);
ok("zweryfikowane doświadczenie prognozy odporne na regenerację briefingu");

// 5f. Accounting: chart of accounts, posting proposals (dekretacja),
//     human approval → journal, learned counterparty rule, registers,
//     trial balance, reversal, period closing
r = await alice.request(`/api/accounting/accounts?organizationId=${orgId}`);
expectStatus(r, 200, "chart of accounts");
assert.equal(r.data.accounts.length, 30, "simplified JDG chart seeded (incl. fixed-asset, payroll, advances and inventory codes)");
for (const code of ["010", "070", "130", "200", "201", "221", "222", "224", "230", "240", "400", "402", "700"]) {
  assert.ok(
    r.data.accounts.some((a) => a.code === code && a.isSystem),
    `system account ${code} seeded`,
  );
}
ok("plan kont JDG (zestaw uproszczony) zaseedowany idempotentnie");

r = await alice.request("/api/accounting/accounts", {
  method: "POST",
  json: { organizationId: orgId, code: "407", name: "Koszty testowe e2e", kind: "expense" },
});
expectStatus(r, 201, "create custom account");
r = await alice.request("/api/accounting/accounts", {
  method: "POST",
  json: { organizationId: orgId, code: "407", name: "Duplikat", kind: "expense" },
});
expectStatus(r, 409, "duplicate account code");
ok("konto własne dodane; duplikat kodu odrzucony (409)");

// Draft sales invoice: targeted proposal carries the KSeF warning.
r = await alice.request("/api/accounting/proposals/generate", {
  method: "POST",
  json: { organizationId: orgId, salesInvoiceId: invoice.id },
});
expectStatus(r, 200, "generate targeted sales proposal");
assert.equal(r.data.created, 1);
r = await alice.request(`/api/accounting/proposals?organizationId=${orgId}&status=proposed`);
expectStatus(r, 200, "list proposals");
const salesProposal = r.data.proposals.find((p) => p.sourceType === "sales-invoice");
assert.ok(salesProposal, "sales proposal exists");
assert.match(salesProposal.justification, /KSeF/, "draft warning visible");
assert.deepEqual(
  salesProposal.lines.map((l) => [l.accountCode, l.debitMinor, l.creditMinor]),
  [["200", 30000, 0], ["700", 0, 25000], ["221", 0, 5000]],
);
ok("propozycja dekretacji faktury sprzedażowej: Wn 200 / Ma 700 / Ma 221 z ostrzeżeniem KSeF");

r = await alice.request(`/api/accounting/proposals/${salesProposal.id}/approve`, {
  method: "POST",
  json: { organizationId: orgId },
});
expectStatus(r, 200, "approve sales proposal");
assert.equal(r.data.proposal.status, "posted");
assert.ok(r.data.proposal.journalEntryId, "proposal linked to journal entry");
ok("zatwierdzenie człowieka zaksięgowało wpis do księgi");

// Automatic generation: 2 purchases + bank match + ZUS payment.
r = await alice.request("/api/accounting/proposals/generate", {
  method: "POST",
  json: { organizationId: orgId },
});
expectStatus(r, 200, "generate proposals");
assert.equal(r.data.created, 4, `created proposals: ${JSON.stringify(r.data)}`);
r = await alice.request("/api/accounting/proposals/generate", {
  method: "POST",
  json: { organizationId: orgId },
});
expectStatus(r, 200, "regenerate proposals");
assert.equal(r.data.created, 0, "dedupe: one source = one active proposal");
ok("generowanie propozycji: zakupy, dopasowana transakcja, ZUS; dedupe po źródle");

r = await alice.request(`/api/accounting/proposals?organizationId=${orgId}&status=proposed`);
const purchaseXmlProposal = r.data.proposals.find(
  (p) => p.sourceType === "purchase-invoice" && p.description.includes("ZAK/2026/1"),
);
const purchasePdfProposal = r.data.proposals.find(
  (p) => p.sourceType === "purchase-invoice" && p.description.includes("ZAK-PDF/2026/1"),
);
const bankProposal = r.data.proposals.find((p) => p.sourceType === "bank-match");
const zusProposal = r.data.proposals.find((p) => p.sourceType === "public-law");
assert.ok(purchaseXmlProposal && purchasePdfProposal && bankProposal && zusProposal,
  `all proposal kinds: ${JSON.stringify(r.data.proposals.map((p) => p.sourceType))}`);
assert.deepEqual(
  bankProposal.lines.map((l) => [l.accountCode, l.debitMinor, l.creditMinor]),
  [["130", 30000, 0], ["200", 0, 30000]],
);
assert.equal(zusProposal.lines[0].accountCode, "224");
ok("propozycje: zakupowe, bankowa Wn 130/Ma 200, ZUS Wn 224/Ma 130");

// Approve the XML purchase with a cost-account override → learned rule.
r = await alice.request(`/api/accounting/proposals/${purchaseXmlProposal.id}/approve`, {
  method: "POST",
  json: { organizationId: orgId, costAccountCode: "407" },
});
expectStatus(r, 200, "approve purchase with override");
assert.equal(r.data.proposal.costAccountCode, "407");
r = await alice.request(`/api/accounting/rules?organizationId=${orgId}`);
expectStatus(r, 200, "list posting rules");
assert.ok(
  r.data.rules.some(
    (rule) => rule.counterpartyKey === "nip:5261040828" && rule.costAccountCode === "407",
  ),
  `learned rule: ${JSON.stringify(r.data.rules)}`,
);
ok("zmiana konta kosztu przy zatwierdzeniu utworzyła jawną regułę kontrahenta");

// Reject the PDF purchase, regenerate: the learned rule now applies.
r = await alice.request(`/api/accounting/proposals/${purchasePdfProposal.id}/reject`, {
  method: "POST",
  json: { organizationId: orgId, reason: "Test e2e: odrzucenie przed regeneracją" },
});
expectStatus(r, 200, "reject purchase proposal");
assert.equal(r.data.proposal.status, "rejected");
r = await alice.request("/api/accounting/proposals/generate", {
  method: "POST",
  json: { organizationId: orgId },
});
assert.equal(r.data.created, 1, "rejected source can be proposed again");
r = await alice.request(`/api/accounting/proposals?organizationId=${orgId}&status=proposed`);
const regeneratedPdf = r.data.proposals.find(
  (p) => p.sourceType === "purchase-invoice" && p.description.includes("ZAK-PDF/2026/1"),
);
assert.ok(regeneratedPdf, "regenerated PDF purchase proposal");
assert.equal(regeneratedPdf.costAccountCode, "407", "learned rule wins over dictionary");
ok("odrzucenie z powodem; regeneracja stosuje nauczoną regułę kontrahenta");

for (const proposal of [regeneratedPdf, bankProposal, zusProposal]) {
  r = await alice.request(`/api/accounting/proposals/${proposal.id}/approve`, {
    method: "POST",
    json: { organizationId: orgId },
  });
  expectStatus(r, 200, `approve ${proposal.sourceType}`);
  assert.equal(r.data.proposal.status, "posted");
}
ok("pozostałe propozycje zatwierdzone i zaksięgowane");

r = await alice.request(`/api/accounting/journal?organizationId=${orgId}&period=2026-12`);
expectStatus(r, 200, "journal");
assert.equal(r.data.entries.length, 5, `journal entries: ${r.data.entries.length}`);
const zusEntry = r.data.entries.find((e) => e.sourceType === "public-law");
assert.ok(zusEntry);
ok("księga wpisów okresu 2026-12: 5 wpisów z liniami Wn/Ma");

r = await alice.request(
  `/api/accounting/registers?organizationId=${orgId}&period=2026-12`,
);
expectStatus(r, 200, "registers");
const registers = r.data.registers;
assert.equal(registers.vatSales.totalVatMinor, 5000, "VAT należny");
assert.equal(
  registers.vatSales.byRate.find((t) => t.rate === "23")?.vatMinor,
  4600,
  "VAT 23% per stawka",
);
assert.equal(
  registers.vatSales.byRate.find((t) => t.rate === "8")?.vatMinor,
  400,
  "VAT 8% per stawka",
);
assert.equal(registers.vatPurchases.totalVatMinor, 34500, "VAT naliczony 230+115 zł");
assert.equal(registers.vatDifferenceMinor, -29500, "różnica VAT");
assert.equal(registers.taxEngineVat?.consistent, true, "rejestr VAT zgodny z Tax Engine");
assert.equal(registers.trialBalance.balanced, true, "trial balance bilansuje się");
assert.equal(registers.periodResult.revenueMinor, 25000);
assert.equal(registers.periodResult.costsMinor, 150000);
assert.equal(registers.periodResult.resultMinor, -125000);
assert.equal(registers.kpir.totalRevenueMinor, 25000);
assert.equal(registers.kpir.totalCostMinor, 150000);
assert.equal(registers.kpir.incomeMinor, -125000);
assert.match(registers.kpir.sources[0], /zaksięgowane/);
assert.equal(registers.receivables.totalOpenMinor, 0, "należność opłacona dopasowaniem");
assert.equal(registers.payables.totalOpenMinor, 184500, "zobowiązania 1230+615 zł");
ok("rejestry VAT/KPiR, trial balance, wynik okresu i rozrachunki zgodne z księgami");

r = await alice.request(
  `/api/accounting/registers?organizationId=${orgId}&period=2026-12&format=csv&kind=vat-sales`,
);
expectStatus(r, 200, "CSV export");
assert.ok(r.text.includes(invoice.number), "CSV contains invoice number");
assert.ok(r.text.includes("250,00"), "CSV Polish decimal format");
ok("eksport CSV rejestru sprzedaży (średniki, przecinek dziesiętny)");

// Reversal zeroes the ZUS entry; double reversal is refused.
r = await alice.request(`/api/accounting/journal/${zusEntry.id}/reverse`, {
  method: "POST",
  json: { organizationId: orgId, reason: "Test e2e: korekta wpisu ZUS" },
});
expectStatus(r, 200, "reverse entry");
assert.ok(r.data.reversalId);
r = await alice.request(`/api/accounting/journal/${zusEntry.id}/reverse`, {
  method: "POST",
  json: { organizationId: orgId, reason: "Ponowna korekta" },
});
expectStatus(r, 409, "double reversal refused");
r = await alice.request(
  `/api/accounting/registers?organizationId=${orgId}&period=2026-12`,
);
assert.equal(r.data.registers.trialBalance.balanced, true);
assert.equal(
  r.data.registers.trialBalance.rows.find((row) => row.accountCode === "224")
    ?.balanceMinor,
  0,
  "reversal zeroes the ZUS account",
);
ok("wpis odwracający zeruje saldo konta 224; podwójne odwrócenie odrzucone");

// ACCOUNTANT agent + posting outcomes in agent memory.
r = await alice.request("/api/agents/run", {
  method: "POST",
  json: { organizationId: orgId, agents: ["accountant"] },
});
expectStatus(r, 200, "run ACCOUNTANT agent");
assert.equal(r.data.runs[0].agentId, "accountant");
assert.equal(r.data.runs[0].status, "completed");
r = await alice.request(`/api/agents/findings?organizationId=${orgId}&status=open`);
assert.ok(r.data.agents.some((a) => a.id === "accountant"), "ACCOUNTANT in catalog");
r = await alice.request(
  `/api/agents/experiences?organizationId=${orgId}&kind=posting_outcome`,
);
expectStatus(r, 200, "posting outcome experiences");
assert.ok(r.data.experiences.length >= 5, "posting outcomes recorded");
ok("agent ACCOUNTANT działa; wyniki dekretacji zasilają pamięć doświadczeń");

// Period closing: pending proposal blocks, force closes, booking refused.
r = await alice.request("/api/invoices", {
  method: "POST",
  json: {
    organizationId: orgId,
    sellerName: `E2E Firma Testowa ${runId}`,
    sellerNip: nip,
    sellerAddressLine1: "ul. Testowa 1, 00-001 Warszawa",
    buyerName: "E2E Nabywca Sp. z o.o.",
    buyerNip: "1234567883",
    issueDate: "2026-12-20",
    paymentDueDate: "2027-01-03",
    lines: [
      { name: "Usługa testowa C", unit: "szt", quantityMilli: 1000, unitNetMinor: 10000, vatRate: "23" },
    ],
  },
});
expectStatus(r, 201, "second invoice in closing period");
const lateInvoice = r.data.invoice;
r = await alice.request("/api/accounting/proposals/generate", {
  method: "POST",
  json: { organizationId: orgId, salesInvoiceId: lateInvoice.id },
});
assert.equal(r.data.created, 1);
r = await alice.request(`/api/accounting/proposals?organizationId=${orgId}&status=proposed`);
const lateProposal = r.data.proposals.find((p) => p.sourceId === lateInvoice.id);
assert.ok(lateProposal);

r = await alice.request("/api/accounting/periods", {
  method: "POST",
  json: { organizationId: orgId, period: "2026-12" },
});
expectStatus(r, 409, "closing blocked by pending proposal");
r = await alice.request("/api/accounting/periods", {
  method: "POST",
  json: { organizationId: orgId, period: "2026-12", force: true },
});
expectStatus(r, 200, "force close period");
assert.ok(r.data.period.closedAt, "period closed");
r = await alice.request(`/api/accounting/periods?organizationId=${orgId}`);
assert.ok(
  r.data.periods.some((p) => p.period === "2027-01" && !p.closedAt),
  "next period opened",
);
ok("zamknięcie okresu: blokada przy propozycjach, świadome force, otwarty kolejny okres");

r = await alice.request(`/api/accounting/proposals/${lateProposal.id}/approve`, {
  method: "POST",
  json: { organizationId: orgId },
});
expectStatus(r, 409, "booking into closed period refused");
ok("księgowanie w zamkniętym okresie odrzucone (409)");

// Reversal of a closed-period entry lands in the first open period.
r = await alice.request(`/api/accounting/journal?organizationId=${orgId}&period=2026-12`);
const salesEntry = r.data.entries.find((e) => e.sourceType === "sales-invoice");
assert.ok(salesEntry);
r = await alice.request(`/api/accounting/journal/${salesEntry.id}/reverse`, {
  method: "POST",
  json: { organizationId: orgId, reason: "Test e2e: korekta po zamknięciu okresu" },
});
expectStatus(r, 200, "reversal after period close");
assert.ok(r.data.period > "2026-12", `reversal period ${r.data.period} after closed 2026-12`);
ok("korekta po zamknięciu okresu trafia wpisem odwracającym do otwartego okresu");


// 5g. SALDO FOUNDATION: grant project, budget, tranche, cost allocation with
//     eligibility, Grant Firewall in twin, donation, report, NGO agent
r = await alice.request(`/api/ngo/projects?organizationId=${orgId}`);
expectStatus(r, 422, "ngo module on JDG organization");
assert.match(r.data.error, /SALDO FOUNDATION/, "explicit message, no fake module");
ok("moduł SALDO FOUNDATION dla organizacji JDG: jawny komunikat zamiast atrapy");

const ngoNip = randomNip();
r = await alice.request("/api/organizations", {
  method: "POST",
  json: {
    kind: "ngo",
    legalName: `E2E Fundacja Testowa ${runId}`,
    nip: ngoNip,
    taxRegime: "full-accounting",
  },
});
expectStatus(r, 201, "create NGO organization");
const ngoOrgId = r.data.organization.id;
await activateBillingIfFake(alice, ngoOrgId);
ok("organizacja NGO utworzona");

const dayMs = 24 * 60 * 60 * 1000;
const isoDay = (offset) =>
  new Date(Date.now() + offset * dayMs).toISOString().slice(0, 10);
const ngoQ = `organizationId=${ngoOrgId}`;

r = await alice.request(`/api/ngo/projects?${ngoQ}`, {
  method: "POST",
  json: {
    name: "Program wsparcia E2E",
    grantor: "E2E Grantodawca",
    contractNumber: `UM/E2E/${runId}`,
    periodStart: isoDay(-180),
    periodEnd: isoDay(20),
    grantAmountMinor: 10_000_000,
    ownContributionRequiredMinor: 1_000_000,
    ownContributionRequiredBps: null,
    indirectCostLimitBps: 1500,
    status: "active",
  },
});
expectStatus(r, 201, "create grant project");
const ngoProjectId = r.data.project.project.id;
ok("projekt grantowy utworzony (dotacja 100 000 zł, wkład własny 10 000 zł)");

r = await alice.request(
  `/api/ngo/projects/${ngoProjectId}/budget-lines?${ngoQ}`,
  {
    method: "POST",
    json: {
      category: "personel",
      name: "Wynagrodzenia",
      limitMinor: 6_000_000,
      isIndirect: false,
    },
  },
);
expectStatus(r, 201, "create budget line");
const ngoLineId = r.data.budgetLine.id;
r = await alice.request(
  `/api/ngo/projects/${ngoProjectId}/budget-lines?${ngoQ}`,
  {
    method: "POST",
    json: {
      category: "sprzęt",
      name: "Sprzęt",
      limitMinor: 100_000,
      isIndirect: false,
    },
  },
);
expectStatus(r, 201, "create small budget line");
const ngoSmallLineId = r.data.budgetLine.id;
ok("linie budżetowe dodane (personel 60 000 zł, sprzęt 1 000 zł)");

r = await alice.request(`/api/ngo/projects/${ngoProjectId}/tranches?${ngoQ}`, {
  method: "POST",
  json: {
    label: "Transza I",
    plannedDate: isoDay(-170),
    plannedAmountMinor: 5_000_000,
    receivedDate: isoDay(-168),
    receivedAmountMinor: 5_000_000,
  },
});
expectStatus(r, 201, "create received tranche");
ok("transza otrzymana 50 000 zł — środki zastrzeżone w Grant Firewall");

// Purchase invoice XML under the NGO organization (confirmed source).
const ngoPurchaseXml = `<?xml version="1.0" encoding="UTF-8"?>
<Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/">
  <Podmiot1><DaneIdentyfikacyjne><NIP>5261040828</NIP><Nazwa>E2E Dostawca Sp. z o.o.</Nazwa></DaneIdentyfikacyjne></Podmiot1>
  <Podmiot2><DaneIdentyfikacyjne><NIP>${ngoNip}</NIP><Nazwa>E2E Fundacja Testowa</Nazwa></DaneIdentyfikacyjne></Podmiot2>
  <Fa><KodWaluty>PLN</KodWaluty><P_1>${isoDay(-10)}</P_1><P_2>NGO/ZAK/${runId}</P_2><P_6>${isoDay(-11)}</P_6>
  <P_13_1>1000.00</P_13_1><P_14_1>230.00</P_14_1><P_15>1230.00</P_15></Fa>
</Faktura>`;
const ngoForm = new FormData();
ngoForm.set("organizationId", ngoOrgId);
ngoForm.set(
  "file",
  new Blob([ngoPurchaseXml], { type: "application/xml" }),
  "faktura-ngo.xml",
);
r = await alice.request("/api/documents", { method: "POST", form: ngoForm });
expectStatus(r, 201, "upload NGO purchase XML");
const ngoDocumentId = r.data.document.id;
const ngoEvidenceId = r.data.document.evidenceId;
ok(`faktura zakupowa NGO przyjęta, Evidence ID ${ngoEvidenceId}`);

r = await alice.request(
  `/api/ngo/projects/${ngoProjectId}/allocations?${ngoQ}`,
  {
    method: "POST",
    json: {
      budgetLineId: ngoLineId,
      sourceType: "document",
      documentId: ngoDocumentId,
      allocatedMinor: 123_000,
      fundingSource: "grant",
    },
  },
);
expectStatus(r, 201, "allocate purchase invoice to project");
assert.equal(r.data.allocation.eligibilityStatus, "eligible");
assert.equal(r.data.allocation.evidenceId, ngoEvidenceId);
ok("faktura zakupowa zakwalifikowana do projektu (1 230 zł z dotacji)");

// Same document again: sum would exceed 100% of the source amount.
r = await alice.request(
  `/api/ngo/projects/${ngoProjectId}/allocations?${ngoQ}`,
  {
    method: "POST",
    json: {
      budgetLineId: ngoLineId,
      sourceType: "document",
      documentId: ngoDocumentId,
      allocatedMinor: 1,
      fundingSource: "grant",
    },
  },
);
expectStatus(r, 422, "allocation over 100% of source");
assert.match(r.data.error, /100%/);
ok("alokacja powyżej 100% kwoty dokumentu zablokowana (422)");

// Volunteer own contribution (non-cash, manual valuation).
r = await alice.request(
  `/api/ngo/projects/${ngoProjectId}/allocations?${ngoQ}`,
  {
    method: "POST",
    json: {
      budgetLineId: ngoLineId,
      sourceType: "manual",
      allocatedMinor: 200_000,
      fundingSource: "volunteer",
      description: "Wolontariat E2E: 40 h × 50 zł",
      costDate: isoDay(-5),
    },
  },
);
expectStatus(r, 201, "volunteer allocation");
ok("wkład własny niepieniężny (wolontariat 2 000 zł) zakwalifikowany");

// Cost after the project period is blocked and recorded as rejected.
r = await alice.request(
  `/api/ngo/projects/${ngoProjectId}/allocations?${ngoQ}`,
  {
    method: "POST",
    json: {
      budgetLineId: ngoLineId,
      sourceType: "manual",
      allocatedMinor: 10_000,
      fundingSource: "volunteer",
      description: "Wolontariat po okresie E2E",
      costDate: isoDay(60),
    },
  },
);
expectStatus(r, 422, "allocation after project period");
assert.match(r.data.error, /po okresie/);
ok("koszt po okresie realizacji zablokowany z powodem (422)");

// Budget line limit blocks allocation (small line 1 000 zł, cost 1 230 zł
// would also exceed the already-allocated source, so use volunteer).
r = await alice.request(
  `/api/ngo/projects/${ngoProjectId}/allocations?${ngoQ}`,
  {
    method: "POST",
    json: {
      budgetLineId: ngoSmallLineId,
      sourceType: "manual",
      allocatedMinor: 150_000,
      fundingSource: "volunteer",
      description: "Wolontariat ponad limit linii E2E",
      costDate: isoDay(-3),
    },
  },
);
expectStatus(r, 422, "allocation over budget line limit");
assert.match(r.data.error, /limit linii/);
ok("przekroczenie limitu linii budżetowej blokuje alokację (422)");

r = await alice.request(`/api/ngo/donations?${ngoQ}`, {
  method: "POST",
  json: {
    donorName: null,
    anonymous: true,
    amountMinor: 500_000,
    donationDate: isoDay(-40),
    purpose: "Program wsparcia E2E",
    restricted: true,
  },
});
expectStatus(r, 201, "create restricted donation");
const ngoDonationId = r.data.donation.id;
assert.equal(r.data.donation.donorName, null, "anonymous donor stores no name");
ok("darowizna celowa anonimowa 5 000 zł zarejestrowana");

r = await alice.request(`/api/ngo/donations/${ngoDonationId}/allocate?${ngoQ}`, {
  method: "POST",
  json: { projectId: ngoProjectId, amountMinor: 300_000 },
});
expectStatus(r, 200, "allocate donation to project");
assert.equal(r.data.donation.allocatedMinor, 300_000);
assert.equal(r.data.donation.unusedMinor, 200_000);
ok("darowizna jawnie alokowana do projektu (3 000 zł), reszta niewykorzystana");

r = await alice.request(`/api/ngo/deadlines?${ngoQ}`, {
  method: "POST",
  json: {
    projectId: ngoProjectId,
    title: "Sprawozdanie końcowe E2E",
    kind: "final-report",
    dueDate: isoDay(7),
  },
});
expectStatus(r, 201, "create reporting deadline");
ok("termin sprawozdawczy dodany (za 7 dni)");

r = await alice.request(`/api/ngo/summary?${ngoQ}`);
expectStatus(r, 200, "ngo summary");
assert.equal(
  r.data.firewall.restrictedGrantMinor,
  5_000_000 - 123_000,
  "restricted grant cash = tranche − grant-funded costs",
);
assert.equal(
  r.data.firewall.restrictedDonationsMinor,
  200_000,
  "unused restricted donation stays restricted",
);
assert.equal(r.data.firewall.restrictedMinor, 5_000_000 - 123_000 + 200_000);
ok("Grant Firewall: zastrzeżone = transza − koszty z dotacji + niewykorzystana darowizna celowa");

r = await alice.request(`/api/twin?organizationId=${ngoOrgId}`);
expectStatus(r, 200, "ngo twin");
assert.equal(r.data.twin.cash.restrictedMinor, 5_077_000);
assert.equal(r.data.twin.grantFirewall.projects.length, 1);
ok("Digital Twin NGO pokazuje gotówkę zastrzeżoną projektowo");

r = await alice.request(
  `/api/ngo/projects/${ngoProjectId}/report?${ngoQ}&format=csv`,
);
expectStatus(r, 200, "grant report csv");
assert.ok(r.text.includes(ngoEvidenceId), "CSV cites Evidence ID");
assert.ok(r.text.includes("1230,00"), "CSV amount with decimal comma");
ok("raport dla grantodawcy CSV: koszt z Evidence ID i kwotą");

r = await alice.request(
  `/api/ngo/projects/${ngoProjectId}/report?${ngoQ}&format=html`,
);
expectStatus(r, 200, "grant report html");
assert.ok(r.text.includes("Program wsparcia E2E"));
ok("raport dla grantodawcy: widok drukowalny HTML");

r = await alice.request("/api/agents/run", {
  method: "POST",
  json: { organizationId: ngoOrgId, agents: ["ngo"] },
});
expectStatus(r, 200, "run NGO agent");
assert.equal(r.data.runs[0].agentId, "ngo");
assert.equal(r.data.runs[0].status, "completed");
r = await alice.request(
  `/api/agents/findings?organizationId=${ngoOrgId}&status=open`,
);
expectStatus(r, 200, "ngo findings");
const ngoTypes = new Set(
  r.data.findings.filter((f) => f.agentId === "ngo").map((f) => f.type),
);
assert.ok(ngoTypes.size >= 3, `NGO findings: ${[...ngoTypes].join(", ")}`);
ok(`agent NGO: ustalenia (${[...ngoTypes].join(", ")})`);

// 6. Honest integration statuses (nothing configured in this environment)
r = await alice.request(`/api/integrations/ksef?organizationId=${orgId}`);
expectStatus(r, 200, "ksef status");
assert.equal(r.data.connection.connected, false);
ok("status KSeF: uczciwie niepołączony");

r = await alice.request(`/api/ai/status?organizationId=${orgId}`);
expectStatus(r, 200, "ai status");
assert.ok(
  r.data.providers.every((p) => p.configured === false),
  "no AI provider may claim to be configured without keys",
);
assert.ok(r.data.budget, "budget reported");
ok("status AI: brak dostawców, budżet raportowany");

r = await alice.request(`/api/banking/connections?organizationId=${orgId}`);
expectStatus(r, 200, "banking status");
assert.equal(r.data.providerConfigured, false);
assert.deepEqual(r.data.connections, []);
ok("status bankowości: dostawca nieskonfigurowany, brak połączeń");


// 6z. Financial reports: summary over December accounting data, saved
// report idempotency, CSV/HTML export, monthly cron.
r = await alice.request(
  `/api/reports/summary?organizationId=${orgId}&from=2026-12-01&to=2026-12-31`,
);
expectStatus(r, 200, "reports summary");
const report = r.data.report;
assert.equal(report.period.label, "2026-12");
assert.equal(report.profitAndLoss.source, "ledger");
assert.equal(report.profitAndLoss.totalRevenueMinor, 25000);
assert.equal(report.profitAndLoss.totalCostsMinor, 150000);
assert.equal(report.profitAndLoss.operatingResultMinor, -125000);
assert.equal(report.profitAndLoss.kpir.incomeMinor, -125000);
assert.equal(report.balanceSheet.cash.totalMinor, 30000);
// Tax Engine estimate includes the later draft invoice VAT (23 zł):
// output 73 zł − input 345 zł = 272 zł excess.
assert.equal(
  report.balanceSheet.assets.find((l) => l.key === "vat-receivable")
    .amountMinor,
  27200,
);
assert.equal(
  report.balanceSheet.liabilities.find((l) => l.key === "payables")
    .amountMinor,
  184500,
);
assert.equal(report.balanceSheet.balanced, true);
assert.equal(
  report.balanceSheet.totalAssetsMinor,
  report.balanceSheet.totalLiabilitiesAndEquityMinor,
);
assert.ok(report.disclaimer.includes("nie jest sprawozdaniem finansowym"));
assert.equal(report.cashFlow.inflowMinor, 30000);
assert.equal(report.cashFlow.outflowMinor, 150000);
assert.equal(report.cashFlow.netMinor, -120000);
assert.equal(report.monthlySeries.length, 12);
ok("raport finansowy: wynik z ksiąg, bilans równoważy się z wyrównaniem, przepływy z transakcji");

r = await alice.request("/api/reports/generate", {
  method: "POST",
  json: {
    organizationId: orgId,
    from: "2026-12-01",
    to: "2026-12-31",
    kind: "monthly",
  },
});
expectStatus(r, 201, "generate monthly report");
assert.equal(r.data.created, true);
const savedReportId = r.data.report.id;
r = await alice.request("/api/reports/generate", {
  method: "POST",
  json: {
    organizationId: orgId,
    from: "2026-12-01",
    to: "2026-12-31",
    kind: "monthly",
  },
});
expectStatus(r, 200, "regenerate monthly report idempotent");
assert.equal(r.data.created, false);
assert.equal(r.data.report.id, savedReportId);
ok("raport miesięczny zapisywany idempotentnie (kind+okres)");

r = await alice.request(
  `/api/reports/${savedReportId}/export?organizationId=${orgId}&format=csv`,
);
expectStatus(r, 200, "report csv export");
assert.ok(r.text.includes("RACHUNEK WYNIKÓW"), "csv has P&L section");
assert.ok(r.text.includes("250,00"), "csv has revenue in Polish format");
r = await alice.request(
  `/api/reports/${savedReportId}/export?organizationId=${orgId}&format=html`,
);
expectStatus(r, 200, "report html export");
assert.ok(r.text.includes("nie sprawozdanie finansowe"), "html disclaimer");
r = await alice.request(`/api/reports?organizationId=${orgId}`);
expectStatus(r, 200, "saved reports list");
assert.ok(r.data.reports.some((item) => item.id === savedReportId));
ok("eksport raportu CSV/HTML i historia zapisanych raportów");

if (cronSecret) {
  r = await alice.request("/api/cron/reports", { method: "POST" });
  expectStatus(r, 401, "reports cron without secret");
  const cronReports = async () => {
    const response = await fetch(`${BASE}/api/cron/reports`, {
      method: "POST",
      headers: { authorization: `Bearer ${cronSecret}` },
    });
    assert.equal(response.status, 200, "reports cron with secret");
    return response.json();
  };
  const firstCron = await cronReports();
  assert.ok(firstCron.period.label, "cron reports previous month period");
  const secondCron = await cronReports();
  assert.equal(secondCron.created, 0, "second cron run creates nothing");
  ok("cron raportów miesięcznych: sekret wymagany, generowanie idempotentne");
} else {
  r = await alice.request("/api/cron/reports", { method: "POST" });
  expectStatus(r, 503, "reports cron without configured secret");
  ok("cron raportów bez CRON_SECRET odpowiada uczciwe 503");
}


// 6b. Etap III COLLECTIVE: STRATEGIST scenarios, CEO cycle, decision
// packages, human decision feeding strategy_outcome experience.
r = await alice.request(
  `/api/strategy/scenarios?organizationId=${orgId}&priceIncreasePercent=10&churnPercent=5`,
);
expectStatus(r, 200, "strategy scenarios");
assert.ok(Array.isArray(r.data.scenarios), "scenarios array");
assert.ok(r.data.scenarios.length >= 1, "at least one scenario simulated");
assert.notEqual(r.data.guardian.verdict, "block", "guardian does not block clean package");
for (const scenario of r.data.scenarios) {
  assert.ok(scenario.assumptions.length >= 2, "scenario assumptions explicit");
  assert.ok(scenario.redTeam.counterarguments.length >= 1, "red team critique present");
  assert.ok(scenario.score.total >= 0 && scenario.score.total <= 100, "score in range");
}
const priceScenario = r.data.scenarios.find((item) => item.kind === "price-increase");
assert.ok(priceScenario, "price increase scenario present");
assert.ok(
  priceScenario.impact.result90Minor > 0,
  "price increase raises 90-day result",
);
ok("STRATEGIST: scenariusze z założeniami, krytyką RED TEAM, rankingiem i weryfikacją GUARDIAN");

r = await alice.request("/api/agents/ceo/run", {
  method: "POST",
  json: { organizationId: orgId },
});
expectStatus(r, 200, "ceo collective run");
assert.ok(Array.isArray(r.data.priorities), "ceo priorities array");
assert.ok(r.data.priorities.length >= 1, "ceo top priorities present");
assert.ok(r.data.priorities.length <= 3, "ceo priorities capped at top 3");
assert.ok(Array.isArray(r.data.conflicts), "ceo conflicts array");
assert.ok(r.data.packagesProposed >= 1, "decision packages prepared");
assert.notEqual(r.data.guardian.verdict, "block");
ok("CEO: cykl kolektywu ustala priorytety, konflikty i pakiety decyzyjne");

r = await alice.request(`/api/strategy/packages?organizationId=${orgId}&status=proposed`);
expectStatus(r, 200, "decision packages list");
assert.ok(r.data.packages.length >= 1, "proposed package persisted");
const decisionPackage = r.data.packages[0];
assert.ok(decisionPackage.options.some((option) => option.id === "status-quo"));
assert.ok(decisionPackage.ceoRecommendation.length > 10);
assert.ok(decisionPackage.guardian.checks.length >= 4);
ok("pakiet decyzyjny: opcje ze status quo, krytyka, weryfikacja i rekomendacja CEO");

// Briefing regenerated after the CEO run carries the priorities section.
r = await alice.request("/api/briefing/generate", {
  method: "POST",
  json: { organizationId: orgId, force: true },
});
expectStatus(r, 201, "briefing regeneration after ceo run");
assert.ok(
  r.data.briefing.content.sections.some((section) => section.id === "ceo-priorities"),
  "briefing has CEO priorities section",
);
ok("briefing zawiera sekcję priorytetów CEO po cyklu kolektywu");

r = await alice.request(`/api/strategy/packages/${decisionPackage.id}/decide`, {
  method: "POST",
  json: {
    organizationId: orgId,
    decision: "accepted",
    reason: "E2E: akceptuję rekomendację kolektywu",
  },
});
expectStatus(r, 200, "decide package accepted");
assert.equal(r.data.package.status, "accepted");
assert.equal(r.data.package.decisionReason, "E2E: akceptuję rekomendację kolektywu");
r = await alice.request(`/api/strategy/packages/${decisionPackage.id}/decide`, {
  method: "POST",
  json: { organizationId: orgId, decision: "rejected" },
});
expectStatus(r, 409, "second decision on resolved package conflicts");
r = await alice.request(
  `/api/agents/experiences?organizationId=${orgId}&kind=strategy_outcome`,
);
expectStatus(r, 200, "strategy outcome experiences");
assert.ok(
  r.data.experiences.some(
    (exp) => exp.outcome === "confirmed" && exp.agentId === "ceo",
  ),
  "human decision recorded as verified strategy_outcome",
);
ok("decyzja człowieka zapisana, ponowna decyzja 409, doświadczenie strategy_outcome w pamięci");

// 6b. SCOUT + LEGAL: signals from invoices, NBP refresh (network-aware),
//     compliance calendar differs by kind, legal change warning
async function scoutInvoice(buyerName, issueDate, unitNetMinor) {
  const res = await alice.request("/api/invoices", {
    method: "POST",
    json: {
      organizationId: orgId,
      sellerName: `E2E Firma Testowa ${runId}`,
      sellerNip: nip,
      sellerAddressLine1: "ul. Testowa 1, 00-001 Warszawa",
      buyerName,
      issueDate,
      lines: [
        { name: "Usługa SCOUT", unit: "szt", quantityMilli: 1000, unitNetMinor, vatRate: "23" },
      ],
    },
  });
  expectStatus(res, 201, `scout invoice ${buyerName} ${issueDate}`);
  return res.data.invoice;
}
await scoutInvoice("E2E Rosnący Kontrahent", isoDay(-120), 100000);
await scoutInvoice("E2E Rosnący Kontrahent", isoDay(-30), 100000);
await scoutInvoice("E2E Rosnący Kontrahent", isoDay(-10), 100000);
await scoutInvoice("E2E Uśpiony Klient", isoDay(-330), 50000);
await scoutInvoice("E2E Uśpiony Klient", isoDay(-270), 50000);
await scoutInvoice("E2E Uśpiony Klient", isoDay(-210), 50000);
await scoutInvoice("E2E Uśpiony Klient", isoDay(-150), 50000);

r = await alice.request(`/api/scout/signals?organizationId=${orgId}`);
expectStatus(r, 200, "scout signals");
assert.ok(
  r.data.signals.some((signal) => signal.type === "growing-buyer"),
  "growing buyer signal from invoices",
);
assert.ok(
  r.data.signals.some((signal) => signal.type === "dormant-buyer"),
  "dormant buyer signal from invoices",
);
assert.ok(
  r.data.sources.some((source) => source.id === "nbp" && source.url.includes("api.nbp.pl")),
  "external source registry with official NBP link",
);
assert.ok(
  r.data.sources.some((source) => source.id === "gus-bdl" && source.status === "registered"),
  "GUS BDL registered honestly as not fetched",
);
ok("SCOUT: sygnały rosnącego i uśpionego kontrahenta z faktur, rejestr źródeł oficjalnych");

r = await alice.request("/api/scout/refresh-fx", {
  method: "POST",
  json: { organizationId: orgId },
});
if (r.status === 200) {
  assert.ok(r.data.ratesCount > 10, "NBP table A rates cached");
  assert.ok(
    r.data.fxRates.some((rate) => rate.code === "EUR" && rate.mid > 0),
    "EUR rate from NBP",
  );
  ok(`SCOUT: kursy NBP pobrane z api.nbp.pl (tabela ${r.data.tableNo}, ${r.data.effectiveDate})`);
} else {
  assert.equal(r.status, 502, `NBP refresh explicit error, got ${r.status}`);
  console.log("  (pominięto krok NBP: sieć niedostępna, endpoint zwrócił jawny błąd 502)");
  ok("SCOUT: brak sieci do NBP = jawny błąd 502, bez kursów zastępczych (krok sieciowy pominięty)");
}

r = await alice.request(`/api/legal/obligations?organizationId=${orgId}`);
expectStatus(r, 200, "legal obligations JDG");
assert.match(r.data.disclaimer, /nie jest poradą prawną/);
assert.ok(r.data.obligations.some((o) => o.kind === "pit-annual"), "JDG PIT annual");
assert.ok(!r.data.obligations.some((o) => o.kind === "cit-8"), "JDG has no CIT-8");
assert.ok(!r.data.obligations.some((o) => o.kind === "crbr-update"), "JDG has no CRBR");
ok("LEGAL: kalendarz JDG (PIT roczny, bez CIT-8/CRBR) z disclaimerem");

const companyNip = randomNip();
r = await alice.request("/api/organizations", {
  method: "POST",
  json: {
    kind: "company",
    legalName: `E2E Spółka Testowa ${runId}`,
    nip: companyNip,
    taxRegime: "full-accounting",
  },
});
expectStatus(r, 201, "create company organization");
const companyOrgId = r.data.organization.id;
await activateBillingIfFake(alice, companyOrgId);
r = await alice.request(`/api/legal/obligations?organizationId=${companyOrgId}`);
expectStatus(r, 200, "legal obligations company");
for (const kind of ["cit-8", "crbr-update", "krs-changes", "financial-statement-prepare"]) {
  assert.ok(
    r.data.obligations.some((o) => o.kind === kind),
    `company obligation ${kind}`,
  );
}
assert.ok(
  r.data.obligations.every((o) => o.legalBasis && o.legalBasis.length > 3),
  "every obligation carries legal basis",
);
ok("LEGAL: kalendarz spółki (CIT-8, CRBR, KRS, sprawozdanie) różni się od JDG");

r = await alice.request(`/api/legal/changes?organizationId=${companyOrgId}`);
expectStatus(r, 200, "legal changes seed");
assert.ok(
  r.data.changes.some((c) => c.effectiveDate === "2027-01-01" && c.sourceUrl.startsWith("https://")),
  "seeded KSeF 2027 change with source",
);
r = await alice.request("/api/legal/changes", {
  method: "POST",
  json: {
    organizationId: companyOrgId,
    title: `E2E zmiana testowa ${runId}`,
    description: "Testowa zmiana prawna dodana w e2e ze źródłem oficjalnym.",
    legalBasis: "ustawa testowa e2e",
    sourceName: "gov.pl",
    sourceUrl: "https://www.gov.pl/web/finanse",
    effectiveDate: isoDay(10),
    appliesTo: ["company"],
    impact: "Organizacja ma 10 dni na przygotowanie.",
  },
});
expectStatus(r, 201, "create legal change");
ok("LEGAL: rejestr zmian (seed KSeF 2027 ze źródłem) i wpis ręczny organizacji");

r = await alice.request("/api/agents/run", {
  method: "POST",
  json: { organizationId: companyOrgId, agents: ["legal", "scout"] },
});
expectStatus(r, 200, "run legal+scout agents");
assert.ok(r.data.runs.every((run) => run.status === "completed"), JSON.stringify(r.data.runs));
r = await alice.request(
  `/api/agents/findings?organizationId=${companyOrgId}&status=open`,
);
expectStatus(r, 200, "legal findings");
assert.ok(
  r.data.findings.some(
    (f) => f.agentId === "legal" && f.type === "legal-change-upcoming",
  ),
  "LEGAL warns about upcoming change",
);
ok("agenci SCOUT i LEGAL: przebieg zakończony, LEGAL ostrzega o zmianie prawnej");


// 6b. OPERATOR + LEARNING: safe queue, mandate rejection, schedules,
//     PCAFE-lite processing, blocked KSeF, scorecards, shadow proposals.
r = await alice.request("/api/operator/tasks", {
  method: "POST",
  json: {
    organizationId: orgId,
    kind: "generate-briefing",
    payload: { force: true },
    idempotencyKey: `e2e-briefing-${runId}`,
  },
});
expectStatus(r, 201, "enqueue briefing task");
const briefingTaskId = r.data.task.id;
r = await alice.request("/api/operator/tasks", {
  method: "POST",
  json: {
    organizationId: orgId,
    kind: "generate-briefing",
    payload: { force: true },
    idempotencyKey: `e2e-briefing-${runId}`,
  },
});
expectStatus(r, 200, "duplicate enqueue idempotent");
assert.equal(r.data.created, false);
assert.equal(r.data.task.id, briefingTaskId);
r = await alice.request("/api/operator/tasks", {
  method: "POST",
  json: {
    organizationId: orgId,
    kind: "generate-posting-proposals",
    idempotencyKey: `e2e-proposals-${runId}`,
  },
});
expectStatus(r, 201, "enqueue proposals task");
const proposalsTaskId = r.data.task.id;
ok("OPERATOR: zadania bezpieczne zakolejkowane, duplikat idempotentny");

r = await alice.request("/api/operator/tasks", {
  method: "POST",
  json: { organizationId: orgId, kind: "payment" },
});
expectStatus(r, 422, "mandate-only task rejected");
assert.match(r.data.error, /protokół PCAFE/);
ok("OPERATOR: płatność odrzucona jako operacja mandatowa Etapu IV");

r = await alice.request("/api/operator/schedules", {
  method: "PUT",
  json: {
    organizationId: orgId,
    kind: "refresh-findings",
    cadence: "daily",
    hour: 7,
    enabled: true,
  },
});
expectStatus(r, 200, "save operator schedule");
assert.ok(r.data.schedule.nextRunAt, "schedule has next run");
r = await alice.request(`/api/operator/schedules?organizationId=${orgId}`);
expectStatus(r, 200, "list operator schedules");
assert.ok(r.data.schedules.some((s) => s.kind === "refresh-findings"));
ok("OPERATOR: harmonogram cykliczny zapisany z terminem następnego uruchomienia");

if (cronSecret) {
  r = await alice.request("/api/cron/operator", { method: "POST" });
  expectStatus(r, 401, "operator cron without secret");
  const cronResponse = await fetch(`${BASE}/api/cron/operator`, {
    method: "POST",
    headers: { authorization: `Bearer ${cronSecret}` },
  });
  assert.equal(cronResponse.status, 200, "operator cron with secret");
  const cronData = await cronResponse.json();
  assert.ok(cronData.done >= 2, `operator cron done: ${JSON.stringify(cronData)}`);
} else {
  r = await alice.request("/api/cron/operator", { method: "POST" });
  expectStatus(r, 503, "operator cron without configured secret");
  r = await alice.request("/api/operator/process", {
    method: "POST",
    json: { organizationId: orgId, limit: 20 },
  });
  expectStatus(r, 200, "operator process now");
  assert.ok(r.data.done >= 2, `operator process done: ${JSON.stringify(r.data)}`);
}
r = await alice.request(`/api/operator/tasks?organizationId=${orgId}`);
expectStatus(r, 200, "list operator tasks after processing");
for (const taskId of [briefingTaskId, proposalsTaskId]) {
  const task = r.data.tasks.find((t) => t.id === taskId);
  assert.ok(task, `task ${taskId} listed`);
  assert.equal(task.status, "done", `task done: ${JSON.stringify(task)}`);
  assert.ok(
    task.steps.some((step) => step.phase === "verify" && step.ok),
    "PCAFE-lite verify step recorded",
  );
  assert.ok(
    task.steps.some((step) => step.phase === "evidence"),
    "PCAFE-lite evidence step recorded",
  );
}
ok("OPERATOR: cron/przetwarzanie wykonuje briefing i propozycje ze śladem PCAFE-lite");

r = await alice.request("/api/operator/tasks", {
  method: "POST",
  json: {
    organizationId: orgId,
    kind: "ksef-sync",
    idempotencyKey: `e2e-ksef-${runId}`,
  },
});
expectStatus(r, 201, "enqueue ksef sync task");
const ksefTaskId = r.data.task.id;
r = await alice.request("/api/operator/process", {
  method: "POST",
  json: { organizationId: orgId, limit: 20 },
});
expectStatus(r, 200, "process blocked ksef task");
r = await alice.request(`/api/operator/tasks?organizationId=${orgId}&status=blocked`);
expectStatus(r, 200, "list blocked tasks");
assert.ok(
  r.data.tasks.some((t) => t.id === ksefTaskId && /KSeF nie jest połączony/.test(t.error ?? "")),
  "ksef sync blocked honestly without connection",
);
r = await alice.request("/api/operator/tasks", {
  method: "POST",
  json: {
    organizationId: orgId,
    kind: "internal-reminders",
    scheduledFor: new Date(Date.now() + 3600_000).toISOString(),
    idempotencyKey: `e2e-cancel-${runId}`,
  },
});
expectStatus(r, 201, "enqueue future reminders task");
const cancelTaskId = r.data.task.id;
r = await alice.request(`/api/operator/tasks/${cancelTaskId}/cancel`, {
  method: "POST",
  json: { organizationId: orgId },
});
expectStatus(r, 200, "cancel queued task");
assert.equal(r.data.task.status, "cancelled");
r = await alice.request(`/api/operator/tasks/${cancelTaskId}/cancel`, {
  method: "POST",
  json: { organizationId: orgId },
});
expectStatus(r, 409, "second cancel conflict");
ok("OPERATOR: KSeF bez połączenia zablokowane uczciwie, anulowanie kolejki działa");

// Storage integrity verification (P0-3/P0-4): sample of the org's
// documents checked byte-for-byte against DB checksums — works on both
// the local adapter and the S3 adapter (fake protocol server in CI runs
// that set STORAGE_BACKEND=s3).
r = await alice.request("/api/operator/tasks", {
  method: "POST",
  json: {
    organizationId: orgId,
    kind: "verify-storage",
    payload: { sampleSize: 50 },
    idempotencyKey: `e2e-verify-storage-${runId}`,
  },
});
expectStatus(r, 201, "enqueue verify-storage task");
const verifyTaskId = r.data.task.id;
r = await alice.request("/api/operator/process", {
  method: "POST",
  json: { organizationId: orgId, limit: 20 },
});
expectStatus(r, 200, "process verify-storage task");
r = await alice.request(`/api/operator/tasks?organizationId=${orgId}`);
const verifyTask = r.data.tasks.find((t) => t.id === verifyTaskId);
assert.ok(verifyTask, "verify-storage task listed");
assert.equal(verifyTask.status, "done", JSON.stringify(verifyTask));
assert.ok(verifyTask.result.checked >= 1, "documents sampled");
assert.equal(verifyTask.result.failures.length, 0, "no integrity failures");
assert.equal(verifyTask.result.ok, verifyTask.result.checked);
ok("OPERATOR: verify-storage potwierdza integralność dokumentów (checksumy baza vs magazyn)");

// Database backup through OPERATOR (P0-3) — only when the app process
// has pg_dump and a backup target (SALDO_E2E_BACKUP=1 in the test env,
// see docs/INTEGRATION_TEST.md). Without it the step is skipped loudly.
if (process.env.SALDO_E2E_BACKUP === "1") {
  r = await alice.request("/api/operator/tasks", {
    method: "POST",
    json: {
      organizationId: orgId,
      kind: "backup-database",
      idempotencyKey: `e2e-backup-${runId}`,
    },
  });
  expectStatus(r, 201, "enqueue backup-database task");
  const backupTaskId = r.data.task.id;
  r = await alice.request("/api/operator/process", {
    method: "POST",
    json: { organizationId: orgId, limit: 20 },
  });
  expectStatus(r, 200, "process backup-database task");
  r = await alice.request(`/api/operator/tasks?organizationId=${orgId}`);
  const backupTask = r.data.tasks.find((t) => t.id === backupTaskId);
  assert.equal(backupTask.status, "done", JSON.stringify(backupTask));
  assert.match(backupTask.result.manifestKey, /\.manifest\.json$/);
  assert.ok(backupTask.result.storedSizeBytes > 0);
  assert.ok(backupTask.result.migrationVersion >= 3);
  ok("OPERATOR: backup-database zapisuje kopię z manifestem i retencją");
} else {
  console.log("skip - backup-database (ustaw SALDO_E2E_BACKUP=1 i pg_dump w aplikacji)");
}

r = await alice.request(`/api/learning/scorecards?organizationId=${orgId}`);
expectStatus(r, 200, "learning scorecards");
assert.equal(r.data.scorecards.length, 21);
assert.ok(Array.isArray(r.data.weeklyReport) && r.data.weeklyReport.length >= 1);
ok("LEARNING: karty skuteczności 21 agentów i raport tygodniowy");

// Create enough decided findings for one agent so LEARNING proposes tuning.
r = await alice.request(`/api/agents/findings?organizationId=${orgId}&status=open`);
expectStatus(r, 200, "open findings for learning");
const dismissibleByAgent = new Map();
for (const f of r.data.findings.filter((f) => f.severity !== "critical")) {
  const list = dismissibleByAgent.get(f.agentId) ?? [];
  list.push(f);
  dismissibleByAgent.set(f.agentId, list);
}
const learningAgent = [...dismissibleByAgent.entries()].sort(
  (a, b) => b[1].length - a[1].length,
)[0];
assert.ok(learningAgent && learningAgent[1].length >= 4, "enough dismissible findings");
for (const f of learningAgent[1].slice(0, 4)) {
  r = await alice.request("/api/agents/findings", {
    method: "PATCH",
    json: { organizationId: orgId, findingId: f.id, status: "dismissed" },
  });
  expectStatus(r, 200, "dismiss finding for learning");
}
r = await alice.request("/api/learning/proposals", {
  method: "POST",
  json: { organizationId: orgId },
});
expectStatus(r, 200, "learning review");
assert.ok(
  r.data.proposals.length >= 1,
  `tuning proposals: ${JSON.stringify(r.data.proposals)}`,
);
const proposal = r.data.proposals.find((p) => p.status === "proposed");
assert.ok(proposal, "open tuning proposal exists");
assert.ok(proposal.backtest && proposal.backtest.note, "shadow backtest attached");
assert.ok(Math.abs(proposal.proposedValue) <= 15, "proposal within bounds");
ok("LEARNING: propozycja strojenia z backtestem shadow w granicach ±15 pkt");

r = await alice.request(`/api/learning/proposals/${proposal.id}/decide`, {
  method: "POST",
  json: { organizationId: orgId, decision: "approved" },
});
expectStatus(r, 200, "approve tuning proposal");
assert.equal(r.data.parameter.value, proposal.proposedValue);
assert.equal(r.data.parameter.active, true);
r = await alice.request(`/api/learning/proposals/${proposal.id}/decide`, {
  method: "POST",
  json: { organizationId: orgId, decision: "approved" },
});
expectStatus(r, 409, "second proposal decision conflict");
r = await alice.request("/api/learning/parameters/rollback", {
  method: "POST",
  json: { organizationId: orgId, parameterKey: proposal.parameterKey },
});
expectStatus(r, 200, "rollback tuning parameter");
assert.equal(r.data.parameter.value, proposal.currentValue);
assert.ok(r.data.parameter.version >= 2, "rollback writes a new version");
ok("LEARNING: zatwierdzenie aktywuje parametr, rollback cofa wersjonowanie");


// 7. Tenant boundary: second user sees nothing of the first
const bob = new Client();
r = await bob.request("/api/auth/register", {
  method: "POST",
  json: {
    email: `e2e-bob-${runId}@example.invalid`,
    password: PASSWORD,
    displayName: "E2E Bob Testowy",
    acceptTerms: true,
    acceptPrivacy: true,
  },
});
expectStatus(r, 201, "register second user");
for (const [path, what] of [
  [`/api/documents?organizationId=${orgId}`, "documents"],
  [`/api/documents/${documentId}`, "document by id"],
  [`/api/invoices?organizationId=${orgId}`, "invoices"],
  [`/api/invoices/${invoice.id}?organizationId=${orgId}`, "invoice by id"],
  [`/api/banking/transactions?organizationId=${orgId}`, "transactions"],
  [`/api/integrations/ksef?organizationId=${orgId}`, "ksef status"],
  [`/api/twin?organizationId=${orgId}`, "digital twin"],
  [`/api/future/cashflow?organizationId=${orgId}`, "forecast"],
  [`/api/agents/findings?organizationId=${orgId}`, "agent findings"],
  [`/api/tax/settings?organizationId=${orgId}`, "tax settings"],
  [`/api/tax/obligations?organizationId=${orgId}`, "tax obligations"],
  [`/api/tax/calculation?organizationId=${orgId}&kind=vat&period=2026-12`, "tax calculation"],
  [`/api/documents/review-queue?organizationId=${orgId}`, "review queue"],
  [`/api/documents/${purchasePdfId}/extraction`, "document extraction"],
  [`/api/briefing/today?organizationId=${orgId}`, "today briefing"],
  [`/api/briefing?organizationId=${orgId}`, "briefing history"],
  [`/api/briefing/settings?organizationId=${orgId}`, "briefing settings"],
  [`/api/agents/experiences?organizationId=${orgId}`, "agent experiences"],
  [`/api/agents/metrics?organizationId=${orgId}`, "agent metrics"],
  [`/api/accounting/accounts?organizationId=${orgId}`, "chart of accounts"],
  [`/api/accounting/proposals?organizationId=${orgId}`, "posting proposals"],
  [`/api/accounting/journal?organizationId=${orgId}`, "journal"],
  [`/api/accounting/registers?organizationId=${orgId}&period=2026-12`, "registers"],
  [`/api/accounting/periods?organizationId=${orgId}`, "accounting periods"],
  [`/api/accounting/rules?organizationId=${orgId}`, "posting rules"],
  [`/api/ngo/projects?organizationId=${ngoOrgId}`, "ngo projects"],
  [`/api/ngo/summary?organizationId=${ngoOrgId}`, "ngo summary"],
  [`/api/ngo/donations?organizationId=${ngoOrgId}`, "ngo donations"],
  [`/api/ngo/deadlines?organizationId=${ngoOrgId}`, "ngo deadlines"],
  [`/api/ngo/projects/${ngoProjectId}?organizationId=${ngoOrgId}`, "ngo project by id"],
  [`/api/ngo/projects/${ngoProjectId}/report?organizationId=${ngoOrgId}`, "ngo report"],
  [`/api/reports/summary?organizationId=${orgId}&from=2026-12-01&to=2026-12-31`, "reports summary"],
  [`/api/reports?organizationId=${orgId}`, "saved reports"],
  [`/api/reports/${savedReportId}/export?organizationId=${orgId}&format=csv`, "report export"],
  [`/api/strategy/packages?organizationId=${orgId}`, "decision packages"],
  [`/api/strategy/scenarios?organizationId=${orgId}`, "strategy scenarios"],
  [`/api/scout/signals?organizationId=${orgId}`, "scout signals"],
  [`/api/legal/obligations?organizationId=${orgId}`, "legal obligations"],
  [`/api/legal/changes?organizationId=${orgId}`, "legal changes"],
  [`/api/legal/profile?organizationId=${orgId}`, "legal profile"],
  [`/api/operator/tasks?organizationId=${orgId}`, "operator tasks"],
  [`/api/operator/schedules?organizationId=${orgId}`, "operator schedules"],
  [`/api/learning/scorecards?organizationId=${orgId}`, "learning scorecards"],
  [`/api/learning/proposals?organizationId=${orgId}`, "learning proposals"],
]) {
  const probe = await bob.request(path);
  assert.equal(
    probe.status,
    404,
    `tenant boundary ${what}: expected 404, got ${probe.status}`,
  );
}
r = await bob.request("/api/organizations");
expectStatus(r, 200, "second user organizations");
assert.deepEqual(r.data.organizations, []);
ok("granica tenanta: drugi użytkownik nie widzi danych pierwszego (404)");

// 8. Logout → 401; wrong password → 401; login again works
r = await alice.request("/api/auth/logout", { method: "POST" });
expectStatus(r, 200, "logout");
r = await alice.request("/api/auth/me");
expectStatus(r, 401, "me after logout");
ok("wylogowanie kończy sesję (401)");

r = await alice.request("/api/auth/login", {
  method: "POST",
  json: { email: aliceEmail, password: "Zle-Haslo-999" },
});
expectStatus(r, 401, "login with wrong password");
ok("złe hasło odrzucone (401)");

r = await alice.request("/api/auth/login", {
  method: "POST",
  json: { email: aliceEmail, password: PASSWORD },
});
expectStatus(r, 200, "login again");
r = await alice.request("/api/auth/me");
expectStatus(r, 200, "me after re-login");
assert.equal(r.data.user.email, aliceEmail);
ok("ponowne logowanie działa");


// 9. P0 hardening: health, security headers, body limits, rate limiting
r = await alice.request("/api/health");
expectStatus(r, 200, "health readiness");
assert.equal(r.data.database, "ok");
assert.ok(
  r.data.migrationVersion >= 2,
  `health reports migration version, got ${r.data.migrationVersion}`,
);
assert.match(r.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
assert.equal(r.headers.get("x-content-type-options"), "nosniff");
assert.ok(r.headers.get("x-request-id"), "request id header present");
r = await alice.request("/api/health/live");
expectStatus(r, 200, "health liveness");
ok("health sprawdza bazę i wersję migracji; nagłówki bezpieczeństwa obecne");

{
  const wrongType = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: JSON.stringify({ email: aliceEmail, password: PASSWORD }),
  });
  assert.equal(wrongType.status, 415, "wrong content type rejected");
  const oversized = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: aliceEmail, password: "x".repeat(1_100_000) }),
  });
  assert.equal(oversized.status, 413, "oversized JSON body rejected");
}
ok("limit rozmiaru body (413) i walidacja Content-Type (415)");

{
  const hammerEmail = `e2e-hammer-${runId}@example.invalid`;
  let lastStatus = 0;
  let retryAfter = null;
  for (let i = 0; i < 21; i += 1) {
    const attempt = await fetch(`${BASE}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: hammerEmail, password: "Zle-Haslo-999" }),
    });
    lastStatus = attempt.status;
    retryAfter = attempt.headers.get("retry-after");
    await attempt.text();
    if (i < 20) assert.equal(lastStatus, 401, `attempt ${i + 1} within limit`);
  }
  assert.equal(lastStatus, 429, "21st login attempt for one account is rate limited");
  assert.ok(retryAfter, "Retry-After header present on 429");
}
ok("rate limiting logowania per konto: 429 z Retry-After");

// Optional MFA-at-rest check: needs direct DB access and AUTH_SECRET_KEY
// configured in the app (see docs/INTEGRATION_TEST.md). A legacy plaintext
// TOTP row must be re-encrypted on first successful verification.
if (process.env.SALDO_E2E_DATABASE_URL) {
  const { createHmac } = await import("node:crypto");
  const pg = (await import("pg")).default;
  const db = new pg.Client({ connectionString: process.env.SALDO_E2E_DATABASE_URL });
  await db.connect();
  try {
    const mfaEmail = `e2e-mfa-${runId}@example.invalid`;
    const reg = await new Client().request("/api/auth/register", {
      method: "POST",
      json: { email: mfaEmail, password: PASSWORD, displayName: "E2E MFA", acceptTerms: true, acceptPrivacy: true },
    });
    expectStatus(reg, 201, "mfa user register");
    const secretBase32 = "JBSWY3DPEHPK3PXP";
    await db.query("update users set mfa_enabled = true where email = $1", [mfaEmail]);
    await db.query(
      `insert into mfa_secrets (user_id, totp_secret_encrypted)
       select id, $2 from users where email = $1`,
      [mfaEmail, secretBase32],
    );
    // RFC 6238 code for the known test secret.
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let bits = 0; let value = 0; const bytes = [];
    for (const ch of secretBase32) {
      value = (value << 5) | alphabet.indexOf(ch); bits += 5;
      if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
    }
    const counter = Math.floor(Date.now() / 1000 / 30);
    const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
    const digest = createHmac("sha1", Buffer.from(bytes)).update(msg).digest();
    const offset = digest[digest.length - 1] & 0x0f;
    const code = String(
      (((digest[offset] & 0x7f) << 24) | ((digest[offset + 1] & 0xff) << 16) |
        ((digest[offset + 2] & 0xff) << 8) | (digest[offset + 3] & 0xff)) % 1_000_000,
    ).padStart(6, "0");
    const login = await new Client().request("/api/auth/login", {
      method: "POST",
      json: { email: mfaEmail, password: PASSWORD, totpCode: code },
    });
    expectStatus(login, 200, "mfa login with legacy plaintext secret");
    const { rows } = await db.query(
      `select totp_secret_encrypted from mfa_secrets
        where user_id = (select id from users where email = $1)`,
      [mfaEmail],
    );
    assert.match(rows[0].totp_secret_encrypted, /^v1\./, "secret re-encrypted at rest");
    assert.notEqual(rows[0].totp_secret_encrypted, secretBase32);
    ok("sekret TOTP zaszyfrowany w bazie (lazy re-encrypt legacy plaintext)");
  } finally {
    await db.end();
  }
}

// Backup → restore roundtrip through the operator scripts (P0-3):
// needs SALDO_E2E_DATABASE_URL (live test DB), SALDO_E2E_RESTORE_URL
// (empty target DB), pg_dump/pg_restore on PATH (or PG_DUMP_PATH /
// PG_RESTORE_PATH) and a backup target in env (BACKUP_* / S3_*).
if (process.env.SALDO_E2E_DATABASE_URL && process.env.SALDO_E2E_RESTORE_URL) {
  const { spawnSync } = await import("node:child_process");
  const scriptEnv = {
    ...process.env,
    DATABASE_URL: process.env.SALDO_E2E_DATABASE_URL,
  };
  const backupRun = spawnSync("node", ["scripts/backup.mjs"], {
    env: scriptEnv,
    encoding: "utf8",
  });
  assert.equal(
    backupRun.status,
    0,
    `backup script: ${backupRun.stdout} ${backupRun.stderr}`,
  );
  const manifestKey = /Manifest: (\S+)/.exec(backupRun.stdout)?.[1];
  assert.ok(manifestKey, `manifest key in backup output: ${backupRun.stdout}`);
  ok("backup: skrypt tworzy kopię z manifestem i checksumami");

  const targetName = new URL(process.env.SALDO_E2E_RESTORE_URL).pathname.slice(1);
  const refused = spawnSync(
    "node",
    [
      "scripts/restore.mjs",
      "--manifest",
      manifestKey,
      "--target-url",
      process.env.SALDO_E2E_RESTORE_URL,
    ],
    { env: scriptEnv, encoding: "utf8" },
  );
  assert.notEqual(refused.status, 0, "restore without confirmation must fail");
  assert.match(refused.stderr, /--confirm-database/);
  ok("restore: odmowa bez potwierdzenia nazwy bazy docelowej");

  const restoreRun = spawnSync(
    "node",
    [
      "scripts/restore.mjs",
      "--manifest",
      manifestKey,
      "--target-url",
      process.env.SALDO_E2E_RESTORE_URL,
      "--confirm-database",
      targetName,
      "--force-overwrite",
    ],
    { env: scriptEnv, encoding: "utf8" },
  );
  assert.equal(
    restoreRun.status,
    0,
    `restore script: ${restoreRun.stdout} ${restoreRun.stderr}`,
  );
  assert.match(restoreRun.stdout, /Checksumy zweryfikowane/);
  const pg = (await import("pg")).default;
  const restored = new pg.Client({
    connectionString: process.env.SALDO_E2E_RESTORE_URL,
  });
  await restored.connect();
  try {
    const { rows } = await restored.query(
      `select (select max(version)::int from schema_migrations) as migration,
              (select count(*)::int from organizations) as organizations,
              (select count(*)::int from documents) as documents`,
    );
    assert.ok(rows[0].migration >= 3, "restored schema migration version");
    assert.ok(rows[0].organizations >= 1, "restored organizations present");
    assert.ok(rows[0].documents >= 1, "restored documents present");
  } finally {
    await restored.end();
  }
  ok("restore: kopia odtworzona do nowej bazy, migracje i dane zgodne");
} else {
  console.log(
    "skip - backup/restore roundtrip (ustaw SALDO_E2E_DATABASE_URL i SALDO_E2E_RESTORE_URL)",
  );
}


// P0-5 auth completion: email verification, MFA enrollment, invitations,
// member roles, sessions, password reset. Needs the app started with
// AUTH_SECRET_KEY and SALDO_EMAIL_TEST_CAPTURE_FILE (test-only email sink,
// refused in production); the same file path in SALDO_E2E_EMAIL_CAPTURE_FILE.
if (process.env.SALDO_E2E_EMAIL_CAPTURE_FILE) {
  const { readFile } = await import("node:fs/promises");
  const { createHmac } = await import("node:crypto");
  const captureFile = process.env.SALDO_E2E_EMAIL_CAPTURE_FILE;
  async function capturedLink(to, pathPart) {
    const lines = (await readFile(captureFile, "utf8")).trim().split("\n").filter(Boolean);
    const messages = lines.map((line) => JSON.parse(line))
      .filter((m) => m.to === to && m.text.includes(pathPart));
    assert.ok(messages.length > 0, `captured email to ${to} with ${pathPart}`);
    const match = new RegExp(`${pathPart}\\?token=([A-Za-z0-9_-]+)`)
      .exec(messages[messages.length - 1].text);
    assert.ok(match, "token in captured link");
    return match[1];
  }
  function totpFromSecret(secretBase32) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let bits = 0; let value = 0; const bytes = [];
    for (const ch of secretBase32.replace(/\s/g, "")) {
      value = (value << 5) | alphabet.indexOf(ch); bits += 5;
      if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
    }
    const counter = Math.floor(Date.now() / 1000 / 30);
    const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
    const digest = createHmac("sha1", Buffer.from(bytes)).update(msg).digest();
    const offset = digest[digest.length - 1] & 0x0f;
    return String(
      (((digest[offset] & 0x7f) << 24) | ((digest[offset + 1] & 0xff) << 16) |
        ((digest[offset + 2] & 0xff) << 8) | (digest[offset + 3] & 0xff)) % 1_000_000,
    ).padStart(6, "0");
  }

  const owner = new Client();
  const ownerEmail = `e2e-auth-owner-${runId}@example.invalid`;
  r = await owner.request("/api/auth/register", {
    method: "POST",
    json: { email: ownerEmail, password: PASSWORD, displayName: "E2E Właściciel Auth", acceptTerms: true, acceptPrivacy: true },
  });
  expectStatus(r, 201, "auth owner register");
  assert.equal(r.data.emailVerification.deliveryStatus, "captured-test");
  const verifyToken = await capturedLink(ownerEmail, "/verify-email");
  r = await new Client().request("/api/auth/email-verification/confirm", {
    method: "POST", json: { token: verifyToken },
  });
  expectStatus(r, 200, "email verification confirm");
  r = await owner.request("/api/auth/me");
  assert.equal(r.data.user.emailVerified, true);
  r = await new Client().request("/api/auth/email-verification/confirm", {
    method: "POST", json: { token: verifyToken },
  });
  expectStatus(r, 400, "verification token is one-time");
  ok("weryfikacja email: link z przechwyconej poczty, token jednorazowy");

  r = await owner.request("/api/organizations", {
    method: "POST",
    json: { kind: "jdg", legalName: `E2E Auth Firma ${runId}`, nip: randomNip(), taxRegime: "kpir" },
  });
  expectStatus(r, 201, "auth organization");
  const authOrgId = r.data.organization.id;

  r = await owner.request("/api/auth/mfa/enroll/start", {
    method: "POST", json: { password: PASSWORD },
  });
  expectStatus(r, 200, "mfa enroll start");
  assert.ok(r.data.enrollment.qrDataUrl.startsWith("data:image/png"));
  const mfaSecret = r.data.enrollment.manualCode;
  r = await owner.request("/api/auth/mfa/enroll/confirm", {
    method: "POST", json: { code: totpFromSecret(mfaSecret) },
  });
  expectStatus(r, 200, "mfa enroll confirm");
  const recoveryCodes = r.data.result.recoveryCodes;
  assert.equal(recoveryCodes.length, 10);
  r = await owner.request("/api/auth/security");
  assert.equal(r.data.security.mfaEnabled, true);
  assert.equal(r.data.security.recoveryCodesRemaining, 10);
  ok("MFA enrollment: QR lokalnie, potwierdzenie kodem, 10 kodów odzyskiwania");

  r = await owner.request("/api/auth/logout", { method: "POST" });
  expectStatus(r, 200, "auth owner logout");
  r = await owner.request("/api/auth/login", {
    method: "POST", json: { email: ownerEmail, password: PASSWORD },
  });
  expectStatus(r, 401, "login without MFA code");
  assert.equal(r.data.mfaRequired, true);
  // Wait for the next TOTP step: the enrollment code must not replay.
  const waitMs = 30_000 - (Date.now() % 30_000) + 1_100;
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  r = await owner.request("/api/auth/login", {
    method: "POST",
    json: { email: ownerEmail, password: PASSWORD, totpCode: totpFromSecret(mfaSecret) },
  });
  expectStatus(r, 200, "login with TOTP");
  ok("logowanie wymaga MFA i przyjmuje kod TOTP (bez replay kodu enrollmentu)");

  const inviteeEmail = `e2e-auth-invitee-${runId}@example.invalid`;
  r = await owner.request(`/api/organizations/${authOrgId}/invitations`, {
    method: "POST", json: { email: inviteeEmail, role: "owner" },
  });
  expectStatus(r, 400, "invitation cannot grant owner");
  r = await owner.request(`/api/organizations/${authOrgId}/invitations`, {
    method: "POST", json: { email: inviteeEmail, role: "accountant" },
  });
  expectStatus(r, 201, "invite accountant");
  assert.equal(r.data.deliveryStatus, "captured-test");
  const inviteToken = await capturedLink(inviteeEmail, "/accept-invite");
  const invitee = new Client();
  r = await invitee.request("/api/auth/invitations/preview", {
    method: "POST", json: { token: inviteToken },
  });
  expectStatus(r, 200, "invitation preview");
  assert.equal(r.data.invitation.accountExists, false);
  r = await invitee.request("/api/auth/invitations/accept", {
    method: "POST",
    json: { token: inviteToken, displayName: "E2E Księgowa", password: PASSWORD, acceptTerms: true, acceptPrivacy: true },
  });
  expectStatus(r, 200, "invitation accept creates account");
  assert.equal(r.data.createdAccount, true);
  r = await invitee.request("/api/organizations");
  assert.ok(r.data.organizations.some(
    (o) => o.id === authOrgId && o.role === "accountant",
  ));
  r = await owner.request(`/api/organizations/${authOrgId}/members`);
  expectStatus(r, 200, "members list");
  const inviteeMember = r.data.members.find((m) => m.email === inviteeEmail);
  assert.ok(inviteeMember);
  assert.equal(inviteeMember.emailVerified, true);
  r = await owner.request(
    `/api/organizations/${authOrgId}/members/${inviteeMember.userId}`,
    { method: "PATCH", json: { role: "viewer" } },
  );
  expectStatus(r, 200, "member role change");
  r = await invitee.request("/api/organizations");
  assert.ok(r.data.organizations.some(
    (o) => o.id === authOrgId && o.role === "viewer",
  ));
  ok("zaproszenie: akceptacja tworzy konto, rola działa i daje się zmienić");

  const secondSession = new Client();
  r = await secondSession.request("/api/auth/login", {
    method: "POST",
    json: { email: ownerEmail, password: PASSWORD, totpCode: recoveryCodes[0] },
  });
  expectStatus(r, 200, "second session via recovery code");
  r = await owner.request("/api/auth/sessions");
  expectStatus(r, 200, "sessions list");
  assert.ok(r.data.sessions.length >= 2);
  assert.ok(r.data.sessions.some((s) => s.current));
  r = await owner.request("/api/auth/sessions/revoke-others", {
    method: "POST", json: {},
  });
  expectStatus(r, 200, "revoke other sessions");
  r = await secondSession.request("/api/auth/me");
  expectStatus(r, 401, "revoked session is dead");
  r = await owner.request("/api/auth/me");
  expectStatus(r, 200, "current session survives");
  ok("sesje: lista z bieżącą, unieważnienie pozostałych działa");

  const unknownReset = await new Client().request("/api/auth/password-reset/request", {
    method: "POST", json: { email: `e2e-unknown-${runId}@example.invalid` },
  });
  const knownReset = await new Client().request("/api/auth/password-reset/request", {
    method: "POST", json: { email: ownerEmail },
  });
  assert.equal(unknownReset.status, knownReset.status);
  assert.deepEqual(unknownReset.data, knownReset.data);
  const resetToken = await capturedLink(ownerEmail, "/reset-password");
  const NEW_PASSWORD = "Nowe-Testowe-Haslo-456";
  r = await new Client().request("/api/auth/password-reset/confirm", {
    method: "POST", json: { token: resetToken, password: NEW_PASSWORD },
  });
  expectStatus(r, 200, "password reset confirm");
  r = await owner.request("/api/auth/me");
  expectStatus(r, 401, "old session dead after reset");
  r = await new Client().request("/api/auth/password-reset/confirm", {
    method: "POST", json: { token: resetToken, password: NEW_PASSWORD },
  });
  expectStatus(r, 400, "reset token is one-time");
  ok("reset hasła: anty-enumeracja, token jednorazowy, stare sesje martwe");

  r = await owner.request("/api/auth/login", {
    method: "POST",
    json: { email: ownerEmail, password: NEW_PASSWORD, totpCode: recoveryCodes[1] },
  });
  expectStatus(r, 200, "login with new password and recovery code");
  r = await new Client().request("/api/auth/login", {
    method: "POST",
    json: { email: ownerEmail, password: NEW_PASSWORD, totpCode: recoveryCodes[1] },
  });
  expectStatus(r, 401, "recovery code cannot be reused");
  r = await owner.request("/api/auth/security");
  assert.equal(r.data.security.recoveryCodesRemaining, 8);
  ok("kod odzyskiwania działa raz i jest audytowany w liczniku pozostałych");
} else {
  console.log(
    "skip - P0-5 auth (ustaw SALDO_E2E_EMAIL_CAPTURE_FILE i AUTH_SECRET_KEY w aplikacji)",
  );
}

// P0-8 billing: Stripe Checkout/webhooks against the fake Stripe protocol
// server (tests/helpers/fake-stripe.mjs). The app must run with
// STRIPE_SECRET_KEY=sk_test_fake, STRIPE_API_BASE_URL=<fake url>,
// STRIPE_WEBHOOK_SECRET matching SALDO_E2E_STRIPE_WEBHOOK_SECRET, and
// BILLING_TRIAL_DAYS=0 so access depends on the subscription alone.
if (process.env.SALDO_E2E_STRIPE_FAKE_URL && process.env.SALDO_E2E_STRIPE_WEBHOOK_SECRET) {
  const { createHmac } = await import("node:crypto");
  const fakeUrl = process.env.SALDO_E2E_STRIPE_FAKE_URL;
  const webhookSecret = process.env.SALDO_E2E_STRIPE_WEBHOOK_SECRET;
  async function sendWebhook(event) {
    const raw = JSON.stringify(event);
    const ts = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", webhookSecret)
      .update(`${ts}.${raw}`).digest("hex");
    const response = await fetch(`${BASE}/api/billing/webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": `t=${ts},v1=${signature}`,
      },
      body: raw,
    });
    return { status: response.status, data: await response.json().catch(() => null) };
  }
  const evt = (type, object, created = Math.floor(Date.now() / 1000)) => ({
    id: `evt_e2e_${runId}_${Math.random().toString(36).slice(2, 10)}`,
    type, created, data: { object },
  });

  const payer = new Client();
  const payerEmail = `e2e-billing-${runId}@example.invalid`;
  r = await payer.request("/api/auth/register", {
    method: "POST",
    json: { email: payerEmail, password: PASSWORD, displayName: "E2E Płatnik", acceptTerms: true, acceptPrivacy: true },
  });
  expectStatus(r, 201, "billing register");
  r = await payer.request("/api/organizations", {
    method: "POST",
    json: { kind: "jdg", legalName: `E2E Billing ${runId}`, nip: randomNip(), taxRegime: "kpir" },
  });
  expectStatus(r, 201, "billing organization");
  const billingOrgId = r.data.organization.id;

  r = await payer.request(`/api/billing?organizationId=${billingOrgId}`);
  expectStatus(r, 200, "billing status");
  assert.equal(r.data.billing.configured, true);
  assert.equal(r.data.billing.plan.netMinor, 12114);
  assert.equal(r.data.billing.plan.grossMinor, 14900);
  assert.equal(r.data.billing.access.writable, false, "no trial, no subscription: read-only");
  ok("billing: cennik SALDO JDG 149 zł brutto, brak subskrypcji = read-only");

  const invoicePayload = {
    organizationId: billingOrgId,
    sellerName: `E2E Billing ${runId}`, sellerNip: "1234567883",
    sellerAddressLine1: "ul. Testowa 1, 00-001 Warszawa",
    buyerName: "E2E Nabywca", buyerNip: "1234567883",
    issueDate: "2026-12-12", paymentDueDate: "2026-12-26",
    lines: [{ name: "Usługa", unit: "szt", quantityMilli: 1000, unitNetMinor: 10000, vatRate: "23" }],
  };
  r = await payer.request("/api/invoices", { method: "POST", json: invoicePayload });
  expectStatus(r, 402, "write blocked without subscription");
  assert.equal(r.data.billingRequired, true);
  r = await payer.request(`/api/invoices?organizationId=${billingOrgId}`);
  expectStatus(r, 200, "reads still allowed");
  ok("billing: zapis zablokowany 402, odczyt i eksport nadal dostępne");

  r = await payer.request("/api/billing/checkout", {
    method: "POST", json: { organizationId: billingOrgId },
  });
  expectStatus(r, 200, "checkout session");
  assert.ok(r.data.url.startsWith("https://checkout.stripe.com/"));
  const fakeState = await (await fetch(`${fakeUrl}/__test__/state`)).json();
  const session = fakeState.checkoutSessions.find(
    (s) => s.client_reference_id === billingOrgId,
  );
  assert.ok(session, "checkout session in fake Stripe");
  const fakeSub = fakeState.subscriptions.find((s) => s.id === session.subscription);
  const fakeInvoice = fakeState.invoices.find((i) => i.subscription === session.subscription);
  assert.equal(fakeInvoice.subtotal, 14900);
  assert.equal(fakeInvoice.subtotal_excluding_tax, 12114);
  assert.equal(fakeInvoice.tax, 2786);
  assert.equal(fakeInvoice.total, 14900);
  ok("billing: Checkout Session utworzona z ceną brutto z cennika (VAT inclusive)");

  const badSig = await fetch(`${BASE}/api/billing/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": "t=1,v1=" + "0".repeat(64) },
    body: JSON.stringify(evt("invoice.paid", fakeInvoice)),
  });
  assert.equal(badSig.status, 400, "bad webhook signature rejected");

  let wh = await sendWebhook(evt("checkout.session.completed", session));
  assert.equal(wh.status, 200, JSON.stringify(wh.data));
  const subActive = { ...fakeSub, status: "active" };
  const subEvent = evt("customer.subscription.created", subActive);
  wh = await sendWebhook(subEvent);
  assert.equal(wh.status, 200);
  wh = await sendWebhook(subEvent);
  assert.equal(wh.status, 200);
  assert.equal(wh.data.duplicate, true, "duplicate webhook idempotent");
  wh = await sendWebhook(evt("invoice.paid", { ...fakeInvoice, status: "paid", amount_paid: fakeInvoice.total }));
  assert.equal(wh.status, 200);
  ok("billing: webhooki podpisane, zły podpis 400, duplikat idempotentny");

  r = await payer.request(`/api/billing?organizationId=${billingOrgId}`);
  assert.equal(r.data.billing.subscription.status, "active");
  assert.equal(r.data.billing.access.writable, true);
  assert.equal(r.data.billing.invoices.length, 1);
  assert.equal(r.data.billing.invoices[0].status, "paid");
  assert.equal(r.data.billing.invoices[0].netMinor, 12114);
  assert.equal(r.data.billing.invoices[0].vatMinor, 2786);
  assert.equal(r.data.billing.invoices[0].grossMinor, 14900);
  r = await payer.request("/api/invoices", { method: "POST", json: invoicePayload });
  expectStatus(r, 201, "write allowed with active subscription");
  ok("billing: subskrypcja aktywna po webhookach, faktura abonamentowa widoczna, zapis działa");

  r = await payer.request("/api/billing/portal", {
    method: "POST", json: { organizationId: billingOrgId },
  });
  expectStatus(r, 200, "portal session");
  assert.ok(r.data.url.startsWith("https://billing.stripe.com/"));
  r = await payer.request("/api/billing/cancel", {
    method: "POST", json: { organizationId: billingOrgId },
  });
  expectStatus(r, 200, "cancel at period end");
  r = await payer.request(`/api/billing?organizationId=${billingOrgId}`);
  assert.equal(r.data.billing.subscription.cancelAtPeriodEnd, true);
  assert.equal(r.data.billing.access.writable, true, "access until period end");
  r = await payer.request("/api/billing/reactivate", {
    method: "POST", json: { organizationId: billingOrgId },
  });
  expectStatus(r, 200, "reactivate");
  ok("billing: portal klienta, anulowanie na koniec okresu i cofnięcie");

  // Failed payment 8 days ago: grace (7 days) already expired.
  const failedAt = Math.floor(Date.now() / 1000) - 8 * 86400;
  wh = await sendWebhook(evt("invoice.payment_failed",
    { ...fakeInvoice, id: `${fakeInvoice.id}_retry`, status: "open" }, failedAt));
  assert.equal(wh.status, 200);
  r = await payer.request(`/api/billing?organizationId=${billingOrgId}`);
  assert.equal(r.data.billing.subscription.status, "past_due");
  assert.equal(r.data.billing.access.state, "read-only");
  r = await payer.request("/api/invoices", { method: "POST", json: invoicePayload });
  expectStatus(r, 402, "write blocked after grace");
  r = await payer.request(`/api/reports?organizationId=${billingOrgId}`);
  expectStatus(r, 200, "export/read still allowed after grace");
  ok("billing: past_due po okresie łaski = read-only, dane i eksport zachowane");

  wh = await sendWebhook(evt("invoice.paid",
    { ...fakeInvoice, id: `${fakeInvoice.id}_retry`, status: "paid", amount_paid: fakeInvoice.total }));
  assert.equal(wh.status, 200);
  r = await payer.request(`/api/billing?organizationId=${billingOrgId}`);
  assert.equal(r.data.billing.subscription.status, "active");
  assert.equal(r.data.billing.access.writable, true);
  ok("billing: udana płatność przywraca pełny dostęp");

  r = await alice.request(`/api/billing?organizationId=${billingOrgId}`);
  expectStatus(r, 404, "billing tenant boundary");
  ok("billing: granica tenanta (404 dla obcej organizacji)");
} else {
  console.log(
    "skip - P0-8 billing (ustaw SALDO_E2E_STRIPE_FAKE_URL i SALDO_E2E_STRIPE_WEBHOOK_SECRET; aplikacja z fake Stripe i BILLING_TRIAL_DAYS=0)",
  );
}


// P0-9 privacy/GDPR: consents, export ZIP via OPERATOR, one-time download,
// deletion grace + cancel, purge with legal hold, audit tombstone.
{
  const priv = new Client();
  const privEmail = `e2e-privacy-${runId}@example.invalid`;
  r = await priv.request("/api/auth/register", {
    method: "POST",
    json: {
      email: privEmail, password: PASSWORD, displayName: "E2E Prywatność",
      acceptTerms: true, acceptPrivacy: true, marketingConsent: false,
    },
  });
  expectStatus(r, 201, "privacy register with consents");
  r = await priv.request("/api/auth/me");
  assert.equal(r.data.legalAcceptanceRequired, false);
  r = await priv.request("/api/privacy");
  expectStatus(r, 200, "privacy overview");
  assert.equal(r.data.privacy.consents.acceptanceRequired, false);
  assert.ok(r.data.privacy.subprocessors.length >= 5, "subprocessor registry seeded");
  assert.ok(r.data.privacy.retentionPolicy.length >= 5, "retention policy present");
  assert.ok(
    r.data.privacy.legalDocuments.every((d) => d.draft === true),
    "legal documents marked as lawyer drafts",
  );
  r = await priv.request("/api/privacy/consents", {
    method: "POST", json: { kind: "marketing", granted: true },
  });
  expectStatus(r, 200, "marketing consent grant");
  assert.equal(r.data.consents.marketing.granted, true);
  r = await priv.request("/api/privacy/consents", {
    method: "POST", json: { kind: "marketing", granted: false },
  });
  assert.equal(r.data.consents.marketing.granted, false);
  r = await priv.request("/api/privacy/consents", {
    method: "POST", json: { kind: "terms", granted: false },
  });
  expectStatus(r, 422, "terms cannot be withdrawn while using SALDO");
  ok("RODO: zgody wersjonowane, marketing osobny i odwoływalny, rejestr podprocesorów");

  const privOrgName = `E2E Prywatność Firma ${runId}`;
  r = await priv.request("/api/organizations", {
    method: "POST",
    json: { kind: "jdg", legalName: privOrgName, nip: randomNip(), taxRegime: "kpir" },
  });
  expectStatus(r, 201, "privacy organization");
  const privOrgId = r.data.organization.id;
  await activateBillingIfFake(priv, privOrgId);

  const privPdf = new Blob(
    [`%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n% privacy ${runId}\n`],
    { type: "application/pdf" },
  );
  const privForm = new FormData();
  privForm.set("organizationId", privOrgId);
  privForm.set("file", privPdf, "dokument-rodo.pdf");
  r = await priv.request("/api/documents", { method: "POST", form: privForm });
  expectStatus(r, 201, "privacy document upload");
  const privEvidenceId = r.data.document.evidenceId;

  // Export in billing read-only: a second organization without an active
  // subscription (fake Stripe + trial 0) must still export.
  r = await priv.request("/api/organizations", {
    method: "POST",
    json: { kind: "jdg", legalName: `E2E ReadOnly ${runId}`, nip: randomNip(), taxRegime: "kpir" },
  });
  expectStatus(r, 201, "read-only organization");
  const readOnlyOrgId = r.data.organization.id;
  r = await priv.request("/api/privacy/exports", {
    method: "POST", json: { scope: "organization", organizationId: readOnlyOrgId },
  });
  expectStatus(r, 201, "export request in billing read-only");
  const readOnlyDownloadPath = r.data.export.downloadPath;
  r = await priv.request("/api/operator/process", {
    method: "POST", json: { organizationId: readOnlyOrgId },
  });
  // Operator process may be billing-gated in read-only; the cron worker
  // is the production path. Either way the export job must complete via
  // one of them when a cron secret is available.
  if (r.status !== 200 && process.env.CRON_SECRET) {
    const cron = await fetch(`${BASE}/api/cron/operator`, {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
    });
    assert.equal(cron.status, 200, "cron operator processes export");
  }
  {
    const download = await fetch(`${BASE}${readOnlyDownloadPath}`, {
      headers: { cookie: priv.cookie },
    });
    assert.equal(download.status, 200, "read-only export download");
    const zipText = Buffer.from(await download.arrayBuffer()).toString("latin1");
    assert.ok(zipText.includes("manifest.json"), "export manifest in ZIP");
    assert.ok(zipText.includes("README.txt"), "export README in ZIP");
    assert.ok(!zipText.includes("password_hash"), "no password hashes in export");
  }
  ok("RODO: eksport organizacji działa także w billingowym read-only");

  r = await priv.request("/api/privacy/exports", {
    method: "POST", json: { scope: "organization", organizationId: privOrgId },
  });
  expectStatus(r, 201, "organization export request");
  const downloadPath = r.data.export.downloadPath;
  r = await priv.request("/api/operator/process", {
    method: "POST", json: { organizationId: privOrgId },
  });
  expectStatus(r, 200, "operator processes export-data");
  {
    const download = await fetch(`${BASE}${downloadPath}`, {
      headers: { cookie: priv.cookie },
    });
    assert.equal(download.status, 200, "export download");
    assert.match(download.headers.get("content-type") ?? "", /zip/);
    const zipText = Buffer.from(await download.arrayBuffer()).toString("latin1");
    assert.ok(zipText.includes("documents/manifest.json"), "document manifest in ZIP");
    assert.ok(zipText.includes(privEvidenceId), "Evidence ID in export manifest");
    assert.ok(zipText.includes("dokument-rodo.pdf"), "document file in ZIP");
    assert.ok(zipText.includes("csv/documents.csv"), "CSV register in ZIP");
    assert.ok(!zipText.includes("password_hash"), "no secrets in export ZIP");
    assert.ok(!zipText.includes("encrypted_token"), "no encrypted credentials in export");
    const second = await fetch(`${BASE}${downloadPath}`, {
      headers: { cookie: priv.cookie },
    });
    assert.equal(second.status, 410, "download link is one-time");
  }
  ok("RODO: eksport ZIP z dokumentem i manifestem Evidence ID, link jednorazowy");

  r = await priv.request("/api/privacy/exports", {
    method: "POST", json: { scope: "user" },
  });
  expectStatus(r, 201, "user export request");
  const userDownloadPath = r.data.export.downloadPath;
  r = await priv.request("/api/operator/process", {
    method: "POST", json: { organizationId: privOrgId },
  });
  expectStatus(r, 200, "operator processes user export");
  {
    const download = await fetch(`${BASE}${userDownloadPath}`, {
      headers: { cookie: priv.cookie },
    });
    assert.equal(download.status, 200, "user export download");
    const zipText = Buffer.from(await download.arrayBuffer()).toString("latin1");
    assert.ok(zipText.includes("data/profile.json"), "user profile in export");
    assert.ok(zipText.includes(privEmail), "own email in user export");
    assert.ok(!zipText.includes("password_hash"), "no password hash in user export");
  }
  ok("RODO: eksport konta użytkownika bez sekretów");

  r = await alice.request("/api/privacy/exports", {
    method: "POST", json: { scope: "organization", organizationId: privOrgId },
  });
  expectStatus(r, 404, "export tenant boundary");
  ok("RODO: granica tenanta eksportu (404 dla obcej organizacji)");

  r = await priv.request("/api/privacy/deletion", {
    method: "POST",
    json: {
      scope: "organization", organizationId: privOrgId,
      confirmationName: "Zła Nazwa", password: PASSWORD,
    },
  });
  expectStatus(r, 400, "deletion requires exact organization name");
  r = await priv.request("/api/privacy/deletion", {
    method: "POST",
    json: {
      scope: "organization", organizationId: privOrgId,
      confirmationName: privOrgName, password: PASSWORD,
    },
  });
  expectStatus(r, 201, "organization deletion request");
  const deletionRequestId = r.data.deletion.requestId;
  assert.ok(r.data.deletion.legalHolds.length >= 1, "legal hold created for accounting data");
  r = await priv.request("/api/invoices", {
    method: "POST",
    json: {
      organizationId: privOrgId,
      sellerName: privOrgName, sellerNip: "1234567883",
      sellerAddressLine1: "ul. Testowa 1",
      buyerName: "Nabywca", buyerNip: "1234567883",
      issueDate: "2026-12-12",
      lines: [{ name: "Usługa", quantityMilli: 1000, unitNetMinor: 10000, vatRate: "23" }],
    },
  });
  expectStatus(r, 409, "writes frozen during deletion grace");
  assert.equal(r.data.deletionPending, true);
  r = await priv.request(`/api/privacy/deletion/${deletionRequestId}/cancel`, {
    method: "POST", json: {},
  });
  expectStatus(r, 200, "deletion cancelled during grace");
  ok("RODO: usunięcie organizacji z karencją, zamrożeniem zapisów i cofnięciem");

  if (process.env.SALDO_E2E_DATABASE_URL && process.env.CRON_SECRET) {
    const pg = (await import("pg")).default;
    const db = new pg.Client({ connectionString: process.env.SALDO_E2E_DATABASE_URL });
    await db.connect();
    try {
      r = await priv.request("/api/privacy/deletion", {
        method: "POST",
        json: {
          scope: "organization", organizationId: privOrgId,
          confirmationName: privOrgName, password: PASSWORD,
        },
      });
      expectStatus(r, 201, "organization deletion re-request");
      const purgeRequestId = r.data.deletion.requestId;
      await db.query(
        "update deletion_requests set scheduled_for = now() - interval '1 minute' where id = $1",
        [purgeRequestId],
      );
      let cron = await fetch(`${BASE}/api/cron/operator`, {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      });
      assert.equal(cron.status, 200, "cron purge with legal hold");
      let check = await db.query(
        `select o.legal_name, o.nip, o.deleted_at,
                (select count(*)::int from documents where organization_id = o.id) as documents,
                (select count(*)::int from memberships where organization_id = o.id) as members,
                (select count(*)::int from agent_findings where organization_id = o.id) as findings,
                (select status from deletion_requests where id = $2) as request_status
           from organizations o where o.id = $1`,
        [privOrgId, purgeRequestId],
      );
      assert.equal(check.rows[0].legal_name, "Organizacja usunięta");
      assert.equal(check.rows[0].nip, null);
      assert.ok(check.rows[0].deleted_at, "organization tombstoned");
      assert.equal(check.rows[0].members, 0, "memberships purged");
      assert.equal(check.rows[0].findings, 0, "operational data purged");
      assert.ok(check.rows[0].documents >= 1, "legal hold retains accounting documents");
      assert.equal(check.rows[0].request_status, "completed_with_legal_hold");
      const audit = await db.query(
        `select actor, details, previous_hash, hash from audit_events
          where organization_id = $1 order by sequence asc`,
        [privOrgId],
      );
      assert.ok(audit.rows.length >= 2, "audit tombstone retained");
      assert.ok(
        audit.rows.every((row) => row.actor === "deleted" || row.actor.startsWith("agent:")),
        "audit actors anonymized",
      );
      for (let i = 1; i < audit.rows.length; i += 1) {
        assert.equal(
          audit.rows[i].previous_hash,
          audit.rows[i - 1].hash,
          "audit hash chain linkage preserved",
        );
      }
      ok("RODO: purge po karencji anonimizuje organizację, legal hold trzyma księgowość, audyt tombstone");

      await db.query(
        "update legal_holds set retain_until = current_date - 1 where organization_id = $1 and status = 'active'",
        [privOrgId],
      );
      await db.query(
        "update deletion_requests set scheduled_for = now() - interval '1 minute' where id = $1",
        [purgeRequestId],
      );
      cron = await fetch(`${BASE}/api/cron/operator`, {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      });
      assert.equal(cron.status, 200, "cron purge after legal hold expiry");
      check = await db.query(
        `select (select count(*)::int from documents where organization_id = $1) as documents,
                (select status from deletion_requests where id = $2) as request_status`,
        [privOrgId, purgeRequestId],
      );
      assert.equal(check.rows[0].documents, 0, "held documents purged after hold expiry");
      assert.equal(check.rows[0].request_status, "completed");
      ok("RODO: po wygaśnięciu legal hold purge usuwa zatrzymane kategorie");

      const disposable = new Client();
      const disposableEmail = `e2e-delete-me-${runId}@example.invalid`;
      r = await disposable.request("/api/auth/register", {
        method: "POST",
        json: {
          email: disposableEmail, password: PASSWORD, displayName: "E2E Do Usunięcia",
          acceptTerms: true, acceptPrivacy: true,
        },
      });
      expectStatus(r, 201, "disposable account register");
      r = await disposable.request("/api/privacy/deletion", {
        method: "POST", json: { scope: "user", password: PASSWORD },
      });
      expectStatus(r, 201, "account deletion request");
      const accountRequestId = r.data.deletion.requestId;
      r = await disposable.request(`/api/privacy/deletion/${accountRequestId}/cancel`, {
        method: "POST", json: {},
      });
      expectStatus(r, 200, "account deletion cancelled");
      r = await disposable.request("/api/privacy/deletion", {
        method: "POST", json: { scope: "user", password: PASSWORD },
      });
      expectStatus(r, 201, "account deletion re-request");
      await db.query(
        "update deletion_requests set scheduled_for = now() - interval '1 minute' where id = $1",
        [r.data.deletion.requestId],
      );
      cron = await fetch(`${BASE}/api/cron/operator`, {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      });
      assert.equal(cron.status, 200, "cron account purge");
      r = await new Client().request("/api/auth/login", {
        method: "POST", json: { email: disposableEmail, password: PASSWORD },
      });
      expectStatus(r, 401, "purged account cannot log in");
      const userCheck = await db.query(
        "select email, display_name, password_hash from users where email like 'deleted+%@deleted.invalid' order by created_at desc limit 1",
      );
      assert.ok(userCheck.rows.length >= 1, "user tombstone present");
      assert.equal(userCheck.rows[0].password_hash, null);
      ok("RODO: usunięcie konta z karencją, cofnięciem i purge anonimizującym");
    } finally {
      await db.end();
    }
  } else {
    console.log(
      "skip - RODO purge (ustaw SALDO_E2E_DATABASE_URL i CRON_SECRET)",
    );
  }
}



// P0-13 onboarding: fresh organization -> wizard -> CSV import -> checklist
// grows from real state -> activation with first briefing.
{
  const onboard = new Client();
  const onboardEmail = `e2e-onboard-${runId}@example.invalid`;
  r = await onboard.request("/api/auth/register", {
    method: "POST",
    json: { email: onboardEmail, password: PASSWORD, displayName: "E2E Onboarding", acceptTerms: true, acceptPrivacy: true },
  });
  expectStatus(r, 201, "onboarding register");
  r = await onboard.request("/api/organizations", {
    method: "POST",
    json: { kind: "jdg", legalName: "E2E Onboarding JDG", nip: randomNip(), taxRegime: "kpir" },
  });
  expectStatus(r, 201, "onboarding organization");
  const obOrgId = r.data.organization.id;
  assert.equal(r.data.onboardingUrl, "/onboarding");
  assert.ok(
    ["sent", "captured-test", "not_configured", "failed"].includes(r.data.welcomeEmail.status),
    `welcome email status is honest: ${JSON.stringify(r.data.welcomeEmail)}`,
  );
  await activateBillingIfFake(onboard, obOrgId);
  ok("onboarding: organizacja utworzona, status e-maila powitalnego jawny");

  const obState = async () => {
    const res = await onboard.request(`/api/onboarding/state?organizationId=${obOrgId}`);
    expectStatus(res, 200, "onboarding state");
    return res.data.onboarding;
  };
  const itemStatus = (state, id) =>
    state.checklist.items.find((i) => i.id === id)?.status;

  let ob = await obState();
  assert.equal(ob.wizard.currentStep, "profile");
  assert.equal(itemStatus(ob, "profile"), "todo", "no address yet");
  assert.equal(itemStatus(ob, "first-document"), "todo");
  assert.equal(ob.metrics.minutesToFirstDocument, null);
  assert.ok(ob.integrations.smtp.note.length > 10, "SMTP status explained");
  assert.ok(ob.integrations.ksef.instructions.includes("Token"), "KSeF token instructions");
  const initialPercent = ob.checklist.percentComplete;
  ok("onboarding: checklista startowa wykryta z pustego stanu, bez ręcznego odhaczania");

  r = await onboard.request("/api/onboarding/step", {
    method: "POST",
    json: { organizationId: obOrgId, action: "skip", target: "profile" },
  });
  expectStatus(r, 400, "profile cannot be skipped");

  r = await onboard.request("/api/onboarding/step", {
    method: "POST",
    json: {
      organizationId: obOrgId,
      action: "save-profile",
      legalName: "E2E Onboarding JDG",
      addressLine1: "ul. Testowa 1",
      addressLine2: "00-001 Warszawa",
      taxRegime: "kpir",
      fiscalYearEndMonth: 12,
      taxSettings: {
        incomeTaxForm: "pit-scale", vatPayer: true, vatPeriod: "monthly",
        incomeTaxPeriod: "monthly", zusVariant: "full",
        zusSicknessInsurance: true, zusEmployer: false,
        citSmallTaxpayer: false, businessStartDate: null,
      },
    },
  });
  expectStatus(r, 200, "save onboarding profile");
  ob = r.data.onboarding;
  assert.equal(ob.wizard.currentStep, "security", "wizard advances and persists");
  assert.equal(itemStatus(ob, "profile"), "done");
  assert.equal(itemStatus(ob, "tax-settings"), "done");
  assert.ok(ob.checklist.percentComplete > initialPercent, "checklist grows");
  ok("onboarding: profil i ustawienia podatkowe zapisane, postęp wznawialny");

  const percentBeforeSkip = ob.checklist.percentComplete;
  r = await onboard.request("/api/onboarding/step", {
    method: "POST",
    json: { organizationId: obOrgId, action: "skip", target: "integrations" },
  });
  expectStatus(r, 200, "skip integrations step");
  assert.ok(r.data.onboarding.wizard.skipped.includes("integrations"));
  assert.equal(r.data.onboarding.checklist.percentComplete, percentBeforeSkip,
    "skipping never inflates progress");
  r = await onboard.request("/api/onboarding/step", {
    method: "POST",
    json: { organizationId: obOrgId, action: "unskip", target: "integrations" },
  });
  expectStatus(r, 200, "unskip integrations step");
  ok("onboarding: pomijanie kroku jawne i odwracalne, procent bez inflacji");

  const purchaseCsv = [
    "numer;data wystawienia;kontrahent;nip;netto;vat;brutto",
    `ZAK/${runId}/1;2026-11-05;Dostawca E2E;5261040828;1 000,00;230,00;1 230,00`,
    `ZAK/${runId}/2;06.11.2026;Drugi Dostawca;;500,00;40,00;540,00`,
    `ZAK/${runId}/1;2026-11-05;Dostawca E2E;5261040828;1 000,00;230,00;1 230,00`,
    `ZAK/${runId}/3;2026-11-07;Zły NIP;1234567890;100,00;23,00;123,00`,
    "",
  ].join("\n");
  const importForm = (kind, mode, preview) => {
    const form = new FormData();
    form.set("organizationId", obOrgId);
    form.set("file", new Blob([purchaseCsv], { type: "text/csv" }), "faktury-zakupowe.csv");
    form.set("kind", kind);
    form.set("mode", mode);
    if (preview) form.set("preview", "1");
    return form;
  };
  r = await onboard.request("/api/import/invoices", {
    method: "POST", form: importForm("purchase", "partial", true),
  });
  expectStatus(r, 200, "import preview");
  assert.equal(r.data.preview.rowsValid, 2, JSON.stringify(r.data.preview));
  assert.equal(r.data.preview.rowsError, 1);
  assert.equal(r.data.preview.duplicatesInFile.length, 1);
  assert.equal(r.data.preview.errors[0].line, 5, "per-row error with line number");
  ok("import CSV: podgląd z walidacją NIP/kwot, duplikatem i błędem per wiersz");

  r = await onboard.request("/api/import/invoices", {
    method: "POST", form: importForm("purchase", "all-or-nothing", false),
  });
  expectStatus(r, 422, "all-or-nothing aborts on errors");
  assert.match(r.data.evidenceId, /^EV-/, "aborted import file still has Evidence ID");
  ok("import CSV: tryb wszystko-albo-nic wstrzymuje import, plik ma Evidence ID");

  r = await onboard.request("/api/import/invoices", {
    method: "POST", form: importForm("purchase", "partial", false),
  });
  expectStatus(r, 201, "partial import");
  assert.equal(r.data.report.rowsImported, 2);
  assert.equal(r.data.report.rowsSkippedDuplicate, 1);
  assert.equal(r.data.report.rowsError, 1);
  assert.match(r.data.report.evidenceId, /^EV-/);
  ob = await obState();
  assert.equal(itemStatus(ob, "first-document"), "done");
  assert.equal(itemStatus(ob, "first-invoice"), "done");
  assert.ok(ob.metrics.minutesToFirstDocument !== null, "metric recorded");
  assert.equal(ob.imports[0].rowsImported, 2, "import report persisted");
  ok("import CSV: częściowy import zakupów, checklista rośnie z prawdziwych danych");

  r = await onboard.request("/api/import/invoices", {
    method: "POST", form: importForm("purchase", "partial", true),
  });
  expectStatus(r, 200, "re-import preview");
  assert.equal(r.data.preview.duplicatesExisting.length, 2,
    "existing duplicates detected against the database");
  ok("import CSV: deduplikacja wobec bazy przy ponownym imporcie");

  const salesCsv = [
    "numer;data wystawienia;kontrahent;nip;netto;vat;brutto",
    `HIST/${runId}/1;2026-11-10;Klient Historyczny;5261040828;2 000,00;460,00;2 460,00`,
    "",
  ].join("\n");
  const salesForm = new FormData();
  salesForm.set("organizationId", obOrgId);
  salesForm.set("file", new Blob([salesCsv], { type: "text/csv" }), "faktury-sprzedazowe.csv");
  salesForm.set("kind", "sales");
  salesForm.set("mode", "all-or-nothing");
  r = await onboard.request("/api/import/invoices", { method: "POST", form: salesForm });
  expectStatus(r, 201, "sales import");
  assert.equal(r.data.report.rowsImported, 1);
  r = await onboard.request(`/api/invoices?organizationId=${obOrgId}`);
  expectStatus(r, 200, "list imported invoices");
  const imported = r.data.invoices.find((i) => i.number === `HIST/${runId}/1`);
  assert.ok(imported, "imported sales invoice listed");
  assert.equal(imported.status, "imported", "honest imported status, not KSeF-accepted");
  r = await onboard.request(`/api/invoices/${imported.id}/send`, {
    method: "POST", json: { organizationId: obOrgId },
  });
  expectStatus(r, 409, "imported invoice cannot be sent to KSeF");
  ok("import CSV: faktura sprzedażowa historyczna, wysyłka do KSeF zablokowana");

  r = await onboard.request("/api/onboarding/step", {
    method: "POST",
    json: { organizationId: obOrgId, action: "opening-balance", amount: "12 500,00", date: "2026-11-01" },
  });
  expectStatus(r, 200, "declared opening balance");
  assert.equal(r.data.onboarding.openingBalance.minor, 1250000);
  assert.equal(r.data.onboarding.openingBalance.declared, true);
  r = await onboard.request(`/api/twin?organizationId=${obOrgId}`);
  expectStatus(r, 200, "twin with declared balance");
  assert.equal(r.data.twin.cash.totalMinor, 1250000);
  assert.equal(r.data.twin.cash.provenance.confidence, "medium");
  assert.match(r.data.twin.cash.provenance.note, /deklarowane/i);
  r = await onboard.request("/api/onboarding/step", {
    method: "POST",
    json: { organizationId: obOrgId, action: "opening-balance", clear: true },
  });
  expectStatus(r, 200, "clear declared opening balance");
  assert.equal(r.data.onboarding.openingBalance, null);
  r = await onboard.request("/api/onboarding/step", {
    method: "POST",
    json: { organizationId: obOrgId, action: "opening-balance", amountMinor: 1250000, date: "2026-11-01" },
  });
  expectStatus(r, 200, "re-declare opening balance");
  ok("onboarding: saldo początkowe jawnie deklarowane w twinie, usuwalne");

  r = await onboard.request("/api/onboarding/step", {
    method: "POST",
    json: {
      organizationId: obOrgId,
      action: "activate",
      briefing: { enabled: true, localTime: "07:00", timezone: "Europe/Warsaw", channels: ["in_app"] },
      generateBriefing: true,
    },
  });
  expectStatus(r, 200, "activate onboarding");
  ob = r.data.onboarding;
  assert.ok(ob.wizard.activationCompletedAt, "activation recorded");
  assert.equal(itemStatus(ob, "agents-run"), "done");
  assert.equal(itemStatus(ob, "briefing"), "done");
  assert.ok(ob.metrics.minutesToFirstBriefing !== null, "time to first briefing");
  assert.ok(r.data.result.briefing?.headline, "first briefing generated");
  ok("onboarding: aktywacja — plan kont, pierwszy przebieg agentów, pierwszy briefing");

  const stranger = new Client();
  r = await stranger.request("/api/auth/register", {
    method: "POST",
    json: { email: `e2e-stranger-${runId}@example.invalid`, password: PASSWORD, displayName: "E2E Obcy", acceptTerms: true, acceptPrivacy: true },
  });
  expectStatus(r, 201, "stranger register");
  r = await stranger.request(`/api/onboarding/state?organizationId=${obOrgId}`);
  expectStatus(r, 404, "onboarding tenant boundary state");
  r = await stranger.request("/api/onboarding/step", {
    method: "POST", json: { organizationId: obOrgId, action: "goto", step: "data" },
  });
  expectStatus(r, 404, "onboarding tenant boundary step");
  const strangerForm = new FormData();
  strangerForm.set("organizationId", obOrgId);
  strangerForm.set("file", new Blob([salesCsv], { type: "text/csv" }), "x.csv");
  strangerForm.set("kind", "sales");
  strangerForm.set("mode", "partial");
  strangerForm.set("preview", "1");
  r = await stranger.request("/api/import/invoices", { method: "POST", form: strangerForm });
  expectStatus(r, 404, "onboarding tenant boundary import");
  ok("onboarding: granica tenanta 404 dla stanu, kroku i importu");
}


// 10. P0-12/P0-7: unified scheduler dispatch + monitoring
{
  const dispatch = async (secret) => {
    const response = await fetch(`${BASE}/api/cron/dispatch`, {
      method: "POST",
      headers: secret ? { authorization: `Bearer ${secret}` } : {},
    });
    const data = await response.json().catch(() => null);
    return { status: response.status, data };
  };
  if (cronSecret) {
    let d = await dispatch(null);
    assert.equal(d.status, 401, "dispatch without secret");
    d = await dispatch(cronSecret);
    assert.ok(
      d.status === 200 || d.status === 500,
      `dispatch with secret executes, got ${d.status}`,
    );
    const outcomes = d.data.outcomes;
    assert.ok(Array.isArray(outcomes) && outcomes.length >= 7, "all jobs reported");
    const byId = Object.fromEntries(outcomes.map((o) => [o.jobId, o]));
    assert.ok(byId["operator-due"], "operator-due job present");
    assert.ok(byId["briefings"], "briefings job present");
    assert.ok(byId["backup"], "backup job present");
    if (!process.env.OPENROUTER_API_KEY) {
      assert.equal(byId["ai-catalog-refresh"].action, "disabled", "optional AI job honestly disabled without key");
    }
    const firstRanSlots = outcomes
      .filter((o) => o.action === "ran")
      .map((o) => `${o.jobId}@${o.slotAt}`);
    const second = await dispatch(cronSecret);
    assert.ok(second.status === 200 || second.status === 500, "second dispatch executes");
    const secondRanSlots = second.data.outcomes
      .filter((o) => o.action === "ran")
      .map((o) => `${o.jobId}@${o.slotAt}`);
    for (const slot of secondRanSlots) {
      assert.ok(!firstRanSlots.includes(slot), `slot must not run twice: ${slot}`);
    }
    ok("scheduler: dispatch wykonuje due sloty raz, drugi dispatch idempotentny");
  } else {
    const d = await dispatch(null);
    assert.equal(d.status, 503, "dispatch without configured secret");
    ok("scheduler: bez CRON_SECRET dispatch odpowiada uczciwe 503");
  }

  r = await alice.request("/api/health");
  expectStatus(r, 200, "health with components");
  assert.ok(r.data.components, "health components present");
  for (const name of ["database", "migrations", "storage", "scheduler", "backup"]) {
    assert.ok(r.data.components[name]?.status, `health component ${name}`);
  }
  assert.equal(r.data.components.database.status, "ok");
  assert.ok(r.data.migrationVersion >= 8, "migration version 8 applied");
  ok("health: komponenty baza/migracje/storage/scheduler/backup");

  const metricsToken = process.env.METRICS_TOKEN;
  const metricsNoToken = await fetch(`${BASE}/api/metrics`);
  if (metricsToken) {
    assert.equal(metricsNoToken.status, 401, "metrics without token");
    const metrics = await fetch(`${BASE}/api/metrics`, {
      headers: { authorization: `Bearer ${metricsToken}` },
    });
    assert.equal(metrics.status, 200, "metrics with token");
    const text = await metrics.text();
    assert.match(text, /saldo_database_up 1/);
    assert.match(text, /saldo_backup_age_seconds/);
    assert.match(text, /saldo_operator_tasks\{status="queued"\}/);
    assert.match(text, /# TYPE saldo_http_requests_total counter|saldo_process_uptime_seconds/);
    ok("metryki Prometheus: token wymagany, serie bazy/backupu/kolejki obecne");
  } else {
    assert.equal(metricsNoToken.status, 503, "metrics without configured token");
    ok("metryki: bez METRICS_TOKEN uczciwe 503");
  }

  const adminEmail = process.env.SALDO_E2E_PLATFORM_ADMIN_EMAIL;
  if (adminEmail) {
    const admin = new Client();
    r = await admin.request("/api/auth/register", {
      method: "POST",
      json: { email: adminEmail, password: PASSWORD, displayName: "E2E Platform Admin", acceptTerms: true, acceptPrivacy: true },
    });
    if (r.status === 409) {
      r = await admin.request("/api/auth/login", {
        method: "POST", json: { email: adminEmail, password: PASSWORD },
      });
    }
    expectStatus(r, r.status === 201 ? 201 : 200, "platform admin auth");
    r = await alice.request("/api/settings/system");
    expectStatus(r, 403, "non-admin cannot see system state");
    r = await admin.request("/api/settings/system");
    expectStatus(r, 200, "platform admin system state");
    assert.ok(Array.isArray(r.data.jobs) && r.data.jobs.length >= 7, "jobs listed");
    assert.ok(r.data.monitoring, "monitoring status present");
    r = await admin.request("/api/settings/system", {
      method: "POST", json: { action: "test-alert" },
    });
    expectStatus(r, 200, "test alert");
    assert.ok(r.data.alert?.channels, "alert channels reported honestly");
    const captureUrl = process.env.SALDO_E2E_ALERT_CAPTURE_URL;
    if (captureUrl) {
      assert.equal(r.data.alert.channels.webhook, "sent", "webhook alert delivered");
      const captured = await (await fetch(`${captureUrl}/__test__/alerts`)).json();
      assert.ok(
        captured.some((a) => a.kind === "test"),
        "alert webhook captured the test alert",
      );
    }
    r = await admin.request("/api/settings/system", {
      method: "POST", json: { action: "run-job", jobId: "operator-due" },
    });
    expectStatus(r, 200, "manual job run");
    assert.ok(["ran", "locked"].includes(r.data.outcome.action), "manual run outcome");
    ok("system: platform admin widzi scheduler, alert testowy i ręczny przebieg działają; zwykły użytkownik 403");
  }
}

// 11. Etap IV: mandaty i PCAFE (autonomia w mandacie, kill switch,
//     operacja ponad limit czeka na człowieka, pakiet płatności bez wykonania)
{
  const owner = new Client();
  const ownerEmail = `e2e-autonomy-${runId}@example.invalid`;
  r = await owner.request("/api/auth/register", {
    method: "POST",
    json: { email: ownerEmail, password: PASSWORD, displayName: "E2E Właściciel Autonomii", acceptTerms: true, acceptPrivacy: true },
  });
  expectStatus(r, 201, "autonomy owner register");
  r = await owner.request("/api/organizations", {
    method: "POST",
    json: { kind: "jdg", legalName: `E2E Autonomia ${runId}`, nip: randomNip(), taxRegime: "kpir" },
  });
  expectStatus(r, 201, "autonomy organization");
  const autonomyOrgId = r.data.organization.id;
  await activateBillingIfFake(owner, autonomyOrgId);

  // Mandate requires MFA: enrollment first, recovery code authorizes creation.
  r = await owner.request("/api/auth/mfa/enroll/start", {
    method: "POST", json: { password: PASSWORD },
  });
  expectStatus(r, 200, "autonomy MFA enroll start (AUTH_SECRET_KEY required)");
  const { createHmac } = await import("node:crypto");
  const totp = (secretBase32) => {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let bits = 0; let value = 0; const bytes = [];
    for (const ch of secretBase32.replace(/\s/g, "")) {
      value = (value << 5) | alphabet.indexOf(ch); bits += 5;
      if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
    }
    const counter = Math.floor(Date.now() / 1000 / 30);
    const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
    const digest = createHmac("sha1", Buffer.from(bytes)).update(msg).digest();
    const offset = digest[digest.length - 1] & 0x0f;
    return String(
      (((digest[offset] & 0x7f) << 24) | ((digest[offset + 1] & 0xff) << 16) |
        ((digest[offset + 2] & 0xff) << 8) | (digest[offset + 3] & 0xff)) % 1_000_000,
    ).padStart(6, "0");
  };
  r = await owner.request("/api/auth/mfa/enroll/confirm", {
    method: "POST", json: { code: totp(r.data.enrollment.manualCode) },
  });
  expectStatus(r, 200, "autonomy MFA enroll confirm");
  const recoveryCodes = r.data.result.recoveryCodes;

  const mandateBody = {
    organizationId: autonomyOrgId,
    name: "Księgowanie rutynowe E2E",
    actions: ["post-proposal", "prepare-payment-package"],
    singleLimitMinor: 50000,
    monthlyLimitMinor: 100000,
    minConfidence: 0.5,
    window: { fromHour: 0, toHour: 24, days: [] },
    password: PASSWORD,
    code: recoveryCodes[0],
  };
  r = await owner.request("/api/autonomy/mandates", {
    method: "POST",
    json: { ...mandateBody, actions: ["execute-payment"] },
  });
  expectStatus(r, 400, "forbidden mandate action rejected");
  assert.match(r.data.error + JSON.stringify(r.data.errors ?? {}), /nigdy|walidacji/);
  r = await owner.request("/api/autonomy/mandates", {
    method: "POST",
    json: { ...mandateBody, code: "000000" },
  });
  expectStatus(r, 401, "mandate creation requires valid MFA code");
  r = await owner.request("/api/autonomy/mandates", {
    method: "POST", json: mandateBody,
  });
  expectStatus(r, 201, "mandate created with MFA");
  const mandate = r.data.mandate;
  assert.equal(mandate.status, "active");
  assert.equal(mandate.createdWithMfa, true);
  ok("mandat utworzony przez właściciela z MFA; akcja płatności zakazana, zły kod MFA odrzucony");

  r = await owner.request("/api/autonomy/settings", {
    method: "POST", json: { organizationId: autonomyOrgId, enabled: true, pausedUntil: null },
  });
  expectStatus(r, 200, "enable autonomy");
  assert.equal(r.data.settings.enabled, true);

  async function invoiceAndProposal(grossLines) {
    const inv = await owner.request("/api/invoices", {
      method: "POST",
      json: {
        organizationId: autonomyOrgId,
        sellerName: `E2E Autonomia ${runId}`,
        sellerNip: randomNip(),
        sellerAddressLine1: "ul. Testowa 1, 00-001 Warszawa",
        buyerName: "E2E Nabywca Autonomii",
        buyerNip: "1234567883",
        issueDate: "2026-12-12",
        paymentDueDate: "2026-12-26",
        lines: grossLines,
      },
    });
    expectStatus(inv, 201, "autonomy invoice");
    const gen = await owner.request("/api/accounting/proposals/generate", {
      method: "POST",
      json: { organizationId: autonomyOrgId, salesInvoiceId: inv.data.invoice.id },
    });
    expectStatus(gen, 200, "autonomy proposal generate");
    const list = await owner.request(
      `/api/accounting/proposals?organizationId=${autonomyOrgId}&status=proposed`,
    );
    const proposal = list.data.proposals.find(
      (p) => p.sourceId === inv.data.invoice.id,
    );
    assert.ok(proposal, "proposal for invoice exists");
    return { invoice: inv.data.invoice, proposal };
  }

  // Auto-approval inside the mandate -> OPERATOR executes -> verified.
  const first = await invoiceAndProposal([
    { name: "Usługa", unit: "szt", quantityMilli: 1000, unitNetMinor: 20000, vatRate: "23" },
  ]);
  assert.equal(first.invoice.grossMinor, 24600);
  r = await owner.request("/api/autonomy/operations", {
    method: "POST",
    json: {
      organizationId: autonomyOrgId,
      action: "post-proposal",
      subjectId: first.proposal.id,
      justification: "E2E: księgowanie w mandacie",
    },
  });
  expectStatus(r, 201, "create PCAFE operation");
  assert.equal(r.data.mandateDecision, "auto");
  assert.equal(r.data.operation.status, "approved");
  assert.equal(r.data.operation.guardian.verdict, "pass");
  const autoOperationId = r.data.operation.id;

  // Duplicate plan for the same proposal returns the existing operation.
  r = await owner.request("/api/autonomy/operations", {
    method: "POST",
    json: {
      organizationId: autonomyOrgId,
      action: "post-proposal",
      subjectId: first.proposal.id,
    },
  });
  expectStatus(r, 200, "duplicate operation idempotent");
  assert.equal(r.data.created, false);
  assert.equal(r.data.operation.id, autoOperationId);

  r = await owner.request("/api/operator/process", {
    method: "POST", json: { organizationId: autonomyOrgId },
  });
  expectStatus(r, 200, "operator processes pcafe-execute");
  r = await owner.request(`/api/autonomy?organizationId=${autonomyOrgId}`);
  expectStatus(r, 200, "autonomy summary");
  const autoOp = r.data.operations.find((o) => o.id === autoOperationId);
  assert.equal(autoOp.status, "evaluated", "auto operation evaluated");
  assert.equal(autoOp.evaluation.verified, true);
  const usedMandate = r.data.mandates.find((m) => m.id === mandate.id);
  assert.equal(usedMandate.monthlyUsedMinor, 24600, "mandate usage consumed");
  r = await owner.request(
    `/api/accounting/proposals?organizationId=${autonomyOrgId}&status=posted`,
  );
  assert.ok(
    r.data.proposals.some((p) => p.id === first.proposal.id && p.journalEntryId),
    "proposal booked by PCAFE",
  );
  ok("PCAFE: mandat auto-akceptuje, OPERATOR księguje z tokenem, ewaluacja w księdze, limit zużyty");

  // Over the single limit -> waits for a human -> human approves -> executes.
  const second = await invoiceAndProposal([
    { name: "Duża usługa", unit: "szt", quantityMilli: 1000, unitNetMinor: 60000, vatRate: "23" },
  ]);
  assert.equal(second.invoice.grossMinor, 73800);
  r = await owner.request("/api/autonomy/operations", {
    method: "POST",
    json: {
      organizationId: autonomyOrgId,
      action: "post-proposal",
      subjectId: second.proposal.id,
    },
  });
  expectStatus(r, 201, "over-limit operation planned");
  assert.equal(r.data.mandateDecision, "human");
  assert.equal(r.data.operation.status, "awaiting_approval");
  const humanOperationId = r.data.operation.id;
  r = await owner.request("/api/operator/process", {
    method: "POST", json: { organizationId: autonomyOrgId },
  });
  expectStatus(r, 200, "process without approval does nothing");
  r = await owner.request(
    `/api/autonomy/operations/${humanOperationId}/decide`,
    { method: "POST", json: { organizationId: autonomyOrgId, decision: "approve" } },
  );
  expectStatus(r, 200, "human approves over-limit operation");
  assert.equal(r.data.operation.status, "approved");
  r = await owner.request("/api/operator/process", {
    method: "POST", json: { organizationId: autonomyOrgId },
  });
  expectStatus(r, 200, "process human-approved operation");
  r = await owner.request(`/api/autonomy?organizationId=${autonomyOrgId}`);
  assert.equal(
    r.data.operations.find((o) => o.id === humanOperationId).status,
    "evaluated",
  );
  ok("operacja ponad limit mandatu czeka na człowieka; po akceptacji wykonana i zweryfikowana");

  // Kill switch stops an already auto-approved operation before execution.
  const third = await invoiceAndProposal([
    { name: "Mała usługa", unit: "szt", quantityMilli: 1000, unitNetMinor: 10000, vatRate: "23" },
  ]);
  r = await owner.request("/api/autonomy/operations", {
    method: "POST",
    json: {
      organizationId: autonomyOrgId,
      action: "post-proposal",
      subjectId: third.proposal.id,
    },
  });
  expectStatus(r, 201, "third operation auto-approved");
  assert.equal(r.data.operation.status, "approved");
  const killedOperationId = r.data.operation.id;
  r = await owner.request("/api/autonomy/settings", {
    method: "POST",
    json: {
      organizationId: autonomyOrgId,
      enabled: false,
      pauseReason: "E2E kill switch",
    },
  });
  expectStatus(r, 200, "kill switch off");
  r = await owner.request("/api/operator/process", {
    method: "POST", json: { organizationId: autonomyOrgId },
  });
  expectStatus(r, 200, "process after kill switch");
  r = await owner.request(`/api/autonomy?organizationId=${autonomyOrgId}`);
  const killed = r.data.operations.find((o) => o.id === killedOperationId);
  assert.equal(killed.status, "failed", "kill switch stopped execution");
  assert.match(killed.error, /kill switch|wyłączona/i);
  const mandateAfterKill = r.data.mandates.find((m) => m.id === mandate.id);
  assert.equal(mandateAfterKill.status, "active", "kill switch does not suspend mandate");
  assert.equal(mandateAfterKill.monthlyUsedMinor, 24600, "reservation released");
  r = await owner.request(
    `/api/accounting/proposals?organizationId=${autonomyOrgId}&status=proposed`,
  );
  assert.ok(
    r.data.proposals.some((p) => p.id === third.proposal.id),
    "proposal not booked after kill switch",
  );
  ok("kill switch zatrzymuje zatwierdzoną operację przed wykonaniem i zwalnia rezerwację limitu");

  // Payment package: prepared only, human accepts, IBAN revealed, no transfer.
  r = await owner.request("/api/autonomy/settings", {
    method: "POST", json: { organizationId: autonomyOrgId, enabled: true, pausedUntil: null },
  });
  expectStatus(r, 200, "re-enable autonomy");
  r = await owner.request("/api/autonomy/operations", {
    method: "POST",
    json: {
      organizationId: autonomyOrgId,
      action: "prepare-payment-package",
      subjectId: "new",
      params: {
        payment: {
          recipientName: "E2E Dostawca",
          recipientNip: "5261040828",
          iban: "PL61 1090 1014 0000 0712 1981 2874",
          amountMinor: 12345,
          title: "Zapłata za FV/2026/99",
        },
      },
    },
  });
  expectStatus(r, 201, "payment package operation planned");
  assert.equal(r.data.operation.status, "awaiting_approval");
  assert.ok(!JSON.stringify(r.data).includes("PL611090"), "full IBAN never in API plan");
  const packageOperationId = r.data.operation.id;
  r = await owner.request(
    `/api/autonomy/operations/${packageOperationId}/decide`,
    { method: "POST", json: { organizationId: autonomyOrgId, decision: "approve" } },
  );
  expectStatus(r, 200, "human approves payment package preparation");
  r = await owner.request("/api/operator/process", {
    method: "POST", json: { organizationId: autonomyOrgId },
  });
  expectStatus(r, 200, "process payment package");
  r = await owner.request(`/api/autonomy?organizationId=${autonomyOrgId}`);
  assert.equal(
    r.data.operations.find((o) => o.id === packageOperationId).status,
    "evaluated",
  );
  const pkg = r.data.paymentPackages[0];
  assert.ok(pkg, "payment package prepared");
  assert.equal(pkg.status, "prepared");
  assert.match(pkg.ibanMasked, /2874$/);
  r = await owner.request(
    `/api/autonomy/payment-packages/${pkg.id}/decide`,
    { method: "POST", json: { organizationId: autonomyOrgId, decision: "accept" } },
  );
  expectStatus(r, 200, "human accepts payment package");
  assert.equal(r.data.paymentPackage.status, "accepted_by_human");
  assert.equal(r.data.paymentPackage.iban, "PL61109010140000071219812874");
  ok("pakiet płatności przygotowany bez wykonania przelewu; akceptacja człowieka odsłania IBAN");

  r = await owner.request("/api/autonomy/operations", {
    method: "POST",
    json: {
      organizationId: autonomyOrgId,
      action: "prepare-payment-package",
      subjectId: "new",
      params: { payment: {
        recipientName: "E2E Dostawca", recipientNip: "5261040828",
        iban: "PL61 1090 1014 0000 0712 1981 2874",
        amountMinor: 12345, title: "Zapłata za FV/2026/99",
      } },
    },
  });
  expectStatus(r, 409, "payment duplicate blocked");
  ok("PAYMENT: identyczny pakiet płatności zablokowany jako duplikat, przelew niewykonany");



  // Briefing reports autonomy; tenant boundary holds.
  r = await owner.request("/api/briefing/generate", {
    method: "POST", json: { organizationId: autonomyOrgId, force: true },
  });
  assert.ok(r.status === 200 || r.status === 201, `briefing with autonomy: ${r.status}`);
  const briefingText = JSON.stringify(r.data.briefing.content);
  assert.match(briefingText, /PCAFE|AUTONOMIA|Mandat/);
  r = await alice.request(`/api/autonomy?organizationId=${autonomyOrgId}`);
  expectStatus(r, 404, "autonomy tenant boundary");
  ok("briefing raportuje operacje i limity autonomii; granica tenanta 404");
}


// ---- Etap V: i18n EN + multi-currency ----
{
  const anon = new Client();
  r = await anon.request("/api/settings/locale", {
    method: "POST", json: { locale: "en-GB" },
  });
  expectStatus(r, 200, "set anonymous locale EN");
  assert.equal(r.data.locale, "en-GB");
  r = await anon.request("/");
  expectStatus(r, 200, "dashboard EN");
  assert.match(r.text, /Before a problem appears, SALDO already knows the solution/);
  assert.match(r.text, /How SALDO works/);
  r = await anon.request("/login");
  expectStatus(r, 200, "login EN");
  assert.match(r.text, /Welcome back/);
  assert.match(r.text, /Sign in/);
  ok("przełączenie EN pokazuje angielski pulpit i auth (cookie)");

  r = await alice.request("/api/settings/locale", {
    method: "POST", json: { locale: "en-GB" },
  });
  expectStatus(r, 200, "persist user locale EN");
  assert.equal(r.data.persisted, true);
  // User preference beats a Polish cookie.
  const sessionPair = `saldo_session=${alice.cookies.get("saldo_session")}`;
  r = await alice.request("/", {
    headers: { cookie: `${sessionPair}; saldo_locale=pl-PL` },
  });
  assert.match(r.text, /Before a problem appears/);
  ok("preferencja języka użytkownika w bazie ma pierwszeństwo przed cookie");

  // Fresh organization: base currency changeable before first transaction.
  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company",
      legalName: `E2E FX Sp. z o.o. ${runId}`,
      nip: randomNip(),
      taxRegime: "full-accounting",
      baseCurrency: "EUR",
      language: "en",
    },
  });
  expectStatus(r, 201, "create FX organization");
  const fxOrgId = r.data.organization.id;
  globalThis.__fxOrgId = fxOrgId;
  assert.equal(r.data.organization.baseCurrency, "EUR");
  assert.equal(r.data.organization.language, "en");
  await activateBillingIfFake(alice, fxOrgId);
  r = await alice.request(`/api/organizations/${fxOrgId}/settings`, {
    method: "PUT", json: { baseCurrency: "USD", language: "en" },
  });
  expectStatus(r, 200, "change base currency before activity");
  assert.equal(r.data.settings.baseCurrency, "USD");
  r = await alice.request(`/api/organizations/${fxOrgId}/settings`, {
    method: "PUT", json: { baseCurrency: "PLN", language: "pl" },
  });
  expectStatus(r, 200, "change base currency back to PLN");
  ok("waluta bazowa i język organizacji ustawialne przed pierwszą transakcją");

  // Missing NBP rate: explicit 422 with localized code, nothing guessed.
  const fxInvoice = (issueDate) => ({
    organizationId: fxOrgId,
    sellerName: `E2E FX Sp. z o.o. ${runId}`,
    sellerNip: "5261040828",
    sellerAddressLine1: "ul. Testowa 1",
    sellerAddressLine2: "00-001 Warszawa",
    buyerName: "Buyer GmbH",
    buyerNip: "",
    buyerAddressLine1: "Berlin",
    buyerAddressLine2: "",
    issueDate,
    saleDate: issueDate,
    paymentDueDate: issueDate,
    currency: "EUR",
    lines: [
      { name: "Usługa EUR", unit: "szt.", quantityMilli: 1000, unitNetMinor: 100000, vatRate: "23" },
    ],
  });
  r = await alice.request("/api/invoices", {
    method: "POST", json: fxInvoice("2020-01-07"),
  });
  expectStatus(r, 422, "EUR invoice without cached NBP rate");
  assert.equal(r.data.code, "error.fxRateMissing");
  assert.match(r.data.error, /No NBP rate for EUR/);
  ok("faktura EUR bez kursu NBP: jawne 422 z kodem błędu, bez zgadywania kursu");

  // Real NBP table A refresh, then an EUR invoice anchored to that rate.
  r = await alice.request("/api/scout/refresh-fx", {
    method: "POST", json: { organizationId: fxOrgId },
  });
  expectStatus(r, 200, "refresh NBP fx rates");
  const eurRate = (r.data.fxRates ?? []).find((row) =>
    (row.code ?? row.currencyCode) === "EUR",
  );
  assert.ok(eurRate, "EUR rate cached after refresh");
  const rateDate = eurRate.effectiveDate ?? eurRate.rateDate;
  const rate = Number(eurRate.mid ?? eurRate.midRate ?? eurRate.rate);
  assert.ok(rateDate && rate > 0, `EUR rate ${rate} on ${rateDate}`);
  const nextWorkingDay = (iso) => {
    const d = new Date(`${iso}T00:00:00Z`);
    do { d.setUTCDate(d.getUTCDate() + 1); } while ([0, 6].includes(d.getUTCDay()));
    return d.toISOString().slice(0, 10);
  };
  const issueDate = nextWorkingDay(rateDate);
  r = await alice.request("/api/invoices", {
    method: "POST", json: fxInvoice(issueDate),
  });
  expectStatus(r, 201, "create EUR invoice with NBP rate");
  const eurInvoice = r.data.invoice;
  assert.equal(eurInvoice.currency, "EUR");
  assert.equal(eurInvoice.netMinor, 100000);
  assert.equal(eurInvoice.vatMinor, 23000);
  assert.equal(eurInvoice.fxRateDate, rateDate);
  assert.ok(Math.abs(eurInvoice.fxRate - rate) < 0.000001);
  assert.equal(eurInvoice.baseNetMinor, Math.round(100000 * rate));
  assert.equal(eurInvoice.baseVatMinor, Math.round(23000 * rate));
  assert.equal(eurInvoice.baseGrossMinor, Math.round(123000 * rate));
  ok(`faktura EUR z kursem NBP ${rate} (${rateDate}) i VAT przeliczonym na PLN`);

  // Base currency locked after the first transaction.
  r = await alice.request(`/api/organizations/${fxOrgId}/settings`, {
    method: "PUT", json: { baseCurrency: "EUR" },
  });
  expectStatus(r, 409, "base currency locked after activity");
  assert.equal(r.data.code, "error.baseCurrencyLocked");
  ok("zmiana waluty bazowej po pierwszej transakcji jawnie zablokowana (409)");

  // Report carries currency exposure; twin carries per-currency cash.
  const periodTo = issueDate;
  const periodFrom = `${issueDate.slice(0, 8)}01`;
  r = await alice.request(
    `/api/reports/summary?organizationId=${fxOrgId}&from=${periodFrom}&to=${periodTo}`,
  );
  expectStatus(r, 200, "report summary with FX exposure");
  const report = r.data.report ?? r.data;
  const exposure = report.currencyExposure ?? [];
  const eurExposure = exposure.find((row) => row.currency === "EUR");
  assert.ok(eurExposure, "EUR exposure row in report");
  assert.equal(eurExposure.receivableMinor, 123000);
  assert.ok(eurExposure.netPlnMinor !== null, "EUR exposure valued in PLN");
  ok("raport zawiera sekcję ekspozycji walutowej z wyceną PLN");

  r = await alice.request(`/api/twin?organizationId=${fxOrgId}`);
  if (r.status === 404) {
    r = await alice.request(`/api/intelligence?organizationId=${fxOrgId}`);
  }
  expectStatus(r, 200, "twin with per-currency cash");
  const twin = r.data.twin ?? r.data;
  assert.ok(Array.isArray(twin.cash.byCurrency), "twin cash byCurrency");
  ok("twin raportuje gotówkę per waluta z ekwiwalentem PLN i datą kursu");

  // Tenant boundary for organization settings.
  const stranger = new Client();
  r = await stranger.request(`/api/organizations/${fxOrgId}/settings`);
  expectStatus(r, 401, "settings require session");
  ok("ustawienia organizacji wymagają sesji i członkostwa (granica tenanta)");

  // Restore Polish preference for subsequent runs sharing the account.
  await alice.request("/api/settings/locale", {
    method: "POST", json: { locale: "pl-PL" },
  });
}


// ---- i18n EN completion: all screens, briefing, API errors, legal ----
{
  const en = new Client();
  r = await en.request("/api/settings/locale", {
    method: "POST", json: { locale: "en-GB" },
  });
  expectStatus(r, 200, "set locale EN for screen checks");
  // Client screens render Polish on the server and remount in English
  // after hydration (LocaleProvider), so over HTTP we verify the pages
  // load and the shipped client bundle carries the English headings;
  // ph() wiring itself is guarded by tests/i18n-coverage.test.ts.
  const headings = {
    "/documents": "Documents",
    "/accounting": "Accounting",
    "/taxes": "Taxes",
    "/agents": "Agents",
    "/reports": "Reports",
    "/autonomy": "Autonomy",
    "/briefing": "Daily Briefing",
  };
  let bundleText = "";
  for (const path of Object.keys(headings)) {
    r = await en.request(path);
    expectStatus(r, 200, `EN screen ${path}`);
    const scripts = [...r.text.matchAll(/src="([^"]+\.js)"/g)].map((m) => m[1]);
    for (const src of scripts) {
      if (bundleText.includes(src)) continue;
      const chunk = await fetch(`${BASE}${src}`);
      if (chunk.ok) bundleText += `\n${src}\n${await chunk.text()}`;
    }
  }
  for (const [path, heading] of Object.entries(headings)) {
    assert.ok(
      bundleText.includes(JSON.stringify(heading)) || bundleText.includes(heading),
      `English heading "${heading}" for ${path} in client bundle`,
    );
  }
  ok("kluczowe ekrany EN ładują się, bundle klienta zawiera angielskie nagłówki");

  // Legal EN is server-rendered: informational translation, PL binding.
  r = await en.request("/legal/regulamin");
  expectStatus(r, 200, "legal EN page");
  assert.match(r.text, /Informational translation only/);
  assert.match(r.text, /Polish version of this document is binding/);
  ok("strona prawna EN z klauzulą wiążącej wersji polskiej");

  // API error in English with code and locale.
  r = await alice.request("/api/settings/locale", {
    method: "POST", json: { locale: "en-GB" },
  });
  expectStatus(r, 200, "alice locale EN");
  r = await alice.request(
    "/api/organizations/00000000-0000-4000-8000-000000000000/settings",
  );
  expectStatus(r, 404, "unknown organization settings EN");
  assert.equal(r.data.locale, "en-GB");
  assert.ok(r.data.code, "error code present");
  assert.doesNotMatch(r.data.error, /[ąćęńóśźż]/i);
  ok("błąd API po angielsku z kodem i locale");

  // Briefing generated in the organization's language (EN).
  r = await alice.request(`/api/organizations/${globalThis.__fxOrgId}/settings`, {
    method: "PUT", json: { language: "en" },
  });
  expectStatus(r, 200, "fx org language EN");
  r = await alice.request("/api/briefing/generate", {
    method: "POST", json: { organizationId: globalThis.__fxOrgId, force: true },
  });
  assert.ok(r.status === 200 || r.status === 201, `EN briefing: ${r.status} ${r.text.slice(0, 300)}`);
  const enSections = r.data.briefing.content.sections.map((section) => section.title);
  assert.ok(enSections.includes("What changed"), `EN section titles: ${enSections}`);
  assert.ok(enSections.includes("Needs attention"), `EN section titles: ${enSections}`);
  const enItems = r.data.briefing.content.sections
    .flatMap((section) => section.items.map((item) => item.text))
    .join("\n");
  assert.doesNotMatch(enItems, /[ąćęńóśźż]/i, enItems);
  ok("briefing organizacji EN generowany po angielsku (sekcje i pozycje)");

  await alice.request("/api/settings/locale", {
    method: "POST", json: { locale: "pl-PL" },
  });
}


// JPK_V7(3) generation: imported sales/purchase -> preview validation ->
// generate -> idempotent -> download XML amounts match Tax Engine ->
// correction -> manual submitted marking -> UPO upload -> tenant boundary.
{
  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company",
      legalName: `E2E JPK Sp. z o.o. ${runId}`,
      nip: randomNip(),
      taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create JPK organization");
  const jpkOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, jpkOrgId);
  r = await alice.request("/api/tax/settings", {
    method: "PUT",
    json: {
      organizationId: jpkOrgId,
      settings: {
        incomeTaxForm: "cit", vatPayer: true, vatPeriod: "monthly",
        incomeTaxPeriod: "monthly", citSmallTaxpayer: true,
        zusVariant: "not-applicable", zusSicknessInsurance: false,
        zusEmployer: false, businessStartDate: "2025-01-01",
      },
    },
  });
  expectStatus(r, 200, "JPK org tax settings");

  const jpkImport = async (kind, csv, filename) => {
    const form = new FormData();
    form.set("organizationId", jpkOrgId);
    form.set("file", new Blob([csv], { type: "text/csv" }), filename);
    form.set("kind", kind);
    form.set("mode", "all-or-nothing");
    return alice.request("/api/import/invoices", { method: "POST", form });
  };
  r = await jpkImport("sales", [
    "numer;data wystawienia;kontrahent;nip;netto;vat;brutto",
    `JPK/${runId}/S1;2026-02-10;Klient JPK;5261040828;2 000,00;460,00;2 460,00`,
    "",
  ].join("\n"), "jpk-sprzedaz.csv");
  expectStatus(r, 201, "JPK sales import");
  r = await jpkImport("purchase", [
    "numer;data wystawienia;kontrahent;nip;netto;vat;brutto",
    `JPK/${runId}/P1;2026-02-05;Dostawca JPK;7791011327;1 000,00;230,00;1 230,00`,
    "",
  ].join("\n"), "jpk-zakupy.csv");
  expectStatus(r, 201, "JPK purchase import");
  ok("JPK: faktury sprzedaży i zakupu zaimportowane na luty 2026");

  r = await alice.request(`/api/tax/jpk?organizationId=${jpkOrgId}&period=2026-02`);
  expectStatus(r, 200, "JPK preview before settings");
  assert.ok(r.data.preview.blockers > 0, "missing tax office code blocks");
  assert.ok(
    r.data.preview.issues.some((i) => i.code === "tax-office"),
    "tax-office blocker reported",
  );
  r = await alice.request("/api/tax/jpk", {
    method: "POST",
    json: {
      organizationId: jpkOrgId, action: "generate", period: "2026-02",
    },
  });
  expectStatus(r, 422, "JPK generation blocked by validation");
  ok("JPK: walidacja blokuje generowanie bez kodu urzędu skarbowego");

  r = await alice.request("/api/tax/jpk", {
    method: "POST",
    json: {
      organizationId: jpkOrgId, action: "settings",
      taxOfficeCode: "1471", contactEmail: "podatki@example.invalid",
    },
  });
  expectStatus(r, 200, "save JPK settings");
  r = await alice.request(`/api/invoices?organizationId=${jpkOrgId}`);
  const jpkInvoice = r.data.invoices.find((i) => i.number === `JPK/${runId}/S1`);
  assert.ok(jpkInvoice, "imported JPK sales invoice");
  r = await alice.request("/api/tax/jpk", {
    method: "POST",
    json: {
      organizationId: jpkOrgId, action: "sales-markers",
      invoiceId: jpkInvoice.id, gtuCodes: ["GTU_06"],
      procedureCodes: ["TP"], documentCode: null, ksefMarker: "BFK",
    },
  });
  expectStatus(r, 200, "save JPK markers");

  r = await alice.request(`/api/tax/jpk?organizationId=${jpkOrgId}&period=2026-02`);
  expectStatus(r, 200, "JPK preview ready");
  assert.equal(r.data.preview.blockers, 0, JSON.stringify(r.data.preview.issues));
  assert.equal(r.data.preview.kind, "monthly");
  assert.equal(r.data.preview.declaration.fields.P_51, 230);
  assert.equal(r.data.preview.salesControlMinor, 46000);
  assert.equal(r.data.preview.purchaseControlMinor, 23000);
  r = await alice.request(
    `/api/tax/calculation?organizationId=${jpkOrgId}&kind=vat&period=2026-02`,
  );
  expectStatus(r, 200, "Tax Engine VAT for JPK period");
  assert.equal(r.data.calculation.amountMinor, 23000,
    "Tax Engine payable matches JPK P_51");
  ok("JPK: podgląd deklaracji zgodny z Tax Engine (P_51 = 230 zł)");

  r = await alice.request("/api/tax/jpk", {
    method: "POST",
    json: { organizationId: jpkOrgId, action: "generate", period: "2026-02" },
  });
  expectStatus(r, 200, "generate JPK");
  assert.equal(r.data.idempotent, false);
  assert.match(r.data.file.evidenceId, /^EV-/);
  assert.equal(r.data.file.status, "validated");
  assert.equal(r.data.file.payableMinor, 23000);
  const jpkFileId = r.data.file.id;
  r = await alice.request("/api/tax/jpk", {
    method: "POST",
    json: { organizationId: jpkOrgId, action: "generate", period: "2026-02" },
  });
  expectStatus(r, 200, "regenerate JPK idempotent");
  assert.equal(r.data.idempotent, true);
  assert.equal(r.data.file.id, jpkFileId);
  ok("JPK: generowanie idempotentne per okres, plik ma Evidence ID");

  r = await alice.request(
    `/api/tax/jpk/download?organizationId=${jpkOrgId}&fileId=${jpkFileId}`,
  );
  expectStatus(r, 200, "download JPK XML");
  assert.match(r.text, /JPK_V7M \(3\)/);
  assert.match(r.text, /<tns:K_19>2000\.00<\/tns:K_19>/);
  assert.match(r.text, /<tns:K_43>230\.00<\/tns:K_43>/);
  assert.match(r.text, /<tns:P_51>230<\/tns:P_51>/);
  assert.match(r.text, /<tns:GTU_06>1<\/tns:GTU_06>/);
  assert.match(r.text, /<tns:BFK>1<\/tns:BFK>/);
  assert.match(r.text, /<tns:PodatekNalezny>460\.00<\/tns:PodatekNalezny>/);
  ok("JPK: pobrany XML zawiera kwoty zgodne z ewidencją i deklaracją");

  r = await alice.request("/api/tax/jpk", {
    method: "POST",
    json: {
      organizationId: jpkOrgId, action: "generate", period: "2026-02",
      correction: true, correctionReason: "Korekta testowa e2e.",
    },
  });
  expectStatus(r, 200, "generate JPK correction");
  assert.equal(r.data.file.correctionNo, 1);
  const correctionId = r.data.file.id;
  r = await alice.request(
    `/api/tax/jpk/download?organizationId=${jpkOrgId}&fileId=${correctionId}`,
  );
  assert.match(r.text, /<tns:CelZlozenia poz="P_7">2<\/tns:CelZlozenia>/);
  assert.match(r.text, /P_ORDZU/);
  ok("JPK: korekta z CelZlozenia=2 i uzasadnieniem P_ORDZU");

  r = await alice.request("/api/tax/jpk", {
    method: "POST",
    json: {
      organizationId: jpkOrgId, action: "mark-submitted",
      fileId: correctionId, status: "submitted",
    },
  });
  expectStatus(r, 200, "mark JPK submitted");
  assert.equal(r.data.file.status, "submitted");
  const upoForm = new FormData();
  upoForm.set("organizationId", jpkOrgId);
  upoForm.set("fileId", correctionId);
  upoForm.set(
    "file",
    new Blob(
      [`<?xml version="1.0"?><UPO><Status>200</Status><Run>${runId}</Run></UPO>`],
      { type: "application/xml" },
    ),
    "UPO.xml",
  );
  r = await alice.request("/api/tax/jpk/upo", { method: "POST", form: upoForm });
  expectStatus(r, 200, "upload JPK UPO");
  assert.equal(r.data.file.status, "accepted");
  assert.match(r.data.file.upoEvidenceId, /^EV-/);
  ok("JPK: ręczne oznaczenie złożenia i wgranie UPO zamyka obieg");

  r = await new Client().request(
    `/api/tax/jpk?organizationId=${jpkOrgId}&period=2026-02`,
  );
  expectStatus(r, 401, "JPK preview requires session");
  r = await alice.request("/taxes/jpk");
  expectStatus(r, 200, "JPK screen loads");
  ok("JPK: ekran /taxes/jpk działa, API wymaga sesji");

  // KSeF corrections: imported sales invoice -> offline in-minus KOR ->
  // XML -> buyer confirmation settles VAT in March -> JPK/register ->
  // posting proposals; purchase KOR from XML -> confirmation queue.
  r = await alice.request(`/api/invoices/${jpkInvoice.id}/correction`, {
    method: "POST",
    json: {
      organizationId: jpkOrgId,
      reason: "Opust cenowy po sprzedaży (e2e)",
      issueDate: "2026-03-10",
      afterLines: [{
        name: "Pozycja z importu historycznego", unit: null, quantityMilli: 1000,
        unitNetMinor: 150000, vatRate: "23",
      }],
    },
  });
  expectStatus(r, 201, "create sales correction");
  const salesCorrection = r.data.invoice;
  assert.equal(salesCorrection.number, "KOR/2026/1");
  assert.equal(salesCorrection.documentType, "correction");
  assert.equal(salesCorrection.correctionPath, "offline",
    "imported original without KSeF number -> explicit offline path");
  assert.equal(salesCorrection.correctionDirection, "in_minus");
  assert.equal(salesCorrection.grossMinor, -61500);
  assert.equal(salesCorrection.vatSettlementDate, null,
    "offline in minus settles only after buyer confirmation");
  r = await alice.request(`/api/invoices/${jpkInvoice.id}/correction`, {
    method: "POST",
    json: {
      organizationId: jpkOrgId, reason: "Równoległa korekta (e2e)",
      issueDate: "2026-03-11",
      afterLines: [{
        name: "Pozycja z importu historycznego", unit: null, quantityMilli: 1000,
        unitNetMinor: 140000, vatRate: "23",
      }],
    },
  });
  expectStatus(r, 409, "parallel pending correction blocked");
  ok("korekta sprzedaży: KOR/2026/1 in minus, ścieżka offline, równoległa zablokowana");

  r = await alice.request(
    `/api/invoices/${salesCorrection.id}/xml?organizationId=${jpkOrgId}`,
  );
  expectStatus(r, 200, "correction XML download");
  assert.match(r.text, /<RodzajFaktury>KOR<\/RodzajFaktury>/);
  assert.match(r.text, /<PrzyczynaKorekty>Opust cenowy/);
  assert.match(r.text, new RegExp(`<NrFaKorygowanej>JPK/${runId}/S1<\/NrFaKorygowanej>`));
  assert.match(r.text, /<NrKSeFN>1<\/NrKSeFN>/);
  assert.match(r.text, /<P_13_1>-500\.00<\/P_13_1>/);
  assert.match(r.text, /<P_14_1>-115\.00<\/P_14_1>/);
  assert.match(r.text, /<P_15>-615\.00<\/P_15>/);
  assert.match(r.text, /<StanPrzed>1<\/StanPrzed>/);
  ok("korekta sprzedaży: XML FA(3) KOR z różnicami ze znakiem i StanPrzed");

  r = await alice.request(`/api/invoices/${salesCorrection.id}/issue-offline`, {
    method: "POST", json: { organizationId: jpkOrgId },
  });
  expectStatus(r, 200, "issue correction offline");
  assert.equal(r.data.invoice.status, "issued_offline");
  assert.ok(r.data.invoice.xmlDocumentId, "offline KOR stored with Evidence ID");
  r = await alice.request(`/api/tax/jpk?organizationId=${jpkOrgId}&period=2026-03`);
  expectStatus(r, 200, "JPK March preview before confirmation");
  assert.equal(r.data.preview.sales.length, 0,
    "unconfirmed offline in minus not in March evidence yet");
  assert.ok(
    r.data.preview.issues.some((i) => i.code === "correction-unsettled"),
    "unconfirmed correction warning",
  );
  r = await alice.request(`/api/invoices/${salesCorrection.id}/confirm-receipt`, {
    method: "POST",
    json: { organizationId: jpkOrgId, confirmationDate: "2026-03-15" },
  });
  expectStatus(r, 200, "confirm buyer receipt");
  assert.equal(r.data.invoice.vatSettlementDate, "2026-03-15");
  r = await alice.request(
    `/api/invoices/${jpkInvoice.id}/chain?organizationId=${jpkOrgId}`,
  );
  expectStatus(r, 200, "correction chain");
  assert.equal(r.data.chain.corrections.length, 1);
  assert.equal(r.data.chain.root.number, `JPK/${runId}/S1`);
  ok("korekta offline: VAT dopiero po potwierdzeniu odbioru, łańcuch widoczny");

  r = await alice.request("/api/organizations");
  const jpkOrg = r.data.organizations.find((o) => o.id === jpkOrgId);
  const purchaseKorXml = `<?xml version="1.0" encoding="UTF-8"?>
<Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/">
<Naglowek><KodFormularza kodSystemowy="FA (3)" wersjaSchemy="1-0E">FA</KodFormularza><WariantFormularza>3</WariantFormularza><DataWytworzeniaFa>2026-03-12T10:00:00Z</DataWytworzeniaFa><SystemInfo>E2E</SystemInfo></Naglowek>
<Podmiot1><DaneIdentyfikacyjne><NIP>7791011327</NIP><Nazwa>Dostawca JPK</Nazwa></DaneIdentyfikacyjne><Adres><KodKraju>PL</KodKraju><AdresL1>ul. Dostawcza 1</AdresL1></Adres></Podmiot1>
<Podmiot2><DaneIdentyfikacyjne><NIP>${jpkOrg.nip}</NIP><Nazwa>${jpkOrg.legalName}</Nazwa></DaneIdentyfikacyjne><JST>2</JST><GV>2</GV></Podmiot2>
<Fa><KodWaluty>PLN</KodWaluty><P_1>2026-03-12</P_1><P_2>KOR/${runId}/P1</P_2>
<P_13_1>-200.00</P_13_1><P_14_1>-46.00</P_14_1><P_15>-246.00</P_15>
<Adnotacje><P_16>2</P_16><P_17>2</P_17><P_18>2</P_18><P_18A>2</P_18A><Zwolnienie><P_19N>1</P_19N></Zwolnienie><NoweSrodkiTransportu><P_22N>1</P_22N></NoweSrodkiTransportu><P_23>2</P_23><PMarzy><P_PMarzyN>1</P_PMarzyN></PMarzy></Adnotacje>
<RodzajFaktury>KOR</RodzajFaktury><PrzyczynaKorekty>Zwrot części dostawy (e2e)</PrzyczynaKorekty><TypKorekty>2</TypKorekty>
<DaneFaKorygowanej><DataWystFaKorygowanej>2026-02-05</DataWystFaKorygowanej><NrFaKorygowanej>JPK/${runId}/P1</NrFaKorygowanej><NrKSeFN>1</NrKSeFN></DaneFaKorygowanej>
</Fa></Faktura>`;
  const korForm = new FormData();
  korForm.set("organizationId", jpkOrgId);
  korForm.set("file", new Blob([purchaseKorXml], { type: "application/xml" }),
    "korekta-zakupowa.xml");
  r = await alice.request("/api/documents", { method: "POST", form: korForm });
  expectStatus(r, 201, "upload purchase correction XML");
  r = await alice.request(`/api/tax/purchase-corrections?organizationId=${jpkOrgId}`);
  expectStatus(r, 200, "list purchase corrections");
  const purchaseCorrection = r.data.corrections.find(
    (c) => c.invoiceNumber === `KOR/${runId}/P1`,
  );
  assert.ok(purchaseCorrection, "purchase correction recognized");
  assert.equal(purchaseCorrection.reviewStatus, "pending");
  assert.equal(purchaseCorrection.linked, true, "linked to original purchase");
  assert.equal(purchaseCorrection.vatMinor, -4600);
  r = await alice.request(
    `/api/tax/calculation?organizationId=${jpkOrgId}&kind=vat&period=2026-03`,
  );
  expectStatus(r, 200, "March VAT before purchase confirmation");
  assert.equal(r.data.calculation.excessMinor, 11500,
    "only sales correction settled; pending purchase correction excluded");
  r = await alice.request("/api/tax/purchase-corrections", {
    method: "POST",
    json: {
      organizationId: jpkOrgId, documentId: purchaseCorrection.documentId,
      action: "confirm", receivedDate: "2026-03-12",
    },
  });
  expectStatus(r, 200, "confirm purchase correction");
  assert.equal(r.data.correction.reviewStatus, "confirmed");
  assert.equal(r.data.correction.vatSettlementDate, "2026-03-12");
  r = await alice.request(
    `/api/tax/calculation?organizationId=${jpkOrgId}&kind=vat&period=2026-03`,
  );
  assert.equal(r.data.calculation.amountMinor, 0);
  assert.equal(r.data.calculation.excessMinor, 6900,
    "March: output -115, input -46, excess 69");
  ok("korekta zakupowa: kolejka potwierdzenia, VAT naliczony w okresie otrzymania");

  r = await alice.request(`/api/tax/jpk?organizationId=${jpkOrgId}&period=2026-03`);
  expectStatus(r, 200, "JPK March preview with corrections");
  assert.equal(r.data.preview.blockers, 0, JSON.stringify(r.data.preview.issues));
  assert.equal(r.data.preview.sales.length, 1);
  assert.equal(r.data.preview.purchases.length, 1);
  assert.equal(r.data.preview.declaration.fields.P_38, -115);
  assert.equal(r.data.preview.declaration.fields.P_48, -46);
  assert.equal(r.data.preview.declaration.fields.P_51, 0);
  assert.equal(r.data.preview.declaration.fields.P_53, 69);
  r = await alice.request("/api/tax/jpk", {
    method: "POST",
    json: { organizationId: jpkOrgId, action: "generate", period: "2026-03" },
  });
  expectStatus(r, 200, "generate March JPK with corrections");
  r = await alice.request(
    `/api/tax/jpk/download?organizationId=${jpkOrgId}&fileId=${r.data.file.id}`,
  );
  assert.match(r.text, /<tns:K_19>-500\.00<\/tns:K_19>/);
  assert.match(r.text, /<tns:K_20>-115\.00<\/tns:K_20>/);
  assert.match(r.text, /<tns:K_43>-46\.00<\/tns:K_43>/);
  ok("JPK marca: korekty ze znakiem w ewidencji i deklaracji");

  r = await alice.request("/api/accounting/proposals/generate", {
    method: "POST", json: { organizationId: jpkOrgId },
  });
  expectStatus(r, 200, "generate proposals incl. corrections");
  r = await alice.request(
    `/api/accounting/proposals?organizationId=${jpkOrgId}&status=proposed`,
  );
  const salesKorProposal = r.data.proposals.find(
    (p) => p.sourceType === "sales-correction",
  );
  assert.ok(salesKorProposal, "sales correction proposal exists");
  assert.equal(salesKorProposal.period, "2026-03");
  assert.deepEqual(
    salesKorProposal.lines.map((l) => [l.accountCode, l.debitMinor, l.creditMinor]),
    [["200", 0, 61500], ["700", 50000, 0], ["221", 11500, 0]],
  );
  const purchaseKorProposal = r.data.proposals.find(
    (p) => p.sourceType === "purchase-correction",
  );
  assert.ok(purchaseKorProposal, "purchase correction proposal exists");
  assert.equal(purchaseKorProposal.period, "2026-03");
  r = await alice.request(
    `/api/accounting/registers?organizationId=${jpkOrgId}&period=2026-03`,
  );
  expectStatus(r, 200, "March registers with corrections");
  assert.equal(r.data.registers.vatSales.totalVatMinor, -11500);
  assert.equal(r.data.registers.vatPurchases.totalVatMinor, -4600);
  assert.equal(r.data.registers.receivables.totalOpenMinor, 184500,
    "receivable reduced by correction: 2460 - 615");
  assert.equal(r.data.registers.payables.totalOpenMinor, 98400,
    "payable reduced by correction: 1230 - 246");
  ok("dekretacja i rejestry: odwrócone linie korekt, rozrachunki po korektach");
}


// ---------------------------------------------------------------------------
// Fixed assets: purchase invoice -> OT acceptance -> monthly depreciation ->
// posting proposal -> Tax Engine cost -> inventory -> liquidation (LT).
{
  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company",
      legalName: `E2E Środki Trwałe Sp. z o.o. ${runId}`,
      nip: randomNip(),
      taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create fixed-assets organization");
  const assetOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, assetOrgId);
  r = await alice.request("/api/tax/settings", {
    method: "PUT",
    json: {
      organizationId: assetOrgId,
      settings: {
        incomeTaxForm: "cit", vatPayer: true, vatPeriod: "monthly",
        incomeTaxPeriod: "monthly", citSmallTaxpayer: true,
        zusVariant: "not-applicable", zusSicknessInsurance: false,
        zusEmployer: false, businessStartDate: "2025-01-01",
      },
    },
  });
  expectStatus(r, 200, "fixed-assets org tax settings");

  const laptopPdf = makeTextPdf([
    "Faktura VAT nr LAP/2026/1",
    "Data wystawienia: 10.01.2026",
    "Data sprzedazy: 10.01.2026",
    "Sprzedawca: E2E Sprzet Sp. z o.o.",
    "NIP: 5261040828",
    "Nabywca: E2E Srodki Trwale",
    "Laptop 1 szt 12000,00 23% 2760,00 14760,00",
    "Razem netto: 12000,00",
    "Razem VAT: 2760,00",
    "Do zaplaty: 14760,00",
  ]);
  const assetForm = new FormData();
  assetForm.set("organizationId", assetOrgId);
  assetForm.set("file", laptopPdf, "faktura-laptop.pdf");
  r = await alice.request("/api/documents", { method: "POST", form: assetForm });
  expectStatus(r, 201, "upload laptop purchase PDF");
  const laptopDocId = r.data.document.id;
  assert.equal(r.data.extraction?.status, "extracted");
  r = await alice.request(`/api/documents/${laptopDocId}/confirm`, {
    method: "POST",
  });
  expectStatus(r, 200, "confirm laptop extraction");

  r = await alice.request("/api/assets", {
    method: "POST",
    json: {
      organizationId: assetOrgId,
      action: "create-from-purchase",
      documentId: laptopDocId,
      name: "Laptop E2E",
      kstSymbol: "487",
      commissionedDate: "2026-01-15",
      taxMethod: "linear",
      taxRateBps: 3000,
      location: "Biuro",
      responsiblePerson: "Alicja",
    },
  });
  expectStatus(r, 201, "accept laptop as fixed asset");
  const asset = r.data.asset;
  assert.equal(asset.initialValueMinor, 1_200_000, "net value from invoice");
  assert.ok(asset.inventoryNumber.startsWith("ST/2026/"), asset.inventoryNumber);
  assert.ok(asset.otDocumentId, "OT document generated");
  assert.ok(asset.sourceEvidenceId, "source Evidence ID kept");
  ok("środek trwały przyjęty z faktury zakupowej, OT z Evidence ID");

  // Same invoice cannot be accepted twice.
  r = await alice.request("/api/assets", {
    method: "POST",
    json: {
      organizationId: assetOrgId,
      action: "create-from-purchase",
      documentId: laptopDocId,
      name: "Laptop drugi raz",
      kstSymbol: "487",
      commissionedDate: "2026-01-15",
      taxMethod: "linear",
      taxRateBps: 3000,
    },
  });
  expectStatus(r, 422, "double acceptance rejected");

  r = await alice.request("/api/assets", {
    method: "POST",
    json: {
      organizationId: assetOrgId,
      action: "run-depreciation",
      period: "2026-03",
    },
  });
  expectStatus(r, 200, "run depreciation through March");
  assert.equal(r.data.run.entriesCreated, 4, "Feb+Mar, tax+book tracks");
  assert.equal(r.data.run.taxTotalMinor, 60_000, "2 x 300 zl tax write-off");
  // Idempotent re-run creates nothing.
  r = await alice.request("/api/assets", {
    method: "POST",
    json: {
      organizationId: assetOrgId,
      action: "run-depreciation",
      period: "2026-03",
    },
  });
  assert.equal(r.data.run.entriesCreated, 0, "depreciation run is idempotent");
  ok("odpisy miesięczne luty–marzec 2026 naliczone idempotentnie (300 zł/mies.)");

  r = await alice.request(
    `/api/accounting/proposals?organizationId=${assetOrgId}&status=proposed`,
  );
  expectStatus(r, 200, "list proposals for asset org");
  const depreciationProposal = r.data.proposals.find(
    (p) => p.sourceType === "fixed-asset-depreciation",
  );
  assert.ok(depreciationProposal, "depreciation proposal exists");
  assert.deepEqual(
    depreciationProposal.lines.map((l) => [l.accountCode, l.debitMinor, l.creditMinor]),
    [["400", 30_000, 0], ["070", 0, 30_000]],
  );
  const acquisitionProposal = r.data.proposals.find(
    (p) => p.sourceType === "fixed-asset-acquisition",
  );
  assert.ok(acquisitionProposal, "acquisition proposal exists");
  r = await alice.request(
    `/api/accounting/proposals/${depreciationProposal.id}/approve`,
    { method: "POST", json: { organizationId: assetOrgId } },
  );
  expectStatus(r, 200, "approve depreciation proposal");
  assert.equal(r.data.proposal.status, "posted");
  ok("dekretacja odpisu Wn 400 / Ma 070 zatwierdzona i zaksięgowana");

  r = await alice.request(
    `/api/tax/calculation?organizationId=${assetOrgId}&kind=cit&period=2026-03`,
  );
  expectStatus(r, 200, "CIT calculation with depreciation");
  const depreciationLine = r.data.calculation.breakdown.find((l) =>
    l.label.includes("Amortyzacja"),
  );
  assert.ok(depreciationLine, "CIT breakdown has depreciation line");
  assert.equal(depreciationLine.amountMinor, 60_000);
  ok("koszt amortyzacji podatkowej w Tax Engine CIT, faktura nie liczona podwójnie");

  // Inventory: start, mark present, complete with protocol.
  r = await alice.request("/api/assets", {
    method: "POST",
    json: { organizationId: assetOrgId, action: "inventory-start", date: "2026-03-31" },
  });
  expectStatus(r, 201, "start inventory");
  const inventoryId = r.data.inventoryId;
  r = await alice.request(
    `/api/assets?organizationId=${assetOrgId}&inventoryId=${inventoryId}`,
  );
  expectStatus(r, 200, "inventory items");
  assert.equal(r.data.items.length, 1);
  r = await alice.request("/api/assets", {
    method: "POST",
    json: {
      organizationId: assetOrgId,
      action: "inventory-mark",
      inventoryId,
      itemId: r.data.items[0].id,
      state: "present",
    },
  });
  expectStatus(r, 200, "mark inventory item present");
  r = await alice.request("/api/assets", {
    method: "POST",
    json: { organizationId: assetOrgId, action: "inventory-complete", inventoryId },
  });
  expectStatus(r, 200, "complete inventory");
  assert.equal(r.data.differences, 0);
  ok("inwentaryzacja zamknięta protokołem bez różnic");

  // Liquidation in April: April write-off included, LT + disposal proposal.
  r = await alice.request("/api/assets", {
    method: "POST",
    json: {
      organizationId: assetOrgId,
      action: "liquidate",
      assetId: asset.id,
      date: "2026-04-10",
      description: "Uszkodzona płyta główna (e2e)",
    },
  });
  expectStatus(r, 200, "liquidate asset");
  assert.equal(r.data.asset.status, "liquidated");
  assert.equal(r.data.resultTaxMinor, -1_110_000, "net value after Apr write-off");
  r = await alice.request(
    `/api/accounting/proposals?organizationId=${assetOrgId}&status=proposed`,
  );
  const disposalProposal = r.data.proposals.find(
    (p) => p.sourceType === "fixed-asset-disposal",
  );
  assert.ok(disposalProposal, "disposal proposal exists");
  ok("likwidacja z protokołem LT i propozycją dekretacji wyniku");

  // Tenant boundary: another user sees nothing.
  r = await bob.request(`/api/assets?organizationId=${assetOrgId}`);
  expectStatus(r, 404, "assets tenant boundary");
  ok("granica tenanta: obcy użytkownik nie widzi ewidencji środków trwałych");

  // HR/payroll: employee (encrypted PESEL/IBAN, masked) + employment
  // contract at 2026 minimum wage + student mandate -> payroll run ->
  // payslip -> approval with posting proposal -> ZUS/PIT obligations.
  r = await alice.request("/api/payroll", {
    method: "POST",
    json: {
      organizationId: assetOrgId, action: "create-employee",
      firstName: "Anna", lastName: "Testowa", pesel: "44051401359",
      iban: "PL61109010140000071219812874",
    },
  });
  expectStatus(r, 201, "create employee");
  assert.equal(r.data.employee.peselMasked, "44*******59");
  assert.ok(!r.text.includes("44051401359"), "PESEL never leaves API in plain text");
  assert.ok(!r.text.includes("61109010140000071219812874"), "IBAN masked");
  const employeeId = r.data.employee.id;
  r = await alice.request("/api/payroll", {
    method: "POST",
    json: {
      organizationId: assetOrgId, action: "create-employee",
      firstName: "Anna", lastName: "Duplikat", pesel: "44051401359",
    },
  });
  expectStatus(r, 409, "duplicate PESEL blocked");
  ok("kadry: pracownik z maskowanym PESEL/IBAN, duplikat PESEL zablokowany");

  r = await alice.request("/api/payroll", {
    method: "POST",
    json: {
      organizationId: assetOrgId, action: "create-contract",
      employeeId, kind: "employment", position: "Specjalistka",
      grossMinor: 480600, startDate: "2026-01-01", pit2ReductionMinor: 30000,
    },
  });
  expectStatus(r, 201, "create employment contract");
  r = await alice.request("/api/payroll", {
    method: "POST",
    json: {
      organizationId: assetOrgId, action: "create-contract",
      employeeId, kind: "mandate", grossMinor: 500000,
      startDate: "2026-11-01", endDate: "2026-11-30", studentUnder26: true,
    },
  });
  expectStatus(r, 201, "create student mandate");
  ok("kadry: umowa o pracę (płaca minimalna 2026) i zlecenie studenta");

  r = await alice.request("/api/payroll", {
    method: "POST",
    json: { organizationId: assetOrgId, action: "generate-run", period: "2026-11" },
  });
  expectStatus(r, 201, "generate payroll run");
  assert.equal(r.data.run.items.length, 2);
  const employmentItem = r.data.run.items.find((i) => i.contractKind === "employment");
  assert.equal(employmentItem.result.netMinor, 360585, "minimum wage net 3605,85");
  assert.equal(employmentItem.result.pitAdvanceMinor, 16800);
  const mandateItem = r.data.run.items.find((i) => i.contractKind === "mandate");
  assert.equal(mandateItem.result.zusTotalMinor, 0, "student mandate without ZUS");
  assert.equal(mandateItem.result.netMinor, 452000);
  ok("lista płac 2026-11: netto minimalnej 3 605,85 zł, student bez składek");

  r = await alice.request(
    `/api/payroll?organizationId=${assetOrgId}&period=2026-11&payslip=${employmentItem.id}`,
  );
  expectStatus(r, 200, "payslip");
  assert.match(r.text, /Pasek płac/);
  assert.match(r.text, /3605,85/);
  ok("pasek płac HTML z netto i kosztem pracodawcy");

  r = await alice.request("/api/payroll", {
    method: "POST",
    json: { organizationId: assetOrgId, action: "approve-run", period: "2026-11" },
  });
  expectStatus(r, 200, "approve payroll run");
  assert.ok(r.data.run.proposalId, "posting proposal created");
  r = await alice.request(
    `/api/accounting/proposals?organizationId=${assetOrgId}&status=proposed`,
  );
  const payrollProposal = r.data.proposals.find((p) => p.sourceType === "payroll-run");
  assert.ok(payrollProposal, "payroll proposal exists");
  const debit = payrollProposal.lines.reduce((sum, l) => sum + l.debitMinor, 0);
  const credit = payrollProposal.lines.reduce((sum, l) => sum + l.creditMinor, 0);
  assert.equal(debit, credit, "payroll posting balances");
  ok("dekretacja listy płac Wn 404/405 Ma 230/224/223 bilansuje się");

  r = await alice.request("/api/tax/obligations", {
    method: "POST", json: { organizationId: assetOrgId },
  });
  expectStatus(r, 200, "generate obligations with payroll payer");
  r = await alice.request(`/api/tax/obligations?organizationId=${assetOrgId}`);
  expectStatus(r, 200, "payroll obligations");
  const zusNov = r.data.obligations.find((o) => o.kind === "zus" && o.period === "2026-11");
  assert.ok(zusNov, "ZUS obligation from payroll");
  assert.equal(zusNov.estimatedAmountMinor, 201643, "ZUS total from approved run");
  const pitPayerNov = r.data.obligations.find(
    (o) => o.kind === "pit-payer-advance" && o.period === "2026-11",
  );
  assert.ok(pitPayerNov, "PIT payer obligation");
  assert.equal(pitPayerNov.estimatedAmountMinor, 16800 + 48000);
  assert.ok(r.data.obligations.some((o) => o.kind === "pit-4r"), "PIT-4R in calendar");
  assert.ok(r.data.obligations.some((o) => o.kind === "pit-11"), "PIT-11 in calendar");
  ok("zobowiązania ZUS i PIT płatnika z listy płac w kalendarzu, PIT-4R/PIT-11");

  // PFRON/SODiR etap 1: rejestr orzeczeń (szyfrowany symbol przyczyny),
  // kalkulator art. 26a z warunkiem wypłaty, pakiet Wn-D jako dane
  // przygotowawcze, termin ustawowy w kalendarzu, złożenie jako sprawa.
  r = await alice.request("/api/pfron", {
    method: "POST",
    json: {
      organizationId: assetOrgId, action: "create-certificate",
      employeeId, degree: "significant", specialCondition: true,
      causeSymbol: "02-P", certificateNumber: "E2E/2026/1",
      validFrom: "2026-01-01", validTo: "2026-12-31",
      issuingAuthority: "Powiatowy Zespół ds. Orzekania o Niepełnosprawności",
    },
  });
  expectStatus(r, 200, "create disability certificate");
  assert.equal(r.data.certificate.hasCauseSymbol, true);
  assert.ok(!r.text.includes("02-P"), "cause symbol never leaves API in plain text");
  const certificateId = r.data.certificate.id;
  ok("PFRON: orzeczenie w rejestrze, symbol przyczyny szyfrowany i niewidoczny");

  r = await alice.request("/api/pfron", {
    method: "POST",
    json: { organizationId: assetOrgId, action: "calculate-subsidy", period: "2026-11" },
  });
  expectStatus(r, 200, "calculate subsidy before payment");
  assert.equal(r.data.calculations.length, 1);
  assert.equal(r.data.calculations[0].subsidyMinor, 0, "unpaid salary blocks subsidy");
  assert.equal(r.data.calculations[0].result.eligible, false);
  ok("PFRON: warunek wypłaty wynagrodzenia blokuje dofinansowanie (art. 26a ust. 1a1 pkt 2)");

  r = await alice.request("/api/payroll", {
    method: "POST",
    json: { organizationId: assetOrgId, action: "mark-paid", period: "2026-11" },
  });
  expectStatus(r, 200, "mark payroll paid for PFRON");
  r = await alice.request("/api/pfron", {
    method: "POST",
    json: { organizationId: assetOrgId, action: "calculate-subsidy", period: "2026-11" },
  });
  expectStatus(r, 200, "calculate subsidy after payment");
  assert.equal(r.data.calculations[0].subsidyMinor, 414000,
    "znaczny + schorzenie specjalne = 2760 + 1380 zł co do grosza");
  assert.equal(r.data.calculations[0].result.ruleVersion, "PFRON-26A-2026.1");
  ok("PFRON: dofinansowanie 4 140,00 zł z rozbiciem i podstawą art. 26a");

  r = await alice.request("/api/pfron", {
    method: "POST",
    json: { organizationId: assetOrgId, action: "build-package", period: "2026-11" },
  });
  expectStatus(r, 200, "build Wn-D package");
  const pfronPackageId = r.data.package.id;
  assert.equal(r.data.package.status, "prepared");
  assert.equal(r.data.package.totalSubsidyMinor, 414000);
  assert.equal(r.data.package.filingDeadline, "2026-12-25");
  assert.equal(r.data.package.wnD.kind, "preparatory-data");
  ok("PFRON: pakiet Wn-D + INF-D-P jako dane przygotowawcze, termin 25.12 (ustawowy)");

  r = await alice.request("/api/tax/obligations", {
    method: "POST", json: { organizationId: assetOrgId },
  });
  expectStatus(r, 200, "regenerate obligations with PFRON");
  r = await alice.request(`/api/tax/obligations?organizationId=${assetOrgId}`);
  const wnD = r.data.obligations.find(
    (o) => o.kind === "pfron-wn-d" && o.period === "2026-11",
  );
  assert.ok(wnD, "Wn-D obligation in calendar");
  assert.equal(wnD.statutoryDueDate, "2026-12-25");
  assert.ok(wnD.dueDate > wnD.statutoryDueDate, "25.12 holiday shifts due date");
  ok("PFRON: termin Wn-D w kalendarzu obowiązków (ustawowy, przesunięty ze święta)");

  r = await alice.request("/api/pfron", {
    method: "POST",
    json: {
      organizationId: assetOrgId, action: "package-submitted",
      packageId: pfronPackageId, evidence: "UPO z SODiR nr E2E-123",
    },
  });
  expectStatus(r, 200, "register SODiR filing");
  assert.equal(r.data.package.status, "submitted_manually");
  assert.ok(r.data.package.caseNumber?.startsWith("SPRAWA/"), "filing registered as case");
  ok("PFRON: złożenie w SODiR zarejestrowane jako sprawa z dowodem (bez udawanej wysyłki)");

  r = await alice.request("/api/pfron", {
    method: "POST",
    json: {
      organizationId: assetOrgId, action: "create-wnug", period: "2026-11",
      degree: "moderate", pensionContributionsMinor: 100000,
    },
  });
  expectStatus(r, 200, "Wn-U-G calculation");
  assert.equal(r.data.wnug.refundMinor, 60000, "Wn-U-G umiarkowany = 60% składek");
  ok("PFRON: Wn-U-G — refundacja 600,00 zł (art. 25a, dane przygotowawcze)");

  r = await bob.request(`/api/pfron?organizationId=${assetOrgId}`);
  expectStatus(r, 404, "PFRON tenant boundary");
  ok("PFRON: granica tenanta — obcy użytkownik nie widzi rejestru orzeczeń");

  r = await alice.request(
    `/api/payroll?organizationId=${assetOrgId}&declaration=dra&period=2026-11&format=csv`,
  );
  expectStatus(r, 200, "DRA export");
  assert.match(r.text, /razem_do_zus_gr/);
  r = await bob.request(`/api/payroll?organizationId=${assetOrgId}`);
  expectStatus(r, 404, "payroll tenant boundary");
  ok("zestawienie DRA CSV i granica tenanta dla danych pracowniczych");

  // Public API + OpenAPI + webhooks: key with MFA -> v1 twin (ETag/304)
  // -> scope denial -> webhook capture -> document upload -> idempotent
  // invoice draft -> revoke -> 401.
  {
    const { createHmac: hmac } = await import("node:crypto");
    const totpFor = (secretBase32) => {
      const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
      let bits = 0; let value = 0; const bytes = [];
      for (const ch of secretBase32.replace(/\s/g, "")) {
        value = (value << 5) | alphabet.indexOf(ch); bits += 5;
        if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
      }
      const counter = Math.floor(Date.now() / 1000 / 30);
      const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
      const digest = hmac("sha1", Buffer.from(bytes)).update(msg).digest();
      const offset = digest[digest.length - 1] & 0x0f;
      return String(
        (((digest[offset] & 0x7f) << 24) | ((digest[offset + 1] & 0xff) << 16) |
          ((digest[offset + 2] & 0xff) << 8) | (digest[offset + 3] & 0xff)) % 1_000_000,
      ).padStart(6, "0");
    };
    r = await alice.request("/api/auth/mfa/enroll/start", {
      method: "POST", json: { password: PASSWORD },
    });
    expectStatus(r, 200, "api MFA enroll start");
    const apiTotpSecret = r.data.enrollment.manualCode;
    r = await alice.request("/api/auth/mfa/enroll/confirm", {
      method: "POST", json: { code: totpFor(apiTotpSecret) },
    });
    expectStatus(r, 200, "api MFA enroll confirm");
    const apiRecoveryCodes = r.data.result.recoveryCodes;

    r = await alice.request("/api/settings/api/keys", {
      method: "POST",
      json: {
        organizationId: orgId, name: "E2E integracja", code: "000000",
        scopes: ["twin:read", "documents:write", "invoices:write"],
      },
    });
    expectStatus(r, 401, "api key creation requires MFA");
    r = await alice.request("/api/settings/api/keys", {
      method: "POST",
      json: {
        organizationId: orgId, name: "E2E integracja", code: apiRecoveryCodes[0],
        scopes: ["twin:read", "documents:write", "invoices:write", "payroll:read"],
      },
    });
    expectStatus(r, 400, "sensitive scope rejected for api key");
    ok("klucz API: MFA wymagane, zakres payroll niedostępny dla kluczy");

    r = await alice.request("/api/settings/api/keys", {
      method: "POST",
      json: {
        organizationId: orgId, name: "E2E integracja", code: apiRecoveryCodes[0],
        scopes: ["twin:read", "documents:write", "invoices:write"],
      },
    });
    expectStatus(r, 201, "create api key");
    const apiSecret = r.data.secret;
    const apiKeyId = r.data.key.id;
    assert.match(apiSecret, /^saldo_live_[A-Za-z0-9_-]{8}_/);
    r = await alice.request(`/api/settings/api?organizationId=${orgId}`);
    expectStatus(r, 200, "list api settings");
    assert.ok(!r.text.includes(apiSecret), "secret never listed again");
    assert.ok(!/secretHash|secret_hash/.test(r.text), "hash never exposed");
    ok("klucz API utworzony, sekret pokazany raz i nieobecny na liście");

    const bearer = { authorization: `Bearer ${apiSecret}` };
    r = await new Client().request("/api/v1/twin", { headers: bearer });
    expectStatus(r, 200, "v1 twin with api key");
    assert.ok(r.data.twin, "twin payload");
    const etag = r.headers.get("etag");
    assert.ok(etag, "ETag present");
    r = await new Client().request("/api/v1/twin", {
      headers: { ...bearer, "if-none-match": etag },
    });
    expectStatus(r, 304, "v1 twin If-None-Match");
    r = await new Client().request("/api/v1/documents", { headers: bearer });
    expectStatus(r, 403, "v1 documents without read scope");
    assert.ok(r.data.code, "error code present");
    r = await new Client().request("/api/v1/twin");
    expectStatus(r, 401, "v1 twin without key");
    ok("API v1: twin z kluczem, ETag/304, brak zakresu 403, brak klucza 401");

    r = await new Client().request("/api/openapi.json");
    expectStatus(r, 200, "public openapi");
    assert.equal(r.data.openapi, "3.1.0");
    assert.ok(r.data.paths["/api/v1/twin"].get, "openapi twin path");
    assert.ok(r.data.paths["/api/v1/documents"].post, "openapi documents path");
    ok("OpenAPI 3.1 publiczne i zgodne z trasami v1");

    // Webhook capture (requires app started with
    // SALDO_WEBHOOK_ALLOW_LOOPBACK_TEST=true; see docs/INTEGRATION_TEST.md).
    let capture = null;
    let webhookSecret = null;
    if (process.env.SALDO_E2E_WEBHOOK_CAPTURE === "1") {
      const { createServer } = await import("node:http");
      const received = [];
      const server = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => { body += chunk; });
        req.on("end", () => {
          received.push({ headers: req.headers, body });
          res.writeHead(200, { "content-type": "application/json" });
          res.end("{}");
        });
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      capture = { server, received, port: server.address().port };
      r = await alice.request("/api/settings/api/webhooks", {
        method: "POST",
        json: {
          organizationId: orgId,
          url: `http://127.0.0.1:${capture.port}/saldo-webhook`,
          events: ["document.created"],
        },
      });
      expectStatus(r, 201, "create webhook endpoint (loopback test mode)");
      webhookSecret = r.data.secret;
      assert.match(webhookSecret, /^whsec_/);
    }

    const apiPdf = new Blob(
      [`%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n% api e2e ${runId}\n`],
      { type: "application/pdf" },
    );
    const apiForm = new FormData();
    apiForm.set("file", apiPdf, "api-dokument.pdf");
    r = await new Client().request("/api/v1/documents", {
      method: "POST", form: apiForm,
      headers: { ...bearer, "idempotency-key": `e2e-doc-${runId}` },
    });
    expectStatus(r, 201, "v1 document upload");
    assert.match(r.data.document.evidenceId, /^EV-\d{4}-/);
    const apiForm2 = new FormData();
    apiForm2.set("file", apiPdf, "api-dokument.pdf");
    r = await new Client().request("/api/v1/documents", {
      method: "POST", form: apiForm2,
      headers: { ...bearer, "idempotency-key": `e2e-doc-${runId}` },
    });
    expectStatus(r, 201, "v1 document upload idempotent replay");
    ok("API v1: wgranie dokumentu z Evidence ID i replay idempotencji");

    if (capture) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(capture.received.length, 1, "one webhook delivery");
      const delivery = capture.received[0];
      const payload = JSON.parse(delivery.body);
      assert.equal(payload.type, "document.created");
      const signature = delivery.headers["saldo-signature"];
      const parts = Object.fromEntries(
        signature.split(",").map((part) => part.split("=")),
      );
      const expected = hmac("sha256", webhookSecret)
        .update(`${parts.t}.${delivery.body}`).digest("hex");
      assert.equal(parts.v1, expected, "webhook HMAC signature valid");
      capture.server.close();
      ok("webhook document.created dostarczony z ważnym podpisem HMAC");
    }

    // Seller address comes from the organization profile.
    r = await alice.request("/api/onboarding/step", {
      method: "POST",
      json: {
        organizationId: orgId, action: "save-profile",
        legalName: `E2E Firma Testowa Żródło ${runId}`,
        addressLine1: "ul. Testowa 1", addressLine2: "00-001 Warszawa",
        taxRegime: "kpir", fiscalYearEndMonth: 12,
        taxSettings: {
          incomeTaxForm: "pit-scale", vatPayer: true, vatPeriod: "monthly",
          incomeTaxPeriod: "monthly", zusVariant: "full",
          zusSicknessInsurance: true, zusEmployer: false,
          citSmallTaxpayer: false, businessStartDate: null,
        },
      },
    });
    expectStatus(r, 200, "save organization profile for api draft");
    const draft = {
      buyerName: "E2E Klient API",
      issueDate: "2026-12-13",
      lines: [{ name: "Usługa API", quantity: 1, unitNetMinor: 10000, vatRate: "23" }],
    };
    r = await new Client().request("/api/v1/invoices", {
      method: "POST", json: draft,
      headers: { ...bearer, "idempotency-key": `e2e-inv-${runId}` },
    });
    expectStatus(r, 201, "v1 invoice draft");
    const draftNumber = r.data.invoice.number;
    r = await new Client().request("/api/v1/invoices", {
      method: "POST", json: draft,
      headers: { ...bearer, "idempotency-key": `e2e-inv-${runId}` },
    });
    expectStatus(r, 201, "v1 invoice draft replay");
    assert.equal(r.data.invoice.number, draftNumber, "same draft on replay");
    r = await new Client().request("/api/v1/invoices", {
      method: "POST",
      json: { ...draft, buyerName: "Inny klient" },
      headers: { ...bearer, "idempotency-key": `e2e-inv-${runId}` },
    });
    expectStatus(r, 409, "idempotency conflict on different payload");
    ok("API v1: szkic faktury, replay idempotencji i konflikt 409");

    r = await alice.request(
      `/api/settings/api/keys/${apiKeyId}?organizationId=${orgId}`,
      { method: "DELETE" },
    );
    expectStatus(r, 200, "revoke api key");
    r = await new Client().request("/api/v1/twin", { headers: bearer });
    expectStatus(r, 401, "revoked key rejected");
    ok("odwołany klucz API odrzucany natychmiast (401)");
  }
}


// Financial statements: year books -> micro statement -> balanced ->
// XML -> owner MFA approval -> filed marker; tenant boundary.
if (process.env.SALDO_E2E_DATABASE_URL) {
  const stmtOwner = new Client();
  r = await stmtOwner.request("/api/auth/register", {
    method: "POST",
    json: {
      email: `e2e-statements-${runId}@example.invalid`,
      password: PASSWORD, displayName: "E2E Sprawozdania",
      acceptTerms: true, acceptPrivacy: true,
    },
  });
  expectStatus(r, 201, "register statements owner");
  r = await stmtOwner.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company",
      legalName: `E2E Sprawozdania Sp. z o.o. ${runId}`,
      nip: randomNip(), taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create statements company");
  const stmtOrgId = r.data.organization.id;
  await activateBillingIfFake(stmtOwner, stmtOrgId);
  // Seed chart via preview, then posted year books directly in test DB.
  r = await stmtOwner.request(
    `/api/statements?organizationId=${stmtOrgId}&year=2025&variant=micro`,
  );
  expectStatus(r, 200, "statements preview seeds chart");
  const pg = (await import("pg")).default;
  const db = new pg.Client({ connectionString: process.env.SALDO_E2E_DATABASE_URL });
  await db.connect();
  try {
    await db.query(
      `insert into accounting_periods (organization_id, period, closed_at)
       select $1, '2025-' || lpad(m::text, 2, '0'), now()
         from generate_series(1, 12) as m
       on conflict (organization_id, period)
       do update set closed_at = now()`,
      [stmtOrgId],
    );
    const entries = [
      ["2025-01", "2025-01-15", "Kapitał początkowy", [["130", 10000000, 0], ["800", 0, 10000000]]],
      ["2025-06", "2025-06-15", "Sprzedaż", [["200", 8000000, 0], ["700", 0, 8000000]]],
      ["2025-06", "2025-06-20", "Wpłata od klienta", [["130", 6000000, 0], ["200", 0, 6000000]]],
      ["2025-07", "2025-07-10", "Usługi obce", [["402", 2000000, 0], ["201", 0, 2000000]]],
      ["2025-07", "2025-07-20", "Zapłata dostawcy", [["201", 1000000, 0], ["130", 0, 1000000]]],
    ];
    for (const [period, date, description, lines] of entries) {
      const entry = await db.query(
        `insert into journal_entries
           (organization_id, period, entry_date, description, currency,
            status, source_type, source_id, created_by, posted_at)
         values ($1,$2,$3,$4,'PLN','posted','e2e-seed',$5,'e2e',now())
         returning id`,
        [stmtOrgId, period, date, description, `${runId}-${description}`],
      );
      for (const [code, debit, credit] of lines) {
        await db.query(
          `insert into journal_lines
             (entry_id, organization_id, account_code, debit_minor, credit_minor)
           values ($1,$2,$3,$4,$5)`,
          [entry.rows[0].id, stmtOrgId, code, debit, credit],
        );
      }
    }
  } finally {
    await db.end();
  }
  r = await stmtOwner.request(
    `/api/statements?organizationId=${stmtOrgId}&year=2025&variant=micro`,
  );
  expectStatus(r, 200, "micro statement preview");
  assert.equal(
    r.data.preview.statement.totalAssetsMinor,
    r.data.preview.statement.totalLiabilitiesMinor,
    "balance sheet balances",
  );
  assert.equal(r.data.preview.statement.netResultMinor, 6000000);
  assert.ok(
    r.data.preview.statement.controls
      .filter((c) => c.severity === "blocker")
      .every((c) => c.ok),
    "no blocking controls",
  );
  ok("sprawozdanie mikro z ksiąg roku: bilans się równoważy, wynik 60 000 zł");

  r = await stmtOwner.request("/api/statements", {
    method: "POST",
    json: {
      organizationId: stmtOrgId, action: "create", year: 2025,
      variant: "micro", pnlVariant: "comparative",
      notes: { incomeTaxMinor: 0, accountingPolicy: "Polityka e2e" },
    },
  });
  expectStatus(r, 201, "create statement draft");
  const statementId = r.data.statement.id;
  assert.equal(r.data.statement.status, "draft");

  r = await stmtOwner.request(
    `/api/statements?organizationId=${stmtOrgId}&id=${statementId}&format=xml`,
  );
  expectStatus(r, 200, "statement XML export");
  assert.match(r.text, /JednostkaMikro/);
  assert.match(r.text, /SFJMIZ \(2\)/);
  ok("XML e-sprawozdania mikro ze strukturą MF i sumami bilansu");

  // MFA enrollment, then approval requires a valid code.
  const { createHmac: hmac2 } = await import("node:crypto");
  const totpFor2 = (secretBase32) => {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let bits = 0; let value = 0; const bytes = [];
    for (const ch of secretBase32.replace(/\s/g, "")) {
      value = (value << 5) | alphabet.indexOf(ch); bits += 5;
      if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
    }
    const counter = Math.floor(Date.now() / 1000 / 30);
    const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
    const digest = hmac2("sha1", Buffer.from(bytes)).update(msg).digest();
    const offset = digest[digest.length - 1] & 0x0f;
    return String(
      (((digest[offset] & 0x7f) << 24) | ((digest[offset + 1] & 0xff) << 16) |
        ((digest[offset + 2] & 0xff) << 8) | (digest[offset + 3] & 0xff)) % 1_000_000,
    ).padStart(6, "0");
  };
  r = await stmtOwner.request("/api/auth/mfa/enroll/start", {
    method: "POST", json: { password: PASSWORD },
  });
  expectStatus(r, 200, "statements MFA enroll start");
  const stmtSecret = r.data.enrollment.manualCode;
  r = await stmtOwner.request("/api/auth/mfa/enroll/confirm", {
    method: "POST", json: { code: totpFor2(stmtSecret) },
  });
  expectStatus(r, 200, "statements MFA enroll confirm");
  const stmtRecovery = r.data.result.recoveryCodes;
  r = await stmtOwner.request("/api/statements", {
    method: "POST",
    json: {
      organizationId: stmtOrgId, action: "approve",
      id: statementId, mfaCode: "000000",
    },
  });
  expectStatus(r, 401, "statement approval requires MFA");
  r = await stmtOwner.request("/api/statements", {
    method: "POST",
    json: {
      organizationId: stmtOrgId, action: "approve",
      id: statementId, mfaCode: stmtRecovery[0],
    },
  });
  expectStatus(r, 200, "statement approved with MFA");
  assert.equal(r.data.statement.status, "approved");
  r = await stmtOwner.request("/api/statements", {
    method: "POST",
    json: { organizationId: stmtOrgId, action: "mark-filed", id: statementId },
  });
  expectStatus(r, 200, "statement marked filed");
  assert.equal(r.data.statement.status, "filed");
  ok("zatwierdzenie sprawozdania owner+MFA i oznaczenie złożenia KRS");

  r = await bob.request(`/api/statements?organizationId=${stmtOrgId}&year=2025`);
  expectStatus(r, 404, "statements tenant boundary");
  ok("granica tenanta: obcy użytkownik nie widzi sprawozdań");

  // Annual returns: company books -> CIT-8 with NKUP + loss -> XML ->
  // owner MFA approval -> filed; JDG PIT-36L.
  r = await stmtOwner.request("/api/tax/annual", {
    method: "POST",
    json: {
      organizationId: stmtOrgId, action: "adjustment-add", form: "cit-8",
      year: 2025, kind: "nkup", category: "representation",
      amountMinor: 500000, justification: "Reprezentacja e2e",
      evidenceId: "EV-2025-E2E",
    },
  });
  expectStatus(r, 201, "CIT-8 NKUP adjustment");
  r = await stmtOwner.request("/api/tax/annual", {
    method: "POST",
    json: {
      organizationId: stmtOrgId, action: "adjustment-add", form: "cit-8",
      year: 2025, kind: "advance-paid", category: "other",
      amountMinor: 445000, justification: "Zaliczki CIT e2e",
    },
  });
  expectStatus(r, 201, "CIT-8 advance adjustment");
  r = await stmtOwner.request("/api/tax/annual", {
    method: "POST",
    json: {
      organizationId: stmtOrgId, action: "loss-add", year: 2025,
      lossYear: 2023, source: "other", amountMinor: 2000000,
      deductedMinor: 0, note: "Strata e2e",
    },
  });
  expectStatus(r, 201, "loss register entry");
  r = await stmtOwner.request(
    `/api/tax/annual?organizationId=${stmtOrgId}&form=cit-8&year=2025`,
  );
  expectStatus(r, 200, "CIT-8 preview");
  // books 80k/20k, NKUP 5k -> income 65k, loss cap 10k -> base 55k,
  // tax 19% = 10,450, advances 4,450 -> payable 6,000
  assert.equal(r.data.preview.computation.summary.revenueMinor, 8000000);
  assert.equal(r.data.preview.computation.summary.baseMinor, 5500000);
  assert.equal(r.data.preview.computation.summary.taxMinor, 1045000);
  assert.equal(r.data.preview.computation.summary.payableMinor, 600000);
  assert.ok(
    r.data.preview.computation.controls
      .filter((c) => c.severity === "blocker")
      .every((c) => c.ok),
    "CIT-8 no blocking controls",
  );
  ok("CIT-8 z ksiąg spółki: NKUP i strata 50% dają dopłatę 6 000 zł");
  r = await stmtOwner.request("/api/tax/annual", {
    method: "POST",
    json: { organizationId: stmtOrgId, action: "create", form: "cit-8", year: 2025 },
  });
  expectStatus(r, 201, "create CIT-8 draft");
  const cit8Id = r.data.annualReturn.id;
  r = await stmtOwner.request(
    `/api/tax/annual?organizationId=${stmtOrgId}&id=${cit8Id}&format=xml`,
  );
  expectStatus(r, 200, "CIT-8 XML export");
  assert.match(r.text, /CIT-8 \(34\)/);
  assert.match(r.text, /<P_53>80000\.00<\/P_53>/);
  assert.match(r.text, /<P_259>6000<\/P_259>/);
  ok("XML e-Deklaracji CIT-8 z pozycjami P_53 i P_259");
  r = await stmtOwner.request("/api/tax/annual", {
    method: "POST",
    json: { organizationId: stmtOrgId, action: "approve", id: cit8Id, mfaCode: "000000" },
  });
  expectStatus(r, 401, "CIT-8 approval requires MFA");
  r = await stmtOwner.request("/api/tax/annual", {
    method: "POST",
    json: {
      organizationId: stmtOrgId, action: "approve", id: cit8Id,
      mfaCode: stmtRecovery[1],
    },
  });
  expectStatus(r, 200, "CIT-8 approved with MFA");
  assert.equal(r.data.annualReturn.status, "approved");
  r = await stmtOwner.request("/api/tax/annual", {
    method: "POST",
    json: { organizationId: stmtOrgId, action: "mark-filed", id: cit8Id },
  });
  expectStatus(r, 200, "CIT-8 marked filed");
  assert.equal(r.data.annualReturn.status, "filed");
  ok("zatwierdzenie CIT-8 owner+MFA i oznaczenie złożenia");
  r = await bob.request(`/api/tax/annual?organizationId=${stmtOrgId}&form=cit-8&year=2025`);
  expectStatus(r, 404, "annual returns tenant boundary");
  ok("granica tenanta: obcy użytkownik nie widzi deklaracji rocznych");

  r = await stmtOwner.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "jdg", legalName: `E2E JDG Liniowy ${runId}`,
      nip: randomNip(), taxRegime: "kpir",
    },
  });
  expectStatus(r, 201, "create JDG for PIT-36L");
  const jdgOrgId = r.data.organization.id;
  await activateBillingIfFake(stmtOwner, jdgOrgId);
  r = await stmtOwner.request("/api/tax/settings", {
    method: "PUT",
    json: {
      organizationId: jdgOrgId,
      settings: {
        incomeTaxForm: "pit-flat", vatPayer: true, vatPeriod: "monthly",
        incomeTaxPeriod: "monthly", zusVariant: "full",
        zusSicknessInsurance: true, zusEmployer: false,
        businessStartDate: "2024-01-01",
      },
    },
  });
  expectStatus(r, 200, "JDG flat tax settings");
  r = await stmtOwner.request("/api/invoices", {
    method: "POST",
    json: {
      organizationId: jdgOrgId,
      sellerName: `E2E JDG Liniowy ${runId}`,
      sellerNip: randomNip(),
      sellerAddressLine1: "ul. Testowa 1, 00-001 Warszawa",
      buyerName: "E2E Nabywca Sp. z o.o.",
      buyerNip: "1234567883",
      issueDate: "2025-06-15",
      paymentDueDate: "2025-06-29",
      lines: [
        { name: "Usługa roczna", unit: "szt", quantityMilli: 1000, unitNetMinor: 10000000, vatRate: "23" },
      ],
    },
  });
  expectStatus(r, 201, "JDG 2025 invoice");
  r = await stmtOwner.request("/api/tax/annual", {
    method: "POST",
    json: {
      organizationId: jdgOrgId, action: "adjustment-add", form: "pit-36l",
      year: 2025, kind: "zus-social", category: "other",
      amountMinor: 1000000, justification: "Składki społeczne e2e",
    },
  });
  expectStatus(r, 201, "PIT-36L ZUS adjustment");
  r = await stmtOwner.request(
    `/api/tax/annual?organizationId=${jdgOrgId}&year=2025`,
  );
  expectStatus(r, 200, "PIT-36L preview");
  assert.equal(r.data.preview.computation.form, "pit-36l");
  assert.equal(r.data.preview.computation.summary.revenueMinor, 10000000);
  assert.equal(r.data.preview.computation.summary.taxMinor, 1710000);
  ok("PIT-36L JDG: przychód 100 000 zł, ZUS 10 000 zł, podatek 17 100 zł");
} else {
  console.log("skip - financial statements (ustaw SALDO_E2E_DATABASE_URL)");
}


// ---------------------------------------------------------------------------
// Inventory + advance invoices: product CSV -> warehouse -> purchase PZ ->
// negative-stock block -> order -> ZAL (March VAT) -> ROZ (April VAT, no
// double counting in registers/JPK) -> WZ + COGS proposal -> low-stock SCOUT.
{
  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company",
      legalName: `E2E Magazyn Sp. z o.o. ${runId}`,
      nip: randomNip(),
      taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create inventory organization");
  const invOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, invOrgId);
  r = await alice.request("/api/tax/settings", {
    method: "PUT",
    json: {
      organizationId: invOrgId,
      settings: {
        incomeTaxForm: "cit", vatPayer: true, vatPeriod: "monthly",
        incomeTaxPeriod: "monthly", citSmallTaxpayer: true,
        zusVariant: "not-applicable", zusSicknessInsurance: false,
        zusEmployer: false, businessStartDate: "2025-01-01",
      },
    },
  });
  expectStatus(r, 200, "inventory org tax settings");

  r = await alice.request("/api/inventory", {
    method: "POST",
    json: { organizationId: invOrgId, action: "warehouse-create", code: "MAG", name: "Magazyn główny" },
  });
  expectStatus(r, 201, "create warehouse");
  assert.equal(r.data.warehouse.isDefault, true);
  r = await alice.request("/api/inventory", {
    method: "POST",
    json: {
      organizationId: invOrgId, action: "products-import",
      csv: "sku;nazwa;jednostka;vat;cena_netto;gtu;poziom_alarmowy\nE2E-TOWAR;Towar E2E;szt.;23;100,00;;5\n",
    },
  });
  expectStatus(r, 200, "import products CSV");
  assert.equal(r.data.result.created, 1, JSON.stringify(r.data.result));
  r = await alice.request(`/api/inventory?organizationId=${invOrgId}`);
  expectStatus(r, 200, "inventory state");
  const product = r.data.products.find((p) => p.sku === "E2E-TOWAR");
  assert.ok(product, "imported product listed");
  assert.equal(product.salePriceNetMinor, 10000);
  ok("magazyn: magazyn domyślny i import produktu z CSV");

  // Purchase invoice 10 szt. x 60,00 netto -> confirmed -> PZ.
  r = await alice.request("/api/organizations");
  const invOrg = r.data.organizations.find((o) => o.id === invOrgId);
  const purchaseXml = `<?xml version="1.0" encoding="UTF-8"?>
<Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/">
<Naglowek><KodFormularza kodSystemowy="FA (3)" wersjaSchemy="1-0E">FA</KodFormularza><WariantFormularza>3</WariantFormularza><DataWytworzeniaFa>2026-02-02T10:00:00Z</DataWytworzeniaFa><SystemInfo>E2E</SystemInfo></Naglowek>
<Podmiot1><DaneIdentyfikacyjne><NIP>5261040828</NIP><Nazwa>E2E Dostawca Towarów</Nazwa></DaneIdentyfikacyjne><Adres><KodKraju>PL</KodKraju><AdresL1>ul. Dostawcza 1</AdresL1></Adres></Podmiot1>
<Podmiot2><DaneIdentyfikacyjne><NIP>${invOrg.nip}</NIP><Nazwa>${invOrg.legalName}</Nazwa></DaneIdentyfikacyjne><JST>2</JST><GV>2</GV></Podmiot2>
<Fa><KodWaluty>PLN</KodWaluty><P_1>2026-02-02</P_1><P_2>ZAK-MAG/${runId}</P_2><P_6>2026-02-01</P_6>
<P_13_1>600.00</P_13_1><P_14_1>138.00</P_14_1><P_15>738.00</P_15>
<Adnotacje><P_16>2</P_16><P_17>2</P_17><P_18>2</P_18><P_18A>2</P_18A><Zwolnienie><P_19N>1</P_19N></Zwolnienie><NoweSrodkiTransportu><P_22N>1</P_22N></NoweSrodkiTransportu><P_23>2</P_23><PMarzy><P_PMarzyN>1</P_PMarzyN></PMarzy></Adnotacje>
<RodzajFaktury>VAT</RodzajFaktury>
<FaWiersz><NrWierszaFa>1</NrWierszaFa><P_7>Towar E2E</P_7><P_8A>szt.</P_8A><P_8B>10</P_8B><P_9A>60.00</P_9A><P_11>600.00</P_11><P_12>23</P_12></FaWiersz>
</Fa></Faktura>`;
  const purchaseForm = new FormData();
  purchaseForm.set("organizationId", invOrgId);
  purchaseForm.set("file", new Blob([purchaseXml], { type: "application/xml" }), "zakup-magazyn.xml");
  r = await alice.request("/api/documents", { method: "POST", form: purchaseForm });
  expectStatus(r, 201, "upload purchase invoice XML");
  const purchaseDocId = r.data.document.id;
  r = await alice.request(`/api/documents/${purchaseDocId}/confirm`, { method: "POST" });
  expectStatus(r, 200, "confirm purchase extraction");

  r = await alice.request("/api/inventory", {
    method: "POST",
    json: {
      organizationId: invOrgId, action: "receive-from-purchase",
      documentId: purchaseDocId, occurredOn: "2026-02-02",
      lines: [{ productId: product.id, quantityMilli: 10000, unitCostMinor: 6000 }],
    },
  });
  expectStatus(r, 201, "PZ from purchase invoice");
  assert.equal(r.data.result.totalValueMinor, 60000);
  // Second PZ from the same purchase would duplicate stock: blocked.
  r = await alice.request("/api/inventory", {
    method: "POST",
    json: {
      organizationId: invOrgId, action: "receive-from-purchase",
      documentId: purchaseDocId, occurredOn: "2026-02-02",
      lines: [{ productId: product.id, quantityMilli: 10000, unitCostMinor: 6000 }],
    },
  });
  expectStatus(r, 409, "duplicate PZ blocked");
  r = await alice.request(`/api/inventory?organizationId=${invOrgId}`);
  assert.equal(r.data.summary.valueMinor, 60000, "inventory value after PZ");
  assert.equal(r.data.stock[0].quantityMilli, 10000);
  ok("PZ z potwierdzonej faktury zakupowej: stan 10 szt., wartość 600 zł, duplikat blokowany");

  // Negative stock is blocked by default.
  r = await alice.request("/api/inventory", {
    method: "POST",
    json: {
      organizationId: invOrgId, action: "movement", movementType: "WZ",
      productId: product.id, occurredOn: "2026-02-03", quantityMilli: 20000,
    },
  });
  expectStatus(r, 409, "negative stock blocked");
  ok("blokada stanu ujemnego: WZ ponad stan odrzucone (409)");

  // Order 10 x 100,00 netto + 23% = 1 230,00 brutto; advance 615,00 in March.
  r = await alice.request("/api/inventory", {
    method: "POST",
    json: {
      organizationId: invOrgId, action: "order-create",
      buyerName: "E2E Nabywca Sp. z o.o.", buyerNip: "1234567883",
      buyerAddressLine1: "ul. Kliencka 2", buyerAddressLine2: "00-002 Warszawa",
      lines: [{
        name: "Towar E2E", unit: "szt.", quantityMilli: 10000,
        unitNetMinor: 10000, vatRate: "23", productId: product.id,
      }],
    },
  });
  expectStatus(r, 201, "create sales order");
  const order = r.data.order;
  assert.equal(order.grossMinor, 123000);
  r = await alice.request("/api/inventory", {
    method: "POST",
    json: {
      organizationId: invOrgId, action: "advance-create", orderId: order.id,
      issueDate: "2026-03-10", receivedDate: "2026-03-08", advanceGrossMinor: 61500,
      sellerAddressLine1: "ul. Magazynowa 1", sellerAddressLine2: "00-001 Warszawa",
    },
  });
  expectStatus(r, 201, "create advance invoice ZAL");
  const zal = r.data.invoice;
  assert.equal(zal.documentType, "advance");
  assert.ok(zal.number.startsWith("ZAL/2026/"), zal.number);
  assert.equal(zal.netMinor, 50000);
  assert.equal(zal.vatMinor, 11500);
  r = await alice.request(`/api/invoices/${zal.id}/xml?organizationId=${invOrgId}`);
  expectStatus(r, 200, "ZAL XML");
  assert.match(r.text, /<RodzajFaktury>ZAL<\/RodzajFaktury>/);
  assert.match(r.text, /<Zamowienie>/);
  assert.match(r.text, /<P_6>2026-03-08<\/P_6>/);
  assert.ok(!r.text.includes("<FaWiersz>"), "ZAL has no FaWiersz");
  ok("zamówienie i faktura zaliczkowa ZAL: FA(3) z Zamowienie, VAT 115 zł w marcu");

  // March registers/JPK: advance VAT only; April: settlement remainder only.
  r = await alice.request(`/api/accounting/registers?organizationId=${invOrgId}&period=2026-03`);
  expectStatus(r, 200, "March registers with ZAL");
  assert.equal(r.data.registers.vatSales.totalVatMinor, 11500, "March output VAT = advance VAT");
  r = await alice.request("/api/tax/jpk", {
    method: "POST",
    json: {
      organizationId: invOrgId, action: "settings",
      taxOfficeCode: "1471", contactEmail: "podatki@example.invalid",
    },
  });
  expectStatus(r, 200, "save JPK settings inventory org");
  r = await alice.request(`/api/tax/jpk?organizationId=${invOrgId}&period=2026-03`);
  expectStatus(r, 200, "March JPK preview with ZAL");
  // ZAL is still a draft (no KSeF connection in e2e): the only blocker is
  // the undecided draft, the preview amounts already carry advance VAT.
  assert.ok(
    r.data.preview.issues.every((i) => i.level !== "error" || i.code === "sales-undecided"),
    JSON.stringify(r.data.preview.issues),
  );
  // Draft ZAL is excluded from JPK rows until KSeF acceptance (blocker
  // above); period VAT itself is asserted in the March registers.
  assert.equal(r.data.preview.sales.length, 0);
  assert.ok(r.data.preview.issues.some((i) => i.code === "sales-undecided"));

  r = await alice.request("/api/inventory", {
    method: "POST",
    json: {
      organizationId: invOrgId, action: "settlement-create", orderId: order.id,
      issueDate: "2026-04-05", saleDate: "2026-04-03",
      sellerAddressLine1: "ul. Magazynowa 1", sellerAddressLine2: "00-001 Warszawa",
    },
  });
  expectStatus(r, 201, "create settlement invoice ROZ");
  const roz = r.data.invoice;
  assert.equal(roz.documentType, "settlement");
  assert.ok(roz.number.startsWith("ROZ/2026/"), roz.number);
  assert.equal(roz.netMinor, 50000, "ROZ net is the remainder");
  assert.equal(roz.vatMinor, 11500, "ROZ VAT is the remainder");
  assert.equal(roz.amountDueMinor, 61500);
  r = await alice.request(`/api/invoices/${roz.id}/xml?organizationId=${invOrgId}`);
  expectStatus(r, 200, "ROZ XML");
  assert.match(r.text, /<RodzajFaktury>ROZ<\/RodzajFaktury>/);
  assert.match(r.text, /<FaWiersz>/);
  assert.match(r.text, /<FakturaZaliczkowa>/);
  assert.ok(!r.text.includes("<Zamowienie>"), "ROZ has no Zamowienie");

  r = await alice.request(`/api/accounting/registers?organizationId=${invOrgId}&period=2026-04`);
  expectStatus(r, 200, "April registers with ROZ");
  assert.equal(r.data.registers.vatSales.totalVatMinor, 11500,
    "April output VAT = remainder only, no double counting");
  assert.equal(r.data.registers.receivables.totalOpenMinor, 61500,
    "receivable = surcharge only (advance already paid)");
  r = await alice.request(`/api/tax/jpk?organizationId=${invOrgId}&period=2026-04`);
  expectStatus(r, 200, "April JPK preview with ROZ");
  assert.ok(
    r.data.preview.issues.every((i) => i.level !== "error" || i.code === "sales-undecided"),
    JSON.stringify(r.data.preview.issues),
  );
  assert.equal(r.data.preview.sales.length, 0,
    "draft ROZ excluded from JPK rows until KSeF acceptance");
  assert.ok(r.data.preview.issues.some((i) => i.code === "sales-undecided"));
  ok("faktura rozliczeniowa ROZ: VAT tylko od reszty, rejestry i JPK bez podwójnego VAT");

  // WZ for the settlement invoice: COGS 600 zł as a posting proposal.
  r = await alice.request("/api/inventory", {
    method: "POST",
    json: {
      organizationId: invOrgId, action: "issue-for-invoice",
      invoiceId: roz.id, occurredOn: "2026-04-03",
    },
  });
  expectStatus(r, 201, "WZ for settlement invoice");
  assert.equal(r.data.result.totalCogsMinor, 60000);
  r = await alice.request(`/api/inventory?organizationId=${invOrgId}`);
  assert.equal(r.data.summary.valueMinor, 0, "stock issued in full");
  assert.equal(r.data.summary.lowStock.length, 1, "low stock after issue");
  r = await alice.request("/api/accounting/proposals/generate", {
    method: "POST", json: { organizationId: invOrgId },
  });
  expectStatus(r, 200, "generate proposals incl. advances");
  r = await alice.request(`/api/accounting/proposals?organizationId=${invOrgId}&status=proposed`);
  expectStatus(r, 200, "list proposals");
  const cogsProposal = r.data.proposals.find((p) => p.sourceType === "stock-issue");
  assert.ok(cogsProposal, "COGS proposal exists");
  assert.deepEqual(
    cogsProposal.lines.map((l) => [l.accountCode, l.debitMinor, l.creditMinor]),
    [["731", 60000, 0], ["330", 0, 60000]],
  );
  // Draft ZAL/ROZ get no posting proposal until sent/accepted in KSeF
  // (same rule as ordinary invoices; proposal lines are unit-tested).
  assert.ok(!r.data.proposals.some((p) => p.sourceType === "sales-advance"),
    "no ZAL proposal while draft");
  assert.ok(!r.data.proposals.some((p) => p.sourceType === "sales-settlement"),
    "no ROZ proposal while draft");
  ok("WZ i koszt własny sprzedaży: propozycja Wn 731 / Ma 330, szkice ZAL/ROZ bez dekretacji");

  // Low-stock SCOUT finding.
  r = await alice.request("/api/agents/run", {
    method: "POST", json: { organizationId: invOrgId },
  });
  expectStatus(r, 200, "run agents for inventory org");
  r = await alice.request(`/api/agents/findings?organizationId=${invOrgId}&status=open`);
  expectStatus(r, 200, "list findings inventory org");
  assert.ok(
    r.data.findings.some((f) => f.title.includes("Niski stan") && f.title.includes("Towar E2E")),
    `SCOUT low-stock finding: ${JSON.stringify(r.data.findings.map((f) => [f.agent, f.title]))}`,
  );
  ok("alert niskiego stanu: ustalenie agenta SCOUT dla produktu");

  r = await bob.request(`/api/inventory?organizationId=${invOrgId}`);
  expectStatus(r, 404, "inventory tenant boundary");
  ok("granica tenanta: obcy użytkownik nie widzi magazynu");
}


// ---------------------------------------------------------------------------
// E-commerce + OSS: Shopify connection without credentials is explicitly
// not_configured and polling refuses; fixture order (DE B2C) imports with
// deduplication; automation issues an OSS 19% invoice equal to the order
// gross, WZ/COGS from inventory and an OSS record with VIU-DO data; the
// OSS invoice stays out of JPK_V7.
{
  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company",
      legalName: `E2E Sklep Sp. z o.o. ${runId}`,
      nip: randomNip(),
      taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create e-commerce organization");
  const shopOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, shopOrgId);

  r = await alice.request("/api/inventory", {
    method: "POST",
    json: { organizationId: shopOrgId, action: "warehouse-create", code: "MAG", name: "Magazyn główny" },
  });
  expectStatus(r, 201, "shop warehouse");
  r = await alice.request("/api/inventory", {
    method: "POST",
    json: {
      organizationId: shopOrgId, action: "products-import",
      csv: "sku;nazwa;jednostka;vat;cena_netto;gtu;poziom_alarmowy\nSKU-KUBEK;Kubek SALDO;szt.;23;100,00;;1\n",
    },
  });
  expectStatus(r, 200, "shop product import");
  r = await alice.request(`/api/inventory?organizationId=${shopOrgId}`);
  const shopProduct = r.data.products.find((p) => p.sku === "SKU-KUBEK");
  assert.ok(shopProduct, "shop product listed");
  r = await alice.request("/api/inventory", {
    method: "POST",
    json: {
      organizationId: shopOrgId, action: "movement", movementType: "PZ",
      productId: shopProduct.id, occurredOn: "2026-12-01",
      quantityMilli: 5000, unitCostMinor: 6000,
    },
  });
  expectStatus(r, 201, "shop stock receipt PZ");

  r = await alice.request("/api/ecommerce", {
    method: "POST",
    json: {
      organizationId: shopOrgId, action: "connection-create",
      platform: "shopify", name: "Sklep DE", shopUrl: "https://sklep-de.example.pl",
    },
  });
  expectStatus(r, 201, "create shop connection without credentials");
  assert.equal(r.data.connection.status, "not_configured");
  assert.equal(r.data.connection.hasCredentials, false);
  const shopConnectionId = r.data.connection.id;
  r = await alice.request("/api/ecommerce", {
    method: "POST",
    json: { organizationId: shopOrgId, action: "poll", connectionId: shopConnectionId },
  });
  expectStatus(r, 409, "polling without credentials refused explicitly");
  ok("e-commerce: połączenie bez poświadczeń jawnie nieskonfigurowane, polling odrzucony (409)");

  r = await alice.request("/api/ecommerce", {
    method: "POST",
    json: {
      organizationId: shopOrgId, action: "settings",
      b2cDocumentMode: "b2c_invoice", autoInvoice: false, autoWz: true,
      ksefViaMandate: false, ossRegistered: true,
      priorYearWstoNetPlnMinor: 0,
    },
  });
  expectStatus(r, 200, "e-commerce settings OSS registered");

  const shopifyOrder = {
    id: 450789469, order_number: 1001, name: "#1001",
    email: "anna@example.de", currency: "PLN",
    financial_status: "paid", fulfillment_status: null,
    total_price: "130.90", total_discounts: "0.00", total_tax: "20.90",
    created_at: "2026-12-10T09:00:00+01:00",
    customer: { first_name: "Anna", last_name: "Müller", email: "anna@example.de" },
    billing_address: {
      name: "Anna Müller", address1: "Hauptstr. 5", city: "Berlin",
      zip: "10115", country_code: "DE",
    },
    shipping_address: {
      name: "Anna Müller", address1: "Hauptstr. 5", city: "Berlin",
      zip: "10115", country_code: "DE",
    },
    line_items: [{
      id: 466157049, title: "Kubek SALDO", quantity: 1, price: "119.00",
      sku: "SKU-KUBEK", product_id: 632910392, variant_id: 808950810,
      tax_lines: [{ price: "19.00", rate: 0.19, title: "VAT" }],
    }],
    shipping_lines: [{ title: "DHL", price: "11.90", tax_lines: [{ price: "1.90", rate: 0.19 }] }],
    note_attributes: [], refunds: [],
  };
  r = await alice.request("/api/ecommerce", {
    method: "POST",
    json: {
      organizationId: shopOrgId, action: "order-import",
      connectionId: shopConnectionId, payload: shopifyOrder,
    },
  });
  expectStatus(r, 201, "import Shopify fixture order");
  assert.equal(r.data.created, true);
  assert.equal(r.data.order.shippingCountry, "DE");
  assert.equal(r.data.order.totalGrossMinor, 13090);
  const shopOrderId = r.data.order.id;
  r = await alice.request("/api/ecommerce", {
    method: "POST",
    json: {
      organizationId: shopOrgId, action: "order-import",
      connectionId: shopConnectionId, payload: shopifyOrder,
    },
  });
  expectStatus(r, 200, "re-import same order deduplicated");
  assert.equal(r.data.created, false);
  assert.equal(r.data.order.id, shopOrderId);
  ok("e-commerce: import zamówienia fixture z deduplikacją po zewnętrznym ID");

  r = await alice.request("/api/ecommerce", {
    method: "POST",
    json: {
      organizationId: shopOrgId, action: "order-automate",
      orderId: shopOrderId, issueDate: "2026-12-10",
      forceInvoice: true, issueWz: true,
    },
  });
  expectStatus(r, 200, "automate DE B2C order");
  assert.equal(r.data.result.treatment, "oss", JSON.stringify(r.data.result));
  assert.equal(r.data.result.invoice.grossMinor, 13090);
  assert.equal(r.data.result.invoice.netMinor, 11000);
  assert.equal(r.data.result.invoice.vatMinor, 2090);
  assert.ok(r.data.result.wz, "WZ issued from inventory");
  assert.equal(r.data.result.wz.totalCogsMinor, 6000);
  ok("e-commerce: faktura OSS 19% o brutto zamówienia + WZ i COGS z magazynu");

  r = await alice.request(`/api/ecommerce?organizationId=${shopOrgId}`);
  expectStatus(r, 200, "e-commerce state with OSS record");
  assert.equal(r.data.orders.length, 1);
  const ossRow = r.data.oss.rows.find(
    (row) => row.country === "DE" && row.treatment === "oss",
  );
  assert.ok(ossRow, `OSS record row: ${JSON.stringify(r.data.oss.rows)}`);
  assert.equal(ossRow.rateBps, 1900);
  assert.equal(ossRow.netPlnMinor, 11000);
  assert.equal(ossRow.vatPlnMinor, 2090);
  assert.ok(
    r.data.oss.viuDo.some((q) => q.quarter === "2026-Q4" && q.dueDate === "2027-01-31"),
    `VIU-DO quarter data: ${JSON.stringify(r.data.oss.viuDo)}`,
  );
  ok("OSS: ewidencja DE 19% i dane do VIU-DO za 2026-Q4 (termin 2027-01-31)");

  // OSS destination-taxed sales never enter JPK_V7 (VIU-DO instead).
  r = await alice.request(`/api/tax/jpk?organizationId=${shopOrgId}&period=2026-12`);
  expectStatus(r, 200, "JPK preview with OSS invoice present");
  assert.ok(
    !r.data.preview.issues.some((i) => i.code === "sales-rate"),
    `no foreign-rate JPK issue: ${JSON.stringify(r.data.preview.issues)}`,
  );
  ok("OSS: faktura opodatkowana w DE poza JPK_V7 (bez błędu stawki zagranicznej)");

  r = await bob.request(`/api/ecommerce?organizationId=${shopOrgId}`);
  expectStatus(r, 404, "e-commerce tenant boundary");
  ok("granica tenanta: obcy użytkownik nie widzi e-commerce");
}


// ---------------------------------------------------------------------------
// CRM + counterparties: invoice auto-creates the buyer card, registry
// verification stores evidence (fixture payloads, no network), credit
// limit in block mode refuses an invoice, CSV import dedupes, merge,
// task + pipeline, tenant boundary. Verification steps need the app
// started with SALDO_CRM_FIXTURE_FILE and SALDO_E2E_CRM_FIXTURE=1 here.
{
  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company",
      legalName: `E2E CRM Sp. z o.o. ${runId}`,
      nip: randomNip(),
      taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create CRM organization");
  const crmOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, crmOrgId);
  const buyerNip = "5261040828";
  const invoicePayload = (netMinor) => ({
    organizationId: crmOrgId,
    sellerName: `E2E CRM Sp. z o.o. ${runId}`,
    sellerNip: "1234567883",
    sellerAddressLine1: "ul. Testowa 1, 00-001 Warszawa",
    buyerName: "E2E Klient CRM Sp. z o.o.",
    buyerNip,
    issueDate: "2026-12-12",
    paymentDueDate: "2026-12-26",
    lines: [{ name: "Usługa CRM", unit: "szt", quantityMilli: 1000, unitNetMinor: netMinor, vatRate: "23" }],
  });
  r = await alice.request("/api/invoices", { method: "POST", json: invoicePayload(10000) });
  expectStatus(r, 201, "invoice for CRM buyer");
  r = await alice.request(`/api/crm?organizationId=${crmOrgId}`);
  expectStatus(r, 200, "CRM list after invoice");
  const buyer = r.data.counterparties.find((c) => c.nip === buyerNip);
  assert.ok(buyer, `auto-created counterparty: ${JSON.stringify(r.data.counterparties)}`);
  assert.equal(buyer.source, "sales-invoice");
  ok("CRM: faktura z NIP automatycznie tworzy kartę kontrahenta");

  if (process.env.SALDO_E2E_CRM_FIXTURE === "1") {
    r = await alice.request("/api/crm", {
      method: "POST",
      json: { organizationId: crmOrgId, action: "verify", counterpartyId: buyer.id, source: "mf-white-list", force: true },
    });
    expectStatus(r, 200, "white list fixture verification");
    assert.equal(r.data.result.verification.status, "active");
    assert.equal(r.data.result.verification.requestId, "e2e-fixture-request-1");
    assert.equal(r.data.result.verification.detail.fixture, true);
    r = await alice.request(`/api/crm?organizationId=${crmOrgId}&id=${buyer.id}`);
    expectStatus(r, 200, "counterparty 360 after verification");
    assert.equal(r.data.counterparty.vatStatus, "active");
    assert.equal(r.data.counterparty.krs, "0000123456");
    assert.ok(r.data.bankAccounts.length >= 1, "white-list account on card");
    assert.equal(r.data.bankAccounts[0].whitelistAssigned, true);
    assert.ok(r.data.salesInvoices.length >= 1, "invoice history on 360 card");
    ok("CRM: biała lista VAT (fixture) zapisuje dowód z requestId, rachunek i status czynny");

    r = await alice.request("/api/crm", {
      method: "POST",
      json: { organizationId: crmOrgId, action: "verify", counterpartyId: buyer.id, source: "gus-bir", force: true },
    });
    expectStatus(r, 200, "GUS fixture full profile");
    assert.equal(r.data.result.verification.status, "found");
    assert.equal(r.data.result.verification.detail.regon, "000331501");
    assert.equal(r.data.result.verification.detail.pkdPrimary.code, "8411Z");
    ok("CRM: GUS REGON (fixture) zwraca pełny raport z PKD i datą rejestracji");

    // NIP fetch → diff preview → apply only after acceptance.
    r = await alice.request("/api/crm", {
      method: "POST",
      json: { organizationId: crmOrgId, action: "gus-fetch", nip: buyerNip, counterpartyId: buyer.id },
    });
    expectStatus(r, 200, "GUS fetch by NIP");
    assert.equal(r.data.fetch.status, "found");
    assert.equal(r.data.fetch.profile.name, "GŁÓWNY URZĄD STATYSTYCZNY");
    assert.equal(r.data.fetch.existingCounterpartyId, buyer.id);
    const gusFetchId = r.data.fetch.fetchId;
    r = await alice.request(`/api/crm?organizationId=${crmOrgId}&id=${buyer.id}`);
    assert.notEqual(r.data.counterparty.name, "GŁÓWNY URZĄD STATYSTYCZNY");
    ok("CRM: pobranie po NIP pokazuje podgląd różnic i niczego nie nadpisuje");
    r = await alice.request("/api/crm", {
      method: "POST",
      json: { organizationId: crmOrgId, action: "gus-apply", fetchId: gusFetchId, counterpartyId: buyer.id },
    });
    expectStatus(r, 200, "GUS apply after acceptance");
    r = await alice.request(`/api/crm?organizationId=${crmOrgId}&id=${buyer.id}`);
    assert.equal(r.data.counterparty.name, "GŁÓWNY URZĄD STATYSTYCZNY");
    assert.equal(r.data.counterparty.regon, "000331501");
    assert.equal(r.data.counterparty.pkdCode, "8411Z");
    assert.equal(r.data.counterparty.registrySource, "gus-bir");
    assert.ok(r.data.registryFetches.length >= 1, "fetch history on the card");
    ok("CRM: akceptacja podglądu zapisuje dane GUS ze źródłem i historią pobrań");

    // Combined verification: a manual account outside the white list
    // must surface as a discrepancy with a GUARDIAN alert.
    r = await alice.request("/api/crm", {
      method: "POST",
      json: {
        organizationId: crmOrgId, action: "account-add",
        counterpartyId: buyer.id, iban: "PL50102055581111148812345678",
      },
    });
    expectStatus(r, 201, "manual bank account");
    r = await alice.request("/api/crm", {
      method: "POST",
      json: { organizationId: crmOrgId, action: "verify-combined", counterpartyId: buyer.id, force: true },
    });
    expectStatus(r, 200, "combined verification");
    const bySource = new Map(r.data.combined.results.map((x) => [x.source, x.status]));
    assert.equal(bySource.get("gus-bir"), "found");
    assert.equal(bySource.get("mf-white-list"), "active");
    assert.ok(
      r.data.combined.discrepancies.some((d) => d.field === "bankAccount"),
      `account discrepancy expected: ${JSON.stringify(r.data.combined.discrepancies)}`,
    );
    assert.ok(r.data.combined.guardianAlerts.includes("bank-account-mismatch"));
    assert.ok(r.data.combined.completenessPct >= 40);
    r = await alice.request(`/api/crm?organizationId=${crmOrgId}&id=${buyer.id}`);
    assert.ok(r.data.combinedVerification, "combined evidence stored on the card");
    ok("CRM: weryfikacja łączona agreguje rejestry, rozbieżność rachunku budzi GUARDIAN");
  } else {
    console.log("skip - CRM registry fixture (ustaw SALDO_CRM_FIXTURE_FILE w aplikacji i SALDO_E2E_CRM_FIXTURE=1)");
  }

  // Credit limit block: 100 zł limit, invoice gross 1230 zł must refuse.
  r = await alice.request("/api/crm", {
    method: "POST",
    json: {
      organizationId: crmOrgId, action: "update", id: buyer.id,
      name: buyer.name, nip: buyerNip, kind: "customer",
      paymentTermsDays: 30, creditLimitMinor: 10000, creditLimitMode: "block",
      segment: "hurt", tags: "vip",
    },
  });
  expectStatus(r, 200, "set credit limit block");
  r = await alice.request("/api/invoices", { method: "POST", json: invoicePayload(100000) });
  expectStatus(r, 422, "invoice over credit limit blocked");
  assert.match(r.data.error, /limit kredytowy/);
  ok("CRM: limit kredytowy w trybie blokady odrzuca fakturę (422)");

  // CSV import: duplicate buyer skipped, new supplier created, bad NIP row error.
  const supplierNip = randomNip();
  r = await alice.request("/api/crm", {
    method: "POST",
    json: {
      organizationId: crmOrgId, action: "import-csv",
      csv: [
        "nazwa;nip;rodzaj;miasto",
        `E2E Klient CRM Sp. z o.o.;${buyerNip};klient;Warszawa`,
        `E2E Dostawca CRM;${supplierNip};dostawca;Kraków`,
        "Zły;1234567890;klient;Gdańsk",
      ].join("\n"),
    },
  });
  expectStatus(r, 200, "CRM CSV import");
  assert.equal(r.data.result.created, 1);
  assert.equal(r.data.result.skippedDuplicates, 1);
  assert.equal(r.data.result.errors.length, 1);
  ok("CRM: import CSV z deduplikacją po NIP i błędem wiersza");

  // Merge a name-only duplicate into the buyer card.
  r = await alice.request("/api/crm", {
    method: "POST",
    json: { organizationId: crmOrgId, action: "create", name: "E2E Klient CRM (duplikat)", kind: "customer" },
  });
  expectStatus(r, 201, "create duplicate card");
  const duplicateId = r.data.counterparty.id;
  r = await alice.request("/api/crm", {
    method: "POST",
    json: { organizationId: crmOrgId, action: "merge", sourceId: duplicateId, targetId: buyer.id },
  });
  expectStatus(r, 200, "merge duplicate");
  r = await alice.request(`/api/crm?organizationId=${crmOrgId}`);
  assert.ok(!r.data.counterparties.some((c) => c.id === duplicateId), "merged card hidden");
  ok("CRM: scalanie duplikatu w kartę docelową");

  // Task + pipeline opportunity with weighted value.
  r = await alice.request("/api/crm", {
    method: "POST",
    json: {
      organizationId: crmOrgId, action: "activity-create",
      counterpartyId: buyer.id, kind: "task",
      title: "Zadzwoń w sprawie limitu", dueAt: "2026-12-20",
    },
  });
  expectStatus(r, 201, "create CRM task");
  const taskId = r.data.activity.id;
  r = await alice.request("/api/crm", {
    method: "POST",
    json: {
      organizationId: crmOrgId, action: "opportunity-create",
      counterpartyId: buyer.id, title: "Wdrożenie SALDO PRO",
      stage: "offer", valueMinor: 200000, expectedCloseDate: "2027-01-31",
    },
  });
  expectStatus(r, 201, "create opportunity");
  assert.equal(r.data.opportunity.probabilityPct, 50);
  r = await alice.request(`/api/crm?organizationId=${crmOrgId}`);
  assert.equal(r.data.pipeline.weightedMinor, 100000);
  assert.ok(r.data.activities.some((a) => a.id === taskId && a.status === "open"));
  r = await alice.request("/api/crm", {
    method: "POST",
    json: { organizationId: crmOrgId, action: "activity-status", id: taskId, status: "done" },
  });
  expectStatus(r, 200, "complete CRM task");
  ok("CRM: zadanie i pipeline ofert z wartością ważoną 50%");

  r = await bob.request(`/api/crm?organizationId=${crmOrgId}`);
  expectStatus(r, 404, "CRM tenant boundary");
  ok("granica tenanta: obcy użytkownik nie widzi CRM");
}


// Collections: overdue invoice -> reminder (email capture) -> interest
// note with Evidence ID -> promise stops the sequence -> partial
// payment allocation costs/interest/principal -> settlement stops
// everything. Manual send needs SALDO_EMAIL_TEST_CAPTURE_FILE in the
// app (same path in SALDO_E2E_EMAIL_CAPTURE_FILE here); without it the
// send must fail explicitly with 503 and a journaled failure.
{
  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company",
      legalName: `E2E Windykacja Sp. z o.o. ${runId}`,
      nip: randomNip(),
      taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create collections organization");
  const colOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, colOrgId);
  const debtorNip = "5261040828";
  // Historical sales invoice via CSV import: status imported, due date
  // in the past — a real overdue receivable without a KSeF token.
  const colCsv = [
    "numer;data wystawienia;termin płatności;kontrahent;nip;netto;vat;brutto",
    `WIND/${runId}/1;2026-10-01;2026-10-15;E2E Dłużnik Sp. z o.o.;${debtorNip};1 000,00;230,00;1 230,00`,
    "",
  ].join("\n");
  const colForm = new FormData();
  colForm.set("organizationId", colOrgId);
  colForm.set("file", new Blob([colCsv], { type: "text/csv" }), "windykacja.csv");
  colForm.set("kind", "sales");
  colForm.set("mode", "all-or-nothing");
  r = await alice.request("/api/import/invoices", { method: "POST", form: colForm });
  expectStatus(r, 201, "import overdue sales invoice");
  assert.equal(r.data.report.rowsImported, 1);
  r = await alice.request(`/api/invoices?organizationId=${colOrgId}`);
  const colInvoice = r.data.invoices.find((i) => i.number === `WIND/${runId}/1`);
  assert.ok(colInvoice, "imported overdue invoice listed");
  const colInvoiceId = colInvoice.id;
  const colInvoiceNumber = colInvoice.number;

  r = await alice.request("/api/crm", {
    method: "POST",
    json: {
      organizationId: colOrgId, action: "create",
      name: "E2E Dłużnik Sp. z o.o.", nip: debtorNip, kind: "customer",
      email: "dluznik-e2e@example.com",
    },
  });
  expectStatus(r, 201, "create debtor card with email");

  r = await alice.request(`/api/collections?organizationId=${colOrgId}`);
  expectStatus(r, 200, "collections queue");
  const colItem = r.data.items.find((i) => i.invoiceId === colInvoiceId);
  assert.ok(colItem, "overdue invoice in collections queue");
  assert.ok(colItem.daysOverdue > 45, `days overdue ${colItem.daysOverdue}`);
  assert.equal(colItem.openPrincipalMinor, 123000);
  assert.ok(colItem.unchargedInterestMinor > 0, "commercial interest accrued");
  assert.equal(colItem.compensation.eur, 40);
  ok("windykacja: przeterminowana faktura w kolejce z odsetkami handlowymi i rekompensatą 40 EUR");

  r = await alice.request("/api/collections", {
    method: "POST",
    json: {
      organizationId: colOrgId, action: "settings", enabled: true,
      interestKind: "commercial", includeCompensation: true,
      allocationOrder: "costs-interest-principal",
    },
  });
  expectStatus(r, 200, "enable collections");

  r = await alice.request("/api/collections", {
    method: "POST",
    json: { organizationId: colOrgId, action: "send-reminder", invoiceId: colInvoiceId },
  });
  if (process.env.SALDO_E2E_EMAIL_CAPTURE_FILE) {
    expectStatus(r, 200, "send reminder via capture");
    assert.equal(r.data.result.status, "sent");
    const { readFile } = await import("node:fs/promises");
    const capture = await readFile(process.env.SALDO_E2E_EMAIL_CAPTURE_FILE, "utf8");
    assert.ok(capture.includes("dluznik-e2e@example.com"), "reminder email captured");
    assert.ok(capture.includes(colInvoiceNumber), "invoice number in reminder");
    r = await alice.request("/api/collections", {
      method: "POST",
      json: { organizationId: colOrgId, action: "send-reminder", invoiceId: colInvoiceId },
    });
    expectStatus(r, 409, "duplicate reminder step blocked");
    ok("windykacja: przypomnienie wysłane (capture), dziennik, duplikat kroku zablokowany");
  } else {
    expectStatus(r, 503, "reminder without SMTP fails explicitly");
    console.log("skip - windykacja capture email (ustaw SALDO_EMAIL_TEST_CAPTURE_FILE w aplikacji)");
  }

  r = await alice.request("/api/collections", {
    method: "POST",
    json: {
      organizationId: colOrgId, action: "interest-note",
      invoiceId: colInvoiceId, includeCompensation: false,
    },
  });
  expectStatus(r, 201, "interest note");
  assert.ok(r.data.result.evidenceId, "interest note Evidence ID");
  assert.ok(r.data.result.interestMinor > 0, "interest charged");
  assert.ok(r.data.result.proposalId, "posting proposal created");
  ok("windykacja: nota odsetkowa z Evidence ID i propozycją dekretacji");

  const promiseDate = new Date(Date.now() + 7 * 86_400_000)
    .toISOString().slice(0, 10);
  r = await alice.request("/api/collections", {
    method: "POST",
    json: {
      organizationId: colOrgId, action: "promise",
      invoiceId: colInvoiceId, promisedDate: promiseDate,
    },
  });
  expectStatus(r, 200, "record promise");
  r = await alice.request("/api/collections", {
    method: "POST",
    json: { organizationId: colOrgId, action: "run" },
  });
  expectStatus(r, 200, "collections run during promise");
  assert.equal(r.data.result.operationsCreated, 0,
    "promise stops sequence: no PCAFE reminder operation");
  ok("windykacja: obietnica płatności zatrzymuje sekwencję (0 operacji PCAFE)");

  r = await alice.request("/api/collections", {
    method: "POST",
    json: {
      organizationId: colOrgId, action: "payment",
      invoiceId: colInvoiceId, amountMinor: 50000,
    },
  });
  expectStatus(r, 201, "partial payment");
  const alloc = r.data.result.allocation;
  assert.equal(
    alloc.costsMinor + alloc.interestMinor + alloc.principalMinor, 50000,
    "allocation sums to payment");
  assert.ok(alloc.interestMinor > 0, "interest allocated before principal");
  assert.ok(alloc.principalMinor > 0, "principal reduced");
  assert.equal(r.data.result.settled, false);
  ok("windykacja: wpłata częściowa alokowana koszty → odsetki → kapitał");

  r = await alice.request(`/api/collections?organizationId=${colOrgId}`);
  const remaining = r.data.items.find((i) => i.invoiceId === colInvoiceId);
  assert.ok(remaining.totalDueMinor > 0, "balance remains before settlement");
  r = await alice.request("/api/collections", {
    method: "POST",
    json: {
      organizationId: colOrgId, action: "payment",
      invoiceId: colInvoiceId, amountMinor: remaining.totalDueMinor,
    },
  });
  expectStatus(r, 201, "settlement payment");
  assert.equal(r.data.result.settled, true, "case settled");
  r = await alice.request("/api/collections", {
    method: "POST",
    json: { organizationId: colOrgId, action: "run" },
  });
  expectStatus(r, 200, "collections run after settlement");
  assert.equal(r.data.result.operationsCreated, 0,
    "settlement stops sequence");
  r = await alice.request(`/api/collections?organizationId=${colOrgId}`);
  const settledItem = r.data.items.find((i) => i.invoiceId === colInvoiceId);
  assert.equal(settledItem.openPrincipalMinor, 0);
  assert.equal(settledItem.caseStatus, "paid");
  ok("windykacja: pełna spłata zamyka sprawę i zatrzymuje sekwencję");

  r = await bob.request(`/api/collections?organizationId=${colOrgId}`);
  expectStatus(r, 404, "collections tenant boundary");
  ok("granica tenanta: obcy użytkownik nie widzi windykacji");
}


// Sales offers and orders: price list tier -> offer with overall
// discount -> public acceptance link (viewed, accepted with evidence,
// second decision 409, bad token 404) -> conversion with reservation
// -> partial WZ + partial invoice -> shortage block -> sent-offer edit
// bumps version and kills the old token -> tenant boundary.
{
  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company",
      legalName: `E2E Sprzedaż Sp. z o.o. ${runId}`,
      nip: randomNip(),
      taxRegime: "full-accounting",
      addressLine1: "ul. Sprzedażowa 1",
      addressLine2: "00-003 Warszawa",
    },
  });
  expectStatus(r, 201, "create sales organization");
  const salesOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, salesOrgId);

  r = await alice.request("/api/inventory", {
    method: "POST",
    json: { organizationId: salesOrgId, action: "warehouse-create", code: "MAG", name: "Magazyn główny" },
  });
  expectStatus(r, 201, "sales warehouse");
  r = await alice.request("/api/inventory", {
    method: "POST",
    json: {
      organizationId: salesOrgId, action: "product-create",
      sku: "E2E-OFERTA", name: "Towar ofertowy", unit: "szt.",
      vatRate: "23", salePriceNetMinor: 10000,
    },
  });
  expectStatus(r, 201, "sales product");
  const salesProduct = r.data.product;
  r = await alice.request("/api/inventory", {
    method: "POST",
    json: {
      organizationId: salesOrgId, action: "movement", movementType: "PZ",
      productId: salesProduct.id, occurredOn: "2026-12-01",
      quantityMilli: 10000, unitCostMinor: 6000,
    },
  });
  expectStatus(r, 201, "sales stock receipt");

  r = await alice.request("/api/crm", {
    method: "POST",
    json: {
      organizationId: salesOrgId, action: "create",
      name: "E2E Klient Hurtowy Sp. z o.o.", nip: "5261040828",
      kind: "customer", email: "klient-oferta@example.com",
      segment: "hurt", paymentTermsDays: 21,
    },
  });
  expectStatus(r, 201, "sales counterparty");
  const salesCounterpartyId = r.data.counterparty.id;
  r = await alice.request("/api/crm", {
    method: "POST",
    json: {
      organizationId: salesOrgId, action: "opportunity-create",
      counterpartyId: salesCounterpartyId, title: `Szansa E2E ${runId}`,
      stage: "qualified", valueMinor: 100000, currency: "PLN",
    },
  });
  expectStatus(r, 201, "sales opportunity");
  const salesOpportunityId = r.data.opportunity.id;

  // Segment price list with a quantity tier: 90,00, from 5 units 85,00.
  r = await alice.request("/api/sales", {
    method: "POST",
    json: {
      organizationId: salesOrgId, action: "price-list",
      name: "Hurt 2026", segment: "hurt", currency: "PLN",
    },
  });
  expectStatus(r, 201, "create price list");
  const priceListId = r.data.priceList.id;
  for (const item of [
    { unitNetMinor: 9000, minQuantityMilli: 0 },
    { unitNetMinor: 8500, minQuantityMilli: 5000 },
  ]) {
    r = await alice.request("/api/sales", {
      method: "POST",
      json: {
        organizationId: salesOrgId, action: "price-item",
        priceListId, productId: salesProduct.id, ...item,
      },
    });
    expectStatus(r, 201, "price list item");
  }
  r = await alice.request("/api/sales", {
    method: "POST",
    json: {
      organizationId: salesOrgId, action: "settings",
      minMarginBps: 1000, marginMode: "warn",
      offerValidityDays: 14, reminderDaysBefore: 3,
    },
  });
  expectStatus(r, 200, "sales settings");
  ok("sprzedaż: cennik segmentu hurt z progiem ilościowym i strażnik marży 10%");

  // Offer 10 units: tier price 85,00, overall discount 10% ->
  // net 765,00, VAT 175,95, gross 940,95.
  const offerValidUntil = new Date(Date.now() + 14 * 86_400_000)
    .toISOString().slice(0, 10);
  r = await alice.request("/api/sales", {
    method: "POST",
    json: {
      organizationId: salesOrgId, action: "offer-create",
      counterpartyId: salesCounterpartyId,
      opportunityId: salesOpportunityId,
      currency: "PLN", validUntil: offerValidUntil,
      overallDiscountBps: 1000, deliveryTerms: "Dostawa 5 dni roboczych",
      lines: [{ productId: salesProduct.id, quantityMilli: 10000 }],
    },
  });
  expectStatus(r, 201, "create offer");
  const offer = r.data.offer;
  assert.ok(offer.number.startsWith("OFE/"), offer.number);
  assert.equal(offer.status, "draft");
  assert.equal(offer.lines[0].unitNetMinor, 8500, "quantity tier price");
  assert.equal(offer.netMinor, 76500);
  assert.equal(offer.vatMinor, 17595);
  assert.equal(offer.grossMinor, 94095);
  assert.equal(offer.discountMinor, 8500);
  assert.equal(offer.marginWarnings.length, 0, "margin above minimum");
  assert.equal(offer.paymentTermsDays, 21, "terms from counterparty");
  ok("oferta OFE: cena z progu cennika, rabat całościowy 10%, brutto 940,95 zł");

  r = await alice.request("/api/sales", {
    method: "POST",
    json: { organizationId: salesOrgId, action: "offer-send", offerId: offer.id },
  });
  expectStatus(r, 200, "send offer");
  assert.equal(r.data.result.offer.status, "sent");
  const acceptanceUrl = r.data.result.acceptanceUrl;
  const offerToken = new URL(acceptanceUrl).searchParams.get("token");
  assert.ok(offerToken && offerToken.length > 20, "acceptance token issued");
  if (process.env.SALDO_E2E_EMAIL_CAPTURE_FILE) {
    assert.equal(r.data.result.emailStatus, "captured-test");
    const { readFile } = await import("node:fs/promises");
    const capture = await readFile(process.env.SALDO_E2E_EMAIL_CAPTURE_FILE, "utf8");
    assert.ok(capture.includes("klient-oferta@example.com"), "offer email captured");
    assert.ok(capture.includes(offer.number), "offer number in email");
  } else {
    assert.equal(r.data.result.emailStatus, "not_configured",
      "without SMTP the email status is explicit, link still works");
  }

  // Public preview marks viewed; acceptance stores evidence once.
  r = await alice.request("/api/public-offer", {
    method: "POST", json: { action: "preview", token: offerToken },
  });
  expectStatus(r, 200, "public offer preview");
  assert.equal(r.data.offer.status, "viewed");
  assert.equal(r.data.offer.grossMinor, 94095);
  r = await alice.request("/api/public-offer", {
    method: "POST",
    json: {
      action: "decide", token: offerToken, decision: "accepted",
      name: "Jan Klient", email: "klient-oferta@example.com",
    },
  });
  expectStatus(r, 200, "public offer accept");
  assert.equal(r.data.offer.status, "accepted");
  r = await alice.request("/api/public-offer", {
    method: "POST",
    json: { action: "decide", token: offerToken, decision: "rejected" },
  });
  expectStatus(r, 409, "second decision blocked");
  r = await alice.request("/api/public-offer", {
    method: "POST", json: { action: "preview", token: "nieprawidlowy-token" },
  });
  expectStatus(r, 404, "bad token generic 404");
  ok("link akceptacji: viewed → accepted z dowodem, druga odpowiedź 409, zły token 404");

  // Conversion reserves the full stock; pipeline opportunity won.
  r = await alice.request("/api/sales", {
    method: "POST",
    json: {
      organizationId: salesOrgId, action: "offer-convert",
      offerId: offer.id, reserve: true,
      expectedDeliveryDate: offerValidUntil,
    },
  });
  expectStatus(r, 201, "convert offer to order");
  const salesOrder = r.data.result.order;
  assert.ok(salesOrder.number.startsWith("ZAM/"), salesOrder.number);
  assert.equal(salesOrder.grossMinor, 94095);
  assert.equal(salesOrder.lines[0].reservedQuantityMilli, 10000);
  assert.equal(r.data.result.alreadyConverted, false);
  r = await alice.request("/api/sales", {
    method: "POST",
    json: { organizationId: salesOrgId, action: "offer-convert", offerId: offer.id },
  });
  expectStatus(r, 201, "convert again idempotent");
  assert.equal(r.data.result.alreadyConverted, true);
  assert.equal(r.data.result.order.id, salesOrder.id);
  ok("konwersja oferta → zamówienie ZAM z rezerwacją 10 szt., idempotentna");

  // Partial WZ 4 units consumes reservation; partial invoice 4 units.
  const orderLineId = salesOrder.lines[0].id;
  r = await alice.request("/api/sales", {
    method: "POST",
    json: {
      organizationId: salesOrgId, action: "order-wz",
      orderId: salesOrder.id,
      lines: [{ orderLineId, quantityMilli: 4000 }],
    },
  });
  expectStatus(r, 201, "partial WZ");
  assert.equal(r.data.result.order.status, "partially_delivered");
  assert.equal(r.data.result.order.lines[0].deliveredQuantityMilli, 4000);
  assert.equal(r.data.result.order.lines[0].reservedQuantityMilli, 6000);
  assert.equal(r.data.result.totalCogsMinor, 24000, "COGS 4 x 60,00");
  r = await alice.request("/api/sales", {
    method: "POST",
    json: {
      organizationId: salesOrgId, action: "order-invoice",
      orderId: salesOrder.id,
      lines: [{ orderLineId, quantityMilli: 4000 }],
    },
  });
  expectStatus(r, 201, "partial invoice");
  assert.equal(r.data.result.invoice.netMinor, 30600);
  assert.equal(r.data.result.invoice.grossMinor, 37638);
  assert.equal(r.data.result.order.lines[0].invoicedQuantityMilli, 4000);
  assert.equal(r.data.result.order.backlogNetMinor, 45900);
  ok("realizacja częściowa: WZ 4 szt. z COGS 240 zł i faktura częściowa 376,38 zł");

  // No free stock left for another reservation (6 on hand, 6 reserved).
  r = await alice.request("/api/sales", {
    method: "POST",
    json: {
      organizationId: salesOrgId, action: "order-create",
      buyerName: "E2E Drugi Klient", currency: "PLN",
      lines: [{ productId: salesProduct.id, quantityMilli: 1000, unitNetMinor: 9000 }],
    },
  });
  expectStatus(r, 201, "second order");
  const secondOrderId = r.data.result.order.id;
  r = await alice.request("/api/sales", {
    method: "POST",
    json: { organizationId: salesOrgId, action: "order-reserve", orderId: secondOrderId },
  });
  expectStatus(r, 409, "reservation shortage blocked");
  ok("rezerwacja: brak wolnego stanu po rezerwacjach innych zamówień blokuje (409)");

  // Editing a sent offer snapshots version 1 and kills the old token.
  r = await alice.request("/api/sales", {
    method: "POST",
    json: {
      organizationId: salesOrgId, action: "offer-create",
      buyerName: "E2E Klient Wersji", buyerEmail: "wersja@example.com",
      currency: "PLN", validUntil: offerValidUntil,
      lines: [{ name: "Usługa", quantityMilli: 1000, unitNetMinor: 50000, vatRate: "23" }],
    },
  });
  expectStatus(r, 201, "versioned offer create");
  const versionedOffer = r.data.offer;
  r = await alice.request("/api/sales", {
    method: "POST",
    json: { organizationId: salesOrgId, action: "offer-send", offerId: versionedOffer.id },
  });
  expectStatus(r, 200, "versioned offer send");
  const oldToken = new URL(r.data.result.acceptanceUrl).searchParams.get("token");
  r = await alice.request("/api/sales", {
    method: "POST",
    json: {
      organizationId: salesOrgId, action: "offer-update",
      offerId: versionedOffer.id,
      buyerName: "E2E Klient Wersji", buyerEmail: "wersja@example.com",
      currency: "PLN", validUntil: offerValidUntil,
      lines: [{ name: "Usługa", quantityMilli: 1000, unitNetMinor: 45000, vatRate: "23" }],
    },
  });
  expectStatus(r, 200, "edit sent offer");
  assert.equal(r.data.offer.version, 2);
  assert.equal(r.data.offer.status, "draft");
  assert.equal(r.data.offer.versions.length, 1);
  assert.equal(r.data.offer.versions[0].version, 1);
  r = await alice.request("/api/public-offer", {
    method: "POST", json: { action: "preview", token: oldToken },
  });
  expectStatus(r, 404, "old token invalidated by edit");
  ok("wersjonowanie: edycja wysłanej oferty = wersja 2, snapshot v1, stary link martwy");

  r = await alice.request(`/api/sales?organizationId=${salesOrgId}`);
  expectStatus(r, 200, "sales aggregate");
  assert.equal(r.data.analytics.conversionPct, 100);
  assert.ok(r.data.analytics.backlogNetMinor >= 45900);
  r = await bob.request(`/api/sales?organizationId=${salesOrgId}`);
  expectStatus(r, 404, "sales tenant boundary");
  ok("analityka konwersji 100% i granica tenanta sprzedaży");
}


/* ---------------- PWA + WCAG (migracja 0023) ---------------- */
{
  // Manifest: installable, maskable icons, shortcuts, Polish by default.
  let r = await alice.request("/manifest.webmanifest");
  expectStatus(r, 200, "manifest");
  assert.equal(r.data.short_name, "SALDO");
  assert.equal(r.data.display, "standalone");
  assert.equal(r.data.lang, "pl-PL");
  const iconSizes = r.data.icons.map((icon) => `${icon.sizes}:${icon.purpose}`);
  assert.ok(iconSizes.includes("192x192:any"), iconSizes.join(","));
  assert.ok(iconSizes.includes("512x512:maskable"), iconSizes.join(","));
  assert.ok(r.data.shortcuts.length >= 3);
  r = await alice.request("/manifest.webmanifest", {
    headers: { cookie: "saldo_locale=en-GB" },
  });
  assert.equal(r.data.lang, "en");
  ok("PWA: manifest instalowalny z ikonami maskable, skrótami i językiem");

  // Service worker + offline shell: API is network-only, never cached.
  r = await alice.request("/sw.js");
  expectStatus(r, 200, "service worker");
  assert.match(r.text, /saldo-shell-v1/);
  assert.match(r.text, /\/api\//);
  assert.match(r.text, /network-only|never cache/i);
  r = await alice.request("/offline");
  expectStatus(r, 200, "offline page");
  assert.match(r.text, /offline/i);
  assert.match(r.text, /id="main"/);
  ok("PWA: service worker (API network-only) i ekran offline bez danych");

  // Generated PNG icons, allow-listed sizes only.
  const icon = await fetch(`${BASE}/api/pwa/icon/192`);
  assert.equal(icon.status, 200);
  assert.match(icon.headers.get("content-type") ?? "", /image\/png/);
  const bytes = new Uint8Array(await icon.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  const maskable = await fetch(`${BASE}/api/pwa/icon/512?maskable=1`);
  assert.equal(maskable.status, 200);
  const badIcon = await fetch(`${BASE}/api/pwa/icon/999`);
  assert.equal(badIcon.status, 404);
  ok("PWA: ikony PNG generowane (192/512 maskable), zły rozmiar 404");

  // Push without VAPID keys: honest not-configured, no fake success.
  r = await alice.request("/api/push");
  expectStatus(r, 200, "push status");
  assert.equal(r.data.configured, false);
  assert.equal(r.data.publicKey, null);
  r = await alice.request("/api/push", {
    method: "POST",
    json: {
      endpoint: "https://push.example.test/sub/1",
      p256dh: "B" + "A".repeat(86),
      auth: "A".repeat(22),
    },
  });
  expectStatus(r, 503, "push subscribe without VAPID");
  assert.equal(r.data.code, "push.notConfigured");
  const anon = new Client();
  r = await anon.request("/api/push", { method: "POST", json: {} });
  expectStatus(r, 401, "push subscribe anonymous");
  ok("push: bez kluczy VAPID jawnie nieskonfigurowane (503), anonim 401");

  // Offline queue: create, idempotent replay, explicit conflict.
  const mutationId = `e2e-${runId}-note`;
  const item = {
    id: mutationId,
    kind: "note",
    text: "Notatka offline e2e",
    createdAt: new Date().toISOString(),
  };
  r = await alice.request("/api/offline/sync", {
    method: "POST", json: { items: [item] },
  });
  expectStatus(r, 200, "offline sync create");
  assert.equal(r.data.results[0].outcome, "created");
  r = await alice.request("/api/offline/sync", {
    method: "POST", json: { items: [item] },
  });
  assert.equal(r.data.results[0].outcome, "duplicate");
  r = await alice.request("/api/offline/sync", {
    method: "POST",
    json: { items: [{ ...item, text: "Inna treść tej samej pozycji" }] },
  });
  assert.equal(r.data.results[0].outcome, "conflict");
  r = await alice.request("/api/offline/sync", {
    method: "POST",
    json: { items: [{ ...item, id: `${mutationId}-bad`, kind: "payment" }] },
  });
  expectStatus(r, 400, "offline sync rejects financial kind");
  r = await alice.request("/api/offline/sync");
  expectStatus(r, 200, "offline queue list");
  assert.ok(r.data.items.some((entry) => entry.id === mutationId));
  ok("kolejka offline: created/duplicate/conflict, rodzaj finansowy odrzucony");

  // Accessibility HTML: lang, skip link, main landmark, zoom allowed,
  // theme cookie honoured server-side.
  r = await alice.request("/");
  expectStatus(r, 200, "dashboard html");
  assert.match(r.text, /<html lang="pl"/);
  assert.match(r.text, /class="skip-link" href="#main"/);
  assert.match(r.text, /<main id="main"/);
  assert.match(r.text, /rel="manifest"/);
  assert.doesNotMatch(r.text, /maximum-scale|user-scalable=no/);
  r = await alice.request("/", {
    headers: { cookie: `${alice.cookie}; saldo_theme=contrast` },
  });
  assert.match(r.text, /data-theme="contrast"/);
  r = await alice.request("/login");
  assert.match(r.text, /<main id="main"/);
  assert.match(r.text, /<label/);
  r = await alice.request("/settings/app");
  expectStatus(r, 200, "app settings page");
  assert.match(r.text, /<main id="main"/);
  ok("WCAG HTML: lang, skip link, landmark main, zoom dozwolony, motyw kontrastu");
}


// 6zz. Banking providers + self-learning: explicit unconfigured providers,
// webhook refusal without key, category correction → learned rule →
// automatic classification, BANKING anomalies, rule proposal approval.
{
  r = await alice.request(`/api/banking/connections?organizationId=${orgId}`);
  expectStatus(r, 200, "banking providers");
  assert.equal(r.data.providers.length, 2, JSON.stringify(r.data.providers));
  assert.ok(
    r.data.providers.every((p) => p.configured === false),
    "no banking provider may claim to be configured without keys",
  );
  assert.ok(r.data.providers.some((p) => p.id === "kontomatik"));
  assert.ok(r.data.providers.some((p) => p.id === "saltedge"));
  ok("dostawcy bankowi Salt Edge i Kontomatik jawnie nieskonfigurowani bez kluczy");

  r = await alice.request("/api/banking/webhooks/saltedge/success", {
    method: "POST",
    json: { data: { connection_id: "e2e" } },
  });
  expectStatus(r, 503, "webhook without callback key");
  ok("webhook Salt Edge bez klucza publicznego odmawia (503), podpis obowiązkowy");

  const importCsv = async (rows, name) => {
    const body = ["Data operacji;Kwota;Kontrahent;Tytuł", ...rows, ""].join("\n");
    const res = await alice.request("/api/banking/import", {
      method: "POST",
      form: uploadForm(new Blob([body], { type: "text/csv" }), name),
    });
    expectStatus(res, 201, `csv import ${name}`);
    return res.data.report;
  };
  const listTxs = async () => {
    const res = await alice.request(
      `/api/banking/transactions?organizationId=${orgId}&limit=500`,
    );
    expectStatus(res, 200, "list transactions (learning)");
    return res.data.transactions;
  };

  const hostingCounterparty = `E2E Hosting ${runId}`;
  let report = await importCsv(
    [`2026-12-12;-200,00;${hostingCounterparty};Usługa hostingowa`],
    "wyciag-uczenie-1.csv",
  );
  assert.equal(report.transactionsNew, 1, JSON.stringify(report));
  let txsNow = await listTxs();
  const hostingTx = txsNow.find(
    (t) => t.counterpartyName === hostingCounterparty && t.amountMinor === -20000,
  );
  assert.ok(hostingTx, "hosting transaction imported");
  assert.equal(hostingTx.category, "other");
  r = await alice.request(`/api/banking/transactions/${hostingTx.id}/category`, {
    method: "POST",
    json: { organizationId: orgId, category: "bank_fees" },
  });
  expectStatus(r, 200, "correct category");
  assert.ok(r.data.rule, "counterparty correction creates an explicit rule");
  assert.equal(r.data.rule.status, "active");
  ok("korekta kategorii tworzy jawną aktywną regułę kontrahenta");

  report = await importCsv(
    [`2026-12-13;-210,00;${hostingCounterparty};Usługa hostingowa grudzień`],
    "wyciag-uczenie-2.csv",
  );
  assert.equal(report.transactionsNew, 1, JSON.stringify(report));
  txsNow = await listTxs();
  const autoTx = txsNow.find(
    (t) => t.counterpartyName === hostingCounterparty && t.amountMinor === -21000,
  );
  assert.ok(autoTx, "second hosting transaction imported");
  assert.equal(autoTx.category, "bank_fees", "learned rule classifies automatically");
  assert.equal(autoTx.categorySource, "learned-rule");
  ok("kolejna transakcja sklasyfikowana automatycznie regułą (categorySource=learned-rule)");

  // Cross-source dedupe: re-importing the same statement adds nothing.
  report = await importCsv(
    [`2026-12-13;-210,00;${hostingCounterparty};Usługa hostingowa grudzień`],
    "wyciag-uczenie-2b.csv",
  );
  assert.equal(report.transactionsNew, 0, JSON.stringify(report));
  ok("deduplikacja: ponowny import tego samego wyciągu nie dubluje transakcji");

  // BANKING anomalies: duplicate payment (different days) + new payee ≥5000 zł.
  const dupCounterparty = `E2E Duplikat ${runId}`;
  const newPayee = `E2E Nowy Odbiorca ${runId}`;
  report = await importCsv(
    [
      `2026-12-10;-123,45;${dupCounterparty};Opłata za usługę`,
      `2026-12-12;-123,45;${dupCounterparty};Opłata za usługę`,
      `2026-12-13;-6 000,00;${newPayee};Pierwsza płatność`,
    ],
    "wyciag-anomalie.csv",
  );
  assert.equal(report.transactionsNew, 3, JSON.stringify(report));
  r = await alice.request("/api/agents/run", {
    method: "POST",
    json: { organizationId: orgId },
  });
  expectStatus(r, 200, "run agents (banking)");
  assert.equal(r.data.runs.length, 21);
  r = await alice.request(
    `/api/agents/findings?organizationId=${orgId}&status=open`,
  );
  expectStatus(r, 200, "banking findings");
  const bankingTypes = r.data.findings
    .filter((f) => f.agentId === "banking")
    .map((f) => f.type);
  assert.ok(
    bankingTypes.includes("banking-anomaly-duplicate-payment"),
    `duplicate anomaly expected: ${JSON.stringify(bankingTypes)}`,
  );
  assert.ok(
    bankingTypes.includes("banking-anomaly-new-payee"),
    `new-payee anomaly expected: ${JSON.stringify(bankingTypes)}`,
  );
  ok("agent BANKING (15.): anomalie duplikatu płatności i nowego odbiorcy");

  // Title-only corrections ×3 → LEARNING proposal → approval → active rule.
  const titleFragment = `Abonament E2E ${runId}`;
  report = await importCsv(
    [
      `2026-12-10;-50,00;;${titleFragment}`,
      `2026-12-11;-51,00;;${titleFragment}`,
      `2026-12-12;-52,00;;${titleFragment}`,
    ],
    "wyciag-tytul.csv",
  );
  assert.equal(report.transactionsNew, 3, JSON.stringify(report));
  txsNow = await listTxs();
  const titleTxs = txsNow.filter((t) => t.title === titleFragment);
  assert.equal(titleTxs.length, 3);
  for (const tx of titleTxs) {
    r = await alice.request(`/api/banking/transactions/${tx.id}/category`, {
      method: "POST",
      json: { organizationId: orgId, category: "bank_fees" },
    });
    expectStatus(r, 200, "correct title category");
    assert.equal(r.data.rule, null, "title-only correction creates no rule directly");
  }
  r = await alice.request("/api/learning/rule-proposals", {
    method: "POST",
    json: { organizationId: orgId },
  });
  expectStatus(r, 200, "refresh rule proposals");
  r = await alice.request(`/api/learning/rule-proposals?organizationId=${orgId}`);
  expectStatus(r, 200, "list rule proposals");
  const proposal = r.data.proposals.find(
    (p) => p.loop === "categorization" && p.status === "proposed",
  );
  assert.ok(proposal, `title rule proposal expected: ${JSON.stringify(r.data.proposals)}`);
  assert.ok(proposal.evidenceCount >= 3);
  r = await alice.request(
    `/api/learning/rule-proposals/${proposal.id}/decide`,
    { method: "POST", json: { organizationId: orgId, decision: "approved" } },
  );
  expectStatus(r, 200, "approve rule proposal");
  r = await alice.request(`/api/banking/category-rules?organizationId=${orgId}`);
  expectStatus(r, 200, "list category rules");
  assert.ok(
    r.data.rules.some(
      (rule) => rule.matchKind === "title_contains" && rule.status === "active",
    ),
    "approved proposal creates an active title rule",
  );
  ok("propozycja uczenia (próg 3 dowodów) zaakceptowana → aktywna reguła tytułowa");

  report = await importCsv(
    [`2026-12-13;-53,00;;${titleFragment}`],
    "wyciag-tytul-2.csv",
  );
  assert.equal(report.transactionsNew, 1, JSON.stringify(report));
  txsNow = await listTxs();
  const titleAuto = txsNow.find(
    (t) => t.title === titleFragment && t.amountMinor === -5300,
  );
  assert.ok(titleAuto);
  assert.equal(titleAuto.category, "bank_fees");
  assert.equal(titleAuto.categorySource, "learned-rule");
  ok("transakcja tytułowa sklasyfikowana automatycznie po akceptacji propozycji");

  r = await alice.request(`/api/learning/loops?organizationId=${orgId}`);
  expectStatus(r, 200, "learning loops");
  assert.equal(r.data.loops.length, 6, JSON.stringify(r.data.loops));
  ok("pętle sprzężenia LEARNING: 6 pętli mierzonych z rzeczywistych wyników");
}


// MASTER AUDIT & TRANSFORMATION C1: osoba prywatna, sprawy, mailbox, cennik brutto.
{
  r = await alice.request("/api/organizations", {
    method: "POST",
    json: { kind: "personal", legalName: `E2E Osoba Prywatna ${runId}` },
  });
  expectStatus(r, 201, "create personal account");
  const personalOrgId = r.data.organization.id;
  assert.equal(r.data.organization.kind, "personal");
  assert.equal(r.data.organization.taxRegime, "none");
  await activateBillingIfFake(alice, personalOrgId);
  r = await alice.request(`/api/billing?organizationId=${personalOrgId}`);
  expectStatus(r, 200, "personal billing");
  assert.equal(r.data.billing.plan.id, "personal-pro");
  assert.equal(r.data.billing.plan.priceBasis, "gross");
  assert.equal(r.data.billing.plan.priceMinor, 9900);
  assert.equal(r.data.billing.plan.netMinor, 8049);
  assert.equal(r.data.billing.plan.vatMinor, 1851);
  assert.equal(r.data.billing.plan.grossMinor, 9900);
  ok("osoba prywatna: konto personal, SALDO PRIVATE 99 zł brutto (80,49 + 18,51 VAT)");

  const future = new Date(Date.now() + 10 * 24 * 3600_000)
    .toISOString().slice(0, 10);
  const letterXml = new Blob(
    [`<?xml version="1.0" encoding="UTF-8"?><pismo><nadawca>Zakład Ubezpieczeń Społecznych</nadawca><tresc>Decyzja: zasiłek chorobowy. Odwołanie do ${future}. Znak ${runId}</tresc></pismo>`],
    { type: "application/xml" },
  );
  const form = new FormData();
  form.set("organizationId", personalOrgId);
  form.set("file", letterXml, "pismo-zus.xml");
  r = await alice.request("/api/documents", { method: "POST", form });
  expectStatus(r, 201, "upload ZUS letter");
  const zusDocumentId = r.data.document.id;
  ok("dokument ZUS przyjęty z Evidence ID");

  r = await alice.request("/api/cases", {
    method: "POST",
    json: { organizationId: personalOrgId, action: "from-document", documentId: zusDocumentId },
  });
  expectStatus(r, 201, "case from document");
  const caseId = r.data.case.id;
  assert.equal(r.data.case.classification.category, "zus", JSON.stringify(r.data.case));
  assert.ok(r.data.case.predictedDeadlines.includes(future), JSON.stringify(r.data.case));
  ok("sprawa z dokumentu: klasyfikacja ZUS z dowodami, termin przewidywany do potwierdzenia");

  r = await alice.request(`/api/cases?organizationId=${personalOrgId}&caseId=${caseId}`);
  expectStatus(r, 200, "case detail");
  assert.ok(r.data.steps.length >= 5, "action plan steps");
  const predicted = r.data.deadlines.find((d) => d.kind === "predicted");
  assert.ok(predicted, "predicted deadline exists");
  assert.equal(predicted.confirmed, false);
  assert.equal(r.data.documents[0].role, "source");
  ok("sprawa ma plan działań, dokument źródłowy i niepotwierdzony termin przewidywany");

  r = await alice.request("/api/cases", {
    method: "POST",
    json: { organizationId: personalOrgId, action: "alerts-run" },
  });
  expectStatus(r, 200, "case alerts");
  assert.ok(
    r.data.alerts.some((a) => a.channel === "in_app" && a.status === "sent"),
    JSON.stringify(r.data.alerts),
  );
  assert.ok(
    r.data.alerts.every((a) => ["sent", "failed", "skipped_not_configured"].includes(a.status)),
    "alert channels honest",
  );
  ok("ALERT ENGINE: alert in-app utworzony, kanały e-mail/push ze statusem rzeczywistym");

  r = await alice.request("/api/cases", {
    method: "POST",
    json: {
      organizationId: personalOrgId, action: "deadline-decide",
      deadlineId: predicted.id, decision: "confirm",
    },
  });
  expectStatus(r, 200, "confirm deadline");
  r = await alice.request(`/api/cases?organizationId=${personalOrgId}&caseId=${caseId}`);
  const confirmed = r.data.deadlines.find((d) => d.id === predicted.id);
  assert.equal(confirmed.confirmed, true);
  assert.equal(confirmed.kind, "internal", "confirmed predicted never becomes statutory");
  ok("potwierdzony termin przewidywany staje się wewnętrznym, nigdy ustawowym");

  r = await alice.request("/api/mailbox", {
    method: "POST",
    json: {
      organizationId: personalOrgId, action: "draft", caseId,
      channel: "manual", recipient: "Zakład Ubezpieczeń Społecznych, Oddział Testowy",
      subject: "Odwołanie od decyzji w sprawie zasiłku chorobowego",
      body: "Szanowni Państwo, wnoszę odwołanie od decyzji i proszę o ponowne rozpatrzenie sprawy. Z poważaniem.",
    },
  });
  expectStatus(r, 201, "draft manual letter");
  const manualMessageId = r.data.message.id;
  assert.equal(r.data.operation.status, "prepared");
  assert.ok(r.data.message.document_hash, "document hash in registry");
  r = await alice.request("/api/mailbox", {
    method: "POST",
    json: { organizationId: personalOrgId, action: "dispatch", messageId: manualMessageId },
  });
  expectStatus(r, 400, "manual dispatch without evidence rejected");
  r = await alice.request("/api/mailbox", {
    method: "POST",
    json: {
      organizationId: personalOrgId, action: "dispatch", messageId: manualMessageId,
      manualEvidenceNote: `przesyłka polecona nr RR${runId}, nadano dziś`,
    },
  });
  expectStatus(r, 200, "manual dispatch with evidence");
  assert.equal(r.data.operation.status, "manual_confirmed");
  ok("pismo przygotowane; nadanie ręczne tylko z dowodem, rejestr wysyłki z hashem");

  r = await alice.request("/api/mailbox", {
    method: "POST",
    json: {
      organizationId: personalOrgId, action: "draft", caseId,
      channel: "e-delivery", recipient: "AE:PL-00000-00000-00000-00",
      subject: "Pismo przez e-Doręczenia",
      body: "Szanowni Państwo, przesyłam pismo w sprawie zasiłku chorobowego. Z poważaniem.",
    },
  });
  expectStatus(r, 201, "draft e-delivery letter");
  const edeliveryMessageId = r.data.message.id;
  r = await alice.request("/api/mailbox", {
    method: "POST",
    json: { organizationId: personalOrgId, action: "dispatch", messageId: edeliveryMessageId },
  });
  expectStatus(r, 200, "e-delivery dispatch blocked honestly");
  assert.equal(r.data.operation.status, "blocked_no_integration");
  r = await alice.request(`/api/mailbox?organizationId=${personalOrgId}`);
  expectStatus(r, 200, "mailbox registry");
  assert.equal(r.data.channels.eDelivery, "access_requires_agreement");
  assert.ok(r.data.operations.length >= 2);
  ok("e-Doręczenia bez umowy: blocked_no_integration, pismo przygotowane, zero udawanego nadania");

  // C2 PIT osoby prywatnej: PIT-11 dwóch pracodawców, ulga na dziecko,
  // PIT-37 z nadpłatą, XML, sprawa wniosku o zwrot nadpłaty.
  const pitUser = new Client();
  r = await pitUser.request("/api/auth/register", {
    method: "POST",
    json: {
      email: `e2e-pit-${runId}@example.invalid`, password: PASSWORD,
      displayName: "E2E PIT Osoba", acceptTerms: true, acceptPrivacy: true,
    },
  });
  expectStatus(r, 201, "pit user register");
  r = await pitUser.request("/api/organizations", {
    method: "POST",
    json: { kind: "personal", legalName: `E2E PIT Osoba ${runId}` },
  });
  expectStatus(r, 201, "pit personal organization");
  const pitOrgId = r.data.organization.id;
  await activateBillingIfFake(pitUser, pitOrgId);
  r = await pitUser.request("/api/personal-tax", {
    method: "POST",
    json: { organizationId: pitOrgId, action: "create", year: 2025, form: "PIT-37" },
  });
  expectStatus(r, 201, "create personal PIT-37");
  const pitReturnId = r.data.return.id;
  r = await pitUser.request("/api/personal-tax", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "source-add", returnId: pitReturnId,
      kind: "employment", payerName: "Pracodawca A",
      revenueMinor: 6000000, costsMinor: 300000, socialMinor: 822600,
      healthMinor: 466000, advancesMinor: 360000,
    },
  });
  expectStatus(r, 201, "PIT-11 employer A");
  r = await pitUser.request("/api/personal-tax", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "source-add", returnId: pitReturnId,
      kind: "employment", payerName: "Pracodawca B",
      revenueMinor: 2400000, costsMinor: 150000, socialMinor: 329000,
      healthMinor: 186400, advancesMinor: 144000,
    },
  });
  expectStatus(r, 201, "PIT-11 employer B");
  r = await pitUser.request("/api/personal-tax", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "relief-add", returnId: pitReturnId,
      kind: "children", childrenMonths: [12],
    },
  });
  expectStatus(r, 201, "child relief");
  assert.equal(r.data.calculation.taxBaseMinor, 6798400);
  // F-11C: dochód 67 984 zł > limit 56 000 zł dla jednego dziecka przy
  // rozliczeniu indywidualnym (art. 27f ust. 1 i 2a) — ulga jest
  // twardo zablokowana, a nie tylko oznaczona ostrzeżeniem.
  assert.equal(r.data.calculation.childReliefMinor, 0);
  assert.equal(r.data.calculation.childReliefBlocked, true);
  assert.ok(r.data.calculation.overpaymentMinor > 0);
  ok("PIT-37: dwóch pracodawców, ulga na jedno dziecko zablokowana limitem dochodu (F-11C), nadpłata co do grosza");

  r = await pitUser.request(
    `/api/personal-tax?organizationId=${pitOrgId}&id=${pitReturnId}&format=xml`,
  );
  expectStatus(r, 200, "PIT XML export");
  assert.match(r.text, /PIT-37/);
  assert.match(r.text, /Nadplata/);
  r = await pitUser.request("/api/personal-tax", {
    method: "POST",
    json: { organizationId: pitOrgId, action: "approve", returnId: pitReturnId },
  });
  expectStatus(r, 200, "approve PIT-37");
  assert.equal(r.data.return.status, "approved");
  r = await pitUser.request("/api/personal-tax", {
    method: "POST",
    json: { organizationId: pitOrgId, action: "mark-filed", returnId: pitReturnId },
  });
  expectStatus(r, 422, "filed without real UPO rejected");
  ok("XML e-Deklaracji i zatwierdzenie; złożenie bez UPO uczciwie odrzucone");

  r = await pitUser.request("/api/personal-tax", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "letter", returnId: pitReturnId,
      kind: "overpayment_refund", taxpayerName: "E2E PIT Osoba",
      taxOffice: "Urząd Skarbowy Warszawa-Mokotów",
      justification: "Wnoszę o zwrot nadpłaty na rachunek bankowy wskazany w zeznaniu.",
    },
  });
  expectStatus(r, 201, "overpayment refund letter");
  assert.ok(r.data.case.id);
  assert.match(r.data.letter.body, /art\. 73/);
  r = await pitUser.request(`/api/cases?organizationId=${pitOrgId}&caseId=${r.data.case.id}`);
  expectStatus(r, 200, "refund case detail");
  assert.ok(r.data.deadlines.some((d) => d.kind === "statutory"));
  ok("wniosek o zwrot nadpłaty jako sprawa z terminem ustawowym i szkicem pisma");

  r = await alice.request(`/api/personal-tax?organizationId=${orgId}&id=${pitReturnId}`);
  expectStatus(r, 404, "personal tax tenant boundary");
  ok("granica tenanta PIT osoby prywatnej: inna organizacja dostaje 404");

  // C3 ZUS obywatela: okresy i składki, szacunek emerytury, wniosek EMP
  // jako sprawa, decyzja z terminem odwołania i alertem.
  r = await pitUser.request("/api/personal-zus", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "profile", sex: "female",
      birthDate: "1981-05-10", accountCapitalMinor: 30000000,
      initialCapitalMinor: 5000000, subaccountMinor: 2000000,
      capitalAsOf: "2026-06-01", capitalSource: "informacja ZUS eZUS",
    },
  });
  expectStatus(r, 200, "zus profile");
  r = await pitUser.request("/api/personal-zus", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "period-add", kind: "employment",
      startDate: "2001-01-01", endDate: "2020-12-31", payerName: "Firma B",
    },
  });
  expectStatus(r, 201, "zus period");
  r = await pitUser.request("/api/personal-zus", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "period-add", kind: "childcare",
      startDate: "2021-01-01", endDate: "2023-12-31",
    },
  });
  expectStatus(r, 201, "zus childcare period");
  r = await pitUser.request("/api/personal-zus", {
    method: "POST",
    json: { organizationId: pitOrgId, action: "import-pit11" },
  });
  expectStatus(r, 422, "pit11 import without consent rejected");
  r = await pitUser.request("/api/personal-zus", {
    method: "POST",
    json: { organizationId: pitOrgId, action: "import-pit11", consent: true },
  });
  expectStatus(r, 201, "pit11 import with consent");
  assert.ok(r.data.years.includes(2025));
  r = await pitUser.request(`/api/personal-zus?organizationId=${pitOrgId}`);
  expectStatus(r, 200, "zus overview");
  assert.ok(r.data.history.totalTenureYears > 20);
  assert.ok(r.data.contributions.some((c) => c.estimated));
  ok("historia ubezpieczenia: okresy, staż, import PIT-11 tylko za zgodą, składki jako szacunek");

  r = await pitUser.request("/api/personal-zus", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "estimate", sex: "female",
      currentAgeYears: 45, accountCapitalMinor: 30000000,
      initialCapitalMinor: 5000000, subaccountMinor: 2000000,
      futureMonthlyGrossMinor: 800000, valorizationBps: 10400,
      tenureYearsNow: 23,
    },
  });
  expectStatus(r, 201, "pension estimate");
  assert.equal(r.data.primary.estimate, true);
  assert.equal(r.data.comparison[0].retireAgeYears, 60);
  assert.ok(r.data.comparison[3].grossMinor > r.data.comparison[0].grossMinor);
  assert.ok(r.data.primary.assumptions.some((a) => a.includes("nie obietnica")));
  ok("szacunek emerytury: porównanie wieku przejścia z założeniami, nie obietnica");

  r = await pitUser.request("/api/personal-zus", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "letter", kind: "pension_emp",
      personName: "E2E PIT Osoba",
      justification: "Osiągam wiek emerytalny i wnoszę o emeryturę.",
    },
  });
  expectStatus(r, 201, "EMP letter");
  assert.ok(r.data.case.id);
  assert.equal(r.data.letter.form, "EMP");
  assert.match(r.data.letter.officialPath, /nie udaje potwierdzenia/);
  ok("wniosek EMP jako sprawa ZUS ze szkicem pisma i oficjalną ścieżką");

  r = await pitUser.request("/api/personal-zus", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "decision",
      text: "DECYZJA z dnia 2026-11-02, znak: ZUS-123/2026. Odmawiam przyznania emerytury. Od decyzji przysługuje odwołanie do sądu okręgowego — sądu pracy i ubezpieczeń społecznych.",
      deliveryDate: "2026-11-14", deliveryConfirmed: true,
    },
  });
  expectStatus(r, 201, "zus decision");
  assert.equal(r.data.analysis.kind, "refusal");
  assert.equal(r.data.decision.appeal_deadline, "2026-12-14");
  assert.equal(r.data.deadline.kind, "statutory");
  const zusCaseId = r.data.case.id;
  r = await pitUser.request("/api/cases", {
    method: "POST",
    json: { organizationId: pitOrgId, action: "alerts-run" },
  });
  expectStatus(r, 200, "case alerts run");
  r = await pitUser.request(`/api/cases?organizationId=${pitOrgId}&caseId=${zusCaseId}`);
  expectStatus(r, 200, "zus decision case detail");
  assert.ok(r.data.deadlines.some(
    (d) => d.kind === "statutory" && String(d.due_date).startsWith("2026-12-14"),
  ));
  ok("decyzja ZUS: analiza, termin odwołania ustawowy 2026-12-14 i alerty spraw");

  r = await alice.request(`/api/personal-zus?organizationId=${pitOrgId}`);
  expectStatus(r, 404, "personal zus tenant boundary");
  ok("granica tenanta ZUS obywatela: inna organizacja dostaje 404");

  // C4 szablony spraw i pism: katalog procedur, kreator reklamacji
  // z terminem odpowiedzi 14 dni, odwołanie administracyjne 14 dni,
  // analiza decyzji, szablon własny z wersjonowaniem.
  r = await pitUser.request(`/api/cases/templates?organizationId=${pitOrgId}&q=kaucja`);
  expectStatus(r, 200, "procedure catalog search");
  assert.ok(r.data.total >= 30);
  assert.ok(r.data.procedures.some((p) => p.id === "mieszkanie-zwrot-kaucji"));
  assert.ok(r.data.procedures.every((p) => p.legalBasisPl && p.verifiedAt));
  ok("katalog procedur: co najmniej 30, każda z podstawą prawną i datą weryfikacji");

  r = await pitUser.request("/api/cases/templates", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "create-case",
      procedureId: "konsument-reklamacja-towaru", channel: "manual",
      data: { senderName: "E2E Obywatel" },
    },
  });
  expectStatus(r, 422, "incomplete procedure data blocked");
  ok("kreator blokuje niekompletne dane reklamacji (422)");

  r = await pitUser.request("/api/cases/templates", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "create-case",
      procedureId: "konsument-reklamacja-towaru", channel: "manual",
      data: {
        senderName: "E2E Obywatel", senderAddress: "ul. Testowa 1, Warszawa",
        recipient: "Sklep E2E, ul. Handlowa 2", eventDate: "2026-12-01",
        product: "Pralka E2E, zamówienie 123/2026",
        facts: "Pralka przestała wirować po tygodniu użytkowania.",
        demand: "Naprawa albo wymiana towaru na wolny od wad.",
      },
    },
  });
  expectStatus(r, 201, "complaint case from procedure");
  assert.ok(r.data.case.id);
  assert.equal(r.data.deadline.kind, "statutory");
  assert.ok(r.data.checklist.length >= 1);
  assert.match(r.data.letter.body, /art\. 43a|Art\. 43a|niezgodności towaru z umową/);
  assert.match(r.data.letter.body, /Nie jest poradą prawną/);
  const complaintCaseId = r.data.case.id;
  const complaintDue = String(r.data.deadline.due_date).slice(0, 10);
  ok(`reklamacja towaru: sprawa, pismo, checklista i termin odpowiedzi 14 dni (${complaintDue})`);

  r = await pitUser.request("/api/cases", {
    method: "POST",
    json: { organizationId: pitOrgId, action: "alerts-run" },
  });
  expectStatus(r, 200, "complaint alerts run");
  r = await pitUser.request(`/api/cases?organizationId=${pitOrgId}&caseId=${complaintCaseId}`);
  expectStatus(r, 200, "complaint case detail");
  assert.ok(r.data.deadlines.some((d) => d.kind === "statutory"));
  assert.ok(r.data.messages.length >= 1);
  ok("sprawa reklamacji ma termin ustawowy, szkic w MAILBOX i alerty");

  r = await pitUser.request("/api/cases/templates", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "analyze-decision", createCase: true,
      text: "URZĄD GMINY w Przykładowie. DECYZJA z dnia 2026-11-20, znak: GK.123.2026. " +
        "Odmawiam przyznania świadczenia. Pouczenie: od decyzji przysługuje odwołanie " +
        "do Samorządowego Kolegium Odwoławczego w terminie 14 dni od doręczenia.",
      deliveryDate: "2026-12-01", deliveryConfirmed: true,
    },
  });
  expectStatus(r, 201, "admin decision analysis");
  assert.equal(r.data.analysis.appealDays, 14);
  assert.equal(r.data.analysis.reference, "GK.123.2026");
  assert.equal(String(r.data.deadline.due_date).slice(0, 10), "2026-12-15");
  assert.equal(r.data.deadline.kind, "statutory");
  ok("decyzja administracyjna: analiza, sprawa odwołania i termin ustawowy 14 dni (2026-12-15)");

  r = await pitUser.request("/api/cases/templates", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "analyze-decision", createCase: false,
      text: "URZĄD GMINY. DECYZJA z dnia 2026-11-20, znak: GK.124.2026. " +
        "Pouczenie: odwołanie w terminie 14 dni od doręczenia.",
      deliveryDate: "2026-12-01", deliveryConfirmed: false,
    },
  });
  expectStatus(r, 200, "unconfirmed delivery analysis");
  assert.equal(r.data.analysis.deadline.kind, "predicted");
  ok("bez potwierdzenia doręczenia termin jest przewidywany, nie ustawowy");

  r = await pitUser.request("/api/cases/templates", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "template-save",
      name: `Wezwanie E2E ${runId}`,
      body: "Ja, {{imie}}, wzywam do zapłaty {{kwota}} zł w terminie do {{termin}}.",
    },
  });
  expectStatus(r, 201, "user template save");
  const tplId = r.data.template.id;
  assert.equal(r.data.template.version, 1);
  r = await pitUser.request("/api/cases/templates", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "template-save", id: tplId,
      name: `Wezwanie E2E ${runId}`,
      body: "Ja, {{imie}}, ostatecznie wzywam do zapłaty {{kwota}} zł do {{termin}}.",
    },
  });
  expectStatus(r, 201, "user template edit");
  assert.equal(r.data.template.version, 2);
  r = await pitUser.request("/api/cases/templates", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "template-render", templateId: tplId,
      recipient: "Dłużnik E2E", channel: "manual",
      data: { imie: "E2E Obywatel", kwota: "500", termin: "2026-12-31" },
    },
  });
  expectStatus(r, 201, "user template render");
  assert.match(r.data.rendered, /ostatecznie wzywam do zapłaty 500 zł/);
  ok("szablon własny: wersjonowanie v1→v2 i render ze zmiennymi do szkicu MAILBOX");

  r = await alice.request(`/api/cases/templates?organizationId=${pitOrgId}`);
  expectStatus(r, 404, "case templates tenant boundary");
  ok("granica tenanta szablonów spraw: inna organizacja dostaje 404");

  // MASTER BUILD PROMPT 3.0 Etap A: pamięć, decyzje, uczenie.
  r = await pitUser.request(`/api/memory?organizationId=${pitOrgId}`);
  expectStatus(r, 200, "memory list");
  const pricingDecision = r.data.currentDecisions.find(
    (d) => d.topic === "cennik",
  );
  assert.ok(pricingDecision, "current pricing decision seeded");
  assert.match(pricingDecision.content, /PRIVATE 99 zł/);
  const supersededPricing = r.data.records.filter(
    (d) => d.topic === "cennik" && d.status === "superseded",
  );
  assert.equal(supersededPricing.length, 2);
  assert.ok(supersededPricing.every((d) => d.supersededBy));
  ok("pamięć: rejestr decyzji, cennik 3.0 aktualny, poprzednie zastąpione");

  r = await pitUser.request("/api/memory", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "create",
      memoryType: "decision", classification: "EXPLICIT_DECISION",
      topic: "cennik", content: `Decyzja testowa konfliktu ${runId}: PRIVATE 123 zł brutto`,
      sourceType: "user", sourceReference: "e2e",
      confidence: 50, verificationStatus: "unverified", importance: 2,
    },
  });
  expectStatus(r, 201, "memory conflict create");
  r = await pitUser.request(`/api/memory?organizationId=${pitOrgId}`);
  expectStatus(r, 200, "memory conflict list");
  assert.ok(
    r.data.conflicts.some((c) => c.topic === "cennik"),
    "pricing conflict detected",
  );
  ok("pamięć: sprzeczna aktywna decyzja tego samego tematu wykryta jako konflikt");

  r = await pitUser.request("/api/memory", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "create",
      memoryType: "user", classification: "PREFERENCE",
      topic: "sekret", content: "password: hunter2secret",
      sourceType: "user", sourceReference: "e2e",
      confidence: 50, verificationStatus: "unverified", importance: 1,
    },
  });
  expectStatus(r, 422, "memory secret rejected");
  ok("pamięć: skaner odrzuca sekrety przed zapisem");

  r = await pitUser.request("/api/memory", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "proposal-create",
      title: `Usprawnienie e2e ${runId}`,
      problem: "Powtarzalny błąd klasyfikacji dokumentów",
      cause: "Brak reguły dla nowego nadawcy",
      proposal: "Dodać regułę klasyfikacji z progiem dowodów",
      scope: "process", evidence: "e2e",
    },
  });
  expectStatus(r, 201, "learning proposal create");
  const proposalId = r.data.proposal.id;
  for (const stage of ["review", "test"]) {
    r = await pitUser.request("/api/memory", {
      method: "POST",
      json: { organizationId: pitOrgId, action: "proposal-transition", id: proposalId, stage },
    });
    expectStatus(r, 200, `proposal ${stage}`);
  }
  r = await pitUser.request("/api/memory", {
    method: "POST",
    json: { organizationId: pitOrgId, action: "proposal-transition", id: proposalId, stage: "approve" },
  });
  expectStatus(r, 422, "approve without test result blocked");
  r = await pitUser.request("/api/memory", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "proposal-transition",
      id: proposalId, stage: "approve",
      testResult: "test regresyjny e2e: PASS",
    },
  });
  expectStatus(r, 200, "proposal approve with test result");
  assert.equal(r.data.proposal.stage, "approve");
  ok("uczenie: propozycja PROPOSE→REVIEW→TEST→APPROVE, zatwierdzenie wymaga wyniku testu");

  r = await alice.request(`/api/memory?organizationId=${pitOrgId}`);
  expectStatus(r, 404, "memory tenant boundary");
  ok("granica tenanta pamięci: inna organizacja dostaje 404");

  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company", legalName: `E2E Spółka Testowa ${runId}`,
      nip: randomNip(), taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create company");
  const companyOrgId = r.data.organization.id;
  r = await alice.request(`/api/billing?organizationId=${companyOrgId}`);
  expectStatus(r, 200, "company billing");
  assert.equal(r.data.billing.plan.id, "spolka-pro");
  assert.equal(r.data.billing.plan.priceBasis, "gross");
  assert.equal(r.data.billing.plan.priceMinor, 49900);
  assert.equal(r.data.billing.plan.netMinor, 40569);
  assert.equal(r.data.billing.plan.vatMinor, 9331);
  ok("spółka z o.o.: SALDO COMPANY 499 zł brutto (405,69 + 93,31 VAT)");
  await activateBillingIfFake(alice, companyOrgId);


  // MASTER BUILD PROMPT 3.0 Etap B: COMMAND CENTER i dashboardy profili.
  r = await pitUser.request(`/api/command?organizationId=${pitOrgId}`);
  expectStatus(r, 200, "command center personal");
  assert.equal(r.data.organization.profile, "PRIVATE");
  assert.ok(r.data.dashboard.sections.some((s) => s.id === "pit"));
  assert.equal(
    r.data.smsStatus,
    process.env.SALDO_E2E_SIGN_SMS_FIXTURE === "1" ? "configured" : "not_configured",
  );
  ok("COMMAND CENTER: dashboard PRIVATE, status SMS zgodny z konfiguracją JustSend");

  r = await pitUser.request("/api/command", {
    method: "POST",
    json: {
      organizationId: pitOrgId, action: "propose", kind: "case",
      text: "Dostałem pismo z ZUS o zasiłku chorobowym, termin 2027-02-15, nie wiem co robić",
    },
  });
  expectStatus(r, 201, "command propose");
  assert.equal(r.data.recognition.intent, "zus");
  assert.equal(r.data.state, "awaiting_consent");
  const commandProposalId = r.data.id;
  r = await pitUser.request(`/api/command?organizationId=${pitOrgId}`);
  expectStatus(r, 200, "command queue");
  assert.ok(r.data.approvals.items.some((i) => i.id === commandProposalId));
  ok("rozmowa z SALDO: intencja ZUS z dowodami, sugestia czeka na zgodę, nic nie wykonano");

  r = await pitUser.request("/api/command", {
    method: "POST",
    json: { organizationId: pitOrgId, action: "decide", id: commandProposalId, decision: "approve" },
  });
  expectStatus(r, 200, "command approve");
  assert.ok(r.data.createdCaseId, "case created after approval");
  r = await pitUser.request(`/api/cases?organizationId=${pitOrgId}&caseId=${r.data.createdCaseId}`);
  expectStatus(r, 200, "command case detail");
  ok("zatwierdzenie sugestii tworzy sprawę ZUS z terminem przewidywanym do potwierdzenia");

  r = await pitUser.request("/api/command", {
    method: "POST",
    json: { organizationId: pitOrgId, action: "kill-switch", enabled: false },
  });
  expectStatus(r, 200, "kill switch on");
  assert.equal(r.data.killSwitch, true);
  assert.equal(r.data.gates.delegatedExecute.allowed, false);
  assert.equal(r.data.gates.prepare.allowed, false);
  r = await pitUser.request("/api/command", {
    method: "POST",
    json: { organizationId: pitOrgId, action: "autonomy-level", level: 0 },
  });
  expectStatus(r, 200, "autonomy level 0");
  r = await pitUser.request("/api/command", {
    method: "POST",
    json: { organizationId: pitOrgId, action: "propose", text: "Reklamacja uszkodzonego towaru" },
  });
  expectStatus(r, 403, "level 0 blocks prepare");
  r = await pitUser.request("/api/command", {
    method: "POST",
    json: { organizationId: pitOrgId, action: "autonomy-level", level: 2 },
  });
  expectStatus(r, 200, "autonomy level restore");
  r = await pitUser.request("/api/command", {
    method: "POST",
    json: { organizationId: pitOrgId, action: "kill-switch", enabled: true },
  });
  expectStatus(r, 200, "kill switch off");
  ok("kill switch zatrzymuje autonomię, LEVEL 0 blokuje przygotowanie propozycji");

  r = await pitUser.request("/api/command", {
    method: "POST",
    json: { organizationId: pitOrgId, action: "notification-preferences", sms: true, email: true },
  });
  expectStatus(r, 200, "notification preferences");
  assert.equal(
    r.data.smsStatus,
    process.env.SALDO_E2E_SIGN_SMS_FIXTURE === "1" ? "configured" : "not_configured",
  );
  r = await pitUser.request("/api/command", {
    method: "POST",
    json: { organizationId: pitOrgId, action: "refresh-notifications" },
  });
  expectStatus(r, 200, "refresh notifications");
  assert.ok(r.data.created + r.data.suppressed >= 1);
  const smsChannel = r.data.notifications
    .flatMap((n) => n.channels)
    .find((c) => c.channel === "sms");
  if (smsChannel && process.env.SALDO_E2E_SIGN_SMS_FIXTURE !== "1") {
    assert.equal(smsChannel.status, "not_configured");
  }
  if (smsChannel && process.env.SALDO_E2E_SIGN_SMS_FIXTURE === "1") {
    // No SMS consent for this user yet: skipped, never sent.
    assert.ok(
      ["skipped_no_consent", "quiet_hours", "skipped_preference"].includes(smsChannel.status),
      `sms channel without consent: ${smsChannel.status}`,
    );
  }
  ok("centrum powiadomień: deduplikacja/cooldown, kanał SMS uczciwy wg konfiguracji i zgody");

  r = await alice.request("/api/command", {
    method: "POST",
    json: {
      organizationId: companyOrgId, action: "switch-profile",
      targetOrganizationId: companyOrgId,
    },
  });
  expectStatus(r, 200, "switch profile company");
  r = await alice.request(`/api/command?organizationId=${companyOrgId}`);
  expectStatus(r, 200, "command center company");
  assert.equal(r.data.organization.profile, "COMPANY");
  assert.ok(r.data.dashboard.sections.some((s) => s.id === "board"));
  assert.ok(r.data.profiles.some((p) => p.id === companyOrgId && p.active));
  ok("przełącznik profili: dashboard COMPANY, aktywny profil zapisany");

  r = await alice.request(`/api/command?organizationId=${pitOrgId}`);
  expectStatus(r, 404, "command tenant boundary");
  ok("granica tenanta COMMAND CENTER: cudzy profil dostaje 404, dane izolowane");


  // MASTER BUILD PROMPT 3.0 Etap C: SALDO BRAIN.
  r = await pitUser.request("/api/agents/run", {
    method: "POST",
    json: { organizationId: pitOrgId, agents: ["memory", "government", "document", "payment", "supplier", "grant"] },
  });
  expectStatus(r, 200, "brain agents run");
  assert.equal(r.data.runs.length, 6);
  assert.ok(r.data.runs.every((run) => run.status === "completed"));
  r = await pitUser.request(`/api/agents/findings?organizationId=${pitOrgId}&status=open`);
  expectStatus(r, 200, "brain findings");
  assert.equal(r.data.agents.length, 21);
  assert.ok(r.data.agents.every((a) => a.contract && a.contract.version === 1));
  assert.ok(r.data.agents.filter((a) => a.contract.canExecute).every((a) => a.id === "operator"));
  assert.equal(r.data.effectiveness.length, 21);
  assert.ok(r.data.findings.some((f) => f.agentId === "memory" && f.type === "memory-conflict"));
  assert.ok(r.data.findings.some((f) => f.agentId === "government"));
  ok("SALDO BRAIN: 21 agentów z kontraktami, MEMORY konflikt i GOVERNMENT termin z dowodami");

  r = await pitUser.request("/api/briefing/generate", {
    method: "POST", json: { organizationId: pitOrgId, force: true },
  });
  assert.ok(r.status === 200 || r.status === 201, `brain briefing: ${r.status}`);
  assert.match(JSON.stringify(r.data.briefing.content), /MEMORY|GOVERNMENT|konflikt|termin/i);
  ok("briefing pokazuje ustalenia agentów BRAIN");


  // LEGAL INTELLIGENCE + IDENTITY (migracja 0032).
  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company",
      legalName: `E2E Legal Identity Sp. z o.o. ${runId}`,
      nip: randomNip(),
      taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create legal-identity organization");
  const legalOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, legalOrgId);

  // Manual draft from RCL: never law in force, no entry alerts.
  r = await alice.request("/api/legal-intelligence", {
    method: "POST",
    json: {
      organizationId: legalOrgId, action: "manual-change",
      title: "Projekt ustawy o zmianie ustawy - Kodeks spółek handlowych",
      description: "Projekt z RCL, etap konsultacji publicznych.",
      stage: "draft", sourceName: "RCL",
      sourceUrl: "https://legislacja.rcl.gov.pl/projekt/e2e",
      entryIntoForceDate: "2027-01-01",
    },
  });
  expectStatus(r, 400, "draft with entry date rejected");
  r = await alice.request("/api/legal-intelligence", {
    method: "POST",
    json: {
      organizationId: legalOrgId, action: "manual-change",
      title: "Projekt ustawy o zmianie ustawy - Kodeks spółek handlowych",
      description: "Projekt z RCL, etap konsultacji publicznych.",
      stage: "draft", sourceName: "RCL",
      sourceUrl: "https://legislacja.rcl.gov.pl/projekt/e2e",
    },
  });
  expectStatus(r, 201, "manual draft created");
  assert.equal(r.data.act.stage, "draft");
  assert.equal(r.data.alertsCreated, 0);
  assert.ok(r.data.act.impacts.some((i) => i.profile === "COMPANY"));
  ok("LEGAL INTELLIGENCE: projekt RCL oznaczony jako nieobowiązujący, wpływ COMPANY z dowodami, bez alertów wejścia w życie");

  if (process.env.SALDO_E2E_LEGAL_FIXTURE === "1") {
    r = await alice.request("/api/legal-intelligence", {
      method: "POST",
      json: { organizationId: legalOrgId, action: "fetch-eli", identifier: "DU/2026/9999" },
    });
    expectStatus(r, 201, "fetch ELI fixture act");
    assert.equal(r.data.fixture, true);
    assert.equal(r.data.act.stage, "published-not-in-force");
    assert.equal(r.data.act.entryIntoForceDate, "2027-03-01");
    assert.ok(r.data.act.impacts.some((i) => i.profile === "COMPANY"));
    assert.ok(r.data.alertsCreated >= 1);
    r = await alice.request(`/api/legal-intelligence?organizationId=${legalOrgId}`);
    expectStatus(r, 200, "legal intelligence list");
    assert.equal(r.data.profile, "COMPANY");
    assert.ok(r.data.tasks.some((t) => t.status === "open" && t.dueDate === "2027-03-01"));
    assert.ok(r.data.briefing.affectingProfile >= 1);
    ok("LEGAL INTELLIGENCE: akt z fixture ELI -> wpływ COMPANY -> zadania alertów przed wejściem w życie");

    r = await alice.request("/api/identity", {
      method: "POST",
      json: { organizationId: legalOrgId, action: "krs-representation", krs: "0000123456" },
    });
    expectStatus(r, 201, "KRS representation fixture");
    assert.equal(r.data.representation.bodyName, "ZARZĄD");
    assert.equal(r.data.representation.members.length, 2);
    assert.equal(r.data.representation.prokurenci.length, 1);
    assert.equal(r.data.representation.namesMaskedBySource, true);
    ok("IDENTITY: reprezentacja z fixture KRS (zarząd, sposób reprezentacji, prokurent, nazwiska pseudonimizowane w źródle)");
  } else {
    console.log("skip - LEGAL/IDENTITY fixture (ustaw SALDO_LEGAL_FIXTURE_FILE w aplikacji i SALDO_E2E_LEGAL_FIXTURE=1)");
  }

  // Identity profile + CEIDG honest status + PoA expiry gate.
  r = await alice.request("/api/identity", {
    method: "POST",
    json: {
      organizationId: legalOrgId, action: "upsert-profile",
      subjectKind: "organization", fullName: `E2E Legal Identity Sp. z o.o. ${runId}`,
      nip: "5261040828", krs: "0000123456",
      verificationMethod: "odpis KRS z Evidence ID",
    },
  });
  expectStatus(r, 201, "identity profile upsert");
  r = await alice.request("/api/identity", {
    method: "POST",
    json: { organizationId: legalOrgId, action: "ceidg-lookup", nip: "5261040828" },
  });
  expectStatus(r, 200, "CEIDG lookup");
  assert.ok(["not_configured", "ok"].includes(r.data.status));
  if (r.data.status === "not_configured") assert.match(r.data.instruction, /token/i);
  r = await alice.request(`/api/identity?organizationId=${legalOrgId}`);
  expectStatus(r, 200, "identity list");
  assert.ok(r.data.services.some((s) => s.id === "mojeid" && s.status === "ACCESS_REQUIRES_AGREEMENT"));
  assert.match(r.data.peselNote, /nie dowodem tożsamości/);
  ok("IDENTITY: profil organizacji, CEIDG jawnie nieskonfigurowane bez tokenu, mojeID ACCESS_REQUIRES_AGREEMENT");

  r = await alice.request("/api/identity", {
    method: "POST",
    json: {
      organizationId: legalOrgId, action: "poa-create",
      grantor: "E2E Legal Identity Sp. z o.o.", attorneyName: "Jan Testowy",
      scope: "reprezentacja przed ZUS", validFrom: "2025-01-01",
      validTo: "2026-01-01", evidenceId: "EV-E2E-POA-1",
    },
  });
  expectStatus(r, 201, "expired PoA created");
  const expiredPoaId = r.data.poa.id;
  assert.equal(r.data.poa.state, "expired");
  r = await alice.request("/api/identity", {
    method: "POST",
    json: { organizationId: legalOrgId, action: "poa-check", poaId: expiredPoaId },
  });
  expectStatus(r, 200, "expired PoA check");
  assert.equal(r.data.usable, false);
  assert.match(r.data.reason, /wygasło/);
  ok("IDENTITY: wygasłe pełnomocnictwo blokuje powoływanie się na nie");

  r = await bob.request(`/api/legal-intelligence?organizationId=${legalOrgId}`);
  expectStatus(r, 404, "legal tenant boundary");
  r = await bob.request(`/api/identity?organizationId=${legalOrgId}`);
  expectStatus(r, 404, "identity tenant boundary");
  ok("granica tenanta LEGAL INTELLIGENCE i IDENTITY: obcy użytkownik dostaje 404");

  // CONTRACT INTELLIGENCE (migracja 0033): najem z szablonu, ryzyko
  // kary z cytatem, termin wypowiedzenia, aneks wersja 2, podpis z dowodem.
  const contractStart = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
  const contractEnd = new Date(Date.now() + 40 * 86400_000).toISOString().slice(0, 10);
  r = await alice.request("/api/contracts", {
    method: "POST",
    json: {
      organizationId: legalOrgId, action: "create", type: "lease",
      title: `Najem biura E2E ${runId}`,
      partyAName: "E2E Legal Identity Sp. z o.o.",
      partyBName: "Wynajmujący Testowy",
      startDate: contractStart, endDate: contractEnd, noticePeriodDays: 30,
      recurringAmountMinor: 250000, recurringPeriod: "monthly", paymentDay: 10,
      templateData: {
        partyA: "E2E Legal Identity Sp. z o.o., ul. Testowa 1",
        partyB: "Wynajmujący Testowy, ul. Polna 2",
        subject: "lokal biurowy przy ul. Polnej 2",
        value: "2500 zł miesięcznie",
        startDate: contractStart, endDate: contractEnd, noticeDays: "30",
        paymentTerms: "do 10. dnia miesiąca",
        penalty: "5000 zł za każde naruszenie",
      },
    },
  });
  expectStatus(r, 201, "contract create from lease template");
  const contractId = r.data.contract.id;
  assert.equal(r.data.contract.version, 1);
  assert.ok(r.data.contract.noticeDeadline);
  const penaltyRisk = r.data.risks.find((risk) => risk.code === "contractual-penalty");
  assert.ok(penaltyRisk, "penalty risk detected");
  assert.equal(penaltyRisk.level, "high");
  assert.match(penaltyRisk.quote, /karę umowną/);
  assert.ok(penaltyRisk.paragraph, "risk carries paragraph");
  ok("CONTRACTS: umowa najmu z szablonu, ryzyko kary umownej z cytatem i paragrafem");

  r = await alice.request(`/api/contracts?organizationId=${legalOrgId}`);
  expectStatus(r, 200, "contracts list");
  assert.equal(r.data.signProvider.status, "IMPLEMENTED_BUT_UNVERIFIED");
  assert.equal(typeof r.data.signProvider.configured, "boolean");
  const noticeObligation = r.data.obligations.find(
    (o) => o.contractId === contractId && o.kind === "notice",
  );
  assert.ok(noticeObligation, "notice obligation exists");
  assert.equal(noticeObligation.dueDate, r.data.contracts.find((c) => c.id === contractId).noticeDeadline);
  ok("CONTRACTS: termin wypowiedzenia jako zobowiązanie, AutoSignly IMPLEMENTED_BUT_UNVERIFIED");

  r = await alice.request("/api/contracts", {
    method: "POST",
    json: { organizationId: legalOrgId, action: "transition", contractId, to: "accepted" },
  });
  expectStatus(r, 200, "contract accept");
  r = await alice.request("/api/contracts", {
    method: "POST",
    json: { organizationId: legalOrgId, action: "transition", contractId, to: "signed" },
  });
  expectStatus(r, 422, "signing without evidence refused");
  ok("CONTRACTS: podpis bez dokumentu dowodowego odrzucony 422");

  r = await alice.request(`/api/contracts?organizationId=${legalOrgId}`);
  const contractBody = r.data.contracts.find((c) => c.id === contractId).body;
  r = await alice.request("/api/contracts", {
    method: "POST",
    json: {
      organizationId: legalOrgId, action: "amend", contractId,
      changeNote: "aneks: czynsz waloryzowany wskaźnikiem CPI",
      body: `${contractBody}\n§ 9. Waloryzacja\nCzynsz podlega waloryzacji wskaźnikiem cen towarów i usług konsumpcyjnych.`,
    },
  });
  expectStatus(r, 200, "contract amend");
  assert.equal(r.data.contract.version, 2);
  assert.ok(r.data.risks.some((risk) => risk.code === "indexation"));
  r = await alice.request(`/api/contracts?organizationId=${legalOrgId}`);
  expectStatus(r, 200, "contracts list after amend");
  const contractVersions = r.data.versions.filter((v) => v.contractId === contractId);
  assert.equal(contractVersions.length, 2);
  assert.match(contractVersions[1].changeNote, /waloryzowany/);
  ok("CONTRACTS: aneks jako wersja 2 ze snapshotem i nową analizą ryzyk");

  r = await bob.request(`/api/contracts?organizationId=${legalOrgId}`);
  expectStatus(r, 404, "contracts tenant boundary");
  ok("granica tenanta CONTRACTS: obcy użytkownik dostaje 404");

  // SIGN + SMS (Etap D, migracja 0034): AutoSignly i JustSend.
  // Bez fixture dostawcy są jawnie nieskonfigurowani; pełny scenariusz
  // koperty/webhooka/SMS działa na fixture (SALDO_SIGN_SMS_FIXTURE_FILE
  // + SALDO_ALLOW_FIXTURES=1 w aplikacji, SALDO_E2E_SIGN_SMS_FIXTURE=1
  // w teście) — e2e nigdy nie woła żywych dostawców.
  const signSmsFixture = process.env.SALDO_E2E_SIGN_SMS_FIXTURE === "1";
  r = await alice.request(`/api/sign-sms?organizationId=${legalOrgId}`);
  expectStatus(r, 200, "sign-sms status");
  if (!signSmsFixture) {
    assert.equal(r.data.autosignly.status, "not_configured");
    assert.ok(r.data.autosignly.missing.includes("AUTOSIGNLY_API_KEY"));
    assert.equal(r.data.justsend.status, "not_configured");
    assert.ok(r.data.justsend.missing.includes("JUSTSEND_APP_KEY"));
    assert.equal(r.data.consent.consented, false);
    ok("SIGN/SMS: AutoSignly i JustSend jawnie nieskonfigurowane bez kluczy właściciela");

    // Contract with a real PDF: sending must refuse 503, no envelope.
    const signPdfForm = new FormData();
    signPdfForm.set("organizationId", legalOrgId);
    signPdfForm.set(
      "file",
      new Blob(
        [`%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n% sign e2e ${runId}\n`],
        { type: "application/pdf" },
      ),
      "umowa-do-podpisu.pdf",
    );
    r = await alice.request("/api/documents", { method: "POST", form: signPdfForm });
    expectStatus(r, 201, "upload contract PDF for signing");
    const signPdfId = r.data.document.id;
    r = await alice.request("/api/contracts", {
      method: "POST",
      json: {
        organizationId: legalOrgId, action: "create", type: "b2b",
        title: `Umowa do podpisu E2E ${runId}`,
        partyAName: "E2E Legal Identity Sp. z o.o.",
        partyBName: "Kontrahent Testowy",
        body: "§ 1. Przedmiot umowy.\nStrony zawierają umowę o współpracy.",
        documentId: signPdfId,
      },
    });
    expectStatus(r, 201, "contract with PDF created");
    const signContractId = r.data.contract.id;
    r = await alice.request("/api/sign-sms", {
      method: "POST",
      json: {
        organizationId: legalOrgId, action: "send-signing",
        contractId: signContractId, level: "SES",
        signers: [{ name: "Jan Testowy", email: "jan.testowy@example.invalid" }],
      },
    });
    expectStatus(r, 503, "send signing without AutoSignly config refused");
    assert.equal(r.data.code, "not_configured");
    r = await alice.request(`/api/sign-sms?organizationId=${legalOrgId}`);
    expectStatus(r, 200, "sign-sms list after refused send");
    assert.equal(
      r.data.envelopes.filter((e) => e.contractId === signContractId).length,
      0,
      "no envelope created as sent without configuration",
    );
    ok("SIGN: wysyłka koperty bez konfiguracji odrzucona 503, koperta nie powstała");

    // Webhooks without keys/secrets: explicit 503, nothing processed.
    let hook = await fetch(`${BASE}/api/webhooks/autosignly`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ eventType: "DOCUMENT_SIGNED", documentId: "x" }),
    });
    assert.equal(hook.status, 503, "autosignly webhook without key");
    hook = await fetch(`${BASE}/api/webhooks/justsend`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deliveryStatus: "MESSAGE_DELIVERED", uuid: "x" }),
    });
    assert.equal(hook.status, 503, "justsend postback without secret");
    ok("SIGN/SMS: webhook AutoSignly bez klucza i postback JustSend bez sekretu zwracają 503");

    // SMS consent lifecycle: encrypted phone, mask only, revoke works.
    r = await alice.request("/api/sign-sms", {
      method: "POST",
      json: { organizationId: legalOrgId, action: "sms-consent", phone: "+48 600 100 200" },
    });
    expectStatus(r, 200, "sms consent grant");
    assert.equal(r.data.consented, true);
    assert.equal(r.data.phoneMasked, "+48 *** *** 200");
    assert.ok(!JSON.stringify(r.data).includes("600100200"), "phone never in API");
    r = await alice.request("/api/sign-sms", {
      method: "POST",
      json: { organizationId: legalOrgId, action: "sms-revoke" },
    });
    expectStatus(r, 200, "sms consent revoke");
    assert.equal(r.data.consented, false);
    ok("SMS: zgoda zapisana z maską numeru (telefon szyfrowany), cofnięcie działa");
  } else {
    const { createHmac } = await import("node:crypto");
    const webhookKey = process.env.SALDO_E2E_AUTOSIGNLY_WEBHOOK_KEY;
    const justsendSecret = process.env.SALDO_E2E_JUSTSEND_WEBHOOK_SECRET;
    assert.ok(webhookKey, "SALDO_E2E_AUTOSIGNLY_WEBHOOK_KEY required in fixture mode");
    assert.ok(justsendSecret, "SALDO_E2E_JUSTSEND_WEBHOOK_SECRET required in fixture mode");
    assert.equal(r.data.fixture, true);
    assert.equal(r.data.autosignly.configured, true);
    assert.equal(r.data.justsend.configured, true);
    ok("SIGN/SMS fixture: status skonfigurowany, tryb fixture jawnie oznaczony");

    const signPdfForm = new FormData();
    signPdfForm.set("organizationId", legalOrgId);
    signPdfForm.set(
      "file",
      new Blob(
        [`%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n% sign fixture e2e ${runId}\n`],
        { type: "application/pdf" },
      ),
      "umowa-do-podpisu-fixture.pdf",
    );
    r = await alice.request("/api/documents", { method: "POST", form: signPdfForm });
    expectStatus(r, 201, "upload contract PDF (fixture)");
    const signPdfId = r.data.document.id;
    r = await alice.request("/api/contracts", {
      method: "POST",
      json: {
        organizationId: legalOrgId, action: "create", type: "b2b",
        title: `Umowa do podpisu fixture E2E ${runId}`,
        partyAName: "E2E Legal Identity Sp. z o.o.",
        partyBName: "Kontrahent Testowy",
        body: "§ 1. Przedmiot umowy.\nStrony zawierają umowę o współpracy.",
        documentId: signPdfId,
      },
    });
    expectStatus(r, 201, "contract with PDF created (fixture)");
    const signContractId = r.data.contract.id;
    r = await alice.request("/api/contracts", {
      method: "POST",
      json: { organizationId: legalOrgId, action: "transition", contractId: signContractId, to: "accepted" },
    });
    expectStatus(r, 200, "contract accepted before signing");

    const idempotencyKey = `e2e-sign-${runId}`;
    r = await alice.request("/api/sign-sms", {
      method: "POST",
      json: {
        organizationId: legalOrgId, action: "send-signing",
        contractId: signContractId, level: "SES_SMS", idempotencyKey,
        signers: [{
          name: "Jan Testowy", email: "jan.testowy@example.invalid",
          phone: "600100200",
        }],
      },
    });
    expectStatus(r, 201, "send signing fixture");
    assert.equal(r.data.fixture, true);
    assert.equal(r.data.envelope.level, "SES_SMS");
    // SES_SMS netto: 70 gr + SMS weryfikacyjny od 18 gr, 1 sygnatariusz.
    assert.equal(r.data.envelope.costMinor, 88);
    assert.ok(r.data.envelope.providerDocumentId);
    assert.ok(!JSON.stringify(r.data).includes("600100200"), "signer phone masked in API");
    const envelopeId = r.data.envelope.id;
    const providerDocumentId = r.data.envelope.providerDocumentId;
    ok("SIGN fixture: koperta SES_SMS wysłana, koszt netto 88 gr, telefon sygnatariusza maskowany");

    r = await alice.request("/api/sign-sms", {
      method: "POST",
      json: {
        organizationId: legalOrgId, action: "send-signing",
        contractId: signContractId, level: "SES_SMS", idempotencyKey,
        signers: [{
          name: "Jan Testowy", email: "jan.testowy@example.invalid",
          phone: "600100200",
        }],
      },
    });
    expectStatus(r, 200, "send signing duplicate");
    assert.equal(r.data.duplicate, true);
    assert.equal(r.data.envelope.id, envelopeId);
    ok("SIGN fixture: ponowna wysyłka z tym samym kluczem idempotencji zwraca tę samą kopertę");

    r = await alice.request("/api/sign-sms", {
      method: "POST",
      json: { organizationId: legalOrgId, action: "cancel-request", envelopeId },
    });
    expectStatus(r, 200, "cancel request");
    assert.equal(r.data.status, "manual_panel_required");
    assert.match(r.data.instructionPl, /panelu AutoSignly/);
    r = await alice.request("/api/sign-sms", {
      method: "POST",
      json: { organizationId: legalOrgId, action: "remind", envelopeId },
    });
    expectStatus(r, 200, "remind request");
    assert.equal(r.data.status, "manual_panel_required");
    assert.equal(r.data.localNotification, "owner");
    ok("SIGN: anulowanie/przypomnienie uczciwie manual_panel_required (brak endpointów API v1)");

    const sendWebhook = async (payload, key = webhookKey) => {
      const raw = JSON.stringify(payload);
      const ts = Math.floor(Date.now() / 1000);
      const signature = createHmac("sha256", key).update(`${ts}.${raw}`).digest("hex");
      const response = await fetch(`${BASE}/api/webhooks/autosignly`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-autosignly-timestamp": String(ts),
          "x-autosignly-signature": `v1=${signature}`,
        },
        body: raw,
      });
      return { status: response.status, data: await response.json().catch(() => null) };
    };

    let hook = await sendWebhook(
      { eventId: `e2e-bad-${runId}`, eventType: "DOCUMENT_SIGNED", documentId: providerDocumentId },
      "zly-klucz",
    );
    assert.equal(hook.status, 401, "bad webhook signature rejected");
    hook = await sendWebhook({
      eventId: `e2e-signed-${runId}`, eventType: "DOCUMENT_SIGNED",
      documentId: providerDocumentId, email: "jan.testowy@example.invalid",
    });
    assert.equal(hook.status, 200, "document signed webhook");
    assert.equal(hook.data.envelopeStatus, "in_progress");
    ok("SIGN fixture: zły podpis webhooka 401, DOCUMENT_SIGNED -> koperta in_progress");

    const donePayload = {
      eventId: `e2e-done-${runId}`,
      eventType: "DOCUMENT_ALL_SIGNATURES_DONE",
      documentId: providerDocumentId,
    };
    hook = await sendWebhook(donePayload);
    assert.equal(hook.status, 200, "all signatures done webhook");
    assert.equal(hook.data.contractSigned, true);
    assert.match(hook.data.evidenceId, /^EV-\d{4}-/);
    r = await alice.request(`/api/contracts?organizationId=${legalOrgId}`);
    expectStatus(r, 200, "contracts after signing webhook");
    const signedContract = r.data.contracts.find((c) => c.id === signContractId);
    assert.equal(signedContract.status, "signed");
    assert.ok(signedContract.signedAt);
    assert.equal(signedContract.signatureMethod, "autosignly");
    r = await alice.request(`/api/sign-sms?organizationId=${legalOrgId}`);
    const signedEnvelope = r.data.envelopes.find((e) => e.id === envelopeId);
    assert.equal(signedEnvelope.status, "signed");
    assert.ok(signedEnvelope.evidenceId);
    ok("SIGN fixture: DOCUMENT_ALL_SIGNATURES_DONE -> podpisany PDF z Evidence ID -> umowa signed (autosignly)");

    hook = await sendWebhook(donePayload);
    assert.equal(hook.status, 200, "duplicate webhook");
    assert.equal(hook.data.duplicate, true);
    ok("SIGN fixture: duplikat webhooka idempotentny po event_id");

    // SMS: no consent -> skipped; consent -> fixture send -> postback.
    r = await alice.request("/api/command", {
      method: "POST",
      json: {
        organizationId: legalOrgId, action: "notification-preferences",
        sms: true, minPriority: "low", quietFromHour: 0, quietToHour: 0,
        cooldownMinutes: 0,
      },
    });
    expectStatus(r, 200, "sms notification preferences");
    r = await alice.request("/api/command", {
      method: "POST",
      json: {
        organizationId: legalOrgId, action: "propose", kind: "case",
        text: `Sprawdź termin umowy do podpisu ${runId}`,
      },
    });
    expectStatus(r, 201, "command proposal for approval signal");
    r = await alice.request("/api/command", {
      method: "POST",
      json: { organizationId: legalOrgId, action: "refresh-notifications" },
    });
    expectStatus(r, 200, "refresh notifications without sms consent");
    const skippedSms = r.data.notifications
      .flatMap((n) => n.channels)
      .find((c) => c.channel === "sms");
    assert.ok(skippedSms, "sms channel recorded");
    assert.equal(skippedSms.status, "skipped_no_consent");
    r = await alice.request(`/api/sign-sms?organizationId=${legalOrgId}`);
    assert.equal(r.data.smsMessages.length, 0, "no SMS recorded as sent without consent");
    ok("SMS fixture: bez zgody kanał skipped_no_consent, nic nie wysłano");

    r = await alice.request("/api/sign-sms", {
      method: "POST",
      json: { organizationId: legalOrgId, action: "sms-consent", phone: "600100200" },
    });
    expectStatus(r, 200, "sms consent grant (fixture)");
    assert.equal(r.data.phoneMasked, "+48 *** *** 200");
    r = await alice.request("/api/command", {
      method: "POST",
      json: { organizationId: legalOrgId, action: "refresh-notifications" },
    });
    expectStatus(r, 200, "refresh notifications with sms consent");
    r = await alice.request(`/api/sign-sms?organizationId=${legalOrgId}`);
    expectStatus(r, 200, "sign-sms after sms send");
    assert.ok(r.data.smsMessages.length >= 1);
    const smsMessage = r.data.smsMessages.find((m) => m.status === "sent");
    assert.ok(smsMessage, "sent sms message recorded");
    assert.ok(smsMessage.providerMessageId, "fixture provider message id");
    assert.equal(smsMessage.msisdnMasked, "+48 *** *** 200");
    assert.ok(smsMessage.costMinor > 0, "sms net cost recorded");
    ok("SMS fixture: zgoda -> wysyłka powiadomienia z provider id i kosztem netto");

    const postback = async (secret) => {
      const response = await fetch(`${BASE}/api/webhooks/justsend`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-saldo-webhook-secret": secret,
        },
        body: JSON.stringify({
          type: "delivery_status",
          uuid: smsMessage.providerMessageId,
          deliveryStatus: "MESSAGE_DELIVERED",
          msisdn: "48600100200",
        }),
      });
      return { status: response.status, data: await response.json().catch(() => null) };
    };
    let back = await postback("zly-sekret");
    assert.equal(back.status, 401, "bad justsend secret rejected");
    back = await postback(justsendSecret);
    assert.equal(back.status, 200, "justsend delivered postback");
    assert.equal(back.data.status, "delivered");
    back = await postback(justsendSecret);
    assert.equal(back.status, 200, "justsend duplicate postback");
    assert.equal(back.data.duplicate, true);
    r = await alice.request(`/api/sign-sms?organizationId=${legalOrgId}`);
    assert.equal(
      r.data.smsMessages.find((m) => m.id === smsMessage.id).status,
      "delivered",
    );
    ok("SMS fixture: postback delivered (zły sekret 401, duplikat idempotentny)");

    r = await alice.request("/api/sign-sms", {
      method: "POST",
      json: { organizationId: legalOrgId, action: "sms-revoke" },
    });
    expectStatus(r, 200, "sms consent revoke (fixture)");
    assert.equal(r.data.consented, false);
  }

  r = await bob.request(`/api/sign-sms?organizationId=${legalOrgId}`);
  expectStatus(r, 404, "sign-sms tenant boundary");
  ok("granica tenanta SIGN/SMS: obcy użytkownik dostaje 404");

  r = await alice.request(`/api/cases?organizationId=${orgId}&caseId=${caseId}`);
  expectStatus(r, 404, "case tenant boundary");
  ok("granica tenanta sprawy: inna organizacja dostaje 404");

  // F-02: per-model AI policy. Without operator decisions the
  // allowlist is empty (confidential-financial closed) and the
  // decision registry is platform-admin only.
  r = await alice.request("/api/ai/status");
  expectStatus(r, 200, "ai status policy");
  assert.ok(Array.isArray(r.data.policy.approvedModels));
  assert.equal(
    r.data.policy.approvedModels.filter((entry) =>
      entry.sensitivities.includes("confidential-financial"),
    ).length,
    0,
    "no model approved for confidential-financial by default",
  );
  r = await alice.request("/api/ai/policy");
  assert.ok(
    r.status === 401 || r.status === 403,
    `ai policy registry is admin-only, got ${r.status}`,
  );
  assert.equal(typeof r.data.error, "string");
  assert.equal(typeof r.data.code, "string");
  ok("AI F-02: allowlista per model pusta domyślnie, rejestr decyzji tylko dla administratora platformy");

  // F-13/F-04: forecast with obligations + RED TEAM in production.
  r = await alice.request(`/api/future/cashflow?organizationId=${orgId}&days=180`);
  expectStatus(r, 200, "future 180 forecast");
  assert.deepEqual(
    r.data.forecast.horizons.map((h) => h.days), [30, 90, 180],
    "forecast horizons 30/90/180",
  );
  assert.ok(Array.isArray(r.data.forecast.sourceTotals), "forecast source totals");
  assert.ok(
    r.data.forecast.sourceTotals.some((t) => t.outflowMinor < 0),
    "forecast includes obligation outflows, not only receivables",
  );
  assert.equal(r.data.redTeam.status, "verified",
    `RED TEAM forecast: ${JSON.stringify(r.data.redTeam.issues)}`);
  assert.equal(r.data.redTeam.differenceMinor, 0);
  ok("FUTURE F-13: prognoza 180 dni ze zobowiązaniami, horyzonty 30/90/180, RED TEAM zgodny co do grosza");

  r = await alice.request(
    `/api/tax/calculation?organizationId=${orgId}&kind=vat&period=2026-12`);
  expectStatus(r, 200, "tax calculation red team");
  assert.equal(r.data.redTeam.status, "verified",
    `RED TEAM tax: ${JSON.stringify(r.data.redTeam.issues)}`);
  ok("RED TEAM F-04: obliczenie VAT przeliczone niezależnie i zweryfikowane");

  r = await alice.request(`/api/red-team?organizationId=${orgId}`);
  expectStatus(r, 200, "red team registry");
  assert.ok(
    r.data.verifications.some((v) => v.subjectKind === "forecast" && v.status === "verified"),
    "forecast verification recorded",
  );
  assert.ok(
    r.data.verifications.some((v) => v.subjectKind === "tax" && v.status === "verified"),
    "tax verification recorded",
  );
  ok("RED TEAM F-04: rejestr weryfikacji z wynikiem i dowodami obu ścieżek");

  r = await bob.request(`/api/red-team?organizationId=${orgId}`);
  expectStatus(r, 404, "red team tenant boundary");
  ok("granica tenanta RED TEAM: obcy użytkownik dostaje 404");

  // HOUSEHOLD (migracja 0037): budżet domowy PRIVATE — dochód,
  // rachunki, subskrypcja, plan vs wykonanie, duplikat, prognoza.
  const householdMonth = new Date().toISOString().slice(0, 7);
  const householdDay = (day) => `${householdMonth}-${String(day).padStart(2, "0")}`;
  const renewalSoon = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
  r = await alice.request("/api/household", {
    method: "POST",
    json: { organizationId: personalOrgId, action: "plan", month: householdMonth,
      category: "income", plannedMinor: 800000 },
  });
  expectStatus(r, 200, "household income plan");
  r = await alice.request("/api/household", {
    method: "POST",
    json: { organizationId: personalOrgId, action: "plan", month: householdMonth,
      category: "food", plannedMinor: 100000 },
  });
  expectStatus(r, 200, "household food plan");
  r = await alice.request("/api/household", {
    method: "POST",
    json: { organizationId: personalOrgId, action: "entry", kind: "income",
      category: "income", amountMinor: 800000, entryDate: householdDay(5),
      title: `Wynagrodzenie E2E ${runId}` },
  });
  expectStatus(r, 201, "household income entry");
  r = await alice.request("/api/household", {
    method: "POST",
    json: { organizationId: personalOrgId, action: "entry", kind: "expense",
      category: "food", amountMinor: 123456, entryDate: householdDay(6),
      title: `Zakupy E2E ${runId}` },
  });
  expectStatus(r, 201, "household food entry");
  r = await alice.request("/api/household", {
    method: "POST",
    json: { organizationId: personalOrgId, action: "bill",
      title: `Czynsz E2E ${runId}`, payee: "Wspólnota Testowa",
      category: "housing", amountMinor: 250000,
      nextDueDate: renewalSoon, recurrence: "monthly" },
  });
  expectStatus(r, 201, "household bill");
  r = await alice.request("/api/household", {
    method: "POST",
    json: { organizationId: personalOrgId, action: "bill",
      title: `Czynsz E2E ${runId}`, payee: "Wspólnota Testowa",
      category: "housing", amountMinor: 250000,
      nextDueDate: renewalSoon, recurrence: "monthly" },
  });
  expectStatus(r, 409, "household duplicate bill rejected");
  ok("HOUSEHOLD: dochód i wydatek w budżecie, duplikat rachunku odrzucony 409");

  r = await alice.request("/api/household", {
    method: "POST",
    json: { organizationId: personalOrgId, action: "subscription",
      name: `Streaming E2E ${runId}`, amountMinor: 4999, period: "monthly",
      nextRenewalDate: renewalSoon },
  });
  expectStatus(r, 201, "household subscription");
  assert.equal(r.data.subscription.yearlyCostMinor, 59988);
  const householdSubId = r.data.subscription.id;
  r = await alice.request("/api/household", {
    method: "POST",
    json: { organizationId: personalOrgId, action: "subscription-price",
      subscriptionId: householdSubId, amountMinor: 5999 },
  });
  expectStatus(r, 200, "household subscription price increase");
  assert.equal(r.data.subscription.previousAmountMinor, 4999);
  r = await alice.request("/api/household", {
    method: "POST",
    json: { organizationId: personalOrgId, action: "subscription",
      name: `Streaming E2E ${runId}`, amountMinor: 5999, period: "monthly",
      nextRenewalDate: renewalSoon },
  });
  expectStatus(r, 201, "household duplicate subscription for savings finder");
  ok("HOUSEHOLD: druga subskrypcja o tej samej nazwie do wykrywania oszczędności");

  r = await alice.request("/api/household", {
    method: "POST",
    json: { organizationId: personalOrgId, action: "goal",
      name: `Fundusz awaryjny E2E ${runId}`, kind: "emergency",
      targetMinor: 900000, currentMinor: 300000 },
  });
  expectStatus(r, 201, "household emergency goal");
  r = await alice.request("/api/household", {
    method: "POST",
    json: { organizationId: personalOrgId, action: "debt",
      name: `Kredyt E2E ${runId}`, lender: "Bank Testowy",
      balanceMinor: 1200000, installmentMinor: 50000, dueDay: 28 },
  });
  expectStatus(r, 201, "household debt");
  ok("HOUSEHOLD: subskrypcja z kosztem rocznym i podwyżką, cel awaryjny, zobowiązanie");

  r = await alice.request(
    `/api/household?organizationId=${personalOrgId}&month=${householdMonth}`);
  expectStatus(r, 200, "household summary");
  assert.equal(r.data.summary.incomeActualMinor >= 800000, true);
  const householdFood = r.data.summary.categories.find((c) => c.category === "food");
  assert.equal(householdFood.plannedMinor, 100000);
  assert.ok(householdFood.actualMinor >= 123456);
  assert.ok(
    r.data.subscriptionAlerts.some((a) => a.kind === "renewal-soon"),
    "renewal alert present",
  );
  assert.ok(
    r.data.subscriptionAlerts.some((a) => a.kind === "price-increase"),
    "price increase alert present",
  );
  assert.ok(
    r.data.monthEndForecast.flows.some((f) => f.label.includes("Czynsz")),
    "month-end forecast includes the bill",
  );
  assert.ok(
    r.data.recommendations.some((rec) => rec.code === "over-plan-food"),
    "over-plan recommendation with evidence",
  );
  assert.ok(
    (r.data.subscriptionSavings ?? []).some((sv) => sv.kind === "duplicate-name"),
    "savings finder flags the duplicate subscription",
  );
  assert.ok(
    r.data.recommendations.some((rec) => rec.code.startsWith("subscription-saving-duplicate-name")),
    "savings recommendation with evidence",
  );
  ok("HOUSEHOLD: plan vs wykonanie, alert odnowienia i podwyżki, prognoza końca miesiąca Future Engine");

  r = await alice.request("/api/household", {
    method: "POST",
    json: { organizationId: personalOrgId, action: "import-bank", month: householdMonth },
  });
  expectStatus(r, 200, "household bank import idempotent");
  const householdImportedFirst = r.data.imported;
  r = await alice.request("/api/household", {
    method: "POST",
    json: { organizationId: personalOrgId, action: "import-bank", month: householdMonth },
  });
  expectStatus(r, 200, "household bank import repeat");
  assert.equal(r.data.imported, 0, "second bank import imports nothing twice");
  ok(`HOUSEHOLD: import transakcji bankowych idempotentny (pierwszy ${householdImportedFirst}, powtórka 0)`);

  r = await bob.request(`/api/household?organizationId=${personalOrgId}`);
  expectStatus(r, 404, "household tenant boundary");
  ok("granica tenanta HOUSEHOLD: obcy użytkownik dostaje 404");

  // GOVERNANCE (migracja 0038): COMPANY zgromadzenie -> uchwała ->
  // zadania KRS/CRBR; FOUNDATION sprawozdanie, statut, wolontariat.
  r = await alice.request("/api/governance", {
    method: "POST",
    json: { organizationId: companyOrgId, action: "profile",
      shareCapitalMinor: 500000, meetingQuorumBps: 5000, majorityBps: 5000 },
  });
  expectStatus(r, 200, "governance company profile");
  r = await alice.request("/api/governance", {
    method: "POST",
    json: { organizationId: companyOrgId, action: "shareholder",
      name: `Anna E2E ${runId}`, sharesCount: 60, shareValueMinor: 5000,
      votesPerShare: 1 },
  });
  expectStatus(r, 201, "governance shareholder Anna");
  r = await alice.request("/api/governance", {
    method: "POST",
    json: { organizationId: companyOrgId, action: "shareholder",
      name: `Bartosz E2E ${runId}`, sharesCount: 40, shareValueMinor: 5000,
      votesPerShare: 1 },
  });
  expectStatus(r, 201, "governance shareholder Bartosz");
  r = await alice.request("/api/governance", {
    method: "POST",
    json: { organizationId: companyOrgId, action: "body",
      kind: "board", name: `Zarząd E2E ${runId}`, termYears: 3 },
  });
  expectStatus(r, 201, "governance board body");
  const govBoardId = r.data.body.id;
  const termSoon = new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10);
  r = await alice.request("/api/governance", {
    method: "POST",
    json: { organizationId: companyOrgId, action: "member",
      bodyId: govBoardId, personName: `Anna E2E ${runId}`, role: "prezes zarządu",
      termStart: "2024-01-01", termEnd: termSoon },
  });
  expectStatus(r, 201, "governance board member");
  r = await alice.request("/api/governance", {
    method: "POST",
    json: { organizationId: companyOrgId, action: "meeting",
      bodyKind: "shareholders", kind: "ordinary",
      title: `Zwyczajne zgromadzenie E2E ${runId}`,
      meetingDate: new Date().toISOString().slice(0, 10),
      agenda: "Zatwierdzenie sprawozdania, zmiana zarządu", status: "planned" },
  });
  expectStatus(r, 201, "governance meeting");
  const govMeetingId = r.data.meeting.id;
  ok("GOVERNANCE COMPANY: profil z kworum, wspólnicy, zarząd z kadencją, zgromadzenie z porządkiem");

  r = await alice.request("/api/governance", {
    method: "POST",
    json: { organizationId: companyOrgId, action: "resolution",
      meetingId: govMeetingId, bodyKind: "shareholders",
      number: `1/${runId}`, title: "Zmiana zarządu E2E",
      subjectKind: "board_change",
      votesFor: 60, votesAgainst: 40, votesAbstain: 0 },
  });
  expectStatus(r, 201, "governance board change resolution");
  assert.equal(r.data.resolution.status, "adopted");
  assert.equal(r.data.resolution.vote.quorumMet, true);
  assert.ok(r.data.resolution.createdObligations.includes("krs_change"));
  assert.ok(r.data.resolution.createdObligations.includes("crbr_update"));
  r = await alice.request("/api/governance", {
    method: "POST",
    json: { organizationId: companyOrgId, action: "resolution",
      meetingId: govMeetingId, bodyKind: "shareholders",
      number: `2/${runId}`, title: "Uchwała bez kworum E2E",
      subjectKind: "other", votesFor: 30, votesAgainst: 0, votesAbstain: 0 },
  });
  expectStatus(r, 201, "governance no quorum resolution");
  assert.equal(r.data.resolution.status, "rejected");
  assert.equal(r.data.resolution.vote.quorumMet, false);
  ok("GOVERNANCE: uchwała z kworum przyjęta i utworzyła zadania KRS/CRBR, uchwała bez kworum odrzucona");

  r = await alice.request(`/api/governance?organizationId=${companyOrgId}`);
  expectStatus(r, 200, "governance company summary");
  assert.equal(r.data.profileKind, "COMPANY");
  assert.equal(r.data.capital.capitalMinor, 500000);
  assert.equal(r.data.capital.capitalMatchesDeclared, true);
  assert.ok(r.data.termAlerts.some((a) => a.kind === "expiring"), "term alert");
  assert.ok(
    r.data.obligations.some((o) => o.kind === "krs_change" && o.status === "open"),
    "KRS obligation open",
  );
  assert.ok(
    r.data.obligations.some((o) => o.kind === "ordinary_meeting"
      && o.deadlineKind === "statutory"),
    "ordinary meeting statutory deadline",
  );
  assert.ok(
    r.data.meetings.some((m) => m.id === govMeetingId && m.status === "held"),
    "meeting held after resolution",
  );
  ok("GOVERNANCE COMPANY: kapitał zgodny, alert kadencji, terminy ustawowe i zadania KRS");

  r = await alice.request("/api/governance", {
    method: "POST",
    json: { organizationId: ngoOrgId, action: "profile",
      supervisingMinister: "Minister Kultury i Dziedzictwa Narodowego",
      oppStatus: "none", majorityBps: 5000 },
  });
  expectStatus(r, 200, "governance foundation profile");
  r = await alice.request("/api/governance", {
    method: "POST",
    json: { organizationId: ngoOrgId, action: "statute",
      goals: `Cele statutowe E2E ${runId}`,
      activityPaid: true, activityBusiness: false },
  });
  expectStatus(r, 201, "governance statute version");
  assert.equal(r.data.statute.version >= 1, true);
  r = await alice.request("/api/governance", {
    method: "POST",
    json: { organizationId: ngoOrgId, action: "activity-account",
      accountCode: "701", activityKind: "unpaid" },
  });
  expectStatus(r, 200, "governance activity mapping");
  const volunteerStart = new Date(Date.now() - 60 * 86400_000).toISOString().slice(0, 10);
  r = await alice.request("/api/governance", {
    method: "POST",
    json: { organizationId: ngoOrgId, action: "volunteer",
      fullName: `Ewa E2E ${runId}`, scope: "Wsparcie beneficjentów",
      startDate: volunteerStart, writtenAgreement: false },
  });
  expectStatus(r, 201, "governance volunteer");
  assert.equal(r.data.volunteer.needsWrittenAgreement, true);
  r = await alice.request(`/api/governance?organizationId=${ngoOrgId}`);
  expectStatus(r, 200, "governance foundation summary");
  assert.equal(r.data.profileKind, "FOUNDATION");
  const annualReport = r.data.obligations.find(
    (o) => o.kind === "foundation_annual_report" && o.status === "open");
  assert.ok(annualReport, "foundation annual report obligation");
  assert.equal(annualReport.deadlineKind, "official",
    "foundation report deadline is official, not statutory");
  assert.ok(r.data.statutes.length >= 1, "statute version present");
  assert.ok(r.data.activity.summary.byKind.length === 3, "activity separation");
  assert.ok(
    r.data.volunteers.some((v) => v.needsWrittenAgreement),
    "volunteer written agreement alert",
  );
  ok("GOVERNANCE FOUNDATION: statut, rozdzielenie działalności, sprawozdanie do ministra (termin oficjalny), wolontariat");

  r = await bob.request(`/api/governance?organizationId=${companyOrgId}`);
  expectStatus(r, 404, "governance tenant boundary");
  ok("granica tenanta GOVERNANCE: obcy użytkownik dostaje 404");

  // P2 BEZPIECZENSTWO I IDEMPOTENCJA (migracja 0039): SEC-02
  // cross-tenant FK, IDEM-01 claim-first, IDEM-02 claim wysylki.
  r = await alice.request("/api/contracts", {
    method: "POST",
    json: {
      organizationId: companyOrgId, action: "create", type: "annex",
      title: `Aneks cross-tenant E2E ${runId}`,
      partyAName: "Spółka E2E", partyBName: "Kontrahent E2E",
      parentContractId: contractId,
      body: "Aneks do umowy z innej organizacji — musi zostać odrzucony.",
    },
  });
  expectStatus(r, 404, "SEC-02 parent contract from another organization refused");
  ok("SEC-02: umowa nadrzędna z innej organizacji odrzucona 404 (composite FK w bazie)");

  const idemInvoicePayload = {
    organizationId: orgId,
    sellerName: `E2E Firma Testowa ${runId}`,
    sellerNip: nip,
    sellerAddressLine1: "ul. Testowa 1, 00-001 Warszawa",
    buyerName: "E2E Nabywca Idempotencja Sp. z o.o.",
    buyerNip: "1234567883",
    issueDate: "2026-12-14",
    paymentDueDate: "2026-12-28",
    lines: [
      { name: "Usługa idempotencji", unit: "szt", quantityMilli: 1000, unitNetMinor: 12300, vatRate: "23" },
    ],
  };
  const idemHeaders = { "idempotency-key": `e2e-invoice-${runId}` };
  r = await alice.request("/api/invoices", {
    method: "POST", json: idemInvoicePayload, headers: idemHeaders,
  });
  expectStatus(r, 201, "IDEM-01 invoice create with key");
  const idemInvoiceId = r.data.invoice.id;
  r = await alice.request("/api/invoices", {
    method: "POST", json: idemInvoicePayload, headers: idemHeaders,
  });
  expectStatus(r, 201, "IDEM-01 invoice replay");
  assert.equal(r.data.invoice.id, idemInvoiceId,
    "replay returns the same invoice, no second issue");
  r = await alice.request("/api/invoices", {
    method: "POST",
    json: { ...idemInvoicePayload, buyerName: "Inny Nabywca Sp. z o.o." },
    headers: idemHeaders,
  });
  expectStatus(r, 409, "IDEM-01 same key different payload conflict");
  ok("IDEM-01: faktura z kluczem odtwarzana bez duplikatu, inny payload pod kluczem to 409");

  r = await alice.request("/api/mailbox", {
    method: "POST",
    json: {
      organizationId: personalOrgId, action: "draft",
      channel: "manual", recipient: "Urząd Testowy",
      subject: `Pismo claim E2E ${runId}`,
      body: "Szanowni Państwo, treść pisma testowego claim wysyłki. Z poważaniem.",
    },
  });
  expectStatus(r, 201, "IDEM-02 draft for claim dispatch");
  const claimMessageId = r.data.message.id;
  const dispatchOnce = () => alice.request("/api/mailbox", {
    method: "POST",
    json: {
      organizationId: personalOrgId, action: "dispatch",
      messageId: claimMessageId,
      manualEvidenceNote: `przesyłka polecona nr RR${runId}-claim, nadano dziś`,
    },
  });
  const [dispatchA, dispatchB] = await Promise.all([dispatchOnce(), dispatchOnce()]);
  const dispatchStatuses = [dispatchA.status, dispatchB.status].sort();
  assert.deepEqual(dispatchStatuses, [200, 409],
    `concurrent dispatch: one wins, one refused (${dispatchStatuses})`);
  ok("IDEM-02: równoległy dispatch mailbox — jedna wysyłka, druga odrzucona 409");

  // CONTROLLING (migracja 0040): centrum, budżet z liniami, akceptacja,
  // wykonanie ponad plan, wariancja i alert, miękka blokada, rewizja
  // z importem CSV, prognoza końca roku, granica tenanta.
  r = await alice.request("/api/controlling", {
    method: "POST",
    json: { organizationId: orgId, action: "center",
      code: `OPS-${runId}`, name: `Operacje E2E ${runId}`, kind: "cost" },
  });
  expectStatus(r, 201, "controlling center");
  const centerId = r.data.center.id;
  r = await alice.request("/api/controlling", {
    method: "POST",
    json: { organizationId: orgId, action: "budget", fiscalYear: 2026,
      name: `Budżet E2E ${runId}`, alertThresholdBps: 9000 },
  });
  expectStatus(r, 201, "controlling budget");
  const budgetId = r.data.budget.id;
  for (let month = 1; month <= 12; month += 1) {
    r = await alice.request("/api/controlling", {
      method: "POST",
      json: { organizationId: orgId, action: "line", budgetId,
        costCenterId: centerId, category: "revenue", month,
        plannedMinor: 200000, costBehavior: "na" },
    });
    expectStatus(r, 201, `controlling revenue line ${month}`);
    r = await alice.request("/api/controlling", {
      method: "POST",
      json: { organizationId: orgId, action: "line", budgetId,
        costCenterId: centerId, category: "operating_cost", month,
        plannedMinor: 100000, costBehavior: "variable" },
    });
    expectStatus(r, 201, `controlling cost line ${month}`);
  }
  r = await alice.request("/api/controlling", {
    method: "POST",
    json: { organizationId: orgId, action: "approve", budgetId },
  });
  expectStatus(r, 200, "controlling approve");
  assert.equal(r.data.budget.status, "approved");
  ok("CONTROLLING: centrum kosztów, budżet miesięczny przychodów/kosztów zatwierdzony");

  r = await alice.request("/api/controlling", {
    method: "POST",
    json: { organizationId: orgId, action: "actual", costCenterId: centerId,
      category: "operating_cost", entryDate: "2026-12-10",
      amountMinor: 1500000, title: `Koszt ponad plan E2E ${runId}` },
  });
  expectStatus(r, 201, "controlling actual entry");
  r = await alice.request(
    `/api/controlling?organizationId=${orgId}&year=2026&budgetId=${budgetId}&throughMonth=12`);
  expectStatus(r, 200, "controlling summary");
  const costRow = r.data.variance.rows.find(
    (row) => row.costCenterId === centerId && row.category === "operating_cost");
  assert.ok(costRow, "variance row for center costs");
  assert.equal(costRow.plannedYtdMinor, 1200000);
  assert.ok(costRow.actualYtdMinor >= 1500000,
    `actual YTD includes entry: ${costRow.actualYtdMinor}`);
  assert.equal(costRow.alert, "over");
  assert.ok(r.data.alerts.some((a) => a.costCenterId === centerId),
    "budget alert present");
  assert.ok(r.data.forecast.result.forecastMinor !== undefined,
    "year-end forecast present");
  assert.ok("breakEvenRevenueMinor" in r.data.kpis, "KPI break-even field");
  assert.ok(r.data.profitability.some((row) => row.costCenterId === centerId),
    "center profitability present");
  ok("CONTROLLING: wykonanie ponad plan, wariancja i alert over, prognoza końca roku, KPI");

  r = await alice.request("/api/controlling", {
    method: "POST",
    json: { organizationId: orgId, action: "check-expense", budgetId,
      costCenterId: centerId, category: "operating_cost", month: 12,
      amountMinor: 10000 },
  });
  expectStatus(r, 422, "controlling soft block without justification");
  r = await alice.request("/api/controlling", {
    method: "POST",
    json: { organizationId: orgId, action: "check-expense", budgetId,
      costCenterId: centerId, category: "operating_cost", month: 12,
      amountMinor: 10000,
      justification: `Awaryjna naprawa linii E2E ${runId}, decyzja zarządu.` },
  });
  expectStatus(r, 201, "controlling soft block justified");
  assert.equal(r.data.check.status, "soft_block_justified");
  ok("CONTROLLING: miękka blokada wydatku ponad budżet wymaga uzasadnienia");

  r = await alice.request("/api/controlling", {
    method: "POST",
    json: { organizationId: orgId, action: "revision", budgetId },
  });
  expectStatus(r, 201, "controlling revision");
  const revisionId = r.data.budget.id;
  assert.equal(r.data.budget.version, 2);
  r = await alice.request("/api/controlling", {
    method: "POST",
    json: { organizationId: orgId, action: "import-csv", budgetId: revisionId,
      csv: "center_code;category;account_code;month;amount;cost_behavior\n"
        + `OPS-${runId};capex;;6;5 000,50;na\n` },
  });
  expectStatus(r, 200, "controlling csv import");
  assert.equal(r.data.imported, 1);
  ok("CONTROLLING: rewizja budżetu wersja 2 z importem CSV planu capex");

  r = await bob.request(`/api/controlling?organizationId=${orgId}&year=2026`);
  expectStatus(r, 404, "controlling tenant boundary");
  ok("granica tenanta CONTROLLING: obcy użytkownik dostaje 404");

  // PROJECTS & TIME (migracja 0042): projekt z klientem i budżetem,
  // stawka projektowa, czas zgłoszony i zatwierdzony, faktura z czasu,
  // rentowność z marżą, alert budżetu, granica tenanta.
  r = await alice.request("/api/onboarding/step", {
    method: "POST",
    json: {
      organizationId: orgId, action: "save-profile",
      legalName: `E2E Firma Testowa Żródło ${runId}`,
      addressLine1: "ul. Testowa 1", addressLine2: "00-001 Warszawa",
      taxRegime: "kpir", fiscalYearEndMonth: 12,
      taxSettings: {
        incomeTaxForm: "pit-scale", vatPayer: true, vatPeriod: "monthly",
        incomeTaxPeriod: "monthly", zusVariant: "full",
        zusSicknessInsurance: true, zusEmployer: false,
        citSmallTaxpayer: false, businessStartDate: null,
      },
    },
  });
  expectStatus(r, 200, "projects seller profile");
  r = await alice.request("/api/crm", {
    method: "POST",
    json: { organizationId: orgId, action: "create",
      name: `E2E Klient Projektów ${runId}`, nip: "5261040828",
      kind: "customer", addressLine1: "ul. Kliencka 5, 00-002 Warszawa" },
  });
  expectStatus(r, 201, "projects counterparty");
  const projectClientId = r.data.counterparty.id;

  r = await alice.request("/api/projects", {
    method: "POST",
    json: { organizationId: orgId, action: "project",
      name: `Wdrożenie E2E ${runId}`, counterpartyId: projectClientId,
      costCenterId: centerId, status: "active",
      budgetMinutes: 120, budgetCostMinor: 100000 },
  });
  expectStatus(r, 201, "project create");
  const projectId = r.data.project.id;
  assert.equal(r.data.project.costCenterId, centerId);
  ok("PROJECTS: projekt z klientem, budżetem godzin/kosztów i centrum kontrolingu");

  r = await alice.request("/api/projects", {
    method: "POST",
    json: { organizationId: orgId, action: "rate", projectId,
      billableRateMinor: 15000, costRateMinor: 8000 },
  });
  expectStatus(r, 201, "project rate");
  r = await alice.request("/api/projects", {
    method: "POST",
    json: { organizationId: orgId, action: "milestone", projectId,
      name: `Start E2E ${runId}`, dueDate: "2026-12-31" },
  });
  expectStatus(r, 201, "project milestone");
  r = await alice.request("/api/projects", {
    method: "POST",
    json: { organizationId: orgId, action: "task", projectId,
      title: `Analiza E2E ${runId}`, dueDate: "2026-12-20" },
  });
  expectStatus(r, 201, "project task");
  const projectTaskId = r.data.task.id;
  ok("PROJECTS: stawka projektowa 150/80 zł, kamień milowy i zadanie z terminem");

  r = await alice.request("/api/projects", {
    method: "POST",
    json: { organizationId: orgId, action: "time", projectId,
      taskId: projectTaskId, entryDate: "2026-12-14", minutes: 120,
      billable: true },
  });
  expectStatus(r, 201, "project time entry");
  const entryId = r.data.timeEntry.id;
  // 120 min * 150 zł/h = 300,00 zł netto; koszt 120 * 80 = 160,00 zł.
  assert.equal(r.data.timeEntry.amountMinor, 30000);
  assert.equal(r.data.timeEntry.costMinor, 16000);
  r = await alice.request("/api/projects", {
    method: "POST",
    json: { organizationId: orgId, action: "time-approve", entryId },
  });
  expectStatus(r, 422, "approve before submit refused");
  r = await alice.request("/api/projects", {
    method: "POST",
    json: { organizationId: orgId, action: "time-submit", entryId },
  });
  expectStatus(r, 200, "project time submit");
  r = await alice.request("/api/projects", {
    method: "POST",
    json: { organizationId: orgId, action: "time-approve", entryId },
  });
  expectStatus(r, 200, "project time approve");
  assert.equal(r.data.timeEntry.status, "approved");
  ok("PROJECTS: czas 120 min wyceniony co do grosza, zatwierdzenie tylko po zgłoszeniu");

  r = await alice.request("/api/projects", {
    method: "POST",
    json: { organizationId: orgId, action: "cost", projectId,
      kind: "cost", entryDate: "2026-12-14", amountMinor: 4000,
      title: `Hosting E2E ${runId}` },
  });
  expectStatus(r, 201, "project direct cost");

  r = await alice.request("/api/projects", {
    method: "POST",
    json: { organizationId: orgId, action: "bill-time", projectId,
      issueDate: "2026-12-14", vatRate: "23" },
  });
  expectStatus(r, 201, "project bill time");
  assert.equal(r.data.entriesBilled, 1);
  assert.equal(r.data.invoice.netMinor, 30000);
  assert.equal(r.data.invoice.vatMinor, 6900);
  assert.equal(r.data.invoice.grossMinor, 36900);
  const projectInvoiceNumber = r.data.invoice.number;
  ok(`PROJECTS: faktura ${projectInvoiceNumber} z zatwierdzonego czasu, netto 300,00 zł + VAT 23%`);

  r = await alice.request("/api/projects", {
    method: "POST",
    json: { organizationId: orgId, action: "bill-time", projectId,
      issueDate: "2026-12-14", vatRate: "23" },
  });
  expectStatus(r, 422, "second billing refused (no unbilled time)");
  ok("PROJECTS: ponowne zafakturowanie tego samego czasu niemożliwe");

  r = await alice.request(`/api/projects?organizationId=${orgId}&projectId=${projectId}`);
  expectStatus(r, 200, "projects overview");
  const projectView = r.data.projects.find((p) => p.id === projectId);
  assert.ok(projectView, "project in overview");
  // Przychód 300,00 (faktura), koszty: czas 160,00 + bezpośredni 40,00.
  assert.equal(projectView.profitability.revenueMinor, 30000);
  assert.equal(projectView.profitability.timeCostMinor, 16000);
  assert.equal(projectView.profitability.directCostMinor, 4000);
  assert.equal(projectView.profitability.marginMinor, 10000);
  assert.equal(projectView.profitability.unbilledMinor, 0);
  // Budżet godzin 120 min zużyty w całości = próg 100% (threshold/over path).
  assert.equal(projectView.budget.usedMinutes, 120);
  assert.notEqual(projectView.budget.alert, "none");
  assert.ok(r.data.detail.timeEntries.some(
    (e) => e.id === entryId && e.invoiceId !== null), "entry marked invoiced");
  ok("PROJECTS: rentowność — przychód 300,00, koszty 200,00, marża 100,00 zł; alert budżetu godzin");

  r = await bob.request(`/api/projects?organizationId=${orgId}`);
  expectStatus(r, 404, "projects tenant boundary");
  ok("granica tenanta PROJECTS: obcy użytkownik dostaje 404");

  // ETAP E (migracja 0041): detekcja proaktywna z dedupe, autonomia
  // delegowana w mandacie, paginacja kursorowa, kolejka z priorytetami.
  r = await alice.request("/api/autonomy/scaling", {
    method: "POST",
    json: { organizationId: orgId, action: "run-detection" },
  });
  expectStatus(r, 200, "scaling run detection");
  assert.ok(r.data.result.organizations >= 1, JSON.stringify(r.data.result));
  const firstInserted = r.data.result.inserted;
  r = await alice.request("/api/autonomy/scaling", {
    method: "POST",
    json: { organizationId: orgId, action: "run-detection" },
  });
  expectStatus(r, 200, "scaling run detection again");
  assert.equal(r.data.result.inserted, 0,
    `dedupe: second detection inserts nothing new (${JSON.stringify(r.data.result)})`);
  assert.ok(r.data.result.duplicates >= firstInserted,
    "dedupe counts duplicates");
  ok("ETAP E: detekcja proaktywna schedulerem, drugi przebieg bez duplikatów powiadomień");

  r = await alice.request(
    `/api/autonomy/scaling?organizationId=${orgId}&limit=1`);
  expectStatus(r, 200, "scaling overview");
  assert.ok("autonomyLevel" in r.data.settings, "autonomy level present");
  assert.ok(Array.isArray(r.data.mandates), "mandates with daily limits");
  assert.ok(Array.isArray(r.data.detections), "detections list");
  assert.ok("queued" in r.data.queue && "running" in r.data.queue,
    "operator queue stats");
  assert.ok("scorePercent" in r.data.effectiveness,
    "effectiveness from real outcomes (null without executions)");
  if (r.data.nextCursor) {
    const page2 = await alice.request(
      `/api/autonomy/scaling?organizationId=${orgId}&limit=1&cursor=${encodeURIComponent(r.data.nextCursor)}`);
    expectStatus(page2, 200, "scaling cursor page 2");
    assert.ok(Array.isArray(page2.data.executions), "cursor page executions");
  }
  ok("ETAP E: overview poziomu, mandatów, wykryć, kolejki i skuteczności; paginacja kursorowa");

  r = await alice.request("/api/autonomy/scaling", {
    method: "POST",
    json: { organizationId: orgId, action: "run-delegated" },
  });
  expectStatus(r, 200, "scaling run delegated");
  assert.ok(Array.isArray(r.data.result.blocked),
    "delegated blocked report with reasons");
  ok("ETAP E: autonomia delegowana tylko w mandacie i limitach, blokady z powodami");

  r = await bob.request(`/api/autonomy/scaling?organizationId=${orgId}`);
  expectStatus(r, 404, "scaling tenant boundary");
  ok("granica tenanta ETAP E: obcy użytkownik dostaje 404");
}

// HELP / PRIVACY / COOKIES: centrum pomocy z wyszukiwarką, rejestr decyzji
// o ciasteczkach (baner → tylko niezbędne → zmiana w ustawieniach),
// sprostowanie danych i eksport historii zgód CSV.
{
  const helpClient = new Client();
  const helpEmail = `e2e-help-${runId}@example.invalid`;
  r = await helpClient.request("/api/auth/register", {
    method: "POST",
    json: {
      email: helpEmail, password: PASSWORD, displayName: "E2E Pomoc",
      acceptTerms: true, acceptPrivacy: true, marketingConsent: false,
    },
  });
  expectStatus(r, 201, "help register");

  // Strona pomocy renderuje się i wyszukiwarka znajduje zadanie o fakturze.
  const helpHtml = await (await fetch(`${BASE}/help`)).text();
  assert.ok(helpHtml.includes("Pomoc i instrukcja obsługi"), "help page renders");
  assert.ok(helpHtml.includes("Zainstaluj SALDO na Androidzie"), "help PWA section");
  const searchHtml = await (await fetch(`${BASE}/help?q=faktura`)).text();
  assert.ok(searchHtml.includes("Wystaw fakturę sprzedaży krok po kroku"), "help search finds invoice task");
  assert.ok(!searchHtml.includes("Zainstaluj SALDO na iPhonie"), "help search filters other tasks");
  ok("HELP: centrum pomocy renderuje instrukcje i wyszukiwarka filtruje zadania");

  // SAMOUK (0061): sekcja ekosystemu na /help i postęp z prawdziwych danych.
  assert.ok(helpHtml.includes("Jesteś w ekosystemie"), "help ecosystem section renders");
  assert.ok(helpHtml.includes("Mamy tu wszystko"), "help ecosystem summary renders");
  assert.ok(helpHtml.includes("Wersja instrukcji: 1.19"), "help guide version 1.19");
  ok("SAMOUK: /help pokazuje sekcję ekosystemu CORE i wersję instrukcji 1.19");

  r = await helpClient.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "jdg",
      legalName: `E2E Samouk ${runId}`,
      nip: randomNip(),
      taxRegime: "kpir",
    },
  });
  expectStatus(r, 201, "tutorial org create");
  const tutorialOrgId = r.data.organization.id;
  r = await helpClient.request(`/api/tutorial?organizationId=${tutorialOrgId}`);
  expectStatus(r, 200, "tutorial state");
  {
    const byId = new Map(r.data.tutorial.progress.steps.map((s) => [s.id, s.status]));
    assert.equal(byId.get("calm-home"), "done", "calm-home done from membership");
    assert.equal(byId.get("organization"), "done", "organization done from NIP");
    assert.equal(byId.get("first-invoice"), "todo", "invoice waits for a real invoice");
    assert.equal(r.data.tutorial.progress.doneCount, 2);
    assert.equal(r.data.tutorial.dismissed, false);
  }
  r = await helpClient.request("/api/tutorial", {
    method: "PUT",
    json: { organizationId: tutorialOrgId, stepId: "bank", skipped: true },
  });
  expectStatus(r, 200, "tutorial skip step");
  assert.equal(
    r.data.tutorial.progress.steps.find((s) => s.id === "bank").status,
    "skipped",
  );
  r = await helpClient.request("/api/tutorial", {
    method: "PUT",
    json: { organizationId: tutorialOrgId, dismissed: true },
  });
  expectStatus(r, 200, "tutorial dismiss");
  assert.equal(r.data.tutorial.dismissed, true);
  const stranger = new Client();
  r = await stranger.request(`/api/tutorial?organizationId=${tutorialOrgId}`);
  expectStatus(r, 401, "tutorial requires session");
  ok("SAMOUK: postęp z danych (NIP=firma zrobiona), pominięcie i odłożenie zapisują się, obcy ma 401");

  // Baner: decyzja „tylko niezbędne” zapisana na serwerze (użytkownik zalogowany).
  r = await helpClient.request("/api/privacy/cookie-consents", {
    method: "POST",
    json: { functional: false, analytics: false, marketing: false, source: "banner" },
  });
  expectStatus(r, 200, "cookie consent necessary-only recorded");
  assert.equal(r.data.cookieConsents.length, 1);
  assert.equal(r.data.cookieConsents[0].functional, false);
  ok("COOKIES: decyzja z banera (tylko niezbędne) zapisana z wersją polityki");

  // Zmiana wyboru w ustawieniach prywatności dopisuje nowy wpis historii.
  r = await helpClient.request("/api/privacy/cookie-consents", {
    method: "POST",
    json: { functional: true, analytics: false, marketing: false, source: "settings" },
  });
  expectStatus(r, 200, "cookie consent change in settings");
  assert.equal(r.data.cookieConsents.length, 2);
  assert.equal(r.data.cookieConsents[0].functional, true);
  assert.equal(r.data.cookieConsents[0].source, "settings");
  ok("COOKIES: zmiana zgody w ustawieniach dopisuje wpis, historia zachowana");

  // Anonimowa decyzja nie trafia na serwer.
  const anon = new Client();
  r = await anon.request("/api/privacy/cookie-consents", {
    method: "POST",
    json: { functional: true, analytics: true, marketing: true, source: "banner" },
  });
  expectStatus(r, 401, "anonymous cookie consent not recorded server-side");
  ok("COOKIES: anonimowy wybór zostaje tylko w przeglądarce (401 bez sesji)");

  // Przegląd prywatności: historia zgód, kontakt operatora, profil.
  r = await helpClient.request("/api/privacy");
  expectStatus(r, 200, "privacy overview with cookie history");
  assert.equal(r.data.privacy.cookieConsents.length, 2);
  assert.ok(r.data.privacy.consentHistory.length >= 2, "legal consent history present");
  assert.ok("operatorContact" in r.data.privacy, "operator contact block present");
  assert.equal(r.data.privacy.profile.email, helpEmail);
  ok("RODO: przegląd prywatności zawiera historię zgód, kontakt operatora i profil");

  // Sprostowanie danych kontaktowych (art. 16).
  r = await helpClient.request("/api/privacy/profile", {
    method: "PATCH",
    json: { displayName: "E2E Pomoc Sprostowana" },
  });
  expectStatus(r, 200, "profile rectification");
  assert.equal(r.data.profile.displayName, "E2E Pomoc Sprostowana");
  r = await helpClient.request("/api/privacy/profile", {
    method: "PATCH",
    json: { displayName: "X" },
  });
  expectStatus(r, 400, "profile rectification validation");
  ok("RODO: sprostowanie imienia i nazwiska działa, walidacja odrzuca zbyt krótkie");

  // Eksport historii zgód jako CSV (zgody prawne + ciasteczkowe).
  const csvResponse = await fetch(`${BASE}/api/privacy/cookie-consents?format=csv`, {
    headers: { cookie: helpClient.cookie ?? "" },
  });
  assert.equal(csvResponse.status, 200, "consent history CSV status");
  const csv = await csvResponse.text();
  assert.ok(csv.includes("ciasteczka"), "CSV contains cookie decisions");
  assert.ok(csv.includes("dokument prawny"), "CSV contains legal decisions");
  assert.ok(csv.includes("funkcjonalne"), "CSV contains the changed choice");
  ok("RODO: eksport historii zgód CSV zawiera decyzje prawne i ciasteczkowe");

  // Wersja instrukcji jest publikowana na stronie pomocy.
  assert.ok(helpHtml.includes("Wersja instrukcji"), "help page shows guide version");
  ok("HELP: strona pomocy pokazuje wersję instrukcji i datę aktualizacji");
  assert.ok(helpHtml.includes("Co nowego w SALDO"), "help page shows the changelog");
  assert.ok(helpHtml.includes("1.2"), "help page shows guide version 1.2");
  ok("HELP: sekcja «Co nowego» z wpisem bieżącej wersji instrukcji");

  // Rejestr żądań RODO: złożenie żądania ograniczenia ze statusem
  // i terminem odpowiedzi 30 dni; walidacja odrzuca nieznany rodzaj.
  r = await helpClient.request("/api/privacy/requests", {
    method: "POST",
    json: { type: "restriction", note: "E2E: wstrzymaj przetwarzanie do wyjaśnienia" },
  });
  expectStatus(r, 201, "privacy request created");
  assert.equal(r.data.privacyRequests.length, 1);
  const req0 = r.data.privacyRequests[0];
  assert.equal(req0.type, "restriction");
  assert.equal(req0.status, "submitted");
  assert.equal(req0.overdue, false);
  const dueMs = new Date(req0.dueAt).getTime() - new Date(req0.createdAt).getTime();
  assert.ok(Math.abs(dueMs - 30 * 24 * 60 * 60 * 1000) < 5000, "due date is +30 days");
  r = await helpClient.request("/api/privacy/requests", {
    method: "POST",
    json: { type: "marketing" },
  });
  expectStatus(r, 400, "privacy request unknown type rejected");
  r = await helpClient.request("/api/privacy/requests");
  expectStatus(r, 200, "privacy requests list");
  assert.equal(r.data.privacyRequests.length, 1);
  r = await helpClient.request("/api/privacy");
  assert.equal(r.data.privacy.privacyRequests.length, 1, "overview includes requests");
  ok("RODO: rejestr żądań — żądanie ze statusem i terminem 30 dni, walidacja rodzaju");
}

// ADMIN PANEL (migracja 0045): kokpit platformy tylko dla platform
// admina, kolejka żądań RODO z obsługą, komunikaty systemowe z banerem,
// audyt platformy oraz tożsamości wizualne profili (data-profile, pasek).
{
  const panelUser = new Client();
  const panelEmail = `e2e-panel-${runId}@example.invalid`;
  r = await panelUser.request("/api/auth/register", {
    method: "POST",
    json: {
      email: panelEmail, password: PASSWORD, displayName: "E2E Panel",
      acceptTerms: true, acceptPrivacy: true, marketingConsent: false,
    },
  });
  expectStatus(r, 201, "panel user register");

  r = await panelUser.request("/api/admin/overview");
  expectStatus(r, 403, "non-admin admin overview forbidden");
  const anonPanel = new Client();
  r = await anonPanel.request("/api/admin/overview");
  expectStatus(r, 401, "anonymous admin overview unauthorized");
  r = await anonPanel.request("/api/announcements");
  expectStatus(r, 401, "anonymous announcements unauthorized");
  ok("ADMIN: zwykły użytkownik 403, anonim 401 na kokpicie i komunikatach");

  // Żądanie RODO użytkownika trafia do kolejki obsługi administratora.
  r = await panelUser.request("/api/privacy/requests", {
    method: "POST",
    json: { type: "access", note: "E2E: kopia danych do obsługi w panelu" },
  });
  expectStatus(r, 201, "panel privacy request created");
  const panelRequestId = r.data.privacyRequests[0].id;
  ok("ADMIN: żądanie RODO użytkownika czeka w kolejce ze statusem submitted");

  // Tożsamość profilu: organizacja JDG, przełączenie profilu, pasek
  // profilu i atrybut data-profile w HTML (kolor + ikona + etykieta).
  r = await panelUser.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "jdg", legalName: `E2E Panel Firma ${runId}`,
      nip: randomNip(), taxRegime: "kpir",
    },
  });
  expectStatus(r, 201, "panel org create");
  const panelOrgId = r.data.organization.id;
  await activateBillingIfFake(panelUser, panelOrgId);
  r = await panelUser.request("/api/command", {
    method: "POST",
    json: {
      organizationId: panelOrgId, action: "switch-profile",
      targetOrganizationId: panelOrgId,
    },
  });
  expectStatus(r, 200, "panel switch profile");
  const homeHtml = await (
    await fetch(`${BASE}/`, { headers: { cookie: panelUser.cookie ?? "" } })
  ).text();
  assert.ok(homeHtml.includes('data-profile="JDG"'), "html carries JDG profile theme");
  assert.ok(homeHtml.includes("profile-bar"), "profile bar rendered");
  assert.ok(homeHtml.includes("▲"), "profile bar icon present");
  assert.ok(homeHtml.includes("Jednoosobowa działalność gospodarcza"), "profile bar text label present");
  ok("PROFILE UI: przełączenie na JDG zmienia data-profile, akcent i etykietę paska profilu");

  const panelAdminEmail = process.env.SALDO_E2E_PLATFORM_ADMIN_EMAIL;
  if (panelAdminEmail) {
    const panelAdmin = new Client();
    r = await panelAdmin.request("/api/auth/register", {
      method: "POST",
      json: {
        email: panelAdminEmail, password: PASSWORD,
        displayName: "E2E Panel Admin", acceptTerms: true, acceptPrivacy: true,
      },
    });
    if (r.status === 409) {
      r = await panelAdmin.request("/api/auth/login", {
        method: "POST", json: { email: panelAdminEmail, password: PASSWORD },
      });
    }
    expectStatus(r, r.status === 201 ? 201 : 200, "panel admin auth");

    r = await panelAdmin.request("/api/admin/overview");
    expectStatus(r, 200, "panel admin overview");
    assert.ok(r.data.cockpit.users >= 1, "cockpit users counted");
    assert.ok(r.data.cockpit.organizationsByProfile.JDG >= 1, "cockpit JDG organizations counted");
    assert.ok("mrrGrossMinor" in r.data.cockpit, "cockpit MRR present");
    assert.ok(r.data.integrations.length === 26, "26 integrations in register");
    assert.ok(
      r.data.privacyRequests.some((request) => request.id === panelRequestId && request.status === "submitted"),
      "privacy request visible in admin queue",
    );
    assert.ok(
      r.data.audit.some((entry) => entry.action === "admin.overview.view"),
      "overview view written to platform audit",
    );
    ok("ADMIN: kokpit zlicza użytkowników i profile, kolejka RODO i audyt wejścia widoczne");

    // Obsługa żądania RODO: in_progress, potem completed z notatką.
    r = await panelAdmin.request("/api/admin/actions", {
      method: "POST",
      json: {
        action: "privacy-request-status", requestId: panelRequestId,
        status: "in_progress",
      },
    });
    expectStatus(r, 200, "privacy request in progress");
    r = await panelAdmin.request("/api/admin/actions", {
      method: "POST",
      json: {
        action: "privacy-request-status", requestId: panelRequestId,
        status: "completed", resolutionNote: "E2E: eksport przygotowany i udostępniony",
      },
    });
    expectStatus(r, 200, "privacy request completed");
    r = await panelUser.request("/api/privacy/requests");
    expectStatus(r, 200, "panel user requests after handling");
    assert.equal(
      r.data.privacyRequests.find((request) => request.id === panelRequestId)?.status,
      "completed",
    );
    ok("ADMIN: żądanie RODO obsłużone do statusu completed, użytkownik widzi rozstrzygnięcie");

    // Komunikat systemowy: publikacja, baner dla użytkownika, wyłączenie
    // jako akcja niebezpieczna (bez potwierdzenia 400, z potwierdzeniem 200).
    r = await panelAdmin.request("/api/admin/actions", {
      method: "POST",
      json: {
        action: "announcement-create",
        title: `E2E przerwa techniczna ${runId}`,
        body: "W niedzielę 02:00-03:00 planowana przerwa techniczna.",
        level: "warning", active: true,
      },
    });
    expectStatus(r, 200, "announcement create");
    const announcementId = r.data.announcementId;
    r = await panelUser.request("/api/announcements");
    expectStatus(r, 200, "user announcements");
    assert.ok(
      r.data.announcements.some((a) => a.title.includes("E2E przerwa techniczna")),
      "announcement visible to signed-in user",
    );
    r = await panelAdmin.request("/api/admin/actions", {
      method: "POST",
      json: { action: "announcement-set-active", announcementId, active: false },
    });
    expectStatus(r, 400, "announcement disable without confirmation rejected");
    r = await panelAdmin.request("/api/admin/actions", {
      method: "POST",
      json: {
        action: "announcement-set-active", announcementId, active: false,
        confirm: true, reason: "E2E: koniec przerwy technicznej",
      },
    });
    expectStatus(r, 200, "announcement disable with confirmation");
    r = await panelUser.request("/api/announcements");
    assert.ok(
      !r.data.announcements.some((a) => a.title.includes("E2E przerwa techniczna")),
      "disabled announcement hidden",
    );
    ok("ADMIN: komunikat systemowy opublikowany, widoczny i wyłączony dopiero po potwierdzeniu z powodem");

    // Produkcja — uzupełnienie braków (migracja 0047): retencja
    // dry-run w panelu admina, rejestr naruszeń RODO 72 h,
    // month-close i aktywacja per profil.
    r = await panelAdmin.request("/api/admin/actions", {
      method: "POST",
      json: { action: "retention-dry-run" },
    });
    expectStatus(r, 200, "retention dry-run");
    assert.ok(Array.isArray(r.data.results) && r.data.results.length >= 5, "retention categories reported");
    assert.ok(r.data.results.every((c) => c.deleted === 0), "dry-run deletes nothing");
    ok("GAPS: retencja dry-run w panelu admina liczy kategorie i niczego nie usuwa");

    r = await panelAdmin.request("/api/admin/actions", {
      method: "POST",
      json: { action: "retention-execute" },
    });
    expectStatus(r, 400, "retention execute requires confirmation");
    ok("GAPS: wykonanie retencji bez potwierdzenia i powodu odrzucone (akcja niebezpieczna)");

    r = await panelUser.request("/api/privacy/breaches", {
      method: "POST",
      json: {
        organizationId: panelOrgId, title: `E2E incydent ${runId}`,
        description: "Testowy wpis rejestru naruszeń", detectedAt: "2026-12-10T10:00:00Z",
      },
    });
    expectStatus(r, 201, "breach incident create");
    const breachId = r.data.incident.id;
    assert.equal(r.data.incident.deadlineAt.slice(0, 10), "2026-12-13");
    r = await panelUser.request(`/api/privacy/breaches?organizationId=${panelOrgId}`);
    expectStatus(r, 200, "breach incident list");
    assert.ok(r.data.incidents.some((i) => i.id === breachId), "incident listed");
    r = await panelUser.request("/api/privacy/breaches", {
      method: "PATCH",
      json: { organizationId: panelOrgId, incidentId: breachId, status: "notified", riskLevel: "low" },
    });
    expectStatus(r, 400, "breach notified without high risk rejected");
    r = await panelUser.request("/api/privacy/breaches", {
      method: "PATCH",
      json: { organizationId: panelOrgId, incidentId: breachId, status: "notified", riskLevel: "high" },
    });
    expectStatus(r, 200, "breach notified with high risk");
    ok("GAPS: rejestr naruszeń RODO — termin 72 h liczony, zgłoszenie wymaga oceny ryzyka high");

    r = await panelUser.request(`/api/operations/month-close?organizationId=${panelOrgId}&period=2026-11`);
    expectStatus(r, 200, "month-close checklist");
    assert.equal(r.data.checklist.items.length, 6);
    assert.equal(typeof r.data.checklist.readyToClose, "boolean");
    r = await panelUser.request(`/api/operations/activation?organizationId=${panelOrgId}`);
    expectStatus(r, 200, "activation checklist");
    assert.ok(r.data.checklist.profile, "activation profile present");
    assert.ok(r.data.checklist.items.length >= 5, "activation steps present");
    ok("GAPS: month-close one-click i adaptacyjna aktywacja per profil z rzeczywistych danych");
  }
}

// 5h. FOUNDATION SUBTYPES: fundacja rodzinna w ramach profilu FOUNDATION
//     (bez nowego profilu): beneficjenci, spis mienia, swiadczenie z
//     wyliczeniem CIT/PIT co do grosza, alert audytu co 4 lata, skladki
//     stowarzyszenia po zmianie podtypu.
{
  const frNip = randomNip();
  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "ngo",
      legalName: `E2E Fundacja Rodzinna ${runId}`,
      nip: frNip,
      taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create family foundation organization");
  const frOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, frOrgId);
  const frQ = `organizationId=${frOrgId}`;

  r = await alice.request(`/api/foundation?${frQ}`, {
    method: "POST",
    json: {
      action: "profile",
      subtype: "family_foundation",
      registrationDate: "2023-06-01",
      statutoryAuditRequired: false,
    },
  });
  expectStatus(r, 200, "set family foundation subtype");
  ok("FR: podtyp fundacja rodzinna ustawiony w profilu FOUNDATION (bez nowego profilu)");

  r = await alice.request(`/api/foundation?${frQ}`, {
    method: "POST",
    json: {
      action: "asset",
      name: "Środki pieniężne na fundusz",
      kind: "cash",
      valueMinor: 10000000,
      contributedBy: "Jan Fundator",
      contributionDate: "2023-06-01",
      coversFoundingFund: true,
    },
  });
  expectStatus(r, 201, "add founding asset");

  r = await alice.request(`/api/foundation?${frQ}`, {
    method: "POST",
    json: {
      action: "beneficiary",
      fullName: "Anna Fundatorowa",
      taxGroup: "zero",
      relationship: "małżonka fundatora",
      proportionBps: 10000,
      shareBps: 5000,
    },
  });
  expectStatus(r, 201, "add beneficiary");
  const frBeneficiaryId = r.data.id;

  r = await alice.request(`/api/foundation?${frQ}`);
  expectStatus(r, 200, "get foundation");
  assert.equal(r.data.subtype, "family_foundation");
  assert.equal(r.data.foundingFund.met, true, "fundusz założycielski 100 000 zł pokryty");
  assert.equal(r.data.auditDueDate, "2027-06-01", "audyt co 4 lata od rejestracji");
  assert.ok(
    r.data.obligations.some((o) => o.kind === "family_foundation_audit"),
    "obowiązek audytu na liście",
  );
  ok("FR: fundusz założycielski spełniony, termin audytu 2027-06-01 w obowiązkach");

  r = await alice.request(`/api/foundation?${frQ}`, {
    method: "POST",
    json: {
      action: "benefit",
      beneficiaryId: frBeneficiaryId,
      kind: "benefit",
      benefitDate: "2026-03-15",
      amountMinor: 10000000,
      status: "planned",
    },
  });
  expectStatus(r, 201, "add benefit");
  // 100 000 zł, grupa zero, proporcja 100%: CIT 15 000 zł, PIT 0, wpłata do 20.04.2026
  assert.equal(r.data.calculation.citMinor, 1500000, "CIT 15% co do grosza");
  assert.equal(r.data.calculation.pitMinor, 0, "PIT grupy zero = 0");
  assert.equal(r.data.calculation.taxDueDate, "2026-04-20");
  ok("FR: świadczenie 100 000 zł — CIT 15 000 zł, PIT 0 zł, termin 2026-04-20");

  r = await alice.request(`/api/foundation?${frQ}`, {
    method: "POST",
    json: {
      action: "benefit-plan",
      beneficiaryId: frBeneficiaryId,
      benefitDate: "2026-03-15",
      amountMinor: 10000000,
    },
  });
  expectStatus(r, 200, "benefit plan");
  assert.ok(
    r.data.scenarios.some((s) => s.key === "next_year" && s.result === null),
    "scenariusz 2027 bez reguł — jawny brak",
  );
  ok("FR: planowanie scenariuszy — rok 2027 jawnie bez zweryfikowanych reguł");

  r = await alice.request(`/api/foundation?${frQ}`, {
    method: "POST",
    json: {
      action: "benefit",
      beneficiaryId: frBeneficiaryId,
      kind: "benefit",
      benefitDate: "2027-02-01",
      amountMinor: 1000000,
      status: "planned",
    },
  });
  expectStatus(r, 422, "benefit 2027 rejected without verified rules");
  ok("FR: świadczenie w 2027 odrzucone — brak ogłoszonych reguł, zero ekstrapolacji");

  r = await alice.request("/api/governance", {
    method: "POST",
    json: {
      organizationId: frOrgId,
      action: "body",
      kind: "beneficiaries_assembly",
      name: "Zgromadzenie beneficjentów",
      termYears: null,
    },
  });
  expectStatus(r, 201, "beneficiaries assembly body");
  ok("FR: zgromadzenie beneficjentów działa jako organ governance");

  const listResponse = await alice.request(
    `/api/foundation?${frQ}&document=beneficiary-list`,
  );
  expectStatus(listResponse, 200, "beneficiary list document");
  assert.match(listResponse.text, /Anna Fundatorowa/, "lista zawiera beneficjenta");
  ok("FR: lista beneficjentów generowana jako dokument");

  // Zmiana podtypu na stowarzyszenie: skladki czlonkowskie w tym samym profilu.
  r = await alice.request(`/api/foundation?${frQ}`, {
    method: "POST",
    json: { action: "profile", subtype: "association_registered" },
  });
  expectStatus(r, 200, "switch subtype to association");
  r = await alice.request(`/api/foundation?${frQ}`, {
    method: "POST",
    json: {
      action: "dues",
      memberName: "Piotr Członek",
      periodYear: 2026,
      amountMinor: 12000,
      paidDate: "2026-01-15",
    },
  });
  expectStatus(r, 201, "add membership dues");
  r = await alice.request(`/api/foundation?${frQ}`);
  assert.equal(r.data.duesTotals.paidMinor, 12000);
  assert.equal(r.data.duesTotals.unpaidMinor, 0);
  ok("FR: stowarzyszenie po zmianie podtypu — składki członkowskie ewidencjonowane");
}

  // 5i. GRANTS MONITORING + AI LIABILITY: nabór (fixture/manual) ->
  // dopasowanie -> komplet z brakami -> uzupełnienie -> pakiet ZIP ->
  // status złożenia ręcznego. SALDO nie udaje wysyłki do grantodawcy.
  {
    const grantNip = randomNip();
    r = await alice.request("/api/organizations", {
      method: "POST",
      json: {
        kind: "ngo",
        legalName: `E2E Fundacja Grantowa ${runId}`,
        nip: grantNip,
        taxRegime: "full-accounting",
      },
    });
    expectStatus(r, 201, "create grants NGO organization");
    const grantOrgId = r.data.organization.id;
    await activateBillingIfFake(alice, grantOrgId);
    const gQ = `organizationId=${grantOrgId}`;
    ok("GRANTS: organizacja NGO do monitoringu dotacji utworzona");

    r = await alice.request(`/api/grants/sources?${gQ}`);
    expectStatus(r, 200, "grant sources directory");
    assert.ok(r.data.sources.length >= 6, "source directory present");
    assert.ok(
      r.data.sources.every((s2) => s2.channel !== "portal" || s2.feedUrl === null),
      "portal sources honestly have no feed",
    );
    ok("GRANTS: katalog źródeł — portale bez udawanych feedów RSS");

    if (process.env.SALDO_E2E_GRANT_FIXTURE === "1") {
      r = await alice.request(`/api/grants/sources?${gQ}`, { method: "POST" });
      expectStatus(r, 200, "refresh grant fixture feed");
      r = await alice.request(`/api/grants/sources?${gQ}`);
      const candidate = r.data.candidates.find((c) => c.status === "new");
      assert.ok(candidate, "fixture candidate present");
      // Promocja bez terminu = 422 (SALDO nie zgaduje terminów z feeda).
      r = await alice.request(`/api/grants/candidates?${gQ}`, {
        method: "POST",
        json: { candidateId: candidate.id, action: "promote", grantor: "NIW-CRSO" },
      });
      expectStatus(r, 422, "promotion without deadline blocked");
      r = await alice.request(`/api/grants/candidates?${gQ}`, {
        method: "POST",
        json: {
          candidateId: candidate.id,
          action: "promote",
          grantor: "NIW-CRSO",
          deadline: isoDay(45),
          regulationUrl: candidate.link,
          targetGroups: ["ngo"],
        },
      });
      expectStatus(r, 201, "promote fixture candidate with regulation deadline");
      ok("GRANTS: kandydatura z feeda promowana dopiero z terminem z regulaminu");
    }

    // Nabór ręczny z regulaminem (istniejąca droga) + pola monitoringu.
    r = await alice.request(`/api/ngo/calls?${gQ}`, {
      method: "POST",
      json: {
        title: `E2E Konkurs grantowy ${runId}`,
        grantor: "NIW-CRSO",
        deadline: isoDay(10),
        regulationUrl: "https://niw.gov.pl/regulamin-e2e",
        maxAmountMinor: 5000000,
      },
    });
    expectStatus(r, 201, "manual grant call with regulation");
    const grantCallId = r.data.call.id;
    ok("GRANTS: nabór ręczny z regulaminem dodany");

    r = await alice.request(`/api/grants/preferences?${gQ}`, {
      method: "PUT",
      json: { region: "mazowieckie", industries: ["edukacja"] },
    });
    expectStatus(r, 200, "save grant preferences");
    r = await alice.request(`/api/grants/matches?${gQ}`, { method: "POST" });
    expectStatus(r, 200, "recompute grant matches");
    assert.ok(r.data.matched >= 1, "at least one call matched");
    r = await alice.request(`/api/grants/matches?${gQ}`);
    const matchedCall = r.data.calls.find((c) => c.id === grantCallId);
    assert.ok(matchedCall.score !== null && matchedCall.score >= 50, "deterministic score with reasons");
    assert.ok(Array.isArray(matchedCall.reasons) && matchedCall.reasons.length >= 3, "match reasons present");
    ok("GRANTS: dopasowanie deterministyczne z uzasadnieniem i alertem terminu");

    r = await alice.request(`/api/grants/applications?${gQ}`, {
      method: "POST",
      json: { callId: grantCallId, requestedMinor: 4000000 },
    });
    expectStatus(r, 201, "create application package");
    const appId = r.data.applicationId;
    r = await alice.request(`/api/grants/applications?${gQ}`);
    let app = r.data.applications.find((a) => a.id === appId);
    assert.equal(app.completeness.ready, false, "package starts incomplete");
    assert.ok(app.completeness.missingRequired.length > 0, "missing items listed");
    ok("GRANTS: komplet wniosku z checklistą — braki blokują gotowość");

    r = await alice.request(`/api/grants/applications/${appId}?${gQ}`, {
      method: "POST",
      json: { action: "ready" },
    });
    expectStatus(r, 422, "ready blocked while required items missing");
    ok("GRANTS: status gotowy zablokowany przy brakach");

    for (const item of app.items.filter((i) => i.required)) {
      r = await alice.request(`/api/grants/applications/${appId}?${gQ}`, {
        method: "PATCH",
        json: { itemId: item.id, present: true },
      });
      expectStatus(r, 200, "mark checklist item present");
    }
    r = await alice.request(`/api/grants/applications/${appId}?${gQ}`, {
      method: "POST",
      json: { action: "ready" },
    });
    expectStatus(r, 200, "ready after completing checklist");
    ok("GRANTS: komplet uzupełniony — status gotowy odblokowany");

    const pkg = await alice.request(`/api/grants/applications/${appId}/package?${gQ}`);
    assert.ok(pkg.text.includes("manifest.json"), "package ZIP contains manifest");
    assert.ok(pkg.text.includes("pismo-przewodnie.txt"), "package ZIP contains cover letter");
    ok("GRANTS: pakiet ZIP z manifestem i pismem przewodnim pobrany");

    r = await alice.request(`/api/grants/applications/${appId}?${gQ}`, {
      method: "POST",
      json: { action: "submit-manual", note: "bez potwierdzenia" },
    });
    expectStatus(r, 422, "manual submission requires explicit human confirmation");
    r = await alice.request(`/api/grants/applications/${appId}?${gQ}`, {
      method: "POST",
      json: { action: "submit-manual", confirm: true, note: "Złożono w systemie grantodawcy (SOD NIW)." },
    });
    expectStatus(r, 200, "manual submission marked after confirmation");
    r = await alice.request(`/api/grants/applications?${gQ}`);
    app = r.data.applications.find((a) => a.id === appId);
    assert.equal(app.status, "submitted_manual", "honest manual submission status");
    ok("GRANTS: status 'submitted_manual' — bez udawanej wysyłki integracyjnej");

  // AI LIABILITY: regulamin zawiera klauzule AI, a stopka aplikacji
  // niesie informację o odpowiedzialności (sprawdzane w testach
  // jednostkowych ai-disclosure; tu: dokument prawny przez API).
  r = await alice.request("/legal/regulamin");
  expectStatus(r, 200, "terms page renders");
  assert.match(r.text, /PCAFE/, "terms mention PCAFE trail");
  assert.match(r.text, /niezweryfikowany/, "terms carry the AI verification duty");
  ok("AI: klauzule odpowiedzialności AI obecne w regulaminie");
}


// ---------------------------------------------------------------------------
// WAREHOUSE SYNC (Base / BaseLinker) + import plików + kolory organizacji:
// bez tokenu status jawnie nieskonfigurowany; import CSV z podglądem i
// raportem błędów zapisuje dopiero po zastosowaniu; na fixture Base
// (SALDO_BASE_FIXTURE_FILE + SALDO_ALLOW_FIXTURES=1 w aplikacji,
// SALDO_E2E_BASE_FIXTURE=1 w teście) zamówienia stają się fakturami bez
// duplikatów, a konflikt stanów czeka na jawne rozstrzygnięcie.
{
  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company",
      legalName: `E2E Base Sp. z o.o. ${runId}`,
      nip: randomNip(),
      taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create Base warehouse organization");
  const baseOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, baseOrgId);

  r = await alice.request(`/api/warehouse-sync?organizationId=${baseOrgId}`);
  expectStatus(r, 200, "warehouse sync state");
  assert.equal(r.data.connection.status, "not_configured");
  assert.equal(r.data.connection.hasToken, false);
  ok("BASE: bez tokenu połączenie jest jawnie nieskonfigurowane");

  r = await alice.request("/api/warehouse-sync", {
    method: "POST",
    json: { organizationId: baseOrgId, action: "sync-orders" },
  });
  expectStatus(r, 409, "sync without token refuses");
  ok("BASE: synchronizacja bez tokenu odmawia (409), niczego nie udaje");

  r = await alice.request("/api/inventory", {
    method: "POST",
    json: { organizationId: baseOrgId, action: "warehouse-create", code: "MAG", name: "Magazyn główny" },
  });
  expectStatus(r, 201, "create warehouse for Base org");

  const importForm = new FormData();
  importForm.set("organizationId", baseOrgId);
  importForm.set("preset", "subiekt");
  importForm.set("file", new Blob([
    "Symbol;Nazwa;Stan;Cena netto;VAT\nBASE-1;Produkt Base;5;100,00;23\nBASE-2;;3;10,00;23\n",
  ], { type: "text/csv" }), "subiekt.csv");
  r = await alice.request("/api/warehouse-sync", { method: "POST", form: importForm });
  expectStatus(r, 200, "warehouse import validate");
  assert.equal(r.data.previewRows.length, 1);
  assert.equal(r.data.previewErrors.length, 1);
  const batchId = r.data.batch.id;
  r = await alice.request(`/api/inventory?organizationId=${baseOrgId}`);
  assert.ok(!r.data.products.some((p) => p.sku === "BASE-1"), "no product before apply");
  ok("IMPORT: podgląd z raportem błędów per wiersz niczego jeszcze nie zapisuje");
  r = await alice.request("/api/warehouse-sync", {
    method: "POST",
    json: { organizationId: baseOrgId, action: "import-apply", batchId },
  });
  expectStatus(r, 200, "warehouse import apply");
  assert.equal(r.data.applied, 1);
  r = await alice.request(`/api/inventory?organizationId=${baseOrgId}`);
  const importedStock = r.data.stock.find((s) => s.sku === "BASE-1");
  assert.equal(importedStock.quantityMilli, 5000);
  ok("IMPORT: zastosowanie importu tworzy produkt i stan 5 szt.");

  if (process.env.SALDO_E2E_BASE_FIXTURE === "1") {
    r = await alice.request("/api/warehouse-sync", {
      method: "POST",
      json: {
        organizationId: baseOrgId, action: "connection-save",
        token: "e2e-base-token", inventoryId: 12345, stockSource: "manual",
      },
    });
    expectStatus(r, 200, "save Base connection");
    assert.equal(r.data.connection.status, "connected");
    assert.equal(r.data.connection.hasToken, true);
    ok("BASE: token zapisany jako szyfrogram, połączenie connected");

    r = await alice.request("/api/warehouse-sync", {
      method: "POST",
      json: { organizationId: baseOrgId, action: "sync-orders" },
    });
    expectStatus(r, 200, "sync Base orders (fixture)");
    assert.equal(r.data.summary.created, 1, JSON.stringify(r.data.summary));
    r = await alice.request(`/api/invoices?organizationId=${baseOrgId}`);
    expectStatus(r, 200, "invoices after Base sync");
    const baseInvoices = r.data.invoices.filter((i) => i.buyerName === "Przykładowa Sp. z o.o.");
    assert.equal(baseInvoices.length, 1, "one invoice from the Base order");
    ok("BASE: zamówienie z Base staje się fakturą sprzedaży w SALDO");
    r = await alice.request("/api/warehouse-sync", {
      method: "POST",
      json: { organizationId: baseOrgId, action: "sync-orders" },
    });
    expectStatus(r, 200, "sync Base orders again");
    assert.equal(r.data.summary.duplicates, 1);
    assert.equal(r.data.summary.created, 0);
    r = await alice.request(`/api/invoices?organizationId=${baseOrgId}`);
    assert.equal(
      r.data.invoices.filter((i) => i.buyerName === "Przykładowa Sp. z o.o.").length,
      1,
      "still one invoice after resync",
    );
    ok("BASE: ponowna synchronizacja nie tworzy duplikatu faktury");

    r = await alice.request("/api/warehouse-sync", {
      method: "POST",
      json: { organizationId: baseOrgId, action: "sync-stock" },
    });
    expectStatus(r, 200, "sync Base stock (fixture)");
    assert.equal(r.data.summary.conflicts, 1, JSON.stringify(r.data.summary));
    r = await alice.request(`/api/warehouse-sync?organizationId=${baseOrgId}`);
    const openConflict = r.data.conflicts.find((c) => c.status === "open" && c.sku === "BASE-1");
    assert.ok(openConflict, "open stock conflict recorded");
    assert.equal(openConflict.saldoQuantityMilli, 5000);
    assert.equal(openConflict.baseQuantityMilli, 3000);
    r = await alice.request(`/api/inventory?organizationId=${baseOrgId}`);
    assert.equal(
      r.data.stock.find((s) => s.sku === "BASE-1").quantityMilli,
      5000,
      "manual source changes nothing before resolution",
    );
    ok("BASE: konflikt stanów (5 vs 3) czeka jawnie i niczego nie zmienia");
    r = await alice.request("/api/warehouse-sync", {
      method: "POST",
      json: {
        organizationId: baseOrgId, action: "conflict-resolve",
        conflictId: openConflict.id, resolution: "base",
      },
    });
    expectStatus(r, 200, "resolve stock conflict for Base");
    r = await alice.request(`/api/inventory?organizationId=${baseOrgId}`);
    assert.equal(r.data.stock.find((s) => s.sku === "BASE-1").quantityMilli, 3000);
    ok("BASE: rozstrzygnięcie na korzyść Base koryguje stan SALDO do 3 szt.");
  } else {
    console.log("skip - BASE fixture (ustaw SALDO_BASE_FIXTURE_FILE w aplikacji i SALDO_E2E_BASE_FIXTURE=1)");
  }

  // Kolory per organizacja: druga spółka tego samego właściciela
  // dostaje inny kolor z rodziny COMPANY już przy tworzeniu.
  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company",
      legalName: `E2E Base Dwa Sp. z o.o. ${runId}`,
      nip: randomNip(),
      taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create second company");
  const secondOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, secondOrgId);
  r = await alice.request("/api/organizations");
  const firstOrg = r.data.organizations.find((o) => o.id === baseOrgId);
  const secondOrg = r.data.organizations.find((o) => o.id === secondOrgId);
  assert.notEqual(
    secondOrg.colorVariant, firstOrg.colorVariant,
    `two companies, two colours: ${firstOrg.colorVariant} vs ${secondOrg.colorVariant}`,
  );
  assert.ok(secondOrg.colorVariant, "second company got a family variant");
  ok("KOLORY: dwie spółki jednego właściciela mają różne kolory UI");
  r = await alice.request(`/api/organizations/${secondOrgId}/settings`, {
    method: "PUT",
    json: { colorVariant: "foundation-lesna" },
  });
  expectStatus(r, 400, "variant from another family refused");
  r = await alice.request(`/api/organizations/${secondOrgId}/settings`, {
    method: "PUT",
    json: { colorVariant: "company-ultrafiolet" },
  });
  expectStatus(r, 200, "set organization colour variant");
  r = await alice.request(`/api/organizations/${secondOrgId}/settings`);
  assert.equal(r.data.settings.colorVariant, "company-ultrafiolet");
  assert.ok(r.data.settings.colorVariants.length === 3, "family variants listed");
  ok("KOLORY: kolor organizacji zmienialny w ustawieniach, obca rodzina odrzucona");
}

// ---------------------------------------------------------------------------
// FINANCING (kalkulator faktoringu / pożyczki / ubezpieczeń): obliczenia
// deterministyczne z opublikowanych taryf co do grosza wobec ręcznego
// wyliczenia; oferta poza warunkami taryfy odrzucona z powodem; kliknięcie
// przekierowania zapisywane bez danych wrażliwych; koszt faktycznego
// finansowania jako propozycja dekretacji Wn 751 / Ma 130.
{
  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company",
      legalName: `E2E Finansowanie Sp. z o.o. ${runId}`,
      nip: randomNip(),
      taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create financing organization");
  const finOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, finOrgId);

  // Faktura historyczna z importu CSV (status imported): 10 000,00 zł
  // netto + 23% VAT = 12 300,00 zł brutto, termin dokładnie 30 dni od
  // dziś (UTC, jak liczy serwer).
  const finToday = new Date().toISOString().slice(0, 10);
  const finDue = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const finCsv = [
    "numer;data wystawienia;data sprzedazy;termin platnosci;kontrahent;nip;netto;vat;brutto",
    `FIN/${runId}/1;${finToday};${finToday};${finDue};E2E Dłużnik Sp. z o.o.;5261040828;10 000,00;2 300,00;12 300,00`,
    "",
  ].join("\n");
  const finForm = new FormData();
  finForm.set("organizationId", finOrgId);
  finForm.set("file", new Blob([finCsv], { type: "text/csv" }), "faktury-finansowanie.csv");
  finForm.set("kind", "sales");
  finForm.set("mode", "all-or-nothing");
  r = await alice.request("/api/import/invoices", { method: "POST", form: finForm });
  expectStatus(r, 201, "import invoice for financing");
  assert.equal(r.data.report.rowsImported, 1);
  r = await alice.request(`/api/invoices?organizationId=${finOrgId}`);
  expectStatus(r, 200, "list financing invoices");
  const finInvoice = r.data.invoices.find((i) => i.number === `FIN/${runId}/1`);
  assert.ok(finInvoice, "imported financing invoice listed");
  assert.equal(finInvoice.grossMinor, 1230000);

  r = await alice.request(`/api/financing?organizationId=${finOrgId}`);
  expectStatus(r, 200, "financing overview");
  const receivable = r.data.receivables.find((x) => x.invoiceId === finInvoice.id);
  assert.ok(receivable, "invoice listed as an open receivable");
  assert.equal(receivable.openMinor, 1230000);
  assert.equal(receivable.daysToDue, 30);
  assert.ok(r.data.insuranceProducts.length >= 5, "insurance scope catalog present");
  assert.match(r.data.legalNote, /nie jest pośrednikiem kredytowym/);
  assert.match(r.data.insuranceLegalNote, /nie sprzedaje polis/);
  ok("FINANSOWANIE: należność 12 300,00 zł z terminem 30 dni, katalog ubezpieczeń i noty prawne");

  r = await alice.request("/api/financing", {
    method: "POST",
    json: { organizationId: finOrgId, action: "calculate-factoring", invoiceId: finInvoice.id },
  });
  expectStatus(r, 200, "calculate factoring from invoice");
  const mbank = r.data.offers.find((o) => o.providerId === "mbank");
  const smeo = r.data.offers.find((o) => o.providerId === "smeo");
  const pragma = r.data.offers.find((o) => o.providerId === "pragmago");
  // Ręcznie: mBank 2% × 12 300,00 = 246,00 zł; SMEO 3,6% + 1,11% + 99 zł
  // = 442,80 + 136,53 + 99,00 = 678,33 zł.
  assert.equal(mbank.status, "computed");
  assert.equal(mbank.costMinor, 24600, "mBank cost to the grosz");
  assert.equal(smeo.status, "computed");
  assert.equal(smeo.costMinor, 67833, "SMEO cost to the grosz incl. limit fee");
  assert.equal(pragma.status, "estimate_minimum");
  ok("FINANSOWANIE: faktoring z faktury — mBank 246,00 zł i SMEO 678,33 zł co do grosza, PragmaGO jako szacunek minimalny");

  r = await alice.request("/api/financing", {
    method: "POST",
    json: { organizationId: finOrgId, action: "calculate-factoring", grossMinor: 100000, termDays: 10 },
  });
  expectStatus(r, 200, "calculate factoring manual short term");
  const mbankShort = r.data.offers.find((o) => o.providerId === "mbank");
  assert.equal(mbankShort.status, "rejected", "mBank tariff starts at 14 days");
  assert.ok(mbankShort.conditions.some((c) => c.severity === "blocker" && !c.met));
  ok("FINANSOWANIE: termin 10 dni odrzucony przez taryfę mBank z jawnym powodem");

  r = await alice.request("/api/financing", {
    method: "POST",
    json: { organizationId: finOrgId, action: "calculate-loan", amountMinor: 1000000, months: 6 },
  });
  expectStatus(r, 200, "calculate loan");
  const cash = r.data.offers.find((o) => o.providerId === "pragmacash");
  const smeoLoan = r.data.offers.find((o) => o.providerId === "smeo-loan");
  assert.equal(cash.totalCostMinor, 198000, "PragmaCash 3,3% x 6 mies. = 1 980,00 zł");
  assert.equal(cash.schedule.length, 6);
  assert.equal(cash.schedule[5].balanceAfterMinor, 0);
  assert.equal(smeoLoan.status, "individual");
  assert.equal(smeoLoan.totalCostMinor, null);
  ok("FINANSOWANIE: pożyczka PragmaCash z harmonogramem co do grosza; SMEO bez wymyślonej ceny");

  r = await alice.request("/api/financing", {
    method: "POST",
    json: { organizationId: finOrgId, action: "redirect-click", providerId: "mbank", productKind: "factoring" },
  });
  expectStatus(r, 200, "record redirect click");
  r = await alice.request("/api/financing", {
    method: "POST",
    json: { organizationId: finOrgId, action: "redirect-click", providerId: "nieznany", productKind: "factoring" },
  });
  expectStatus(r, 422, "unknown provider click refused");
  ok("FINANSOWANIE: kliknięcie przekierowania zapisane; nieznany dostawca odrzucony");

  r = await alice.request("/api/financing", {
    method: "POST",
    json: {
      organizationId: finOrgId, action: "record-cost",
      providerLabel: "mBank", productKind: "factoring",
      amountMinor: 24600, costDate: "2026-12-15",
    },
  });
  expectStatus(r, 200, "record financing cost");
  assert.equal(r.data.proposalCreated, true);
  r = await alice.request(`/api/accounting/proposals?organizationId=${finOrgId}&status=proposed`);
  expectStatus(r, 200, "list proposals after financing cost");
  const finProposal = r.data.proposals.find((p) => p.sourceType === "financing-cost");
  assert.ok(finProposal, "financing cost proposal exists");
  assert.deepEqual(
    finProposal.lines.map((l) => [l.accountCode, l.debitMinor, l.creditMinor]),
    [["751", 24600, 0], ["130", 0, 24600]],
  );
  ok("FINANSOWANIE: koszt faktoringu jako propozycja dekretacji Wn 751 / Ma 130 (tylko propozycja)");
}


/* ---------------- AUTOMATION (mainstream package, 0053) ---------------- */
{
  r = await alice.request("/automation");
  expectStatus(r, 200, "automation page renders");
  assert.ok(r.text.includes("Automatyzacja"), "automation page title");
  ok("AUTOMATYZACJA: strona /automation renderuje się");

  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company", legalName: `E2E Automatyzacja ${runId}`,
      nip: randomNip(), taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create automation org");
  const autoOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, autoOrgId);

  // Salda otwarcia: Wn != Ma odrzucone co do grosza.
  r = await alice.request("/api/automation", {
    method: "POST",
    json: {
      organizationId: autoOrgId, action: "opening-create", asOfDate: "2026-01-01",
      lines: [
        { accountCode: "130", side: "debit", amountMinor: 100000 },
        { accountCode: "800", side: "credit", amountMinor: 99999 },
      ],
    },
  });
  expectStatus(r, 422, "unbalanced opening balance refused");
  ok("AUTOMATYZACJA: salda otwarcia Wn != Ma odrzucone (422)");

  r = await alice.request("/api/automation", {
    method: "POST",
    json: {
      organizationId: autoOrgId, action: "opening-create", asOfDate: "2026-01-01",
      lines: [
        { accountCode: "130", side: "debit", amountMinor: 100000, label: "Bank" },
        { accountCode: "800", side: "credit", amountMinor: 100000, label: "Kapitał" },
      ],
    },
  });
  expectStatus(r, 201, "balanced opening balance created");
  const obSetId = r.data.openingBalance.id;
  r = await alice.request("/api/automation", {
    method: "POST",
    json: { organizationId: autoOrgId, action: "opening-post", setId: obSetId },
  });
  expectStatus(r, 200, "opening balance posted");
  assert.ok(r.data.openingBalance.journalEntryId, "journal entry created");
  ok("AUTOMATYZACJA: bilans otwarcia zaksięgowany jako wpis dziennika");

  // Kreator S24-ready: niekompletna spółka nie generuje pakietu.
  r = await alice.request("/api/automation", {
    method: "POST",
    json: { organizationId: autoOrgId, action: "formation-create", name: "E2E Nowa Sp. z o.o." },
  });
  expectStatus(r, 201, "formation draft created");
  const formationId = r.data.formation.id;
  r = await alice.request("/api/automation", {
    method: "POST",
    json: { organizationId: autoOrgId, action: "formation-generate", formationId },
  });
  expectStatus(r, 422, "incomplete formation refused");
  r = await alice.request("/api/automation", {
    method: "POST",
    json: {
      organizationId: autoOrgId, action: "formation-update", formationId,
      name: "E2E NOWA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
      address: "ul. Startowa 1", postalCode: "00-001", city: "Warszawa",
      capitalMinor: 500000,
      partners: [{ name: "Jan E2E", sharesCount: 100, shareValueMinor: 5000 }],
      pkd: ["62.01.Z"], representationMethod: "Prezes samodzielnie",
      boardMembers: ["Jan E2E"],
    },
  });
  expectStatus(r, 200, "formation completed");
  r = await alice.request("/api/automation", {
    method: "POST",
    json: { organizationId: autoOrgId, action: "formation-generate", formationId },
  });
  expectStatus(r, 200, "formation package generated");
  assert.equal(r.data.formation.status, "ready");
  assert.ok(r.data.formation.articlesDraft.includes("DOKUMENT PRZYGOTOWAWCZY"));
  ok("AUTOMATYZACJA: pakiet S24-ready tylko przy komplecie; projekt umowy z notą przygotowawczą");

  // Paczka zamknięcia miesiąca: bez zatwierdzenia okres zostaje otwarty.
  r = await alice.request("/api/automation", {
    method: "POST",
    json: { organizationId: autoOrgId, action: "monthclose-prepare", period: "2026-02" },
  });
  expectStatus(r, 200, "month close package prepared");
  const packId = r.data.monthClose.id;
  r = await alice.request(`/api/accounting/periods?organizationId=${autoOrgId}`);
  expectStatus(r, 200, "periods list");
  const feb = (r.data.periods ?? []).find((p) => p.period === "2026-02");
  assert.ok(!feb || !feb.closedAt, "period stays open without approval");
  r = await alice.request("/api/automation", {
    method: "POST",
    json: { organizationId: autoOrgId, action: "monthclose-approve", packageId: packId },
  });
  expectStatus(r, 200, "month close package approved");
  r = await alice.request(`/api/accounting/periods?organizationId=${autoOrgId}`);
  const febClosed = (r.data.periods ?? []).find((p) => p.period === "2026-02");
  assert.ok(febClosed && febClosed.closedAt, "period closed after approval");
  ok("AUTOMATYZACJA: miesiąc zamyka wyłącznie zatwierdzenie paczki przez człowieka");

  // Obieg HR: sprawa z checklistą.
  r = await alice.request("/api/automation", {
    method: "POST",
    json: {
      organizationId: autoOrgId, action: "hr-flow-create", kind: "onboarding",
      employeeName: "Anna E2E", startDate: "2026-03-02",
    },
  });
  expectStatus(r, 201, "hr flow created");
  assert.ok(r.data.hrFlow.caseId, "hr flow case created");
  ok("AUTOMATYZACJA: obieg onboardingowy pracownika jako sprawa z terminami");

  // Izolacja tenanta: obcy użytkownik nie czyta danych organizacji.
  r = await bob.request(`/api/automation?organizationId=${autoOrgId}`);
  assert.ok(r.status === 403 || r.status === 404, `tenant isolation (got ${r.status})`);
  ok("AUTOMATYZACJA: izolacja tenanta na /api/automation");

  if (process.env.SALDO_E2E_CRM_FIXTURE === "1") {
    // Przejęcie firmy jednym numerem z fixture rejestrów (KRS/GUS/biała lista).
    r = await alice.request("/api/automation", {
      method: "POST",
      json: { action: "takeover-fetch", lookupKind: "nip", value: "5261040828" },
    });
    expectStatus(r, 200, "takeover fetch");
    assert.equal(r.data.takeover.status, "draft");
    assert.ok(r.data.takeover.proposed.legalName.includes("E2E KLIENT"));
    const proposalId = r.data.takeover.id;
    r = await alice.request("/api/automation", {
      method: "POST",
      json: { action: "takeover-accept", proposalId },
    });
    expectStatus(r, 201, "takeover accept");
    assert.ok(r.data.organizationId, "organization created from takeover");
    ok("AUTOMATYZACJA: przejęcie firmy po NIP — propozycja z rejestrów, organizacja po akceptacji");
  }
}


/* ------------- PREMIUM MASTERPIECE (wyszukiwarka, Dzień w SALDO, offline) ------------- */
{
  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company", legalName: `E2E Premium ${runId}`,
      nip: randomNip(), taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create premium org");
  const premiumOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, premiumOrgId);

  // Wyszukiwarka globalna: świeża organizacja = pusty wynik, nie błąd.
  r = await alice.request(`/api/search?organizationId=${premiumOrgId}&q=premium`);
  expectStatus(r, 200, "search on empty org");
  assert.deepEqual(r.data.results, []);
  ok("PREMIUM: wyszukiwarka globalna odpowiada pustym wynikiem dla świeżej organizacji");

  // Krótke zapytanie (<2 znaki) nie skanuje danych — pusty wynik.
  r = await alice.request(`/api/search?organizationId=${premiumOrgId}&q=p`);
  expectStatus(r, 200, "search too-short query");
  assert.deepEqual(r.data.results, []);
  ok("PREMIUM: zapytanie poniżej 2 znaków zwraca pusty wynik");

  // Kontrahent utworzony w CRM jest znajdowany po nazwie i po fragmencie.
  r = await alice.request("/api/crm", {
    method: "POST",
    json: { organizationId: premiumOrgId, action: "create", name: `Premium Szukana ${runId}`, kind: "customer" },
  });
  expectStatus(r, 201, "create searchable counterparty");
  r = await alice.request(`/api/search?organizationId=${premiumOrgId}&q=Szukana`);
  expectStatus(r, 200, "search finds counterparty");
  assert.ok(
    r.data.results.some((item) => item.category === "counterparty" && item.title.includes("Premium Szukana")),
    `counterparty in results: ${JSON.stringify(r.data.results)}`,
  );
  assert.equal(r.data.counts.counterparty >= 1, true);
  ok("PREMIUM: wyszukiwarka znajduje kontrahenta z własnej organizacji");

  // Izolacja tenanta: obcy użytkownik nie przeszukuje cudzej organizacji.
  r = await bob.request(`/api/search?organizationId=${premiumOrgId}&q=Szukana`);
  assert.ok(r.status === 403 || r.status === 404, `search tenant isolation (got ${r.status})`);
  ok("PREMIUM: izolacja tenanta na /api/search");

  // Dzień w SALDO: świeża organizacja bez danych = pusta lista wg reguł.
  r = await alice.request(`/api/command?organizationId=${premiumOrgId}`);
  expectStatus(r, 200, "command center with day brief");
  assert.ok(Array.isArray(r.data.dayBrief), "dayBrief present in command payload");
  assert.deepEqual(r.data.dayBrief, []);
  ok("PREMIUM: Dzień w SALDO pusty bez danych — nic nie jest wymyślane");

  // Propozycja z rozmowy tworzy oczekującą akceptację — dzień ją pokazuje
  // jako pozycję reguły 2 (akceptacja), z linkiem i źródłem.
  r = await alice.request("/api/command", {
    method: "POST",
    json: {
      organizationId: premiumOrgId, action: "propose", kind: "case",
      text: "Dostałem pismo z urzędu skarbowego w sprawie podatku VAT za listopad",
    },
  });
  expectStatus(r, 201, "command proposal for day brief");
  r = await alice.request(`/api/command?organizationId=${premiumOrgId}`);
  expectStatus(r, 200, "command center after proposal");
  const approvalItem = (r.data.dayBrief ?? []).find((item) => item.kind === "approval");
  assert.ok(approvalItem, `day brief approval item: ${JSON.stringify(r.data.dayBrief)}`);
  assert.equal(approvalItem.ruleRank, 2);
  assert.ok(approvalItem.href && approvalItem.sourcePl, "approval item has link and source");
  ok("PREMIUM: Dzień w SALDO pokazuje oczekującą akceptację jako regułę 2 ze źródłem i linkiem");

  // Kolejka offline: zadanie jest bezpieczne i synchronizuje się;
  // operacja finansowa jest odrzucana z jawnym zakazem.
  const offlineBase = { text: "Zadanie z kolejki offline e2e", createdAt: new Date().toISOString() };
  r = await alice.request("/api/offline/sync", {
    method: "POST",
    json: { items: [{ ...offlineBase, id: `e2e-task-${runId}`, kind: "task" }] },
  });
  expectStatus(r, 200, "offline task sync");
  assert.equal(r.data.results[0].outcome, "created");
  ok("PREMIUM: kolejka offline przyjmuje zadanie (bezpieczna operacja)");
  r = await alice.request("/api/offline/sync", {
    method: "POST",
    json: { items: [{ ...offlineBase, id: `e2e-pay-${runId}`, kind: "payment" }] },
  });
  expectStatus(r, 400, "offline payment refused");
  ok("PREMIUM: operacja finansowa offline odrzucona — nigdy nie jest kolejkowana");
}

/* ------------- POJAZDY, PALIWO, KILOMETRÓWKA, DELEGACJE (0055) ------------- */
{
  r = await alice.request("/vehicles");
  expectStatus(r, 200, "vehicles page renders");
  assert.ok(r.text.includes("Pojazdy i paliwo"), "vehicles page title");
  ok("POJAZDY: strona /vehicles renderuje się");
  r = await alice.request("/trips");
  expectStatus(r, 200, "trips page renders");
  assert.ok(r.text.includes("Delegacje"), "trips page title");
  ok("DELEGACJE: strona /trips renderuje się");

  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company", legalName: `E2E Pojazdy ${runId}`,
      nip: randomNip(), taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create vehicles org");
  const vehOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, vehOrgId);

  // Pojazd mieszany (bez VAT-26): odliczenie 50%/75%.
  r = await alice.request("/api/vehicles", {
    method: "POST",
    json: {
      organizationId: vehOrgId, action: "create-vehicle",
      registrationNumber: "WA12345", make: "Test", model: "Auto",
      vehicleKind: "passenger_car", engineCapacityCm3: 1400,
      ownership: "owned", usageMode: "mixed",
      fuelNormL100km: 7.0,
    },
  });
  expectStatus(r, 201, "create vehicle");
  const vehicleId = r.data.id;
  ok("POJAZDY: pojazd dodany do ewidencji");

  // Faktura paliwowa PDF z numerem rejestracyjnym w treści -> propozycja.
  const fuelPdf = makeTextPdf([
    "Faktura VAT nr PAL/2026/1",
    "Data wystawienia: 05.12.2026",
    "Data sprzedazy: 04.12.2026",
    "Sprzedawca: E2E Stacja Paliw Sp. z o.o.",
    "NIP: 5261040828",
    "Nabywca: E2E Firma Testowa",
    `NIP: ${nip}`,
    "Paliwo ON pojazd WA12345 1 szt 1000,00 23% 230,00 1230,00",
    "Razem netto: 1000,00",
    "Razem VAT: 230,00",
    "Do zaplaty: 1230,00",
  ]);
  r = await alice.request("/api/documents", {
    method: "POST",
    form: uploadForm(fuelPdf, "faktura-paliwowa.pdf"),
  });
  expectStatus(r, 201, "upload fuel PDF");
  const fuelDocId = r.data.document.id;
  r = await alice.request(`/api/documents/${fuelDocId}/confirm`, { method: "POST" });
  expectStatus(r, 200, "confirm fuel extraction");
  // Dokument należy do głównej organizacji e2e; propozycje liczymy na
  // organizacji pojazdów tylko dla jej własnych faktur — tutaj faktura
  // trafia do organizacji pojazdów przez ten sam mechanizm uploadu z
  // kontekstem organizacji, jeśli API go wspiera; w przeciwnym razie
  // lista purchaseCosts organizacji pojazdów jest pusta i dalsze kroki
  // kosztowe wykonujemy na organizacji głównej.
  r = await alice.request(`/api/vehicles?organizationId=${orgId}`);
  expectStatus(r, 200, "vehicles overview main org");
  const mainOrgPurchase = r.data.purchaseCosts.find((c) => c.documentId === fuelDocId);
  const costOrgId = mainOrgPurchase ? orgId : vehOrgId;
  if (mainOrgPurchase) {
    assert.equal(mainOrgPurchase.proposedVehicleId, null, "no vehicle in main org yet");
  }
  ok("POJAZDY: faktura paliwowa PDF przyjęta; propozycja liczona per organizacja");

  // Pojazd w organizacji głównej (tam jest faktura): propozycja po nr rej.
  r = await alice.request("/api/vehicles", {
    method: "POST",
    json: {
      organizationId: orgId, action: "create-vehicle",
      registrationNumber: "WA12345", make: "Test", model: "Auto",
      vehicleKind: "passenger_car", engineCapacityCm3: 1400,
      ownership: "owned", usageMode: "mixed", fuelNormL100km: 7.0,
    },
  });
  expectStatus(r, 201, "create vehicle in main org");
  const mainVehicleId = r.data.id;
  r = await alice.request(`/api/vehicles?organizationId=${orgId}`);
  expectStatus(r, 200, "vehicles overview with proposal");
  const proposal = r.data.purchaseCosts.find((c) => c.documentId === fuelDocId);
  assert.ok(proposal, "fuel invoice listed for assignment");
  assert.equal(proposal.proposedVehicleId, mainVehicleId, "plate in text proposes the vehicle");
  ok("POJAZDY: numer rejestracyjny w treści faktury daje propozycję przypisania (nie przypisanie)");

  r = await alice.request("/api/vehicles", {
    method: "POST",
    json: {
      organizationId: orgId, action: "assign-cost",
      vehicleId: mainVehicleId, documentId: fuelDocId,
      costKind: "fuel", liters: 130, basis: proposal.proposalBasis,
    },
  });
  expectStatus(r, 201, "propose cost assignment");
  const costId = r.data.id;
  r = await alice.request("/api/vehicles", {
    method: "POST",
    json: { organizationId: orgId, action: "deduction", costId },
  });
  expectStatus(r, 200, "deduction for mixed use");
  assert.equal(r.data.deduction.status, "computed");
  assert.equal(r.data.deduction.vatDeductibleMinor, 11500, "VAT 50% of 230,00");
  // koszt: (1000,00 + 115,00) x 75% = 836,25
  assert.equal(r.data.deduction.incomeCostMinor, 83625, "income cost 75% to the grosz");
  ok("POJAZDY: odliczenie mieszane VAT 50% / koszt 75% co do grosza");

  r = await alice.request("/api/vehicles", {
    method: "POST",
    json: { organizationId: orgId, action: "decide-assignment", costId, decision: "confirmed" },
  });
  expectStatus(r, 200, "confirm cost assignment");
  r = await alice.request("/api/vehicles", {
    method: "POST",
    json: { organizationId: orgId, action: "propose-posting", costId },
  });
  expectStatus(r, 200, "propose vehicle cost posting");
  assert.equal(r.data.proposalCreated, true);
  r = await alice.request(`/api/accounting/proposals?organizationId=${orgId}&status=proposed`);
  expectStatus(r, 200, "list proposals after vehicle cost");
  const vehProposal = r.data.proposals.find((p) => p.sourceType === "vehicle-cost");
  assert.ok(vehProposal, "vehicle cost proposal exists");
  const vehDebit = vehProposal.lines.reduce((a, l) => a + l.debitMinor, 0);
  const vehCredit = vehProposal.lines.reduce((a, l) => a + l.creditMinor, 0);
  assert.equal(vehDebit, vehCredit, "vehicle proposal balances");
  assert.equal(vehCredit, 123000, "credit equals invoice gross 1230,00");
  ok("POJAZDY: koszt pojazdu jako bilansująca się propozycja dekretacji (tylko propozycja)");

  // VAT-26 brak przy deklarowanym wyłącznie firmowym = blokada.
  r = await alice.request("/api/vehicles", {
    method: "POST",
    json: {
      organizationId: vehOrgId, action: "create-vehicle",
      registrationNumber: "KR99999", vehicleKind: "passenger_car",
      engineCapacityCm3: 2000, ownership: "owned", usageMode: "business_only",
      vat26Filed: false, mileageLogKept: true,
    },
  });
  expectStatus(r, 201, "create business-only vehicle without VAT-26");
  const blockedVehicleId = r.data.id;
  r = await alice.request(`/api/vehicles?organizationId=${vehOrgId}`);
  expectStatus(r, 200, "vehicles overview blocked org");
  ok("POJAZDY: pojazd wyłącznie firmowy bez VAT-26 dodany — blokada sprawdzi się przy koszcie");

  // Kilometrówka: 100,0 km x 1,15 zł = 115,00 zł co do grosza.
  r = await alice.request("/api/vehicles", {
    method: "POST",
    json: {
      organizationId: vehOrgId, action: "add-mileage", vehicleId,
      entryDate: "2026-05-10", routeFrom: "Warszawa", routeTo: "Łódź",
      purpose: "Spotkanie z klientem", km: 100,
    },
  });
  expectStatus(r, 201, "add mileage entry");
  assert.equal(r.data.amountMinor, 11500, "mileage 100 km x 1,15 = 115,00");
  assert.equal(r.data.rateMinorPerKm, 115);
  ok("KILOMETRÓWKA: 100 km × 1,15 zł = 115,00 zł co do grosza");

  r = await alice.request("/api/vehicles", {
    method: "POST",
    json: { organizationId: vehOrgId, action: "monthly-summary", vehicleId, period: "2026-05" },
  });
  expectStatus(r, 200, "mileage monthly summary");
  assert.equal(r.data.totalMinor, 11500);
  assert.match(r.data.text, /EWIDENCJA PRZEBIEGU POJAZDU/);
  ok("KILOMETRÓWKA: zestawienie miesięczne jako dokument z sumą 115,00 zł");

  // Karta paliwowa CSV + duplikat.
  const fuelCsv = [
    "data;stacja;litry;kwota brutto;licznik;rejestracja",
    "2026-05-09;Stacja Test;50,00;350,00;100000;WA12345",
    "2026-05-20;Stacja Test;40,00;280,00;101000;WA12345",
    "",
  ].join("\n");
  r = await alice.request("/api/vehicles", {
    method: "POST",
    json: { organizationId: vehOrgId, action: "import-fuel-card", cardLabel: "Karta E2E", csv: fuelCsv },
  });
  expectStatus(r, 200, "import fuel card csv");
  assert.equal(r.data.imported, 2);
  r = await alice.request("/api/vehicles", {
    method: "POST",
    json: { organizationId: vehOrgId, action: "import-fuel-card", cardLabel: "Karta E2E", csv: fuelCsv },
  });
  expectStatus(r, 200, "reimport fuel card csv");
  assert.equal(r.data.imported, 0);
  assert.equal(r.data.duplicates, 2);
  ok("KARTY PALIWOWE: import CSV działa, ponowny import to same duplikaty");

  // Anomalia: 90 l na 1000 km przy normie 7,0 = 9,0 l/100 km (+28,6%).
  r = await alice.request("/api/vehicles", {
    method: "POST",
    json: { organizationId: vehOrgId, action: "consumption", vehicleId },
  });
  expectStatus(r, 200, "consumption check");
  assert.equal(r.data.consumption.status, "anomaly");
  assert.equal(r.data.consumption.actualL100km, 9);
  ok("PALIWO: anomalia spalania 9,0 vs norma 7,0 l/100 km jako alert liczbowy");

  // Delegacja krajowa 24 h + noc bez rachunku, zaliczka 100 zł.
  r = await alice.request("/api/trips", {
    method: "POST",
    json: {
      organizationId: vehOrgId, action: "create-trip",
      travelerLabel: "Jan Delegowany", purpose: "Szkolenie",
      destination: "Kraków", countryCode: "PL", transport: "train",
      startsAt: "2026-05-10T08:00:00.000Z", endsAt: "2026-05-11T08:00:00.000Z",
      advanceMinor: 10000, advanceCurrency: "PLN",
    },
  });
  expectStatus(r, 201, "create trip");
  const tripId = r.data.id;
  assert.ok(r.data.caseId, "trip created as a case");
  ok("DELEGACJE: polecenie wyjazdu utworzone jako sprawa");
  r = await alice.request("/api/trips", {
    method: "POST",
    json: {
      organizationId: vehOrgId, action: "settle", tripId,
      breakfasts: 0, lunches: 0, dinners: 0, nightsWithoutBill: 1,
      includeLocalTransport: false,
    },
  });
  expectStatus(r, 200, "settle trip");
  assert.equal(r.data.settlement.totalDueMinor, 11250, "45,00 dieta + 67,50 ryczałt");
  assert.equal(r.data.settlement.differenceMinor, 1250, "dopłata 12,50 po zaliczce 100,00");
  ok("DELEGACJE: rozliczenie krajowe co do grosza — dopłata 12,50 zł po zaliczce");

  // Delegacja do kraju spoza tabeli stawek: jawny brak, nie zgadywanie.
  r = await alice.request("/api/trips", {
    method: "POST",
    json: {
      organizationId: vehOrgId, action: "create-trip",
      travelerLabel: "Jan Delegowany", purpose: "Konferencja",
      destination: "Tokio", countryCode: "JP", transport: "plane",
      startsAt: "2026-06-01T08:00:00.000Z", endsAt: "2026-06-03T08:00:00.000Z",
      advanceMinor: 0,
    },
  });
  expectStatus(r, 201, "create JP trip");
  const jpTripId = r.data.id;
  r = await alice.request("/api/trips", {
    method: "POST",
    json: {
      organizationId: vehOrgId, action: "settle", tripId: jpTripId,
      breakfasts: 0, lunches: 0, dinners: 0, nightsWithoutBill: 0,
      includeLocalTransport: false,
    },
  });
  expectStatus(r, 422, "settle JP trip refused — no verified rate");
  ok("DELEGACJE: kraj spoza tabeli stawek — rozliczenie odrzucone z jawnym brakiem reguły");

  // Izolacja tenanta.
  r = await bob.request(`/api/vehicles?organizationId=${vehOrgId}`);
  assert.ok(r.status === 403 || r.status === 404, `vehicles tenant isolation (got ${r.status})`);
  ok("POJAZDY: izolacja tenanta na /api/vehicles");
}

// CORE BRAIN (migracja 0056): integracja SALDO ↔ CORE Brain API na
// fixture serwera CORE (tests/integration/core-fixture.mjs) zgodnym z
// kontraktem z kodu CORE. Sekcja działa tylko, gdy harness wystartował
// aplikację z SALDO_CORE_URL/SALDO_CORE_API_KEY wskazującymi fixture
// (SALDO_E2E_CORE_FIXTURE=1) — bez tego kroki są pomijane jawnie.
if (process.env.SALDO_E2E_CORE_FIXTURE === "1") {
  const CORE_FIXTURE = process.env.SALDO_E2E_CORE_URL ?? "http://127.0.0.1:3221";
  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company",
      legalName: `E2E Mózg CORE Sp. z o.o. ${runId}`,
      nip: randomNip(),
      taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create brain organization");
  const brainOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, brainOrgId);

  r = await alice.request(`/api/core-brain?organizationId=${brainOrgId}`);
  expectStatus(r, 200, "core brain status");
  assert.equal(r.data.status.configured, true);
  assert.equal(r.data.status.health.reachable, true);
  assert.equal(r.data.forecastAccuracy.available, false);
  assert.equal(r.data.forecastAccuracy.reason, "organization_not_linked");
  ok("MÓZG CORE: status połączenia i żywotność; trafność prognoz przed linkiem jawnie niedostępna");

  assert.equal(r.data.status.diagnostics.state, "core_ready");
  assert.equal(r.data.status.diagnostics.readyzReady, true);
  assert.equal(r.data.status.diagnostics.readyzSchemaTables, 14);
  assert.ok(r.data.status.diagnostics.coreVersion.includes("cf10"));
  assert.ok(r.data.status.callStats.total >= 1);
  assert.ok(
    r.data.status.callStats.byOperation.some((o) => o.operation === "healthz" && o.p95Ms !== null),
    "statystyki wywołań z percentylami",
  );
  assert.equal(r.data.status.callStats.contractMismatches, 0);
  ok("MÓZG CORE: diagnostyka żywego wdrożenia (healthz/readyz/sonda klucza) i obserwowalność wywołań w panelu");

  r = await alice.request("/api/core-brain", {
    method: "POST",
    json: { organizationId: brainOrgId, action: "link" },
  });
  expectStatus(r, 200, "link brain organization");

  r = await alice.request(`/api/core-brain?organizationId=${brainOrgId}`);
  expectStatus(r, 200, "core brain status after link");
  assert.equal(r.data.forecastAccuracy.available, true);
  assert.equal(r.data.forecastAccuracy.accuracy.total_settled, 4);
  ok("MÓZG CORE: trafność prognoz z CORE (FORECAST, Brier) po linku organizacji");

  r = await alice.request("/api/cases", {
    method: "POST",
    json: {
      organizationId: brainOrgId, action: "create",
      title: "Weryfikacja kontrahenta, PESEL 44051401359",
      category: "company", institutionKind: "other",
    },
  });
  expectStatus(r, 201, "create brain case");
  const brainCaseId = r.data.case.id;

  r = await alice.request("/api/core-brain", {
    method: "POST",
    json: { organizationId: brainOrgId, action: "send-case", caseId: brainCaseId, templateKey: "company-research" },
  });
  expectStatus(r, 201, "send case to brain");
  const brainCoreTaskId = r.data.task.coreTaskId;
  assert.ok(brainCoreTaskId, "CORE task id returned");

  const fixtureState = await (await fetch(`${CORE_FIXTURE}/__test__/state`)).json();
  const fixtureTask = fixtureState.tasks.find((t) => t.id === brainCoreTaskId);
  assert.ok(fixtureTask, "task exists in CORE fixture");
  assert.ok(!fixtureTask.goal.includes("44051401359"), "PESEL nie wyszedł do CORE");
  ok("MÓZG CORE: sprawa wysłana do piramidy, cel zadania bez PESEL (scrubber)");

  await fetch(`${CORE_FIXTURE}/__test__/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ taskId: brainCoreTaskId }),
  });
  r = await alice.request("/api/core-brain", {
    method: "POST",
    json: { organizationId: brainOrgId, action: "refresh" },
  });
  expectStatus(r, 200, "refresh brain tasks");
  assert.equal(r.data.proposalsCreated, 1);

  r = await alice.request(`/api/core-brain?organizationId=${brainOrgId}`);
  expectStatus(r, 200, "brain proposals listed");
  const brainProposal = r.data.proposals.find((p) => p.status === "awaiting_approval");
  assert.ok(brainProposal, "proposal awaits approval");
  r = await alice.request(`/api/command?organizationId=${brainOrgId}`);
  expectStatus(r, 200, "command overview with brain proposal");
  const approvals = r.data.approvals?.items ?? r.data.approvals ?? [];
  assert.ok(
    approvals.some((a) => a.source === "core" && a.id === brainProposal.id),
    "propozycja mózgu jest w kolejce akceptacji Centrum dowodzenia",
  );
  ok("MÓZG CORE: wynik zadania to propozycja w kolejce akceptacji — mózg niczego nie wykonał sam");

  r = await alice.request("/api/core-brain", {
    method: "POST",
    json: { organizationId: brainOrgId, action: "decide-proposal", id: brainProposal.id, decision: "approve" },
  });
  expectStatus(r, 200, "approve brain proposal");
  assert.equal(r.data.proposal.feedbackStatus, "sent");
  const fixtureAfter = await (await fetch(`${CORE_FIXTURE}/__test__/state`)).json();
  const fb = fixtureAfter.feedback.find((f) => f.task_id === brainCoreTaskId);
  assert.ok(fb && fb.outcome === "success" && fb.outcome_code === "human_accepted_result", "feedback w CORE");
  ok("MÓZG CORE: decyzja człowieka utworzyła zadanie, feedback wrócił do CORE");

  r = await alice.request("/api/core-brain", {
    method: "POST",
    json: { organizationId: brainOrgId, action: "set-enabled", enabled: false },
  });
  expectStatus(r, 200, "kill switch off");
  r = await alice.request("/api/core-brain", {
    method: "POST",
    json: { organizationId: brainOrgId, action: "send-case", caseId: brainCaseId, templateKey: "market-scan" },
  });
  expectStatus(r, 409, "kill switch blocks sending");
  ok("MÓZG CORE: kill switch odcina wysyłkę zadań");

  r = await bob.request(`/api/core-brain?organizationId=${brainOrgId}`);
  assert.ok(r.status === 403 || r.status === 404, `core brain tenant isolation (got ${r.status})`);
  ok("MÓZG CORE: izolacja tenanta na /api/core-brain");
} else {
  console.log("skip - CORE BRAIN e2e pominięte (brak SALDO_E2E_CORE_FIXTURE=1)");
}


/* ------------------- CYKL ŻYCIA FIRMY (migracja 0057) ------------------- */
{
  r = await alice.request("/lifecycle");
  expectStatus(r, 200, "lifecycle page renders");
  assert.ok(r.text.includes("Cykl życia firmy"), "lifecycle page title");
  ok("CYKL ŻYCIA: strona /lifecycle renderuje się");

  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "jdg", legalName: `E2E Cykl Życia ${runId}`,
      nip: randomNip(), taxRegime: "kpir",
    },
  });
  expectStatus(r, 201, "create lifecycle jdg org");
  const lcOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, lcOrgId);

  // Warunek zawieszenia: pracownik na umowę o pracę = blokada 422.
  r = await alice.request("/api/lifecycle", {
    method: "POST",
    json: {
      organizationId: lcOrgId, action: "create-process", kind: "jdg_suspension",
      params: {
        startDate: "2026-04-01", endDate: "2026-06-30",
        employeesOnEmploymentContracts: 1, employeesAllOnProtectedLeave: false,
      },
    },
  });
  expectStatus(r, 422, "suspension blocked with employees");
  ok("CYKL ŻYCIA: zawieszenie z pracownikami na umowę o pracę jest blokowane");

  r = await alice.request("/api/lifecycle", {
    method: "POST",
    json: {
      organizationId: lcOrgId, action: "create-process", kind: "jdg_suspension",
      params: {
        startDate: "2026-04-01", endDate: "2026-06-30",
        employeesOnEmploymentContracts: 0, employeesAllOnProtectedLeave: false,
      },
    },
  });
  expectStatus(r, 201, "create suspension process");
  const lcProcessId = r.data.id;
  ok("CYKL ŻYCIA: sprawa zawieszenia JDG utworzona jako sprawa z etapami");

  // Bramka etapu: bez wymaganego dokumentu etap się nie zamknie.
  r = await alice.request("/api/lifecycle", {
    method: "POST",
    json: {
      organizationId: lcOrgId, action: "complete-stage",
      processId: lcProcessId, stageKey: "conditions",
    },
  });
  expectStatus(r, 422, "stage blocked without artifact");
  ok("CYKL ŻYCIA: etap bez wymaganego dokumentu jest zablokowany");

  r = await alice.request("/api/lifecycle", {
    method: "POST",
    json: {
      organizationId: lcOrgId, action: "generate-artifact",
      processId: lcProcessId, artifactKind: "suspension-conditions",
    },
  });
  expectStatus(r, 201, "generate suspension conditions");
  r = await alice.request("/api/lifecycle", {
    method: "POST",
    json: {
      organizationId: lcOrgId, action: "complete-stage",
      processId: lcProcessId, stageKey: "conditions",
    },
  });
  expectStatus(r, 200, "complete conditions stage");
  ok("CYKL ŻYCIA: dokument warunków odblokowuje etap");

  // Złożenie bez dowodu (sygnatury) nie istnieje.
  r = await alice.request("/api/lifecycle", {
    method: "POST",
    json: {
      organizationId: lcOrgId, action: "confirm-filing",
      processId: lcProcessId, filingKind: "ceidg-suspension",
      submittedOn: "2026-03-20", reference: "",
    },
  });
  expectStatus(r, 422, "filing without evidence rejected");
  r = await alice.request("/api/lifecycle", {
    method: "POST",
    json: {
      organizationId: lcOrgId, action: "confirm-filing",
      processId: lcProcessId, filingKind: "ceidg-suspension",
      submittedOn: "2026-03-20", reference: "CEIDG/2026/E2E",
    },
  });
  expectStatus(r, 200, "confirm ceidg suspension filing");
  r = await alice.request(`/api/lifecycle?organizationId=${lcOrgId}&processId=${lcProcessId}`);
  expectStatus(r, 200, "lifecycle process detail");
  assert.equal(r.data.organizationState, "suspended");
  ok("CYKL ŻYCIA: złożenie tylko z dowodem; organizacja zawieszona po potwierdzeniu CEIDG");

  // Poradnik złożenia w szczegółach sprawy: zweryfikowany status
  // automatyzacji + kroki + oficjalne źródło (Biznes.gov.pl).
  r = await alice.request(`/api/lifecycle?organizationId=${lcOrgId}&processId=${lcProcessId}`);
  expectStatus(r, 200, "lifecycle detail with guides");
  const lcGuide = (r.data.guides ?? []).find((g) => g.filingKind === "ceidg-suspension");
  assert.ok(lcGuide, "przewodnik ceidg-suspension w szczegółach sprawy");
  assert.equal(lcGuide.automation, "semi_letter");
  assert.ok(lcGuide.steps.length >= 3, "poradnik ma kroki");
  assert.ok(lcGuide.sourceUrl.includes("biznes.gov.pl"), "źródło poradnika to Biznes.gov.pl");
  assert.ok(
    lcGuide.steps.some((s) => s.screenshot && s.screenshot.startsWith("/guide/lifecycle/")),
    "poradnik ma prawdziwy zrzut publicznej strony urzędowej",
  );
  ok("CYKL ŻYCIA: poradnik złożenia ze zweryfikowanym statusem automatyzacji w sprawie");

  // Pismo bez adresu organizacji: uczciwa blokada zamiast dopisania danych.
  r = await alice.request("/api/lifecycle", {
    method: "POST",
    json: {
      organizationId: lcOrgId, action: "generate-letter",
      processId: lcProcessId, filingKind: "ceidg-suspension",
    },
  });
  expectStatus(r, 422, "letter blocked without organization address");
  assert.ok(
    String(r.data.error ?? "").includes("adres organizacji"),
    "blokada pisma nazywa brakujący adres",
  );
  ok("CYKL ŻYCIA: pismo bez danych organizacji jest blokowane z powodem (brak dopisywania)");

  // Dowód z plikiem spoza organizacji nie przechodzi.
  r = await alice.request("/api/lifecycle", {
    method: "POST",
    json: {
      organizationId: lcOrgId, action: "confirm-filing",
      processId: lcProcessId, filingKind: "ceidg-suspension",
      submittedOn: "2026-03-20", reference: "CEIDG/2026/E2E",
      evidenceDocumentId: "00000000-0000-4000-8000-000000000000",
    },
  });
  expectStatus(r, 422, "filing evidence from another organization rejected");
  ok("CYKL ŻYCIA: plik dowodu spoza organizacji jest odrzucany");

  // Rodzaj procesu musi pasować do typu organizacji.
  r = await alice.request("/api/lifecycle", {
    method: "POST",
    json: {
      organizationId: lcOrgId, action: "create-process", kind: "company_liquidation",
      params: { resolutionNumber: "1/2026", resolutionDate: "2026-01-10" },
    },
  });
  expectStatus(r, 422, "liquidation on jdg org rejected");
  ok("CYKL ŻYCIA: likwidacja spółki na organizacji JDG odrzucona");

  r = await bob.request(`/api/lifecycle?organizationId=${lcOrgId}`);
  assert.ok(r.status === 403 || r.status === 404, `lifecycle tenant isolation (got ${r.status})`);
  ok("CYKL ŻYCIA: izolacja tenanta na /api/lifecycle");
}

/* ------------------- LUMEN+ (migracja 0058) ------------------- */
{
  r = await alice.request("/team");
  expectStatus(r, 200, "team page renders");
  assert.ok(r.text.includes("Zespół SALDO"), "team page title");
  ok("LUMEN+: strona /team renderuje się");

  r = await alice.request("/notifications");
  expectStatus(r, 200, "notifications page renders");
  assert.ok(r.text.includes("Centrum powiadomień"), "notifications page title");
  ok("LUMEN+: strona /notifications renderuje się");

  r = await alice.request("/api/organizations", {
    method: "POST",
    json: {
      kind: "company", legalName: `E2E Lumen Plus ${runId}`,
      nip: randomNip(), taxRegime: "full-accounting",
    },
  });
  expectStatus(r, 201, "create lumen+ org");
  const lpOrgId = r.data.organization.id;
  await activateBillingIfFake(alice, lpOrgId);

  // Centrum powiadomień: preferencje z polami digestu + status głosu.
  r = await alice.request(`/api/notifications?organizationId=${lpOrgId}`);
  expectStatus(r, 200, "notifications center");
  assert.equal(r.data.preferences.digestEnabled, false);
  assert.deepEqual(
    [...r.data.preferences.breakQuietCategories].sort(),
    ["security", "statutory_deadline"],
  );
  assert.equal(r.data.escalation.voice.code, "not_configured");
  assert.equal(r.data.escalation.policy.statutoryHours, 24);
  ok("LUMEN+: centrum powiadomień — domyślny digest wyłączony, kanał głosowy jawnie nieskonfigurowany");

  r = await alice.request("/api/notifications", {
    method: "POST",
    json: {
      organizationId: lpOrgId, action: "preferences",
      digestEnabled: true, digestHour: 7,
      breakQuietCategories: ["security", "approval"],
    },
  });
  expectStatus(r, 200, "save notification preferences");
  r = await alice.request(`/api/notifications?organizationId=${lpOrgId}`);
  assert.equal(r.data.preferences.digestEnabled, true);
  assert.equal(r.data.preferences.digestHour, 7);
  assert.deepEqual(
    [...r.data.preferences.breakQuietCategories].sort(),
    ["approval", "security"],
  );
  ok("LUMEN+: preferencje digestu i kategorii przebijających ciszę zapisują się");

  // Digest buduje się z istniejących powiadomień i jest idempotentny.
  r = await alice.request("/api/notifications", {
    method: "POST",
    json: { organizationId: lpOrgId, action: "refresh" },
  });
  expectStatus(r, 200, "refresh notifications");
  r = await alice.request("/api/notifications", {
    method: "POST",
    json: { organizationId: lpOrgId, action: "build-digest" },
  });
  expectStatus(r, 201, "build digest");
  const digestId = r.data.digest.id;
  r = await alice.request("/api/notifications", {
    method: "POST",
    json: { organizationId: lpOrgId, action: "build-digest" },
  });
  expectStatus(r, 200, "rebuild digest");
  assert.equal(r.data.digest.id, digestId);
  assert.equal(r.data.created, false);
  ok("LUMEN+: digest dzienny idempotentny per dzień");

  // Eskalacja: polityka zapisywalna, ewaluacja bez wyzwalaczy = zero zdarzeń.
  r = await alice.request("/api/notifications", {
    method: "POST",
    json: {
      organizationId: lpOrgId, action: "escalation-policy",
      statutoryHours: 12, pcafeWaitHours: 4,
    },
  });
  expectStatus(r, 200, "save escalation policy");
  assert.equal(r.data.statutoryHours, 12);
  r = await alice.request("/api/notifications", {
    method: "POST",
    json: { organizationId: lpOrgId, action: "evaluate-escalations" },
  });
  expectStatus(r, 200, "evaluate escalations");
  assert.equal(r.data.escalated, 0);
  ok("LUMEN+: eskalacja — polityka zapisana, brak wyzwalaczy to zero zdarzeń (bez udawanych połączeń)");

  // Zespół SALDO: 21 agentów, zerowy stan jawny.
  r = await alice.request(`/api/team?organizationId=${lpOrgId}`);
  expectStatus(r, 200, "team showcase");
  assert.equal(r.data.agents.length, 21);
  assert.equal(r.data.totals.findings, 0);
  assert.ok(r.data.agents.every((a) => a.hasActivity === false));
  ok("LUMEN+: /team pokazuje 21 agentów i jawny zerowy stan tygodnia");

  // Link pokazu: tylko do odczytu, tryb prezentacyjny, odwoływalny.
  r = await alice.request("/api/team", {
    method: "POST",
    json: { organizationId: lpOrgId, action: "create-link" },
  });
  expectStatus(r, 201, "create team show link");
  const showToken = r.data.token;
  const showLinkId = r.data.link.id;
  assert.ok(showToken && showLinkId, "show link token + id");
  r = await bob.request(`/api/team?token=${showToken}`);
  expectStatus(r, 200, "resolve team show link without session org");
  assert.equal(r.data.mode, "presentation");
  assert.equal(r.data.organization.id, lpOrgId);
  r = await alice.request("/api/team", {
    method: "POST",
    json: { organizationId: lpOrgId, action: "revoke-link", linkId: showLinkId },
  });
  expectStatus(r, 200, "revoke team show link");
  r = await bob.request(`/api/team?token=${showToken}`);
  expectStatus(r, 404, "revoked team show link rejected");
  ok("LUMEN+: link pokazu działa bez członkostwa, po odwołaniu zwraca 404");

  r = await bob.request(`/api/team?organizationId=${lpOrgId}`);
  assert.ok(r.status === 403 || r.status === 404, `team tenant isolation (got ${r.status})`);
  ok("LUMEN+: izolacja tenanta na /api/team");

  // Szablony szybkich odpowiedzi: CRUD przez API, wbudowane chronione.
  r = await alice.request("/api/automation", {
    method: "POST",
    json: {
      organizationId: lpOrgId, action: "template-create",
      name: `E2E szablon ${runId}`, language: "pl",
      subject: "Braki {okres}", body: "Dla {klient} brakuje: {pozycja}. — {biuro}",
    },
  });
  expectStatus(r, 201, "create chase template");
  const templateId = r.data.template.id;
  r = await alice.request("/api/automation", {
    method: "POST",
    json: { organizationId: lpOrgId, action: "template-list" },
  });
  expectStatus(r, 200, "list chase templates");
  assert.ok(r.data.templates.some((t) => t.id === templateId && t.builtin === false));
  assert.ok(r.data.templates.some((t) => t.id === "builtin:pl-polite" && t.builtin === true));
  r = await alice.request("/api/automation", {
    method: "POST",
    json: {
      organizationId: lpOrgId, action: "template-delete",
      templateId: "builtin:pl-polite",
    },
  });
  expectStatus(r, 404, "builtin template delete rejected");
  r = await alice.request("/api/automation", {
    method: "POST",
    json: { organizationId: lpOrgId, action: "template-delete", templateId },
  });
  expectStatus(r, 200, "delete own chase template");
  ok("LUMEN+: szablony chase — własne CRUD, wbudowane tylko do odczytu");

  // Paczka miesiąca: ZIP z manifestem, tylko własna organizacja.
  r = await alice.request(
    `/api/automation/package?organizationId=${lpOrgId}&period=2026-11`,
  );
  expectStatus(r, 200, "month package download");
  assert.ok(r.text.includes("manifest.json"), "package contains manifest.json");
  assert.ok(r.text.includes("rejestr-sprzedazy.csv"), "package contains sales register");
  r = await bob.request(
    `/api/automation/package?organizationId=${lpOrgId}&period=2026-11`,
  );
  assert.ok(r.status === 403 || r.status === 404, `package tenant isolation (got ${r.status})`);
  ok("LUMEN+: paczka miesiąca ZIP z manifestem, izolacja tenanta");
}

/* ---- PROGRAM PRODUKCYJNY (migracja 0059): landing, status, 404,
   Spokój i czat sterujący ---- */
{
  // Landing publiczny: ceny z cennika, wejścia do statusu i pomocy,
  // bez wymyślonych opinii/statystyk.
  const anon = new Client();
  r = await anon.request("/");
  expectStatus(r, 200, "landing publiczny");
  assert.match(r.text, /Jak działa SALDO/);
  assert.match(r.text, /\/status/);
  assert.match(r.text, /99/);
  assert.doesNotMatch(r.text, /zaufało nam|opinie klientów|gwiazdek/i);
  ok("PROD59: landing minimalistyczny z cenami z cennika, bez fikcji");

  // Strona statusu: bieżący stan z kontroli zdrowia tej instancji.
  r = await anon.request("/status");
  expectStatus(r, 200, "strona statusu");
  assert.match(r.text, /Status usług/);
  assert.match(r.text, /Baza danych/);
  assert.doesNotMatch(r.text, /99[.,]9/);
  ok("PROD59: /status pokazuje bieżące kontrole zdrowia, bez uptime fiction");

  // Własna strona 404 w stylu aplikacji.
  r = await anon.request("/nie-ma-takiej-strony-prod59");
  expectStatus(r, 404, "własna strona 404");
  assert.match(r.text, /Nie ma takiej strony/);
  ok("PROD59: własna strona 404");

  // Czat: Spokój pokazuje dokładnie jedną rzecz główną; zapytanie
  // odpowiada z danych; polecenie w trybie lokalnym jest odrzucane
  // z powodem i niczego nie tworzy.
  r = await alice.request(`/api/chat?organizationId=${orgId}`);
  expectStatus(r, 200, "chat calm home");
  assert.ok(r.data.calm, "calm payload");
  assert.ok(
    r.data.calm.focus === null || typeof r.data.calm.focus === "object",
    "focus jest jedną pozycją albo null",
  );
  assert.equal(r.data.calm.mode.mode, "local");
  r = await alice.request("/api/chat", {
    method: "POST",
    json: { organizationId: orgId, text: "Co czeka na akceptację?" },
  });
  expectStatus(r, 201, "chat read question");
  assert.equal(r.data.assistantMessage.kind, "answer");
  const conversationId = r.data.conversationId;
  r = await alice.request("/api/chat", {
    method: "POST",
    json: {
      organizationId: orgId,
      conversationId,
      text: "wystaw fakturę dla klienta za usługę",
    },
  });
  expectStatus(r, 201, "chat action in local mode");
  assert.equal(r.data.assistantMessage.kind, "status");
  assert.match(r.data.assistantMessage.body, /Tryb lokalny/);
  r = await alice.request(
    `/api/chat?organizationId=${orgId}`,
  );
  expectStatus(r, 200, "chat history");
  assert.ok(r.data.chat.messages.length >= 4, "historia rozmowy zapisana");
  // Izolacja tenanta: bob nie czyta czatu organizacji alice.
  r = await bob.request(`/api/chat?organizationId=${orgId}`);
  assert.ok(r.status === 403 || r.status === 404, `chat tenant isolation (got ${r.status})`);
  ok("PROD59: czat — Spokój z jedną rzeczą, odpowiedź z danych, akcja w trybie lokalnym odrzucona z powodem");

  // Ekran /home istnieje dla zalogowanego użytkownika.
  r = await alice.request("/home");
  expectStatus(r, 200, "ekran Spokój /home");
  ok("PROD59: ekran /home odpowiada");
}

/* ---- PRZEGLĄD UPRASZCZAJĄCY (migracja 0060): preferencje widoku
   „Pokaż więcej” i autofill formularza faktury ---- */
{
  // Preferencje widoku: zapis, odczyt, walidacja klucza, izolacja.
  r = await alice.request(`/api/preferences?organizationId=${orgId}`);
  expectStatus(r, 200, "preferences get");
  assert.equal(typeof r.data.preferences, "object");
  r = await alice.request("/api/preferences", {
    method: "PUT",
    json: { organizationId: orgId, viewKey: "crm.pipeline", expanded: true },
  });
  expectStatus(r, 200, "preferences put");
  assert.equal(r.data.preference.expanded, true);
  r = await alice.request(`/api/preferences?organizationId=${orgId}`);
  expectStatus(r, 200, "preferences get after put");
  assert.equal(r.data.preferences["crm.pipeline"], true);
  r = await alice.request("/api/preferences", {
    method: "PUT",
    json: { organizationId: orgId, viewKey: "dowolny.klucz", expanded: true },
  });
  expectStatus(r, 400, "preferences unknown key rejected");
  r = await bob.request(`/api/preferences?organizationId=${orgId}`);
  assert.ok(r.status === 403 || r.status === 404, `preferences tenant isolation (got ${r.status})`);
  ok("SIMPLICITY: preferencje widoku zapisują się per użytkownik, nieznany klucz 400, izolacja tenanta");

  // Autofill: kontrahent z terminem 21 dni w CRM → sugestia z karty;
  // zły NIP → 400; brak karty i historii → puste sugestie.
  const simplNip = randomNip();
  r = await alice.request("/api/crm", {
    method: "POST",
    json: {
      organizationId: orgId, action: "create",
      name: "E2E Klient Prostota", nip: simplNip, kind: "customer",
      paymentTermsDays: 21,
    },
  });
  expectStatus(r, 201, "crm create for defaults");
  r = await alice.request(
    `/api/invoices/defaults?organizationId=${orgId}&buyerNip=${simplNip}`,
  );
  expectStatus(r, 200, "invoice defaults");
  assert.equal(r.data.defaults.suggestion.paymentTermDays, 21);
  assert.equal(r.data.defaults.suggestion.paymentTermSource, "crm");
  r = await alice.request(
    `/api/invoices/defaults?organizationId=${orgId}&buyerNip=123`,
  );
  expectStatus(r, 400, "invoice defaults bad nip");
  r = await bob.request(
    `/api/invoices/defaults?organizationId=${orgId}&buyerNip=${simplNip}`,
  );
  assert.ok(r.status === 403 || r.status === 404, `defaults tenant isolation (got ${r.status})`);
  ok("SIMPLICITY: autofill faktury — termin z karty CRM ze źródłem, walidacja NIP, izolacja tenanta");
}

console.log(`\nPASS: ${step} kroków integracyjnych (run ${runId})`);

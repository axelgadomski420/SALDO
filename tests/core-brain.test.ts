import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { register } from "node:module";
import { test } from "node:test";

import {
  CORE_BRAIN_CONTRACT,
  CORE_BRAIN_CONTRACT_FIELDS,
  CORE_BRAIN_TEMPLATES,
  brainRetryDelayMs,
  buildBrainProposal,
  classifyCoreDiagnostics,
  containsIdentifierShape,
  coreBrainUrlProblem,
  isBrainTaskTerminal,
  mapBrainTaskStatus,
  scrubBrainText,
  validateBrainEnvelope,
} from "../src/domain/coreBrain.ts";

register("./helpers/ts-path-alias.mjs", import.meta.url);

test("core brain: templates mirror the CORE Brain API seed (CF-8)", () => {
  // Szablony seedowane w CORE (migracja 0003): company-research,
  // market-scan. SALDO nie wysyła szablonów, których mózg nie zna.
  assert.deepEqual(
    CORE_BRAIN_TEMPLATES.map((t) => t.key),
    ["company-research", "market-scan"],
  );
});

test("core brain: scrubber removes personal identifiers from task text", () => {
  const dirty =
    "Sprawa SPR-1: klient Jan Kowalski, PESEL 44051401359, NIP 526-104-08-22, " +
    "tel. +48 601 202 303, e-mail jan.kowalski@example.com, NIP2 5261040822";
  const clean = scrubBrainText(dirty);
  assert.ok(!clean.includes("44051401359"));
  assert.ok(!clean.includes("526-104-08-22"));
  assert.ok(!clean.includes("5261040822"));
  assert.ok(!clean.includes("jan.kowalski@example.com"));
  assert.ok(!clean.includes("601 202 303"));
  assert.ok(clean.includes("SPR-1"));
  assert.ok(clean.includes("Jan Kowalski")); // nazwisko samo w sobie nie jest identyfikatorem liczbowym
  assert.equal(containsIdentifierShape(dirty), true);
  assert.equal(containsIdentifierShape(clean), false);
  assert.equal(containsIdentifierShape("Sprawa SPR-9: odwołanie od decyzji"), false);
});

test("core brain: mission statuses map onto SALDO task statuses", () => {
  assert.equal(mapBrainTaskStatus("queued"), "submitted");
  assert.equal(mapBrainTaskStatus("running"), "running");
  assert.equal(mapBrainTaskStatus("waiting_approval"), "running");
  assert.equal(mapBrainTaskStatus("blocked"), "blocked");
  assert.equal(mapBrainTaskStatus("done"), "completed");
  assert.equal(mapBrainTaskStatus("completed"), "completed");
  assert.equal(mapBrainTaskStatus("failed"), "failed");
  assert.equal(mapBrainTaskStatus("needs_reconciliation"), "failed");
  assert.equal(mapBrainTaskStatus("cancelled"), "failed");
  assert.equal(mapBrainTaskStatus("something-else"), "running");
  assert.equal(isBrainTaskTerminal("completed"), true);
  assert.equal(isBrainTaskTerminal("failed"), true);
  assert.equal(isBrainTaskTerminal("running"), false);
});

test("core brain: production URL guard rejects http and private addresses", () => {
  const prod = true;
  assert.equal(coreBrainUrlProblem("https://core.example.com", prod), null);
  assert.match(coreBrainUrlProblem("http://core.example.com", prod) ?? "", /HTTPS/);
  assert.match(coreBrainUrlProblem("https://127.0.0.1:8787", prod) ?? "", /prywatnej/);
  assert.match(coreBrainUrlProblem("https://192.168.1.10", prod) ?? "", /prywatnej/);
  assert.match(coreBrainUrlProblem("https://10.0.0.5", prod) ?? "", /prywatnej/);
  assert.match(coreBrainUrlProblem("not a url", prod) ?? "", /URL/);
  // Poza produkcją fixture na loopbacku jest dozwolony (testy).
  assert.equal(coreBrainUrlProblem("http://127.0.0.1:3221", false), null);
});

test("core brain: envelope validation accepts radar-brain/1 and rejects drift", () => {
  assert.deepEqual(
    validateBrainEnvelope({
      contract: "radar-brain/1",
      request_id: "x",
      data: {},
      provenance: {},
    }),
    { ok: true },
  );
  const wrong = validateBrainEnvelope({ contract: "radar-brain/2", data: {} });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.ok === false && wrong.receivedContract, "radar-brain/2");
  assert.equal(validateBrainEnvelope({ data: {} }).ok, false);
  assert.equal(validateBrainEnvelope({ contract: "radar-brain/1" }).ok, false);
  assert.equal(validateBrainEnvelope(null).ok, false);
  assert.equal(validateBrainEnvelope("radar-brain/1").ok, false);
});

test("core brain: retry backoff grows exponentially with a cap", () => {
  assert.equal(brainRetryDelayMs(1), 300);
  assert.equal(brainRetryDelayMs(2), 900);
  assert.equal(brainRetryDelayMs(3), 2700);
  assert.equal(brainRetryDelayMs(4), 5000);
  assert.equal(brainRetryDelayMs(10), 5000);
  assert.equal(brainRetryDelayMs(1, 0), 300);
  assert.equal(brainRetryDelayMs(2, 10), 30);
});

test("core brain: diagnostics classification separates alive-no-key from unreachable", () => {
  const healthy = { ok: true as const, status: "ok", version: "0.20.0" };
  const ready = { ready: true, db: true, schemaTables: 14 };
  assert.equal(
    classifyCoreDiagnostics({ url: null, urlProblem: null, keyPresent: false, healthz: null, readyz: null, probeHttpStatus: null }).state,
    "core_not_configured",
  );
  assert.equal(
    classifyCoreDiagnostics({ url: "http://x", urlProblem: "problem", keyPresent: false, healthz: null, readyz: null, probeHttpStatus: null }).state,
    "core_url_invalid",
  );
  assert.equal(
    classifyCoreDiagnostics({ url: "https://x", urlProblem: null, keyPresent: false, healthz: { ok: false, error: "sieć" }, readyz: null, probeHttpStatus: null }).state,
    "core_unreachable",
  );
  assert.equal(
    classifyCoreDiagnostics({ url: "https://x", urlProblem: null, keyPresent: false, healthz: healthy, readyz: { ready: false, db: false, schemaTables: 3 }, probeHttpStatus: null }).state,
    "core_not_ready",
  );
  const aliveNoKey = classifyCoreDiagnostics({ url: "https://x", urlProblem: null, keyPresent: false, healthz: healthy, readyz: ready, probeHttpStatus: null });
  assert.equal(aliveNoKey.state, "core_alive_key_missing");
  assert.equal(aliveNoKey.coreVersion, "0.20.0");
  assert.equal(aliveNoKey.readyzSchemaTables, 14);
  assert.equal(
    classifyCoreDiagnostics({ url: "https://x", urlProblem: null, keyPresent: true, healthz: healthy, readyz: ready, probeHttpStatus: 401 }).state,
    "core_key_rejected",
  );
  assert.equal(
    classifyCoreDiagnostics({ url: "https://x", urlProblem: null, keyPresent: true, healthz: healthy, readyz: ready, probeHttpStatus: 403 }).state,
    "core_key_rejected",
  );
  assert.equal(
    classifyCoreDiagnostics({ url: "https://x", urlProblem: null, keyPresent: true, healthz: healthy, readyz: ready, probeHttpStatus: 200 }).state,
    "core_ready",
  );
});

test("core brain: contract field lists cover the golden CORE shapes", () => {
  // Złote próbki przepisane z bieżącego kodu CORE (brainTaskDto,
  // forecastDto, forecastAccuracy, findingDto, brainEnvelope,
  // submitFeedback, /healthz, /readyz). Jeśli CORE zmieni kształt,
  // najpierw zmień CORE_BRAIN_CONTRACT_FIELDS i klienta — ten test
  // jest potykaczem dryfu, nie dekoracją.
  const F = CORE_BRAIN_CONTRACT_FIELDS;
  const has = (list: readonly string[], obj: Record<string, unknown>) => {
    for (const field of list) {
      assert.ok(field in obj, `brak pola kontraktu: ${field}`);
    }
  };
  has(F.envelope, { contract: "radar-brain/1", request_id: "r", data: {}, provenance: {} });
  has(F.provenance, { organization_id: "o", application_id: "a", sources: [], generated_by: [], verification: {} });
  has(F.task, {
    id: "t", template_key: "company-research", template_version: 1, goal: "g",
    input_data_class: "task_internal", person_links: [], status: "running",
    mission: {}, findings: [], forecast: {}, created_at: "c", updated_at: "u",
  });
  has(F.forecast, {
    id: "f", task_type: "company-research", outcomes: [], consequences: [],
    risks: [], forecast_hash: "h", calibration_status: "insufficient_data",
    history_sample: 0, status: "open", settled_outcome_key: null,
    brier_score: null, settled_at: null, created_at: "c",
  });
  has(F.forecastAccuracy, { by_task_type: [], total_settled: 0, min_sample_for_calibration: 10, note: "n" });
  has(F.forecastAccuracyByType, { task_type: "t", settled_count: 1, mean_brier_score: 0.1, calibration_status: "tracking" });
  has(F.feedbackResponse, { feedback_id: "f", task_id: "t", outcome: "success", forecast_settlement: null, learning: {} });
  has(F.finding, {
    id: "f", mission_id: "m", step_id: "s", agent_id: "VERIFIER", kind: "k",
    title: "t", detail: "d", severity: "info", confidence: 0.9, status: "verified",
    evidence: [], dedupe_key: "d", claim: null, producer_model: null,
    producer_tier: null, created_at: "c", updated_at: "u",
  });
  has(F.healthz, { status: "ok", runtime: "cloudflare-workers", version: "0.20.0" });
  has(F.readyz, { status: "ready", db: true, schema_tables: 14 });
  assert.equal(F.contract, CORE_BRAIN_CONTRACT);
  // Każdy status misji CORE ma mapowanie w SALDO (bez zgadywania).
  for (const status of F.missionStatuses) {
    assert.notEqual(mapBrainTaskStatus(status), undefined);
  }
});

/* Dwukierunkowy test kontraktu: fixture (lustro kodu CORE) musi
 * odpowiadać kształtem zgodnym z CORE_BRAIN_CONTRACT_FIELDS, a klient
 * SALDO musi te odpowiedzi przyjąć — i odrzucić obcą wersję koperty. */
const FIXTURE_PORT = 3231;
const FIXTURE_BASE = `http://127.0.0.1:${FIXTURE_PORT}`;
let fixtureProc: ChildProcess | null = null;

async function startFixture(): Promise<void> {
  if (fixtureProc) return;
  fixtureProc = spawn(
    "node",
    ["tests/integration/core-fixture.mjs", String(FIXTURE_PORT)],
    { cwd: process.cwd(), stdio: "ignore" },
  );
  for (let i = 0; i < 50; i += 1) {
    try {
      const r = await fetch(`${FIXTURE_BASE}/healthz`);
      if (r.ok) return;
    } catch { /* fixture jeszcze wstaje */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("CORE fixture did not start");
}

test("core brain: fixture matches the versioned contract field lists", async () => {
  await startFixture();
  const auth = { authorization: "Bearer e2e-core-key" };
  const F = CORE_BRAIN_CONTRACT_FIELDS;

  const healthz = (await (await fetch(`${FIXTURE_BASE}/healthz`)).json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(healthz).sort(), [...F.healthz].sort());
  const readyzRes = await fetch(`${FIXTURE_BASE}/readyz`);
  assert.equal(readyzRes.status, 200);
  const readyz = (await readyzRes.json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(readyz).sort(), [...F.readyz].sort());

  const created = await fetch(`${FIXTURE_BASE}/v1/brain/tasks`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json", "idempotency-key": "contract-test-0001" },
    body: JSON.stringify({
      template_key: "company-research",
      goal: "Test kontraktu",
      title: "Test kontraktu",
      input: { data_class: "task_internal" },
      person_links: [],
    }),
  });
  assert.equal(created.status, 201);
  const createdBody = (await created.json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(createdBody).sort(), [...F.envelope].sort());
  assert.equal(createdBody.contract, CORE_BRAIN_CONTRACT);
  const task = createdBody.data as Record<string, unknown>;
  assert.deepEqual(Object.keys(task).sort(), [...F.task].sort());
  const forecast = task.forecast as Record<string, unknown>;
  assert.deepEqual(Object.keys(forecast).sort(), [...F.forecast].sort());
  assert.equal(forecast.status, "open");

  const accuracyRes = await fetch(`${FIXTURE_BASE}/v1/brain/forecast/accuracy`, { headers: auth });
  const accuracy = ((await accuracyRes.json()) as { data: Record<string, unknown> }).data;
  assert.deepEqual(Object.keys(accuracy).sort(), [...F.forecastAccuracy].sort());
  const byType = (accuracy.by_task_type as Record<string, unknown>[])[0]!;
  assert.deepEqual(Object.keys(byType).sort(), [...F.forecastAccuracyByType].sort());

  const feedback = await fetch(`${FIXTURE_BASE}/v1/brain/feedback`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({
      task_id: task.id,
      outcome: "success",
      outcome_code: "human_accepted_result",
      actual_result: { decided_by: "saldo_human" },
      person_updates: [],
      idempotency_key: "contract-test-feedback-1",
    }),
  });
  assert.equal(feedback.status, 201);
  const feedbackData = ((await feedback.json()) as { data: Record<string, unknown> }).data;
  assert.deepEqual(Object.keys(feedbackData).sort(), [...F.feedbackResponse].sort());

  const badTemplate = await fetch(`${FIXTURE_BASE}/v1/brain/tasks`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json", "idempotency-key": "contract-test-0002" },
    body: JSON.stringify({ template_key: "nope", goal: "x", title: "x", input: {}, person_links: [] }),
  });
  assert.equal(badTemplate.status, 404);
  assert.equal(((await badTemplate.json()) as { error: { code: string } }).error.code, "template_not_found");
});

test("core brain: client rejects a foreign envelope version as contract_mismatch", async () => {
  const { createServer } = await import("node:http");
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      contract: "radar-brain/2",
      request_id: "x",
      data: { items: [] },
      provenance: { organization_id: "o", application_id: "a", sources: [], generated_by: [], verification: { status: "verified" } },
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const prevUrl = process.env.SALDO_CORE_URL;
  const prevKey = process.env.SALDO_CORE_API_KEY;
  const prevBase = process.env.SALDO_CORE_RETRY_BASE_MS;
  process.env.SALDO_CORE_URL = `http://127.0.0.1:${port}`;
  process.env.SALDO_CORE_API_KEY = "test-app-key";
  process.env.SALDO_CORE_RETRY_BASE_MS = "1";
  try {
    const client = await import("../src/server/coreBrain/client.ts");
    await assert.rejects(
      client.coreForecastAccuracy({ pool: null, organizationId: null }),
      (error: unknown) =>
        error instanceof client.CoreBrainError && error.code === "contract_mismatch",
    );
    // readyz bez koperty działa mimo obcej wersji kontraktu zadań.
    const readyzServer = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ready", db: true, schema_tables: 14 }));
    });
    await new Promise<void>((resolve) => readyzServer.listen(0, "127.0.0.1", resolve));
    const rAddress = readyzServer.address();
    process.env.SALDO_CORE_URL = `http://127.0.0.1:${typeof rAddress === "object" && rAddress ? rAddress.port : 0}`;
    const ready = await client.coreReadyz({ pool: null, organizationId: null });
    assert.equal(ready.ready, true);
    assert.equal(ready.schemaTables, 14);
    readyzServer.close();
  } finally {
    if (prevUrl === undefined) delete process.env.SALDO_CORE_URL; else process.env.SALDO_CORE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.SALDO_CORE_API_KEY; else process.env.SALDO_CORE_API_KEY = prevKey;
    if (prevBase === undefined) delete process.env.SALDO_CORE_RETRY_BASE_MS; else process.env.SALDO_CORE_RETRY_BASE_MS = prevBase;
    server.close();
    fixtureProc?.kill("SIGKILL");
    fixtureProc = null;
  }
});

test("core brain: proposal is built from findings and stays a proposal", () => {
  const proposal = buildBrainProposal({
    goal: "Sprawa SPR-7: weryfikacja kontrahenta",
    templateKey: "company-research",
    verificationStatus: "verified",
    findings: [
      { title: "Rejestr KRS", detail: "Spółka aktywna", kind: "source_note" },
      { title: "Biała lista", detail: "Rachunek zgłoszony" },
    ],
  });
  assert.match(proposal.title, /Mózg CORE/);
  assert.match(proposal.detail, /Status weryfikacji w CORE: verified/);
  assert.match(proposal.detail, /Rejestr KRS: Spółka aktywna/);
  assert.match(proposal.detail, /Decyzja należy do człowieka/);

  const empty = buildBrainProposal({
    goal: "Sprawa SPR-8: skan",
    templateKey: "market-scan",
    verificationStatus: null,
    findings: [],
  });
  assert.match(empty.detail, /nie zwrócił ustrukturyzowanych ustaleń/);
  assert.match(empty.detail, /nie jest przedstawiany jako zweryfikowany/);
});

/**
 * Fixture serwera CORE (Brain API) do testów integracyjnych SALDO.
 *
 * Implementuje kontrakt z BIEŻĄCEGO kodu CORE (apps/cloudflare:
 * src/brain.ts, src/findings.ts, src/missions.ts, src/index.ts;
 * audyt 2026-12-15 po CF-17/CF-18/CF-19/CF-10):
 *   GET  /healthz                                  (bez koperty)
 *   GET  /readyz                                   (bez koperty)
 *   POST /v1/brain/tasks                           (koperta radar-brain/1)
 *   GET  /v1/brain/tasks/{id}
 *   GET  /v1/brain/tasks
 *   GET  /v1/brain/forecast/accuracy
 *   POST /v1/brain/feedback                        (201, rozliczenie prognozy)
 *   GET  /__test__/state                           (tylko testy)
 * Autoryzacja: nagłówek Authorization: Bearer <klucz> — fixture przyjmuje
 * klucz z env CORE_FIXTURE_KEY (domyślnie "e2e-core-key").
 *
 * Zadanie po utworzeniu ma misję "running" i zamrożoną prognozę
 * (status open) — jak w CORE, gdzie prognoza powstaje PRZED wykonaniem.
 * Test może wymusić ukończenie przez POST /__test__/complete {taskId} —
 * wtedy GET zadania zwraca status misji "done", ustalenia w kształcie
 * findingDto i prognozę. Feedback rozlicza prognozę (status settled).
 *
 * Uruchamianie: node tests/integration/core-fixture.mjs [port]
 * TYLKO do testów lokalnych — nigdy w produkcji.
 */
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const port = Number(process.argv[2] ?? process.env.CORE_FIXTURE_PORT ?? 3221);
const expectedKey = process.env.CORE_FIXTURE_KEY ?? "e2e-core-key";
const CORE_ORG_ID = "core-org-fixture-0001";
const CORE_APP_ID = "app-saldo-fixture";

const tasks = new Map();
const feedbackLog = [];
const feedbackByIdempotency = new Map();
const idempotency = new Map();
let failMode = false;

function envelope(requestId, data, verificationStatus = "verified") {
  return {
    contract: "radar-brain/1",
    request_id: requestId,
    data,
    provenance: {
      organization_id: CORE_ORG_ID,
      application_id: CORE_APP_ID,
      sources: [],
      generated_by: [],
      verification: { status: verificationStatus },
    },
  };
}

function forecastDto(task) {
  const f = task.forecast;
  return {
    id: f.id,
    task_type: task.template_key,
    outcomes: [
      { key: "success", probability: 0.5 },
      { key: "partial", probability: 0.3 },
      { key: "failure", probability: 0.2 },
    ],
    consequences: [
      { outcome: "success", consequence: "Fixture consequence." },
      { outcome: "partial", consequence: "Fixture consequence." },
      { outcome: "failure", consequence: "Fixture consequence." },
    ],
    risks: [
      {
        code: "insufficient_history",
        description: "No failure history exists for this organization yet (fixture).",
      },
    ],
    forecast_hash: f.forecast_hash,
    calibration_status: "insufficient_data",
    history_sample: 0,
    status: f.status,
    settled_outcome_key: f.settled_outcome_key,
    brier_score: f.brier_score,
    settled_at: f.settled_at,
    created_at: f.created_at,
  };
}

function missionDto(task) {
  return {
    id: task.mission_id,
    template_key: task.template_key,
    template_version: 1,
    title: task.title,
    goal: task.goal,
    input: task.input,
    status: task.status,
    error: null,
    steps_total: 7,
    steps_reserved: 0,
    steps_consumed: task.status === "done" ? 7 : 2,
    budget_day: task.created_at.slice(0, 10),
    created_at: task.created_at,
    updated_at: task.updated_at,
    finished_at: task.status === "done" ? task.updated_at : null,
  };
}

function findingDto(task) {
  return {
    id: task.finding_id,
    mission_id: task.mission_id,
    step_id: randomUUID(),
    agent_id: "VERIFIER",
    kind: "source_note",
    title: "Rejestr publiczny (fixture)",
    detail: "Podmiot aktywny w rejestrze — dane testowe fixture.",
    severity: "info",
    confidence: 0.9,
    status: "verified",
    evidence: [],
    dedupe_key: `fixture:${task.id}:registry`,
    claim: null,
    producer_model: null,
    producer_tier: null,
    created_at: task.created_at,
    updated_at: task.updated_at,
  };
}

/** Kształt brainTaskDto z CORE: status DTO = status misji. */
function taskDto(task) {
  return {
    id: task.id,
    template_key: task.template_key,
    template_version: 1,
    goal: task.goal,
    input_data_class: task.input_data_class,
    person_links: [],
    status: task.status,
    mission: missionDto(task),
    findings: task.status === "done" ? [findingDto(task)] : [],
    forecast: forecastDto(task),
    created_at: task.created_at,
    updated_at: task.updated_at,
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const send = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const readBody = async () => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  };

  if (url.pathname === "/__test__/state") {
    return send(200, {
      tasks: [...tasks.values()].map((t) => ({ id: t.id, status: t.status, goal: t.goal })),
      feedback: feedbackLog,
      failMode,
    });
  }
  if (url.pathname === "/__test__/complete" && req.method === "POST") {
    const body = await readBody();
    const task = tasks.get(body.taskId);
    if (!task) return send(404, { error: { code: "not_found", message: "unknown task" } });
    task.status = "done";
    task.updated_at = new Date().toISOString();
    return send(200, { ok: true });
  }
  if (url.pathname === "/__test__/fail" && req.method === "POST") {
    const body = await readBody();
    failMode = body.fail === true;
    return send(200, { ok: true, failMode });
  }
  if (url.pathname === "/healthz") {
    if (failMode) return send(503, { error: "fixture failure mode" });
    return send(200, {
      status: "ok",
      runtime: "cloudflare-workers",
      version: "0.20.0-cf10-reliability-wired-fixture",
    });
  }
  if (url.pathname === "/readyz") {
    if (failMode) return send(503, { status: "not_ready", db: false });
    return send(200, { status: "ready", db: true, schema_tables: 14 });
  }

  const auth = req.headers.authorization ?? "";
  if (auth !== `Bearer ${expectedKey}`) {
    return send(401, { error: { code: "unauthorized", message: "API key required (Authorization: Bearer <key>)" } });
  }
  if (failMode) return send(503, { error: { code: "unavailable", message: "fixture failure mode" } });

  if (url.pathname === "/v1/brain/tasks" && req.method === "POST") {
    const idem = req.headers["idempotency-key"] ?? "";
    if (idem.length < 8 || idem.length > 128) {
      return send(400, { error: { code: "invalid_idempotency_key", message: "Idempotency-Key header is required for Brain task creation (8-128 chars)" } });
    }
    if (idempotency.has(idem)) {
      return send(200, envelope(randomUUID(), taskDto(idempotency.get(idem))));
    }
    const body = await readBody();
    if (!["company-research", "market-scan"].includes(body.template_key)) {
      return send(404, { error: { code: "template_not_found", message: `Workflow template '${body.template_key}' not found` } });
    }
    const now = new Date().toISOString();
    const task = {
      id: randomUUID(),
      mission_id: randomUUID(),
      finding_id: randomUUID(),
      template_key: body.template_key,
      goal: body.goal,
      title: typeof body.title === "string" ? body.title : "",
      input: body.input ?? {},
      input_data_class:
        body.input && typeof body.input.data_class === "string"
          ? body.input.data_class
          : "public",
      status: "running",
      forecast: {
        id: randomUUID(),
        forecast_hash: "fixture-forecast-hash",
        status: "open",
        settled_outcome_key: null,
        brier_score: null,
        settled_at: null,
        created_at: now,
      },
      created_at: now,
      updated_at: now,
    };
    tasks.set(task.id, task);
    idempotency.set(idem, task);
    return send(201, envelope(randomUUID(), taskDto(task), "pending"));
  }

  if (url.pathname === "/v1/brain/tasks" && req.method === "GET") {
    const status = url.searchParams.get("status");
    const items = [...tasks.values()]
      .filter((t) => !status || t.status === status)
      .map(taskDto);
    return send(200, envelope(randomUUID(), { items }));
  }

  const taskMatch = url.pathname.match(/^\/v1\/brain\/tasks\/([0-9a-f-]{36})$/);
  if (taskMatch && req.method === "GET") {
    const task = tasks.get(taskMatch[1]);
    if (!task) return send(404, { error: { code: "not_found", message: "Brain task not found" } });
    return send(
      200,
      envelope(randomUUID(), taskDto(task), task.status === "done" ? "verified" : "pending"),
    );
  }

  if (url.pathname === "/v1/brain/forecast/accuracy" && req.method === "GET") {
    return send(200, envelope(randomUUID(), {
      by_task_type: [
        { task_type: "company-research", settled_count: 4, mean_brier_score: 0.12, calibration_status: "insufficient_data" },
      ],
      total_settled: 4,
      min_sample_for_calibration: 10,
      note: "insufficient_data: fewer than the minimum settled forecasts exist — probabilities are priors/base rates, not calibrated estimates.",
    }));
  }

  if (url.pathname === "/v1/brain/feedback" && req.method === "POST") {
    const body = await readBody();
    // Kolejność walidacji jak w submitFeedback CORE: outcome →
    // idempotency_key → replay → istnienie zadania (404).
    if (!body.task_id || !["success", "partial", "failure"].includes(body.outcome)) {
      return send(400, { error: { code: "invalid_feedback", message: "task_id and outcome ('success' | 'partial' | 'failure') are required" } });
    }
    if (typeof body.idempotency_key !== "string" || body.idempotency_key.length < 8) {
      return send(400, { error: { code: "invalid_idempotency_key", message: "idempotency_key is required in the feedback body (min 8 chars)" } });
    }
    if (feedbackByIdempotency.has(body.idempotency_key)) {
      return send(201, envelope(randomUUID(), {
        feedback_id: feedbackByIdempotency.get(body.idempotency_key),
        replayed: true,
      }));
    }
    const task = tasks.get(body.task_id);
    if (!task) {
      return send(404, { error: { code: "not_found", message: "Brain task not found" } });
    }
    const feedbackId = randomUUID();
    feedbackByIdempotency.set(body.idempotency_key, feedbackId);
    feedbackLog.push({
      task_id: body.task_id,
      outcome: body.outcome,
      outcome_code: body.outcome_code ?? null,
      idempotency_key: body.idempotency_key,
    });
    let settlement = null;
    if (task.forecast.status === "open") {
      const brier = body.outcome === "success" ? 0.38 : body.outcome === "partial" ? 0.5 : 1.18;
      task.forecast.status = "settled";
      task.forecast.settled_outcome_key = body.outcome;
      task.forecast.brier_score = brier;
      task.forecast.settled_at = new Date().toISOString();
      settlement = {
        forecast_id: task.forecast.id,
        brier_score: brier,
        calibration_status: "insufficient_data",
        note: "This settlement counts toward calibration, but the task type is still below the minimum sample — probabilities remain uncalibrated.",
      };
    }
    return send(201, envelope(randomUUID(), {
      feedback_id: feedbackId,
      task_id: body.task_id,
      outcome: body.outcome,
      forecast_settlement: settlement,
      learning: {
        experience_recorded: true,
        failure_recorded: body.outcome === "failure",
        strategy_changed: false,
        note: "Feedback feeds Failure Memory, experiences and scorecards (fixture).",
      },
    }));
  }

  return send(404, { error: { code: "not_found", message: "unknown route" } });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`CORE fixture listening on http://127.0.0.1:${port}`);
});

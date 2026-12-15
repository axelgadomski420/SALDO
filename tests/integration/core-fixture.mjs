/**
 * Fixture serwera CORE (Brain API) do testów integracyjnych SALDO.
 *
 * Implementuje DOKŁADNIE kontrakt z kodu CORE (apps/cloudflare):
 *   GET  /healthz                                  (bez koperty)
 *   POST /v1/brain/tasks                           (koperta radar-brain/1)
 *   GET  /v1/brain/tasks/{id}
 *   GET  /v1/brain/forecast/accuracy
 *   POST /v1/brain/feedback
 *   GET  /__test__/state                           (tylko testy)
 * Autoryzacja: nagłówek Authorization: Bearer <klucz> — fixture przyjmuje
 * klucz z env CORE_FIXTURE_KEY (domyślnie "e2e-core-key").
 *
 * Zadanie po utworzeniu jest "running"; test może wymusić ukończenie
 * przez POST /__test__/complete z {taskId} — wtedy GET zadania zwraca
 * status "done", ustalenia i zamrożoną prognozę, jak po pracy piramidy.
 *
 * Uruchamianie: node tests/integration/core-fixture.mjs [port]
 * TYLKO do testów lokalnych — nigdy w produkcji.
 */
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const port = Number(process.argv[2] ?? process.env.CORE_FIXTURE_PORT ?? 3221);
const expectedKey = process.env.CORE_FIXTURE_KEY ?? "e2e-core-key";
const CORE_ORG_ID = "core-org-fixture-0001";

const tasks = new Map();
const feedbackLog = [];
const idempotency = new Map();
let failMode = false;

function envelope(requestId, data, verificationStatus = "verified") {
  return {
    contract: "radar-brain/1",
    request_id: requestId,
    data,
    provenance: {
      organization_id: CORE_ORG_ID,
      application_id: "saldo",
      verification: { status: verificationStatus },
    },
  };
}

function taskDto(task) {
  return {
    id: task.id,
    organization_id: CORE_ORG_ID,
    application_id: "saldo",
    template_key: task.template_key,
    status: task.status,
    goal: task.goal,
    result_summary: task.status === "done" ? "Badanie zakończone (fixture)." : null,
    findings: task.status === "done" ? task.findings : [],
    forecast: task.status === "done" ? task.forecast : null,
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
    if (!task) return send(404, { error: "unknown task" });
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
    return send(200, { status: "ok", version: "0.16.0-cf16-admin-fixture" });
  }

  const auth = req.headers.authorization ?? "";
  if (auth !== `Bearer ${expectedKey}`) {
    return send(401, { error: { code: "unauthorized", message: "invalid API key" } });
  }
  if (failMode) return send(503, { error: { code: "unavailable", message: "fixture failure mode" } });

  if (url.pathname === "/v1/brain/tasks" && req.method === "POST") {
    const idem = req.headers["idempotency-key"] ?? "";
    if (idem.length < 8 || idem.length > 128) {
      return send(400, { error: { code: "invalid_idempotency_key", message: "Idempotency-Key must be 8-128 chars" } });
    }
    if (idempotency.has(idem)) {
      return send(200, envelope(randomUUID(), taskDto(idempotency.get(idem))));
    }
    const body = await readBody();
    if (!["company-research", "market-scan"].includes(body.template_key)) {
      return send(400, { error: { code: "unknown_template", message: `unknown template_key: ${body.template_key}` } });
    }
    const task = {
      id: randomUUID(),
      template_key: body.template_key,
      goal: body.goal,
      status: "running",
      findings: [
        {
          id: randomUUID(),
          kind: "source_note",
          title: "Rejestr publiczny (fixture)",
          detail: "Podmiot aktywny w rejestrze — dane testowe fixture.",
          severity: "info",
          confidence: 0.9,
          status: "verified",
        },
      ],
      forecast: {
        frozen_at: new Date().toISOString(),
        outcomes: [{ key: "success", probability: 0.8 }],
        calibration_status: "collecting",
        note: "Fixture forecast — zamrożona przed wykonaniem.",
      },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    tasks.set(task.id, task);
    idempotency.set(idem, task);
    return send(201, envelope(randomUUID(), taskDto(task)));
  }

  const taskMatch = url.pathname.match(/^\/v1\/brain\/tasks\/([0-9a-f-]{36})$/);
  if (taskMatch && req.method === "GET") {
    const task = tasks.get(taskMatch[1]);
    if (!task) return send(404, { error: { code: "not_found", message: "task not found" } });
    return send(200, envelope(randomUUID(), taskDto(task)));
  }

  if (url.pathname === "/v1/brain/forecast/accuracy" && req.method === "GET") {
    return send(200, envelope(randomUUID(), {
      by_task_type: [
        { task_type: "company-research", settled_count: 4, mean_brier_score: 0.12, calibration_status: "collecting" },
      ],
      total_settled: 4,
      min_sample_for_calibration: 10,
      note: "Brier score: lower is better (0 = perfect). Calibration status is reported only at or above the minimum settled sample.",
    }));
  }

  if (url.pathname === "/v1/brain/feedback" && req.method === "POST") {
    const body = await readBody();
    if (!tasks.has(body.task_id)) {
      return send(404, { error: { code: "not_found", message: "task not found" } });
    }
    if (!["success", "partial", "failure"].includes(body.outcome)) {
      return send(400, { error: { code: "invalid_outcome", message: "outcome must be success|partial|failure" } });
    }
    if (typeof body.idempotency_key !== "string" || body.idempotency_key.length < 8) {
      return send(400, { error: { code: "invalid_idempotency_key", message: "idempotency_key must be at least 8 characters" } });
    }
    feedbackLog.push({
      task_id: body.task_id,
      outcome: body.outcome,
      outcome_code: body.outcome_code ?? null,
      idempotency_key: body.idempotency_key,
    });
    return send(200, envelope(randomUUID(), {
      feedback_id: randomUUID(),
      settled: true,
      forecast_outcome: body.outcome === "success" ? "success" : "failure",
      brier_score: body.outcome === "success" ? 0.04 : 0.64,
    }));
  }

  return send(404, { error: { code: "not_found", message: "unknown route" } });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`CORE fixture listening on http://127.0.0.1:${port}`);
});

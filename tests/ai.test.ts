import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CircuitBreaker,
  cacheKeyMaterial,
  checkBudget,
  costMicroUsd,
  effectiveSensitivity,
  executeWithFallback,
  modelApprovedFor,
  parseModelPolicyAllowlist,
  isCacheable,
  parsePricePerTokenToMicroPerMillion,
  selectCandidates,
  type AiModel,
} from "../src/domain/ai.ts";
import {
  chatCompletion,
  parseConfiguredModels,
  parseOpenRouterCatalog,
  providerConfigs,
  type ProviderConfig,
} from "../src/server/ai/providers.ts";

// Fixture follows the official OpenRouter catalog shape verified live
// 2026-12-12 (data[].architecture.input_modalities, pricing per-token
// strings, context_length, :free suffix). Model ids are invented.
const CATALOG_FIXTURE = {
  data: [
    {
      id: "acme/cheap-text",
      name: "Acme Cheap Text",
      context_length: 131072,
      architecture: {
        modality: "text->text",
        input_modalities: ["text"],
        output_modalities: ["text"],
      },
      pricing: { prompt: "0.0000005", completion: "0.0000015" },
    },
    {
      id: "acme/free-vision:free",
      name: "Acme Free Vision",
      context_length: 131072,
      architecture: {
        modality: "text+image->text",
        input_modalities: ["text", "image"],
        output_modalities: ["text"],
      },
      pricing: { prompt: "0", completion: "0" },
    },
    {
      id: "acme/paid-vision",
      name: "Acme Paid Vision",
      context_length: 262144,
      architecture: {
        modality: "text+image->text",
        input_modalities: ["text", "image"],
        output_modalities: ["text"],
      },
      pricing: { prompt: "0.000003", completion: "0.000012" },
    },
    {
      id: "acme/image-gen",
      name: "Acme Image Gen",
      context_length: 32768,
      architecture: {
        modality: "text->image",
        input_modalities: ["text"],
        output_modalities: ["image"],
      },
      pricing: { prompt: "0.000001", completion: "0.000001" },
    },
  ],
};

function model(overrides: Partial<AiModel>): AiModel {
  return {
    provider: "openrouter",
    modelId: "acme/model",
    name: "Acme",
    contextTokens: 131072,
    inputModalities: ["text"],
    outputModalities: ["text"],
    promptMicroUsdPerMillion: 1_000_000,
    completionMicroUsdPerMillion: 2_000_000,
    isFree: false,
    dataPolicyApproved: false,
    approvedSensitivities: [],
    source: "catalog",
    ...overrides,
  };
}

test("price parsing: USD-per-token string to integer micro-USD per 1M", () => {
  assert.equal(parsePricePerTokenToMicroPerMillion("0.000008"), 8_000_000);
  assert.equal(parsePricePerTokenToMicroPerMillion("0.0000005"), 500_000);
  assert.equal(parsePricePerTokenToMicroPerMillion("0"), 0);
  assert.equal(parsePricePerTokenToMicroPerMillion("abc"), null);
  assert.equal(parsePricePerTokenToMicroPerMillion(undefined), null);
});

test("catalog parsing: modalities, free flag, non-text outputs excluded", () => {
  const models = parseOpenRouterCatalog(
    CATALOG_FIXTURE,
    parseModelPolicyAllowlist(
      "openrouter:acme/cheap-text=confidential-financial;" +
        "openrouter:acme/free-vision:free=confidential-financial",
    ),
  );
  assert.equal(models.length, 3);
  const cheap = models.find((entry) => entry.modelId === "acme/cheap-text");
  assert.equal(cheap?.promptMicroUsdPerMillion, 500_000);
  assert.equal(cheap?.completionMicroUsdPerMillion, 1_500_000);
  assert.equal(cheap?.isFree, false);
  assert.equal(cheap?.dataPolicyApproved, true);
  assert.deepEqual(cheap?.approvedSensitivities, ["confidential-financial"]);
  const paidVision = models.find((e) => e.modelId === "acme/paid-vision");
  assert.equal(paidVision?.dataPolicyApproved, false); // not on allowlist
  const free = models.find((entry) => entry.modelId.endsWith(":free"));
  assert.equal(free?.isFree, true);
  // Free endpoints are never policy-approved, even if the operator
  // approved the provider as a whole.
  assert.equal(free?.dataPolicyApproved, false);
  assert.deepEqual(free?.inputModalities, ["text", "image"]);
});

test("selection: cheapest eligible first, vision requires image modality", () => {
  const models = parseOpenRouterCatalog(CATALOG_FIXTURE, new Map());
  const configured = new Set(["openrouter"] as const);
  const text = selectCandidates(models, {
    taskClass: "classification",
    sensitivity: "internal",
    estimatedPromptTokens: 100,
    maxCompletionTokens: 256,
    configuredProviders: configured,
  });
  assert.equal(text[0].modelId, "acme/free-vision:free"); // free wins for internal
  const vision = selectCandidates(models, {
    taskClass: "document-vision",
    sensitivity: "internal",
    estimatedPromptTokens: 100,
    maxCompletionTokens: 256,
    configuredProviders: configured,
  });
  assert.deepEqual(
    vision.map((entry) => entry.modelId),
    ["acme/free-vision:free", "acme/paid-vision"],
  );
});

test("data policy: confidential-financial rejects free and unapproved", () => {
  const models = parseOpenRouterCatalog(CATALOG_FIXTURE, new Map());
  const configured = new Set(["openrouter"] as const);
  const blocked = selectCandidates(models, {
    taskClass: "extraction",
    sensitivity: "confidential-financial",
    estimatedPromptTokens: 100,
    maxCompletionTokens: 256,
    configuredProviders: configured,
  });
  assert.equal(blocked.length, 0);

  const approved = parseOpenRouterCatalog(
    CATALOG_FIXTURE,
    parseModelPolicyAllowlist(
      "openrouter:acme/cheap-text=confidential-financial",
    ),
  );
  const allowed = selectCandidates(approved, {
    taskClass: "extraction",
    sensitivity: "confidential-financial",
    estimatedPromptTokens: 100,
    maxCompletionTokens: 256,
    configuredProviders: configured,
  });
  // Only the exact approved model passes; the other paid model of the
  // same provider stays out (F-02: no provider-wide approval).
  assert.deepEqual(
    allowed.map((entry) => entry.modelId),
    ["acme/cheap-text"],
  );

  // High-risk verification requires paid + approved even for public data.
  const highRisk = selectCandidates(models, {
    taskClass: "high-risk-verification",
    sensitivity: "public",
    estimatedPromptTokens: 100,
    maxCompletionTokens: 256,
    configuredProviders: configured,
  });
  assert.equal(highRisk.length, 0);
});

test("cost: integer micro-USD, rounded up, unknown price stays unknown", () => {
  const priced = model({
    promptMicroUsdPerMillion: 500_000,
    completionMicroUsdPerMillion: 1_500_000,
  });
  // 1000 prompt + 100 completion: $0.0005 + $0.00015 = 650 micro-USD.
  assert.equal(costMicroUsd(priced, 1000, 100), 650);
  assert.equal(costMicroUsd(priced, 1, 0), 1); // ceil, never undercount
  assert.equal(
    costMicroUsd(model({ promptMicroUsdPerMillion: null }), 1000, 100),
    null,
  );
});

test("budget gate blocks before any provider call", async () => {
  const budget = {
    monthlyLimitMicroUsd: 1_000,
    perTaskLimitMicroUsd: 500,
    monthSpentMicroUsd: 900,
  };
  assert.equal(checkBudget(budget, 200, false).ok, false); // monthly
  assert.equal(checkBudget(budget, 600, false).ok, false); // per-task
  assert.equal(checkBudget(budget, 50, false).ok, true);
  assert.equal(checkBudget(budget, null, false).ok, false); // unknown price
  assert.equal(checkBudget(budget, null, true).ok, true);

  let calls = 0;
  const decision = checkBudget(budget, 200, false);
  if (decision.ok) {
    calls += 1;
  }
  assert.equal(calls, 0);
});

test("circuit breaker opens after failures and half-opens after cooldown", () => {
  const breaker = new CircuitBreaker(3, 60_000);
  assert.equal(breaker.canRequest(0), true);
  breaker.recordFailure(0);
  breaker.recordFailure(1_000);
  assert.equal(breaker.canRequest(2_000), true);
  breaker.recordFailure(2_000);
  assert.equal(breaker.isOpen, true);
  assert.equal(breaker.canRequest(30_000), false);
  assert.equal(breaker.canRequest(62_000), true); // half-open probe
  breaker.recordSuccess();
  assert.equal(breaker.isOpen, false);
  assert.equal(breaker.canRequest(63_000), true);
});

test("fallback: first candidate fails, second answers, attempts recorded", async () => {
  const first = model({ modelId: "acme/first" });
  const second = model({ modelId: "acme/second" });
  const { result, model: used, attempts } = await executeWithFallback(
    [first, second],
    async (candidate) => {
      if (candidate.modelId === "acme/first") throw new Error("500");
      return "ok";
    },
  );
  assert.equal(result, "ok");
  assert.equal(used?.modelId, "acme/second");
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].ok, false);
});

test("cache: only non-confidential classification is cacheable", () => {
  assert.equal(isCacheable("classification", "public"), true);
  assert.equal(isCacheable("classification", "internal"), true);
  assert.equal(isCacheable("classification", "confidential-financial"), false);
  assert.equal(isCacheable("extraction", "public"), false);
  const material = cacheKeyMaterial({
    taskClass: "classification",
    messages: [{ role: "user", content: "ZUS" }],
    maxCompletionTokens: 256,
  });
  assert.match(material, /classification/);
});

test("configured models: context and vision from operator declaration", () => {
  const models = parseConfiguredModels(
    "gemini",
    "model-a@1000000+vision, model-b@32768, model-c",
    parseModelPolicyAllowlist("gemini:model-a=internal"),
  );
  assert.equal(models.length, 3);
  assert.equal(models[0].contextTokens, 1_000_000);
  assert.deepEqual(models[0].inputModalities, ["text", "image"]);
  assert.equal(models[0].promptMicroUsdPerMillion, null); // never guessed
  assert.equal(models[2].contextTokens, 8_192);
  assert.deepEqual(models[0].approvedSensitivities, ["internal"]);
  assert.deepEqual(models[1].approvedSensitivities, []);
});

test("provider configs: missing key means unavailable, cloudflare needs account", () => {
  const configs = providerConfigs({
    OPENROUTER_API_KEY: "test-key",
    AI_GEMINI_MODELS: "model-a@32768",
  } as NodeJS.ProcessEnv);
  const byId = new Map(configs.map((config) => [config.id, config]));
  assert.equal(byId.get("openrouter")?.configured, true);
  assert.equal(byId.get("gemini")?.configured, false); // models but no key
  assert.equal(byId.get("cloudflare")?.configured, false);
  assert.equal(byId.get("groq")?.baseUrl, "https://api.groq.com/openai/v1");
});

const TEST_CONFIG: ProviderConfig = {
  id: "groq",
  label: "Groq",
  baseUrl: "https://example.invalid/v1",
  apiKey: "test-key",
  configured: true,
  configuredModels: [],
  dataPolicyApproved: false,
  modelPolicy: new Map(),
  legacyProviderApprovalIgnored: false,
  envHint: "GROQ_API_KEY",
};

test("client: retries 429 with Retry-After, parses usage", async () => {
  let calls = 0;
  const fetchFn = (async () => {
    calls += 1;
    if (calls === 1) {
      return new Response("rate limited", {
        status: 429,
        headers: { "retry-after": "0" },
      });
    }
    return Response.json({
      model: "acme/model",
      choices: [{ message: { content: "Odpowiedź" } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    });
  }) as typeof fetch;
  const result = await chatCompletion(
    TEST_CONFIG,
    "acme/model",
    [{ role: "user", content: "Cześć" }],
    128,
    { fetchFn, sleepFn: async () => undefined, breaker: new CircuitBreaker() },
  );
  assert.equal(calls, 2);
  assert.equal(result.content, "Odpowiedź");
  assert.equal(result.promptTokens, 10);
  assert.equal(result.completionTokens, 5);
});

test("client: client errors are not retried", async () => {
  let calls = 0;
  const fetchFn = (async () => {
    calls += 1;
    return new Response("bad request", { status: 400 });
  }) as typeof fetch;
  await assert.rejects(
    chatCompletion(TEST_CONFIG, "acme/model", [{ role: "user", content: "x" }], 128, {
      fetchFn,
      sleepFn: async () => undefined,
      breaker: new CircuitBreaker(),
    }),
    /400/,
  );
  assert.equal(calls, 1);
});

test("audit F-01: sensitivity floor cannot be lowered by a client label", () => {
  assert.equal(effectiveSensitivity("public", "confidential-financial"), "confidential-financial");
  assert.equal(effectiveSensitivity("internal", "confidential-financial"), "confidential-financial");
  assert.equal(effectiveSensitivity("confidential-financial", "internal"), "confidential-financial");
  assert.equal(effectiveSensitivity("internal", "public"), "internal");
});

test("F-02 allowlist parsing fails closed and approval is per class", () => {
  const allowlist = parseModelPolicyAllowlist(
    "openrouter:vendor/model=internal;groq:llama=confidential-financial+internal;" +
      "garbage;openrouter:vendor/other=everything;mistral:=internal",
  );
  assert.deepEqual(allowlist.get("openrouter:vendor/model"), ["internal"]);
  assert.deepEqual(allowlist.get("groq:llama"), [
    "confidential-financial",
    "internal",
  ]);
  assert.equal(allowlist.size, 2); // malformed entries dropped
  assert.equal(parseModelPolicyAllowlist(undefined).size, 0);
  assert.equal(parseModelPolicyAllowlist("").size, 0);

  const internalOnly = model({ approvedSensitivities: ["internal"] });
  assert.equal(modelApprovedFor(internalOnly, "internal"), true);
  assert.equal(modelApprovedFor(internalOnly, "public"), true);
  assert.equal(modelApprovedFor(internalOnly, "confidential-financial"), false);
  const confidential = model({
    approvedSensitivities: ["confidential-financial"],
  });
  assert.equal(modelApprovedFor(confidential, "internal"), true);
  assert.equal(
    modelApprovedFor(
      model({ isFree: true, approvedSensitivities: ["confidential-financial"] }),
      "confidential-financial",
    ),
    false,
  );
});

test("F-02 legacy provider-wide approval grants nothing", () => {
  const configs = providerConfigs({
    OPENROUTER_API_KEY: "test-key",
    AI_DATA_POLICY_APPROVED_PROVIDERS: "openrouter,mistral",
  } as NodeJS.ProcessEnv);
  const openrouter = configs.find((config) => config.id === "openrouter");
  assert.equal(openrouter?.dataPolicyApproved, false);
  assert.equal(openrouter?.legacyProviderApprovalIgnored, true);
  assert.equal(openrouter?.modelPolicy.size, 0);

  const approved = providerConfigs({
    OPENROUTER_API_KEY: "test-key",
    AI_DATA_POLICY_APPROVED_MODELS:
      "openrouter:vendor/model=confidential-financial",
  } as NodeJS.ProcessEnv);
  const withModel = approved.find((config) => config.id === "openrouter");
  assert.equal(withModel?.dataPolicyApproved, true);
  assert.equal(withModel?.legacyProviderApprovalIgnored, false);
});

import { API_SCOPES, WEBHOOK_EVENTS } from "../../domain/publicApi.ts";
import { API_VERSION, PUBLIC_ROUTES } from "./routes.ts";

/** OpenAPI 3.1 document generated from PUBLIC_ROUTES (single source). */
export function buildOpenApiSpec(baseUrl = ""): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of PUBLIC_ROUTES) {
    const parameters: Record<string, unknown>[] = [];
    if (route.method === "get" && (route.path.endsWith("/documents") || route.path.endsWith("/invoices") || route.path.endsWith("/findings"))) {
      parameters.push(
        { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 50 } },
        { name: "cursor", in: "query", schema: { type: "string" }, description: "Opaque cursor from nextCursor." },
      );
    }
    if (route.path === "/api/v1/reports/summary") {
      parameters.push(
        { name: "from", in: "query", schema: { type: "string", format: "date" } },
        { name: "to", in: "query", schema: { type: "string", format: "date" } },
      );
    }
    if (route.method === "get") {
      parameters.push({
        name: "If-None-Match",
        in: "header",
        schema: { type: "string" },
        description: "ETag from a previous response; 304 when unchanged.",
      });
    }
    const operation: Record<string, unknown> = {
      operationId: route.operationId,
      summary: route.summaryEn,
      "x-summary-pl": route.summaryPl,
      "x-required-scope": route.scope,
      security: [{ apiKey: [route.scope] }],
      parameters,
      responses: {
        "200": { description: "OK", content: { "application/json": { schema: { type: "object" } } } },
        "304": { description: "Not modified (ETag match)" },
        "400": { $ref: "#/components/responses/Error" },
        "401": { $ref: "#/components/responses/Error" },
        "403": { $ref: "#/components/responses/Error" },
        "404": { $ref: "#/components/responses/Error" },
        "409": { $ref: "#/components/responses/Error" },
        "429": { $ref: "#/components/responses/Error" },
      },
    };
    if (route.method === "post") {
      operation.parameters = [
        {
          name: "Idempotency-Key",
          in: "header",
          required: false,
          schema: { type: "string", minLength: 8, maxLength: 200 },
          description: "Same key + same payload replays the first response; different payload returns 409.",
        },
      ];
      operation.requestBody =
        route.path === "/api/v1/documents"
          ? {
              required: true,
              content: {
                "multipart/form-data": {
                  schema: {
                    type: "object",
                    required: ["file"],
                    properties: { file: { type: "string", format: "binary" } },
                  },
                },
              },
            }
          : {
              required: true,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/InvoiceDraftInput" },
                },
              },
            };
      (operation.responses as Record<string, unknown>)["201"] = {
        description: "Created",
        content: { "application/json": { schema: { type: "object" } } },
      };
    }
    paths[route.path] = { ...(paths[route.path] ?? {}), [route.method]: operation };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "SALDO Public API",
      version: API_VERSION,
      description:
        "Wersjonowane API publiczne SALDO. Uwierzytelnianie kluczem API (Bearer saldo_live_…) z zakresami; obszary wrażliwe (kadry/płace, billing, autonomia) są niedostępne dla kluczy w v1. / Versioned SALDO public API. API-key auth with scopes; sensitive areas (payroll, billing, autonomy) are not available to keys in v1.",
      contact: { name: "SALDO developers", url: `${baseUrl}/developers` },
    },
    servers: [{ url: baseUrl || "/" }],
    paths,
    components: {
      securitySchemes: {
        apiKey: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "saldo_live_<prefix>_<secret>",
          description: `Scopes: ${API_SCOPES.join(", ")}`,
        },
      },
      responses: {
        Error: {
          description: "Error: { error, code, locale }",
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/Error" } },
          },
        },
      },
      schemas: {
        Error: {
          type: "object",
          required: ["error", "code", "locale"],
          properties: {
            error: { type: "string" },
            code: { type: "string", example: "error.apiKeyScope" },
            locale: { type: "string", enum: ["pl-PL", "en-GB"] },
          },
        },
        InvoiceDraftInput: {
          type: "object",
          required: ["buyerName", "lines"],
          properties: {
            buyerName: { type: "string" },
            buyerNip: { type: ["string", "null"] },
            issueDate: { type: "string", format: "date" },
            saleDate: { type: "string", format: "date" },
            dueDate: { type: ["string", "null"], format: "date" },
            currency: { type: "string", enum: ["PLN", "EUR", "USD"], default: "PLN" },
            lines: {
              type: "array",
              minItems: 1,
              items: {
                type: "object",
                required: ["name", "quantity", "unitNetMinor", "vatRateBps"],
                properties: {
                  name: { type: "string" },
                  quantity: { type: "number" },
                  unitNetMinor: { type: "integer", description: "Net unit price in minor units (grosze/cents)." },
                  vatRateBps: { type: "integer", description: "VAT rate in basis points (2300 = 23%)." },
                },
              },
            },
          },
        },
        WebhookEvent: {
          type: "object",
          required: ["id", "type", "createdAt", "organizationId", "data"],
          properties: {
            id: { type: "string", format: "uuid" },
            type: { type: "string", enum: [...WEBHOOK_EVENTS, "ping"] },
            createdAt: { type: "string", format: "date-time" },
            organizationId: { type: "string", format: "uuid" },
            data: { type: "object" },
          },
          description:
            "Delivered POST with saldo-signature: t=<unix>,v1=<HMAC-SHA256 hex of `${t}.${body}`>.",
        },
      },
    },
    "x-webhook-events": [...WEBHOOK_EVENTS],
    "x-versioning-policy":
      "v1 is stable; breaking changes ship as /api/v2 with at least 6 months of v1 overlap and Deprecation/Sunset headers before removal.",
  };
}

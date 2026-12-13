import type { ApiScope } from "../../domain/publicApi.ts";

/**
 * Single source of truth for the public v1 surface: the OpenAPI spec is
 * generated from these definitions and a test asserts every definition
 * has a real Next.js route file (and vice versa for /api/v1).
 */
export interface PublicRoute {
  readonly method: "get" | "post";
  readonly path: string;
  readonly scope: ApiScope;
  readonly summaryPl: string;
  readonly summaryEn: string;
  readonly operationId: string;
}

export const PUBLIC_ROUTES: readonly PublicRoute[] = [
  { method: "get", path: "/api/v1/twin", scope: "twin:read", operationId: "getTwin", summaryPl: "Digital Twin organizacji", summaryEn: "Organization Digital Twin" },
  { method: "get", path: "/api/v1/documents", scope: "documents:read", operationId: "listDocuments", summaryPl: "Lista dokumentów (paginacja kursorowa)", summaryEn: "List documents (cursor pagination)" },
  { method: "post", path: "/api/v1/documents", scope: "documents:write", operationId: "uploadDocument", summaryPl: "Wgranie dokumentu (multipart, Idempotency-Key)", summaryEn: "Upload a document (multipart, Idempotency-Key)" },
  { method: "get", path: "/api/v1/invoices", scope: "invoices:read", operationId: "listInvoices", summaryPl: "Lista faktur sprzedażowych", summaryEn: "List sales invoices" },
  { method: "post", path: "/api/v1/invoices", scope: "invoices:write", operationId: "createInvoiceDraft", summaryPl: "Utworzenie szkicu faktury (Idempotency-Key)", summaryEn: "Create an invoice draft (Idempotency-Key)" },
  { method: "get", path: "/api/v1/reports/summary", scope: "reports:read", operationId: "getReportSummary", summaryPl: "Raport finansowy za okres", summaryEn: "Financial report for a period" },
  { method: "get", path: "/api/v1/agents/findings", scope: "agents:read", operationId: "listFindings", summaryPl: "Ustalenia agentów", summaryEn: "Agent findings" },
  { method: "get", path: "/api/v1/accounting/summary", scope: "accounting:read", operationId: "getAccountingSummary", summaryPl: "Zestawienie obrotów i sald (odczyt)", summaryEn: "Trial balance (read-only)" },
  { method: "get", path: "/api/v1/integrations/status", scope: "integrations:read", operationId: "getIntegrationsStatus", summaryPl: "Status integracji (KSeF, bank, AI, SMTP)", summaryEn: "Integration status (KSeF, bank, AI, SMTP)" },
];

export const API_VERSION = "1.0.0";

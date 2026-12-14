/**
 * Optional Mistral OCR adapter (official POST /v1/ocr returning
 * pages[].markdown; verified against docs.mistral.ai 2026-12-12).
 *
 * Document content is confidential-financial data: the adapter runs only
 * when the operator approved the exact OCR model for that class
 * (AI_DATA_POLICY_APPROVED_MODELS contains
 * "mistral:<model>=confidential-financial"; audit F-02 — provider-wide
 * approval no longer exists). Without key or approval it returns null
 * and the document waits in the review queue with an explicit reason.
 */
import {
  approvedSensitivitiesFor,
  modelApprovedFor,
  parseModelPolicyAllowlist,
} from "../../domain/ai.ts";

export class OcrProviderError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function ocrModel(): string {
  return process.env.MISTRAL_OCR_MODEL ?? "mistral-ocr-latest";
}

function mistralOcrApproved(): boolean {
  const allowlist = parseModelPolicyAllowlist(
    process.env.AI_DATA_POLICY_APPROVED_MODELS,
  );
  return modelApprovedFor(
    {
      isFree: false,
      approvedSensitivities: approvedSensitivitiesFor(
        allowlist,
        "mistral",
        ocrModel().toLowerCase(),
      ),
    },
    "confidential-financial",
  );
}

export function mistralOcrConfigured(): boolean {
  return Boolean(process.env.MISTRAL_API_KEY) && mistralOcrApproved();
}

export async function mistralOcrText(
  bytes: Uint8Array,
  mimeType: string,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  const apiKey = process.env.MISTRAL_API_KEY;
  if (!apiKey || !mistralOcrApproved()) return null;
  const model = ocrModel();
  const baseUrl = process.env.MISTRAL_OCR_BASE_URL ?? "https://api.eu.mistral.ai/v1";
  const dataUrl = `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}`;
  const isImage = mimeType.startsWith("image/");
  const response = await fetchFn(`${baseUrl}/ocr`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      document: isImage
        ? { type: "image_url", image_url: dataUrl }
        : { type: "document_url", document_url: dataUrl },
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    throw new OcrProviderError(
      `Mistral OCR zwrócił błąd ${response.status}. Dokument czeka na ponowną próbę.`,
      502,
    );
  }
  const payload = (await response.json()) as {
    pages?: { markdown?: string }[];
  };
  const text = (payload.pages ?? [])
    .map((page) => page.markdown ?? "")
    .join("\n")
    .trim();
  return text || null;
}

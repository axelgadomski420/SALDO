import { MAX_JSON_BODY_BYTES } from "./security/rateLimit.ts";

/**
 * Read a JSON object body with a hard size cap and Content-Type check.
 * Middleware already rejects oversized/wrong-type writes with 413/415;
 * this is defence in depth for chunked bodies without Content-Length.
 * Returns null for absent, oversized, wrong-type or malformed bodies —
 * callers answer their usual Polish 400.
 */
export async function readJsonBody(
  request: Request,
  maxBytes = MAX_JSON_BODY_BYTES,
): Promise<Record<string, unknown> | null> {
  const contentType = request.headers.get("content-type") ?? "";
  const contentLength = request.headers.get("content-length");
  if (
    contentType &&
    !contentType.toLowerCase().startsWith("application/json")
  ) {
    return null;
  }
  if (contentLength !== null && Number(contentLength) > maxBytes) return null;
  try {
    const reader = request.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    if (total === 0) return null;
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    const body: unknown = JSON.parse(new TextDecoder().decode(merged));
    if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
    return body as Record<string, unknown>;
  } catch {
    return null;
  }
}


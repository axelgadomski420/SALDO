import { verifyCronSecret } from "@/domain/briefing";
import { getPool } from "@/server/db";
import { jsonError } from "@/server/http";
import { collectMetrics } from "@/server/monitoring/service";
import { withApiErrors } from "@/server/apiErrors";

export const dynamic = "force-dynamic";

/**
 * Prometheus metrics (P0-7). Protected by METRICS_TOKEN (Bearer):
 * without the token configured the endpoint answers 503, with a wrong
 * token 401 — operational data is never public by default.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const auth = request.headers.get("authorization") ?? "";
  const provided = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  const verdict = verifyCronSecret(provided, process.env.METRICS_TOKEN);
  if (verdict === "not-configured") {
    return await jsonError(
      503,
      "Metryki nie są skonfigurowane (brak METRICS_TOKEN).",
    );
  }
  if (verdict === "mismatch") {
    return await jsonError(401, "Nieprawidłowy token metryk.");
  }
  const body = await collectMetrics(getPool());
  return new Response(body, {
    headers: {
      "content-type": "text/plain; version=0.0.4; charset=utf-8",
      "cache-control": "no-store",
    },
  });
});

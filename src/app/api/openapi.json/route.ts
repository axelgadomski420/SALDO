import { NextResponse } from "next/server";
import { buildOpenApiSpec } from "@/server/publicApi/openapi";

/** Public OpenAPI 3.1 specification of the v1 API. */
export async function GET(request: Request) {
  const base = new URL(request.url).origin;
  return NextResponse.json(buildOpenApiSpec(base), {
    headers: { "cache-control": "public, max-age=300" },
  });
}

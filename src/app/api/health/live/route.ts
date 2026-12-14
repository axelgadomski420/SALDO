import { NextResponse } from "next/server";
import { localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const dynamic = "force-dynamic";

/** Liveness only: the process serves HTTP. No database check. */
export const GET = withApiErrors(async function GET() {
  return NextResponse.json(await localizePayload({ service: "saldo", status: "ok" }));
});

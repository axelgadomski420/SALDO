import { NextResponse } from "next/server";
import { localizePayload } from "@/server/http";

export const dynamic = "force-dynamic";

/** Liveness only: the process serves HTTP. No database check. */
export async function GET() {
  return NextResponse.json(await localizePayload({ service: "saldo", status: "ok" }));
}

import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** Liveness only: the process serves HTTP. No database check. */
export function GET() {
  return NextResponse.json({ service: "saldo", status: "ok" });
}

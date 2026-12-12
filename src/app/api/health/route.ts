import { NextResponse } from "next/server";

export function GET() {
  return NextResponse.json({
    service: "saldo",
    stage: "foundation",
    status: "ok",
  });
}

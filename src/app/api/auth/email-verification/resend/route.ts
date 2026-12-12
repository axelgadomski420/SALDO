import { NextResponse } from "next/server";
import { sendEmailVerification } from "@/server/auth/account";
import { requireUser } from "@/server/auth/http";
import { jsonError } from "@/server/http";

export async function POST(request: Request) {
  const ctx = await requireUser();
  if (!ctx.ok) return ctx.response;
  if (ctx.user.emailVerified) {
    return NextResponse.json({ ok: true, deliveryStatus: "already_verified" });
  }
  const delivery = await sendEmailVerification(ctx.pool, ctx.user, request);
  if (delivery.status === "not_configured") {
    return jsonError(503, "Wysyłka email nie jest skonfigurowana (brak SMTP). Link weryfikacyjny nie został wysłany.", { deliveryStatus: delivery.status });
  }
  if (delivery.status === "failed") {
    return jsonError(502, "Nie udało się wysłać emaila weryfikacyjnego. Spróbuj ponownie.", { deliveryStatus: delivery.status });
  }
  return NextResponse.json({ ok: true, deliveryStatus: delivery.status });
}

import { NextResponse } from "next/server";
import { sendEmailVerification } from "@/server/auth/account";
import { requireUser } from "@/server/auth/http";
import { jsonError, localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const POST = withApiErrors(async function POST(request: Request) {
  const ctx = await requireUser();
  if (!ctx.ok) return ctx.response;
  if (ctx.user.emailVerified) {
    return NextResponse.json(await localizePayload({ ok: true, deliveryStatus: "already_verified" }));
  }
  const delivery = await sendEmailVerification(ctx.pool, ctx.user, request);
  if (delivery.status === "not_configured") {
    return await jsonError(503, "Wysyłka email nie jest skonfigurowana (brak SMTP). Link weryfikacyjny nie został wysłany.", { deliveryStatus: delivery.status });
  }
  if (delivery.status === "failed") {
    return await jsonError(502, "Nie udało się wysłać emaila weryfikacyjnego. Spróbuj ponownie.", { deliveryStatus: delivery.status });
  }
  return NextResponse.json(await localizePayload({ ok: true, deliveryStatus: delivery.status }));
});

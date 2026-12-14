import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { localizePayload } from "@/server/http";
import {
  createDonation,
  donationsAnnualSummary,
  listDonations,
} from "@/server/ngo/service";
import { withApiErrors } from "@/server/apiErrors";

export const GET = withApiErrors(async function GET(request: Request) {
  const guard = await ngoGuard(request, "ngo:read");
  if (!guard.ok) return guard.response;
  const yearParam = new URL(request.url).searchParams.get("year");
  try {
    const donations = await listDonations(guard.pool, guard.organizationId);
    const year = yearParam ? Number(yearParam) : new Date().getFullYear();
    const annual = Number.isSafeInteger(year)
      ? await donationsAnnualSummary(guard.pool, guard.organizationId, year)
      : null;
    return NextResponse.json(await localizePayload({ donations, annual }));
  } catch (error) {
    return await ngoErrorResponse(error);
  }
});

export const POST = withApiErrors(async function POST(request: Request) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  const body = await readJsonBody(request);
  if (!body) {
    return NextResponse.json(await localizePayload({ error: "Nieprawidłowe dane JSON." }), { status: 400 });
  }
  try {
    const donation = await createDonation(
      guard.pool,
      guard.organizationId,
      guard.userId,
      body,
    );
    return NextResponse.json(await localizePayload({ donation }), { status: 201 });
  } catch (error) {
    return await ngoErrorResponse(error);
  }
});

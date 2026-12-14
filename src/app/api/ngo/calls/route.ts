import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

/** Manually added grant calls with a real regulation; SALDO never invents calls. */
export const GET = withApiErrors(async function GET(request: Request) {
  const guard = await ngoGuard(request, "ngo:read");
  if (!guard.ok) return guard.response;
  const { rows } = await guard.pool.query(
    `select id, title, grantor, deadline::text as deadline, status,
            eligibility_notes, regulation_url, max_amount_minor, created_at
       from grant_calls where organization_id = $1 order by deadline`,
    [guard.organizationId],
  );
  return NextResponse.json(await localizePayload({ calls: rows }));
});

export const POST = withApiErrors(async function POST(request: Request) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  const body = await readJsonBody(request);
  if (!body) return NextResponse.json(await localizePayload({ error: "Nieprawidłowe dane JSON." }), { status: 400 });
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const grantor = typeof body.grantor === "string" ? body.grantor.trim() : "";
  const deadline = typeof body.deadline === "string" ? body.deadline : "";
  const regulationUrl = typeof body.regulationUrl === "string" ? body.regulationUrl.trim() : "";
  if (!title || !grantor || !/^\d{4}-\d{2}-\d{2}$/.test(deadline) || !regulationUrl.startsWith("https://")) {
    return NextResponse.json(await localizePayload({
      error: "Nabór wymaga tytułu, grantodawcy, terminu i linku https do regulaminu. SALDO nie wymyśla konkursów.",
    }), { status: 422 });
  }
  try {
    const { rows } = await guard.pool.query(
      `insert into grant_calls
         (organization_id, title, grantor, deadline, eligibility_notes,
          regulation_url, max_amount_minor, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       returning id, title, grantor, deadline::text as deadline, status`,
      [guard.organizationId, title, grantor, deadline,
       typeof body.eligibilityNotes === "string" ? body.eligibilityNotes : null,
       regulationUrl,
       typeof body.maxAmountMinor === "number" ? Math.trunc(body.maxAmountMinor) : null,
       guard.userId],
    );
    return NextResponse.json(await localizePayload({ call: rows[0] }), { status: 201 });
  } catch (error) {
    return await ngoErrorResponse(error);
  }
});

import { NextResponse } from "next/server";
import { localizePayload } from "@/server/http";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { GrantsError } from "@/server/grants/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Candidate promotion: a feed item becomes a monitored call only after
 * a human — having read the regulation — supplies the grantor, the
 * real deadline and the regulation link. SALDO never guesses them.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  const body = await readJsonBody(request);
  if (!body) {
    return NextResponse.json(
      await localizePayload({ error: "Nieprawidłowe dane JSON." }),
      { status: 400 },
    );
  }
  const candidateId = typeof body.candidateId === "string" ? body.candidateId : "";
  const action = body.action === "dismiss" ? "dismiss" : "promote";
  if (!candidateId) {
    return NextResponse.json(
      await localizePayload({ error: "Brak kandydatury." }),
      { status: 422 },
    );
  }
  try {
    const { rows } = await guard.pool.query(
      `select id, title, link, status from grant_feed_candidates
        where organization_id = $1 and id = $2`,
      [guard.organizationId, candidateId],
    );
    const candidate = rows[0] as
      | { id: string; title: string; link: string; status: string }
      | undefined;
    if (!candidate) throw new GrantsError(404, "Nie znaleziono kandydatury.");
    if (candidate.status !== "new") {
      throw new GrantsError(409, "Kandydatura została już rozpatrzona.");
    }
    if (action === "dismiss") {
      await guard.pool.query(
        `update grant_feed_candidates set status = 'dismissed'
          where organization_id = $1 and id = $2`,
        [guard.organizationId, candidateId],
      );
      return NextResponse.json(await localizePayload({ dismissed: true }));
    }
    const grantor = typeof body.grantor === "string" ? body.grantor.trim() : "";
    const deadline = typeof body.deadline === "string" ? body.deadline : "";
    const regulationUrl = typeof body.regulationUrl === "string"
      ? body.regulationUrl.trim()
      : candidate.link;
    if (!grantor || !/^\d{4}-\d{2}-\d{2}$/.test(deadline) || !regulationUrl.startsWith("https://")) {
      return NextResponse.json(
        await localizePayload({
          error: "Promocja wymaga grantodawcy, prawdziwego terminu z regulaminu i linku https do regulaminu. SALDO nie zgaduje terminów z feeda.",
        }),
        { status: 422 },
      );
    }
    const strings = (value: unknown): string[] =>
      Array.isArray(value)
        ? value.filter((v): v is string => typeof v === "string").slice(0, 20)
        : [];
    const created = await guard.pool.query(
      `insert into grant_calls
         (organization_id, title, grantor, deadline, status, regulation_url,
          max_amount_minor, source, source_id, external_ref, fetched_at,
          target_groups, regions, industries, submission_url, created_by)
       values ($1,$2,$3,$4,'open',$5,$6,'rss',$7,$8, now(),$9,$10,$11,$12,$13)
       returning id`,
      [guard.organizationId, candidate.title, grantor, deadline, regulationUrl,
       typeof body.maxAmountMinor === "number" ? Math.trunc(body.maxAmountMinor) : null,
       "feed", candidate.link,
       JSON.stringify(strings(body.targetGroups)),
       JSON.stringify(strings(body.regions)),
       JSON.stringify(strings(body.industries)),
       typeof body.submissionUrl === "string" ? body.submissionUrl : null,
       guard.userId],
    );
    const callId = (created.rows[0] as { id: string }).id;
    await guard.pool.query(
      `update grant_feed_candidates
          set status = 'promoted', promoted_call_id = $3
        where organization_id = $1 and id = $2`,
      [guard.organizationId, candidateId, callId],
    );
    return NextResponse.json(
      await localizePayload({ callId, promoted: true }),
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof GrantsError) return await ngoErrorResponse(error);
    throw error;
  }
});

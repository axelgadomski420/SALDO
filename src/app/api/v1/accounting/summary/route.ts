import { localDateInTimezone } from "@/domain/briefing";
import { AccountingError, loadRegisters } from "@/server/accounting/service";
import { v1Error, v1Guard, v1Json } from "@/server/publicApi/http";
import { PublicApiError } from "@/server/publicApi/service";
import { withApiErrors } from "@/server/apiErrors";

/** GET /api/v1/accounting/summary?period=YYYY-MM — trial balance. */
export const GET = withApiErrors(async function GET(request: Request) {
  const guard = await v1Guard(request, "accounting:read");
  if (!guard.ok) return guard.response;
  const period =
    new URL(request.url).searchParams.get("period") ??
    localDateInTimezone(new Date(), "Europe/Warsaw").slice(0, 7);
  try {
    const registers = await loadRegisters(guard.pool, guard.auth.organizationId, period);
    return v1Json(request, {
      period: registers.period,
      trialBalance: registers.trialBalance as unknown as Record<string, unknown>,
      periodResult: registers.periodResult as unknown as Record<string, unknown>,
      vatDifferenceMinor: registers.vatDifferenceMinor,
    });
  } catch (error) {
    if (error instanceof AccountingError) {
      return v1Error(request, new PublicApiError(400, error.message));
    }
    throw error;
  }
});

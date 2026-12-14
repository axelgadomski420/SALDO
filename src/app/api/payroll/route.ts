import { NextResponse } from "next/server";
import type { ContractKind } from "@/domain/payroll";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  PayrollError,
  addAbsence,
  approvePayrollRun,
  createContract,
  createEmployee,
  declarationData,
  generatePayrollRun,
  getPayrollRun,
  listContracts,
  listEmployees,
  markPayrollPaid,
  updateEmployeeStatus,
  updatePayrollSettings,
} from "@/server/payroll/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * HR & payroll. Employee data is sensitive: PESEL/IBAN are masked in every
 * response, reads are audited, access needs hr/payroll permissions.
 * GET ?organizationId=                      employees + contracts
 * GET ?organizationId=&period=YYYY-MM       payroll run
 * GET ?organizationId=&period=&payslip=<itemId>  payslip HTML (printable)
 * GET ?organizationId=&declaration=dra|pit-4r|pit-11&period=&format=csv|json
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const declaration = params.get("declaration");
  const guard = await guardOrganization(
    pool,
    organizationId,
    declaration ? "payroll:run" : "hr:read",
  );
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  try {
    if (declaration) {
      if (!["dra", "pit-4r", "pit-11"].includes(declaration)) {
        return await jsonError(422, "Nieznany rodzaj zestawienia deklaracyjnego.");
      }
      const data = await declarationData(
        pool, orgId, guard.user.id,
        declaration as "dra" | "pit-4r" | "pit-11",
        params.get("period") ?? "",
        params.get("revealPesel") === "1",
      );
      if (params.get("format") === "csv") {
        const headers = [...new Set(data.rows.flatMap((row) => Object.keys(row)))];
        const escape = (value: string | number | undefined) =>
          `"${String(value ?? "").replaceAll('"', '""')}"`;
        const csv = [
          headers.join(";"),
          ...data.rows.map((row) => headers.map((h) => escape(row[h])).join(";")),
        ].join("\n");
        return new Response(`\uFEFF${csv}\n`, {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="${declaration}-${data.period}.csv"`,
          },
        });
      }
      return NextResponse.json(await localizePayload({ declaration: data }));
    }
    const period = params.get("period");
    if (period) {
      const run = await getPayrollRun(pool, orgId, guard.user.id, period);
      const payslipId = params.get("payslip");
      if (payslipId) {
        const item = run?.items.find((i) => i.id === payslipId);
        if (!run || !item) return await jsonError(404, "Nie znaleziono paska płac.");
        return new Response(payslipHtml(run.period, run.paymentDate, item), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return NextResponse.json(await localizePayload({ run }));
    }
    const [employees, contracts] = await Promise.all([
      listEmployees(pool, orgId, guard.user.id),
      listContracts(pool, orgId, guard.user.id),
    ]);
    return NextResponse.json(await localizePayload({ employees, contracts }));
  } catch (error) {
    if (error instanceof PayrollError) return await jsonError(error.status, error.message);
    throw error;
  }
});

const num = (body: Record<string, unknown>, field: string): number =>
  typeof body[field] === "number" && Number.isFinite(body[field])
    ? Math.round(body[field] as number)
    : 0;
const optNum = (body: Record<string, unknown>, field: string): number | undefined =>
  typeof body[field] === "number" && Number.isFinite(body[field])
    ? Math.round(body[field] as number)
    : undefined;
const str = (body: Record<string, unknown>, field: string): string =>
  typeof body[field] === "string" ? (body[field] as string) : "";
const optStr = (body: Record<string, unknown>, field: string): string | null =>
  typeof body[field] === "string" && body[field] ? (body[field] as string) : null;

const RUN_ACTIONS = new Set(["generate-run", "approve-run", "mark-paid"]);

/** Actions: create-employee | employee-status | create-contract |
 *  add-absence | settings | generate-run | approve-run | mark-paid. */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const action = str(body, "action");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    RUN_ACTIONS.has(action) ? "payroll:run" : "hr:manage",
  );
  if (!guard.ok) return guard.response;
  const organizationId = body.organizationId as string;
  const userId = guard.user.id;
  try {
    switch (action) {
      case "create-employee": {
        const employee = await createEmployee(pool, organizationId, userId, {
          firstName: str(body, "firstName"),
          lastName: str(body, "lastName"),
          pesel: str(body, "pesel"),
          address: optStr(body, "address"),
          email: optStr(body, "email"),
          iban: optStr(body, "iban"),
        });
        return NextResponse.json(await localizePayload({ employee }), { status: 201 });
      }
      case "employee-status": {
        const employee = await updateEmployeeStatus(
          pool, organizationId, userId, str(body, "employeeId"),
          str(body, "status") === "inactive" ? "inactive" : "active",
        );
        return NextResponse.json(await localizePayload({ employee }));
      }
      case "create-contract": {
        const contract = await createContract(pool, organizationId, userId, {
          employeeId: str(body, "employeeId"),
          kind: str(body, "kind") as ContractKind,
          position: optStr(body, "position"),
          fteBps: optNum(body, "fteBps"),
          grossMinor: num(body, "grossMinor"),
          startDate: str(body, "startDate"),
          endDate: optStr(body, "endDate"),
          pit2ReductionMinor: optNum(body, "pit2ReductionMinor"),
          kupKind: optStr(body, "kupKind") ?? undefined,
          youthExemption: body.youthExemption === true,
          studentUnder26: body.studentUnder26 === true,
          otherTitleMinimum: body.otherTitleMinimum === true,
          voluntarySickness: body.voluntarySickness === true,
          creativeKup50: body.creativeKup50 === true,
          ppkEmployeeBps: optNum(body, "ppkEmployeeBps"),
          ppkEmployerBps: optNum(body, "ppkEmployerBps"),
          fundsExempt: body.fundsExempt === true,
        });
        return NextResponse.json(await localizePayload({ contract }), { status: 201 });
      }
      case "add-absence": {
        const absence = await addAbsence(pool, organizationId, userId, {
          employeeId: str(body, "employeeId"),
          contractId: optStr(body, "contractId"),
          kind: str(body, "kind"),
          startDate: str(body, "startDate"),
          endDate: str(body, "endDate"),
          days: num(body, "days"),
          note: optStr(body, "note"),
        });
        return NextResponse.json(await localizePayload({ absence }), { status: 201 });
      }
      case "settings": {
        await updatePayrollSettings(pool, organizationId, userId, {
          accidentRateBps: num(body, "accidentRateBps"),
          paymentDay: num(body, "paymentDay") || 10,
        });
        return NextResponse.json(await localizePayload({ ok: true }));
      }
      case "generate-run": {
        const adjustments = Array.isArray(body.adjustments)
          ? (body.adjustments as Record<string, unknown>[]).map((a) => ({
              contractId: str(a, "contractId"),
              grossMinor: optNum(a, "grossMinor"),
              bonusMinor: optNum(a, "bonusMinor"),
              deductionsMinor: optNum(a, "deductionsMinor"),
            }))
          : [];
        const run = await generatePayrollRun(
          pool, organizationId, userId, str(body, "period"), adjustments);
        return NextResponse.json(await localizePayload({ run }), { status: 201 });
      }
      case "approve-run": {
        const run = await approvePayrollRun(pool, organizationId, userId, str(body, "period"));
        return NextResponse.json(await localizePayload({ run }));
      }
      case "mark-paid": {
        const run = await markPayrollPaid(pool, organizationId, userId, str(body, "period"));
        return NextResponse.json(await localizePayload({ run }));
      }
      default:
        return await jsonError(422, "Nieznana akcja kadr i płac.");
    }
  } catch (error) {
    if (error instanceof PayrollError) return await jsonError(error.status, error.message);
    throw error;
  }
});

function pln(minor: number): string {
  return `${(minor / 100).toFixed(2).replace(".", ",")} zł`;
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function payslipHtml(
  period: string,
  paymentDate: string,
  item: { employeeName: string; contractKind: string; result: import("@/domain/payroll").PayrollResult },
): string {
  const r = item.result;
  const row = (label: string, minor: number) =>
    `<tr><td>${label}</td><td style="text-align:right">${pln(minor)}</td></tr>`;
  return `<!doctype html><html lang="pl"><head><meta charset="utf-8">
<title>Pasek płac ${period}</title>
<style>body{font-family:system-ui,sans-serif;max-width:640px;margin:40px auto;color:#111}
table{width:100%;border-collapse:collapse}td{padding:6px 4px;border-bottom:1px solid #ddd}
.total{font-weight:700;font-size:1.15em}@media print{button{display:none}}</style></head>
<body><h1>Pasek płac — ${period}</h1>
<p><strong>${escapeHtml(item.employeeName)}</strong> · umowa: ${escapeHtml(item.contractKind)} ·
data wypłaty: ${paymentDate}</p>
<table>
${row("Wynagrodzenie brutto", r.grossMinor)}
${r.sickPayMinor ? row("w tym wynagrodzenie chorobowe", r.sickPayMinor) : ""}
${row("Składka emerytalna (pracownik)", -r.employee.pensionMinor)}
${row("Składka rentowa (pracownik)", -r.employee.disabilityMinor)}
${row("Składka chorobowa", -r.employee.sicknessMinor)}
${row("Składka zdrowotna", -r.employee.healthMinor)}
${row("Koszty uzyskania przychodu", r.kupMinor)}
${row("Podstawa opodatkowania", r.taxableBaseMinor)}
${row("Zaliczka na podatek PIT", -r.pitAdvanceMinor)}
${r.employee.ppkMinor ? row("Wpłata PPK (pracownik)", -r.employee.ppkMinor) : ""}
${r.deductionsMinor ? row("Inne potrącenia", -r.deductionsMinor) : ""}
<tr class="total"><td>Do wypłaty (netto)</td><td style="text-align:right">${pln(r.netMinor)}</td></tr>
${row("Całkowity koszt pracodawcy", r.employerCostMinor)}
</table>
<p style="color:#555;font-size:.85em">Pasek wygenerowany przez SALDO. Obliczenia deterministyczne
wg parametrów ZUS/PIT na rok ${r.year}; model nieobecności uproszczony — szczegóły w dokumentacji płac.</p>
<button onclick="window.print()">Drukuj / zapisz PDF</button>
</body></html>`;
}

import { createHmac } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  calculatePayroll,
  canonicalPolishIban,
  isValidPesel,
  isValidPolishIban,
  maskIban,
  maskPesel,
  normalizePesel,
  payrollParams,
  payrollPostingLines,
  peselBirthDate,
  type ContractKind,
  type PayrollResult,
} from "@/domain/payroll";
import { appendAudit } from "@/server/audit";
import { verifyPayrollTotals } from "@/domain/redteam";
import { assertVerified, recordVerification } from "@/server/redteam/service";
import { decryptSecret, encryptSecret, secretBoxKey } from "@/server/secretBox";

/**
 * SALDO PAYROLL service. Employee personal data is sensitive:
 * PESEL/IBAN exist only as AES-256-GCM ciphertext (HR_SECRET_KEY, falling
 * back to AUTH_SECRET_KEY), API responses carry masks only, and every
 * read of employee data writes an audit event. Plaintext PESEL leaves
 * the service solely in an explicit declaration export (audited).
 */

export class PayrollError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function hrKey(): Buffer {
  const value = process.env.HR_SECRET_KEY ?? process.env.AUTH_SECRET_KEY;
  return secretBoxKey(
    process.env.HR_SECRET_KEY ? "HR_SECRET_KEY" : "AUTH_SECRET_KEY",
    value,
    "Szyfrowanie danych pracowniczych nie jest skonfigurowane (brak HR_SECRET_KEY/AUTH_SECRET_KEY). SALDO nie przechowuje PESEL ani IBAN w postaci jawnej.",
  );
}

function peselHash(pesel: string): string {
  return createHmac("sha256", hrKey()).update(`pesel:${pesel}`).digest("hex");
}

async function audit(
  client: PoolClient,
  organizationId: string,
  userId: string,
  action: string,
  subject: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  await appendAudit(client, {
    organizationId,
    actor: `user:${userId}`,
    action,
    subject,
    details: Object.fromEntries(
      Object.entries(details).map(([k, v]) => [k, String(v)]),
    ),
    occurredAt: new Date().toISOString(),
  });
}

async function withTx<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ------------------------------ employees ------------------------------ */

export interface EmployeeView {
  readonly id: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly peselMasked: string;
  readonly birthDate: string | null;
  readonly address: string | null;
  readonly email: string | null;
  readonly ibanMasked: string | null;
  readonly status: string;
}

function mapEmployee(row: Record<string, unknown>): EmployeeView {
  return {
    id: row.id as string,
    firstName: row.first_name as string,
    lastName: row.last_name as string,
    peselMasked: row.pesel_masked as string,
    birthDate: row.birth_date ? String(row.birth_date).slice(0, 10) : null,
    address: (row.address as string | null) ?? null,
    email: (row.email as string | null) ?? null,
    ibanMasked: (row.iban_masked as string | null) ?? null,
    status: row.status as string,
  };
}

const EMPLOYEE_COLS =
  "id, first_name, last_name, pesel_masked, birth_date::text as birth_date, address, email, iban_masked, status";

export async function listEmployees(
  pool: Pool,
  organizationId: string,
  userId: string,
): Promise<EmployeeView[]> {
  return withTx(pool, async (client) => {
    const { rows } = await client.query(
      `select ${EMPLOYEE_COLS} from employees
        where organization_id = $1 order by last_name, first_name`,
      [organizationId],
    );
    await audit(client, organizationId, userId, "payroll.employees.read", "employees", {
      count: rows.length,
    });
    return (rows as Record<string, unknown>[]).map(mapEmployee);
  });
}

export interface EmployeeInput {
  readonly firstName: string;
  readonly lastName: string;
  readonly pesel: string;
  readonly address?: string | null;
  readonly email?: string | null;
  readonly iban?: string | null;
}

export async function createEmployee(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: EmployeeInput,
): Promise<EmployeeView> {
  const pesel = normalizePesel(input.pesel ?? "");
  if (!input.firstName?.trim() || !input.lastName?.trim()) {
    throw new PayrollError(422, "Imię i nazwisko pracownika są wymagane.");
  }
  if (!isValidPesel(pesel)) {
    throw new PayrollError(422, "PESEL jest nieprawidłowy (format lub cyfra kontrolna).");
  }
  let iban: string | null = null;
  if (input.iban?.trim()) {
    if (!isValidPolishIban(input.iban)) {
      throw new PayrollError(422, "Numer rachunku IBAN jest nieprawidłowy.");
    }
    iban = canonicalPolishIban(input.iban);
  }
  const key = hrKey();
  return withTx(pool, async (client) => {
    const existing = await client.query(
      "select id from employees where organization_id = $1 and pesel_hash = $2",
      [organizationId, peselHash(pesel)],
    );
    if (existing.rows.length > 0) {
      throw new PayrollError(409, "Pracownik o tym numerze PESEL już istnieje w organizacji.");
    }
    const { rows } = await client.query(
      `insert into employees
         (organization_id, first_name, last_name, pesel_encrypted, pesel_hash,
          pesel_masked, birth_date, address, email, iban_encrypted, iban_masked,
          created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       returning ${EMPLOYEE_COLS}`,
      [
        organizationId,
        input.firstName.trim(),
        input.lastName.trim(),
        encryptSecret(pesel, key),
        peselHash(pesel),
        maskPesel(pesel),
        peselBirthDate(pesel),
        input.address?.trim() || null,
        input.email?.trim() || null,
        iban ? encryptSecret(iban, key) : null,
        iban ? maskIban(iban) : null,
        userId,
      ],
    );
    const employee = mapEmployee(rows[0] as Record<string, unknown>);
    await audit(client, organizationId, userId, "payroll.employee.created",
      `employee:${employee.id}`, { peselMasked: employee.peselMasked });
    return employee;
  });
}

export async function updateEmployeeStatus(
  pool: Pool,
  organizationId: string,
  userId: string,
  employeeId: string,
  status: "active" | "inactive",
): Promise<EmployeeView> {
  return withTx(pool, async (client) => {
    const { rows } = await client.query(
      `update employees set status = $3, updated_at = now()
        where organization_id = $1 and id = $2
        returning ${EMPLOYEE_COLS}`,
      [organizationId, employeeId, status],
    );
    if (rows.length === 0) throw new PayrollError(404, "Nie znaleziono pracownika.");
    const employee = mapEmployee(rows[0] as Record<string, unknown>);
    await audit(client, organizationId, userId, "payroll.employee.status",
      `employee:${employee.id}`, { status });
    return employee;
  });
}

/* ------------------------------ contracts ------------------------------ */

export interface ContractView {
  readonly id: string;
  readonly employeeId: string;
  readonly employeeName: string;
  readonly kind: ContractKind;
  readonly position: string | null;
  readonly fteBps: number;
  readonly grossMinor: number;
  readonly startDate: string;
  readonly endDate: string | null;
  readonly pit2ReductionMinor: number;
  readonly kupKind: string;
  readonly youthExemption: boolean;
  readonly studentUnder26: boolean;
  readonly otherTitleMinimum: boolean;
  readonly voluntarySickness: boolean;
  readonly creativeKup50: boolean;
  readonly ppkEmployeeBps: number;
  readonly ppkEmployerBps: number;
  readonly status: string;
}

function mapContract(row: Record<string, unknown>): ContractView {
  return {
    id: row.id as string,
    employeeId: row.employee_id as string,
    employeeName: row.employee_name as string,
    kind: row.kind as ContractKind,
    position: (row.position as string | null) ?? null,
    fteBps: Number(row.fte_bps),
    grossMinor: Number(row.gross_minor),
    startDate: String(row.start_date).slice(0, 10),
    endDate: row.end_date ? String(row.end_date).slice(0, 10) : null,
    pit2ReductionMinor: Number(row.pit2_reduction_minor),
    kupKind: row.kup_kind as string,
    youthExemption: Boolean(row.youth_exemption),
    studentUnder26: Boolean(row.student_under26),
    otherTitleMinimum: Boolean(row.other_title_minimum),
    voluntarySickness: Boolean(row.voluntary_sickness),
    creativeKup50: Boolean(row.creative_kup50),
    ppkEmployeeBps: Number(row.ppk_employee_bps),
    ppkEmployerBps: Number(row.ppk_employer_bps),
    status: row.status as string,
  };
}

const CONTRACT_SELECT = `
  select c.*, c.start_date::text as start_date, c.end_date::text as end_date,
         e.first_name || ' ' || e.last_name as employee_name
    from employment_contracts c
    join employees e on e.id = c.employee_id`;

export async function listContracts(
  pool: Pool,
  organizationId: string,
  userId: string,
): Promise<ContractView[]> {
  return withTx(pool, async (client) => {
    const { rows } = await client.query(
      `${CONTRACT_SELECT} where c.organization_id = $1
        order by c.start_date desc`,
      [organizationId],
    );
    await audit(client, organizationId, userId, "payroll.contracts.read", "contracts", {
      count: rows.length,
    });
    return (rows as Record<string, unknown>[]).map(mapContract);
  });
}

export interface ContractInput {
  readonly employeeId: string;
  readonly kind: ContractKind;
  readonly position?: string | null;
  readonly fteBps?: number;
  readonly grossMinor: number;
  readonly startDate: string;
  readonly endDate?: string | null;
  readonly pit2ReductionMinor?: number;
  readonly kupKind?: string;
  readonly youthExemption?: boolean;
  readonly studentUnder26?: boolean;
  readonly otherTitleMinimum?: boolean;
  readonly voluntarySickness?: boolean;
  readonly creativeKup50?: boolean;
  readonly ppkEmployeeBps?: number;
  readonly ppkEmployerBps?: number;
  readonly fundsExempt?: boolean;
}

export async function createContract(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: ContractInput,
): Promise<ContractView> {
  if (!["employment", "mandate", "specific-work", "b2b"].includes(input.kind)) {
    throw new PayrollError(422, "Nieznany rodzaj umowy.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startDate ?? "")) {
    throw new PayrollError(422, "Data rozpoczęcia umowy jest wymagana (RRRR-MM-DD).");
  }
  if (input.endDate && input.endDate < input.startDate) {
    throw new PayrollError(422, "Data zakończenia umowy jest wcześniejsza niż rozpoczęcia.");
  }
  if (!(input.grossMinor >= 0)) {
    throw new PayrollError(422, "Wynagrodzenie brutto nie może być ujemne.");
  }
  return withTx(pool, async (client) => {
    const employee = await client.query(
      "select id from employees where organization_id = $1 and id = $2",
      [organizationId, input.employeeId],
    );
    if (employee.rows.length === 0) throw new PayrollError(404, "Nie znaleziono pracownika.");
    const { rows } = await client.query(
      `insert into employment_contracts
         (organization_id, employee_id, kind, position, fte_bps, gross_minor,
          start_date, end_date, pit2_reduction_minor, kup_kind, youth_exemption,
          student_under26, other_title_minimum, voluntary_sickness,
          creative_kup50, ppk_employee_bps, ppk_employer_bps, funds_exempt,
          created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
       returning id`,
      [
        organizationId, input.employeeId, input.kind,
        input.position?.trim() || null,
        Math.min(10000, Math.max(1, input.fteBps ?? 10000)),
        Math.round(input.grossMinor), input.startDate, input.endDate || null,
        input.pit2ReductionMinor ?? 0, input.kupKind ?? "standard",
        Boolean(input.youthExemption), Boolean(input.studentUnder26),
        Boolean(input.otherTitleMinimum), Boolean(input.voluntarySickness),
        Boolean(input.creativeKup50), input.ppkEmployeeBps ?? 0,
        input.ppkEmployerBps ?? 0, Boolean(input.fundsExempt), userId,
      ],
    );
    const id = (rows[0] as { id: string }).id;
    const full = await client.query(
      `${CONTRACT_SELECT} where c.organization_id = $1 and c.id = $2`,
      [organizationId, id],
    );
    const contract = mapContract(full.rows[0] as Record<string, unknown>);
    await audit(client, organizationId, userId, "payroll.contract.created",
      `contract:${contract.id}`, { kind: contract.kind });
    return contract;
  });
}

export async function addAbsence(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: {
    employeeId: string;
    contractId?: string | null;
    kind: string;
    startDate: string;
    endDate: string;
    days: number;
    note?: string | null;
  },
): Promise<{ id: string }> {
  if (!["vacation", "sick", "unpaid", "other"].includes(input.kind)) {
    throw new PayrollError(422, "Nieznany rodzaj nieobecności.");
  }
  if (!(input.days > 0) || input.endDate < input.startDate) {
    throw new PayrollError(422, "Nieprawidłowy zakres lub liczba dni nieobecności.");
  }
  return withTx(pool, async (client) => {
    const employee = await client.query(
      "select id from employees where organization_id = $1 and id = $2",
      [organizationId, input.employeeId],
    );
    if (employee.rows.length === 0) throw new PayrollError(404, "Nie znaleziono pracownika.");
    const { rows } = await client.query(
      `insert into employee_absences
         (organization_id, employee_id, contract_id, kind, start_date, end_date,
          days, note, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [organizationId, input.employeeId, input.contractId || null, input.kind,
       input.startDate, input.endDate, Math.round(input.days),
       input.note?.trim() || null, userId],
    );
    const id = (rows[0] as { id: string }).id;
    await audit(client, organizationId, userId, "payroll.absence.created",
      `absence:${id}`, { kind: input.kind, days: input.days });
    return { id };
  });
}

/* ------------------------------ payroll runs ------------------------------ */

export interface PayrollItemView {
  readonly id: string;
  readonly employeeId: string;
  readonly employeeName: string;
  readonly contractId: string;
  readonly contractKind: string;
  readonly result: PayrollResult;
}

export interface PayrollRunView {
  readonly id: string;
  readonly period: string;
  readonly status: string;
  readonly paymentDate: string;
  readonly grossTotalMinor: number;
  readonly netTotalMinor: number;
  readonly zusTotalMinor: number;
  readonly pitTotalMinor: number;
  readonly employerCostTotalMinor: number;
  readonly proposalId: string | null;
  readonly items: readonly PayrollItemView[];
}

function mapRun(
  row: Record<string, unknown>,
  items: PayrollItemView[],
): PayrollRunView {
  return {
    id: row.id as string,
    period: row.period as string,
    status: row.status as string,
    paymentDate: String(row.payment_date).slice(0, 10),
    grossTotalMinor: Number(row.gross_total_minor),
    netTotalMinor: Number(row.net_total_minor),
    zusTotalMinor: Number(row.zus_total_minor),
    pitTotalMinor: Number(row.pit_total_minor),
    employerCostTotalMinor: Number(row.employer_cost_total_minor),
    proposalId: (row.proposal_id as string | null) ?? null,
    items,
  };
}

async function loadRun(
  client: PoolClient,
  organizationId: string,
  period: string,
): Promise<PayrollRunView | null> {
  const { rows } = await client.query(
    `select *, payment_date::text as payment_date from payroll_runs
      where organization_id = $1 and period = $2`,
    [organizationId, period],
  );
  if (rows.length === 0) return null;
  const run = rows[0] as Record<string, unknown>;
  const items = await client.query(
    `select i.id, i.employee_id, i.contract_id, i.contract_kind, i.result,
            e.first_name || ' ' || e.last_name as employee_name
       from payroll_items i join employees e on e.id = i.employee_id
      where i.organization_id = $1 and i.run_id = $2
      order by e.last_name, e.first_name`,
    [organizationId, run.id],
  );
  return mapRun(run, (items.rows as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    employeeId: row.employee_id as string,
    employeeName: row.employee_name as string,
    contractId: row.contract_id as string,
    contractKind: row.contract_kind as string,
    result: row.result as PayrollResult,
  })));
}

export async function getPayrollRun(
  pool: Pool,
  organizationId: string,
  userId: string,
  period: string,
): Promise<PayrollRunView | null> {
  return withTx(pool, async (client) => {
    const run = await loadRun(client, organizationId, period);
    await audit(client, organizationId, userId, "payroll.run.read",
      `payroll-run:${period}`, { found: Boolean(run) });
    return run;
  });
}

function workingDaysInMonth(period: string): number {
  const [year, month] = period.split("-").map(Number);
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  let count = 0;
  for (let day = 1; day <= days; day += 1) {
    const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    if (dow >= 1 && dow <= 5) count += 1;
  }
  return count;
}

export interface RunAdjustment {
  readonly contractId: string;
  readonly grossMinor?: number;
  readonly bonusMinor?: number;
  readonly deductionsMinor?: number;
}

export async function generatePayrollRun(
  pool: Pool,
  organizationId: string,
  userId: string,
  period: string,
  adjustments: readonly RunAdjustment[] = [],
): Promise<PayrollRunView> {
  if (!/^\d{4}-\d{2}$/.test(period)) {
    throw new PayrollError(422, "Okres listy płac musi mieć format RRRR-MM.");
  }
  const year = Number(period.slice(0, 4));
  if (!payrollParams(year)) {
    throw new PayrollError(
      422,
      `Brak zweryfikowanych parametrów płacowych dla roku ${year} — SALDO nie zgaduje stawek ZUS/PIT.`,
    );
  }
  const periodStart = `${period}-01`;
  const [y, m] = period.split("-").map(Number);
  const periodEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);

  return withTx(pool, async (client) => {
    const existing = await client.query(
      "select id, status from payroll_runs where organization_id = $1 and period = $2 for update",
      [organizationId, period],
    );
    if (existing.rows.length > 0 &&
        (existing.rows[0] as { status: string }).status !== "draft") {
      throw new PayrollError(409, "Lista płac za ten okres jest zatwierdzona — nie można jej przeliczyć.");
    }
    const settings = await client.query(
      "select accident_rate_bps, payment_day from payroll_settings where organization_id = $1",
      [organizationId],
    );
    const accidentRateBps = settings.rows.length > 0
      ? Number((settings.rows[0] as Record<string, unknown>).accident_rate_bps)
      : undefined;
    const paymentDay = settings.rows.length > 0
      ? Number((settings.rows[0] as Record<string, unknown>).payment_day)
      : 10;
    // Payment in the following month on the configured day (typical).
    const paymentDate = new Date(Date.UTC(y, m, paymentDay))
      .toISOString().slice(0, 10);

    const contracts = await client.query(
      `${CONTRACT_SELECT}
        where c.organization_id = $1 and c.status = 'active'
          and c.kind <> 'b2b'
          and c.start_date <= $3::date
          and (c.end_date is null or c.end_date >= $2::date)
          and e.status = 'active'`,
      [organizationId, periodStart, periodEnd],
    );
    if (contracts.rows.length === 0) {
      throw new PayrollError(
        422,
        "Brak aktywnych umów do naliczenia w tym okresie (umowy B2B są poza listą płac).",
      );
    }
    const absences = await client.query(
      `select employee_id, contract_id, kind, sum(days)::int as days
         from employee_absences
        where organization_id = $1
          and start_date <= $3::date and end_date >= $2::date
        group by employee_id, contract_id, kind`,
      [organizationId, periodStart, periodEnd],
    );
    const absenceDays = (employeeId: string, contractId: string, kind: string) =>
      (absences.rows as Record<string, unknown>[])
        .filter((row) => row.employee_id === employeeId && row.kind === kind &&
          (!row.contract_id || row.contract_id === contractId))
        .reduce((sum, row) => sum + Number(row.days), 0);

    const adjustmentByContract = new Map(
      adjustments.map((a) => [a.contractId, a]),
    );
    const items: {
      contract: Record<string, unknown>;
      result: PayrollResult;
      input: Record<string, unknown>;
    }[] = [];

    for (const row of contracts.rows as Record<string, unknown>[]) {
      // YTD from approved/paid runs earlier this year + opening balances.
      const ytd = await client.query(
        `select
           coalesce(sum((i.result->>'contributionBaseMinor')::bigint), 0) as base,
           coalesce(sum((i.result->>'taxableBaseMinor')::bigint), 0) as taxable,
           coalesce(sum((i.result->>'kupMinor')::bigint), 0) as kup,
           coalesce(sum((i.result->>'exemptRevenueMinor')::bigint), 0) as exempt
         from payroll_items i
         join payroll_runs r on r.id = i.run_id
        where i.organization_id = $1 and i.contract_id = $2
          and r.status in ('approved', 'paid')
          and r.period like $3 and r.period < $4`,
        [organizationId, row.id, `${year}-%`, period],
      );
      const ytdRow = ytd.rows[0] as Record<string, unknown>;
      const adjustment = adjustmentByContract.get(row.id as string);
      const input = {
        year,
        contractKind: row.kind as ContractKind,
        grossMinor: adjustment?.grossMinor ?? Number(row.gross_minor),
        bonusMinor: adjustment?.bonusMinor ?? 0,
        deductionsMinor: adjustment?.deductionsMinor ?? 0,
        workingDaysInMonth: workingDaysInMonth(period),
        unpaidAbsenceDays: absenceDays(row.employee_id as string, row.id as string, "unpaid"),
        sickDays: absenceDays(row.employee_id as string, row.id as string, "sick"),
        accidentRateBps,
        pit2ReductionMinor: Number(row.pit2_reduction_minor),
        kupKind: row.kup_kind as "standard" | "commuter" | "none",
        youthExemption: Boolean(row.youth_exemption),
        studentUnder26: Boolean(row.student_under26),
        otherTitleAtLeastMinimum: Boolean(row.other_title_minimum),
        voluntarySickness: Boolean(row.voluntary_sickness),
        creativeKup50: Boolean(row.creative_kup50),
        ppkEmployeeBps: Number(row.ppk_employee_bps),
        ppkEmployerBps: Number(row.ppk_employer_bps),
        fundsExempt: Boolean(row.funds_exempt),
        ytdContributionBaseMinor:
          Number(ytdRow.base) + Number(row.opening_ytd_contribution_base_minor),
        ytdTaxableBaseMinor:
          Number(ytdRow.taxable) + Number(row.opening_ytd_taxable_base_minor),
        ytdKupMinor: Number(ytdRow.kup) + Number(row.opening_ytd_kup_minor),
        ytdExemptRevenueMinor:
          Number(ytdRow.exempt) + Number(row.opening_ytd_exempt_revenue_minor),
      };
      items.push({ contract: row, result: calculatePayroll(input), input });
    }

    const totals = items.reduce(
      (acc, item) => ({
        gross: acc.gross + item.result.grossMinor,
        net: acc.net + item.result.netMinor,
        zus: acc.zus + item.result.zusTotalMinor,
        pit: acc.pit + item.result.pitAdvanceMinor,
        cost: acc.cost + item.result.employerCostMinor,
      }),
      { gross: 0, net: 0, zus: 0, pit: 0, cost: 0 },
    );

    let runId: string;
    if (existing.rows.length > 0) {
      runId = (existing.rows[0] as { id: string }).id;
      await client.query("delete from payroll_items where run_id = $1", [runId]);
      await client.query(
        `update payroll_runs set payment_date = $2, gross_total_minor = $3,
           net_total_minor = $4, zus_total_minor = $5, pit_total_minor = $6,
           employer_cost_total_minor = $7, updated_at = now()
          where id = $1`,
        [runId, paymentDate, totals.gross, totals.net, totals.zus,
         totals.pit, totals.cost],
      );
    } else {
      const inserted = await client.query(
        `insert into payroll_runs
           (organization_id, period, payment_date, gross_total_minor,
            net_total_minor, zus_total_minor, pit_total_minor,
            employer_cost_total_minor, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
        [organizationId, period, paymentDate, totals.gross, totals.net,
         totals.zus, totals.pit, totals.cost, userId],
      );
      runId = (inserted.rows[0] as { id: string }).id;
    }
    for (const item of items) {
      await client.query(
        `insert into payroll_items
           (organization_id, run_id, employee_id, contract_id, contract_kind,
            input, result, gross_minor, net_minor, zus_minor, pit_minor,
            employer_cost_minor)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [organizationId, runId, item.contract.employee_id, item.contract.id,
         item.contract.kind, JSON.stringify(item.input),
         JSON.stringify(item.result), item.result.grossMinor,
         item.result.netMinor, item.result.zusTotalMinor,
         item.result.pitAdvanceMinor, item.result.employerCostMinor],
      );
    }
    await audit(client, organizationId, userId, "payroll.run.generated",
      `payroll-run:${period}`, { items: items.length, grossTotalMinor: totals.gross });
    const run = await loadRun(client, organizationId, period);
    if (!run) throw new PayrollError(500, "Nie udało się wczytać listy płac.");
    return run;
  });
}

export async function approvePayrollRun(
  pool: Pool,
  organizationId: string,
  userId: string,
  period: string,
): Promise<PayrollRunView> {
  return withTx(pool, async (client) => {
    const run = await loadRun(client, organizationId, period);
    if (!run) throw new PayrollError(404, "Nie znaleziono listy płac za ten okres.");
    if (run.status !== "draft") {
      throw new PayrollError(409, "Lista płac jest już zatwierdzona.");
    }
    // F-04 RED TEAM: independent recalculation of run totals from
    // items; recorded via the pool (autocommit) so the registry entry
    // survives the rollback when a discrepancy blocks approval.
    const verification = verifyPayrollTotals(period, run, run.items.map((item) => ({
      grossMinor: item.result.grossMinor,
      netMinor: item.result.netMinor,
      zusMinor: item.result.zusTotalMinor,
      pitMinor: item.result.pitAdvanceMinor,
    })));
    await recordVerification(pool, {
      organizationId, subjectId: `payroll:${period}`,
      checkedBy: userId, verification,
    });
    try {
      assertVerified(verification);
    } catch (error) {
      throw new PayrollError(422, error instanceof Error ? error.message : "RED TEAM: rozbieżność listy płac.");
    }
    const employerContributions = run.items.reduce(
      (sum, item) => sum + item.result.employer.totalMinor - item.result.employer.ppkMinor,
      0,
    );
    const employerPpk = run.items.reduce(
      (sum, item) => sum + item.result.employer.ppkMinor, 0);
    const ppkTotal = run.items.reduce(
      (sum, item) => sum + item.result.employer.ppkMinor + item.result.employee.ppkMinor,
      0,
    );
    const deductions = run.items.reduce(
      (sum, item) => sum + item.result.deductionsMinor, 0);
    const lines = payrollPostingLines({
      grossMinor: run.grossTotalMinor,
      employerContributionsMinor: employerContributions,
      employerPpkMinor: employerPpk,
      netMinor: run.netTotalMinor,
      zusTotalMinor: run.zusTotalMinor,
      pitAdvanceMinor: run.pitTotalMinor,
      ppkTotalMinor: ppkTotal,
      deductionsMinor: deductions,
    });
    const debit = lines.reduce((s, l) => s + l.debitMinor, 0);
    const credit = lines.reduce((s, l) => s + l.creditMinor, 0);
    if (debit !== credit || debit === 0) {
      throw new PayrollError(500, "Dekretacja listy płac nie bilansuje się — zatwierdzenie wstrzymane.");
    }
    const proposal = await client.query(
      `insert into posting_proposals
         (organization_id, source_type, source_id, source_key, entry_date,
          period, description, lines, confidence, justification, evidence)
       values ($1, 'payroll-run', $2, $3, $4::date, $5, $6, $7, 1, $8, $9)
       on conflict (organization_id, source_key)
         where status in ('proposed', 'approved', 'posted')
       do update set lines = excluded.lines, description = excluded.description
       returning id`,
      [
        organizationId, run.id, `payroll-run:${period}`, run.paymentDate,
        period,
        `Lista płac ${period}: wynagrodzenia, ZUS i zaliczka PIT`,
        JSON.stringify(lines),
        "Dekretacja zatwierdzonej listy płac: Wn 404/405, Ma 230/224/223/240. Księgowanie wymaga zatwierdzenia człowieka albo mandatu post-proposal.",
        JSON.stringify([{ kind: "payroll-run", id: run.id, label: `Lista płac ${period}` }]),
      ],
    );
    const proposalId = (proposal.rows[0] as { id: string }).id;
    await client.query(
      `update payroll_runs set status = 'approved', approved_by = $3,
         approved_at = now(), proposal_id = $4, updated_at = now()
        where organization_id = $1 and period = $2`,
      [organizationId, period, userId, proposalId],
    );
    await audit(client, organizationId, userId, "payroll.run.approved",
      `payroll-run:${period}`, { proposalId, grossTotalMinor: run.grossTotalMinor });
    const approved = await loadRun(client, organizationId, period);
    if (!approved) throw new PayrollError(500, "Nie udało się wczytać listy płac.");
    return approved;
  });
}

export async function markPayrollPaid(
  pool: Pool,
  organizationId: string,
  userId: string,
  period: string,
): Promise<PayrollRunView> {
  return withTx(pool, async (client) => {
    const { rows } = await client.query(
      `update payroll_runs set status = 'paid', paid_at = now(), updated_at = now()
        where organization_id = $1 and period = $2 and status = 'approved'
        returning id`,
      [organizationId, period],
    );
    if (rows.length === 0) {
      throw new PayrollError(409, "Tylko zatwierdzoną listę płac można oznaczyć jako wypłaconą.");
    }
    await audit(client, organizationId, userId, "payroll.run.paid",
      `payroll-run:${period}`, {});
    const run = await loadRun(client, organizationId, period);
    if (!run) throw new PayrollError(500, "Nie udało się wczytać listy płac.");
    return run;
  });
}

export async function updatePayrollSettings(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: { accidentRateBps: number; paymentDay: number },
): Promise<void> {
  if (!(input.accidentRateBps >= 67 && input.accidentRateBps <= 333)) {
    throw new PayrollError(422, "Stopa składki wypadkowej musi mieścić się w zakresie 0,67–3,33%.");
  }
  await withTx(pool, async (client) => {
    await client.query(
      `insert into payroll_settings (organization_id, accident_rate_bps, payment_day, updated_by)
       values ($1,$2,$3,$4)
       on conflict (organization_id) do update
         set accident_rate_bps = excluded.accident_rate_bps,
             payment_day = excluded.payment_day,
             updated_by = excluded.updated_by, updated_at = now()`,
      [organizationId, Math.round(input.accidentRateBps),
       Math.min(28, Math.max(1, Math.round(input.paymentDay))), userId],
    );
    await audit(client, organizationId, userId, "payroll.settings.updated",
      "payroll-settings", { accidentRateBps: input.accidentRateBps });
  });
}

/* --------------------------- declarations data --------------------------- */

export interface DeclarationData {
  readonly kind: "dra" | "pit-4r" | "pit-11";
  readonly period: string;
  readonly note: string;
  readonly rows: readonly Record<string, string | number>[];
}

export async function declarationData(
  pool: Pool,
  organizationId: string,
  userId: string,
  kind: "dra" | "pit-4r" | "pit-11",
  period: string,
  revealPesel = false,
): Promise<DeclarationData> {
  return withTx(pool, async (client) => {
    const rows: Record<string, string | number>[] = [];
    if (kind === "dra") {
      const run = await loadRun(client, organizationId, period);
      if (!run) throw new PayrollError(404, "Brak listy płac za ten okres.");
      const sum = (pick: (r: PayrollResult) => number) =>
        run.items.reduce((s, item) => s + pick(item.result), 0);
      rows.push(
        { pozycja: "ubezpieczeni_liczba", wartosc: run.items.length },
        { pozycja: "skladki_emerytalne_razem_gr", wartosc: sum((r) => r.employee.pensionMinor + r.employer.pensionMinor) },
        { pozycja: "skladki_rentowe_razem_gr", wartosc: sum((r) => r.employee.disabilityMinor + r.employer.disabilityMinor) },
        { pozycja: "skladki_chorobowe_gr", wartosc: sum((r) => r.employee.sicknessMinor) },
        { pozycja: "skladki_wypadkowe_gr", wartosc: sum((r) => r.employer.accidentMinor) },
        { pozycja: "fundusz_pracy_i_solidarnosciowy_gr", wartosc: sum((r) => r.employer.labourFundMinor) },
        { pozycja: "fgsp_gr", wartosc: sum((r) => r.employer.fgspMinor) },
        { pozycja: "skladka_zdrowotna_gr", wartosc: sum((r) => r.employee.healthMinor) },
        { pozycja: "razem_do_zus_gr", wartosc: run.zusTotalMinor },
      );
    } else {
      const year = period.slice(0, 4);
      const { rows: items } = await client.query(
        `select i.employee_id, i.contract_kind, i.result,
                e.first_name || ' ' || e.last_name as employee_name,
                e.pesel_masked, e.pesel_encrypted
           from payroll_items i
           join payroll_runs r on r.id = i.run_id
           join employees e on e.id = i.employee_id
          where i.organization_id = $1 and r.period like $2
            and r.status in ('approved', 'paid')`,
        [organizationId, `${year}-%`],
      );
      const byEmployee = new Map<string, Record<string, string | number>>();
      let totalPit = 0;
      let totalGross = 0;
      for (const row of items as Record<string, unknown>[]) {
        const result = row.result as PayrollResult;
        totalPit += result.pitAdvanceMinor;
        totalGross += result.grossMinor;
        const key = row.employee_id as string;
        const entry = byEmployee.get(key) ?? {
          pracownik: row.employee_name as string,
          pesel: revealPesel
            ? decryptSecret(row.pesel_encrypted as string, hrKey(),
                "Nie udało się odszyfrować PESEL. Sprawdź HR_SECRET_KEY.")
            : (row.pesel_masked as string),
          przychod_gr: 0, kup_gr: 0, skladki_spoleczne_gr: 0,
          skladka_zdrowotna_gr: 0, zaliczka_pit_gr: 0, netto_gr: 0,
        };
        entry.przychod_gr = Number(entry.przychod_gr) + result.grossMinor;
        entry.kup_gr = Number(entry.kup_gr) + result.kupMinor;
        entry.skladki_spoleczne_gr =
          Number(entry.skladki_spoleczne_gr) + result.employee.socialTotalMinor;
        entry.skladka_zdrowotna_gr =
          Number(entry.skladka_zdrowotna_gr) + result.employee.healthMinor;
        entry.zaliczka_pit_gr =
          Number(entry.zaliczka_pit_gr) + result.pitAdvanceMinor;
        entry.netto_gr = Number(entry.netto_gr) + result.netMinor;
        byEmployee.set(key, entry);
      }
      if (kind === "pit-11") {
        rows.push(...byEmployee.values());
      } else {
        rows.push(
          { pozycja: "rok", wartosc: Number(year) },
          { pozycja: "liczba_pracownikow", wartosc: byEmployee.size },
          { pozycja: "przychod_razem_gr", wartosc: totalGross },
          { pozycja: "zaliczki_pit_razem_gr", wartosc: totalPit },
        );
      }
    }
    await audit(client, organizationId, userId, "payroll.declaration.exported",
      `declaration:${kind}:${period}`, { revealPesel, rows: rows.length });
    return {
      kind,
      period,
      note: "Dane przygotowawcze do deklaracji. SALDO nie wysyła deklaracji do ZUS ani urzędu skarbowego — złóż je przez PUE ZUS / e-Deklaracje i oznacz wykonanie w kalendarzu.",
      rows,
    };
  });
}

/** Context for agents/twin/forecast/reports. No personal identifiers. */
export interface PayrollContext {
  readonly employeeCount: number;
  readonly activeContracts: number;
  readonly contractsEndingSoon: readonly {
    readonly employeeName: string;
    readonly kind: string;
    readonly endDate: string;
  }[];
  readonly missingIbanCount: number;
  readonly latestRun: {
    readonly period: string;
    readonly status: string;
    readonly grossTotalMinor: number;
    readonly netTotalMinor: number;
    readonly zusTotalMinor: number;
    readonly pitTotalMinor: number;
    readonly employerCostTotalMinor: number;
    readonly paymentDate: string;
  } | null;
  readonly unpaidApproved: readonly {
    readonly period: string;
    readonly paymentDate: string;
    readonly netTotalMinor: number;
    readonly zusTotalMinor: number;
    readonly pitTotalMinor: number;
  }[];
  readonly monthlyEmployerCostMinor: number;
}

export async function payrollContext(
  pool: Pool,
  organizationId: string,
  asOf: string,
): Promise<PayrollContext> {
  const [employees, contracts, runs] = await Promise.all([
    pool.query(
      `select count(*)::int as total,
              count(*) filter (where iban_encrypted is null)::int as missing_iban
         from employees where organization_id = $1 and status = 'active'`,
      [organizationId],
    ),
    pool.query(
      `select c.kind, c.end_date::text as end_date,
              e.first_name || ' ' || e.last_name as employee_name
         from employment_contracts c
         join employees e on e.id = c.employee_id
        where c.organization_id = $1 and c.status = 'active'`,
      [organizationId],
    ),
    pool.query(
      `select period, status, payment_date::text as payment_date,
              gross_total_minor, net_total_minor, zus_total_minor,
              pit_total_minor, employer_cost_total_minor
         from payroll_runs where organization_id = $1
        order by period desc limit 12`,
      [organizationId],
    ),
  ]);
  const horizon = new Date(Date.parse(`${asOf}T00:00:00Z`) + 45 * 86400000)
    .toISOString().slice(0, 10);
  const runRows = runs.rows as Record<string, unknown>[];
  const latest = runRows[0];
  return {
    employeeCount: Number((employees.rows[0] as Record<string, unknown>).total),
    activeContracts: contracts.rows.length,
    contractsEndingSoon: (contracts.rows as Record<string, unknown>[])
      .filter((row) => row.end_date && String(row.end_date) >= asOf &&
        String(row.end_date) <= horizon)
      .map((row) => ({
        employeeName: row.employee_name as string,
        kind: row.kind as string,
        endDate: String(row.end_date).slice(0, 10),
      })),
    missingIbanCount: Number(
      (employees.rows[0] as Record<string, unknown>).missing_iban),
    latestRun: latest ? {
      period: latest.period as string,
      status: latest.status as string,
      grossTotalMinor: Number(latest.gross_total_minor),
      netTotalMinor: Number(latest.net_total_minor),
      zusTotalMinor: Number(latest.zus_total_minor),
      pitTotalMinor: Number(latest.pit_total_minor),
      employerCostTotalMinor: Number(latest.employer_cost_total_minor),
      paymentDate: String(latest.payment_date).slice(0, 10),
    } : null,
    unpaidApproved: runRows
      .filter((row) => row.status === "approved")
      .map((row) => ({
        period: row.period as string,
        paymentDate: String(row.payment_date).slice(0, 10),
        netTotalMinor: Number(row.net_total_minor),
        zusTotalMinor: Number(row.zus_total_minor),
        pitTotalMinor: Number(row.pit_total_minor),
      })),
    monthlyEmployerCostMinor: latest
      ? Number(latest.employer_cost_total_minor) : 0,
  };
}

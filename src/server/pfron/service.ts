import type { Pool, PoolClient } from "pg";
import {
  calculateWageSubsidy,
  calculateWnugRefund,
  certificateAlertStage,
  wnDFilingDeadline,
  type DisabilityDegree,
  type WageSubsidyResult,
  type WnugResult,
} from "@/domain/pfron";
import { parsePeriod } from "@/domain/tax/calendar";
import { appendAudit } from "@/server/audit";
import { createCase } from "@/server/cases/service";
import { decryptSecret, encryptSecret, secretBoxKey } from "@/server/secretBox";

/**
 * SALDO PFRON / SODiR service (etap 1).
 *
 * Dane o niepełnosprawności to szczególna kategoria danych (art. 9
 * RODO): symbol przyczyny i numer orzeczenia istnieją wyłącznie jako
 * szyfrogram AES-256-GCM (klucz HR, jak PESEL/IBAN), odpowiedzi API
 * nie zawierają symbolu przyczyny, a każdy odczyt rejestru pisze
 * zdarzenie audytu. Dostęp bramkują uprawnienia hr:read / payroll:run
 * na poziomie trasy.
 *
 * Pakiety Wn-D + INF-D-P są DANAMI PRZYGOTOWAWCZYMI: SALDO nie ma
 * zweryfikowanego API SODiR i niczego tam nie wysyła. Złożenie
 * rejestruje człowiek (status + dowód + sprawa), wypłatę potwierdza
 * człowiek po wpływie z PFRON.
 */

export class PfronError extends Error {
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
    "Szyfrowanie danych kadrowych nie jest skonfigurowane (brak HR_SECRET_KEY/AUTH_SECRET_KEY). SALDO nie przechowuje danych orzeczeń w postaci jawnej.",
  );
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

const DEGREES: readonly string[] = ["significant", "moderate", "mild"];

function assertDegree(value: unknown): DisabilityDegree {
  if (typeof value !== "string" || !DEGREES.includes(value)) {
    throw new PfronError(422, "Stopień niepełnosprawności musi być jednym z: znaczny, umiarkowany, lekki.");
  }
  return value as DisabilityDegree;
}

function assertPeriod(period: unknown): string {
  if (typeof period !== "string" || !/^\d{4}-\d{2}$/.test(period)) {
    throw new PfronError(422, "Okres musi mieć format YYYY-MM.");
  }
  return period;
}

function assertDate(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new PfronError(422, `Data ${field} musi mieć format YYYY-MM-DD.`);
  }
  return value;
}

/* --------------------------- orzeczenia ------------------------------- */

export interface CertificateView {
  readonly id: string;
  readonly employeeId: string;
  readonly employeeName: string;
  readonly degree: DisabilityDegree;
  readonly specialCondition: boolean;
  readonly hasCauseSymbol: boolean;
  readonly validFrom: string;
  readonly validTo: string | null;
  readonly issuingAuthority: string | null;
  readonly status: string;
  /** Etap alertu ważności (30/14/3) na dzień odczytu, albo null. */
  readonly alert: { daysLeft: number; stage: 30 | 14 | 3 } | null;
}

function mapCertificate(
  row: Record<string, unknown>,
  today: string,
): CertificateView {
  const validTo = row.valid_to ? String(row.valid_to).slice(0, 10) : null;
  return {
    id: row.id as string,
    employeeId: row.employee_id as string,
    employeeName: row.employee_name as string,
    degree: row.degree as DisabilityDegree,
    specialCondition: Boolean(row.special_condition),
    hasCauseSymbol: Boolean(row.cause_symbol_encrypted),
    validFrom: String(row.valid_from).slice(0, 10),
    validTo,
    issuingAuthority: (row.issuing_authority as string | null) ?? null,
    status: row.status as string,
    alert: certificateAlertStage(validTo, today),
  };
}

const CERT_COLS = `c.id, c.employee_id,
  (e.first_name || ' ' || e.last_name) as employee_name,
  c.degree, c.special_condition, c.cause_symbol_encrypted,
  c.valid_from::text as valid_from, c.valid_to::text as valid_to,
  c.issuing_authority, c.status`;

export async function listCertificates(
  pool: Pool,
  organizationId: string,
  userId: string,
  today: string,
): Promise<CertificateView[]> {
  return withTx(pool, async (client) => {
    const { rows } = await client.query(
      `select ${CERT_COLS}
         from employee_disability_certificates c
         join employees e on e.id = c.employee_id
        where c.organization_id = $1
        order by c.valid_to nulls last, e.last_name, e.first_name`,
      [organizationId],
    );
    await audit(client, organizationId, userId,
      "pfron.certificates.read", "disability-certificates",
      { count: rows.length });
    return (rows as Record<string, unknown>[]).map((row) =>
      mapCertificate(row, today),
    );
  });
}

export interface CertificateInput {
  readonly employeeId: string;
  readonly degree: unknown;
  readonly specialCondition?: boolean;
  readonly causeSymbol?: string | null;
  readonly certificateNumber?: string | null;
  readonly validFrom: unknown;
  readonly validTo?: string | null;
  readonly issuingAuthority?: string | null;
}

export async function createCertificate(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: CertificateInput,
  today: string,
): Promise<CertificateView> {
  const degree = assertDegree(input.degree);
  const validFrom = assertDate(input.validFrom, "validFrom");
  const validTo = input.validTo ? assertDate(input.validTo, "validTo") : null;
  if (validTo && validTo < validFrom) {
    throw new PfronError(422, "Data końca ważności orzeczenia jest wcześniejsza niż data początku.");
  }
  const key = hrKey();
  return withTx(pool, async (client) => {
    const employee = await client.query(
      "select id from employees where organization_id = $1 and id = $2",
      [organizationId, input.employeeId],
    );
    if (employee.rows.length === 0) {
      throw new PfronError(404, "Nie znaleziono pracownika.");
    }
    // Nowe orzeczenie zastępuje poprzednie aktywne (historia zostaje).
    await client.query(
      `update employee_disability_certificates set status = 'superseded',
              updated_at = now()
        where organization_id = $1 and employee_id = $2 and status = 'active'`,
      [organizationId, input.employeeId],
    );
    const { rows } = await client.query(
      `insert into employee_disability_certificates
         (organization_id, employee_id, degree, special_condition,
          cause_symbol_encrypted, certificate_number_encrypted,
          valid_from, valid_to, issuing_authority, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       returning id`,
      [
        organizationId,
        input.employeeId,
        degree,
        Boolean(input.specialCondition),
        input.causeSymbol?.trim()
          ? encryptSecret(input.causeSymbol.trim(), key)
          : null,
        input.certificateNumber?.trim()
          ? encryptSecret(input.certificateNumber.trim(), key)
          : null,
        validFrom,
        validTo,
        input.issuingAuthority?.trim() || null,
        userId,
      ],
    );
    const id = (rows[0] as { id: string }).id;
    await audit(client, organizationId, userId,
      "pfron.certificate.created", `certificate:${id}`,
      { employeeId: input.employeeId, degree });
    const { rows: full } = await client.query(
      `select ${CERT_COLS}
         from employee_disability_certificates c
         join employees e on e.id = c.employee_id
        where c.organization_id = $1 and c.id = $2`,
      [organizationId, id],
    );
    return mapCertificate(full[0] as Record<string, unknown>, today);
  });
}

/**
 * Jawne odsłonięcie symbolu przyczyny (np. do weryfikacji zwiększenia)
 * — tylko na żądanie, zawsze audytowane, nigdy w listach.
 */
export async function revealCauseSymbol(
  pool: Pool,
  organizationId: string,
  userId: string,
  certificateId: string,
): Promise<string | null> {
  return withTx(pool, async (client) => {
    const { rows } = await client.query(
      `select cause_symbol_encrypted
         from employee_disability_certificates
        where organization_id = $1 and id = $2`,
      [organizationId, certificateId],
    );
    if (rows.length === 0) throw new PfronError(404, "Nie znaleziono orzeczenia.");
    await audit(client, organizationId, userId,
      "pfron.certificate.cause_symbol_revealed", `certificate:${certificateId}`);
    const encrypted = (rows[0] as { cause_symbol_encrypted: string | null })
      .cause_symbol_encrypted;
    return encrypted
      ? decryptSecret(encrypted, hrKey(), "Zaszyfrowany symbol przyczyny orzeczenia jest uszkodzony.")
      : null;
  });
}

export async function organizationHasPfronCertificates(
  pool: Pool,
  organizationId: string,
): Promise<boolean> {
  const { rows } = await pool
    .query(
      `select 1 from employee_disability_certificates
        where organization_id = $1 and status = 'active' limit 1`,
      [organizationId],
    )
    .catch(() => ({ rows: [] as unknown[] }));
  return rows.length > 0;
}

/* ------------------------- kalkulator Wn-D ---------------------------- */

interface PayrollItemRow {
  readonly itemId: string;
  readonly employeeId: string;
  readonly contractId: string;
  readonly fteBps: number;
  readonly startDate: string;
  readonly endDate: string | null;
  readonly runStatus: string;
  readonly wageCostsMinor: number;
}

function overlapDays(
  aStart: string,
  aEnd: string | null,
  bStart: string,
  bEnd: string,
): number {
  const start = aStart > bStart ? aStart : bStart;
  const end = aEnd === null || aEnd > bEnd ? bEnd : aEnd;
  if (end < start) return 0;
  return (
    Math.round(
      (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) /
        86_400_000,
    ) + 1
  );
}

export interface SubsidyCalculationView {
  readonly id: string;
  readonly employeeId: string;
  readonly period: string;
  readonly subsidyMinor: number;
  readonly result: WageSubsidyResult;
}

export async function calculateSubsidyForPeriod(
  pool: Pool,
  organizationId: string,
  userId: string,
  periodInput: unknown,
  options: { businessActivity?: boolean } = {},
): Promise<SubsidyCalculationView[]> {
  const period = assertPeriod(periodInput);
  const range = parsePeriod(period);
  if (!range) throw new PfronError(422, "Nieprawidłowy okres.");
  const year = range.year;
  if (!calculateWageSubsidy({
    year, degree: "mild", specialCondition: false, fteBps: 10_000,
    employmentDays: 1, daysInMonth: 1, wageCostsMinor: 0,
    businessActivity: true, salaryPaidToAccount: true,
  })) {
    throw new PfronError(
      422,
      `Brak zweryfikowanych reguł PFRON dla roku ${year} — SALDO nie ekstrapoluje stawek.`,
    );
  }
  const businessActivity = options.businessActivity ?? true;

  const { rows: itemRows } = await pool.query(
    `select i.id as item_id, i.employee_id, i.contract_id,
            c.fte_bps, c.start_date::text as start_date,
            c.end_date::text as end_date, r.status as run_status, i.result
       from payroll_items i
       join payroll_runs r on r.id = i.run_id
       join employment_contracts c on c.id = i.contract_id
      where i.organization_id = $1 and r.period = $2
        and r.status in ('approved', 'paid') and i.contract_kind = 'employment'`,
    [organizationId, period],
  );
  const items: PayrollItemRow[] = (itemRows as Record<string, unknown>[]).map(
    (row) => {
      const result = row.result as {
        grossMinor: number;
        employer: {
          pensionMinor: number; disabilityMinor: number;
          accidentMinor: number; labourFundMinor: number; fgspMinor: number;
        };
      };
      // Koszty płacy wg art. 2 pkt 4a ustawy o rehabilitacji: brutto
      // + składki pracodawcy (emerytalna, rentowa, wypadkowa, FP,
      // FGŚP, Fundusz Solidarnościowy w ramach FP) — bez PPK.
      const wageCostsMinor =
        result.grossMinor +
        result.employer.pensionMinor +
        result.employer.disabilityMinor +
        result.employer.accidentMinor +
        result.employer.labourFundMinor +
        result.employer.fgspMinor;
      return {
        itemId: row.item_id as string,
        employeeId: row.employee_id as string,
        contractId: row.contract_id as string,
        fteBps: Number(row.fte_bps),
        startDate: String(row.start_date).slice(0, 10),
        endDate: row.end_date ? String(row.end_date).slice(0, 10) : null,
        runStatus: row.run_status as string,
        wageCostsMinor,
      };
    },
  );

  const totalFteBps = items.reduce((sum, item) => sum + item.fteBps, 0);

  // Orzeczenia wszystkich pracowników z listy płac: potrzebne do
  // wskaźnika zatrudnienia OzN (art. 26a ust. 1a) liczonego z etatów.
  const certByEmployee = new Map<string, Record<string, unknown>>();
  for (const item of items) {
    if (certByEmployee.has(item.employeeId)) continue;
    const { rows: certRows } = await pool.query(
      `select id, degree, special_condition,
              valid_from::text as valid_from, valid_to::text as valid_to
         from employee_disability_certificates
        where organization_id = $1 and employee_id = $2 and status = 'active'
          and valid_from <= $3::date
          and (valid_to is null or valid_to >= $4::date)
        order by valid_from desc limit 1`,
      [organizationId, item.employeeId, range.endDate, range.startDate],
    );
    if (certRows.length > 0) {
      certByEmployee.set(item.employeeId, certRows[0] as Record<string, unknown>);
    }
  }
  const disabledFteTotalBps = items
    .filter((item) => certByEmployee.has(item.employeeId))
    .reduce((sum, item) => sum + item.fteBps, 0);
  const indicatorBps =
    totalFteBps > 0
      ? Math.floor((disabledFteTotalBps * 10_000) / totalFteBps)
      : null;

  const views: SubsidyCalculationView[] = [];
  await withTx(pool, async (client) => {
    for (const item of items) {
      const cert = certByEmployee.get(item.employeeId);
      if (!cert) continue;
      const certDays = overlapDays(
        String(cert.valid_from).slice(0, 10),
        cert.valid_to ? String(cert.valid_to).slice(0, 10) : null,
        range.startDate,
        range.endDate,
      );
      const contractDays = overlapDays(
        item.startDate, item.endDate, range.startDate, range.endDate,
      );
      const employmentDays = Math.min(certDays, contractDays);
      const daysInMonth = Math.round(
        (Date.parse(`${range.endDate}T00:00:00Z`) -
          Date.parse(`${range.startDate}T00:00:00Z`)) / 86_400_000,
      ) + 1;

      const input = {
        year,
        degree: cert.degree as DisabilityDegree,
        specialCondition: Boolean(cert.special_condition),
        fteBps: item.fteBps,
        employmentDays,
        daysInMonth,
        wageCostsMinor: item.wageCostsMinor,
        businessActivity,
        employerFteTotal: totalFteBps / 10_000,
        disabledEmploymentIndicatorBps: indicatorBps,
        salaryPaidToAccount: item.runStatus === "paid",
      };
      const result = calculateWageSubsidy(input);
      if (!result) continue;
      const { rows } = await client.query(
        `insert into pfron_subsidy_calculations
           (organization_id, employee_id, certificate_id, period,
            payroll_item_id, inputs, result, subsidy_minor, rule_version,
            created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         on conflict (organization_id, employee_id, period) do update set
           certificate_id = excluded.certificate_id,
           payroll_item_id = excluded.payroll_item_id,
           inputs = excluded.inputs, result = excluded.result,
           subsidy_minor = excluded.subsidy_minor,
           rule_version = excluded.rule_version
         returning id`,
        [
          organizationId, item.employeeId, cert.id as string, period,
          item.itemId, JSON.stringify(input), JSON.stringify(result),
          result.subsidyMinor, result.ruleVersion, userId,
        ],
      );
      views.push({
        id: (rows[0] as { id: string }).id,
        employeeId: item.employeeId,
        period,
        subsidyMinor: result.subsidyMinor,
        result,
      });
    }
    await audit(client, organizationId, userId,
      "pfron.subsidy.calculated", `period:${period}`,
      { calculations: views.length });
  });
  return views;
}

export async function listSubsidyCalculations(
  pool: Pool,
  organizationId: string,
  userId: string,
  periodInput: unknown,
): Promise<SubsidyCalculationView[]> {
  const period = assertPeriod(periodInput);
  return withTx(pool, async (client) => {
    const { rows } = await client.query(
      `select id, employee_id, period, subsidy_minor, result
         from pfron_subsidy_calculations
        where organization_id = $1 and period = $2
        order by subsidy_minor desc`,
      [organizationId, period],
    );
    await audit(client, organizationId, userId,
      "pfron.subsidy.read", `period:${period}`, { count: rows.length });
    return (rows as Record<string, unknown>[]).map((row) => ({
      id: row.id as string,
      employeeId: row.employee_id as string,
      period: row.period as string,
      subsidyMinor: Number(row.subsidy_minor),
      result: row.result as WageSubsidyResult,
    }));
  });
}

/* ------------------------------ Wn-U-G -------------------------------- */

export interface WnugView {
  readonly id: string;
  readonly period: string;
  readonly degree: DisabilityDegree;
  readonly refundMinor: number;
  readonly status: string;
  readonly result: WnugResult;
}

export async function createWnugCalculation(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: {
    period: unknown;
    degree: unknown;
    pensionContributionsMinor: unknown;
    paidInFullAndOnTime?: boolean;
  },
): Promise<WnugView> {
  const period = assertPeriod(input.period);
  const degree = assertDegree(input.degree);
  const contributions =
    typeof input.pensionContributionsMinor === "number" &&
    Number.isFinite(input.pensionContributionsMinor)
      ? Math.max(0, Math.round(input.pensionContributionsMinor))
      : 0;
  const result = calculateWnugRefund({
    year: Number(period.slice(0, 4)),
    degree,
    pensionContributionsMinor: contributions,
    paidInFullAndOnTime: input.paidInFullAndOnTime !== false,
  });
  if (!result) {
    throw new PfronError(
      422,
      `Brak zweryfikowanych reguł PFRON dla roku ${period.slice(0, 4)}.`,
    );
  }
  return withTx(pool, async (client) => {
    const { rows } = await client.query(
      `insert into pfron_wnug_calculations
         (organization_id, period, degree, pension_contributions_minor,
          refund_minor, result, rule_version, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict (organization_id, period) do update set
         degree = excluded.degree,
         pension_contributions_minor = excluded.pension_contributions_minor,
         refund_minor = excluded.refund_minor, result = excluded.result,
         rule_version = excluded.rule_version
       returning id, period, degree, refund_minor, status, result`,
      [
        organizationId, period, degree, contributions, result.refundMinor,
        JSON.stringify(result), result.ruleVersion, userId,
      ],
    );
    const row = rows[0] as Record<string, unknown>;
    await audit(client, organizationId, userId,
      "pfron.wnug.calculated", `period:${period}`,
      { refundMinor: result.refundMinor });
    return {
      id: row.id as string,
      period: row.period as string,
      degree: row.degree as DisabilityDegree,
      refundMinor: Number(row.refund_minor),
      status: row.status as string,
      result: row.result as WnugResult,
    };
  });
}

/* --------------------------- pakiet Wn-D ------------------------------ */

export interface PfronPackageView {
  readonly id: string;
  readonly period: string;
  readonly version: number;
  readonly status: string;
  readonly totalSubsidyMinor: number;
  readonly filingDeadline: string;
  readonly wnD: Record<string, unknown>;
  readonly infDP: Record<string, unknown>;
  readonly caseId: string | null;
  readonly caseNumber: string | null;
}

export async function buildPackage(
  pool: Pool,
  organizationId: string,
  userId: string,
  periodInput: unknown,
): Promise<PfronPackageView> {
  const period = assertPeriod(periodInput);
  const calculations = await listSubsidyCalculations(
    pool, organizationId, userId, period,
  );
  if (calculations.length === 0) {
    throw new PfronError(
      422,
      "Brak wyliczeń dofinansowania za ten okres — najpierw policz dofinansowania z listy płac.",
    );
  }
  const { rows: employeeRows } = await pool.query(
    `select c.employee_id,
            (e.first_name || ' ' || e.last_name) as employee_name,
            e.pesel_masked, c.subsidy_minor, c.result, c.inputs
       from pfron_subsidy_calculations c
       join employees e on e.id = c.employee_id
      where c.organization_id = $1 and c.period = $2
      order by e.last_name, e.first_name`,
    [organizationId, period],
  );
  const positions = (employeeRows as Record<string, unknown>[]).map((row) => ({
    employeeId: row.employee_id as string,
    employeeName: row.employee_name as string,
    peselMasked: row.pesel_masked as string,
    degree: (row.inputs as { degree?: string }).degree ?? null,
    subsidyMinor: Number(row.subsidy_minor),
  }));
  const total = positions.reduce((sum, p) => sum + p.subsidyMinor, 0);
  const deadline = wnDFilingDeadline(period);
  const wnD = {
    form: "Wn-D",
    kind: "preparatory-data",
    period,
    filingDeadline: deadline,
    deadlineType: "statutory",
    totalSubsidyMinor: total,
    positions: positions.map((p) => ({
      employeeName: p.employeeName,
      peselMasked: p.peselMasked,
      degree: p.degree,
      subsidyMinor: p.subsidyMinor,
    })),
    note:
      "Dane przygotowawcze SALDO. Wniosek Wn-D składa człowiek w systemie SODiR do 25. dnia miesiąca po okresie; SALDO nie wysyła wniosku (brak zweryfikowanego API PFRON).",
  };
  const infDP = {
    form: "INF-D-P",
    kind: "preparatory-data",
    period,
    positions: (employeeRows as Record<string, unknown>[]).map((row) => {
      const result = row.result as WageSubsidyResult;
      return {
        employeeName: row.employee_name as string,
        peselMasked: row.pesel_masked as string,
        subsidyMinor: Number(row.subsidy_minor),
        breakdown: result.breakdown,
        legalBasis: result.legalBasis,
        ruleVersion: result.ruleVersion,
      };
    }),
  };

  return withTx(pool, async (client) => {
    const { rows: versionRows } = await client.query(
      `select coalesce(max(version), 0) + 1 as next_version
         from pfron_packages where organization_id = $1 and period = $2`,
      [organizationId, period],
    );
    const version = Number(
      (versionRows[0] as { next_version: number }).next_version,
    );
    const { rows } = await client.query(
      `insert into pfron_packages
         (organization_id, period, version, total_subsidy_minor,
          wn_d, inf_d_p, created_by)
       values ($1,$2,$3,$4,$5,$6,$7)
       returning id, period, version, status, total_subsidy_minor,
                 wn_d, inf_d_p, case_id`,
      [
        organizationId, period, version, total,
        JSON.stringify(wnD), JSON.stringify(infDP), userId,
      ],
    );
    const row = rows[0] as Record<string, unknown>;
    await audit(client, organizationId, userId,
      "pfron.package.built", `package:${row.id as string}`,
      { period, version, totalSubsidyMinor: total });
    return {
      id: row.id as string,
      period: row.period as string,
      version: Number(row.version),
      status: row.status as string,
      totalSubsidyMinor: Number(row.total_subsidy_minor),
      filingDeadline: deadline,
      wnD: row.wn_d as Record<string, unknown>,
      infDP: row.inf_d_p as Record<string, unknown>,
      caseId: null,
      caseNumber: null,
    };
  });
}

export async function listPackages(
  pool: Pool,
  organizationId: string,
  userId: string,
): Promise<PfronPackageView[]> {
  return withTx(pool, async (client) => {
    const { rows } = await client.query(
      `select p.id, p.period, p.version, p.status, p.total_subsidy_minor,
              p.wn_d, p.inf_d_p, p.case_id, c.number as case_number
         from pfron_packages p
         left join cases c on c.id = p.case_id
        where p.organization_id = $1
        order by p.period desc, p.version desc`,
      [organizationId],
    );
    await audit(client, organizationId, userId,
      "pfron.packages.read", "pfron-packages", { count: rows.length });
    return (rows as Record<string, unknown>[]).map((row) => ({
      id: row.id as string,
      period: row.period as string,
      version: Number(row.version),
      status: row.status as string,
      totalSubsidyMinor: Number(row.total_subsidy_minor),
      filingDeadline: wnDFilingDeadline(row.period as string),
      wnD: row.wn_d as Record<string, unknown>,
      infDP: row.inf_d_p as Record<string, unknown>,
      caseId: (row.case_id as string | null) ?? null,
      caseNumber: (row.case_number as string | null) ?? null,
    }));
  });
}

/**
 * Rejestracja ręcznego złożenia w SODiR: status + dowód złożenia +
 * sprawa w rejestrze spraw (kategoria zus — sprawy świadczeń
 * publicznych; instytucja PFRON). SALDO nie udaje wysyłki.
 */
export async function markPackageSubmitted(
  pool: Pool,
  organizationId: string,
  userId: string,
  packageId: string,
  evidence: string,
): Promise<PfronPackageView> {
  if (!evidence?.trim()) {
    throw new PfronError(422, "Podaj dowód złożenia (np. numer UPO z SODiR albo opis potwierdzenia).");
  }
  const { rows: pkgRows } = await pool.query(
    `select id, period, status from pfron_packages
      where organization_id = $1 and id = $2`,
    [organizationId, packageId],
  );
  if (pkgRows.length === 0) throw new PfronError(404, "Nie znaleziono pakietu.");
  const pkg = pkgRows[0] as { period: string; status: string };
  if (pkg.status !== "prepared") {
    throw new PfronError(409, "Pakiet nie jest w statusie przygotowanym.");
  }
  const created = await createCase(pool, organizationId, userId, {
    title: `Wniosek Wn-D za ${pkg.period} — złożenie w SODiR (PFRON)`,
    category: "zus",
    institution: "PFRON (SODiR)",
    institutionKind: "other",
    summary:
      `Pakiet Wn-D + INF-D-P za ${pkg.period} złożony ręcznie w SODiR. ` +
      `Dowód złożenia: ${evidence.trim()}. Termin ustawowy: ${wnDFilingDeadline(pkg.period)}.`,
    priority: "normal",
  });
  return withTx(pool, async (client) => {
    const { rows } = await client.query(
      `update pfron_packages
          set status = 'submitted_manually', submitted_at = now(),
              submission_evidence = $3, case_id = $4, updated_at = now()
        where organization_id = $1 and id = $2
        returning id, period, version, status, total_subsidy_minor,
                  wn_d, inf_d_p, case_id`,
      [organizationId, packageId, evidence.trim(), created.id],
    );
    const row = rows[0] as Record<string, unknown>;
    await audit(client, organizationId, userId,
      "pfron.package.submitted_manually", `package:${packageId}`,
      { caseNumber: created.number });
    return {
      id: row.id as string,
      period: row.period as string,
      version: Number(row.version),
      status: row.status as string,
      totalSubsidyMinor: Number(row.total_subsidy_minor),
      filingDeadline: wnDFilingDeadline(row.period as string),
      wnD: row.wn_d as Record<string, unknown>,
      infDP: row.inf_d_p as Record<string, unknown>,
      caseId: created.id,
      caseNumber: created.number,
    };
  });
}

export async function markPackagePaid(
  pool: Pool,
  organizationId: string,
  userId: string,
  packageId: string,
): Promise<PfronPackageView> {
  return withTx(pool, async (client) => {
    const { rows } = await client.query(
      `update pfron_packages
          set status = 'paid_confirmed', confirmed_paid_at = now(),
              updated_at = now()
        where organization_id = $1 and id = $2
          and status = 'submitted_manually'
        returning id, period, version, status, total_subsidy_minor,
                  wn_d, inf_d_p, case_id`,
      [organizationId, packageId],
    );
    if (rows.length === 0) {
      throw new PfronError(409, "Wypłatę można potwierdzić tylko dla pakietu złożonego w SODiR.");
    }
    const row = rows[0] as Record<string, unknown>;
    await audit(client, organizationId, userId,
      "pfron.package.paid_confirmed", `package:${packageId}`);
    return {
      id: row.id as string,
      period: row.period as string,
      version: Number(row.version),
      status: row.status as string,
      totalSubsidyMinor: Number(row.total_subsidy_minor),
      filingDeadline: wnDFilingDeadline(row.period as string),
      wnD: row.wn_d as Record<string, unknown>,
      infDP: row.inf_d_p as Record<string, unknown>,
      caseId: (row.case_id as string | null) ?? null,
      caseNumber: null,
    };
  });
}

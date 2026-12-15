import type { Pool, PoolClient } from "pg";
import {
  consumptionCheck,
  mileageAmountMinor,
  mileageRateMinorPerKm,
  plateFoundInText,
  settleTrip,
  vehicleDeduction,
  type MealCounts,
  type TripSettlement,
  type UsageMode,
  type VehicleKind,
} from "@/domain/vehicles";
import { seedAccounts } from "@/server/accounting/service";
import { appendAudit } from "@/server/audit";

/**
 * SALDO VEHICLES & TRIPS service.
 *
 * Silnik reguł jest czysty (src/domain/vehicles.ts). Ten serwis dokłada
 * wyłącznie: ewidencję pojazdów, PROPOZYCJE przypisania prawdziwych
 * faktur kosztowych (purchase_invoice_data z KSeF/OCR) do pojazdu —
 * zatwierdzane przez człowieka — import transakcji kart paliwowych
 * CSV, ewidencję przebiegu, delegacje jako sprawy oraz PROPOZYCJE
 * dekretacji kosztów pojazdu (zatwierdza człowiek w silniku
 * dekretacji). SALDO niczego nie księguje samo i nie wymyśla kosztów:
 * koszt pojazdu istnieje tylko jako prawdziwa faktura kosztowa.
 */

export class VehiclesError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function audit(
  client: PoolClient,
  organizationId: string,
  userId: string,
  action: string,
  subject: string,
  details: Record<string, string> = {},
): Promise<void> {
  await appendAudit(client, {
    organizationId,
    actor: `user:${userId}`,
    action,
    subject,
    details,
    occurredAt: new Date().toISOString(),
  });
}

/* -------------------------------- Pojazdy ------------------------------- */

export interface VehicleRow {
  id: string;
  registrationNumber: string;
  make: string | null;
  model: string | null;
  vehicleKind: VehicleKind;
  engineCapacityCm3: number | null;
  ownership: string;
  usageMode: UsageMode;
  vat26Filed: boolean;
  vat26FiledOn: string | null;
  mileageLogKept: boolean;
  fuelNormL100km: number | null;
  assignedEmployeeId: string | null;
  assignedEmployeeName: string | null;
  status: string;
}

export async function listVehicles(pool: Pool, organizationId: string): Promise<VehicleRow[]> {
  const { rows } = await pool.query(
    `select v.id, v.registration_number, v.make, v.model, v.vehicle_kind,
            v.engine_capacity_cm3, v.ownership, v.usage_mode,
            v.vat26_filed, v.vat26_filed_on::text as vat26_filed_on,
            v.mileage_log_kept, v.fuel_consumption_norm_l100km,
            v.assigned_employee_id, v.status,
            nullif(trim(coalesce(e.first_name,'') || ' ' || coalesce(e.last_name,'')), '') as employee_name
       from vehicles v
       left join employees e on e.id = v.assigned_employee_id
      where v.organization_id = $1
      order by v.registration_number`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    registrationNumber: r.registration_number as string,
    make: (r.make as string | null) ?? null,
    model: (r.model as string | null) ?? null,
    vehicleKind: r.vehicle_kind as VehicleKind,
    engineCapacityCm3: (r.engine_capacity_cm3 as number | null) ?? null,
    ownership: r.ownership as string,
    usageMode: r.usage_mode as UsageMode,
    vat26Filed: r.vat26_filed as boolean,
    vat26FiledOn: (r.vat26_filed_on as string | null) ?? null,
    mileageLogKept: r.mileage_log_kept as boolean,
    fuelNormL100km: r.fuel_consumption_norm_l100km == null ? null : Number(r.fuel_consumption_norm_l100km),
    assignedEmployeeId: (r.assigned_employee_id as string | null) ?? null,
    assignedEmployeeName: (r.employee_name as string | null) ?? null,
    status: r.status as string,
  }));
}

const VEHICLE_KINDS: readonly string[] = ["passenger_car", "truck", "motorcycle", "moped", "other"];
const OWNERSHIPS: readonly string[] = ["owned", "leasing", "rental", "lent", "employee_private"];
const USAGE_MODES: readonly string[] = ["business_only", "mixed", "private_with_log"];

export async function createVehicle(
  pool: Pool,
  input: {
    organizationId: string; userId: string;
    registrationNumber: string; make?: string | null; model?: string | null;
    vehicleKind: string; engineCapacityCm3?: number | null;
    ownership: string; usageMode: string;
    vat26Filed?: boolean; vat26FiledOn?: string | null;
    mileageLogKept?: boolean; fuelNormL100km?: number | null;
    assignedEmployeeId?: string | null;
  },
): Promise<{ id: string }> {
  const registration = input.registrationNumber.trim().toUpperCase();
  if (registration.length < 4) throw new VehiclesError(422, "Podaj numer rejestracyjny pojazdu.");
  if (!VEHICLE_KINDS.includes(input.vehicleKind)) throw new VehiclesError(422, "Nieznany rodzaj pojazdu.");
  if (!OWNERSHIPS.includes(input.ownership)) throw new VehiclesError(422, "Nieznana forma własności/używania.");
  if (!USAGE_MODES.includes(input.usageMode)) throw new VehiclesError(422, "Nieznany sposób używania pojazdu.");
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into vehicles
         (organization_id, registration_number, make, model, vehicle_kind,
          engine_capacity_cm3, ownership, usage_mode, vat26_filed,
          vat26_filed_on, mileage_log_kept, fuel_consumption_norm_l100km,
          assigned_employee_id, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       returning id`,
      [
        input.organizationId, registration,
        input.make?.trim() || null, input.model?.trim() || null,
        input.vehicleKind, input.engineCapacityCm3 ?? null,
        input.ownership, input.usageMode, input.vat26Filed ?? false,
        input.vat26FiledOn ?? null, input.mileageLogKept ?? false,
        input.fuelNormL100km ?? null, input.assignedEmployeeId ?? null,
        input.userId,
      ],
    );
    const id = (rows[0] as { id: string }).id;
    await audit(client, input.organizationId, input.userId, "vehicle.created", `vehicle:${id}`, { registration });
    await client.query("commit");
    return { id };
  } catch (error) {
    await client.query("rollback");
    if ((error as { code?: string }).code === "23505") {
      throw new VehiclesError(409, "Pojazd o tym numerze rejestracyjnym już istnieje w organizacji.");
    }
    throw error;
  } finally {
    client.release();
  }
}

async function getVehicle(pool: Pool, organizationId: string, vehicleId: string): Promise<VehicleRow> {
  const vehicles = await listVehicles(pool, organizationId);
  const vehicle = vehicles.find((v) => v.id === vehicleId);
  if (!vehicle) throw new VehiclesError(404, "Nie znaleziono pojazdu w tej organizacji.");
  return vehicle;
}

/* --------------------------- Koszty i paliwo ---------------------------- */

export interface PurchaseCostOption {
  documentId: string;
  sellerName: string | null;
  invoiceNumber: string | null;
  issueDate: string | null;
  netMinor: number | null;
  vatMinor: number | null;
  grossMinor: number | null;
  proposedVehicleId: string | null;
  proposalBasis: string | null;
}

export async function listPurchaseCosts(
  pool: Pool,
  organizationId: string,
  vehicles: readonly VehicleRow[],
): Promise<PurchaseCostOption[]> {
  const { rows } = await pool.query(
    `select p.document_id, p.seller_name, p.invoice_number,
            p.issue_date::text as issue_date, p.net_minor, p.vat_minor,
            p.gross_minor,
            coalesce(x.raw_text, '') || ' ' || coalesce(x.fields::text, '') as raw_text
       from purchase_invoice_data p
       left join document_extractions x on x.document_id = p.document_id
      where p.organization_id = $1 and p.extraction_status = 'extracted'
      order by p.issue_date desc nulls last
      limit 200`,
    [organizationId],
  );
  const { rows: assigned } = await pool.query(
    `select document_id from vehicle_costs where organization_id = $1 and assignment_status in ('proposed','confirmed')`,
    [organizationId],
  );
  const assignedDocs = new Set((assigned as { document_id: string }[]).map((r) => r.document_id));
  const result: PurchaseCostOption[] = [];
  for (const r of rows as Record<string, unknown>[]) {
    const documentId = r.document_id as string;
    if (assignedDocs.has(documentId)) continue;
    const haystack = `${r.raw_text as string} ${r.invoice_number ?? ""} ${r.seller_name ?? ""}`;
    let proposedVehicleId: string | null = null;
    let proposalBasis: string | null = null;
    for (const v of vehicles) {
      if (plateFoundInText(haystack, v.registrationNumber)) {
        proposedVehicleId = v.id;
        proposalBasis = `Numer rejestracyjny ${v.registrationNumber} znaleziony w treści dokumentu (KSeF/OCR) — propozycja, wymaga potwierdzenia człowieka.`;
        break;
      }
    }
    result.push({
      documentId,
      sellerName: (r.seller_name as string | null) ?? null,
      invoiceNumber: (r.invoice_number as string | null) ?? null,
      issueDate: (r.issue_date as string | null) ?? null,
      netMinor: r.net_minor == null ? null : Number(r.net_minor),
      vatMinor: r.vat_minor == null ? null : Number(r.vat_minor),
      grossMinor: r.gross_minor == null ? null : Number(r.gross_minor),
      proposedVehicleId,
      proposalBasis,
    });
  }
  return result;
}

export interface VehicleCostRow {
  id: string;
  vehicleId: string;
  documentId: string;
  costKind: string;
  assignmentStatus: string;
  assignmentBasis: string | null;
  liters: number | null;
  sellerName: string | null;
  invoiceNumber: string | null;
  issueDate: string | null;
  netMinor: number | null;
  vatMinor: number | null;
  grossMinor: number | null;
  proposalId: string | null;
}

export async function listVehicleCosts(pool: Pool, organizationId: string): Promise<VehicleCostRow[]> {
  const { rows } = await pool.query(
    `select c.id, c.vehicle_id, c.document_id, c.cost_kind,
            c.assignment_status, c.assignment_basis, c.liters, c.proposal_id,
            p.seller_name, p.invoice_number, p.issue_date::text as issue_date,
            p.net_minor, p.vat_minor, p.gross_minor
       from vehicle_costs c
       join purchase_invoice_data p on p.document_id = c.document_id
      where c.organization_id = $1
      order by p.issue_date desc nulls last, c.created_at desc
      limit 300`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    vehicleId: r.vehicle_id as string,
    documentId: r.document_id as string,
    costKind: r.cost_kind as string,
    assignmentStatus: r.assignment_status as string,
    assignmentBasis: (r.assignment_basis as string | null) ?? null,
    liters: r.liters == null ? null : Number(r.liters),
    sellerName: (r.seller_name as string | null) ?? null,
    invoiceNumber: (r.invoice_number as string | null) ?? null,
    issueDate: (r.issue_date as string | null) ?? null,
    netMinor: r.net_minor == null ? null : Number(r.net_minor),
    vatMinor: r.vat_minor == null ? null : Number(r.vat_minor),
    grossMinor: r.gross_minor == null ? null : Number(r.gross_minor),
    proposalId: (r.proposal_id as string | null) ?? null,
  }));
}

const COST_KINDS: readonly string[] = ["fuel", "service", "insurance", "tires", "other"];

export async function assignCost(
  pool: Pool,
  input: {
    organizationId: string; userId: string; vehicleId: string;
    documentId: string; costKind: string; liters?: number | null;
    basis?: string | null;
  },
): Promise<{ id: string }> {
  if (!COST_KINDS.includes(input.costKind)) throw new VehiclesError(422, "Nieznany rodzaj kosztu pojazdu.");
  await getVehicle(pool, input.organizationId, input.vehicleId);
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows: docRows } = await client.query(
      `select document_id from purchase_invoice_data
        where organization_id = $1 and document_id = $2 and extraction_status = 'extracted'`,
      [input.organizationId, input.documentId],
    );
    if (docRows.length === 0) {
      throw new VehiclesError(404, "Nie znaleziono faktury kosztowej (KSeF/OCR) w tej organizacji.");
    }
    const { rows } = await client.query(
      `insert into vehicle_costs
         (organization_id, vehicle_id, document_id, cost_kind,
          assignment_status, assignment_basis, liters, created_by)
       values ($1,$2,$3,$4,'proposed',$5,$6,$7)
       returning id`,
      [
        input.organizationId, input.vehicleId, input.documentId, input.costKind,
        input.basis ?? "Przypisanie ręczne przez użytkownika — do potwierdzenia.",
        input.liters ?? null, input.userId,
      ],
    );
    const id = (rows[0] as { id: string }).id;
    await audit(client, input.organizationId, input.userId, "vehicle.cost_assignment_proposed", `vehicle-cost:${id}`, { costKind: input.costKind });
    await client.query("commit");
    return { id };
  } catch (error) {
    await client.query("rollback");
    if ((error as { code?: string }).code === "23505") {
      throw new VehiclesError(409, "Ta faktura jest już przypisana do tego pojazdu.");
    }
    if (error instanceof VehiclesError) throw error;
    throw error;
  } finally {
    client.release();
  }
}

export async function decideCostAssignment(
  pool: Pool,
  input: { organizationId: string; userId: string; costId: string; decision: "confirmed" | "rejected" },
): Promise<{ ok: true }> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rowCount } = await client.query(
      `update vehicle_costs
          set assignment_status = $3, decided_by = $4, decided_at = now()
        where organization_id = $1 and id = $2 and assignment_status = 'proposed'`,
      [input.organizationId, input.costId, input.decision, input.userId],
    );
    if (rowCount === 0) throw new VehiclesError(404, "Nie znaleziono oczekującej propozycji przypisania kosztu.");
    await audit(client, input.organizationId, input.userId, `vehicle.cost_assignment_${input.decision}`, `vehicle-cost:${input.costId}`);
    await client.query("commit");
    return { ok: true };
  } catch (error) {
    await client.query("rollback");
    if (error instanceof VehiclesError) throw error;
    throw error;
  } finally {
    client.release();
  }
}

/** Odliczenie podatkowe dla potwierdzonego kosztu (czysty silnik). */
export async function deductionForCost(pool: Pool, organizationId: string, costId: string) {
  const costs = await listVehicleCosts(pool, organizationId);
  const cost = costs.find((c) => c.id === costId);
  if (!cost) throw new VehiclesError(404, "Nie znaleziono kosztu pojazdu.");
  const vehicle = await getVehicle(pool, organizationId, cost.vehicleId);
  const year = cost.issueDate ? Number(cost.issueDate.slice(0, 4)) : new Date().getFullYear();
  return vehicleDeduction({
    year,
    vehicleKind: vehicle.vehicleKind,
    usageMode: vehicle.usageMode,
    vat26Filed: vehicle.vat26Filed,
    mileageLogKept: vehicle.mileageLogKept,
    netMinor: cost.netMinor ?? 0,
    vatMinor: cost.vatMinor ?? 0,
  });
}

/**
 * Propozycja dekretacji potwierdzonego kosztu pojazdu:
 * Wn 401 Zużycie materiałów (część kosztowa po limitach) /
 * Wn 222 VAT naliczony (VAT odliczony) /
 * Wn 761 Pozostałe koszty operacyjne (część poza limitem, gdy występuje) /
 * Ma 240 Pozostałe rozrachunki (zobowiązanie z faktury, brutto).
 * Tylko propozycja — zatwierdza człowiek. Brak kont = jawna odmowa.
 */
export async function proposeCostPosting(
  pool: Pool,
  input: { organizationId: string; userId: string; costId: string },
): Promise<{ proposalCreated: boolean }> {
  const costs = await listVehicleCosts(pool, input.organizationId);
  const cost = costs.find((c) => c.id === input.costId);
  if (!cost) throw new VehiclesError(404, "Nie znaleziono kosztu pojazdu.");
  if (cost.assignmentStatus !== "confirmed") {
    throw new VehiclesError(422, "Dekretację można zaproponować wyłącznie dla potwierdzonego przypisania kosztu.");
  }
  if (cost.proposalId) throw new VehiclesError(409, "Ten koszt ma już propozycję dekretacji.");
  const deduction = await deductionForCost(pool, input.organizationId, input.costId);
  if (deduction.status !== "computed" || deduction.incomeCostMinor == null || deduction.vatDeductibleMinor == null) {
    throw new VehiclesError(422, deduction.reasons[0] ?? "Odliczenia nie da się policzyć dla tego kosztu.");
  }
  const gross = cost.grossMinor ?? (cost.netMinor ?? 0) + (cost.vatMinor ?? 0);
  const lines = [
    { accountCode: "401", debitMinor: deduction.incomeCostMinor, creditMinor: 0 },
    ...(deduction.vatDeductibleMinor > 0
      ? [{ accountCode: "222", debitMinor: deduction.vatDeductibleMinor, creditMinor: 0 }]
      : []),
    { accountCode: "240", debitMinor: 0, creditMinor: gross },
  ];
  const debitSum = lines.reduce((a, l) => a + l.debitMinor, 0);
  if (debitSum !== gross) {
    // Część kosztu poza limitem nie znika: księgujemy ją na konto
    // kosztów niepodatkowych 761, żeby propozycja zawsze się bilansowała.
    lines.splice(lines.length - 1, 0, { accountCode: "761", debitMinor: gross - debitSum, creditMinor: 0 });
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await seedAccounts(client, input.organizationId);
    const { rows: accountRows } = await client.query(
      `select code from accounts where organization_id = $1 and code = any($2::text[])`,
      [input.organizationId, lines.map((l) => l.accountCode)],
    );
    const have = new Set((accountRows as { code: string }[]).map((r) => r.code));
    const missing = lines.map((l) => l.accountCode).filter((c) => !have.has(c));
    if (missing.length > 0) {
      throw new VehiclesError(422, `Organizacja nie prowadzi pełnej księgowości z kontami ${missing.join(", ")} — propozycja dekretacji kosztu pojazdu jest niedostępna.`);
    }
    const result = await client.query(
      `insert into posting_proposals
         (organization_id, source_type, source_id, source_key, period,
          entry_date, description, lines, justification, evidence, confidence,
          counterparty_key, counterparty_label, cost_account_code)
       values ($1, 'vehicle-cost', $2, $3, $4, $5, $6, $7, $8, '[]'::jsonb, 0.9,
               null, $9, '401')
       on conflict (organization_id, source_key)
         where status in ('proposed', 'approved', 'posted') do nothing
       returning id`,
      [
        input.organizationId, cost.id, `vehicle-cost:${cost.id}`,
        (cost.issueDate ?? new Date().toISOString().slice(0, 10)).slice(0, 7),
        cost.issueDate ?? new Date().toISOString().slice(0, 10),
        `Koszt pojazdu (${cost.costKind}) — faktura ${cost.invoiceNumber ?? ""} ${cost.sellerName ?? ""}`.trim(),
        JSON.stringify(lines),
        `Odliczenie policzone silnikiem reguł ${deduction.ruleVersion}: VAT ${deduction.vatPct}%, koszt uzyskania ${deduction.incomePct}% (podstawy prawne w docs/VEHICLES_TRIPS.md). Propozycja — wymaga zatwierdzenia człowieka.`,
        cost.sellerName ?? "dostawca",
      ],
    );
    const proposalId = (result.rows[0] as { id?: string } | undefined)?.id ?? null;
    if (proposalId) {
      await client.query(`update vehicle_costs set proposal_id = $2 where id = $1`, [cost.id, proposalId]);
    }
    await audit(client, input.organizationId, input.userId, "vehicle.cost_posting_proposed", `vehicle-cost:${cost.id}`, { proposalCreated: String(Boolean(proposalId)) });
    await client.query("commit");
    return { proposalCreated: Boolean(proposalId) };
  } catch (error) {
    await client.query("rollback");
    if (error instanceof VehiclesError) throw error;
    throw error;
  } finally {
    client.release();
  }
}

/* ------------------------------ Karty paliwowe -------------------------- */

export interface FuelCardRow {
  id: string;
  vehicleId: string | null;
  cardLabel: string;
  transactedAt: string;
  station: string | null;
  liters: number;
  grossMinor: number;
  odometerKm: number | null;
}

export async function listFuelCardTransactions(pool: Pool, organizationId: string): Promise<FuelCardRow[]> {
  const { rows } = await pool.query(
    `select id, vehicle_id, card_label, transacted_at::text as transacted_at,
            station, liters, gross_minor, odometer_km
       from fuel_card_transactions
      where organization_id = $1
      order by transacted_at desc, created_at desc
      limit 500`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    vehicleId: (r.vehicle_id as string | null) ?? null,
    cardLabel: r.card_label as string,
    transactedAt: r.transacted_at as string,
    station: (r.station as string | null) ?? null,
    liters: Number(r.liters),
    grossMinor: Number(r.gross_minor),
    odometerKm: (r.odometer_km as number | null) ?? null,
  }));
}

function parseCsv(text: string): string[][] {
  const delimiter = text.includes(";") ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/\r\n/g, "\n");
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(field); field = ""; }
    else if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else field += ch;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}

function parseMinor(text: string): number | null {
  const normalized = text.replace(/\s/g, "").replace(",", ".");
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 100);
}

function parseDecimal(text: string): number | null {
  const value = Number(text.replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(value) && value > 0 ? value : null;
}

export interface FuelCardImportResult {
  imported: number;
  duplicates: number;
  errors: { line: number; reason: string }[];
}

/**
 * Import CSV karty paliwowej. Kolumny rozpoznawane po nagłówkach PL/EN:
 * data, stacja, litry, kwota brutto, licznik, karta, rejestracja.
 * Wiersz bez rozpoznanego pojazdu zostaje bez przypisania (jawnie),
 * duplikaty po śladzie wiersza są pomijane i raportowane.
 */
export async function importFuelCardCsv(
  pool: Pool,
  input: { organizationId: string; userId: string; csv: string; cardLabel: string },
): Promise<FuelCardImportResult> {
  const rows = parseCsv(input.csv);
  if (rows.length < 2) throw new VehiclesError(422, "Plik CSV musi mieć nagłówek i co najmniej jeden wiersz danych.");
  const header = (rows[0] as string[]).map((h) => h.trim().toLowerCase());
  const col = (...names: string[]) => header.findIndex((h) => names.some((n) => h.includes(n)));
  const idxDate = col("data", "date");
  const idxLiters = col("litry", "liters", "ilość", "ilosc");
  const idxGross = col("brutto", "kwota", "amount", "wartość");
  const idxStation = col("stacja", "station");
  const idxOdometer = col("licznik", "odometer", "przebieg");
  const idxPlate = col("rejestrac", "plate", "pojazd");
  if (idxDate < 0 || idxLiters < 0 || idxGross < 0) {
    throw new VehiclesError(422, "CSV musi zawierać kolumny: data, litry, kwota brutto (nagłówki PL lub EN).");
  }
  const vehicles = await listVehicles(pool, input.organizationId);
  const byPlate = new Map(vehicles.map((v) => [v.registrationNumber.replace(/[^A-Z0-9]/g, ""), v.id]));
  const result: FuelCardImportResult = { imported: 0, duplicates: 0, errors: [] };
  const client = await pool.connect();
  try {
    await client.query("begin");
    for (let i = 1; i < rows.length; i += 1) {
      const cells = rows[i] as string[];
      const get = (idx: number) => (idx >= 0 ? (cells[idx] ?? "").trim() : "");
      const dateRaw = get(idxDate);
      const date = dateRaw.slice(0, 10);
      const liters = parseDecimal(get(idxLiters));
      const grossMinor = parseMinor(get(idxGross));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || liters == null || grossMinor == null) {
        result.errors.push({ line: i + 1, reason: "Nierozpoznana data, litry albo kwota brutto." });
        continue;
      }
      const plate = get(idxPlate).toUpperCase().replace(/[^A-Z0-9]/g, "");
      const vehicleId = plate ? (byPlate.get(plate) ?? null) : null;
      const odometerRaw = get(idxOdometer);
      const odometer = odometerRaw ? Number(odometerRaw.replace(/\s/g, "")) : null;
      const fingerprint = [input.cardLabel, date, get(idxStation), liters, grossMinor, plate].join("|");
      const inserted = await client.query(
        `insert into fuel_card_transactions
           (organization_id, vehicle_id, card_label, transacted_at, station,
            liters, gross_minor, odometer_km, row_fingerprint, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         on conflict (organization_id, row_fingerprint) do nothing`,
        [
          input.organizationId, vehicleId, input.cardLabel, date,
          get(idxStation) || null, liters, grossMinor,
          Number.isFinite(odometer) ? odometer : null, fingerprint, input.userId,
        ],
      );
      if ((inserted.rowCount ?? 0) > 0) result.imported += 1;
      else result.duplicates += 1;
    }
    await audit(client, input.organizationId, input.userId, "vehicle.fuel_card_imported", `fuel-card:${input.cardLabel}`, {
      imported: String(result.imported), duplicates: String(result.duplicates), errors: String(result.errors.length),
    });
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/** Spalanie pojazdu z faktur paliwowych i transakcji kart (litry) oraz
 * przebiegu z ewidencji kilometrówki i odczytów licznika kart. */
export async function consumptionForVehicle(pool: Pool, organizationId: string, vehicleId: string) {
  const vehicle = await getVehicle(pool, organizationId, vehicleId);
  const { rows: litRows } = await pool.query(
    `select
       coalesce((select sum(c.liters) from vehicle_costs c
                  where c.organization_id = $1 and c.vehicle_id = $2
                    and c.cost_kind = 'fuel' and c.assignment_status = 'confirmed'
                    and c.liters is not null), 0)
       + coalesce((select sum(t.liters) from fuel_card_transactions t
                  where t.organization_id = $1 and t.vehicle_id = $2), 0) as liters,
       coalesce((select sum(m.km) from mileage_entries m
                  where m.organization_id = $1 and m.vehicle_id = $2), 0) as km_log,
       coalesce((select max(t.odometer_km) - min(t.odometer_km)
                   from fuel_card_transactions t
                  where t.organization_id = $1 and t.vehicle_id = $2
                    and t.odometer_km is not null), 0) as km_odo`,
    [organizationId, vehicleId],
  );
  const row = litRows[0] as { liters: string; km_log: string; km_odo: string };
  const liters = Number(row.liters);
  const km = Math.max(Number(row.km_log), Number(row.km_odo));
  return consumptionCheck({ normL100km: vehicle.fuelNormL100km, totalLiters: liters, totalKm: km });
}

/* ------------------------------ Kilometrówka ---------------------------- */

export interface MileageRow {
  id: string;
  vehicleId: string;
  employeeId: string | null;
  entryDate: string;
  routeFrom: string;
  routeTo: string;
  purpose: string;
  km: number;
  rateMinorPerKm: number;
  amountMinor: number;
  ruleVersion: string;
}

export async function listMileage(pool: Pool, organizationId: string): Promise<MileageRow[]> {
  const { rows } = await pool.query(
    `select id, vehicle_id, employee_id, entry_date::text as entry_date,
            route_from, route_to, purpose, km, rate_minor_per_km,
            amount_minor, rule_version
       from mileage_entries
      where organization_id = $1
      order by entry_date desc, created_at desc
      limit 500`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    vehicleId: r.vehicle_id as string,
    employeeId: (r.employee_id as string | null) ?? null,
    entryDate: r.entry_date as string,
    routeFrom: r.route_from as string,
    routeTo: r.route_to as string,
    purpose: r.purpose as string,
    km: Number(r.km),
    rateMinorPerKm: Number(r.rate_minor_per_km),
    amountMinor: Number(r.amount_minor),
    ruleVersion: r.rule_version as string,
  }));
}

export async function addMileageEntry(
  pool: Pool,
  input: {
    organizationId: string; userId: string; vehicleId: string;
    employeeId?: string | null; entryDate: string;
    routeFrom: string; routeTo: string; purpose: string; km: number;
  },
): Promise<{ id: string; amountMinor: number; rateMinorPerKm: number }> {
  const vehicle = await getVehicle(pool, input.organizationId, input.vehicleId);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.entryDate)) throw new VehiclesError(422, "Podaj datę przejazdu (YYYY-MM-DD).");
  if (!(input.km > 0)) throw new VehiclesError(422, "Przebieg musi być dodatni.");
  const rate = mileageRateMinorPerKm({
    vehicleKind: vehicle.vehicleKind,
    engineCapacityCm3: vehicle.engineCapacityCm3,
    date: input.entryDate,
  });
  if (rate == null) {
    throw new VehiclesError(422, "Nie da się ustalić stawki kilometrówki dla tego pojazdu (rozporządzenie określa stawki dla samochodów osobowych wg pojemności silnika, motocykli i motorowerów; uzupełnij pojemność silnika).");
  }
  const kmTenths = Math.round(input.km * 10);
  const amountMinor = mileageAmountMinor(kmTenths, rate);
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into mileage_entries
         (organization_id, vehicle_id, employee_id, entry_date, route_from,
          route_to, purpose, km, rate_minor_per_km, amount_minor,
          rule_version, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       returning id`,
      [
        input.organizationId, input.vehicleId, input.employeeId ?? vehicle.assignedEmployeeId,
        input.entryDate, input.routeFrom.trim(), input.routeTo.trim(),
        input.purpose.trim(), input.km, rate, amountMinor,
        "MILEAGE-2023.1", input.userId,
      ],
    );
    const id = (rows[0] as { id: string }).id;
    await audit(client, input.organizationId, input.userId, "vehicle.mileage_added", `mileage:${id}`, { amountMinor: String(amountMinor) });
    await client.query("commit");
    return { id, amountMinor, rateMinorPerKm: rate };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function createRouteTemplate(
  pool: Pool,
  input: {
    organizationId: string; userId: string; label: string;
    vehicleId?: string | null; routeFrom: string; routeTo: string;
    purpose: string; km: number;
  },
): Promise<{ id: string }> {
  if (!input.label.trim()) throw new VehiclesError(422, "Podaj nazwę szablonu trasy.");
  if (!(input.km > 0)) throw new VehiclesError(422, "Przebieg trasy musi być dodatni.");
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into mileage_route_templates
         (organization_id, vehicle_id, label, route_from, route_to, purpose, km, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [input.organizationId, input.vehicleId ?? null, input.label.trim(), input.routeFrom.trim(), input.routeTo.trim(), input.purpose.trim(), input.km, input.userId],
    );
    const id = (rows[0] as { id: string }).id;
    await audit(client, input.organizationId, input.userId, "vehicle.route_template_created", `route-template:${id}`);
    await client.query("commit");
    return { id };
  } catch (error) {
    await client.query("rollback");
    if ((error as { code?: string }).code === "23505") throw new VehiclesError(409, "Szablon trasy o tej nazwie już istnieje.");
    throw error;
  } finally {
    client.release();
  }
}

export async function listRouteTemplates(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select id, vehicle_id, label, route_from, route_to, purpose, km
       from mileage_route_templates where organization_id = $1 order by label`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    vehicleId: (r.vehicle_id as string | null) ?? null,
    label: r.label as string,
    routeFrom: r.route_from as string,
    routeTo: r.route_to as string,
    purpose: r.purpose as string,
    km: Number(r.km),
  }));
}

/** Miesięczne zestawienie kilometrówki jako dokument tekstowy (dowód). */
export async function mileageMonthlySummary(
  pool: Pool,
  organizationId: string,
  vehicleId: string,
  period: string, // YYYY-MM
): Promise<{ text: string; totalKm: number; totalMinor: number; entries: MileageRow[] }> {
  const vehicle = await getVehicle(pool, organizationId, vehicleId);
  const entries = (await listMileage(pool, organizationId)).filter(
    (e) => e.vehicleId === vehicleId && e.entryDate.startsWith(period),
  );
  const totalKm = entries.reduce((a, e) => a + e.km, 0);
  const totalMinor = entries.reduce((a, e) => a + e.amountMinor, 0);
  const lines = [
    `EWIDENCJA PRZEBIEGU POJAZDU — ZESTAWIENIE MIESIĘCZNE ${period}`,
    `Pojazd: ${vehicle.registrationNumber}${vehicle.make ? ` ${vehicle.make}` : ""}${vehicle.model ? ` ${vehicle.model}` : ""}, pojemność silnika: ${vehicle.engineCapacityCm3 ?? "—"} cm³`,
    `Stawki: rozporządzenie Ministra Infrastruktury z 25.03.2002 r. (Dz.U. nr 27 poz. 271 z późn. zm.), reguły MILEAGE-2023.1`,
    "",
    ...entries.map((e) => `${e.entryDate} | ${e.routeFrom} → ${e.routeTo} | ${e.purpose} | ${e.km} km × ${(e.rateMinorPerKm / 100).toFixed(2)} zł = ${(e.amountMinor / 100).toFixed(2)} zł`),
    "",
    `RAZEM: ${Math.round(totalKm * 10) / 10} km, ${(totalMinor / 100).toFixed(2)} zł do rozliczenia`,
    "Dokument wygenerowany przez SALDO z ewidencji przebiegu; rozliczenie z pracownikiem/właścicielem następuje poza systemem (lista płac lub rozliczenie JDG).",
  ];
  return { text: lines.join("\n"), totalKm, totalMinor, entries };
}

/* -------------------------------- Delegacje ----------------------------- */

export interface TripRow {
  id: string;
  caseId: string | null;
  employeeId: string | null;
  travelerLabel: string;
  purpose: string;
  destination: string;
  countryCode: string;
  transport: string;
  vehicleId: string | null;
  startsAt: string;
  endsAt: string;
  advanceMinor: number;
  advanceCurrency: string;
  status: string;
  settlement: TripSettlement | null;
}

export async function listTrips(pool: Pool, organizationId: string): Promise<TripRow[]> {
  const { rows } = await pool.query(
    `select id, case_id, employee_id, traveler_label, purpose, destination,
            country_code, transport, vehicle_id,
            starts_at::text as starts_at, ends_at::text as ends_at,
            advance_minor, advance_currency, status, settlement
       from business_trips
      where organization_id = $1
      order by starts_at desc
      limit 200`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    caseId: (r.case_id as string | null) ?? null,
    employeeId: (r.employee_id as string | null) ?? null,
    travelerLabel: r.traveler_label as string,
    purpose: r.purpose as string,
    destination: r.destination as string,
    countryCode: r.country_code as string,
    transport: r.transport as string,
    vehicleId: (r.vehicle_id as string | null) ?? null,
    startsAt: r.starts_at as string,
    endsAt: r.ends_at as string,
    advanceMinor: Number(r.advance_minor),
    advanceCurrency: r.advance_currency as string,
    status: r.status as string,
    settlement: (r.settlement as TripSettlement | null) ?? null,
  }));
}

const TRANSPORTS: readonly string[] = ["car", "train", "plane", "bus", "other"];

export async function createTrip(
  pool: Pool,
  input: {
    organizationId: string; userId: string;
    employeeId?: string | null; travelerLabel: string;
    purpose: string; destination: string; countryCode?: string;
    transport: string; vehicleId?: string | null;
    startsAt: string; endsAt: string;
    advanceMinor?: number; advanceCurrency?: string;
  },
): Promise<{ id: string; caseId: string }> {
  if (!TRANSPORTS.includes(input.transport)) throw new VehiclesError(422, "Nieznany środek transportu.");
  if (Date.parse(input.endsAt) <= Date.parse(input.startsAt)) throw new VehiclesError(422, "Delegacja musi kończyć się po rozpoczęciu.");
  if (!input.travelerLabel.trim()) throw new VehiclesError(422, "Podaj osobę delegowaną.");
  const client = await pool.connect();
  try {
    await client.query("begin");
    // Delegacja jako sprawa z terminem rozliczenia typowanym UCZCIWIE
    // jako wewnętrzny (14 dni po zakończeniu — praktyka z rozporządzenia
    // o podróżach służbowych, które wprost wiąże jednostki budżetowe).
    const year = new Date().getFullYear();
    const { rows: countRows } = await client.query(
      `select count(*)::int as n from cases where organization_id = $1 and number like $2`,
      [input.organizationId, `SPRAWA/${year}/%`],
    );
    const number = `SPRAWA/${year}/${(countRows[0] as { n: number }).n + 1}`;
    const settleBy = new Date(Date.parse(input.endsAt) + 14 * 86_400_000).toISOString().slice(0, 10);
    const { rows: caseRows } = await client.query(
      `insert into cases (organization_id, number, title, category, summary, created_by)
       values ($1,$2,$3,'company',$4,$5) returning id`,
      [
        input.organizationId, number,
        `Delegacja: ${input.destination} — ${input.travelerLabel}`,
        `Polecenie wyjazdu służbowego: ${input.purpose}. Rozliczenie do ${settleBy} (termin wewnętrzny organizacji).`,
        input.userId,
      ],
    );
    const caseId = (caseRows[0] as { id: string }).id;
    await client.query(
      `insert into case_deadlines
         (organization_id, case_id, title, due_date, kind, source, confirmed, created_by)
       values ($1,$2,$3,$4,'internal',$5,true,$6)`,
      [
        input.organizationId, caseId,
        "Rozliczenie delegacji (14 dni po zakończeniu)",
        settleBy,
        "Termin wewnętrzny organizacji; 14 dni z § 5 rozporządzenia o podróżach służbowych (t.j. Dz.U. 2023 poz. 2190) wiąże wprost jednostki budżetowe — dla pracodawcy prywatnego to przyjęta praktyka, nie termin ustawowy.",
        input.userId,
      ],
    );
    const { rows } = await client.query(
      `insert into business_trips
         (organization_id, case_id, employee_id, traveler_label, purpose,
          destination, country_code, transport, vehicle_id, starts_at,
          ends_at, advance_minor, advance_currency, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       returning id`,
      [
        input.organizationId, caseId, input.employeeId ?? null,
        input.travelerLabel.trim(), input.purpose.trim(), input.destination.trim(),
        (input.countryCode ?? "PL").toUpperCase(), input.transport,
        input.vehicleId ?? null, input.startsAt, input.endsAt,
        input.advanceMinor ?? 0, input.advanceCurrency ?? "PLN", input.userId,
      ],
    );
    const id = (rows[0] as { id: string }).id;
    await audit(client, input.organizationId, input.userId, "trip.created", `trip:${id}`, { caseId });
    await client.query("commit");
    return { id, caseId };
  } catch (error) {
    await client.query("rollback");
    if (error instanceof VehiclesError) throw error;
    throw error;
  } finally {
    client.release();
  }
}

export async function addTripCost(
  pool: Pool,
  input: {
    organizationId: string; userId: string; tripId: string;
    costKind: string; costDate: string; amountMinor: number;
    currency?: string; documentId?: string | null; note?: string | null;
  },
): Promise<{ id: string }> {
  if (!["hotel", "transport", "other"].includes(input.costKind)) throw new VehiclesError(422, "Nieznany rodzaj kosztu delegacji.");
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor < 0) throw new VehiclesError(422, "Kwota kosztu musi być nieujemna (grosze).");
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows: tripRows } = await client.query(
      `select id from business_trips where organization_id = $1 and id = $2`,
      [input.organizationId, input.tripId],
    );
    if (tripRows.length === 0) throw new VehiclesError(404, "Nie znaleziono delegacji.");
    if (input.documentId) {
      const { rows: docRows } = await client.query(
        `select id from documents where organization_id = $1 and id = $2`,
        [input.organizationId, input.documentId],
      );
      if (docRows.length === 0) throw new VehiclesError(404, "Nie znaleziono dokumentu dowodowego w tej organizacji.");
    }
    const { rows } = await client.query(
      `insert into trip_costs
         (organization_id, trip_id, cost_kind, cost_date, amount_minor,
          currency, document_id, note, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [
        input.organizationId, input.tripId, input.costKind, input.costDate,
        input.amountMinor, input.currency ?? "PLN", input.documentId ?? null,
        input.note ?? null, input.userId,
      ],
    );
    const id = (rows[0] as { id: string }).id;
    await audit(client, input.organizationId, input.userId, "trip.cost_added", `trip-cost:${id}`, { tripId: input.tripId });
    await client.query("commit");
    return { id };
  } catch (error) {
    await client.query("rollback");
    if (error instanceof VehiclesError) throw error;
    throw error;
  } finally {
    client.release();
  }
}

export async function settleTripById(
  pool: Pool,
  input: {
    organizationId: string; userId: string; tripId: string;
    meals: MealCounts; nightsWithoutBill: number;
    includeLocalTransport: boolean; fxRateMillionths?: number | null;
  },
): Promise<TripSettlement> {
  const trips = await listTrips(pool, input.organizationId);
  const trip = trips.find((t) => t.id === input.tripId);
  if (!trip) throw new VehiclesError(404, "Nie znaleziono delegacji.");
  if (trip.status === "settled") throw new VehiclesError(409, "Delegacja jest już rozliczona.");
  const { rows: costRows } = await pool.query(
    `select cost_kind, amount_minor, currency from trip_costs
      where organization_id = $1 and trip_id = $2`,
    [input.organizationId, input.tripId],
  );
  const costs = costRows as { cost_kind: string; amount_minor: string; currency: string }[];
  const hotelCosts = costs.filter((c) => c.cost_kind === "hotel");
  const documentedHotelMinor = hotelCosts.reduce((a, c) => a + Number(c.amount_minor), 0);
  const otherDocumentedMinor = costs
    .filter((c) => c.cost_kind !== "hotel")
    .reduce((a, c) => a + Number(c.amount_minor), 0);
  const settlement = settleTrip({
    countryCode: trip.countryCode,
    startsAt: trip.startsAt,
    endsAt: trip.endsAt,
    meals: input.meals,
    nightsWithoutBill: input.nightsWithoutBill,
    includeLocalTransport: input.includeLocalTransport,
    documentedHotelMinor,
    hotelNightsDocumented: hotelCosts.length,
    otherDocumentedMinor,
    advanceMinor: trip.advanceMinor,
    fxRateMillionths: input.fxRateMillionths ?? null,
  });
  if (settlement.status !== "computed") {
    throw new VehiclesError(422, settlement.perDiem.note);
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update business_trips
          set status = 'settled', settlement = $3, settled_at = now(), settled_by = $4
        where organization_id = $1 and id = $2`,
      [input.organizationId, input.tripId, JSON.stringify(settlement), input.userId],
    );
    await audit(client, input.organizationId, input.userId, "trip.settled", `trip:${input.tripId}`, {
      differenceMinor: String(settlement.differenceMinor ?? ""),
      currency: settlement.currency,
    });
    await client.query("commit");
    return settlement;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function listEmployees(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select id, first_name, last_name from employees
      where organization_id = $1 and status = 'active'
      order by last_name, first_name`,
    [organizationId],
  );
  return (rows as { id: string; first_name: string; last_name: string }[]).map((r) => ({
    id: r.id,
    name: `${r.first_name} ${r.last_name}`.trim(),
  }));
}

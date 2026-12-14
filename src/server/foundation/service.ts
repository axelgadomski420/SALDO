import type { Pool, PoolClient } from "pg";
import {
  BENEFICIARY_GROUP_LABELS_PL,
  MEMBERSHIP_DUES_LEGAL_BASIS,
  NGO_SUBTYPE_LABELS_PL,
  NGO_SUBTYPES,
  assessRevenueScope,
  calculateBenefitTax,
  checkFoundingFund,
  nextAuditDueDate,
  planBenefitScenarios,
  validateAssetInput,
  validateBeneficiaryInput,
  validateDuesInput,
  type BenefitKind,
  type NgoSubtype,
} from "@/domain/family-foundation";
import { diffDays } from "@/domain/twin";
import { appendAudit } from "@/server/audit";
import { NgoError, requireNgoOrganization } from "@/server/ngo/service";

/**
 * SALDO FOUNDATION — podtypy i fundacja rodzinna: profil podtypu,
 * beneficjenci, spis mienia, świadczenia z wyliczeniem podatku,
 * składki członkowskie stowarzyszeń. Dostępne tylko dla kind=ngo;
 * podtyp zmienia reguły w ramach jednego profilu FOUNDATION.
 * Każda mutacja jest audytowana w swojej transakcji.
 */
export { NgoError };

async function audit(
  client: PoolClient,
  organizationId: string,
  actorUserId: string,
  action: string,
  subject: string,
  details: Record<string, string> = {},
): Promise<void> {
  await appendAudit(client, {
    organizationId,
    actor: actorUserId,
    action,
    subject,
    occurredAt: new Date().toISOString(),
    details,
  });
}

async function inTransaction<T>(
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

interface ProfileRow {
  subtype: string;
  registration_date: string | null;
  statutory_audit_required: boolean;
  last_audit_date: string | null;
}

async function loadProfile(
  pool: Pool,
  organizationId: string,
): Promise<ProfileRow> {
  const { rows } = await pool.query(
    `select subtype, registration_date::text, statutory_audit_required,
            last_audit_date::text
       from ngo_profiles where organization_id = $1`,
    [organizationId],
  );
  const row = rows[0] as ProfileRow | undefined;
  return (
    row ?? {
      subtype: "foundation",
      registration_date: null,
      statutory_audit_required: false,
      last_audit_date: null,
    }
  );
}

export async function getFoundation(
  pool: Pool,
  organizationId: string,
  today: string,
) {
  const org = await requireNgoOrganization(pool, organizationId);
  const profile = await loadProfile(pool, organizationId);
  const subtype = profile.subtype as NgoSubtype;

  const beneficiaries = (
    await pool.query(
      `select id, full_name, tax_group, relationship, proportion_bps,
              share_bps, status
         from family_beneficiaries
        where organization_id = $1 order by full_name`,
      [organizationId],
    )
  ).rows.map((r: Record<string, unknown>) => ({
    id: r.id,
    fullName: r.full_name,
    taxGroup: r.tax_group,
    taxGroupLabel: BENEFICIARY_GROUP_LABELS_PL[r.tax_group as keyof typeof BENEFICIARY_GROUP_LABELS_PL],
    relationship: r.relationship,
    proportionBps: r.proportion_bps,
    shareBps: r.share_bps,
    status: r.status,
  }));

  const assets = (
    await pool.query(
      `select id, name, kind, value_minor, contributed_by,
              contribution_date::text as contribution_date, covers_founding_fund
         from family_assets
        where organization_id = $1 order by contribution_date, name`,
      [organizationId],
    )
  ).rows.map((r: Record<string, unknown>) => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    valueMinor: Number(r.value_minor),
    contributedBy: r.contributed_by,
    contributionDate: r.contribution_date,
    coversFoundingFund: r.covers_founding_fund === true,
  }));

  const benefits = (
    await pool.query(
      `select b.id, b.beneficiary_id, ben.full_name as beneficiary_name,
              b.kind, b.benefit_date::text as benefit_date, b.amount_minor,
              b.cit_rate_bps, b.cit_minor, b.pit_minor, b.tax_due_date::text as tax_due_date,
              b.rules_version, b.legal_basis, b.status
         from family_benefits b
         join family_beneficiaries ben
           on ben.id = b.beneficiary_id and ben.organization_id = b.organization_id
        where b.organization_id = $1 order by b.benefit_date desc, b.created_at desc`,
      [organizationId],
    )
  ).rows.map((r: Record<string, unknown>) => ({
    id: r.id,
    beneficiaryId: r.beneficiary_id,
    beneficiaryName: r.beneficiary_name,
    kind: r.kind,
    benefitDate: r.benefit_date,
    amountMinor: Number(r.amount_minor),
    citRateBps: r.cit_rate_bps,
    citMinor: Number(r.cit_minor),
    pitMinor: Number(r.pit_minor),
    taxDueDate: r.tax_due_date,
    rulesVersion: r.rules_version,
    legalBasis: r.legal_basis,
    status: r.status,
  }));

  const dues = (
    await pool.query(
      `select id, member_name, period_year, amount_minor, paid_date::text as paid_date
         from ngo_dues where organization_id = $1
        order by period_year desc, member_name`,
      [organizationId],
    )
  ).rows.map((r: Record<string, unknown>) => ({
    id: r.id,
    memberName: r.member_name,
    periodYear: r.period_year,
    amountMinor: Number(r.amount_minor),
    paidDate: r.paid_date,
  }));

  const foundingFund = checkFoundingFund(assets);
  const auditDue =
    subtype === "family_foundation" && profile.registration_date
      ? nextAuditDueDate({
          registrationDate: profile.registration_date,
          lastAuditDate: profile.last_audit_date,
          statutoryAuditRequired: profile.statutory_audit_required,
        })
      : null;

  const obligations: {
    kind: string;
    title: string;
    dueDate: string;
    deadlineKind: string;
    legalBasis: string;
    daysLeft: number;
  }[] = [];
  if (auditDue) {
    obligations.push({
      kind: "family_foundation_audit",
      title: profile.statutory_audit_required
        ? "Audyt fundacji rodzinnej (coroczny — sprawozdanie podlega badaniu ustawowemu)"
        : "Audyt fundacji rodzinnej (co najmniej raz na 4 lata)",
      dueDate: auditDue,
      deadlineKind: "statutory",
      legalBasis: "art. 77 i nast. ustawy z 26.01.2023 r. o fundacji rodzinnej",
      daysLeft: diffDays(today, auditDue),
    });
  }
  for (const benefit of benefits) {
    if (benefit.status === "planned") {
      obligations.push({
        kind: "family_benefit_tax",
        title: `Wpłata CIT/PIT od świadczenia dla: ${benefit.beneficiaryName}`,
        dueDate: benefit.taxDueDate as string,
        deadlineKind: "statutory",
        legalBasis: "art. 24q ust. 6 ustawy o CIT",
        daysLeft: diffDays(today, benefit.taxDueDate as string),
      });
    }
  }

  return {
    legalName: org.legalName,
    subtype,
    subtypeLabel: NGO_SUBTYPE_LABELS_PL[subtype],
    subtypes: NGO_SUBTYPES.map((s) => ({ id: s, labelPl: NGO_SUBTYPE_LABELS_PL[s] })),
    profile: {
      registrationDate: profile.registration_date,
      statutoryAuditRequired: profile.statutory_audit_required,
      lastAuditDate: profile.last_audit_date,
    },
    beneficiaries,
    assets,
    benefits,
    dues,
    duesLegalBasis: MEMBERSHIP_DUES_LEGAL_BASIS,
    duesTotals: {
      totalMinor: dues.reduce((s, d) => s + d.amountMinor, 0),
      paidMinor: dues
        .filter((d) => d.paidDate)
        .reduce((s, d) => s + d.amountMinor, 0),
      unpaidMinor: dues
        .filter((d) => !d.paidDate)
        .reduce((s, d) => s + d.amountMinor, 0),
    },
    foundingFund,
    auditDueDate: auditDue,
    obligations,
  };
}

export async function updateFoundationProfile(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    subtype: unknown;
    registrationDate?: string | null;
    statutoryAuditRequired?: boolean;
    lastAuditDate?: string | null;
  },
) {
  await requireNgoOrganization(pool, input.organizationId);
  if (
    typeof input.subtype !== "string" ||
    !(NGO_SUBTYPES as readonly string[]).includes(input.subtype)
  ) {
    throw new NgoError(400, "Wybierz podtyp organizacji.", {
      subtype: "Podtyp: fundacja, fundacja rodzinna, stowarzyszenie rejestrowe albo zwykłe.",
    });
  }
  // Aktualizacja częściowa: pola pominięte (undefined) zachowują
  // dotychczasowe wartości — ustawienia organizacji zmieniają sam
  // podtyp i nie mogą kasować dat wpisanych na ekranie fundacji.
  const current = await loadProfile(pool, input.organizationId);
  const registrationDate =
    input.registrationDate === undefined
      ? current.registration_date
      : input.registrationDate;
  const statutoryAuditRequired =
    input.statutoryAuditRequired === undefined
      ? current.statutory_audit_required
      : input.statutoryAuditRequired;
  const lastAuditDate =
    input.lastAuditDate === undefined ? current.last_audit_date : input.lastAuditDate;
  return inTransaction(pool, async (client) => {
    await client.query(
      `insert into ngo_profiles
         (organization_id, subtype, registration_date, statutory_audit_required, last_audit_date, created_by)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (organization_id) do update set
         subtype = excluded.subtype,
         registration_date = excluded.registration_date,
         statutory_audit_required = excluded.statutory_audit_required,
         last_audit_date = excluded.last_audit_date,
         updated_at = now()`,
      [
        input.organizationId,
        input.subtype,
        registrationDate,
        statutoryAuditRequired,
        lastAuditDate,
        input.actorUserId,
      ],
    );
    await audit(client, input.organizationId, input.actorUserId,
      "foundation.profile.update", "ngo_profile", { subtype: input.subtype as string });
    return { ok: true };
  });
}

export async function addBeneficiary(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; body: Record<string, unknown> },
) {
  await requireNgoOrganization(pool, input.organizationId);
  const validated = validateBeneficiaryInput(input.body);
  if (!validated.ok) {
    throw new NgoError(400, "Nieprawidłowe dane beneficjenta.", { ...validated.errors });
  }
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `insert into family_beneficiaries
         (organization_id, full_name, tax_group, relationship, proportion_bps, share_bps, status, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [
        input.organizationId,
        validated.value.fullName,
        validated.value.taxGroup,
        validated.value.relationship,
        validated.value.proportionBps,
        validated.value.shareBps,
        validated.value.status,
        input.actorUserId,
      ],
    );
    await audit(client, input.organizationId, input.actorUserId,
      "foundation.beneficiary.create", "family_beneficiary",
      { beneficiaryId: rows[0].id, taxGroup: validated.value.taxGroup });
    return { id: rows[0].id };
  });
}

export async function addAsset(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; body: Record<string, unknown> },
) {
  await requireNgoOrganization(pool, input.organizationId);
  const validated = validateAssetInput(input.body);
  if (!validated.ok) {
    throw new NgoError(400, "Nieprawidłowe dane składnika mienia.", { ...validated.errors });
  }
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `insert into family_assets
         (organization_id, name, kind, value_minor, contributed_by, contribution_date, covers_founding_fund, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [
        input.organizationId,
        validated.value.name,
        validated.value.kind,
        validated.value.valueMinor,
        validated.value.contributedBy,
        validated.value.contributionDate,
        validated.value.coversFoundingFund,
        input.actorUserId,
      ],
    );
    await audit(client, input.organizationId, input.actorUserId,
      "foundation.asset.create", "family_asset", { assetId: rows[0].id });
    return { id: rows[0].id };
  });
}

export async function addBenefit(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    beneficiaryId: string;
    kind: BenefitKind;
    benefitDate: string;
    amountMinor: number;
    status: "planned" | "paid";
  },
) {
  await requireNgoOrganization(pool, input.organizationId);
  const { rows } = await pool.query(
    `select id, tax_group, proportion_bps, status from family_beneficiaries
      where id = $1 and organization_id = $2`,
    [input.beneficiaryId, input.organizationId],
  );
  const beneficiary = rows[0] as
    | { id: string; tax_group: string; proportion_bps: number; status: string }
    | undefined;
  if (!beneficiary) throw new NgoError(404, "Nie znaleziono beneficjenta.");
  if (beneficiary.status !== "active") {
    throw new NgoError(422, "Beneficjent jest usunięty z listy — świadczenie zablokowane.");
  }
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new NgoError(400, "Kwota świadczenia musi być dodatnią kwotą w groszach.");
  }
  const calc = calculateBenefitTax({
    amountMinor: input.amountMinor,
    taxGroup: beneficiary.tax_group as never,
    proportionBps: beneficiary.proportion_bps,
    benefitDate: input.benefitDate,
    kind: input.kind,
  });
  if (!calc) {
    throw new NgoError(
      422,
      `Brak zweryfikowanych reguł podatkowych fundacji rodzinnej dla roku ${input.benefitDate.slice(0, 4)} — SALDO nie ekstrapoluje stawek (nowelizacja 19% od 2027 r. nie została ogłoszona w Dzienniku Ustaw na dzień weryfikacji).`,
    );
  }
  return inTransaction(pool, async (client) => {
    const { rows: inserted } = await client.query(
      `insert into family_benefits
         (organization_id, beneficiary_id, kind, benefit_date, amount_minor,
          tax_group_snapshot, proportion_bps_snapshot, cit_rate_bps, cit_minor,
          pit_preferred_minor, pit_preferred_rate_bps, pit_standard_minor,
          pit_minor, tax_due_date, rules_version, legal_basis, status, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       returning id`,
      [
        input.organizationId,
        beneficiary.id,
        input.kind,
        input.benefitDate,
        input.amountMinor,
        beneficiary.tax_group,
        beneficiary.proportion_bps,
        calc.citRateBps,
        calc.citMinor,
        calc.pitPreferredMinor,
        calc.pitPreferredRateBps,
        calc.pitStandardMinor,
        calc.pitMinor,
        calc.taxDueDate,
        calc.rulesVersion,
        calc.legalBasis,
        input.status,
        input.actorUserId,
      ],
    );
    await audit(client, input.organizationId, input.actorUserId,
      "foundation.benefit.create", "family_benefit",
      { benefitId: inserted[0].id, citMinor: String(calc.citMinor), pitMinor: String(calc.pitMinor) });
    return { id: inserted[0].id, calculation: calc };
  });
}

export async function planBenefit(
  pool: Pool,
  input: {
    organizationId: string;
    beneficiaryId: string;
    benefitDate: string;
    amountMinor: number;
  },
) {
  await requireNgoOrganization(pool, input.organizationId);
  const { rows } = await pool.query(
    `select tax_group, proportion_bps from family_beneficiaries
      where id = $1 and organization_id = $2`,
    [input.beneficiaryId, input.organizationId],
  );
  const beneficiary = rows[0] as
    | { tax_group: string; proportion_bps: number }
    | undefined;
  if (!beneficiary) throw new NgoError(404, "Nie znaleziono beneficjenta.");
  return {
    scenarios: planBenefitScenarios({
      amountMinor: input.amountMinor,
      taxGroup: beneficiary.tax_group as never,
      proportionBps: beneficiary.proportion_bps,
      benefitDate: input.benefitDate,
      kind: "benefit",
    }),
  };
}

export async function addDues(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; body: Record<string, unknown> },
) {
  await requireNgoOrganization(pool, input.organizationId);
  const validated = validateDuesInput(input.body);
  if (!validated.ok) {
    throw new NgoError(400, "Nieprawidłowe dane składki.", { ...validated.errors });
  }
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `insert into ngo_dues
         (organization_id, member_name, period_year, amount_minor, paid_date, created_by)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [
        input.organizationId,
        validated.value.memberName,
        validated.value.periodYear,
        validated.value.amountMinor,
        validated.value.paidDate,
        input.actorUserId,
      ],
    );
    await audit(client, input.organizationId, input.actorUserId,
      "foundation.dues.create", "ngo_dues", { duesId: rows[0].id });
    return { id: rows[0].id };
  });
}

/** Lista beneficjentów jako dokument tekstowy (rejestr ze spisu). */
export function renderBeneficiaryList(input: {
  legalName: string;
  generatedAt: string;
  beneficiaries: readonly {
    fullName: string;
    taxGroupLabel: string;
    relationship: string | null;
    proportionBps: number;
    shareBps: number | null;
    status: string;
  }[];
}): string {
  const lines = [
    `LISTA BENEFICJENTÓW — ${input.legalName}`,
    `Wygenerowano: ${input.generatedAt}`,
    "Podstawa prowadzenia listy: ustawa z 26.01.2023 r. o fundacji rodzinnej.",
    "",
    ...input.beneficiaries.map(
      (b, i) =>
        `${i + 1}. ${b.fullName} — ${b.taxGroupLabel}` +
        `${b.relationship ? `; relacja: ${b.relationship}` : ""}` +
        `; proporcja mienia fundatora: ${(b.proportionBps / 100).toFixed(2).replace(".", ",")}%` +
        `${b.shareBps !== null ? `; udział w świadczeniach: ${(b.shareBps / 100).toFixed(2).replace(".", ",")}%` : ""}` +
        `; status: ${b.status === "active" ? "aktywny" : "usunięty"}`,
    ),
    "",
    "Dokument informacyjny SALDO FOUNDATION. Lista beneficjentów jest dokumentem wewnętrznym fundacji rodzinnej.",
  ];
  return `${lines.join("\n")}\n`;
}

export { assessRevenueScope };

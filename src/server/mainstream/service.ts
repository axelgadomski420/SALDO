import { appendFile } from "node:fs/promises";
import nodemailer from "nodemailer";
import type { Pool } from "pg";
import {
  parseWhiteListSearch,
  type GusProfile,
} from "@/domain/crm";
import {
  annualPitGaps,
  buildTakeoverProposal,
  diffKrsSnapshots,
  escalationFor,
  formationChecklist,
  formationCompleteness,
  hrFlowTemplate,
  missingDocumentItems,
  parseKrsFull,
  renderArticlesDraft,
  reminderDraftText,
  snapshotFromKrsFull,
  validateOpeningBalance,
  type FormationData,
  type KrsFull,
  type KrsSnapshot,
  type OfficeDocItemKind,
  type OpeningBalanceLineInput,
  type TakeoverProposed,
  type TakeoverSourceResult,
} from "@/domain/mainstream";
import {
  BUILTIN_CHASE_TEMPLATES,
  renderChaseTemplate,
} from "@/domain/lumenPlus";
import { parsePit11Text } from "@/domain/personal-tax";
import {
  allowedTaxRegimes,
  defaultTaxRegime,
  isValidNip,
  normalizeNip,
  type OrganizationKind,
} from "@/domain/organizations";
import { appendAudit } from "@/server/audit";
import { closePeriod, seedAccounts } from "@/server/accounting/service";
import { emailTestCaptureFile } from "@/server/auth/email";
import { smtpConfig } from "@/server/briefing/email";
import {
  fixturePayload,
  gusFetchProfile,
  verifyCounterpartyCombined,
} from "@/server/crm/service";
import {
  ceidgLookup,
  fetchKrsRepresentation,
  upsertIdentityProfile,
} from "@/server/legal-identity/service";
import {
  addPit11FromDocument,
  calculateAndStore,
  createPersonalReturn,
} from "@/server/personal-tax/service";
import {
  generateTaxObligations,
  organizationContext,
} from "@/server/tax/service";

/**
 * MAINSTREAM AUTOMATION service (docs/MAINSTREAM_AUTOMATION.md).
 *
 * Every flow prepares and proposes; a human accepts legal/financial
 * effect. Registry data comes only from the real integrations already
 * in SALDO (MS open KRS API, GUS BIR, MF white list, CEIDG with a
 * token). An unconfigured or failing source is an explicit status in
 * the result — never a fabricated value.
 */

export class AutomationError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const KRS_BASE =
  process.env.SALDO_KRS_API_URL ?? "https://api-krs.ms.gov.pl/api/krs";
const WHITE_LIST_BASE =
  process.env.SALDO_WHITE_LIST_API_URL ??
  "https://wykazpodatnikowvat.mf.gov.pl/api";

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(15_000),
    headers: { accept: "application/json", ...(init?.headers ?? {}) },
  });
  if (!response.ok) {
    throw new AutomationError(
      502,
      `Rejestr zwrócił HTTP ${response.status} dla ${new URL(url).host}.`,
    );
  }
  return response.json();
}

/** pg returns DATE columns as Date objects; normalize to YYYY-MM-DD. */
const dateOnly = (value: unknown): string => {
  if (typeof value === "string") return value.slice(0, 10);
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, "0");
    const d = String(value.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return "";
};

/** KRS extract: register P first, then S (foundations/associations). */
async function fetchKrsExtract(
  krsRaw: string,
): Promise<{ full: KrsFull; register: "P" | "S" } | null> {
  const krs = krsRaw.replace(/\D/g, "").padStart(10, "0");
  const fixture = await fixturePayload();
  if (fixture?.krs) {
    const full = parseKrsFull(fixture.krs, "P");
    return full.found ? { full, register: "P" } : null;
  }
  for (const register of ["P", "S"] as const) {
    try {
      const payload = await fetchJson(
        `${KRS_BASE}/OdpisAktualny/${krs}?rejestr=${register}&format=json`,
      );
      const full = parseKrsFull(payload, register);
      if (full.found) return { full, register };
    } catch (error) {
      if (register === "S") throw error;
    }
  }
  return null;
}

/* ------------------------------ takeover ------------------------------ */

export interface TakeoverView {
  readonly id: string;
  readonly lookupKind: string;
  readonly lookupValue: string;
  readonly status: string;
  readonly error: string | null;
  readonly proposed: (TakeoverProposed & { krs: string | null }) | null;
  readonly missing: readonly string[];
  readonly sources: readonly TakeoverSourceResult[];
  readonly acceptedOrganizationId: string | null;
  readonly createdAt: string;
}

function takeoverView(row: Record<string, unknown>): TakeoverView {
  const proposed = (row.proposed ?? {}) as {
    data?: TakeoverProposed & { krs: string | null };
    missing?: string[];
  };
  return {
    id: row.id as string,
    lookupKind: row.lookup_kind as string,
    lookupValue: row.lookup_value as string,
    status: row.status as string,
    error: (row.error as string | null) ?? null,
    proposed: proposed.data ?? null,
    missing: proposed.missing ?? [],
    sources: (row.sources ?? []) as TakeoverSourceResult[],
    acceptedOrganizationId:
      (row.accepted_organization_id as string | null) ?? null,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

/**
 * Fetch one company by NIP or KRS from the real registries and store a
 * takeover PROPOSAL. Nothing is created yet — acceptance is a separate
 * human action. When no registry confirms the entity, the proposal is
 * stored as failed with the explicit reason and no data is invented.
 */
export async function fetchTakeover(
  pool: Pool,
  userId: string,
  input: { lookupKind: string; value: string },
): Promise<TakeoverView> {
  const now = new Date().toISOString();
  const sources: TakeoverSourceResult[] = [];
  const push = (
    source: TakeoverSourceResult["source"],
    status: string,
    error: string | null = null,
    requestId: string | null = null,
  ) => sources.push({ source, status, error, requestId, fetchedAt: now });

  let nip: string | null = null;
  let krsNumber: string | null = null;
  if (input.lookupKind === "nip") {
    const normalized = normalizeNip(input.value ?? "");
    if (!isValidNip(normalized)) {
      throw new AutomationError(
        400,
        "NIP jest nieprawidłowy (wymagane 10 cyfr i poprawna suma kontrolna).",
      );
    }
    nip = normalized;
  } else if (input.lookupKind === "krs") {
    const digits = (input.value ?? "").replace(/\D/g, "");
    if (!/^\d{10}$/.test(digits.padStart(10, "0")) || digits === "0".repeat(10)) {
      throw new AutomationError(400, "Podaj 10-cyfrowy numer KRS.");
    }
    krsNumber = digits.padStart(10, "0");
  } else {
    throw new AutomationError(400, "Rodzaj wyszukiwania: nip albo krs.");
  }

  const fixture = await fixturePayload();
  let krsFull: KrsFull | null = null;
  let whiteList: ReturnType<typeof parseWhiteListSearch> | null = null;
  let gus: GusProfile | null = null;
  let ceidg: Awaited<ReturnType<typeof ceidgLookup>>["result"] = null;

  // White list first when we start from NIP: it yields KRS + REGON.
  if (nip) {
    try {
      const payload =
        fixture?.whiteList ??
        (await fetchJson(
          `${WHITE_LIST_BASE}/search/nip/${nip}?date=${now.slice(0, 10)}`,
        ));
      whiteList = parseWhiteListSearch(payload);
      push(
        "mf-white-list",
        whiteList.found ? whiteList.status : "not_found",
        whiteList.found ? null : "Podmiot nie występuje na białej liście VAT.",
        whiteList.requestId,
      );
      if (whiteList.krs) krsNumber = whiteList.krs.padStart(10, "0");
    } catch (error) {
      push(
        "mf-white-list",
        "error",
        error instanceof Error ? error.message : "Błąd białej listy VAT.",
      );
    }
  }

  if (krsNumber) {
    try {
      const extracted = await fetchKrsExtract(krsNumber);
      if (extracted) {
        krsFull = extracted.full;
        push("krs", "found", null, null);
        if (!nip && krsFull.nip) nip = krsFull.nip;
      } else {
        push("krs", "not_found", "KRS nie zwrócił odpisu dla tego numeru.");
      }
    } catch (error) {
      push(
        "krs",
        "error",
        error instanceof Error ? error.message : "Błąd API KRS.",
      );
    }
  } else {
    push("krs", "skipped", "Brak numeru KRS w dostępnych źródłach.");
  }

  if (nip) {
    const fetched = await gusFetchProfile(nip, fixture);
    if (fetched.status === "found") {
      gus = fetched.profile;
      push("gus-bir", "found");
      if (!krsNumber && gus.krs) {
        krsNumber = gus.krs.padStart(10, "0");
        try {
          const extracted = await fetchKrsExtract(krsNumber);
          if (extracted) {
            krsFull = extracted.full;
            const idx = sources.findIndex((s) => s.source === "krs");
            const entry: TakeoverSourceResult = {
              source: "krs", status: "found", error: null,
              requestId: null, fetchedAt: now,
            };
            if (idx >= 0) sources[idx] = entry;
            else sources.push(entry);
          }
        } catch {
          /* KRS stays skipped/error as recorded; GUS data stands. */
        }
      }
    } else {
      push("gus-bir", fetched.status, fetched.error);
    }
  } else {
    push("gus-bir", "skipped", "Brak NIP do zapytania GUS BIR.");
  }

  // CEIDG path for sole traders (GUS type F or no KRS entity at all).
  const isNaturalPerson = gus?.type === "F" || (!krsFull && Boolean(nip));
  if (nip && isNaturalPerson) {
    const lookup = await ceidgLookup(nip);
    if (lookup.status === "not_configured") {
      push("ceidg", "not_configured", lookup.instruction ?? "Brak tokenu CEIDG API.");
    } else {
      ceidg = lookup.result;
      push(
        "ceidg",
        ceidg?.found ? "found" : "not_found",
        ceidg?.found ? null : "CEIDG nie zwrócił wpisu dla tego NIP.",
      );
    }
  } else {
    push("ceidg", "skipped", "Ścieżka CEIDG dotyczy osób fizycznych (JDG).");
  }

  if (nip && !whiteList) {
    // White list was not queried (KRS-first flow): query it now that
    // the NIP is known from the extract.
    try {
      const payload =
        fixture?.whiteList ??
        (await fetchJson(
          `${WHITE_LIST_BASE}/search/nip/${nip}?date=${now.slice(0, 10)}`,
        ));
      whiteList = parseWhiteListSearch(payload);
      const idx = sources.findIndex((s) => s.source === "mf-white-list");
      const entry: TakeoverSourceResult = {
        source: "mf-white-list",
        status: whiteList.found ? whiteList.status : "not_found",
        error: whiteList.found
          ? null
          : "Podmiot nie występuje na białej liście VAT.",
        requestId: whiteList.requestId,
        fetchedAt: now,
      };
      if (idx >= 0) sources[idx] = entry;
      else sources.push(entry);
    } catch (error) {
      push(
        "mf-white-list",
        "error",
        error instanceof Error ? error.message : "Błąd białej listy VAT.",
      );
    }
  }

  const built = buildTakeoverProposal({
    krs: krsFull,
    whiteList,
    gus,
    ceidg,
  });

  const lookupValue = input.lookupKind === "krs" ? (krsNumber as string) : (nip as string);
  if (!built) {
    const reason =
      "Żaden rejestr nie potwierdził podmiotu dla podanego numeru — " +
      "propozycja nie powstała i nic nie zostało utworzone. Sprawdź numer " +
      "albo stan źródeł powyżej.";
    const { rows } = await pool.query(
      `insert into automation_takeovers
         (created_by, lookup_kind, lookup_value, status, error, proposed, sources)
       values ($1,$2,$3,'failed',$4,'{}'::jsonb,$5)
       returning *`,
      [userId, input.lookupKind, lookupValue, reason, JSON.stringify(sources)],
    );
    return takeoverView(rows[0] as Record<string, unknown>);
  }

  const proposed = {
    ...built.proposed,
    krs: krsNumber ?? built.proposed.krs,
    nip: nip ?? built.proposed.nip,
  };
  const { rows } = await pool.query(
    `insert into automation_takeovers
       (created_by, lookup_kind, lookup_value, status, proposed, sources)
     values ($1,$2,$3,'draft',$4,$5)
     returning *`,
    [
      userId,
      input.lookupKind,
      lookupValue,
      JSON.stringify({ data: proposed, missing: built.missing }),
      JSON.stringify(sources),
    ],
  );
  return takeoverView(rows[0] as Record<string, unknown>);
}

export async function listTakeovers(
  pool: Pool,
  userId: string,
): Promise<TakeoverView[]> {
  const { rows } = await pool.query(
    `select * from automation_takeovers
      where created_by = $1 order by created_at desc limit 50`,
    [userId],
  );
  return (rows as Record<string, unknown>[]).map(takeoverView);
}

/**
 * Accept a takeover proposal: creates the organization with registry
 * data, the owner membership, the chart of accounts for its kind and
 * the IDENTITY representation snapshot. The diff the user accepted is
 * exactly what gets written — nothing more.
 */
export async function acceptTakeover(
  pool: Pool,
  userId: string,
  input: { proposalId: string; taxRegime?: string },
): Promise<{ organizationId: string; representationStored: boolean }> {
  const { rows: proposalRows } = await pool.query(
    `select * from automation_takeovers where id = $1 and created_by = $2`,
    [input.proposalId, userId],
  );
  const proposal = proposalRows[0] as Record<string, unknown> | undefined;
  if (!proposal) throw new AutomationError(404, "Nie znaleziono propozycji przejęcia.");
  if (proposal.status !== "draft") {
    throw new AutomationError(
      409,
      `Propozycja ma status ${proposal.status as string} — nie można jej przyjąć ponownie.`,
    );
  }
  const stored = (proposal.proposed ?? {}) as {
    data?: TakeoverProposed & { krs: string | null };
  };
  const data = stored.data;
  if (!data) throw new AutomationError(422, "Propozycja nie zawiera danych z rejestrów.");

  const kind = data.kind as OrganizationKind;
  const regime =
    input.taxRegime && (allowedTaxRegimes(kind) as readonly string[]).includes(input.taxRegime)
      ? input.taxRegime
      : defaultTaxRegime(kind);

  const client = await pool.connect();
  let organizationId: string;
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into organizations
         (kind, tax_regime, legal_name, nip, base_currency, language, locale)
       values ($1,$2,$3,$4,'PLN','pl','pl-PL')
       returning id`,
      [kind, regime, data.legalName, data.nip],
    );
    organizationId = (rows[0] as { id: string }).id;
    await client.query(
      "insert into memberships (organization_id, user_id, role) values ($1,$2,'owner')",
      [organizationId, userId],
    );
    await client.query(
      "insert into organization_auth_settings (organization_id) values ($1)",
      [organizationId],
    );
    await client.query(
      "insert into onboarding_state (organization_id) values ($1)",
      [organizationId],
    );
    await appendAudit(client, {
      organizationId,
      actor: userId,
      action: "organization.created_from_takeover",
      subject: organizationId,
      occurredAt: new Date().toISOString(),
      details: {
        kind, taxRegime: regime, proposalId: input.proposalId,
        sources: JSON.stringify(
          (proposal.sources as TakeoverSourceResult[]).map((s) => s.source),
        ),
      },
    });
    await client.query(
      `update automation_takeovers
          set status = 'accepted', accepted_organization_id = $2, updated_at = now()
        where id = $1`,
      [input.proposalId, organizationId],
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if (
      typeof error === "object" && error !== null &&
      (error as { code?: string }).code === "23505"
    ) {
      throw new AutomationError(
        409,
        "Organizacja z tym NIP już istnieje w SALDO — przejęcie odrzucone, aby nie dublować podmiotu.",
      );
    }
    throw error;
  } finally {
    client.release();
  }

  await seedAccounts(pool, organizationId);
  await upsertIdentityProfile(pool, {
    organizationId,
    actorUserId: userId,
    subjectKind: "organization",
    fullName: data.legalName,
    nip: data.nip,
    regon: data.regon,
    krs: data.krs,
    addresses: data.address
      ? [{ kind: "registered", line: data.address, postalCode: data.postalCode, city: data.city }]
      : [],
    source: "registry-takeover",
    verificationMethod: "Rejestry: KRS / GUS BIR / biała lista VAT / CEIDG",
    notes:
      "Profil utworzony przy przejęciu firmy z danych rejestrowych zaakceptowanych przez właściciela.",
  }).catch(() => undefined);

  let representationStored = false;
  if (data.krs) {
    const storedSnapshot = await fetchKrsRepresentation(pool, {
      organizationId,
      actorUserId: userId,
      krs: data.krs,
    }).catch(() => null);
    representationStored = storedSnapshot !== null;
  }

  // Onboarding gap tasks as a case: what the takeover could NOT bring
  // (opening balances, bank history) is explicit work, not silence.
  await createCaseWithSteps(pool, organizationId, userId, {
    title: `Przejęcie firmy: ${data.legalName} — braki do uzupełnienia`,
    category: "company",
    summary:
      "Organizacja utworzona z danych rejestrowych. Poniższe braki wynikają z przejęcia i wymagają uzupełnienia przez właściciela.",
    steps: [
      {
        title: "Wprowadź salda otwarcia (kreator sald otwarcia)",
        detail: "Środki na rachunkach, należności, zobowiązania i środki trwałe na dzień przejęcia.",
      },
      {
        title: "Podłącz bank albo zaimportuj historię wyciągów",
        detail: "Bez historii SALDO nie policzy płynności ani nie dopasuje płatności wstecz.",
      },
      {
        title: "Zweryfikuj reprezentację w module IDENTITY",
        detail: representationStored
          ? "Snapshot reprezentacji z KRS zapisany — sprawdź skład organu."
          : "Nie udało się zapisać snapshotu reprezentacji z KRS — pobierz go ręcznie w IDENTITY.",
      },
      {
        title: "Uzupełnij dokumenty historyczne (umowy, faktury)",
        detail: "Dokumenty sprzed przejęcia dodaj w module Dokumenty z datami pierwotnymi.",
      },
    ],
  }).catch(() => undefined);

  return { organizationId, representationStored };
}

export async function rejectTakeover(
  pool: Pool,
  userId: string,
  proposalId: string,
): Promise<void> {
  const { rowCount } = await pool.query(
    `update automation_takeovers set status = 'rejected', updated_at = now()
      where id = $1 and created_by = $2 and status = 'draft'`,
    [proposalId, userId],
  );
  if (!rowCount) throw new AutomationError(404, "Nie znaleziono propozycji do odrzucenia.");
}

/* ------------------------- case helper (custom steps) ----------------- */

export async function createCaseWithSteps(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: {
    title: string;
    category: string;
    summary?: string | null;
    steps: readonly { title: string; detail?: string | null; dueDate?: string | null }[];
    deadlines?: readonly {
      title: string;
      kind: "statutory" | "official" | "contractual" | "internal" | "predicted";
      dueDate: string;
      source?: string | null;
      confirmed?: boolean;
    }[];
  },
): Promise<{ id: string; number: string }> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const year = new Date().getFullYear();
    const { rows: countRows } = await client.query(
      `select count(*)::int as n from cases
        where organization_id = $1 and number like $2`,
      [organizationId, `SPRAWA/${year}/%`],
    );
    const number = `SPRAWA/${year}/${(countRows[0] as { n: number }).n + 1}`;
    const { rows } = await client.query(
      `insert into cases (organization_id, number, title, category, summary, created_by)
       values ($1,$2,$3,$4,$5,$6)
       returning id`,
      [organizationId, number, input.title, input.category, input.summary ?? null, actorUserId],
    );
    const caseId = (rows[0] as { id: string }).id;
    for (let i = 0; i < input.steps.length; i += 1) {
      const step = input.steps[i] as { title: string; detail?: string | null; dueDate?: string | null };
      await client.query(
        `insert into case_steps (organization_id, case_id, title, detail, sort_order, due_date)
         values ($1,$2,$3,$4,$5,$6)`,
        [organizationId, caseId, step.title, step.detail ?? null, i, step.dueDate ?? null],
      );
    }
    for (const deadline of input.deadlines ?? []) {
      await client.query(
        `insert into case_deadlines
           (organization_id, case_id, title, due_date, kind, source, confirmed, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          organizationId, caseId, deadline.title, deadline.dueDate,
          deadline.kind, deadline.source ?? null,
          deadline.confirmed ?? true, actorUserId,
        ],
      );
    }
    await client.query(
      `insert into case_events (organization_id, case_id, actor, kind, title, detail)
       values ($1,$2,$3,'created','Sprawa utworzona', $4)`,
      [organizationId, caseId, actorUserId, input.title],
    );
    await appendAudit(client, {
      organizationId,
      actor: actorUserId,
      action: "case.created",
      subject: caseId,
      occurredAt: new Date().toISOString(),
      details: { number, category: input.category, via: "automation" },
    });
    await client.query("commit");
    return { id: caseId, number };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ---------------------------- opening balances ------------------------ */

export interface OpeningBalanceView {
  readonly id: string;
  readonly asOfDate: string;
  readonly period: string;
  readonly status: string;
  readonly totalDebitMinor: number;
  readonly totalCreditMinor: number;
  readonly evidenceDocumentId: string | null;
  readonly evidenceId: string | null;
  readonly journalEntryId: string | null;
  readonly lines: readonly (OpeningBalanceLineInput & { id: string })[];
  readonly createdAt: string;
}

async function openingBalanceView(
  pool: Pool,
  row: Record<string, unknown>,
): Promise<OpeningBalanceView> {
  const { rows: lineRows } = await pool.query(
    `select id, account_code, side, amount_minor, label
       from opening_balance_lines where set_id = $1 order by account_code, side`,
    [row.id],
  );
  let evidenceId: string | null = null;
  if (row.evidence_document_id) {
    const { rows: docRows } = await pool.query(
      "select evidence_id from documents where id = $1",
      [row.evidence_document_id],
    );
    evidenceId = (docRows[0]?.evidence_id as string | undefined) ?? null;
  }
  return {
    id: row.id as string,
    asOfDate: dateOnly(row.as_of_date),
    period: row.period as string,
    status: row.status as string,
    totalDebitMinor: Number(row.total_debit_minor),
    totalCreditMinor: Number(row.total_credit_minor),
    evidenceDocumentId: (row.evidence_document_id as string | null) ?? null,
    evidenceId,
    journalEntryId: (row.journal_entry_id as string | null) ?? null,
    lines: (lineRows as Record<string, unknown>[]).map((line) => ({
      id: line.id as string,
      accountCode: line.account_code as string,
      side: line.side as "debit" | "credit",
      amountMinor: Number(line.amount_minor),
      label: (line.label as string | null) ?? null,
    })),
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

export async function createOpeningBalance(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: {
    asOfDate: string;
    lines: OpeningBalanceLineInput[];
    evidenceDocumentId?: string | null;
  },
): Promise<OpeningBalanceView> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.asOfDate ?? "")) {
    throw new AutomationError(400, "Podaj datę sald otwarcia (RRRR-MM-DD).");
  }
  const validation = validateOpeningBalance(input.lines);
  if (!validation.ok) {
    throw new AutomationError(422, validation.errors.join(" "));
  }
  await seedAccounts(pool, organizationId);
  const { rows: accountRows } = await pool.query(
    "select code from accounts where organization_id = $1",
    [organizationId],
  );
  const known = new Set((accountRows as { code: string }[]).map((r) => r.code));
  for (const line of input.lines) {
    if (!known.has(line.accountCode)) {
      throw new AutomationError(
        422,
        `Konto ${line.accountCode} nie istnieje w planie kont organizacji.`,
      );
    }
  }
  if (input.evidenceDocumentId) {
    const { rows: docRows } = await pool.query(
      "select id from documents where id = $1 and organization_id = $2",
      [input.evidenceDocumentId, organizationId],
    );
    if (!docRows[0]) {
      throw new AutomationError(404, "Dokument dowodowy nie należy do tej organizacji.");
    }
  }
  const period = input.asOfDate.slice(0, 7);
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into opening_balance_sets
         (organization_id, as_of_date, period, evidence_document_id,
          total_debit_minor, total_credit_minor, created_by)
       values ($1,$2,$3,$4,$5,$6,$7)
       returning *`,
      [
        organizationId, input.asOfDate, period, input.evidenceDocumentId ?? null,
        validation.totalDebitMinor, validation.totalCreditMinor, actorUserId,
      ],
    );
    const set = rows[0] as Record<string, unknown>;
    for (const line of input.lines) {
      await client.query(
        `insert into opening_balance_lines
           (set_id, organization_id, account_code, side, amount_minor, label)
         values ($1,$2,$3,$4,$5,$6)`,
        [set.id, organizationId, line.accountCode, line.side, line.amountMinor, line.label ?? null],
      );
    }
    await appendAudit(client, {
      organizationId,
      actor: actorUserId,
      action: "automation.opening_balance.created",
      subject: String(set.id),
      occurredAt: new Date().toISOString(),
      details: {
        asOfDate: input.asOfDate,
        totalDebitMinor: String(validation.totalDebitMinor),
        totalCreditMinor: String(validation.totalCreditMinor),
      },
    });
    await client.query("commit");
    return openingBalanceView(pool, set);
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Post the opening balance: a balanced journal entry (status posted)
 * in the period of the as-of date, linked to the evidence document
 * when one was attached. Re-validates Wn = Ma inside the transaction.
 */
export async function postOpeningBalance(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  setId: string,
): Promise<OpeningBalanceView> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `select * from opening_balance_sets
        where id = $1 and organization_id = $2 for update`,
      [setId, organizationId],
    );
    const set = rows[0] as Record<string, unknown> | undefined;
    if (!set) throw new AutomationError(404, "Nie znaleziono zestawu sald otwarcia.");
    if (set.status !== "draft") {
      throw new AutomationError(409, "Ten zestaw sald został już zaksięgowany.");
    }
    const { rows: lineRows } = await client.query(
      `select account_code, side, amount_minor, label from opening_balance_lines
        where set_id = $1`,
      [setId],
    );
    const lines = (lineRows as Record<string, unknown>[]).map((line) => ({
      accountCode: line.account_code as string,
      side: line.side as "debit" | "credit",
      amountMinor: Number(line.amount_minor),
      label: (line.label as string | null) ?? null,
    }));
    const validation = validateOpeningBalance(lines);
    if (!validation.ok) {
      throw new AutomationError(422, validation.errors.join(" "));
    }
    const period = set.period as string;
    await client.query(
      `insert into accounting_periods (organization_id, period)
       values ($1,$2) on conflict do nothing`,
      [organizationId, period],
    );
    const { rows: periodRows } = await client.query(
      `select closed_at from accounting_periods
        where organization_id = $1 and period = $2`,
      [organizationId, period],
    );
    if ((periodRows[0] as { closed_at: unknown }).closed_at !== null) {
      throw new AutomationError(
        409,
        `Okres ${period} jest zamknięty — sald otwarcia nie można zaksięgować wstecz.`,
      );
    }
    const { rows: entryRows } = await client.query(
      `insert into journal_entries
         (organization_id, period, description, currency, status, created_by)
       values ($1,$2,$3,'PLN','posted',$4)
       returning id`,
      [
        organizationId, period,
        `Bilans otwarcia na ${dateOnly(set.as_of_date)}`,
        actorUserId,
      ],
    );
    const entryId = (entryRows[0] as { id: string }).id;
    for (const line of lines) {
      await client.query(
        `insert into journal_lines
           (entry_id, organization_id, account_code, debit_minor, credit_minor)
         values ($1,$2,$3,$4,$5)`,
        [
          entryId, organizationId, line.accountCode,
          line.side === "debit" ? line.amountMinor : 0,
          line.side === "credit" ? line.amountMinor : 0,
        ],
      );
    }
    if (set.evidence_document_id) {
      await client.query(
        `insert into journal_entry_evidence (entry_id, document_id)
         values ($1,$2) on conflict do nothing`,
        [entryId, set.evidence_document_id],
      );
    }
    await client.query(
      `update opening_balance_sets
          set status = 'posted', journal_entry_id = $2, posted_by = $3,
              posted_at = now(), updated_at = now()
        where id = $1`,
      [setId, entryId, actorUserId],
    );
    await appendAudit(client, {
      organizationId,
      actor: actorUserId,
      action: "automation.opening_balance.posted",
      subject: setId,
      occurredAt: new Date().toISOString(),
      details: { journalEntryId: entryId, period },
    });
    await client.query("commit");
    const { rows: after } = await pool.query(
      "select * from opening_balance_sets where id = $1",
      [setId],
    );
    return openingBalanceView(pool, after[0] as Record<string, unknown>);
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function listOpeningBalances(
  pool: Pool,
  organizationId: string,
): Promise<OpeningBalanceView[]> {
  const { rows } = await pool.query(
    `select * from opening_balance_sets
      where organization_id = $1 order by created_at desc limit 50`,
    [organizationId],
  );
  const views: OpeningBalanceView[] = [];
  for (const row of rows as Record<string, unknown>[]) {
    views.push(await openingBalanceView(pool, row));
  }
  return views;
}

/* ----------------------------- formations ----------------------------- */

export interface FormationView {
  readonly id: string;
  readonly status: string;
  readonly data: FormationData;
  readonly complete: boolean;
  readonly missing: readonly string[];
  readonly articlesDraft: string | null;
  readonly checklist: ReturnType<typeof formationChecklist>;
  readonly caseId: string | null;
  readonly createdAt: string;
}

const EMPTY_FORMATION: FormationData = {
  name: "",
  address: "",
  postalCode: "",
  city: "",
  capitalMinor: null,
  partners: [],
  pkd: [],
  representationMethod: "",
  boardMembers: [],
};

function formationView(row: Record<string, unknown>): FormationView {
  const data = { ...EMPTY_FORMATION, ...((row.data ?? {}) as FormationData) };
  const completeness = formationCompleteness(data);
  return {
    id: row.id as string,
    status: row.status as string,
    data,
    complete: completeness.complete,
    missing: completeness.missing,
    articlesDraft: (row.articles_draft as string | null) ?? null,
    checklist: formationChecklist(),
    caseId: (row.case_id as string | null) ?? null,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

function sanitizeFormationData(input: Record<string, unknown>): FormationData {
  const text = (value: unknown, max = 300): string =>
    typeof value === "string" ? value.trim().slice(0, max) : "";
  const partners = Array.isArray(input.partners)
    ? input.partners.slice(0, 50).map((raw) => {
        const partner = (raw ?? {}) as Record<string, unknown>;
        return {
          name: text(partner.name, 200),
          sharesCount:
            typeof partner.sharesCount === "number"
              ? Math.floor(partner.sharesCount)
              : 0,
          shareValueMinor:
            typeof partner.shareValueMinor === "number"
              ? Math.floor(partner.shareValueMinor)
              : 0,
        };
      })
    : [];
  return {
    name: text(input.name),
    address: text(input.address),
    postalCode: text(input.postalCode, 20),
    city: text(input.city, 100),
    capitalMinor:
      typeof input.capitalMinor === "number" && input.capitalMinor > 0
        ? Math.floor(input.capitalMinor)
        : null,
    partners,
    pkd: Array.isArray(input.pkd)
      ? input.pkd
          .filter((v): v is string => typeof v === "string")
          .map((v) => v.trim().slice(0, 20))
          .filter(Boolean)
          .slice(0, 30)
      : [],
    representationMethod: text(input.representationMethod, 500),
    boardMembers: Array.isArray(input.boardMembers)
      ? input.boardMembers
          .filter((v): v is string => typeof v === "string")
          .map((v) => v.trim().slice(0, 200))
          .filter(Boolean)
          .slice(0, 20)
      : [],
  };
}

export async function createFormation(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: Record<string, unknown>,
): Promise<FormationView> {
  const data = sanitizeFormationData(input);
  const { rows } = await pool.query(
    `insert into company_formations (organization_id, data, created_by)
     values ($1,$2,$3) returning *`,
    [organizationId, JSON.stringify(data), actorUserId],
  );
  return formationView(rows[0] as Record<string, unknown>);
}

export async function updateFormation(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  formationId: string,
  input: Record<string, unknown>,
): Promise<FormationView> {
  const { rows: existing } = await pool.query(
    `select * from company_formations where id = $1 and organization_id = $2`,
    [formationId, organizationId],
  );
  const row = existing[0] as Record<string, unknown> | undefined;
  if (!row) throw new AutomationError(404, "Nie znaleziono kreatora spółki.");
  if (row.status === "filed_manually" || row.status === "abandoned") {
    throw new AutomationError(409, "Ten kreator jest zamknięty.");
  }
  const data = sanitizeFormationData({
    ...((row.data ?? {}) as Record<string, unknown>),
    ...input,
  });
  const { rows } = await pool.query(
    `update company_formations set data = $3, updated_at = now()
      where id = $1 and organization_id = $2 returning *`,
    [formationId, organizationId, JSON.stringify(data)],
  );
  void actorUserId;
  return formationView(rows[0] as Record<string, unknown>);
}

/**
 * Generate the preparatory package: draft articles + filing checklist
 * as a case. Status becomes 'ready' only when the data is complete;
 * SALDO never files anything in S24.
 */
export async function generateFormationPackage(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  formationId: string,
): Promise<FormationView> {
  const { rows: existing } = await pool.query(
    `select * from company_formations where id = $1 and organization_id = $2`,
    [formationId, organizationId],
  );
  const row = existing[0] as Record<string, unknown> | undefined;
  if (!row) throw new AutomationError(404, "Nie znaleziono kreatora spółki.");
  const data = { ...EMPTY_FORMATION, ...((row.data ?? {}) as FormationData) };
  const completeness = formationCompleteness(data);
  if (!completeness.complete) {
    throw new AutomationError(
      422,
      `Pakiet niekompletny: ${completeness.missing.join("; ")}`,
    );
  }
  const articles = renderArticlesDraft(data);
  const checklist = formationChecklist();
  let caseId = (row.case_id as string | null) ?? null;
  if (!caseId) {
    const created = await createCaseWithSteps(pool, organizationId, actorUserId, {
      title: `Założenie spółki S24-ready: ${data.name}`,
      category: "company",
      summary:
        "Sprawa prowadzi przez złożenie wniosku w S24. SALDO przygotowało dane i projekt umowy; wniosek składają wspólnicy osobiście w S24 (brak API do składania wniosków).",
      steps: checklist.map((item) => ({
        title: item.title,
        detail: item.note,
      })),
    });
    caseId = created.id;
  }
  const { rows } = await pool.query(
    `update company_formations
        set articles_draft = $3, checklist = $4, status = 'ready',
            case_id = coalesce(case_id, $5), updated_at = now()
      where id = $1 and organization_id = $2 returning *`,
    [formationId, organizationId, articles, JSON.stringify(checklist), caseId],
  );
  return formationView(rows[0] as Record<string, unknown>);
}

export async function markFormationFiled(
  pool: Pool,
  organizationId: string,
  formationId: string,
  note: string,
): Promise<FormationView> {
  if ((note ?? "").trim().length < 5) {
    throw new AutomationError(
      400,
      "Potwierdź złożenie, podając dowód (np. numer wniosku w S24 i datę). SALDO nie składa wniosków — status odnotowuje wyłącznie Twoje ręczne złożenie.",
    );
  }
  const { rows } = await pool.query(
    `update company_formations
        set status = 'filed_manually', filed_note = $3, updated_at = now()
      where id = $1 and organization_id = $2 and status = 'ready'
      returning *`,
    [formationId, organizationId, note.trim()],
  );
  if (!rows[0]) {
    throw new AutomationError(
      409,
      "Tylko pakiet o statusie „gotowa do złożenia” można oznaczyć jako złożony ręcznie.",
    );
  }
  return formationView(rows[0] as Record<string, unknown>);
}

export async function listFormations(
  pool: Pool,
  organizationId: string,
): Promise<FormationView[]> {
  const { rows } = await pool.query(
    `select * from company_formations
      where organization_id = $1 order by created_at desc limit 50`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map(formationView);
}

/* --------------------------- counterparty watches --------------------- */

export interface WatchView {
  readonly id: string;
  readonly counterpartyId: string;
  readonly counterpartyName: string;
  readonly krs: string;
  readonly snapshot: KrsSnapshot;
  readonly lastCheckedAt: string | null;
  readonly lastError: string | null;
}

function watchView(row: Record<string, unknown>): WatchView {
  return {
    id: row.id as string,
    counterpartyId: row.counterparty_id as string,
    counterpartyName: (row.counterparty_name as string) ?? "",
    krs: row.krs as string,
    snapshot: (row.snapshot ?? {}) as KrsSnapshot,
    lastCheckedAt: row.last_checked_at
      ? new Date(row.last_checked_at as string | Date).toISOString()
      : null,
    lastError: (row.last_error as string | null) ?? null,
  };
}

export async function addWatch(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  counterpartyId: string,
): Promise<WatchView> {
  const { rows } = await pool.query(
    `select id, name, krs from counterparties
      where organization_id = $1 and id = $2 and merged_into_id is null`,
    [organizationId, counterpartyId],
  );
  const counterparty = rows[0] as
    | { id: string; name: string; krs: string | null }
    | undefined;
  if (!counterparty) throw new AutomationError(404, "Nie znaleziono kontrahenta.");
  if (!counterparty.krs) {
    throw new AutomationError(
      422,
      "Monitoring zmian wymaga numeru KRS kontrahenta — uzupełnij kartę kontrahenta (weryfikacja w CRM pobiera KRS z białej listy/GUS).",
    );
  }
  const extracted = await fetchKrsExtract(counterparty.krs);
  if (!extracted) {
    throw new AutomationError(
      502,
      "KRS nie zwrócił odpisu dla tego kontrahenta — obserwacji nie utworzono na niepewnych danych.",
    );
  }
  const snapshot = snapshotFromKrsFull(extracted.full);
  const { rows: inserted } = await pool.query(
    `insert into counterparty_watches
       (organization_id, counterparty_id, krs, snapshot, last_checked_at, created_by)
     values ($1,$2,$3,$4,now(),$5)
     on conflict (organization_id, counterparty_id) do update
       set snapshot = excluded.snapshot, last_checked_at = now(), last_error = null
     returning *`,
    [
      organizationId, counterpartyId, counterparty.krs.padStart(10, "0"),
      JSON.stringify(snapshot), actorUserId,
    ],
  );
  return watchView({
    ...(inserted[0] as Record<string, unknown>),
    counterparty_name: counterparty.name,
  });
}

export async function listWatches(
  pool: Pool,
  organizationId: string,
): Promise<WatchView[]> {
  const { rows } = await pool.query(
    `select w.*, c.name as counterparty_name
       from counterparty_watches w
       join counterparties c on c.id = w.counterparty_id
      where w.organization_id = $1
      order by w.created_at desc`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map(watchView);
}

export interface ChangeAlertView {
  readonly id: string;
  readonly counterpartyId: string;
  readonly counterpartyName: string;
  readonly changes: readonly { field: string; label: string; before: string | null; after: string | null }[];
  readonly status: string;
  readonly createdAt: string;
}

export async function listChangeAlerts(
  pool: Pool,
  organizationId: string,
): Promise<ChangeAlertView[]> {
  const { rows } = await pool.query(
    `select a.*, c.name as counterparty_name
       from counterparty_change_alerts a
       join counterparties c on c.id = a.counterparty_id
      where a.organization_id = $1
      order by a.created_at desc limit 100`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    counterpartyId: row.counterparty_id as string,
    counterpartyName: (row.counterparty_name as string) ?? "",
    changes: (row.changes ?? []) as ChangeAlertView["changes"],
    status: row.status as string,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  }));
}

export async function ackChangeAlert(
  pool: Pool,
  organizationId: string,
  alertId: string,
): Promise<void> {
  const { rowCount } = await pool.query(
    `update counterparty_change_alerts set status = 'acknowledged'
      where id = $1 and organization_id = $2 and status = 'open'`,
    [alertId, organizationId],
  );
  if (!rowCount) throw new AutomationError(404, "Nie znaleziono otwartego alertu.");
}

async function insertGuardianFinding(
  pool: Pool,
  organizationId: string,
  draft: {
    type: string;
    severity: "warning" | "critical";
    title: string;
    description: string;
    recommendation: string;
    dedupeKey: string;
    evidence: readonly { kind: string; id: string; label: string }[];
  },
): Promise<void> {
  await pool.query(
    `insert into agent_findings
       (organization_id, agent_id, type, severity, title, description,
        evidence, recommendation, dedupe_key)
     values ($1,'guardian',$2,$3,$4,$5,$6,$7,$8)
     on conflict (organization_id, dedupe_key)
       where status in ('open', 'acknowledged') do nothing`,
    [
      organizationId, draft.type, draft.severity, draft.title,
      draft.description, JSON.stringify(draft.evidence),
      draft.recommendation, draft.dedupeKey,
    ],
  );
}

/**
 * One monitoring pass over watched counterparties. A change alert is
 * created ONLY from a diff of two real KRS extracts; a failed fetch
 * records last_error on the watch and produces no alert.
 */
export async function runWatchChecks(
  pool: Pool,
  organizationId?: string,
): Promise<{ checked: number; changed: number; failed: number }> {
  const { rows } = await pool.query(
    `select w.*, c.name as counterparty_name
       from counterparty_watches w
       join counterparties c on c.id = w.counterparty_id
      where ($1::uuid is null or w.organization_id = $1)`,
    [organizationId ?? null],
  );
  let checked = 0;
  let changed = 0;
  let failed = 0;
  for (const row of rows as Record<string, unknown>[]) {
    const watchId = row.id as string;
    const orgId = row.organization_id as string;
    const counterpartyId = row.counterparty_id as string;
    const name = (row.counterparty_name as string) ?? "";
    let extracted: Awaited<ReturnType<typeof fetchKrsExtract>> = null;
    try {
      extracted = await fetchKrsExtract(row.krs as string);
    } catch {
      extracted = null;
    }
    if (!extracted) {
      failed += 1;
      await pool.query(
        `update counterparty_watches
            set last_error = 'API KRS nie zwróciło odpisu w tym przebiegu — brak alertu, snapshot bez zmian.',
                last_checked_at = now()
          where id = $1`,
        [watchId],
      );
      continue;
    }
    checked += 1;
    const next = snapshotFromKrsFull(extracted.full);
    const prev = (row.snapshot ?? {}) as KrsSnapshot;
    const changes = diffKrsSnapshots(prev, next);
    await pool.query(
      `update counterparty_watches
          set snapshot = $2, last_checked_at = now(), last_error = null
        where id = $1`,
      [watchId, JSON.stringify(next)],
    );
    if (changes.length > 0) {
      changed += 1;
      await pool.query(
        `insert into counterparty_change_alerts
           (organization_id, watch_id, counterparty_id, changes, source)
         values ($1,$2,$3,$4,'krs')`,
        [orgId, watchId, counterpartyId, JSON.stringify(changes)],
      );
      await insertGuardianFinding(pool, orgId, {
        type: "counterparty-krs-change",
        severity: "warning",
        title: `Zmiana w KRS kontrahenta: ${name}`,
        description:
          `Monitoring KRS wykrył zmiany: ${changes.map((c) => c.label).join(", ")}. ` +
          `Źródło: odpis aktualny API KRS z ${next.extractDate ?? "bieżącej daty"}.`,
        recommendation:
          "Porównaj zmiany w module Automatyzacja i zaktualizuj kartę kontrahenta, jeśli wpływają na umowy lub reprezentację.",
        dedupeKey: `guardian:krs-change:${counterpartyId}:${next.lastEntryDate ?? next.extractDate ?? ""}`,
        evidence: [{ kind: "counterparty", id: counterpartyId, label: name }],
      });
    }
  }
  return { checked, changed, failed };
}

/* ---------------------------- re-verification ------------------------- */

export interface ReverificationRunView {
  readonly id: string;
  readonly period: string;
  readonly trigger: string;
  readonly alertsCount: number;
  readonly results: readonly Record<string, unknown>[];
  readonly createdAt: string;
}

/**
 * Monthly re-verification of every counterparty with a NIP (white
 * list + CEIDG + VIES via the combined CRM verification, forced past
 * the 24 h cache). Alerts fire on status transitions that matter:
 * VAT removal, CEIDG strike-off/suspension, VIES invalid. Evidence is
 * the stored verification rows (requestIds + dates) from the CRM run.
 */
export async function runReverification(
  pool: Pool,
  organizationId: string,
  actorUserId: string | null,
  trigger: "manual" | "scheduler",
): Promise<ReverificationRunView> {
  let actor = actorUserId;
  if (!actor) {
    const { rows } = await pool.query(
      `select user_id from memberships
        where organization_id = $1 and role = 'owner'
        order by created_at asc limit 1`,
      [organizationId],
    );
    actor = (rows[0]?.user_id as string | undefined) ?? null;
    if (!actor) {
      throw new AutomationError(422, "Organizacja nie ma właściciela do wykonania re-weryfikacji.");
    }
  }
  const { rows: counterparties } = await pool.query(
    `select id, name, nip from counterparties
      where organization_id = $1 and nip is not null and merged_into_id is null
      order by name`,
    [organizationId],
  );
  const period = new Date().toISOString().slice(0, 7);
  const results: Record<string, unknown>[] = [];
  let alertsCount = 0;
  for (const counterparty of counterparties as {
    id: string; name: string; nip: string;
  }[]) {
    // Previous conclusive statuses, to detect transitions.
    const { rows: prevRows } = await pool.query(
      `select source, status from counterparty_verifications
        where organization_id = $1 and counterparty_id = $2
          and source in ('mf-white-list', 'ceidg', 'vies')
        order by created_at desc`,
      [organizationId, counterparty.id],
    );
    const prev = new Map<string, string>();
    for (const prevRow of prevRows as { source: string; status: string }[]) {
      if (!prev.has(prevRow.source)) prev.set(prevRow.source, prevRow.status);
    }
    try {
      const combined = await verifyCounterpartyCombined(
        pool, organizationId, actor, counterparty.id, { force: true },
      );
      const transitions: string[] = [];
      for (const result of combined.results) {
        const before = prev.get(result.source);
        if (
          before && before !== result.status &&
          !["skipped", "error", "not_configured"].includes(result.status)
        ) {
          transitions.push(`${result.source}: ${before} → ${result.status}`);
        }
        if (result.source === "mf-white-list" && result.status === "removed") {
          transitions.push("mf-white-list: wykreślenie z rejestru VAT");
        }
        if (result.source === "ceidg" && result.status === "not_found" && before === "found") {
          transitions.push("ceidg: wpis nie istnieje (wykreślenie)");
        }
      }
      const deduped = [...new Set(transitions)];
      if (deduped.length > 0) {
        alertsCount += 1;
        await insertGuardianFinding(pool, organizationId, {
          type: "counterparty-reverification-change",
          severity: "critical",
          title: `Re-weryfikacja: zmiana statusu kontrahenta ${counterparty.name}`,
          description:
            `Miesięczna re-weryfikacja rejestrów wykryła: ${deduped.join("; ")}. ` +
            "Dowód: wiersze weryfikacji CRM z bieżącego przebiegu (requestId i data zapytania).",
          recommendation:
            "Sprawdź kartę kontrahenta w CRM przed kolejnymi płatnościami i fakturami.",
          dedupeKey: `guardian:reverify:${counterparty.id}:${period}:${deduped.join("|")}`,
          evidence: [{ kind: "counterparty", id: counterparty.id, label: counterparty.name }],
        });
      }
      results.push({
        counterpartyId: counterparty.id,
        name: counterparty.name,
        nip: counterparty.nip,
        statuses: combined.results.map((r) => ({
          source: r.source, status: r.status, requestId: r.requestId,
        })),
        completenessPct: combined.completenessPct,
        transitions: deduped,
      });
    } catch (error) {
      results.push({
        counterpartyId: counterparty.id,
        name: counterparty.name,
        nip: counterparty.nip,
        error: error instanceof Error ? error.message : "Błąd weryfikacji.",
      });
    }
  }
  const { rows } = await pool.query(
    `insert into reverification_runs
       (organization_id, period, trigger, results, alerts_count, created_by)
     values ($1,$2,$3,$4,$5,$6)
     returning *`,
    [organizationId, period, trigger, JSON.stringify(results), alertsCount, actor],
  );
  const run = rows[0] as Record<string, unknown>;
  return {
    id: run.id as string,
    period: run.period as string,
    trigger: run.trigger as string,
    alertsCount: Number(run.alerts_count),
    results: (run.results ?? []) as Record<string, unknown>[],
    createdAt: new Date(run.created_at as string | Date).toISOString(),
  };
}

export async function listReverificationRuns(
  pool: Pool,
  organizationId: string,
): Promise<ReverificationRunView[]> {
  const { rows } = await pool.query(
    `select * from reverification_runs
      where organization_id = $1 order by created_at desc limit 12`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((run) => ({
    id: run.id as string,
    period: run.period as string,
    trigger: run.trigger as string,
    alertsCount: Number(run.alerts_count),
    results: (run.results ?? []) as Record<string, unknown>[],
    createdAt: new Date(run.created_at as string | Date).toISOString(),
  }));
}

/* ------------------------- office document chasing -------------------- */

export interface OfficeClientView {
  readonly organizationId: string;
  readonly legalName: string;
  readonly kind: string;
  readonly role: string;
  readonly ownerEmail: string | null;
  readonly requests: readonly OfficeRequestView[];
}

export interface OfficeRequestView {
  readonly id: string;
  readonly clientOrganizationId: string;
  readonly period: string;
  readonly itemKind: OfficeDocItemKind;
  readonly label: string;
  readonly status: string;
  readonly reminderCount: number;
  readonly lastReminderAt: string | null;
  readonly lastReminderChannel: string | null;
  readonly lastReminderStatus: string | null;
  readonly escalationLevel: number;
  readonly draftText: string | null;
}

function officeRequestView(row: Record<string, unknown>): OfficeRequestView {
  const itemKind = row.item_kind as OfficeDocItemKind;
  return {
    id: row.id as string,
    clientOrganizationId: row.client_organization_id as string,
    period: row.period as string,
    itemKind,
    label:
      itemKind === "bank-statement"
        ? "Wyciąg bankowy za miesiąc"
        : itemKind === "purchase-invoices"
          ? "Faktury kosztowe za miesiąc"
          : itemKind === "sales-invoices"
            ? "Faktury sprzedażowe za miesiąc"
            : "Dokumenty księgowe za miesiąc",
    status: row.status as string,
    reminderCount: Number(row.reminder_count),
    lastReminderAt: row.last_reminder_at
      ? new Date(row.last_reminder_at as string | Date).toISOString()
      : null,
    lastReminderChannel: (row.last_reminder_channel as string | null) ?? null,
    lastReminderStatus: (row.last_reminder_status as string | null) ?? null,
    escalationLevel: Number(row.escalation_level),
    draftText: (row.draft_text as string | null) ?? null,
  };
}

async function clientDocCounts(
  pool: Pool,
  organizationId: string,
  period: string,
): Promise<{ bankTransactions: number; purchaseInvoices: number; salesInvoices: number; documents: number }> {
  const { rows } = await pool.query(
    `select
       (select count(*) from bank_transactions
         where organization_id = $1
           and to_char(booking_date, 'YYYY-MM') = $2) as bank_transactions,
       (select count(*) from purchase_invoice_data
         where organization_id = $1
           and to_char(issue_date, 'YYYY-MM') = $2) as purchase_invoices,
       (select count(*) from sales_invoices
         where organization_id = $1
           and to_char(issue_date, 'YYYY-MM') = $2) as sales_invoices,
       (select count(*) from documents
         where organization_id = $1
           and to_char(received_at, 'YYYY-MM') = $2) as documents`,
    [organizationId, period],
  );
  const row = rows[0] as Record<string, string>;
  return {
    bankTransactions: Number(row.bank_transactions),
    purchaseInvoices: Number(row.purchase_invoices),
    salesInvoices: Number(row.sales_invoices),
    documents: Number(row.documents),
  };
}

/**
 * Refresh the missing-document list for every organization the user
 * serves (owner/admin/accountant membership). Missing items derive
 * only from real counts in the client organization; items that have
 * arrived flip to 'received' automatically.
 */
export async function refreshOfficeRequests(
  pool: Pool,
  userId: string,
  period: string,
): Promise<OfficeClientView[]> {
  if (!/^\d{4}-\d{2}$/.test(period)) {
    throw new AutomationError(400, "Okres musi mieć format RRRR-MM.");
  }
  const { rows: memberships } = await pool.query(
    `select o.id, o.legal_name, o.kind, m.role,
            (select u.email from memberships om
               join users u on u.id = om.user_id
              where om.organization_id = o.id and om.role = 'owner'
              order by om.created_at asc limit 1) as owner_email
       from memberships m
       join organizations o on o.id = m.organization_id
      where m.user_id = $1 and m.role in ('owner', 'admin', 'accountant')
        and o.deleted_at is null
      order by o.legal_name`,
    [userId],
  );
  const clients: OfficeClientView[] = [];
  for (const membership of memberships as Record<string, unknown>[]) {
    const orgId = membership.id as string;
    const counts = await clientDocCounts(pool, orgId, period);
    const missing = missingDocumentItems(counts);
    for (const itemKind of ["bank-statement", "purchase-invoices", "sales-invoices", "documents"] as OfficeDocItemKind[]) {
      const isMissing = missing.includes(itemKind);
      await pool.query(
        `insert into office_document_requests
           (client_organization_id, requested_by, period, item_kind, status)
         values ($1,$2,$3,$4,$5)
         on conflict (client_organization_id, period, item_kind) do update
           set status = case
                 when office_document_requests.status = 'waived' then 'waived'
                 when $5 = 'received' then 'received'
                 when office_document_requests.status = 'received' then 'missing'
                 else office_document_requests.status end,
               updated_at = now()`,
        [orgId, userId, period, itemKind, isMissing ? "missing" : "received"],
      );
    }
    const { rows: requestRows } = await pool.query(
      `select * from office_document_requests
        where client_organization_id = $1 and period = $2
        order by item_kind`,
      [orgId, period],
    );
    clients.push({
      organizationId: orgId,
      legalName: membership.legal_name as string,
      kind: membership.kind as string,
      role: membership.role as string,
      ownerEmail: (membership.owner_email as string | null) ?? null,
      requests: (requestRows as Record<string, unknown>[]).map(officeRequestView),
    });
  }
  return clients;
}

async function sendReminderEmail(input: {
  to: string;
  subject: string;
  text: string;
}): Promise<{ status: "sent" | "draft" | "failed"; note: string }> {
  const captureFile = emailTestCaptureFile();
  if (captureFile) {
    await appendFile(
      captureFile,
      `${JSON.stringify({
        to: input.to, subject: input.subject, text: input.text,
        capturedAt: new Date().toISOString(), testOnly: true,
        kind: "office-document-reminder",
      })}\n`,
      "utf8",
    );
    return { status: "sent", note: "Wysłano kanałem testowym (capture) — tylko poza produkcją." };
  }
  const config = smtpConfig();
  if (!config) {
    return {
      status: "draft",
      note: "SMTP nieskonfigurowane — przypomnienie zapisane jako szkic do ręcznej wysyłki, nic nie zostało wysłane.",
    };
  }
  try {
    const transport = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      auth: config.user && config.pass ? { user: config.user, pass: config.pass } : undefined,
    });
    await transport.sendMail({
      from: config.from, to: input.to, subject: input.subject, text: input.text,
    });
    return { status: "sent", note: "Serwer SMTP przyjął wiadomość do wysyłki." };
  } catch (error) {
    return {
      status: "failed",
      note: `Wysyłka SMTP nie powiodła się (${error instanceof Error ? error.name : "błąd"}).`,
    };
  }
}

/* --------------------- chase reply templates ----------------------- */

export interface ChaseTemplateView {
  readonly id: string;
  readonly name: string;
  readonly language: string;
  readonly subject: string;
  readonly body: string;
  readonly builtin: boolean;
  readonly createdAt: string | null;
}

/**
 * Quick-reply templates for document chasing (LUMEN+): built-in
 * PL/EN templates plus the office user's own library. Templates are
 * the office's text — SALDO only substitutes the case fields
 * ({klient}, {okres}, {pozycja}, {biuro}) at send time.
 */
export async function listChaseTemplates(
  pool: Pool,
  userId: string,
): Promise<ChaseTemplateView[]> {
  const { rows } = await pool.query(
    `select * from chase_reply_templates
      where user_id = $1 order by created_at desc`,
    [userId],
  );
  const own = (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    name: row.name as string,
    language: row.language as string,
    subject: row.subject as string,
    body: row.body as string,
    builtin: false,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  }));
  const builtins = BUILTIN_CHASE_TEMPLATES.map((template) => ({
    id: template.id,
    name: template.name,
    language: template.language,
    subject: template.subject,
    body: template.body,
    builtin: true,
    createdAt: null,
  }));
  return [...own, ...builtins];
}

export async function createChaseTemplate(
  pool: Pool,
  userId: string,
  input: Record<string, unknown>,
): Promise<ChaseTemplateView> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const body = typeof input.body === "string" ? input.body.trim() : "";
  const subject = typeof input.subject === "string" ? input.subject.trim() : "";
  const language = input.language === "en" ? "en" : "pl";
  if (!name || !body) {
    throw new AutomationError(400, "Szablon wymaga nazwy i treści.");
  }
  if (name.length > 120 || body.length > 4000 || subject.length > 200) {
    throw new AutomationError(400, "Szablon jest za długi (nazwa 120, temat 200, treść 4000 znaków).");
  }
  const { rows } = await pool.query(
    `insert into chase_reply_templates (user_id, name, language, subject, body)
     values ($1,$2,$3,$4,$5) returning *`,
    [userId, name, language, subject, body],
  );
  const row = rows[0] as Record<string, unknown>;
  return {
    id: row.id as string,
    name: row.name as string,
    language: row.language as string,
    subject: row.subject as string,
    body: row.body as string,
    builtin: false,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

export async function updateChaseTemplate(
  pool: Pool,
  userId: string,
  templateId: string,
  input: Record<string, unknown>,
): Promise<ChaseTemplateView> {
  const current = (await listChaseTemplates(pool, userId)).find(
    (template) => template.id === templateId && !template.builtin,
  );
  if (!current) throw new AutomationError(404, "Szablon nie istnieje.");
  const name =
    typeof input.name === "string" && input.name.trim()
      ? input.name.trim()
      : current.name;
  const body =
    typeof input.body === "string" && input.body.trim()
      ? input.body.trim()
      : current.body;
  const subject =
    typeof input.subject === "string" ? input.subject.trim() : current.subject;
  const language =
    input.language === "en" || input.language === "pl"
      ? input.language
      : current.language;
  const { rows } = await pool.query(
    `update chase_reply_templates
        set name = $3, language = $4, subject = $5, body = $6, updated_at = now()
      where id = $1 and user_id = $2 returning *`,
    [templateId, userId, name, language, subject, body],
  );
  const row = rows[0] as Record<string, unknown>;
  return {
    id: row.id as string,
    name: row.name as string,
    language: row.language as string,
    subject: row.subject as string,
    body: row.body as string,
    builtin: false,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

export async function deleteChaseTemplate(
  pool: Pool,
  userId: string,
  templateId: string,
): Promise<void> {
  // Builtin ids ("builtin:…") and any non-UUID id are not deletable —
  // answer a clean 404 instead of leaking a database type error.
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      templateId,
    )
  ) {
    throw new AutomationError(404, "Szablon nie istnieje.");
  }
  const { rowCount } = await pool.query(
    `delete from chase_reply_templates where id = $1 and user_id = $2`,
    [templateId, userId],
  );
  if (!rowCount) throw new AutomationError(404, "Szablon nie istnieje.");
}

async function resolveChaseTemplate(
  pool: Pool,
  userId: string,
  templateId: string,
): Promise<{ subject: string; body: string } | null> {
  const builtin = BUILTIN_CHASE_TEMPLATES.find((t) => t.id === templateId);
  if (builtin) return { subject: builtin.subject, body: builtin.body };
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(templateId)) {
    return null;
  }
  const { rows } = await pool.query(
    `select subject, body from chase_reply_templates
      where id = $1 and user_id = $2`,
    [templateId, userId],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  return row
    ? { subject: row.subject as string, body: row.body as string }
    : null;
}

/**
 * Send (or draft) a reminder for one missing item. Without a
 * configured channel the reminder is stored as a DRAFT with its text —
 * reported honestly as not sent. With a templateId the text comes
 * from the office's quick-reply library (fields substituted from the
 * case); without one the built-in reminder text is used, as before.
 */
export async function sendOfficeReminder(
  pool: Pool,
  userId: string,
  requestId: string,
  channel: "email" | "manual",
  templateId?: string,
): Promise<OfficeRequestView> {
  const { rows } = await pool.query(
    `select r.*, o.legal_name as client_name,
            (select u.email from memberships om
               join users u on u.id = om.user_id
              where om.organization_id = o.id and om.role = 'owner'
              order by om.created_at asc limit 1) as owner_email,
            (select min(created_at) from office_document_requests
              where client_organization_id = r.client_organization_id
                and period = r.period and reminder_count > 0) as first_reminder_at
       from office_document_requests r
       join organizations o on o.id = r.client_organization_id
      where r.id = $1 and r.requested_by = $2`,
    [requestId, userId],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) throw new AutomationError(404, "Nie znaleziono prośby o dokument.");
  if (row.status === "received" || row.status === "waived") {
    throw new AutomationError(409, "Ta pozycja nie wymaga przypomnienia.");
  }
  const view = officeRequestView(row);
  const daysSinceFirst = row.first_reminder_at
    ? Math.floor(
        (Date.now() - new Date(row.first_reminder_at as string).getTime()) / 86_400_000,
      )
    : null;
  const nextCount = view.reminderCount + 1;
  const escalation = escalationFor(nextCount, daysSinceFirst);
  let text = reminderDraftText({
    clientName: row.client_name as string,
    period: view.period,
    items: [view.label],
    escalationLevel: escalation,
  });
  let subject = `Braki w dokumentach za ${view.period}: ${view.label}`;
  if (templateId) {
    const template = await resolveChaseTemplate(pool, userId, templateId);
    if (!template) {
      throw new AutomationError(404, "Szablon szybkiej odpowiedzi nie istnieje.");
    }
    const { rows: senderRows } = await pool.query(
      `select display_name from users where id = $1`,
      [userId],
    );
    const fields = {
      clientName: row.client_name as string,
      period: view.period,
      itemLabel: view.label,
      officeName: (senderRows[0]?.display_name as string | undefined) ?? "",
    };
    text = renderChaseTemplate(template.body, fields);
    subject = template.subject
      ? renderChaseTemplate(template.subject, fields)
      : subject;
  }

  let status: "sent" | "draft" | "failed" = "draft";
  let note = "Kanał ręczny: szkic zapisany do wysyłki poza SALDO.";
  if (channel === "email") {
    const ownerEmail = (row.owner_email as string | null) ?? null;
    if (!ownerEmail) {
      status = "draft";
      note = "Klient nie ma adresu e-mail właściciela w SALDO — szkic zapisany, nic nie wysłano.";
    } else {
      const sent = await sendReminderEmail({
        to: ownerEmail,
        subject,
        text,
      });
      status = sent.status;
      note = sent.note;
    }
  }

  const { rows: updated } = await pool.query(
    `update office_document_requests
        set reminder_count = $2,
            last_reminder_at = now(),
            last_reminder_channel = $3,
            last_reminder_status = $4,
            escalation_level = $5,
            status = case when $4 = 'sent' then 'requested' else status end,
            draft_text = $6,
            updated_at = now()
      where id = $1
      returning *`,
    [requestId, nextCount, channel, status, escalation, text],
  );
  const result = officeRequestView(updated[0] as Record<string, unknown>);
  return { ...result, draftText: `${text}\n\n[${note}]` };
}

export async function waiveOfficeRequest(
  pool: Pool,
  userId: string,
  requestId: string,
): Promise<void> {
  const { rowCount } = await pool.query(
    `update office_document_requests set status = 'waived', updated_at = now()
      where id = $1 and requested_by = $2`,
    [requestId, userId],
  );
  if (!rowCount) throw new AutomationError(404, "Nie znaleziono prośby o dokument.");
}

/* ------------------------------ month close --------------------------- */

export interface MonthClosePackageView {
  readonly id: string;
  readonly period: string;
  readonly status: string;
  readonly payload: Record<string, unknown>;
  readonly approvedAt: string | null;
  readonly createdAt: string;
}

function monthCloseView(row: Record<string, unknown>): MonthClosePackageView {
  return {
    id: row.id as string,
    period: row.period as string,
    status: row.status as string,
    payload: (row.payload ?? {}) as Record<string, unknown>,
    approvedAt: row.approved_at
      ? new Date(row.approved_at as string | Date).toISOString()
      : null,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

/**
 * Prepare the month-close package in the background: pending posting
 * proposals, unmatched bank transactions, documents still unprocessed
 * and the period's tax obligations with estimates from the Tax Engine.
 * Preparing NEVER closes the period — approval does, through the
 * existing closePeriod engine.
 */
export async function prepareMonthClosePackage(
  pool: Pool,
  organizationId: string,
  actorUserId: string | null,
  period: string,
): Promise<MonthClosePackageView> {
  if (!/^\d{4}-\d{2}$/.test(period)) {
    throw new AutomationError(400, "Okres musi mieć format RRRR-MM.");
  }
  const { rows: periodRows } = await pool.query(
    `select closed_at from accounting_periods
      where organization_id = $1 and period = $2`,
    [organizationId, period],
  );
  if ((periodRows[0] as { closed_at: unknown } | undefined)?.closed_at) {
    throw new AutomationError(409, `Okres ${period} jest już zamknięty.`);
  }
  const { rows: counts } = await pool.query(
    `select
       (select count(*) from posting_proposals
         where organization_id = $1 and period = $2 and status = 'proposed') as proposed,
       (select count(*) from bank_transactions
         where organization_id = $1 and match_status = 'unmatched'
           and to_char(booking_date, 'YYYY-MM') = $2) as unmatched,
       (select count(*) from documents
         where organization_id = $1 and status in ('received', 'processing')
           and to_char(received_at, 'YYYY-MM') = $2) as unprocessed_docs,
       (select count(*) from journal_entries
         where organization_id = $1 and period = $2 and status = 'posted') as posted_entries`,
    [organizationId, period],
  );
  const countRow = counts[0] as Record<string, string>;
  let obligations: { kind: string; title: string; dueDate: string; estimatedAmountMinor: number | null; status: string }[] = [];
  let taxError: string | null = null;
  try {
    const context = await organizationContext(pool, organizationId);
    const actor =
      actorUserId ??
      (await pool.query(
        `select user_id from memberships
          where organization_id = $1 and role = 'owner'
          order by created_at asc limit 1`,
        [organizationId],
      )).rows[0]?.user_id;
    if (actor && context) {
      const views = await generateTaxObligations(pool, context, actor as string);
      obligations = views
        .filter((view) => view.period === period)
        .map((view) => ({
          kind: view.kind,
          title: view.title,
          dueDate: view.dueDate,
          estimatedAmountMinor: view.estimatedAmountMinor,
          status: view.status,
        }));
    }
  } catch (error) {
    taxError =
      error instanceof Error
        ? error.message
        : "Silnik podatkowy nie zwrócił zobowiązań.";
  }
  const payload = {
    period,
    proposedPostings: Number(countRow.proposed),
    unmatchedTransactions: Number(countRow.unmatched),
    unprocessedDocuments: Number(countRow.unprocessed_docs),
    postedEntries: Number(countRow.posted_entries),
    obligations,
    taxError,
    readyToApprove:
      Number(countRow.proposed) === 0 && Number(countRow.unmatched) === 0,
    note:
      "Paczka jest propozycją zamknięcia. Miesiąc zamknie dopiero zatwierdzenie paczki przez człowieka; bez zatwierdzenia okres pozostaje otwarty.",
  };
  const { rows } = await pool.query(
    `insert into month_close_packages
       (organization_id, period, status, payload, prepared_by)
     values ($1,$2,'prepared',$3,$4)
     on conflict (organization_id, period) do update
       set payload = excluded.payload, prepared_by = excluded.prepared_by,
           status = case when month_close_packages.status = 'approved'
                         then 'approved' else 'prepared' end,
           updated_at = now()
     returning *`,
    [organizationId, period, JSON.stringify(payload), actorUserId],
  );
  return monthCloseView(rows[0] as Record<string, unknown>);
}

/**
 * Approve the package = close the period through the existing engine.
 * If the engine refuses (e.g. unresolved proposals), the package stays
 * 'prepared' and the refusal is the answer — nothing is forced.
 */
export async function approveMonthClosePackage(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  packageId: string,
): Promise<MonthClosePackageView> {
  const { rows } = await pool.query(
    `select * from month_close_packages
      where id = $1 and organization_id = $2`,
    [packageId, organizationId],
  );
  const pack = rows[0] as Record<string, unknown> | undefined;
  if (!pack) throw new AutomationError(404, "Nie znaleziono paczki zamknięcia.");
  if (pack.status !== "prepared") {
    throw new AutomationError(409, `Paczka ma status ${pack.status as string}.`);
  }
  await closePeriod(pool, {
    organizationId,
    period: pack.period as string,
    actorUserId,
    force: false,
  });
  const { rows: updated } = await pool.query(
    `update month_close_packages
        set status = 'approved', approved_by = $2, approved_at = now(),
            updated_at = now()
      where id = $1 returning *`,
    [packageId, actorUserId],
  );
  return monthCloseView(updated[0] as Record<string, unknown>);
}

export async function rejectMonthClosePackage(
  pool: Pool,
  organizationId: string,
  packageId: string,
): Promise<void> {
  const { rowCount } = await pool.query(
    `update month_close_packages set status = 'rejected', updated_at = now()
      where id = $1 and organization_id = $2 and status = 'prepared'`,
    [packageId, organizationId],
  );
  if (!rowCount) throw new AutomationError(404, "Nie znaleziono przygotowanej paczki.");
}

export async function listMonthClosePackages(
  pool: Pool,
  organizationId: string,
): Promise<MonthClosePackageView[]> {
  const { rows } = await pool.query(
    `select * from month_close_packages
      where organization_id = $1 order by period desc limit 24`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map(monthCloseView);
}

/* ------------------------------- HR flows ----------------------------- */

export interface HrFlowView {
  readonly id: string;
  readonly caseId: string;
  readonly caseNumber: string | null;
  readonly employeeId: string | null;
  readonly employeeName: string;
  readonly kind: string;
  readonly startDate: string | null;
  readonly createdAt: string;
}

const addDays = (date: string, days: number): string => {
  const parsed = new Date(`${date}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
};

/**
 * One-flow employee onboarding/offboarding: a case with the template
 * steps and typed deadlines. ZUS filings stay manual via PUE — the
 * steps say so on their face.
 */
export async function createHrFlow(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: {
    kind: "onboarding" | "offboarding";
    employeeId?: string | null;
    employeeName: string;
    startDate: string;
  },
): Promise<HrFlowView> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startDate ?? "")) {
    throw new AutomationError(400, "Podaj datę rozpoczęcia / ustania zatrudnienia.");
  }
  let employeeName = (input.employeeName ?? "").trim();
  if (input.employeeId) {
    const { rows } = await pool.query(
      `select first_name, last_name from employees
        where id = $1 and organization_id = $2`,
      [input.employeeId, organizationId],
    );
    const employee = rows[0] as { first_name: string; last_name: string } | undefined;
    if (!employee) throw new AutomationError(404, "Nie znaleziono pracownika.");
    employeeName = `${employee.first_name} ${employee.last_name}`;
  }
  if (employeeName.length < 3) {
    throw new AutomationError(400, "Podaj pracownika (z listy albo imię i nazwisko).");
  }
  const template = hrFlowTemplate(input.kind);
  const created = await createCaseWithSteps(pool, organizationId, actorUserId, {
    title:
      input.kind === "onboarding"
        ? `Onboarding pracownika: ${employeeName}`
        : `Offboarding pracownika: ${employeeName}`,
    category: "company",
    summary:
      input.kind === "onboarding"
        ? "Jeden obieg przyjęcia pracownika: umowa, badania, BHP, ZUS (dane przygotowawcze — zgłoszenie ręcznie przez PUE), dostępy i akta."
        : "Jeden obieg odejścia pracownika: świadectwo pracy, wyrejestrowanie ZUS (dane przygotowawcze — zgłoszenie ręcznie przez PUE), sprzęt i rozliczenia.",
    steps: template.steps.map((step) => ({ title: step.title, detail: step.detail })),
    deadlines: template.deadlines.map((deadline) => ({
      title: deadline.title,
      kind: deadline.kind,
      dueDate: addDays(input.startDate, deadline.offsetDays),
      source: deadline.source,
      confirmed: true,
    })),
  });
  const { rows } = await pool.query(
    `insert into hr_lifecycle_flows
       (organization_id, case_id, employee_id, employee_name, kind, start_date, created_by)
     values ($1,$2,$3,$4,$5,$6,$7)
     returning *`,
    [
      organizationId, created.id, input.employeeId ?? null, employeeName,
      input.kind, input.startDate, actorUserId,
    ],
  );
  const row = rows[0] as Record<string, unknown>;
  return {
    id: row.id as string,
    caseId: created.id,
    caseNumber: created.number,
    employeeId: (row.employee_id as string | null) ?? null,
    employeeName: row.employee_name as string,
    kind: row.kind as string,
    startDate: row.start_date ? dateOnly(row.start_date) : null,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

export async function listHrFlows(
  pool: Pool,
  organizationId: string,
): Promise<HrFlowView[]> {
  const { rows } = await pool.query(
    `select f.*, c.number as case_number
       from hr_lifecycle_flows f
       join cases c on c.id = f.case_id
      where f.organization_id = $1
      order by f.created_at desc limit 50`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    caseId: row.case_id as string,
    caseNumber: (row.case_number as string | null) ?? null,
    employeeId: (row.employee_id as string | null) ?? null,
    employeeName: row.employee_name as string,
    kind: row.kind as string,
    startDate: row.start_date ? dateOnly(row.start_date) : null,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  }));
}

/* ---------------------------- annual PIT prefill ---------------------- */

/**
 * Pre-fill the annual PIT (module C2 extension): find or create the
 * draft return for the year, attach every PIT-11 document that parses
 * and is not yet attached (as UNCONFIRMED sources for human review),
 * recalculate and report the gaps. Filing stays outside SALDO.
 */
export async function prefillAnnualPit(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: { year: number; form?: string },
): Promise<{
  returnId: string;
  attachedCount: number;
  gaps: string[];
  calculation: unknown;
}> {
  const year = input.year;
  if (!Number.isInteger(year) || year < 2020 || year > 2100) {
    throw new AutomationError(400, "Podaj rok podatkowy.");
  }
  const form = input.form ?? "PIT-37";
  const { rows: existing } = await pool.query(
    `select id from personal_tax_returns
      where organization_id = $1 and tax_year = $2 and form = $3
        and status = 'draft'
      order by version desc limit 1`,
    [organizationId, year, form],
  );
  let returnId = (existing[0]?.id as string | undefined) ?? null;
  if (!returnId) {
    const created = await createPersonalReturn(pool, organizationId, actorUserId, {
      year, form, filingMode: "single",
    });
    returnId = (created as { id: string }).id;
  }
  const { rows: docs } = await pool.query(
    `select d.id, e.raw_text
       from documents d
       left join document_extractions e on e.document_id = d.id
      where d.organization_id = $1
      order by d.received_at asc`,
    [organizationId],
  );
  const { rows: attachedRows } = await pool.query(
    `select document_id from personal_income_sources
      where return_id = $1 and document_id is not null`,
    [returnId],
  );
  const attached = new Set(
    (attachedRows as { document_id: string }[]).map((r) => r.document_id),
  );
  let attachedCount = 0;
  let documentsWithoutText = 0;
  for (const doc of docs as { id: string; raw_text: string | null }[]) {
    if (attached.has(doc.id)) continue;
    if (!doc.raw_text) {
      documentsWithoutText += 1;
      continue;
    }
    const parsed = parsePit11Text(doc.raw_text);
    const looksLikePit11 =
      /pit-11/i.test(doc.raw_text) &&
      (parsed.revenueMinor !== null || parsed.payerName !== null);
    if (!looksLikePit11) continue;
    await addPit11FromDocument(pool, organizationId, actorUserId, returnId, doc.id);
    attachedCount += 1;
  }
  const calculation = await calculateAndStore(pool, organizationId, returnId);
  const { rows: sourceRows } = await pool.query(
    `select count(*)::int as total,
            count(*) filter (where not confirmed)::int as unconfirmed
       from personal_income_sources where return_id = $1`,
    [returnId],
  );
  const { rows: reliefRows } = await pool.query(
    `select count(*)::int as total from personal_reliefs where return_id = $1`,
    [returnId],
  );
  const gaps = annualPitGaps({
    attachedNow: attachedCount,
    totalSources: Number((sourceRows[0] as { total: number }).total),
    unconfirmedSources: Number((sourceRows[0] as { unconfirmed: number }).unconfirmed),
    documentsWithoutText,
    reliefsCount: Number((reliefRows[0] as { total: number }).total),
  });
  return { returnId, attachedCount, gaps, calculation };
}

/* ------------------------- scheduler orchestration -------------------- */

/**
 * Office chase pass for the scheduler: refresh missing-document status
 * for the previous month for every user who serves organizations, and
 * recompute escalation levels from reminder age. Nothing is sent here
 * — reminders go out only through a human action (or remain drafts).
 */
export async function runOfficeChase(
  pool: Pool,
  now: Date,
): Promise<{ users: number; requests: number }> {
  const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const period = prev.toISOString().slice(0, 7);
  const { rows: users } = await pool.query(
    `select distinct requested_by from office_document_requests`,
  );
  let refreshed = 0;
  for (const user of users as { requested_by: string }[]) {
    await refreshOfficeRequests(pool, user.requested_by, period).catch(
      () => undefined,
    );
    refreshed += 1;
  }
  const { rows: open } = await pool.query(
    `select id, reminder_count,
            (select min(last_reminder_at) from office_document_requests r2
              where r2.client_organization_id = r.client_organization_id
                and r2.period = r.period) as first_reminder_at
       from office_document_requests r
      where status in ('missing', 'requested') and reminder_count > 0`,
  );
  let updated = 0;
  for (const row of open as Record<string, unknown>[]) {
    const first = row.first_reminder_at
      ? new Date(row.first_reminder_at as string).getTime()
      : null;
    const days = first ? Math.floor((now.getTime() - first) / 86_400_000) : null;
    const level = escalationFor(Number(row.reminder_count), days);
    await pool.query(
      `update office_document_requests set escalation_level = $2, updated_at = now()
        where id = $1`,
      [row.id, level],
    );
    updated += 1;
  }
  return { users: refreshed, requests: updated };
}

/** Previous month period (YYYY-MM) for a date. */
export function previousPeriod(now: Date): string {
  const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return prev.toISOString().slice(0, 7);
}

import type { Pool } from "pg";
import {
  buildAutoFill,
  counterpartyBlock,
  matchDocumentTemplate,
  organizationBlock,
  renderDocumentTemplate,
  type CounterpartyFillData,
  type OrganizationFillData,
} from "@/domain/documentTemplates";
import {
  GENERATED_DRAFT_STATUS,
  buildDraftGenerationPrompt,
  extractDraftPlaceholders,
  finalizeGeneratedDraft,
} from "@/domain/documentDraft";
import { scrubBrainText } from "@/domain/coreBrain";

/**
 * DOCUMENT TEMPLATES service: loads the auto-fill context (the
 * organization itself and its CRM counterparties) for one
 * organization and renders documents server-side, so the values come
 * from the database — never from a client-supplied copy of party
 * data. Client input may add manual fields and override a prefilled
 * value deliberately, but the defaults are SALDO's own records.
 */

interface Row {
  [key: string]: unknown;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

export async function getTemplateContext(pool: Pool, organizationId: string) {
  const orgResult = await pool.query(
    `select id, kind, legal_name, nip, krs, regon, legal_form,
            address_line1, address_line2
       from organizations where id = $1`,
    [organizationId],
  );
  const orgRow = (orgResult.rows[0] ?? null) as Row | null;
  const organization: OrganizationFillData | null = orgRow
    ? {
        legalName: orgRow.legal_name as string,
        nip: str(orgRow.nip),
        krs: str(orgRow.krs),
        regon: str(orgRow.regon),
        legalForm: str(orgRow.legal_form),
        addressLine1: str(orgRow.address_line1),
        addressLine2: str(orgRow.address_line2),
        kind: orgRow.kind as string,
      }
    : null;

  const cpResult = await pool.query(
    `select id, name, nip, regon, krs, legal_form, address_line1,
            address_line2, postal_code, city, email, phone
       from counterparties where organization_id = $1
      order by name limit 500`,
    [organizationId],
  );
  const counterparties = cpResult.rows.map((raw) => {
    const row = raw as Row;
    const fill: CounterpartyFillData = {
      name: row.name as string,
      nip: str(row.nip),
      regon: str(row.regon),
      krs: str(row.krs),
      legalForm: str(row.legal_form),
      addressLine1: str(row.address_line1),
      addressLine2: str(row.address_line2),
      postalCode: str(row.postal_code),
      city: str(row.city),
      email: str(row.email),
      phone: str(row.phone),
    };
    return { id: row.id as string, ...fill };
  });

  return { organization, counterparties };
}

export async function generateDocument(
  pool: Pool,
  input: {
    organizationId: string;
    templateId: string;
    counterpartyId?: string | null;
    data?: Record<string, string>;
  },
) {
  const context = await getTemplateContext(pool, input.organizationId);
  if (!context.organization) {
    throw new Error("Nie znaleziono organizacji.");
  }
  const counterparty =
    context.counterparties.find((item) => item.id === input.counterpartyId) ??
    null;
  const autoFill = buildAutoFill({
    organization: context.organization,
    counterparty,
  });
  // Auto-fill is the base; explicit form values win (the user saw the
  // prefilled value and may correct it before generating).
  const data: Record<string, string> = { ...autoFill };
  for (const [key, value] of Object.entries(input.data ?? {})) {
    if (typeof value === "string") data[key] = value;
  }
  const rendered = renderDocumentTemplate({
    templateId: input.templateId,
    data,
  });
  return {
    ...rendered,
    missingFieldKeys: rendered.missingFields.map((field) => field.key),
  };
}

/* ------------------------- „Stwórz z opisu" ------------------------- */

/**
 * Generator tekstu szkicu przy braku wzoru. Domyślna implementacja
 * produkcyjna idzie bramką modeli SALDO (src/server/ai/service —
 * router kolektywu CORE: wyłącznie skonfigurowane, darmowe modele,
 * budżet i rejestr użyć jak każde zadanie AI w SALDO), z klasą
 * wrażliwości `internal`: do modelu wychodzi wyłącznie tekst po
 * deterministycznym scrubie kształtów identyfikatorów
 * (scrubBrainText — PESEL/NIP/e-mail/telefon), więc dane poufne
 * finansowe nie opuszczają SALDO tą ścieżką. Kanał Brain API CORE
 * (core-brain) NIE jest tu użyty celowo: jego kontrakt zna wyłącznie
 * szablony badawcze (company-research, market-scan) i zwraca
 * ustalenia, nie dokument — udawanie, że to generowanie dokumentu,
 * byłoby nieuczciwe. Testy wstrzykują własny generator (mock CORE).
 */
export type DraftTextGenerator = (input: {
  pool: Pool;
  organizationId: string;
  actorUserId: string;
  system: string;
  user: string;
}) => Promise<{ text: string; provider: string | null; modelId: string | null }>;

export const defaultDraftTextGenerator: DraftTextGenerator = async (input) => {
  const { complete } = await import("@/server/ai/service");
  const result = await complete(input.pool, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    taskClass: "reasoning",
    sensitivity: "internal",
    messages: [
      { role: "system", content: input.system },
      { role: "user", content: input.user },
    ],
    maxCompletionTokens: 3000,
  });
  return { text: result.content, provider: result.provider, modelId: result.modelId };
};

export interface GeneratedDraftRow {
  readonly id: string;
  readonly origin: "template" | "core_generated";
  readonly matchedTemplateId: string | null;
  readonly status: typeof GENERATED_DRAFT_STATUS;
  readonly title: string;
  readonly body: string;
  readonly placeholders: readonly string[];
  readonly generatorProvider: string | null;
  readonly generatorModel: string | null;
  readonly sourceDescription: string;
  readonly createdAt: string | null;
}

function draftDto(row: Row): GeneratedDraftRow {
  const placeholdersRaw = row.placeholders;
  const placeholders = Array.isArray(placeholdersRaw)
    ? placeholdersRaw.map(String)
    : typeof placeholdersRaw === "string"
      ? (JSON.parse(placeholdersRaw) as string[])
      : [];
  return {
    id: String(row.id),
    origin: row.origin as GeneratedDraftRow["origin"],
    matchedTemplateId: (row.matched_template_id as string | null) ?? null,
    status: GENERATED_DRAFT_STATUS,
    title: String(row.title),
    body: String(row.body),
    placeholders,
    generatorProvider: (row.generator_provider as string | null) ?? null,
    generatorModel: (row.generator_model as string | null) ?? null,
    sourceDescription: String(row.source_description),
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : ((row.created_at as string | null) ?? null),
  };
}

async function saveDraft(
  pool: Pool,
  input: {
    organizationId: string;
    createdBy: string | null;
    counterpartyId: string | null;
    sourceDescription: string;
    origin: "template" | "core_generated";
    matchedTemplateId: string | null;
    title: string;
    body: string;
    placeholders: readonly string[];
    generatorProvider: string | null;
    generatorModel: string | null;
  },
): Promise<GeneratedDraftRow> {
  const { rows } = await pool.query(
    `insert into document_template_drafts
       (organization_id, created_by, counterparty_id, source_description,
        origin, matched_template_id, status, title, body, placeholders,
        generator_provider, generator_model)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12)
     returning *`,
    [
      input.organizationId,
      input.createdBy,
      input.counterpartyId,
      input.sourceDescription,
      input.origin,
      input.matchedTemplateId,
      GENERATED_DRAFT_STATUS,
      input.title,
      input.body,
      JSON.stringify(input.placeholders),
      input.generatorProvider,
      input.generatorModel,
    ],
  );
  return draftDto(rows[0] as Row);
}

export async function listGeneratedDrafts(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select * from document_template_drafts
      where organization_id = $1
      order by created_at desc limit 50`,
    [organizationId],
  );
  return (rows as Row[]).map(draftDto);
}

/**
 * Akcja „Stwórz z opisu":
 *  1) deterministyczne dopasowanie opisu do rejestru wzorów
 *     (matchDocumentTemplate) — sygnały słowne, bez modelu;
 *  2a) jest wzór → istniejące wypełnianie z danych organizacji
 *      i kontrahenta (generateDocument);
 *  2b) brak wzoru → profesjonalny szkic z opisu przez generator
 *      tekstu (ściśly prompt z src/domain/documentDraft.ts).
 * Wynik obu ścieżek zapisuje się jako SZKIC (status
 * generated_draft) w magazynie szkiców document_template_drafts —
 * nigdy w rejestrze wzorów.
 */
export async function createFromDescription(
  pool: Pool,
  input: {
    organizationId: string;
    createdBy: string | null;
    description: string;
    counterpartyId?: string | null;
    data?: Record<string, string>;
  },
  deps: { generateText?: DraftTextGenerator } = {},
) {
  const description = (input.description ?? "").trim();
  if (description.length < 10 || description.length > 2000) {
    throw new Error("Opis dokumentu ma mieć od 10 do 2000 znaków.");
  }
  const context = await getTemplateContext(pool, input.organizationId);
  if (!context.organization) {
    throw new Error("Nie znaleziono organizacji.");
  }
  const counterparty =
    context.counterparties.find((item) => item.id === input.counterpartyId) ??
    null;

  const match = matchDocumentTemplate(description);
  if (match) {
    const rendered = await generateDocument(pool, {
      organizationId: input.organizationId,
      templateId: match.template.id,
      counterpartyId: counterparty?.id ?? null,
      data: input.data ?? {},
    });
    const draft = await saveDraft(pool, {
      organizationId: input.organizationId,
      createdBy: input.createdBy,
      counterpartyId: counterparty?.id ?? null,
      sourceDescription: description,
      origin: "template",
      matchedTemplateId: match.template.id,
      title: rendered.title,
      body: rendered.body,
      placeholders: rendered.missingFields.map(
        (field) => field.labelPl,
      ),
      generatorProvider: null,
      generatorModel: null,
    });
    return {
      kind: "template" as const,
      match: {
        templateId: match.template.id,
        title: match.template.title,
        score: match.score,
        strongSignals: match.strongSignals,
        weakSignals: match.weakSignals,
      },
      rendered,
      draft,
    };
  }

  const prompt = buildDraftGenerationPrompt({
    description: scrubBrainText(description),
    organizationBlock: context.organization
      ? scrubBrainText(organizationBlock(context.organization))
      : null,
    counterpartyBlock: counterparty
      ? scrubBrainText(counterpartyBlock(counterparty))
      : null,
  });
  const generateText = deps.generateText ?? defaultDraftTextGenerator;
  const generated = await generateText({
    pool,
    organizationId: input.organizationId,
    actorUserId: input.createdBy ?? "",
    system: prompt.system,
    user: prompt.user,
  });
  const finalized = finalizeGeneratedDraft(generated.text);
  const draft = await saveDraft(pool, {
    organizationId: input.organizationId,
    createdBy: input.createdBy,
    counterpartyId: counterparty?.id ?? null,
    sourceDescription: description,
    origin: "core_generated",
    matchedTemplateId: null,
    title: finalized.title,
    body: finalized.body,
    placeholders: finalized.placeholders,
    generatorProvider: generated.provider,
    generatorModel: generated.modelId,
  });
  return {
    kind: "generated" as const,
    match: null,
    draft,
    placeholders: extractDraftPlaceholders(finalized.body),
  };
}

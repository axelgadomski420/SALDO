import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

import {
  DOCUMENT_TEMPLATES,
  documentTemplateById,
  matchDocumentTemplate,
  normalizeForMatch,
} from "../src/domain/documentTemplates.ts";
import {
  GENERATED_DRAFT_CLAUSE,
  GENERATED_DRAFT_STATUS,
  buildDraftGenerationPrompt,
  extractDraftPlaceholders,
  finalizeGeneratedDraft,
} from "../src/domain/documentDraft.ts";

register("./helpers/ts-path-alias.mjs", import.meta.url);

/* --------------------------- dopasowanie --------------------------- */

test("z opisu: dopasowanie pozytywne — NDA, wezwanie, protokół, najem, pełnomocnictwo", () => {
  const cases: [string, string][] = [
    ["Potrzebuję umowy o zachowaniu poufności z kontrahentem przed rozmowami handlowymi.", "umowa-nda"],
    ["Przygotuj wezwanie do zapłaty za przeterminowaną fakturę od kontrahenta.", "wezwanie-do-zaplaty"],
    ["Potrzebny protokół zdawczo-odbiorczy przekazania laptopa pracownikowi serwisu.", "protokol-zdawczo-odbiorczy"],
    ["Chcę umowę najmu lokalu biurowego dla mojej firmy.", "umowa-lease"],
    ["Wystaw pełnomocnictwo dla księgowej do reprezentowania firmy w urzędzie.", "umowa-power-of-attorney"],
    ["Umowa zlecenia dla grafika na przygotowanie materiałów reklamowych.", "umowa-mandate"],
    ["Aneks do umowy z dostawcą zmieniający termin płatności.", "umowa-annex"],
  ];
  for (const [description, expectedId] of cases) {
    const match = matchDocumentTemplate(description);
    assert.ok(match, description);
    assert.equal(match.template.id, expectedId, description);
    assert.ok(match.score > 0);
  }
});

test("z opisu: normalizacja znosi diakrytyki i wielkość liter", () => {
  assert.equal(normalizeForMatch("ŻÓŁĆ Łódź ĄĘ"), "zolc lodz ae");
  const match = matchDocumentTemplate("POTRZEBUJE UMOWY O ZACHOWANIU POUFNOSCI");
  assert.equal(match?.template.id, "umowa-nda");
});

test("z opisu: brak dopasowania dla dokumentów spoza rejestru i wzorów zaplanowanych", () => {
  assert.equal(
    matchDocumentTemplate(
      "Regulamin współpracy z influencerem: zasady rozliczeń za kampanie w mediach społecznościowych i prawa do wizerunku.",
    ),
    null,
  );
  assert.equal(
    matchDocumentTemplate("Procedura reklamacyjna dla sklepu internetowego z etapami rozpatrywania zgłoszeń klientów."),
    null,
  );
  // Wzór zaplanowany (planned) nie jest dopasowaniem — opis idzie na
  // ścieżkę generowania szkicu, nie udaje dostępnego wzoru.
  assert.equal(
    matchDocumentTemplate("Wniosek o urlop wypoczynkowy dla pracownika na sierpień."),
    null,
  );
  assert.equal(matchDocumentTemplate(""), null);
  assert.equal(matchDocumentTemplate("dokument"), null);
});

/* ------------------------------ prompt ------------------------------ */

test("z opisu: prompt generowania jest ścisły — tylko fakty, luki jako znaczniki", () => {
  const prompt = buildDraftGenerationPrompt({
    description: "Regulamin współpracy z influencerem przez 3 miesiące.",
    organizationBlock: "Przykładowa sp. z o.o.",
    counterpartyBlock: null,
  });
  assert.match(prompt.system, /Nie wymyślaj/);
  assert.match(prompt.system, /\[DO UZUPEŁNIENIA: nazwa informacji\]/);
  assert.match(prompt.system, /Zero wodolejstwa/);
  assert.match(prompt.user, /Regulamin współpracy z influencerem/);
  assert.match(prompt.user, /Przykładowa sp\. z o\.o\./);
});

test("z opisu: finalizacja szkicu dopisuje klauzulę i wyciąga luki", () => {
  const finalized = finalizeGeneratedDraft(
    "REGULAMIN WSPÓŁPRACY\n\n§ 1. Przedmiot\nWspółpraca przez [DO UZUPEŁNIENIA: okres współpracy]. Wynagrodzenie: [DO UZUPEŁNIENIA: kwota].",
  );
  assert.equal(finalized.title, "REGULAMIN WSPÓŁPRACY");
  assert.ok(finalized.body.includes(GENERATED_DRAFT_CLAUSE));
  assert.match(finalized.body, /wzór roboczy do weryfikacji, nie porada prawna/);
  assert.deepEqual(finalized.placeholders, ["okres współpracy", "kwota"]);
  assert.deepEqual(
    extractDraftPlaceholders("a [DO UZUPEŁNIENIA: x] b [DO UZUPEŁNIENIA: x]"),
    ["x"],
  );
  assert.throws(() => finalizeGeneratedDraft("   "));
  assert.throws(() => finalizeGeneratedDraft("za krótkie"));
});

/* ------------------------------ serwis ------------------------------ */

const ORG_ROW = {
  id: "org-1",
  kind: "company",
  legal_name: "Przykładowa sp. z o.o.",
  nip: "1234567883",
  krs: null,
  regon: null,
  legal_form: "sp. z o.o.",
  address_line1: "ul. Testowa 1",
  address_line2: "00-001 Warszawa",
};
const CP_ROW = {
  id: "cp-1",
  name: "Kontrahent S.A.",
  nip: "5261040828",
  regon: null,
  krs: null,
  legal_form: null,
  address_line1: "ul. Handlowa 5",
  address_line2: null,
  postal_code: "30-001",
  city: "Kraków",
  email: null,
  phone: null,
};

function fakePool() {
  const saved: Record<string, unknown>[] = [];
  return {
    saved,
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes("from organizations")) return { rows: [ORG_ROW] };
      if (sql.includes("from counterparties")) return { rows: [CP_ROW] };
      if (sql.includes("insert into document_template_drafts")) {
        const row = {
          id: `draft-${saved.length + 1}`,
          organization_id: params[0],
          created_by: params[1],
          counterparty_id: params[2],
          source_description: params[3],
          origin: params[4],
          matched_template_id: params[5],
          status: params[6],
          title: params[7],
          body: params[8],
          placeholders: params[9],
          generator_provider: params[10],
          generator_model: params[11],
          created_at: new Date("2026-12-22T18:00:00Z"),
        };
        saved.push(row);
        return { rows: [row] };
      }
      if (sql.includes("from document_template_drafts")) return { rows: saved };
      throw new Error(`fakePool: nieobsłużone SQL: ${sql.slice(0, 80)}`);
    },
  };
}

test("z opisu (serwis): jest wzór → wypełnienie z danych, generator NIE jest wołany", async () => {
  const service = await import("../src/server/documentTemplates/service.ts");
  const pool = fakePool();
  let generatorCalls = 0;
  const result = await service.createFromDescription(
    pool as never,
    {
      organizationId: "org-1",
      createdBy: "user-1",
      description: "Potrzebuję umowy o zachowaniu poufności z kontrahentem.",
      counterpartyId: "cp-1",
    },
    {
      generateText: async () => {
        generatorCalls += 1;
        return { text: "nie powinno się wydarzyć", provider: null, modelId: null };
      },
    },
  );
  assert.equal(generatorCalls, 0);
  assert.equal(result.kind, "template");
  if (result.kind !== "template") assert.fail("oczekiwano ścieżki wzoru");
  assert.equal(result.match.templateId, "umowa-nda");
  assert.match(result.draft.body, /Przykładowa sp\. z o\.o\./);
  assert.match(result.draft.body, /Kontrahent S\.A\./);
  assert.equal(result.draft.origin, "template");
  assert.equal(result.draft.status, GENERATED_DRAFT_STATUS);
  assert.equal(pool.saved.length, 1);
});

test("z opisu (serwis): brak wzoru → generowanie przy zamockowanym CORE, szkic poza rejestrem", async () => {
  const service = await import("../src/server/documentTemplates/service.ts");
  const pool = fakePool();
  const registrySizeBefore = DOCUMENT_TEMPLATES.length;
  let seenPrompt: { system: string; user: string } | null = null;
  const result = await service.createFromDescription(
    pool as never,
    {
      organizationId: "org-1",
      createdBy: "user-1",
      description:
        "Regulamin współpracy z influencerem (NIP 5261040828) na kampanie w mediach społecznościowych przez 3 miesiące.",
      counterpartyId: "cp-1",
    },
    {
      generateText: async (input) => {
        seenPrompt = { system: input.system, user: input.user };
        return {
          text: "REGULAMIN WSPÓŁPRACY Z INFLUENCEREM\n\n§ 1. Przedmiot\nKampanie w mediach społecznościowych przez 3 miesiące.\nWynagrodzenie: [DO UZUPEŁNIENIA: kwota wynagrodzenia].\n\nPodpisy: …………………",
          provider: "groq",
          modelId: "mock-core-model",
        };
      },
    },
  );
  assert.equal(result.kind, "generated");
  if (result.kind !== "generated") assert.fail("oczekiwano ścieżki generowania");
  // Prompt poszedł po scrubie: kształt NIP nie opuszcza SALDO.
  assert.ok(seenPrompt);
  assert.doesNotMatch(seenPrompt.user, /5261040828/);
  assert.match(seenPrompt.system, /Nie wymyślaj/);
  // Szkic: status, klauzula, luki, oznaczenie generatora.
  assert.equal(result.draft.origin, "core_generated");
  assert.equal(result.draft.status, "generated_draft");
  assert.equal(result.draft.matchedTemplateId, null);
  assert.deepEqual(result.draft.placeholders, ["kwota wynagrodzenia"]);
  assert.match(result.draft.body, /\[DO UZUPEŁNIENIA: kwota wynagrodzenia\]/);
  assert.ok(result.draft.body.includes(GENERATED_DRAFT_CLAUSE));
  assert.equal(result.draft.generatorProvider, "groq");
  assert.equal(result.draft.generatorModel, "mock-core-model");
  // Niezmiennik: szkic NIE trafia do rejestru wzorów.
  assert.equal(DOCUMENT_TEMPLATES.length, registrySizeBefore);
  assert.equal(documentTemplateById(result.draft.id), null);
  assert.ok(
    DOCUMENT_TEMPLATES.every((t) => t.id !== result.draft.id),
    "szkic nie może pojawić się w rejestrze wzorów",
  );
  // Magazyn szkiców zwraca zapisany szkic z jawnym statusem.
  const drafts = await service.listGeneratedDrafts(pool as never, "org-1");
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0]?.status, "generated_draft");
});

test("z opisu (serwis): zbyt krótki opis jest odrzucany przed dopasowaniem i generowaniem", async () => {
  const service = await import("../src/server/documentTemplates/service.ts");
  const pool = fakePool();
  await assert.rejects(
    service.createFromDescription(pool as never, {
      organizationId: "org-1",
      createdBy: "user-1",
      description: "umowa",
    }),
    /od 10 do 2000 znaków/,
  );
  assert.equal(pool.saved.length, 0);
});

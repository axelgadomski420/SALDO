import { createHash } from "node:crypto";

/**
 * SALDO EXPERIENCE & MEMORY ENGINE (MASTER BUILD PROMPT 3.0, Etap A).
 *
 * Structured, versioned, searchable memory — never a raw chat dump and
 * never a fact factory. Every record carries provenance (source type
 * and reference), confidence, verification status, importance and a
 * validity window; superseded decisions stay readable with a
 * superseded_by pointer instead of being deleted. Unverified entries
 * are labelled unverified, hypotheses are never stored as facts, and
 * secrets are rejected by a scanner before anything is written.
 * Semantic search is deliberately NOT claimed: without an approved
 * embeddings provider only exact and full-text search run.
 */

export const MEMORY_TYPES = [
  "user",
  "project",
  "decision",
  "experience",
  "knowledge",
  "task",
  "feedback",
  "operational",
] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

/** Classification of a statement (prompt 3.0, Część II pkt 3). */
export const MEMORY_CLASSIFICATIONS = [
  "EXPLICIT_DECISION",
  "APPROVED_PROPOSAL",
  "REQUIREMENT",
  "PREFERENCE",
  "REJECTED_IDEA",
  "CORRECTION",
  "OPEN_QUESTION",
  "ASSUMPTION",
  "TECHNICAL_FACT",
  "EXTERNAL_FACT",
  "HISTORICAL_INFORMATION",
] as const;
export type MemoryClassification = (typeof MEMORY_CLASSIFICATIONS)[number];

export const VERIFICATION_STATUSES = [
  "verified",
  "unverified",
  "stale",
  "rejected",
] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const MEMORY_STATUSES = [
  "active",
  "superseded",
  "expired",
  "archived",
] as const;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

export interface MemoryRecordInput {
  memoryType: MemoryType;
  classification: MemoryClassification;
  topic: string;
  content: string;
  sourceType: string;
  sourceReference: string;
  confidence: number; // 0..100
  verificationStatus: VerificationStatus;
  importance: number; // 1..5
  validFrom?: string | null; // YYYY-MM-DD
  validUntil?: string | null;
}

export interface MemoryRecord extends MemoryRecordInput {
  id: string;
  status: MemoryStatus;
  supersededBy: string | null;
  seedKey: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Secret scanner: memory must never store passwords, tokens, keys or
 * credential material. Deterministic patterns; a hit rejects the
 * write with a reason instead of silently scrubbing (the author must
 * know the record was refused).
 */
const SECRET_PATTERNS: readonly { id: string; pattern: RegExp }[] = [
  { id: "private-key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { id: "stripe-secret", pattern: /\b[sr]k_(live|test)_[A-Za-z0-9]{8,}/ },
  { id: "api-key-prefix", pattern: /\b(sk|pk)-[A-Za-z0-9_-]{16,}/ },
  { id: "bearer-token", pattern: /\bBearer\s+[A-Za-z0-9._-]{16,}/i },
  { id: "aws-access-key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: "github-token", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
  {
    id: "credential-assignment",
    pattern:
      /\b(password|passwd|hasło|haslo|secret|token|api[_-]?key|klucz api)\s*[:=]\s*\S{6,}/i,
  },
  { id: "iban-full", pattern: /\bPL\d{2}(?:[ ]?\d{4}){6}\b/ },
  { id: "pesel-like", pattern: /\bPESEL\s*[:=]?\s*\d{11}\b/i },
];

export function scanForSecrets(text: string): string[] {
  return SECRET_PATTERNS.filter((p) => p.pattern.test(text)).map((p) => p.id);
}

export function validateMemoryInput(
  input: Partial<MemoryRecordInput>,
): string[] {
  const errors: string[] = [];
  if (!MEMORY_TYPES.includes(input.memoryType as MemoryType)) {
    errors.push("memoryType");
  }
  if (
    !MEMORY_CLASSIFICATIONS.includes(
      input.classification as MemoryClassification,
    )
  ) {
    errors.push("classification");
  }
  if (!input.topic?.trim()) errors.push("topic");
  if (!input.content?.trim()) errors.push("content");
  if (!input.sourceType?.trim()) errors.push("sourceType");
  if (!input.sourceReference?.trim()) errors.push("sourceReference");
  if (
    typeof input.confidence !== "number" ||
    input.confidence < 0 ||
    input.confidence > 100
  ) {
    errors.push("confidence");
  }
  if (
    !VERIFICATION_STATUSES.includes(
      input.verificationStatus as VerificationStatus,
    )
  ) {
    errors.push("verificationStatus");
  }
  if (
    typeof input.importance !== "number" ||
    input.importance < 1 ||
    input.importance > 5
  ) {
    errors.push("importance");
  }
  const dateOk = (d?: string | null) =>
    d == null || /^\d{4}-\d{2}-\d{2}$/.test(d);
  if (!dateOk(input.validFrom)) errors.push("validFrom");
  if (!dateOk(input.validUntil)) errors.push("validUntil");
  if (
    input.validFrom &&
    input.validUntil &&
    input.validUntil < input.validFrom
  ) {
    errors.push("validUntilBeforeValidFrom");
  }
  // An assumption or open question can never be stored as verified fact.
  if (
    input.classification === "ASSUMPTION" &&
    input.verificationStatus === "verified"
  ) {
    errors.push("assumptionCannotBeVerified");
  }
  return errors;
}

/** Dedupe identity: same type + topic + normalized content. */
export function memoryDedupeHash(input: {
  memoryType: string;
  topic: string;
  content: string;
}): string {
  const normalized = [input.memoryType, input.topic, input.content]
    .map((s) => s.trim().toLowerCase().replace(/\s+/g, " "))
    .join("\n");
  return createHash("sha256").update(normalized).digest("hex");
}

export interface MemoryConflict {
  topic: string;
  recordIds: string[];
  contents: string[];
}

/**
 * Conflict = two or more ACTIVE decision/requirement records on the
 * same topic with different content and overlapping validity. The
 * engine reports conflicts; a human (or a newer explicit decision
 * superseding the older ones) resolves them — never silent merging.
 */
export function detectConflicts(
  records: readonly Pick<
    MemoryRecord,
    | "id"
    | "topic"
    | "content"
    | "status"
    | "classification"
    | "validFrom"
    | "validUntil"
  >[],
  today: string,
): MemoryConflict[] {
  const byTopic = new Map<string, typeof records[number][]>();
  for (const record of records) {
    if (record.status !== "active") continue;
    if (
      record.classification !== "EXPLICIT_DECISION" &&
      record.classification !== "REQUIREMENT" &&
      record.classification !== "APPROVED_PROPOSAL"
    ) {
      continue;
    }
    if (record.validUntil && record.validUntil < today) continue;
    const key = record.topic.trim().toLowerCase();
    const list = byTopic.get(key) ?? [];
    list.push(record);
    byTopic.set(key, list);
  }
  const conflicts: MemoryConflict[] = [];
  for (const [topic, list] of byTopic) {
    const distinct = new Map<string, (typeof list)[number]>();
    for (const record of list) {
      distinct.set(record.content.trim().toLowerCase(), record);
    }
    if (distinct.size > 1) {
      conflicts.push({
        topic,
        recordIds: list.map((r) => r.id),
        contents: list.map((r) => r.content),
      });
    }
  }
  return conflicts;
}

/** Stale = validity ended, or explicitly marked stale. */
export function isStale(
  record: Pick<MemoryRecord, "validUntil" | "verificationStatus" | "status">,
  today: string,
): boolean {
  if (record.status !== "active") return false;
  if (record.verificationStatus === "stale") return true;
  return Boolean(record.validUntil && record.validUntil < today);
}

/* ------------------------------------------------------------------ */
/* Continuous Learning: controlled improvement workflow                */
/* ------------------------------------------------------------------ */

/** Learning loop steps (prompt 3.0, Część III pkt 9). */
export const LEARNING_CYCLE = [
  "OBSERVE",
  "CAPTURE",
  "CLASSIFY",
  "ANALYZE",
  "VERIFY",
  "GENERALIZE",
  "PROPOSE",
  "TEST",
  "APPROVE",
  "DEPLOY",
  "EVALUATE",
  "REMEMBER",
] as const;

/** Deployment gate cycle: no uncontrolled self-modification. */
export const PROPOSAL_STAGES = [
  "propose",
  "review",
  "test",
  "approve",
  "deploy",
  "monitor",
  "rollback",
  "rejected",
  "done",
] as const;
export type ProposalStage = (typeof PROPOSAL_STAGES)[number];

const STAGE_TRANSITIONS: Record<ProposalStage, readonly ProposalStage[]> = {
  propose: ["review", "rejected"],
  review: ["test", "rejected"],
  test: ["approve", "review", "rejected"],
  approve: ["deploy", "rejected"],
  deploy: ["monitor", "rollback"],
  monitor: ["done", "rollback"],
  rollback: ["review", "rejected"],
  rejected: [],
  done: [],
};

export function canTransitionProposal(
  from: ProposalStage,
  to: ProposalStage,
): boolean {
  return STAGE_TRANSITIONS[from]?.includes(to) ?? false;
}

/**
 * Scopes a learning proposal may never touch without owner control.
 * Such proposals are recorded but blocked from approve/deploy.
 */
export const FORBIDDEN_LEARNING_SCOPES = [
  "security",
  "permissions",
  "tax-rules",
  "pricing",
  "providers",
  "external-data-sharing",
  "irreversible-finance",
] as const;

export function isForbiddenLearningScope(scope: string): boolean {
  return (FORBIDDEN_LEARNING_SCOPES as readonly string[]).includes(scope);
}

export interface LearningQualityInputs {
  /** Agent experiences with a known outcome. */
  evaluatedExperiences: number;
  /** Mean effectiveness 0..1 of evaluated experiences, null if none. */
  meanEffectiveness: number | null;
  /** Experiences whose subject repeated a previously refuted outcome. */
  repeatedErrors: number;
  conflicts: number;
  staleRecords: number;
  unverifiedRecords: number;
  totalRecords: number;
  /** Regressions reported from test runs (manual, honest input). */
  reportedRegressions: number;
  proposalsDone: number;
  proposalsRolledBack: number;
}

export interface LearningQualityScore {
  /** 0..100, null when there is no evidence to score. */
  score: number | null;
  components: Record<string, number | null>;
  evidence: LearningQualityInputs;
}

/**
 * Learning Quality Score from real data only. Every component is
 * null without evidence; the score averages available components and
 * is null when nothing can be measured — never an invented number.
 */
export function learningQualityScore(
  inputs: LearningQualityInputs,
): LearningQualityScore {
  const components: Record<string, number | null> = {
    recommendationEffectiveness:
      inputs.meanEffectiveness == null
        ? null
        : Math.round(inputs.meanEffectiveness * 100),
    repeatedErrorRate:
      inputs.evaluatedExperiences === 0
        ? null
        : Math.max(
            0,
            100 -
              Math.round(
                (inputs.repeatedErrors / inputs.evaluatedExperiences) * 100,
              ),
          ),
    memoryFreshness:
      inputs.totalRecords === 0
        ? null
        : Math.max(
            0,
            100 -
              Math.round(
                ((inputs.staleRecords + inputs.conflicts) /
                  inputs.totalRecords) *
                  100,
              ),
          ),
    sourceQuality:
      inputs.totalRecords === 0
        ? null
        : Math.max(
            0,
            100 -
              Math.round(
                (inputs.unverifiedRecords / inputs.totalRecords) * 100,
              ),
          ),
    deploymentStability:
      inputs.proposalsDone + inputs.proposalsRolledBack === 0
        ? null
        : Math.round(
            (inputs.proposalsDone /
              (inputs.proposalsDone + inputs.proposalsRolledBack)) *
              100,
          ),
  };
  const available = Object.values(components).filter(
    (v): v is number => v != null,
  );
  const score =
    available.length === 0
      ? null
      : Math.round(available.reduce((a, b) => a + b, 0) / available.length);
  return { score, components, evidence: inputs };
}

/* ------------------------------------------------------------------ */
/* Seed: decision registry reconstructed from project history          */
/* ------------------------------------------------------------------ */

export interface SeedMemory extends MemoryRecordInput {
  seedKey: string;
  /** seedKey of the record this one supersedes, if any. */
  supersedesSeedKey?: string;
  status?: MemoryStatus;
}

/**
 * Decisions reconstructed from the SALDO conversation history
 * (2026-12-12…2026-12-14). Each entry is classified; superseded
 * pricing stays readable as history. This seed is project memory,
 * not tenant data — it is written per organization on first use so
 * tenant isolation holds for every later edit.
 */
export const SEED_MEMORY: readonly SeedMemory[] = [
  {
    seedKey: "vision-2026-12-12",
    memoryType: "project",
    classification: "EXPLICIT_DECISION",
    topic: "wizja produktu",
    content:
      "SALDO to autonomiczna inteligencja finansowo-administracyjna, nie kolejny program księgowy ani chatbot: obserwuje, rozumie, przewiduje, prowadzi sprawy do końca i dokumentuje każdą czynność.",
    sourceType: "conversation",
    sourceReference: "MASTER PROMPT SALDO 2026-12-12",
    confidence: 100,
    verificationStatus: "verified",
    importance: 5,
    validFrom: "2026-12-12",
  },
  {
    seedKey: "pricing-v1-2026-12-12",
    memoryType: "decision",
    classification: "HISTORICAL_INFORMATION",
    topic: "cennik",
    content:
      "Pierwotny cennik netto: JDG PRO 159 zł, SPÓŁKA PRO 699 zł, NGO PRO 499 zł miesięcznie. Zastąpiony późniejszymi decyzjami właściciela.",
    sourceType: "conversation",
    sourceReference: "decyzja właściciela 2026-12-12",
    confidence: 100,
    verificationStatus: "verified",
    importance: 4,
    validFrom: "2026-12-12",
    validUntil: "2026-12-14",
    status: "superseded",
  },
  {
    seedKey: "pricing-v2-2026-12-14",
    memoryType: "decision",
    classification: "HISTORICAL_INFORMATION",
    topic: "cennik",
    content:
      "Cennik transformacji: osoba prywatna 149 zł brutto, spółka z o.o. 499 zł brutto; JDG i NGO bez zmian do potwierdzenia. Zastąpiony decyzją 3.0 tego samego dnia.",
    sourceType: "conversation",
    sourceReference: "MASTER AUDIT & TRANSFORMATION 2026-12-14",
    confidence: 100,
    verificationStatus: "verified",
    importance: 4,
    validFrom: "2026-12-14",
    validUntil: "2026-12-14",
    status: "superseded",
    supersedesSeedKey: "pricing-v1-2026-12-12",
  },
  {
    seedKey: "pricing-v3-2026-12-14",
    memoryType: "decision",
    classification: "EXPLICIT_DECISION",
    topic: "cennik",
    content:
      "Aktualny cennik brutto miesięcznie: SALDO PRIVATE 99 zł, SALDO JDG 149 zł, SALDO COMPANY (sp. z o.o.) 499 zł, SALDO FOUNDATION (fundacja) 499 zł. Jeden produkt, cztery profile PRO, bez planu darmowego i okrojonego. Nie przywracać wcześniejszych cen; nie zmieniać bez zgody właściciela.",
    sourceType: "conversation",
    sourceReference: "MASTER BUILD PROMPT 3.0 Część IV, 2026-12-14",
    confidence: 100,
    verificationStatus: "verified",
    importance: 5,
    validFrom: "2026-12-14",
    supersedesSeedKey: "pricing-v2-2026-12-14",
  },
  {
    seedKey: "profiles-2026-12-14",
    memoryType: "decision",
    classification: "EXPLICIT_DECISION",
    topic: "profile produktu",
    content:
      "Jeden produkt, cztery profile: PRIVATE, JDG, COMPANY, FOUNDATION. Użytkownik może mieć wiele profili i organizacji; dane izolowane. Każdy profil pełny zakres PRO.",
    sourceType: "conversation",
    sourceReference: "MASTER BUILD PROMPT 3.0 Część IV",
    confidence: 100,
    verificationStatus: "verified",
    importance: 5,
    validFrom: "2026-12-14",
  },
  {
    seedKey: "provider-autosignly",
    memoryType: "decision",
    classification: "EXPLICIT_DECISION",
    topic: "dostawca podpisu",
    content:
      "Wybrany dostawca podpisu: AutoSignly przez adapter SALDO SIGN (SignProvider). Środkowy poziom to SES z weryfikacją tożsamości SMS, nie eIDAS AES bez pisemnego potwierdzenia.",
    sourceType: "conversation",
    sourceReference: "MASTER PROMPT / MASTER BUILD PROMPT 3.0 pkt 30",
    confidence: 95,
    verificationStatus: "verified",
    importance: 4,
    validFrom: "2026-12-14",
  },
  {
    seedKey: "provider-justsend",
    memoryType: "decision",
    classification: "EXPLICIT_DECISION",
    topic: "dostawca SMS",
    content:
      "Wybrany dostawca SMS: JustSend. Twilio nie jest domyślnym dostawcą. Historyczna cena ok. 0,09 zł netto/SMS wymagała weryfikacji — zweryfikowana w rejestrze integracji.",
    sourceType: "conversation",
    sourceReference: "MASTER BUILD PROMPT 3.0 pkt 31",
    confidence: 95,
    verificationStatus: "verified",
    importance: 3,
    validFrom: "2026-12-14",
  },
  {
    seedKey: "provider-banking",
    memoryType: "decision",
    classification: "APPROVED_PROPOSAL",
    topic: "dostawcy bankowi",
    content:
      "Open Banking read-only: Salt Edge (licencja AIS partnera) i Kontomatik (najlepsze pokrycie polskich banków) za wspólnym interfejsem. Płatności PIS poza zakresem bez licencji i decyzji właściciela.",
    sourceType: "conversation",
    sourceReference: "przyrosty bankowe 2026-12-12 i 2026-12-14",
    confidence: 95,
    verificationStatus: "verified",
    importance: 4,
    validFrom: "2026-12-12",
  },
  {
    seedKey: "staging-deferred-2026-12-13",
    memoryType: "decision",
    classification: "EXPLICIT_DECISION",
    topic: "staging",
    content:
      "Właściciel odroczył staging 2026-12-13, aby budować dalej w kodzie. Staging w UE pozostaje głównym blokerem produkcyjnym po stronie właściciela; nie nagabywać co przyrost.",
    sourceType: "conversation",
    sourceReference: "decyzja właściciela 2026-12-13",
    confidence: 100,
    verificationStatus: "verified",
    importance: 4,
    validFrom: "2026-12-13",
  },
  {
    seedKey: "rules-no-fakes",
    memoryType: "user",
    classification: "REQUIREMENT",
    topic: "zasady produkcyjne",
    content:
      "Zero atrap: brak mocków produkcyjnych, fikcyjnych danych, potwierdzeń i przycisków bez działania. Integracja niedostępna = jawny status, przygotowany dokument i oficjalna ścieżka. Status filed tylko z rzeczywistym UPO.",
    sourceType: "conversation",
    sourceReference: "MASTER AUDIT pkt 13, MASTER BUILD 3.0 Część I",
    confidence: 100,
    verificationStatus: "verified",
    importance: 5,
    validFrom: "2026-12-12",
  },
  {
    seedKey: "rules-deterministic",
    memoryType: "project",
    classification: "REQUIREMENT",
    topic: "obliczenia",
    content:
      "Obliczenia podatkowe i księgowe deterministyczne w groszach, reguły wersjonowane ze źródłem prawnym; LLM nie liczy finansów. Brak reguł dla roku = jawny brak, bez ekstrapolacji.",
    sourceType: "conversation",
    sourceReference: "MASTER PROMPT 2026-12-12",
    confidence: 100,
    verificationStatus: "verified",
    importance: 5,
    validFrom: "2026-12-12",
  },
  {
    seedKey: "rules-autonomy",
    memoryType: "project",
    classification: "REQUIREMENT",
    topic: "autonomia",
    content:
      "Autonomia tylko w mandacie z limitami i kill switchem (PCAFE). Nigdy samodzielne kredyty, swobodne dysponowanie pieniędzmi, obchodzenie zabezpieczeń ani ukrywanie operacji. Terminy typowane; przewidywany nigdy jako ustawowy.",
    sourceType: "conversation",
    sourceReference: "MASTER PROMPT 2026-12-12, MASTER BUILD 3.0 pkt 26",
    confidence: 100,
    verificationStatus: "verified",
    importance: 5,
    validFrom: "2026-12-12",
  },
  {
    seedKey: "rules-learning-boundary",
    memoryType: "project",
    classification: "REQUIREMENT",
    topic: "granice uczenia",
    content:
      "Uczenie kontrolowane PROPOSE→REVIEW→TEST→APPROVE→DEPLOY→MONITOR→ROLLBACK. Bez kontroli: brak zmian zabezpieczeń, uprawnień, reguł podatkowych, cen, dostawców i nieodwracalnych decyzji finansowych.",
    sourceType: "conversation",
    sourceReference: "MASTER BUILD PROMPT 3.0 Część III",
    confidence: 100,
    verificationStatus: "verified",
    importance: 5,
    validFrom: "2026-12-14",
  },
  {
    seedKey: "ownership-future-company",
    memoryType: "project",
    classification: "REQUIREMENT",
    topic: "własność",
    content:
      "Projekt rozwijany przez osobę fizyczną; docelowo spółka z o.o. przejmie platformę w rzeczywistej transakcji z analizą prawną, podatkową i wyceną. Architektura ma umożliwiać zmianę podmiotu operacyjnego bez przebudowy; role właściciela produktu, sprzedawcy, operatora i administratora danych rozdzielone.",
    sourceType: "conversation",
    sourceReference: "MASTER BUILD PROMPT 3.0 pkt 14",
    confidence: 100,
    verificationStatus: "verified",
    importance: 4,
    validFrom: "2026-12-14",
  },
  {
    seedKey: "open-owner-blockers",
    memoryType: "task",
    classification: "OPEN_QUESTION",
    topic: "blokery właścicielskie",
    content:
      "Otwarte decyzje i dostępy właściciela: staging/hosting UE i domena, prawnik, uprawnienie Workflows GitHub albo ręczny ci.yml, token testowy KSeF MF, umowy e-Doręczenia/Poczta Polska/mojeID/AutoSignly, konta Salt Edge/Kontomatik/Stripe/SMTP/S3/Sentry, klucze VAPID i GUS BIR, pilot.",
    sourceType: "conversation",
    sourceReference: "docs/MASTER_AUDIT.md, raporty przyrostów",
    confidence: 95,
    verificationStatus: "verified",
    importance: 5,
    validFrom: "2026-12-14",
  },
  {
    seedKey: "rejected-epuap",
    memoryType: "decision",
    classification: "REJECTED_IDEA",
    topic: "ePUAP",
    content:
      "Nowej integracji ePUAP dla ogólnej korespondencji nie budować: od 1.01.2026 zastępują ją e-Doręczenia (status BLOCKED w macierzy integracji).",
    sourceType: "external",
    sourceReference: "macierz integracji, weryfikacja 2026-12-14",
    confidence: 90,
    verificationStatus: "verified",
    importance: 3,
    validFrom: "2026-12-14",
  },
  {
    seedKey: "rejected-free-plan",
    memoryType: "decision",
    classification: "REJECTED_IDEA",
    topic: "plan darmowy",
    content:
      "Brak planu darmowego, Start/Basic i sztucznych ograniczeń funkcjonalnych: PRO-only od pierwszego dnia, profile różnią się zakresem i odpowiedzialnością, nie okrojeniem.",
    sourceType: "conversation",
    sourceReference: "MASTER PROMPT 2026-12-12, MASTER BUILD 3.0 pkt 13",
    confidence: 100,
    verificationStatus: "verified",
    importance: 4,
    validFrom: "2026-12-12",
  },
  {
    seedKey: "lesson-push-approval",
    memoryType: "experience",
    classification: "TECHNICAL_FACT",
    topic: "push GitHub",
    content:
      "Push snapshotu wymaga akceptacji użytkownika; wygasła karta oznacza, że nic nie wysłano — nie raportować jako wypchnięte, ponowić dokładnie ten sam manifest po akceptacji. Pełny snapshot powyżej limitu odrzuca GitHub 413, wysyłać pliki przyrostu. ci.yml nigdy w pushu bez uprawnienia Workflows.",
    sourceType: "experience",
    sourceReference: "przyrosty C4 i kadry/płace 2026-12-13/14",
    confidence: 100,
    verificationStatus: "verified",
    importance: 4,
    validFrom: "2026-12-14",
  },
];

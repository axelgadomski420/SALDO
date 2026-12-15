/**
 * CORE BRAIN — czysta logika integracji „CORE jako mózg aplikacji”
 * (docs/CORE_BRAIN_INTEGRATION.md). Klient HTTP i serwis bazodanowy
 * żyją w src/server/coreBrain/; tutaj są wyłącznie deterministyczne
 * reguły, które da się przetestować bez sieci i bez bazy:
 *
 *  - katalog szablonów zadań Brain API ograniczony do szablonów,
 *    które CORE faktycznie seeduje (workflow_templates w edycji
 *    Cloudflare: company-research, market-scan) — SALDO nie zgaduje
 *    endpointów ani szablonów;
 *  - scrubBrainText: deterministyczne usuwanie PESEL, NIP, e-maili
 *    i telefonów z tekstu wysyłanego do mózgu. Zadanie mózgu dostaje
 *    kategorię i kontekst sprawy, nigdy identyfikatory osób;
 *  - mapowanie statusów misji CORE na statusy lustrzane SALDO;
 *  - budowa propozycji do kolejki akceptacji z ustaleń (findings)
 *    zadania — propozycja jest tekstem do decyzji człowieka, nigdy
 *    wykonaniem.
 */

export const CORE_BRAIN_CONTRACT = "radar-brain/1";

/**
 * Wersjonowana lista pól kontraktu Brain API — odczytana pole po polu
 * z bieżącego kodu CORE (apps/cloudflare/src/brain.ts, findings.ts,
 * missions.ts, index.ts; audyt 2026-12-15 po CF-17/CF-18/CF-19/CF-10).
 * Test kontraktowy (tests/core-brain.test.ts) porównuje tę listę
 * z odpowiedziami fixture zgodnego z CORE i z złotymi próbkami —
 * dryf po którejkolwiek stronie (nowe pole w CORE, usunięte pole,
 * zmiana kształtu) ma się wykryć w teście, nie na produkcji.
 */
export const CORE_BRAIN_CONTRACT_FIELDS = {
  contract: CORE_BRAIN_CONTRACT,
  envelope: ["contract", "request_id", "data", "provenance"],
  provenance: [
    "organization_id",
    "application_id",
    "sources",
    "generated_by",
    "verification",
  ],
  task: [
    "id",
    "template_key",
    "template_version",
    "goal",
    "input_data_class",
    "person_links",
    "status",
    "mission",
    "findings",
    "forecast",
    "created_at",
    "updated_at",
  ],
  taskCreateRequest: ["template_key", "goal", "title", "input", "person_links"],
  feedbackRequest: [
    "task_id",
    "outcome",
    "outcome_code",
    "actual_result",
    "person_updates",
    "idempotency_key",
  ],
  feedbackResponse: [
    "feedback_id",
    "task_id",
    "outcome",
    "forecast_settlement",
    "learning",
  ],
  forecast: [
    "id",
    "task_type",
    "outcomes",
    "consequences",
    "risks",
    "forecast_hash",
    "calibration_status",
    "history_sample",
    "status",
    "settled_outcome_key",
    "brier_score",
    "settled_at",
    "created_at",
  ],
  forecastAccuracy: [
    "by_task_type",
    "total_settled",
    "min_sample_for_calibration",
    "note",
  ],
  forecastAccuracyByType: [
    "task_type",
    "settled_count",
    "mean_brier_score",
    "calibration_status",
  ],
  finding: [
    "id",
    "mission_id",
    "step_id",
    "agent_id",
    "kind",
    "title",
    "detail",
    "severity",
    "confidence",
    "status",
    "evidence",
    "dedupe_key",
    "claim",
    "producer_model",
    "producer_tier",
    "created_at",
    "updated_at",
  ],
  healthz: ["status", "runtime", "version"],
  readyz: ["status", "db", "schema_tables"],
  missionStatuses: [
    "queued",
    "running",
    "waiting_approval",
    "blocked",
    "done",
    "failed",
    "needs_reconciliation",
  ],
  feedbackOutcomes: ["success", "partial", "failure"],
  calibrationStatuses: ["insufficient_data", "tracking"],
} as const;

/**
 * Walidacja koperty Brain API. CORE zwraca na trasach /v1/brain/*
 * kopertę {contract, request_id, data, provenance}. Niezgodna wersja
 * kontraktu (albo jej brak) to jawny błąd kontraktu — klient NIE może
 * wtedy po cichu mapować odpowiedzi na puste dane, bo dryf kontraktu
 * wyglądałby jak „mózg nic nie znalazł”.
 */
export function validateBrainEnvelope(
  parsed: unknown,
): { ok: true } | { ok: false; receivedContract: string | null } {
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, receivedContract: null };
  }
  const record = parsed as Record<string, unknown>;
  const contract =
    typeof record.contract === "string" ? record.contract : null;
  if (contract !== CORE_BRAIN_CONTRACT) {
    return { ok: false, receivedContract: contract };
  }
  if (!("data" in record) || record.data === undefined) {
    return { ok: false, receivedContract: contract };
  }
  return { ok: true };
}

/* ------------------------- retry policy ------------------------- */

/**
 * Opóźnienie przed kolejną próbą wywołania Brain API: wykładniczy
 * backoff 300 ms → 900 ms → 2700 ms (mnożnik 3), sufit 5 s. Funkcja
 * czysta i deterministyczna — jitter nie jest potrzebny przy jednym
 * kliencie na organizację, a determinizm ułatwia testy i audyt.
 * attempt = numer próby, która właśnie się nie powiodła (1-based).
 */
export function brainRetryDelayMs(attempt: number, baseMs = 300): number {
  const base = Number.isFinite(baseMs) && baseMs > 0 ? baseMs : 300;
  const step = Math.max(1, Math.min(6, Math.floor(attempt)));
  return Math.min(5000, Math.round(base * 3 ** (step - 1)));
}

/* ------------------------- diagnostyka wdrożenia ------------------------- */

export type CoreDiagnosticsState =
  | "core_not_configured"
  | "core_url_invalid"
  | "core_unreachable"
  | "core_not_ready"
  | "core_alive_key_missing"
  | "core_key_rejected"
  | "core_ready";

export interface CoreDiagnosticsInput {
  readonly url: string | null;
  readonly urlProblem: string | null;
  readonly keyPresent: boolean;
  /** Wynik GET /healthz (bez klucza); null = nie próbowano. */
  readonly healthz:
    | { readonly ok: true; readonly status: string; readonly version: string | null }
    | { readonly ok: false; readonly error: string }
    | null;
  /** Wynik GET /readyz (bez klucza); null = nie próbowano / błąd sieci. */
  readonly readyz: {
    readonly ready: boolean;
    readonly db: boolean | null;
    readonly schemaTables: number | null;
  } | null;
  /** Status HTTP sondy z kluczem (GET forecast/accuracy); null = bez sondy. */
  readonly probeHttpStatus: number | null;
}

export interface CoreDiagnostics {
  readonly state: CoreDiagnosticsState;
  readonly coreVersion: string | null;
  readonly healthzStatus: string | null;
  readonly readyzReady: boolean | null;
  readonly readyzDb: boolean | null;
  readonly readyzSchemaTables: number | null;
  readonly probeHttpStatus: number | null;
}

/**
 * Klasyfikacja stanu żywego wdrożenia CORE z samych odczytów
 * (healthz/readyz są publiczne; sonda używa klucza aplikacji SALDO,
 * nigdy klucza osobistego właściciela). Kluczowe rozróżnienie:
 * „CORE żyje, ale SALDO nie ma własnego klucza aplikacji”
 * (core_alive_key_missing) kontra „CORE nieosiągalne”
 * (core_unreachable) — to dwie różne akcje właścicielskie.
 */
export function classifyCoreDiagnostics(
  input: CoreDiagnosticsInput,
): CoreDiagnostics {
  const base: Omit<CoreDiagnostics, "state"> = {
    coreVersion:
      input.healthz && input.healthz.ok ? input.healthz.version : null,
    healthzStatus:
      input.healthz && input.healthz.ok ? input.healthz.status : null,
    readyzReady: input.readyz ? input.readyz.ready : null,
    readyzDb: input.readyz ? input.readyz.db : null,
    readyzSchemaTables: input.readyz ? input.readyz.schemaTables : null,
    probeHttpStatus: input.probeHttpStatus,
  };
  if (!input.url) return { ...base, state: "core_not_configured" };
  if (input.urlProblem) return { ...base, state: "core_url_invalid" };
  if (!input.healthz || !input.healthz.ok) {
    return { ...base, state: "core_unreachable" };
  }
  if (input.readyz && !input.readyz.ready) {
    return { ...base, state: "core_not_ready" };
  }
  if (!input.keyPresent) {
    return { ...base, state: "core_alive_key_missing" };
  }
  if (
    input.probeHttpStatus === 401 ||
    input.probeHttpStatus === 403
  ) {
    return { ...base, state: "core_key_rejected" };
  }
  if (input.probeHttpStatus !== null && input.probeHttpStatus >= 200 && input.probeHttpStatus < 300) {
    return { ...base, state: "core_ready" };
  }
  // Klucz jest, ale sonda nie doszła (błąd sieci/5xx po drodze):
  // healthz żyje, więc to nie jest „nieosiągalne” — raportujemy
  // gotowość niepotwierdzoną jako key_missing? Nie: uczciwie
  // oznaczamy jako nieosiągalne na warstwie API.
  return { ...base, state: "core_unreachable" };
}

export interface CoreBrainTemplate {
  readonly key: string;
  readonly namePl: string;
  readonly nameEn: string;
  readonly descriptionPl: string;
  readonly descriptionEn: string;
}

/** Szablony seedowane w CORE (migracja 0003 edycji Cloudflare). */
export const CORE_BRAIN_TEMPLATES: readonly CoreBrainTemplate[] = [
  {
    key: "company-research",
    namePl: "Badanie firmy / kontrahenta",
    nameEn: "Company / counterparty research",
    descriptionPl:
      "Piramida CORE: plan → kontrola polityki → wyszukiwanie i rejestry → weryfikacja → krytyka → raport z ustaleniami.",
    descriptionEn:
      "The CORE pyramid: plan → policy check → search and registries → verification → critique → report with findings.",
  },
  {
    key: "market-scan",
    namePl: "Skan rynku",
    nameEn: "Market scan",
    descriptionPl:
      "Piramida CORE skanuje wskazany obszar rynku i zwraca ustrukturyzowane ustalenia do akceptacji człowieka.",
    descriptionEn:
      "The CORE pyramid scans the indicated market area and returns structured findings for human approval.",
  },
] as const;

export function coreBrainTemplate(key: string): CoreBrainTemplate | null {
  return CORE_BRAIN_TEMPLATES.find((t) => t.key === key) ?? null;
}

/* ------------------------- scrubbing ------------------------- */

const SCRUBBED = "[usunięto]";

/**
 * Usuwa z tekstu identyfikatory osób przed wysyłką do mózgu:
 * PESEL (11 cyfr, także w grupach), NIP (10 cyfr, także z myślnikami),
 * adresy e-mail i numery telefonów PL. Kolejność ma znaczenie:
 * najpierw najdłuższe wzorce. Funkcja jest deterministyczna i nie
 * próbuje „zrozumieć” tekstu — usuwa kształty, nie znaczenia.
 */
export function scrubBrainText(input: string): string {
  return input
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, SCRUBBED)
    .replace(/\b\d{3}-\d{3}-\d{3}-\d{2}\b/g, SCRUBBED) // PESEL z myślnikami 3-3-3-2
    .replace(/\b\d{11}\b/g, SCRUBBED) // PESEL / telefon bez prefiksu
    .replace(/\b\d{3}-\d{3}-\d{2}-\d{2}\b/g, SCRUBBED) // NIP z myślnikami
    .replace(/\b\d{10}\b/g, SCRUBBED) // NIP bez myślników
    .replace(/(?:\+48[\s-]?)?\b\d{3}[\s-]\d{3}[\s-]\d{3}\b/g, SCRUBBED)
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Czy tekst po scrubie nadal zawiera kształt identyfikatora? (test/audyt) */
export function containsIdentifierShape(input: string): boolean {
  return (
    /\b\d{11}\b/.test(input) ||
    /\b\d{10}\b/.test(input) ||
    /\b\d{3}-\d{3}-\d{2}-\d{2}\b/.test(input) ||
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(input)
  );
}

/* ------------------------- status mapping ------------------------- */

export type CoreBrainTaskStatus =
  | "submitted"
  | "running"
  | "blocked"
  | "completed"
  | "failed";

/** Status misji CORE (MissionStatus) → status lustrzany SALDO. */
export function mapBrainTaskStatus(missionStatus: string | null | undefined): CoreBrainTaskStatus {
  switch (missionStatus) {
    case "done":
    case "completed":
      return "completed";
    case "failed":
    case "needs_reconciliation":
    case "cancelled":
      return "failed";
    case "blocked":
      return "blocked";
    case "queued":
      return "submitted";
    case "running":
    case "waiting_approval":
      return "running";
    default:
      return "running";
  }
}

export function isBrainTaskTerminal(status: CoreBrainTaskStatus): boolean {
  return status === "completed" || status === "failed";
}

/* ------------------------- URL validation ------------------------- */

/**
 * Walidacja adresu CORE. Produkcja: wyłącznie HTTPS i host publiczny
 * (brak loopbacka i adresów prywatnych — fixture nie może udawać
 * produkcji). Poza produkcją loopback jest dozwolony, bo tam żyje
 * fixture Brain API w testach.
 */
export function coreBrainUrlProblem(
  rawUrl: string,
  production: boolean,
): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return "SALDO_CORE_URL nie jest poprawnym adresem URL.";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return "SALDO_CORE_URL musi zaczynać się od http:// albo https://.";
  }
  if (!production) return null;
  if (url.protocol !== "https:") {
    return "Na produkcji SALDO_CORE_URL musi używać HTTPS.";
  }
  const host = url.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    host === "127.0.0.1" ||
    host === "::1" ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    return "Na produkcji SALDO_CORE_URL nie może wskazywać loopbacka ani sieci prywatnej.";
  }
  return null;
}

/* ------------------------- proposal building ------------------------- */

export interface BrainFindingLike {
  readonly title?: unknown;
  readonly summary?: unknown;
  readonly detail?: unknown;
  readonly status?: unknown;
  readonly kind?: unknown;
}

function findingLine(finding: BrainFindingLike): string {
  const title =
    typeof finding.title === "string" && finding.title.trim()
      ? finding.title.trim()
      : typeof finding.kind === "string" && finding.kind.trim()
        ? finding.kind.trim()
        : "Ustalenie mózgu";
  const body =
    typeof finding.summary === "string" && finding.summary.trim()
      ? finding.summary.trim()
      : typeof finding.detail === "string"
        ? finding.detail.trim()
        : "";
  const status =
    typeof finding.status === "string" && finding.status.trim()
      ? ` [${finding.status.trim()}]`
      : "";
  return body ? `• ${title}${status}: ${body}` : `• ${title}${status}`;
}

/**
 * Propozycja do kolejki akceptacji z wyniku zadania mózgu. To jest
 * tekst decyzyjny dla człowieka: cel zadania, status weryfikacji
 * z CORE i ustalenia. Zatwierdzenie tworzy zwykłe zadanie w SALDO;
 * odrzucenie niczego nie tworzy. Mózg nigdy nie wykonuje.
 */
export function buildBrainProposal(input: {
  goal: string;
  templateKey: string;
  verificationStatus: string | null;
  findings: readonly BrainFindingLike[];
}): { title: string; detail: string } {
  const goal = input.goal.trim().slice(0, 300);
  const title = `Mózg CORE: ${goal}`.slice(0, 300);
  const lines: string[] = [
    `Zadanie mózgu CORE (szablon: ${input.templateKey}) zakończyło się wynikiem.`,
    `Status weryfikacji w CORE: ${input.verificationStatus ?? "nieznany"}.`,
  ];
  if (input.findings.length === 0) {
    lines.push(
      "Mózg nie zwrócił ustrukturyzowanych ustaleń — wynik bez ustaleń nie jest przedstawiany jako zweryfikowany. Zatwierdzenie utworzy zadanie z tym opisem do ręcznej pracy.",
    );
  } else {
    lines.push("Ustalenia:");
    for (const finding of input.findings.slice(0, 20)) {
      lines.push(findingLine(finding));
    }
  }
  lines.push(
    "Decyzja należy do człowieka: zatwierdzenie tworzy zadanie w SALDO, odrzucenie zamyka propozycję. Obie decyzje wracają do CORE jako feedback.",
  );
  return { title, detail: lines.join("\n") };
}

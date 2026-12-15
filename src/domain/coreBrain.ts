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

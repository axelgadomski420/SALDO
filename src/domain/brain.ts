/**
 * SALDO BRAIN (Master Build Prompt 3.0, Etap C): agent contracts and
 * the deterministic rule agents MEMORY, GOVERNMENT, DOCUMENT, PAYMENT,
 * SUPPLIER and GRANT. Agents analyze and warn with evidence only.
 * They never expand their own permissions and never execute payments,
 * filings or other irreversible operations; execution stays behind
 * human approval and PCAFE mandates.
 */
import type { AgentDefinition, AgentId, FindingDraft } from "./agents.ts";
import { diffDays } from "./twin.ts";

export const BRAIN_AGENT_IDS = [
  "memory", "government", "document", "payment", "supplier", "grant",
] as const;
export type BrainAgentId = (typeof BRAIN_AGENT_IDS)[number];

export interface AgentContract {
  readonly agentId: AgentId;
  readonly version: number;
  readonly input: readonly string[];
  readonly output: readonly string[];
  readonly dataScope: readonly string[];
  readonly permissions: readonly string[];
  readonly tools: readonly string[];
  readonly limits: { readonly maxFindings: number; readonly maxEvidencePerFinding: number };
  readonly timeoutMs: number;
  readonly retry: { readonly maxAttempts: number; readonly backoffMs: number };
  readonly errorPolicy: string;
  readonly canExecute: boolean;
  readonly requiresMandateForExecution: boolean;
}

const CONTRACT_INPUT: Partial<Record<AgentId, readonly string[]>> = {
  memory: ["memory-records", "decision-registry"],
  government: ["cases", "case-deadlines", "case-checklist"],
  document: ["documents", "document-extractions"],
  payment: ["payment-packages", "purchase-invoices", "bank-transactions"],
  supplier: ["counterparties", "purchase-invoices", "contracts"],
  grant: ["grant-projects", "grant-calls", "grant-deadlines"],
  "red-team": ["calculations", "deadlines", "sources"],
  guardian: ["mandates", "consents", "exports", "pcafe-operations"],
  operator: ["operator-queue", "approved-operations"],
};

export function buildAgentContracts(
  definitions: readonly AgentDefinition[],
): AgentContract[] {
  return definitions.map((definition) => ({
    agentId: definition.id,
    version: 1,
    input: CONTRACT_INPUT[definition.id] ?? definition.tools,
    output: ["findings-with-evidence", "recommendations"],
    dataScope: ["own-organization-only"],
    permissions: ["read-organization-data", "write-own-findings"],
    tools: definition.tools,
    limits: { maxFindings: 100, maxEvidencePerFinding: 10 },
    timeoutMs: definition.id === "operator" ? 120_000 : 30_000,
    retry: { maxAttempts: definition.id === "operator" ? 3 : 1, backoffMs: 1_000 },
    errorPolicy:
      "Błąd agenta jest zapisywany w przebiegu i nie blokuje pozostałych agentów; brak danych jest zgłaszany jawnie, nigdy zastępowany zgadywaniem.",
    canExecute: definition.id === "operator",
    requiresMandateForExecution: true,
  }));
}

export function validateAgentContract(contract: AgentContract): string[] {
  const errors: string[] = [];
  if (!contract.agentId) errors.push("Brak identyfikatora agenta.");
  if (contract.version < 1) errors.push("Wersja kontraktu musi być dodatnia.");
  if (contract.input.length === 0) errors.push("Kontrakt musi określać wejście.");
  if (contract.output.length === 0) errors.push("Kontrakt musi określać wyjście.");
  if (!contract.dataScope.includes("own-organization-only")) {
    errors.push("Zakres danych musi ograniczać agenta do własnej organizacji.");
  }
  if (contract.permissions.some((p) =>
    ["expand-own-permissions", "execute-payment", "file-declaration", "change-tax-rules"].includes(p))) {
    errors.push("Kontrakt zawiera zakazane uprawnienie.");
  }
  if (contract.limits.maxFindings < 1 || contract.limits.maxFindings > 500) {
    errors.push("Limit ustaleń poza dopuszczalnym zakresem.");
  }
  if (contract.timeoutMs < 1_000 || contract.timeoutMs > 300_000) {
    errors.push("Timeout poza dopuszczalnym zakresem.");
  }
  if (contract.retry.maxAttempts < 1 || contract.retry.maxAttempts > 5) {
    errors.push("Retry poza dopuszczalnym zakresem.");
  }
  if (contract.canExecute && contract.agentId !== "operator") {
    errors.push("Tylko OPERATOR może wykonywać autoryzowane operacje.");
  }
  if (!contract.requiresMandateForExecution) {
    errors.push("Wykonanie musi wymagać mandatu PCAFE.");
  }
  return errors;
}

export function contractForAgent(
  definitions: readonly AgentDefinition[],
  agentId: AgentId,
): AgentContract {
  const contract = buildAgentContracts(definitions).find((c) => c.agentId === agentId);
  if (!contract) throw new Error(`Brak kontraktu agenta ${agentId}.`);
  const errors = validateAgentContract(contract);
  if (errors.length > 0) {
    throw new Error(`Nieprawidłowy kontrakt agenta ${agentId}: ${errors.join(" ")}`);
  }
  return contract;
}

/** RED TEAM: independent recalculation, not a repeat of the first agent. */
export function redTeamVerifyCalculation(input: {
  readonly label: string;
  readonly componentsMinor: readonly number[];
  readonly claimedTotalMinor: number;
  readonly source: string | null;
  readonly asOf: string;
  readonly sourceDate: string | null;
}): { ok: boolean; recalculatedMinor: number; differenceMinor: number; issues: string[] } {
  // Independent path: integer BigInt summation in reverse order.
  let total = 0n;
  for (let i = input.componentsMinor.length - 1; i >= 0; i -= 1) {
    total += BigInt(Math.trunc(input.componentsMinor[i]));
  }
  const recalculatedMinor = Number(total);
  const differenceMinor = input.claimedTotalMinor - recalculatedMinor;
  const issues: string[] = [];
  if (differenceMinor !== 0) {
    issues.push(`Suma składników ${recalculatedMinor} gr różni się od deklarowanej ${input.claimedTotalMinor} gr o ${differenceMinor} gr.`);
  }
  if (!input.source) issues.push("Brak źródła obliczenia.");
  if (!input.sourceDate) issues.push("Brak daty aktualności źródła.");
  else if (diffDays(input.sourceDate, input.asOf) > 366) {
    issues.push("Źródło starsze niż rok — zweryfikuj aktualność przepisów.");
  }
  return { ok: issues.length === 0, recalculatedMinor, differenceMinor, issues };
}

export function redTeamVerifyDeadline(input: {
  readonly eventDate: string;
  readonly days: number;
  readonly claimedDueDate: string;
  readonly confirmedDelivery: boolean;
}): { ok: boolean; recalculatedDueDate: string; issues: string[] } {
  const date = new Date(`${input.eventDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + input.days);
  const recalculatedDueDate = date.toISOString().slice(0, 10);
  const issues: string[] = [];
  if (recalculatedDueDate !== input.claimedDueDate) {
    issues.push(`Termin przeliczony niezależnie: ${recalculatedDueDate}, deklarowany: ${input.claimedDueDate}.`);
  }
  if (!input.confirmedDelivery) {
    issues.push("Data doręczenia niepotwierdzona — termin nie może być ustawowy.");
  }
  return { ok: issues.length === 0, recalculatedDueDate, issues };
}

/** GUARDIAN gate for consent/mandate/export decisions. */
export function guardianGate(input: {
  readonly action: string;
  readonly hasConsent: boolean;
  readonly hasActiveMandate: boolean;
  readonly withinLimits: boolean;
  readonly killSwitchOn: boolean;
  readonly irreversible: boolean;
}): { allowed: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (input.killSwitchOn) reasons.push("Globalny kill switch jest włączony.");
  if (!input.hasConsent) reasons.push("Brak wymaganej zgody użytkownika.");
  if (input.irreversible && !input.hasActiveMandate) {
    reasons.push("Operacja nieodwracalna wymaga aktywnego mandatu PCAFE.");
  }
  if (!input.withinLimits) reasons.push("Operacja przekracza limity mandatu.");
  if (["execute-payment", "take-loan", "change-permissions"].includes(input.action)) {
    reasons.push("Akcja zakazana dla agentów SALDO.");
  }
  return { allowed: reasons.length === 0, reasons };
}

export interface BrainContext {
  readonly asOf: string;
  readonly memory: {
    readonly conflicts: readonly { topic: string; recordIds: readonly string[]; contents: readonly string[] }[];
    readonly stale: readonly { id: string; topic: string; validUntil: string | null }[];
    readonly unverifiedImportant: readonly { id: string; topic: string; importance: number }[];
  };
  readonly government: {
    readonly cases: readonly {
      id: string; number: string; title: string; institution: string | null;
      status: string; missingDocuments: number; blockedSteps: number;
    }[];
    readonly deadlines: readonly {
      id: string; caseId: string; caseNumber: string; title: string;
      dueDate: string; kind: string; confirmed: boolean;
    }[];
  };
  readonly document: {
    readonly unclassified: readonly { id: string; evidenceId: string; receivedAt: string }[];
    readonly incompleteExtractions: readonly { id: string; evidenceId: string; status: string }[];
    readonly duplicateNames: readonly { filename: string; count: number; ids: readonly string[] }[];
    readonly expiring: readonly { id: string; label: string; dueDate: string }[];
  };
  readonly payment: {
    readonly packages: readonly {
      id: string; recipientName: string; amountMinor: number; title: string;
      dueDate: string | null; status: string; duplicateOf: string | null;
    }[];
    readonly overduePayables: readonly {
      id: string; sellerName: string | null; invoiceNumber: string | null;
      grossMinor: number | null; dueDate: string | null;
    }[];
  };
  readonly supplier: {
    readonly priceGrowth: readonly {
      sellerName: string; recentMinor: number; previousMinor: number; growthPercent: number;
    }[];
    readonly expiringContracts: readonly { id: string; label: string; endDate: string }[];
    readonly concentration: readonly { sellerName: string; sharePercent: number; totalMinor: number }[];
  };
  readonly grant: {
    readonly calls: readonly {
      id: string; title: string; grantor: string; deadline: string;
      status: string; eligibilityNotes: string | null;
    }[];
    readonly projects: readonly {
      id: string; name: string; status: string; periodEnd: string;
      grantAmountMinor: number; allocatedMinor: number;
    }[];
    readonly deadlines: readonly {
      id: string; projectName: string; title: string; dueDate: string; status: string;
    }[];
  };
}

function zl(minor: number): string {
  return `${(minor / 100).toLocaleString("pl-PL", {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  })} zł`;
}

export function memoryFindings(ctx: BrainContext): FindingDraft[] {
  const findings: FindingDraft[] = [];
  for (const conflict of ctx.memory.conflicts) {
    findings.push({
      agentId: "memory", type: "memory-conflict", severity: "warning",
      title: `Konflikt pamięci: ${conflict.topic}`,
      description: `Aktywne rekordy pamięci na temat „${conflict.topic}” są sprzeczne: ${conflict.contents.join(" | ")}. SALDO nie wybiera wersji samodzielnie.`,
      evidence: conflict.recordIds.slice(0, 10).map((id) => ({ kind: "memory-record" as const, id, label: conflict.topic })),
      recommendation: "Rozstrzygnij konflikt w panelu pamięci: potwierdź aktualną decyzję i oznacz zastąpioną.",
      dedupeKey: `memory:conflict:${conflict.topic.toLowerCase()}`,
    });
  }
  if (ctx.memory.stale.length > 0) {
    findings.push({
      agentId: "memory", type: "memory-stale", severity: "info",
      title: "Nieaktualne informacje w pamięci",
      description: `${ctx.memory.stale.length} rekordów pamięci przekroczyło datę ważności lub ma status nieaktualny: ${ctx.memory.stale.slice(0, 5).map((r) => r.topic).join(", ")}.`,
      evidence: ctx.memory.stale.slice(0, 10).map((r) => ({ kind: "memory-record" as const, id: r.id, label: r.topic })),
      recommendation: "Zaktualizuj albo zarchiwizuj nieaktualne rekordy w panelu pamięci.",
      dedupeKey: "memory:stale",
    });
  }
  if (ctx.memory.unverifiedImportant.length > 0) {
    findings.push({
      agentId: "memory", type: "memory-unverified", severity: "info",
      title: "Ważne informacje niezweryfikowane",
      description: `${ctx.memory.unverifiedImportant.length} ważnych rekordów pamięci nie ma statusu zweryfikowanego. Nie są traktowane jako fakty.`,
      evidence: ctx.memory.unverifiedImportant.slice(0, 10).map((r) => ({ kind: "memory-record" as const, id: r.id, label: r.topic })),
      recommendation: "Zweryfikuj źródło albo obniż wagę tych rekordów.",
      dedupeKey: "memory:unverified-important",
    });
  }
  return findings;
}

export function governmentFindings(ctx: BrainContext): FindingDraft[] {
  const findings: FindingDraft[] = [];
  for (const deadline of ctx.government.deadlines) {
    const days = diffDays(ctx.asOf, deadline.dueDate);
    if (days > 14) continue;
    findings.push({
      agentId: "government",
      type: days < 0 ? "government-deadline-overdue" : "government-deadline-soon",
      severity: days < 0 ? "critical" : days <= 3 ? "warning" : "info",
      title: `${days < 0 ? "Termin urzędowy minął" : "Zbliża się termin urzędowy"}: ${deadline.title}`,
      description: `Sprawa ${deadline.caseNumber}, termin ${deadline.dueDate} (${deadline.kind}${deadline.confirmed ? ", potwierdzony" : ", niepotwierdzony — nie jest terminem ustawowym"}).`,
      evidence: [{ kind: "case" as const, id: deadline.caseId, label: deadline.caseNumber }],
      recommendation: days < 0
        ? "Sprawdź skutki uchybienia i możliwość przywrócenia terminu z organem; SALDO nie składa pisma samodzielnie."
        : "Przygotuj pismo i dokumenty w sprawie przed terminem; wysyłka wymaga Twojej akceptacji.",
      dedupeKey: `government:deadline:${deadline.id}`,
    });
  }
  for (const item of ctx.government.cases) {
    if (item.missingDocuments > 0 || item.blockedSteps > 0 || !item.institution) {
      findings.push({
        agentId: "government", type: "government-case-incomplete", severity: "warning",
        title: `Sprawa urzędowa niekompletna: ${item.number}`,
        description: `${item.title}: ${!item.institution ? "brak ustalonego właściwego organu; " : ""}${item.missingDocuments} brakujących dokumentów z checklisty, ${item.blockedSteps} zablokowanych kroków.`,
        evidence: [{ kind: "case" as const, id: item.id, label: item.number }],
        recommendation: "Ustal właściwy organ i uzupełnij checklistę dokumentów w sprawie.",
        dedupeKey: `government:incomplete:${item.id}`,
      });
    }
  }
  return findings;
}

export function documentFindings(ctx: BrainContext): FindingDraft[] {
  const findings: FindingDraft[] = [];
  if (ctx.document.unclassified.length > 0) {
    findings.push({
      agentId: "document", type: "documents-unclassified", severity: "info",
      title: "Dokumenty bez klasyfikacji",
      description: `${ctx.document.unclassified.length} dokumentów nie ma jeszcze rodzaju. Klasyfikacja jest deterministyczna i wymaga potwierdzenia przy niepewności.`,
      evidence: ctx.document.unclassified.slice(0, 10).map((d) => ({ kind: "document" as const, id: d.id, label: d.evidenceId })),
      recommendation: "Przejrzyj dokumenty i potwierdź ich rodzaj.",
      dedupeKey: "document:unclassified",
    });
  }
  if (ctx.document.incompleteExtractions.length > 0) {
    findings.push({
      agentId: "document", type: "documents-incomplete", severity: "warning",
      title: "Dokumenty z niekompletną ekstrakcją",
      description: `${ctx.document.incompleteExtractions.length} dokumentów czeka na potwierdzenie odczytanych pól. Niepotwierdzone dane nie zasilają księgowości ani podatków.`,
      evidence: ctx.document.incompleteExtractions.slice(0, 10).map((d) => ({ kind: "document" as const, id: d.id, label: d.evidenceId })),
      recommendation: "Potwierdź albo popraw pola w kolejce weryfikacji dokumentów.",
      dedupeKey: "document:incomplete-extractions",
    });
  }
  for (const duplicate of ctx.document.duplicateNames) {
    findings.push({
      agentId: "document", type: "documents-duplicate-name", severity: "info",
      title: `Możliwe duplikaty dokumentów: ${duplicate.filename}`,
      description: `${duplicate.count} dokumentów ma tę samą nazwę pliku, ale inną treść (SHA-256 różny, więc nie są identycznymi kopiami).`,
      evidence: duplicate.ids.slice(0, 10).map((id) => ({ kind: "document" as const, id, label: duplicate.filename })),
      recommendation: "Sprawdź, czy to kolejne wersje tego samego dokumentu, i oznacz właściwą.",
      dedupeKey: `document:duplicate-name:${duplicate.filename.toLowerCase()}`,
    });
  }
  for (const expiring of ctx.document.expiring) {
    const days = diffDays(ctx.asOf, expiring.dueDate);
    if (days > 30) continue;
    findings.push({
      agentId: "document", type: "document-expiring",
      severity: days < 0 ? "critical" : "warning",
      title: `Dokument/umowa wygasa: ${expiring.label}`,
      description: `Termin ${expiring.dueDate} (${days < 0 ? `minął ${-days} dni temu` : `za ${days} dni`}).`,
      evidence: [{ kind: "document" as const, id: expiring.id, label: expiring.label }],
      recommendation: "Odnow dokument albo przygotuj wypowiedzenie/aneks przed terminem.",
      dedupeKey: `document:expiring:${expiring.id}`,
    });
  }
  return findings;
}

/** PAYMENT duplicate/limit assessment; never executes a transfer. */
export function assessPaymentPackage(input: {
  readonly recipientName: string;
  readonly amountMinor: number;
  readonly title: string;
  readonly existing: readonly {
    id: string; recipientName: string; amountMinor: number; title: string; status: string;
  }[];
  readonly singleLimitMinor: number | null;
  readonly availableMinor: number | null;
}): { blocked: boolean; duplicateOf: string | null; reasons: string[] } {
  const reasons: string[] = [];
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  const duplicate = input.existing.find((item) =>
    ["prepared", "accepted_by_human"].includes(item.status) &&
    normalize(item.recipientName) === normalize(input.recipientName) &&
    item.amountMinor === input.amountMinor &&
    normalize(item.title) === normalize(input.title));
  if (duplicate) reasons.push("Identyczny pakiet płatności już istnieje — duplikat zablokowany.");
  if (input.amountMinor <= 0) reasons.push("Kwota płatności musi być dodatnia.");
  if (input.singleLimitMinor !== null && input.amountMinor > input.singleLimitMinor) {
    reasons.push("Kwota przekracza limit pojedynczej operacji mandatu.");
  }
  if (input.availableMinor !== null && input.amountMinor > input.availableMinor) {
    reasons.push("Kwota przekracza dostępne środki wg Digital Twin.");
  }
  return { blocked: reasons.length > 0, duplicateOf: duplicate?.id ?? null, reasons };
}

export function paymentFindings(ctx: BrainContext): FindingDraft[] {
  const findings: FindingDraft[] = [];
  for (const pkg of ctx.payment.packages) {
    if (pkg.duplicateOf) {
      findings.push({
        agentId: "payment", type: "payment-duplicate-blocked", severity: "critical",
        title: `Duplikat pakietu płatności zablokowany: ${pkg.recipientName}`,
        description: `Pakiet ${zl(pkg.amountMinor)} „${pkg.title}” jest identyczny z istniejącym pakietem. SALDO nie przygotuje drugiej płatności o tych samych danych.`,
        evidence: [{ kind: "payment-package" as const, id: pkg.id, label: pkg.title }],
        recommendation: "Odrzuć duplikat albo zmień tytuł/kwotę, jeśli to odrębne zobowiązanie, i udokumentuj podstawę.",
        dedupeKey: `payment:duplicate:${pkg.id}`,
      });
    } else if (pkg.status === "prepared") {
      const days = pkg.dueDate ? diffDays(ctx.asOf, pkg.dueDate) : null;
      findings.push({
        agentId: "payment", type: "payment-package-awaiting", severity: days !== null && days < 0 ? "warning" : "info",
        title: `Pakiet płatności czeka na akceptację: ${pkg.recipientName}`,
        description: `${zl(pkg.amountMinor)} „${pkg.title}”${pkg.dueDate ? `, termin ${pkg.dueDate}` : ""}. SALDO przygotowało pakiet, ale nie wykonuje przelewu bez licencji PIS i Twojej autoryzacji w banku.`,
        evidence: [{ kind: "payment-package" as const, id: pkg.id, label: pkg.title }],
        recommendation: "Zaakceptuj pakiet i wykonaj płatność w banku albo odrzuć go z powodem.",
        dedupeKey: `payment:awaiting:${pkg.id}`,
      });
    }
  }
  if (ctx.payment.overduePayables.length > 0) {
    const total = ctx.payment.overduePayables.reduce((s, p) => s + (p.grossMinor ?? 0), 0);
    findings.push({
      agentId: "payment", type: "payables-overdue", severity: "warning",
      title: "Przeterminowane zobowiązania zakupowe",
      description: `${ctx.payment.overduePayables.length} faktur zakupowych po terminie na łączną kwotę ${zl(total)}.`,
      evidence: ctx.payment.overduePayables.slice(0, 10).map((p) => ({
        kind: "invoice" as const, id: p.id,
        label: `${p.sellerName ?? "Dostawca"} ${p.invoiceNumber ?? ""}`.trim(),
      })),
      recommendation: "Przygotuj pakiety płatności do akceptacji, zaczynając od najstarszych; sprawdź duplikaty przed zapłatą.",
      dedupeKey: "payment:payables-overdue",
    });
  }
  return findings;
}

export function supplierFindings(ctx: BrainContext): FindingDraft[] {
  const findings: FindingDraft[] = [];
  for (const growth of ctx.supplier.priceGrowth) {
    findings.push({
      agentId: "supplier", type: "supplier-price-growth", severity: "warning",
      title: `Rosnące zakupy u dostawcy: ${growth.sellerName}`,
      description: `Zakupy wzrosły z ${zl(growth.previousMinor)} do ${zl(growth.recentMinor)} (+${growth.growthPercent}%, ostatnie 90 dni vs poprzednie 90). To sygnał z faktur, nie dowód podwyżki cen jednostkowych.`,
      evidence: [{ kind: "counterparty" as const, id: growth.sellerName, label: growth.sellerName }],
      recommendation: "Porównaj ceny jednostkowe i warunki; rozważ alternatywnego dostawcę z kartoteki kontrahentów.",
      dedupeKey: `supplier:growth:${growth.sellerName.toLowerCase()}`,
    });
  }
  for (const contract of ctx.supplier.expiringContracts) {
    const days = diffDays(ctx.asOf, contract.endDate);
    if (days > 60) continue;
    findings.push({
      agentId: "supplier", type: "supplier-contract-expiring",
      severity: days < 0 ? "warning" : "info",
      title: `Umowa z dostawcą wygasa: ${contract.label}`,
      description: `Koniec umowy ${contract.endDate} (${days < 0 ? `minął ${-days} dni temu` : `za ${days} dni`}).`,
      evidence: [{ kind: "document" as const, id: contract.id, label: contract.label }],
      recommendation: "Przygotuj renegocjację albo wypowiedzenie zgodnie z terminem umownym.",
      dedupeKey: `supplier:contract:${contract.id}`,
    });
  }
  for (const item of ctx.supplier.concentration) {
    if (item.sharePercent < 50) continue;
    findings.push({
      agentId: "supplier", type: "supplier-concentration", severity: "warning",
      title: `Koncentracja zakupów: ${item.sellerName}`,
      description: `${item.sellerName} odpowiada za ${item.sharePercent}% zakupów (${zl(item.totalMinor)}). Przerwa u tego dostawcy uderzy w operacje.`,
      evidence: [{ kind: "counterparty" as const, id: item.sellerName, label: item.sellerName }],
      recommendation: "Zidentyfikuj alternatywnego dostawcę dla krytycznych kategorii.",
      dedupeKey: `supplier:concentration:${item.sellerName.toLowerCase()}`,
    });
  }
  return findings;
}

export function grantFindings(ctx: BrainContext): FindingDraft[] {
  const findings: FindingDraft[] = [];
  for (const call of ctx.grant.calls) {
    const days = diffDays(ctx.asOf, call.deadline);
    if (call.status !== "open" || days > 30) continue;
    findings.push({
      agentId: "grant", type: "grant-call-deadline",
      severity: days < 0 ? "critical" : days <= 7 ? "warning" : "info",
      title: `Nabór grantowy: ${call.title}`,
      description: `${call.grantor}, termin ${call.deadline} (${days < 0 ? `minął ${-days} dni temu` : `za ${days} dni`}). Nabór dodany ręcznie z regulaminem — SALDO nie wymyśla konkursów.${call.eligibilityNotes ? ` Kwalifikowalność: ${call.eligibilityNotes}` : " Brak notatki o kwalifikowalności."}`,
      evidence: [{ kind: "grant-call" as const, id: call.id, label: call.title }],
      recommendation: "Zweryfikuj regulamin i kwalifikowalność przed przygotowaniem wniosku.",
      dedupeKey: `grant:call:${call.id}`,
    });
  }
  for (const project of ctx.grant.projects) {
    const usage = project.grantAmountMinor > 0
      ? Math.round((project.allocatedMinor / project.grantAmountMinor) * 100) : 0;
    const days = diffDays(ctx.asOf, project.periodEnd);
    if (project.status === "active" && days <= 60 && usage < 70) {
      findings.push({
        agentId: "grant", type: "grant-spending-pace", severity: "warning",
        title: `Tempo wydatkowania grantu: ${project.name}`,
        description: `Wykorzystano ${usage}% dotacji (${zl(project.allocatedMinor)} z ${zl(project.grantAmountMinor)}), koniec projektu ${project.periodEnd} za ${days} dni. Grant Firewall pilnuje kwalifikowalności każdej alokacji.`,
        evidence: [{ kind: "grant-project" as const, id: project.id, label: project.name }],
        recommendation: "Przygotuj plan wydatków kwalifikowalnych albo wniosek do grantodawcy o zmianę harmonogramu.",
        dedupeKey: `grant:pace:${project.id}`,
      });
    }
  }
  for (const deadline of ctx.grant.deadlines) {
    const days = diffDays(ctx.asOf, deadline.dueDate);
    if (deadline.status === "done" || days > 30) continue;
    findings.push({
      agentId: "grant", type: "grant-settlement-deadline",
      severity: days < 0 ? "critical" : "warning",
      title: `Termin rozliczenia grantu: ${deadline.title}`,
      description: `${deadline.projectName}, termin ${deadline.dueDate} (${days < 0 ? `minął ${-days} dni temu` : `za ${days} dni`}).`,
      evidence: [{ kind: "grant-deadline" as const, id: deadline.id, label: deadline.title }],
      recommendation: "Przygotuj raport i dokumenty rozliczeniowe przed terminem umownym.",
      dedupeKey: `grant:deadline:${deadline.id}`,
    });
  }
  return findings;
}

export function brainFindings(agentId: BrainAgentId, ctx: BrainContext): FindingDraft[] {
  switch (agentId) {
    case "memory": return memoryFindings(ctx);
    case "government": return governmentFindings(ctx);
    case "document": return documentFindings(ctx);
    case "payment": return paymentFindings(ctx);
    case "supplier": return supplierFindings(ctx);
    case "grant": return grantFindings(ctx);
  }
}

"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatMoney, money } from "@/domain/money";

interface Organization {
  id: string;
  legalName: string;
  kind: string;
  role: string;
}

interface BudgetLineUsage {
  budgetLineId: string;
  category: string;
  name: string;
  isIndirect: boolean;
  limitMinor: number;
  usedMinor: number;
  remainingMinor: number;
  usagePercent: number | null;
}

interface ProjectEntry {
  project: {
    id: string;
    name: string;
    grantor: string;
    contractNumber: string | null;
    periodStart: string;
    periodEnd: string;
    grantAmountMinor: number;
    ownContributionRequiredMinor: number;
    ownContributionRequiredBps: number | null;
    indirectCostLimitBps: number | null;
    status: string;
  };
  budgetLines: {
    id: string;
    category: string;
    name: string;
    limitMinor: number;
    isIndirect: boolean;
  }[];
  tranches: {
    id: string;
    label: string;
    plannedDate: string;
    plannedAmountMinor: number;
    receivedDate: string | null;
    receivedAmountMinor: number | null;
  }[];
  summary: {
    allocatedMinor: number;
    grantAllocatedMinor: number;
    ownAllocatedMinor: number;
    ownBySource: Record<string, number>;
    requiredOwnMinor: number;
    ownMissingMinor: number;
    tranchesPlannedMinor: number;
    tranchesReceivedMinor: number;
    projectBalanceMinor: number;
    restrictedCashMinor: number;
    lines: BudgetLineUsage[];
  };
}

interface Donation {
  id: string;
  donorName: string | null;
  anonymous: boolean;
  amountMinor: number;
  donationDate: string;
  purpose: string | null;
  restricted: boolean;
  allocatedMinor: number;
  unusedMinor: number;
  allocations: { projectId: string; projectName: string; amountMinor: number }[];
}

interface Deadline {
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  kind: string;
  dueDate: string;
  status: string;
}

interface Summary {
  firewall: {
    totalCashMinor: number | null;
    restrictedMinor: number;
    restrictedGrantMinor: number;
    restrictedDonationsMinor: number;
    freeMinor: number | null;
    projects: {
      projectId: string;
      name: string;
      status: string;
      restrictedCashMinor: number;
      preFinancingMinor: number;
      projectBalanceMinor: number;
    }[];
  };
  projects: ProjectEntry[];
  donations: Donation[];
  deadlines: Deadline[];
  cash: { totalMinor: number | null; restrictedMinor: number; freeMinor: number | null };
}

interface DocumentItem {
  id: string;
  evidenceId: string;
  originalFilename: string;
  status: string;
}

const STATUS_LABELS: Record<string, string> = {
  draft: "szkic",
  active: "aktywny",
  settling: "rozliczany",
  closed: "zamknięty",
};

const FUNDING_LABELS: Record<string, string> = {
  grant: "dotacja",
  own: "środki własne",
  donation: "darowizna",
  volunteer: "wolontariat (niepieniężny)",
};

function zl(minor: number): string {
  return formatMoney(money(minor, "PLN"));
}

/** Parses a Polish złoty amount typed by the user into grosze. */
function parseZl(value: string): number | null {
  const normalized = value.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^-?\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const [whole, fraction = ""] = normalized.split(".");
  const sign = whole.startsWith("-") ? -1 : 1;
  const digits = whole.replace("-", "");
  return sign * (Number(digits) * 100 + Number(fraction.padEnd(2, "0")));
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok) throw new Error(data.error ?? "Żądanie nie powiodło się.");
  return data;
}

function json(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

export default function NgoPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [projectForm, setProjectForm] = useState({
    name: "",
    grantor: "",
    contractNumber: "",
    periodStart: "",
    periodEnd: "",
    grantZl: "",
    ownZl: "",
    ownPercent: "",
    indirectPercent: "",
    status: "active",
  });
  const [lineForms, setLineForms] = useState<Record<string, { category: string; name: string; limitZl: string; isIndirect: boolean }>>({});
  const [trancheForms, setTrancheForms] = useState<Record<string, { label: string; plannedDate: string; plannedZl: string; receivedDate: string; receivedZl: string }>>({});
  const [allocationForms, setAllocationForms] = useState<Record<string, { budgetLineId: string; documentId: string; amountZl: string; fundingSource: string; volunteerDescription: string; volunteerDate: string }>>({});
  const [donationForm, setDonationForm] = useState({
    donorName: "",
    anonymous: false,
    amountZl: "",
    donationDate: new Date().toISOString().slice(0, 10),
    purpose: "",
    restricted: false,
  });
  const [donationAllocation, setDonationAllocation] = useState<Record<string, { projectId: string; amountZl: string }>>({});
  const [deadlineForm, setDeadlineForm] = useState({ projectId: "", title: "", dueDate: "", kind: "report" });

  const load = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const q = `organizationId=${encodeURIComponent(orgId)}`;
    const data = await fetchJson<Summary>(`/api/ngo/summary?${q}`);
    setSummary(data);
    const docs = await fetchJson<{ documents: DocumentItem[] }>(
      `/api/documents?${q}`,
    ).catch(() => ({ documents: [] as DocumentItem[] }));
    setDocuments(docs.documents ?? []);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const data = await fetchJson<{ organizations: Organization[] }>(
          "/api/organizations",
        );
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        const ngo = orgs.find((org) => org.kind === "ngo");
        const orgId = ngo?.id ?? orgs[0]?.id ?? "";
        setOrganizationId(orgId);
        if (orgId) await load(orgId);
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : "Nie udało się wczytać modułu NGO PRO.",
        );
      }
    })();
  }, [load]);

  async function act(action: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const message = await action();
      setNotice(message);
      await load(organizationId);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Operacja nie powiodła się.",
      );
      // A rejected allocation is recorded server-side; refresh to show it.
      await load(organizationId).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  const q = `organizationId=${encodeURIComponent(organizationId)}`;
  const selectedOrg = organizations.find((org) => org.id === organizationId);

  return (
    <main className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label="Nawigacja">
          <Link href="/">Pulpit</Link>
          <Link href="/documents">Dokumenty</Link>
          <Link href="/accounting">Księgowość</Link>
          <Link href="/banking">Bankowość</Link>
          <Link href="/agents">Agenci</Link>
          <Link href="/briefing">Briefing</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">SALDO NGO PRO · 499 zł netto/mies.</p>
        <h1>Projekty grantowe z Grant Firewall.</h1>
        <p className="lede">
          Środki dotacji o określonym przeznaczeniu nie są ogólną gotówką
          organizacji. SALDO oddziela gotówkę zastrzeżoną projektowo od
          swobodnej w Digital Twin, prognozie płynności i briefingu, a
          kwalifikowalność każdego kosztu sprawdza deterministycznie:
          okres projektu, kategoria, potwierdzone źródło i limit linii
          budżetowej.
        </p>
      </section>

      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="form-ok">{notice}</p> : null}

      {organizations.length > 1 ? (
        <label className="field" style={{ minWidth: 280, marginBottom: 16 }}>
          <span>Organizacja</span>
          <select
            value={organizationId}
            onChange={(event) => {
              setOrganizationId(event.target.value);
              setSummary(null);
              void load(event.target.value).catch((caught: unknown) =>
                setError(
                  caught instanceof Error ? caught.message : "Błąd wczytywania.",
                ),
              );
            }}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>
                {org.legalName} ({org.kind === "ngo" ? "NGO" : org.kind})
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {selectedOrg && selectedOrg.kind !== "ngo" ? (
        <section className="panel">
          <h2>NGO PRO wymaga organizacji NGO</h2>
          <p className="status-empty">
            Funkcje NGO PRO (projekty grantowe, Grant Firewall, darowizny) są
            dostępne dla fundacji i stowarzyszeń. Wybrana organizacja ma inny
            rodzaj, więc SALDO nie pokazuje tu atrapy modułu — załóż
            organizację NGO, aby korzystać z pakietu NGO PRO.
          </p>
        </section>
      ) : null}

      {summary ? (
        <>
          <section className="panel">
            <h2>Grant Firewall</h2>
            <p>
              Gotówka całkowita:{" "}
              {summary.cash.totalMinor !== null
                ? zl(summary.cash.totalMinor)
                : "brak salda z banku"}
              {" · "}zastrzeżona projektowo: {zl(summary.firewall.restrictedMinor)}
              {" "}(dotacje {zl(summary.firewall.restrictedGrantMinor)},
              darowizny celowe {zl(summary.firewall.restrictedDonationsMinor)})
              {" · "}swobodna:{" "}
              {summary.firewall.freeMinor !== null
                ? zl(summary.firewall.freeMinor)
                : "nieznana bez salda bankowego"}
              .
            </p>
            {summary.firewall.projects.reduce((sum, p) => sum + p.preFinancingMinor, 0) > 0 ? (
              <p className="form-error">
                Prefinansowanie projektów: {zl(summary.firewall.projects.reduce((sum, p) => sum + p.preFinancingMinor, 0))}{" "}
                — koszty zakwalifikowane przekraczają otrzymane transze.
              </p>
            ) : null}
            {summary.firewall.projects.length === 0 ? (
              <p className="status-empty">
                Brak projektów grantowych — dodaj pierwszy projekt poniżej.
              </p>
            ) : (
              <ul className="modules">
                {summary.firewall.projects.map((project) => (
                  <li key={project.projectId} className="module-card">
                    <div>
                      <strong>{project.name}</strong>
                      <span className="badge badge-foundation">
                        {STATUS_LABELS[project.status] ?? project.status}
                      </span>
                      <p>
                        Saldo projektu (transze − koszty z dotacji):{" "}
                        {zl(project.projectBalanceMinor)} · zastrzeżone:{" "}
                        {zl(project.restrictedCashMinor)}
                        {project.preFinancingMinor > 0
                          ? ` · prefinansowanie: ${zl(project.preFinancingMinor)}`
                          : ""}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel">
            <h2>Nowy projekt grantowy</h2>
            <div style={{ display: "grid", gap: 12, maxWidth: 640 }}>
              <label className="field"><span>Nazwa projektu</span>
                <input value={projectForm.name} onChange={(e) => setProjectForm({ ...projectForm, name: e.target.value })} /></label>
              <label className="field"><span>Grantodawca</span>
                <input value={projectForm.grantor} onChange={(e) => setProjectForm({ ...projectForm, grantor: e.target.value })} /></label>
              <label className="field"><span>Numer umowy (opcjonalnie)</span>
                <input value={projectForm.contractNumber} onChange={(e) => setProjectForm({ ...projectForm, contractNumber: e.target.value })} /></label>
              <label className="field"><span>Początek okresu realizacji</span>
                <input type="date" value={projectForm.periodStart} onChange={(e) => setProjectForm({ ...projectForm, periodStart: e.target.value })} /></label>
              <label className="field"><span>Koniec okresu realizacji</span>
                <input type="date" value={projectForm.periodEnd} onChange={(e) => setProjectForm({ ...projectForm, periodEnd: e.target.value })} /></label>
              <label className="field"><span>Wartość dotacji (zł)</span>
                <input inputMode="decimal" value={projectForm.grantZl} onChange={(e) => setProjectForm({ ...projectForm, grantZl: e.target.value })} /></label>
              <label className="field"><span>Wymagany wkład własny (zł, opcjonalnie)</span>
                <input inputMode="decimal" value={projectForm.ownZl} onChange={(e) => setProjectForm({ ...projectForm, ownZl: e.target.value })} /></label>
              <label className="field"><span>…albo % wartości całkowitej projektu (opcjonalnie)</span>
                <input inputMode="decimal" value={projectForm.ownPercent} onChange={(e) => setProjectForm({ ...projectForm, ownPercent: e.target.value })} /></label>
              <label className="field"><span>Limit kosztów pośrednich (% kosztów bezpośrednich, opcjonalnie)</span>
                <input inputMode="decimal" value={projectForm.indirectPercent} onChange={(e) => setProjectForm({ ...projectForm, indirectPercent: e.target.value })} /></label>
              <label className="field"><span>Status</span>
                <select value={projectForm.status} onChange={(e) => setProjectForm({ ...projectForm, status: e.target.value })}>
                  <option value="draft">szkic</option>
                  <option value="active">aktywny</option>
                  <option value="settling">rozliczany</option>
                  <option value="closed">zamknięty</option>
                </select></label>
              <button className="button" disabled={busy} onClick={() => void act(async () => {
                const grantAmountMinor = parseZl(projectForm.grantZl);
                if (grantAmountMinor === null) throw new Error("Podaj wartość dotacji w złotych, np. 100000,00.");
                const ownMinor = projectForm.ownZl ? parseZl(projectForm.ownZl) : 0;
                if (ownMinor === null) throw new Error("Wkład własny: podaj kwotę w złotych.");
                const ownPercent = projectForm.ownPercent ? Number(projectForm.ownPercent.replace(",", ".")) : null;
                const indirectPercent = projectForm.indirectPercent ? Number(projectForm.indirectPercent.replace(",", ".")) : null;
                await fetchJson(`/api/ngo/projects?${q}`, json("POST", {
                  name: projectForm.name,
                  grantor: projectForm.grantor,
                  contractNumber: projectForm.contractNumber || null,
                  periodStart: projectForm.periodStart,
                  periodEnd: projectForm.periodEnd,
                  grantAmountMinor,
                  ownContributionRequiredMinor: ownMinor,
                  ownContributionRequiredBps: ownPercent === null ? null : Math.round(ownPercent * 100),
                  indirectCostLimitBps: indirectPercent === null ? null : Math.round(indirectPercent * 100),
                  status: projectForm.status,
                }));
                return "Projekt grantowy utworzony.";
              })}>Utwórz projekt</button>
            </div>
          </section>

          {summary.projects.map((entry) => {
            const project = entry.project;
            const lineForm = lineForms[project.id] ?? { category: "", name: "", limitZl: "", isIndirect: false };
            const trancheForm = trancheForms[project.id] ?? { label: "", plannedDate: "", plannedZl: "", receivedDate: "", receivedZl: "" };
            const allocationForm = allocationForms[project.id] ?? { budgetLineId: entry.budgetLines[0]?.id ?? "", documentId: documents[0]?.id ?? "", amountZl: "", fundingSource: "grant", volunteerDescription: "", volunteerDate: "" };
            return (
              <section className="panel" key={project.id}>
                <h2>{project.name}</h2>
                <p>
                  Grantodawca: {project.grantor}
                  {project.contractNumber ? ` · umowa ${project.contractNumber}` : ""}
                  {" · "}okres {project.periodStart} – {project.periodEnd}
                  {" · "}status: {STATUS_LABELS[project.status] ?? project.status}
                  {" · "}dotacja: {zl(project.grantAmountMinor)}
                </p>
                <p>
                  Koszty zakwalifikowane: {zl(entry.summary.allocatedMinor)}
                  {" "}(dotacja {zl(entry.summary.grantAllocatedMinor)}, wkład
                  własny {zl(entry.summary.ownAllocatedMinor)} z wymaganych{" "}
                  {zl(entry.summary.requiredOwnMinor)}
                  {entry.summary.ownMissingMinor > 0
                    ? `, brakuje ${zl(entry.summary.ownMissingMinor)}`
                    : ""})
                  {" · "}transze otrzymane: {zl(entry.summary.tranchesReceivedMinor)}
                  {" z planowanych "}{zl(entry.summary.tranchesPlannedMinor)}
                  {" · "}saldo projektu: {zl(entry.summary.projectBalanceMinor)}
                </p>
                <p>
                  Wkład własny wg źródeł:{" "}
                  {Object.entries(entry.summary.ownBySource)
                    .filter(([source]) => source !== "grant")
                    .map(([source, amount]) => `${FUNDING_LABELS[source] ?? source}: ${zl(amount)}`)
                    .join(" · ") || "brak"}
                </p>

                <h3>Budżet projektu</h3>
                {entry.summary.lines.length === 0 ? (
                  <p className="status-empty">Brak linii budżetowych — dodaj pierwszą poniżej.</p>
                ) : (
                  <ul className="modules">
                    {entry.summary.lines.map((line) => (
                      <li key={line.budgetLineId} className="module-card">
                        <div style={{ width: "100%" }}>
                          <strong>{line.name}</strong>{" "}
                          <span className="badge badge-foundation">
                            {line.category}{line.isIndirect ? " · koszty pośrednie" : ""}
                          </span>
                          <p>
                            {zl(line.usedMinor)} z {zl(line.limitMinor)}
                            {line.usagePercent !== null ? ` (${line.usagePercent}%)` : ""}
                            {" · pozostało "}{zl(line.remainingMinor)}
                          </p>
                          <div aria-hidden style={{ height: 8, borderRadius: 4, background: "rgba(127,127,127,0.25)", overflow: "hidden" }}>
                            <div style={{
                              height: "100%",
                              width: `${Math.min(100, line.usagePercent ?? 0)}%`,
                              background: (line.usagePercent ?? 0) > 90 ? "#c0392b" : "var(--accent, #2a7)",
                            }} />
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                <div style={{ display: "grid", gap: 12, maxWidth: 640, marginTop: 12 }}>
                  <label className="field"><span>Kategoria budżetowa</span>
                    <input value={lineForm.category} onChange={(e) => setLineForms({ ...lineForms, [project.id]: { ...lineForm, category: e.target.value } })} /></label>
                  <label className="field"><span>Nazwa linii</span>
                    <input value={lineForm.name} onChange={(e) => setLineForms({ ...lineForms, [project.id]: { ...lineForm, name: e.target.value } })} /></label>
                  <label className="field"><span>Limit linii (zł)</span>
                    <input inputMode="decimal" value={lineForm.limitZl} onChange={(e) => setLineForms({ ...lineForms, [project.id]: { ...lineForm, limitZl: e.target.value } })} /></label>
                  <label className="field"><span>Koszty pośrednie</span>
                    <input type="checkbox" checked={lineForm.isIndirect} onChange={(e) => setLineForms({ ...lineForms, [project.id]: { ...lineForm, isIndirect: e.target.checked } })} /></label>
                  <button className="button" disabled={busy} onClick={() => void act(async () => {
                    const limitMinor = parseZl(lineForm.limitZl);
                    if (limitMinor === null) throw new Error("Podaj limit linii w złotych.");
                    await fetchJson(`/api/ngo/projects/${project.id}/budget-lines?${q}`, json("POST", {
                      category: lineForm.category, name: lineForm.name, limitMinor, isIndirect: lineForm.isIndirect,
                    }));
                    return "Linia budżetowa dodana.";
                  })}>Dodaj linię budżetową</button>
                </div>

                <h3>Transze</h3>
                {entry.tranches.length === 0 ? (
                  <p className="status-empty">Brak transz w harmonogramie.</p>
                ) : (
                  <ul className="modules">
                    {entry.tranches.map((tranche) => (
                      <li key={tranche.id} className="module-card">
                        <div>
                          <strong>{tranche.label}</strong>
                          <p>
                            Plan: {tranche.plannedDate}, {zl(tranche.plannedAmountMinor)}
                            {tranche.receivedAmountMinor !== null
                              ? ` · otrzymano ${tranche.receivedDate}: ${zl(tranche.receivedAmountMinor)}`
                              : " · jeszcze nie otrzymano"}
                          </p>
                          {tranche.receivedAmountMinor === null ? (
                            <button className="button" disabled={busy} onClick={() => void act(async () => {
                              await fetchJson(`/api/ngo/projects/${project.id}/tranches/${tranche.id}?${q}`, json("PATCH", {
                                receivedDate: new Date().toISOString().slice(0, 10),
                                receivedAmountMinor: tranche.plannedAmountMinor,
                              }));
                              return "Transza oznaczona jako otrzymana (kwota planowana) — środki są teraz zastrzeżone w Grant Firewall.";
                            })}>Oznacz jako otrzymaną (kwota planowana)</button>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                <div style={{ display: "grid", gap: 12, maxWidth: 640, marginTop: 12 }}>
                  <label className="field"><span>Nazwa transzy</span>
                    <input value={trancheForm.label} onChange={(e) => setTrancheForms({ ...trancheForms, [project.id]: { ...trancheForm, label: e.target.value } })} /></label>
                  <label className="field"><span>Planowana data</span>
                    <input type="date" value={trancheForm.plannedDate} onChange={(e) => setTrancheForms({ ...trancheForms, [project.id]: { ...trancheForm, plannedDate: e.target.value } })} /></label>
                  <label className="field"><span>Planowana kwota (zł)</span>
                    <input inputMode="decimal" value={trancheForm.plannedZl} onChange={(e) => setTrancheForms({ ...trancheForms, [project.id]: { ...trancheForm, plannedZl: e.target.value } })} /></label>
                  <label className="field"><span>Data otrzymania (jeśli już wpłynęła)</span>
                    <input type="date" value={trancheForm.receivedDate} onChange={(e) => setTrancheForms({ ...trancheForms, [project.id]: { ...trancheForm, receivedDate: e.target.value } })} /></label>
                  <label className="field"><span>Otrzymana kwota (zł)</span>
                    <input inputMode="decimal" value={trancheForm.receivedZl} onChange={(e) => setTrancheForms({ ...trancheForms, [project.id]: { ...trancheForm, receivedZl: e.target.value } })} /></label>
                  <button className="button" disabled={busy} onClick={() => void act(async () => {
                    const plannedAmountMinor = parseZl(trancheForm.plannedZl);
                    if (plannedAmountMinor === null) throw new Error("Podaj planowaną kwotę transzy w złotych.");
                    const receivedAmountMinor = trancheForm.receivedZl ? parseZl(trancheForm.receivedZl) : null;
                    if (trancheForm.receivedZl && receivedAmountMinor === null) throw new Error("Podaj otrzymaną kwotę w złotych.");
                    await fetchJson(`/api/ngo/projects/${project.id}/tranches?${q}`, json("POST", {
                      label: trancheForm.label,
                      plannedDate: trancheForm.plannedDate,
                      plannedAmountMinor,
                      receivedDate: trancheForm.receivedDate || null,
                      receivedAmountMinor,
                    }));
                    return "Transza dodana do harmonogramu.";
                  })}>Dodaj transzę</button>
                </div>

                <h3>Alokacja kosztu do projektu</h3>
                <p className="status-empty">
                  Koszt z dokumentu zakupu musi być potwierdzony (ekstrakcja
                  zatwierdzona), mieścić się w okresie projektu i limicie
                  linii. Koszt niekwalifikowalny zostanie odrzucony z
                  powodami i zapisany dla agenta NGO.
                </p>
                <div style={{ display: "grid", gap: 12, maxWidth: 640, marginTop: 12 }}>
                  <label className="field"><span>Linia budżetowa</span>
                    <select value={allocationForm.budgetLineId} onChange={(e) => setAllocationForms({ ...allocationForms, [project.id]: { ...allocationForm, budgetLineId: e.target.value } })}>
                      {entry.budgetLines.map((line) => (
                        <option key={line.id} value={line.id}>{line.name} ({line.category})</option>
                      ))}
                    </select></label>
                  <label className="field"><span>Źródło finansowania</span>
                    <select value={allocationForm.fundingSource} onChange={(e) => setAllocationForms({ ...allocationForms, [project.id]: { ...allocationForm, fundingSource: e.target.value } })}>
                      <option value="grant">dotacja</option>
                      <option value="own">środki własne</option>
                      <option value="donation">darowizna</option>
                      <option value="volunteer">wolontariat (wkład niepieniężny)</option>
                    </select></label>
                  {allocationForm.fundingSource === "volunteer" ? (
                    <>
                      <label className="field"><span>Opis wyceny wolontariatu (kto, co, jak wyceniono)</span>
                        <input value={allocationForm.volunteerDescription} onChange={(e) => setAllocationForms({ ...allocationForms, [project.id]: { ...allocationForm, volunteerDescription: e.target.value } })} /></label>
                      <label className="field"><span>Data świadczenia</span>
                        <input type="date" value={allocationForm.volunteerDate} onChange={(e) => setAllocationForms({ ...allocationForms, [project.id]: { ...allocationForm, volunteerDate: e.target.value } })} /></label>
                    </>
                  ) : (
                    <label className="field"><span>Dokument zakupu</span>
                      <select value={allocationForm.documentId} onChange={(e) => setAllocationForms({ ...allocationForms, [project.id]: { ...allocationForm, documentId: e.target.value } })}>
                        {documents.map((doc) => (
                          <option key={doc.id} value={doc.id}>{doc.evidenceId} · {doc.originalFilename}</option>
                        ))}
                      </select></label>
                  )}
                  <label className="field"><span>Kwota alokowana (zł)</span>
                    <input inputMode="decimal" value={allocationForm.amountZl} onChange={(e) => setAllocationForms({ ...allocationForms, [project.id]: { ...allocationForm, amountZl: e.target.value } })} /></label>
                  <button className="button" disabled={busy} onClick={() => void act(async () => {
                    const allocatedMinor = parseZl(allocationForm.amountZl);
                    if (allocatedMinor === null) throw new Error("Podaj kwotę alokacji w złotych.");
                    const volunteer = allocationForm.fundingSource === "volunteer";
                    await fetchJson(`/api/ngo/projects/${project.id}/allocations?${q}`, json("POST", {
                      budgetLineId: allocationForm.budgetLineId,
                      sourceType: volunteer ? "manual" : "document",
                      documentId: volunteer ? undefined : allocationForm.documentId,
                      allocatedMinor,
                      fundingSource: allocationForm.fundingSource,
                      description: volunteer ? allocationForm.volunteerDescription : undefined,
                      costDate: volunteer ? allocationForm.volunteerDate : undefined,
                    }));
                    return "Koszt zakwalifikowany do projektu.";
                  })}>Alokuj koszt</button>
                </div>

                <h3>Raport dla grantodawcy</h3>
                <p>
                  <a href={`/api/ngo/projects/${project.id}/report?${q}&format=csv`}>
                    Pobierz rozliczenie CSV
                  </a>
                  {" · "}
                  <a href={`/api/ngo/projects/${project.id}/report?${q}&format=html`} target="_blank" rel="noreferrer">
                    Widok drukowalny HTML
                  </a>
                </p>
              </section>
            );
          })}

          <section className="panel">
            <h2>Darowizny</h2>
            {summary.donations.length === 0 ? (
              <p className="status-empty">Brak zarejestrowanych darowizn.</p>
            ) : (
              <ul className="modules">
                {summary.donations.map((donation) => {
                  const alloc = donationAllocation[donation.id] ?? { projectId: summary.projects[0]?.project.id ?? "", amountZl: "" };
                  return (
                    <li key={donation.id} className="module-card">
                      <div>
                        <strong>
                          {donation.anonymous ? "Darczyńca anonimowy" : donation.donorName}
                        </strong>
                        <span className="badge badge-foundation">
                          {donation.restricted ? "celowa" : "bez przeznaczenia"}
                        </span>
                        <p>
                          {donation.donationDate} · {zl(donation.amountMinor)}
                          {donation.purpose ? ` · cel: ${donation.purpose}` : ""}
                          {" · alokowano do projektów: "}{zl(donation.allocatedMinor)}
                          {" · niewykorzystane: "}{zl(donation.unusedMinor)}
                        </p>
                        {donation.allocations.length > 0 ? (
                          <p>
                            Alokacje:{" "}
                            {donation.allocations.map((a) => `${a.projectName}: ${zl(a.amountMinor)}`).join(" · ")}
                          </p>
                        ) : null}
                        {summary.projects.length > 0 && donation.unusedMinor > 0 ? (
                          <div style={{ display: "grid", gap: 8, maxWidth: 480 }}>
                            <label className="field"><span>Projekt (jawna alokacja zasila wkład własny)</span>
                              <select value={alloc.projectId} onChange={(e) => setDonationAllocation({ ...donationAllocation, [donation.id]: { ...alloc, projectId: e.target.value } })}>
                                {summary.projects.map((entry) => (
                                  <option key={entry.project.id} value={entry.project.id}>{entry.project.name}</option>
                                ))}
                              </select></label>
                            <label className="field"><span>Kwota alokacji (zł)</span>
                              <input inputMode="decimal" value={alloc.amountZl} onChange={(e) => setDonationAllocation({ ...donationAllocation, [donation.id]: { ...alloc, amountZl: e.target.value } })} /></label>
                            <button className="button" disabled={busy} onClick={() => void act(async () => {
                              const amountMinor = parseZl(alloc.amountZl);
                              if (amountMinor === null) throw new Error("Podaj kwotę alokacji w złotych.");
                              await fetchJson(`/api/ngo/donations/${donation.id}/allocate?${q}`, json("POST", {
                                projectId: alloc.projectId, amountMinor,
                              }));
                              return "Darowizna alokowana do projektu.";
                            })}>Alokuj do projektu</button>
                          </div>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            <div style={{ display: "grid", gap: 12, maxWidth: 640, marginTop: 12 }}>
              <label className="field"><span>Darczyńca</span>
                <input value={donationForm.donorName} disabled={donationForm.anonymous} onChange={(e) => setDonationForm({ ...donationForm, donorName: e.target.value })} /></label>
              <label className="field"><span>Anonimowa</span>
                <input type="checkbox" checked={donationForm.anonymous} onChange={(e) => setDonationForm({ ...donationForm, anonymous: e.target.checked })} /></label>
              <label className="field"><span>Kwota (zł)</span>
                <input inputMode="decimal" value={donationForm.amountZl} onChange={(e) => setDonationForm({ ...donationForm, amountZl: e.target.value })} /></label>
              <label className="field"><span>Data</span>
                <input type="date" value={donationForm.donationDate} onChange={(e) => setDonationForm({ ...donationForm, donationDate: e.target.value })} /></label>
              <label className="field"><span>Cel / przeznaczenie</span>
                <input value={donationForm.purpose} onChange={(e) => setDonationForm({ ...donationForm, purpose: e.target.value })} /></label>
              <label className="field"><span>Darowizna celowa (zastrzeżona w Grant Firewall do wykorzystania)</span>
                <input type="checkbox" checked={donationForm.restricted} onChange={(e) => setDonationForm({ ...donationForm, restricted: e.target.checked })} /></label>
              <button className="button" disabled={busy} onClick={() => void act(async () => {
                const amountMinor = parseZl(donationForm.amountZl);
                if (amountMinor === null) throw new Error("Podaj kwotę darowizny w złotych.");
                await fetchJson(`/api/ngo/donations?${q}`, json("POST", {
                  donorName: donationForm.anonymous ? null : donationForm.donorName,
                  anonymous: donationForm.anonymous,
                  amountMinor,
                  donationDate: donationForm.donationDate,
                  purpose: donationForm.purpose || null,
                  restricted: donationForm.restricted,
                }));
                return "Darowizna zarejestrowana.";
              })}>Zarejestruj darowiznę</button>
            </div>
          </section>

          <section className="panel">
            <h2>Terminy sprawozdawcze</h2>
            <p className="status-empty">
              Terminy grantowe są umowne, nie podatkowe — SALDO trzyma je
              osobno od kalendarza podatkowego i pokazuje w briefingu oraz
              ustaleniach agenta NGO.
            </p>
            {summary.deadlines.length === 0 ? (
              <p className="status-empty">Brak terminów sprawozdawczych.</p>
            ) : (
              <ul className="modules">
                {summary.deadlines.map((deadline) => (
                  <li key={deadline.id} className="module-card">
                    <div>
                      <strong>{deadline.title}</strong>
                      <span className="badge badge-foundation">
                        {deadline.status === "done" ? "złożone" : "do złożenia"}
                      </span>
                      <p>{deadline.projectName} · termin {deadline.dueDate}</p>
                      <button className="button" disabled={busy} onClick={() => void act(async () => {
                        await fetchJson(`/api/ngo/deadlines/${deadline.id}?${q}`, json("PATCH", {
                          done: deadline.status !== "done",
                        }));
                        return deadline.status === "done"
                          ? "Termin ponownie otwarty."
                          : "Sprawozdanie oznaczone jako złożone.";
                      })}>
                        {deadline.status === "done" ? "Otwórz ponownie" : "Oznacz jako złożone"}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {summary.projects.length > 0 ? (
              <div style={{ display: "grid", gap: 12, maxWidth: 640, marginTop: 12 }}>
                <label className="field"><span>Projekt</span>
                  <select value={deadlineForm.projectId || summary.projects[0].project.id} onChange={(e) => setDeadlineForm({ ...deadlineForm, projectId: e.target.value })}>
                    {summary.projects.map((entry) => (
                      <option key={entry.project.id} value={entry.project.id}>{entry.project.name}</option>
                    ))}
                  </select></label>
                <label className="field"><span>Tytuł sprawozdania</span>
                  <input value={deadlineForm.title} onChange={(e) => setDeadlineForm({ ...deadlineForm, title: e.target.value })} /></label>
                <label className="field"><span>Termin</span>
                  <input type="date" value={deadlineForm.dueDate} onChange={(e) => setDeadlineForm({ ...deadlineForm, dueDate: e.target.value })} /></label>
                <button className="button" disabled={busy} onClick={() => void act(async () => {
                  await fetchJson(`/api/ngo/deadlines?${q}`, json("POST", {
                    projectId: deadlineForm.projectId || summary.projects[0].project.id,
                    title: deadlineForm.title,
                    dueDate: deadlineForm.dueDate,
                    kind: deadlineForm.kind,
                  }));
                  return "Termin sprawozdawczy dodany — pojawi się w briefingu i u agenta NGO.";
                })}>Dodaj termin</button>
              </div>
            ) : null}
          </section>
        </>
      ) : null}
    </main>
  );
}

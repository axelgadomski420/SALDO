"use client";

import { ph } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

interface Organization { id: string; legalName: string; kind: string; role: string }
interface CaseRow {
  id: string; number: string; title: string; category: string;
  institution: string | null; status: string; priority: string;
  automation_paused: boolean; open_steps: number; next_deadline: string | null;
}
interface Deadline {
  id: string; case_id: string; title: string; due_date: string; kind: string;
  confirmed: boolean; source: string | null; status: string;
  case_number?: string; case_title?: string;
}
interface AlertRow { id: string; channel: string; level: string; status: string; detail: string; scheduled_for: string }
interface DocRow { id: string; evidence_id: string; original_filename: string | null }
interface Step { id: string; title: string; status: string }
interface CaseEvent { id: string; kind: string; title: string; detail: string | null; created_at: string }

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

const CATEGORY_LABELS: Record<string, () => string> = {
  taxes: () => ph("Podatki i urząd skarbowy"),
  zus: () => ph("ZUS i świadczenia"),
  administration: () => ph("Administracja publiczna"),
  consumer: () => ph("Sprawy konsumenckie"),
  housing: () => ph("Mieszkanie i najem"),
  family: () => ph("Rodzina i sprawy cywilne"),
  company: () => ph("Spółka i firma"),
  other: () => ph("Inna sprawa"),
};

const DEADLINE_LABELS: Record<string, () => string> = {
  statutory: () => ph("Termin ustawowy"),
  official: () => ph("Termin urzędowy"),
  contractual: () => ph("Termin umowny"),
  internal: () => ph("Termin wewnętrzny"),
  predicted: () => ph("Termin przewidywany — wymaga potwierdzenia, nie jest terminem ustawowym"),
};

export default function CasesPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [cases, setCases] = useState<CaseRow[]>([]);
  const [deadlines, setDeadlines] = useState<Deadline[]>([]);
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [documents, setDocuments] = useState<DocRow[]>([]);
  const [selected, setSelected] = useState<CaseRow | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [events, setEvents] = useState<CaseEvent[]>([]);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("other");
  const [institution, setInstitution] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [deadlineTitle, setDeadlineTitle] = useState("");
  const [deadlineDate, setDeadlineDate] = useState("");
  const [deadlineKind, setDeadlineKind] = useState("official");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string) => {
    const data = await fetchJson<{ cases: CaseRow[]; deadlines: Deadline[]; alerts: AlertRow[]; documents: DocRow[] }>(
      `/api/cases?organizationId=${orgId}`,
    );
    setCases(data.cases);
    setDeadlines(data.deadlines);
    setAlerts(data.alerts);
    setDocuments(data.documents);
  }, []);

  useEffect(() => {
    fetchJson<{ organizations: Organization[] }>("/api/organizations")
      .then(async (data) => {
        setOrganizations(data.organizations);
        const first = data.organizations[0];
        if (first) {
          setOrganizationId(first.id);
          await load(first.id);
        }
      })
      .catch((err: Error) => setError(err.message));
  }, [load]);

  async function act(body: Record<string, unknown>, success: string) {
    setBusy(true);
    setError(null);
    try {
      await fetchJson("/api/cases", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      setNotice(success);
      await load(organizationId);
      if (selected) await openCase(selected);
    } catch (err) {
      setError(err instanceof Error ? err.message : ph("Żądanie nie powiodło się."));
    } finally {
      setBusy(false);
    }
  }

  async function openCase(row: CaseRow) {
    setSelected(row);
    try {
      const data = await fetchJson<{ steps: Step[]; events: CaseEvent[] }>(
        `/api/cases?organizationId=${organizationId}&caseId=${row.id}`,
      );
      setSteps(data.steps);
      setEvents(data.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : ph("Żądanie nie powiodło się."));
    }
  }

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/cases/templates">{ph("Szablony spraw i pism")}</Link>
          <Link href="/mailbox">{ph("Skrzynka korespondencji")}</Link>
          <Link href="/documents">{ph("Dokumenty")}</Link>
          <Link href="/billing">{ph("Rozliczenia")}</Link>
        </nav>
      </header>
      <section className="hero">
        <p className="eyebrow">{ph("SALDO PRO — sprawy prowadzone do końca")}</p>
        <h1>{ph("Moje sprawy")}</h1>
      <HelpLink taskId="open-case" />
        <p className="lede">
          {ph("Opisz sprawę albo wskaż dokument z urzędu. SALDO rozpozna instytucję, przygotuje plan działań, przypilnuje terminów i zapisze każdą decyzję. Termin wykryty w dokumencie wymaga Twojego potwierdzenia i nigdy nie jest przedstawiany jako ustawowy.")}
        </p>
      </section>
      {error ? <p role="alert" className="notice notice-error">{error}</p> : null}
      {notice ? <p role="status" className="notice">{notice}</p> : null}

      <section className="panel">
        <label>
          {ph("Konto")}
          <select
            value={organizationId}
            onChange={(event) => {
              setOrganizationId(event.target.value);
              setSelected(null);
              void load(event.target.value).catch((err: Error) => setError(err.message));
            }}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>{org.legalName} ({org.kind})</option>
            ))}
          </select>
        </label>
      </section>

      <section className="panel" aria-labelledby="new-case">
        <h2 id="new-case">{ph("Nowa sprawa")}</h2>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void act({ action: "create", title, category, institution }, ph("Sprawa utworzona z planem działań."));
            setTitle("");
          }}
        >
          <label>{ph("Tytuł sprawy")}<input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder={ph("np. Pismo z ZUS o zasiłku")} /></label>
          <label>
            {ph("Kategoria")}
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              {Object.entries(CATEGORY_LABELS).map(([value, label]) => (
                <option key={value} value={value}>{label()}</option>
              ))}
            </select>
          </label>
          <label>{ph("Instytucja")}<input value={institution} onChange={(e) => setInstitution(e.target.value)} /></label>
          <button type="submit" disabled={busy || !organizationId}>{ph("Utwórz sprawę")}</button>
        </form>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (documentId) void act({ action: "from-document", documentId }, ph("Sprawa utworzona z dokumentu. Potwierdź wykryte terminy."));
          }}
        >
          <label>
            {ph("Albo utwórz sprawę z dokumentu")}
            <select value={documentId} onChange={(e) => setDocumentId(e.target.value)}>
              <option value="">{ph("Wybierz dokument")}</option>
              {documents.map((doc) => (
                <option key={doc.id} value={doc.id}>{doc.evidence_id} {doc.original_filename ?? ""}</option>
              ))}
            </select>
          </label>
          <button type="submit" disabled={busy || !documentId}>{ph("Rozpoznaj dokument i utwórz sprawę")}</button>
        </form>
      </section>

      <section className="panel" aria-labelledby="deadlines-heading">
        <h2 id="deadlines-heading">{ph("Terminy")}</h2>
        <button type="button" disabled={busy} onClick={() => void act({ action: "alerts-run" }, ph("Alerty terminów przeliczone i wysłane dostępnymi kanałami."))}>
          {ph("Przelicz alerty terminów")}
        </button>
        {deadlines.length === 0 ? <p>{ph("Brak otwartych terminów.")}</p> : (
          <ul>
            {deadlines.map((deadline) => (
              <li key={deadline.id}>
                <strong>{deadline.due_date}</strong> {deadline.case_number} — {deadline.title}{" "}
                <span className="badge">{DEADLINE_LABELS[deadline.kind]?.() ?? deadline.kind}</span>
                {deadline.kind === "predicted" && !deadline.confirmed ? (
                  <button type="button" disabled={busy} onClick={() => void act({ action: "deadline-decide", deadlineId: deadline.id, decision: "confirm" }, ph("Termin potwierdzony."))}>
                    {ph("Potwierdzam termin")}
                  </button>
                ) : null}
                <button type="button" disabled={busy} onClick={() => void act({ action: "deadline-decide", deadlineId: deadline.id, decision: "done" }, ph("Termin oznaczony jako dotrzymany."))}>
                  {ph("Dotrzymany")}
                </button>
              </li>
            ))}
          </ul>
        )}
        {alerts.length > 0 ? (
          <>
            <h3>{ph("Ostatnie alerty")}</h3>
            <ul>
              {alerts.slice(0, 10).map((alert) => (
                <li key={alert.id}>{alert.scheduled_for} · {alert.channel} · {alert.level} · {alert.status} — {alert.detail}</li>
              ))}
            </ul>
          </>
        ) : null}
      </section>

      <section className="panel" aria-labelledby="cases-heading">
        <h2 id="cases-heading">{ph("Lista spraw")}</h2>
        {cases.length === 0 ? <p>{ph("Nie masz jeszcze spraw. Utwórz pierwszą powyżej.")}</p> : (
          <ul>
            {cases.map((row) => (
              <li key={row.id}>
                <button type="button" onClick={() => void openCase(row)}>
                  {row.number} — {row.title}
                </button>{" "}
                {CATEGORY_LABELS[row.category]?.() ?? row.category} · {row.institution ?? ""} · {row.status}
                {row.next_deadline ? <> · {ph("najbliższy termin")}: {String(row.next_deadline).slice(0, 10)}</> : null}
                {row.automation_paused ? <> · {ph("automatyzacja zatrzymana")}</> : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {selected ? (
        <section className="panel" aria-labelledby="case-detail">
          <h2 id="case-detail">{selected.number} — {selected.title}</h2>
          <label>
            {ph("Status sprawy")}
            <select
              value={selected.status}
              onChange={(event) => void act({ action: "update", caseId: selected.id, status: event.target.value }, ph("Status sprawy zapisany."))}
            >
              {["new", "in_progress", "waiting_user", "waiting_institution", "completed", "rejected", "escalated", "paused"].map((status) => (
                <option key={status} value={status}>{status}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() => void act({ action: "update", caseId: selected.id, automationPaused: !selected.automation_paused }, ph("Ustawienie automatyzacji zapisane."))}
          >
            {selected.automation_paused ? ph("Wznów automatyzację") : ph("Zatrzymaj automatyzację")}
          </button>
          <h3>{ph("Plan działań")}</h3>
          <ol>
            {steps.map((step) => (
              <li key={step.id}>
                {step.title} — {step.status}{" "}
                {step.status !== "done" ? (
                  <button type="button" disabled={busy} onClick={() => void act({ action: "step-update", stepId: step.id, status: "done" }, ph("Krok oznaczony jako wykonany."))}>
                    {ph("Wykonane")}
                  </button>
                ) : null}
              </li>
            ))}
          </ol>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void act({ action: "deadline-add", caseId: selected.id, title: deadlineTitle, dueDate: deadlineDate, kind: deadlineKind }, ph("Termin dodany."));
              setDeadlineTitle("");
            }}
          >
            <h3>{ph("Dodaj termin")}</h3>
            <label>{ph("Nazwa terminu")}<input required value={deadlineTitle} onChange={(e) => setDeadlineTitle(e.target.value)} /></label>
            <label>{ph("Data")}<input required type="date" value={deadlineDate} onChange={(e) => setDeadlineDate(e.target.value)} /></label>
            <label>
              {ph("Rodzaj terminu")}
              <select value={deadlineKind} onChange={(e) => setDeadlineKind(e.target.value)}>
                {Object.entries(DEADLINE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{label()}</option>
                ))}
              </select>
            </label>
            <button type="submit" disabled={busy}>{ph("Dodaj termin")}</button>
          </form>
          <h3>{ph("Historia decyzji")}</h3>
          <ul>
            {events.map((event) => (
              <li key={event.id}>{String(event.created_at).slice(0, 16)} — {event.title}{event.detail ? `: ${event.detail}` : ""}</li>
            ))}
          </ul>
          <p><Link href="/mailbox">{ph("Przygotuj pismo w skrzynce korespondencji")}</Link></p>
        </section>
      ) : null}
    </main>
  );
}

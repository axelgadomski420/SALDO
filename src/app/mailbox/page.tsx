"use client";

import { ph } from "@/app/i18n-client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface Message {
  id: string; case_number: string | null; direction: string; channel: string;
  sender: string | null; recipient: string | null; subject: string; body: string;
  status: string; external_id: string | null; evidence_note: string | null;
  created_at: string;
}
interface Operation {
  id: string; recipient: string; channel: string; status: string;
  external_id: string | null; confirmation: string | null; error: string | null;
  document_hash: string | null; created_at: string;
}
interface CaseOption { id: string; number: string; title: string }

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

export default function MailboxPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [operations, setOperations] = useState<Operation[]>([]);
  const [channels, setChannels] = useState<Record<string, string>>({});
  const [cases, setCases] = useState<CaseOption[]>([]);
  const [caseId, setCaseId] = useState("");
  const [channel, setChannel] = useState("email");
  const [recipient, setRecipient] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sender, setSender] = useState("");
  const [incomingSubject, setIncomingSubject] = useState("");
  const [evidence, setEvidence] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string) => {
    const [mailbox, caseData] = await Promise.all([
      fetchJson<{ messages: Message[]; operations: Operation[]; channels: Record<string, string> }>(
        `/api/mailbox?organizationId=${orgId}`,
      ),
      fetchJson<{ cases: CaseOption[] }>(`/api/cases?organizationId=${orgId}`),
    ]);
    setMessages(mailbox.messages);
    setOperations(mailbox.operations);
    setChannels(mailbox.channels);
    setCases(caseData.cases);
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

  async function act(payload: Record<string, unknown>, success: string) {
    setBusy(true);
    setError(null);
    try {
      const result = await fetchJson<{ operation?: Operation }>("/api/mailbox", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...payload }),
      });
      setNotice(
        result.operation?.error
          ? `${success} ${result.operation.error}`
          : success,
      );
      await load(organizationId);
    } catch (err) {
      setError(err instanceof Error ? err.message : ph("Żądanie nie powiodło się."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/cases">{ph("Moje sprawy")}</Link>
          <Link href="/documents">{ph("Dokumenty")}</Link>
        </nav>
      </header>
      <section className="hero">
        <p className="eyebrow">{ph("SALDO MAILBOX")}</p>
        <h1>{ph("Skrzynka korespondencji")}</h1>
        <p className="lede">
          {ph("Każde pismo ma adresata, kanał, hash dokumentu i rejestr wysyłki. E-mail wysyłamy przez SMTP. e-Doręczenia i Poczta Polska wymagają umowy integracyjnej — do tego czasu SALDO przygotowuje pismo i wskazuje oficjalną ścieżkę, nigdy nie udaje nadania.")}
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
              void load(event.target.value).catch((err: Error) => setError(err.message));
            }}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>{org.legalName} ({org.kind})</option>
            ))}
          </select>
        </label>
        <ul>
          <li>{ph("E-mail (SMTP)")}: {channels.email ?? ""}</li>
          <li>{ph("e-Doręczenia")}: {channels.eDelivery ?? ""}</li>
          <li>{ph("Poczta Polska")}: {channels.post ?? ""}</li>
          <li>{ph("Nadanie ręczne z dowodem")}: {channels.manual ?? ""}</li>
        </ul>
      </section>

      <section className="panel" aria-labelledby="draft-heading">
        <h2 id="draft-heading">{ph("Przygotuj pismo")}</h2>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void act(
              { action: "draft", caseId: caseId || null, channel, recipient, subject, body },
              ph("Pismo przygotowane i zapisane w rejestrze wysyłki."),
            );
          }}
        >
          <label>
            {ph("Sprawa")}
            <select value={caseId} onChange={(e) => setCaseId(e.target.value)}>
              <option value="">{ph("Bez powiązania ze sprawą")}</option>
              {cases.map((row) => (
                <option key={row.id} value={row.id}>{row.number} — {row.title}</option>
              ))}
            </select>
          </label>
          <label>
            {ph("Kanał wysyłki")}
            <select value={channel} onChange={(e) => setChannel(e.target.value)}>
              <option value="email">{ph("E-mail (SMTP)")}</option>
              <option value="e-delivery">{ph("e-Doręczenia (wymaga umowy)")}</option>
              <option value="post">{ph("Poczta Polska (wymaga umowy)")}</option>
              <option value="manual">{ph("Nadanie ręczne z dowodem")}</option>
            </select>
          </label>
          <label>{ph("Adresat")}<input required value={recipient} onChange={(e) => setRecipient(e.target.value)} /></label>
          <label>{ph("Temat")}<input required value={subject} onChange={(e) => setSubject(e.target.value)} /></label>
          <label>{ph("Treść pisma")}<textarea required rows={10} value={body} onChange={(e) => setBody(e.target.value)} /></label>
          <button type="submit" disabled={busy || !organizationId}>{ph("Zapisz przygotowane pismo")}</button>
        </form>
      </section>

      <section className="panel" aria-labelledby="incoming-heading">
        <h2 id="incoming-heading">{ph("Zarejestruj pismo przychodzące")}</h2>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void act(
              { action: "incoming", caseId: caseId || null, channel: "manual", sender, subject: incomingSubject },
              ph("Pismo przychodzące zarejestrowane."),
            );
            setSender("");
            setIncomingSubject("");
          }}
        >
          <label>{ph("Nadawca")}<input required value={sender} onChange={(e) => setSender(e.target.value)} /></label>
          <label>{ph("Temat")}<input required value={incomingSubject} onChange={(e) => setIncomingSubject(e.target.value)} /></label>
          <button type="submit" disabled={busy || !organizationId}>{ph("Zarejestruj pismo")}</button>
        </form>
      </section>

      <section className="panel" aria-labelledby="messages-heading">
        <h2 id="messages-heading">{ph("Korespondencja")}</h2>
        {messages.length === 0 ? <p>{ph("Brak korespondencji.")}</p> : (
          <ul>
            {messages.map((message) => (
              <li key={message.id}>
                <strong>{message.subject}</strong> · {message.direction} · {message.channel} · {message.status}
                {message.case_number ? <> · {message.case_number}</> : null}
                <br />
                {message.direction === "out" ? message.recipient : message.sender}
                {message.external_id ? <> · {message.external_id}</> : null}
                {message.evidence_note ? <><br />{message.evidence_note}</> : null}
                {message.direction === "out" && message.status === "prepared" ? (
                  <>
                    <br />
                    {message.channel === "manual" ? (
                      <input
                        aria-label={ph("Dowód nadania")}
                        placeholder={ph("np. przesyłka polecona nr …, nadano 2026-12-14")}
                        value={evidence[message.id] ?? ""}
                        onChange={(e) => setEvidence({ ...evidence, [message.id]: e.target.value })}
                      />
                    ) : null}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void act(
                        { action: "dispatch", messageId: message.id, manualEvidenceNote: evidence[message.id] ?? null },
                        ph("Operacja wysyłki zapisana w rejestrze."),
                      )}
                    >
                      {message.channel === "email" ? ph("Wyślij e-mailem") : ph("Wykonaj operację wysyłki")}
                    </button>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel" aria-labelledby="registry-heading">
        <h2 id="registry-heading">{ph("Rejestr operacji wysyłki")}</h2>
        {operations.length === 0 ? <p>{ph("Brak operacji wysyłki.")}</p> : (
          <ul>
            {operations.map((operation) => (
              <li key={operation.id}>
                {String(operation.created_at).slice(0, 16)} · {operation.channel} · {operation.status} · {operation.recipient}
                {operation.external_id ? <> · {operation.external_id}</> : null}
                {operation.confirmation ? <><br />{operation.confirmation}</> : null}
                {operation.error ? <><br />{operation.error}</> : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

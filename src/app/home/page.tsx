"use client";

import { ph, type UiPhraseKey } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";
import LumenLine from "@/app/LumenLine";
import Skeleton from "@/app/Skeleton";
import { CHAT_QUICK_COMMANDS } from "@/domain/chat";
import { moduleAccentForHref } from "@/domain/identity";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";

/**
 * Ekran Spokój + okno rozmowy (PROGRAM PRODUKCYJNY, migracja 0059).
 *
 * Po zalogowaniu: linia LUMEN, DOKŁADNIE JEDNA najważniejsza rzecz
 * na dziś (pierwsza pozycja briefu dnia z Centrum dowodzenia) i okno
 * rozmowy sterujące aplikacją przez mózg CORE. Cała reszta aplikacji
 * jest pod jednym wejściem „Więcej” — nic nie usunięto.
 *
 * Kontrakt okna: wysyłka wyłącznie jawnym przyciskiem albo Enterem;
 * podczas pisania system niczego nie wysyła i nie przerywa. Przy
 * wiadomości widać, co system z poleceniem zrobił (status zadania
 * mózgu, powstała propozycja) — rozmowa jest kontrolowalna.
 */

interface FocusItem {
  kind: string; ruleRank: number; titlePl: string; detailPl: string;
  amountMinor: number | null; date: string | null; href: string;
  sourcePl: string;
}
interface ChatModeInfo {
  mode: string; reason?: string; message?: string;
}
interface Calm {
  organization: { id: string; kind: string; legalName: string; profile: string };
  role: string | null;
  focus: FocusItem | null;
  approvalsTotal: number;
  mode: ChatModeInfo;
}
interface ChatMessage {
  id: string; role: string; kind: string; body: string;
  payload: {
    brainStatus?: string | null; proposalId?: string | null;
    proposalStatus?: string | null; query?: string; mode?: string;
  };
  brainTaskId: string | null;
  createdAt: string;
}
interface ChatData {
  calm: Calm;
  chat: {
    conversations: { id: string; title: string }[];
    activeConversationId: string | null;
    messages: ChatMessage[];
  };
}

/** Wejście „Więcej”: cała istniejąca nawigacja, nic nie usunięto. */
function moreLinks(): readonly { href: string; label: string }[] {
  return [
    { href: "/command", label: ph("Centrum dowodzenia") },
    { href: "/cases", label: ph("Moje sprawy") },
    { href: "/invoices", label: ph("Faktury") },
    { href: "/documents", label: ph("Dokumenty") },
    { href: "/banking", label: ph("Bankowość") },
    { href: "/accounting", label: ph("Księgowość") },
    { href: "/taxes", label: ph("Podatki") },
    { href: "/future", label: ph("Future") },
    { href: "/collections", label: ph("Windykacja i przypomnienia") },
    { href: "/core-brain", label: ph("Mózg CORE") },
    { href: "/team", label: ph("Zespół SALDO") },
    { href: "/lifecycle", label: ph("Cykl życia firmy") },
    { href: "/notifications", label: ph("Centrum powiadomień") },
    { href: "/billing", label: ph("Rozliczenia") },
    { href: "/settings/members", label: ph("Członkowie i ustawienia") },
    { href: "/help", label: ph("Pomoc i instrukcja obsługi") },
  ];
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

export default function HomePage() {
  const [organizationId, setOrganizationId] = useState("");
  const [organizations, setOrganizations] = useState<{ id: string; legalName: string }[]>([]);
  const [data, setData] = useState<ChatData | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noOrgs, setNoOrgs] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async (orgId: string) => {
    const result = await fetchJson<ChatData>(
      `/api/chat?organizationId=${encodeURIComponent(orgId)}`,
    );
    setData(result);
    setMessages(result.chat.messages);
    setConversationId(result.chat.activeConversationId);
  }, []);

  useEffect(() => {
    fetchJson<{ organizations: { id: string; legalName: string }[] }>("/api/organizations")
      .then(async (result) => {
        setOrganizations(result.organizations);
        const first = result.organizations[0];
        if (first) {
          setOrganizationId(first.id);
          await load(first.id);
        } else {
          setNoOrgs(true);
        }
      })
      .catch((e: Error) => setError(e.message));
  }, [load]);

  useEffect(() => {
    const node = listRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages, sending]);

  async function send(text: string) {
    const trimmed = text.trim();
    if (!trimmed || !organizationId || sending) return;
    setSending(true);
    setError(null);
    try {
      const result = await fetchJson<{
        conversationId: string;
        userMessage: ChatMessage;
        assistantMessage: ChatMessage;
      }>("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          organizationId,
          conversationId,
          text: trimmed,
        }),
      });
      setConversationId(result.conversationId);
      setMessages((prev) => [...prev, result.userMessage, result.assistantMessage]);
      setDraft("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  }

  const calm = data?.calm;

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Spokój")}>
          <a href="/command">{ph("Centrum dowodzenia")}</a>
          <a href="/help">{ph("Pomoc i instrukcja obsługi")}</a>
        </nav>
      </header>

      {error ? <p role="alert">{error}</p> : null}

      {noOrgs ? (
        <section className="panel">
          <h1>{ph("Nie masz jeszcze organizacji.")}</h1>
          <LumenLine variant="signature" />
          <p>
            <a href="/onboarding">{ph("Dodaj firmę lub organizację")}</a>
            {ph(", aby zobaczyć swoją linię płynności i centrum dowodzenia.")}
          </p>
        </section>
      ) : !data ? (
        <section className="panel">
          <Skeleton rows={5} label={ph("Wczytywanie ekranu Spokój…")} />
        </section>
      ) : calm ? (
        <>
          <section className="panel">
            <p className="eyebrow">{ph("Spokój")}</p>
            <h1>{calm.organization.legalName}</h1>
            <HelpLink taskId="chat-control" />
            {organizations.length > 1 ? (
              <label className="field">
                <span>{ph("Aktywny profil")}</span>
                <select
                  value={organizationId}
                  onChange={async (e) => {
                    setOrganizationId(e.target.value);
                    setData(null);
                    await load(e.target.value);
                  }}
                >
                  {organizations.map((org) => (
                    <option key={org.id} value={org.id}>
                      {org.legalName}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <LumenLine organizationId={organizationId} />
          </section>

          <section className="panel day-brief" aria-labelledby="focus-heading">
            <h2 id="focus-heading">{ph("Najważniejsze dziś")}</h2>
            {calm.focus ? (
              <p className="focus-title">
                <a href={calm.focus.href}>{calm.focus.titlePl}</a>
                <br />
                <small className="row-meta">
                  {calm.focus.detailPl} · {ph("Źródło")}: {calm.focus.sourcePl}
                </small>
              </p>
            ) : (
              <p>
                {ph("Dziś wszystko pod kontrolą: brak terminów ustawowych, oczekujących akceptacji, ryzyka płynności i przeterminowanych należności.")}
              </p>
            )}
            {calm.approvalsTotal > 0 ? (
              <p>
                <a href="/command">
                  {ph("Kolejka akceptacji")}: {calm.approvalsTotal}
                </a>
              </p>
            ) : null}
          </section>

          <section className="panel" aria-labelledby="chat-heading">
            <h2 id="chat-heading">{ph("Rozmowa z SALDO")}</h2>
            <p role="status">
              {calm.mode.mode === "core"
                ? ph("Mózg CORE połączony: zapytania odpowiadają z danych SALDO, a polecenia akcji trafiają do mózgu jako zadania i wracają jako propozycje do akceptacji.")
                : calm.mode.message ?? ph("Tryb lokalny: zapytania odpowiadają z danych SALDO; polecenia akcji są niedostępne.")}
            </p>
            <div
              className="chat-log"
              ref={listRef}
              aria-live="polite"
              aria-label={ph("Historia rozmowy")}
            >
              {messages.length === 0 ? (
                <p>{ph("Brak wiadomości. Zadaj pytanie albo wydaj polecenie — np. „co czeka na akceptację?”.")}</p>
              ) : (
                messages.map((message) => (
                  <article
                    key={message.id}
                    className={message.role === "user" ? "chat-msg chat-msg-user" : "chat-msg"}
                  >
                    <p style={{ whiteSpace: "pre-line" }}>{message.body}</p>
                    {message.brainTaskId ? (
                      <p className="row-meta">
                        {ph("Zadanie mózgu")}: {message.payload.brainStatus ?? "—"}
                        {message.payload.proposalId ? (
                          <>
                            {" · "}
                            <a href="/command">
                              {ph("Propozycja w kolejce akceptacji")}
                              {message.payload.proposalStatus
                                ? ` (${message.payload.proposalStatus})`
                                : ""}
                            </a>
                          </>
                        ) : null}
                      </p>
                    ) : null}
                  </article>
                ))
              )}
              {sending ? <p role="status">{ph("SALDO odpowiada…")}</p> : null}
            </div>
            <div className="chat-quick">
              {CHAT_QUICK_COMMANDS.map((command) => (
                <button
                  key={command.id}
                  type="button"
                  className="button-secondary button-sm"
                  disabled={sending}
                  onClick={() => void send(command.text)}
                >
                  {ph(command.labelPl as UiPhraseKey)}
                </button>
              ))}
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void send(draft);
              }}
            >
              <label className="field">
                <span>{ph("Wiadomość do SALDO")}</span>
                <textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={ph("Np. pokaż zaległości albo: wystaw fakturę dla klienta za usługę")}
                  rows={3}
                />
              </label>
              <button
                className="button"
                type="submit"
                disabled={sending || draft.trim().length < 2}
              >
                {ph("Wyślij")}
              </button>
            </form>
          </section>

          <section className="panel">
            <details>
              <summary>{ph("Więcej — cała aplikacja")}</summary>
              <ul className="list-rows">
                {moreLinks().map((link) => {
                  const moduleAccent = moduleAccentForHref(link.href);
                  return (
                    <li key={link.href}>
                      <a href={link.href}>
                        {moduleAccent ? (
                          <span
                            className="module-dot"
                            aria-hidden="true"
                            style={
                              {
                                "--mod": moduleAccent.accentLight,
                                "--mod-dark": moduleAccent.accentDark,
                              } as CSSProperties
                            }
                          />
                        ) : null}
                        {link.label}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </details>
          </section>
        </>
      ) : null}
    </main>
  );
}

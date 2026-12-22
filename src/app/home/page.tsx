"use client";

import { ph, type UiPhraseKey } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";
import LumenLine from "@/app/LumenLine";
import Skeleton from "@/app/Skeleton";
import { CHAT_QUICK_COMMANDS } from "@/domain/chat";
import { moduleAccentForHref } from "@/domain/identity";
import {
  freshnessNotes,
  parseStoredScroll,
  streamHomeStorageKey,
  type HealthReportLike,
} from "@/domain/streamHome";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";

/**
 * Powierzchnia rozmowy (PRZEBUDOWA POWIERZCHNI, 2026-12-16).
 *
 * Ekran główny SALDO to jeden strumień rozmowy z mózgiem CORE —
 * wzór Muse: wąska kolumna strumienia, w niej kolejno nagłówek
 * kontekstu z linią LUMEN, karta decyzji dnia, karty szybkich
 * funkcji (faktury, terminy, podatki, płatności) i wątek rozmowy;
 * composer jest przypięty u dołu ekranu. Nie ma siatki modułów ani
 * stosu pudełek: cała reszta aplikacji żyje w nawigacji głównej
 * (AppNav: pięć kierunków, szukajka, menu „Więcej").
 *
 * Kontrakt okna bez zmian: wysyłka wyłącznie jawnym przyciskiem
 * albo Enterem; podczas pisania system niczego nie wysyła i nie
 * przerywa. Przy wiadomości widać, co system z poleceniem zrobił
 * (status zadania mózgu, powstała propozycja) — rozmowa jest
 * kontrolowalna. Dane i API bez zmian (/api/chat, migracja 0059).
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

/** Karty szybkich funkcji w strumieniu: najczęstsza praca SALDO. */
function streamActions(): readonly { href: string; label: string; hint: string }[] {
  return [
    {
      href: "/invoices",
      label: ph("Faktury"),
      hint: ph("Wystawiaj, wysyłaj i śledź płatności faktur."),
    },
    {
      href: "/command",
      label: ph("Terminy i akceptacje"),
      hint: ph("Brief dnia, terminy i kolejka decyzji w Centrum dowodzenia."),
    },
    {
      href: "/taxes",
      label: ph("Podatki"),
      hint: ph("Deklaracje, JPK i rozliczenia okresów."),
    },
    {
      href: "/banking",
      label: ph("Płatności"),
      hint: ph("Konta, wyciągi i linia płynności."),
    },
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
  const [freshNotes, setFreshNotes] = useState<string[]>([]);
  const endRef = useRef<HTMLDivElement | null>(null);
  const restoredForRef = useRef<string | null>(null);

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

  // Pasek świeżości: prawdziwy status komponentów z /api/health
  // (zalogowany dostaje pełny raport). Brak odpowiedzi = brak paska —
  // ekran niczego nie zgaduje o stanie usług.
  useEffect(() => {
    let cancelled = false;
    fetchJson<HealthReportLike>("/api/health")
      .then((report) => {
        if (!cancelled) setFreshNotes(freshnessNotes(report));
      })
      .catch(() => {
        if (!cancelled) setFreshNotes([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // „Powrót do miejsca" (wzór Purre R2): szkic i pozycja strumienia
  // w sessionStorage, osobno per organizacja; odtworzenie raz po
  // załadowaniu danych tej organizacji.
  useEffect(() => {
    if (!data || !organizationId || restoredForRef.current === organizationId) {
      return;
    }
    restoredForRef.current = organizationId;
    try {
      const storedDraft = sessionStorage.getItem(
        streamHomeStorageKey(organizationId, "draft"),
      );
      if (storedDraft) setDraft(storedDraft);
      const storedScroll = parseStoredScroll(
        sessionStorage.getItem(streamHomeStorageKey(organizationId, "scroll")),
      );
      if (storedScroll !== null) {
        requestAnimationFrame(() => {
          window.scrollTo({ top: storedScroll });
        });
      }
    } catch {
      // sessionStorage niedostępny (tryb prywatny) — ekran działa bez tego.
    }
  }, [data, organizationId]);

  useEffect(() => {
    if (!organizationId) return;
    try {
      sessionStorage.setItem(
        streamHomeStorageKey(organizationId, "draft"),
        draft,
      );
    } catch {
      // Jak wyżej: brak zapisu nie jest błędem ekranu.
    }
  }, [draft, organizationId]);

  useEffect(() => {
    if (!organizationId) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        try {
          sessionStorage.setItem(
            streamHomeStorageKey(organizationId, "scroll"),
            String(Math.floor(window.scrollY)),
          );
        } catch {
          // Ignorowane jak wyżej.
        }
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
    };
  }, [organizationId]);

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
      requestAnimationFrame(() => {
        endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  }

  const calm = data?.calm;

  return (
    <main id="main" tabIndex={-1} className="shell shell-stream">
      {error ? <p role="alert" className="stream-alert">{error}</p> : null}

      {noOrgs ? (
        <section className="stream-card">
          <h1>{ph("Nie masz jeszcze organizacji.")}</h1>
          <LumenLine variant="signature" />
          <p>
            <a href="/onboarding">{ph("Dodaj firmę lub organizację")}</a>
            {ph(", aby zobaczyć swoją linię płynności i centrum dowodzenia.")}
          </p>
        </section>
      ) : !data ? (
        <section className="stream-card">
          <Skeleton rows={5} label={ph("Wczytywanie ekranu Spokój…")} />
        </section>
      ) : calm ? (
        <>
          <div className="stream">
            <header className="stream-head">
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
            </header>

            {freshNotes.length > 0 ? (
              <section className="stream-freshness" aria-labelledby="freshness-heading">
                <h2 id="freshness-heading" className="stream-label">
                  {ph("Świeżość danych")}
                </h2>
                {freshNotes.map((note) => (
                  <p key={note} role="status">
                    {ph(note as UiPhraseKey)}{" "}
                    <a href="/status">{ph("Status")}</a>
                  </p>
                ))}
              </section>
            ) : null}

            <section className="stream-card stream-decision" aria-labelledby="focus-heading">
              <h2 id="focus-heading" className="stream-label">
                {ph("Najważniejsze dziś")}
              </h2>
              {calm.focus ? (
                <p className="focus-title decision-conclusion">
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
                <p className="stream-decision-action">
                  <span className="lumen-seal" role="img" aria-label={ph("Decyzja czeka")}>
                    ✓
                  </span>{" "}
                  <a href="/command">
                    {ph("Kolejka akceptacji")}: {calm.approvalsTotal}
                  </a>
                </p>
              ) : null}
            </section>

            <section className="stream-actions" aria-label={ph("Szybkie funkcje")}>
              {streamActions().map((action) => {
                const accent = moduleAccentForHref(action.href);
                return (
                  <a key={action.href} href={action.href} className="stream-action">
                    {accent ? (
                      <span
                        className="module-dot"
                        aria-hidden="true"
                        style={
                          {
                            "--mod": accent.accentLight,
                            "--mod-dark": accent.accentDark,
                          } as CSSProperties
                        }
                      />
                    ) : null}
                    <span className="stream-action-body">
                      <span className="stream-action-label">{action.label}</span>
                      <span className="stream-action-hint">{action.hint}</span>
                    </span>
                    <span className="stream-action-arrow" aria-hidden="true">→</span>
                  </a>
                );
              })}
            </section>

            <section className="stream-thread" aria-labelledby="chat-heading">
              <h2 id="chat-heading" className="stream-label">
                {ph("Rozmowa z SALDO")}
              </h2>
              <p role="status" className="stream-mode">
                {calm.mode.mode === "core"
                  ? ph("Mózg CORE połączony: zapytania odpowiadają z danych SALDO, a polecenia akcji trafiają do mózgu jako zadania i wracają jako propozycje do akceptacji.")
                  : calm.mode.message ?? ph("Tryb lokalny: zapytania odpowiadają z danych SALDO; polecenia akcji są niedostępne.")}
              </p>
              <div aria-live="polite" aria-label={ph("Historia rozmowy")}>
                {messages.length === 0 ? (
                  <p className="stream-empty">
                    {ph("Brak wiadomości. Zadaj pytanie albo wydaj polecenie — np. „co czeka na akceptację?”.")}
                  </p>
                ) : (
                  messages.map((message) => (
                    <article
                      key={message.id}
                      className={
                        message.role === "user"
                          ? "stream-msg stream-msg-user"
                          : "stream-msg"
                      }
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
                <div ref={endRef} />
              </div>
            </section>
          </div>

          <div className="composer-dock">
            <div className="chat-quick composer-quick">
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
              className="composer-form"
              onSubmit={(event) => {
                event.preventDefault();
                void send(draft);
              }}
            >
              <label className="visually-hidden" htmlFor="stream-composer">
                {ph("Wiadomość do SALDO")}
              </label>
              <textarea
                id="stream-composer"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={ph("Np. pokaż zaległości albo: wystaw fakturę dla klienta za usługę")}
                rows={2}
              />
              <button
                className="button composer-send"
                type="submit"
                disabled={sending || draft.trim().length < 2}
              >
                {ph("Wyślij")}
              </button>
            </form>
          </div>
        </>
      ) : null}
    </main>
  );
}

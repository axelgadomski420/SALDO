"use client";

import { ph } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";
import Skeleton from "@/app/Skeleton";
import { useCallback, useEffect, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface ChannelStatus { channel: string; status: string }
interface NotificationRow {
  id: string; priority: string; category: string; title: string;
  body: string; href: string | null; status: string;
  suppressedReason: string | null; channels: ChannelStatus[];
  createdAt: string; readAt: string | null;
}
interface Preferences {
  inApp: boolean; email: boolean; push: boolean; sms: boolean;
  quietFromHour: number; quietToHour: number; cooldownMinutes: number;
  minPriority: string; digestEnabled: boolean; digestHour: number;
  breakQuietCategories: string[]; smsStatus: string;
}
interface DigestRow {
  id: string; digestDate: string; itemCount: number;
  items: { title: string; priority: string; category: string }[];
  channels: ChannelStatus[]; createdAt: string;
}
interface EscalationPolicy {
  enabled: boolean; statutoryHours: number; pcafeWaitHours: number;
  securityEnabled: boolean; maxAttempts: number;
  callQuietFromHour: number; callQuietToHour: number;
}
interface EscalationEvent {
  id: string; triggerKind: string; subjectRef: string; status: string;
  voiceStatus: string; detail: { reasonPl?: string; voiceLabelPl?: string };
  attempts: number; createdAt: string;
}
interface CenterData {
  notifications: NotificationRow[];
  preferences: Preferences;
  digests: DigestRow[];
  escalation: {
    policy: EscalationPolicy;
    events: EscalationEvent[];
    voice: { code: string; labelPl: string };
  };
}

const CATEGORIES = [
  "statutory_deadline",
  "approval",
  "security",
  "finding",
  "digest",
  "general",
] as const;

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}

function categoryLabel(category: string): string {
  switch (category) {
    case "statutory_deadline": return ph("Termin ustawowy");
    case "approval": return ph("Zatwierdzenia");
    case "security": return ph("Bezpieczeństwo");
    case "finding": return ph("Ustalenia agentów");
    case "digest": return ph("Podsumowanie");
    default: return ph("Ogólne");
  }
}

export default function NotificationsPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [data, setData] = useState<CenterData | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string) => {
    setData(await fetchJson<CenterData>(`/api/notifications?organizationId=${orgId}`));
  }, []);

  useEffect(() => {
    fetchJson<{ organizations: Organization[] }>("/api/organizations")
      .then(async (result) => {
        setOrganizations(result.organizations);
        const first = result.organizations[0];
        if (first) {
          setOrganizationId(first.id);
          await load(first.id);
        }
      })
      .catch((e: Error) => setError(e.message));
  }, [load]);

  const post = useCallback(
    async (body: Record<string, unknown>) => {
      return fetchJson<Record<string, unknown>>("/api/notifications", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
    },
    [organizationId],
  );

  async function act(body: Record<string, unknown>, okMessage: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await post(body);
      setNotice(okMessage);
      await load(organizationId);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function savePreferences(patch: Partial<Preferences>) {
    if (!data) return;
    const next = { ...data.preferences, ...patch };
    setData({ ...data, preferences: next });
    await act(
      { action: "preferences", ...next },
      ph("Zapisano preferencje powiadomień."),
    );
  }

  async function savePolicy(patch: Partial<EscalationPolicy>) {
    if (!data) return;
    const next = { ...data.escalation.policy, ...patch };
    setData({
      ...data,
      escalation: { ...data.escalation, policy: next },
    });
    await act(
      { action: "escalation-policy", ...next },
      ph("Zapisano politykę eskalacji."),
    );
  }

  const prefs = data?.preferences;
  const policy = data?.escalation.policy;

  return (
    <main id="main" className="page-stack">
      <header>
        <h1>{ph("Centrum powiadomień")}</h1>
        <p>
          {ph("Alerty z regułami „nie przeszkadzać”: godziny ciszy, kategorie przebijające ciszę i jedno podsumowanie dzienne zamiast seryjnych alertów. Eskalacja alertów krytycznych raportuje prawdziwy status kanału głosowego — SALDO nigdy nie udaje połączenia.")}
        </p>
        <HelpLink taskId="notification-center" />
      </header>

      {error ? <p role="alert" className="error">{error}</p> : null}
      {notice ? <p role="status" className="notice">{notice}</p> : null}

      <section aria-label={ph("Wybór organizacji")}>
        <div className="field">
          <label htmlFor="notif-org">{ph("Organizacja")}</label>
          <select
            id="notif-org"
            value={organizationId}
            onChange={(e) => {
              setOrganizationId(e.target.value);
              setData(null);
              void load(e.target.value).catch((err: Error) => setError(err.message));
            }}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>{org.legalName}</option>
            ))}
          </select>
        </div>
        <button
          type="button"
          className="btn"
          disabled={busy || !organizationId}
          onClick={() => void act({ action: "refresh" }, ph("Odświeżono powiadomienia z bieżących sygnałów."))}
        >
          {ph("Odśwież powiadomienia")}
        </button>
      </section>

      {!data ? (
        <Skeleton rows={6} />
      ) : (
        <>
          <section aria-label={ph("Powiadomienia")}>
            <h2>{ph("Powiadomienia")}</h2>
            {data.notifications.length === 0 ? (
              <p>{ph("Brak powiadomień. Odśwież, aby SALDO sprawdziło bieżące terminy, ustalenia i kolejkę zatwierdzeń.")}</p>
            ) : (
              <ul className="list-rows">
                {data.notifications.map((item) => (
                  <li key={item.id}>
                    <strong>{item.title}</strong>
                    <br />
                    <span>
                      {categoryLabel(item.category)}
                      {" · "}
                      {item.priority}
                      {" · "}
                      {item.createdAt.slice(0, 10)}
                      {item.status === "suppressed"
                        ? ` · ${ph("wstrzymane")}: ${item.suppressedReason ?? ""}`
                        : ""}
                    </span>
                    {item.body ? <p>{item.body}</p> : null}
                    {item.channels.length > 0 ? (
                      <p>
                        {item.channels.map((c) => `${c.channel}: ${c.status}`).join(" · ")}
                      </p>
                    ) : null}
                    {item.status === "unread" ? (
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        onClick={() => void act({ action: "read", id: item.id }, ph("Oznaczono jako przeczytane."))}
                      >
                        {ph("Oznacz jako przeczytane")}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {prefs ? (
            <section aria-label={ph("Reguły nie przeszkadzać")}>
              <h2>{ph("Reguły „nie przeszkadzać”")}</h2>
              <div className="field">
                <label>
                  <input
                    type="checkbox"
                    checked={prefs.inApp}
                    onChange={(e) => void savePreferences({ inApp: e.target.checked })}
                  />
                  {" "}
                  {ph("Powiadomienia w aplikacji")}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={prefs.email}
                    onChange={(e) => void savePreferences({ email: e.target.checked })}
                  />
                  {" "}
                  {ph("E-mail")}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={prefs.push}
                    onChange={(e) => void savePreferences({ push: e.target.checked })}
                  />
                  {" "}
                  {ph("Push")}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={prefs.sms}
                    onChange={(e) => void savePreferences({ sms: e.target.checked })}
                  />
                  {" "}
                  {ph("SMS")}
                </label>
              </div>
              <div className="field">
                <label htmlFor="quiet-from">{ph("Cisza od godziny")}</label>
                <input
                  id="quiet-from"
                  type="number"
                  min={0}
                  max={23}
                  value={prefs.quietFromHour}
                  onChange={(e) => void savePreferences({ quietFromHour: Number(e.target.value) })}
                />
                <label htmlFor="quiet-to">{ph("Cisza do godziny")}</label>
                <input
                  id="quiet-to"
                  type="number"
                  min={0}
                  max={23}
                  value={prefs.quietToHour}
                  onChange={(e) => void savePreferences({ quietToHour: Number(e.target.value) })}
                />
              </div>
              <fieldset className="field">
                <legend>{ph("Kategorie przebijające ciszę")}</legend>
                {CATEGORIES.map((category) => (
                  <label key={category}>
                    <input
                      type="checkbox"
                      checked={prefs.breakQuietCategories.includes(category)}
                      onChange={(e) => {
                        const next = e.target.checked
                          ? [...prefs.breakQuietCategories, category]
                          : prefs.breakQuietCategories.filter((c) => c !== category);
                        void savePreferences({ breakQuietCategories: next });
                      }}
                    />
                    {" "}
                    {categoryLabel(category)}
                  </label>
                ))}
              </fieldset>
              <div className="field">
                <label>
                  <input
                    type="checkbox"
                    checked={prefs.digestEnabled}
                    onChange={(e) => void savePreferences({ digestEnabled: e.target.checked })}
                  />
                  {" "}
                  {ph("Podsumowanie dzienne zamiast seryjnych alertów")}
                </label>
                <label htmlFor="digest-hour">{ph("Godzina podsumowania")}</label>
                <input
                  id="digest-hour"
                  type="number"
                  min={0}
                  max={23}
                  value={prefs.digestHour}
                  onChange={(e) => void savePreferences({ digestHour: Number(e.target.value) })}
                />
              </div>
              <p>
                {ph("Przy włączonym podsumowaniu alerty niekrytyczne trafiają w aplikacji od razu, a kanały zewnętrzne (e-mail, push, SMS) dostają jedno podsumowanie dziennie. Alerty krytyczne i kategorie przebijające ciszę idą natychmiast, jak dotąd.")}
              </p>
            </section>
          ) : null}

          <section aria-label={ph("Podsumowania dzienne")}>
            <h2>{ph("Podsumowania dzienne")}</h2>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void act({ action: "build-digest" }, ph("Zbudowano podsumowanie dnia z istniejących powiadomień."))}
            >
              {ph("Zbuduj podsumowanie teraz")}
            </button>
            {data.digests.length === 0 ? (
              <p>{ph("Brak podsumowań. Podsumowanie buduje się z powiadomień, które już istnieją — niczego nie wymyśla.")}</p>
            ) : (
              <ul className="list-rows">
                {data.digests.map((digest) => (
                  <li key={digest.id}>
                    <strong>{digest.digestDate}</strong>
                    {" · "}
                    {ph("Pozycji: {0}", digest.itemCount)}
                    {digest.items.slice(0, 3).map((item) => (
                      <span key={item.title}>
                        <br />
                        {item.title}
                      </span>
                    ))}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {policy ? (
            <section aria-label={ph("Eskalacja alertów krytycznych")}>
              <h2>{ph("Eskalacja alertów krytycznych")}</h2>
              <p role="status">
                <strong>{data.escalation.voice.labelPl}</strong>
              </p>
              <p>
                {ph("Gdy termin ustawowy jest bliżej niż próg, akceptacja PCAFE czeka dłużej niż próg albo wystąpi zdarzenie bezpieczeństwa, SALDO eskaluje alert. Połączenie głosowe przez CORE zadziała dopiero, gdy mostek głosowy CORE będzie aktywny; do tego czasu eskalacja wysyła powiadomienie krytyczne (push/SMS) i zapisuje prawdziwy status. Połączenie tylko informuje i zbiera decyzję — nie wykonuje akcji.")}
              </p>
              <div className="field">
                <label>
                  <input
                    type="checkbox"
                    checked={policy.enabled}
                    onChange={(e) => void savePolicy({ enabled: e.target.checked })}
                  />
                  {" "}
                  {ph("Eskalacja włączona")}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={policy.securityEnabled}
                    onChange={(e) => void savePolicy({ securityEnabled: e.target.checked })}
                  />
                  {" "}
                  {ph("Eskaluj zdarzenia bezpieczeństwa")}
                </label>
              </div>
              <div className="field">
                <label htmlFor="esc-statutory">{ph("Termin ustawowy: eskaluj, gdy bliżej niż (godziny)")}</label>
                <input
                  id="esc-statutory"
                  type="number"
                  min={1}
                  max={168}
                  value={policy.statutoryHours}
                  onChange={(e) => void savePolicy({ statutoryHours: Number(e.target.value) })}
                />
                <label htmlFor="esc-pcafe">{ph("Akceptacja PCAFE: eskaluj po oczekiwaniu (godziny)")}</label>
                <input
                  id="esc-pcafe"
                  type="number"
                  min={1}
                  max={720}
                  value={policy.pcafeWaitHours}
                  onChange={(e) => void savePolicy({ pcafeWaitHours: Number(e.target.value) })}
                />
                <label htmlFor="esc-attempts">{ph("Maksymalna liczba prób dziennie")}</label>
                <input
                  id="esc-attempts"
                  type="number"
                  min={1}
                  max={10}
                  value={policy.maxAttempts}
                  onChange={(e) => void savePolicy({ maxAttempts: Number(e.target.value) })}
                />
                <label htmlFor="esc-quiet-from">{ph("Cisza nocna połączeń od godziny")}</label>
                <input
                  id="esc-quiet-from"
                  type="number"
                  min={0}
                  max={23}
                  value={policy.callQuietFromHour}
                  onChange={(e) => void savePolicy({ callQuietFromHour: Number(e.target.value) })}
                />
                <label htmlFor="esc-quiet-to">{ph("Cisza nocna połączeń do godziny")}</label>
                <input
                  id="esc-quiet-to"
                  type="number"
                  min={0}
                  max={23}
                  value={policy.callQuietToHour}
                  onChange={(e) => void savePolicy({ callQuietToHour: Number(e.target.value) })}
                />
              </div>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void act({ action: "evaluate-escalations" }, ph("Oceniono wyzwalacze eskalacji dla tej organizacji."))}
              >
                {ph("Oceń wyzwalacze teraz")}
              </button>
              {data.escalation.events.length === 0 ? (
                <p>{ph("Brak zdarzeń eskalacji. Zdarzenie powstaje tylko, gdy prawdziwy wyzwalacz spełni warunek polityki.")}</p>
              ) : (
                <ul className="list-rows">
                  {data.escalation.events.map((event) => (
                    <li key={event.id}>
                      <strong>{event.subjectRef}</strong>
                      <br />
                      <span>
                        {event.triggerKind}
                        {" · "}
                        {event.status}
                        {" · "}
                        {ph("Kanał głosowy: {0}", event.voiceStatus)}
                        {" · "}
                        {ph("Próba: {0}", event.attempts)}
                        {" · "}
                        {event.createdAt.slice(0, 10)}
                      </span>
                      {event.detail.reasonPl ? <p>{event.detail.reasonPl}</p> : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}
        </>
      )}
    </main>
  );
}

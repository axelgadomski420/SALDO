"use client";

import { ph } from "@/app/i18n-client";
import AiBadge from "@/app/AiBadge";
import HelpLink from "@/app/HelpLink";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

interface Organization {
  id: string;
  legalName: string;
  role: string;
}

interface BriefingItem {
  text: string;
  severity?: "info" | "warning" | "critical";
}

interface BriefingRecord {
  id: string;
  date: string;
  timezone: string;
  status: string;
  headline: string;
  content: {
    headline: string;
    sections: { id: string; title: string; items: BriefingItem[] }[];
    aiSummary?: { text: string; verified: false };
  };
  deliveryChannel: string;
  deliveryError: string | null;
  generatedAt: string;
  deliveredAt: string | null;
}

interface Settings {
  enabled: boolean;
  localTime: string;
  timezone: string;
  channels: string[];
  smtpConfigured: boolean;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

const SEVERITY_MARK: Record<string, string> = {
  critical: "🔴 ",
  warning: "🟠 ",
  info: "",
};

export default function BriefingPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [today, setToday] = useState<BriefingRecord | null>(null);
  const [history, setHistory] = useState<BriefingRecord[]>([]);
  const [selected, setSelected] = useState<BriefingRecord | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [explainWithAi, setExplainWithAi] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const query = `organizationId=${encodeURIComponent(orgId)}`;
    const [todayData, historyData, settingsData] = await Promise.all([
      fetchJson<{ briefing: BriefingRecord | null }>(
        `/api/briefing/today?${query}`,
      ),
      fetchJson<{ briefings: BriefingRecord[] }>(`/api/briefing?${query}`),
      fetchJson<{ settings: Settings }>(`/api/briefing/settings?${query}`),
    ]);
    setToday(todayData.briefing);
    setHistory(historyData.briefings);
    setSettings(settingsData.settings);
    setSelected(todayData.briefing ?? historyData.briefings[0] ?? null);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const data = await fetchJson<{ organizations: Organization[] }>(
          "/api/organizations",
        );
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        const orgId = orgs[0]?.id ?? "";
        setOrganizationId(orgId);
        if (orgId) await load(orgId);
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : ph("Brak połączenia z serwerem SALDO."),
        );
      }
    })();
  }, [load]);

  async function generate(force: boolean) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const data = await fetchJson<{ briefing: BriefingRecord; created: boolean }>(
        "/api/briefing/generate",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ organizationId, force, explainWithAi }),
        },
      );
      setNotice(
        data.created
          ? ph("Briefing wygenerowany.")
          : ph("Dzisiejszy briefing już istnieje — pokazuję zapisany (regeneracja wymaga wymuszenia)."),
      );
      await load(organizationId);
      setSelected(data.briefing);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : ph("Generowanie nie powiodło się."),
      );
    } finally {
      setBusy(false);
    }
  }

  async function saveSettings(next: Settings) {
    setError(null);
    setNotice(null);
    try {
      const data = await fetchJson<{ settings: Settings }>(
        "/api/briefing/settings",
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ organizationId, ...next }),
        },
      );
      setSettings(data.settings);
      setNotice(ph("Ustawienia briefingu zapisane."));
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : ph("Zapis ustawień nie powiódł się."),
      );
    }
  }

  const shown = selected;

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/future">Future</Link>
          <Link href="/agents">{ph("Agenci")}</Link>
          <Link href="/taxes">{ph("Podatki")}</Link>
          <Link href="/documents">{ph("Dokumenty")}</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">{ph("Autonomous Daily Briefing · Etap II")}</p>
        <h1>{ph("Co się zmieniło, co może się wydarzyć.")}</h1>
      <HelpLink taskId="briefing-notifications" />
        <p className="lede">
          {ph("Codzienny raport generowany deterministycznie z Digital Twin, prognozy płynności, Tax Engine i ustaleń agentów. Każda liczba pochodzi z danych Twojej firmy; prognozy i kwoty podatkowe są oznaczone jako szacunki.")}</p>
      </section>

      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="form-ok">{notice}</p> : null}

      {organizations.length > 1 ? (
        <label className="field" style={{ maxWidth: 420, marginBottom: 16 }}>
          <span>{ph("Organizacja")}</span>
          <select
            value={organizationId}
            onChange={(e) => {
              setOrganizationId(e.target.value);
              void load(e.target.value);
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

      <section className="panel">
        <h2>{ph("DZISIEJSZY BRIEFING")}</h2>
        {shown ? (
          <div style={{ display: "grid", gap: 16 }}>
            <p className="status-empty" style={{ fontSize: 17 }}>
              <strong>{shown.content.headline}</strong>
            </p>
            <p className="status-empty">
              {shown.date} ({shown.timezone}{ph(") · status:")}{" "}{shown.status} {" "}{ph("· kanał:")}{" "}
              {shown.deliveryChannel}
              {shown.deliveryError
                ? ph("· błąd dostawy: {0}", shown.deliveryError)
                : ""}
            </p>
            {shown.content.aiSummary ? (
              <div>
                <h3>{ph("Podsumowanie AI (niezweryfikowane)")}</h3>
                <p className="status-empty">{shown.content.aiSummary.text}</p>
                <AiBadge />
              </div>
            ) : null}
            {shown.content.sections.map((section) => (
              <div key={section.id}>
                <h3>{section.title}</h3>
                <ul className="modules">
                  {section.items.map((item, index) => (
                    <li key={index}>
                      <div>
                        <span>
                          {item.severity ? SEVERITY_MARK[item.severity] : ""}
                          {item.text}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        ) : (
          <p className="status-empty">
            {ph("Brak briefingu na dziś. Wygeneruj go teraz albo poczekaj na harmonogram (godzina i strefa w ustawieniach poniżej; zewnętrzny harmonogram wywołuje endpoint cron — szczegóły w dokumentacji).")}</p>
        )}
        <div
          style={{
            display: "flex",
            gap: 16,
            alignItems: "center",
            marginTop: 20,
            flexWrap: "wrap",
          }}
        >
          <button
            className="button"
            onClick={() => void generate(false)}
            disabled={busy || !organizationId}
          >
            {busy ? ph("Generuję…") : ph("Generuj teraz")}
          </button>
          {today ? (
            <button
              className="button"
              onClick={() => void generate(true)}
              disabled={busy || !organizationId}
            >
              {ph("Regeneruj (nadpisz dzisiejszy)")}</button>
          ) : null}
          <label
            style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}
          >
            <input
              type="checkbox"
              checked={explainWithAi}
              onChange={(e) => setExplainWithAi(e.target.checked)}
            />
            {ph("Podsumowanie AI (tylko agregaty, niezweryfikowane)")}</label>
        </div>
      </section>

      {settings ? (
        <section className="panel">
          <h2>{ph("USTAWIENIA")}</h2>
          <div style={{ display: "grid", gap: 14, maxWidth: 520 }}>
            <label
              style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}
            >
              <input
                type="checkbox"
                checked={settings.enabled}
                onChange={(e) =>
                  setSettings({ ...settings, enabled: e.target.checked })
                }
              />
              {ph("Briefing włączony (harmonogram cron)")}</label>
            <label className="field">
              <span>{ph("Godzina lokalna (HH:MM)")}</span>
              <input
                value={settings.localTime}
                onChange={(e) =>
                  setSettings({ ...settings, localTime: e.target.value })
                }
                placeholder="07:00"
              />
            </label>
            <label className="field">
              <span>{ph("Strefa czasowa (IANA)")}</span>
              <input
                value={settings.timezone}
                onChange={(e) =>
                  setSettings({ ...settings, timezone: e.target.value })
                }
                placeholder="Europe/Warsaw"
              />
            </label>
            <label
              style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}
            >
              <input
                type="checkbox"
                checked={settings.channels.includes("email")}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    channels: e.target.checked
                      ? ["in_app", "email"]
                      : ["in_app"],
                  })
                }
              />
              {ph("Dostawa email do właścicieli/adminów")}{settings.smtpConfigured
                ? ph("(SMTP skonfigurowane)")
                : ph("(SMTP nieskonfigurowane na serwerze — email nie wyjdzie, briefing i tak powstanie w aplikacji)")}
            </label>
            <button
              className="button"
              onClick={() => void saveSettings(settings)}
              disabled={!organizationId}
            >
              {ph("Zapisz ustawienia")}</button>
          </div>
        </section>
      ) : null}

      <section className="panel">
        <h2>{ph("HISTORIA (")}{history.length})</h2>
        {history.length === 0 ? (
          <p className="status-empty">{ph("Brak wcześniejszych briefingów.")}</p>
        ) : (
          <ul className="modules">
            {history.map((briefing) => (
              <li key={briefing.id}>
                <div>
                  <strong>{briefing.date}</strong>
                  <span>{briefing.headline}</span>
                </div>
                <button
                  className="button"
                  onClick={() => setSelected(briefing)}
                >
                  {ph("Pokaż")}</button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

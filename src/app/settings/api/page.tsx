"use client";

import { ph, currentPhraseLocale } from "@/app/i18n-client";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";

interface Organization { id: string; legalName: string; role: string }
interface ApiKey {
  id: string; name: string; prefix: string; scopes: string[];
  ipAllowlist: string[]; expiresAt: string | null; revokedAt: string | null;
  lastUsedAt: string | null; createdAt: string;
}
interface Webhook { id: string; url: string; events: string[]; enabled: boolean; createdAt: string }
interface Delivery {
  id: string; event_type: string; status: string; attempts: number;
  last_status_code: number | null; last_error: string | null;
  created_at: string; url: string;
}
interface State {
  keys: ApiKey[]; webhooks: Webhook[]; deliveries: Delivery[];
  scopes: string[]; webhookEvents: string[];
}

async function api(path: string, init?: RequestInit) {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) throw new Error(String(body.error ?? response.status));
  return body;
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleString(currentPhraseLocale(), { timeZone: "Europe/Warsaw" });
}

export default function ApiSettingsPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [keyName, setKeyName] = useState("");
  const [keyCode, setKeyCode] = useState("");
  const [keyScopes, setKeyScopes] = useState<string[]>(["twin:read"]);
  const [keyIps, setKeyIps] = useState("");
  const [keyExpiry, setKeyExpiry] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookEvents, setWebhookEvents] = useState<string[]>(["document.created"]);

  const load = useCallback(async (orgId: string) => {
    const loaded = (await api(
      `/api/settings/api?organizationId=${encodeURIComponent(orgId)}`,
    )) as unknown as State;
    setState(loaded);
  }, []);

  useEffect(() => {
    api("/api/organizations")
      .then((body) => {
        const orgs = (body.organizations as Organization[]) ?? [];
        const manageable = orgs.filter((o) => o.role === "owner" || o.role === "admin");
        setOrganizations(manageable);
        if (manageable.length > 0) setOrganizationId(manageable[0].id);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    if (organizationId) load(organizationId).catch((e: Error) => setError(e.message));
  }, [organizationId, load]);

  const toggle = (list: string[], value: string, set: (v: string[]) => void) =>
    set(list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

  async function createKey(event: FormEvent) {
    event.preventDefault();
    setError(null); setNotice(null); setSecret(null);
    try {
      const body = await api("/api/settings/api/keys", {
        method: "POST",
        body: JSON.stringify({
          organizationId, name: keyName, scopes: keyScopes, code: keyCode,
          ipAllowlist: keyIps.split(",").map((v) => v.trim()).filter(Boolean),
          expiresAt: keyExpiry || null,
        }),
      });
      setSecret(String(body.secret));
      setNotice(ph("Klucz API utworzony. Sekret pokazuje się tylko raz."));
      setKeyCode("");
      await load(organizationId);
    } catch (e) { setError((e as Error).message); }
  }

  async function revokeKey(id: string) {
    try {
      await api(`/api/settings/api/keys/${id}?organizationId=${encodeURIComponent(organizationId)}`, { method: "DELETE" });
      setNotice(ph("Klucz API odwołany — działa natychmiast."));
      await load(organizationId);
    } catch (e) { setError((e as Error).message); }
  }

  async function createWebhook(event: FormEvent) {
    event.preventDefault();
    setError(null); setNotice(null); setSecret(null);
    try {
      const body = await api("/api/settings/api/webhooks", {
        method: "POST",
        body: JSON.stringify({ organizationId, url: webhookUrl, events: webhookEvents }),
      });
      setSecret(String(body.secret));
      setNotice(ph("Webhook utworzony. Sekret podpisu pokazuje się tylko raz."));
      await load(organizationId);
    } catch (e) { setError((e as Error).message); }
  }

  async function pingWebhook(id: string) {
    try {
      await api(`/api/settings/api/webhooks/${id}/ping`, {
        method: "POST", body: JSON.stringify({ organizationId }),
      });
      setNotice(ph("Wysłano testowy ping webhooka."));
      await load(organizationId);
    } catch (e) { setError((e as Error).message); }
  }

  async function deleteWebhook(id: string) {
    try {
      await api(`/api/settings/api/webhooks/${id}?organizationId=${encodeURIComponent(organizationId)}`, { method: "DELETE" });
      setNotice(ph("Webhook usunięty."));
      await load(organizationId);
    } catch (e) { setError((e as Error).message); }
  }

  return (
    <main id="main" tabIndex={-1} className="page">
      <p><Link href="/">{ph("← Pulpit")}</Link></p>
      <h1>{ph("API publiczne i webhooki")}</h1>
      <p>
        {ph("Klucze API z zakresami do integracji zewnętrznych oraz podpisane webhooki zdarzeń. Obszary wrażliwe (kadry i płace, billing, autonomia) są niedostępne dla kluczy API.")}{" "}
        <Link href="/developers">{ph("Dokumentacja dla programistów")}</Link>
        {" · "}
        <a href="/api/openapi.json">{ph("OpenAPI 3.1")}</a>
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice">{notice}</p>}
      {secret && (
        <p className="notice">
          <strong>{ph("Sekret (pokażemy go tylko raz):")}</strong>{" "}
          <code>{secret}</code>
        </p>
      )}
      {organizations.length === 0 ? (
        <p>{ph("Klucze API może zarządzać tylko właściciel albo administrator organizacji.")}</p>
      ) : (
        <>
          <label>
            {ph("Organizacja")}{" "}
            <select value={organizationId} onChange={(e) => setOrganizationId(e.target.value)}>
              {organizations.map((org) => (
                <option key={org.id} value={org.id}>{org.legalName} ({org.role})</option>
              ))}
            </select>
          </label>

          <section>
            <h2>{ph("Klucze API")}</h2>
            <form onSubmit={createKey}>
              <label>{ph("Nazwa klucza")} <input value={keyName} onChange={(e) => setKeyName(e.target.value)} required /></label>
              <fieldset>
                <legend>{ph("Zakresy (scopes)")}</legend>
                {(state?.scopes ?? []).map((scope) => (
                  <label key={scope}>
                    <input type="checkbox" checked={keyScopes.includes(scope)}
                      onChange={() => toggle(keyScopes, scope, setKeyScopes)} /> {scope}
                  </label>
                ))}
              </fieldset>
              <label>{ph("Dozwolone adresy IP (opcjonalnie, po przecinku)")}
                <input value={keyIps} onChange={(e) => setKeyIps(e.target.value)} placeholder="203.0.113.10" /></label>
              <label>{ph("Wygaśnięcie (opcjonalnie)")}
                <input type="date" value={keyExpiry} onChange={(e) => setKeyExpiry(e.target.value)} /></label>
              <label>{ph("Kod MFA (wymagany)")}
                <input value={keyCode} onChange={(e) => setKeyCode(e.target.value)} inputMode="numeric" required /></label>
              <button type="submit">{ph("Utwórz klucz API")}</button>
            </form>
            <ul>
              {(state?.keys ?? []).map((key) => (
                <li key={key.id}>
                  <strong>{key.name}</strong> <code>saldo_live_{key.prefix}_…</code>{" "}
                  {key.scopes.join(", ")}
                  {key.revokedAt ? ` · ${ph("odwołany")}` : ""}
                  {key.expiresAt ? ` · ${ph("wygasa")} ${formatDate(key.expiresAt)}` : ""}
                  {key.lastUsedAt ? ` · ${ph("ostatnie użycie")} ${formatDate(key.lastUsedAt)}` : ""}
                  {!key.revokedAt && (
                    <button type="button" onClick={() => revokeKey(key.id)}>{ph("Odwołaj")}</button>
                  )}
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h2>{ph("Webhooki wychodzące")}</h2>
            <form onSubmit={createWebhook}>
              <label>{ph("Adres URL (https)")}
                <input value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)}
                  placeholder={ph("https://example.com/webhook")} required /></label>
              <fieldset>
                <legend>{ph("Zdarzenia")}</legend>
                {(state?.webhookEvents ?? []).map((eventName) => (
                  <label key={eventName}>
                    <input type="checkbox" checked={webhookEvents.includes(eventName)}
                      onChange={() => toggle(webhookEvents, eventName, setWebhookEvents)} /> {eventName}
                  </label>
                ))}
              </fieldset>
              <button type="submit">{ph("Dodaj webhook")}</button>
            </form>
            <ul>
              {(state?.webhooks ?? []).map((webhook) => (
                <li key={webhook.id}>
                  <code>{webhook.url}</code> {webhook.events.join(", ")}
                  <button type="button" onClick={() => pingWebhook(webhook.id)}>{ph("Test ping")}</button>
                  <button type="button" onClick={() => deleteWebhook(webhook.id)}>{ph("Usuń")}</button>
                </li>
              ))}
            </ul>
            <h3>{ph("Log dostaw")}</h3>
            <ul>
              {(state?.deliveries ?? []).map((delivery) => (
                <li key={delivery.id}>
                  {formatDate(delivery.created_at)} · {delivery.event_type} · {delivery.status}
                  {` · ${ph("prób")}: ${delivery.attempts}`}
                  {delivery.last_status_code ? ` · HTTP ${delivery.last_status_code}` : ""}
                  {delivery.last_error ? ` · ${delivery.last_error}` : ""}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </main>
  );
}

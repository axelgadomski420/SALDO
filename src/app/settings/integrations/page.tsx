"use client";

import { ph } from "@/app/i18n-client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface ProviderStatus {
  provider: string;
  status: string;
  configured: boolean;
  missing: string[];
  fixture: boolean;
  notePl: string;
}
interface Envelope {
  id: string; contractId: string; contractTitle: string;
  providerDocumentId: string | null; level: string; status: string;
  signers: { name: string; email: string; phoneMasked: string | null }[];
  costMinor: number; currency: string; evidenceId: string | null;
  error: string | null; createdAt: string | null;
}
interface SmsMessage {
  id: string; msisdnMasked: string; content: string; variant: string;
  segments: number; costMinor: number; status: string;
  providerMessageId: string | null; error: string | null;
  createdAt: string | null;
}
interface SignSmsData {
  fixture: boolean;
  autosignly: ProviderStatus;
  justsend: ProviderStatus & { variant: string; monthlyLimit: number };
  consent: {
    consented: boolean; phoneMasked: string | null;
    consentedAt: string | null; revokedAt: string | null;
  };
  envelopes: Envelope[];
  smsMessages: SmsMessage[];
  costs: {
    monthSignCostMinor: number; monthSmsCostMinor: number;
    monthSmsSent: number; smsMonthlyLimit: number;
  };
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

function zl(minor: number): string {
  return (minor / 100).toFixed(2);
}

export default function IntegrationsSettingsPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [data, setData] = useState<SignSmsData | null>(null);
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string) => {
    setData(await fetchJson<SignSmsData>(
      `/api/sign-sms?organizationId=${encodeURIComponent(orgId)}`,
    ));
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const result = await fetchJson<{ organizations: Organization[] }>(
          "/api/organizations",
        );
        const orgs = result.organizations ?? [];
        setOrganizations(orgs);
        const orgId = orgs[0]?.id ?? "";
        setOrganizationId(orgId);
        if (orgId) await load(orgId);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : ph("Brak połączenia z serwerem SALDO."));
      }
    })();
  }, [load]);

  async function act(body: Record<string, unknown>, done: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      await fetchJson("/api/sign-sms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      setNotice(done);
      await load(organizationId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Żądanie nie powiodło się."));
    } finally { setBusy(false); }
  }

  async function testConnection() {
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await fetchJson<{
        autosignly: { status: string };
        justsend: { status: string };
      }>("/api/sign-sms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, action: "test-connection" }),
      });
      setNotice(ph(
        "Test połączenia zakończony: AutoSignly {0}, JustSend {1}.",
        result.autosignly.status, result.justsend.status,
      ));
      await load(organizationId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Żądanie nie powiodło się."));
    } finally { setBusy(false); }
  }

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ textDecoration: "none", color: "inherit" }}>SALDO</Link>
        <nav className="nav-links" aria-label={ph("Integracje: podpis i SMS")}>
          <Link href="/settings/security">{ph("Bezpieczeństwo")}</Link>
          <Link href="/settings/privacy">{ph("Prywatność i dane")}</Link>
          <Link href="/contracts">{ph("Umowy")}</Link>
          <Link href="/">{ph("Pulpit")}</Link>
        </nav>
      </header>

      <section className="panel">
        <h1>{ph("Integracje: podpis i SMS")}</h1>
        <p>
          {ph("AutoSignly (SALDO SIGN) podpisuje umowy, JustSend wysyła SMS-y powiadomień za Twoją zgodą. Bez kluczy właściciela w środowisku serwera integracje są jawnie nieskonfigurowane i nic nie jest wysyłane.")}
        </p>
        <p>
          {ph("Poziom SES z weryfikacją SMS nie jest zaawansowanym podpisem elektronicznym eIDAS (AES) bez pisemnego potwierdzenia dostawcy.")}
        </p>
        <p>
          {ph("Anulowanie i przypomnienie koperty odbywa się w panelu AutoSignly — API dostawcy nie ma takich endpointów.")}
        </p>
        <label>
          {ph("Organizacja")}
          <select
            value={organizationId}
            onChange={(event) => {
              setOrganizationId(event.target.value);
              void load(event.target.value).catch((caught) =>
                setError(caught instanceof Error ? caught.message : String(caught)),
              );
            }}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>{org.legalName}</option>
            ))}
          </select>
        </label>
        {error ? <p role="alert">{error}</p> : null}
        {notice ? <p role="status">{notice}</p> : null}
      </section>

      {data ? (
        <>
          <section className="panel">
            <h2>{ph("Status dostawców")}</h2>
            <ul>
              <li>
                AutoSignly: {data.autosignly.configured
                  ? ph("skonfigurowane")
                  : ph("nieskonfigurowane")}
                {data.autosignly.missing.length > 0
                  ? ` · ${ph("Brakujące zmienne środowiskowe: {0}", data.autosignly.missing.join(", "))}`
                  : ""}
                <br />{data.autosignly.notePl}
              </li>
              <li>
                JustSend: {data.justsend.configured
                  ? ph("skonfigurowane")
                  : ph("nieskonfigurowane")}
                {data.justsend.missing.length > 0
                  ? ` · ${ph("Brakujące zmienne środowiskowe: {0}", data.justsend.missing.join(", "))}`
                  : ""}
                <br />{data.justsend.notePl}
                <br />
                {ph("Wariant SMS: {0}, limit miesięczny: {1}.",
                  data.justsend.variant, String(data.justsend.monthlyLimit))}
              </li>
            </ul>
            <button type="button" disabled={busy} onClick={() => void testConnection()}>
              {ph("Testuj połączenie")}
            </button>
            <p>
              {ph("Koszty w bieżącym miesiącu (netto)")}
              {": "}
              {ph("Podpisy: {0} zł netto. SMS: {1} zł netto, wysłano {2} z limitu {3}.",
                zl(data.costs.monthSignCostMinor), zl(data.costs.monthSmsCostMinor),
                String(data.costs.monthSmsSent), String(data.costs.smsMonthlyLimit))}
            </p>
          </section>

          <section className="panel">
            <h2>{ph("Zgoda na SMS")}</h2>
            <p>
              {ph("SMS-y powiadomień wysyłamy tylko na numer, na który wyrazisz zgodę. Numer przechowujemy szyfrowany i pokazujemy wyłącznie maskę.")}
            </p>
            {data.consent.consented ? (
              <p>
                {ph("Aktualna zgoda: {0} (od {1}).",
                  data.consent.phoneMasked ?? "",
                  (data.consent.consentedAt ?? "").slice(0, 10))}
              </p>
            ) : (
              <p>{ph("Brak aktywnej zgody na SMS.")}</p>
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void act(
                  { action: "sms-consent", phone },
                  ph("Zapisano zgodę na SMS."),
                );
                setPhone("");
              }}
            >
              <label>
                {ph("Numer telefonu komórkowego")}
                <input
                  required
                  inputMode="tel"
                  autoComplete="tel"
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                />
              </label>
              <button type="submit" disabled={busy}>
                {ph("Wyrażam zgodę na SMS-y powiadomień SALDO")}
              </button>
            </form>
            {data.consent.consented ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void act(
                  { action: "sms-revoke" },
                  ph("Cofnięto zgodę na SMS. Kolejne powiadomienia SMS nie będą wysyłane."),
                )}
              >
                {ph("Cofnij zgodę")}
              </button>
            ) : null}
          </section>

          <section className="panel">
            <h2>{ph("Koperty podpisowe")}</h2>
            {data.envelopes.length === 0 ? (
              <p>{ph("Brak kopert. Wyślij umowę do podpisu z rejestru umów.")}</p>
            ) : (
              <ul>
                {data.envelopes.map((envelope) => (
                  <li key={envelope.id}>
                    {envelope.contractTitle} · {envelope.level} · {envelope.status}
                    {envelope.providerDocumentId
                      ? ` · ${envelope.providerDocumentId}` : ""}
                    {` · ${zl(envelope.costMinor)} ${envelope.currency}`}
                    {envelope.evidenceId ? ` · ${envelope.evidenceId}` : ""}
                    {envelope.error ? ` · ${envelope.error}` : ""}
                    <br />
                    {envelope.signers
                      .map((s) => `${s.name} <${s.email}>${s.phoneMasked ? ` ${s.phoneMasked}` : ""}`)
                      .join("; ")}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel">
            <h2>{ph("Historia SMS")}</h2>
            {data.smsMessages.length === 0 ? (
              <p>{ph("Brak wiadomości SMS.")}</p>
            ) : (
              <ul>
                {data.smsMessages.map((message) => (
                  <li key={message.id}>
                    {(message.createdAt ?? "").slice(0, 16).replace("T", " ")}
                    {` · ${message.msisdnMasked} · ${message.variant} · ${message.status}`}
                    {` · ${ph("segmentów: {0}", String(message.segments))}`}
                    {` · ${zl(message.costMinor)} PLN`}
                    <br />{message.content}
                    {message.error ? <><br />{message.error}</> : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </main>
  );
}

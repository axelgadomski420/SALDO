"use client";

import { ph } from "@/app/i18n-client";
import { useCallback, useEffect, useState } from "react";
import { formatMoney } from "@/domain/money";

interface Organization { id: string; legalName: string; kind: string }
interface Connection {
  id: string; platform: string; name: string; shopUrl: string | null;
  status: string; hasCredentials: boolean; lastSyncAt: string | null;
  lastError: string | null; webhookPath: string;
}
interface ShopOrder {
  id: string; platform: string; externalId: string;
  externalNumber: string | null; status: string; buyerName: string | null;
  buyerTaxId: string | null; shippingCountry: string | null;
  currency: string; totalGrossMinor: number; commissionMinor: number;
  refundedMinor: number; invoiceId: string | null;
  automationStatus: string; automationError: string | null;
}
interface Settings {
  b2cDocumentMode: string; autoInvoice: boolean; autoWz: boolean;
  ksefViaMandate: boolean; ossRegistered: boolean;
  ossThresholdPlnMinor: number; priorYearWstoNetPlnMinor: number;
}
interface OssRow {
  country: string; treatment: string; quarter: string; currency: string;
  rateBps: number; netPlnMinor: number; vatPlnMinor: number; records: number;
}
interface Oss {
  yearToDateWstoNetPlnMinor: number; thresholdPlnMinor: number;
  rows: OssRow[];
  viuDo: { quarter: string; dueDate: string; vatPlnMinor: number; netPlnMinor: number }[];
}
interface SyncRow {
  id: string; platform: string; sku: string; quantityMilli: number;
  status: string; attempts: number; lastError: string | null;
}
interface SyncEvent {
  id: string; direction: string; eventType: string;
  externalId: string | null; status: string; error: string | null;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}
const money = (minor: number, currency: string = "PLN") =>
  formatMoney({
    minor,
    currency: (["PLN", "EUR", "USD"].includes(currency) ? currency : "PLN") as
      | "PLN" | "EUR" | "USD",
  });

export default function EcommercePage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [connections, setConnections] = useState<Connection[]>([]);
  const [orders, setOrders] = useState<ShopOrder[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [oss, setOss] = useState<Oss | null>(null);
  const [stockSync, setStockSync] = useState<SyncRow[]>([]);
  const [events, setEvents] = useState<SyncEvent[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [connectionForm, setConnectionForm] = useState({
    platform: "woocommerce", name: "", shopUrl: "", credentials: "",
  });
  const [importForm, setImportForm] = useState({ connectionId: "", payload: "" });

  const load = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const data = await fetchJson<{
      connections: Connection[]; orders: ShopOrder[]; settings: Settings;
      oss: Oss; stockSync: SyncRow[]; events: SyncEvent[];
    }>(`/api/ecommerce?organizationId=${orgId}`);
    setConnections(data.connections ?? []);
    setOrders(data.orders ?? []);
    setSettings(data.settings ?? null);
    setOss(data.oss ?? null);
    setStockSync(data.stockSync ?? []);
    setEvents(data.events ?? []);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const data = await fetchJson<{ organizations: Organization[] }>("/api/organizations");
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        if (orgs[0]) { setOrganizationId(orgs[0].id); await load(orgs[0].id); }
      } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    })();
  }, [load]);

  const act = async (body: Record<string, unknown>, success: string) => {
    setError(""); setNotice("");
    try {
      const data = await fetchJson<Record<string, unknown>>("/api/ecommerce", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      setNotice(success);
      await load(organizationId);
      return data;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      await load(organizationId).catch(() => undefined);
      return null;
    }
  };

  return (
    <main id="main" tabIndex={-1}>
      <h1>{ph("E-commerce i OSS")}</h1>
      <p>
        {ph("Zamówienia z Allegro, Shopify i WooCommerce: faktura B2B/B2C, WZ i koszt własny z magazynu, prowizje platformy, rozliczenie wypłat oraz ewidencja OSS/WSTO do deklaracji VIU-DO. Bez poświadczeń połączenie jest jawnie nieskonfigurowane — SALDO nie udaje synchronizacji.")}
      </p>
      <label>
        {ph("Organizacja")}
        <select
          value={organizationId}
          onChange={(e) => { setOrganizationId(e.target.value); void load(e.target.value); }}
        >
          {organizations.map((org) => (
            <option key={org.id} value={org.id}>{org.legalName}</option>
          ))}
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
      {notice && <p>{notice}</p>}

      <h2>{ph("Połączenia sklepów")}</h2>
      {connections.length === 0 && (
        <p>{ph("Brak połączeń. Dodaj sklep Allegro, Shopify albo WooCommerce; poświadczenia zapiszemy wyłącznie zaszyfrowane.")}</p>
      )}
      <table>
        <thead>
          <tr>
            <th>{ph("Platforma")}</th><th>{ph("Nazwa")}</th><th>{ph("Status")}</th>
            <th>{ph("Ostatnia synchronizacja")}</th><th>{ph("Webhook")}</th><th />
          </tr>
        </thead>
        <tbody>
          {connections.map((connection) => (
            <tr key={connection.id}>
              <td>{connection.platform}</td>
              <td>{connection.name}</td>
              <td>
                {connection.status === "not_configured"
                  ? ph("nieskonfigurowane (brak poświadczeń)")
                  : connection.status}
                {connection.lastError ? ` — ${connection.lastError}` : ""}
              </td>
              <td>{connection.lastSyncAt ?? "—"}</td>
              <td><code>{connection.webhookPath}</code></td>
              <td>
                <button
                  onClick={() => void act(
                    { action: "poll", connectionId: connection.id },
                    ph("Zamówienia pobrane z platformy."),
                  )}
                >
                  {ph("Pobierz zamówienia")}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3>{ph("Nowe połączenie")}</h3>
      <label>
        {ph("Platforma")}
        <select
          value={connectionForm.platform}
          onChange={(e) => setConnectionForm({ ...connectionForm, platform: e.target.value })}
        >
          <option value="allegro">{ph("Allegro")}</option>
          <option value="shopify">{ph("Shopify")}</option>
          <option value="woocommerce">{ph("WooCommerce")}</option>
        </select>
      </label>
      <label>
        {ph("Nazwa")}
        <input
          value={connectionForm.name}
          onChange={(e) => setConnectionForm({ ...connectionForm, name: e.target.value })}
        />
      </label>
      <label>
        {ph("Adres sklepu (HTTPS)")}
        <input
          value={connectionForm.shopUrl}
          onChange={(e) => setConnectionForm({ ...connectionForm, shopUrl: e.target.value })}
          placeholder={ph("https://sklep.example.pl")}
        />
      </label>
      <label>
        {ph("Poświadczenia (JSON, opcjonalnie — zapis szyfrowany)")}
        <textarea
          value={connectionForm.credentials}
          onChange={(e) => setConnectionForm({ ...connectionForm, credentials: e.target.value })}
          placeholder={ph('{"consumerKey":"ck_…","consumerSecret":"cs_…","webhookSecret":"…"}')}
          rows={3}
        />
      </label>
      <button
        onClick={() => {
          let credentials: unknown = null;
          if (connectionForm.credentials.trim()) {
            try { credentials = JSON.parse(connectionForm.credentials); }
            catch { setError(ph("Poświadczenia muszą być poprawnym JSON-em.")); return; }
          }
          void act(
            {
              action: "connection-create",
              platform: connectionForm.platform,
              name: connectionForm.name,
              shopUrl: connectionForm.shopUrl || null,
              credentials,
            },
            ph("Połączenie sklepu zapisane."),
          );
        }}
      >
        {ph("Dodaj połączenie")}
      </button>

      <h2>{ph("Automatyzacja i OSS")}</h2>
      {settings && (
        <div>
          <label>
            {ph("Dokument B2C")}
            <select
              value={settings.b2cDocumentMode}
              onChange={(e) => setSettings({ ...settings, b2cDocumentMode: e.target.value })}
            >
              <option value="b2c_invoice">{ph("faktura do każdego zamówienia")}</option>
              <option value="b2c_receipt">{ph("paragon, faktura na żądanie")}</option>
            </select>
          </label>
          <label>
            <input
              type="checkbox" checked={settings.autoInvoice}
              onChange={(e) => setSettings({ ...settings, autoInvoice: e.target.checked })}
            />
            {ph("Automatyczna faktura po imporcie opłaconego zamówienia")}
          </label>
          <label>
            <input
              type="checkbox" checked={settings.autoWz}
              onChange={(e) => setSettings({ ...settings, autoWz: e.target.checked })}
            />
            {ph("Automatyczne WZ i koszt własny z magazynu")}
          </label>
          <label>
            <input
              type="checkbox" checked={settings.ksefViaMandate}
              onChange={(e) => setSettings({ ...settings, ksefViaMandate: e.target.checked })}
            />
            {ph("Wysyłka faktur do KSeF w mandacie PCAFE (osobna zgoda właściciela)")}
          </label>
          <label>
            <input
              type="checkbox" checked={settings.ossRegistered}
              onChange={(e) => setSettings({ ...settings, ossRegistered: e.target.checked })}
            />
            {ph("Zarejestrowano do OSS (VIU-R) — VAT kraju konsumenta od pierwszej sprzedaży B2C do UE")}
          </label>
          <label>
            {ph("Sprzedaż WSTO netto w roku poprzednim (zł)")}
            <input
              type="number" min="0" step="0.01"
              value={settings.priorYearWstoNetPlnMinor / 100}
              onChange={(e) => setSettings({
                ...settings,
                priorYearWstoNetPlnMinor: Math.round(Number(e.target.value || 0) * 100),
              })}
            />
          </label>
          <button
            onClick={() => void act(
              { action: "settings", ...settings },
              ph("Ustawienia e-commerce zapisane."),
            )}
          >
            {ph("Zapisz ustawienia")}
          </button>
          {oss && (
            <p>
              {ph("WSTO w bieżącym roku (netto):")} {money(oss.yearToDateWstoNetPlnMinor)}
              {" / "}{ph("próg")} {money(oss.thresholdPlnMinor)}
              {ph(" (10 000 EUR = 42 000 zł). Poniżej progu VAT polski i oznaczenie JPK WSTO_EE; powyżej — VAT kraju konsumenta w OSS i deklaracja VIU-DO.")}
            </p>
          )}
        </div>
      )}

      <h2>{ph("Zamówienia sklepów")}</h2>
      {orders.length === 0 && <p>{ph("Brak zamówień. Pobierz je z platformy, poczekaj na webhook albo zaimportuj payload testowy.")}</p>}
      <table>
        <thead>
          <tr>
            <th>{ph("Platforma")}</th><th>{ph("Numer")}</th><th>{ph("Kupujący")}</th>
            <th>{ph("Kraj dostawy")}</th><th>{ph("Status")}</th><th>{ph("Brutto")}</th>
            <th>{ph("Prowizja")}</th><th>{ph("Automatyzacja")}</th><th />
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <tr key={order.id}>
              <td>{order.platform}</td>
              <td>{order.externalNumber ?? order.externalId}</td>
              <td>{order.buyerName ?? "—"}{order.buyerTaxId ? ` (${order.buyerTaxId})` : ""}</td>
              <td>{order.shippingCountry ?? "—"}</td>
              <td>{order.status}</td>
              <td>{money(order.totalGrossMinor, order.currency)}</td>
              <td>{money(order.commissionMinor, order.currency)}</td>
              <td>
                {order.automationStatus}
                {order.automationError ? ` — ${order.automationError}` : ""}
                {order.invoiceId ? ` · ${ph("faktura wystawiona")}` : ""}
              </td>
              <td>
                <button
                  onClick={() => void act(
                    { action: "order-automate", orderId: order.id, forceInvoice: true, issueWz: true },
                    ph("Automatyzacja zamówienia wykonana."),
                  )}
                >
                  {ph("Faktura + WZ")}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3>{ph("Import payloadu zamówienia (test / ręczny)")}</h3>
      <label>
        {ph("Połączenie")}
        <select
          value={importForm.connectionId}
          onChange={(e) => setImportForm({ ...importForm, connectionId: e.target.value })}
        >
          <option value="">{ph("— wybierz połączenie —")}</option>
          {connections.map((c) => (
            <option key={c.id} value={c.id}>{c.platform} · {c.name}</option>
          ))}
        </select>
      </label>
      <label>
        {ph("Payload JSON z dokumentacji platformy")}
        <textarea
          value={importForm.payload}
          onChange={(e) => setImportForm({ ...importForm, payload: e.target.value })}
          rows={6}
        />
      </label>
      <button
        onClick={() => {
          let payload: unknown;
          try { payload = JSON.parse(importForm.payload); }
          catch { setError(ph("Payload musi być poprawnym JSON-em.")); return; }
          void act(
            { action: "order-import", connectionId: importForm.connectionId, payload },
            ph("Zamówienie zaimportowane (duplikaty są rozpoznawane)."),
          );
        }}
      >
        {ph("Importuj zamówienie")}
      </button>

      <h2>{ph("Ewidencja OSS/WSTO i dane do VIU-DO")}</h2>
      {oss && oss.rows.length === 0 && <p>{ph("Brak sprzedaży WSTO/OSS w ewidencji.")}</p>}
      {oss && oss.rows.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>{ph("Kwartał")}</th><th>{ph("Kraj")}</th><th>{ph("Rozliczenie")}</th>
              <th>{ph("Stawka")}</th><th>{ph("Netto (PLN)")}</th><th>{ph("VAT (PLN)")}</th>
              <th>{ph("Transakcji")}</th>
            </tr>
          </thead>
          <tbody>
            {oss.rows.map((row, index) => (
              <tr key={index}>
                <td>{row.quarter}</td><td>{row.country}</td>
                <td>{row.treatment === "oss" ? ph("OSS / VIU-DO") : ph("WSTO_EE (PL)")}</td>
                <td>{(row.rateBps / 100).toFixed(row.rateBps % 100 ? 1 : 0)}%</td>
                <td>{money(row.netPlnMinor)}</td>
                <td>{money(row.vatPlnMinor)}</td>
                <td>{row.records}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {oss?.viuDo.map((q) => (
        <p key={q.quarter}>
          VIU-DO {q.quarter}: {ph("netto")} {money(q.netPlnMinor)}{ph(", VAT")} {money(q.vatPlnMinor)},
          {" "}{ph("termin")} {q.dueDate}. {ph("Deklarację składasz w e-Urzędzie Skarbowym — SALDO przygotowuje dane, nie wysyła deklaracji.")}
        </p>
      ))}

      <h2>{ph("Synchronizacja stanów magazynowych")}</h2>
      <button
        onClick={() => void act(
          { action: "stock-sync-enqueue" },
          ph("Stany zakolejkowane do synchronizacji."),
        )}
      >
        {ph("Zakolejkuj stany")}
      </button>
      <button
        onClick={() => void act(
          { action: "stock-sync-process" },
          ph("Kolejka synchronizacji przetworzona."),
        )}
      >
        {ph("Wyślij stany do platform")}
      </button>
      {stockSync.length === 0 && <p>{ph("Kolejka synchronizacji jest pusta.")}</p>}
      <table>
        <thead>
          <tr><th>{ph("Platforma")}</th><th>SKU</th><th>{ph("Ilość")}</th><th>{ph("Status")}</th><th>{ph("Błąd")}</th></tr>
        </thead>
        <tbody>
          {stockSync.map((row) => (
            <tr key={row.id}>
              <td>{row.platform}</td><td>{row.sku}</td>
              <td>{row.quantityMilli / 1000}</td><td>{row.status}</td>
              <td>{row.lastError ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>{ph("Błędy i zdarzenia synchronizacji")}</h2>
      {events.length === 0 && <p>{ph("Brak zdarzeń synchronizacji.")}</p>}
      <ul>
        {events.map((event) => (
          <li key={event.id}>
            {event.direction} · {event.eventType} · {event.externalId ?? "—"} · {event.status}
            {event.error ? ` — ${event.error}` : ""}
          </li>
        ))}
      </ul>
    </main>
  );
}

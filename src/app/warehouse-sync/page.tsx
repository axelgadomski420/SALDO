"use client";

import { ph } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";
import { useCallback, useEffect, useRef, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface Connection {
  status: string; stockSource: string; inventoryId: number | null;
  lastSyncAt: string | null; lastError: string | null; hasToken: boolean;
}
interface Conflict {
  id: string; sku: string; saldoQuantityMilli: number;
  baseQuantityMilli: number; status: string; resolution: string | null;
}
interface Batch {
  id: string; preset: string; fileName: string; status: string;
  totalRows: number; validRows: number;
  report: { line: number; message: string }[];
}
interface Run {
  id: string; kind: string; status: string; fetched: number;
  created: number; duplicates: number; conflicts: number;
  detail: string | null; createdAt: string;
}
interface PreviewRow {
  line: number; sku: string; name: string;
  quantityMilli: number | null; priceNetMinor: number | null; vatRate: string;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}

const qty = (milli: number) => (milli / 1000).toLocaleString("pl-PL");

export default function WarehouseSyncPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [connection, setConnection] = useState<Connection | null>(null);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [token, setToken] = useState("");
  const [inventoryId, setInventoryId] = useState("");
  const [stockSource, setStockSource] = useState("manual");
  const [preset, setPreset] = useState("generic");
  const [preview, setPreview] = useState<{ batch: Batch; rows: PreviewRow[] } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const data = await fetchJson<{
      connection: Connection; conflicts: Conflict[]; batches: Batch[]; runs: Run[];
    }>(`/api/warehouse-sync?organizationId=${orgId}`);
    setConnection(data.connection);
    setConflicts(data.conflicts ?? []);
    setBatches(data.batches ?? []);
    setRuns(data.runs ?? []);
    setStockSource(data.connection.stockSource);
    setInventoryId(data.connection.inventoryId ? String(data.connection.inventoryId) : "");
  }, []);

  useEffect(() => {
    fetch("/api/organizations")
      .then((r) => r.json())
      .then(async (data: { organizations?: Organization[] }) => {
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        const first = orgs[0]?.id ?? "";
        setOrganizationId(first);
        await load(first);
      })
      .catch((e: Error) => setError(e.message));
  }, [load]);

  async function act(body: Record<string, unknown>, okMessage: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fetchJson("/api/warehouse-sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      setNotice(okMessage);
      await load(organizationId);
    } catch (e) {
      setError(e instanceof Error ? e.message : ph("Błąd"));
    } finally {
      setBusy(false);
    }
  }

  async function upload() {
    const file = fileRef.current?.files?.[0];
    if (!file) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const form = new FormData();
      form.set("organizationId", organizationId);
      form.set("preset", preset);
      form.set("file", file);
      const data = await fetchJson<{ batch: Batch; previewRows: PreviewRow[] }>(
        "/api/warehouse-sync",
        { method: "POST", body: form },
      );
      setPreview({ batch: data.batch, rows: data.previewRows ?? [] });
      await load(organizationId);
    } catch (e) {
      setError(e instanceof Error ? e.message : ph("Błąd"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Integracje magazynowe")}>
          <a href="/inventory">{ph("Magazyn i zaliczki")}</a>
          <a href="/ecommerce">{ph("E-commerce i OSS")}</a>
        </nav>
      </header>
      <section className="panel">
        <p className="eyebrow">{ph("SALDO WAREHOUSE SYNC")}</p>
        <h1>{ph("Integracje magazynowe")}</h1>
        <HelpLink taskId="warehouse-sync" />
        {error && <div className="form-error" role="alert">{error}</div>}
        {notice && <div className="form-ok" role="status">{notice}</div>}
        {organizations.length > 0 && (
          <label className="field">
            <span>{ph("Organizacja")}</span>
            <select
              value={organizationId}
              onChange={(e) => {
                setOrganizationId(e.target.value);
                void load(e.target.value).catch((err: Error) => setError(err.message));
              }}
            >
              {organizations.map((org) => (
                <option key={org.id} value={org.id}>{org.legalName}</option>
              ))}
            </select>
          </label>
        )}

        <h2>{ph("Połączenie Base (BaseLinker)")}</h2>
        <p>{ph("Zamówienia i faktury z Base trafiają do SALDO jako faktury sprzedaży; duplikaty są blokowane po identyfikatorze Base.")}</p>
        {connection && connection.status === "not_configured" && (
          <p role="status">{ph("Nie skonfigurowano — podaj token API Base, aby włączyć synchronizację.")}</p>
        )}
        {connection && connection.status !== "not_configured" && (
          <p role="status">
            {ph("Połączono")} · {ph("Źródło prawdy o stanach")}: {connection.stockSource}
            {connection.lastError ? ` · ${connection.lastError}` : ""}
          </p>
        )}
        <label className="field">
          <span>{ph("Token API Base")}</span>
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            autoComplete="off"
            placeholder={connection?.hasToken ? "••••••••" : ""}
          />
        </label>
        <p>{ph("Token jest przechowywany wyłącznie jako szyfrogram i nigdy nie wraca do przeglądarki.")}</p>
        <label className="field">
          <span>{ph("Inventory ID (Base)")}</span>
          <input
            type="number"
            value={inventoryId}
            onChange={(e) => setInventoryId(e.target.value)}
          />
        </label>
        <label className="field">
          <span>{ph("Źródło prawdy o stanach")}</span>
          <select value={stockSource} onChange={(e) => setStockSource(e.target.value)}>
            <option value="manual">{ph("Ręczne rozstrzyganie konfliktów")}</option>
            <option value="saldo">SALDO</option>
            <option value="base">{ph("Base")}</option>
          </select>
        </label>
        <div className="actions">
          <button
            className="button" type="button" disabled={busy}
            onClick={() => void act(
              { action: "connection-save", token: token || undefined, inventoryId: inventoryId ? Number(inventoryId) : null, stockSource },
              ph("Zapisano połączenie Base."),
            )}
          >
            {ph("Zapisz token")}
          </button>
          <button className="button" type="button" disabled={busy}
            onClick={() => void act({ action: "sync-orders" }, ph("Zsynchronizowano zamówienia Base."))}>
            {ph("Synchronizuj zamówienia")}
          </button>
          <button className="button" type="button" disabled={busy}
            onClick={() => void act({ action: "sync-invoices" }, ph("Zsynchronizowano faktury Base."))}>
            {ph("Synchronizuj faktury")}
          </button>
          <button className="button" type="button" disabled={busy}
            onClick={() => void act({ action: "sync-stock" }, ph("Zsynchronizowano stany z Base."))}>
            {ph("Synchronizuj stany")}
          </button>
        </div>

        <h2>{ph("Konflikty stanów")}</h2>
        {conflicts.filter((c) => c.status === "open").length === 0 && (
          <p>{ph("Brak otwartych konfliktów stanów.")}</p>
        )}
        <ul className="list-rows">
          {conflicts.filter((c) => c.status === "open").map((conflict) => (
            <li key={conflict.id}>
              {conflict.sku} — {ph("Stan w SALDO")}: {qty(conflict.saldoQuantityMilli)} ·{" "}
              {ph("Stan w Base")}: {qty(conflict.baseQuantityMilli)}{" "}
              <button className="button-secondary button-sm" type="button" disabled={busy}
                onClick={() => void act({ action: "conflict-resolve", conflictId: conflict.id, resolution: "saldo" }, ph("Rozstrzygnięto konflikt stanów."))}>
                {ph("Rozstrzygnij na korzyść SALDO")}
              </button>{" "}
              <button className="button-secondary button-sm" type="button" disabled={busy}
                onClick={() => void act({ action: "conflict-resolve", conflictId: conflict.id, resolution: "base" }, ph("Rozstrzygnięto konflikt stanów."))}>
                {ph("Rozstrzygnij na korzyść Base")}
              </button>
            </li>
          ))}
        </ul>

        <h2>{ph("Import pliku magazynowego")}</h2>
        <p>{ph("Plik CSV albo XLSX ze stanami i produktami (Base, Subiekt, Optima). Najpierw zobaczysz podgląd i raport błędów — zapis następuje dopiero po zastosowaniu importu.")}</p>
        <label className="field">
          <span>{ph("Preset mapowania kolumn")}</span>
          <select value={preset} onChange={(e) => setPreset(e.target.value)}>
            <option value="generic">{ph("Generic")}</option>
            <option value="base">{ph("Base")}</option>
            <option value="subiekt">{ph("Subiekt")}</option>
            <option value="optima">{ph("Comarch Optima")}</option>
          </select>
        </label>
        <label className="field">
          <span>{ph("Plik CSV albo XLSX")}</span>
          <input ref={fileRef} type="file" accept=".csv,.xlsx" />
        </label>
        <button className="button" type="button" disabled={busy} onClick={() => void upload()}>
          {ph("Wgraj i zweryfikuj plik")}
        </button>
        {preview && (
          <div>
            <p>
              {ph("Podgląd importu")}: {preview.rows.length} {ph("poprawnych wierszy")},{" "}
              {preview.batch.report.length} {ph("błędów")}
            </p>
            <ul className="list-rows">
              {preview.batch.report.map((rowError, index) => (
                <li key={index}>{rowError.line}: {rowError.message}</li>
              ))}
            </ul>
            <button
              className="button" type="button" disabled={busy}
              onClick={() => void act({ action: "import-apply", batchId: preview.batch.id }, ph("Zastosowano import magazynowy."))}
            >
              {ph("Zastosuj import")}
            </button>
          </div>
        )}

        <h2>{ph("Ostatnie synchronizacje i importy")}</h2>
        <ul className="list-rows">
          {runs.map((run) => (
            <li key={run.id}>
              {run.kind} · {run.status} · {run.created}/{run.fetched}
              {run.duplicates ? ` · dup: ${run.duplicates}` : ""}
              {run.conflicts ? ` · konflikty: ${run.conflicts}` : ""}
              {run.detail ? ` · ${run.detail}` : ""}
            </li>
          ))}
          {batches.map((batch) => (
            <li key={batch.id}>
              import {batch.preset} · {batch.fileName} · {batch.status} ·{" "}
              {batch.validRows}/{batch.totalRows}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

"use client";

import { ph } from "@/app/i18n-client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatMoney } from "@/domain/money";

interface Organization {
  id: string;
  legalName: string;
  kind: string;
}

interface Asset {
  id: string;
  inventoryNumber: string;
  name: string;
  assetKind: string;
  kstSymbol: string;
  commissionedDate: string;
  initialValueMinor: number;
  sourceEvidenceId: string | null;
  location: string | null;
  responsiblePerson: string | null;
  taxMethod: string;
  taxRateBps: number;
  oneOffRoute: string | null;
  bookMethod: string;
  bookRateBps: number;
  status: string;
  disposedDate: string | null;
  disposalProceedsMinor: number | null;
  taxAccumulatedMinor: number;
  taxNetMinor: number;
  bookAccumulatedMinor: number;
  bookNetMinor: number;
  taxSchedule?: { period: string; amountMinor: number; accumulatedMinor: number; netBookValueMinor: number }[];
  bookSchedule?: { period: string; amountMinor: number; accumulatedMinor: number; netBookValueMinor: number }[];
  events?: { id: string; kind: string; date: string; amountMinor: number | null; description: string | null }[];
}

interface KstRate {
  symbol: string;
  name: string;
  rateBps: number;
}

interface Inventory {
  id: string;
  date: string;
  status: string;
  items: number;
  checked: number;
  differences: number;
}

interface InventoryItem {
  id: string;
  assetId: string;
  state: string;
  note: string | null;
  inventoryNumber: string;
  name: string;
  location: string | null;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}

const zlToMinor = (value: string): number =>
  Math.round(Number(value.replace(",", ".")) * 100) || 0;

export default function AssetsPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [assets, setAssets] = useState<Asset[]>([]);
  const [kstRates, setKstRates] = useState<KstRate[]>([]);
  const [inventories, setInventories] = useState<Inventory[]>([]);
  const [selected, setSelected] = useState<Asset | null>(null);
  const [inventoryItems, setInventoryItems] = useState<InventoryItem[]>([]);
  const [openInventoryId, setOpenInventoryId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState({
    name: "",
    kstSymbol: "487",
    commissionedDate: new Date().toISOString().slice(0, 10),
    initialValue: "",
    documentId: "",
    taxMethod: "linear",
    taxRate: "30",
    rateJustification: "",
    location: "",
    responsiblePerson: "",
    factoryNew: false,
    passengerCar: false,
    smallTaxpayerOrStarting: false,
  });
  const [eventForm, setEventForm] = useState({
    date: new Date().toISOString().slice(0, 10),
    amount: "",
    proceeds: "",
    description: "",
  });

  const load = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const data = await fetchJson<{
      assets: Asset[];
      inventories: Inventory[];
      kstRates: KstRate[];
    }>(`/api/assets?organizationId=${orgId}`);
    setAssets(data.assets ?? []);
    setInventories(data.inventories ?? []);
    setKstRates(data.kstRates ?? []);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const data = await fetchJson<{ organizations: Organization[] }>(
          "/api/organizations",
        );
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        if (orgs[0]) {
          setOrganizationId(orgs[0].id);
          await load(orgs[0].id);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
  }, [load]);

  const act = async (body: Record<string, unknown>, success: string) => {
    setError("");
    setNotice("");
    try {
      const data = await fetchJson<Record<string, unknown>>("/api/assets", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      setNotice(success);
      await load(organizationId);
      return data;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  };

  const create = async () => {
    const rateBps = Math.round(Number(form.taxRate.replace(",", ".")) * 100);
    const common = {
      name: form.name,
      kstSymbol: form.kstSymbol,
      commissionedDate: form.commissionedDate,
      taxMethod: form.taxMethod,
      taxRateBps: rateBps,
      rateJustification: form.rateJustification || null,
      location: form.location || null,
      responsiblePerson: form.responsiblePerson || null,
      factoryNew: form.factoryNew,
      passengerCar: form.passengerCar,
      smallTaxpayerOrStarting: form.smallTaxpayerOrStarting,
    };
    if (form.documentId.trim()) {
      await act(
        {
          action: "create-from-purchase",
          documentId: form.documentId.trim(),
          ...common,
        },
        ph("Środek trwały przyjęty z faktury zakupowej; dokument OT wygenerowany."),
      );
    } else {
      await act(
        {
          action: "create",
          initialValueMinor: zlToMinor(form.initialValue),
          ...common,
        },
        ph("Środek trwały przyjęty do ewidencji; dokument OT wygenerowany."),
      );
    }
  };

  const openAsset = async (assetId: string) => {
    try {
      const data = await fetchJson<{ asset: Asset }>(
        `/api/assets?organizationId=${organizationId}&assetId=${assetId}`,
      );
      setSelected(data.asset);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const openInventory = async (inventoryId: string) => {
    setOpenInventoryId(inventoryId);
    const data = await fetchJson<{ items: InventoryItem[] }>(
      `/api/assets?organizationId=${organizationId}&inventoryId=${inventoryId}`,
    );
    setInventoryItems(data.items ?? []);
  };

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links">
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/accounting">{ph("Księgowość")}</Link>
          <Link href="/taxes">{ph("Podatki")}</Link>
        </nav>
      </header>

      <h1>{ph("Środki trwałe i amortyzacja")}</h1>
      <p>
        {ph(
          "Ewidencja środków trwałych i wartości niematerialnych: amortyzacja podatkowa według Wykazu stawek KŚT i bilansowa według ustawy o rachunkowości jako osobne tory. Księgowanie odpisów wymaga zatwierdzenia propozycji albo mandatu.",
        )}
      </p>
      {organizations.length > 1 ? (
        <label>
          {ph("Organizacja")}{" "}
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
      {error ? <p role="alert">{error}</p> : null}
      {notice ? <p>{notice}</p> : null}

      <section>
        <h2>{ph("Ewidencja")}</h2>
        {assets.length === 0 ? (
          <p>{ph("Brak środków trwałych. Przyjmij pierwszy z faktury zakupowej albo ręcznie poniżej.")}</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>{ph("Numer inwentarzowy")}</th>
                <th>{ph("Nazwa")}</th>
                <th>{ph("KŚT")}</th>
                <th>{ph("Data przyjęcia")}</th>
                <th>{ph("Wartość początkowa")}</th>
                <th>{ph("Umorzenie podatkowe")}</th>
                <th>{ph("Wartość netto podatkowa")}</th>
                <th>{ph("Wartość netto bilansowa")}</th>
                <th>{ph("Status")}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {assets.map((asset) => (
                <tr key={asset.id}>
                  <td>{asset.inventoryNumber}</td>
                  <td>{asset.name}</td>
                  <td>{asset.kstSymbol}</td>
                  <td>{asset.commissionedDate}</td>
                  <td>{formatMoney({ minor: asset.initialValueMinor, currency: "PLN" })}</td>
                  <td>{formatMoney({ minor: asset.taxAccumulatedMinor, currency: "PLN" })}</td>
                  <td>{formatMoney({ minor: asset.taxNetMinor, currency: "PLN" })}</td>
                  <td>{formatMoney({ minor: asset.bookNetMinor, currency: "PLN" })}</td>
                  <td>{asset.status}</td>
                  <td>
                    <button type="button" onClick={() => void openAsset(asset.id)}>
                      {ph("Karta środka")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p>
          <a href={`/api/assets?organizationId=${organizationId}&format=csv`}>
            {ph("Eksport ewidencji CSV")}
          </a>{" "}
          <button
            type="button"
            onClick={() =>
              void act(
                { action: "run-depreciation" },
                ph("Odpisy miesięczne naliczone; propozycje dekretacji czekają w Księgowości."),
              )
            }
          >
            {ph("Nalicz odpisy do bieżącego miesiąca")}
          </button>
        </p>
      </section>

      <section>
        <h2>{ph("Przyjęcie środka trwałego")}</h2>
        <label>
          {ph("Nazwa")}{" "}
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </label>{" "}
        <label>
          {ph("KŚT")}{" "}
          <select
            value={form.kstSymbol}
            onChange={(e) => {
              const rate = kstRates.find((r) => r.symbol === e.target.value);
              setForm({
                ...form,
                kstSymbol: e.target.value,
                taxRate: rate ? String(rate.rateBps / 100) : form.taxRate,
              });
            }}
          >
            {kstRates.map((rate) => (
              <option key={rate.symbol} value={rate.symbol}>
                {rate.symbol} — {rate.name} ({rate.rateBps / 100}%)
              </option>
            ))}
          </select>
        </label>{" "}
        <label>
          {ph("Data przyjęcia")}{" "}
          <input
            type="date"
            value={form.commissionedDate}
            onChange={(e) => setForm({ ...form, commissionedDate: e.target.value })}
          />
        </label>{" "}
        <label>
          {ph("Wartość początkowa netto (zł)")}{" "}
          <input
            value={form.initialValue}
            onChange={(e) => setForm({ ...form, initialValue: e.target.value })}
            placeholder="12000,00"
          />
        </label>{" "}
        <label>
          {ph("Albo ID dokumentu faktury zakupowej")}{" "}
          <input
            value={form.documentId}
            onChange={(e) => setForm({ ...form, documentId: e.target.value })}
          />
        </label>{" "}
        <label>
          {ph("Metoda podatkowa")}{" "}
          <select
            value={form.taxMethod}
            onChange={(e) => setForm({ ...form, taxMethod: e.target.value })}
          >
            <option value="linear">{ph("Liniowa")}</option>
            <option value="degressive">{ph("Degresywna")}</option>
            <option value="individual">{ph("Indywidualna")}</option>
            <option value="one-off">{ph("Jednorazowa")}</option>
            <option value="none">{ph("Bez amortyzacji podatkowej")}</option>
          </select>
        </label>{" "}
        <label>
          {ph("Stawka roczna (%)")}{" "}
          <input value={form.taxRate} onChange={(e) => setForm({ ...form, taxRate: e.target.value })} />
        </label>{" "}
        <label>
          {ph("Uzasadnienie stawki spoza Wykazu")}{" "}
          <input
            value={form.rateJustification}
            onChange={(e) => setForm({ ...form, rateJustification: e.target.value })}
          />
        </label>{" "}
        <label>
          {ph("Lokalizacja")}{" "}
          <input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} />
        </label>{" "}
        <label>
          {ph("Osoba odpowiedzialna")}{" "}
          <input
            value={form.responsiblePerson}
            onChange={(e) => setForm({ ...form, responsiblePerson: e.target.value })}
          />
        </label>{" "}
        <label>
          <input
            type="checkbox"
            checked={form.factoryNew}
            onChange={(e) => setForm({ ...form, factoryNew: e.target.checked })}
          />{" "}
          {ph("Fabrycznie nowy")}
        </label>{" "}
        <label>
          <input
            type="checkbox"
            checked={form.smallTaxpayerOrStarting}
            onChange={(e) =>
              setForm({ ...form, smallTaxpayerOrStarting: e.target.checked })
            }
          />{" "}
          {ph("Mały podatnik albo początek działalności (de minimis)")}
        </label>{" "}
        <button type="button" onClick={() => void create()}>
          {ph("Przyjmij do ewidencji (OT)")}
        </button>
      </section>

      {selected ? (
        <section>
          <h2>
            {ph("Karta środka")} {selected.inventoryNumber}: {selected.name}
          </h2>
          <p>
            {ph("Źródło")}: {selected.sourceEvidenceId ?? "—"} · {ph("Lokalizacja")}:{" "}
            {selected.location ?? "—"} · {ph("Osoba odpowiedzialna")}:{" "}
            {selected.responsiblePerson ?? "—"}
          </p>
          <h3>{ph("Plan amortyzacji podatkowej")}</h3>
          <table>
            <thead>
              <tr>
                <th>{ph("Okres")}</th>
                <th>{ph("Odpis")}</th>
                <th>{ph("Umorzenie narastająco")}</th>
                <th>{ph("Wartość netto")}</th>
              </tr>
            </thead>
            <tbody>
              {(selected.taxSchedule ?? []).slice(0, 24).map((entry) => (
                <tr key={entry.period}>
                  <td>{entry.period}</td>
                  <td>{formatMoney({ minor: entry.amountMinor, currency: "PLN" })}</td>
                  <td>{formatMoney({ minor: entry.accumulatedMinor, currency: "PLN" })}</td>
                  <td>{formatMoney({ minor: entry.netBookValueMinor, currency: "PLN" })}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3>{ph("Zdarzenia")}</h3>
          <ul>
            {(selected.events ?? []).map((event) => (
              <li key={event.id}>
                {event.date} — {event.kind}
                {event.amountMinor !== null
                  ? ` ${formatMoney({ minor: event.amountMinor, currency: "PLN" })}`
                  : ""}
                {event.description ? ` (${event.description})` : ""}
              </li>
            ))}
          </ul>
          {selected.status === "active" ? (
            <div>
              <label>
                {ph("Data zdarzenia")}{" "}
                <input
                  type="date"
                  value={eventForm.date}
                  onChange={(e) => setEventForm({ ...eventForm, date: e.target.value })}
                />
              </label>{" "}
              <label>
                {ph("Kwota ulepszenia (zł)")}{" "}
                <input
                  value={eventForm.amount}
                  onChange={(e) => setEventForm({ ...eventForm, amount: e.target.value })}
                />
              </label>{" "}
              <button
                type="button"
                onClick={() =>
                  void act(
                    {
                      action: "improvement",
                      assetId: selected.id,
                      date: eventForm.date,
                      amountMinor: zlToMinor(eventForm.amount),
                      description: eventForm.description || null,
                    },
                    ph("Ulepszenie zapisane; plan amortyzacji przeliczony."),
                  ).then(() => openAsset(selected.id))
                }
              >
                {ph("Zapisz ulepszenie")}
              </button>{" "}
              <label>
                {ph("Przychód ze sprzedaży (zł)")}{" "}
                <input
                  value={eventForm.proceeds}
                  onChange={(e) => setEventForm({ ...eventForm, proceeds: e.target.value })}
                />
              </label>{" "}
              <button
                type="button"
                onClick={() =>
                  void act(
                    {
                      action: "dispose",
                      assetId: selected.id,
                      date: eventForm.date,
                      proceedsMinor: zlToMinor(eventForm.proceeds),
                      description: eventForm.description || null,
                    },
                    ph("Środek sprzedany i zdjęty z ewidencji; propozycja dekretacji wyniku utworzona."),
                  ).then(() => openAsset(selected.id))
                }
              >
                {ph("Sprzedaj środek")}
              </button>{" "}
              <button
                type="button"
                onClick={() =>
                  void act(
                    {
                      action: "liquidate",
                      assetId: selected.id,
                      date: eventForm.date,
                      description: eventForm.description || null,
                    },
                    ph("Środek zlikwidowany; protokół LT wygenerowany."),
                  ).then(() => openAsset(selected.id))
                }
              >
                {ph("Likwiduj środek (LT)")}
              </button>
            </div>
          ) : null}
        </section>
      ) : null}

      <section>
        <h2>{ph("Inwentaryzacja")}</h2>
        <button
          type="button"
          onClick={() =>
            void act(
              { action: "inventory-start" },
              ph("Inwentaryzacja rozpoczęta z listą aktywnych środków."),
            )
          }
        >
          {ph("Rozpocznij inwentaryzację")}
        </button>
        <ul>
          {inventories.map((inventory) => (
            <li key={inventory.id}>
              {inventory.date} — {inventory.status} · {inventory.checked}/
              {inventory.items} {ph("sprawdzonych")} · {inventory.differences}{" "}
              {ph("różnic")}{" "}
              <button type="button" onClick={() => void openInventory(inventory.id)}>
                {ph("Pozycje")}
              </button>{" "}
              {inventory.status === "open" ? (
                <button
                  type="button"
                  onClick={() =>
                    void act(
                      { action: "inventory-complete", inventoryId: inventory.id },
                      ph("Inwentaryzacja zamknięta protokołem różnic."),
                    )
                  }
                >
                  {ph("Zamknij protokołem")}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        {openInventoryId ? (
          <table>
            <thead>
              <tr>
                <th>{ph("Numer inwentarzowy")}</th>
                <th>{ph("Nazwa")}</th>
                <th>{ph("Stan")}</th>
              </tr>
            </thead>
            <tbody>
              {inventoryItems.map((item) => (
                <tr key={item.id}>
                  <td>{item.inventoryNumber}</td>
                  <td>{item.name}</td>
                  <td>
                    <select
                      value={item.state}
                      onChange={(e) => {
                        const state = e.target.value;
                        setInventoryItems((items) =>
                          items.map((i) => (i.id === item.id ? { ...i, state } : i)),
                        );
                        void act(
                          {
                            action: "inventory-mark",
                            inventoryId: openInventoryId,
                            itemId: item.id,
                            state,
                          },
                          ph("Stan pozycji zapisany."),
                        );
                      }}
                    >
                      <option value="unchecked">{ph("Niesprawdzony")}</option>
                      <option value="present">{ph("Obecny")}</option>
                      <option value="missing">{ph("Brak")}</option>
                      <option value="damaged">{ph("Uszkodzony")}</option>
                      <option value="surplus">{ph("Nadwyżka")}</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>
    </main>
  );
}

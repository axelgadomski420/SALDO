"use client";

import { ph } from "@/app/i18n-client";
import ShowMore from "@/app/ShowMore";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatMoney } from "@/domain/money";
import { formatQuantityMilli, parsePlnToMinor, parseQuantityMilli } from "@/domain/invoices";

interface Organization { id: string; legalName: string; kind: string }
interface Product {
  id: string; sku: string; name: string; unit: string; vatRate: string;
  salePriceNetMinor: number; gtuCode: string | null;
  reorderLevelMilli: number | null; active: boolean;
  stockQuantityMilli: number; stockValueMinor: number; lowStock: boolean;
}
interface Warehouse { id: string; code: string; name: string; isDefault: boolean }
interface StockRow {
  warehouseId: string; warehouseCode: string; productId: string;
  sku: string; name: string; unit: string;
  quantityMilli: number; valueMinor: number;
}
interface Movement {
  id: string; warehouseCode: string; sku: string; name: string;
  movementType: string; documentNumber: string; occurredOn: string;
  quantityMilli: number; unitCostMinor: number | null; valueMinor: number;
  sourceType: string; note: string | null; proposalId: string | null;
}
interface OrderLine {
  id: string; productId: string | null; name: string; unit: string | null;
  quantityMilli: number; unitNetMinor: number; vatRate: string;
  netMinor: number; vatMinor: number; grossMinor: number;
}
interface Order {
  id: string; number: string; buyerName: string; buyerNip: string | null;
  currency: string; status: string; netMinor: number; vatMinor: number;
  grossMinor: number; advancesGrossMinor: number; remainingGrossMinor: number;
  settled: boolean; lines?: OrderLine[];
  invoices?: { id: string; number: string; documentType: string; status: string; grossMinor: number; amountDueMinor: number | null; ksefNumber: string | null }[];
}
interface Settings { valuationMethod: string; allowNegativeStock: boolean; autoIssueOnInvoice: boolean }
interface Summary { valueMinor: number; productCount: number; warehouseCount: number; lowStock: { productId: string; sku: string; name: string; quantityMilli: number; reorderLevelMilli: number; unit: string }[] }

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}
const money = (minor: number, currency: string = "PLN") =>
  formatMoney({ minor, currency: (["PLN", "EUR", "USD"].includes(currency) ? currency : "PLN") as "PLN" | "EUR" | "USD" });

export default function InventoryPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [products, setProducts] = useState<Product[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [stock, setStock] = useState<StockRow[]>([]);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const today = new Date().toISOString().slice(0, 10);

  const [productForm, setProductForm] = useState({ sku: "", name: "", unit: "szt.", vatRate: "23", salePrice: "", gtuCode: "", reorderLevel: "" });
  const [csv, setCsv] = useState("");
  const [warehouseForm, setWarehouseForm] = useState({ code: "", name: "" });
  const [movementForm, setMovementForm] = useState({ movementType: "PZ", warehouseId: "", productId: "", occurredOn: today, quantity: "1", unitCost: "", note: "" });
  const [transferForm, setTransferForm] = useState({ fromWarehouseId: "", toWarehouseId: "", productId: "", occurredOn: today, quantity: "1" });
  const [purchaseForm, setPurchaseForm] = useState({ documentId: "", warehouseId: "", occurredOn: today, productId: "", quantity: "1", unitCost: "" });
  const [issueForm, setIssueForm] = useState({ invoiceId: "", warehouseId: "", occurredOn: today });
  const [orderForm, setOrderForm] = useState({ buyerName: "", buyerNip: "", buyerAddressLine1: "", buyerAddressLine2: "", currency: "PLN", productId: "", name: "", unit: "szt.", quantity: "1", unitNet: "", vatRate: "23" });
  const [advanceForm, setAdvanceForm] = useState({ orderId: "", issueDate: today, receivedDate: today, amount: "" });
  const [settlementForm, setSettlementForm] = useState({ orderId: "", issueDate: today, saleDate: today });

  const load = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const data = await fetchJson<{
      products: Product[]; warehouses: Warehouse[]; stock: StockRow[];
      movements: Movement[]; orders: Order[]; settings: Settings; summary: Summary;
    }>(`/api/inventory?organizationId=${orgId}`);
    setProducts(data.products ?? []);
    setWarehouses(data.warehouses ?? []);
    setStock(data.stock ?? []);
    setMovements(data.movements ?? []);
    setOrders(data.orders ?? []);
    setSettings(data.settings ?? null);
    setSummary(data.summary ?? null);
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
      const data = await fetchJson<Record<string, unknown>>("/api/inventory", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      setNotice(success);
      await load(organizationId);
      return data;
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); return null; }
  };

  const sendInvoice = async (invoiceId: string) => {
    setError(""); setNotice("");
    try {
      await fetchJson(`/api/invoices/${invoiceId}/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId }),
      });
      setNotice(ph("Faktura wysłana do KSeF; status sprawdzisz na ekranie Faktury."));
      await load(organizationId);
      if (selectedOrder) await openOrder(selectedOrder.id);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  const openOrder = async (orderId: string) => {
    try {
      const data = await fetchJson<{ order: Order }>(
        `/api/inventory?organizationId=${organizationId}&orderId=${orderId}`,
      );
      setSelectedOrder(data.order);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  const productOptions = products.filter((p) => p.active);
  const warehouseOptions = warehouses;

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links">
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/invoices">{ph("Faktury")}</Link>
          <Link href="/accounting">{ph("Księgowość")}</Link>
        </nav>
      </header>

      <h1>{ph("Magazyn i zaliczki")}</h1>
      <p>
        {ph("Widać, co masz na stanie i ile jest warte. Przyjęcia, wydania i zamówienia dodasz jednym przyciskiem poniżej.")}
      </p>
      {organizations.length > 1 ? (
        <label>
          {ph("Organizacja")}{" "}
          <select value={organizationId} onChange={(e) => { setOrganizationId(e.target.value); void load(e.target.value); }}>
            {organizations.map((org) => (<option key={org.id} value={org.id}>{org.legalName}</option>))}
          </select>
        </label>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {notice ? <p>{notice}</p> : null}

      {summary ? (
        <section>
          <h2>{ph("Stan magazynu")}</h2>
          <p>
            {ph("Wartość zapasów")}: <strong>{money(summary.valueMinor)}</strong>
            {" · "}{ph("Produkty")}: {summary.productCount}
            {" · "}{ph("Magazyny")}: {summary.warehouseCount}
          </p>
          {summary.lowStock.length > 0 ? (
            <p role="status">
              {ph("Niski stan")}: {summary.lowStock.map((item) => `${item.sku} ${item.name} (${formatQuantityMilli(item.quantityMilli)} ${item.unit})`).join(", ")}
            </p>
          ) : null}
        </section>
      ) : null}

      {settings ? (
        <section>
          <h2>{ph("Ustawienia magazynu")}</h2>
          <ShowMore prefKey="inventory.settings" organizationId={organizationId} label={ph("Zmień ustawienia magazynu")}>
          <label>
            {ph("Metoda wyceny")}{" "}
            <select value={settings.valuationMethod} onChange={(e) => setSettings({ ...settings, valuationMethod: e.target.value })}>
              <option value="fifo">FIFO</option>
              <option value="average">{ph("Średnia ważona")}</option>
            </select>
          </label>{" "}
          <label>
            <input type="checkbox" checked={settings.allowNegativeStock} onChange={(e) => setSettings({ ...settings, allowNegativeStock: e.target.checked })} />{" "}
            {ph("Zezwalaj na stan ujemny")}
          </label>{" "}
          <label>
            <input type="checkbox" checked={settings.autoIssueOnInvoice} onChange={(e) => setSettings({ ...settings, autoIssueOnInvoice: e.target.checked })} />{" "}
            {ph("Automatyczne WZ po przyjęciu faktury przez KSeF")}
          </label>{" "}
          <button type="button" onClick={() => void act({ action: "settings", ...settings }, ph("Ustawienia magazynu zapisane."))}>
            {ph("Zapisz ustawienia")}
          </button>
          <p>{ph("Zmiana metody wyceny wpływa na kolejne wydania; istniejące warstwy FIFO i wartości stanów nie są przeliczane wstecznie.")}</p>
          </ShowMore>
        </section>
      ) : null}

      <section>
        <h2>{ph("Produkty")}</h2>
        {products.length === 0 ? (
          <p>{ph("Brak produktów. Dodaj pierwszy produkt albo zaimportuj listę z CSV.")}</p>
        ) : (
          <table>
            <thead><tr>
              <th>SKU</th><th>{ph("Nazwa")}</th><th>{ph("Jednostka")}</th><th>VAT</th>
              <th>{ph("Cena sprzedaży netto")}</th><th>GTU</th><th>{ph("Stan")}</th>
              <th>{ph("Wartość stanu")}</th><th>{ph("Status")}</th><th></th>
            </tr></thead>
            <tbody>
              {products.map((product) => (
                <tr key={product.id}>
                  <td>{product.sku}</td><td>{product.name}</td><td>{product.unit}</td>
                  <td>{product.vatRate === "zw" ? "zw" : `${product.vatRate}%`}</td>
                  <td>{money(product.salePriceNetMinor)}</td><td>{product.gtuCode ?? "—"}</td>
                  <td>{formatQuantityMilli(product.stockQuantityMilli)}{product.lowStock ? ` (${ph("niski stan")})` : ""}</td>
                  <td>{money(product.stockValueMinor)}</td>
                  <td>{product.active ? ph("Aktywny") : ph("Nieaktywny")}</td>
                  <td>
                    <button type="button" onClick={() => void act(
                      { action: "product-update", productId: product.id, active: !product.active, product: { sku: product.sku, name: product.name, unit: product.unit, vatRate: product.vatRate, salePriceNetMinor: product.salePriceNetMinor, gtuCode: product.gtuCode, reorderLevelMilli: product.reorderLevelMilli } },
                      ph("Produkt zaktualizowany."),
                    )}>
                      {product.active ? ph("Dezaktywuj") : ph("Aktywuj")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <ShowMore prefKey="inventory.product-form" organizationId={organizationId} label={ph("Dodaj produkt")}>
        <h3>{ph("Nowy produkt")}</h3>
        <label>SKU <input value={productForm.sku} onChange={(e) => setProductForm({ ...productForm, sku: e.target.value })} /></label>{" "}
        <label>{ph("Nazwa")} <input value={productForm.name} onChange={(e) => setProductForm({ ...productForm, name: e.target.value })} /></label>{" "}
        <label>{ph("Jednostka")} <input value={productForm.unit} onChange={(e) => setProductForm({ ...productForm, unit: e.target.value })} /></label>{" "}
        <label>{ph("Stawka VAT")}{" "}
          <select value={productForm.vatRate} onChange={(e) => setProductForm({ ...productForm, vatRate: e.target.value })}>
            <option value="23">23%</option><option value="8">8%</option><option value="5">5%</option>
            <option value="0">{ph("0% (krajowa)")}</option><option value="zw">{ph("zw (zwolniona)")}</option>
          </select>
        </label>{" "}
        <label>{ph("Cena sprzedaży netto (zł)")} <input value={productForm.salePrice} onChange={(e) => setProductForm({ ...productForm, salePrice: e.target.value })} inputMode="decimal" /></label>{" "}
        <label>GTU <input value={productForm.gtuCode} onChange={(e) => setProductForm({ ...productForm, gtuCode: e.target.value })} placeholder={ph("GTU_01")} /></label>{" "}
        <label>{ph("Poziom alarmowy stanu")} <input value={productForm.reorderLevel} onChange={(e) => setProductForm({ ...productForm, reorderLevel: e.target.value })} inputMode="decimal" /></label>{" "}
        <button type="button" onClick={() => void act({
          action: "product-create",
          product: {
            sku: productForm.sku, name: productForm.name, unit: productForm.unit,
            vatRate: productForm.vatRate,
            salePriceNetMinor: parsePlnToMinor(productForm.salePrice) ?? 0,
            gtuCode: productForm.gtuCode || null,
            reorderLevelMilli: productForm.reorderLevel ? parseQuantityMilli(productForm.reorderLevel) : null,
          },
        }, ph("Produkt dodany."))}>
          {ph("Dodaj produkt")}
        </button>
        <h3>{ph("Import produktów CSV")}</h3>
        <p>{ph("Nagłówki: sku;nazwa;jednostka;vat;cena_netto;gtu;poziom_alarmowy (separator ; albo ,). Istniejące SKU jest aktualizowane.")}</p>
        <textarea value={csv} onChange={(e) => setCsv(e.target.value)} rows={5} style={{ width: "100%" }} />
        <button type="button" onClick={() => void act({ action: "products-import", csv }, ph("Import produktów zakończony; szczegóły błędów wierszy zwraca API."))}>
          {ph("Importuj produkty")}
        </button>
        </ShowMore>
      </section>

      <section>
        <h2>{ph("Magazyny")}</h2>
        {warehouses.length === 0 ? (
          <p>{ph("Brak magazynów. Pierwszy magazyn stanie się domyślny.")}</p>
        ) : (
          <ul>{warehouses.map((w) => (<li key={w.id}>{w.code} · {w.name}{w.isDefault ? ` (${ph("domyślny")})` : ""}</li>))}</ul>
        )}
        <ShowMore prefKey="inventory.warehouse-form" organizationId={organizationId} label={ph("Dodaj magazyn")}>
        <label>{ph("Kod magazynu")} <input value={warehouseForm.code} onChange={(e) => setWarehouseForm({ ...warehouseForm, code: e.target.value })} /></label>{" "}
        <label>{ph("Nazwa")} <input value={warehouseForm.name} onChange={(e) => setWarehouseForm({ ...warehouseForm, name: e.target.value })} /></label>{" "}
        <button type="button" onClick={() => void act({ action: "warehouse-create", ...warehouseForm }, ph("Magazyn dodany."))}>
          {ph("Dodaj magazyn")}
        </button>
        </ShowMore>
      </section>

      <section>
        <h2>{ph("Stany magazynowe")}</h2>
        {stock.length === 0 ? <p>{ph("Brak stanów magazynowych.")}</p> : (
          <table>
            <thead><tr><th>{ph("Magazyn")}</th><th>SKU</th><th>{ph("Nazwa")}</th><th>{ph("Stan")}</th><th>{ph("Wartość stanu")}</th></tr></thead>
            <tbody>{stock.map((row) => (
              <tr key={`${row.warehouseId}-${row.productId}`}>
                <td>{row.warehouseCode}</td><td>{row.sku}</td><td>{row.name}</td>
                <td>{formatQuantityMilli(row.quantityMilli)} {row.unit}</td>
                <td>{money(row.valueMinor)}</td>
              </tr>))}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <ShowMore prefKey="inventory.movement-form" organizationId={organizationId} label={ph("Nowy dokument magazynowy")}>
        <h2>{ph("Dokument magazynowy")}</h2>
        <label>{ph("Typ dokumentu")}{" "}
          <select value={movementForm.movementType} onChange={(e) => setMovementForm({ ...movementForm, movementType: e.target.value })}>
            <option value="PZ">{ph("PZ — przyjęcie")}</option>
            <option value="WZ">{ph("WZ — wydanie")}</option>
            <option value="RW">{ph("RW — rozchód wewnętrzny")}</option>
            <option value="PW">{ph("PW — przychód wewnętrzny")}</option>
            <option value="COUNT">{ph("Korekta inwentaryzacyjna (stan docelowy)")}</option>
          </select>
        </label>{" "}
        <label>{ph("Magazyn")}{" "}
          <select value={movementForm.warehouseId} onChange={(e) => setMovementForm({ ...movementForm, warehouseId: e.target.value })}>
            <option value="">{ph("— domyślny —")}</option>
            {warehouseOptions.map((w) => (<option key={w.id} value={w.id}>{w.code} · {w.name}</option>))}
          </select>
        </label>{" "}
        <label>{ph("Produkt")}{" "}
          <select value={movementForm.productId} onChange={(e) => setMovementForm({ ...movementForm, productId: e.target.value })}>
            <option value="">{ph("— wybierz produkt —")}</option>
            {productOptions.map((p) => (<option key={p.id} value={p.id}>{p.sku} · {p.name}</option>))}
          </select>
        </label>{" "}
        <label>{ph("Data")} <input type="date" value={movementForm.occurredOn} onChange={(e) => setMovementForm({ ...movementForm, occurredOn: e.target.value })} /></label>{" "}
        <label>{movementForm.movementType === "COUNT" ? ph("Stan docelowy") : ph("Ilość")} <input value={movementForm.quantity} onChange={(e) => setMovementForm({ ...movementForm, quantity: e.target.value })} inputMode="decimal" /></label>{" "}
        <label>{ph("Koszt jednostkowy netto (zł, przyjęcia)")} <input value={movementForm.unitCost} onChange={(e) => setMovementForm({ ...movementForm, unitCost: e.target.value })} inputMode="decimal" /></label>{" "}
        <label>{ph("Uwaga")} <input value={movementForm.note} onChange={(e) => setMovementForm({ ...movementForm, note: e.target.value })} /></label>{" "}
        <button type="button" onClick={() => void act({
          action: "movement", movementType: movementForm.movementType,
          warehouseId: movementForm.warehouseId || null, productId: movementForm.productId,
          occurredOn: movementForm.occurredOn,
          quantityMilli: parseQuantityMilli(movementForm.quantity) ?? 0,
          unitCostMinor: movementForm.unitCost ? parsePlnToMinor(movementForm.unitCost) : null,
          note: movementForm.note || null,
        }, ph("Dokument magazynowy zapisany; propozycja dekretacji czeka w Księgowości."))}>
          {ph("Zapisz dokument")}
        </button>

        <h3>{ph("Przesunięcie międzymagazynowe MM")}</h3>
        <label>{ph("Z magazynu")}{" "}
          <select value={transferForm.fromWarehouseId} onChange={(e) => setTransferForm({ ...transferForm, fromWarehouseId: e.target.value })}>
            <option value="">{ph("— wybierz magazyn —")}</option>
            {warehouseOptions.map((w) => (<option key={w.id} value={w.id}>{w.code} · {w.name}</option>))}
          </select>
        </label>{" "}
        <label>{ph("Do magazynu")}{" "}
          <select value={transferForm.toWarehouseId} onChange={(e) => setTransferForm({ ...transferForm, toWarehouseId: e.target.value })}>
            <option value="">{ph("— wybierz magazyn —")}</option>
            {warehouseOptions.map((w) => (<option key={w.id} value={w.id}>{w.code} · {w.name}</option>))}
          </select>
        </label>{" "}
        <label>{ph("Produkt")}{" "}
          <select value={transferForm.productId} onChange={(e) => setTransferForm({ ...transferForm, productId: e.target.value })}>
            <option value="">{ph("— wybierz produkt —")}</option>
            {productOptions.map((p) => (<option key={p.id} value={p.id}>{p.sku} · {p.name}</option>))}
          </select>
        </label>{" "}
        <label>{ph("Data")} <input type="date" value={transferForm.occurredOn} onChange={(e) => setTransferForm({ ...transferForm, occurredOn: e.target.value })} /></label>{" "}
        <label>{ph("Ilość")} <input value={transferForm.quantity} onChange={(e) => setTransferForm({ ...transferForm, quantity: e.target.value })} inputMode="decimal" /></label>{" "}
        <button type="button" onClick={() => void act({
          action: "transfer", fromWarehouseId: transferForm.fromWarehouseId,
          toWarehouseId: transferForm.toWarehouseId, productId: transferForm.productId,
          occurredOn: transferForm.occurredOn,
          quantityMilli: parseQuantityMilli(transferForm.quantity) ?? 0,
        }, ph("Przesunięcie MM zapisane."))}>
          {ph("Przesuń")}
        </button>

        <h3>{ph("PZ z faktury zakupowej")}</h3>
        <p>{ph("Wskaż potwierdzony dokument zakupu i pozycje przyjmowane na magazyn. Wartość PZ nie może przekroczyć netto faktury; ponowne PZ z tego samego dokumentu jest blokowane.")}</p>
        <label>{ph("ID dokumentu zakupu")} <input value={purchaseForm.documentId} onChange={(e) => setPurchaseForm({ ...purchaseForm, documentId: e.target.value })} /></label>{" "}
        <label>{ph("Magazyn")}{" "}
          <select value={purchaseForm.warehouseId} onChange={(e) => setPurchaseForm({ ...purchaseForm, warehouseId: e.target.value })}>
            <option value="">{ph("— domyślny —")}</option>
            {warehouseOptions.map((w) => (<option key={w.id} value={w.id}>{w.code} · {w.name}</option>))}
          </select>
        </label>{" "}
        <label>{ph("Produkt")}{" "}
          <select value={purchaseForm.productId} onChange={(e) => setPurchaseForm({ ...purchaseForm, productId: e.target.value })}>
            <option value="">{ph("— wybierz produkt —")}</option>
            {productOptions.map((p) => (<option key={p.id} value={p.id}>{p.sku} · {p.name}</option>))}
          </select>
        </label>{" "}
        <label>{ph("Data")} <input type="date" value={purchaseForm.occurredOn} onChange={(e) => setPurchaseForm({ ...purchaseForm, occurredOn: e.target.value })} /></label>{" "}
        <label>{ph("Ilość")} <input value={purchaseForm.quantity} onChange={(e) => setPurchaseForm({ ...purchaseForm, quantity: e.target.value })} inputMode="decimal" /></label>{" "}
        <label>{ph("Koszt jednostkowy netto (zł)")} <input value={purchaseForm.unitCost} onChange={(e) => setPurchaseForm({ ...purchaseForm, unitCost: e.target.value })} inputMode="decimal" /></label>{" "}
        <button type="button" onClick={() => void act({
          action: "receive-from-purchase", documentId: purchaseForm.documentId,
          warehouseId: purchaseForm.warehouseId || null, occurredOn: purchaseForm.occurredOn,
          lines: [{ productId: purchaseForm.productId, quantityMilli: parseQuantityMilli(purchaseForm.quantity) ?? 0, unitCostMinor: parsePlnToMinor(purchaseForm.unitCost) ?? 0 }],
        }, ph("PZ z faktury zakupowej zapisane."))}>
          {ph("Przyjmij na magazyn")}
        </button>

        <h3>{ph("WZ do faktury sprzedażowej")}</h3>
        <label>{ph("ID faktury")} <input value={issueForm.invoiceId} onChange={(e) => setIssueForm({ ...issueForm, invoiceId: e.target.value })} /></label>{" "}
        <label>{ph("Magazyn")}{" "}
          <select value={issueForm.warehouseId} onChange={(e) => setIssueForm({ ...issueForm, warehouseId: e.target.value })}>
            <option value="">{ph("— domyślny —")}</option>
            {warehouseOptions.map((w) => (<option key={w.id} value={w.id}>{w.code} · {w.name}</option>))}
          </select>
        </label>{" "}
        <label>{ph("Data")} <input type="date" value={issueForm.occurredOn} onChange={(e) => setIssueForm({ ...issueForm, occurredOn: e.target.value })} /></label>{" "}
        <button type="button" onClick={() => void act({
          action: "issue-for-invoice", invoiceId: issueForm.invoiceId,
          warehouseId: issueForm.warehouseId || null, occurredOn: issueForm.occurredOn,
        }, ph("WZ zapisane; koszt własny sprzedaży czeka jako propozycja dekretacji."))}>
          {ph("Wydaj z magazynu")}
        </button>
        </ShowMore>
      </section>

      <section>
        <ShowMore prefKey="inventory.movements" organizationId={organizationId} label={ph("Ruchy magazynowe")}>
        <h2>{ph("Ruchy magazynowe")}</h2>
        {movements.length === 0 ? <p>{ph("Brak ruchów magazynowych.")}</p> : (
          <table>
            <thead><tr><th>{ph("Data")}</th><th>{ph("Dokument")}</th><th>{ph("Magazyn")}</th><th>SKU</th><th>{ph("Nazwa")}</th><th>{ph("Ilość")}</th><th>{ph("Wartość")}</th><th>{ph("Źródło")}</th></tr></thead>
            <tbody>{movements.map((m) => (
              <tr key={m.id}>
                <td>{m.occurredOn}</td><td>{m.documentNumber}</td><td>{m.warehouseCode}</td>
                <td>{m.sku}</td><td>{m.name}</td>
                <td>{m.quantityMilli < 0 ? "−" : "+"}{formatQuantityMilli(Math.abs(m.quantityMilli))}</td>
                <td>{money(m.valueMinor)}</td><td>{m.sourceType}</td>
              </tr>))}
            </tbody>
          </table>
        )}
        </ShowMore>
      </section>

      <section>
        <h2>{ph("Zamówienia i zaliczki")}</h2>
        {orders.length === 0 ? <p>{ph("Brak zamówień. Utwórz zamówienie, a po otrzymaniu zaliczki wystaw fakturę ZAL.")}</p> : (
          <table>
            <thead><tr><th>{ph("Numer")}</th><th>{ph("Nabywca")}</th><th>{ph("Wartość brutto")}</th><th>{ph("Zaliczki brutto")}</th><th>{ph("Do rozliczenia")}</th><th>{ph("Status")}</th><th></th></tr></thead>
            <tbody>{orders.map((order) => (
              <tr key={order.id}>
                <td>{order.number}</td><td>{order.buyerName}</td>
                <td>{money(order.grossMinor, order.currency)}</td>
                <td>{money(order.advancesGrossMinor, order.currency)}</td>
                <td>{money(order.remainingGrossMinor, order.currency)}</td>
                <td>{order.settled ? ph("Rozliczone") : order.status}</td>
                <td><button type="button" onClick={() => void openOrder(order.id)}>{ph("Szczegóły")}</button></td>
              </tr>))}
            </tbody>
          </table>
        )}

        {selectedOrder ? (
          <div>
            <h3>{selectedOrder.number} · {selectedOrder.buyerName}</h3>
            <ul>
              {(selectedOrder.lines ?? []).map((line) => (
                <li key={line.id}>{line.name} · {formatQuantityMilli(line.quantityMilli)} {line.unit ?? ""} · {money(line.grossMinor, selectedOrder.currency)}</li>
              ))}
            </ul>
            <ul>
              {(selectedOrder.invoices ?? []).map((invoice) => (
                <li key={invoice.id}>
                  {invoice.number} · {invoice.documentType} · {invoice.status} · {money(invoice.grossMinor, selectedOrder.currency)}
                  {invoice.ksefNumber ? ` · KSeF ${invoice.ksefNumber}` : ""}
                  {invoice.status === "draft" ? (
                    <> <button type="button" onClick={() => void sendInvoice(invoice.id)}>{ph("Wyślij do KSeF")}</button></>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <ShowMore prefKey="inventory.order-forms" organizationId={organizationId} label={ph("Nowe zamówienie, zaliczka i rozliczenie")}>
        <h3>{ph("Nowe zamówienie")}</h3>
        <label>{ph("Nabywca")} <input value={orderForm.buyerName} onChange={(e) => setOrderForm({ ...orderForm, buyerName: e.target.value })} /></label>{" "}
        <label>NIP <input value={orderForm.buyerNip} onChange={(e) => setOrderForm({ ...orderForm, buyerNip: e.target.value })} /></label>{" "}
        <label>{ph("Adres nabywcy (linia 1)")} <input value={orderForm.buyerAddressLine1} onChange={(e) => setOrderForm({ ...orderForm, buyerAddressLine1: e.target.value })} /></label>{" "}
        <label>{ph("Adres nabywcy (linia 2)")} <input value={orderForm.buyerAddressLine2} onChange={(e) => setOrderForm({ ...orderForm, buyerAddressLine2: e.target.value })} /></label>{" "}
        <label>{ph("Waluta")}{" "}
          <select value={orderForm.currency} onChange={(e) => setOrderForm({ ...orderForm, currency: e.target.value })}>
            <option value="PLN">PLN</option><option value="EUR">EUR</option><option value="USD">USD</option>
          </select>
        </label>{" "}
        <label>{ph("Produkt (opcjonalnie)")}{" "}
          <select value={orderForm.productId} onChange={(e) => {
            const product = productOptions.find((p) => p.id === e.target.value);
            setOrderForm(product
              ? { ...orderForm, productId: product.id, name: product.name, unit: product.unit, vatRate: product.vatRate, unitNet: String(product.salePriceNetMinor / 100) }
              : { ...orderForm, productId: "" });
          }}>
            <option value="">{ph("— pozycja ręczna —")}</option>
            {productOptions.map((p) => (<option key={p.id} value={p.id}>{p.sku} · {p.name}</option>))}
          </select>
        </label>{" "}
        <label>{ph("Nazwa pozycji")} <input value={orderForm.name} onChange={(e) => setOrderForm({ ...orderForm, name: e.target.value })} /></label>{" "}
        <label>{ph("Jednostka")} <input value={orderForm.unit} onChange={(e) => setOrderForm({ ...orderForm, unit: e.target.value })} /></label>{" "}
        <label>{ph("Ilość")} <input value={orderForm.quantity} onChange={(e) => setOrderForm({ ...orderForm, quantity: e.target.value })} inputMode="decimal" /></label>{" "}
        <label>{ph("Cena netto")} <input value={orderForm.unitNet} onChange={(e) => setOrderForm({ ...orderForm, unitNet: e.target.value })} inputMode="decimal" /></label>{" "}
        <label>{ph("Stawka VAT")}{" "}
          <select value={orderForm.vatRate} onChange={(e) => setOrderForm({ ...orderForm, vatRate: e.target.value })}>
            <option value="23">23%</option><option value="8">8%</option><option value="5">5%</option>
            <option value="0">{ph("0% (krajowa)")}</option><option value="zw">{ph("zw (zwolniona)")}</option>
          </select>
        </label>{" "}
        <button type="button" onClick={() => void act({
          action: "order-create", buyerName: orderForm.buyerName,
          buyerNip: orderForm.buyerNip || null,
          buyerAddressLine1: orderForm.buyerAddressLine1 || null,
          buyerAddressLine2: orderForm.buyerAddressLine2 || null,
          currency: orderForm.currency,
          lines: [{
            name: orderForm.name, unit: orderForm.unit || null,
            quantityMilli: parseQuantityMilli(orderForm.quantity) ?? 0,
            unitNetMinor: parsePlnToMinor(orderForm.unitNet) ?? 0,
            vatRate: orderForm.vatRate, productId: orderForm.productId || null,
          }],
        }, ph("Zamówienie utworzone."))}>
          {ph("Utwórz zamówienie")}
        </button>

        <h3>{ph("Faktura zaliczkowa ZAL")}</h3>
        <label>{ph("Zamówienie")}{" "}
          <select value={advanceForm.orderId} onChange={(e) => setAdvanceForm({ ...advanceForm, orderId: e.target.value })}>
            <option value="">{ph("— wybierz zamówienie —")}</option>
            {orders.filter((o) => !o.settled && o.status === "open").map((o) => (
              <option key={o.id} value={o.id}>{o.number} · {o.buyerName} · {ph("do rozliczenia")} {money(o.remainingGrossMinor, o.currency)}</option>
            ))}
          </select>
        </label>{" "}
        <label>{ph("Data otrzymania zaliczki")} <input type="date" value={advanceForm.receivedDate} onChange={(e) => setAdvanceForm({ ...advanceForm, receivedDate: e.target.value })} /></label>{" "}
        <label>{ph("Data wystawienia")} <input type="date" value={advanceForm.issueDate} onChange={(e) => setAdvanceForm({ ...advanceForm, issueDate: e.target.value })} /></label>{" "}
        <label>{ph("Kwota zaliczki brutto")} <input value={advanceForm.amount} onChange={(e) => setAdvanceForm({ ...advanceForm, amount: e.target.value })} inputMode="decimal" /></label>{" "}
        <button type="button" onClick={() => void act({
          action: "advance-create", orderId: advanceForm.orderId,
          issueDate: advanceForm.issueDate, receivedDate: advanceForm.receivedDate,
          advanceGrossMinor: parsePlnToMinor(advanceForm.amount) ?? 0,
        }, ph("Faktura zaliczkowa ZAL utworzona jako szkic; wyślij ją do KSeF z listy zamówienia albo ekranu Faktury."))}>
          {ph("Wystaw ZAL")}
        </button>

        <h3>{ph("Faktura rozliczeniowa ROZ")}</h3>
        <p>{ph("ROZ rozlicza zaliczki po dostawie: VAT tylko od pozostałej kwoty, dopłata albo zwrot wynika z różnicy do wartości zamówienia. Korekty KOR_ZAL i KOR_ROZ wystawisz z ekranu Faktury.")}</p>
        <label>{ph("Zamówienie")}{" "}
          <select value={settlementForm.orderId} onChange={(e) => setSettlementForm({ ...settlementForm, orderId: e.target.value })}>
            <option value="">{ph("— wybierz zamówienie —")}</option>
            {orders.filter((o) => !o.settled && o.status === "open").map((o) => (
              <option key={o.id} value={o.id}>{o.number} · {o.buyerName}</option>
            ))}
          </select>
        </label>{" "}
        <label>{ph("Data dostawy / wykonania")} <input type="date" value={settlementForm.saleDate} onChange={(e) => setSettlementForm({ ...settlementForm, saleDate: e.target.value })} /></label>{" "}
        <label>{ph("Data wystawienia")} <input type="date" value={settlementForm.issueDate} onChange={(e) => setSettlementForm({ ...settlementForm, issueDate: e.target.value })} /></label>{" "}
        <button type="button" onClick={() => void act({
          action: "settlement-create", orderId: settlementForm.orderId,
          issueDate: settlementForm.issueDate, saleDate: settlementForm.saleDate,
        }, ph("Faktura rozliczeniowa ROZ utworzona jako szkic; wyślij ją do KSeF z listy zamówienia albo ekranu Faktury."))}>
          {ph("Wystaw ROZ")}
        </button>
        </ShowMore>
      </section>
    </main>
  );
}

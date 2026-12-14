"use client";

import { ph } from "@/app/i18n-client";
import { useCallback, useEffect, useState } from "react";
import { formatMoney } from "@/domain/money";

interface Organization { id: string; legalName: string; kind: string }
interface OfferLine {
  id: string; ordinal: number; productId: string | null; name: string;
  unit: string | null; quantityMilli: number; unitNetMinor: number;
  discountBps: number; vatRate: string; netMinor: number;
  vatMinor: number; grossMinor: number;
}
interface Offer {
  id: string; number: string; version: number;
  counterpartyId: string | null; opportunityId: string | null;
  buyerName: string; buyerEmail: string | null; currency: string;
  status: string; validUntil: string; paymentTermsDays: number | null;
  paymentTerms: string | null; deliveryTerms: string | null;
  overallDiscountBps: number; discountMinor: number; netMinor: number;
  vatMinor: number; grossMinor: number; note: string | null;
  marginWarnings: { name: string; marginBps: number; minMarginBps: number }[];
  sentAt: string | null; viewedAt: string | null;
  acceptedAt: string | null; rejectedAt: string | null;
  rejectionReason: string | null; acceptanceName: string | null;
  convertedOrderId: string | null;
  lines: OfferLine[];
  versions: { version: number; status: string }[];
}
interface OrderLine {
  id: string; ordinal: number; productId: string | null; name: string;
  unit: string | null; quantityMilli: number;
  deliveredQuantityMilli: number; invoicedQuantityMilli: number;
  reservedQuantityMilli: number; unitNetMinor: number; vatRate: string;
  netMinor: number; grossMinor: number;
}
interface Order {
  id: string; number: string; offerId: string | null; buyerName: string;
  currency: string; status: string; netMinor: number; grossMinor: number;
  discountMinor: number; expectedDeliveryDate: string | null;
  overdue: boolean; advancesGrossMinor: number;
  remainingGrossMinor: number; settled: boolean; backlogNetMinor: number;
  lines: OrderLine[];
}
interface Data {
  asOf: string;
  settings: {
    minMarginBps: number; marginMode: string;
    offerValidityDays: number; reminderDaysBefore: number;
  };
  offers: Offer[];
  orders: Order[];
  priceLists: {
    id: string; name: string; segment: string | null; currency: string;
    active: boolean;
    items: {
      id: string; productId: string; productName: string; sku: string;
      unitNetMinor: number; minQuantityMilli: number;
      validFrom: string | null; validTo: string | null;
    }[];
  }[];
  products: {
    id: string; sku: string; name: string; unit: string; vatRate: string;
    salePriceNetMinor: number; onHandMilli: number;
    reservedMilli: number; availableMilli: number;
  }[];
  counterparties: {
    id: string; name: string; email: string | null; segment: string | null;
  }[];
  opportunities: { id: string; title: string; stage: string; valueMinor: number; currency: string }[];
  analytics: {
    total: number; conversionPct: number | null;
    averageGrossMinor: number | null; averageAcceptanceHours: number | null;
    lostReasons: { reason: string; count: number }[];
    openOrders: number; overdueOrders: number; backlogNetMinor: number;
  };
}
interface LineForm {
  productId: string; name: string; quantity: string;
  unitPrice: string; discountPct: string; vatRate: string;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}
const money = (minor: number, currency = "PLN") =>
  formatMoney({ minor, currency: currency as "PLN" | "EUR" | "USD" });
const qty = (milli: number) =>
  (milli / 1000).toLocaleString("pl-PL", { maximumFractionDigits: 3 });
const parseAmount = (value: string): number | null => {
  if (!value.trim()) return null;
  const parsed = Number(value.replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : null;
};
const parseQty = (value: string): number =>
  Math.round(Number(value.replace(",", ".")) * 1000);
const emptyLine = (): LineForm => ({
  productId: "", name: "", quantity: "1", unitPrice: "",
  discountPct: "0", vatRate: "23",
});

export default function SalesPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editingOfferId, setEditingOfferId] = useState("");
  const [counterpartyId, setCounterpartyId] = useState("");
  const [opportunityId, setOpportunityId] = useState("");
  const [buyerName, setBuyerName] = useState("");
  const [buyerEmail, setBuyerEmail] = useState("");
  const [currency, setCurrency] = useState("PLN");
  const [validUntil, setValidUntil] = useState("");
  const [paymentTermsDays, setPaymentTermsDays] = useState("14");
  const [deliveryTerms, setDeliveryTerms] = useState("");
  const [overallDiscountPct, setOverallDiscountPct] = useState("0");
  const [expectedDelivery, setExpectedDelivery] = useState("");
  const [lines, setLines] = useState<LineForm[]>([emptyLine()]);
  const [selectedOrder, setSelectedOrder] = useState("");
  const [fulfillQty, setFulfillQty] = useState<Record<string, string>>({});
  const [advanceAmount, setAdvanceAmount] = useState("");
  const [priceListName, setPriceListName] = useState("");
  const [priceListSegment, setPriceListSegment] = useState("");
  const [priceItemList, setPriceItemList] = useState("");
  const [priceItemProduct, setPriceItemProduct] = useState("");
  const [priceItemPrice, setPriceItemPrice] = useState("");
  const [priceItemMinQty, setPriceItemMinQty] = useState("0");
  const [priceItemFrom, setPriceItemFrom] = useState("");
  const [priceItemTo, setPriceItemTo] = useState("");
  const [marginPct, setMarginPct] = useState("0");
  const [marginMode, setMarginMode] = useState("warn");
  const [validityDays, setValidityDays] = useState("14");
  const [reminderDays, setReminderDays] = useState("3");

  const load = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const loaded = await fetchJson<Data>(`/api/sales?organizationId=${orgId}`);
    setData(loaded);
    setMarginPct(String(loaded.settings.minMarginBps / 100));
    setMarginMode(loaded.settings.marginMode);
    setValidityDays(String(loaded.settings.offerValidityDays));
    setReminderDays(String(loaded.settings.reminderDaysBefore));
    if (!selectedOrder && loaded.orders[0]) setSelectedOrder(loaded.orders[0].id);
    if (!priceItemList && loaded.priceLists[0]) setPriceItemList(loaded.priceLists[0].id);
    if (!priceItemProduct && loaded.products[0]) setPriceItemProduct(loaded.products[0].id);
  }, [selectedOrder, priceItemList, priceItemProduct]);

  useEffect(() => {
    void (async () => {
      try {
        const orgs = await fetchJson<{ organizations: Organization[] }>("/api/organizations");
        setOrganizations(orgs.organizations ?? []);
        const first = orgs.organizations?.[0];
        if (first) {
          setOrganizationId(first.id);
          await load(first.id);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const act = async (body: Record<string, unknown>, success: string) => {
    setError("");
    try {
      const result = await fetchJson<Record<string, unknown>>("/api/sales", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      setNotice(success);
      await load(organizationId);
      return result;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  };

  const formBody = () => ({
    counterpartyId: counterpartyId || null,
    opportunityId: opportunityId || null,
    buyerName,
    buyerEmail: buyerEmail || null,
    currency,
    validUntil: validUntil || null,
    paymentTermsDays: paymentTermsDays ? Number(paymentTermsDays) : null,
    deliveryTerms: deliveryTerms || null,
    overallDiscountBps: Math.round(Number(overallDiscountPct.replace(",", ".")) * 100),
    lines: lines.map((line) => ({
      productId: line.productId || null,
      name: line.name,
      quantityMilli: parseQty(line.quantity),
      unitNetMinor: parseAmount(line.unitPrice),
      discountBps: Math.round(Number(line.discountPct.replace(",", ".")) * 100),
      vatRate: line.vatRate,
    })),
  });

  const editOffer = (offer: Offer) => {
    setEditingOfferId(offer.id);
    setCounterpartyId(offer.counterpartyId ?? "");
    setOpportunityId(offer.opportunityId ?? "");
    setBuyerName(offer.buyerName);
    setBuyerEmail(offer.buyerEmail ?? "");
    setCurrency(offer.currency);
    setValidUntil(offer.validUntil);
    setPaymentTermsDays(offer.paymentTermsDays === null ? "" : String(offer.paymentTermsDays));
    setDeliveryTerms(offer.deliveryTerms ?? "");
    setOverallDiscountPct(String(offer.overallDiscountBps / 100));
    setLines(offer.lines.map((line) => ({
      productId: line.productId ?? "",
      name: line.name,
      quantity: String(line.quantityMilli / 1000),
      unitPrice: String(line.unitNetMinor / 100),
      discountPct: String(line.discountBps / 100),
      vatRate: line.vatRate,
    })));
  };

  const sendOffer = async (offer: Offer) => {
    const result = await act(
      { action: "offer-send", offerId: offer.id, recipientEmail: offer.buyerEmail },
      ph("Oferta wysłana — link akceptacji utworzony."),
    );
    const sent = result?.result as
      { acceptanceUrl?: string; emailStatus?: string } | undefined;
    if (sent?.acceptanceUrl) {
      setNotice(
        ph("Link akceptacji: {0} (e-mail: {1})", sent.acceptanceUrl, sent.emailStatus ?? ""),
      );
    }
  };

  const printOffer = (offer: Offer) => {
    window.open(
      `/api/sales?organizationId=${organizationId}&offerId=${offer.id}&format=html`,
      "_blank",
    );
  };

  const order = data?.orders.find((o) => o.id === selectedOrder) ?? null;
  const fulfillLines = (kind: "delivered" | "invoiced") =>
    (order?.lines ?? [])
      .map((line) => {
        const remaining =
          line.quantityMilli -
          (kind === "delivered" ? line.deliveredQuantityMilli : line.invoicedQuantityMilli);
        const wanted = fulfillQty[line.id];
        const quantityMilli =
          wanted === undefined || wanted === ""
            ? remaining
            : parseQty(wanted);
        return { orderLineId: line.id, quantityMilli, productId: line.productId };
      })
      .filter((line) => line.quantityMilli > 0)
      .filter((line) => kind === "invoiced" || line.productId)
      .map(({ orderLineId, quantityMilli }) => ({ orderLineId, quantityMilli }));

  return (
    <main id="main" tabIndex={-1}>
      <h1>{ph("Oferty i zamówienia sprzedaży")}</h1>
      <p>
        {ph("Oferty OFE z rabatami i cennikami, publiczny link akceptacji z dowodem, zamówienia z rezerwacją stanu, częściowym WZ i fakturą częściową albo zaliczkową ZAL.")}
      </p>
      {organizations.length > 1 ? (
        <label>
          {ph("Organizacja")}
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
      ) : null}
      {error ? <div className="form-error" role="alert">{error}</div> : null}
      {notice ? <div role="status">{notice}</div> : null}
      {!data ? <p>{ph("Wczytywanie sprzedaży…")}</p> : (
        <>
          <section>
            <h2>{ph("Analityka ofert i backlog")}</h2>
            <ul className="modules">
              <li>
                <strong>{ph("Konwersja ofert: {0}", data.analytics.conversionPct === null ? "—" : `${data.analytics.conversionPct}%`)}</strong>
                <span>
                  {ph("ofert: {0}", data.analytics.total)}
                  {" · "}{ph("średnia wartość brutto: {0}", data.analytics.averageGrossMinor === null ? "—" : money(data.analytics.averageGrossMinor))}
                  {" · "}{ph("średni czas akceptacji: {0} h", data.analytics.averageAcceptanceHours ?? "—")}
                </span>
              </li>
              <li>
                <strong>{ph("Backlog netto: {0}", money(data.analytics.backlogNetMinor))}</strong>
                <span>
                  {ph("otwarte zamówienia: {0}", data.analytics.openOrders)}
                  {" · "}{ph("po terminie dostawy: {0}", data.analytics.overdueOrders)}
                </span>
              </li>
              {data.analytics.lostReasons.map((lost) => (
                <li key={lost.reason}>
                  <strong>{ph("Utracone: {0}", lost.reason)}</strong>
                  <span>{ph("ofert: {0}", lost.count)}</span>
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => void act(
                { action: "offer-remind" },
                ph("Przypomnienia o wygasających ofertach przetworzone."),
              )}
            >
              {ph("Wyślij przypomnienia o wygasających ofertach")}
            </button>
          </section>

          <section>
            <h2>{editingOfferId ? ph("Edycja oferty") : ph("Nowa oferta albo zamówienie")}</h2>
            <p>
              {ph("Pusta cena pozycji oznacza cenę z cennika segmentu, promocji albo karty produktu. Edycja wysłanej oferty tworzy nową wersję i unieważnia poprzedni link.")}
            </p>
            <label>
              {ph("Kontrahent z CRM")}
              <select value={counterpartyId} onChange={(e) => setCounterpartyId(e.target.value)}>
                <option value="">{ph("— ręcznie —")}</option>
                {data.counterparties.map((cp) => (
                  <option key={cp.id} value={cp.id}>
                    {cp.name}{cp.segment ? ` (${cp.segment})` : ""}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {ph("Szansa sprzedaży (pipeline)")}
              <select value={opportunityId} onChange={(e) => setOpportunityId(e.target.value)}>
                <option value="">{ph("— brak —")}</option>
                {data.opportunities.map((opp) => (
                  <option key={opp.id} value={opp.id}>
                    {opp.title} · {money(opp.valueMinor, opp.currency)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {ph("Nazwa nabywcy")}
              <input value={buyerName} onChange={(e) => setBuyerName(e.target.value)} />
            </label>
            <label>
              {ph("E-mail nabywcy")}
              <input value={buyerEmail} onChange={(e) => setBuyerEmail(e.target.value)} type="email" />
            </label>
            <label>
              {ph("Waluta")}
              <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
                <option value="PLN">PLN</option>
                <option value="EUR">EUR</option>
                <option value="USD">USD</option>
              </select>
            </label>
            <label>
              {ph("Ważna do")}
              <input value={validUntil} onChange={(e) => setValidUntil(e.target.value)} type="date" />
            </label>
            <label>
              {ph("Termin płatności (dni)")}
              <input value={paymentTermsDays} onChange={(e) => setPaymentTermsDays(e.target.value)} inputMode="numeric" />
            </label>
            <label>
              {ph("Warunki dostawy")}
              <input value={deliveryTerms} onChange={(e) => setDeliveryTerms(e.target.value)} />
            </label>
            <label>
              {ph("Rabat całościowy (%)")}
              <input value={overallDiscountPct} onChange={(e) => setOverallDiscountPct(e.target.value)} inputMode="decimal" />
            </label>
            <label>
              {ph("Planowana dostawa zamówienia")}
              <input value={expectedDelivery} onChange={(e) => setExpectedDelivery(e.target.value)} type="date" />
            </label>
            {lines.map((line, index) => (
              <fieldset key={index}>
                <legend>{ph("Pozycja {0}", index + 1)}</legend>
                <label>
                  {ph("Produkt")}
                  <select
                    value={line.productId}
                    onChange={(e) => {
                      const next = [...lines];
                      const product = data.products.find((p) => p.id === e.target.value);
                      next[index] = {
                        ...line,
                        productId: e.target.value,
                        name: product ? product.name : line.name,
                        vatRate: product ? product.vatRate : line.vatRate,
                      };
                      setLines(next);
                    }}
                  >
                    <option value="">{ph("— usługa / ręcznie —")}</option>
                    {data.products.map((product) => (
                      <option key={product.id} value={product.id}>
                        {product.sku} · {product.name} · {ph("wolne {0}", qty(product.availableMilli))}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {ph("Nazwa pozycji")}
                  <input
                    value={line.name}
                    onChange={(e) => {
                      const next = [...lines];
                      next[index] = { ...line, name: e.target.value };
                      setLines(next);
                    }}
                  />
                </label>
                <label>
                  {ph("Ilość")}
                  <input
                    value={line.quantity}
                    onChange={(e) => {
                      const next = [...lines];
                      next[index] = { ...line, quantity: e.target.value };
                      setLines(next);
                    }}
                    inputMode="decimal"
                  />
                </label>
                <label>
                  {ph("Cena netto (pusta = cennik)")}
                  <input
                    value={line.unitPrice}
                    onChange={(e) => {
                      const next = [...lines];
                      next[index] = { ...line, unitPrice: e.target.value };
                      setLines(next);
                    }}
                    inputMode="decimal"
                  />
                </label>
                <label>
                  {ph("Rabat pozycji (%)")}
                  <input
                    value={line.discountPct}
                    onChange={(e) => {
                      const next = [...lines];
                      next[index] = { ...line, discountPct: e.target.value };
                      setLines(next);
                    }}
                    inputMode="decimal"
                  />
                </label>
                <label>
                  {ph("Stawka VAT")}
                  <select
                    value={line.vatRate}
                    onChange={(e) => {
                      const next = [...lines];
                      next[index] = { ...line, vatRate: e.target.value };
                      setLines(next);
                    }}
                  >
                    <option value="23">23%</option>
                    <option value="8">8%</option>
                    <option value="5">5%</option>
                    <option value="0">0%</option>
                    <option value="zw">zw</option>
                  </select>
                </label>
                {lines.length > 1 ? (
                  <button
                    type="button"
                    onClick={() => setLines(lines.filter((_, i) => i !== index))}
                  >
                    {ph("Usuń pozycję")}
                  </button>
                ) : null}
              </fieldset>
            ))}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" onClick={() => setLines([...lines, emptyLine()])}>
                {ph("Dodaj pozycję")}
              </button>
              {editingOfferId ? (
                <>
                  <button
                    type="button"
                    onClick={() => void act(
                      { action: "offer-update", offerId: editingOfferId, ...formBody() },
                      ph("Oferta zapisana."),
                    ).then(() => setEditingOfferId(""))}
                  >
                    {ph("Zapisz ofertę")}
                  </button>
                  <button type="button" onClick={() => setEditingOfferId("")}>
                    {ph("Anuluj edycję")}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void act(
                      { action: "offer-create", ...formBody() },
                      ph("Oferta utworzona jako szkic."),
                    )}
                  >
                    {ph("Utwórz ofertę")}
                  </button>
                  <button
                    type="button"
                    onClick={() => void act(
                      {
                        action: "order-create", ...formBody(),
                        expectedDeliveryDate: expectedDelivery || null,
                        reserve: true,
                      },
                      ph("Zamówienie utworzone z próbą rezerwacji stanu."),
                    )}
                  >
                    {ph("Utwórz zamówienie i zarezerwuj")}
                  </button>
                </>
              )}
            </div>
          </section>

          <section>
            <h2>{ph("Oferty")}</h2>
            {data.offers.length === 0 ? <p>{ph("Brak ofert.")}</p> : (
              <ul className="modules">
                {data.offers.map((offer) => (
                  <li key={offer.id}>
                    <strong>
                      {offer.number} · {offer.buyerName} · {money(offer.grossMinor, offer.currency)}
                    </strong>
                    <span>
                      {ph("status: {0}", offer.status)}
                      {" · "}{ph("wersja {0}", offer.version)}
                      {" · "}{ph("ważna do {0}", offer.validUntil)}
                      {offer.discountMinor > 0
                        ? ` · ${ph("rabaty −{0}", money(offer.discountMinor, offer.currency))}`
                        : ""}
                      {offer.acceptanceName
                        ? ` · ${ph("zaakceptował: {0}", offer.acceptanceName)}`
                        : ""}
                      {offer.rejectionReason
                        ? ` · ${ph("powód odrzucenia: {0}", offer.rejectionReason)}`
                        : ""}
                      {offer.versions.length > 0
                        ? ` · ${ph("poprzednie wersje: {0}", offer.versions.map((v) => v.version).join(", "))}`
                        : ""}
                    </span>
                    {offer.marginWarnings.map((warning) => (
                      <span key={warning.name}>
                        {ph("Marża poniżej minimum: {0} ({1}% < {2}%)",
                          warning.name,
                          (warning.marginBps / 100).toFixed(1),
                          (warning.minMarginBps / 100).toFixed(1))}
                      </span>
                    ))}
                    <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {["draft", "sent", "viewed"].includes(offer.status) ? (
                        <>
                          <button type="button" onClick={() => editOffer(offer)}>
                            {ph("Edytuj")}
                          </button>
                          <button type="button" onClick={() => void sendOffer(offer)}>
                            {ph("Wyślij link akceptacji")}
                          </button>
                        </>
                      ) : null}
                      <button type="button" onClick={() => printOffer(offer)}>
                        {ph("Drukuj ofertę")}
                      </button>
                      <button
                        type="button"
                        onClick={() => void act(
                          { action: "offer-clone", offerId: offer.id },
                          ph("Oferta sklonowana do nowego szkicu."),
                        )}
                      >
                        {ph("Klonuj")}
                      </button>
                      {offer.status === "accepted" && !offer.convertedOrderId ? (
                        <button
                          type="button"
                          onClick={() => void act(
                            {
                              action: "offer-convert", offerId: offer.id,
                              expectedDeliveryDate: expectedDelivery || null,
                              reserve: true,
                            },
                            ph("Zamówienie utworzone z oferty z próbą rezerwacji."),
                          )}
                        >
                          {ph("Utwórz zamówienie")}
                        </button>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <h2>{ph("Zamówienia sprzedaży")}</h2>
            {data.orders.length === 0 ? <p>{ph("Brak zamówień.")}</p> : (
              <>
                <label>
                  {ph("Zamówienie")}
                  <select value={selectedOrder} onChange={(e) => setSelectedOrder(e.target.value)}>
                    {data.orders.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.number} · {o.buyerName} · {money(o.grossMinor, o.currency)} · {o.status}
                        {o.overdue ? ` · ${ph("po terminie")}` : ""}
                      </option>
                    ))}
                  </select>
                </label>
                {order ? (
                  <>
                    <p>
                      {ph("Status realizacji: {0}", order.status)}
                      {" · "}{ph("backlog netto: {0}", money(order.backlogNetMinor, order.currency))}
                      {" · "}{ph("zaliczki brutto: {0}", money(order.advancesGrossMinor, order.currency))}
                      {" · "}{ph("pozostało brutto: {0}", money(order.remainingGrossMinor, order.currency))}
                      {order.expectedDeliveryDate
                        ? ` · ${ph("planowana dostawa: {0}", order.expectedDeliveryDate)}`
                        : ""}
                    </p>
                    <ul className="modules">
                      {order.lines.map((line) => (
                        <li key={line.id}>
                          <strong>{line.name}</strong>
                          <span>
                            {ph("zamówiono {0}", qty(line.quantityMilli))}
                            {" · "}{ph("wydano {0}", qty(line.deliveredQuantityMilli))}
                            {" · "}{ph("zafakturowano {0}", qty(line.invoicedQuantityMilli))}
                            {" · "}{ph("zarezerwowano {0}", qty(line.reservedQuantityMilli))}
                            {" · "}{money(line.grossMinor, order.currency)}
                          </span>
                          <label>
                            {ph("Ilość do realizacji (pusta = cała reszta)")}
                            <input
                              value={fulfillQty[line.id] ?? ""}
                              onChange={(e) =>
                                setFulfillQty({ ...fulfillQty, [line.id]: e.target.value })}
                              inputMode="decimal"
                            />
                          </label>
                        </li>
                      ))}
                    </ul>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        onClick={() => void act(
                          { action: "order-reserve", orderId: order.id },
                          ph("Stan zarezerwowany dla zamówienia."),
                        )}
                      >
                        {ph("Rezerwuj stan")}
                      </button>
                      <button
                        type="button"
                        onClick={() => void act(
                          { action: "order-reserve", orderId: order.id, allowPartial: true },
                          ph("Stan zarezerwowany częściowo, braki jawne w odpowiedzi."),
                        )}
                      >
                        {ph("Rezerwuj częściowo")}
                      </button>
                      <button
                        type="button"
                        onClick={() => void act(
                          { action: "order-release", orderId: order.id },
                          ph("Rezerwacje zwolnione."),
                        )}
                      >
                        {ph("Zwolnij rezerwacje")}
                      </button>
                      <button
                        type="button"
                        onClick={() => void act(
                          { action: "order-wz", orderId: order.id, lines: fulfillLines("delivered") },
                          ph("WZ wystawione, COGS propozycją dekretacji."),
                        )}
                      >
                        {ph("Wystaw WZ (częściowe)")}
                      </button>
                      <button
                        type="button"
                        onClick={() => void act(
                          { action: "order-invoice", orderId: order.id, lines: fulfillLines("invoiced") },
                          ph("Faktura częściowa utworzona."),
                        )}
                      >
                        {ph("Fakturuj częściowo")}
                      </button>
                      <button
                        type="button"
                        onClick={() => void act(
                          { action: "order-cancel", orderId: order.id },
                          ph("Zamówienie anulowane, rezerwacje zwolnione."),
                        )}
                      >
                        {ph("Anuluj zamówienie")}
                      </button>
                    </div>
                    <label>
                      {ph("Zaliczka brutto do faktury ZAL")}
                      <input
                        value={advanceAmount}
                        onChange={(e) => setAdvanceAmount(e.target.value)}
                        inputMode="decimal"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => void act(
                        {
                          action: "order-advance", orderId: order.id,
                          advanceGrossMinor: parseAmount(advanceAmount) ?? 0,
                        },
                        ph("Faktura zaliczkowa ZAL utworzona."),
                      )}
                    >
                      {ph("Wystaw ZAL")}
                    </button>
                  </>
                ) : null}
              </>
            )}
          </section>

          <section>
            <h2>{ph("Cenniki")}</h2>
            <p>
              {ph("Cennik segmentu wygrywa z ogólnym, promocja z datami z ceną stałą, a wyższy próg ilościowy z niższym.")}
            </p>
            <label>
              {ph("Nazwa cennika")}
              <input value={priceListName} onChange={(e) => setPriceListName(e.target.value)} />
            </label>
            <label>
              {ph("Segment kontrahentów (pusty = ogólny)")}
              <input value={priceListSegment} onChange={(e) => setPriceListSegment(e.target.value)} />
            </label>
            <button
              type="button"
              onClick={() => void act(
                {
                  action: "price-list", name: priceListName,
                  segment: priceListSegment || null, currency,
                },
                ph("Cennik utworzony."),
              )}
            >
              {ph("Utwórz cennik")}
            </button>
            <label>
              {ph("Cennik pozycji")}
              <select value={priceItemList} onChange={(e) => setPriceItemList(e.target.value)}>
                {data.priceLists.map((list) => (
                  <option key={list.id} value={list.id}>
                    {list.name}{list.segment ? ` (${list.segment})` : ""} · {list.currency}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {ph("Produkt cennika")}
              <select value={priceItemProduct} onChange={(e) => setPriceItemProduct(e.target.value)}>
                {data.products.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.sku} · {product.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {ph("Cena netto cennika")}
              <input value={priceItemPrice} onChange={(e) => setPriceItemPrice(e.target.value)} inputMode="decimal" />
            </label>
            <label>
              {ph("Próg ilościowy (rabat ilościowy)")}
              <input value={priceItemMinQty} onChange={(e) => setPriceItemMinQty(e.target.value)} inputMode="decimal" />
            </label>
            <label>
              {ph("Promocja od")}
              <input value={priceItemFrom} onChange={(e) => setPriceItemFrom(e.target.value)} type="date" />
            </label>
            <label>
              {ph("Promocja do")}
              <input value={priceItemTo} onChange={(e) => setPriceItemTo(e.target.value)} type="date" />
            </label>
            <button
              type="button"
              onClick={() => void act(
                {
                  action: "price-item", priceListId: priceItemList,
                  productId: priceItemProduct,
                  unitNetMinor: parseAmount(priceItemPrice) ?? -1,
                  minQuantityMilli: parseQty(priceItemMinQty || "0"),
                  validFrom: priceItemFrom || null,
                  validTo: priceItemTo || null,
                },
                ph("Pozycja cennika dodana."),
              )}
            >
              {ph("Dodaj pozycję cennika")}
            </button>
            <ul className="modules">
              {data.priceLists.map((list) => (
                <li key={list.id}>
                  <strong>{list.name}{list.segment ? ` (${list.segment})` : ""} · {list.currency}</strong>
                  <span>
                    {list.items.length === 0
                      ? ph("brak pozycji")
                      : list.items.map((item) =>
                          `${item.sku}: ${money(item.unitNetMinor, list.currency)}` +
                          (item.minQuantityMilli > 0 ? ` ${ph("od {0} jedn.", qty(item.minQuantityMilli))}` : "") +
                          (item.validFrom || item.validTo
                            ? ` (${item.validFrom ?? "…"}–${item.validTo ?? "…"})`
                            : ""),
                        ).join(" · ")}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h2>{ph("Ustawienia sprzedaży i strażnik marży")}</h2>
            <label>
              {ph("Minimalna marża (%)")}
              <input value={marginPct} onChange={(e) => setMarginPct(e.target.value)} inputMode="decimal" />
            </label>
            <label>
              {ph("Tryb strażnika marży")}
              <select value={marginMode} onChange={(e) => setMarginMode(e.target.value)}>
                <option value="warn">{ph("ostrzegaj")}</option>
                <option value="block">{ph("blokuj")}</option>
              </select>
            </label>
            <label>
              {ph("Domyślna ważność oferty (dni)")}
              <input value={validityDays} onChange={(e) => setValidityDays(e.target.value)} inputMode="numeric" />
            </label>
            <label>
              {ph("Przypomnienie przed wygaśnięciem (dni)")}
              <input value={reminderDays} onChange={(e) => setReminderDays(e.target.value)} inputMode="numeric" />
            </label>
            <button
              type="button"
              onClick={() => void act(
                {
                  action: "settings",
                  minMarginBps: Math.round(Number(marginPct.replace(",", ".")) * 100),
                  marginMode,
                  offerValidityDays: Number(validityDays),
                  reminderDaysBefore: Number(reminderDays),
                },
                ph("Ustawienia sprzedaży zapisane."),
              )}
            >
              {ph("Zapisz ustawienia")}
            </button>
          </section>
        </>
      )}
    </main>
  );
}

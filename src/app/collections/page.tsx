"use client";

import { ph } from "@/app/i18n-client";
import { useCallback, useEffect, useState } from "react";
import { formatMoney } from "@/domain/money";

interface Organization { id: string; legalName: string; kind: string }
interface Item {
  invoiceId: string; caseId: string | null; number: string;
  buyerName: string; buyerNip: string | null;
  counterpartyEmail: string | null; dueDate: string; daysOverdue: number;
  grossMinor: number; openPrincipalMinor: number;
  unchargedInterestMinor: number | null;
  interestRateMissing: string | null;
  openCostsMinor: number; totalDueMinor: number;
  compensation: { eur: number; amountMinor: number | null; fxMissing: boolean } | null;
  caseStatus: string;
  badDebt: { eligible: boolean; reliefDate: string; status: string; vatMinor: number; reason: string };
}
interface Data {
  asOf: string;
  settings: { enabled: boolean; interestKind: string; includeCompensation: boolean; allocationOrder: string };
  items: Item[];
  sequences: { id: string | null; counterpartyName: string | null; name: string; enabled: boolean; steps: unknown[]; isDefaultTemplate: boolean }[];
  reminders: { id: string; invoiceNumber: string; stepOffsetDays: number; tone: string; status: string; recipientEmail: string | null; subject: string | null; skipReason: string | null; error: string | null }[];
  charges: { id: string; invoiceNumber: string; kind: string; amountMinor: number; paidMinor: number; status: string; evidenceId: string | null }[];
  payments: { id: string; invoiceNumber: string; amountMinor: number; paidOn: string; allocation: Record<string, number> }[];
  promises: { id: string; invoiceNumber: string; promisedDate: string; amountMinor: number | null; status: string }[];
  installments: { id: string; invoiceNumber: string; ordinal: number; dueDate: string; amountMinor: number; paidMinor: number; status: string }[];
  escalations: { id: string; invoiceNumber: string; target: string; evidenceId: string | null; status: string }[];
  analytics: {
    aging: Record<string, number>; openTotalMinor: number;
    overdueTotalMinor: number; overdueCount: number;
    remindersSent: number; reminderEffectivenessPct: number | null;
    recoveredMinor: number; dsoDays: number | null;
    badDebtEligibleCount: number; badDebtEligibleVatMinor: number;
  };
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}
const money = (minor: number) => formatMoney({ minor, currency: "PLN" });

export default function CollectionsPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [data, setData] = useState<Data | null>(null);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [paymentAmount, setPaymentAmount] = useState("");
  const [promiseDate, setPromiseDate] = useState("");
  const [installmentCount, setInstallmentCount] = useState("3");
  const [installmentDate, setInstallmentDate] = useState("");
  const [stepsJson, setStepsJson] = useState("");

  const load = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const loaded = await fetchJson<Data>(`/api/collections?organizationId=${orgId}`);
    setData(loaded);
    if (!selected && loaded.items[0]) setSelected(loaded.items[0].invoiceId);
    const def = loaded.sequences.find((s) => !s.counterpartyName);
    if (def) setStepsJson(JSON.stringify(def.steps, null, 2));
  }, [selected]);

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
      const result = await fetchJson<Record<string, unknown>>("/api/collections", {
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

  const item = data?.items.find((i) => i.invoiceId === selected) ?? null;

  const openDemand = async () => {
    const result = await act(
      { action: "demand", invoiceId: selected },
      ph("Wezwanie przedsądowe wygenerowane z Evidence ID."),
    );
    const html = (result?.result as { html?: string } | undefined)?.html;
    if (html) {
      const win = window.open("", "_blank");
      if (win) { win.document.write(html); win.document.close(); }
    }
  };

  return (
    <main id="main" tabIndex={-1}>
      <h1>{ph("Windykacja i przypomnienia")}</h1>
      <p>
        {ph("Sekwencje przypomnień z eskalacją tonu, odsetki ustawowe i handlowe ze stawek obwieszczeń, rekompensata 40/70/100 EUR, noty odsetkowe, alokacja wpłat, obietnice, plany ratalne, wezwania i ulga na złe długi VAT. Automatyczna wysyłka wyłącznie mandatem PCAFE — skan tworzy operacje do akceptacji albo wykonania w mandacie.")}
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
      {notice && <p role="status">{notice}</p>}
      {!data ? <p>{ph("Ładowanie…")}</p> : (
        <>
          <section>
            <h2>{ph("Ustawienia windykacji")}</h2>
            <label>
              <input
                type="checkbox"
                checked={data.settings.enabled}
                onChange={(e) => void act(
                  { action: "settings", ...data.settings, enabled: e.target.checked },
                  ph("Ustawienia windykacji zapisane."),
                )}
              />
              {ph("Sekwencje przypomnień włączone")}
            </label>
            <label>
              {ph("Rodzaj odsetek")}
              <select
                value={data.settings.interestKind}
                onChange={(e) => void act(
                  { action: "settings", ...data.settings, interestKind: e.target.value },
                  ph("Ustawienia windykacji zapisane."),
                )}
              >
                <option value="commercial">{ph("transakcje handlowe (NBP + 10 pp)")}</option>
                <option value="statutory">{ph("ustawowe za opóźnienie (NBP + 5,5 pp)")}</option>
              </select>
            </label>
            <label>
              {ph("Kolejność alokacji wpłat")}
              <select
                value={data.settings.allocationOrder}
                onChange={(e) => void act(
                  { action: "settings", ...data.settings, allocationOrder: e.target.value },
                  ph("Ustawienia windykacji zapisane."),
                )}
              >
                <option value="costs-interest-principal">{ph("koszty → odsetki → kapitał")}</option>
                <option value="interest-costs-principal">{ph("odsetki → koszty → kapitał")}</option>
                <option value="principal-interest-costs">{ph("kapitał → odsetki → koszty")}</option>
                <option value="principal-costs-interest">{ph("kapitał → koszty → odsetki")}</option>
              </select>
            </label>
            <button
              type="button"
              onClick={() => void act(
                { action: "run" },
                ph("Skan sekwencji zakończony — wymagalne kroki utworzyły operacje PCAFE."),
              )}
            >
              {ph("Uruchom skan sekwencji (PCAFE)")}
            </button>
          </section>

          <section>
            <h2>{ph("Analityka należności")}</h2>
            <ul className="modules">
              <li><strong>{ph("Otwarte należności")}</strong><span>{money(data.analytics.openTotalMinor)}</span></li>
              <li><strong>{ph("Po terminie")}</strong><span>{money(data.analytics.overdueTotalMinor)} · {data.analytics.overdueCount} {ph("faktur")}</span></li>
              <li><strong>{ph("Ponad 90 dni")}</strong><span>{money(data.analytics.aging.over90Minor ?? 0)}</span></li>
              <li><strong>DSO</strong><span>{data.analytics.dsoDays === null ? ph("brak danych") : `${data.analytics.dsoDays} ${ph("dni")}`}</span></li>
              <li><strong>{ph("Skuteczność przypomnień")}</strong><span>{data.analytics.remindersSent} {ph("wysłanych")}{data.analytics.reminderEffectivenessPct !== null ? ` · ${data.analytics.reminderEffectivenessPct}% ${ph("z wpłatą w 14 dni")}` : ""}</span></li>
              <li><strong>{ph("Odzyskane wpłaty")}</strong><span>{money(data.analytics.recoveredMinor)}</span></li>
              <li><strong>{ph("Ulga na złe długi VAT")}</strong><span>{data.analytics.badDebtEligibleCount} {ph("faktur")} · {money(data.analytics.badDebtEligibleVatMinor)} VAT</span></li>
            </ul>
          </section>

          <section>
            <h2>{ph("Kolejka należności")}</h2>
            {data.items.length === 0 ? (
              <p>{ph("Brak otwartych należności — kolejka windykacyjna jest pusta.")}</p>
            ) : (
              <ul className="modules">
                {data.items.map((i) => (
                  <li key={i.invoiceId}>
                    <strong>{i.number} · {i.buyerName}</strong>
                    <span>
                      {ph("termin")} {i.dueDate} · {i.daysOverdue} {ph("dni po terminie")} ·{" "}
                      {ph("kapitał")} {money(i.openPrincipalMinor)} ·{" "}
                      {ph("odsetki")} {i.unchargedInterestMinor === null ? ph("brak stawki") : money(i.unchargedInterestMinor)} ·{" "}
                      {ph("razem")} {money(i.totalDueMinor)} · {ph("status sprawy")}: {i.caseStatus}
                      {i.compensation ? ` · ${ph("rekompensata")} ${i.compensation.eur} EUR${i.compensation.amountMinor !== null ? ` (${money(i.compensation.amountMinor)})` : ` (${ph("brak kursu NBP")})`}` : ""}
                      {i.badDebt.eligible && i.badDebt.status === "none" ? ` · ${ph("ulga 89a dostępna")}` : ""}
                    </span>
                    <button type="button" onClick={() => setSelected(i.invoiceId)}>
                      {ph("Wybierz sprawę")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {item && (
            <section>
              <h2>{ph("Sprawa")}: {item.number} · {item.buyerName}</h2>
              {item.interestRateMissing && <p role="alert">{item.interestRateMissing}</p>}
              <div>
                <button type="button" onClick={() => void act(
                  { action: "send-reminder", invoiceId: selected },
                  ph("Przypomnienie wysłane i zapisane w dzienniku."),
                )}>{ph("Wyślij przypomnienie teraz")}</button>
                <button type="button" onClick={() => void act(
                  { action: "interest-note", invoiceId: selected, includeCompensation: false },
                  ph("Nota odsetkowa wystawiona z Evidence ID i propozycją dekretacji."),
                )}>{ph("Wystaw notę odsetkową")}</button>
                <button type="button" onClick={() => void act(
                  { action: "interest-note", invoiceId: selected, includeCompensation: true },
                  ph("Nota odsetkowa z rekompensatą wystawiona."),
                )}>{ph("Nota z rekompensatą EUR")}</button>
                <button type="button" onClick={() => void openDemand()}>
                  {ph("Wezwanie przedsądowe (HTML/PDF)")}
                </button>
                <button type="button" onClick={() => void act(
                  { action: "escalate", invoiceId: selected, target: "external-collector" },
                  ph("Pakiet eskalacji przygotowany z dowodami."),
                )}>{ph("Eskaluj do windykacji zewnętrznej")}</button>
                <button type="button" onClick={() => void act(
                  { action: "escalate", invoiceId: selected, target: "lawyer" },
                  ph("Pakiet eskalacji przygotowany z dowodami."),
                )}>{ph("Eskaluj do prawnika")}</button>
              </div>
              <div>
                <label>
                  {ph("Wpłata częściowa (zł)")}
                  <input value={paymentAmount} onChange={(e) => setPaymentAmount(e.target.value)} inputMode="decimal" />
                </label>
                <button type="button" onClick={() => void act(
                  {
                    action: "payment", invoiceId: selected,
                    amountMinor: Math.round(Number(paymentAmount.replace(",", ".")) * 100),
                  },
                  ph("Wpłata zaksięgowana z alokacją koszty/odsetki/kapitał."),
                )}>{ph("Zaksięguj wpłatę")}</button>
              </div>
              <div>
                <label>
                  {ph("Obietnica płatności do")}
                  <input type="date" value={promiseDate} onChange={(e) => setPromiseDate(e.target.value)} />
                </label>
                <button type="button" onClick={() => void act(
                  { action: "promise", invoiceId: selected, promisedDate: promiseDate },
                  ph("Obietnica zapisana — sekwencja wstrzymana do terminu."),
                )}>{ph("Zapisz obietnicę")}</button>
                <button type="button" onClick={() => void act(
                  { action: "dispute", invoiceId: selected, note: ph("Oznacz spór") },
                  ph("Spór oznaczony — sekwencja wstrzymana."),
                )}>{ph("Oznacz spór")}</button>
                <button type="button" onClick={() => void act(
                  { action: "pause", invoiceId: selected, note: ph("Wstrzymaj") },
                  ph("Windykacja wstrzymana."),
                )}>{ph("Wstrzymaj")}</button>
                <button type="button" onClick={() => void act(
                  { action: "resume", invoiceId: selected },
                  ph("Windykacja wznowiona."),
                )}>{ph("Wznów")}</button>
              </div>
              <div>
                <label>
                  {ph("Liczba rat")}
                  <input value={installmentCount} onChange={(e) => setInstallmentCount(e.target.value)} inputMode="numeric" />
                </label>
                <label>
                  {ph("Pierwsza rata")}
                  <input type="date" value={installmentDate} onChange={(e) => setInstallmentDate(e.target.value)} />
                </label>
                <button type="button" onClick={() => void act(
                  {
                    action: "installments", invoiceId: selected,
                    count: Number(installmentCount), firstDueDate: installmentDate,
                  },
                  ph("Plan ratalny utworzony."),
                )}>{ph("Utwórz plan ratalny")}</button>
              </div>
              <div>
                <p>
                  {ph("Ulga na złe długi")}: {item.badDebt.reason} ({ph("status")}: {item.badDebt.status})
                </p>
                <button type="button" onClick={() => void act(
                  { action: "bad-debt", invoiceId: selected, badDebtAction: "apply" },
                  ph("Ulga oznaczona jako zastosowana — dane do korekty JPK gotowe."),
                )}>{ph("Oznacz ulgę 89a jako zastosowaną")}</button>
                <button type="button" onClick={() => void act(
                  { action: "bad-debt", invoiceId: selected, badDebtAction: "reverse" },
                  ph("Ulga oznaczona do odwrócenia po uregulowaniu."),
                )}>{ph("Odwróć ulgę 89a")}</button>
              </div>
            </section>
          )}

          <section>
            <h2>{ph("Sekwencja przypomnień organizacji")}</h2>
            <p>{ph("Kroki JSON: offsetDays względem terminu (ujemny = przed terminem), tone friendly/firm/final, szablony PL/EN z polami {numer} {kwota} {termin} {kontrahent} {dni} {odsetki} {razem}. Sekwencję per kontrahent ustawisz przez API.")}</p>
            <textarea
              value={stepsJson}
              onChange={(e) => setStepsJson(e.target.value)}
              rows={14}
              style={{ width: "100%" }}
            />
            <button type="button" onClick={() => {
              try {
                void act(
                  { action: "sequence", steps: JSON.parse(stepsJson) },
                  ph("Sekwencja przypomnień zapisana."),
                );
              } catch {
                setError(ph("Nieprawidłowy JSON sekwencji."));
              }
            }}>{ph("Zapisz sekwencję")}</button>
            <ul className="modules">
              {data.sequences.map((s, idx) => (
                <li key={s.id ?? `default-${idx}`}>
                  <strong>{s.name}{s.counterpartyName ? ` · ${s.counterpartyName}` : ""}</strong>
                  <span>{s.steps.length} {ph("kroków")}{s.isDefaultTemplate ? ` · ${ph("szablon domyślny")}` : ""}</span>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h2>{ph("Dziennik przypomnień")}</h2>
            {data.reminders.length === 0 ? <p>{ph("Brak wysyłek w dzienniku.")}</p> : (
              <ul className="modules">
                {data.reminders.map((r) => (
                  <li key={r.id}>
                    <strong>{r.invoiceNumber} · {r.stepOffsetDays} {ph("dni")} · {r.tone}</strong>
                    <span>{r.status}{r.recipientEmail ? ` · ${r.recipientEmail}` : ""}{r.skipReason ? ` · ${r.skipReason}` : ""}{r.error ? ` · ${r.error}` : ""}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <h2>{ph("Obciążenia, wpłaty, obietnice, raty, eskalacje")}</h2>
            <ul className="modules">
              {data.charges.map((c) => (
                <li key={c.id}><strong>{c.invoiceNumber} · {c.kind}</strong>
                  <span>{money(c.amountMinor)} · {ph("zapłacono")} {money(c.paidMinor)} · {c.status}{c.evidenceId ? ` · ${c.evidenceId}` : ""}</span></li>
              ))}
              {data.payments.map((p) => (
                <li key={p.id}><strong>{p.invoiceNumber} · {ph("wpłata")}</strong>
                  <span>{money(p.amountMinor)} · {p.paidOn} · {ph("koszty")} {money(p.allocation.costsMinor ?? 0)} / {ph("odsetki")} {money(p.allocation.interestMinor ?? 0)} / {ph("kapitał")} {money(p.allocation.principalMinor ?? 0)}</span></li>
              ))}
              {data.promises.map((p) => (
                <li key={p.id}><strong>{p.invoiceNumber} · {ph("obietnica")}</strong>
                  <span>{p.promisedDate} · {p.status}</span></li>
              ))}
              {data.installments.map((i) => (
                <li key={i.id}><strong>{i.invoiceNumber} · {ph("rata")} {i.ordinal}</strong>
                  <span>{i.dueDate} · {money(i.amountMinor)} · {i.status}</span></li>
              ))}
              {data.escalations.map((e) => (
                <li key={e.id}><strong>{e.invoiceNumber} · {ph("eskalacja")} {e.target}</strong>
                  <span>{e.status}{e.evidenceId ? ` · ${e.evidenceId}` : ""}</span></li>
              ))}
            </ul>
          </section>
        </>
      )}
    </main>
  );
}

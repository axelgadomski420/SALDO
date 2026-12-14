"use client";

import { ph } from "@/app/i18n-client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatMoney } from "@/domain/money";

interface Organization { id: string; legalName: string; kind: string }
interface Position { code: string; label: string; amountMinor: number }
interface Control { id: string; label: string; ok: boolean; severity: string; detail: string }
interface Adjustment {
  id: string; kind: string; category: string; amountMinor: number;
  justification: string; evidenceId: string | null;
}
interface Loss {
  id: string; lossYear: number; source: string;
  amountMinor: number; deductedMinor: number;
}
interface Saved {
  id: string; form: string; taxYear: number; status: string; version: number;
  correctionReason: string | null;
  payload: { summary: { taxMinor: number; payableMinor: number; overpaymentMinor: number } };
}
interface Preview {
  computation: {
    form: string; year: number; formVersion: string; deadline: string;
    summary: {
      revenueMinor: number; costsMinor: number; incomeMinor: number;
      lossMinor: number; deductionsMinor: number; baseRoundedMinor: number;
      rateBps: number | null; taxMinor: number; advancesPaidMinor: number;
      payableMinor: number; overpaymentMinor: number;
    };
    positions: Position[];
    controls: Control[];
    attachment: { kind: string | null; positions: Position[]; note: string };
    notes: string[];
  };
  adjustments: Adjustment[];
  losses: Loss[];
  saved: Saved[];
  dataSource: string;
  disclaimer: string;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}
const money = (minor: number) => formatMoney({ minor, currency: "PLN" });
const toMinor = (value: string) =>
  Math.round(Number(value.replace(",", ".")) * 100) || 0;


export default function AnnualTaxPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [year, setYear] = useState(() => new Date().getUTCFullYear() - 1);
  const [form, setForm] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [mfaCode, setMfaCode] = useState("");
  const [adjustment, setAdjustment] = useState({
    kind: "nkup", category: "other", amount: "", justification: "", evidenceId: "",
  });
  const [loss, setLoss] = useState({
    lossYear: String(new Date().getUTCFullYear() - 2),
    source: "other", amount: "", deducted: "",
  });

  const load = useCallback(async () => {
    if (!organizationId) return;
    const params = new URLSearchParams({ organizationId, year: String(year) });
    if (form) params.set("form", form);
    const data = await fetchJson<{ preview: Preview }>(
      `/api/tax/annual?${params.toString()}`,
    );
    setPreview(data.preview);
  }, [organizationId, year, form]);

  useEffect(() => {
    fetchJson<{ organizations: Organization[] }>("/api/organizations")
      .then((data) => {
        setOrganizations(data.organizations);
        if (data.organizations[0]) setOrganizationId(data.organizations[0].id);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load]);

  const post = async (body: Record<string, unknown>, okMessage: string) => {
    setError("");
    setMessage("");
    try {
      await fetchJson("/api/tax/annual", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, year, ...body }),
      });
      setMessage(okMessage);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const computation = preview?.computation;
  const currentForm = computation?.form ?? form;

  return (
    <main id="main" tabIndex={-1}>
      <p><Link href="/taxes">{ph("← Podatki")}</Link></p>
      <h1>{ph("Deklaracje roczne CIT-8 i PIT")}</h1>
      <p>
        {ph("CIT-8 z ksiąg roku z korektami NKUP i dochodami zwolnionymi, PIT-36, PIT-36L i PIT-28 dla JDG. Zatwierdzenie owner+MFA; podpis i wysyłka e-Deklaracji poza SALDO.")}
      </p>
      {error && <p role="alert">{error}</p>}
      {message && <p>{message}</p>}
      <label>
        {ph("Organizacja")}
        <select value={organizationId} onChange={(e) => setOrganizationId(e.target.value)}>
          {organizations.map((org) => (
            <option key={org.id} value={org.id}>{org.legalName}</option>
          ))}
        </select>
      </label>
      <label>
        {ph("Rok podatkowy")}
        <input type="number" value={year} onChange={(e) => setYear(Number(e.target.value))} />
      </label>
      <label>
        {ph("Formularz")}
        <select value={form} onChange={(e) => setForm(e.target.value)}>
          <option value="">{ph("Automatycznie z formy opodatkowania")}</option>
          <option value="cit-8">{ph("CIT-8 (spółka / NGO)")}</option>
          <option value="pit-36">{ph("PIT-36 (skala)")}</option>
          <option value="pit-36l">{ph("PIT-36L (liniowy 19%)")}</option>
          <option value="pit-28">{ph("PIT-28 (ryczałt)")}</option>
        </select>
      </label>

      {computation && preview && (
        <>
          <h2>{computation.formVersion} · {computation.year}</h2>
          <p>
            {ph("Termin złożenia")}: {computation.deadline} · {preview.dataSource}
          </p>
          <ul>
            <li>{ph("Przychody")}: {money(computation.summary.revenueMinor)}</li>
            <li>{ph("Koszty podatkowe")}: {money(computation.summary.costsMinor)}</li>
            <li>{ph("Dochód")}: {money(computation.summary.incomeMinor)}</li>
            <li>{ph("Strata")}: {money(computation.summary.lossMinor)}</li>
            <li>{ph("Odliczenia")}: {money(computation.summary.deductionsMinor)}</li>
            <li>{ph("Podstawa opodatkowania")}: {money(computation.summary.baseRoundedMinor)}</li>
            <li>{ph("Podatek należny")}: {money(computation.summary.taxMinor)}</li>
            <li>{ph("Zaliczki wpłacone")}: {money(computation.summary.advancesPaidMinor)}</li>
            <li>{ph("Do zapłaty")}: {money(computation.summary.payableMinor)}</li>
            <li>{ph("Nadpłata")}: {money(computation.summary.overpaymentMinor)}</li>
          </ul>

          <h3>{ph("Kontrole kompletności")}</h3>
          <ul>
            {computation.controls.map((control) => (
              <li key={control.id}>
                {control.ok ? "OK" : control.severity === "blocker" ? ph("BLOKADA") : ph("UWAGA")}
                {": "}{control.label} — {control.detail}
              </li>
            ))}
          </ul>

          <h3>{ph("Pozycje formularza")}</h3>
          <table>
            <thead>
              <tr><th>{ph("Kod")}</th><th>{ph("Pozycja")}</th><th>{ph("Kwota")}</th></tr>
            </thead>
            <tbody>
              {computation.positions.map((position) => (
                <tr key={position.code}>
                  <td>{position.code}</td>
                  <td>{position.label}</td>
                  <td>{money(position.amountMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>{computation.attachment.note}</p>
          {computation.notes.map((note) => <p key={note}>{note}</p>)}
          <p>{preview.disclaimer}</p>

          <h3>{ph("Korekty podatkowe ręczne")}</h3>
          <ul>
            {preview.adjustments.map((item) => (
              <li key={item.id}>
                {item.kind} / {item.category}: {money(item.amountMinor)} — {item.justification}
                {item.evidenceId ? ` (${item.evidenceId})` : ""}
                {" "}
                <button
                  type="button"
                  onClick={() => post(
                    { action: "adjustment-delete", id: item.id },
                    ph("Korekta usunięta."),
                  )}
                >
                  {ph("Usuń")}
                </button>
              </li>
            ))}
          </ul>
          <label>
            {ph("Rodzaj korekty")}
            <select
              value={adjustment.kind}
              onChange={(e) => setAdjustment({ ...adjustment, kind: e.target.value })}
            >
              <option value="nkup">{ph("Koszt NKUP (CIT)")}</option>
              <option value="exempt-income">{ph("Dochód wolny/zwolniony (CIT-8/O)")}</option>
              <option value="other-deduction">{ph("Inne odliczenie od dochodu (CIT-8/O)")}</option>
              <option value="capital-revenue">{ph("Przychód z zysków kapitałowych")}</option>
              <option value="capital-cost">{ph("Koszt zysków kapitałowych")}</option>
              <option value="zus-social">{ph("Składki społeczne ZUS zapłacone")}</option>
              <option value="zus-health">{ph("Składka zdrowotna zapłacona")}</option>
              <option value="relief">{ph("Ulga / odliczenie PIT/O")}</option>
              <option value="advance-paid">{ph("Zaliczka wpłacona (potwierdzona ręcznie)")}</option>
              <option value="revenue-rate">{ph("Przychód ryczałtowy (kategoria = stawka w bps)")}</option>
            </select>
          </label>
          <label>
            {ph("Kategoria")}
            <input
              value={adjustment.category}
              onChange={(e) => setAdjustment({ ...adjustment, category: e.target.value })}
            />
          </label>
          <label>
            {ph("Kwota w złotych")}
            <input
              value={adjustment.amount}
              onChange={(e) => setAdjustment({ ...adjustment, amount: e.target.value })}
            />
          </label>
          <label>
            {ph("Uzasadnienie")}
            <input
              value={adjustment.justification}
              onChange={(e) => setAdjustment({ ...adjustment, justification: e.target.value })}
            />
          </label>
          <label>
            {ph("Evidence ID (opcjonalnie)")}
            <input
              value={adjustment.evidenceId}
              onChange={(e) => setAdjustment({ ...adjustment, evidenceId: e.target.value })}
            />
          </label>
          <button
            type="button"
            onClick={() => post(
              {
                action: "adjustment-add",
                form: currentForm,
                kind: adjustment.kind,
                category: adjustment.category,
                amountMinor: toMinor(adjustment.amount),
                justification: adjustment.justification,
                evidenceId: adjustment.evidenceId,
              },
              ph("Korekta dodana."),
            )}
          >
            {ph("Dodaj korektę")}
          </button>

          <h3>{ph("Rejestr strat z lat ubiegłych")}</h3>
          <ul>
            {preview.losses.map((item) => (
              <li key={item.id}>
                {item.lossYear} · {item.source}: {money(item.amountMinor)}
                {" · "}{ph("odliczono")}: {money(item.deductedMinor)}
              </li>
            ))}
          </ul>
          <label>
            {ph("Rok straty")}
            <input
              type="number"
              value={loss.lossYear}
              onChange={(e) => setLoss({ ...loss, lossYear: e.target.value })}
            />
          </label>
          <label>
            {ph("Źródło straty")}
            <select
              value={loss.source}
              onChange={(e) => setLoss({ ...loss, source: e.target.value })}
            >
              <option value="other">{ph("Inne źródła (CIT)")}</option>
              <option value="capital">{ph("Zyski kapitałowe (CIT)")}</option>
              <option value="business">{ph("Działalność gospodarcza (PIT)")}</option>
            </select>
          </label>
          <label>
            {ph("Kwota straty w złotych")}
            <input
              value={loss.amount}
              onChange={(e) => setLoss({ ...loss, amount: e.target.value })}
            />
          </label>
          <label>
            {ph("Już odliczono w złotych")}
            <input
              value={loss.deducted}
              onChange={(e) => setLoss({ ...loss, deducted: e.target.value })}
            />
          </label>
          <button
            type="button"
            onClick={() => post(
              {
                action: "loss-add",
                lossYear: Number(loss.lossYear),
                source: loss.source,
                amountMinor: toMinor(loss.amount),
                deductedMinor: toMinor(loss.deducted),
              },
              ph("Strata zapisana w rejestrze."),
            )}
          >
            {ph("Zapisz stratę")}
          </button>

          <h3>{ph("Zapisane wersje deklaracji")}</h3>
          <button
            type="button"
            onClick={() => post(
              { action: "create", form: currentForm },
              ph("Szkic deklaracji zapisany."),
            )}
          >
            {ph("Zapisz szkic deklaracji")}
          </button>
          <label>
            {ph("Kod MFA do zatwierdzenia")}
            <input value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} />
          </label>
          <ul>
            {preview.saved.map((saved) => (
              <li key={saved.id}>
                v{saved.version} · {saved.status} · {ph("podatek")}: {money(saved.payload.summary.taxMinor)}
                {" · "}{ph("do zapłaty")}: {money(saved.payload.summary.payableMinor)}
                {saved.correctionReason ? ` · ${saved.correctionReason}` : ""}
                {" "}
                <a href={`/api/tax/annual?organizationId=${organizationId}&id=${saved.id}&format=xml`}>
                  XML
                </a>
                {" "}
                <a href={`/api/tax/annual?organizationId=${organizationId}&id=${saved.id}&format=html`}>
                  HTML
                </a>
                {saved.status === "draft" && (
                  <button
                    type="button"
                    onClick={() => post(
                      { action: "approve", id: saved.id, mfaCode },
                      ph("Deklaracja zatwierdzona."),
                    )}
                  >
                    {ph("Zatwierdź (owner+MFA)")}
                  </button>
                )}
                {saved.status === "approved" && (
                  <>
                    <button
                      type="button"
                      onClick={() => post(
                        { action: "mark-filed", id: saved.id },
                        ph("Oznaczono jako złożoną; UPO wgraj jako dokument."),
                      )}
                    >
                      {ph("Oznacz jako złożoną")}
                    </button>
                    <button
                      type="button"
                      onClick={() => post(
                        {
                          action: "create",
                          form: currentForm,
                          correctionOfId: saved.id,
                          correctionReason: ph("Korekta deklaracji"),
                        },
                        ph("Szkic korekty zapisany."),
                      )}
                    >
                      {ph("Utwórz korektę")}
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}

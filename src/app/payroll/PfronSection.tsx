"use client";

import { ph } from "@/app/i18n-client";
import { useCallback, useEffect, useState } from "react";
import { formatMoney } from "@/domain/money";

interface Certificate {
  id: string; employeeId: string; employeeName: string; degree: string;
  specialCondition: boolean; hasCauseSymbol: boolean; validFrom: string;
  validTo: string | null; issuingAuthority: string | null; status: string;
  alert: { daysLeft: number; stage: number } | null;
}
interface Calculation {
  id: string; employeeId: string; period: string; subsidyMinor: number;
  result: {
    eligible: boolean; blockers: string[]; breakdown: string[];
    legalBasis: string; ruleVersion: string;
  };
}
interface Pkg {
  id: string; period: string; version: number; status: string;
  totalSubsidyMinor: number; filingDeadline: string;
  caseNumber: string | null;
}
interface EmployeeLite { id: string; firstName: string; lastName: string }

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}
const money = (minor: number) => formatMoney({ minor, currency: "PLN" });
const zlToMinor = (value: string): number =>
  Math.round(Number(value.replace(",", ".")) * 100) || 0;

const DEGREE_LABEL: Record<string, string> = {
  significant: "znaczny",
  moderate: "umiarkowany",
  mild: "lekki",
};

export default function PfronSection({
  organizationId,
  employees,
  period,
}: {
  organizationId: string;
  employees: EmployeeLite[];
  period: string;
}) {
  const [certificates, setCertificates] = useState<Certificate[]>([]);
  const [packages, setPackages] = useState<Pkg[]>([]);
  const [calculations, setCalculations] = useState<Calculation[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [cert, setCert] = useState({
    employeeId: "", degree: "moderate", specialCondition: false,
    causeSymbol: "", certificateNumber: "", validFrom: "", validTo: "",
    issuingAuthority: "",
  });
  const [wnug, setWnug] = useState({ degree: "moderate", contributions: "" });
  const [wnugResult, setWnugResult] = useState<string>("");
  const [evidence, setEvidence] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!organizationId) return;
    const data = await fetchJson<{ certificates: Certificate[]; packages: Pkg[] }>(
      `/api/pfron?organizationId=${organizationId}`,
    );
    setCertificates(data.certificates);
    setPackages(data.packages);
    const calc = await fetchJson<{ calculations: Calculation[] }>(
      `/api/pfron?organizationId=${organizationId}&period=${period}`,
    ).catch(() => ({ calculations: [] as Calculation[] }));
    setCalculations(calc.calculations);
  }, [organizationId, period]);

  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load]);

  const post = async (body: Record<string, unknown>, ok: string) => {
    setError("");
    try {
      const data = await fetchJson<Record<string, unknown>>("/api/pfron", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      setMessage(ok);
      await load();
      return data;
    } catch (e) {
      setError((e as Error).message);
      return null;
    }
  };

  if (!organizationId) return null;

  return (
    <section className="panel">
      <h2>{ph("PFRON / SODiR — dofinansowania do wynagrodzeń")}</h2>
      <p>
        {ph("Rejestr orzeczeń, kalkulator dofinansowań (art. 26a) i pakiety Wn-D + INF-D-P jako dane przygotowawcze. SALDO nie wysyła wniosków do SODiR — pakiet składa człowiek, złożenie rejestrujesz z dowodem.")}
      </p>

      <h3>{ph("Orzeczenia o niepełnosprawności")}</h3>
      <p className="notice">
        {ph("Dane zdrowotne (szczególna kategoria RODO): symbol przyczyny i numer orzeczenia są szyfrowane, odczyty rejestru są audytowane, a dostęp mają tylko role HR i płacowe.")}
      </p>
      {certificates.length === 0 ? (
        <p className="status-empty">{ph("Brak orzeczeń w rejestrze.")}</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>{ph("Pracownik")}</th><th>{ph("Stopień")}</th>
              <th>{ph("Schorzenie specjalne")}</th><th>{ph("Ważne do")}</th>
              <th>{ph("Status")}</th>
            </tr>
          </thead>
          <tbody>
            {certificates.map((c) => (
              <tr key={c.id}>
                <td>{c.employeeName}</td>
                <td>{DEGREE_LABEL[c.degree] ?? c.degree}</td>
                <td>{c.specialCondition ? ph("Tak") : ph("Nie")}</td>
                <td>
                  {c.validTo ?? ph("bezterminowo")}
                  {c.alert ? (
                    <span className="badge">
                      {ph("wygasa za {0} dni", c.alert.daysLeft)}
                    </span>
                  ) : null}
                </td>
                <td>{c.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void post(
            {
              action: "create-certificate",
              employeeId: cert.employeeId,
              degree: cert.degree,
              specialCondition: cert.specialCondition,
              causeSymbol: cert.causeSymbol || null,
              certificateNumber: cert.certificateNumber || null,
              validFrom: cert.validFrom,
              validTo: cert.validTo || null,
              issuingAuthority: cert.issuingAuthority || null,
            },
            ph("Orzeczenie zapisane w rejestrze."),
          );
        }}
      >
        <label>
          {ph("Pracownik")}
          <select
            value={cert.employeeId}
            onChange={(e) => setCert({ ...cert, employeeId: e.target.value })}
            required
          >
            <option value="">—</option>
            {employees.map((emp) => (
              <option key={emp.id} value={emp.id}>
                {emp.firstName} {emp.lastName}
              </option>
            ))}
          </select>
        </label>
        <label>
          {ph("Stopień niepełnosprawności")}
          <select
            value={cert.degree}
            onChange={(e) => setCert({ ...cert, degree: e.target.value })}
          >
            <option value="significant">{ph("znaczny")}</option>
            <option value="moderate">{ph("umiarkowany")}</option>
            <option value="mild">{ph("lekki")}</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={cert.specialCondition}
            onChange={(e) => setCert({ ...cert, specialCondition: e.target.checked })}
          />
          {ph("Schorzenie specjalne (art. 26a ust. 1b)")}
        </label>
        <label>
          {ph("Symbol przyczyny (opcjonalnie, szyfrowany)")}
          <input
            value={cert.causeSymbol}
            onChange={(e) => setCert({ ...cert, causeSymbol: e.target.value })}
          />
        </label>
        <label>
          {ph("Numer orzeczenia (szyfrowany)")}
          <input
            value={cert.certificateNumber}
            onChange={(e) => setCert({ ...cert, certificateNumber: e.target.value })}
          />
        </label>
        <label>
          {ph("Ważne od")}
          <input
            type="date" required value={cert.validFrom}
            onChange={(e) => setCert({ ...cert, validFrom: e.target.value })}
          />
        </label>
        <label>
          {ph("Ważne do (puste = bezterminowo)")}
          <input
            type="date" value={cert.validTo}
            onChange={(e) => setCert({ ...cert, validTo: e.target.value })}
          />
        </label>
        <label>
          {ph("Organ orzekający")}
          <input
            value={cert.issuingAuthority}
            onChange={(e) => setCert({ ...cert, issuingAuthority: e.target.value })}
          />
        </label>
        <button type="submit">{ph("Dodaj orzeczenie")}</button>
      </form>

      <h3>{ph("Dofinansowanie za okres {0}", period)}</h3>
      <button
        type="button"
        onClick={() => void post(
          { action: "calculate-subsidy", period },
          ph("Dofinansowania policzone z zatwierdzonej listy płac."),
        )}
      >
        {ph("Policz dofinansowania z listy płac")}
      </button>
      {calculations.map((calc) => (
        <div key={calc.id} className="notice">
          <strong>{money(calc.subsidyMinor)}</strong>
          <ul>
            {calc.result.breakdown.map((line, i) => <li key={i}>{line}</li>)}
            {calc.result.blockers.map((line, i) => <li key={`b${i}`}>{line}</li>)}
          </ul>
          <span>{calc.result.legalBasis} · {calc.result.ruleVersion}</span>
        </div>
      ))}
      <button
        type="button"
        onClick={() => void post(
          { action: "build-package", period },
          ph("Pakiet Wn-D + INF-D-P przygotowany (dane przygotowawcze)."),
        )}
      >
        {ph("Zbuduj pakiet Wn-D + INF-D-P")}
      </button>

      <h3>{ph("Pakiety Wn-D")}</h3>
      {packages.length === 0 ? (
        <p className="status-empty">{ph("Brak pakietów.")}</p>
      ) : (
        <ul className="modules">
          {packages.map((pkg) => (
            <li key={pkg.id}>
              <div>
                <strong>{pkg.period} · {ph("wersja {0}", pkg.version)} · {pkg.status}</strong>
                <span>
                  {ph("Termin ustawowy złożenia: {0}", pkg.filingDeadline)}
                  {pkg.caseNumber ? ` · ${pkg.caseNumber}` : ""}
                </span>
              </div>
              <span className="badge">{money(pkg.totalSubsidyMinor)}</span>
              {pkg.status === "prepared" ? (
                <>
                  <input
                    aria-label={ph("Dowód złożenia w SODiR")}
                    placeholder={ph("Dowód złożenia w SODiR")}
                    value={evidence[pkg.id] ?? ""}
                    onChange={(e) => setEvidence({ ...evidence, [pkg.id]: e.target.value })}
                  />
                  <button
                    type="button"
                    onClick={() => void post(
                      { action: "package-submitted", packageId: pkg.id, evidence: evidence[pkg.id] ?? "" },
                      ph("Złożenie zarejestrowane jako sprawa z dowodem."),
                    )}
                  >
                    {ph("Zarejestruj złożenie w SODiR")}
                  </button>
                </>
              ) : null}
              {pkg.status === "submitted_manually" ? (
                <button
                  type="button"
                  onClick={() => void post(
                    { action: "package-paid", packageId: pkg.id },
                    ph("Wypłata z PFRON potwierdzona."),
                  )}
                >
                  {ph("Potwierdź wypłatę z PFRON")}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <h3>{ph("Wn-U-G — refundacja składek osoby niepełnosprawnej na działalności")}</h3>
      <p>
        {ph("Dane przygotowawcze (art. 25a): refundacja 100% / 60% / 30% obowiązkowych składek emerytalnych i rentowych zależnie od stopnia. Wniosek Wn-U-G składa człowiek w SODiR.")}
      </p>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const data = await post(
            {
              action: "create-wnug", period, degree: wnug.degree,
              pensionContributionsMinor: zlToMinor(wnug.contributions),
            },
            ph("Wyliczenie Wn-U-G zapisane."),
          );
          const result = (data as { wnug?: { refundMinor: number } } | null)?.wnug;
          if (result) setWnugResult(money(result.refundMinor));
        }}
      >
        <label>
          {ph("Stopień niepełnosprawności")}
          <select
            value={wnug.degree}
            onChange={(e) => setWnug({ ...wnug, degree: e.target.value })}
          >
            <option value="significant">{ph("znaczny")}</option>
            <option value="moderate">{ph("umiarkowany")}</option>
            <option value="mild">{ph("lekki")}</option>
          </select>
        </label>
        <label>
          {ph("Opłacone składki emerytalne i rentowe (zł)")}
          <input
            value={wnug.contributions}
            onChange={(e) => setWnug({ ...wnug, contributions: e.target.value })}
          />
        </label>
        <button type="submit">{ph("Policz refundację Wn-U-G")}</button>
        {wnugResult ? <span className="badge">{wnugResult}</span> : null}
      </form>

      {message ? <p className="notice">{message}</p> : null}
      {error ? <p className="error" role="alert">{error}</p> : null}
    </section>
  );
}

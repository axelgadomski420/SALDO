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

interface JpkSettings {
  taxOfficeCode: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  firstName: string | null;
  lastName: string | null;
  birthDate: string | null;
}

interface Issue {
  level: string;
  code: string;
  message: string;
}

interface Row {
  counterpartyTaxId: string;
  counterpartyName: string;
  documentNumber: string;
  issueDate: string;
  ksefNumber: string | null;
  ksefMarker: string | null;
  documentCode: string | null;
  gtuCodes?: string[];
  procedureCodes?: string[];
  amounts: Record<string, number>;
}

interface Preview {
  kind: string;
  period: string;
  declarationPeriod: string | null;
  settings: JpkSettings;
  sales: Row[];
  purchases: Row[];
  salesControlMinor: number;
  purchaseControlMinor: number;
  declaration: {
    fields: Record<string, number>;
    payableMinor: number;
    excessMinor: number;
  } | null;
  previousExcessMinor: number;
  previousExcessSource: string;
  issues: Issue[];
  blockers: number;
  warnings: number;
}

interface JpkFile {
  id: string;
  kind: string;
  period: string;
  declarationPeriod: string | null;
  correctionNo: number;
  correctionReason: string | null;
  status: string;
  checksum: string;
  evidenceId: string | null;
  upoEvidenceId: string | null;
  salesCount: number;
  purchaseCount: number;
  payableMinor: number | null;
  excessMinor: number | null;
  submittedAt: string | null;
  createdAt: string;
}

function zl(minor: number | null): string {
  return minor === null ? "—" : formatMoney({ minor, currency: "PLN" });
}

function previousMonth(): string {
  const now = new Date();
  const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return prev.toISOString().slice(0, 7);
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: string;
    errors?: Record<string, string>;
    issues?: Issue[];
  };
  if (!response.ok) {
    const details = data.errors
      ? ` ${Object.values(data.errors).join(" ")}`
      : data.issues
        ? ` ${data.issues.filter((i) => i.level === "error").map((i) => i.message).join(" ")}`
        : "";
    throw new Error((data.error ?? ph("Żądanie nie powiodło się.")) + details);
  }
  return data;
}

const STATUS_LABELS: Record<string, () => string> = {
  generated: () => ph("wygenerowany"),
  validated: () => ph("zwalidowany strukturalnie"),
  submitted: () => ph("złożony (oznaczone ręcznie)"),
  accepted: () => ph("przyjęty (UPO)"),
  rejected: () => ph("odrzucony"),
};

export default function JpkPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [period, setPeriod] = useState(previousMonth());
  const [preview, setPreview] = useState<Preview | null>(null);
  const [files, setFiles] = useState<JpkFile[]>([]);
  const [settings, setSettings] = useState<JpkSettings | null>(null);
  const [previousExcess, setPreviousExcess] = useState("");
  const [refund, setRefund] = useState("");
  const [refundTerm, setRefundTerm] = useState("P_560");
  const [correctionReason, setCorrectionReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const organization = organizations.find((o) => o.id === organizationId);
  const isJdg = organization?.kind === "jdg";

  const load = useCallback(async (orgId: string, p: string) => {
    const data = await fetchJson<{ preview: Preview; files: JpkFile[] }>(
      `/api/tax/jpk?organizationId=${encodeURIComponent(orgId)}&period=${encodeURIComponent(p)}`,
    );
    setPreview(data.preview);
    setFiles(data.files);
    setSettings(data.preview.settings);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const data = await fetchJson<{ organizations: Organization[] }>("/api/organizations");
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        const first = orgs[0];
        if (first) {
          setOrganizationId(first.id);
          await load(first.id, previousMonth());
        }
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : ph("Brak połączenia z serwerem SALDO."));
      }
    })();
  }, [load]);

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await action());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Operacja nie powiodła się."));
    } finally {
      setBusy(false);
    }
  }

  const post = (body: Record<string, unknown>) =>
    fetchJson<Record<string, unknown>>("/api/tax/jpk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId, ...body }),
    });

  const saveSettings = () =>
    run(async () => {
      if (!settings) return "";
      await post({ action: "settings", ...settings });
      await load(organizationId, period);
      return ph("Ustawienia JPK zapisane.");
    });

  const generate = (correction: boolean) =>
    run(async () => {
      const parse = (value: string) =>
        value.trim() === "" ? undefined : Math.round(Number(value.replace(",", ".")) * 100);
      const result = (await post({
        action: "generate",
        period,
        correction,
        correctionReason: correction ? correctionReason : null,
        previousExcessMinor: parse(previousExcess),
        refundMinor: parse(refund) ?? 0,
        refundTerm: refund.trim() === "" ? null : refundTerm,
      })) as { file: JpkFile; idempotent: boolean };
      await load(organizationId, period);
      return result.idempotent
        ? ph("Plik za ten okres już istnieje — zwrócono istniejący (idempotencja). Korektę wygenerujesz przyciskiem korekty.")
        : ph("Plik JPK wygenerowany i zapisany jako dokument z Evidence ID {0}. Pobierz XML, podpisz i złóż go poza SALDO (np. Klient JPK_WEB), potem wgraj UPO.", result.file.evidenceId ?? "");
    });

  const mark = (file: JpkFile, status: string) =>
    run(async () => {
      await post({ action: "mark-submitted", fileId: file.id, status });
      await load(organizationId, period);
      return ph("Status złożenia zapisany. To zapis Twojego zewnętrznego złożenia — SALDO nie wysyła plików do MF.");
    });

  const uploadUpo = (file: JpkFile, input: HTMLInputElement) =>
    run(async () => {
      const chosen = input.files?.[0];
      if (!chosen) return "";
      const form = new FormData();
      form.set("organizationId", organizationId);
      form.set("fileId", file.id);
      form.set("file", chosen);
      await fetchJson("/api/tax/jpk/upo", { method: "POST", body: form });
      await load(organizationId, period);
      return ph("UPO wgrane i powiązane z plikiem JPK. Status: przyjęty.");
    });

  const setSetting = (patch: Partial<JpkSettings>) =>
    setSettings((current) => (current ? { ...current, ...patch } : current));

  return (
    <main id="main" tabIndex={-1} className="page">
      <section className="hero">
        <p className="eyebrow">{ph("SALDO TAX ENGINE · JPK_V7(3)")}</p>
        <h1>{ph("JPK_V7 wygenerowany z ewidencji, złożony przez Ciebie.")}</h1>
        <p className="lede">
          {ph("SALDO buduje plik JPK_V7M/JPK_V7K w strukturze (3) z potwierdzonych faktur sprzedaży i zakupu, z numerami KSeF albo oznaczeniami OFF/BFK/DI, GTU i procedurami. Plik podpiszesz i złożysz poza SALDO (Profil Zaufany, podpis kwalifikowany albo dane autoryzujące, np. w Klient JPK_WEB) — SALDO nie udaje wysyłki do MF. Po złożeniu wgraj UPO, aby zamknąć obieg dowodowy.")}
        </p>
        <p>
          <Link href="/taxes">{ph("← Wróć do podatków")}</Link>
        </p>
      </section>

      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="form-ok">{notice}</p> : null}

      <section className="panel">
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "end" }}>
          {organizations.length > 1 ? (
            <label className="field" style={{ minWidth: 260 }}>
              <span>{ph("Organizacja")}</span>
              <select
                value={organizationId}
                onChange={(e) => {
                  setOrganizationId(e.target.value);
                  void load(e.target.value, period).catch((c) =>
                    setError(c instanceof Error ? c.message : ph("Błąd wczytywania.")),
                  );
                }}
              >
                {organizations.map((org) => (
                  <option key={org.id} value={org.id}>{org.legalName}</option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="field">
            <span>{ph("Miesiąc ewidencji")}</span>
            <input
              type="month"
              value={period}
              onChange={(e) => {
                setPeriod(e.target.value);
                if (organizationId && e.target.value) {
                  void load(organizationId, e.target.value).catch((c) =>
                    setError(c instanceof Error ? c.message : ph("Błąd wczytywania.")),
                  );
                }
              }}
            />
          </label>
          {preview ? (
            <p style={{ margin: 0 }}>
              {preview.kind === "monthly" ? "JPK_V7M(3)" : "JPK_V7K(3)"}
              {" · "}
              {preview.declarationPeriod
                ? ph("deklaracja za {0}", preview.declarationPeriod)
                : ph("tylko ewidencja (deklaracja z trzecim miesiącem kwartału)")}
            </p>
          ) : null}
        </div>
      </section>

      {settings ? (
        <section className="panel">
          <h2>{ph("USTAWIENIA JPK (PODMIOT I URZĄD)")}</h2>
          <div style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
            <label className="field">
              <span>{ph("Kod urzędu skarbowego (4 cyfry)")}</span>
              <input value={settings.taxOfficeCode ?? ""} onChange={(e) => setSetting({ taxOfficeCode: e.target.value || null })} />
            </label>
            <label className="field">
              <span>{ph("E-mail podatnika do JPK")}</span>
              <input type="email" value={settings.contactEmail ?? ""} onChange={(e) => setSetting({ contactEmail: e.target.value || null })} />
            </label>
            <label className="field">
              <span>{ph("Telefon kontaktowy (opcjonalny)")}</span>
              <input value={settings.contactPhone ?? ""} onChange={(e) => setSetting({ contactPhone: e.target.value || null })} />
            </label>
            {isJdg ? (
              <>
                <label className="field">
                  <span>{ph("Imię podatnika (JDG)")}</span>
                  <input value={settings.firstName ?? ""} onChange={(e) => setSetting({ firstName: e.target.value || null })} />
                </label>
                <label className="field">
                  <span>{ph("Nazwisko podatnika (JDG)")}</span>
                  <input value={settings.lastName ?? ""} onChange={(e) => setSetting({ lastName: e.target.value || null })} />
                </label>
                <label className="field">
                  <span>{ph("Data urodzenia podatnika (JDG)")}</span>
                  <input type="date" value={settings.birthDate ?? ""} onChange={(e) => setSetting({ birthDate: e.target.value || null })} />
                </label>
              </>
            ) : null}
          </div>
          <div style={{ marginTop: 16 }}>
            <button className="button" onClick={() => void saveSettings()} disabled={busy}>
              {ph("Zapisz ustawienia JPK")}
            </button>
          </div>
        </section>
      ) : null}

      {preview ? (
        <>
          <section className="panel">
            <h2>{ph("WALIDACJA PRZED GENEROWANIEM")}</h2>
            <p>
              {ph("Błędy blokujące: {0} · Ostrzeżenia: {1}", preview.blockers, preview.warnings)}
              {" · "}
              {ph("Walidacja strukturalna SALDO (nie XSD) — bramka MF pozostaje ostateczną walidacją schematu.")}
            </p>
            {preview.issues.length === 0 ? (
              <p className="form-ok">{ph("Dane kompletne — można generować plik.")}</p>
            ) : (
              <ul>
                {preview.issues.map((issue, index) => (
                  <li key={index}>
                    <strong>{issue.level === "error" ? ph("BŁĄD") : ph("OSTRZEŻENIE")}</strong>
                    {" — "}
                    {issue.message}
                  </li>
                ))}
              </ul>
            )}
            <div style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", marginTop: 16 }}>
              <label className="field">
                <span>{ph("Nadwyżka z poprzedniej deklaracji P_39 (zł, puste = z poprzedniego pliku albo 0)")}</span>
                <input value={previousExcess} onChange={(e) => setPreviousExcess(e.target.value)} inputMode="decimal" />
              </label>
              <label className="field">
                <span>{ph("Zwrot nadwyżki P_54 (zł, puste = całość na następny okres)")}</span>
                <input value={refund} onChange={(e) => setRefund(e.target.value)} inputMode="decimal" />
              </label>
              <label className="field">
                <span>{ph("Termin zwrotu")}</span>
                <select value={refundTerm} onChange={(e) => setRefundTerm(e.target.value)}>
                  <option value="P_540">{ph("15 dni na rachunek rozliczeniowy (P_540)")}</option>
                  <option value="P_55">{ph("25 dni na rachunek VAT (P_55)")}</option>
                  <option value="P_56">{ph("25 dni na rachunek rozliczeniowy, art. 87 ust. 6 (P_56)")}</option>
                  <option value="P_560">{ph("40 dni na rachunek rozliczeniowy (P_560)")}</option>
                  <option value="P_58">{ph("180 dni na rachunek rozliczeniowy (P_58)")}</option>
                </select>
              </label>
              <label className="field">
                <span>{ph("Uzasadnienie korekty (P_ORDZU)")}</span>
                <input value={correctionReason} onChange={(e) => setCorrectionReason(e.target.value)} />
              </label>
            </div>
            <div style={{ display: "flex", gap: 12, marginTop: 16, flexWrap: "wrap" }}>
              <button className="button" onClick={() => void generate(false)} disabled={busy || preview.blockers > 0}>
                {ph("Generuj plik JPK_V7 (XML)")}
              </button>
              <button className="button" onClick={() => void generate(true)} disabled={busy || preview.blockers > 0}>
                {ph("Generuj korektę JPK_V7")}
              </button>
            </div>
          </section>

          {preview.declaration ? (
            <section className="panel">
              <h2>{ph("PODGLĄD DEKLARACJI (PEŁNE ZŁOTE)")}</h2>
              <p>
                {ph("VAT należny P_38: {0} · VAT naliczony P_48: {1} · Do wpłaty P_51: {2} · Nadwyżka P_53: {3} · Na następny okres P_62: {4} zł",
                  preview.declaration.fields.P_38 ?? 0,
                  preview.declaration.fields.P_48 ?? 0,
                  preview.declaration.fields.P_51 ?? 0,
                  preview.declaration.fields.P_53 ?? 0,
                  preview.declaration.fields.P_62 ?? 0)}
              </p>
              <div style={{ overflowX: "auto" }}>
                <table>
                  <tbody>
                    {Object.entries(preview.declaration.fields)
                      .filter(([, value]) => value !== 0)
                      .map(([key, value]) => (
                        <tr key={key}><td>{key}</td><td style={{ textAlign: "right" }}>{value} {ph("zł")}</td></tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          <section className="panel">
            <h2>{ph("EWIDENCJA SPRZEDAŻY ({0} WIERSZY, SUMA KONTROLNA {1})", preview.sales.length, zl(preview.salesControlMinor))}</h2>
            <div style={{ overflowX: "auto" }}>
              <table>
                <thead>
                  <tr>
                    <th>{ph("Dokument")}</th><th>{ph("Data")}</th><th>{ph("Kontrahent")}</th>
                    <th>NIP</th><th>KSeF</th><th>GTU</th><th>{ph("Procedury")}</th><th>{ph("Kwoty K_*")}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.sales.map((row, index) => (
                    <tr key={index}>
                      <td>{row.documentNumber}{row.documentCode ? ` (${row.documentCode})` : ""}</td>
                      <td>{row.issueDate}</td>
                      <td>{row.counterpartyName}</td>
                      <td>{row.counterpartyTaxId}</td>
                      <td>{row.ksefNumber ?? row.ksefMarker ?? "BFK"}</td>
                      <td>{(row.gtuCodes ?? []).join(", ")}</td>
                      <td>{(row.procedureCodes ?? []).join(", ")}</td>
                      <td>{Object.entries(row.amounts).filter(([, v]) => v !== 0).map(([k, v]) => `${k}=${zl(v)}`).join(" ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel">
            <h2>{ph("EWIDENCJA ZAKUPÓW ({0} WIERSZY, SUMA KONTROLNA {1})", preview.purchases.length, zl(preview.purchaseControlMinor))}</h2>
            <div style={{ overflowX: "auto" }}>
              <table>
                <thead>
                  <tr>
                    <th>{ph("Dokument")}</th><th>{ph("Data")}</th><th>{ph("Dostawca")}</th>
                    <th>NIP</th><th>KSeF</th><th>{ph("Kwoty K_*")}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.purchases.map((row, index) => (
                    <tr key={index}>
                      <td>{row.documentNumber}{row.documentCode ? ` (${row.documentCode})` : ""}</td>
                      <td>{row.issueDate}</td>
                      <td>{row.counterpartyName}</td>
                      <td>{row.counterpartyTaxId}</td>
                      <td>{row.ksefNumber ?? row.ksefMarker ?? "BFK"}</td>
                      <td>{Object.entries(row.amounts).filter(([, v]) => v !== 0).map(([k, v]) => `${k}=${zl(v)}`).join(" ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}

      <section className="panel">
        <h2>{ph("HISTORIA PLIKÓW JPK")}</h2>
        {files.length === 0 ? (
          <p>{ph("Brak wygenerowanych plików JPK. Wygeneruj pierwszy plik powyżej.")}</p>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table>
              <thead>
                <tr>
                  <th>{ph("Okres")}</th><th>{ph("Rodzaj")}</th><th>{ph("Status")}</th>
                  <th>{ph("Evidence ID")}</th><th>{ph("Do wpłaty")}</th><th>{ph("Akcje")}</th>
                </tr>
              </thead>
              <tbody>
                {files.map((file) => (
                  <tr key={file.id}>
                    <td>{file.period}{file.correctionNo > 0 ? ` (${ph("korekta")} ${file.correctionNo})` : ""}</td>
                    <td>{file.kind === "monthly" ? "JPK_V7M(3)" : "JPK_V7K(3)"}</td>
                    <td>{STATUS_LABELS[file.status]?.() ?? file.status}</td>
                    <td>{file.evidenceId ?? "—"}{file.upoEvidenceId ? ` · UPO ${file.upoEvidenceId}` : ""}</td>
                    <td>{zl(file.payableMinor)}</td>
                    <td>
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                        <a className="button" href={`/api/tax/jpk/download?organizationId=${encodeURIComponent(organizationId)}&fileId=${encodeURIComponent(file.id)}`}>
                          {ph("Pobierz XML")}
                        </a>
                        <button className="button" disabled={busy} onClick={() => void mark(file, "submitted")}>
                          {ph("Oznacz jako złożony")}
                        </button>
                        <button className="button" disabled={busy} onClick={() => void mark(file, "rejected")}>
                          {ph("Oznacz jako odrzucony")}
                        </button>
                        <label className="button" style={{ cursor: "pointer" }}>
                          {ph("Wgraj UPO")}
                          <input
                            type="file"
                            style={{ display: "none" }}
                            onChange={(e) => void uploadUpo(file, e.currentTarget)}
                          />
                        </label>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p style={{ fontSize: 14 }}>
          {ph("Złożenie: pobrany XML podpisz Profilem Zaufanym, podpisem kwalifikowanym albo danymi autoryzującymi i wyślij przez Klient JPK_WEB lub e-mikrofirmę. Status 200 w bramce MF oznacza poprawne przesłanie; UPO pobierzesz tam po przyjęciu pliku.")}
        </p>
      </section>
    </main>
  );
}

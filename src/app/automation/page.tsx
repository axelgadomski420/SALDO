"use client";

import { ph } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";
import { useCallback, useEffect, useState } from "react";
import { formatMoney, money } from "@/domain/money";

interface Organization { id: string; legalName: string; kind: string }
interface TakeoverSource { source: string; status: string; error: string | null; requestId: string | null; fetchedAt: string }
interface TakeoverProposed {
  kind: string; legalName: string; nip: string | null; regon: string | null;
  krs: string | null; legalForm: string | null; address: string | null;
  postalCode: string | null; city: string | null; capitalMinor: number | null;
  capitalCurrency: string | null;
  pkd: { code: string | null; description: string; primary: boolean }[];
  representation: { bodyName: string | null; method: string | null; members: { name: string; function: string | null }[]; prokurenci: { name: string; function: string | null }[] } | null;
  vatStatus: string | null; ceidgStatus: string | null; register: string | null;
}
interface Takeover {
  id: string; lookupKind: string; lookupValue: string; status: string;
  error: string | null; proposed: TakeoverProposed | null;
  missing: string[]; sources: TakeoverSource[];
  acceptedOrganizationId: string | null; createdAt: string;
}
interface OpeningLine { accountCode: string; side: string; amountMinor: number; label: string | null }
interface OpeningBalance {
  id: string; asOfDate: string; period: string; status: string;
  totalDebitMinor: number; totalCreditMinor: number;
  evidenceId: string | null; journalEntryId: string | null;
  lines: OpeningLine[];
}
interface Formation {
  id: string; status: string; complete: boolean; missing: string[];
  articlesDraft: string | null; caseId: string | null;
  checklist: { id: string; title: string; kind: string; note: string }[];
  data: {
    name: string; address: string; postalCode: string; city: string;
    capitalMinor: number | null;
    partners: { name: string; sharesCount: number; shareValueMinor: number }[];
    pkd: string[]; representationMethod: string; boardMembers: string[];
  };
}
interface Watch { id: string; counterpartyId: string; counterpartyName: string; krs: string; lastCheckedAt: string | null; lastError: string | null }
interface ChangeAlert { id: string; counterpartyName: string; status: string; createdAt: string; changes: { field: string; label: string; before: string | null; after: string | null }[] }
interface ReverifyRun { id: string; period: string; trigger: string; alertsCount: number; createdAt: string; results: Record<string, unknown>[] }
interface MonthClosePkg { id: string; period: string; status: string; approvedAt: string | null; payload: Record<string, unknown> }
interface HrFlow { id: string; caseNumber: string | null; employeeName: string; kind: string; startDate: string | null }
interface Counterparty { id: string; name: string; nip: string | null; krs: string | null }
interface Employee { id: string; name: string; status: string }
interface Account { code: string; name: string; kind: string }
interface Overview {
  openingBalances: OpeningBalance[]; formations: Formation[];
  watches: Watch[]; alerts: ChangeAlert[]; reverifications: ReverifyRun[];
  monthClose: MonthClosePkg[]; hrFlows: HrFlow[];
  counterparties: Counterparty[]; employees: Employee[];
}
interface OfficeRequest {
  id: string; itemKind: string; label: string; status: string;
  reminderCount: number; lastReminderStatus: string | null;
  escalationLevel: number; draftText: string | null;
}
interface OfficeClient {
  organizationId: string; legalName: string; kind: string; role: string;
  ownerEmail: string | null; requests: OfficeRequest[];
}
interface ChaseTemplate {
  id: string; name: string; language: string; subject: string;
  body: string; builtin: boolean; createdAt: string | null;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}

const zl = (minor: number) => formatMoney(money(minor, "PLN"));
const toMinor = (value: string) => Math.round(Number(value.replace(",", ".")) * 100);

export default function AutomationPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [takeovers, setTakeovers] = useState<Takeover[]>([]);
  const [office, setOffice] = useState<{ period: string; clients: OfficeClient[] } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const [lookupKind, setLookupKind] = useState("nip");
  const [lookupValue, setLookupValue] = useState("");

  const [obDate, setObDate] = useState("");
  const [obLines, setObLines] = useState<{ accountCode: string; side: string; amount: string; label: string }[]>([
    { accountCode: "", side: "debit", amount: "", label: "" },
  ]);

  const [formationId, setFormationId] = useState("");
  const [fName, setFName] = useState("");
  const [fAddress, setFAddress] = useState("");
  const [fPostal, setFPostal] = useState("");
  const [fCity, setFCity] = useState("");
  const [fCapital, setFCapital] = useState("");
  const [fPartners, setFPartners] = useState("");
  const [fPkd, setFPkd] = useState("");
  const [fRepresentation, setFRepresentation] = useState("");
  const [fBoard, setFBoard] = useState("");
  const [filedNote, setFiledNote] = useState("");

  const [watchCounterparty, setWatchCounterparty] = useState("");
  const [mcPeriod, setMcPeriod] = useState("");
  const [hrKind, setHrKind] = useState("onboarding");
  const [hrEmployee, setHrEmployee] = useState("");
  const [hrName, setHrName] = useState("");
  const [hrDate, setHrDate] = useState("");
  const [pitYear, setPitYear] = useState(String(new Date().getFullYear() - 1));
  const [pitResult, setPitResult] = useState<{ attachedCount: number; gaps: string[] } | null>(null);
  const [officePeriod, setOfficePeriod] = useState(() => {
    const now = new Date();
    const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    return prev.toISOString().slice(0, 7);
  });
  const [chaseTemplates, setChaseTemplates] = useState<ChaseTemplate[]>([]);
  const [chaseTemplateId, setChaseTemplateId] = useState("");
  const [tplName, setTplName] = useState("");
  const [tplLanguage, setTplLanguage] = useState("pl");
  const [tplSubject, setTplSubject] = useState("");
  const [tplBody, setTplBody] = useState("");
  const [tplEditingId, setTplEditingId] = useState("");

  const load = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const data = await fetchJson<Overview>(`/api/automation?organizationId=${orgId}`);
    setOverview(data);
    const acc = await fetchJson<{ accounts: Account[] }>(`/api/accounting/accounts?organizationId=${orgId}`);
    setAccounts(acc.accounts ?? []);
  }, []);

  const loadTakeovers = useCallback(async () => {
    const data = await fetchJson<{ takeovers: Takeover[] }>("/api/automation?view=takeovers");
    setTakeovers(data.takeovers ?? []);
  }, []);

  const loadOffice = useCallback(async (period: string) => {
    const data = await fetchJson<{ period: string; clients: OfficeClient[] }>(
      `/api/automation?view=office&period=${period}`,
    );
    setOffice(data);
  }, []);

  const loadTemplates = useCallback(async () => {
    const data = await fetchJson<{ templates: ChaseTemplate[] }>("/api/automation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "template-list" }),
    });
    setChaseTemplates(data.templates ?? []);
  }, []);

  useEffect(() => {
    fetch("/api/organizations")
      .then((r) => r.json())
      .then(async (data: { organizations?: Organization[] }) => {
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        const first = orgs[0];
        if (first) {
          setOrganizationId(first.id);
          await load(first.id);
        }
      })
      .catch((e: Error) => setError(e.message));
    loadTakeovers().catch(() => undefined);
    loadTemplates().catch(() => undefined);
  }, [load, loadTakeovers, loadTemplates]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const post = useCallback(
    async (payload: Record<string, unknown>, withOrg = true) =>
      fetchJson<Record<string, unknown>>("/api/automation", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(withOrg ? { organizationId, ...payload } : payload),
      }),
    [organizationId],
  );

  const doTakeoverFetch = () =>
    run(async () => {
      await post({ action: "takeover-fetch", lookupKind, value: lookupValue }, false);
      await loadTakeovers();
      setNotice(ph("Pobrano dane z rejestrów — sprawdź propozycję i braki, zanim ją przyjmiesz."));
    });

  const doTakeoverAccept = (proposalId: string) =>
    run(async () => {
      const result = await post({ action: "takeover-accept", proposalId }, false);
      setNotice(`${ph("Utworzono organizację z danych rejestrowych.")} ID: ${String(result.organizationId)}`);
      await loadTakeovers();
      const orgs = await fetchJson<{ organizations: Organization[] }>("/api/organizations");
      setOrganizations(orgs.organizations ?? []);
    });

  const doOpeningCreate = () =>
    run(async () => {
      await post({
        action: "opening-create",
        asOfDate: obDate,
        lines: obLines
          .filter((line) => line.accountCode && line.amount)
          .map((line) => ({
            accountCode: line.accountCode,
            side: line.side,
            amountMinor: toMinor(line.amount),
            label: line.label || null,
          })),
      });
      await load(organizationId);
      setNotice(ph("Zapisano zestaw sald otwarcia jako szkic — zaksięguj go przyciskiem Zaksięguj."));
    });

  const doOpeningPost = (setId: string) =>
    run(async () => {
      await post({ action: "opening-post", setId });
      await load(organizationId);
      setNotice(ph("Zaksięgowano bilans otwarcia jako wpis dziennika."));
    });

  const formationPayload = () => ({
    name: fName,
    address: fAddress,
    postalCode: fPostal,
    city: fCity,
    capitalMinor: fCapital ? toMinor(fCapital) : null,
    partners: fPartners
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [name, shares, value] = line.split(";").map((p) => p.trim());
        return {
          name: name ?? "",
          sharesCount: Number(shares ?? 0),
          shareValueMinor: value ? toMinor(value) : 0,
        };
      }),
    pkd: fPkd.split(",").map((v) => v.trim()).filter(Boolean),
    representationMethod: fRepresentation,
    boardMembers: fBoard.split("\n").map((v) => v.trim()).filter(Boolean),
  });

  const doFormationSave = () =>
    run(async () => {
      if (formationId) {
        await post({ action: "formation-update", formationId, ...formationPayload() });
      } else {
        const result = await post({ action: "formation-create", ...formationPayload() });
        const created = result.formation as Formation;
        setFormationId(created.id);
      }
      await load(organizationId);
      setNotice(ph("Zapisano dane kreatora spółki."));
    });

  const editFormation = (formation: Formation) => {
    setFormationId(formation.id);
    setFName(formation.data.name);
    setFAddress(formation.data.address);
    setFPostal(formation.data.postalCode);
    setFCity(formation.data.city);
    setFCapital(formation.data.capitalMinor ? String(formation.data.capitalMinor / 100) : "");
    setFPartners(
      formation.data.partners
        .map((p) => `${p.name}; ${p.sharesCount}; ${p.shareValueMinor / 100}`)
        .join("\n"),
    );
    setFPkd(formation.data.pkd.join(", "));
    setFRepresentation(formation.data.representationMethod);
    setFBoard(formation.data.boardMembers.join("\n"));
  };

  const obTotals = obLines.reduce(
    (acc, line) => {
      const minor = line.amount ? toMinor(line.amount) : 0;
      if (line.side === "debit") acc.debit += minor;
      else acc.credit += minor;
      return acc;
    },
    { debit: 0, credit: 0 },
  );

  return (
    <main id="main" tabIndex={-1} className="shell page-stack">
      <h1>{ph("Automatyzacja")}</h1>
      <HelpLink taskId="mainstream-automation" />
      <p>{ph("Automatyzacja przygotowuje i proponuje — skutki prawne i finansowe zawsze akceptuje człowiek. Dane firm pochodzą wyłącznie z prawdziwych rejestrów (KRS, GUS, biała lista VAT, CEIDG).")}</p>

      <label className="field">
        <span>{ph("Organizacja")}</span>
        <select
          value={organizationId}
          onChange={async (e) => {
            setOrganizationId(e.target.value);
            await load(e.target.value);
          }}
        >
          {organizations.map((o) => (
            <option key={o.id} value={o.id}>{o.legalName}</option>
          ))}
        </select>
      </label>

      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="form-ok" role="status">{notice}</p>}

      <section aria-label={ph("Przejęcie firmy jednym numerem")}>
        <h2>{ph("Przejęcie firmy jednym numerem")}</h2>
        <p>{ph("Podaj NIP albo KRS — SALDO pobierze odpis KRS, dane GUS i status białej listy VAT i pokaże propozycję organizacji z różnicami do akceptacji. Bez potwierdzenia w rejestrach propozycja nie powstanie.")}</p>
        <label className="field">
          <span>{ph("Szukaj po")}</span>
          <select value={lookupKind} onChange={(e) => setLookupKind(e.target.value)}>
            <option value="nip">NIP</option>
            <option value="krs">KRS</option>
          </select>
        </label>
        <label className="field">
          <span>{ph("Numer")}</span>
          <input value={lookupValue} onChange={(e) => setLookupValue(e.target.value)} />
        </label>
        <button className="button" type="button" disabled={busy || !lookupValue} onClick={doTakeoverFetch}>
          {ph("Pobierz z rejestrów")}
        </button>

        {takeovers.map((takeover) => (
          <article className="offer-card" key={takeover.id}>
            <h3>{takeover.lookupKind.toUpperCase()} {takeover.lookupValue} — {takeover.status}</h3>
            <ul>
              {takeover.sources.map((source) => (
                <li key={source.source}>
                  {source.source}: {source.status}
                  {source.error ? ` — ${source.error}` : ""}
                  {source.requestId ? ` (requestId: ${source.requestId})` : ""}
                </li>
              ))}
            </ul>
            {takeover.error && <p className="form-error" role="alert">{takeover.error}</p>}
            {takeover.proposed && (
              <>
                <dl>
                  <dt>{ph("Nazwa")}</dt><dd>{takeover.proposed.legalName}</dd>
                  <dt>NIP</dt><dd>{takeover.proposed.nip ?? "—"}</dd>
                  <dt>REGON</dt><dd>{takeover.proposed.regon ?? "—"}</dd>
                  <dt>KRS</dt><dd>{takeover.proposed.krs ?? "—"}</dd>
                  <dt>{ph("Forma prawna")}</dt><dd>{takeover.proposed.legalForm ?? "—"}</dd>
                  <dt>{ph("Adres siedziby")}</dt>
                  <dd>{[takeover.proposed.address, takeover.proposed.postalCode, takeover.proposed.city].filter(Boolean).join(", ") || "—"}</dd>
                  <dt>{ph("Kapitał zakładowy")}</dt>
                  <dd>{takeover.proposed.capitalMinor !== null ? zl(takeover.proposed.capitalMinor) : "—"}</dd>
                  <dt>{ph("Status VAT (biała lista)")}</dt><dd>{takeover.proposed.vatStatus ?? "—"}</dd>
                </dl>
                {takeover.proposed.pkd.length > 0 && (
                  <p>PKD: {takeover.proposed.pkd.map((p) => `${p.code ?? ""} ${p.description}${p.primary ? " ★" : ""}`).join("; ")}</p>
                )}
                {takeover.proposed.representation && (
                  <p>
                    {ph("Reprezentacja")}: {takeover.proposed.representation.method ?? "—"}
                    {" · "}
                    {takeover.proposed.representation.members.map((m) => `${m.name} (${m.function ?? "—"})`).join(", ")}
                  </p>
                )}
                {takeover.missing.length > 0 && (
                  <>
                    <p>{ph("Braki po przejęciu (zadania onboardingowe):")}</p>
                    <ul>{takeover.missing.map((item) => <li key={item}>{item}</li>)}</ul>
                  </>
                )}
                {takeover.status === "draft" && (
                  <p>
                    <button className="button" type="button" disabled={busy} onClick={() => doTakeoverAccept(takeover.id)}>
                      {ph("Akceptuję — utwórz organizację")}
                    </button>{" "}
                    <button
                      className="button-secondary button-sm" type="button" disabled={busy}
                      onClick={() => run(async () => {
                        await post({ action: "takeover-reject", proposalId: takeover.id }, false);
                        await loadTakeovers();
                      })}
                    >
                      {ph("Odrzuć propozycję")}
                    </button>
                  </p>
                )}
                {takeover.acceptedOrganizationId && (
                  <p>{ph("Utworzona organizacja:")} {takeover.acceptedOrganizationId}</p>
                )}
              </>
            )}
          </article>
        ))}
      </section>

      <section aria-label={ph("Salda otwarcia")}>
        <h2>{ph("Salda otwarcia")}</h2>
        <p>{ph("Bilans otwarcia księguje się tylko, gdy Wn = Ma co do grosza. Zestaw zapisuje się najpierw jako szkic, a zaksięgowanie tworzy wpis dziennika z dowodem.")}</p>
        <label className="field">
          <span>{ph("Data sald otwarcia")}</span>
          <input type="date" value={obDate} onChange={(e) => setObDate(e.target.value)} />
        </label>
        {obLines.map((line, index) => (
          <div className="field-row" key={index}>
            <label className="field">
              <span>{ph("Konto")}</span>
              <select
                value={line.accountCode}
                onChange={(e) => {
                  const next = [...obLines];
                  next[index] = { ...line, accountCode: e.target.value };
                  setObLines(next);
                }}
              >
                <option value="">—</option>
                {accounts.map((account) => (
                  <option key={account.code} value={account.code}>
                    {account.code} {account.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{ph("Strona")}</span>
              <select
                value={line.side}
                onChange={(e) => {
                  const next = [...obLines];
                  next[index] = { ...line, side: e.target.value };
                  setObLines(next);
                }}
              >
                <option value="debit">{ph("Wn")}</option>
                <option value="credit">{ph("Ma")}</option>
              </select>
            </label>
            <label className="field">
              <span>{ph("Kwota (zł)")}</span>
              <input
                inputMode="decimal" value={line.amount}
                onChange={(e) => {
                  const next = [...obLines];
                  next[index] = { ...line, amount: e.target.value };
                  setObLines(next);
                }}
              />
            </label>
            <label className="field">
              <span>{ph("Opis linii")}</span>
              <input
                value={line.label}
                onChange={(e) => {
                  const next = [...obLines];
                  next[index] = { ...line, label: e.target.value };
                  setObLines(next);
                }}
              />
            </label>
          </div>
        ))}
        <p>
          <button
            className="button-secondary button-sm" type="button"
            onClick={() => setObLines([...obLines, { accountCode: "", side: "debit", amount: "", label: "" }])}
          >
            {ph("Dodaj linię")}
          </button>
        </p>
        <p>
          {ph("Wn")}: <strong className="money">{zl(obTotals.debit)}</strong>{" · "}
          {ph("Ma")}: <strong className="money">{zl(obTotals.credit)}</strong>
          {obTotals.debit !== obTotals.credit && ` · ${ph("różnica")} ${zl(obTotals.debit - obTotals.credit)}`}
        </p>
        <button className="button" type="button" disabled={busy || !organizationId || !obDate} onClick={doOpeningCreate}>
          {ph("Zapisz zestaw sald")}
        </button>
        {(overview?.openingBalances ?? []).map((set) => (
          <article className="offer-card" key={set.id}>
            <h3>{set.asOfDate} · {set.period} · {set.status}</h3>
            <p>{ph("Wn")} {zl(set.totalDebitMinor)} · {ph("Ma")} {zl(set.totalCreditMinor)}</p>
            <ul>
              {set.lines.map((line, i) => (
                <li key={i}>{line.accountCode} {line.side === "debit" ? ph("Wn") : ph("Ma")} {zl(line.amountMinor)}{line.label ? ` — ${line.label}` : ""}</li>
              ))}
            </ul>
            {set.evidenceId && <p>{ph("Evidence ID:")} {set.evidenceId}</p>}
            {set.status === "draft" && (
              <button className="button" type="button" disabled={busy} onClick={() => doOpeningPost(set.id)}>
                {ph("Zaksięguj bilans otwarcia")}
              </button>
            )}
          </article>
        ))}
      </section>

      <section aria-label={ph("Nowa spółka S24-ready")}>
        <h2>{ph("Nowa spółka S24-ready")}</h2>
        <p>{ph("Kreator zbiera dane pod wzorzec S24 i generuje projekt umowy jako dokument przygotowawczy. Umowę zawierają wspólnicy w S24 albo u notariusza — SALDO nie składa wniosków, bo S24 nie udostępnia do tego API.")}</p>
        <label className="field">
          <span>{ph("Firma spółki")}</span>
          <input value={fName} onChange={(e) => setFName(e.target.value)} />
        </label>
        <label className="field">
          <span>{ph("Adres siedziby")}</span>
          <input value={fAddress} onChange={(e) => setFAddress(e.target.value)} />
        </label>
        <label className="field">
          <span>{ph("Kod pocztowy")}</span>
          <input value={fPostal} onChange={(e) => setFPostal(e.target.value)} />
        </label>
        <label className="field">
          <span>{ph("Miejscowość")}</span>
          <input value={fCity} onChange={(e) => setFCity(e.target.value)} />
        </label>
        <label className="field">
          <span>{ph("Kapitał zakładowy (zł)")}</span>
          <input inputMode="decimal" value={fCapital} onChange={(e) => setFCapital(e.target.value)} />
        </label>
        <label className="field">
          <span>{ph("Wspólnicy — po jednym w linii: nazwa; liczba udziałów; wartość udziału (zł)")}</span>
          <textarea rows={3} value={fPartners} onChange={(e) => setFPartners(e.target.value)} />
        </label>
        <label className="field">
          <span>{ph("Kody PKD (po przecinku)")}</span>
          <input value={fPkd} onChange={(e) => setFPkd(e.target.value)} />
        </label>
        <label className="field">
          <span>{ph("Sposób reprezentacji")}</span>
          <input value={fRepresentation} onChange={(e) => setFRepresentation(e.target.value)} />
        </label>
        <label className="field">
          <span>{ph("Zarząd — po jednej osobie w linii")}</span>
          <textarea rows={2} value={fBoard} onChange={(e) => setFBoard(e.target.value)} />
        </label>
        <p>
          <button className="button" type="button" disabled={busy || !organizationId} onClick={doFormationSave}>
            {ph("Zapisz dane spółki")}
          </button>{" "}
          <button
            className="button-secondary button-sm" type="button"
            disabled={busy || !formationId}
            onClick={() => run(async () => {
              await post({ action: "formation-generate", formationId });
              await load(organizationId);
              setNotice(ph("Wygenerowano pakiet: projekt umowy i checklistę złożenia w S24 (sprawa w Moich sprawach)."));
            })}
          >
            {ph("Generuj pakiet S24-ready")}
          </button>
        </p>
        {(overview?.formations ?? []).map((formation) => (
          <article className="offer-card" key={formation.id}>
            <h3>{formation.data.name || "—"} · {formation.status}</h3>
            {!formation.complete && (
              <ul>{formation.missing.map((item) => <li key={item}>{item}</li>)}</ul>
            )}
            <p>
              <button className="button-secondary button-sm" type="button" onClick={() => editFormation(formation)}>
                {ph("Edytuj w kreatorze")}
              </button>
            </p>
            {formation.articlesDraft && (
              <details>
                <summary>{ph("Projekt umowy spółki (dokument przygotowawczy)")}</summary>
                <pre>{formation.articlesDraft}</pre>
              </details>
            )}
            {formation.status === "ready" && (
              <>
                <label className="field">
                  <span>{ph("Dowód ręcznego złożenia w S24 (np. numer wniosku i data)")}</span>
                  <input value={filedNote} onChange={(e) => setFiledNote(e.target.value)} />
                </label>
                <button
                  className="button" type="button" disabled={busy || !filedNote}
                  onClick={() => run(async () => {
                    await post({ action: "formation-filed", formationId: formation.id, note: filedNote });
                    await load(organizationId);
                    setNotice(ph("Odnotowano ręczne złożenie w S24 na podstawie Twojego dowodu."));
                  })}
                >
                  {ph("Złożyłem wniosek w S24 osobiście")}
                </button>
              </>
            )}
          </article>
        ))}
      </section>

      <section aria-label={ph("Monitoring zmian kontrahentów")}>
        <h2>{ph("Monitoring zmian kontrahentów")}</h2>
        <p>{ph("Obserwowani kontrahenci są codziennie sprawdzani w KRS. Alert powstaje tylko z różnicy między dwoma prawdziwymi odpisami — gdy KRS nie odpowie, nie ma alertu, jest zapisany błąd sprawdzenia.")}</p>
        <label className="field">
          <span>{ph("Kontrahent z numerem KRS")}</span>
          <select value={watchCounterparty} onChange={(e) => setWatchCounterparty(e.target.value)}>
            <option value="">—</option>
            {(overview?.counterparties ?? []).filter((c) => c.krs).map((c) => (
              <option key={c.id} value={c.id}>{c.name} · {ph("KRS")} {c.krs}</option>
            ))}
          </select>
        </label>
        <p>
          <button
            className="button" type="button" disabled={busy || !watchCounterparty}
            onClick={() => run(async () => {
              await post({ action: "watch-add", counterpartyId: watchCounterparty });
              await load(organizationId);
              setNotice(ph("Dodano kontrahenta do obserwacji — zapisano snapshot z odpisu KRS."));
            })}
          >
            {ph("Obserwuj kontrahenta")}
          </button>{" "}
          <button
            className="button-secondary button-sm" type="button" disabled={busy || !organizationId}
            onClick={() => run(async () => {
              const result = await post({ action: "watch-check" });
              await load(organizationId);
              setNotice(`${ph("Sprawdzono")}: ${String(result.checked)}, ${ph("zmian")}: ${String(result.changed)}, ${ph("błędów")}: ${String(result.failed)}`);
            })}
          >
            {ph("Sprawdź zmiany teraz")}
          </button>
        </p>
        <ul>
          {(overview?.watches ?? []).map((watch) => (
            <li key={watch.id}>
              {watch.counterpartyName} · {ph("KRS")} {watch.krs}
              {watch.lastCheckedAt ? ` · ${ph("ostatnie sprawdzenie")} ${watch.lastCheckedAt.slice(0, 10)}` : ""}
              {watch.lastError ? ` · ${watch.lastError}` : ""}
            </li>
          ))}
        </ul>
        {(overview?.alerts ?? []).filter((a) => a.status === "open").map((alert) => (
          <article className="offer-card" key={alert.id}>
            <h3>{ph("Zmiana w KRS:")} {alert.counterpartyName}</h3>
            <ul>
              {alert.changes.map((change) => (
                <li key={change.field}>{change.label}: {change.before ?? "—"} → {change.after ?? "—"}</li>
              ))}
            </ul>
            <button
              className="button-secondary button-sm" type="button" disabled={busy}
              onClick={() => run(async () => {
                await post({ action: "alert-ack", alertId: alert.id });
                await load(organizationId);
              })}
            >
              {ph("Potwierdzam zapoznanie")}
            </button>
          </article>
        ))}
      </section>

      <section aria-label={ph("Re-weryfikacja rejestrów")}>
        <h2>{ph("Re-weryfikacja rejestrów")}</h2>
        <p>{ph("Raz w miesiącu SALDO ponownie weryfikuje kontrahentów na białej liście VAT, w CEIDG i VIES. Alert powstaje przy wykreśleniu albo zmianie statusu, z dowodem w postaci zapisanej weryfikacji (requestId i data).")}</p>
        <button
          className="button" type="button" disabled={busy || !organizationId}
          onClick={() => run(async () => {
            const result = await post({ action: "reverify-run" });
            const runData = result.run as ReverifyRun;
            await load(organizationId);
            setNotice(`${ph("Re-weryfikacja zakończona. Alertów:")} ${runData.alertsCount}`);
          })}
        >
          {ph("Uruchom re-weryfikację teraz")}
        </button>
        <ul>
          {(overview?.reverifications ?? []).map((runItem) => (
            <li key={runItem.id}>
              {runItem.period} · {runItem.trigger} · {ph("alertów")} {runItem.alertsCount} · {runItem.createdAt.slice(0, 10)}
            </li>
          ))}
        </ul>
      </section>

      <section aria-label={ph("Zamykanie miesiąca")}>
        <h2>{ph("Zamykanie miesiąca")}</h2>
        <p>{ph("SALDO przygotowuje paczkę zamknięcia w tle: oczekujące dekretacje, nierozliczone transakcje, braki dokumentów i wstępne zobowiązania podatkowe. Miesiąc zamyka dopiero Twoje zatwierdzenie paczki.")}</p>
        <label className="field">
          <span>{ph("Okres (RRRR-MM)")}</span>
          <input value={mcPeriod} onChange={(e) => setMcPeriod(e.target.value)} placeholder="2026-11" />
        </label>
        <button
          className="button" type="button" disabled={busy || !organizationId || !mcPeriod}
          onClick={() => run(async () => {
            await post({ action: "monthclose-prepare", period: mcPeriod });
            await load(organizationId);
            setNotice(ph("Przygotowano paczkę zamknięcia — sprawdź ją i zatwierdź, aby zamknąć miesiąc."));
          })}
        >
          {ph("Przygotuj paczkę")}
        </button>
        {(overview?.monthClose ?? []).map((pkg) => (
          <article className="offer-card" key={pkg.id}>
            <h3>{pkg.period} · {pkg.status}</h3>
            <ul>
              <li>{ph("Oczekujące dekretacje")}: {String(pkg.payload.proposedPostings ?? "—")}</li>
              <li>{ph("Nierozliczone transakcje")}: {String(pkg.payload.unmatchedTransactions ?? "—")}</li>
              <li>{ph("Dokumenty bez przetworzenia")}: {String(pkg.payload.unprocessedDocuments ?? "—")}</li>
              <li>{ph("Zaksięgowane wpisy")}: {String(pkg.payload.postedEntries ?? "—")}</li>
            </ul>
            {Array.isArray(pkg.payload.obligations) && (
              <ul>
                {(pkg.payload.obligations as { title: string; dueDate: string; estimatedAmountMinor: number | null }[]).map((ob, i) => (
                  <li key={i}>{ob.title} · {ob.dueDate} · {ob.estimatedAmountMinor !== null ? zl(ob.estimatedAmountMinor) : ph("kwota do ustalenia")}</li>
                ))}
              </ul>
            )}
            {typeof pkg.payload.taxError === "string" && pkg.payload.taxError && (
              <p className="form-error" role="alert">{pkg.payload.taxError}</p>
            )}
            {pkg.status === "prepared" && (
              <p>
                <button
                  className="button" type="button" disabled={busy}
                  onClick={() => run(async () => {
                    await post({ action: "monthclose-approve", packageId: pkg.id });
                    await load(organizationId);
                    setNotice(ph("Zatwierdzono paczkę — miesiąc został zamknięty silnikiem księgowym."));
                  })}
                >
                  {ph("Zatwierdź i zamknij miesiąc")}
                </button>{" "}
                <button
                  className="button-secondary button-sm" type="button" disabled={busy}
                  onClick={() => run(async () => {
                    await post({ action: "monthclose-reject", packageId: pkg.id });
                    await load(organizationId);
                  })}
                >
                  {ph("Odrzuć paczkę")}
                </button>
              </p>
            )}
          </article>
        ))}
      </section>

      <section aria-label={ph("Kadry: onboarding i offboarding")}>
        <h2>{ph("Kadry: onboarding i offboarding")}</h2>
        <p>{ph("Jeden obieg tworzy sprawę z checklistą i terminami typowanymi. Zgłoszenia ZUS pozostają ręczne przez PUE — SALDO przygotowuje dane przygotowawcze i pilnuje terminów ustawowych.")}</p>
        <label className="field">
          <span>{ph("Rodzaj obiegu")}</span>
          <select value={hrKind} onChange={(e) => setHrKind(e.target.value)}>
            <option value="onboarding">{ph("Przyjęcie (onboarding)")}</option>
            <option value="offboarding">{ph("Odejście (offboarding)")}</option>
          </select>
        </label>
        <label className="field">
          <span>{ph("Pracownik z listy")}</span>
          <select value={hrEmployee} onChange={(e) => setHrEmployee(e.target.value)}>
            <option value="">—</option>
            {(overview?.employees ?? []).map((employee) => (
              <option key={employee.id} value={employee.id}>{employee.name}</option>
            ))}
          </select>
        </label>
        {!hrEmployee && (
          <label className="field">
            <span>{ph("Imię i nazwisko (gdy pracownika nie ma jeszcze na liście)")}</span>
            <input value={hrName} onChange={(e) => setHrName(e.target.value)} />
          </label>
        )}
        <label className="field">
          <span>{ph("Data rozpoczęcia / ustania zatrudnienia")}</span>
          <input type="date" value={hrDate} onChange={(e) => setHrDate(e.target.value)} />
        </label>
        <button
          className="button" type="button" disabled={busy || !organizationId || !hrDate}
          onClick={() => run(async () => {
            await post({
              action: "hr-flow-create", kind: hrKind,
              employeeId: hrEmployee || null, employeeName: hrName, startDate: hrDate,
            });
            await load(organizationId);
            setNotice(ph("Utworzono sprawę obiegu pracownika — kroki i terminy znajdziesz w Moich sprawach."));
          })}
        >
          {ph("Utwórz obieg")}
        </button>
        <ul>
          {(overview?.hrFlows ?? []).map((flow) => (
            <li key={flow.id}>
              {flow.caseNumber ?? ""} · {flow.employeeName} · {flow.kind} · {flow.startDate ?? ""}
            </li>
          ))}
        </ul>
      </section>

      <section aria-label={ph("Roczny PIT wstępnie wypełniony")}>
        <h2>{ph("Roczny PIT wstępnie wypełniony")}</h2>
        <p>{ph("SALDO zbiera PIT-11 z Twoich dokumentów do jednego wstępnego rozliczenia rocznego w module PIT osoby prywatnej. Źródła z odczytu dokumentu wymagają potwierdzenia, a braki są wyszczególnione. Złożenie odbywa się poza SALDO.")}</p>
        <label className="field">
          <span>{ph("Rok podatkowy")}</span>
          <input inputMode="numeric" value={pitYear} onChange={(e) => setPitYear(e.target.value)} />
        </label>
        <button
          className="button" type="button" disabled={busy || !organizationId}
          onClick={() => run(async () => {
            const result = await post({ action: "pit-prefill", year: Number(pitYear), form: "PIT-37" });
            setPitResult({
              attachedCount: Number(result.attachedCount ?? 0),
              gaps: (result.gaps as string[]) ?? [],
            });
            setNotice(ph("Wstępnie wypełniono rozliczenie — otwórz PIT osoby prywatnej, aby zweryfikować i zatwierdzić."));
          })}
        >
          {ph("Zbierz PIT-11 i wstępnie wypełnij")}
        </button>
        {pitResult && (
          <>
            <p>{ph("Dołączone PIT-11:")} {pitResult.attachedCount}</p>
            <ul>{pitResult.gaps.map((gap) => <li key={gap}>{gap}</li>)}</ul>
          </>
        )}
      </section>

      <section aria-label={ph("Biuro: braki dokumentów klientów")}>
        <h2>{ph("Biuro: braki dokumentów klientów")}</h2>
        <p>{ph("Dla każdej organizacji, którą obsługujesz, SALDO liczy braki dokumentów za miesiąc z prawdziwych danych (wyciągi, faktury, dokumenty). Przypomnienie wysyła skonfigurowany kanał e-mail; bez konfiguracji zapisuje się szkic i nic nie jest wysyłane.")}</p>
        <label className="field">
          <span>{ph("Okres (RRRR-MM)")}</span>
          <input value={officePeriod} onChange={(e) => setOfficePeriod(e.target.value)} />
        </label>
        <button
          className="button" type="button" disabled={busy}
          onClick={() => run(async () => {
            await loadOffice(officePeriod);
            setNotice(ph("Odświeżono listę braków z bieżących danych organizacji klientów."));
          })}
        >
          {ph("Odśwież braki")}
        </button>
        <label className="field">
          <span>{ph("Szablon szybkiej odpowiedzi do przypomnień")}</span>
          <select value={chaseTemplateId} onChange={(e) => setChaseTemplateId(e.target.value)}>
            <option value="">{ph("Domyślny tekst SALDO")}</option>
            {chaseTemplates.map((template) => (
              <option key={template.id} value={template.id}>
                {template.name} ({template.language})
              </option>
            ))}
          </select>
        </label>
        <p>{ph("Wybrany szablon podstawia pola sprawy: {klient}, {okres}, {pozycja}, {biuro}. Bez wyboru przypomnienie używa dotychczasowego tekstu SALDO.")}</p>
        {(office?.clients ?? []).map((client) => (
          <article className="offer-card" key={client.organizationId}>
            <h3>{client.legalName} <small>({client.role})</small></h3>
            <p>
              <a
                className="button-secondary button-sm"
                href={`/api/automation/package?organizationId=${client.organizationId}&period=${officePeriod}`}
                download
              >
                {ph("Pobierz paczkę miesiąca (ZIP z manifestem)")}
              </a>
            </p>
            <ul>
              {client.requests.map((request) => (
                <li key={request.id}>
                  {request.label}: {request.status}
                  {request.reminderCount > 0 && ` · ${ph("przypomnień")} ${request.reminderCount}`}
                  {request.escalationLevel > 0 && ` · ${ph("eskalacja")} ${request.escalationLevel}`}
                  {request.lastReminderStatus && ` · ${ph("ostatnie")} ${request.lastReminderStatus}`}
                  {(request.status === "missing" || request.status === "requested") && (
                    <>
                      {" "}
                      <button
                        className="button-secondary button-sm" type="button" disabled={busy}
                        onClick={() => run(async () => {
                          await post({
                            action: "office-remind", requestId: request.id, channel: "email",
                            ...(chaseTemplateId ? { templateId: chaseTemplateId } : {}),
                          }, false);
                          await loadOffice(officePeriod);
                        })}
                      >
                        {ph("Wyślij przypomnienie")}
                      </button>{" "}
                      <button
                        className="button-secondary button-sm" type="button" disabled={busy}
                        onClick={() => run(async () => {
                          await post({ action: "office-waive", requestId: request.id }, false);
                          await loadOffice(officePeriod);
                        })}
                      >
                        {ph("Nie dotyczy")}
                      </button>
                    </>
                  )}
                  {request.draftText && (
                    <details>
                      <summary>{ph("Treść przypomnienia / szkic")}</summary>
                      <pre>{request.draftText}</pre>
                    </details>
                  )}
                </li>
              ))}
            </ul>
          </article>
        ))}
      </section>

      <section aria-label={ph("Biblioteka szablonów szybkich odpowiedzi")}>
        <h2>{ph("Biblioteka szablonów szybkich odpowiedzi")}</h2>
        <p>{ph("Szablony biura do ścigania dokumentów: treść jest Twoja, SALDO podstawia tylko pola sprawy ({klient}, {okres}, {pozycja}, {biuro}) i wysyła dotychczasowymi kanałami. Szablony wbudowane są tylko do odczytu; własne możesz dodawać, edytować i usuwać.")}</p>
        <ul>
          {chaseTemplates.map((template) => (
            <li key={template.id}>
              <strong>{template.name}</strong> ({template.language})
              {template.builtin ? ` · ${ph("wbudowany")}` : ""}
              {template.subject ? <><br />{template.subject}</> : null}
              <details>
                <summary>{ph("Treść szablonu")}</summary>
                <pre>{template.body}</pre>
              </details>
              {!template.builtin && (
                <>
                  <button
                    className="button-secondary button-sm" type="button" disabled={busy}
                    onClick={() => {
                      setTplEditingId(template.id);
                      setTplName(template.name);
                      setTplLanguage(template.language);
                      setTplSubject(template.subject);
                      setTplBody(template.body);
                    }}
                  >
                    {ph("Edytuj")}
                  </button>{" "}
                  <button
                    className="button-secondary button-sm" type="button" disabled={busy}
                    onClick={() => run(async () => {
                      await post({ action: "template-delete", templateId: template.id }, false);
                      await loadTemplates();
                      setNotice(ph("Usunięto szablon."));
                    })}
                  >
                    {ph("Usuń")}
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
        <h3>{tplEditingId ? ph("Edytuj szablon") : ph("Nowy szablon")}</h3>
        <label className="field">
          <span>{ph("Nazwa szablonu")}</span>
          <input value={tplName} onChange={(e) => setTplName(e.target.value)} />
        </label>
        <label className="field">
          <span>{ph("Język szablonu")}</span>
          <select value={tplLanguage} onChange={(e) => setTplLanguage(e.target.value)}>
            <option value="pl">PL</option>
            <option value="en">EN</option>
          </select>
        </label>
        <label className="field">
          <span>{ph("Temat wiadomości")}</span>
          <input value={tplSubject} onChange={(e) => setTplSubject(e.target.value)} />
        </label>
        <label className="field">
          <span>{ph("Treść szablonu")}</span>
          <textarea rows={8} value={tplBody} onChange={(e) => setTplBody(e.target.value)} />
        </label>
        <button
          className="button" type="button" disabled={busy}
          onClick={() => run(async () => {
            if (tplEditingId) {
              await post({
                action: "template-update", templateId: tplEditingId,
                name: tplName, language: tplLanguage, subject: tplSubject, body: tplBody,
              }, false);
              setNotice(ph("Zapisano zmiany szablonu."));
            } else {
              await post({
                action: "template-create",
                name: tplName, language: tplLanguage, subject: tplSubject, body: tplBody,
              }, false);
              setNotice(ph("Dodano szablon do biblioteki."));
            }
            setTplEditingId("");
            setTplName("");
            setTplSubject("");
            setTplBody("");
            await loadTemplates();
          })}
        >
          {tplEditingId ? ph("Zapisz szablon") : ph("Dodaj szablon")}
        </button>
      </section>
    </main>
  );
}

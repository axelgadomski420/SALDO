"use client";

import { ph } from "@/app/i18n-client";
import { useCallback, useEffect, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface Profile {
  id: string; subjectKind: string; fullName: string;
  peselMasked: string | null; nip: string | null; regon: string | null;
  krs: string | null; source: string; verificationMethod: string | null;
  verifiedAt: string | null;
}
interface Member { name: string; role: string | null; suspended: boolean }
interface Representation {
  id: string; krsNumber: string | null; register: string | null;
  entityName: string | null; legalForm: string | null;
  bodyName: string | null; representationMethod: string | null;
  members: Member[]; prokurenci: Member[]; extractDate: string | null;
  fetchedAt: string;
}
interface Poa {
  id: string; grantor: string; attorneyName: string; scope: string;
  validFrom: string; validTo: string | null; status: string; state: string;
  evidenceId: string | null;
}
interface ServiceStatus {
  id: string; name: string; status: string; instruction: string;
  configured: boolean;
}
interface IdentityData {
  profiles: Profile[]; representation: Representation[];
  powersOfAttorney: Poa[]; services: ServiceStatus[]; peselNote: string;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

export default function IdentityPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [data, setData] = useState<IdentityData | null>(null);
  const [profileForm, setProfileForm] = useState({
    subjectKind: "organization", fullName: "", pesel: "", nip: "",
    regon: "", krs: "", verificationMethod: "",
  });
  const [krs, setKrs] = useState("");
  const [ceidgNip, setCeidgNip] = useState("");
  const [poaForm, setPoaForm] = useState({
    grantor: "", attorneyName: "", scope: "", validFrom: "", validTo: "",
    evidenceId: "",
  });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string) => {
    setData(await fetchJson<IdentityData>(
      `/api/identity?organizationId=${encodeURIComponent(orgId)}`,
    ));
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const result = await fetchJson<{ organizations: Organization[] }>(
          "/api/organizations",
        );
        const orgs = result.organizations ?? [];
        setOrganizations(orgs);
        const orgId = orgs[0]?.id ?? "";
        setOrganizationId(orgId);
        if (orgId) await load(orgId);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : ph("Brak połączenia z serwerem SALDO."));
      }
    })();
  }, [load]);

  async function act(body: Record<string, unknown>, done: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await fetchJson<Record<string, unknown>>("/api/identity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      setNotice(
        typeof result.instruction === "string"
          ? `${ph("CEIDG nieskonfigurowane.")} ${result.instruction}`
          : done,
      );
      await load(organizationId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Żądanie nie powiodło się."));
    } finally { setBusy(false); }
  }

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Tożsamość i reprezentacja")}>
          <a href="/">{ph("Start")}</a>
          <a href="/legal">{ph("Prawo i zmiany prawne")}</a>
          <a href="/crm">{ph("CRM i kontrahenci")}</a>
        </nav>
      </header>

      <section className="panel">
        <h1>{ph("IDENTITY — tożsamość i reprezentacja")}</h1>
        <p>{data?.peselNote ?? ph("PESEL jest identyfikatorem, nie dowodem tożsamości.")}</p>
        <label>
          {ph("Organizacja")}
          <select
            value={organizationId}
            onChange={(event) => {
              setOrganizationId(event.target.value);
              void load(event.target.value).catch((caught) =>
                setError(caught instanceof Error ? caught.message : String(caught)),
              );
            }}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>{org.legalName}</option>
            ))}
          </select>
        </label>
        {error ? <p role="alert">{error}</p> : null}
        {notice ? <p role="status">{notice}</p> : null}
      </section>

      <section className="panel">
        <h2>{ph("Profil tożsamości")}</h2>
        <ul>
          {(data?.profiles ?? []).map((profile) => (
            <li key={profile.id}>
              <strong>{profile.fullName}</strong> ({profile.subjectKind})
              {profile.peselMasked ? `, PESEL ${profile.peselMasked}` : ""}
              {profile.nip ? `, NIP ${profile.nip}` : ""}
              {profile.regon ? `, REGON ${profile.regon}` : ""}
              {profile.krs ? `, KRS ${profile.krs}` : ""}
              <br />
              {ph("Źródło: {0}", profile.source)}
              {profile.verificationMethod
                ? `, ${ph("metoda weryfikacji: {0}", profile.verificationMethod)}`
                : ""}
              {profile.verifiedAt
                ? `, ${ph("zweryfikowano: {0}", profile.verifiedAt.slice(0, 10))}`
                : ""}
            </li>
          ))}
        </ul>
        <label>{ph("Rodzaj podmiotu")}
          <select value={profileForm.subjectKind}
            onChange={(e) => setProfileForm({ ...profileForm, subjectKind: e.target.value })}>
            <option value="organization">{ph("organizacja")}</option>
            <option value="person">{ph("osoba")}</option>
          </select>
        </label>
        <label>{ph("Imię i nazwisko / nazwa")}
          <input value={profileForm.fullName}
            onChange={(e) => setProfileForm({ ...profileForm, fullName: e.target.value })} />
        </label>
        <label>{ph("PESEL (tylko osoba; szyfrowany i maskowany)")}
          <input value={profileForm.pesel} inputMode="numeric"
            onChange={(e) => setProfileForm({ ...profileForm, pesel: e.target.value })} />
        </label>
        <label>NIP
          <input value={profileForm.nip}
            onChange={(e) => setProfileForm({ ...profileForm, nip: e.target.value })} />
        </label>
        <label>REGON
          <input value={profileForm.regon}
            onChange={(e) => setProfileForm({ ...profileForm, regon: e.target.value })} />
        </label>
        <label>KRS
          <input value={profileForm.krs}
            onChange={(e) => setProfileForm({ ...profileForm, krs: e.target.value })} />
        </label>
        <label>{ph("Metoda weryfikacji (np. dokument z Evidence ID)")}
          <input value={profileForm.verificationMethod}
            onChange={(e) => setProfileForm({ ...profileForm, verificationMethod: e.target.value })} />
        </label>
        <button type="button" disabled={busy}
          onClick={() => void act(
            { action: "upsert-profile", ...profileForm },
            ph("Zapisano profil tożsamości; identyfikatory są maskowane."),
          )}>
          {ph("Zapisz profil")}
        </button>
      </section>

      <section className="panel">
        <h2>{ph("Reprezentacja z KRS (otwarte API MS)")}</h2>
        <p>{ph("Nazwiska osób fizycznych są w otwartym API KRS pseudonimizowane przez źródło; SALDO zapisuje je tak, jak opublikowano.")}</p>
        <label>{ph("Numer KRS")}
          <input value={krs} inputMode="numeric"
            onChange={(e) => setKrs(e.target.value)} placeholder="0000123456" />
        </label>
        <button type="button" disabled={busy || !krs.trim()}
          onClick={() => void act(
            { action: "krs-representation", krs },
            ph("Pobrano reprezentację z KRS i zapisano migawkę z datą odpisu."),
          )}>
          {ph("Pobierz reprezentację z KRS")}
        </button>
        {(data?.representation ?? []).map((item) => (
          <article key={item.id}>
            <h3>{item.entityName} ({item.legalForm})</h3>
            <p>
              {ph("KRS {0}, rejestr {1}, odpis na dzień {2}.",
                item.krsNumber ?? "", item.register ?? "",
                item.extractDate ?? "—")}
              <br />
              {ph("Organ: {0}. Sposób reprezentacji: {1}",
                item.bodyName ?? "—", item.representationMethod ?? "—")}
            </p>
            <ul>
              {item.members.map((member, index) => (
                <li key={index}>
                  {member.name}{member.role ? ` — ${member.role}` : ""}
                  {member.suspended ? ` (${ph("zawieszony")})` : ""}
                </li>
              ))}
              {item.prokurenci.map((member, index) => (
                <li key={`p-${index}`}>
                  {member.name} — {ph("prokurent")}{member.role ? `: ${member.role}` : ""}
                </li>
              ))}
            </ul>
          </article>
        ))}
      </section>

      <section className="panel">
        <h2>{ph("Status działalności w CEIDG")}</h2>
        <label>{ph("NIP przedsiębiorcy")}
          <input value={ceidgNip}
            onChange={(e) => setCeidgNip(e.target.value)} />
        </label>
        <button type="button" disabled={busy || !ceidgNip.trim()}
          onClick={() => void act(
            { action: "ceidg-lookup", nip: ceidgNip },
            ph("Pobrano status z CEIDG."),
          )}>
          {ph("Sprawdź w CEIDG")}
        </button>
      </section>

      <section className="panel">
        <h2>{ph("Pełnomocnictwa")}</h2>
        <ul>
          {(data?.powersOfAttorney ?? []).map((poa) => (
            <li key={poa.id}>
              <strong>{poa.attorneyName}</strong> — {poa.scope}
              <br />
              {ph("Mocodawca: {0}. Ważne od {1}{2}. Stan: {3}.",
                poa.grantor, poa.validFrom,
                poa.validTo ? ` ${ph("do {0}", poa.validTo)}` : "",
                poa.state)}
              {poa.evidenceId ? ` Evidence ID: ${poa.evidenceId}.` : ""}
              {poa.status === "active" ? (
                <button type="button" disabled={busy}
                  onClick={() => void act(
                    { action: "poa-revoke", poaId: poa.id },
                    ph("Odwołano pełnomocnictwo; nie wolno się na nie powoływać."),
                  )}>
                  {ph("Odwołaj")}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        <label>{ph("Mocodawca")}
          <input value={poaForm.grantor}
            onChange={(e) => setPoaForm({ ...poaForm, grantor: e.target.value })} />
        </label>
        <label>{ph("Pełnomocnik")}
          <input value={poaForm.attorneyName}
            onChange={(e) => setPoaForm({ ...poaForm, attorneyName: e.target.value })} />
        </label>
        <label>{ph("Zakres")}
          <input value={poaForm.scope}
            onChange={(e) => setPoaForm({ ...poaForm, scope: e.target.value })} />
        </label>
        <label>{ph("Ważne od")}
          <input type="date" value={poaForm.validFrom}
            onChange={(e) => setPoaForm({ ...poaForm, validFrom: e.target.value })} />
        </label>
        <label>{ph("Ważne do (puste = bezterminowe)")}
          <input type="date" value={poaForm.validTo}
            onChange={(e) => setPoaForm({ ...poaForm, validTo: e.target.value })} />
        </label>
        <label>{ph("Evidence ID")}
          <input value={poaForm.evidenceId}
            onChange={(e) => setPoaForm({ ...poaForm, evidenceId: e.target.value })} />
        </label>
        <button type="button" disabled={busy}
          onClick={() => void act(
            { action: "poa-create", ...poaForm },
            ph("Zapisano pełnomocnictwo z zakresem i ważnością."),
          )}>
          {ph("Dodaj pełnomocnictwo")}
        </button>
      </section>

      <section className="panel">
        <h2>{ph("Usługi identyfikacji — status integracji")}</h2>
        <ul>
          {(data?.services ?? []).map((service) => (
            <li key={service.id}>
              <strong>{service.name}</strong>: {service.status}
              {service.configured ? ` (${ph("skonfigurowane")})` : ""}
              <br />{service.instruction}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

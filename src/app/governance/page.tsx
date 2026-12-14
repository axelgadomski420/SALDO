"use client";

import { ph } from "@/app/i18n-client";
import { useCallback, useEffect, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface Obligation {
  id: string; kind: string; title: string; dueDate: string;
  deadlineKind: string; legalBasis: string | null; status: string;
  overdue: boolean; daysLeft: number; evidenceId: string | null;
}
interface GovernanceData {
  profileKind: string; legalName: string; asOf: string;
  profile: {
    shareCapitalMinor: number | null; meetingQuorumBps: number | null;
    bodyQuorumBps: number | null; majorityBps: number;
    supervisingMinister: string | null; oppStatus: string;
  };
  bodyKinds: { id: string; labelPl: string }[];
  subjectKinds: { id: string; labelPl: string }[];
  bodies: { id: string; kind: string; kindLabel: string; name: string; termYears: number | null }[];
  members: {
    id: string; bodyName: string; personName: string; role: string;
    termStart: string; termEnd: string | null; status: string;
  }[];
  termAlerts: { memberId: string; personName: string; termEnd: string; daysLeft: number; kind: string; detailPl: string }[];
  shareholders: {
    id: string; name: string; sharesCount: number; shareValueMinor: number;
    votesPerShare: number; status: string;
  }[];
  capital: {
    totalShares: number; totalVotes: number; capitalMinor: number;
    capitalMatchesDeclared: boolean | null;
    shareholders: { name: string; shareBps: number; potentialBeneficialOwner: boolean }[];
  };
  meetings: {
    id: string; bodyKind: string; kind: string; title: string;
    meetingDate: string; agenda: string | null; status: string;
    protocolEvidenceId: string | null;
  }[];
  resolutions: {
    id: string; number: string; title: string; subjectLabel: string;
    adoptedDate: string | null; status: string; votesFor: number;
    votesAgainst: number; votesAbstain: number; totalVotes: number | null;
    quorumMet: boolean | null; majorityMet: boolean | null;
    evidenceId: string | null;
  }[];
  obligations: Obligation[];
  statutes: {
    id: string; version: number; effectiveFrom: string; goals: string | null;
    activityUnpaid: boolean; activityPaid: boolean; activityBusiness: boolean;
    evidenceId: string | null;
  }[];
  activity: {
    year: number;
    mappings: { accountCode: string; activityKind: string }[];
    summary: {
      byKind: {
        kind: string; labelPl: string; revenueMinor: number;
        costMinor: number; resultMinor: number; accountCodes: string[];
      }[];
      unmappedAccountCodes: string[];
    };
    notePl: string;
  } | null;
  donationsSummary: {
    year: number; count: number; totalMinor: number;
    restrictedMinor: number; oppStatus: string; notePl: string;
  } | null;
  volunteers: {
    id: string; fullName: string; scope: string; startDate: string;
    endDate: string | null; writtenAgreement: boolean; status: string;
    needsWrittenAgreement: boolean;
  }[];
  conflicts: {
    id: string; personName: string; description: string;
    declaredDate: string; status: string; mitigation: string | null;
  }[];
  loans: {
    id: string; shareholderName: string; direction: string;
    principalMinor: number; balanceMinor: number; dueDate: string | null;
    status: string;
  }[];
  representation: {
    representationMethod: string | null; bodyName: string | null;
    krsNumber: string | null; notePl: string;
  } | null;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

function money(minor: number): string {
  return ph("{0} zł", (minor / 100).toFixed(2));
}

function parseMinor(value: string): number {
  const normalized = value.replace(/[\s ]/g, "").replace(",", ".");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : NaN;
}

export default function GovernancePage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [data, setData] = useState<GovernanceData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const today = new Date().toISOString().slice(0, 10);
  const [profileForm, setProfileForm] = useState({
    shareCapital: "", meetingQuorum: "", bodyQuorum: "", majority: "50",
    minister: "", oppStatus: "unknown",
  });
  const [bodyForm, setBodyForm] = useState({ kind: "board", name: "", termYears: "" });
  const [memberForm, setMemberForm] = useState({
    bodyId: "", personName: "", role: "", termStart: today, termEnd: "",
  });
  const [shareholderForm, setShareholderForm] = useState({
    name: "", shares: "", shareValue: "", votesPerShare: "1",
  });
  const [meetingForm, setMeetingForm] = useState({
    bodyKind: "shareholders", kind: "ordinary", title: "",
    meetingDate: today, agenda: "", status: "planned",
  });
  const [resolutionForm, setResolutionForm] = useState({
    meetingId: "", bodyKind: "shareholders", number: "", title: "",
    subjectKind: "other", fiscalYear: "", adoptedDate: today,
    votesFor: "", votesAgainst: "0", votesAbstain: "0",
  });
  const [statuteForm, setStatuteForm] = useState({
    effectiveFrom: today, goals: "", paid: false, business: false,
  });
  const [activityForm, setActivityForm] = useState({ accountCode: "", activityKind: "unpaid" });
  const [volunteerForm, setVolunteerForm] = useState({
    fullName: "", scope: "", startDate: today, endDate: "", written: false,
  });
  const [conflictForm, setConflictForm] = useState({
    personName: "", description: "", mitigation: "",
  });
  const [loanForm, setLoanForm] = useState({
    shareholderName: "", direction: "to_company", principal: "", dueDate: "",
  });

  const load = useCallback(async (orgId: string) => {
    setData(await fetchJson<GovernanceData>(
      `/api/governance?organizationId=${encodeURIComponent(orgId)}`,
    ));
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const result = await fetchJson<{ organizations: Organization[] }>("/api/organizations");
        const orgs = (result.organizations ?? []).filter(
          (org) => org.kind === "company" || org.kind === "ngo");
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
      await fetchJson("/api/governance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      setNotice(done);
      await load(organizationId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Żądanie nie powiodło się."));
    } finally { setBusy(false); }
  }

  const isCompany = data?.profileKind === "COMPANY";
  const openObligations = (data?.obligations ?? []).filter((o) => o.status === "open");

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Governance")}>
          <a href="/">{ph("Start")}</a>
          <a href="/command">{ph("Centrum dowodzenia")}</a>
          <a href="/identity">{ph("Tożsamość i reprezentacja")}</a>
          <a href="/contracts">{ph("Umowy")}</a>
        </nav>
      </header>

      <h1>{ph("Governance: spółka i fundacja")}</h1>
      <p>
        {ph("Organy i kadencje, zgromadzenia i uchwały z kworum, terminy sprawozdań, KRS i CRBR, statut i rozdzielenie działalności fundacji. Zgłoszenia do rejestrów wykonuje uprawniona osoba ręcznie; SALDO prowadzi terminy, zadania i dowody.")}
      </p>

      {error ? <p role="alert">{error}</p> : null}
      {notice ? <p role="status">{notice}</p> : null}

      <label>
        {ph("Organizacja")}
        <select
          value={organizationId}
          onChange={(event) => {
            setOrganizationId(event.target.value);
            void load(event.target.value).catch((caught: Error) => setError(caught.message));
          }}
        >
          {organizations.map((org) => (
            <option key={org.id} value={org.id}>{org.legalName}</option>
          ))}
        </select>
      </label>
      {organizations.length === 0 ? (
        <p>{ph("Brak profilu COMPANY albo FOUNDATION. Utwórz spółkę z o.o. lub fundację, aby używać governance.")}</p>
      ) : null}

      {data ? (
        <>
          <section aria-label={ph("Terminy governance")}>
            <h2>{ph("Terminy i obowiązki")}</h2>
            {openObligations.length === 0 ? <p>{ph("Brak otwartych obowiązków governance.")}</p> : null}
            <ul>
              {openObligations.map((obligation) => (
                <li key={obligation.id}>
                  <strong>{obligation.title}</strong>{" "}
                  {ph("termin {0} ({1})", obligation.dueDate, obligation.deadlineKind)}
                  {obligation.overdue ? ` — ${ph("po terminie")}` : ""}
                  {obligation.legalBasis ? <div>{obligation.legalBasis}</div> : null}
                  <button
                    type="button" disabled={busy}
                    onClick={() => void act(
                      { action: "obligation-complete", obligationId: obligation.id },
                      ph("Oznaczono obowiązek jako wykonany."),
                    )}
                  >
                    {ph("Oznacz jako wykonane")}
                  </button>
                </li>
              ))}
            </ul>
            {data.representation ? (
              <p>
                {ph("Reprezentacja z KRS: {0}", data.representation.representationMethod ?? "—")}
                {" "}{data.representation.notePl}
              </p>
            ) : (
              <p>{ph("Brak migawki reprezentacji KRS; pobierz ją w module Tożsamość i reprezentacja.")}</p>
            )}
          </section>

          <section aria-label={ph("Ustawienia governance")}>
            <h2>{ph("Umowa spółki / statut: kworum i większość")}</h2>
            <p>
              {ph("Kworum zgromadzenia: {0}; kworum organów: {1}; większość głosów: {2}%. Brak kworum oznacza, że umowa spółki/statut go nie przewiduje albo nie został wpisany.",
                data.profile.meetingQuorumBps === null ? "—" : `${data.profile.meetingQuorumBps / 100}%`,
                data.profile.bodyQuorumBps === null ? "—" : `${data.profile.bodyQuorumBps / 100}%`,
                data.profile.majorityBps / 100)}
            </p>
            <form onSubmit={(event) => {
              event.preventDefault();
              void act({
                action: "profile",
                shareCapitalMinor: profileForm.shareCapital ? parseMinor(profileForm.shareCapital) : null,
                meetingQuorumBps: profileForm.meetingQuorum ? Math.round(Number(profileForm.meetingQuorum) * 100) : null,
                bodyQuorumBps: profileForm.bodyQuorum ? Math.round(Number(profileForm.bodyQuorum) * 100) : null,
                majorityBps: Math.round(Number(profileForm.majority || "50") * 100),
                supervisingMinister: profileForm.minister || null,
                oppStatus: profileForm.oppStatus,
              }, ph("Zapisano ustawienia governance."));
            }}>
              {isCompany ? (
                <>
                  <label>{ph("Kapitał zakładowy (zł)")}
                    <input value={profileForm.shareCapital} onChange={(e) => setProfileForm({ ...profileForm, shareCapital: e.target.value })} />
                  </label>
                  <label>{ph("Kworum zgromadzenia (%)")}
                    <input value={profileForm.meetingQuorum} onChange={(e) => setProfileForm({ ...profileForm, meetingQuorum: e.target.value })} />
                  </label>
                </>
              ) : (
                <>
                  <label>{ph("Minister właściwy (nadzór)")}
                    <input value={profileForm.minister} onChange={(e) => setProfileForm({ ...profileForm, minister: e.target.value })} />
                  </label>
                  <label>{ph("Status OPP")}
                    <select value={profileForm.oppStatus} onChange={(e) => setProfileForm({ ...profileForm, oppStatus: e.target.value })}>
                      <option value="unknown">{ph("niepotwierdzony")}</option>
                      <option value="none">{ph("brak statusu OPP")}</option>
                      <option value="opp">OPP</option>
                    </select>
                  </label>
                </>
              )}
              <label>{ph("Kworum organów (%)")}
                <input value={profileForm.bodyQuorum} onChange={(e) => setProfileForm({ ...profileForm, bodyQuorum: e.target.value })} />
              </label>
              <label>{ph("Większość głosów (%)")}
                <input value={profileForm.majority} onChange={(e) => setProfileForm({ ...profileForm, majority: e.target.value })} />
              </label>
              <button type="submit" disabled={busy}>{ph("Zapisz ustawienia")}</button>
            </form>
          </section>

          <section aria-label={ph("Organy i kadencje")}>
            <h2>{ph("Organy i kadencje")}</h2>
            {data.termAlerts.map((alert) => (
              <p key={alert.memberId} role="alert">{alert.detailPl}</p>
            ))}
            <ul>
              {data.bodies.map((body) => (
                <li key={body.id}>{body.kindLabel}: {body.name}</li>
              ))}
            </ul>
            <ul>
              {data.members.map((member) => (
                <li key={member.id}>
                  {member.personName} — {member.role}, {member.bodyName},{" "}
                  {ph("kadencja {0} – {1}", member.termStart, member.termEnd ?? "—")}
                </li>
              ))}
            </ul>
            <form onSubmit={(event) => {
              event.preventDefault();
              void act({ action: "body", ...bodyForm, termYears: bodyForm.termYears || null },
                ph("Dodano organ."));
            }}>
              <label>{ph("Rodzaj organu")}
                <select value={bodyForm.kind} onChange={(e) => setBodyForm({ ...bodyForm, kind: e.target.value })}>
                  {data.bodyKinds.map((kind) => (
                    <option key={kind.id} value={kind.id}>{kind.labelPl}</option>
                  ))}
                </select>
              </label>
              <label>{ph("Nazwa organu")}
                <input required value={bodyForm.name} onChange={(e) => setBodyForm({ ...bodyForm, name: e.target.value })} />
              </label>
              <label>{ph("Kadencja (lata)")}
                <input value={bodyForm.termYears} onChange={(e) => setBodyForm({ ...bodyForm, termYears: e.target.value })} />
              </label>
              <button type="submit" disabled={busy}>{ph("Dodaj organ")}</button>
            </form>
            <form onSubmit={(event) => {
              event.preventDefault();
              void act({ action: "member", ...memberForm, termEnd: memberForm.termEnd || null },
                ph("Dodano członka organu."));
            }}>
              <label>{ph("Organ")}
                <select required value={memberForm.bodyId} onChange={(e) => setMemberForm({ ...memberForm, bodyId: e.target.value })}>
                  <option value="">—</option>
                  {data.bodies.map((body) => (
                    <option key={body.id} value={body.id}>{body.name}</option>
                  ))}
                </select>
              </label>
              <label>{ph("Osoba")}
                <input required value={memberForm.personName} onChange={(e) => setMemberForm({ ...memberForm, personName: e.target.value })} />
              </label>
              <label>{ph("Funkcja")}
                <input value={memberForm.role} onChange={(e) => setMemberForm({ ...memberForm, role: e.target.value })} />
              </label>
              <label>{ph("Początek kadencji")}
                <input type="date" required value={memberForm.termStart} onChange={(e) => setMemberForm({ ...memberForm, termStart: e.target.value })} />
              </label>
              <label>{ph("Koniec kadencji")}
                <input type="date" value={memberForm.termEnd} onChange={(e) => setMemberForm({ ...memberForm, termEnd: e.target.value })} />
              </label>
              <button type="submit" disabled={busy}>{ph("Dodaj członka organu")}</button>
            </form>
          </section>

          {isCompany ? (
            <section aria-label={ph("Wspólnicy i udziały")}>
              <h2>{ph("Wspólnicy, udziały i kapitał")}</h2>
              <p>
                {ph("Udziały: {0}; głosy: {1}; kapitał z udziałów: {2}.",
                  data.capital.totalShares, data.capital.totalVotes, money(data.capital.capitalMinor))}
                {data.capital.capitalMatchesDeclared === false
                  ? ` ${ph("Suma udziałów nie zgadza się z zadeklarowanym kapitałem zakładowym.")}` : ""}
              </p>
              <ul>
                {data.shareholders.map((shareholder) => {
                  const summary = data.capital.shareholders.find((s) => s.name === shareholder.name);
                  return (
                    <li key={shareholder.id}>
                      {shareholder.name}: {shareholder.sharesCount} × {money(shareholder.shareValueMinor)}
                      {summary ? ` (${summary.shareBps / 100}%)` : ""}
                      {summary?.potentialBeneficialOwner
                        ? ` — ${ph("potencjalny beneficjent rzeczywisty (>25%)")}` : ""}
                    </li>
                  );
                })}
              </ul>
              <form onSubmit={(event) => {
                event.preventDefault();
                void act({
                  action: "shareholder", name: shareholderForm.name,
                  sharesCount: Number(shareholderForm.shares),
                  shareValueMinor: parseMinor(shareholderForm.shareValue),
                  votesPerShare: Number(shareholderForm.votesPerShare || "1"),
                }, ph("Dodano wspólnika."));
              }}>
                <label>{ph("Wspólnik")}
                  <input required value={shareholderForm.name} onChange={(e) => setShareholderForm({ ...shareholderForm, name: e.target.value })} />
                </label>
                <label>{ph("Liczba udziałów")}
                  <input required value={shareholderForm.shares} onChange={(e) => setShareholderForm({ ...shareholderForm, shares: e.target.value })} />
                </label>
                <label>{ph("Wartość udziału (zł)")}
                  <input required value={shareholderForm.shareValue} onChange={(e) => setShareholderForm({ ...shareholderForm, shareValue: e.target.value })} />
                </label>
                <label>{ph("Głosów na udział")}
                  <input value={shareholderForm.votesPerShare} onChange={(e) => setShareholderForm({ ...shareholderForm, votesPerShare: e.target.value })} />
                </label>
                <button type="submit" disabled={busy}>{ph("Dodaj wspólnika")}</button>
              </form>

              <h3>{ph("Pożyczki wspólników")}</h3>
              <ul>
                {data.loans.map((loan) => (
                  <li key={loan.id}>
                    {loan.shareholderName}: {money(loan.balanceMinor)}
                    {loan.dueDate ? `, ${ph("termin {0}", loan.dueDate)}` : ""}
                  </li>
                ))}
              </ul>
              <form onSubmit={(event) => {
                event.preventDefault();
                void act({
                  action: "shareholder-loan",
                  shareholderName: loanForm.shareholderName,
                  direction: loanForm.direction,
                  principalMinor: parseMinor(loanForm.principal),
                  dueDate: loanForm.dueDate || null,
                }, ph("Dodano pożyczkę wspólnika."));
              }}>
                <label>{ph("Wspólnik")}
                  <input required value={loanForm.shareholderName} onChange={(e) => setLoanForm({ ...loanForm, shareholderName: e.target.value })} />
                </label>
                <label>{ph("Kierunek")}
                  <select value={loanForm.direction} onChange={(e) => setLoanForm({ ...loanForm, direction: e.target.value })}>
                    <option value="to_company">{ph("wspólnik → spółka")}</option>
                    <option value="from_company">{ph("spółka → wspólnik")}</option>
                  </select>
                </label>
                <label>{ph("Kwota (zł)")}
                  <input required value={loanForm.principal} onChange={(e) => setLoanForm({ ...loanForm, principal: e.target.value })} />
                </label>
                <label>{ph("Termin zwrotu")}
                  <input type="date" value={loanForm.dueDate} onChange={(e) => setLoanForm({ ...loanForm, dueDate: e.target.value })} />
                </label>
                <button type="submit" disabled={busy}>{ph("Dodaj pożyczkę")}</button>
              </form>
            </section>
          ) : null}

          <section aria-label={ph("Zgromadzenia i uchwały")}>
            <h2>{ph("Zgromadzenia i uchwały")}</h2>
            <ul>
              {data.meetings.map((meeting) => (
                <li key={meeting.id}>
                  {meeting.meetingDate}: {meeting.title} ({meeting.status})
                  {meeting.agenda ? <div>{meeting.agenda}</div> : null}
                  {meeting.protocolEvidenceId ? <div>{meeting.protocolEvidenceId}</div> : null}
                </li>
              ))}
            </ul>
            <form onSubmit={(event) => {
              event.preventDefault();
              void act({ action: "meeting", ...meetingForm }, ph("Dodano zgromadzenie."));
            }}>
              <label>{ph("Organ")}
                <select value={meetingForm.bodyKind} onChange={(e) => setMeetingForm({ ...meetingForm, bodyKind: e.target.value })}>
                  {data.bodyKinds.map((kind) => (
                    <option key={kind.id} value={kind.id}>{kind.labelPl}</option>
                  ))}
                </select>
              </label>
              <label>{ph("Rodzaj zgromadzenia")}
                <select value={meetingForm.kind} onChange={(e) => setMeetingForm({ ...meetingForm, kind: e.target.value })}>
                  <option value="ordinary">{ph("zwyczajne")}</option>
                  <option value="extraordinary">{ph("nadzwyczajne")}</option>
                  <option value="regular">{ph("posiedzenie")}</option>
                </select>
              </label>
              <label>{ph("Tytuł zgromadzenia")}
                <input required value={meetingForm.title} onChange={(e) => setMeetingForm({ ...meetingForm, title: e.target.value })} />
              </label>
              <label>{ph("Data zgromadzenia")}
                <input type="date" required value={meetingForm.meetingDate} onChange={(e) => setMeetingForm({ ...meetingForm, meetingDate: e.target.value })} />
              </label>
              <label>{ph("Porządek obrad")}
                <textarea value={meetingForm.agenda} onChange={(e) => setMeetingForm({ ...meetingForm, agenda: e.target.value })} />
              </label>
              <button type="submit" disabled={busy}>{ph("Dodaj zgromadzenie")}</button>
            </form>

            <ul>
              {data.resolutions.map((resolution) => (
                <li key={resolution.id}>
                  {resolution.number}: {resolution.title} — {resolution.subjectLabel},{" "}
                  {resolution.status}, {ph("głosy za {0}, przeciw {1}, wstrzymujące {2}",
                    resolution.votesFor, resolution.votesAgainst, resolution.votesAbstain)}
                  {resolution.quorumMet === null ? `; ${ph("kworum niezweryfikowane")}` : ""}
                  {resolution.evidenceId ? `; ${resolution.evidenceId}` : ""}
                </li>
              ))}
            </ul>
            <form onSubmit={(event) => {
              event.preventDefault();
              void act({
                action: "resolution",
                meetingId: resolutionForm.meetingId || null,
                bodyKind: resolutionForm.bodyKind,
                number: resolutionForm.number, title: resolutionForm.title,
                subjectKind: resolutionForm.subjectKind,
                fiscalYear: resolutionForm.fiscalYear || null,
                adoptedDate: resolutionForm.adoptedDate,
                votesFor: Number(resolutionForm.votesFor || "0"),
                votesAgainst: Number(resolutionForm.votesAgainst || "0"),
                votesAbstain: Number(resolutionForm.votesAbstain || "0"),
              }, ph("Zapisano uchwałę i utworzono zadania z uchwały."));
            }}>
              <label>{ph("Zgromadzenie")}
                <select value={resolutionForm.meetingId} onChange={(e) => setResolutionForm({ ...resolutionForm, meetingId: e.target.value })}>
                  <option value="">—</option>
                  {data.meetings.map((meeting) => (
                    <option key={meeting.id} value={meeting.id}>{meeting.title}</option>
                  ))}
                </select>
              </label>
              <label>{ph("Organ")}
                <select value={resolutionForm.bodyKind} onChange={(e) => setResolutionForm({ ...resolutionForm, bodyKind: e.target.value })}>
                  {data.bodyKinds.map((kind) => (
                    <option key={kind.id} value={kind.id}>{kind.labelPl}</option>
                  ))}
                </select>
              </label>
              <label>{ph("Numer uchwały")}
                <input required value={resolutionForm.number} onChange={(e) => setResolutionForm({ ...resolutionForm, number: e.target.value })} />
              </label>
              <label>{ph("Tytuł uchwały")}
                <input required value={resolutionForm.title} onChange={(e) => setResolutionForm({ ...resolutionForm, title: e.target.value })} />
              </label>
              <label>{ph("Przedmiot uchwały")}
                <select value={resolutionForm.subjectKind} onChange={(e) => setResolutionForm({ ...resolutionForm, subjectKind: e.target.value })}>
                  {data.subjectKinds.map((subject) => (
                    <option key={subject.id} value={subject.id}>{subject.labelPl}</option>
                  ))}
                </select>
              </label>
              <label>{ph("Rok obrotowy")}
                <input value={resolutionForm.fiscalYear} onChange={(e) => setResolutionForm({ ...resolutionForm, fiscalYear: e.target.value })} />
              </label>
              <label>{ph("Data uchwały")}
                <input type="date" required value={resolutionForm.adoptedDate} onChange={(e) => setResolutionForm({ ...resolutionForm, adoptedDate: e.target.value })} />
              </label>
              <label>{ph("Głosy za")}
                <input required value={resolutionForm.votesFor} onChange={(e) => setResolutionForm({ ...resolutionForm, votesFor: e.target.value })} />
              </label>
              <label>{ph("Głosy przeciw")}
                <input value={resolutionForm.votesAgainst} onChange={(e) => setResolutionForm({ ...resolutionForm, votesAgainst: e.target.value })} />
              </label>
              <label>{ph("Głosy wstrzymujące")}
                <input value={resolutionForm.votesAbstain} onChange={(e) => setResolutionForm({ ...resolutionForm, votesAbstain: e.target.value })} />
              </label>
              <button type="submit" disabled={busy}>{ph("Zapisz uchwałę")}</button>
            </form>
          </section>

          {!isCompany ? (
            <section aria-label={ph("Statut i działalność fundacji")}>
              <h2>{ph("Statut, cele i rozdzielenie działalności")}</h2>
              <ul>
                {data.statutes.map((statute) => (
                  <li key={statute.id}>
                    {ph("Statut wersja {0} od {1}", statute.version, statute.effectiveFrom)}
                    {statute.goals ? <div>{statute.goals}</div> : null}
                  </li>
                ))}
              </ul>
              <form onSubmit={(event) => {
                event.preventDefault();
                void act({
                  action: "statute", effectiveFrom: statuteForm.effectiveFrom,
                  goals: statuteForm.goals || null,
                  activityPaid: statuteForm.paid,
                  activityBusiness: statuteForm.business,
                }, ph("Dodano wersję statutu."));
              }}>
                <label>{ph("Statut obowiązuje od")}
                  <input type="date" required value={statuteForm.effectiveFrom} onChange={(e) => setStatuteForm({ ...statuteForm, effectiveFrom: e.target.value })} />
                </label>
                <label>{ph("Cele statutowe")}
                  <textarea value={statuteForm.goals} onChange={(e) => setStatuteForm({ ...statuteForm, goals: e.target.value })} />
                </label>
                <label>
                  <input type="checkbox" checked={statuteForm.paid} onChange={(e) => setStatuteForm({ ...statuteForm, paid: e.target.checked })} />
                  {ph("Działalność odpłatna")}
                </label>
                <label>
                  <input type="checkbox" checked={statuteForm.business} onChange={(e) => setStatuteForm({ ...statuteForm, business: e.target.checked })} />
                  {ph("Działalność gospodarcza")}
                </label>
                <button type="submit" disabled={busy}>{ph("Dodaj wersję statutu")}</button>
              </form>

              {data.activity ? (
                <>
                  <h3>{ph("Rozdzielenie działalności {0}", data.activity.year)}</h3>
                  <ul>
                    {data.activity.summary.byKind.map((line) => (
                      <li key={line.kind}>
                        {line.labelPl}: {ph("przychody {0}, koszty {1}, wynik {2}",
                          money(line.revenueMinor), money(line.costMinor), money(line.resultMinor))}
                      </li>
                    ))}
                  </ul>
                  {data.activity.summary.unmappedAccountCodes.length > 0 ? (
                    <p role="alert">
                      {ph("Konta przychodowe/kosztowe bez mapowania działalności: {0}",
                        data.activity.summary.unmappedAccountCodes.join(", "))}
                    </p>
                  ) : null}
                  <p>{data.activity.notePl}</p>
                  <form onSubmit={(event) => {
                    event.preventDefault();
                    void act({ action: "activity-account", ...activityForm },
                      ph("Zmapowano konto do działalności."));
                  }}>
                    <label>{ph("Konto księgowe")}
                      <input required value={activityForm.accountCode} onChange={(e) => setActivityForm({ ...activityForm, accountCode: e.target.value })} />
                    </label>
                    <label>{ph("Rodzaj działalności")}
                      <select value={activityForm.activityKind} onChange={(e) => setActivityForm({ ...activityForm, activityKind: e.target.value })}>
                        <option value="unpaid">{ph("statutowa nieodpłatna")}</option>
                        <option value="paid">{ph("statutowa odpłatna")}</option>
                        <option value="business">{ph("gospodarcza")}</option>
                      </select>
                    </label>
                    <button type="submit" disabled={busy}>{ph("Mapuj konto")}</button>
                  </form>
                </>
              ) : null}

              {data.donationsSummary ? (
                <p>
                  {ph("Darowizny {0}: {1} wpłat, {2}, w tym celowe {3}.",
                    data.donationsSummary.year, data.donationsSummary.count,
                    money(data.donationsSummary.totalMinor),
                    money(data.donationsSummary.restrictedMinor))}
                  {" "}{data.donationsSummary.notePl}
                </p>
              ) : null}

              <h3>{ph("Wolontariat")}</h3>
              <ul>
                {data.volunteers.map((volunteer) => (
                  <li key={volunteer.id}>
                    {volunteer.fullName}: {volunteer.scope} ({volunteer.startDate}
                    {volunteer.endDate ? ` – ${volunteer.endDate}` : ""})
                    {volunteer.needsWrittenAgreement
                      ? ` — ${ph("brak porozumienia pisemnego przy współpracy ponad 30 dni")}` : ""}
                  </li>
                ))}
              </ul>
              <form onSubmit={(event) => {
                event.preventDefault();
                void act({
                  action: "volunteer", fullName: volunteerForm.fullName,
                  scope: volunteerForm.scope, startDate: volunteerForm.startDate,
                  endDate: volunteerForm.endDate || null,
                  writtenAgreement: volunteerForm.written,
                }, ph("Dodano wolontariusza."));
              }}>
                <label>{ph("Wolontariusz")}
                  <input required value={volunteerForm.fullName} onChange={(e) => setVolunteerForm({ ...volunteerForm, fullName: e.target.value })} />
                </label>
                <label>{ph("Zakres świadczeń")}
                  <input required value={volunteerForm.scope} onChange={(e) => setVolunteerForm({ ...volunteerForm, scope: e.target.value })} />
                </label>
                <label>{ph("Początek współpracy")}
                  <input type="date" required value={volunteerForm.startDate} onChange={(e) => setVolunteerForm({ ...volunteerForm, startDate: e.target.value })} />
                </label>
                <label>{ph("Koniec współpracy")}
                  <input type="date" value={volunteerForm.endDate} onChange={(e) => setVolunteerForm({ ...volunteerForm, endDate: e.target.value })} />
                </label>
                <label>
                  <input type="checkbox" checked={volunteerForm.written} onChange={(e) => setVolunteerForm({ ...volunteerForm, written: e.target.checked })} />
                  {ph("Porozumienie pisemne zawarte")}
                </label>
                <button type="submit" disabled={busy}>{ph("Dodaj wolontariusza")}</button>
              </form>
            </section>
          ) : null}

          <section aria-label={ph("Konflikty interesów")}>
            <h2>{ph("Konflikty interesów")}</h2>
            <ul>
              {data.conflicts.map((conflict) => (
                <li key={conflict.id}>
                  {conflict.personName}: {conflict.description} ({conflict.status})
                  {conflict.mitigation ? <div>{conflict.mitigation}</div> : null}
                </li>
              ))}
            </ul>
            <form onSubmit={(event) => {
              event.preventDefault();
              void act({ action: "conflict", ...conflictForm, mitigation: conflictForm.mitigation || null },
                ph("Zapisano konflikt interesów."));
            }}>
              <label>{ph("Osoba")}
                <input required value={conflictForm.personName} onChange={(e) => setConflictForm({ ...conflictForm, personName: e.target.value })} />
              </label>
              <label>{ph("Opis konfliktu")}
                <input required value={conflictForm.description} onChange={(e) => setConflictForm({ ...conflictForm, description: e.target.value })} />
              </label>
              <label>{ph("Sposób zarządzania konfliktem")}
                <input value={conflictForm.mitigation} onChange={(e) => setConflictForm({ ...conflictForm, mitigation: e.target.value })} />
              </label>
              <button type="submit" disabled={busy}>{ph("Zapisz konflikt")}</button>
            </form>
          </section>
        </>
      ) : null}
    </main>
  );
}

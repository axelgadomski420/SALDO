"use client";

import { ph } from "@/app/i18n-client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatMoney, money } from "@/domain/money";

interface Organization {
  id: string;
  legalName: string;
  kind: string;
  role: string;
}

interface FoundationData {
  legalName: string;
  subtype: string;
  subtypeLabel: string;
  subtypes: { id: string; labelPl: string }[];
  profile: {
    registrationDate: string | null;
    statutoryAuditRequired: boolean;
    lastAuditDate: string | null;
  };
  beneficiaries: {
    id: string;
    fullName: string;
    taxGroup: string;
    taxGroupLabel: string;
    relationship: string | null;
    proportionBps: number;
    shareBps: number | null;
    status: string;
  }[];
  assets: {
    id: string;
    name: string;
    kind: string;
    valueMinor: number;
    contributedBy: string;
    contributionDate: string;
    coversFoundingFund: boolean;
  }[];
  benefits: {
    id: string;
    beneficiaryName: string;
    kind: string;
    benefitDate: string;
    amountMinor: number;
    citRateBps: number;
    citMinor: number;
    pitMinor: number;
    taxDueDate: string;
    rulesVersion: string;
    legalBasis: string;
    status: string;
  }[];
  dues: {
    id: string;
    memberName: string;
    periodYear: number;
    amountMinor: number;
    paidDate: string | null;
  }[];
  duesLegalBasis: string;
  duesTotals: { totalMinor: number; paidMinor: number; unpaidMinor: number };
  foundingFund: {
    contributedMinor: number;
    requiredMinor: number;
    met: boolean;
    missingMinor: number;
    legalBasis: string;
  };
  auditDueDate: string | null;
  obligations: {
    kind: string;
    title: string;
    dueDate: string;
    deadlineKind: string;
    legalBasis: string;
    daysLeft: number;
  }[];
}

interface Scenario {
  key: string;
  titlePl: string;
  notePl: string;
  legalBasis: string;
  result: {
    citMinor: number;
    pitMinor: number;
    totalOutflowMinor: number;
    taxDueDate: string;
  } | null;
}

function parseZl(value: string): number | null {
  const normalized = value.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^-?\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const [whole, fraction = ""] = normalized.split(".");
  const sign = whole.startsWith("-") ? -1 : 1;
  const digits = whole.replace("-", "");
  return sign * (Number(digits) * 100 + Number(fraction.padEnd(2, "0")));
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

function json(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

export default function FoundationPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [data, setData] = useState<FoundationData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scenarios, setScenarios] = useState<Scenario[] | null>(null);

  const [profileForm, setProfileForm] = useState({
    subtype: "family_foundation",
    registrationDate: "",
    statutoryAuditRequired: false,
    lastAuditDate: "",
  });
  const [beneficiaryForm, setBeneficiaryForm] = useState({
    fullName: "",
    taxGroup: "zero",
    relationship: "",
    proportionPercent: "100",
    sharePercent: "",
  });
  const [assetForm, setAssetForm] = useState({
    name: "",
    kind: "cash",
    valueZl: "",
    contributedBy: "",
    contributionDate: new Date().toISOString().slice(0, 10),
    coversFoundingFund: true,
  });
  const [benefitForm, setBenefitForm] = useState({
    beneficiaryId: "",
    kind: "benefit",
    benefitDate: new Date().toISOString().slice(0, 10),
    amountZl: "",
    status: "planned",
  });
  const [duesForm, setDuesForm] = useState({
    memberName: "",
    periodYear: String(new Date().getFullYear()),
    amountZl: "",
    paidDate: "",
  });

  const load = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const q = `organizationId=${encodeURIComponent(orgId)}`;
    const result = await fetchJson<FoundationData>(`/api/foundation?${q}`);
    setData(result);
    setProfileForm({
      subtype: result.subtype,
      registrationDate: result.profile.registrationDate ?? "",
      statutoryAuditRequired: result.profile.statutoryAuditRequired,
      lastAuditDate: result.profile.lastAuditDate ?? "",
    });
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const result = await fetchJson<{ organizations: Organization[] }>(
          "/api/organizations",
        );
        const orgs = result.organizations ?? [];
        setOrganizations(orgs);
        const ngo = orgs.find((org) => org.kind === "ngo");
        const orgId = ngo?.id ?? orgs[0]?.id ?? "";
        setOrganizationId(orgId);
        if (orgId) await load(orgId);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : ph("Nie udało się wczytać modułu fundacji."));
      }
    })();
  }, [load]);

  async function act(action: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const message = await action();
      setNotice(message);
      await load(organizationId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Operacja nie powiodła się."));
    } finally {
      setBusy(false);
    }
  }

  const q = `organizationId=${encodeURIComponent(organizationId)}`;
  const isFamily = data?.subtype === "family_foundation";
  const isAssociation = data?.subtype.startsWith("association");

  return (
    <main id="main" tabIndex={-1} className="shell">
      <h1>{ph("Fundacje i stowarzyszenia — podtypy profilu FOUNDATION")}</h1>
      <p>
        {ph("Jeden profil FOUNDATION (499 zł brutto/mies.) obejmuje fundację zwykłą, fundację rodzinną oraz stowarzyszenia. Podtyp zmienia reguły, obowiązki i ekrany — bez nowego profilu ani dopłaty.")}
      </p>
      <label>
        {ph("Organizacja")}{" "}
        <select
          value={organizationId}
          onChange={(event) => {
            setOrganizationId(event.target.value);
            void load(event.target.value);
          }}
        >
          {organizations.map((org) => (
            <option key={org.id} value={org.id}>
              {org.legalName}
            </option>
          ))}
        </select>
      </label>
      {error ? <p role="alert">{error}</p> : null}
      {notice ? <p>{notice}</p> : null}
      {data ? (
        <>
          <p>
            {ph("Podtyp: {0} · {1}", data.subtypeLabel, data.legalName)}
          </p>

          <section aria-label={ph("Profil podtypu")}>
            <h2>{ph("Podtyp organizacji")}</h2>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void act(async () => {
                  await fetchJson(`/api/foundation?${q}`, json("POST", {
                    action: "profile",
                    subtype: profileForm.subtype,
                    registrationDate: profileForm.registrationDate || null,
                    statutoryAuditRequired: profileForm.statutoryAuditRequired,
                    lastAuditDate: profileForm.lastAuditDate || null,
                  }));
                  return ph("Zapisano profil podtypu.");
                });
              }}
            >
              <label>
                {ph("Podtyp")}{" "}
                <select
                  value={profileForm.subtype}
                  onChange={(event) =>
                    setProfileForm({ ...profileForm, subtype: event.target.value })
                  }
                >
                  {data.subtypes.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.labelPl}
                    </option>
                  ))}
                </select>
              </label>{" "}
              <label>
                {ph("Data rejestracji")}{" "}
                <input
                  type="date"
                  value={profileForm.registrationDate}
                  onChange={(event) =>
                    setProfileForm({ ...profileForm, registrationDate: event.target.value })
                  }
                />
              </label>{" "}
              <label>
                <input
                  type="checkbox"
                  checked={profileForm.statutoryAuditRequired}
                  onChange={(event) =>
                    setProfileForm({
                      ...profileForm,
                      statutoryAuditRequired: event.target.checked,
                    })
                  }
                />{" "}
                {ph("Sprawozdanie podlega badaniu ustawowemu (audyt coroczny)")}
              </label>{" "}
              <label>
                {ph("Ostatni audyt")}{" "}
                <input
                  type="date"
                  value={profileForm.lastAuditDate}
                  onChange={(event) =>
                    setProfileForm({ ...profileForm, lastAuditDate: event.target.value })
                  }
                />
              </label>{" "}
              <button type="submit" disabled={busy}>
                {ph("Zapisz podtyp")}
              </button>
            </form>
            <p>
              {ph("Status OPP ustawisz w module {0} (cecha organizacji, nie osobny podtyp).", "Governance")}{" "}
              <Link href="/governance">{ph("Governance")}</Link>
            </p>
          </section>

          {data.obligations.length > 0 ? (
            <section aria-label={ph("Obowiązki")}>
              <h2>{ph("Obowiązki i terminy")}</h2>
              <ul>
                {data.obligations.map((o, i) => (
                  <li key={`${o.kind}-${o.dueDate}-${i}`}>
                    {ph("{0} — termin: {1} ({2} dni); podstawa: {3}", o.title, o.dueDate, o.daysLeft, o.legalBasis)}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {isFamily ? (
            <>
              <section aria-label={ph("Fundusz założycielski")}>
                <h2>{ph("Fundusz założycielski")}</h2>
                <p>
                  {ph("Wniesiono na fundusz: {0} z wymaganych {1} ({2}).", formatMoney(money(data.foundingFund.contributedMinor)), formatMoney(money(data.foundingFund.requiredMinor)), data.foundingFund.legalBasis)}{" "}
                  {data.foundingFund.met
                    ? ph("Wymóg spełniony.")
                    : ph("Brakuje {0}.", formatMoney(money(data.foundingFund.missingMinor)))}
                </p>
                {data.auditDueDate ? (
                  <p>{ph("Najbliższy audyt fundacji rodzinnej: {0}.", data.auditDueDate)}</p>
                ) : null}
              </section>

              <section aria-label={ph("Beneficjenci")}>
                <h2>{ph("Beneficjenci")}</h2>
                <ul>
                  {data.beneficiaries.map((b) => (
                    <li key={b.id}>
                      {ph("{0} — {1}", b.fullName, b.taxGroupLabel)}
                      {b.relationship ? ` (${b.relationship})` : ""}
                      {ph("; proporcja mienia fundatora: {0}%", (b.proportionBps / 100).toFixed(2).replace(".", ","))}
                      {b.status !== "active" ? ph("; usunięty") : ""}
                    </li>
                  ))}
                </ul>
                <p>
                  <a href={`/api/foundation?${q}&document=beneficiary-list`}>
                    {ph("Pobierz listę beneficjentów")}
                  </a>
                </p>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void act(async () => {
                      await fetchJson(`/api/foundation?${q}`, json("POST", {
                        action: "beneficiary",
                        fullName: beneficiaryForm.fullName,
                        taxGroup: beneficiaryForm.taxGroup,
                        relationship: beneficiaryForm.relationship || null,
                        proportionBps: Math.round(
                          Number(beneficiaryForm.proportionPercent.replace(",", ".")) * 100,
                        ),
                        shareBps: beneficiaryForm.sharePercent
                          ? Math.round(
                              Number(beneficiaryForm.sharePercent.replace(",", ".")) * 100,
                            )
                          : null,
                      }));
                      setBeneficiaryForm({
                        fullName: "",
                        taxGroup: "zero",
                        relationship: "",
                        proportionPercent: "100",
                        sharePercent: "",
                      });
                      return ph("Dodano beneficjenta do listy.");
                    });
                  }}
                >
                  <label>
                    {ph("Imię i nazwisko")}{" "}
                    <input
                      value={beneficiaryForm.fullName}
                      onChange={(e) =>
                        setBeneficiaryForm({ ...beneficiaryForm, fullName: e.target.value })
                      }
                      required
                    />
                  </label>{" "}
                  <label>
                    {ph("Grupa podatkowa")}{" "}
                    <select
                      value={beneficiaryForm.taxGroup}
                      onChange={(e) =>
                        setBeneficiaryForm({ ...beneficiaryForm, taxGroup: e.target.value })
                      }
                    >
                      <option value="founder">{ph("Fundator")}</option>
                      <option value="zero">{ph("Grupa zero")}</option>
                      <option value="one">{ph("Grupa I")}</option>
                      <option value="two">{ph("Grupa II")}</option>
                      <option value="other">{ph("Pozostali / osoba obca")}</option>
                    </select>
                  </label>{" "}
                  <label>
                    {ph("Relacja do fundatora")}{" "}
                    <input
                      value={beneficiaryForm.relationship}
                      onChange={(e) =>
                        setBeneficiaryForm({ ...beneficiaryForm, relationship: e.target.value })
                      }
                    />
                  </label>{" "}
                  <label>
                    {ph("Proporcja mienia fundatora (%)")}{" "}
                    <input
                      value={beneficiaryForm.proportionPercent}
                      onChange={(e) =>
                        setBeneficiaryForm({
                          ...beneficiaryForm,
                          proportionPercent: e.target.value,
                        })
                      }
                      inputMode="decimal"
                    />
                  </label>{" "}
                  <button type="submit" disabled={busy}>
                    {ph("Dodaj beneficjenta")}
                  </button>
                </form>
              </section>

              <section aria-label={ph("Spis mienia")}>
                <h2>{ph("Spis mienia")}</h2>
                <ul>
                  {data.assets.map((a) => (
                    <li key={a.id}>
                      {ph("{0} — {1}; wniósł: {2}, {3}", a.name, formatMoney(money(a.valueMinor)), a.contributedBy, a.contributionDate)}
                      {a.coversFoundingFund ? ph("; na fundusz założycielski") : ""}
                    </li>
                  ))}
                </ul>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void act(async () => {
                      const valueMinor = parseZl(assetForm.valueZl);
                      if (valueMinor === null) throw new Error(ph("Podaj wartość mienia w zł."));
                      await fetchJson(`/api/foundation?${q}`, json("POST", {
                        action: "asset",
                        name: assetForm.name,
                        kind: assetForm.kind,
                        valueMinor,
                        contributedBy: assetForm.contributedBy,
                        contributionDate: assetForm.contributionDate,
                        coversFoundingFund: assetForm.coversFoundingFund,
                      }));
                      setAssetForm({ ...assetForm, name: "", valueZl: "" });
                      return ph("Dodano składnik do spisu mienia.");
                    });
                  }}
                >
                  <label>
                    {ph("Nazwa składnika")}{" "}
                    <input
                      value={assetForm.name}
                      onChange={(e) => setAssetForm({ ...assetForm, name: e.target.value })}
                      required
                    />
                  </label>{" "}
                  <label>
                    {ph("Rodzaj")}{" "}
                    <select
                      value={assetForm.kind}
                      onChange={(e) => setAssetForm({ ...assetForm, kind: e.target.value })}
                    >
                      <option value="cash">{ph("Środki pieniężne")}</option>
                      <option value="real_estate">{ph("Nieruchomość")}</option>
                      <option value="shares">{ph("Udziały/akcje")}</option>
                      <option value="securities">{ph("Papiery wartościowe")}</option>
                      <option value="other">{ph("Inne")}</option>
                    </select>
                  </label>{" "}
                  <label>
                    {ph("Wartość (zł)")}{" "}
                    <input
                      value={assetForm.valueZl}
                      onChange={(e) => setAssetForm({ ...assetForm, valueZl: e.target.value })}
                      inputMode="decimal"
                      required
                    />
                  </label>{" "}
                  <label>
                    {ph("Wnoszący")}{" "}
                    <input
                      value={assetForm.contributedBy}
                      onChange={(e) =>
                        setAssetForm({ ...assetForm, contributedBy: e.target.value })
                      }
                      required
                    />
                  </label>{" "}
                  <label>
                    {ph("Data wniesienia")}{" "}
                    <input
                      type="date"
                      value={assetForm.contributionDate}
                      onChange={(e) =>
                        setAssetForm({ ...assetForm, contributionDate: e.target.value })
                      }
                    />
                  </label>{" "}
                  <label>
                    <input
                      type="checkbox"
                      checked={assetForm.coversFoundingFund}
                      onChange={(e) =>
                        setAssetForm({ ...assetForm, coversFoundingFund: e.target.checked })
                      }
                    />{" "}
                    {ph("Na fundusz założycielski")}
                  </label>{" "}
                  <button type="submit" disabled={busy}>
                    {ph("Dodaj mienie")}
                  </button>
                </form>
              </section>

              <section aria-label={ph("Świadczenia")}>
                <h2>{ph("Świadczenia na rzecz beneficjentów")}</h2>
                <ul>
                  {data.benefits.map((b) => (
                    <li key={b.id}>
                      {ph("{0} — {1}: {2}; CIT fundacji {3} ({4}%), PIT beneficjenta {5}; wpłata do {6}; status: {7}", b.benefitDate, b.beneficiaryName, formatMoney(money(b.amountMinor)), formatMoney(money(b.citMinor)), (b.citRateBps / 100).toFixed(0), formatMoney(money(b.pitMinor)), b.taxDueDate, b.status === "paid" ? ph("wypłacone") : ph("Planowane"))}
                    </li>
                  ))}
                </ul>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void act(async () => {
                      const amountMinor = parseZl(benefitForm.amountZl);
                      if (amountMinor === null) throw new Error(ph("Podaj kwotę świadczenia w zł."));
                      if (!benefitForm.beneficiaryId)
                        throw new Error(ph("Wybierz beneficjenta."));
                      await fetchJson(`/api/foundation?${q}`, json("POST", {
                        action: "benefit",
                        beneficiaryId: benefitForm.beneficiaryId,
                        kind: benefitForm.kind,
                        benefitDate: benefitForm.benefitDate,
                        amountMinor,
                        status: benefitForm.status,
                      }));
                      setBenefitForm({ ...benefitForm, amountZl: "" });
                      return ph("Zapisano świadczenie z wyliczeniem podatku.");
                    });
                  }}
                >
                  <label>
                    {ph("Beneficjent")}{" "}
                    <select
                      value={benefitForm.beneficiaryId}
                      onChange={(e) =>
                        setBenefitForm({ ...benefitForm, beneficiaryId: e.target.value })
                      }
                      required
                    >
                      <option value="">{ph("— wybierz —")}</option>
                      {data.beneficiaries
                        .filter((b) => b.status === "active")
                        .map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.fullName}
                          </option>
                        ))}
                    </select>
                  </label>{" "}
                  <label>
                    {ph("Rodzaj")}{" "}
                    <select
                      value={benefitForm.kind}
                      onChange={(e) => setBenefitForm({ ...benefitForm, kind: e.target.value })}
                    >
                      <option value="benefit">{ph("Świadczenie")}</option>
                      <option value="dissolution">{ph("Mienie przy rozwiązaniu")}</option>
                      <option value="hidden_profit">{ph("Ukryty zysk")}</option>
                    </select>
                  </label>{" "}
                  <label>
                    {ph("Data")}{" "}
                    <input
                      type="date"
                      value={benefitForm.benefitDate}
                      onChange={(e) =>
                        setBenefitForm({ ...benefitForm, benefitDate: e.target.value })
                      }
                    />
                  </label>{" "}
                  <label>
                    {ph("Kwota (zł)")}{" "}
                    <input
                      value={benefitForm.amountZl}
                      onChange={(e) =>
                        setBenefitForm({ ...benefitForm, amountZl: e.target.value })
                      }
                      inputMode="decimal"
                      required
                    />
                  </label>{" "}
                  <label>
                    {ph("Status")}{" "}
                    <select
                      value={benefitForm.status}
                      onChange={(e) => setBenefitForm({ ...benefitForm, status: e.target.value })}
                    >
                      <option value="planned">{ph("Planowane")}</option>
                      <option value="paid">{ph("Wypłacone")}</option>
                    </select>
                  </label>{" "}
                  <button type="submit" disabled={busy}>
                    {ph("Zapisz świadczenie")}
                  </button>{" "}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      void (async () => {
                        setError(null);
                        try {
                          const amountMinor = parseZl(benefitForm.amountZl);
                          if (amountMinor === null || !benefitForm.beneficiaryId) {
                            throw new Error(ph("Wybierz beneficjenta i podaj kwotę, aby zaplanować scenariusze."));
                          }
                          const result = await fetchJson<{ scenarios: Scenario[] }>(
                            `/api/foundation?${q}`,
                            json("POST", {
                              action: "benefit-plan",
                              beneficiaryId: benefitForm.beneficiaryId,
                              benefitDate: benefitForm.benefitDate,
                              amountMinor,
                            }),
                          );
                          setScenarios(result.scenarios);
                        } catch (caught) {
                          setError(caught instanceof Error ? caught.message : ph("Planowanie nie powiodło się."));
                        }
                      })();
                    }}
                  >
                    {ph("Zaplanuj scenariusze")}
                  </button>
                </form>
                {scenarios ? (
                  <ul>
                    {scenarios.map((s) => (
                      <li key={s.key}>
                        <strong>{s.titlePl}</strong>
                        {s.result
                          ? ph(" — CIT {0}, PIT {1}, wypływ z fundacji {2}. {3}", formatMoney(money(s.result.citMinor)), formatMoney(money(s.result.pitMinor)), formatMoney(money(s.result.totalOutflowMinor)), s.notePl)
                          : ph(" — brak zweryfikowanych reguł. {0}", s.notePl)}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <p>
                  {ph("Wyliczenia są informacyjne i nie stanowią porady podatkowej. Podstawa: art. 24q ustawy o CIT; art. 21 ust. 1 pkt 157 i art. 30 ust. 1 pkt 17 ustawy o PIT; proporcja z art. 27 ustawy o fundacji rodzinnej.")}
                </p>
              </section>
            </>
          ) : null}

          {isAssociation ? (
            <section aria-label={ph("Składki członkowskie")}>
              <h2>{ph("Składki członkowskie")}</h2>
              <p>
                {ph("Razem: {0}; wpłacono: {1}; zaległości: {2}. Podstawa: {3}", formatMoney(money(data.duesTotals.totalMinor)), formatMoney(money(data.duesTotals.paidMinor)), formatMoney(money(data.duesTotals.unpaidMinor)), data.duesLegalBasis)}
              </p>
              <ul>
                {data.dues.map((d) => (
                  <li key={d.id}>
                    {ph("{0} — {1}: {2}", d.memberName, d.periodYear, formatMoney(money(d.amountMinor)))}
                    {d.paidDate ? ph("; wpłacono {0}", d.paidDate) : ph("; nieopłacona")}
                  </li>
                ))}
              </ul>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void act(async () => {
                    const amountMinor = parseZl(duesForm.amountZl);
                    if (amountMinor === null) throw new Error(ph("Podaj kwotę składki w zł."));
                    await fetchJson(`/api/foundation?${q}`, json("POST", {
                      action: "dues",
                      memberName: duesForm.memberName,
                      periodYear: Number(duesForm.periodYear),
                      amountMinor,
                      paidDate: duesForm.paidDate || null,
                    }));
                    setDuesForm({ ...duesForm, memberName: "", amountZl: "", paidDate: "" });
                    return ph("Zapisano składkę członkowską.");
                  });
                }}
              >
                <label>
                  {ph("Członek")}{" "}
                  <input
                    value={duesForm.memberName}
                    onChange={(e) => setDuesForm({ ...duesForm, memberName: e.target.value })}
                    required
                  />
                </label>{" "}
                <label>
                  {ph("Rok")}{" "}
                  <input
                    value={duesForm.periodYear}
                    onChange={(e) => setDuesForm({ ...duesForm, periodYear: e.target.value })}
                    inputMode="numeric"
                  />
                </label>{" "}
                <label>
                  {ph("Kwota (zł)")}{" "}
                  <input
                    value={duesForm.amountZl}
                    onChange={(e) => setDuesForm({ ...duesForm, amountZl: e.target.value })}
                    inputMode="decimal"
                    required
                  />
                </label>{" "}
                <label>
                  {ph("Data wpłaty")}{" "}
                  <input
                    type="date"
                    value={duesForm.paidDate}
                    onChange={(e) => setDuesForm({ ...duesForm, paidDate: e.target.value })}
                  />
                </label>{" "}
                <button type="submit" disabled={busy}>
                  {ph("Dodaj składkę")}
                </button>
              </form>
              <p>
                {ph("Organy stowarzyszenia (zarząd, walne zgromadzenie członków, komisja rewizyjna) i uchwały prowadzisz w module {0}.", "Governance")}{" "}
                <Link href="/governance">{ph("Governance")}</Link>
              </p>
            </section>
          ) : null}

          {data.subtype === "foundation" ? (
            <section aria-label={ph("Fundacja zwykła")}>
              <h2>{ph("Fundacja zwykła")}</h2>
              <p>
                {ph("Projekty grantowe, Grant Firewall i darowizny prowadzisz w module {0}, a organy, statut i sprawozdanie roczne do ministra — w module {1}. Zwolnienie celowe CIT: art. 17 ust. 1 pkt 4 ustawy o CIT (dochody przeznaczone na cele statutowe z katalogu ustawowego).", "SALDO FOUNDATION", "Governance")}{" "}
                <Link href="/ngo">{ph("SALDO FOUNDATION")}</Link> <Link href="/governance">{ph("Governance")}</Link>
              </p>
            </section>
          ) : null}
        </>
      ) : null}
    </main>
  );
}

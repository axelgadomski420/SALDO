"use client";

import { currentPhraseLocale, ph } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";
import { languageOf } from "@/domain/i18n";
import { useCallback, useEffect, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface ProcessRow {
  id: string; caseId: string; caseNumber: string; kind: string;
  subtype: string | null; status: string; createdAt: string;
  completedAt: string | null;
}
interface StageRow {
  stageKey: string; title: string; titleEn: string; detailPl: string;
  detailEn: string; status: string; blockedReason: string | null;
  requiredArtifacts: string[]; requiredFiling: string | null;
}
interface ArtifactRow {
  id: string; stageKey: string; artifactKind: string; title: string;
  content: string; createdAt: string;
}
interface FilingRow {
  id: string; filingKind: string; channel: string; status: string;
  submittedOn: string | null; reference: string | null; note: string | null;
  evidenceDocumentId: string | null;
}
interface GuideStep {
  titlePl: string; titleEn: string; textPl: string; textEn: string;
  screenshot: string | null; screenshotAltPl: string; screenshotAltEn: string;
}
interface Guide {
  filingKind: string; automation: string;
  automationNotePl: string; automationNoteEn: string;
  portalName: string; formUrl: string; formLabelPl: string; formLabelEn: string;
  sourceName: string; sourceUrl: string;
  feePl: string | null; feeEn: string | null;
  steps: GuideStep[];
}
interface Detail {
  process: ProcessRow & { params: Record<string, unknown> };
  stages: StageRow[]; artifacts: ArtifactRow[]; filings: FilingRow[];
  guides: Guide[];
  organizationState: string;
}
interface OrgDocument { id: string; originalFilename: string }
interface Overview { processes: ProcessRow[] }

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}

const post = (body: Record<string, unknown>) =>
  fetchJson<Record<string, unknown>>("/api/lifecycle", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

function kindLabel(kind: string): string {
  switch (kind) {
    case "jdg_suspension": return ph("Zawieszenie i wznowienie JDG");
    case "jdg_closure": return ph("Zamknięcie JDG");
    case "company_liquidation": return ph("Likwidacja spółki z o.o.");
    case "foundation_dissolution": return ph("Rozwiązanie fundacji");
    default: return kind;
  }
}

export default function LifecyclePage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const [kind, setKind] = useState("jdg_suspension");
  const [subtype, setSubtype] = useState("foundation");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [employees, setEmployees] = useState("0");
  const [protectedLeave, setProtectedLeave] = useState(false);
  const [closureDate, setClosureDate] = useState("");
  const [resolutionNumber, setResolutionNumber] = useState("");
  const [resolutionDate, setResolutionDate] = useState("");
  const [liquidators, setLiquidators] = useState("");
  const [registeredOffice, setRegisteredOffice] = useState("");
  const [assetDestination, setAssetDestination] = useState("");
  const [custodian, setCustodian] = useState("");
  const [distributable, setDistributable] = useState("");

  const [filingDate, setFilingDate] = useState<Record<string, string>>({});
  const [filingRef, setFilingRef] = useState<Record<string, string>>({});
  const [filingEvidence, setFilingEvidence] = useState<Record<string, string>>({});
  const [orgDocuments, setOrgDocuments] = useState<OrgDocument[]>([]);
  const [claimsText, setClaimsText] = useState("");
  const [sharesText, setSharesText] = useState("");

  const load = useCallback(async (orgId: string) => {
    const data = await fetchJson<Overview>(`/api/lifecycle?organizationId=${orgId}`);
    setOverview(data);
  }, []);

  const loadDetail = useCallback(async (orgId: string, processId: string) => {
    const data = await fetchJson<Detail>(
      `/api/lifecycle?organizationId=${orgId}&processId=${processId}`,
    );
    setDetail(data);
  }, []);

  useEffect(() => {
    fetch("/api/organizations")
      .then((r) => r.json())
      .then((data: { organizations?: Organization[] }) => {
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        if (orgs[0]) setOrganizationId(orgs[0].id);
      })
      .catch(() => setError(ph("Nie udało się wczytać organizacji.")));
  }, []);

  useEffect(() => {
    if (!organizationId) return;
    setDetail(null);
    load(organizationId).catch((e: Error) => setError(e.message));
    fetchJson<{ documents?: OrgDocument[] }>(
      `/api/documents?organizationId=${organizationId}&limit=100`,
    )
      .then((data) => setOrgDocuments(data.documents ?? []))
      .catch(() => setOrgDocuments([]));
  }, [organizationId, load]);

  const lang = languageOf(currentPhraseLocale());
  const guideFor = (filingKind: string | null): Guide | null =>
    detail?.guides.find((g) => g.filingKind === filingKind) ?? null;
  const automationLabel = (automation: string): string => {
    switch (automation) {
      case "automatic": return ph("Automatyczna");
      case "semi_letter": return ph("Półautomatyczna — pismo z danymi SALDO");
      default: return ph("Ręczna — z poradnikiem krok po kroku");
    }
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const refreshDetail = async (processId: string) => {
    await load(organizationId);
    await loadDetail(organizationId, processId);
  };

  const buildParams = (): Record<string, unknown> => {
    const liquidatorsList = liquidators.split(",").map((x) => x.trim()).filter(Boolean);
    if (kind === "jdg_suspension") {
      return {
        startDate,
        endDate: endDate || null,
        employeesOnEmploymentContracts: Number(employees || 0),
        employeesAllOnProtectedLeave: protectedLeave,
      };
    }
    if (kind === "jdg_closure") return { closureDate };
    const base: Record<string, unknown> = {
      resolutionNumber, resolutionDate, liquidators: liquidatorsList,
    };
    if (kind === "company_liquidation") {
      base.registeredOffice = registeredOffice;
      base.custodian = custodian;
      base.distributableMinor = distributable
        ? Math.round(Number(distributable.replace(",", ".")) * 100)
        : null;
    }
    if (kind === "foundation_dissolution") base.assetDestination = assetDestination;
    return base;
  };

  const parseLines = (text: string) =>
    text.split("\n").map((x) => x.trim()).filter(Boolean).map((line) => {
      const [name, amount] = line.split(";").map((x) => x?.trim() ?? "");
      return { name, amountMinor: Math.round(Number((amount ?? "0").replace(",", ".")) * 100) };
    });

  return (
    <main id="main" className="page-stack">
      <h1>{ph("Cykl życia firmy")}</h1>
      <p>
        {ph("Zawieszenie i wznowienie JDG, zamknięcie JDG, likwidacja spółki i rozwiązanie fundacji jako prowadzone sprawy z checklistą etapów, terminami ustawowymi i dokumentami generowanymi z danych. SALDO przygotowuje — wnioski do CEIDG i KRS składasz sam, a złożenie potwierdzasz dowodem (data i sygnatura).")}
      </p>
      <label>
        {ph("Organizacja")}
        <HelpLink taskId="company-lifecycle" />
        <select value={organizationId} onChange={(e) => setOrganizationId(e.target.value)}>
          {organizations.map((o) => (
            <option key={o.id} value={o.id}>{o.legalName}</option>
          ))}
        </select>
      </label>
      {error ? <p role="alert" className="error">{error}</p> : null}
      {notice ? <p role="status" className="notice">{notice}</p> : null}
      {!overview ? <p>{ph("Ładowanie…")}</p> : null}

      {overview ? (
        <>
          <section aria-label={ph("Procesy cyklu życia")}>
            <h2>{ph("Sprawy cyklu życia")}</h2>
            {overview.processes.length === 0 ? (
              <p>{ph("Brak spraw cyklu życia dla tej organizacji.")}</p>
            ) : (
              <ul className="list-rows">
                {overview.processes.map((p) => (
                  <li key={p.id}>
                    <strong>{kindLabel(p.kind)}</strong>{" "}
                    · {p.caseNumber} · {p.status}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => run(async () => { await loadDetail(organizationId, p.id); })}
                    >
                      {ph("Otwórz sprawę")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label={ph("Nowy proces cyklu życia")}>
            <h2>{ph("Rozpocznij sprawę")}</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                run(async () => {
                  const created = await post({
                    organizationId, action: "create-process",
                    kind, subtype: kind === "foundation_dissolution" ? subtype : null,
                    params: buildParams(),
                  });
                  setNotice(ph("Rozpoczęto sprawę cyklu życia."));
                  await refreshDetail(created.id as string);
                });
              }}
            >
              <label>
                {ph("Rodzaj procesu")}
                <select value={kind} onChange={(e) => setKind(e.target.value)}>
                  <option value="jdg_suspension">{ph("Zawieszenie i wznowienie JDG")}</option>
                  <option value="jdg_closure">{ph("Zamknięcie JDG")}</option>
                  <option value="company_liquidation">{ph("Likwidacja spółki z o.o.")}</option>
                  <option value="foundation_dissolution">{ph("Rozwiązanie fundacji")}</option>
                </select>
              </label>
              {kind === "foundation_dissolution" ? (
                <label>
                  {ph("Typ fundacji")}
                  <select value={subtype} onChange={(e) => setSubtype(e.target.value)}>
                    <option value="foundation">{ph("Fundacja")}</option>
                    <option value="family_foundation">{ph("Fundacja rodzinna")}</option>
                  </select>
                </label>
              ) : null}
              {kind === "jdg_suspension" ? (
                <>
                  <label>
                    {ph("Data zawieszenia")}
                    <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required />
                  </label>
                  <label>
                    {ph("Data wznowienia (puste = bezterminowo)")}
                    <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
                  </label>
                  <label>
                    {ph("Pracownicy na umowę o pracę (liczba)")}
                    <input type="number" min="0" value={employees} onChange={(e) => setEmployees(e.target.value)} />
                  </label>
                  <label>
                    <input type="checkbox" checked={protectedLeave} onChange={(e) => setProtectedLeave(e.target.checked)} />
                    {ph("Wszyscy pracownicy są na urlopach rodzicielskich/wychowawczych i nie pracują")}
                  </label>
                </>
              ) : null}
              {kind === "jdg_closure" ? (
                <label>
                  {ph("Data zaprzestania działalności")}
                  <input type="date" value={closureDate} onChange={(e) => setClosureDate(e.target.value)} required />
                </label>
              ) : null}
              {kind === "company_liquidation" || kind === "foundation_dissolution" ? (
                <>
                  <label>
                    {ph("Numer uchwały o rozwiązaniu")}
                    <input value={resolutionNumber} onChange={(e) => setResolutionNumber(e.target.value)} required />
                  </label>
                  <label>
                    {ph("Data uchwały")}
                    <input type="date" value={resolutionDate} onChange={(e) => setResolutionDate(e.target.value)} required />
                  </label>
                  <label>
                    {ph("Likwidatorzy (po przecinku)")}
                    <input value={liquidators} onChange={(e) => setLiquidators(e.target.value)} />
                  </label>
                </>
              ) : null}
              {kind === "company_liquidation" ? (
                <>
                  <label>
                    {ph("Siedziba i adres do ogłoszenia MSiG")}
                    <input value={registeredOffice} onChange={(e) => setRegisteredOffice(e.target.value)} />
                  </label>
                  <label>
                    {ph("Przechowawca ksiąg po wykreśleniu")}
                    <input value={custodian} onChange={(e) => setCustodian(e.target.value)} />
                  </label>
                  <label>
                    {ph("Majątek do podziału po wierzycielach (zł)")}
                    <input value={distributable} onChange={(e) => setDistributable(e.target.value)} />
                  </label>
                </>
              ) : null}
              {kind === "foundation_dissolution" ? (
                <label>
                  {ph("Przeznaczenie majątku po likwidacji wg statutu")}
                  <input value={assetDestination} onChange={(e) => setAssetDestination(e.target.value)} />
                </label>
              ) : null}
              <button type="submit" disabled={busy}>{ph("Rozpocznij sprawę")}</button>
            </form>
          </section>
        </>
      ) : null}

      {detail ? (
        <section aria-label={ph("Szczegóły sprawy cyklu życia")}>
          <h2>
            {kindLabel(detail.process.kind)} · {detail.process.caseNumber}
          </h2>
          <p>
            {ph("Status sprawy")}: {detail.process.status} · {ph("Stan organizacji")}: {detail.organizationState}
          </p>
          <ol className="list-rows">
            {detail.stages.map((s) => (
              <li key={s.stageKey}>
                <strong>{s.title}</strong> — {s.status}
                <p>{s.detailPl}</p>
                {s.blockedReason ? <p role="alert" className="error">{s.blockedReason}</p> : null}
                {s.requiredArtifacts.map((artifactKind) => (
                  <span key={artifactKind}>
                    <button
                      type="button"
                      disabled={busy || detail.process.status !== "active"}
                      onClick={() =>
                        run(async () => {
                          const payload: Record<string, unknown> = {};
                          if (artifactKind === "creditor-register") {
                            payload.claims = parseLines(claimsText).map((c) => ({
                              creditor: c.name, amountMinor: c.amountMinor, status: "reported",
                            }));
                          }
                          if (artifactKind === "distribution-plan") {
                            payload.shares = parseLines(sharesText).map((c) => ({
                              shareholder: c.name, amountMinor: c.amountMinor,
                            }));
                          }
                          await post({
                            organizationId, action: "generate-artifact",
                            processId: detail.process.id, artifactKind, payload,
                          });
                          setNotice(ph("Wygenerowano dokument z danych sprawy."));
                          await refreshDetail(detail.process.id);
                        })
                      }
                    >
                      {ph("Generuj dokument")}: {artifactKind}
                    </button>
                  </span>
                ))}
                {s.requiredFiling ? (
                  <span>
                    {(() => {
                      const guide = guideFor(s.requiredFiling);
                      if (!guide) return null;
                      return (
                        <>
                          <p>
                            <strong>{ph("Status automatyzacji")}: {automationLabel(guide.automation)}</strong>
                            {" · "}{guide.portalName}
                            {guide.feePl || guide.feeEn
                              ? ` · ${ph("Opłata")}: ${lang === "en" ? guide.feeEn : guide.feePl}`
                              : ""}
                          </p>
                          <p>{lang === "en" ? guide.automationNoteEn : guide.automationNotePl}</p>
                          <p>
                            <a href={guide.formUrl} target="_blank" rel="noreferrer">
                              {lang === "en" ? guide.formLabelEn : guide.formLabelPl}
                            </a>
                            {" · "}{ph("Źródło weryfikacji")}:{" "}
                            <a href={guide.sourceUrl} target="_blank" rel="noreferrer">
                              {guide.sourceName}
                            </a>
                          </p>
                          <details>
                            <summary>{ph("Poradnik krok po kroku")}</summary>
                            <ol>
                              {guide.steps.map((gs, idx) => (
                                <li key={idx}>
                                  <strong>{lang === "en" ? gs.titleEn : gs.titlePl}</strong>
                                  <p>{lang === "en" ? gs.textEn : gs.textPl}</p>
                                  {gs.screenshot ? (
                                    <img
                                      src={gs.screenshot}
                                      alt={lang === "en" ? gs.screenshotAltEn : gs.screenshotAltPl}
                                      loading="lazy"
                                      style={{ maxWidth: "100%", height: "auto" }}
                                    />
                                  ) : null}
                                </li>
                              ))}
                            </ol>
                          </details>
                          <button
                            type="button"
                            disabled={busy || detail.process.status !== "active"}
                            onClick={() =>
                              run(async () => {
                                await post({
                                  organizationId, action: "generate-letter",
                                  processId: detail.process.id,
                                  filingKind: s.requiredFiling,
                                });
                                setNotice(ph("Pismo wygenerowane z danych sprawy."));
                                await refreshDetail(detail.process.id);
                              })
                            }
                          >
                            {ph("Generuj pismo z danymi sprawy")}: {s.requiredFiling}
                          </button>
                        </>
                      );
                    })()}
                    <input
                      type="date"
                      aria-label={ph("Data faktycznego złożenia")}
                      value={filingDate[s.requiredFiling] ?? ""}
                      onChange={(e) =>
                        setFilingDate({ ...filingDate, [s.requiredFiling as string]: e.target.value })
                      }
                    />
                    <input
                      aria-label={ph("Sygnatura / UPO / numer wniosku")}
                      placeholder={ph("Sygnatura / UPO / numer wniosku")}
                      value={filingRef[s.requiredFiling] ?? ""}
                      onChange={(e) =>
                        setFilingRef({ ...filingRef, [s.requiredFiling as string]: e.target.value })
                      }
                    />
                    <select
                      aria-label={ph("Plik dowodu złożenia (opcjonalnie)")}
                      value={filingEvidence[s.requiredFiling] ?? ""}
                      onChange={(e) =>
                        setFilingEvidence({ ...filingEvidence, [s.requiredFiling as string]: e.target.value })
                      }
                    >
                      <option value="">{ph("Bez pliku dowodu")}</option>
                      {orgDocuments.map((d) => (
                        <option key={d.id} value={d.id}>{d.originalFilename}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy || detail.process.status !== "active"}
                      onClick={() =>
                        run(async () => {
                          await post({
                            organizationId, action: "confirm-filing",
                            processId: detail.process.id,
                            filingKind: s.requiredFiling,
                            submittedOn: filingDate[s.requiredFiling as string] ?? "",
                            reference: filingRef[s.requiredFiling as string] ?? "",
                            evidenceDocumentId: filingEvidence[s.requiredFiling as string] || null,
                          });
                          setNotice(ph("Potwierdzono złożenie z dowodem."));
                          await refreshDetail(detail.process.id);
                        })
                      }
                    >
                      {ph("Potwierdź złożenie z dowodem")}: {s.requiredFiling}
                    </button>
                  </span>
                ) : null}
                <button
                  type="button"
                  disabled={busy || detail.process.status !== "active" || s.status === "done"}
                  onClick={() =>
                    run(async () => {
                      await post({
                        organizationId, action: "complete-stage",
                        processId: detail.process.id, stageKey: s.stageKey,
                      });
                      setNotice(ph("Ukończono etap."));
                      await refreshDetail(detail.process.id);
                    })
                  }
                >
                  {ph("Ukończ etap")}
                </button>
              </li>
            ))}
          </ol>

          {detail.process.kind === "company_liquidation" ? (
            <>
              <label>
                {ph("Wierzytelności: jedna linia = wierzyciel ; kwota zł")}
                <textarea value={claimsText} onChange={(e) => setClaimsText(e.target.value)} rows={4} />
              </label>
              <label>
                {ph("Podział majątku: jedna linia = wspólnik ; kwota zł")}
                <textarea value={sharesText} onChange={(e) => setSharesText(e.target.value)} rows={4} />
              </label>
            </>
          ) : null}

          <h3>{ph("Dokumenty sprawy")}</h3>
          {detail.artifacts.length === 0 ? (
            <p>{ph("Brak wygenerowanych dokumentów.")}</p>
          ) : (
            <ul className="list-rows">
              {detail.artifacts.map((a) => (
                <li key={a.id}>
                  <strong>{a.title}</strong>
                  <pre>{a.content}</pre>
                </li>
              ))}
            </ul>
          )}

          <h3>{ph("Złożenia do instytucji")}</h3>
          {detail.filings.length === 0 ? (
            <p>{ph("Brak złożeń. Złożenie pojawi się po potwierdzeniu z dowodem.")}</p>
          ) : (
            <ul className="list-rows">
              {detail.filings.map((f) => (
                <li key={f.id}>
                  <strong>{f.filingKind}</strong> · {f.channel} · {f.status}
                  {f.submittedOn ? ` · ${f.submittedOn}` : ""}
                  {f.reference ? ` · ${f.reference}` : ""}
                  {f.evidenceDocumentId ? ` · ${ph("Dołączono plik dowodu")}` : ""}
                </li>
              ))}
            </ul>
          )}

          {detail.process.status === "active" ? (
            <p>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await post({
                      organizationId, action: "complete-process",
                      processId: detail.process.id,
                    });
                    setNotice(ph("Zakończono sprawę cyklu życia."));
                    await refreshDetail(detail.process.id);
                  })
                }
              >
                {ph("Zakończ sprawę (wszystkie etapy)")}
              </button>{" "}
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await post({
                      organizationId, action: "cancel-process",
                      processId: detail.process.id,
                    });
                    setNotice(ph("Anulowano sprawę."));
                    setDetail(null);
                    await load(organizationId);
                  })
                }
              >
                {ph("Anuluj sprawę")}
              </button>
            </p>
          ) : null}
        </section>
      ) : null}
    </main>
  );
}

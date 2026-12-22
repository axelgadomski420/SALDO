"use client";

import { ph } from "@/app/i18n-client";
import {
  buildAutoFill,
  DOCUMENT_TEMPLATE_CATEGORY_LABELS_PL,
  TEMPLATE_FIELD_SOURCE_LABELS_PL,
  type DocumentTemplate,
  type DocumentTemplateCategory,
} from "@/domain/documentTemplates";
import { useCallback, useEffect, useMemo, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface Counterparty {
  id: string; name: string; nip: string | null; regon: string | null;
  krs: string | null; legalForm: string | null; addressLine1: string | null;
  addressLine2: string | null; postalCode: string | null; city: string | null;
  email: string | null; phone: string | null;
}
interface TemplatesData {
  clause: string;
  categories: { id: DocumentTemplateCategory; label: string; description: string }[];
  templates: DocumentTemplate[];
  context: {
    organization: {
      legalName: string; nip: string | null; krs: string | null;
      regon: string | null; legalForm: string | null;
      addressLine1: string | null; addressLine2: string | null; kind: string;
    } | null;
    counterparties: Counterparty[];
  };
  drafts: Draft[];
}
interface Generated {
  title: string; body: string; filename: string;
  missingFieldKeys: string[];
}
interface Draft {
  id: string;
  origin: "template" | "core_generated";
  matchedTemplateId: string | null;
  status: string;
  title: string;
  body: string;
  placeholders: string[];
  generatorProvider: string | null;
  generatorModel: string | null;
  sourceDescription: string;
  createdAt: string | null;
}
interface CreateFromDescriptionResult {
  kind: "template" | "generated";
  match: { templateId: string; title: string } | null;
  rendered?: Generated;
  draft: Draft;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

const LONG_FIELDS = new Set([
  "partyA", "partyB", "creditor", "debtor", "sender", "recipient",
  "subject", "bodyText", "items", "invoicesList", "attachments", "extra",
  "condition",
]);

function documentHtml(title: string, body: string): string {
  const escaped = body
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return `<!doctype html><html lang="pl"><head><meta charset="utf-8"><title>${title}</title><style>body{font-family:Georgia,serif;max-width:720px;margin:40px auto;padding:0 20px;line-height:1.55;color:#111}pre{white-space:pre-wrap;font:inherit}</style></head><body><pre>${escaped}</pre></body></html>`;
}

export default function DocumentTemplatesPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [data, setData] = useState<TemplatesData | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [counterpartyId, setCounterpartyId] = useState("");
  const [form, setForm] = useState<Record<string, string>>({});
  const [generated, setGenerated] = useState<Generated | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [description, setDescription] = useState("");
  const [descBusy, setDescBusy] = useState(false);
  const [descResult, setDescResult] = useState<CreateFromDescriptionResult | null>(null);

  const load = useCallback(async (orgId: string) => {
    setData(await fetchJson<TemplatesData>(
      `/api/document-templates?organizationId=${encodeURIComponent(orgId)}`,
    ));
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const result = await fetchJson<{ organizations: Organization[] }>("/api/organizations");
        const orgs = result.organizations ?? [];
        setOrganizations(orgs);
        if (orgs[0]) {
          setOrganizationId(orgs[0].id);
          await load(orgs[0].id);
        }
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
    })();
  }, [load]);

  const selected = useMemo(
    () => data?.templates.find((item) => item.id === selectedId) ?? null,
    [data, selectedId],
  );

  const selectTemplate = (template: DocumentTemplate) => {
    setSelectedId(template.id);
    setGenerated(null);
    const counterparty = data?.context.counterparties.find(
      (item) => item.id === counterpartyId,
    );
    const auto = buildAutoFill({
      organization: data?.context.organization ?? null,
      counterparty: counterparty ?? null,
    });
    const next: Record<string, string> = { ...auto };
    if (template.fields.some((field) => field.key === "date")) {
      next.date = new Date().toISOString().slice(0, 10);
    }
    setForm(next);
  };

  const changeCounterparty = (id: string) => {
    setCounterpartyId(id);
    if (!selected || !data) return;
    const counterparty = data.context.counterparties.find((item) => item.id === id);
    const auto = buildAutoFill({
      organization: data.context.organization ?? null,
      counterparty: counterparty ?? null,
    });
    setForm((current) => ({
      ...current,
      partyB: auto.partyB ?? "",
      debtor: auto.debtor ?? "",
      recipient: auto.recipient ?? "",
    }));
  };

  const generate = async () => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const result = await fetchJson<Generated>("/api/document-templates", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "generate",
          organizationId,
          templateId: selected.id,
          counterpartyId: counterpartyId || null,
          data: form,
        }),
      });
      setGenerated(result);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  const createFromDescription = async () => {
    setDescBusy(true);
    setError(null);
    setDescResult(null);
    try {
      const result = await fetchJson<CreateFromDescriptionResult>(
        "/api/document-templates",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "create-from-description",
            organizationId,
            description,
            counterpartyId: counterpartyId || null,
          }),
        },
      );
      setDescResult(result);
      await load(organizationId).catch(() => undefined);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setDescBusy(false);
    }
  };

  const download = () => {
    if (!generated) return;
    const blob = new Blob([documentHtml(generated.title, generated.body)], {
      type: "text/html;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = generated.filename;
    link.click();
    URL.revokeObjectURL(url);
  };

  const print = () => {
    if (!generated) return;
    const win = window.open("", "_blank");
    if (!win) return;
    win.document.write(documentHtml(generated.title, generated.body));
    win.document.close();
    win.focus();
    win.print();
  };

  const missingLabels = (generated?.missingFieldKeys ?? [])
    .map((key) => selected?.fields.find((field) => field.key === key)?.labelPl ?? key);

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Wzory dokumentów")}>
          <a href="/">{ph("Start")}</a>
          <a href="/contracts">{ph("Umowy")}</a>
          <a href="/documents">{ph("Dokumenty")}</a>
          <a href="/legal">{ph("Prawo i zmiany prawne")}</a>
        </nav>
      </header>

      <section className="panel">
        <h1>{ph("Wzory dokumentów")}</h1>
        <p>
          {ph("Każdy wzór ma swoje miejsce i wypełnia się z danych, które SALDO już posiada: organizacji, kontrahentów z CRM, faktur i rejestru umów. Czego SALDO nie ma, zostaje w dokumencie jako wyraźne miejsce do uzupełnienia — generator nigdy nie wymyśla danych.")}
        </p>
        <label>
          {ph("Organizacja")}
          <select
            value={organizationId}
            onChange={(event) => {
              setOrganizationId(event.target.value);
              setSelectedId("");
              setGenerated(null);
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
        {data ? <p>{data.clause}</p> : null}
      </section>

      <section className="panel">
        <h2>{ph("Stwórz z opisu")}</h2>
        <p>
          {ph("Opisz słownie, jakiego dokumentu potrzebujesz. Jeśli pasuje do niego wzór z rejestru SALDO, system wypełni ten wzór danymi Twojej organizacji i kontrahenta. Jeśli wzoru nie ma, powstanie profesjonalny szkic z opisu — zapisany jako szkic do weryfikacji, z lukami oznaczonymi [DO UZUPEŁNIENIA]. Szkic nie jest poradą prawną.")}
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void createFromDescription();
          }}
        >
          <label className="field">
            {ph("Opis dokumentu")}
            <textarea
              rows={4}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder={ph("Np. umowa o zachowaniu poufności z kontrahentem przed rozmowami o współpracy…")}
            />
          </label>
          {data ? (
            <label>
              {ph("Kontrahent (CRM, opcjonalnie)")}
              <select
                value={counterpartyId}
                onChange={(event) => setCounterpartyId(event.target.value)}
              >
                <option value="">{ph("— bez kontrahenta —")}</option>
                {data.context.counterparties.map((cp) => (
                  <option key={cp.id} value={cp.id}>{cp.name}</option>
                ))}
              </select>
            </label>
          ) : null}
          <button type="submit" disabled={descBusy || description.trim().length < 10}>
            {descBusy ? ph("Tworzę…") : ph("Stwórz z opisu")}
          </button>
        </form>
        {descResult ? (
          <div>
            {descResult.kind === "template" && descResult.match ? (
              <p role="status">
                {ph("Dopasowano wzór z rejestru: {0}. Dokument został wypełniony danymi z SALDO i zapisany jako szkic.",
                  descResult.match.title)}
              </p>
            ) : (
              <p role="status">
                {ph("Żaden wzór z rejestru nie pasuje do opisu — wygenerowano szkic z opisu. Szkic zapisano do weryfikacji; nie jest wzorem z rejestru ani poradą prawną.")}
              </p>
            )}
            <h3>{descResult.draft.title}</h3>
            <p>
              <span className="badge">{ph("szkic wygenerowany")}</span>{" "}
              {descResult.draft.placeholders.length > 0 ? (
                <span>
                  {ph("Do uzupełnienia: {0}.",
                    descResult.draft.placeholders.join(", "))}
                </span>
              ) : (
                <span>{ph("Bez miejsc do uzupełnienia.")}</span>
              )}
            </p>
            <pre style={{ whiteSpace: "pre-wrap" }}>{descResult.draft.body}</pre>
          </div>
        ) : null}
      </section>

      {data && data.drafts.length > 0 ? (
        <section className="panel">
          <h2>{ph("Szkice z opisu")}</h2>
          <p>
            {ph("Szkice utworzone akcją „Stwórz z opisu\". Każdy szkic wymaga weryfikacji przed użyciem i nie jest wzorem z rejestru SALDO.")}
          </p>
          <div className="team-grid">
            {data.drafts.map((draft) => (
              <article key={draft.id} className="card">
                <h3>{draft.title}</h3>
                <p>
                  <span className="badge">{ph("szkic wygenerowany")}</span>{" "}
                  <small>
                    {draft.origin === "template"
                      ? ph("z wzoru: {0}", draft.matchedTemplateId ?? "")
                      : ph("wygenerowany z opisu — wzór roboczy do weryfikacji, nie porada prawna")}
                  </small>
                </p>
                {draft.placeholders.length > 0 ? (
                  <p><small>{ph("Do uzupełnienia: {0}", draft.placeholders.join(", "))}</small></p>
                ) : null}
                <details>
                  <summary>{ph("Pokaż treść szkicu")}</summary>
                  <pre style={{ whiteSpace: "pre-wrap" }}>{draft.body}</pre>
                </details>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {data?.categories.map((category) => (
        <section key={category.id} className="panel">
          <h2>{DOCUMENT_TEMPLATE_CATEGORY_LABELS_PL[category.id] ?? category.label}</h2>
          <p>{category.description}</p>
          <div className="team-grid">
            {data.templates
              .filter((template) => template.category === category.id)
              .map((template) => (
                <article key={template.id} className="card">
                  <h3>{template.title}</h3>
                  <p>{template.descriptionPl}</p>
                  {template.legalBasis ? <p><small>{template.legalBasis}</small></p> : null}
                  {template.status === "planned" ? (
                    <span className="badge">{ph("W przygotowaniu")}</span>
                  ) : template.externalModule === "invoices" ? (
                    <a href="/invoices">{ph("Otwórz moduł faktur")}</a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => selectTemplate(template)}
                      aria-pressed={selectedId === template.id}
                    >
                      {ph("Generuj z tego wzoru")}
                    </button>
                  )}
                </article>
              ))}
          </div>
        </section>
      ))}

      {selected && data ? (
        <section className="panel">
          <h2>{selected.title}</h2>
          {selected.fields.some((field) => field.source === "counterparty") ? (
            <label>
              {ph("Kontrahent (CRM)")}
              <select
                value={counterpartyId}
                onChange={(event) => changeCounterparty(event.target.value)}
              >
                <option value="">{ph("— wybierz, aby wypełnić dane drugiej strony —")}</option>
                {data.context.counterparties.map((cp) => (
                  <option key={cp.id} value={cp.id}>{cp.name}</option>
                ))}
              </select>
            </label>
          ) : null}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void generate();
            }}
          >
            {selected.fields.map((field) => (
              <label key={field.key} className="field">
                {field.labelPl}
                <span className="badge">
                  {TEMPLATE_FIELD_SOURCE_LABELS_PL[field.source]}
                  {field.required ? ` · ${ph("wymagane")}` : ""}
                </span>
                {LONG_FIELDS.has(field.key) ? (
                  <textarea
                    rows={field.key === "bodyText" || field.key === "items" ? 6 : 3}
                    value={form[field.key] ?? ""}
                    onChange={(event) =>
                      setForm((current) => ({ ...current, [field.key]: event.target.value }))
                    }
                  />
                ) : (
                  <input
                    value={form[field.key] ?? ""}
                    onChange={(event) =>
                      setForm((current) => ({ ...current, [field.key]: event.target.value }))
                    }
                  />
                )}
                {field.hintPl ? <span className="field-hint">{field.hintPl}</span> : null}
              </label>
            ))}
            <button type="submit" disabled={busy}>
              {busy ? ph("Generuję…") : ph("Generuj dokument")}
            </button>
          </form>

          {generated ? (
            <>
              <h3>{ph("Podgląd dokumentu")}</h3>
              {missingLabels.length > 0 ? (
                <p role="status">
                  {ph("Do uzupełnienia ręcznie: {0}. Miejsca te są widoczne w dokumencie jako [DO UZUPEŁNIENIA].",
                    missingLabels.join(", "))}
                </p>
              ) : (
                <p role="status">{ph("Wszystkie wymagane pola zostały wypełnione.")}</p>
              )}
              <pre style={{ whiteSpace: "pre-wrap" }}>{generated.body}</pre>
              <p>
                <button type="button" onClick={download}>{ph("Pobierz dokument (.html — Word / Google Docs)")}</button>{" "}
                <button type="button" onClick={print}>{ph("Drukuj / zapisz PDF")}</button>
              </p>
            </>
          ) : null}
        </section>
      ) : null}
    </main>
  );
}

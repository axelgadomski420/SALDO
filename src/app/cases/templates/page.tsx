"use client";

import { ph } from "@/app/i18n-client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface Field { key: string; labelPl: string; required: boolean; type: string }
interface Procedure {
  id: string; category: string; titlePl: string; plainPl: string;
  institutionPl: string; legalBasisPl: string; sourcePl: string;
  verifiedAt: string; feePl: string; channelPl: string;
  deadline: { labelPl: string; kind: string } | null;
  fields: Field[]; documentsPl: string[]; stepsPl: string[];
}
interface OwnTemplate { id: string; name: string; body: string; version: number; variables: string[] }
interface Created {
  case: { id: string; number: string };
  deadline: { due_date: string; kind: string; title: string } | null;
  letter: { subject: string; body: string; envelopePl: string; disclaimerPl: string };
  checklist: string[];
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

export default function CaseTemplatesPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [procedures, setProcedures] = useState<Procedure[]>([]);
  const [templates, setTemplates] = useState<OwnTemplate[]>([]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Procedure | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [channel, setChannel] = useState("manual");
  const [created, setCreated] = useState<Created | null>(null);
  const [decisionText, setDecisionText] = useState("");
  const [deliveryDate, setDeliveryDate] = useState("");
  const [deliveryConfirmed, setDeliveryConfirmed] = useState(false);
  const [analysis, setAnalysis] = useState<string>("");
  const [tplName, setTplName] = useState("");
  const [tplBody, setTplBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string, q = "") => {
    const data = await fetchJson<{ procedures: Procedure[]; templates: OwnTemplate[] }>(
      `/api/cases/templates?organizationId=${orgId}&q=${encodeURIComponent(q)}`,
    );
    setProcedures(data.procedures);
    setTemplates(data.templates);
  }, []);

  useEffect(() => {
    fetchJson<{ organizations: Organization[] }>("/api/organizations")
      .then(async (result) => {
        setOrganizations(result.organizations);
        const personal = result.organizations.find((o) => o.kind === "personal")
          ?? result.organizations[0];
        if (personal) {
          setOrganizationId(personal.id);
          setValues((v) => ({ ...v, senderName: personal.legalName }));
          await load(personal.id);
        }
      })
      .catch((e: Error) => setError(e.message));
  }, [load]);

  async function act(body: Record<string, unknown>) {
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await fetchJson<Created & { analysis?: Record<string, unknown> }>(
        "/api/cases/templates",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ organizationId, ...body }),
        },
      );
      await load(organizationId, query);
      return result;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally { setBusy(false); }
  }

  return (
    <main id="main">
      <h1>{ph("Szablony spraw i pism")}</h1>
      <p>
        {ph("Wybierz sprawę prostym językiem. SALDO ustali instytucję, podstawę prawną, termin i przygotuje pismo. Pismo nie jest poradą prawną ani reprezentacją.")}
      </p>
      <p><Link href="/cases">{ph("Moje sprawy")}</Link>{" · "}<Link href="/mailbox">{ph("Skrzynka korespondencji")}</Link></p>
      {error ? <p role="alert">{error}</p> : null}
      {notice ? <p role="status">{notice}</p> : null}

      <label>
        {ph("Organizacja")}
        <select value={organizationId} onChange={(e) => { setOrganizationId(e.target.value); void load(e.target.value, query); }}>
          {organizations.map((o) => <option key={o.id} value={o.id}>{o.legalName}</option>)}
        </select>
      </label>

      <section aria-label={ph("Katalog procedur")}>
        <h2>{ph("Katalog procedur")}</h2>
        <label>
          {ph("Opisz problem własnymi słowami")}
          <input value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder={ph("np. wadliwy towar, kaucja, decyzja urzędu")} />
        </label>
        <button type="button" disabled={busy || !organizationId}
          onClick={() => void load(organizationId, query).catch((e: Error) => setError(e.message))}>
          {ph("Szukaj procedury")}
        </button>
        <ul>
          {procedures.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => { setSelected(p); setCreated(null); }}>
                {p.titlePl}
              </button>
              {" — "}{p.plainPl}
              <br /><small>{p.institutionPl} · {p.legalBasisPl}</small>
              {p.deadline ? <><br /><small>{p.deadline.labelPl}</small></> : null}
            </li>
          ))}
        </ul>
      </section>

      {selected ? (
        <section aria-label={ph("Kreator sprawy")}>
          <h2>{selected.titlePl}</h2>
          <p>{selected.plainPl}</p>
          <p><strong>{ph("Instytucja:")}</strong> {selected.institutionPl}</p>
          <p><strong>{ph("Podstawa prawna:")}</strong> {selected.legalBasisPl}</p>
          <p><strong>{ph("Źródło:")}</strong> {selected.sourcePl} ({selected.verifiedAt})</p>
          <p><strong>{ph("Opłata:")}</strong> {selected.feePl}</p>
          <p><strong>{ph("Kanał oficjalny:")}</strong> {selected.channelPl}</p>
          {selected.documentsPl.length ? (
            <>
              <h3>{ph("Załączniki — checklista")}</h3>
              <ul>{selected.documentsPl.map((d) => <li key={d}>{d}</li>)}</ul>
            </>
          ) : null}
          {selected.fields.map((f) => (
            <label key={f.key}>
              {f.labelPl}{f.required ? " *" : ""}
              {f.type === "textarea" ? (
                <textarea value={values[f.key] ?? ""}
                  onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
              ) : (
                <input type={f.type === "date" ? "date" : "text"} value={values[f.key] ?? ""}
                  onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
              )}
            </label>
          ))}
          <label>
            {ph("Kanał wysyłki szkicu")}
            <select value={channel} onChange={(e) => setChannel(e.target.value)}>
              <option value="manual">{ph("Ręcznie z dowodem nadania")}</option>
              <option value="email">{ph("E-mail (SMTP)")}</option>
              <option value="e-delivery">{ph("e-Doręczenia (wymaga umowy — szkic przygotowany)")}</option>
              <option value="post">{ph("Poczta (wymaga umowy — szkic przygotowany)")}</option>
            </select>
          </label>
          <button type="button" disabled={busy}
            onClick={async () => {
              const result = await act({ action: "create-case", procedureId: selected.id, data: values, channel });
              if (result) { setCreated(result); setNotice(ph("Sprawa utworzona wraz ze szkicem pisma w skrzynce.")); }
            }}>
            {ph("Utwórz sprawę i przygotuj pismo")}
          </button>
        </section>
      ) : null}

      {created ? (
        <section aria-label={ph("Podgląd pisma")}>
          <h2>{ph("Podgląd pisma")} — {created.case.number}</h2>
          {created.deadline ? (
            <p>{created.deadline.title}: <strong>{created.deadline.due_date}</strong> ({created.deadline.kind})</p>
          ) : null}
          <p>{created.letter.envelopePl}</p>
          <pre>{created.letter.body}</pre>
          <p><small>{created.letter.disclaimerPl}</small></p>
        </section>
      ) : null}

      <section aria-label={ph("Analiza decyzji administracyjnej")}>
        <h2>{ph("Analiza decyzji administracyjnej")}</h2>
        <p>{ph("Wklej treść decyzji. SALDO rozpozna organ, znak i pouczenie; termin będzie ustawowy tylko przy potwierdzonej dacie doręczenia.")}</p>
        <label>
          {ph("Treść decyzji")}
          <textarea value={decisionText} onChange={(e) => setDecisionText(e.target.value)} />
        </label>
        <label>
          {ph("Data doręczenia decyzji")}
          <input type="date" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} />
        </label>
        <label>
          <input type="checkbox" checked={deliveryConfirmed}
            onChange={(e) => setDeliveryConfirmed(e.target.checked)} />
          {ph("Potwierdzam datę doręczenia (termin ustawowy)")}
        </label>
        <button type="button" disabled={busy}
          onClick={async () => {
            const result = await act({
              action: "analyze-decision", text: decisionText,
              deliveryDate: deliveryDate || null, deliveryConfirmed, createCase: true,
            });
            if (result?.analysis) setAnalysis(JSON.stringify(result.analysis, null, 2));
          }}>
          {ph("Analizuj decyzję i utwórz sprawę odwołania")}
        </button>
        {analysis ? <pre>{analysis}</pre> : null}
      </section>

      <section aria-label={ph("Moje szablony pism")}>
        <h2>{ph("Moje szablony pism")}</h2>
        <p>{ph("Używaj zmiennych w podwójnych nawiasach klamrowych, np. {{imie}} i {{kwota}}. Edycja tworzy nową wersję, poprzednia zostaje w historii.")}</p>
        <ul>
          {templates.map((t) => (
            <li key={t.id}>{t.name} (v{t.version}) — {t.variables.join(", ")}</li>
          ))}
        </ul>
        <label>
          {ph("Nazwa szablonu")}
          <input value={tplName} onChange={(e) => setTplName(e.target.value)} />
        </label>
        <label>
          {ph("Treść szablonu")}
          <textarea value={tplBody} onChange={(e) => setTplBody(e.target.value)} />
        </label>
        <button type="button" disabled={busy}
          onClick={async () => {
            const result = await act({ action: "template-save", name: tplName, body: tplBody });
            if (result) setNotice(ph("Szablon zapisany."));
          }}>
          {ph("Zapisz szablon")}
        </button>
      </section>
    </main>
  );
}

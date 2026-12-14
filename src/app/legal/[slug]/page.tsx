import Link from "next/link";
import { notFound } from "next/navigation";
import { languageOf } from "@/domain/i18n";
import {
  LEGAL_DOCUMENTS,
  legalDocumentLocalized,
} from "@/domain/legalDocuments";
import { phraseFor, translatePhrase } from "@/domain/phrase";
import { getPool } from "@/server/db";
import { requestLocale } from "@/server/i18n";

/**
 * Legal document templates — drafts for a lawyer, versioned.
 * English is an informational translation; Polish is binding.
 */
export default async function LegalDocumentPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const locale = await requestLocale(getPool() ?? undefined).catch(
    () => "pl-PL" as const,
  );
  const language = languageOf(locale);
  const doc = legalDocumentLocalized(slug, language);
  if (!doc) notFound();
  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ textDecoration: "none", color: "inherit" }}>
          SALDO
        </Link>
        <nav className="nav-links" aria-label={phraseFor(language, "Dokumenty prawne")}>
          {LEGAL_DOCUMENTS.map((item) => (
            <Link key={item.slug} href={`/legal/${item.slug}`}>
              {translatePhrase(language, item.title)}
            </Link>
          ))}
          <Link href="/settings/privacy">{phraseFor(language, "Prywatność i dane")}</Link>
        </nav>
      </header>
      <h1>{doc.title}</h1>
      <p className="lede">{phraseFor(language, "Wersja: {0}", doc.version)}</p>
      <div className="form-error" role="note">{doc.draftNotice}</div>
      {doc.sections.map((section) => (
        <section key={section.heading} className="panel">
          <h2>{section.heading}</h2>
          {section.body.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </section>
      ))}
    </main>
  );
}

import Link from "next/link";
import { notFound } from "next/navigation";
import { LEGAL_DOCUMENTS, legalDocumentBySlug } from "@/domain/legalDocuments";

/** Legal document templates — drafts for a lawyer, versioned. */
export default async function LegalDocumentPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const doc = legalDocumentBySlug(slug);
  if (!doc) notFound();
  return (
    <main className="shell">
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ textDecoration: "none", color: "inherit" }}>
          SALDO
        </Link>
        <nav className="nav-links" aria-label="Dokumenty prawne">
          {LEGAL_DOCUMENTS.map((item) => (
            <Link key={item.slug} href={`/legal/${item.slug}`}>
              {item.title}
            </Link>
          ))}
          <Link href="/settings/privacy">Prywatność i dane</Link>
        </nav>
      </header>
      <h1>{doc.title}</h1>
      <p className="lede">Wersja: {doc.version}</p>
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

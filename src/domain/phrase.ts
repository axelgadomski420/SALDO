/**
 * Phrase-dictionary i18n (Etap V, full EN coverage).
 *
 * Polish source text is the dictionary key: `plPhrases` in
 * i18n-phrases.ts is the identity map and `enPhrases` is typed as
 * Record<PhraseKey, string>, so a Polish phrase without an English
 * translation is a compile-time error. Templates use {0}, {1}, ...
 * placeholders.
 *
 * - `phraseFor(language, key, ...values)` — explicit language, used by
 *   server-side generation (briefing) and legal pages.
 * - Client UI uses ph(...) from src/app/i18n-client.ts with the UI
 *   dictionary only, so the full generated-content dictionary stays
 *   server-side.
 * - `translatePhrase(language, text)` — pattern-matches already
 *   generated/stored Polish text (agent findings, decision packages,
 *   API errors, labels returned by the API) against dictionary
 *   templates and substitutes the embedded values. User data that does
 *   not match a full template is returned unchanged.
 */
import { languageOf, type Language, type Locale } from "./i18n.ts";
import { enPhrases, plPhrases, type PhraseKey } from "./i18n-phrases.ts";

export type { PhraseKey };

function fill(template: string, values: readonly unknown[]): string {
  return template.replace(/\{(\d+)\}/g, (match, index: string) => {
    const value = values[Number(index)];
    return value === undefined ? match : String(value);
  });
}

export function phraseFor(
  language: Language,
  key: PhraseKey,
  ...values: readonly unknown[]
): string {
  const template = language === "en" ? enPhrases[key] : plPhrases[key];
  return fill(template, values);
}


interface TemplatePattern {
  readonly regex: RegExp;
  readonly en: string;
  readonly literalLength: number;
}

let templatePatterns: TemplatePattern[] | null = null;
const translationCache = new Map<string, string>();

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function patterns(): TemplatePattern[] {
  if (templatePatterns) return templatePatterns;
  const list: TemplatePattern[] = [];
  for (const key of Object.keys(plPhrases) as PhraseKey[]) {
    if (!/\{\d+\}/.test(key)) continue;
    const parts = key.split(/\{(\d+)\}/);
    // parts: [literal, index, literal, index, ..., literal]
    let source = "^";
    let literalLength = 0;
    for (let i = 0; i < parts.length; i += 1) {
      if (i % 2 === 0) {
        source += escapeRegExp(parts[i]);
        literalLength += parts[i].length;
      } else {
        source += "(.+?)";
      }
    }
    source += "$";
    // Placeholder order in the key may differ from capture order only
    // if a template reuses indices out of order; SALDO templates are
    // generated in order, and fill() below maps captures by position.
    if (literalLength >= 8) {
      list.push({ regex: new RegExp(source, "s"), en: enPhrases[key], literalLength });
    }
  }
  list.sort((a, b) => b.literalLength - a.literalLength);
  templatePatterns = list;
  return list;
}

/**
 * Translate already-generated Polish text (exact phrase or template
 * with embedded values). Returns the input unchanged for Polish or
 * when nothing matches — user data is never mangled.
 */
export function translatePhrase(language: Language, text: string): string {
  if (language !== "en" || !text) return text;
  const exact = (enPhrases as Record<string, string>)[text];
  if (exact !== undefined) return exact;
  // No diacritic gate: anchored template patterns also cover Polish
  // without diacritics ("Zaliczka CIT za 2026-11"). Patterns with very
  // short literals are excluded below so user data is not mangled.
  const cached = translationCache.get(text);
  if (cached !== undefined) return cached;
  let result = text;
  for (const pattern of patterns()) {
    const match = pattern.regex.exec(text);
    if (match) {
      // Captured values may themselves be generated Polish (e.g. a
      // backup error detail embedded in an alert template).
      const values = match.slice(1).map((value) => {
        const prefix = value.match(/^[:\s—-]+/)?.[0] ?? "";
        const rest = value.slice(prefix.length);
        return prefix + (rest ? translatePhrase(language, rest) : rest);
      });
      result = fill(pattern.en, values);
      break;
    }
  }
  if (translationCache.size > 5000) translationCache.clear();
  translationCache.set(text, result);
  return result;
}

const SKIP_KEYS = new Set([
  "id", "email", "legalName", "originalFilename", "filename", "url",
  "href", "code", "status", "kind", "type", "currency", "evidenceId",
  "nip", "iban", "maskedIban", "sha256", "token", "locale", "language",
  "timezone", "slug", "role", "severity", "source", "method", "channel",
  "channels", "plan", "planKind", "agentId", "agent_id", "organizationId",
  "organization_id", "userId", "user_id", "documentId", "document_id",
  "invoiceId", "invoice_id", "projectId", "project_id", "createdAt",
  "updatedAt", "created_at", "updated_at", "date", "dueDate", "validFrom",
  "validTo", "periodStart", "periodEnd", "baseCurrency",
]);

function looksLikeData(text: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}/.test(text) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(text) ||
    /^[0-9a-f]{32,}$/i.test(text) ||
    /^\S+@\S+\.\S+$/.test(text) ||
    /^https?:\/\//.test(text)
  );
}

/**
 * Deep-translate an API payload for English users: dictionary phrases
 * and templates in label/message fields, exact phrases elsewhere.
 * Identifiers, statuses, user names and file names are left alone.
 */
export function localizeDeep<T>(value: T, language: Language): T {
  if (language !== "en") return value;
  if (typeof value === "string") {
    return (looksLikeData(value) ? value : translatePhrase(language, value)) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => localizeDeep(item, language)) as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] =
        SKIP_KEYS.has(key) || key.endsWith("Id") || key.endsWith("_id")
          ? item
          : localizeDeep(item, language);
    }
    return out as T;
  }
  return value;
}

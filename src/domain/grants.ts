/**
 * SALDO GRANTS — monitoring of grant calls, competitions and funding
 * programmes (extension of the GRANT agent and the NGO grant module).
 *
 * Honesty rules, enforced in code and tests:
 *  - SALDO never invents a call. A call enters the system from a real
 *    source: manually with a regulation link (existing flow), an
 *    official RSS/API feed configured by the operator, or a fixture in
 *    tests (labelled, non-production only).
 *  - The official portals listed below do NOT publish a verified open
 *    RSS/API channel for calls (checked 2026-12-14), so they are a
 *    directory for manual checking — SALDO does not scrape them and
 *    does not pretend to fetch them automatically.
 *  - Matching is a deterministic score with reasons, never an AI guess.
 *  - A package is "ready" only when every required checklist item is
 *    present; missing items block the ready status.
 *  - Submission happens only through an authorized integration with a
 *    human approval. No such channel exists for grant portals today,
 *    so the honest outcome is a downloadable package (ZIP + manifest)
 *    and the status "do złożenia ręcznie" — never a fake submission.
 */

import { appendDocumentFooter, type DisclosureLanguage } from "./aiDisclosure.ts";

/* ------------------------------ sources ------------------------------ */

export type GrantSourceChannel = "rss" | "api" | "portal";

export interface GrantSource {
  readonly id: string;
  readonly name: string;
  readonly grantor: string;
  readonly channel: GrantSourceChannel;
  /** Present only for rss/api channels SALDO can actually fetch. */
  readonly feedUrl: string | null;
  readonly portalUrl: string;
  readonly notePl: string;
  readonly noteEn: string;
}

/**
 * Built-in source directory. Portal entries carry feedUrl=null on
 * purpose: as of 2026-12-14 none of these portals publishes a verified
 * official RSS/API feed of open calls, so automatic fetching is not
 * claimed. Operators may add real RSS feeds via SALDO_GRANT_FEEDS.
 */
export const GRANT_SOURCES: readonly GrantSource[] = [
  {
    id: "fundusze-europejskie",
    name: "Portal Funduszy Europejskich — Wyszukiwarka Dotacji",
    grantor: "Ministerstwo Funduszy i Polityki Regionalnej",
    channel: "portal",
    feedUrl: null,
    portalUrl: "https://www.funduszeeuropejskie.gov.pl",
    notePl: "Brak zweryfikowanego oficjalnego kanału RSS/API naborów (stan 2026-12-14) — sprawdzaj ręcznie w wyszukiwarce i dodawaj nabory z linkiem do regulaminu.",
    noteEn: "No verified official RSS/API channel for calls (as of 2026-12-14) — check the search portal manually and add calls with a regulation link.",
  },
  {
    id: "niw-crso",
    name: "NIW-CRSO — konkursy i programy rządowe dla NGO",
    grantor: "Narodowy Instytut Wolności — CRSO",
    channel: "portal",
    feedUrl: null,
    portalUrl: "https://niw.gov.pl",
    notePl: "Konkursy (m.in. NOWEFIO, PROO, Fundusz Młodzieżowy) ogłaszane na portalu; wnioski składa się w Systemie Obsługi Dotacji grantodawcy. Brak oficjalnego feeda RSS naborów.",
    noteEn: "Competitions (NOWEFIO, PROO, Youth Fund) are announced on the portal; applications go through the grantor's grant system. No official RSS feed of calls.",
  },
  {
    id: "gov-pl",
    name: "gov.pl — konkursy ministerialne i programy rządowe",
    grantor: "Ministerstwa i urzędy centralne (gov.pl)",
    channel: "portal",
    feedUrl: null,
    portalUrl: "https://www.gov.pl",
    notePl: "Otwarte konkursy ofert ogłaszane w BIP i na stronach ministerstw; kanał RSS zależy od urzędu — operator może dodać zweryfikowany feed urzędu w SALDO_GRANT_FEEDS.",
    noteEn: "Open competitions are announced in the Public Information Bulletin and ministry pages; RSS depends on the office — the operator may add a verified office feed via SALDO_GRANT_FEEDS.",
  },
  {
    id: "parp",
    name: "PARP — dotacje dla firm",
    grantor: "Polska Agencja Rozwoju Przedsiębiorczości",
    channel: "portal",
    feedUrl: null,
    portalUrl: "https://www.parp.gov.pl",
    notePl: "Harmonogram naborów dla MŚP na portalu PARP; wnioski w systemie LSI grantodawcy. Brak zweryfikowanego feeda RSS naborów.",
    noteEn: "Call schedule for SMEs on the PARP portal; applications in the grantor's LSI system. No verified RSS feed of calls.",
  },
  {
    id: "ncbr",
    name: "NCBR — konkursy B+R",
    grantor: "Narodowe Centrum Badań i Rozwoju",
    channel: "portal",
    feedUrl: null,
    portalUrl: "https://www.gov.pl/web/ncbr",
    notePl: "Konkursy badawczo-rozwojowe ogłaszane na portalu NCBR; wnioski w systemie grantodawcy.",
    noteEn: "R&D competitions announced on the NCBR portal; applications in the grantor's system.",
  },
  {
    id: "samorzad-bip",
    name: "Konkursy samorządowe (BIP gminy/powiatu/województwa)",
    grantor: "Jednostki samorządu terytorialnego",
    channel: "portal",
    feedUrl: null,
    portalUrl: "https://www.gov.pl",
    notePl: "Otwarte konkursy ofert JST publikowane w BIP właściwego urzędu; SALDO nie agreguje BIP-ów automatycznie — dodaj nabór ręcznie z linkiem do ogłoszenia.",
    noteEn: "Local-government open competitions are published in each office's bulletin; SALDO does not aggregate them automatically — add a call manually with the announcement link.",
  },
];

/** Operator-configured RSS feeds (SALDO_GRANT_FEEDS, JSON array). */
export function parseCustomGrantFeeds(
  raw: string | undefined,
): readonly GrantSource[] {
  if (!raw?.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: GrantSource[] = [];
    for (const item of parsed) {
      if (typeof item !== "object" || item === null) continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === "string" ? rec.id.trim() : "";
      const name = typeof rec.name === "string" ? rec.name.trim() : "";
      const feedUrl = typeof rec.feedUrl === "string" ? rec.feedUrl.trim() : "";
      if (!id || !name || !feedUrl.startsWith("https://")) continue;
      out.push({
        id: `custom-${id}`,
        name,
        grantor: typeof rec.grantor === "string" ? rec.grantor : name,
        channel: "rss",
        feedUrl,
        portalUrl: feedUrl,
        notePl: "Feed RSS skonfigurowany przez operatora SALDO.",
        noteEn: "RSS feed configured by the SALDO operator.",
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function allGrantSources(
  customFeedsRaw: string | undefined,
): readonly GrantSource[] {
  return [...GRANT_SOURCES, ...parseCustomGrantFeeds(customFeedsRaw)];
}

/* --------------------------- RSS parsing ----------------------------- */

export interface RssCallCandidate {
  readonly title: string;
  readonly link: string;
  readonly publishedAt: string | null;
  readonly description: string;
}

function decodeEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tagValue(block: string, tag: string): string {
  const match = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  return match ? decodeEntities(match[1]) : "";
}

/**
 * Minimal RSS 2.0 / Atom parser for official feeds. It extracts call
 * candidates only — a candidate becomes a monitored call after a human
 * completes the deadline and eligibility data from the regulation.
 * SALDO never guesses a deadline from a feed description.
 */
export function parseFeedItems(xml: string): readonly RssCallCandidate[] {
  const items: RssCallCandidate[] = [];
  const itemBlocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? [];
  for (const block of itemBlocks) {
    const title = tagValue(block, "title");
    const link = tagValue(block, "link");
    if (!title || !link.startsWith("http")) continue;
    const pub = tagValue(block, "pubDate") || tagValue(block, "dc:date");
    const parsed = pub ? new Date(pub) : null;
    items.push({
      title,
      link,
      publishedAt: parsed && !Number.isNaN(parsed.getTime())
        ? parsed.toISOString().slice(0, 10)
        : null,
      description: tagValue(block, "description").slice(0, 500),
    });
  }
  if (items.length === 0) {
    const entries = xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) ?? [];
    for (const block of entries) {
      const title = tagValue(block, "title");
      const linkMatch = block.match(/<link[^>]*href="([^"]+)"/i);
      const link = linkMatch ? linkMatch[1] : "";
      if (!title || !link.startsWith("http")) continue;
      const updated = tagValue(block, "updated") || tagValue(block, "published");
      const parsed = updated ? new Date(updated) : null;
      items.push({
        title,
        link,
        publishedAt: parsed && !Number.isNaN(parsed.getTime())
          ? parsed.toISOString().slice(0, 10)
          : null,
        description: tagValue(block, "summary").slice(0, 500),
      });
    }
  }
  return items;
}

/* ----------------------------- matching ------------------------------ */

export type GrantTargetGroup =
  | "any"
  | "ngo"
  | "ngo_foundation"
  | "ngo_association"
  | "jdg"
  | "company"
  | "private";

export interface GrantCallProfile {
  readonly targetGroups: readonly GrantTargetGroup[];
  /** Empty = nationwide. */
  readonly regions: readonly string[];
  /** Empty = any industry/topic. */
  readonly industries: readonly string[];
  readonly maxAmountMinor: number | null;
  readonly deadline: string;
  readonly deadlineType: "official" | "statutory" | "contractual" | "internal";
}

export interface OrgGrantProfile {
  readonly profile: "PRIVATE" | "JDG" | "COMPANY" | "FOUNDATION";
  readonly ngoSubtype:
    | "foundation"
    | "family_foundation"
    | "association_registered"
    | "association_ordinary"
    | null;
  readonly region: string | null;
  readonly industries: readonly string[];
}

export function orgTargetGroups(org: OrgGrantProfile): readonly GrantTargetGroup[] {
  switch (org.profile) {
    case "PRIVATE":
      return ["private"];
    case "JDG":
      return ["jdg"];
    case "COMPANY":
      return ["company"];
    case "FOUNDATION": {
      const groups: GrantTargetGroup[] = ["ngo"];
      if (org.ngoSubtype === "association_registered" || org.ngoSubtype === "association_ordinary") {
        groups.push("ngo_association");
      } else {
        groups.push("ngo_foundation");
      }
      return groups;
    }
  }
}

export interface GrantMatchReason {
  readonly code: string;
  readonly textPl: string;
  readonly points: number;
}

export interface GrantMatch {
  readonly score: number;
  readonly eligible: boolean;
  readonly reasons: readonly GrantMatchReason[];
  readonly daysToDeadline: number;
  /** Alert when an eligible, well-matching call is about to close. */
  readonly alert: boolean;
}

export function scoreGrantMatch(
  org: OrgGrantProfile,
  call: GrantCallProfile,
  today: string,
): GrantMatch {
  const reasons: GrantMatchReason[] = [];
  const days = Math.round(
    (Date.parse(call.deadline) - Date.parse(today)) / 86_400_000,
  );
  if (Number.isNaN(days) || days < 0) {
    return {
      score: 0,
      eligible: false,
      reasons: [{ code: "deadline-passed", textPl: "Termin naboru minął.", points: 0 }],
      daysToDeadline: days,
      alert: false,
    };
  }
  let score = 0;
  let eligible = true;
  const groups = orgTargetGroups(org);
  if (call.targetGroups.length === 0 || call.targetGroups.includes("any")) {
    score += 40;
    reasons.push({ code: "group-open", textPl: "Nabór otwarty dla wszystkich podmiotów.", points: 40 });
  } else if (call.targetGroups.some((g) => groups.includes(g))) {
    score += 40;
    reasons.push({ code: "group-match", textPl: "Profil organizacji należy do grupy docelowej naboru.", points: 40 });
  } else {
    eligible = false;
    reasons.push({ code: "group-mismatch", textPl: "Organizacja nie należy do grupy docelowej naboru.", points: 0 });
  }
  if (call.regions.length === 0) {
    score += 20;
    reasons.push({ code: "region-nationwide", textPl: "Nabór ogólnopolski.", points: 20 });
  } else if (org.region && call.regions.includes(org.region)) {
    score += 20;
    reasons.push({ code: "region-match", textPl: "Region organizacji objęty naborem.", points: 20 });
  } else if (!org.region) {
    score += 5;
    reasons.push({ code: "region-unknown", textPl: "Region organizacji nieustawiony w preferencjach grantowych — dopasowanie regionalne niezweryfikowane.", points: 5 });
  } else {
    eligible = false;
    reasons.push({ code: "region-mismatch", textPl: "Nabór nie obejmuje regionu organizacji.", points: 0 });
  }
  if (call.industries.length === 0) {
    score += 20;
    reasons.push({ code: "industry-open", textPl: "Nabór bez ograniczeń branżowych i tematycznych.", points: 20 });
  } else if (call.industries.some((i) => org.industries.includes(i))) {
    score += 20;
    reasons.push({ code: "industry-match", textPl: "Branża lub temat organizacji zgodna z naborem.", points: 20 });
  } else if (org.industries.length === 0) {
    score += 5;
    reasons.push({ code: "industry-unknown", textPl: "Branże organizacji nieustawione w preferencjach grantowych.", points: 5 });
  } else {
    reasons.push({ code: "industry-mismatch", textPl: "Branża organizacji spoza zakresu naboru.", points: 0 });
  }
  if (days >= 30) {
    score += 10;
    reasons.push({ code: "time-plenty", textPl: "Do terminu zostało co najmniej 30 dni.", points: 10 });
  } else if (days >= 14) {
    score += 6;
    reasons.push({ code: "time-ok", textPl: "Do terminu zostały co najmniej 2 tygodnie.", points: 6 });
  } else {
    score += 2;
    reasons.push({ code: "time-short", textPl: "Mało czasu do terminu — mniej niż 14 dni.", points: 2 });
  }
  if (call.maxAmountMinor !== null) {
    score += 10;
    reasons.push({ code: "budget-known", textPl: "Znana maksymalna kwota dofinansowania z regulaminu.", points: 10 });
  } else {
    score += 5;
    reasons.push({ code: "budget-unknown", textPl: "Kwota dofinansowania niepodana przy naborze — sprawdź regulamin.", points: 5 });
  }
  const capped = Math.min(100, score);
  return {
    score: eligible ? capped : 0,
    eligible,
    reasons,
    daysToDeadline: days,
    alert: eligible && capped >= 50 && days <= 14,
  };
}

/* --------------------------- application ----------------------------- */

export type GrantApplicationStatus =
  | "draft"
  | "ready"
  | "submitted_manual"
  | "submitted_integration";

export interface GrantChecklistItem {
  readonly id: string;
  readonly label: string;
  readonly kind: "form" | "budget" | "document" | "declaration" | "letter";
  readonly required: boolean;
  readonly status: "missing" | "present";
  readonly documentId: string | null;
}

/** Standard package checklist; grantor-specific items are added by the user. */
export function defaultApplicationChecklist(
  org: OrgGrantProfile,
): readonly Omit<GrantChecklistItem, "id" | "status" | "documentId">[] {
  const items: Omit<GrantChecklistItem, "id" | "status" | "documentId">[] = [
    { label: "Formularz wniosku o dofinansowanie (wzór grantodawcy)", kind: "form", required: true },
    { label: "Budżet projektu spójny z księgowością organizacji", kind: "budget", required: true },
    { label: "Oświadczenie o niezaleganiu wobec ZUS i urzędu skarbowego", kind: "declaration", required: true },
    { label: "Pismo przewodnie do wniosku", kind: "letter", required: false },
    { label: "Pełnomocnictwo osoby składającej wniosek (jeśli dotyczy)", kind: "document", required: false },
  ];
  if (org.profile === "FOUNDATION") {
    items.push(
      { label: "Statut organizacji (aktualny)", kind: "document", required: true },
      { label: "Wypis z KRS / ewidencji stowarzyszeń", kind: "document", required: true },
      { label: "Sprawozdanie finansowe i merytoryczne za ostatni rok", kind: "document", required: true },
    );
  }
  if (org.profile === "COMPANY") {
    items.push(
      { label: "Wypis z KRS spółki", kind: "document", required: true },
      { label: "Sprawozdanie finansowe za ostatni rok obrotowy", kind: "document", required: true },
    );
  }
  if (org.profile === "JDG") {
    items.push({ label: "Wypis z CEIDG", kind: "document", required: true });
  }
  return items;
}

export interface ApplicationCompleteness {
  readonly requiredTotal: number;
  readonly requiredPresent: number;
  readonly percent: number;
  readonly missingRequired: readonly string[];
  readonly ready: boolean;
}

export function applicationCompleteness(
  items: readonly GrantChecklistItem[],
): ApplicationCompleteness {
  const required = items.filter((i) => i.required);
  const present = required.filter((i) => i.status === "present");
  const missing = required.filter((i) => i.status !== "present");
  return {
    requiredTotal: required.length,
    requiredPresent: present.length,
    percent: required.length === 0
      ? 100
      : Math.round((present.length / required.length) * 100),
    missingRequired: missing.map((i) => i.label),
    ready: missing.length === 0,
  };
}

/**
 * Submission channel honesty: no grant portal offers SALDO an
 * authorized submission integration today, so every package resolves
 * to the manual route with the official channel named by the call's
 * regulation link. A future authorized integration flips this in one
 * place — and only with a human approval recorded in PCAFE.
 */
export function submissionChannel(): {
  readonly mode: "manual";
  readonly reasonPl: string;
} {
  return {
    mode: "manual",
    reasonPl:
      "Brak autoryzowanej integracji wysyłkowej z portalem grantodawcy — pakiet składasz oficjalną drogą wskazaną w regulaminie naboru (system grantodawcy albo BIP). SALDO nie udaje wysyłki.",
  };
}

/** Cover letter generated from the organization profile and the call. */
export function buildCoverLetter(input: {
  readonly organizationName: string;
  readonly callTitle: string;
  readonly grantor: string;
  readonly requestedMinor: number | null;
  readonly language: DisclosureLanguage;
  readonly aiAssisted: boolean;
}): string {
  const amount = input.requestedMinor !== null
    ? `${(input.requestedMinor / 100).toFixed(2)} zł`
    : "—";
  const body = input.language === "en"
    ? [
        `Cover letter — application for funding`,
        ``,
        `Applicant: ${input.organizationName}`,
        `Call: ${input.callTitle}`,
        `Grantor: ${input.grantor}`,
        `Requested amount: ${amount}`,
        ``,
        `We submit the application package prepared in SALDO. The checklist in the package manifest lists every enclosed document with its evidence. Data comes from the organization profile and SALDO registers; verify the package against the call regulation before submitting.`,
      ].join("\n")
    : [
        `Pismo przewodnie — wniosek o dofinansowanie`,
        ``,
        `Wnioskodawca: ${input.organizationName}`,
        `Nabór: ${input.callTitle}`,
        `Grantodawca: ${input.grantor}`,
        `Wnioskowana kwota: ${amount}`,
        ``,
        `Składamy komplet wniosku przygotowany w SALDO. Lista kontrolna w manifeście pakietu wymienia każdy załączony dokument wraz z dowodem. Dane pochodzą z profilu organizacji i rejestrów SALDO; przed złożeniem zweryfikuj komplet względem regulaminu naboru.`,
      ].join("\n");
  return appendDocumentFooter(body, input.language, { aiAssisted: input.aiAssisted });
}

export const VOIVODESHIPS: readonly string[] = [
  "dolnośląskie", "kujawsko-pomorskie", "lubelskie", "lubuskie",
  "łódzkie", "małopolskie", "mazowieckie", "opolskie", "podkarpackie",
  "podlaskie", "pomorskie", "śląskie", "świętokrzyskie",
  "warmińsko-mazurskie", "wielkopolskie", "zachodniopomorskie",
];

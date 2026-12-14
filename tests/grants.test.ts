import assert from "node:assert/strict";
import { test } from "node:test";

import {
  allGrantSources,
  applicationCompleteness,
  buildCoverLetter,
  defaultApplicationChecklist,
  orgTargetGroups,
  parseCustomGrantFeeds,
  parseFeedItems,
  scoreGrantMatch,
  submissionChannel,
  type GrantChecklistItem,
  type OrgGrantProfile,
} from "../src/domain/grants.ts";

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>Feed</title>
<item><title>Konkurs NOWEFIO 2027</title><link>https://niw.gov.pl/konkurs</link>
<pubDate>Mon, 14 Dec 2026 10:00:00 GMT</pubDate>
<description>Nabór wniosków dla organizacji pozarządowych.</description></item>
<item><title>Bez linku</title><description>x</description></item>
</channel></rss>`;

const ATOM = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<entry><title>Program regionalny</title><link href="https://example.gov.pl/nabor"/>
<updated>2026-12-10T08:00:00Z</updated><summary>Opis naboru.</summary></entry>
</feed>`;

test("grants: RSS and Atom feeds parse into candidates, junk is dropped", () => {
  const rss = parseFeedItems(RSS);
  assert.equal(rss.length, 1);
  assert.equal(rss[0].title, "Konkurs NOWEFIO 2027");
  assert.equal(rss[0].publishedAt, "2026-12-14");
  const atom = parseFeedItems(ATOM);
  assert.equal(atom.length, 1);
  assert.equal(atom[0].link, "https://example.gov.pl/nabor");
  assert.deepEqual(parseFeedItems("not xml at all"), []);
});

test("grants: built-in sources are portals without fake feeds; custom feeds validated", () => {
  const sources = allGrantSources(undefined);
  assert.ok(sources.length >= 6);
  for (const source of sources) {
    assert.equal(source.channel, "portal");
    assert.equal(source.feedUrl, null, "portal must not claim a feed");
  }
  const custom = parseCustomGrantFeeds(JSON.stringify([
    { id: "bip-x", name: "BIP X RSS", feedUrl: "https://bip.example.pl/rss" },
    { id: "bad", name: "Bad", feedUrl: "http://insecure.example.pl/rss" },
    { id: "junk" },
  ]));
  assert.equal(custom.length, 1);
  assert.equal(custom[0].channel, "rss");
  assert.deepEqual(parseCustomGrantFeeds("not json"), []);
});

const foundation: OrgGrantProfile = {
  profile: "FOUNDATION", ngoSubtype: "foundation", region: "mazowieckie",
  industries: ["edukacja"],
};
const company: OrgGrantProfile = {
  profile: "COMPANY", ngoSubtype: null, region: "śląskie", industries: ["it"],
};

test("grants: org target groups follow profile and NGO subtype", () => {
  assert.deepEqual(orgTargetGroups(foundation), ["ngo", "ngo_foundation"]);
  assert.deepEqual(
    orgTargetGroups({ ...foundation, ngoSubtype: "association_registered" }),
    ["ngo", "ngo_association"],
  );
  assert.deepEqual(orgTargetGroups(company), ["company"]);
});

test("grants: matching scores with reasons; ineligible groups and regions score 0", () => {
  const perfect = scoreGrantMatch(foundation, {
    targetGroups: ["ngo"], regions: ["mazowieckie"], industries: ["edukacja"],
    maxAmountMinor: 10_000_000, deadline: "2027-03-01", deadlineType: "official",
  }, "2026-12-14");
  assert.equal(perfect.eligible, true);
  assert.equal(perfect.score, 100);
  assert.ok(perfect.reasons.length >= 5);

  const wrongGroup = scoreGrantMatch(foundation, {
    targetGroups: ["company"], regions: [], industries: [],
    maxAmountMinor: null, deadline: "2027-03-01", deadlineType: "official",
  }, "2026-12-14");
  assert.equal(wrongGroup.eligible, false);
  assert.equal(wrongGroup.score, 0);

  const wrongRegion = scoreGrantMatch(company, {
    targetGroups: ["company"], regions: ["mazowieckie"], industries: [],
    maxAmountMinor: null, deadline: "2027-03-01", deadlineType: "official",
  }, "2026-12-14");
  assert.equal(wrongRegion.eligible, false);

  const past = scoreGrantMatch(company, {
    targetGroups: ["any"], regions: [], industries: [],
    maxAmountMinor: null, deadline: "2026-01-01", deadlineType: "official",
  }, "2026-12-14");
  assert.equal(past.eligible, false);
  assert.equal(past.reasons[0].code, "deadline-passed");
});

test("grants: deadline alert fires for a well-matching call closing within 14 days", () => {
  const soon = scoreGrantMatch(foundation, {
    targetGroups: ["ngo_foundation"], regions: [], industries: [],
    maxAmountMinor: 500_000, deadline: "2026-12-24", deadlineType: "official",
  }, "2026-12-14");
  assert.equal(soon.alert, true);
  assert.equal(soon.daysToDeadline, 10);
  const far = scoreGrantMatch(foundation, {
    targetGroups: ["ngo_foundation"], regions: [], industries: [],
    maxAmountMinor: 500_000, deadline: "2027-06-01", deadlineType: "official",
  }, "2026-12-14");
  assert.equal(far.alert, false);
});

test("grants: checklist depends on profile; completeness blocks readiness", () => {
  const foundationLabels = defaultApplicationChecklist(foundation).map((i) => i.label);
  assert.ok(foundationLabels.some((l) => l.includes("KRS")));
  assert.ok(foundationLabels.some((l) => l.includes("Statut")));
  const jdgLabels = defaultApplicationChecklist({
    profile: "JDG", ngoSubtype: null, region: null, industries: [],
  }).map((i) => i.label);
  assert.ok(jdgLabels.some((l) => l.includes("CEIDG")));
  assert.ok(!jdgLabels.some((l) => l.includes("Statut")));

  const items: GrantChecklistItem[] = defaultApplicationChecklist(foundation)
    .map((item, idx) => ({
      ...item, id: String(idx), status: "missing" as const, documentId: null,
    }));
  const blocked = applicationCompleteness(items);
  assert.equal(blocked.ready, false);
  assert.ok(blocked.missingRequired.length > 0);
  assert.equal(blocked.percent, 0);
  const complete = applicationCompleteness(
    items.map((i) => ({ ...i, status: "present" as const })),
  );
  assert.equal(complete.ready, true);
  assert.equal(complete.percent, 100);
});

test("grants: cover letter carries the AI footer only when AI-assisted", () => {
  const assisted = buildCoverLetter({
    organizationName: "Fundacja Testowa", callTitle: "Konkurs X",
    grantor: "NIW", requestedMinor: 123_00, language: "pl", aiAssisted: true,
  });
  assert.ok(assisted.includes("przy wsparciu AI"));
  assert.ok(assisted.includes("niezweryfikowana"));
  const plain = buildCoverLetter({
    organizationName: "Fundacja Testowa", callTitle: "Konkurs X",
    grantor: "NIW", requestedMinor: null, language: "pl", aiAssisted: false,
  });
  assert.ok(!plain.includes("przy wsparciu AI"));
  assert.ok(plain.includes("reguł deterministycznych"));
});

test("grants: submission channel is honestly manual", () => {
  const channel = submissionChannel();
  assert.equal(channel.mode, "manual");
  assert.ok(channel.reasonPl.includes("nie udaje wysyłki") || channel.reasonPl.includes("nie udaje"));
});

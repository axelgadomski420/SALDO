#!/usr/bin/env node
/**
 * E0 — pomiary-bramka magazynu treści (plan MAGAZYN-w-SALDO, etap E0).
 *
 * Mierzy na próbce dokumentów, czy magazyn kawałków ma sens liczbowy:
 *   - współczynnik kompresji zstd ze słownikiem korpusowym (bramka ≥ 2,5×),
 *   - stopień deduplikacji wewnątrz organizacji (bramka ≥ 20%),
 *   - koszt wersji-delta (nowe kawałki / cała wersja),
 * dla dwóch metod cięcia: FastCDC (gołe) i cięcie po sekcjach konwertera.
 *
 * Korpus:
 *   M — prawdziwe treści kanoniczne z analizy konwertera
 *       (~/workspace/konwerter/wyniki/*.md + wyciąg CSV);
 *   F — 30 faktur XML jednego wystawcy, SYNTETYCZNE (generator
 *       deterministyczny poniżej; oznaczane jako syntetyczne w raporcie —
 *       symulują profil „wiele podobnych dokumentów jednej organizacji",
 *       którego prawdziwy korpus właściciela jeszcze nie zawiera);
 *   U — 6 „umów" z jednego szablonu: instrukcja SALDO + edycje danych
 *       klienta (daty, załącznik personalny), SYMULOWANE na prawdziwym
 *       dokumencie bazowym.
 *
 * Użycie: node scripts/doc-store-e0.mjs [--json /tmp/e0.json]
 * Słownik zstd trenuje CLI `zstd --train` na próbce korpusu.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import {
  chunkBySections,
  chunkFastCdc,
  sha256Hex,
} from "../src/domain/docStore.ts";

const enc = new TextEncoder();
const KONWERTER = "/home/hatch/workspace/konwerter/wyniki";

/* ---------------- korpus ---------------- */

function loadMixed() {
  const names = [
    "kc-tj-2026.md",
    "DU-1997-553.md",
    "SALDO-Instrukcja-uzytkowania.md",
    "WORKFLOW-CORE-audyt.md",
    "WORKFLOW-CORE-audyt-fixture.md",
    "sample_statement.csv",
  ];
  return names.map((name) => ({
    name,
    text: readFileSync(path.join(KONWERTER, name), "utf8"),
  }));
}

function invoiceXml(i) {
  const buyers = [
    ["ACME Sp. z o.o.", "5261040828", "Warszawa, ul. Polna 3"],
    ["Beta Handel S.A.", "7792431021", "Poznań, ul. Rynkowa 8"],
    ["Celina Kowalska JDG", "9451029384", "Kraków, ul. Długa 15"],
    ["Delta-Bud Sp. z o.o.", "6760012983", "Gdańsk, ul. Portowa 21"],
    ["Ewa Nowak", "8127364550", "Lublin, ul. Lipowa 2"],
  ];
  const items = [
    ["Usługa księgowa — abonament miesięczny", "1", "szt.", "499.00"],
    ["Konsultacja podatkowa", "2", "godz.", "250.00"],
    ["Sporządzenie deklaracji VAT", "1", "szt.", "180.00"],
    ["Korekta deklaracji", "1", "szt.", "120.00"],
    ["Reprezentacja przed organem", "1", "szt.", "800.00"],
    ["Analiza finansowa kwartału", "1", "szt.", "650.00"],
    ["Wdrożenie obiegu dokumentów", "1", "szt.", "1200.00"],
    ["Szkolenie zespołu", "3", "godz.", "300.00"],
  ];
  const [buyer, nip, addr] = buyers[i % buyers.length];
  const lines = [];
  const count = 1 + (i % 4);
  let net = 0;
  for (let j = 0; j < count; j += 1) {
    const [name, qty, unit, price] = items[(i + j * 2) % items.length];
    const value = Number(qty) * Number(price);
    net += value;
    lines.push(
      `    <Pozycja><Nr>1</Nr><Nazwa>${name}</Nazwa><Ilosc>${qty}</Ilosc>` +
        `<Jednostka>${unit}</Jednostka><Cena>${price}</Cena><Wartosc>${value.toFixed(2)}</Wartosc></Pozycja>`,
    );
  }
  const vat = (net * 0.23).toFixed(2);
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n<Faktura>\n  <Naglowek>` +
    `<Numer>FV/${2026}/${String(i + 1).padStart(3, "0")}</Numer>` +
    `<DataWystawienia>2026-${String(1 + (i % 12)).padStart(2, "0")}-${String(1 + (i % 27)).padStart(2, "0")}</DataWystawienia></Naglowek>\n` +
    `  <Sprzedawca><Nazwa>SALDO Biuro Rachunkowe</Nazwa><NIP>5250001123</NIP>` +
    `<Adres>Warszawa, ul. Finansowa 10</Adres></Sprzedawca>\n` +
    `  <Nabywca><Nazwa>${buyer}</Nazwa><NIP>${nip}</NIP><Adres>${addr}</Adres></Nabywca>\n` +
    `  <Pozycje>\n${lines.join("\n")}\n  </Pozycje>\n` +
    `  <Podsumowanie><Netto>${net.toFixed(2)}</Netto><VAT>${vat}</VAT>` +
    `<Brutto>${(net + Number(vat)).toFixed(2)}</Brutto></Podsumowanie>\n</Faktura>\n`
  );
}

function loadInvoices() {
  return Array.from({ length: 30 }, (_, i) => ({
    name: `faktura-${String(i + 1).padStart(2, "0")}.xml`,
    text: invoiceXml(i),
  }));
}

/**
 * Faktury kosztowe cykliczne: ten sam dostawca → ta sama organizacja,
 * te same pozycje abonamentowe; zmieniają się tylko numer, okres i kwoty
 * o kilka procent. To jest dominujący profil dokumentów JDG/COMPANY
 * z planu (rozdz. 1.3: „faktury kosztowe cykliczne — najwyższy wskaźnik
 * powtarzalności treści na dokument").
 */
function cyclicInvoiceXml(i) {
  const month = String(1 + (i % 12)).padStart(2, "0");
  const year = 2025 + Math.floor(i / 12);
  const jitter = 1 + ((i * 37) % 11) / 100; // kwoty ±0–10%
  const items = [
    ["Abonament telefoniczny — plan firmowy", "1", "szt.", 89.0],
    ["Internet światłowodowy 600 Mb/s", "1", "szt.", 119.0],
    ["Dodatkowa karta SIM", "2", "szt.", 25.0],
    ["Opłata za urządzenie (rata 12/24)", "1", "szt.", 45.0],
  ];
  let net = 0;
  const lines = items.map(([name, qty, unit, price]) => {
    const value = Number(qty) * price * jitter;
    net += value;
    return (
      `    <Pozycja><Nazwa>${name}</Nazwa><Ilosc>${qty}</Ilosc>` +
      `<Jednostka>${unit}</Jednostka><Cena>${price.toFixed(2)}</Cena>` +
      `<Wartosc>${value.toFixed(2)}</Wartosc></Pozycja>`
    );
  });
  const vat = (net * 0.23).toFixed(2);
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n<Faktura>\n  <Naglowek>` +
    `<Numer>FV/${year}/${month}/${1000 + i}</Numer>` +
    `<DataWystawienia>${year}-${month}-05</DataWystawienia>` +
    `<OkresRozliczeniowy>${year}-${month}</OkresRozliczeniowy></Naglowek>\n` +
    `  <Sprzedawca><Nazwa>Telekom Przykład S.A.</Nazwa><NIP>9512345678</NIP>` +
    `<Adres>Warszawa, ul. Łączności 44</Adres></Sprzedawca>\n` +
    `  <Nabywca><Nazwa>Przykładowa Sp. z o.o.</Nazwa><NIP>5250001123</NIP>` +
    `<Adres>Warszawa, ul. Finansowa 10</Adres></Nabywca>\n` +
    `  <Pozycje>\n${lines.join("\n")}\n  </Pozycje>\n` +
    `  <Podsumowanie><Netto>${net.toFixed(2)}</Netto><VAT>${vat}</VAT>` +
    `<Brutto>${(net + Number(vat)).toFixed(2)}</Brutto></Podsumowanie>\n</Faktura>\n`
  );
}

function loadCyclicInvoices() {
  return Array.from({ length: 30 }, (_, i) => ({
    name: `faktura-cykliczna-${String(i + 1).padStart(2, "0")}.xml`,
    text: cyclicInvoiceXml(i),
  }));
}

function loadContracts(base) {
  const docs = [{ name: "umowa-szablon.md", text: base }];
  for (let i = 1; i <= 5; i += 1) {
    let text = base.replace(/\d{4}-\d{2}-\d{2}/g, (m, off) =>
      off % 3 === 0 ? `2026-0${1 + i}-15` : m,
    );
    text = text.replace(
      /^#\s+.*$/m,
      `# Umowa o świadczenie usług nr U/2026/${i} — załącznik klienta ${i}`,
    );
    const marker = text.indexOf("\n## ");
    text =
      text.slice(0, marker) +
      `\n\nZałącznik nr ${i}: dane klienta ${i}, termin płatności ${7 + i * 3} dni, ` +
      `wynagrodzenie ${900 + i * 150} zł miesięcznie.\n` +
      text.slice(marker);
    docs.push({ name: `umowa-klient-${i}.md`, text });
  }
  return docs;
}

/* ---------------- pomiary ---------------- */

function chunkDoc(doc, method) {
  const bytes = enc.encode(doc.text);
  if (method === "fastcdc") return chunkFastCdc(bytes);
  return chunkBySections(doc.text).map((section) => section.bytes);
}

function measureCorpus(docs, method) {
  let totalBytes = 0;
  let chunkCount = 0;
  let tinyChunks = 0;
  const unique = new Map(); // hash -> size
  for (const doc of docs) {
    for (const chunk of chunkDoc(doc, method)) {
      totalBytes += chunk.length;
      chunkCount += 1;
      if (chunk.length < 512) tinyChunks += 1;
      const hash = sha256Hex(chunk);
      if (!unique.has(hash)) unique.set(hash, chunk.length);
    }
  }
  const uniqueBytes = [...unique.values()].reduce((a, b) => a + b, 0);
  return {
    docs: docs.length,
    totalBytes,
    chunkCount,
    uniqueChunkCount: unique.size,
    uniqueBytes,
    dedupPct: totalBytes === 0 ? 0 : (1 - uniqueBytes / totalBytes) * 100,
    tinyChunkPct: chunkCount === 0 ? 0 : (tinyChunks / chunkCount) * 100,
    avgChunkBytes: chunkCount === 0 ? 0 : totalBytes / chunkCount,
    unique,
  };
}

function trainDictionary(sampleTexts) {
  const dir = mkdtempSync(path.join(tmpdir(), "e0-train-"));
  sampleTexts.forEach((text, i) => {
    writeFileSync(path.join(dir, `sample-${i}.txt`), text.slice(0, 64 * 1024));
  });
  const dictPath = path.join(dir, "dict");
  const files = sampleTexts.map((_, i) => path.join(dir, `sample-${i}.txt`));
  execFileSync("zstd", ["--train", ...files, "-o", dictPath, "--maxdict=112640", "-q"]);
  return readFileSync(dictPath);
}

function compressUnique(uniqueHashes, chunksByHash, dictionary) {
  let raw = 0;
  let withDict = 0;
  let noDict = 0;
  for (const hash of uniqueHashes) {
    const chunk = chunksByHash.get(hash);
    raw += chunk.length;
    withDict += zstdCompressSync(chunk, { dictionary }).length;
    noDict += zstdCompressSync(chunk).length;
  }
  return {
    rawBytes: raw,
    compressedWithDict: withDict,
    compressedNoDict: noDict,
    ratioWithDict: withDict === 0 ? 0 : raw / withDict,
    ratioNoDict: noDict === 0 ? 0 : raw / noDict,
  };
}

function collectChunks(docs, method) {
  const byHash = new Map();
  for (const doc of docs) {
    for (const chunk of chunkDoc(doc, method)) {
      const hash = sha256Hex(chunk);
      if (!byHash.has(hash)) byHash.set(hash, chunk);
    }
  }
  return byHash;
}

function deltaMeasure(doc, method, mode) {
  const paragraphs = doc.text.split(/\n\n+/);
  let edited;
  if (mode === "rozproszona") {
    // Stres: korekta co 10. akapitu w całym dokumencie + wstawka + usunięcie.
    edited = paragraphs.map((p, i) => {
      if (i % 10 !== 5) return p;
      return p.replace(/\d+/, (d) => String(Number(d) + 7));
    });
    edited.splice(Math.floor(edited.length / 3), 0, "Aneks: strony uzgodniły korektę wynagrodzenia o 5% od następnego okresu rozliczeniowego.");
    edited.splice(Math.floor((edited.length * 2) / 3), 1);
  } else {
    // Lokalna: jeden spójny region ~10% dokumentu przepisany (aneks /
    // korekta jednego rozdziału) — typowa edycja umowy i pisma.
    edited = [...paragraphs];
    const from = Math.floor(edited.length * 0.4);
    const count = Math.max(1, Math.floor(edited.length * 0.1));
    for (let i = from; i < from + count && i < edited.length; i += 1) {
      edited[i] = edited[i].replace(/\d+/g, (d) => String(Number(d) + 7));
    }
    edited.splice(from + count, 0, "Aneks nr 1: strony zmieniają brzmienie powyższych postanowień z dniem podpisania aneksu.");
  }
  const v2 = { name: `${doc.name}#v2`, text: edited.join("\n\n") };
  const setOf = (d) => {
    const map = new Map();
    for (const chunk of chunkDoc(d, method)) map.set(sha256Hex(chunk), chunk.length);
    return map;
  };
  const before = setOf(doc);
  const after = setOf(v2);
  let newBytes = 0;
  let totalV2 = 0;
  for (const [hash, size] of after) {
    totalV2 += size;
    if (!before.has(hash)) newBytes += size;
  }
  return {
    doc: doc.name,
    v1Bytes: [...before.values()].reduce((a, b) => a + b, 0),
    v2Bytes: totalV2,
    newBytes,
    deltaPct: totalV2 === 0 ? 0 : (newBytes / totalV2) * 100,
  };
}

/* ---------------- przebieg ---------------- */

const mixed = loadMixed();
const invoices = loadInvoices();
const cyclic = loadCyclicInvoices();
const contracts = loadContracts(
  mixed.find((d) => d.name === "SALDO-Instrukcja-uzytkowania.md").text,
);
const corpora = [
  { key: "M-mieszany-prawdziwy", docs: mixed },
  { key: "F-faktury-sprzedazowe-syntetyczne", docs: invoices },
  { key: "F2-faktury-cykliczne-syntetyczne", docs: cyclic },
  { key: "U-umowy-szablon-symulowane", docs: contracts },
  { key: "RAZEM-jedna-organizacja", docs: [...mixed, ...invoices, ...cyclic, ...contracts] },
];

const dictionary = trainDictionary([
  ...mixed.map((d) => d.text),
  ...invoices.map((d) => d.text),
  ...cyclic.map((d) => d.text),
  ...contracts.map((d) => d.text),
]);

const results = { dictionaryBytes: dictionary.length, corpora: {}, compression: {}, deltas: {} };
for (const { key, docs } of corpora) {
  results.corpora[key] = {};
  for (const method of ["fastcdc", "sections"]) {
    const m = measureCorpus(docs, method);
    results.corpora[key][method] = {
      docs: m.docs,
      totalBytes: m.totalBytes,
      chunkCount: m.chunkCount,
      uniqueChunkCount: m.uniqueChunkCount,
      uniqueBytes: m.uniqueBytes,
      dedupPct: Number(m.dedupPct.toFixed(1)),
      tinyChunkPct: Number(m.tinyChunkPct.toFixed(1)),
      avgChunkBytes: Math.round(m.avgChunkBytes),
    };
  }
}
// Kompresja: unikalne kawałki całej „organizacji" (korpus RAZEM), per metoda.
{
  const all = corpora.find((c) => c.key.startsWith("RAZEM")).docs;
  for (const method of ["fastcdc", "sections"]) {
    const byHash = collectChunks(all, method);
    results.compression[method] = compressUnique([...byHash.keys()], byHash, dictionary);
  }
}
// Delty: trzy prawdziwe dokumenty bazowe × dwa modele edycji.
{
  const bases = [
    mixed.find((d) => d.name === "kc-tj-2026.md"),
    mixed.find((d) => d.name === "WORKFLOW-CORE-audyt.md"),
    mixed.find((d) => d.name === "SALDO-Instrukcja-uzytkowania.md"),
  ];
  for (const method of ["fastcdc", "sections"]) {
    results.deltas[method] = bases.flatMap((doc) => [
      { ...deltaMeasure(doc, method, "lokalna"), mode: "lokalna" },
      { ...deltaMeasure(doc, method, "rozproszona"), mode: "rozproszona" },
    ]);
  }
}

const fmt = (n) => n.toLocaleString("pl-PL");
console.log(`Słownik zstd: ${fmt(dictionary.length)} B (trenowany na próbce korpusu)\n`);
for (const [key, per] of Object.entries(results.corpora)) {
  console.log(`Korpus ${key}:`);
  for (const [method, m] of Object.entries(per)) {
    console.log(
      `  ${method.padEnd(8)} dok=${m.docs} bajtów=${fmt(m.totalBytes)} kawałków=${fmt(m.chunkCount)} ` +
        `unikalnych=${fmt(m.uniqueChunkCount)} (${fmt(m.uniqueBytes)} B) dedup=${m.dedupPct}% ` +
        `śr.kawałek=${fmt(m.avgChunkBytes)} B drobnych(<512B)=${m.tinyChunkPct}%`,
    );
  }
}
console.log("\nKompresja unikalnych kawałków (korpus RAZEM):");
for (const [method, c] of Object.entries(results.compression)) {
  console.log(
    `  ${method.padEnd(8)} surowe=${fmt(c.rawBytes)} B zstd=${fmt(c.compressedNoDict)} B (${c.ratioNoDict.toFixed(2)}x) ` +
      `zstd+słownik=${fmt(c.compressedWithDict)} B (${c.ratioWithDict.toFixed(2)}x)`,
  );
}
console.log("\nKoszt wersji-delta:");
for (const [method, list] of Object.entries(results.deltas)) {
  for (const d of list) {
    console.log(
      `  ${method.padEnd(8)} [${d.mode}] ${d.doc}: v1=${fmt(d.v1Bytes)} B v2=${fmt(d.v2Bytes)} B nowych=${fmt(d.newBytes)} B (${d.deltaPct.toFixed(1)}% wersji)`,
    );
  }
}

const jsonArg = process.argv.indexOf("--json");
if (jsonArg >= 0 && process.argv[jsonArg + 1]) {
  writeFileSync(process.argv[jsonArg + 1], JSON.stringify(results, null, 2));
}

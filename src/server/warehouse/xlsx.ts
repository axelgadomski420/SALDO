/**
 * Minimal XLSX reader (server only): an .xlsx file is a ZIP of XML
 * parts. This reads the first worksheet plus shared strings with
 * node:zlib inflate — enough for warehouse exports (products/stock
 * grids) without a new dependency. Formulas resolve to their cached
 * values; merged cells, styles and charts are ignored by design.
 * Output is CSV text so the import pipeline (validation, per-row
 * error report, preview) is identical for CSV and XLSX uploads.
 */
import { inflateRawSync } from "node:zlib";

interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly compressed: Buffer;
}

function readZipEntries(buffer: Buffer): ZipEntry[] {
  // Locate the End Of Central Directory record.
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0 && i >= buffer.length - 22 - 65536; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Plik XLSX jest uszkodzony (brak katalogu ZIP).");
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  for (let n = 0; n < count; n += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    // Local header: skip to the data.
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    entries.push({
      name,
      method,
      compressed: buffer.subarray(dataStart, dataStart + compressedSize),
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function entryText(entries: ZipEntry[], name: string): string | null {
  const entry = entries.find((e) => e.name === name);
  if (!entry) return null;
  if (entry.method === 0) return entry.compressed.toString("utf8");
  if (entry.method === 8) return inflateRawSync(entry.compressed).toString("utf8");
  throw new Error(`Nieobsługiwana kompresja ZIP w XLSX (metoda ${entry.method}).`);
}

function xmlUnescape(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&");
}

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  const strings: string[] = [];
  for (const match of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    const inner = match[1] as string;
    const parts = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) =>
      xmlUnescape(m[1] as string),
    );
    strings.push(parts.join(""));
  }
  return strings;
}

function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "A";
  let index = 0;
  for (const ch of letters) index = index * 26 + (ch.charCodeAt(0) - 64);
  return index - 1;
}

function csvEscape(value: string): string {
  return /[";\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Convert the first worksheet of an XLSX buffer to CSV text (';' delimiter). */
export function xlsxToCsv(buffer: Buffer): string {
  const entries = readZipEntries(buffer);
  const shared = parseSharedStrings(entryText(entries, "xl/sharedStrings.xml"));
  const sheetName =
    entries.find((e) => /^xl\/worksheets\/sheet1\.xml$/.test(e.name))?.name ??
    entries.find((e) => /^xl\/worksheets\/[^/]+\.xml$/.test(e.name))?.name;
  if (!sheetName) throw new Error("Plik XLSX nie zawiera arkusza.");
  const sheet = entryText(entries, sheetName);
  if (!sheet) throw new Error("Nie udało się odczytać arkusza XLSX.");
  const rows: string[][] = [];
  for (const rowMatch of sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const cellMatch of (rowMatch[1] as string).matchAll(
      /<c\s+([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g,
    )) {
      const attrs = cellMatch[1] as string;
      const ref = /r="([A-Z]+\d+)"/.exec(attrs)?.[1] ?? "A1";
      const index = columnIndex(ref);
      const type = /t="([^"]+)"/.exec(attrs)?.[1] ?? "n";
      const inner = cellMatch[2] ?? "";
      const valueMatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
      const inlineMatch = /<t[^>]*>([\s\S]*?)<\/t>/.exec(inner);
      let value = "";
      if (type === "s" && valueMatch) {
        value = shared[Number(valueMatch[1])] ?? "";
      } else if (inlineMatch) {
        value = xmlUnescape(inlineMatch[1] as string);
      } else if (valueMatch) {
        value = xmlUnescape(valueMatch[1] as string);
      }
      while (cells.length < index) cells.push("");
      cells[index] = value;
    }
    rows.push(cells);
  }
  return rows.map((row) => row.map(csvEscape).join(";")).join("\n");
}

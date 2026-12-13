/**
 * SALDO JPK_V7 generator — structure version (3), applicable to
 * settlement periods from 2026-02-01 (JPK_V7M(3) CRD 14090,
 * JPK_V7K(3) CRD 14089; declaration VAT-7(23) / VAT-7K(17)).
 * Official sources: docs/JPK_V7.md.
 *
 * Deterministic: records carry grosze-exact amounts (two decimals),
 * declaration fields are full złoty rounded per art. 63 § 1
 * Ordynacji podatkowej. Every record carries NrKSeF or exactly one
 * marker OFF/BFK/DI. Unsupported transaction categories are never
 * silently dropped — the service layer reports them as blockers.
 *
 * Validation here is STRUCTURAL (own checks mirroring the XSD
 * element order/optionality), explicitly not XSD validation: the MF
 * schema is not embedded (licence/redistribution not verified), so
 * the gateway remains the final XSD authority.
 */
import { roundToFullZloty } from "./tax/calculations.ts";

export const JPK_STRUCTURE_VERSION = 3;
export const JPK_NAMESPACES = {
  monthly: "http://crd.gov.pl/wzor/2025/12/19/14090/",
  quarterly: "http://crd.gov.pl/wzor/2025/12/19/14089/",
} as const;

export const GTU_CODES = [
  "GTU_01", "GTU_02", "GTU_03", "GTU_04", "GTU_05", "GTU_06", "GTU_07",
  "GTU_08", "GTU_09", "GTU_10", "GTU_11", "GTU_12", "GTU_13",
] as const;
export const PROCEDURE_CODES = [
  "WSTO_EE", "IED", "TP", "TT_WNT", "TT_D", "MR_T", "MR_UZ",
  "I_42", "I_63", "B_SPV", "B_SPV_DOSTAWA", "B_MPV_PROWIZJA",
] as const;
export const SALES_DOCUMENT_CODES = ["RO", "WEW", "FP"] as const;
export const PURCHASE_DOCUMENT_CODES = ["MK", "VAT_RR", "WEW"] as const;
export const KSEF_MARKERS = ["OFF", "BFK", "DI"] as const;
export type KsefMarker = (typeof KSEF_MARKERS)[number];
export const REFUND_TERMS = ["P_540", "P_55", "P_56", "P_560", "P_58"] as const;
export type RefundTerm = (typeof REFUND_TERMS)[number];

export type JpkKind = "monthly" | "quarterly";

/** K_* amount fields of a sales record, grosze. Absent = not filled. */
export type SalesAmounts = Partial<Record<string, number>>;
export type PurchaseAmounts = Partial<Record<string, number>>;

export interface JpkSalesRow {
  readonly counterpartyCountry: string | null;
  readonly counterpartyTaxId: string;
  readonly counterpartyName: string;
  readonly documentNumber: string;
  readonly issueDate: string;
  readonly saleDate: string | null;
  readonly ksefNumber: string | null;
  readonly ksefMarker: KsefMarker | null;
  readonly documentCode: string | null;
  readonly gtuCodes: readonly string[];
  readonly procedureCodes: readonly string[];
  readonly amounts: SalesAmounts;
}

export interface JpkPurchaseRow {
  readonly counterpartyCountry: string | null;
  readonly counterpartyTaxId: string;
  readonly counterpartyName: string;
  readonly documentNumber: string;
  readonly issueDate: string;
  readonly receiptDate: string | null;
  readonly ksefNumber: string | null;
  readonly ksefMarker: KsefMarker | null;
  readonly documentCode: string | null;
  readonly imp: boolean;
  readonly amounts: PurchaseAmounts;
}

export interface JpkTaxpayer {
  readonly nip: string;
  readonly naturalPerson: boolean;
  readonly fullName: string | null;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly birthDate: string | null;
  readonly email: string;
  readonly phone: string | null;
}

export interface JpkDeclarationOptions {
  /** P_39 excess from previous declaration, grosze (full złoty). */
  readonly previousExcessMinor: number;
  /** P_54 refund amount, grosze; 0 = carry everything forward. */
  readonly refundMinor: number;
  readonly refundTerm: RefundTerm | null;
  readonly correctionReason: string | null;
}

export interface JpkInput {
  readonly kind: JpkKind;
  readonly year: number;
  readonly month: number;
  readonly taxOfficeCode: string;
  readonly correction: boolean;
  readonly generatedAt: string; // ISO datetime with offset
  readonly taxpayer: JpkTaxpayer;
  readonly sales: readonly JpkSalesRow[];
  readonly purchases: readonly JpkPurchaseRow[];
  /** Rows feeding the declaration (quarter for V7K third month). */
  readonly declarationSales: readonly JpkSalesRow[] | null;
  readonly declarationPurchases: readonly JpkPurchaseRow[] | null;
  readonly declaration: JpkDeclarationOptions | null;
}

export interface JpkDeclaration {
  readonly fields: Record<string, number>; // P_* -> full złoty
  readonly refundTerm: RefundTerm | null;
  readonly correctionReason: string | null;
  readonly outputVatMinor: number;
  readonly inputVatMinor: number;
  readonly payableMinor: number;
  readonly excessMinor: number;
}

export interface JpkResult {
  readonly xml: string;
  readonly declaration: JpkDeclaration | null;
  readonly salesCount: number;
  readonly purchaseCount: number;
  readonly salesControlMinor: number;
  readonly purchaseControlMinor: number;
}

const SALES_K_ORDER = [
  "K_10", "K_11", "K_12", "K_13", "K_14", "K_15", "K_16", "K_17", "K_18",
  "K_19", "K_20", "K_21", "K_22", "K_23", "K_24", "K_25", "K_26", "K_27",
  "K_28", "K_29", "K_30", "K_31", "K_32", "K_33", "K_34", "K_35", "K_36",
  "K_360",
] as const;
const PURCHASE_K_ORDER = [
  "K_40", "K_41", "K_42", "K_43", "K_44", "K_45", "K_46", "K_47",
] as const;

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Grosze -> "1234.56" / "-1234.56" (TKwotowy, fractionDigits 2). */
export function jpkAmount(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(Math.round(minor));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function el(name: string, value: string | number): string {
  return `<tns:${name}>${esc(String(value))}</tns:${name}>`;
}

function sumK(rows: readonly { amounts: SalesAmounts }[], key: string): number {
  return rows.reduce((total, row) => total + (row.amounts[key] ?? 0), 0);
}

/** Sales control: output VAT excluding FP rows (brochure formula). */
export function salesControlMinor(rows: readonly JpkSalesRow[]): number {
  const included = rows.filter((row) => row.documentCode !== "FP");
  const plus = ["K_16", "K_18", "K_20", "K_24", "K_26", "K_28", "K_30", "K_32", "K_33", "K_34"];
  const minus = ["K_35", "K_36", "K_360"];
  return (
    plus.reduce((t, k) => t + sumK(included, k), 0) -
    minus.reduce((t, k) => t + sumK(included, k), 0)
  );
}

export function purchaseControlMinor(rows: readonly JpkPurchaseRow[]): number {
  return ["K_41", "K_43", "K_44", "K_45", "K_46", "K_47"].reduce(
    (t, k) => t + sumK(rows, k),
    0,
  );
}

/**
 * Declaration P_* fields (full złoty) from record amounts.
 * P_10..P_36/P_360 mirror K_* sums (FP rows excluded from output VAT
 * fields exactly as in the sales control; bases of FP rows are also
 * excluded because the underlying receipt sale is already in RO).
 * P_37/P_38/P_48 totals, P_51 payable, P_53 excess, P_62 carry.
 */
export function buildDeclaration(
  sales: readonly JpkSalesRow[],
  purchases: readonly JpkPurchaseRow[],
  options: JpkDeclarationOptions,
): JpkDeclaration {
  const included = sales.filter((row) => row.documentCode !== "FP");
  const fields: Record<string, number> = {};
  const zl = (minor: number) => roundToFullZloty(minor) / 100;
  for (const k of SALES_K_ORDER) {
    fields[`P_${k.slice(2)}`] = zl(sumK(included, k));
  }
  fields.P_37 =
    fields.P_10 + fields.P_11 + fields.P_13 + fields.P_15 + fields.P_17 +
    fields.P_19 + fields.P_21 + fields.P_22 + fields.P_23 + fields.P_25 +
    fields.P_27 + fields.P_29 + fields.P_31;
  fields.P_38 =
    fields.P_16 + fields.P_18 + fields.P_20 + fields.P_24 + fields.P_26 +
    fields.P_28 + fields.P_30 + fields.P_32 + fields.P_33 + fields.P_34 -
    fields.P_35 - fields.P_36 - fields.P_360;
  fields.P_39 = zl(options.previousExcessMinor);
  fields.P_40 = zl(sumK(purchases, "K_40"));
  fields.P_41 = zl(sumK(purchases, "K_41"));
  fields.P_42 = zl(sumK(purchases, "K_42"));
  fields.P_43 = zl(sumK(purchases, "K_43"));
  fields.P_44 = zl(sumK(purchases, "K_44"));
  fields.P_45 = zl(sumK(purchases, "K_45"));
  fields.P_46 = zl(sumK(purchases, "K_46"));
  fields.P_47 = zl(sumK(purchases, "K_47"));
  fields.P_48 =
    fields.P_39 + fields.P_41 + fields.P_43 + fields.P_44 + fields.P_45 +
    fields.P_46 + fields.P_47;
  fields.P_49 = 0; // cash-register purchase relief: unsupported, explicit 0
  fields.P_50 = 0; // abandonment of collection: unsupported, explicit 0
  fields.P_51 = Math.max(0, fields.P_38 - fields.P_48 - fields.P_49 - fields.P_50);
  fields.P_52 = 0;
  fields.P_53 =
    fields.P_51 > 0
      ? 0
      : Math.max(0, fields.P_48 + fields.P_49 + fields.P_52 - fields.P_38);
  const refundZl = Math.min(zl(options.refundMinor), fields.P_53);
  fields.P_54 = refundZl;
  fields.P_62 = fields.P_53 - refundZl;
  return {
    fields,
    refundTerm: refundZl > 0 ? options.refundTerm : null,
    correctionReason: options.correctionReason,
    outputVatMinor: fields.P_38 * 100,
    inputVatMinor: fields.P_48 * 100,
    payableMinor: fields.P_51 * 100,
    excessMinor: fields.P_53 * 100,
  };
}

const DECLARATION_ORDER = [
  "P_10", "P_11", "P_12", "P_13", "P_14", "P_15", "P_16", "P_17", "P_18",
  "P_19", "P_20", "P_21", "P_22", "P_23", "P_24", "P_25", "P_26", "P_27",
  "P_28", "P_29", "P_30", "P_31", "P_32", "P_33", "P_34", "P_35", "P_36",
  "P_360", "P_37", "P_38", "P_39", "P_40", "P_41", "P_42", "P_43", "P_44",
  "P_45", "P_46", "P_47", "P_48", "P_49", "P_50", "P_51", "P_52", "P_53",
] as const;

function ksefElement(row: { ksefNumber: string | null; ksefMarker: KsefMarker | null }): string {
  if (row.ksefNumber) return el("NrKSeF", row.ksefNumber);
  const marker = row.ksefMarker ?? "BFK";
  return el(marker, 1);
}

function salesRowXml(row: JpkSalesRow, ordinal: number): string {
  const parts = [el("LpSprzedazy", ordinal)];
  if (row.counterpartyCountry) parts.push(el("KodKrajuNadaniaTIN", row.counterpartyCountry));
  parts.push(el("NrKontrahenta", row.counterpartyTaxId));
  parts.push(el("NazwaKontrahenta", row.counterpartyName.slice(0, 512)));
  parts.push(el("DowodSprzedazy", row.documentNumber.slice(0, 256)));
  parts.push(el("DataWystawienia", row.issueDate));
  if (row.saleDate && row.saleDate !== row.issueDate) {
    parts.push(el("DataSprzedazy", row.saleDate));
  }
  parts.push(ksefElement(row));
  if (row.documentCode) parts.push(el("TypDokumentu", row.documentCode));
  for (const code of GTU_CODES) {
    if (row.gtuCodes.includes(code)) parts.push(el(code, 1));
  }
  for (const code of PROCEDURE_CODES) {
    if (row.procedureCodes.includes(code)) parts.push(el(code, 1));
  }
  for (const key of SALES_K_ORDER) {
    const value = row.amounts[key];
    if (value !== undefined && value !== 0) parts.push(el(key, jpkAmount(value)));
  }
  return `<tns:SprzedazWiersz>${parts.join("")}</tns:SprzedazWiersz>`;
}

function purchaseRowXml(row: JpkPurchaseRow, ordinal: number): string {
  const parts = [el("LpZakupu", ordinal)];
  if (row.counterpartyCountry) parts.push(el("KodKrajuNadaniaTIN", row.counterpartyCountry));
  parts.push(el("NrDostawcy", row.counterpartyTaxId));
  parts.push(el("NazwaDostawcy", row.counterpartyName.slice(0, 512)));
  parts.push(el("DowodZakupu", row.documentNumber.slice(0, 256)));
  parts.push(el("DataZakupu", row.issueDate));
  if (row.receiptDate) parts.push(el("DataWplywu", row.receiptDate));
  parts.push(ksefElement(row));
  if (row.documentCode) parts.push(el("DokumentZakupu", row.documentCode));
  if (row.imp) parts.push(el("IMP", 1));
  for (const key of PURCHASE_K_ORDER) {
    const value = row.amounts[key];
    // K_40..K_43 are required by the schema; emit explicit 0.00.
    if (value !== undefined && (value !== 0 || ["K_40", "K_41", "K_42", "K_43"].includes(key))) {
      parts.push(el(key, jpkAmount(value)));
    }
  }
  return `<tns:ZakupWiersz>${parts.join("")}</tns:ZakupWiersz>`;
}

export function generateJpkXml(input: JpkInput): JpkResult {
  const monthly = input.kind === "monthly";
  const namespace = JPK_NAMESPACES[input.kind];
  const header = [
    `<tns:KodFormularza kodSystemowy="JPK_V7${monthly ? "M" : "K"} (3)" wersjaSchemy="1-0E">JPK_VAT</tns:KodFormularza>`,
    el("WariantFormularza", JPK_STRUCTURE_VERSION),
    el("DataWytworzeniaJPK", input.generatedAt),
    el("NazwaSystemu", "SALDO Autonomous Financial Intelligence"),
    `<tns:CelZlozenia poz="P_7">${input.correction ? 2 : 1}</tns:CelZlozenia>`,
    el("KodUrzedu", input.taxOfficeCode),
    el("Rok", input.year),
    el("Miesiac", input.month),
  ].join("");

  const t = input.taxpayer;
  const podmiotInner = t.naturalPerson
    ? `<tns:OsobaFizyczna>${el("NIP", t.nip)}${el("ImiePierwsze", t.firstName ?? "")}${el("Nazwisko", t.lastName ?? "")}${el("DataUrodzenia", t.birthDate ?? "")}${el("Email", t.email)}${t.phone ? el("Telefon", t.phone) : ""}</tns:OsobaFizyczna>`
    : `<tns:OsobaNiefizyczna>${el("NIP", t.nip)}${el("PelnaNazwa", (t.fullName ?? "").slice(0, 512))}${el("Email", t.email)}${t.phone ? el("Telefon", t.phone) : ""}</tns:OsobaNiefizyczna>`;
  const podmiot = `<tns:Podmiot1 rola="Podatnik">${podmiotInner}</tns:Podmiot1>`;

  let declaration: JpkDeclaration | null = null;
  let declarationXml = "";
  if (input.declaration && input.declarationSales && input.declarationPurchases) {
    declaration = buildDeclaration(
      input.declarationSales,
      input.declarationPurchases,
      input.declaration,
    );
    const quarter = Math.ceil(input.month / 3);
    const deklHeader = monthly
      ? `<tns:KodFormularzaDekl kodSystemowy="VAT-7 (23)" kodPodatku="VAT" rodzajZobowiazania="Z" wersjaSchemy="1-0E">VAT-7</tns:KodFormularzaDekl>${el("WariantFormularzaDekl", 23)}`
      : `<tns:KodFormularzaDekl kodSystemowy="VAT-7K (17)" kodPodatku="VAT" rodzajZobowiazania="Z" wersjaSchemy="1-0E">VAT-7K</tns:KodFormularzaDekl>${el("WariantFormularzaDekl", 17)}${el("Kwartal", quarter)}`;
    const positions = DECLARATION_ORDER.map((key) =>
      el(key, declaration!.fields[key] ?? 0),
    );
    if (declaration.fields.P_54 > 0) {
      positions.push(el("P_54", declaration.fields.P_54));
      if (declaration.refundTerm) positions.push(el(declaration.refundTerm, 1));
    }
    positions.push(el("P_62", declaration.fields.P_62));
    if (input.correction && declaration.correctionReason) {
      positions.push(el("P_ORDZU", declaration.correctionReason.slice(0, 3500)));
    }
    declarationXml =
      `<tns:Deklaracja><tns:Naglowek>${deklHeader}</tns:Naglowek>` +
      `<tns:PozycjeSzczegolowe>${positions.join("")}</tns:PozycjeSzczegolowe>` +
      `${el("Pouczenia", 1)}</tns:Deklaracja>`;
  }

  const salesControl = salesControlMinor(input.sales);
  const purchaseControl = purchaseControlMinor(input.purchases);
  const ewidencja =
    `<tns:Ewidencja>` +
    input.sales.map((row, i) => salesRowXml(row, i + 1)).join("") +
    `<tns:SprzedazCtrl>${el("LiczbaWierszySprzedazy", input.sales.length)}${el("PodatekNalezny", jpkAmount(salesControl))}</tns:SprzedazCtrl>` +
    input.purchases.map((row, i) => purchaseRowXml(row, i + 1)).join("") +
    `<tns:ZakupCtrl>${el("LiczbaWierszyZakupow", input.purchases.length)}${el("PodatekNaliczony", jpkAmount(purchaseControl))}</tns:ZakupCtrl>` +
    `</tns:Ewidencja>`;

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<tns:JPK xmlns:tns="${namespace}" xmlns:etd="http://crd.gov.pl/xml/schematy/dziedzinowe/mf/2022/09/13/eD/DefinicjeTypy/">` +
    `<tns:Naglowek>${header}</tns:Naglowek>${podmiot}${declarationXml}${ewidencja}</tns:JPK>`;
  return {
    xml,
    declaration,
    salesCount: input.sales.length,
    purchaseCount: input.purchases.length,
    salesControlMinor: salesControl,
    purchaseControlMinor: purchaseControl,
  };
}

export interface JpkValidationIssue {
  readonly level: "error" | "warning";
  readonly code: string;
  readonly message: string;
}

/**
 * Structural validation of generated XML (NOT XSD): root/namespace,
 * section order, one KSeF identifier per record, control sums and
 * declaration arithmetic recomputed from the XML text itself.
 */
export function validateJpkStructure(
  xml: string,
  kind: JpkKind,
  expectDeclaration: boolean,
): JpkValidationIssue[] {
  const issues: JpkValidationIssue[] = [];
  const err = (code: string, message: string) =>
    issues.push({ level: "error", code, message });
  if (!xml.includes(`xmlns:tns="${JPK_NAMESPACES[kind]}"`)) {
    err("namespace", "Brak właściwej przestrzeni nazw struktury JPK_V7(3).");
  }
  const order = ["<tns:Naglowek>", "<tns:Podmiot1", "<tns:Ewidencja>"];
  if (expectDeclaration) order.splice(2, 0, "<tns:Deklaracja>");
  let last = -1;
  for (const marker of order) {
    const at = xml.indexOf(marker);
    if (at < 0) err("section-missing", `Brak sekcji ${marker} w pliku JPK.`);
    else if (at < last) err("section-order", `Sekcja ${marker} jest w złej kolejności.`);
    last = Math.max(last, at);
  }
  if (!expectDeclaration && xml.includes("<tns:Deklaracja>")) {
    err("declaration-unexpected", "Plik ewidencyjny nie powinien zawierać deklaracji.");
  }
  const rows = xml.match(/<tns:(SprzedazWiersz|ZakupWiersz)>[\s\S]*?<\/tns:\1>/g) ?? [];
  for (const row of rows) {
    const identifiers = ["<tns:NrKSeF>", "<tns:OFF>", "<tns:BFK>", "<tns:DI>"]
      .filter((m) => row.includes(m)).length;
    if (identifiers !== 1) {
      err("ksef-marker", "Wiersz ewidencji musi mieć dokładnie jeden numer KSeF albo oznaczenie OFF/BFK/DI.");
      break;
    }
  }
  const count = (tag: string) =>
    Number(xml.match(new RegExp(`<tns:${tag}>(-?[0-9]+)</tns:${tag}>`))?.[1] ?? NaN);
  const salesRows = (xml.match(/<tns:SprzedazWiersz>/g) ?? []).length;
  const purchaseRows = (xml.match(/<tns:ZakupWiersz>/g) ?? []).length;
  if (count("LiczbaWierszySprzedazy") !== salesRows) {
    err("sales-count", "LiczbaWierszySprzedazy nie zgadza się z liczbą wierszy sprzedaży.");
  }
  if (count("LiczbaWierszyZakupow") !== purchaseRows) {
    err("purchase-count", "LiczbaWierszyZakupow nie zgadza się z liczbą wierszy zakupów.");
  }
  if (expectDeclaration) {
    const p = (key: string) => count(key);
    if (p("P_51") !== Math.max(0, p("P_38") - p("P_48") - p("P_49") - p("P_50"))) {
      err("p51", "P_51 nie zgadza się z P_38 − P_48 − P_49 − P_50.");
    }
    if (p("P_62") !== p("P_53") - (Number.isNaN(p("P_54")) ? 0 : p("P_54"))) {
      err("p62", "P_62 nie zgadza się z P_53 − P_54.");
    }
    if (!xml.includes("<tns:Pouczenia>1</tns:Pouczenia>")) {
      err("pouczenia", "Brak akceptacji pouczeń (Pouczenia=1).");
    }
  }
  return issues;
}

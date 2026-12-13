/**
 * SALDO inventory (magazyn) — deterministic domain core.
 *
 * Quantities are integer milli-units (1000 = 1), money integer grosze.
 * Valuation is FIFO (cost layers, oldest first) or weighted average,
 * chosen per organization; both are exact integer arithmetic with
 * round-half-up at the grosz. No float ever touches a value: an issue
 * of q milli-units at unit cost c grosze is worth
 * round-half-up(q * c / 1000), and issuing the whole remaining balance
 * always takes the whole remaining value, so stock value reaches
 * exactly zero when quantity does.
 */

export type ValuationMethod = "fifo" | "average";
export type MovementType = "PZ" | "WZ" | "RW" | "PW" | "MM" | "COUNT";

export const MOVEMENT_TYPES: readonly MovementType[] = [
  "PZ",
  "WZ",
  "RW",
  "PW",
  "MM",
  "COUNT",
];

/** Polish warehouse document names, also the UI labels. */
export const MOVEMENT_LABELS: Record<MovementType, string> = {
  PZ: "Przyjęcie zewnętrzne (PZ)",
  WZ: "Wydanie zewnętrzne (WZ)",
  RW: "Rozchód wewnętrzny (RW)",
  PW: "Przyjęcie wewnętrzne (PW)",
  MM: "Przesunięcie międzymagazynowe (MM)",
  COUNT: "Korekta inwentaryzacyjna",
};

export interface CostLayer {
  readonly id: string;
  readonly receivedOn: string;
  readonly quantityRemainingMilli: number;
  readonly unitCostMinor: number;
}

export interface FifoConsumption {
  /** Cost of goods issued, grosze (positive). */
  readonly valueMinor: number;
  /** Layer remainders after consumption, same order as input. */
  readonly remaining: readonly CostLayer[];
  /** Quantity that could not be covered by layers (negative stock). */
  readonly shortageMilli: number;
}

/** Round half up for non-negative BigInt division. */
function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

/** Value of quantityMilli at unitCostMinor, grosze, round half up. */
export function quantityValueMinor(
  quantityMilli: number,
  unitCostMinor: number,
): number {
  const sign = quantityMilli < 0 ? -1 : 1;
  return (
    sign *
    Number(
      divRoundHalfUp(
        BigInt(Math.abs(quantityMilli)) * BigInt(unitCostMinor),
        1000n,
      ),
    )
  );
}

/**
 * Consume FIFO layers (already ordered oldest first) for an issue of
 * quantityMilli. The last unit of a layer takes the layer's whole
 * remaining value so rounding never strands grosze in an empty layer.
 */
export function fifoConsume(
  layers: readonly CostLayer[],
  quantityMilli: number,
): FifoConsumption {
  let toIssue = quantityMilli;
  let valueMinor = 0;
  const remaining: CostLayer[] = [];
  for (const layer of layers) {
    if (toIssue <= 0 || layer.quantityRemainingMilli <= 0) {
      remaining.push(layer);
      continue;
    }
    const taken = Math.min(toIssue, layer.quantityRemainingMilli);
    const layerValue = quantityValueMinor(
      layer.quantityRemainingMilli,
      layer.unitCostMinor,
    );
    valueMinor +=
      taken === layer.quantityRemainingMilli
        ? layerValue
        : quantityValueMinor(taken, layer.unitCostMinor);
    remaining.push({
      ...layer,
      quantityRemainingMilli: layer.quantityRemainingMilli - taken,
    });
    toIssue -= taken;
  }
  return { valueMinor, remaining, shortageMilli: Math.max(0, toIssue) };
}

export interface StockBalance {
  readonly quantityMilli: number;
  readonly valueMinor: number;
}

/**
 * Weighted-average issue: unit cost is the balance value over quantity.
 * Issuing everything takes the whole value; issuing into negative
 * stock (when allowed) values the shortage at the last average cost,
 * or at the fallback unit cost when the balance is empty.
 */
export function averageIssue(
  balance: StockBalance,
  quantityMilli: number,
  fallbackUnitCostMinor: number,
): { valueMinor: number; shortageMilli: number } {
  if (balance.quantityMilli <= 0) {
    return {
      valueMinor: quantityValueMinor(quantityMilli, fallbackUnitCostMinor),
      shortageMilli: quantityMilli,
    };
  }
  if (quantityMilli >= balance.quantityMilli) {
    const shortageMilli = quantityMilli - balance.quantityMilli;
    return {
      valueMinor:
        balance.valueMinor +
        quantityValueMinor(
          shortageMilli,
          Math.round((balance.valueMinor * 1000) / balance.quantityMilli),
        ),
      shortageMilli,
    };
  }
  const valueMinor = Number(
    divRoundHalfUp(
      BigInt(balance.valueMinor) * BigInt(quantityMilli),
      BigInt(balance.quantityMilli),
    ),
  );
  return { valueMinor, shortageMilli: 0 };
}

/** Average unit cost in grosze for display; null when no stock. */
export function averageUnitCostMinor(balance: StockBalance): number | null {
  if (balance.quantityMilli <= 0) return null;
  return Math.round((balance.valueMinor * 1000) / balance.quantityMilli);
}

export interface ProductInput {
  readonly sku: string;
  readonly name: string;
  readonly unit: string;
  readonly vatRate: string;
  readonly salePriceNetMinor: number;
  readonly gtuCode: string | null;
  readonly reorderLevelMilli: number;
}

const GTU_PATTERN = /^GTU_(0[1-9]|1[0-3])$/;

export function validateProductInput(raw: {
  sku?: unknown;
  name?: unknown;
  unit?: unknown;
  vatRate?: unknown;
  salePriceNetMinor?: unknown;
  gtuCode?: unknown;
  reorderLevelMilli?: unknown;
}): { ok: true; value: ProductInput } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const sku = typeof raw.sku === "string" ? raw.sku.trim().slice(0, 64) : "";
  if (!sku) errors.sku = "Podaj SKU produktu.";
  const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 256) : "";
  if (name.length < 2) errors.name = "Podaj nazwę produktu.";
  const unit =
    typeof raw.unit === "string" && raw.unit.trim()
      ? raw.unit.trim().slice(0, 50)
      : "szt.";
  const vatRate = typeof raw.vatRate === "string" ? raw.vatRate : "23";
  if (!["23", "8", "5", "0", "zw"].includes(vatRate)) {
    errors.vatRate = "Wybierz stawkę VAT: 23, 8, 5, 0 albo zw.";
  }
  const salePriceNetMinor =
    typeof raw.salePriceNetMinor === "number" ? raw.salePriceNetMinor : 0;
  if (!Number.isSafeInteger(salePriceNetMinor) || salePriceNetMinor < 0) {
    errors.salePriceNetMinor = "Cena sprzedaży netto nie może być ujemna.";
  }
  const gtuCode =
    typeof raw.gtuCode === "string" && raw.gtuCode.trim()
      ? raw.gtuCode.trim().toUpperCase()
      : null;
  if (gtuCode && !GTU_PATTERN.test(gtuCode)) {
    errors.gtuCode = "Kod GTU musi mieć format GTU_01–GTU_13.";
  }
  const reorderLevelMilli =
    typeof raw.reorderLevelMilli === "number" ? raw.reorderLevelMilli : 0;
  if (!Number.isSafeInteger(reorderLevelMilli) || reorderLevelMilli < 0) {
    errors.reorderLevelMilli = "Poziom alarmowy nie może być ujemny.";
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: { sku, name, unit, vatRate, salePriceNetMinor, gtuCode, reorderLevelMilli },
  };
}

export interface ProductCsvRow extends ProductInput {
  readonly line: number;
}

/**
 * Parse a product CSV import. Delimiter is auto-detected (';' for Polish
 * Excel, ',' otherwise); header names are matched in Polish and English.
 * Amounts accept "12,34" and "12.34". Bad rows are reported per line,
 * never silently dropped.
 */
export function parseProductsCsv(text: string): {
  rows: ProductCsvRow[];
  errors: { line: number; message: string }[];
} {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    return { rows: [], errors: [{ line: 1, message: "Plik CSV jest pusty." }] };
  }
  const delimiter = (lines[0] as string).includes(";") ? ";" : ",";
  const splitRow = (line: string): string[] => {
    const cells: string[] = [];
    let current = "";
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i] as string;
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else if (ch === '"') {
          quoted = false;
        } else {
          current += ch;
        }
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === delimiter) {
        cells.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    return cells;
  };
  const header = splitRow(lines[0] as string).map((h) =>
    h.toLowerCase().replace(/[\s_]+/g, ""),
  );
  const column = (...names: string[]) =>
    header.findIndex((h) => names.includes(h));
  const idx = {
    sku: column("sku", "kod", "indeks", "symbol"),
    name: column("nazwa", "name", "produkt"),
    unit: column("jednostka", "unit", "jm"),
    vatRate: column("vat", "stawkavat", "stawka"),
    price: column("cena", "cenanetto", "price", "cenajednostkowanetto"),
    gtu: column("gtu", "kodgtu"),
    reorder: column("poziomalarmowy", "reorder", "stanminimalny", "minimum"),
  };
  if (idx.sku < 0 || idx.name < 0) {
    return {
      rows: [],
      errors: [
        {
          line: 1,
          message:
            "Nagłówek CSV musi zawierać kolumny SKU i Nazwa (opcjonalnie: Jednostka, VAT, Cena, GTU, Poziom alarmowy).",
        },
      ],
    };
  }
  const parseAmount = (raw: string): number | null => {
    const match = /^(\d{1,12})(?:[.,](\d{1,2}))?$/.exec(raw.replace(/\s/g, ""));
    if (!match) return null;
    return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  };
  const parseQuantity = (raw: string): number | null => {
    const match = /^(\d{1,9})(?:[.,](\d{1,3}))?$/.exec(raw.replace(/\s/g, ""));
    if (!match) return null;
    return Number(match[1]) * 1000 + Number((match[2] ?? "").padEnd(3, "0"));
  };

  const rows: ProductCsvRow[] = [];
  const errors: { line: number; message: string }[] = [];
  const seenSku = new Set<string>();
  lines.slice(1).forEach((line, offset) => {
    const lineNo = offset + 2;
    const cells = splitRow(line);
    const cell = (i: number) => (i >= 0 ? (cells[i] ?? "") : "");
    const priceRaw = cell(idx.price);
    const reorderRaw = cell(idx.reorder);
    const validated = validateProductInput({
      sku: cell(idx.sku),
      name: cell(idx.name),
      unit: cell(idx.unit) || "szt.",
      vatRate: cell(idx.vatRate).replace("%", "") || "23",
      salePriceNetMinor: priceRaw ? (parseAmount(priceRaw) ?? -1) : 0,
      gtuCode: cell(idx.gtu) || null,
      reorderLevelMilli: reorderRaw ? (parseQuantity(reorderRaw) ?? -1) : 0,
    });
    if (!validated.ok) {
      errors.push({
        line: lineNo,
        message: Object.values(validated.errors).join(" "),
      });
      return;
    }
    if (seenSku.has(validated.value.sku)) {
      errors.push({
        line: lineNo,
        message: `Zduplikowane SKU „${validated.value.sku}” w pliku.`,
      });
      return;
    }
    seenSku.add(validated.value.sku);
    rows.push({ ...validated.value, line: lineNo });
  });
  return { rows, errors };
}

/** Low stock: at or below the reorder level (level 0 = alert only at 0). */
export function isLowStock(
  quantityMilli: number,
  reorderLevelMilli: number,
): boolean {
  return quantityMilli <= reorderLevelMilli;
}

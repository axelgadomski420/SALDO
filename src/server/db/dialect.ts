/**
 * Translator dialektu PostgreSQL → SQLite (Cloudflare D1), docs/D1_PORT.md.
 *
 * Czysta funkcja: bierze SQL w dialekcie PG (parametry $n, rzutowania ::,
 * now(), interval, date_trunc, extract, to_char, filter (where …),
 * = any($n), ilike, for update …) i zwraca odpowiednik SQLite wraz z mapą
 * wiązań parametrów. Konstrukcje, których nie da się przetłumaczyć
 * wiernie (distinct on, lateral, all(...)), rzucają DialectError — port
 * przepisuje te pojedyncze zapytania ręcznie, zamiast udawać tłumaczenie.
 *
 * Założenia o danych (konwencja portu): timestamptz/date żyją w TEXT jako
 * ISO-8601 UTC, jsonb jako TEXT JSON, text[] jako TEXT JSON, boolean jako
 * INTEGER 0/1, bigint jako INTEGER.
 */

export type BindingSpec =
  | { kind: "param"; index: number }
  | { kind: "arrayParam"; index: number };

export interface TranslatedSql {
  sql: string;
  bindings: BindingSpec[];
}

export class DialectError extends Error {}

/** Token w SQL oznaczający miejsce rozwinięcia tablicy z any($n). */
export const ARRAY_TOKEN = "/*saldo-array*/";

const NOW_EXPR = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_]/.test(ch);
}
function isIdentChar(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch);
}

/** Czyta literał '...' od pozycji start (na '), zwraca koniec (za '). */
function literalEnd(sql: string, start: number): number {
  let i = start + 1;
  while (i < sql.length) {
    if (sql[i] === "'") {
      if (sql[i + 1] === "'") {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i += 1;
  }
  return sql.length;
}

/** Czyta "( … )" od pozycji start (na '('), zwraca { inner, end }. */
function readBalanced(sql: string, start: number): { inner: string; end: number } {
  let depth = 0;
  let i = start;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      i = literalEnd(sql, i);
      continue;
    }
    if (ch === '"') {
      const close = sql.indexOf('"', i + 1);
      i = close < 0 ? sql.length : close + 1;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return { inner: sql.slice(start + 1, i), end: i + 1 };
    }
    i += 1;
  }
  throw new DialectError("Niezrównoważone nawiasy w zapytaniu.");
}

/**
 * Znajduje początek operanda kończącego się na końcu `out`
 * (wyrażenie bezpośrednio przed :: / operatorem / słowem kluczowym).
 */
function operandStart(out: string): number {
  let i = out.length - 1;
  while (i >= 0 && /\s/.test(out[i])) i -= 1;
  if (i < 0) return out.length;
  const ch = out[i];
  if (ch === ")") {
    let depth = 0;
    let j = i;
    while (j >= 0) {
      if (out[j] === ")") depth += 1;
      else if (out[j] === "(") {
        depth -= 1;
        if (depth === 0) break;
      } else if (out[j] === "'") {
        // literał wewnątrz nawiasów — przeskocz wstecz
        let k = j - 1;
        while (k >= 0) {
          if (out[k] === "'" && out[k - 1] !== "'") break;
          k -= 1;
        }
        j = k;
      }
      j -= 1;
    }
    // dołącz nazwę funkcji / kwalifikator przed '('
    let k = j - 1;
    while (k >= 0 && /[A-Za-z0-9_.]/.test(out[k])) k -= 1;
    return k + 1;
  }
  if (ch === "'") {
    let j = i - 1;
    while (j >= 0) {
      if (out[j] === "'" && out[j - 1] !== "'") return j;
      j -= 1;
    }
    return 0;
  }
  if (ch === "?") return i;
  // identyfikator / liczba / słowo kluczowe
  let j = i;
  while (j >= 0 && /[A-Za-z0-9_.]/.test(out[j])) j -= 1;
  return j + 1;
}

const MULTIWORD_TYPES = [
  "double precision",
  "timestamp with time zone",
  "timestamp without time zone",
  "character varying",
  "bit varying",
];

function readCastType(sql: string, start: number): { type: string; end: number } | null {
  const rest = sql.slice(start);
  for (const t of MULTIWORD_TYPES) {
    if (rest.toLowerCase().startsWith(t)) {
      return { type: t, end: start + t.length };
    }
  }
  const m = /^[A-Za-z_][A-Za-z0-9_]*(\[\])?/.exec(rest);
  if (!m) return null;
  return { type: m[0].toLowerCase(), end: start + m[0].length };
}

function applyCast(operand: string, type: string): string {
  const base = type.replace(/\[\]$/, "");
  if (base === "interval") {
    // Obsługiwane przez wywołującego (potrzebny operator i lewy operand).
    return operand;
  }
  switch (base) {
    case "date":
      return `date(${operand})`;
    case "int":
    case "integer":
    case "bigint":
    case "smallint":
    case "boolean":
    case "bool":
      return `CAST(${operand} AS INTEGER)`;
    case "numeric":
    case "decimal":
    case "double precision":
    case "real":
    case "float":
      return `CAST(${operand} AS REAL)`;
    case "text":
    case "character varying":
    case "character":
    case "varchar":
    case "citext":
      return `CAST(${operand} AS TEXT)`;
    default:
      // uuid, jsonb, json, timestamptz, timestamp, tablice, regconfig…:
      // reprezentacja w TEXT jest już docelowa — rzutowanie znika.
      return operand;
  }
}

const INTERVAL_UNITS: Record<string, string> = {
  millisecond: "seconds",
  milliseconds: "seconds",
  day: "days",
  days: "days",
  hour: "hours",
  hours: "hours",
  minute: "minutes",
  minutes: "minutes",
  second: "seconds",
  seconds: "seconds",
  month: "months",
  months: "months",
  year: "years",
  years: "years",
  week: "weeks",
  weeks: "weeks",
};

interface Ctx {
  bindings: BindingSpec[];
}

function translateFragment(sql: string, ctx: Ctx): string {
  let out = "";
  let i = 0;
  const n = sql.length;

  const peekWord = (pos: number): string => {
    let j = pos;
    while (j < n && /\s/.test(sql[j])) j += 1;
    let word = "";
    while (j < n && isIdentChar(sql[j])) {
      word += sql[j];
      j += 1;
    }
    return word.toLowerCase();
  };

  while (i < n) {
    const ch = sql[i];

    if (ch === "'") {
      const end = literalEnd(sql, i);
      out += sql.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '"') {
      const close = sql.indexOf('"', i + 1);
      const end = close < 0 ? n : close + 1;
      out += sql.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      const eol = sql.indexOf("\n", i);
      const end = eol < 0 ? n : eol;
      out += sql.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      const close = sql.indexOf("*/", i + 2);
      const end = close < 0 ? n : close + 2;
      out += sql.slice(i, end);
      i = end;
      continue;
    }

    // Parametr $n
    if (ch === "$" && /\d/.test(sql[i + 1] ?? "")) {
      let j = i + 1;
      while (j < n && /\d/.test(sql[j])) j += 1;
      const index = Number(sql.slice(i + 1, j)) - 1;
      ctx.bindings.push({ kind: "param", index });
      out += "?";
      i = j;
      continue;
    }

    // Rzutowanie ::
    if (ch === ":" && sql[i + 1] === ":") {
      const cast = readCastType(sql, i + 2);
      if (!cast) throw new DialectError(`Nieznane rzutowanie przy pozycji ${i}.`);
      const start = operandStart(out);
      const operand = out.slice(start).trimEnd();
      if (cast.type === "interval") {
        // (expr)::interval po + / -: datetime(lewy, '±' || expr)
        const work = out.slice(0, start).trimEnd();
        const op = work.slice(-1);
        if (op !== "+" && op !== "-") {
          throw new DialectError("(…)::interval bez operatora + / - — poza zakresem translatora.");
        }
        const rest = work.slice(0, -1);
        const leftStart = operandStart(rest);
        const left = rest.slice(leftStart).trim();
        // SQLite nie zna jednostki 'milliseconds' w modyfikatorach
        // datetime() — wzorzec (X || ' milliseconds') przepisujemy na
        // ((X) * 0.001 || ' seconds'), zanim powstanie cichy NULL.
        let intervalOperand = operand;
        const msMatch = /^\(\s*([\s\S]+?)\s*\|\|\s*' milliseconds?'\)$/.exec(operand);
        if (msMatch) {
          // Nawias na samym iloczynie jest konieczny: w SQLite || wiąże
          // mocniej niż *, odwrotnie niż w PostgreSQL.
          intervalOperand = `((${msMatch[1]}) * 0.001) || ' seconds'`;
        } else if (/\|\|\s*' milliseconds?'/.test(operand)) {
          throw new DialectError("(…)::interval z ' milliseconds' w nieobsługiwanej formie.");
        }
        out = rest.slice(0, leftStart) +
          `datetime(${left}, '${op}' || ${intervalOperand})`;
        i = cast.end;
        continue;
      }
      out = out.slice(0, start) + applyCast(operand, cast.type);
      i = cast.end;
      continue;
    }

    if (isIdentStart(ch)) {
      let j = i;
      while (j < n && isIdentChar(sql[j])) j += 1;
      const word = sql.slice(i, j);
      const lower = word.toLowerCase();

      if (lower === "now" && sql[j] === "(" && sql[j + 1] === ")") {
        out += NOW_EXPR;
        i = j + 2;
        continue;
      }
      if (lower === "current_timestamp") {
        out += NOW_EXPR;
        i = j;
        continue;
      }
      if (lower === "current_date") {
        out += "date('now')";
        i = j;
        continue;
      }

      if (lower === "interval") {
        // (operand) (+|-) interval 'N unit'
        let k = j;
        while (k < n && /\s/.test(sql[k])) k += 1;
        if (sql[k] !== "'") {
          throw new DialectError("interval bez literału — poza zakresem translatora.");
        }
        const end = literalEnd(sql, k);
        const literal = sql.slice(k + 1, end - 1);
        const m = /^(-?\d+)\s+([a-z]+)$/i.exec(literal.trim());
        if (!m || !INTERVAL_UNITS[m[2].toLowerCase()]) {
          throw new DialectError(`interval '${literal}' — poza zakresem translatora.`);
        }
        const unitKey = m[2].toLowerCase();
        const amount = unitKey.startsWith("millisecond")
          ? Number(m[1]) / 1000
          : Number(m[1]);
        const unit = INTERVAL_UNITS[unitKey];
        // Układ na wyjściu: "… OPERAND (+|-) " — operator jest ostatni.
        const work = out.trimEnd();
        const op = work.slice(-1);
        if (op !== "+" && op !== "-") {
          throw new DialectError("interval bez operatora + / - — poza zakresem translatora.");
        }
        const rest = work.slice(0, -1);
        const start = operandStart(rest);
        const operand = rest.slice(start).trim();
        const sign = (op === "-" ? -amount : amount).toString();
        out = rest.slice(0, start) +
          `datetime(${operand}, '${sign} ${unit}')`;
        i = end;
        continue;
      }

      if (lower === "date_trunc") {
        let k = j;
        while (k < n && /\s/.test(sql[k])) k += 1;
        if (sql[k] !== "(") throw new DialectError("date_trunc bez nawiasu.");
        const { inner, end } = readBalanced(sql, k);
        const comma = inner.indexOf(",");
        const unitRaw = inner.slice(0, comma).trim().replace(/^'|'$/g, "");
        const expr = translateFragment(inner.slice(comma + 1).trim(), ctx);
        const unit = unitRaw.toLowerCase();
        const fmt: Record<string, string> = {
          month: "%Y-%m-01T00:00:00.000Z",
          day: "%Y-%m-%dT00:00:00.000Z",
          year: "%Y-01-01T00:00:00.000Z",
          hour: "%Y-%m-%dT%H:00:00.000Z",
          minute: "%Y-%m-%dT%H:%M:00.000Z",
          second: "%Y-%m-%dT%H:%M:%S.000Z",
        };
        if (!fmt[unit]) throw new DialectError(`date_trunc('${unit}') — poza zakresem translatora.`);
        out += `strftime('${fmt[unit]}', ${expr})`;
        i = end;
        continue;
      }

      if (lower === "extract") {
        let k = j;
        while (k < n && /\s/.test(sql[k])) k += 1;
        if (sql[k] !== "(") throw new DialectError("extract bez nawiasu.");
        const { inner, end } = readBalanced(sql, k);
        const fromMatch = /^([a-z_]+)\s+from\s+([\s\S]+)$/i.exec(inner.trim());
        if (!fromMatch) throw new DialectError("extract bez FROM.");
        const field = fromMatch[1].toLowerCase();
        const expr = translateFragment(fromMatch[2].trim(), ctx);
        switch (field) {
          case "epoch":
            out += `unixepoch(${expr}, 'subsec')`;
            break;
          case "year":
            out += `CAST(strftime('%Y', ${expr}) AS INTEGER)`;
            break;
          case "month":
            out += `CAST(strftime('%m', ${expr}) AS INTEGER)`;
            break;
          case "day":
            out += `CAST(strftime('%d', ${expr}) AS INTEGER)`;
            break;
          case "hour":
            out += `CAST(strftime('%H', ${expr}) AS INTEGER)`;
            break;
          case "minute":
            out += `CAST(strftime('%M', ${expr}) AS INTEGER)`;
            break;
          case "second":
            out += `CAST(strftime('%S', ${expr}) AS INTEGER)`;
            break;
          case "dow":
            out += `CAST(strftime('%w', ${expr}) AS INTEGER)`;
            break;
          case "doy":
            out += `CAST(strftime('%j', ${expr}) AS INTEGER)`;
            break;
          case "quarter":
            out += `((CAST(strftime('%m', ${expr}) AS INTEGER) + 2) / 3)`;
            break;
          default:
            throw new DialectError(`extract(${field}) — poza zakresem translatora.`);
        }
        i = end;
        continue;
      }

      if (lower === "to_char") {
        let k = j;
        while (k < n && /\s/.test(sql[k])) k += 1;
        if (sql[k] !== "(") throw new DialectError("to_char bez nawiasu.");
        const { inner, end } = readBalanced(sql, k);
        // ostatni przecinek na poziomie 0 oddziela format
        let depth = 0;
        let comma = -1;
        for (let p = 0; p < inner.length; p += 1) {
          const c = inner[p];
          if (c === "'") {
            p = literalEnd(inner, p) - 1;
            continue;
          }
          if (c === "(") depth += 1;
          else if (c === ")") depth -= 1;
          else if (c === "," && depth === 0) comma = p;
        }
        if (comma < 0) throw new DialectError("to_char bez formatu.");
        const expr = translateFragment(inner.slice(0, comma).trim(), ctx);
        const fmtRaw = inner.slice(comma + 1).trim();
        const fmtMatch = /^'((?:[^']|'')*)'$/.exec(fmtRaw);
        if (!fmtMatch) throw new DialectError("to_char z formatem nieliterałowym.");
        const fmt = fmtMatch[1]
          .replace(/YYYY/g, "%Y")
          .replace(/MM/g, "%m")
          .replace(/DD/g, "%d")
          .replace(/HH24/g, "%H")
          .replace(/MI/g, "%M")
          .replace(/SS/g, "%S");
        if (/[A-Za-z]/.test(fmt.replace(/%[YmdHMS]/g, ""))) {
          throw new DialectError(`to_char format '${fmtMatch[1]}' — poza zakresem translatora.`);
        }
        out += `strftime('${fmt}', ${expr})`;
        i = end;
        continue;
      }

      if (lower === "filter") {
        // agg(args) filter (where cond) — agg(args) jest już na wyjściu.
        let k = j;
        while (k < n && /\s/.test(sql[k])) k += 1;
        if (sql[k] === "(") {
          const { inner, end } = readBalanced(sql, k);
          const condMatch = /^\s*where\s+([\s\S]+)$/i.exec(inner);
          if (condMatch) {
            const cond = translateFragment(condMatch[1].trim(), ctx);
            const trimmed = out.trimEnd();
            if (!trimmed.endsWith(")")) {
              throw new DialectError("filter (where) bez agregatu przed nim.");
            }
            // znajdź wywoływaną funkcję agregującą na końcu wyjścia
            let depth = 0;
            let p = trimmed.length - 1;
            while (p >= 0) {
              if (trimmed[p] === ")") depth += 1;
              else if (trimmed[p] === "(") {
                depth -= 1;
                if (depth === 0) break;
              }
              p -= 1;
            }
            let q = p - 1;
            while (q >= 0 && /[A-Za-z0-9_]/.test(trimmed[q])) q -= 1;
            const fn = trimmed.slice(q + 1, p).toLowerCase();
            const args = trimmed.slice(p + 1, trimmed.length - 1);
            if (!["count", "sum", "avg", "min", "max"].includes(fn)) {
              throw new DialectError(`filter (where) po ${fn}() — poza zakresem translatora.`);
            }
            const innerExpr = fn === "count" && args.trim() === "*" ? "1" : args;
            out = trimmed.slice(0, q + 1) +
              `${fn}(case when ${cond} then ${innerExpr} end)`;
            i = end;
            continue;
          }
        }
        out += word;
        i = j;
        continue;
      }

      if (lower === "any" || lower === "all") {
        if (lower === "all") {
          // Jedyna forma w kodzie: kolumna <> all($n::typ[]) — czyli
          // „różne od każdego" = NOT IN. Inne formy all() odrzucamy.
          let k = j;
          while (k < n && /\s/.test(sql[k])) k += 1;
          if (sql[k] === "(") {
            const { inner, end } = readBalanced(sql, k);
            const paramMatch = /^\$(\d+)(::[a-zA-Z0-9_[\] ]+)?$/.exec(inner.trim());
            const tail = out.trimEnd();
            const opMatch = /(<>|!=)\s*$/.exec(tail);
            if (paramMatch && opMatch) {
              ctx.bindings.push({
                kind: "arrayParam",
                index: Number(paramMatch[1]) - 1,
              });
              out = tail.slice(0, tail.length - opMatch[0].length).trimEnd() +
                ` not in (${ARRAY_TOKEN})`;
              i = end;
              continue;
            }
          }
          throw new DialectError("all(...) poza formą <> all($n) — poza zakresem translatora.");
        }
        let k = j;
        while (k < n && /\s/.test(sql[k])) k += 1;
        if (sql[k] !== "(") {
          out += word;
          i = j;
          continue;
        }
        const { inner, end } = readBalanced(sql, k);
        const innerTrim = inner.trim();
        const paramMatch = /^\$(\d+)(::[a-zA-Z0-9_[\] ]+)?$/.exec(innerTrim);
        // Oczekiwany ogon wyjścia: OPERAND (=|<>|!=)
        const tail = out.trimEnd();
        const opMatch = /(<>|!=|=)\s*$/.exec(tail);
        if (paramMatch) {
          if (!opMatch) throw new DialectError("any($n) bez operatora = / <>.");
          const negated = opMatch[1] !== "=";
          ctx.bindings.push({ kind: "arrayParam", index: Number(paramMatch[1]) - 1 });
          out = tail.slice(0, tail.length - opMatch[0].length).trimEnd() +
            ` ${negated ? "not in" : "in"} (${ARRAY_TOKEN})`;
          i = end;
          continue;
        }
        // any(kolumna) — przynależność do tablicy JSON: exists(json_each)
        if (!opMatch || opMatch[1] !== "=") {
          throw new DialectError("any(kolumna) obsługiwane tylko z operatorem =.");
        }
        const before = tail.slice(0, tail.length - opMatch[0].length);
        const start = operandStart(before);
        const operand = before.slice(start).trim();
        const colExpr = translateFragment(innerTrim, ctx);
        if (/\?/.test(colExpr)) {
          throw new DialectError("any(kolumna) z parametrem w wyrażeniu kolumny — poza zakresem.");
        }
        out = before.slice(0, start) +
          `exists (select 1 from json_each(${colExpr}) where json_each.value = ${operand})`;
        i = end;
        continue;
      }

      if (lower === "ilike") {
        out += "like";
        i = j;
        continue;
      }

      if (lower === "for" && peekWord(j) === "update") {
        // for update [of a, b] [skip locked | nowait] — w D1 serializuje
        // silnik + mutex klienta; frazę usuwamy.
        let k = j;
        while (k < n && /\s/.test(sql[k])) k += 1;
        while (k < n && isIdentChar(sql[k])) k += 1; // update
        let probe = k;
        while (probe < n && /\s/.test(sql[probe])) probe += 1;
        if (sql.slice(probe, probe + 2).toLowerCase() === "of" &&
            !isIdentChar(sql[probe + 2] ?? "")) {
          probe += 2;
          // lista kolumn/tabel do przecinka na poziomie 0, ')' lub słowa kluczowego końca
          while (probe < n) {
            const c = sql[probe];
            if (c === "," || isIdentChar(c) || c === "." || /\s/.test(c)) {
              probe += 1;
              continue;
            }
            break;
          }
          k = probe;
        }
        const rest = sql.slice(k).trimStart().toLowerCase();
        if (rest.startsWith("skip locked")) k = sql.length - (sql.slice(k).trimStart().length - "skip locked".length) + 0;
        else if (rest.startsWith("nowait")) k = sql.length - (sql.slice(k).trimStart().length - "nowait".length) + 0;
        i = k;
        continue;
      }

      if (lower === "distinct" && peekWord(j) === "on") {
        throw new DialectError("distinct on — zapytanie wymaga ręcznego przepisania pod D1.");
      }
      if (lower === "lateral") {
        throw new DialectError("lateral join — zapytanie wymaga ręcznego przepisania pod D1.");
      }

      if (lower === "at" && peekWord(j) === "time") {
        // X at time zone '...' — przybliżenie UTC (znane miejsca port
        // liczy dokładną strefę po stronie JS); frazę usuwamy.
        let k = j;
        while (k < n && /\s/.test(sql[k])) k += 1;
        while (k < n && isIdentChar(sql[k])) k += 1; // time
        while (k < n && /\s/.test(sql[k])) k += 1;
        if (peekWord(k) !== "zone") {
          out += word;
          i = j;
          continue;
        }
        while (k < n && isIdentChar(sql[k])) k += 1; // zone
        while (k < n && /\s/.test(sql[k])) k += 1;
        if (sql[k] === "'") k = literalEnd(sql, k);
        i = k;
        continue;
      }

      if (lower === "true" || lower === "false") {
        const tail = out.trimEnd().toLowerCase();
        if (/(^|\s)(is|not)$/.test(tail)) {
          out += word; // IS TRUE / IS NOT TRUE — SQLite wspiera natywnie
        } else {
          out += lower === "true" ? "1" : "0";
        }
        i = j;
        continue;
      }

      if (lower === "greatest") {
        // PG greatest/least ↔ SQLite max/min wieloargumentowe (różnica:
        // PG zwraca NULL przy dowolnym NULL — wywołania w kodzie i tak
        // owijają argumenty w coalesce; patrz docs/D1_PORT.md).
        out += "max";
        i = j;
        continue;
      }
      if (lower === "least") {
        out += "min";
        i = j;
        continue;
      }
      if (lower === "jsonb_agg" || lower === "json_agg" || lower === "array_agg") {
        out += "json_group_array";
        i = j;
        continue;
      }
      if (lower === "jsonb_build_object" || lower === "json_build_object") {
        out += "json_object";
        i = j;
        continue;
      }
      if (lower === "jsonb_array_elements" || lower === "json_array_elements") {
        out += "json_each";
        i = j;
        continue;
      }
      if (lower === "string_agg") {
        out += "group_concat";
        i = j;
        continue;
      }
      if (
        lower.startsWith("pg_") ||
        lower === "set_config" ||
        lower === "hashtext" ||
        lower === "current_setting"
      ) {
        throw new DialectError(
          `${lower} — obsługiwane przez adapter na poziomie polecenia, nie w translatorze.`,
        );
      }

      out += word;
      i = j;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

export function translatePgToSqlite(sql: string): TranslatedSql {
  const ctx: Ctx = { bindings: [] };
  const translated = translateFragment(sql, ctx);
  return { sql: translated, bindings: ctx.bindings };
}

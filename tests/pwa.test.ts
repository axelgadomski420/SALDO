import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { inflateSync } from "node:zlib";

import {
  MAX_OFFLINE_QUEUE,
  PALETTES,
  PWA_CACHE_VERSION,
  PWA_SHELL_URLS,
  THEMES,
  THEME_COOKIE,
  buildManifest,
  classifyRequest,
  contrastRatio,
  dedupeOfflineQueue,
  isCacheableResponse,
  meetsContrast,
  normalizeTheme,
  offlineSyncOutcome,
  parseHex,
  relativeLuminance,
  validateOfflineMutation,
  type OfflineMutation,
  type PaletteName,
} from "../src/domain/pwa.ts";
import { ICON_SIZES, renderIconPng } from "../src/server/pwa/icon.ts";

test("manifest PL/EN: tożsamość, ikony any+maskable, shortcuts, lang", () => {
  for (const locale of ["pl", "en"] as const) {
    const manifest = buildManifest(locale);
    assert.equal(manifest.name, "SALDO — Autonomous Financial Intelligence");
    assert.equal(manifest.short_name, "SALDO");
    assert.equal(manifest.id, "/");
    assert.equal(manifest.start_url, "/");
    assert.equal(manifest.scope, "/");
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.orientation, "any");
    assert.equal(manifest.dir, "ltr");
    assert.equal(manifest.background_color, "#0a0c10");
    assert.equal(manifest.theme_color, "#0a0c10");
    assert.deepEqual(manifest.categories, ["finance", "business", "productivity"]);
    assert.ok(manifest.description.length > 0);

    for (const size of [72, 96, 128, 144, 152, 192, 384, 512]) {
      const icon = manifest.icons.find(
        (candidate) => candidate.src === `/api/pwa/icon/${size}`,
      );
      assert.ok(icon, `brak ikony ${size}`);
      assert.equal(icon.sizes, `${size}x${size}`);
      assert.equal(icon.type, "image/png");
      assert.equal(icon.purpose, "any");
    }
    for (const size of [192, 512]) {
      const icon = manifest.icons.find(
        (candidate) =>
          candidate.src === `/api/pwa/icon/${size}?maskable=1` &&
          candidate.purpose === "maskable",
      );
      assert.ok(icon, `brak ikony maskable ${size}`);
      assert.equal(icon.sizes, `${size}x${size}`);
      assert.equal(icon.type, "image/png");
    }
    assert.ok(
      manifest.icons.some(
        (icon) =>
          icon.src === "/icons/icon.svg" &&
          icon.sizes === "any" &&
          icon.type === "image/svg+xml" &&
          icon.purpose === "any",
      ),
    );

    assert.deepEqual(
      manifest.shortcuts.map((shortcut) => shortcut.url),
      ["/briefing", "/documents", "/invoices"],
    );
    for (const shortcut of manifest.shortcuts) {
      assert.ok(shortcut.name.length > 0);
      assert.ok(shortcut.icons.some((icon) => icon.sizes === "192x192"));
    }
  }

  assert.equal(buildManifest("pl").lang, "pl-PL");
  assert.equal(buildManifest("en").lang, "en");
  assert.notEqual(buildManifest("pl").description, buildManifest("en").description);
  assert.equal(buildManifest("pl").shortcuts[1].name, "Dokumenty");
  assert.equal(buildManifest("en").shortcuts[1].name, "Documents");
  assert.equal(buildManifest("pl").shortcuts[2].name, "Faktury");
  assert.equal(buildManifest("en").shortcuts[2].name, "Invoices");
});

test("classifyRequest: /api nigdy do cache, metody, static, nawigacje, cross-origin", () => {
  // API zawsze network-only — także ikony PNG i metody inne niż GET.
  assert.equal(classifyRequest("/api/invoices"), "api-network-only");
  assert.equal(classifyRequest("/api/pwa/icon/192"), "api-network-only");
  assert.equal(classifyRequest("/api/invoices", "POST"), "api-network-only");
  assert.equal(classifyRequest("/api"), "api-network-only");

  assert.equal(classifyRequest("/invoices", "POST"), "network-only");
  assert.equal(classifyRequest("/invoices", "DELETE"), "network-only");

  assert.equal(classifyRequest("/_next/static/chunks/main-abc123.js"), "static-cache");
  assert.equal(classifyRequest("/icons/icon.svg"), "shell-cache");
  assert.equal(classifyRequest("/manifest.webmanifest"), "shell-cache");
  assert.equal(classifyRequest("/offline"), "shell-cache");

  assert.equal(classifyRequest("/"), "navigation-network-first");
  assert.equal(classifyRequest("/briefing"), "navigation-network-first");
  assert.equal(classifyRequest("/invoices/123?tab=lines"), "navigation-network-first");

  assert.equal(classifyRequest("/files/report.pdf"), "network-only");
  assert.equal(classifyRequest("/images/photo.png"), "network-only");

  // Pełny URL: same-origin klasyfikowany po ścieżce, cross-origin network-only.
  assert.equal(
    classifyRequest("https://saldo.example/api/invoices", "GET", "https://saldo.example"),
    "api-network-only",
  );
  assert.equal(
    classifyRequest("https://evil.example/api/invoices", "GET", "https://saldo.example"),
    "network-only",
  );
  assert.equal(
    classifyRequest(new URL("https://cdn.example/_next/static/x.js"), "GET", "https://saldo.example"),
    "network-only",
  );
  assert.equal(
    classifyRequest(new URL("https://saldo.example/briefing"), "GET", "https://saldo.example"),
    "navigation-network-first",
  );
});

test("isCacheableResponse: tylko 200 bez no-store/private", () => {
  assert.equal(isCacheableResponse(200), true);
  assert.equal(isCacheableResponse(200, new Headers()), true);
  assert.equal(isCacheableResponse(200, { "Cache-Control": "public, max-age=3600" }), true);
  assert.equal(isCacheableResponse(200, { "cache-control": "no-store" }), false);
  assert.equal(isCacheableResponse(200, { "Cache-Control": "private, max-age=0" }), false);
  assert.equal(
    isCacheableResponse(200, new Headers({ "cache-control": "no-cache, private" })),
    false,
  );
  assert.equal(isCacheableResponse(201), false);
  assert.equal(isCacheableResponse(301), false);
  assert.equal(isCacheableResponse(404), false);
  assert.equal(isCacheableResponse(500), false);
});

const validMutation = {
  id: "mut-1234-abcd",
  kind: "note",
  text: "  Zadzwonić do księgowej  ",
  createdAt: "2026-12-14T00:30:00+01:00",
};

test("validateOfflineMutation: normalizacja i błędy PL", () => {
  const normalized = validateOfflineMutation(validMutation);
  assert.equal(normalized.id, "mut-1234-abcd");
  assert.equal(normalized.kind, "note");
  assert.equal(normalized.text, "Zadzwonić do księgowej");
  assert.equal(normalized.createdAt, "2026-12-13T23:30:00.000Z");

  assert.throws(() => validateOfflineMutation(null), /mutacja offline/);
  assert.throws(() => validateOfflineMutation({ ...validMutation, id: "krótki" }), /identyfikator/);
  assert.throws(
    () => validateOfflineMutation({ ...validMutation, id: "ma spacje i znaki!" }),
    /identyfikator/,
  );
  assert.throws(
    () => validateOfflineMutation({ ...validMutation, id: "a".repeat(65) }),
    /identyfikator/,
  );
  // Financial kinds are forbidden offline with the explicit ban
  // message (Premium Masterpiece) — never a generic kind error.
  assert.throws(() => validateOfflineMutation({ ...validMutation, kind: "payment" }), /nie działają offline/);
  assert.throws(() => validateOfflineMutation({ ...validMutation, kind: "magic" }), /rodzaj/);
  assert.throws(() => validateOfflineMutation({ ...validMutation, text: "   " }), /Tekst/);
  assert.throws(
    () => validateOfflineMutation({ ...validMutation, text: "x".repeat(2001) }),
    /Tekst/,
  );
  assert.throws(
    () => validateOfflineMutation({ ...validMutation, createdAt: "14.12.2026" }),
    /data/,
  );
  assert.throws(
    () => validateOfflineMutation({ ...validMutation, createdAt: "2026-02-30T10:00:00Z" }),
    /data/,
  );
  assert.equal(
    validateOfflineMutation({ ...validMutation, text: "x".repeat(2000) }).text.length,
    2000,
  );
});

test("dedupeOfflineQueue: pierwszy wygrywa; offlineSyncOutcome", () => {
  const first: OfflineMutation = {
    id: "aaaaaaaa",
    kind: "note",
    text: "pierwsza",
    createdAt: "2026-12-14T00:00:00.000Z",
  };
  const duplicate: OfflineMutation = { ...first, text: "druga" };
  const other: OfflineMutation = { ...first, id: "bbbbbbbb", kind: "document-draft" };
  const deduped = dedupeOfflineQueue([first, duplicate, other, first]);
  assert.deepEqual(deduped, [first, other]);
  assert.equal(MAX_OFFLINE_QUEUE, 50);

  assert.equal(offlineSyncOutcome(null, first), "created");
  assert.equal(offlineSyncOutcome({ kind: "note", text: "pierwsza" }, first), "duplicate");
  assert.equal(offlineSyncOutcome({ kind: "note", text: "inna" }, first), "conflict");
  assert.equal(
    offlineSyncOutcome({ kind: "document-draft", text: "pierwsza" }, first),
    "conflict",
  );
});

test("kontrast WCAG: znane pary, parseHex, progi AA/AAA", () => {
  assert.deepEqual(parseHex("#4fd8c8"), { r: 0x4f, g: 0xd8, b: 0xc8 });
  assert.deepEqual(parseHex("#fff"), { r: 255, g: 255, b: 255 });
  assert.throws(() => parseHex("#12"), /kolor hex/);
  assert.throws(() => parseHex("turkusowy"), /kolor hex/);

  assert.equal(relativeLuminance("#000000"), 0);
  assert.ok(Math.abs(relativeLuminance("#ffffff") - 1) < 1e-9);
  assert.ok(Math.abs(contrastRatio("#000000", "#ffffff") - 21) < 1e-9);
  assert.ok(Math.abs(contrastRatio("#ffffff", "#000000") - 21) < 1e-9);
  assert.ok(Math.abs(contrastRatio("#4fd8c8", "#4fd8c8") - 1) < 1e-9);

  // #767676 na bieli to klasyczne ~4.54 (AA tekst normalny), #777777 ~4.48.
  assert.equal(meetsContrast("#767676", "#ffffff"), true);
  assert.equal(meetsContrast("#777777", "#ffffff"), false);
  assert.equal(meetsContrast("#777777", "#ffffff", { largeText: true }), true);
  assert.equal(meetsContrast("#595959", "#ffffff", { level: "AAA" }), true);
  assert.equal(meetsContrast("#767676", "#ffffff", { level: "AAA" }), false);
  assert.equal(meetsContrast("#767676", "#ffffff", { level: "AAA", largeText: true }), true);
});

test("PALETTES: wszystkie pary tekstowe AA ≥4.5, kontrolki/fokus ≥3", () => {
  const textRoles = ["text", "muted", "accent", "danger", "warning", "success"] as const;
  for (const name of Object.keys(PALETTES) as PaletteName[]) {
    const palette = PALETTES[name];
    for (const role of textRoles) {
      for (const surface of ["bg", "panel"] as const) {
        const ratio = contrastRatio(palette[role], palette[surface]);
        assert.ok(
          ratio >= 4.5,
          `${name}: ${role} (${palette[role]}) na ${surface} (${palette[surface]}) = ${ratio.toFixed(2)} < 4.5`,
        );
      }
    }
    const onAccent = contrastRatio(palette.onAccent, palette.accent);
    assert.ok(onAccent >= 4.5, `${name}: onAccent na accent = ${onAccent.toFixed(2)} < 4.5`);
    for (const role of ["controlBorder", "focus"] as const) {
      for (const surface of ["bg", "panel"] as const) {
        const ratio = contrastRatio(palette[role], palette[surface]);
        assert.ok(
          ratio >= 3,
          `${name}: ${role} (${palette[role]}) na ${surface} = ${ratio.toFixed(2)} < 3`,
        );
      }
    }
  }

  // Kierunek premium i ustalone wartości bazowe.
  assert.equal(PALETTES.dark.bg, "#0a0c10");
  assert.equal(PALETTES.dark.panel, "#12151c");
  assert.equal(PALETTES.dark.text, "#f2f4f8");
  assert.equal(PALETTES.dark.muted, "#9aa3b2");
  assert.equal(PALETTES.dark.accent, "#4fd8c8");
  assert.equal(PALETTES.dark.onAccent, "#06231f");
  assert.equal(PALETTES.light.bg, "#f6f7f9");
  assert.equal(PALETTES.light.panel, "#ffffff");
  assert.equal(PALETTES.light.text, "#10131a");
  assert.equal(PALETTES.light.muted, "#4d5665");
  assert.equal(PALETTES.light.accent, "#0a6e61");
  assert.equal(PALETTES.light.onAccent, "#ffffff");
  assert.equal(PALETTES.light.danger, "#b42318");
  assert.equal(PALETTES.contrast.bg, "#000000");
  assert.equal(PALETTES.contrast.panel, "#000000");
  assert.equal(PALETTES.contrast.text, "#ffffff");
  assert.equal(PALETTES.contrast.muted, "#e8e8e8");
  assert.equal(PALETTES.contrast.accent, "#00e5cc");
  assert.equal(PALETTES.contrast.onAccent, "#000000");
  assert.equal(PALETTES.contrast.danger, "#ff8080");
  assert.equal(PALETTES.contrast.focus, "#ffff00");
  assert.equal(PALETTES.contrast.controlBorder, "#ffffff");
});

test("normalizeTheme i cookie motywu", () => {
  assert.deepEqual([...THEMES], ["system", "light", "dark", "contrast"]);
  assert.equal(THEME_COOKIE, "saldo_theme");
  assert.equal(normalizeTheme("dark"), "dark");
  assert.equal(normalizeTheme(" light "), "light");
  assert.equal(normalizeTheme("CONTRAST"), "contrast");
  assert.equal(normalizeTheme("system"), "system");
  assert.equal(normalizeTheme(undefined), "system");
  assert.equal(normalizeTheme(null), "system");
  assert.equal(normalizeTheme(42), "system");
  assert.equal(normalizeTheme("sepia"), "system");
});

function pngDimensions(png: Buffer): { width: number; height: number } {
  assert.deepEqual(
    [...png.subarray(0, 8)],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    "sygnatura PNG",
  );
  assert.equal(png.toString("ascii", 12, 16), "IHDR");
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

function pngCornerAlpha(png: Buffer): number {
  const idatParts: Buffer[] = [];
  let offset = 8;
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    if (type === "IDAT") idatParts.push(png.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idatParts));
  // Pierwszy wiersz: bajt filtra, potem piksel (0,0) RGBA — alfa na pozycji 4.
  return raw[4];
}

test("renderIconPng: sygnatura, IHDR, maskable vs any, zły rozmiar", () => {
  assert.deepEqual([...ICON_SIZES], [72, 96, 128, 144, 152, 180, 192, 384, 512]);
  for (const size of [72, 192, 512]) {
    const png = renderIconPng(size);
    assert.deepEqual(pngDimensions(png), { width: size, height: size });
    // Wariant any: róg poza promieniem zaokrąglenia jest przezroczysty.
    assert.equal(pngCornerAlpha(png), 0);
  }
  const any = renderIconPng(192);
  const maskable = renderIconPng(192, { maskable: true });
  assert.deepEqual(pngDimensions(maskable), { width: 192, height: 192 });
  assert.equal(any.equals(maskable), false);
  // Maskable: pełny kwadrat, róg w pełni kryjący.
  assert.equal(pngCornerAlpha(maskable), 255);
  // Determinizm.
  assert.equal(renderIconPng(192).equals(any), true);

  assert.throws(() => renderIconPng(100), /rozmiar ikony/);
  assert.throws(() => renderIconPng(0), /rozmiar ikony/);
  assert.throws(() => renderIconPng(-192), /rozmiar ikony/);
});

test("public/sw.js: zakaz cache /api, powłoka, push, sync, SKIP_WAITING", () => {
  const sw = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");

  // Wersja cache zsynchronizowana z domeną i cała powłoka w precache.
  assert.ok(sw.includes(`"${PWA_CACHE_VERSION}"`));
  for (const url of PWA_SHELL_URLS) {
    assert.ok(sw.includes(`"${url}"`), `sw.js nie precache'uje ${url}`);
  }

  // api-network-only: stała API_PREFIX i wczesny return przed cache.put.
  assert.ok(sw.includes('const API_PREFIX = "/api/";'));
  assert.ok(sw.includes("api-network-only"));
  const apiCheckIndex = sw.indexOf("url.pathname.startsWith(API_PREFIX)");
  const firstCachePutIndex = sw.indexOf("cache.put");
  assert.ok(apiCheckIndex > -1, "brak sprawdzenia API_PREFIX w handlerze fetch");
  assert.ok(firstCachePutIndex > -1, "brak cache.put dla statyków/manifestu");
  assert.ok(
    apiCheckIndex < firstCachePutIndex,
    "sprawdzenie /api musi poprzedzać każde cache.put",
  );
  const apiBranch = sw.slice(apiCheckIndex, sw.indexOf("return;", apiCheckIndex));
  assert.ok(!apiBranch.includes("cache"), "gałąź /api nie może dotykać cache");
  assert.ok(sw.includes('error: "offline"'));

  // Instalacja nie failuje na pojedynczym URL i nie woła skipWaiting sama.
  assert.ok(sw.includes("Promise.allSettled"));
  assert.equal(sw.match(/self\.skipWaiting\(\)/g)?.length, 1);
  assert.ok(sw.includes("SKIP_WAITING"));

  // Aktywacja sprząta stare cache saldo-* i przejmuje klientów.
  assert.ok(sw.includes('key.startsWith("saldo-")'));
  assert.ok(sw.includes("clients.claim"));

  // Nawigacje network-first z fallbackiem /offline; statyki cache-first.
  assert.ok(sw.includes('caches.match("/offline")'));
  assert.ok(sw.includes("/_next/static/"));

  // Push, kliknięcie notyfikacji i background sync kolejki offline.
  assert.ok(sw.includes('addEventListener("push"'));
  assert.ok(sw.includes("showNotification"));
  assert.ok(sw.includes('addEventListener("notificationclick"'));
  assert.ok(sw.includes('addEventListener("sync"'));
  assert.ok(sw.includes('"saldo-offline-queue"'));
  assert.ok(sw.includes('"saldo-sync-queue"'));
});

test("public/icons/icon.svg: szmaragdowe tło SALDO, biały znak AXUI, title SALDO", () => {
  const svg = readFileSync(new URL("../public/icons/icon.svg", import.meta.url), "utf8");
  assert.ok(svg.includes("<title>SALDO</title>"));
  assert.ok(svg.includes('viewBox="0 0 512 512"'));
  assert.ok(svg.includes("#0a6e4f"));
  assert.ok(svg.includes("#ffffff"));
});

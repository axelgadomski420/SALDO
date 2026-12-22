import assert from "node:assert/strict";
import { test } from "node:test";

import {
  freshnessNotes,
  parseStoredScroll,
  streamHomeStorageKey,
} from "../src/domain/streamHome.ts";

test("streamHomeStorageKey: osobny klucz per organizacja i część stanu", () => {
  assert.equal(streamHomeStorageKey("org-1", "draft"), "saldo:home:draft:org-1");
  assert.equal(streamHomeStorageKey("org-1", "scroll"), "saldo:home:scroll:org-1");
  assert.notEqual(
    streamHomeStorageKey("org-1", "draft"),
    streamHomeStorageKey("org-2", "draft"),
  );
});

test("parseStoredScroll: tylko dodatnie liczby, reszta ignorowana", () => {
  assert.equal(parseStoredScroll("480"), 480);
  assert.equal(parseStoredScroll("480.9"), 480);
  assert.equal(parseStoredScroll("0"), null);
  assert.equal(parseStoredScroll("-5"), null);
  assert.equal(parseStoredScroll("abc"), null);
  assert.equal(parseStoredScroll(""), null);
  assert.equal(parseStoredScroll(null), null);
});

test("freshnessNotes: brak raportu albo status ok = brak paska (zero zgadywania)", () => {
  assert.deepEqual(freshnessNotes(null), []);
  assert.deepEqual(freshnessNotes({ status: "ok", components: {} }), []);
  assert.deepEqual(freshnessNotes({ status: "degraded" }), []);
});

test("freshnessNotes: degraded scheduler i backup dają dwa uczciwe komunikaty, scheduler pierwszy", () => {
  const notes = freshnessNotes({
    status: "degraded",
    components: {
      scheduler: { status: "degraded", detail: "ostatni przebieg 860 min temu" },
      backup: { status: "degraded", detail: "brak udanej kopii zapasowej" },
    },
  });
  assert.equal(notes.length, 2);
  assert.match(notes[0], /Harmonogram zadań/);
  assert.match(notes[1], /kopii zapasowej/);
});

test("freshnessNotes: komponent ok nie generuje komunikatu", () => {
  const notes = freshnessNotes({
    status: "degraded",
    components: {
      scheduler: { status: "ok", detail: "ostatni przebieg 1 min temu" },
      backup: { status: "down", detail: "brak" },
    },
  });
  assert.equal(notes.length, 1);
  assert.match(notes[0], /kopii zapasowej/);
});

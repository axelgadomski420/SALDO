import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CORE_BRAIN_TEMPLATES,
  buildBrainProposal,
  containsIdentifierShape,
  coreBrainUrlProblem,
  isBrainTaskTerminal,
  mapBrainTaskStatus,
  scrubBrainText,
} from "../src/domain/coreBrain.ts";

test("core brain: templates mirror the CORE Brain API seed (CF-8)", () => {
  // Szablony seedowane w CORE (migracja 0003): company-research,
  // market-scan. SALDO nie wysyła szablonów, których mózg nie zna.
  assert.deepEqual(
    CORE_BRAIN_TEMPLATES.map((t) => t.key),
    ["company-research", "market-scan"],
  );
});

test("core brain: scrubber removes personal identifiers from task text", () => {
  const dirty =
    "Sprawa SPR-1: klient Jan Kowalski, PESEL 44051401359, NIP 526-104-08-22, " +
    "tel. +48 601 202 303, e-mail jan.kowalski@example.com, NIP2 5261040822";
  const clean = scrubBrainText(dirty);
  assert.ok(!clean.includes("44051401359"));
  assert.ok(!clean.includes("526-104-08-22"));
  assert.ok(!clean.includes("5261040822"));
  assert.ok(!clean.includes("jan.kowalski@example.com"));
  assert.ok(!clean.includes("601 202 303"));
  assert.ok(clean.includes("SPR-1"));
  assert.ok(clean.includes("Jan Kowalski")); // nazwisko samo w sobie nie jest identyfikatorem liczbowym
  assert.equal(containsIdentifierShape(dirty), true);
  assert.equal(containsIdentifierShape(clean), false);
  assert.equal(containsIdentifierShape("Sprawa SPR-9: odwołanie od decyzji"), false);
});

test("core brain: mission statuses map onto SALDO task statuses", () => {
  assert.equal(mapBrainTaskStatus("queued"), "submitted");
  assert.equal(mapBrainTaskStatus("running"), "running");
  assert.equal(mapBrainTaskStatus("waiting_approval"), "running");
  assert.equal(mapBrainTaskStatus("blocked"), "blocked");
  assert.equal(mapBrainTaskStatus("done"), "completed");
  assert.equal(mapBrainTaskStatus("completed"), "completed");
  assert.equal(mapBrainTaskStatus("failed"), "failed");
  assert.equal(mapBrainTaskStatus("needs_reconciliation"), "failed");
  assert.equal(mapBrainTaskStatus("cancelled"), "failed");
  assert.equal(mapBrainTaskStatus("something-else"), "running");
  assert.equal(isBrainTaskTerminal("completed"), true);
  assert.equal(isBrainTaskTerminal("failed"), true);
  assert.equal(isBrainTaskTerminal("running"), false);
});

test("core brain: production URL guard rejects http and private addresses", () => {
  const prod = true;
  assert.equal(coreBrainUrlProblem("https://core.example.com", prod), null);
  assert.match(coreBrainUrlProblem("http://core.example.com", prod) ?? "", /HTTPS/);
  assert.match(coreBrainUrlProblem("https://127.0.0.1:8787", prod) ?? "", /prywatnej/);
  assert.match(coreBrainUrlProblem("https://192.168.1.10", prod) ?? "", /prywatnej/);
  assert.match(coreBrainUrlProblem("https://10.0.0.5", prod) ?? "", /prywatnej/);
  assert.match(coreBrainUrlProblem("not a url", prod) ?? "", /URL/);
  // Poza produkcją fixture na loopbacku jest dozwolony (testy).
  assert.equal(coreBrainUrlProblem("http://127.0.0.1:3221", false), null);
});

test("core brain: proposal is built from findings and stays a proposal", () => {
  const proposal = buildBrainProposal({
    goal: "Sprawa SPR-7: weryfikacja kontrahenta",
    templateKey: "company-research",
    verificationStatus: "verified",
    findings: [
      { title: "Rejestr KRS", detail: "Spółka aktywna", kind: "source_note" },
      { title: "Biała lista", detail: "Rachunek zgłoszony" },
    ],
  });
  assert.match(proposal.title, /Mózg CORE/);
  assert.match(proposal.detail, /Status weryfikacji w CORE: verified/);
  assert.match(proposal.detail, /Rejestr KRS: Spółka aktywna/);
  assert.match(proposal.detail, /Decyzja należy do człowieka/);

  const empty = buildBrainProposal({
    goal: "Sprawa SPR-8: skan",
    templateKey: "market-scan",
    verificationStatus: null,
    findings: [],
  });
  assert.match(empty.detail, /nie zwrócił ustrukturyzowanych ustaleń/);
  assert.match(empty.detail, /nie jest przedstawiany jako zweryfikowany/);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ECOSYSTEM_APPS,
  ECOSYSTEM_SUMMARY_PL,
  EMPTY_TUTORIAL_FACTS,
  TUTORIAL_STEPS,
  isTutorialStepId,
  tutorialProgress,
  type TutorialFacts,
} from "../src/domain/tutorial.ts";

const ALL_FACTS: TutorialFacts = {
  hasOrganization: true,
  organizationHasTaxId: true,
  hasBankData: true,
  hasInvoice: true,
  hasHumanDecision: true,
  hasDeadlines: true,
  hasMonthPackage: true,
};

test("tutorial: katalog ma 7 kroków, każdy z jedną akcją i ekranem", () => {
  assert.equal(TUTORIAL_STEPS.length, 7);
  for (const step of TUTORIAL_STEPS) {
    assert.ok(step.screenPath.startsWith("/"), step.id);
    assert.ok(step.titlePl.length > 0 && step.titleEn.length > 0, step.id);
    assert.ok(step.outcomePl.length > 0 && step.outcomeEn.length > 0, step.id);
    assert.ok(step.actionPl.length > 0 && step.actionEn.length > 0, step.id);
  }
  assert.deepEqual(
    TUTORIAL_STEPS.map((s) => s.id),
    [
      "calm-home",
      "organization",
      "bank",
      "first-invoice",
      "first-approval",
      "deadlines",
      "month-package",
    ],
  );
});

test("tutorial: brak faktów = nic nie jest zrobione, pierwszy krok czeka", () => {
  const progress = tutorialProgress(EMPTY_TUTORIAL_FACTS, []);
  assert.equal(progress.doneCount, 0);
  assert.equal(progress.percent, 0);
  assert.equal(progress.complete, false);
  assert.equal(progress.nextStep?.id, "calm-home");
});

test("tutorial: wszystkie fakty = 100% i komplet", () => {
  const progress = tutorialProgress(ALL_FACTS, []);
  assert.equal(progress.doneCount, 7);
  assert.equal(progress.percent, 100);
  assert.equal(progress.complete, true);
  assert.equal(progress.nextStep, null);
});

test("tutorial: pominięcie nie liczy się jako zrobione, ale domyka drogę", () => {
  const progress = tutorialProgress(
    { ...EMPTY_TUTORIAL_FACTS, hasOrganization: true },
    ["organization", "bank", "first-invoice", "first-approval", "deadlines", "month-package"],
  );
  assert.equal(progress.doneCount, 1);
  assert.equal(progress.skippedCount, 6);
  assert.equal(progress.percent, 14);
  assert.equal(progress.complete, true);
  assert.equal(progress.nextStep, null);
});

test("tutorial: krok zrobiony naprawdę wygrywa z pominięciem", () => {
  const progress = tutorialProgress(
    { ...EMPTY_TUTORIAL_FACTS, hasInvoice: true },
    ["first-invoice"],
  );
  const step = progress.steps.find((s) => s.id === "first-invoice");
  assert.equal(step?.status, "done");
  assert.equal(progress.skippedCount, 0);
});

test("tutorial: nieznane identyfikatory pominięć są ignorowane", () => {
  const progress = tutorialProgress(EMPTY_TUTORIAL_FACTS, ["nie-ma-takiego", "bank"]);
  assert.equal(progress.skippedCount, 1);
  assert.equal(isTutorialStepId("bank"), true);
  assert.equal(isTutorialStepId("nie-ma-takiego"), false);
  assert.equal(isTutorialStepId(42), false);
});

test("tutorial: przekaz ekosystemu — CORE podstawa, SALDO i Halo jak klocki, bez cen spoza SALDO", () => {
  assert.deepEqual(
    ECOSYSTEM_APPS.map((a) => a.name),
    ["CORE", "SALDO", "Halo"],
  );
  for (const app of ECOSYSTEM_APPS) {
    assert.ok(app.rolePl.length > 0 && app.roleEn.length > 0, app.name);
    assert.ok(!/\d+\s*zł/.test(app.rolePl), `cena w opisie ${app.name}`);
  }
  assert.match(ECOSYSTEM_SUMMARY_PL, /Mamy tu wszystko/);
  const halo = ECOSYSTEM_APPS.find((a) => a.name === "Halo");
  // Uczciwość: rozmowy telefoniczne Halo czekają na mostek głosowy.
  assert.match(halo?.rolePl ?? "", /mostek głosowy/);
});

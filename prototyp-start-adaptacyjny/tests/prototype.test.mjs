import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const core = require('../app.js');

const requiredConsents = {
  privacyAccepted: true,
  termsAccepted: true,
  cookiesAcknowledged: true,
  personalizationLearningConsent: false,
  anonymizedSharedLearningConsent: false
};

function stateAfterPolicies() {
  const state = core.createInitialState();
  const result = core.acceptPolicies(state, requiredConsents);
  assert.equal(result.ok, true);
  return state;
}

function completeBasicForm(state) {
  core.updateForm(state, {
    profileType: 'JDG',
    goal: 'START',
    values: {
      legalName: 'Testowa Działalność',
      contactEmail: 'kontakt@example.invalid',
      taxId: '0000000000'
    }
  });
  return core.proceedFromForm(state, 'complete');
}

test('zgody opcjonalne są domyślnie wyłączone', () => {
  const state = core.createInitialState();
  assert.equal(state.policies.personalizationLearningConsent, false);
  assert.equal(state.policies.anonymizedSharedLearningConsent, false);
});

test('brak wymaganej akceptacji polityk blokuje przejście dalej', () => {
  const state = core.createInitialState();
  const result = core.acceptPolicies(state, {
    ...requiredConsents,
    termsAccepted: false
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'REQUIRED_POLICIES_MISSING');
  assert.equal(state.currentStep, core.STEPS.POLICIES);
});

test('wymagane polityki bez zgód opcjonalnych otwierają samouczek', () => {
  const state = stateAfterPolicies();
  assert.equal(state.currentStep, core.STEPS.TUTORIAL);
  assert.equal(state.policies.personalizationLearningConsent, false);
  assert.equal(state.policies.anonymizedSharedLearningConsent, false);
});

test('samouczek można pominąć, wznowić i ukończyć', () => {
  const state = stateAfterPolicies();
  assert.equal(core.skipTutorial(state).ok, true);
  assert.equal(state.currentStep, core.STEPS.FORM);
  assert.equal(core.resumeTutorial(state).ok, true);
  assert.equal(state.currentStep, core.STEPS.TUTORIAL);
  assert.equal(core.completeTutorial(state).ok, true);
  assert.equal(state.currentStep, core.STEPS.FORM);
});

test('każde pole formularza ma jedno zdanie wyjaśnienia', () => {
  for (const field of core.FORM_FIELDS) {
    assert.ok(field.purpose.length > 20, field.id);
    assert.ok(field.purpose.endsWith('.'), field.id);
  }
});

test('formularz pokazuje tylko pola potrzebne do wybranego celu i profilu', () => {
  const startFields = core.getApplicableFields({ profileType: 'JDG', goal: 'START' }).map((f) => f.id);
  assert.deepEqual(startFields, ['legalName', 'contactEmail', 'taxId']);

  const companyBankKsefFields = core.getApplicableFields({ profileType: 'COMPANY', goal: 'BANK_KSEF' }).map((f) => f.id);
  assert.deepEqual(companyBankKsefFields, [
    'legalName',
    'contactEmail',
    'taxId',
    'registrationId',
    'iban',
    'bankScope',
    'ksefAuthMethod',
    'ksefEnvironment'
  ]);
});

test('niekompletny formularz nie może zostać oznaczony jako kompletny', () => {
  const state = stateAfterPolicies();
  core.completeTutorial(state);
  const result = core.proceedFromForm(state, 'complete');
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'REQUIRED_FORM_FIELDS_MISSING');
  assert.deepEqual(result.missingFieldIds, ['legalName', 'contactEmail', 'taxId']);
  assert.equal(state.currentStep, core.STEPS.FORM);
});

test('formularz można przerwać, a braki pozostają jawne przed wyborem gęstości', () => {
  const state = stateAfterPolicies();
  core.skipTutorial(state);
  core.updateForm(state, { values: { legalName: 'Podmiot Testowy' } });
  const result = core.proceedFromForm(state, 'interrupt');
  assert.equal(result.ok, true);
  assert.equal(state.form.status, 'interrupted');
  assert.deepEqual(result.missingFieldIds, ['contactEmail', 'taxId']);
  assert.equal(state.currentStep, core.STEPS.DENSITY);
});

test('wybór PODSTAWY wymaga potwierdzenia i pokazuje tylko czatową funkcję główną w modelu funkcji', () => {
  const state = stateAfterPolicies();
  core.completeTutorial(state);
  assert.equal(completeBasicForm(state).ok, true);

  const request = core.requestDensityChange(state, 'basics', 'form');
  assert.equal(request.ok, true);
  assert.equal(state.density.current, null);
  assert.deepEqual(core.getVisibleFeatures(state), []);

  const confirmed = core.confirmDensityChange(state);
  assert.equal(confirmed.ok, true);
  assert.equal(state.currentStep, core.STEPS.HOME);
  assert.deepEqual(core.getVisibleFeatures(state).map((f) => f.id), ['documents-invoices']);
});

test('PEŁNA pokazuje wszystkie funkcje, a elementy krytyczne są poza wyborem gęstości', () => {
  const state = stateAfterPolicies();
  core.completeTutorial(state);
  completeBasicForm(state);
  const request = core.requestDensityChange(state, 'full', 'form');
  assert.equal(request.summary.after.length, core.FEATURES.length);
  assert.deepEqual(request.summary.criticalAlwaysVisible, [
    'Decyzje wymagające potwierdzenia',
    'Terminy ustawowe',
    'Ostrzeżenia bezpieczeństwa'
  ]);
  core.confirmDensityChange(state);
  assert.equal(core.getVisibleFeatures(state).length, core.FEATURES.length);
  assert.equal(core.getCriticalItems().length, 3);
});

test('przełączanie gęstości komendami jest potwierdzane i odwracalne przez cofnięcie', () => {
  const state = stateAfterPolicies();
  core.completeTutorial(state);
  completeBasicForm(state);
  core.requestDensityChange(state, 'basics', 'form');
  core.confirmDensityChange(state);
  assert.equal(state.density.current, 'basics');

  let result = core.processCommand(state, 'pokaż wszystko');
  assert.equal(result.ok, true);
  assert.equal(state.density.current, 'basics');
  result = core.processCommand(state, 'potwierdź');
  assert.equal(result.ok, true);
  assert.equal(state.density.current, 'full');

  result = core.processCommand(state, 'przełącz mnie na podstawy');
  assert.equal(result.ok, true);
  assert.equal(state.density.current, 'full');
  result = core.processCommand(state, 'potwierdź');
  assert.equal(result.ok, true);
  assert.equal(state.density.current, 'basics');

  result = core.processCommand(state, 'cofnij');
  assert.equal(result.ok, true);
  assert.equal(state.density.current, 'full');
});

test('geometria i akcent są zamrożone, a komenda zmiany kształtu jest odrzucana', () => {
  const state = stateAfterPolicies();
  assert.equal(Object.isFrozen(core.DESIGN_SYSTEM), true);
  assert.equal(core.DESIGN_SYSTEM.accent, '#0a6e4f');
  assert.equal(core.DESIGN_SYSTEM.geometryLocked, true);
  assert.throws(() => { core.DESIGN_SYSTEM.radiusPx = 0; }, TypeError);
  const result = core.processCommand(state, 'ustaw bardziej kwadratowe rogi');
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'GEOMETRY_LOCKED');
});

test('linia płynności bez danych nie tworzy atrapy, a z danymi buduje punkty', () => {
  const state = core.createInitialState();
  const empty = core.buildLiquidityModel(state.liquiditySeries);
  assert.equal(empty.hasData, false);
  assert.deepEqual(empty.points, []);

  const model = core.setLiquiditySeries(state, [
    { label: 'Start', value: 1000 },
    { label: 'Po wpływach', value: 1500 },
    { label: 'Po płatnościach', value: 1200 }
  ]);
  assert.equal(model.hasData, true);
  assert.equal(model.points.length, 3);
  assert.equal(state.liquiditySeries.length, 3);
});

test('polecenie „zapomnij mnie” wycofuje zgody na uczenie i czyści wartości formularza', () => {
  const state = core.createInitialState();
  core.acceptPolicies(state, {
    ...requiredConsents,
    personalizationLearningConsent: true,
    anonymizedSharedLearningConsent: true
  });
  core.updateForm(state, { values: { legalName: 'Do usunięcia' } });
  const result = core.processCommand(state, 'zapomnij mnie');
  assert.equal(result.ok, true);
  assert.equal(state.policies.personalizationLearningConsent, false);
  assert.equal(state.policies.anonymizedSharedLearningConsent, false);
  assert.deepEqual(state.form.values, {});
});

test('statyczny HTML zawiera wszystkie kroki i nie zaznacza zgód opcjonalnych', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  for (const step of ['policies', 'tutorial', 'form', 'density', 'home']) {
    assert.ok(html.includes(`data-step-panel="${step}"`), step);
  }
  assert.ok(!html.includes('id="personalizationLearningConsent" type="checkbox" checked'));
  assert.ok(!html.includes('id="anonymizedSharedLearningConsent" type="checkbox" checked'));
  assert.ok(html.includes('Decyzje wymagające potwierdzenia') || html.includes('Zawsze widoczne'));
});

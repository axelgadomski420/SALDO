'use strict';

/*
 * Prototyp Startu Adaptacyjnego SALDO.
 * Celowo deterministyczny: brak LLM, brak sieci, brak danych przykładowych.
 * Ta sama logika działa w przeglądarce i w testach Node.
 */

const DESIGN_SYSTEM = Object.freeze({
  entity: 'SALDO',
  accent: '#0a6e4f',
  accentOnSurface: '#ffffff',
  radiusPx: 18,
  controlHeightPx: 44,
  baseFontPx: 16,
  gridGapPx: 16,
  geometryLocked: true,
  allowedDensityValues: Object.freeze(['basics', 'full'])
});

const STEPS = Object.freeze({
  POLICIES: 'policies',
  TUTORIAL: 'tutorial',
  FORM: 'form',
  DENSITY: 'density',
  HOME: 'home'
});

const PROFILE_TYPES = Object.freeze([
  { value: 'PRIVATE', label: 'PRIVATE — osoba prywatna' },
  { value: 'JDG', label: 'JDG — jednoosobowa działalność' },
  { value: 'COMPANY', label: 'COMPANY — spółka' },
  { value: 'FOUNDATION', label: 'FOUNDATION — fundacja / organizacja' }
]);

const GOALS = Object.freeze([
  { value: 'START', label: 'Najpierw podstawowa obsługa SALDO' },
  { value: 'BANK', label: 'Integracja z bankiem' },
  { value: 'KSEF', label: 'Obsługa KSeF' },
  { value: 'BANK_KSEF', label: 'Integracja z bankiem i KSeF' }
]);

const FEATURES = Object.freeze([
  {
    id: 'documents-invoices',
    name: 'Dokumenty i faktury',
    description: 'Wystawianie, odbiór i porządkowanie dokumentów sprzedażowych oraz kosztowych.',
    core: true
  },
  {
    id: 'banking',
    name: 'Bankowość',
    description: 'Podgląd rachunków i przygotowanie operacji w granicach udzielonego dostępu.'
  },
  {
    id: 'ksef',
    name: 'KSeF',
    description: 'Obsługa faktur ustrukturyzowanych i ich statusów.'
  },
  {
    id: 'tax-deadlines',
    name: 'Podatki i terminy',
    description: 'Kalendarz obowiązków oraz status przygotowania rozliczeń.'
  },
  {
    id: 'payroll',
    name: 'Kadry i płace',
    description: 'Dane kadrowe, listy płac i obowiązki wobec pracowników.'
  },
  {
    id: 'counterparties',
    name: 'Kontrahenci',
    description: 'Kartoteka klientów i dostawców używana w dokumentach.'
  },
  {
    id: 'reports',
    name: 'Raporty',
    description: 'Zestawienia finansowe przygotowane na podstawie dostępnych danych.'
  },
  {
    id: 'company-documents',
    name: 'Dokumenty firmowe',
    description: 'Umowy, uchwały i pozostałe dokumenty podmiotu.'
  },
  {
    id: 'automations',
    name: 'Automatyzacje',
    description: 'Reguły przypomnień i powtarzalnych czynności administracyjnych.'
  },
  {
    id: 'integrations',
    name: 'Integracje',
    description: 'Połączenia z bankiem, KSeF i innymi zatwierdzonymi usługami.'
  }
]);

const CRITICAL_ITEMS = Object.freeze([
  {
    id: 'decisions',
    title: 'Decyzje wymagające potwierdzenia',
    emptyText: 'Brak oczekujących decyzji w danych podanych w prototypie.'
  },
  {
    id: 'statutory-deadlines',
    title: 'Terminy ustawowe',
    emptyText: 'Brak terminów do pokazania — prototyp nie ma połączenia z kalendarzem SALDO.'
  },
  {
    id: 'security',
    title: 'Ostrzeżenia bezpieczeństwa',
    emptyText: 'Brak aktywnych ostrzeżeń przekazanych do prototypu.'
  }
]);

const FORM_FIELDS = Object.freeze([
  {
    id: 'legalName',
    label: 'Nazwa podmiotu lub imię i nazwisko',
    purpose: 'Identyfikuje podmiot, dla którego SALDO ma prowadzić sprawy.',
    type: 'text',
    required: true,
    appliesTo: () => true
  },
  {
    id: 'contactEmail',
    label: 'Adres e-mail do kontaktu',
    purpose: 'Pozwala przekazywać decyzje, potwierdzenia i braki do uzupełnienia.',
    type: 'email',
    required: true,
    appliesTo: () => true
  },
  {
    id: 'taxId',
    label: 'NIP lub identyfikator podatkowy',
    purpose: 'Łączy profil z właściwym podmiotem w rejestrach i integracjach.',
    type: 'text',
    required: true,
    appliesTo: () => true
  },
  {
    id: 'registrationId',
    label: 'KRS lub REGON',
    purpose: 'Ułatwia jednoznaczną identyfikację spółki albo organizacji w rejestrach.',
    type: 'text',
    required: false,
    appliesTo: (form) => ['COMPANY', 'FOUNDATION'].includes(form.profileType)
  },
  {
    id: 'iban',
    label: 'Numer rachunku IBAN',
    purpose: 'Wskazuje rachunek, który ma zostać objęty integracją bankową.',
    type: 'text',
    required: true,
    appliesTo: (form) => ['BANK', 'BANK_KSEF'].includes(form.goal)
  },
  {
    id: 'bankScope',
    label: 'Zakres dostępu bankowego',
    purpose: 'Określa, czy integracja ma tylko odczytywać dane, czy także przygotowywać operacje.',
    type: 'select',
    options: Object.freeze([
      { value: '', label: 'Wybierz zakres' },
      { value: 'READ_ONLY', label: 'Tylko odczyt sald i historii' },
      { value: 'PREPARE', label: 'Odczyt i przygotowanie operacji do mojej akceptacji' }
    ]),
    required: true,
    appliesTo: (form) => ['BANK', 'BANK_KSEF'].includes(form.goal)
  },
  {
    id: 'ksefAuthMethod',
    label: 'Sposób autoryzacji KSeF',
    purpose: 'Określa metodę, którą podmiot będzie potwierdzał dostęp do KSeF.',
    type: 'select',
    options: Object.freeze([
      { value: '', label: 'Wybierz sposób autoryzacji' },
      { value: 'TOKEN', label: 'Token KSeF' },
      { value: 'QUALIFIED_SEAL', label: 'Pieczęć kwalifikowana' },
      { value: 'TRUSTED_PROFILE', label: 'Profil zaufany / podpis kwalifikowany' }
    ]),
    required: true,
    appliesTo: (form) => ['KSEF', 'BANK_KSEF'].includes(form.goal)
  },
  {
    id: 'ksefEnvironment',
    label: 'Środowisko KSeF na start',
    purpose: 'Rozdziela bezpieczne sprawdzenie integracji od pracy na środowisku produkcyjnym.',
    type: 'select',
    options: Object.freeze([
      { value: '', label: 'Wybierz środowisko' },
      { value: 'TEST', label: 'Najpierw środowisko testowe' },
      { value: 'PRODUCTION', label: 'Środowisko produkcyjne po weryfikacji' }
    ]),
    required: true,
    appliesTo: (form) => ['KSEF', 'BANK_KSEF'].includes(form.goal)
  }
]);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function createInitialState() {
  return {
    currentStep: STEPS.POLICIES,
    policies: {
      privacyAccepted: false,
      termsAccepted: false,
      cookiesAcknowledged: false,
      personalizationLearningConsent: false,
      anonymizedSharedLearningConsent: false,
      acceptedAt: null
    },
    tutorial: {
      status: 'not-started',
      currentCard: 0,
      completedAt: null,
      skippedAt: null
    },
    form: {
      status: 'not-started',
      profileType: 'JDG',
      goal: 'START',
      values: {},
      missingFieldIds: [],
      updatedAt: null,
      interruptedAt: null
    },
    density: {
      current: null,
      pending: null,
      history: [],
      lastSummary: null
    },
    liquiditySeries: [],
    events: []
  };
}

function addEvent(state, type, detail) {
  state.events.push({
    type,
    detail,
    at: new Date().toISOString(),
    source: 'prototype'
  });
  return state;
}

function requiredPoliciesAccepted(policies) {
  return Boolean(
    policies.privacyAccepted &&
    policies.termsAccepted &&
    policies.cookiesAcknowledged
  );
}

function acceptPolicies(state, consents) {
  state.policies = {
    privacyAccepted: Boolean(consents.privacyAccepted),
    termsAccepted: Boolean(consents.termsAccepted),
    cookiesAcknowledged: Boolean(consents.cookiesAcknowledged),
    personalizationLearningConsent: Boolean(consents.personalizationLearningConsent),
    anonymizedSharedLearningConsent: Boolean(consents.anonymizedSharedLearningConsent),
    acceptedAt: null
  };

  if (!requiredPoliciesAccepted(state.policies)) {
    state.currentStep = STEPS.POLICIES;
    addEvent(state, 'policies.blocked', 'Brakuje co najmniej jednej wymaganej akceptacji.');
    return { ok: false, reason: 'REQUIRED_POLICIES_MISSING' };
  }

  state.policies.acceptedAt = new Date().toISOString();
  state.currentStep = STEPS.TUTORIAL;
  state.tutorial.status = 'in-progress';
  addEvent(state, 'policies.accepted', 'Wymagane polityki zostały zaakceptowane.');
  return { ok: true };
}

function assertPoliciesAccepted(state) {
  if (!requiredPoliciesAccepted(state.policies)) {
    state.currentStep = STEPS.POLICIES;
    return false;
  }
  return true;
}

function completeTutorial(state) {
  if (!assertPoliciesAccepted(state)) return { ok: false, reason: 'POLICIES_REQUIRED' };
  state.tutorial.status = 'completed';
  state.tutorial.completedAt = new Date().toISOString();
  state.currentStep = STEPS.FORM;
  if (state.form.status === 'not-started') state.form.status = 'in-progress';
  addEvent(state, 'tutorial.completed', 'Samouczek ustawiania został ukończony.');
  return { ok: true };
}

function skipTutorial(state) {
  if (!assertPoliciesAccepted(state)) return { ok: false, reason: 'POLICIES_REQUIRED' };
  state.tutorial.status = 'skipped';
  state.tutorial.skippedAt = new Date().toISOString();
  state.currentStep = STEPS.FORM;
  if (state.form.status === 'not-started') state.form.status = 'in-progress';
  addEvent(state, 'tutorial.skipped', 'Samouczek pominięto; można go wznowić z ekranu startowego.');
  return { ok: true };
}

function resumeTutorial(state) {
  if (!assertPoliciesAccepted(state)) return { ok: false, reason: 'POLICIES_REQUIRED' };
  state.tutorial.status = 'in-progress';
  state.currentStep = STEPS.TUTORIAL;
  addEvent(state, 'tutorial.resumed', 'Samouczek ustawiania został wznowiony.');
  return { ok: true };
}

function getApplicableFields(form) {
  return FORM_FIELDS.filter((field) => field.appliesTo(form));
}

function getMissingFields(state) {
  return getApplicableFields(state.form).filter((field) => {
    if (!field.required) return false;
    const value = state.form.values[field.id];
    return value === undefined || value === null || String(value).trim() === '';
  });
}

function updateForm(state, patch) {
  if (!assertPoliciesAccepted(state)) return { ok: false, reason: 'POLICIES_REQUIRED' };
  if (patch.profileType && PROFILE_TYPES.some((item) => item.value === patch.profileType)) {
    state.form.profileType = patch.profileType;
  }
  if (patch.goal && GOALS.some((item) => item.value === patch.goal)) {
    state.form.goal = patch.goal;
  }
  if (patch.values && typeof patch.values === 'object') {
    state.form.values = { ...state.form.values, ...patch.values };
  }
  state.form.status = 'in-progress';
  state.form.updatedAt = new Date().toISOString();
  state.form.missingFieldIds = getMissingFields(state).map((field) => field.id);
  return { ok: true, missingFieldIds: [...state.form.missingFieldIds] };
}

function proceedFromForm(state, mode) {
  if (!assertPoliciesAccepted(state)) return { ok: false, reason: 'POLICIES_REQUIRED' };
  const missing = getMissingFields(state);
  state.form.missingFieldIds = missing.map((field) => field.id);

  if (mode === 'complete' && missing.length > 0) {
    state.form.status = 'in-progress';
    return {
      ok: false,
      reason: 'REQUIRED_FORM_FIELDS_MISSING',
      missingFieldIds: [...state.form.missingFieldIds]
    };
  }

  if (mode === 'interrupt') {
    state.form.status = 'interrupted';
    state.form.interruptedAt = new Date().toISOString();
    addEvent(state, 'form.interrupted', 'Formularz przerwano; braki pozostają jawnie oznaczone.');
  } else {
    state.form.status = 'completed';
    addEvent(state, 'form.completed', 'Wymagane pola formularza zostały uzupełnione.');
  }

  state.currentStep = STEPS.DENSITY;
  return { ok: true, missingFieldIds: [...state.form.missingFieldIds] };
}

function densityLabel(value) {
  return value === 'full' ? 'PEŁNA' : 'PODSTAWY';
}

function getVisibleFeatures(state) {
  if (state.density.current === 'full') return [...FEATURES];
  if (state.density.current === 'basics') return FEATURES.filter((feature) => feature.core);
  return [];
}

function densitySummary(from, to) {
  const before = from ? getVisibleFeatures({ density: { current: from } }).map((f) => f.name) : [];
  const after = getVisibleFeatures({ density: { current: to } }).map((f) => f.name);
  return {
    from,
    to,
    fromLabel: from ? densityLabel(from) : 'brak wyboru',
    toLabel: densityLabel(to),
    before,
    after,
    criticalAlwaysVisible: CRITICAL_ITEMS.map((item) => item.title),
    note: 'Decyzje, terminy ustawowe i ostrzeżenia bezpieczeństwa pozostają widoczne w obu postawach.'
  };
}

function requestDensityChange(state, nextDensity, source) {
  if (!assertPoliciesAccepted(state)) return { ok: false, reason: 'POLICIES_REQUIRED' };
  if (!DESIGN_SYSTEM.allowedDensityValues.includes(nextDensity)) {
    return { ok: false, reason: 'UNKNOWN_DENSITY' };
  }
  if (state.density.current === nextDensity) {
    return { ok: true, alreadySelected: true, summary: densitySummary(nextDensity, nextDensity) };
  }

  const summary = densitySummary(state.density.current, nextDensity);
  state.density.pending = {
    from: state.density.current,
    to: nextDensity,
    source: source || 'form',
    summary,
    requestedAt: new Date().toISOString()
  };
  addEvent(state, 'density.change-requested', `Poproszono o zmianę gęstości na ${densityLabel(nextDensity)}; wymagane potwierdzenie.`);
  return { ok: true, pending: clone(state.density.pending), summary };
}

function confirmDensityChange(state) {
  if (!state.density.pending) return { ok: false, reason: 'NO_PENDING_DENSITY_CHANGE' };
  const pending = state.density.pending;
  if (pending.from) {
    state.density.history.push(pending.from);
  }
  state.density.current = pending.to;
  state.density.lastSummary = pending.summary;
  state.density.pending = null;
  state.currentStep = STEPS.HOME;
  addEvent(state, 'density.changed', `Potwierdzono gęstość ${densityLabel(pending.to)}.`);
  return { ok: true, current: state.density.current, summary: pending.summary };
}

function cancelDensityChange(state) {
  if (!state.density.pending) return { ok: false, reason: 'NO_PENDING_DENSITY_CHANGE' };
  const cancelled = state.density.pending;
  state.density.pending = null;
  addEvent(state, 'density.change-cancelled', `Anulowano zmianę na ${densityLabel(cancelled.to)}.`);
  return { ok: true, cancelled };
}

function undoLastDensityChange(state) {
  if (state.density.pending) {
    cancelDensityChange(state);
    return { ok: true, action: 'pending-cancelled', current: state.density.current };
  }
  const previous = state.density.history.pop();
  if (!previous) return { ok: false, reason: 'NOTHING_TO_UNDO' };
  const current = state.density.current;
  state.density.current = previous;
  state.density.lastSummary = densitySummary(current, previous);
  addEvent(state, 'density.undone', `Cofnięto gęstość do ${densityLabel(previous)}.`);
  return { ok: true, action: 'density-restored', current: previous };
}

function getCriticalItems() {
  return [...CRITICAL_ITEMS];
}

function buildLiquidityModel(series) {
  const values = Array.isArray(series)
    ? series.filter((item) => item && Number.isFinite(Number(item.value))).map((item) => ({
      label: String(item.label || ''),
      value: Number(item.value)
    }))
    : [];

  if (values.length === 0) {
    return {
      hasData: false,
      points: [],
      message: 'Brak danych o płynności — prototyp nie generuje przykładowego przebiegu.'
    };
  }

  const min = Math.min(...values.map((item) => item.value));
  const max = Math.max(...values.map((item) => item.value));
  const range = max - min || 1;
  const points = values.map((item, index) => ({
    x: values.length === 1 ? 50 : (index / (values.length - 1)) * 100,
    y: 85 - ((item.value - min) / range) * 70,
    label: item.label,
    value: item.value
  }));
  return { hasData: true, points, message: 'Linia oparta wyłącznie na danych przekazanych do prototypu.' };
}

function setLiquiditySeries(state, series) {
  const model = buildLiquidityModel(series);
  state.liquiditySeries = model.hasData
    ? series.map((item) => ({ label: String(item.label || ''), value: Number(item.value) }))
    : [];
  addEvent(state, 'liquidity.updated', model.hasData ? 'Zaktualizowano dane linii płynności.' : 'Brak danych linii płynności.');
  return model;
}

function requestGeometryChange() {
  return {
    ok: false,
    reason: 'GEOMETRY_LOCKED',
    message: 'Geometria AETHER jest stała: prototyp nie pozwala zmieniać promieni ani języka kształtu.'
  };
}

function processCommand(state, rawCommand) {
  const command = String(rawCommand || '').trim().toLowerCase();
  if (!command) return { ok: false, reason: 'EMPTY_COMMAND' };

  if (command.includes('kwadrat') || command.includes('okrąg') || command.includes('okrag')) {
    const result = requestGeometryChange();
    addEvent(state, 'design.geometry-change-refused', result.message);
    return result;
  }
  if (command === 'pokaż samouczek' || command === 'pokaz samouczek') {
    return { ...resumeTutorial(state), action: 'tutorial' };
  }
  if (command === 'pokaż wszystko' || command === 'przełącz na pełną' || command === 'przelacz na pelna') {
    return { ...requestDensityChange(state, 'full', 'command'), action: 'density-confirmation-required' };
  }
  if (command === 'podstawy' || command === 'przełącz mnie na podstawy' || command === 'przelacz mnie na podstawy') {
    return { ...requestDensityChange(state, 'basics', 'command'), action: 'density-confirmation-required' };
  }
  if (command === 'potwierdź' || command === 'potwierdz') {
    return { ...confirmDensityChange(state), action: 'density-confirmed' };
  }
  if (command === 'anuluj') {
    return { ...cancelDensityChange(state), action: 'density-cancelled' };
  }
  if (command === 'cofnij') {
    return { ...undoLastDensityChange(state), action: 'undo' };
  }
  if (command === 'co o mnie wiesz?' || command === 'co o mnie wiesz') {
    return {
      ok: true,
      action: 'profile-summary',
      profile: {
        profileType: state.form.profileType,
        goal: state.form.goal,
        personalizationLearningConsent: state.policies.personalizationLearningConsent,
        anonymizedSharedLearningConsent: state.policies.anonymizedSharedLearningConsent,
        density: state.density.current
      }
    };
  }
  if (command === 'zapomnij mnie') {
    state.policies.personalizationLearningConsent = false;
    state.policies.anonymizedSharedLearningConsent = false;
    state.form.values = {};
    state.form.missingFieldIds = getMissingFields(state).map((field) => field.id);
    addEvent(state, 'profile.forgotten', 'Wycofano zgody na uczenie i usunięto wartości formularza z prototypu.');
    return { ok: true, action: 'profile-forgotten' };
  }

  return {
    ok: false,
    reason: 'UNKNOWN_COMMAND',
    message: 'Nie rozpoznano polecenia. Prototyp nie zgaduje intencji; użyj jednego z poleceń podpowiedzianych pod czatem.'
  };
}

const api = {
  CRITICAL_ITEMS,
  DESIGN_SYSTEM,
  FEATURES,
  FORM_FIELDS,
  GOALS,
  PROFILE_TYPES,
  STEPS,
  acceptPolicies,
  buildLiquidityModel,
  cancelDensityChange,
  completeTutorial,
  confirmDensityChange,
  createInitialState,
  densityLabel,
  densitySummary,
  getApplicableFields,
  getCriticalItems,
  getMissingFields,
  getVisibleFeatures,
  proceedFromForm,
  processCommand,
  requestDensityChange,
  requestGeometryChange,
  requiredPoliciesAccepted,
  resumeTutorial,
  setLiquiditySeries,
  skipTutorial,
  undoLastDensityChange,
  updateForm
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.AdaptiveStartSaldo = api;
  initializeBrowser(api);
}

function initializeBrowser(core) {
  const storageKey = 'saldo-adaptive-start-prototype-v1';
  let state = loadState();

  const elements = {
    stepPanels: [...document.querySelectorAll('[data-step-panel]')],
    stepItems: [...document.querySelectorAll('[data-step-item]')],
    policyForm: document.querySelector('#policy-form'),
    policyError: document.querySelector('#policy-error'),
    tutorialCard: document.querySelector('#tutorial-card'),
    tutorialProgress: document.querySelector('#tutorial-progress'),
    profileForm: document.querySelector('#profile-form'),
    dynamicFields: document.querySelector('#dynamic-fields'),
    formStatus: document.querySelector('#form-status'),
    densityForm: document.querySelector('#density-form'),
    confirmation: document.querySelector('#density-confirmation'),
    confirmationText: document.querySelector('#density-confirmation-text'),
    homeDensityLabel: document.querySelector('#home-density-label'),
    visibleFeatures: document.querySelector('#visible-features'),
    criticalItems: document.querySelector('#critical-items'),
    liquidityMessage: document.querySelector('#liquidity-message'),
    liquiditySvg: document.querySelector('#liquidity-svg'),
    liquidityPolyline: document.querySelector('#liquidity-polyline'),
    liquidityPoints: document.querySelector('#liquidity-points'),
    commandForm: document.querySelector('#command-form'),
    commandInput: document.querySelector('#command-input'),
    commandResult: document.querySelector('#command-result'),
    eventLog: document.querySelector('#event-log'),
    missingSummary: document.querySelector('#missing-summary')
  };

  const tutorialCards = [
    {
      title: 'Nie ma ekranu ustawień',
      body: 'Układ SALDO zmieniasz rozmową. Możesz powiedzieć na przykład: „pokaż wszystko”, „przełącz mnie na podstawy” albo „pokaż samouczek”.'
    },
    {
      title: 'Zacznij od tego, co potrzebne',
      body: 'Wybierz PODSTAWY, jeśli chcesz widzieć czat, linię płynności i jedną główną funkcję. Pozostałe funkcje nie znikają z SALDO — po prostu nie zajmują ekranu.'
    },
    {
      title: 'Każda zmiana ma potwierdzenie i cofnięcie',
      body: 'Przed zmianą gęstości zobaczysz podsumowanie skutków. Po zmianie polecenie „cofnij” przywraca wcześniejszy układ.'
    }
  ];

  function loadState() {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) return core.createInitialState();
      const parsed = JSON.parse(raw);
      return { ...core.createInitialState(), ...parsed };
    } catch (_error) {
      return core.createInitialState();
    }
  }

  function saveState() {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(state));
    } catch (_error) {
      // Prototyp nadal działa bez trwałego zapisu w bieżącej karcie.
    }
  }

  function showCommandResult(message, isError) {
    elements.commandResult.textContent = message;
    elements.commandResult.classList.toggle('is-error', Boolean(isError));
  }

  function renderSteps() {
    const order = [core.STEPS.POLICIES, core.STEPS.TUTORIAL, core.STEPS.FORM, core.STEPS.DENSITY, core.STEPS.HOME];
    elements.stepPanels.forEach((panel) => {
      panel.hidden = panel.dataset.stepPanel !== state.currentStep;
    });
    elements.stepItems.forEach((item) => {
      const index = order.indexOf(item.dataset.stepItem);
      const currentIndex = order.indexOf(state.currentStep);
      item.classList.toggle('is-current', item.dataset.stepItem === state.currentStep);
      item.classList.toggle('is-complete', index < currentIndex);
    });
  }

  function renderPolicies() {
    document.querySelector('#privacyAccepted').checked = state.policies.privacyAccepted;
    document.querySelector('#termsAccepted').checked = state.policies.termsAccepted;
    document.querySelector('#cookiesAcknowledged').checked = state.policies.cookiesAcknowledged;
    document.querySelector('#personalizationLearningConsent').checked = state.policies.personalizationLearningConsent;
    document.querySelector('#anonymizedSharedLearningConsent').checked = state.policies.anonymizedSharedLearningConsent;
  }

  function renderTutorial() {
    const card = tutorialCards[state.tutorial.currentCard] || tutorialCards[0];
    elements.tutorialCard.innerHTML = `<h3>${card.title}</h3><p>${card.body}</p>`;
    elements.tutorialProgress.textContent = `Karta ${state.tutorial.currentCard + 1} z ${tutorialCards.length} • status: ${state.tutorial.status}`;
    document.querySelector('#tutorial-prev').disabled = state.tutorial.currentCard === 0;
    document.querySelector('#tutorial-next').textContent = state.tutorial.currentCard === tutorialCards.length - 1 ? 'Zakończ samouczek' : 'Dalej';
  }

  function fieldInput(field) {
    const value = state.form.values[field.id] || '';
    if (field.type === 'select') {
      const options = field.options.map((option) => `<option value="${option.value}" ${option.value === value ? 'selected' : ''}>${option.label}</option>`).join('');
      return `<select id="field-${field.id}" name="${field.id}" ${field.required ? 'required' : ''}>${options}</select>`;
    }
    return `<input id="field-${field.id}" name="${field.id}" type="${field.type}" value="${String(value).replaceAll('"', '&quot;')}" ${field.required ? 'required' : ''} autocomplete="off">`;
  }

  function renderForm() {
    document.querySelector('#profileType').value = state.form.profileType;
    document.querySelector('#goal').value = state.form.goal;
    elements.dynamicFields.innerHTML = core.getApplicableFields(state.form).map((field) => `
      <div class="field">
        <label for="field-${field.id}">${field.label}${field.required ? ' *' : ''}</label>
        ${fieldInput(field)}
        <p>${field.purpose}</p>
      </div>
    `).join('');
    const missing = core.getMissingFields(state);
    elements.formStatus.textContent = missing.length
      ? `Status: ${state.form.status}. Brakuje wymaganych pól: ${missing.map((field) => field.label).join(', ')}.`
      : `Status: ${state.form.status}. Wszystkie wymagane pola dla wybranego celu są uzupełnione.`;
  }

  function readForm() {
    const values = {};
    core.getApplicableFields(state.form).forEach((field) => {
      const input = document.querySelector(`#field-${field.id}`);
      if (input) values[field.id] = input.value;
    });
    core.updateForm(state, {
      profileType: document.querySelector('#profileType').value,
      goal: document.querySelector('#goal').value,
      values
    });
  }

  function renderDensity() {
    const selected = state.density.pending?.to || state.density.current || 'basics';
    document.querySelector('#density-basics').checked = selected === 'basics';
    document.querySelector('#density-full').checked = selected === 'full';
    if (state.density.pending) {
      const summary = state.density.pending.summary;
      elements.confirmation.hidden = false;
      elements.confirmationText.textContent = `Zmiana z ${summary.fromLabel} na ${summary.toLabel}. Po potwierdzeniu widoczne będą: ${summary.after.join(', ')}. ${summary.note}`;
    } else {
      elements.confirmation.hidden = true;
      elements.confirmationText.textContent = '';
    }
  }

  function renderLiquidity() {
    const model = core.buildLiquidityModel(state.liquiditySeries);
    elements.liquidityMessage.textContent = model.message;
    if (!model.hasData) {
      elements.liquiditySvg.classList.add('is-empty');
      elements.liquidityPolyline.setAttribute('points', '0,88 100,88');
      elements.liquidityPoints.innerHTML = '';
      return;
    }
    elements.liquiditySvg.classList.remove('is-empty');
    elements.liquidityPolyline.setAttribute('points', model.points.map((point) => `${point.x},${point.y}`).join(' '));
    elements.liquidityPoints.innerHTML = model.points.map((point) => `<circle cx="${point.x}" cy="${point.y}" r="2.2"><title>${point.label}: ${point.value}</title></circle>`).join('');
  }

  function renderHome() {
    elements.homeDensityLabel.textContent = state.density.current ? core.densityLabel(state.density.current) : 'brak wyboru';
    const visible = core.getVisibleFeatures(state);
    elements.visibleFeatures.innerHTML = visible.map((feature) => `
      <article class="feature-card">
        <h3>${feature.name}</h3>
        <p>${feature.description}</p>
      </article>
    `).join('');
    elements.criticalItems.innerHTML = core.getCriticalItems().map((item) => `
      <article class="critical-card">
        <h3>${item.title}</h3>
        <p>${item.emptyText}</p>
      </article>
    `).join('');
    const missing = core.getMissingFields(state);
    elements.missingSummary.textContent = state.form.status === 'interrupted' || missing.length
      ? `Formularz jest niepełny. Brakuje: ${missing.map((field) => field.label).join(', ') || 'brak danych po wznowieniu formularza'}. SALDO działa tylko w zakresie możliwym do ustalenia z podanych danych.`
      : 'Formularz podstawowy jest kompletny dla wybranego celu.';
    renderLiquidity();
  }

  function renderEvents() {
    elements.eventLog.innerHTML = state.events.slice(-8).reverse().map((event) => `
      <li><strong>${event.type}</strong><span>${event.detail}</span></li>
    `).join('');
  }

  function render() {
    renderSteps();
    renderPolicies();
    renderTutorial();
    renderForm();
    renderDensity();
    renderHome();
    renderEvents();
    saveState();
  }

  elements.policyForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const result = core.acceptPolicies(state, {
      privacyAccepted: document.querySelector('#privacyAccepted').checked,
      termsAccepted: document.querySelector('#termsAccepted').checked,
      cookiesAcknowledged: document.querySelector('#cookiesAcknowledged').checked,
      personalizationLearningConsent: document.querySelector('#personalizationLearningConsent').checked,
      anonymizedSharedLearningConsent: document.querySelector('#anonymizedSharedLearningConsent').checked
    });
    elements.policyError.textContent = result.ok ? '' : 'Aby przejść dalej, potwierdź wszystkie wymagane pozycje. Zgody opcjonalne możesz pozostawić wyłączone.';
    render();
  });

  document.querySelector('#tutorial-prev').addEventListener('click', () => {
    state.tutorial.currentCard = Math.max(0, state.tutorial.currentCard - 1);
    render();
  });
  document.querySelector('#tutorial-next').addEventListener('click', () => {
    if (state.tutorial.currentCard < tutorialCards.length - 1) {
      state.tutorial.currentCard += 1;
      render();
    } else {
      core.completeTutorial(state);
      render();
    }
  });
  document.querySelector('#tutorial-skip').addEventListener('click', () => {
    core.skipTutorial(state);
    render();
  });

  document.querySelector('#profileType').addEventListener('change', () => { readForm(); render(); });
  document.querySelector('#goal').addEventListener('change', () => { readForm(); render(); });
  elements.profileForm.addEventListener('input', () => {
    readForm();
    const missing = core.getMissingFields(state);
    elements.formStatus.textContent = missing.length
      ? `Status: ${state.form.status}. Brakuje wymaganych pól: ${missing.map((field) => field.label).join(', ')}.`
      : `Status: ${state.form.status}. Wszystkie wymagane pola dla wybranego celu są uzupełnione.`;
    saveState();
  });
  elements.profileForm.addEventListener('submit', (event) => event.preventDefault());
  document.querySelector('#form-complete').addEventListener('click', () => {
    readForm();
    const result = core.proceedFromForm(state, 'complete');
    if (!result.ok) {
      render();
      elements.formStatus.textContent = `Nie można oznaczyć formularza jako kompletnego. Brakuje: ${core.getMissingFields(state).map((field) => field.label).join(', ')}.`;
      return;
    }
    render();
  });
  document.querySelector('#form-interrupt').addEventListener('click', () => {
    readForm();
    core.proceedFromForm(state, 'interrupt');
    render();
  });
  document.querySelector('#form-back').addEventListener('click', () => {
    core.resumeTutorial(state);
    render();
  });

  elements.densityForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const selected = document.querySelector('input[name="density"]:checked').value;
    core.requestDensityChange(state, selected, 'form');
    render();
  });
  document.querySelector('#density-confirm').addEventListener('click', () => {
    core.confirmDensityChange(state);
    render();
  });
  document.querySelector('#density-cancel').addEventListener('click', () => {
    core.cancelDensityChange(state);
    render();
  });

  elements.commandForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const result = core.processCommand(state, elements.commandInput.value);
    if (!result.ok) {
      showCommandResult(result.message || 'Polecenie nie zostało wykonane.', true);
    } else if (result.action === 'density-confirmation-required') {
      showCommandResult('Przygotowano zmianę gęstości. Sprawdź podsumowanie i kliknij „Potwierdź zmianę” albo wpisz „anuluj”.', false);
      state.currentStep = core.STEPS.DENSITY;
    } else if (result.action === 'profile-summary') {
      showCommandResult(`Profil prototypu: ${result.profile.profileType}, cel: ${result.profile.goal}, gęstość: ${result.profile.density || 'brak wyboru'}, uczenie dopasowania: ${result.profile.personalizationLearningConsent ? 'zgoda' : 'brak zgody'}.`, false);
    } else if (result.action === 'profile-forgotten') {
      showCommandResult('Wycofano zgody na uczenie i usunięto wartości formularza z tego prototypu.', false);
    } else {
      showCommandResult('Polecenie wykonane.', false);
    }
    elements.commandInput.value = '';
    render();
  });

  document.querySelector('#resume-tutorial-home').addEventListener('click', () => {
    core.resumeTutorial(state);
    render();
  });
  document.querySelector('#resume-form-home').addEventListener('click', () => {
    state.currentStep = core.STEPS.FORM;
    render();
  });
  document.querySelector('#change-density-home').addEventListener('click', () => {
    state.currentStep = core.STEPS.DENSITY;
    render();
  });
  document.querySelector('#undo-home').addEventListener('click', () => {
    const result = core.undoLastDensityChange(state);
    showCommandResult(result.ok ? 'Cofnięto ostatnią zmianę gęstości.' : 'Nie ma zmiany gęstości do cofnięcia.', !result.ok);
    render();
  });
  document.querySelector('#reset-prototype').addEventListener('click', () => {
    state = core.createInitialState();
    try { window.localStorage.removeItem(storageKey); } catch (_error) {}
    showCommandResult('Prototyp zresetowano do pierwszego uruchomienia.', false);
    render();
  });

  render();
}

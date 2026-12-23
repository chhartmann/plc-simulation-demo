import init, { apiVersionV2, PlcRuntimeV2 } from './pkg/plc_simulator.js';

const PROFILE_IDS = [
  'GenericST-v1',
  'SiemensSCL-S7-1200-STEP7-V20-Subset-1',
  'Beckhoff-TwinCAT3-ST-Subset-v1',
  'Rockwell-LogixST-v1',
];

const EXAMPLES = {
  'GenericST-v1': {
    source: `PROGRAM Counter
VAR_INPUT
    Enable : BOOL := TRUE;
    StepSize : DINT := 1;
    Gain : LREAL := 1.5;
END_VAR
VAR_OUTPUT
    Active : BOOL;
    CountOut : DINT;
    ScaledOut : LREAL;
END_VAR
VAR
    Count : DINT;
END_VAR
IF Enable THEN
    Count := Count + StepSize;
END_IF;
Active := Enable;
CountOut := Count;
ScaledOut := Gain * 2.0;
END_PROGRAM`,
  },
  'SiemensSCL-S7-1200-STEP7-V20-Subset-1': {
    source: `FUNCTION_BLOCK "PumpLogic"
VAR_INPUT
    Enable : BOOL := TRUE;
    Label : STRING[254] := 'PUMP-1';
    Demand : DINT := 1;
    Gain : LREAL := 1.5;
END_VAR
VAR_OUTPUT
    Running : BOOL;
    Echo : STRING[254];
    ScaledDemand : LREAL;
    CountOut : DINT;
END_VAR
VAR
    Count : DINT;
END_VAR
BEGIN
    IF #Enable THEN
        #Count := #Count + #Demand;
    END_IF;
    #Running := #Enable;
    #Echo := #Label;
    #ScaledDemand := #Gain * 2.0;
    #CountOut := #Count;
END_FUNCTION_BLOCK`,
  },
  'Beckhoff-TwinCAT3-ST-Subset-v1': {
    source: `PROGRAM PumpLogic
VAR_INPUT
    Enable : BOOL := TRUE;
    Label : STRING(80) := 'PUMP-1';
    Demand : DINT := 1;
    Gain : LREAL := 1.5;
END_VAR
VAR_OUTPUT
    Running : BOOL;
    Echo : STRING(80);
    ScaledDemand : LREAL;
    CountOut : DINT;
END_VAR
VAR
    Count : DINT;
END_VAR
IF Enable THEN
    Count := Count + Demand;
END_IF;
Running := Enable;
Echo := Label;
ScaledDemand := Gain * 2.0;
CountOut := Count;`,
  },
  'Rockwell-LogixST-v1': {
    source: `Count := Count + Delta;
ActiveOut := Enable;
ScaledOut := Gain * 2.0;
CountOut := Count;`,
    programName: 'MixerDemo',
    tags: [
      { name: 'Enable', declaredType: 'BOOL', scope: 'program', access: 'hostInput', initializer: { type: 'BOOL', value: true } },
      { name: 'Delta', declaredType: 'DINT', scope: 'program', access: 'hostInput', initializer: { type: 'DINT', value: 1 } },
      { name: 'Gain', declaredType: 'REAL', scope: 'controller', access: 'hostInput', initializer: { type: 'REAL', value: 1.5 } },
      { name: 'Count', declaredType: 'DINT', scope: 'program', access: 'readWrite', initializer: { type: 'DINT', value: 0 } },
      { name: 'ActiveOut', declaredType: 'BOOL', scope: 'program', access: 'hostOutput' },
      { name: 'ScaledOut', declaredType: 'REAL', scope: 'program', access: 'hostOutput' },
      { name: 'CountOut', declaredType: 'DINT', scope: 'program', access: 'hostOutput' },
    ],
  },
};

const profileSelect = document.querySelector('#profile-select');
const sourceEditor = document.querySelector('#source-editor');
const wasmStatus = document.querySelector('#wasm-status');
const operationStatus = document.querySelector('#operation-status');
const errorView = document.querySelector('#error-view');
const lifecycleValue = document.querySelector('#lifecycle-value');
const profileIdentity = document.querySelector('#profile-identity');
const portsList = document.querySelector('#ports-list');
const inputsForm = document.querySelector('#inputs-form');
const outputsView = document.querySelector('#outputs-view');
const stateView = document.querySelector('#state-view');
const rockwellSettings = document.querySelector('#rockwell-settings');
const tagCatalog = document.querySelector('#tag-catalog');
const readinessButtons = [...document.querySelectorAll('button')];

let runtime = null;
let wasmReady = false;
let lastSnapshot = null;

function setReady(isReady) {
  wasmReady = isReady;
  profileSelect.disabled = !isReady;
  for (const button of readinessButtons) button.disabled = !isReady;
  if (!isReady) {
    wasmStatus.textContent = 'WebAssembly unavailable';
    wasmStatus.classList.add('status-failed');
    return;
  }
  wasmStatus.textContent = `WebAssembly API v${apiVersionV2()} ready`;
  wasmStatus.classList.remove('status-failed');
}

function selectedProfile() {
  return profileSelect.value;
}

function setProfileHint() {
  const profile = selectedProfile();
  const hints = {
    'GenericST-v1': 'GenericST-v1 is the default profile. Vendor-only syntax and values remain disabled.',
    'SiemensSCL-S7-1200-STEP7-V20-Subset-1': 'Explicit Siemens SCL subset. Its STRING transport and syntax are profile-owned by Rust.',
    'Beckhoff-TwinCAT3-ST-Subset-v1': 'Explicit TwinCAT 3 ST subset. Beckhoff STRING capacities are checked by Rust.',
    'Rockwell-LogixST-v1': 'Explicit Rockwell routine-body subset. Supply the programName and tag catalog below.',
  };
  document.querySelector('#profile-hint').textContent = hints[profile] || '';
  rockwellSettings.hidden = profile !== 'Rockwell-LogixST-v1';
}

function appendOption(select, value, label) {
  const option = document.createElement('option');
  option.value = value;
  option.textContent = label;
  select.append(option);
}

function addTagRow(tag) {
  const row = document.createElement('tr');
  const nameCell = document.createElement('td');
  const typeCell = document.createElement('td');
  const scopeCell = document.createElement('td');
  const accessCell = document.createElement('td');
  const initializerCell = document.createElement('td');
  const removeCell = document.createElement('td');

  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.autocomplete = 'off';
  nameInput.setAttribute('aria-label', 'Tag name');
  nameInput.value = tag?.name ?? '';
  nameCell.append(nameInput);

  const typeSelect = document.createElement('select');
  typeSelect.setAttribute('aria-label', 'Tag declared type');
  for (const type of ['BOOL', 'DINT', 'REAL']) appendOption(typeSelect, type, type);
  typeSelect.value = tag?.declaredType || 'DINT';
  typeCell.append(typeSelect);

  const scopeSelect = document.createElement('select');
  scopeSelect.setAttribute('aria-label', 'Tag scope');
  appendOption(scopeSelect, 'controller', 'controller');
  appendOption(scopeSelect, 'program', 'program');
  scopeSelect.value = tag?.scope || 'program';
  scopeCell.append(scopeSelect);

  const accessSelect = document.createElement('select');
  accessSelect.setAttribute('aria-label', 'Tag access');
  for (const access of ['readWrite', 'constant', 'hostInput', 'hostOutput']) {
    appendOption(accessSelect, access, access);
  }
  accessSelect.value = tag?.access || 'readWrite';
  accessCell.append(accessSelect);

  const initializerLabel = document.createElement('label');
  initializerLabel.className = 'initializer-control';
  const initializerEnabled = document.createElement('input');
  initializerEnabled.type = 'checkbox';
  initializerEnabled.checked = Boolean(tag && Object.prototype.hasOwnProperty.call(tag, 'initializer'));
  initializerEnabled.setAttribute('aria-label', 'Set tag initializer');
  const enabledCaption = document.createElement('span');
  enabledCaption.textContent = 'set';
  const valueCaption = document.createElement('span');
  valueCaption.textContent = 'value';
  const initializerValue = document.createElement('input');
  initializerValue.className = 'initializer-value';
  initializerValue.setAttribute('aria-label', 'Tag initializer value');
  initializerLabel.append(initializerEnabled, enabledCaption, valueCaption, initializerValue);
  initializerCell.append(initializerLabel);

  const removeButton = document.createElement('button');
  removeButton.className = 'button compact icon-button';
  removeButton.type = 'button';
  removeButton.textContent = '×';
  removeButton.setAttribute('aria-label', 'Remove tag');
  removeButton.addEventListener('click', () => row.remove());
  removeCell.append(removeButton);
  row.append(nameCell, typeCell, scopeCell, accessCell, initializerCell, removeCell);

  function updateInitializerControl() {
    const type = typeSelect.value;
    initializerValue.type = type === 'BOOL' ? 'checkbox' : 'number';
    initializerValue.step = type === 'DINT' ? '1' : 'any';
    initializerValue.disabled = !initializerEnabled.checked;
    if (tag && Object.prototype.hasOwnProperty.call(tag, 'initializer') && tag.declaredType === type) {
      if (type === 'BOOL') initializerValue.checked = Boolean(tag.initializer.value);
      else initializerValue.value = String(tag.initializer.value);
    }
  }
  typeSelect.addEventListener('change', updateInitializerControl);
  initializerEnabled.addEventListener('change', () => {
    initializerValue.disabled = !initializerEnabled.checked;
  });
  updateInitializerControl();
  tagCatalog.append(row);
  return row;
}

function replaceTagRows(tags) {
  tagCatalog.replaceChildren();
  for (const tag of tags) addTagRow(tag);
}

function loadExample(profile) {
  const example = EXAMPLES[profile];
  if (!example) return;
  sourceEditor.value = example.source;
  if (profile === 'Rockwell-LogixST-v1') {
    document.querySelector('#rockwell-program-name').value = example.programName;
    replaceTagRows(example.tags);
  }
  operationStatus.textContent = `Example source loaded for ${profile}; compile/load is still explicit.`;
  operationStatus.classList.remove('operation-error');
}

function getRockwellRequest() {
  const tags = [...tagCatalog.querySelectorAll('tr')].map((row) => {
    const cells = row.querySelectorAll('td');
    const name = cells[0].querySelector('input').value;
    const declaredType = cells[1].querySelector('select').value;
    const scope = cells[2].querySelector('select').value;
    const access = cells[3].querySelector('select').value;
    const initializerEnabled = cells[4].querySelector('input[type="checkbox"]');
    const initializerValue = cells[4].querySelector('.initializer-value');
    const tag = { name, declaredType, scope, access };
    if (initializerEnabled.checked) {
      const value = declaredType === 'BOOL'
        ? initializerValue.checked
        : initializerValue.valueAsNumber;
      tag.initializer = { type: declaredType, value };
    }
    return tag;
  });
  return {
    programName: document.querySelector('#rockwell-program-name').value,
    tags,
  };
}

function valueForInput(valueType, control) {
  let value;
  if (valueType === 'BOOL') value = control.checked;
  else if (valueType === 'STRING') value = control.value;
  else value = control.valueAsNumber;
  return { type: valueType, value };
}

function valueForDisplay(entry) {
  return { name: entry.name, type: entry.value.type, value: entry.value.value };
}

function renderPorts(ports, inputs, programLoaded) {
  portsList.replaceChildren();
  if (!ports.length) {
    portsList.textContent = programLoaded
      ? 'The loaded program declares no ports.'
      : 'No program is loaded. Compile / load a program to create its ports.';
    inputsForm.hidden = true;
    inputsForm.replaceChildren();
    document.querySelector('#update-inputs-button').disabled = true;
    return;
  }

  const portTable = document.createElement('table');
  portTable.className = 'port-table';
  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const heading of ['Name', 'Direction', 'Type']) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = heading;
    headRow.append(cell);
  }
  head.append(headRow);
  const body = document.createElement('tbody');
  for (const port of ports) {
    const row = document.createElement('tr');
    for (const field of [port.name, port.direction, port.valueType]) {
      const cell = document.createElement('td');
      cell.textContent = field;
      row.append(cell);
    }
    body.append(row);
  }
  portTable.append(head, body);
  portsList.append(portTable);

  inputsForm.replaceChildren();
  const currentInputs = new Map(inputs.map((entry) => [entry.name, entry.value]));
  for (const port of ports.filter((entry) => entry.direction === 'input')) {
    const value = currentInputs.get(port.name);
    const label = document.createElement('label');
    label.className = 'input-control';
    const caption = document.createElement('span');
    caption.textContent = `${port.name} · ${port.valueType}`;
    let control;
    if (port.valueType === 'BOOL') {
      control = document.createElement('input');
      control.type = 'checkbox';
      control.checked = value?.value ?? false;
    } else {
      control = document.createElement('input');
      control.type = port.valueType === 'STRING' ? 'text' : 'number';
      if (port.valueType === 'DINT') control.step = '1';
      else if (port.valueType !== 'STRING') control.step = 'any';
      control.value = value?.value === undefined ? '' : String(value.value);
    }
    control.dataset.inputName = port.name;
    control.dataset.valueType = port.valueType;
    label.append(caption, control);
    inputsForm.append(label);
  }
  inputsForm.hidden = !ports.some((entry) => entry.direction === 'input');
  document.querySelector('#update-inputs-button').disabled = !wasmReady || inputsForm.hidden;
}

function renderSnapshot(snapshot) {
  lastSnapshot = snapshot;
  lifecycleValue.textContent = snapshot.lifecycle;
  lifecycleValue.dataset.lifecycle = snapshot.lifecycle;
  profileIdentity.textContent = snapshot.profileId || 'No profile loaded';
  outputsView.textContent = JSON.stringify(snapshot.outputs.map(valueForDisplay), null, 2);
  stateView.textContent = JSON.stringify(snapshot.state.map(valueForDisplay), null, 2);
  renderPorts(snapshot.ports, snapshot.inputs, Boolean(snapshot.profileId));
  if (snapshot.fault) {
    errorView.textContent = JSON.stringify({ fault: snapshot.fault }, null, 2);
    errorView.classList.add('has-error');
  }
}

function showApiFailure(label, result) {
  const error = result && result.error ? result.error : result;
  operationStatus.textContent = `${label} returned ok: false${error?.code ? ` · ${error.code}` : ''}`;
  operationStatus.classList.add('operation-error');
  errorView.textContent = JSON.stringify(error, null, 2);
  errorView.classList.add('has-error');
}

function refreshSnapshot() {
  const snapshotResult = runtime.snapshot();
  if (!snapshotResult?.ok) {
    showApiFailure('snapshot()', snapshotResult);
    return false;
  }
  renderSnapshot(snapshotResult.value);
  return true;
}

function callOperation(label, operation) {
  if (!wasmReady || !runtime) {
    operationStatus.textContent = 'WebAssembly is not ready; no runtime operation was called.';
    operationStatus.classList.add('operation-error');
    return;
  }
  operationStatus.textContent = `${label} in progress…`;
  operationStatus.classList.remove('operation-error');
  try {
    const result = operation();
    if (!result?.ok) {
      showApiFailure(label, result);
      refreshSnapshot();
      showApiFailure(label, result);
      return;
    }
    if (!refreshSnapshot()) return;
    operationStatus.textContent = `${label} returned ok: true · API v${result.apiVersion}`;
    operationStatus.classList.remove('operation-error');
    if (!lastSnapshot?.fault) {
      errorView.textContent = 'No API errors, diagnostics, or latched fault.';
      errorView.classList.remove('has-error');
    }
  } catch (error) {
    operationStatus.textContent = `${label} raised a JavaScript/WASM exception.`;
    operationStatus.classList.add('operation-error');
    errorView.textContent = String(error);
    errorView.classList.add('has-error');
  }
}

function bindOperation(buttonId, methodName, label) {
  document.querySelector(buttonId).addEventListener('click', () => {
    callOperation(label, () => runtime[methodName]());
  });
}

profileSelect.addEventListener('change', setProfileHint);
document.querySelector('#load-example-button').addEventListener('click', () => loadExample(selectedProfile()));
document.querySelector('#add-tag-button').addEventListener('click', () => addTagRow());
document.querySelector('#load-program-button').addEventListener('click', () => {
  const profileId = selectedProfile();
  const rockwellRequestOrNull = profileId === 'Rockwell-LogixST-v1' ? getRockwellRequest() : null;
  callOperation('PlcRuntimeV2.load()', () => runtime.load(sourceEditor.value, profileId, rockwellRequestOrNull));
});
document.querySelector('#update-inputs-button').addEventListener('click', () => {
  const updates = [...inputsForm.querySelectorAll('[data-input-name]')].map((control) => ({
    name: control.dataset.inputName,
    value: valueForInput(control.dataset.valueType, control),
  }));
  callOperation('updateInputs()', () => runtime.updateInputs(updates));
});
inputsForm.addEventListener('submit', (event) => event.preventDefault());

bindOperation('#start-button', 'start', 'start()');
bindOperation('#pause-button', 'pause', 'pause()');
bindOperation('#resume-button', 'resume', 'resume()');
bindOperation('#stop-button', 'stop', 'stop()');
bindOperation('#tick-button', 'tick', 'tick() · one scan');
bindOperation('#step-button', 'step', 'step() · one scan');
bindOperation('#reset-button', 'reset', 'reset()');
bindOperation('#restart-button', 'restart', 'restart()');

// The runtime is created only after the actual generated ESM/WASM package loads.
try {
  await init();
  const version = apiVersionV2();
  runtime = new PlcRuntimeV2();
  setReady(true);
  if (version !== 2) {
    setReady(false);
    throw new Error(`expected API v2, received ${version}`);
  }
  for (const profile of PROFILE_IDS) {
    if (!EXAMPLES[profile]) throw new Error(`missing example for exact profile ${profile}`);
  }
  loadExample('GenericST-v1');
  setProfileHint();
  operationStatus.textContent = 'WASM ready. Select a profile, edit source, then compile/load explicitly.';
  refreshSnapshot();
} catch (error) {
  setReady(false);
  operationStatus.textContent = 'WebAssembly failed to initialize. Serve this page over HTTP and check the committed package files.';
  operationStatus.classList.add('operation-error');
  errorView.textContent = String(error);
  errorView.classList.add('has-error');
}

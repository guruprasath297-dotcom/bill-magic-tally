const form = document.querySelector('#settings-form');
const serverInput = document.querySelector('#server-url');
const tokenInput = document.querySelector('#bridge-token');
const startWithWindowsInput = document.querySelector('#start-with-windows');
const tokenHint = document.querySelector('#token-hint');
const saveButton = document.querySelector('#save-button');
const startButton = document.querySelector('#start-button');
const stopButton = document.querySelector('#stop-button');
const statusPill = document.querySelector('#status-pill');
const statusText = document.querySelector('#status-text');
const tallyState = document.querySelector('#tally-state');
const activityList = document.querySelector('#activity-list');
let events = [];

function setRunning(isRunning) {
  startButton.disabled = isRunning;
  stopButton.disabled = !isRunning;
  saveButton.disabled = isRunning;
  startWithWindowsInput.disabled = isRunning;
  statusPill.dataset.state = isRunning ? 'running' : '';
  statusText.textContent = isRunning ? 'Running' : 'Stopped';
}

function addEvent(event) {
  const time = event.at ? new Date(event.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
  events.unshift({ ...event, time });
  events = events.slice(0, 100);
  activityList.replaceChildren();
  for (const item of events) {
    const row = document.createElement('div');
    row.className = 'activity-row';
    row.dataset.kind = item.kind || 'info';
    const stamp = document.createElement('span');
    stamp.className = 'activity-time';
    stamp.textContent = item.time;
    const message = document.createElement('span');
    message.className = 'activity-message';
    message.textContent = item.message;
    row.append(stamp, message);
    activityList.append(row);
  }
  if (!events.length) {
    const empty = document.createElement('div');
    empty.className = 'activity-empty';
    empty.textContent = 'Activity will appear here when the bridge starts.';
    activityList.append(empty);
  }
}

window.bridge.onEvent((event) => {
  if (event.kind === 'started') setRunning(true);
  if (event.kind === 'stopped') setRunning(false);
  if (event.kind === 'heartbeat') {
    const state = event.tallyStatus || (event.message.includes('is responding') || event.message.includes('connected successfully') ? 'CONNECTED' : 'CONNECTION_FAILED');
    const labels = { CONNECTED: 'Connected', TALLY_ERROR: 'Tally error', HTTP_ERROR: 'HTTP error', INVALID_RESPONSE: 'Invalid response', CONNECTION_FAILED: 'Connection failed' };
    const online = state === 'CONNECTED';
    const label = labels[state] || 'Check activity';
    tallyState.textContent = label;
    tallyState.dataset.state = online ? 'online' : ['TALLY_ERROR', 'HTTP_ERROR', 'INVALID_RESPONSE'].includes(state) ? 'error' : 'offline';
    statusPill.dataset.state = online ? 'running' : 'error';
    statusText.textContent = online ? 'Running · Tally connected' : `Running · ${label}`;
  }
  if (event.kind === 'error') statusPill.dataset.state = 'error';
  if (event.kind === 'success' || event.kind === 'failure') tallyState.textContent = event.kind === 'success' ? 'Responding' : 'Check activity';
  addEvent(event);
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  saveButton.disabled = true;
  try {
    const saved = await window.bridge.saveConfig({ serverUrl: serverInput.value.trim(), token: tokenInput.value.trim(), startWithWindows: startWithWindowsInput.checked });
    serverInput.value = saved.serverUrl;
    startWithWindowsInput.checked = saved.startWithWindows === true;
    tokenInput.value = '';
    tokenHint.textContent = 'Token saved securely on this PC. Leave blank to keep the saved token.';
    addEvent({ kind: 'info', message: 'Settings saved securely on this PC.', at: new Date().toISOString() });
  } catch (error) {
    addEvent({ kind: 'error', message: error.message || 'Could not save settings.', at: new Date().toISOString() });
  } finally {
    saveButton.disabled = false;
  }
});

startButton.addEventListener('click', async () => {
  try { await window.bridge.start(); setRunning(true); }
  catch (error) { addEvent({ kind: 'error', message: error.message || 'Could not start the bridge.', at: new Date().toISOString() }); }
});
stopButton.addEventListener('click', async () => { await window.bridge.stop(); setRunning(false); });
document.querySelector('#clear-log').addEventListener('click', () => { events = []; addEvent({ kind: 'info', message: 'Activity cleared.', at: new Date().toISOString() }); });
document.querySelector('#open-diagnostics').addEventListener('click', async () => {
  try {
    await window.bridge.openDiagnosticsFolder();
  } catch (error) {
    addEvent({ kind: 'error', message: error.message || 'Could not open the diagnostics folder.', at: new Date().toISOString() });
  }
});

window.bridge.getConfig().then((config) => {
  serverInput.value = config.serverUrl;
  startWithWindowsInput.checked = config.startWithWindows === true;
  tokenHint.textContent = config.hasToken ? 'A token is already saved securely. Enter a new token only to replace it.' : 'Token will be saved on this PC only.';
  setRunning(config.running);
});

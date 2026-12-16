const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, safeStorage, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { normalizeAutoStartPreference, normalizeServerUrl, normalizeTallyPort, checkTallyConnection, processApprovedMasterAction, processPurchaseWithStockRecovery, synchronizeTallyMasters, makeResult, newRequestId } = require('./core.cjs');
const { writeMasterExportDiagnostic } = require('./master-diagnostics.cjs');

const BRIDGE_VERSION = '1.2.2';
const HEARTBEAT_MS = 45_000;
const POLL_MS = 7_000;
const MASTER_SYNC_POLL_MS = 30_000;
const MASTER_ACTION_POLL_MS = 7_000;
const REQUEST_TIMEOUT_MS = 20_000;
let mainWindow;
let running = false;
let abortController;
let lastHeartbeatAt = 0;
let lastMasterSyncPollAt = 0;
let lastMasterActionPollAt = 0;
let savedConfig = null;
let tray = null;
let isQuitting = false;

const configPath = () => path.join(app.getPath('userData'), 'settings.json');
const statePath = () => path.join(app.getPath('userData'), 'pending-sync.json');
const diagnosticsPath = () => path.join(app.getPath('userData'), 'diagnostics');
const sendEvent = (kind, message, extra = {}) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('bridge:event', { kind, message, at: new Date().toISOString(), ...extra });
};

async function atomicJsonWrite(file, value) {
  const temp = `${file}.${newRequestId()}.tmp`;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  await fs.rename(temp, file);
}

async function saveMasterExportDiagnostic(diagnostic) {
  try {
    await writeMasterExportDiagnostic(diagnosticsPath(), diagnostic);
    const message = diagnostic.stage === 'ROW_COUNT_MISMATCH'
      ? 'Saved the complete rejected Stock Item XML request and reply on this PC.'
      : diagnostic.stage === 'XML_INVALID'
        ? 'Saved the malformed Stock Item XML and parser location on this PC.'
        : 'Saved a local Stock Item XML count diagnostic.';
    sendEvent('info', `${message} Choose “Open diagnostics folder” to review it.`);
  } catch (error) {
    sendEvent('error', `Could not save the local Tally XML diagnostic: ${error instanceof Error ? error.message : 'file write failed'}.`);
  }
}

async function readConfig() {
  if (savedConfig) return savedConfig;
  try {
    const raw = JSON.parse(await fs.readFile(configPath(), 'utf8'));
    const token = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(raw.token, 'base64')) : '';
    savedConfig = { serverUrl: normalizeServerUrl(raw.serverUrl), token, startWithWindows: normalizeAutoStartPreference(raw.startWithWindows) };
  } catch {
    savedConfig = { serverUrl: '', token: '', startWithWindows: false };
  }
  return savedConfig;
}

async function readPending() {
  try { return JSON.parse(await fs.readFile(statePath(), 'utf8')); } catch { return null; }
}

async function writePending(value) {
  if (value) await atomicJsonWrite(statePath(), value);
  else await fs.rm(statePath(), { force: true });
}

function validateToken(token) {
  if (!/^tb_[a-f0-9]{64}$/.test(token)) throw new Error('The bridge token should start with tb_ and contain the full 64-character code.');
}

async function apiRequest(config, route, init = {}) {
  const url = new URL(route, `${config.serverUrl}/`);
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { authorization: `Bearer ${config.token}`, accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
  });
  const body = await response.text();
  let decoded;
  try { decoded = body ? JSON.parse(body) : {}; } catch { decoded = {}; }
  if (!response.ok) {
    const detail = typeof decoded?.error === 'string' ? decoded.error : `PurchaseFlow returned a connection error (${response.status}).`;
    throw new Error(detail.slice(0, 400));
  }
  return decoded;
}

async function sendHeartbeat(config, tally) {
  await apiRequest(config, '/api/public/tally-bridge/heartbeat', {
    method: 'POST',
    body: JSON.stringify({ computer_name: require('node:os').hostname().slice(0, 120), bridge_version: BRIDGE_VERSION, tally_running: tally.running, tally_company: tally.company, ...(Array.isArray(tally.companies) ? { tally_companies: tally.companies } : {}), tally_version: tally.version, ...(tally.error ? { error: tally.error } : {}) }),
  });
  lastHeartbeatAt = Date.now();
  sendEvent('heartbeat', tally.message || (tally.running ? 'TallyPrime connected successfully.' : 'TallyPrime connection failed.'), {
    tallyStatus: tally.status || (tally.running ? 'CONNECTED' : 'CONNECTION_FAILED'),
    tallyRunning: tally.running,
    port: tally.port,
  });
}

async function testTally(port) {
  return checkTallyConnection(port);
}

async function postJobResult(config, result) {
  const acknowledgement = await apiRequest(config, '/api/public/tally-bridge/result', { method: 'POST', body: JSON.stringify(result) });
  if (acknowledgement?.ignored_stale === true) {
    sendEvent('info', 'An older Tally response was ignored; PurchaseFlow has a newer attempt queued.');
    await writePending(null);
    return;
  }
  const acceptedResult = acknowledgement?.already_synced === true || acknowledgement?.result === 'SUCCESS'
    ? 'SUCCESS'
    : ['FAILED', 'MASTER_NOT_FOUND', 'MASTER_CREATE_FAILED'].includes(acknowledgement?.result) ? acknowledgement.result : result.result;
  const errorMessage = typeof acknowledgement?.error_message === 'string' ? acknowledgement.error_message : result.error_message;
  const summary = result.tally_import_summary;
  const importSummary = summary
    ? ` Tally reply: STATUS=${summary.status ?? 'not reported'}; CREATED=${summary.created}; ALTERED=${summary.altered}; ERRORS=${summary.errors}; CANCELLED=${summary.cancelled}; EXCEPTIONS=${summary.exceptions}.`
    : '';
  if (acceptedResult === 'SUCCESS') {
    sendEvent('success', `Purchase sent to TallyPrime${result.tally_voucher_number ? ` as voucher ${result.tally_voucher_number}` : ''}.`);
  } else if (acceptedResult === 'MASTER_NOT_FOUND' || acceptedResult === 'MASTER_CREATE_FAILED') {
    const resolution = result.master_resolution;
    const masterLabel = resolution?.master_type === 'LEDGER' ? 'Ledger' : 'Stock Item';
    const name = typeof resolution?.requested_name === 'string' ? ` “${resolution.requested_name}”` : '';
    sendEvent('info', `${masterLabel}${name} needs your approval in PurchaseFlow. The purchase remains pending${errorMessage ? `: ${errorMessage}` : '.'}`);
  } else {
    sendEvent('failure', `Purchase was not confirmed in TallyPrime: ${errorMessage || 'Import was rejected.'}${importSummary}`);
  }
  await writePending(null);
}

async function deliverPending(config) {
  const pending = await readPending();
  if (!pending) return false;
  if (pending.result) {
    sendEvent('info', 'Sending the saved Tally result to PurchaseFlow.');
    await postJobResult(config, pending.result);
    return true;
  }
  if (pending.job) {
    sendEvent('info', 'Resuming an interrupted purchase using its original Tally reference.');
    await processJob(config, pending.job);
    return true;
  }
  await writePending(null);
  return false;
}

async function processJob(config, job) {
  if (!job || typeof job.purchase_id !== 'string' || typeof job.idempotency_key !== 'string' || typeof job.payload !== 'string') {
    throw new Error('PurchaseFlow sent an incomplete purchase. It was not sent to TallyPrime.');
  }
  if (!['XML', 'JSON', 'JSONEX'].includes(job.mode)) throw new Error('PurchaseFlow sent an unsupported Tally format.');
  normalizeTallyPort(job.port);
  await writePending({ job });
  sendEvent('sending', `Sending a confirmed purchase to TallyPrime (${job.mode}).`, { purchaseId: job.purchase_id });
  const outcome = await processPurchaseWithStockRecovery(job, globalThis.fetch, (message) => sendEvent('info', message));
  const result = makeResult(job, outcome);
  await writePending({ result });
  await postJobResult(config, result);
}

async function processMasterSync(config, job) {
  try {
    sendEvent('info', `Synchronizing Tally masters for ${job.company}.`);
    const result = await synchronizeTallyMasters(
      job,
      globalThis.fetch,
      (event) => apiRequest(config, '/api/public/tally-bridge/master-sync', { method: 'POST', body: JSON.stringify(event) }),
      (message) => sendEvent('info', message),
      (diagnostic) => saveMasterExportDiagnostic(diagnostic),
    );
    const total = Object.values(result.counts).reduce((sum, count) => sum + count, 0);
    sendEvent('success', `Tally master refresh completed for ${job.company}: ${total} records received, ${result.recordsSaved} new records saved, ${result.recordsUpdated} existing records updated.`);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Tally master synchronization failed.';
    try {
      await apiRequest(config, '/api/public/tally-bridge/master-sync', {
        method: 'POST', body: JSON.stringify({ event: 'failed', run_id: job.id, message: message.slice(0, 2000) }),
      });
    } catch { /* The durable run will be recoverable after its Bridge lease expires. */ }
    sendEvent('failure', `Tally master refresh failed: ${message.slice(0, 300)}`);
  }
}

async function processApprovedMasterActionJob(config, job) {
  const typeLabel = job.action?.master_type === 'LEDGER' ? 'supplier Ledger' : 'Stock Item';
      sendEvent('info', `Processing your approved ${typeLabel} request: ${job.action?.master_name || 'unnamed master'}.`);
  const outcome = await processApprovedMasterAction(job, job.action, globalThis.fetch, (message) => sendEvent('info', message));
  const result = await apiRequest(config, '/api/public/tally-bridge/master-actions', {
    method: 'POST',
    body: JSON.stringify({
      action_id: job.id,
      result: outcome.ok ? 'CREATED' : 'FAILED',
      ...(outcome.ok ? { master_created: outcome.master } : { error_message: outcome.error_message }),
      timestamp: new Date().toISOString(),
    }),
  });
  if (result?.result === 'CREATED' || result?.already_created === true) {
    sendEvent('success', `TallyPrime verified ${typeLabel} “${result.master_name || outcome.master?.name || job.action.master_name}”.`);
  } else {
    sendEvent('failure', `TallyPrime did not verify ${typeLabel} “${job.action.master_name}”: ${outcome.error_message || result?.error_message || 'No master was created.'}`);
  }
}

async function tick(config) {
  if (Date.now() - lastHeartbeatAt >= HEARTBEAT_MS) {
    sendEvent('info', 'Checking PurchaseFlow connection.');
    const { tally_port: configuredPort } = await apiRequest(config, '/api/public/tally-bridge/config', { method: 'GET' });
    const port = normalizeTallyPort(configuredPort);
    sendEvent('info', 'PurchaseFlow connected.');
    sendEvent('info', `Tally configuration loaded. Tally port: ${port}.`);
    sendEvent('info', `Checking TallyPrime at http://127.0.0.1:${port}`);
    const tally = await testTally(port);
    await sendHeartbeat(config, tally);
  }
  if (await deliverPending(config)) return;
  if (Date.now() - lastMasterActionPollAt >= MASTER_ACTION_POLL_MS) {
    lastMasterActionPollAt = Date.now();
    const { job: masterAction } = await apiRequest(config, '/api/public/tally-bridge/master-actions', { method: 'GET' });
    if (masterAction) {
      await processApprovedMasterActionJob(config, masterAction);
      return;
    }
  }
  const { jobs = [] } = await apiRequest(config, '/api/public/tally-bridge/jobs?limit=1', { method: 'GET' });
  const job = jobs[0];
  if (job) {
    await processJob(config, job);
  }
  if (Date.now() - lastMasterSyncPollAt >= MASTER_SYNC_POLL_MS) {
    lastMasterSyncPollAt = Date.now();
    const { job: masterJob } = await apiRequest(config, '/api/public/tally-bridge/master-sync', { method: 'GET' });
    if (masterJob) await processMasterSync(config, masterJob);
  }
}

async function runLoop() {
  const config = await readConfig();
  while (running && !abortController.signal.aborted) {
    try {
      await tick(config);
    } catch (error) {
      if (!abortController.signal.aborted) sendEvent('error', error instanceof Error ? error.message : 'The bridge could not contact PurchaseFlow.');
    }
    if (!running || abortController.signal.aborted) break;
    try { await new Promise((resolve) => setTimeout(resolve, POLL_MS)); } catch { break; }
  }
  running = false;
  refreshTrayMenu();
  sendEvent('stopped', 'Bridge stopped.');
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) createWindow(true);
  mainWindow.show();
  mainWindow.focus();
}

function refreshTrayMenu() {
  if (!tray) return;
  tray.setToolTip(running ? 'PurchaseFlow Tally Bridge is running' : 'PurchaseFlow Tally Bridge is stopped');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open PurchaseFlow Tally Bridge', click: showWindow },
    { type: 'separator' },
    { label: running ? 'Bridge running' : 'Bridge stopped', enabled: false },
    { label: 'Start bridge', enabled: !running, click: () => { void startBridge().catch((error) => sendEvent('error', error.message)); } },
    { label: 'Stop bridge', enabled: running, click: () => { void stopBridge(); } },
    { type: 'separator' },
    { label: 'Exit', click: () => { isQuitting = true; void stopBridge(); app.quit(); } },
  ]));
}

function createTray() {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect x="1" y="1" width="30" height="30" rx="7" fill="#3b82f6"/><path d="M10 8h8.5a6.5 6.5 0 0 1 0 13H14v4h-4V8zm4 4v5h4.5a2.5 2.5 0 0 0 0-5H14z" fill="#fff"/></svg>';
  const icon = nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
  tray = new Tray(icon);
  tray.on('double-click', showWindow);
  refreshTrayMenu();
}

function createWindow(show = true) {
  mainWindow = new BrowserWindow({
    width: 860, height: 860, minWidth: 700, minHeight: 700, backgroundColor: '#111827', title: 'PurchaseFlow Tally Bridge', show,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'ui.html'));
  mainWindow.on('close', (event) => {
    if (running && !isQuitting) {
      event.preventDefault();
      mainWindow.hide();
      sendEvent('info', 'Bridge is still running in the system tray.');
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

async function startBridge() {
  const config = await readConfig();
  if (!config.serverUrl || !config.token) throw new Error('Save your PurchaseFlow address and bridge token first.');
  if (running) return { running: true };
  running = true;
  abortController = new AbortController();
  void runLoop();
  sendEvent('started', 'Bridge started. Checking PurchaseFlow and TallyPrime…');
  refreshTrayMenu();
  return { running: true };
}

async function stopBridge() {
  running = false;
  if (abortController) abortController.abort();
  lastHeartbeatAt = 0;
  lastMasterSyncPollAt = 0;
  refreshTrayMenu();
  return { running: false };
}

ipcMain.handle('config:get', async () => {
  const config = await readConfig();
  return { serverUrl: config.serverUrl, hasToken: Boolean(config.token), startWithWindows: config.startWithWindows, running };
});
ipcMain.handle('config:save', async (_event, incoming) => {
  const serverUrl = normalizeServerUrl(incoming?.serverUrl);
  const previous = await readConfig();
  const token = String(incoming?.token || '').trim() || previous.token;
  const startWithWindows = normalizeAutoStartPreference(incoming?.startWithWindows);
  validateToken(token);
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows secure storage is unavailable; the token was not saved.');
  const encrypted = safeStorage.encryptString(token).toString('base64');
  await atomicJsonWrite(configPath(), { serverUrl, token: encrypted, startWithWindows });
  if (process.platform === 'win32') {
    app.setLoginItemSettings({ openAtLogin: startWithWindows, path: process.execPath, args: ['--start-bridge'] });
  }
  savedConfig = { serverUrl, token, startWithWindows };
  sendEvent('info', 'Settings saved securely on this PC.');
  return { serverUrl, hasToken: true, startWithWindows, running };
});
ipcMain.handle('bridge:start', startBridge);
ipcMain.handle('bridge:stop', stopBridge);
ipcMain.handle('bridge:status', async () => ({ running }));
ipcMain.handle('diagnostics:open-folder', async () => {
  const directory = diagnosticsPath();
  await fs.mkdir(directory, { recursive: true });
  const error = await shell.openPath(directory);
  if (error) throw new Error(error);
  return { opened: true };
});

app.whenReady().then(async () => {
  createTray();
  const startInTray = process.argv.includes('--start-bridge');
  createWindow(!startInTray);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  if (startInTray) {
    try {
      await startBridge();
    } catch (error) {
      sendEvent('error', error instanceof Error ? error.message : 'The bridge could not start automatically.');
      showWindow();
    }
  }
});
app.on('window-all-closed', () => {
  if (running || isQuitting) return;
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => {
  isQuitting = true;
  running = false;
  if (abortController) abortController.abort();
});

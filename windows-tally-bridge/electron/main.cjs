const { app, BrowserWindow, ipcMain, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { normalizeServerUrl, normalizeTallyPort, parseTallyResponse, makeResult, newRequestId } = require('./core.cjs');

const BRIDGE_VERSION = '1.0.0';
const HEARTBEAT_MS = 45_000;
const POLL_MS = 7_000;
const REQUEST_TIMEOUT_MS = 20_000;
let mainWindow;
let running = false;
let abortController;
let lastHeartbeatAt = 0;
let savedConfig = null;

const configPath = () => path.join(app.getPath('userData'), 'settings.json');
const statePath = () => path.join(app.getPath('userData'), 'pending-sync.json');
const sendEvent = (kind, message, extra = {}) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('bridge:event', { kind, message, at: new Date().toISOString(), ...extra });
};

async function atomicJsonWrite(file, value) {
  const temp = `${file}.${newRequestId()}.tmp`;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  await fs.rename(temp, file);
}

async function readConfig() {
  if (savedConfig) return savedConfig;
  try {
    const raw = JSON.parse(await fs.readFile(configPath(), 'utf8'));
    const token = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(raw.token, 'base64')) : '';
    savedConfig = { serverUrl: normalizeServerUrl(raw.serverUrl), token };
  } catch {
    savedConfig = { serverUrl: '', token: '' };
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
    body: JSON.stringify({ computer_name: require('node:os').hostname().slice(0, 120), bridge_version: BRIDGE_VERSION, tally_running: tally.running, tally_company: tally.company, tally_version: tally.version, ...(tally.error ? { error: tally.error } : {}) }),
  });
  lastHeartbeatAt = Date.now();
  sendEvent('heartbeat', tally.running
    ? 'PurchaseFlow connected; TallyPrime is responding.'
    : `PurchaseFlow connected; TallyPrime is not responding on port ${tally.port ?? 9000}.`);
}

async function testTally(port) {
  const boundedPort = normalizeTallyPort(port);
  const probe = '<ENVELOPE><HEADER><TALLYREQUEST>Export Data</TALLYREQUEST></HEADER><BODY><EXPORTDATA><REQUESTDESC><REPORTNAME>List of Companies</REPORTNAME><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT></STATICVARIABLES></REQUESTDESC></EXPORTDATA></BODY></ENVELOPE>';
  const response = await fetch(`http://127.0.0.1:${boundedPort}`, {
    method: 'POST', headers: { 'content-type': 'text/xml; charset=utf-8', accept: 'application/xml, text/xml, application/json' }, body: probe,
    signal: AbortSignal.timeout(3500),
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`TallyPrime responded with HTTP ${response.status}.`);
  if (!body.trim() || /<LINEERROR>|<ERRORS>\s*[1-9]/i.test(body)) throw new Error('TallyPrime returned an error while checking its connection.');
  return { running: true, company: null, version: null, port: boundedPort };
}

async function postJobResult(config, result) {
  const acknowledgement = await apiRequest(config, '/api/public/tally-bridge/result', { method: 'POST', body: JSON.stringify(result) });
  const acceptedResult = acknowledgement?.already_synced === true || acknowledgement?.result === 'SUCCESS'
    ? 'SUCCESS'
    : acknowledgement?.result === 'FAILED' ? 'FAILED' : result.result;
  const errorMessage = typeof acknowledgement?.error_message === 'string' ? acknowledgement.error_message : result.error_message;
  sendEvent(acceptedResult === 'SUCCESS' ? 'success' : 'failure', acceptedResult === 'SUCCESS'
    ? `Purchase sent to TallyPrime${result.tally_voucher_number ? ` as voucher ${result.tally_voucher_number}` : ''}.`
    : `Purchase was not confirmed in TallyPrime: ${errorMessage || 'Import was rejected.'}`);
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
  const port = normalizeTallyPort(job.port);
  await writePending({ job });
  sendEvent('sending', `Sending a confirmed purchase to TallyPrime (${job.mode}).`, { purchaseId: job.purchase_id });
  let outcome;
  try {
    const response = await fetch(`http://127.0.0.1:${port}`, {
      method: 'POST', headers: { 'content-type': job.mode === 'XML' ? 'text/xml; charset=utf-8' : 'application/json; charset=utf-8', accept: 'application/xml, text/xml, application/json' },
      body: job.payload, signal: AbortSignal.timeout(60_000),
    });
    const responseText = await response.text();
    const parsed = response.ok ? parseTallyResponse(responseText) : { ok: false, created: 0, altered: 0, errors: [`TallyPrime returned HTTP ${response.status}.`], voucherNumber: null };
    if (!parsed.ok && parsed.errors.length === 0) parsed.errors.push('TallyPrime did not confirm that it created or changed the purchase.');
    outcome = { ...parsed, response: responseText.slice(0, 40_000) };
  } catch (error) {
    outcome = { ok: false, created: 0, altered: 0, errors: [error?.name === 'TimeoutError' ? 'TallyPrime did not respond within 60 seconds.' : 'Could not reach TallyPrime on the configured local port.'], response: null, voucherNumber: null };
  }
  const result = makeResult(job, outcome);
  await writePending({ result });
  await postJobResult(config, result);
}

async function tick(config) {
  if (Date.now() - lastHeartbeatAt >= HEARTBEAT_MS) {
    const { tally_port: configuredPort } = await apiRequest(config, '/api/public/tally-bridge/config', { method: 'GET' });
    const port = normalizeTallyPort(configuredPort);
    let tally = { running: false, company: null, version: null, port };
    try { tally = await testTally(port); } catch { /* the API status remains honest when Tally is unavailable */ }
    await sendHeartbeat(config, tally);
  }
  if (await deliverPending(config)) return;
  const { jobs = [] } = await apiRequest(config, '/api/public/tally-bridge/jobs?limit=1', { method: 'GET' });
  const job = jobs[0];
  if (job) await processJob(config, job);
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
  sendEvent('stopped', 'Bridge stopped.');
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 860, height: 820, minWidth: 700, minHeight: 650, backgroundColor: '#111827', title: 'PurchaseFlow Tally Bridge',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'ui.html'));
}

ipcMain.handle('config:get', async () => {
  const config = await readConfig();
  return { serverUrl: config.serverUrl, hasToken: Boolean(config.token), running };
});
ipcMain.handle('config:save', async (_event, incoming) => {
  const serverUrl = normalizeServerUrl(incoming?.serverUrl);
  const previous = await readConfig();
  const token = String(incoming?.token || '').trim() || previous.token;
  validateToken(token);
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows secure storage is unavailable; the token was not saved.');
  const encrypted = safeStorage.encryptString(token).toString('base64');
  await atomicJsonWrite(configPath(), { serverUrl, token: encrypted });
  savedConfig = { serverUrl, token };
  sendEvent('info', 'Settings saved securely on this PC.');
  return { serverUrl, hasToken: true, running };
});
ipcMain.handle('bridge:start', async () => {
  const config = await readConfig();
  if (!config.serverUrl || !config.token) throw new Error('Save your PurchaseFlow address and bridge token first.');
  if (running) return { running: true };
  running = true;
  abortController = new AbortController();
  void runLoop();
  sendEvent('started', 'Bridge started. Checking PurchaseFlow and TallyPrime…');
  return { running: true };
});
ipcMain.handle('bridge:stop', async () => {
  running = false;
  if (abortController) abortController.abort();
  lastHeartbeatAt = 0;
  return { running: false };
});
ipcMain.handle('bridge:status', async () => ({ running }));

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => {
  running = false;
  if (abortController) abortController.abort();
  if (process.platform !== 'darwin') app.quit();
});

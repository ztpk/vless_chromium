// VLESS Chromium — service worker.
//
// Owns the native host connection (which runs Xray-core), applies the browser
// proxy (PAC) and privacy settings, keeps servers/subscriptions, and serves
// the popup and options pages over chrome.runtime messaging.

import { NativeHost, HostError } from './lib/native.js';
import { loadAll, save } from './lib/store.js';
import { parseLinks, validateServer, toLink } from './lib/links.js';
import { buildConfig, buildProxyOutbounds, requiredGeoFiles, ConfigError } from './lib/xray.js';
import { buildPac } from './lib/pac.js';
import { geoUrls, DEFAULT_SETTINGS, DEFAULT_ROUTING, mergeDefaults } from './lib/defaults.js';
import { parseSubscriptionBody, parseSubscriptionHeaders, mergeSubscriptionServers } from './lib/subscription.js';
import { uid, normalizeHost, formatBadgeRate, deepClone } from './lib/util.js';
import { RELEASES_API_URL, UPDATE_CHECK_INTERVAL_MS, parseRelease } from './lib/update.js';

const t = (key, subs) => chrome.i18n.getMessage(key, subs) || key;

// ---------------------------------------------------------------------------
// State

let data = null; // {servers, subscriptions, settings, routing, state, pings}
const status = {
  phase: 'disconnected', // disconnected | connecting | connected | reconnecting | error
  error: null, // {code, message}
  warning: null,
  serverId: null,
  startedAt: 0,
  socksPort: 0,
  httpPort: 0,
  stats: { up: 0, down: 0, upRate: 0, downRate: 0 },
  host: null, // hello() info
  hostMissing: false,
  busy: null, // {kind:'ping'|'subscriptions'|'geo', ...}
};
let lastConfigJson = '';
let reconnectAttempt = 0;
let reconnectTimer = null;
let idleTimer = null;
const logRing = [];
const LOG_MAX = 1500;
const uiPorts = new Set();

const host = new NativeHost({
  onEvent: handleHostEvent,
  onDisconnect: handleHostDisconnect,
});

// Serialise state-changing operations.
let opChain = Promise.resolve();
function serial(fn) {
  const run = opChain.then(fn, fn);
  opChain = run.catch(() => {});
  return run;
}

const ready = init();

async function init() {
  data = await loadAll();
  status.serverId = data.state.activeServerId;
  const session = await chrome.storage.session.get('sessionStarted').catch(() => ({}));
  const freshBrowserSession = !session.sessionStarted;
  await chrome.storage.session.set({ sessionStarted: Date.now() }).catch(() => {});
  if (data.state.desired === 'connected') {
    if (freshBrowserSession && !data.settings.autoConnect) {
      await setDesired('disconnected');
      await clearBrowserProxy();
    } else {
      serial(() => doConnect({ restoring: true }));
    }
  } else {
    // Make sure a stale PAC from a crashed session does not linger.
    const cur = await chrome.proxy.settings.get({}).catch(() => null);
    if (cur?.levelOfControl === 'controlled_by_this_extension') await clearBrowserProxy();
  }
  updateBadge();
  ensureAlarms();
}

function ensureAlarms() {
  chrome.alarms.get('watchdog', (a) => {
    if (!a) chrome.alarms.create('watchdog', { periodInMinutes: 1 });
  });
}

// ---------------------------------------------------------------------------
// Logging & broadcasting

function addLog(text, level = 'info') {
  const line = { t: Date.now(), text: `[ext] ${level !== 'info' ? `${level.toUpperCase()}: ` : ''}${text}` };
  pushLogs([line]);
}

function pushLogs(lines) {
  for (const l of lines) {
    logRing.push(l);
    if (logRing.length > LOG_MAX) logRing.shift();
  }
  broadcast({ type: 'log', lines });
}

function broadcast(msg) {
  for (const p of uiPorts) {
    try {
      p.postMessage(msg);
    } catch {
      uiPorts.delete(p);
    }
  }
}

function publicStatus() {
  return {
    ...status,
    desired: data?.state.desired,
    activeServerId: data?.state.activeServerId,
  };
}

function emitStatus() {
  broadcast({ type: 'status', status: publicStatus() });
  updateBadge();
}

function emitData(keys) {
  broadcast({ type: 'data', keys });
}

function notify(title, message) {
  if (!data?.settings.notifications) return;
  chrome.notifications.create({
    type: 'basic',
    iconUrl: 'icons/icon-128.png',
    title,
    message: String(message || '').slice(0, 300),
    priority: 0,
  }).catch?.(() => {});
}

// ---------------------------------------------------------------------------
// Badge & icon

const ICONS = {
  on: { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png', 48: 'icons/icon-48.png', 128: 'icons/icon-128.png' },
  off: { 16: 'icons/icon-off-16.png', 32: 'icons/icon-off-32.png', 48: 'icons/icon-off-48.png', 128: 'icons/icon-off-128.png' },
};
let lastIcon = '';

function updateBadge() {
  const on = status.phase === 'connected';
  const iconKey = on || status.phase === 'connecting' ? 'on' : 'off';
  if (iconKey !== lastIcon) {
    lastIcon = iconKey;
    chrome.action.setIcon({ path: ICONS[iconKey] }).catch(() => {});
  }
  let text = '';
  let color = '#22c55e';
  const mode = data?.settings.badge || 'status';
  if (status.phase === 'connecting' || status.phase === 'reconnecting') {
    text = '…';
    color = '#f59e0b';
  } else if (status.phase === 'error') {
    text = '!';
    color = '#ef4444';
  } else if (on && mode === 'status') {
    text = 'ON';
  } else if (on && mode === 'speed') {
    text = formatBadgeRate(status.stats.downRate);
  }
  chrome.action.setBadgeText({ text }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ color }).catch(() => {});
  chrome.action.setBadgeTextColor?.({ color: '#ffffff' })?.catch?.(() => {});
  const server = activeServer();
  const title = on
    ? `VLESS Chromium — ${t('statusConnected')}${server ? `: ${server.name}` : ''}`
    : `VLESS Chromium — ${status.phase === 'error' ? t('statusError') : t('statusDisconnected')}`;
  chrome.action.setTitle({ title }).catch(() => {});
}

// ---------------------------------------------------------------------------
// Native host

function handleHostEvent(event, payload) {
  switch (event) {
    case 'stats':
      status.stats = payload;
      broadcast({ type: 'stats', stats: payload, startedAt: status.startedAt });
      if (data?.settings.badge === 'speed') updateBadge();
      break;
    case 'log':
      if (payload?.lines?.length) pushLogs(payload.lines);
      if (payload?.dropped) pushLogs([{ t: Date.now(), text: `[host] … ${payload.dropped} log lines dropped` }]);
      break;
    case 'ping':
      if (payload?.result) recordPing(payload.result, status.busy?.mode || 'real');
      break;
    default:
      break;
  }
}

function handleHostDisconnect(err, missing) {
  status.host = null;
  status.hostMissing = missing;
  status.socksPort = 0;
  status.httpPort = 0;
  const wasActive = ['connected', 'connecting', 'reconnecting'].includes(status.phase);
  if (wasActive && data.state.desired === 'connected') {
    addLog(`native host disconnected: ${err}`, 'error');
    status.phase = missing ? 'error' : 'reconnecting';
    status.error = { code: missing ? 'host_missing' : 'host_exited', message: err };
    lastConfigJson = '';
    if (!data.settings.killSwitch) clearBrowserProxy();
    emitStatus();
    if (!missing) scheduleReconnect();
    else notify(t('notifyErrorTitle'), t('errHostMissing'));
  } else if (wasActive) {
    status.phase = 'disconnected';
    emitStatus();
  }
}

async function ensureHost() {
  if (host.connected && host.info) return host.info;
  try {
    host.connect();
    const info = await host.hello();
    status.host = info;
    status.hostMissing = false;
    return info;
  } catch (e) {
    const missing = e.code === 'host_missing';
    status.hostMissing = missing;
    status.host = null;
    throw new HostError(missing ? t('errHostMissing') : e.message, missing ? 'host_missing' : e.code || 'host_error');
  }
}

// Closes the host when it is not needed so the service worker can sleep.
function scheduleIdleClose() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (status.phase === 'disconnected' && !status.busy && host.connected) {
      host.disconnect();
      status.host = null;
    }
  }, 90 * 1000);
}

// ---------------------------------------------------------------------------
// Browser proxy & privacy

async function applyBrowserProxy() {
  const pac = buildPac({ ...data.settings, socksPort: activeSocksPort() }, data.routing);
  await chrome.proxy.settings.set({ value: { mode: 'pac_script', pacScript: { data: pac, mandatory: true } }, scope: 'regular' });
  const cur = await chrome.proxy.settings.get({});
  if (cur.levelOfControl === 'controlled_by_other_extensions') {
    status.warning = { code: 'proxy_conflict', message: t('warnProxyConflict') };
  } else if (cur.levelOfControl === 'not_controllable') {
    status.warning = { code: 'proxy_policy', message: t('warnProxyPolicy') };
  } else {
    status.warning = null;
  }
  await applyPrivacy(true);
}

async function clearBrowserProxy() {
  try {
    await chrome.proxy.settings.clear({ scope: 'regular' });
  } catch (e) {
    console.warn(e);
  }
  await applyPrivacy(false);
}

async function applyPrivacy(on) {
  const net = chrome.privacy?.network;
  if (!net) return;
  try {
    if (on && data.settings.webrtcProtection) {
      await net.webRTCIPHandlingPolicy.set({ value: 'disable_non_proxied_udp' });
    } else {
      await net.webRTCIPHandlingPolicy.clear({});
    }
  } catch (e) {
    console.warn('webrtc policy', e);
  }
  try {
    if (on && data.settings.disablePrediction) await net.networkPredictionEnabled.set({ value: false });
    else await net.networkPredictionEnabled.clear({});
  } catch (e) {
    console.warn('prediction', e);
  }
}

// ---------------------------------------------------------------------------
// Connect / disconnect

function activeServer() {
  return data?.servers.find((s) => s.id === data.state.activeServerId) || null;
}

async function setDesired(desired, serverId) {
  data.state.desired = desired;
  if (serverId !== undefined) data.state.activeServerId = serverId;
  await save({ state: data.state });
}

async function ensureGeoFiles(config, info) {
  const needed = requiredGeoFiles(config);
  if (!needed.length) return;
  const have = new Set((info.geo || []).map((f) => f.name));
  const missing = needed.filter((n) => !have.has(n));
  if (!missing.length) return;
  const urls = geoUrls(data.settings);
  const files = missing.map((name) => ({ name, url: urls[name.replace('.dat', '')] })).filter((f) => f.url);
  if (files.length !== missing.length) {
    throw new HostError(t('errGeoUnknown', [missing.join(', ')]), 'geo_failed');
  }
  addLog(`downloading ${missing.join(', ')}…`);
  status.busy = { kind: 'geo' };
  emitStatus();
  try {
    try {
      await host.request('geo_update', { files }, { timeoutMs: 10 * 60 * 1000 });
    } catch (direct) {
      // GitHub may be blocked: bootstrap through the proxy without geo rules.
      addLog(`direct download failed (${direct.message}); retrying through the proxy`, 'warn');
      const bootstrap = buildConfig(activeServer(), data.settings, { ...DEFAULT_ROUTING, bypassLan: true }).config;
      const bootRes = await host.request('start', { config: bootstrap }, { timeoutMs: 20000 });
      try {
        await host.request('geo_update', { files, proxy: socksUrl(bootRes?.socksPort) }, { timeoutMs: 10 * 60 * 1000 });
      } finally {
        await host.request('stop').catch(() => {});
      }
    }
    await save({ geoUpdatedAt: Date.now() });
  } catch (e) {
    throw new HostError(t('errGeoFailed', [e.message]), 'geo_failed');
  } finally {
    status.busy = null;
  }
}

function activeSocksPort() {
  return status.socksPort || Number(data?.settings.socksPort) || 10808;
}

function socksUrl(port) {
  return `socks5://127.0.0.1:${port || activeSocksPort()}`;
}

async function doConnect({ serverId, restoring = false } = {}) {
  await ready;
  clearTimeout(reconnectTimer);
  if (serverId) data.state.activeServerId = serverId;
  let server = activeServer();
  if (!server && data.servers.length) {
    server = data.servers[0];
    data.state.activeServerId = server.id;
  }
  if (!server) {
    status.phase = 'error';
    status.error = { code: 'no_server', message: t('errNoServer') };
    emitStatus();
    return publicStatus();
  }
  await setDesired('connected', server.id);
  status.serverId = server.id;
  status.phase = restoring && status.phase === 'reconnecting' ? 'reconnecting' : 'connecting';
  status.error = null;
  emitStatus();
  try {
    const problems = validateServer(server).filter((p) => p.level === 'error');
    if (problems.length) throw new ConfigError(problems.map((p) => p.text).join('; '));
    const { config, statTags } = buildConfig(server, data.settings, data.routing);
    const info = await ensureHost();
    await ensureGeoFiles(config, info);
    const json = JSON.stringify(config);
    const st = await host.request('status').catch(() => null);
    const running = Boolean(st?.running);
    const configuredSocks = Number(data.settings.socksPort) || 10808;
    if (json !== lastConfigJson || !running) {
      const res = await host.request('start', { config, statTags }, { timeoutMs: 30000 });
      status.startedAt = res.startedAt;
      status.socksPort = res.socksPort || configuredSocks;
      status.httpPort = res.httpPort || 0;
      if (res.socksPort && res.socksPort !== configuredSocks) {
        addLog(`local port ${configuredSocks} was unavailable, using ${res.socksPort}`, 'warn');
      }
      lastConfigJson = json;
    } else if (st?.socksPort) {
      status.socksPort = st.socksPort;
      status.httpPort = st.httpPort || 0;
    }
    await applyBrowserProxy();
    status.phase = 'connected';
    status.error = null;
    reconnectAttempt = 0;
    addLog(`connected: ${server.name} (${server.address}:${server.port})`);
    emitStatus();
  } catch (e) {
    const code = e instanceof ConfigError ? 'config' : e.code || 'start_failed';
    addLog(`connect failed: ${e.message}`, 'error');
    status.error = { code, message: e.message };
    lastConfigJson = '';
    const retryable = code === 'host_exited' || code === 'timeout';
    if (retryable && data.settings.autoReconnect) {
      status.phase = 'reconnecting';
      scheduleReconnect();
    } else {
      status.phase = 'error';
      if (!data.settings.killSwitch) await clearBrowserProxy();
      if (!restoring) notify(t('notifyErrorTitle'), e.message);
    }
    emitStatus();
  }
  return publicStatus();
}

async function doDisconnect() {
  await ready;
  clearTimeout(reconnectTimer);
  await setDesired('disconnected');
  await clearBrowserProxy();
  if (host.connected) await host.request('stop', {}, { timeoutMs: 5000 }).catch(() => {});
  lastConfigJson = '';
  status.phase = 'disconnected';
  status.error = null;
  status.startedAt = 0;
  status.socksPort = 0;
  status.httpPort = 0;
  status.stats = { up: 0, down: 0, upRate: 0, downRate: 0 };
  addLog('disconnected');
  emitStatus();
  scheduleIdleClose();
  return publicStatus();
}

function scheduleReconnect() {
  if (!data.settings.autoReconnect || data.state.desired !== 'connected') return;
  clearTimeout(reconnectTimer);
  const delays = [1000, 2000, 5000, 10000, 20000, 30000, 60000];
  const delay = delays[Math.min(reconnectAttempt, delays.length - 1)];
  reconnectAttempt++;
  addLog(`reconnecting in ${delay / 1000}s (attempt ${reconnectAttempt})`);
  reconnectTimer = setTimeout(() => serial(() => doConnect({ restoring: true })), delay);
}

// Re-applies config after settings/routing/server edits while connected.
async function reapply() {
  if (data.state.desired !== 'connected' || !['connected', 'error', 'reconnecting'].includes(status.phase)) return;
  await doConnect({ restoring: status.phase !== 'connected' });
}

// ---------------------------------------------------------------------------
// Servers

function sanitizeServer(s) {
  const out = { ...s };
  out.port = Number(out.port) || 0;
  out.name = String(out.name || '').trim() || `${out.address}:${out.port}`;
  return out;
}

async function saveServer(server) {
  const s = sanitizeServer(server);
  if (!s.id) s.id = uid();
  const i = data.servers.findIndex((x) => x.id === s.id);
  if (i >= 0) data.servers[i] = { ...data.servers[i], ...s };
  else data.servers.push({ createdAt: Date.now(), ...s });
  await save({ servers: data.servers });
  emitData(['servers']);
  if (s.id === data.state.activeServerId) await reapply();
  return s;
}

async function deleteServers(ids) {
  const set = new Set(ids);
  data.servers = data.servers.filter((s) => !set.has(s.id));
  for (const id of ids) delete data.pings[id];
  if (set.has(data.state.activeServerId)) {
    data.state.activeServerId = data.servers[0]?.id || null;
    await save({ state: data.state });
  }
  await save({ servers: data.servers, pings: data.pings });
  emitData(['servers']);
}

async function importText(text) {
  const raw = String(text || '').trim();
  if (/^https?:\/\/\S+$/i.test(raw)) {
    const sub = await addSubscription({ url: raw });
    return { subscription: sub, added: sub.count || 0, errors: [] };
  }
  const parsed = parseSubscriptionBody(raw);
  if (!parsed.servers.length) {
    return { added: 0, errors: parsed.errors.length ? parsed.errors : [{ line: raw.slice(0, 60), error: t('errNothingToImport') }] };
  }
  for (const s of parsed.servers) data.servers.push({ ...s, subscriptionId: null });
  if (!data.state.activeServerId) {
    data.state.activeServerId = parsed.servers[0].id;
    await save({ state: data.state });
  }
  await save({ servers: data.servers });
  emitData(['servers']);
  return { added: parsed.servers.length, errors: parsed.errors, firstId: parsed.servers[0].id };
}

async function selectServer(id, connect) {
  if (!data.servers.some((s) => s.id === id)) throw new Error('unknown server');
  data.state.activeServerId = id;
  await save({ state: data.state });
  emitStatus();
  if (connect || data.state.desired === 'connected') return doConnect({ serverId: id });
  return publicStatus();
}

// ---------------------------------------------------------------------------
// Latency tests

async function recordPing(result, mode) {
  data.pings[result.id] = { ms: result.ms, error: result.error || '', mode, at: Date.now() };
  broadcast({ type: 'ping', result: data.pings[result.id], id: result.id });
}

let currentPingId = null;

async function pingServers(ids, mode) {
  if (status.busy?.kind === 'ping') return { busy: true };
  mode = mode === 'tcp' ? 'tcp' : 'real';
  const list = (ids?.length ? data.servers.filter((s) => ids.includes(s.id)) : data.servers);
  const targets = [];
  for (const s of list) {
    try {
      if (mode === 'tcp') {
        if (s.protocol === 'hysteria2') throw new Error('UDP (use real delay)');
        if (!s.address || !s.port) throw new Error('no address');
        targets.push({ id: s.id, address: s.address, port: Number(s.port) });
      } else {
        targets.push({ id: s.id, outbounds: buildProxyOutbounds(s, data.settings, 'proxy') });
      }
    } catch (e) {
      recordPing({ id: s.id, ms: -1, error: e.message }, mode);
    }
  }
  if (!targets.length) return { results: [] };
  await ensureHost();
  status.busy = { kind: 'ping', mode, total: targets.length };
  emitStatus();
  try {
    const req = host.request('ping', {
      mode,
      targets,
      url: data.settings.delayTestUrl,
      timeoutMs: Number(data.settings.delayTimeoutMs) || 6000,
      concurrency: mode === 'tcp' ? 16 : 8,
    }, { timeoutMs: 0, withId: true });
    currentPingId = req.id;
    const res = await req.promise;
    for (const r of res.results || []) {
      if (r.error === 'cancelled') continue;
      recordPing(r, mode);
    }
    await save({ pings: data.pings });
    return res;
  } finally {
    currentPingId = null;
    status.busy = null;
    emitStatus();
    scheduleIdleClose();
  }
}

// ---------------------------------------------------------------------------
// Subscriptions

function newSubscription(p) {
  return {
    id: uid(),
    name: String(p.name || '').trim(),
    url: String(p.url || '').trim(),
    enabled: true,
    autoUpdate: p.autoUpdate !== false,
    intervalHours: Number(p.intervalHours) || 0, // 0 = use provider's header or 12h
    userAgent: p.userAgent || '',
    lastUpdated: 0,
    lastError: '',
    meta: {},
    count: 0,
    createdAt: Date.now(),
  };
}

async function addSubscription(p) {
  if (!/^https?:\/\//i.test(String(p.url || '').trim())) throw new Error(t('errBadUrl'));
  const sub = newSubscription(p);
  data.subscriptions.push(sub);
  await save({ subscriptions: data.subscriptions });
  emitData(['subscriptions']);
  try {
    await updateSubscription(sub.id);
  } catch (e) {
    addLog(`subscription ${sub.url}: ${e.message}`, 'error');
  }
  return data.subscriptions.find((s) => s.id === sub.id);
}

async function fetchSubscription(sub) {
  await ensureHost();
  const params = {
    url: sub.url,
    userAgent: sub.userAgent || data.settings.subscriptionUserAgent || DEFAULT_SETTINGS.subscriptionUserAgent,
    timeoutMs: 30000,
  };
  const connected = status.phase === 'connected';
  const viaProxyFirst = data.settings.subscriptionViaProxy && connected;
  try {
    return await host.request('fetch', { ...params, proxy: viaProxyFirst ? socksUrl() : '' }, { timeoutMs: 45000 });
  } catch (e) {
    if (!connected || viaProxyFirst) throw e;
    addLog(`subscription direct fetch failed (${e.message}); retrying through the proxy`, 'warn');
    return host.request('fetch', { ...params, proxy: socksUrl() }, { timeoutMs: 45000 });
  }
}

async function updateSubscription(id) {
  const sub = data.subscriptions.find((s) => s.id === id);
  if (!sub) throw new Error('unknown subscription');
  try {
    const res = await fetchSubscription(sub);
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
    const parsed = parseSubscriptionBody(res.body);
    if (!parsed.servers.length) {
      throw new Error(parsed.errors[0]?.error || t('errEmptySubscription'));
    }
    const meta = parseSubscriptionHeaders(res.headers);
    const merged = mergeSubscriptionServers(data.servers, parsed.servers, sub.id);
    data.servers = merged.servers;
    sub.meta = meta;
    if (!sub.name && meta.title) sub.name = meta.title;
    if (!sub.name) {
      try {
        sub.name = new URL(sub.url).hostname;
      } catch {
        sub.name = sub.url;
      }
    }
    sub.lastUpdated = Date.now();
    sub.lastError = '';
    sub.count = parsed.servers.length;
    if (!data.servers.some((s) => s.id === data.state.activeServerId)) {
      data.state.activeServerId = data.servers.find((s) => s.subscriptionId === sub.id)?.id || data.servers[0]?.id || null;
      await save({ state: data.state });
    }
    addLog(`subscription "${sub.name}": ${sub.count} servers (+${merged.added} / -${merged.removed})`);
    return sub;
  } catch (e) {
    sub.lastError = e.message;
    sub.lastAttempt = Date.now();
    throw e;
  } finally {
    await save({ subscriptions: data.subscriptions, servers: data.servers });
    emitData(['subscriptions', 'servers']);
    scheduleIdleClose();
  }
}

async function updateAllSubscriptions({ onlyDue = false } = {}) {
  const results = [];
  const now = Date.now();
  for (const sub of data.subscriptions) {
    if (!sub.enabled) continue;
    if (onlyDue) {
      if (!sub.autoUpdate) continue;
      const hours = sub.intervalHours || sub.meta?.updateIntervalHours || 12;
      const last = Math.max(sub.lastUpdated || 0, sub.lastAttempt || 0);
      if (now - last < hours * 3600 * 1000) continue;
    }
    try {
      await updateSubscription(sub.id);
      results.push({ id: sub.id, ok: true });
    } catch (e) {
      results.push({ id: sub.id, ok: false, error: e.message });
    }
  }
  return results;
}

async function deleteSubscription(id, keepServers = false) {
  data.subscriptions = data.subscriptions.filter((s) => s.id !== id);
  if (keepServers) {
    data.servers = data.servers.map((s) => (s.subscriptionId === id ? { ...s, subscriptionId: null } : s));
  } else {
    const removed = new Set(data.servers.filter((s) => s.subscriptionId === id).map((s) => s.id));
    data.servers = data.servers.filter((s) => !removed.has(s.id));
    if (removed.has(data.state.activeServerId)) {
      data.state.activeServerId = data.servers[0]?.id || null;
      await save({ state: data.state });
    }
  }
  await save({ subscriptions: data.subscriptions, servers: data.servers });
  emitData(['subscriptions', 'servers']);
}

async function editSubscription(patch) {
  const sub = data.subscriptions.find((s) => s.id === patch.id);
  if (!sub) throw new Error('unknown subscription');
  for (const k of ['name', 'url', 'enabled', 'autoUpdate', 'intervalHours', 'userAgent']) {
    if (patch[k] !== undefined) sub[k] = patch[k];
  }
  sub.intervalHours = Number(sub.intervalHours) || 0;
  await save({ subscriptions: data.subscriptions });
  emitData(['subscriptions']);
  return sub;
}

// ---------------------------------------------------------------------------
// Settings & routing

async function saveSettings(patch) {
  data.settings = mergeDefaults(DEFAULT_SETTINGS, { ...data.settings, ...patch });
  await save({ settings: data.settings });
  emitData(['settings']);
  updateBadge();
  await reapply();
  return data.settings;
}

async function saveRouting(patch) {
  data.routing = mergeDefaults(DEFAULT_ROUTING, { ...data.routing, ...patch });
  await save({ routing: data.routing });
  emitData(['routing']);
  await reapply();
  return data.routing;
}

function siteKey(hostOrUrl) {
  return normalizeHost(hostOrUrl).replace(/^www\./, '');
}

function siteRuleOf(h) {
  const key = siteKey(h);
  if (!key) return 'auto';
  const strip = (e) => String(e).replace(/^domain:/, '');
  if (data.routing.proxyDomains.some((e) => strip(e) === key)) return 'proxy';
  if (data.routing.bypassDomains.some((e) => strip(e) === key)) return 'direct';
  return 'auto';
}

async function setSiteRule(h, action) {
  const key = siteKey(h);
  if (!key) throw new Error('bad host');
  const strip = (e) => String(e).replace(/^domain:/, '');
  const proxyDomains = data.routing.proxyDomains.filter((e) => strip(e) !== key);
  const bypassDomains = data.routing.bypassDomains.filter((e) => strip(e) !== key);
  if (action === 'proxy') proxyDomains.push(key);
  if (action === 'direct') bypassDomains.push(key);
  await saveRouting({ proxyDomains, bypassDomains });
  return siteRuleOf(key);
}

// ---------------------------------------------------------------------------
// Geo files

async function geoInfo() {
  await ensureHost();
  const res = await host.request('geo_info');
  scheduleIdleClose();
  return res;
}

async function geoUpdate() {
  await ensureHost();
  const urls = geoUrls(data.settings);
  status.busy = { kind: 'geo' };
  emitStatus();
  try {
    const files = [{ name: 'geoip.dat', url: urls.geoip }, { name: 'geosite.dat', url: urls.geosite }];
    const proxy = status.phase === 'connected' ? socksUrl() : '';
    const res = await host.request('geo_update', { files, proxy }, { timeoutMs: 10 * 60 * 1000 });
    await save({ geoUpdatedAt: Date.now() });
    addLog('geo files updated');
    // Rules are compiled at start: restart to pick up new lists.
    if (status.phase === 'connected' && requiredGeoFiles(JSON.parse(lastConfigJson || '{}')).length) {
      lastConfigJson = '';
      await doConnect({});
    }
    return res;
  } finally {
    status.busy = null;
    emitStatus();
    scheduleIdleClose();
  }
}

async function maybeAutoUpdateGeo() {
  const days = Number(data.settings.geoAutoUpdateDays) || 0;
  if (!days || status.phase !== 'connected' || status.busy) return;
  if (!requiredGeoFiles(JSON.parse(lastConfigJson || '{}')).length) return;
  const { geoUpdatedAt = 0 } = await chrome.storage.local.get('geoUpdatedAt');
  if (Date.now() - geoUpdatedAt < days * 86400 * 1000) return;
  await geoUpdate().catch((e) => addLog(`geo auto-update failed: ${e.message}`, 'warn'));
}

// ---------------------------------------------------------------------------
// Release update check

async function currentOs() {
  if (status.host?.os) return status.host.os;
  try {
    const info = await chrome.runtime.getPlatformInfo();
    if (info?.os === 'win') return 'windows';
    if (info?.os === 'mac') return 'darwin';
    return info?.os || '';
  } catch {
    return '';
  }
}

async function fetchLatestReleaseJson() {
  const headers = { Accept: 'application/vnd.github+json' };
  let directErr = null;
  try {
    const resp = await fetch(RELEASES_API_URL, { headers, signal: AbortSignal.timeout(10000) });
    if (resp.status === 404) return { notFound: true };
    if (resp.ok) return { json: await resp.json() };
    directErr = new Error(`HTTP ${resp.status}`);
  } catch (e) {
    directErr = e;
  }
  if (status.phase === 'connected' || host.connected) {
    try {
      const proxy = status.phase === 'connected' ? socksUrl() : '';
      const r = await host.request('fetch', {
        url: RELEASES_API_URL,
        headers,
        proxy,
        timeoutMs: 10000,
      }, { timeoutMs: 15000 });
      if (r.status === 404) return { notFound: true };
      if (r.status >= 200 && r.status < 300) return { json: JSON.parse(r.body) };
      throw new Error(`HTTP ${r.status}`);
    } catch (e) {
      throw directErr || e;
    }
  }
  throw directErr || new Error('Update check failed');
}

let updateCheckInFlight = null;
async function maybeCheckUpdate({ force = false } = {}) {
  if (!force && !data.settings.checkUpdates) return null;
  const lastAt = data.update?.checkedAt || 0;
  if (!force && lastAt && Date.now() - lastAt < UPDATE_CHECK_INTERVAL_MS) return null;
  if (updateCheckInFlight) return updateCheckInFlight;
  updateCheckInFlight = (async () => {
    const res = await fetchLatestReleaseJson();
    const now = Date.now();
    if (res.notFound) {
      data.update = { ...(data.update || {}), checkedAt: now };
      await save({ update: data.update });
      return { checked: true, hasUpdate: false, noReleases: true };
    }
    const os = await currentOs();
    const extVer = chrome.runtime.getManifest().version;
    const hostVer = status.host?.version || '';
    const rel = parseRelease(res.json, extVer, hostVer, os);
    if (!rel) {
      data.update = { ...(data.update || {}), checkedAt: now };
      await save({ update: data.update });
      return { checked: true, hasUpdate: false };
    }
    data.update = {
      version: rel.version,
      htmlUrl: rel.htmlUrl,
      downloadUrl: rel.downloadUrl,
      publishedAt: rel.publishedAt,
      checkedAt: now,
      dismissedVersion: data.update?.dismissedVersion || '',
    };
    await save({ update: data.update });
    emitData(['update']);
    return { checked: true, ...rel };
  })().finally(() => {
    updateCheckInFlight = null;
  });
  return updateCheckInFlight;
}

// ---------------------------------------------------------------------------
// QR

async function decodeQr(image) {
  await ensureHost();
  const res = await host.request('qr_decode', { image }, { timeoutMs: 20000 });
  scheduleIdleClose();
  return res.texts || [];
}

async function scanTabQr(windowId) {
  const image = await chrome.tabs.captureVisibleTab(windowId ?? chrome.windows.WINDOW_ID_CURRENT, { format: 'png' });
  const texts = await decodeQr(image);
  const results = [];
  for (const text of texts) results.push(await importText(text));
  const added = results.reduce((n, r) => n + (r.added || 0), 0);
  return { texts, added };
}

async function encodeQr(text) {
  await ensureHost();
  const res = await host.request('qr_encode', { text, size: 512 });
  scheduleIdleClose();
  return `data:image/png;base64,${res.png}`;
}

// ---------------------------------------------------------------------------
// Backup

function exportBackup() {
  return {
    app: 'vless-chromium',
    version: 1,
    exportedAt: new Date().toISOString(),
    servers: data.servers,
    subscriptions: data.subscriptions,
    settings: data.settings,
    routing: data.routing,
  };
}

async function importBackup(b) {
  if (!b || b.app !== 'vless-chromium') throw new Error(t('errBadBackup'));
  data.servers = Array.isArray(b.servers) ? b.servers : [];
  data.subscriptions = Array.isArray(b.subscriptions) ? b.subscriptions : [];
  data.settings = mergeDefaults(DEFAULT_SETTINGS, b.settings);
  data.routing = mergeDefaults(DEFAULT_ROUTING, b.routing);
  if (!data.servers.some((s) => s.id === data.state.activeServerId)) data.state.activeServerId = data.servers[0]?.id || null;
  await save({ servers: data.servers, subscriptions: data.subscriptions, settings: data.settings, routing: data.routing, state: data.state });
  emitData(['servers', 'subscriptions', 'settings', 'routing']);
  await reapply();
}

// ---------------------------------------------------------------------------
// Messaging API for the popup / options pages

const handlers = {
  getState: async () => ({
    status: publicStatus(),
    servers: data.servers,
    subscriptions: data.subscriptions,
    settings: data.settings,
    routing: data.routing,
    pings: data.pings,
    update: data.update,
  }),
  connect: ({ serverId } = {}) => serial(() => doConnect({ serverId })),
  disconnect: () => serial(doDisconnect),
  toggle: () => serial(() => (data.state.desired === 'connected' ? doDisconnect() : doConnect({}))),
  selectServer: ({ id, connect }) => serial(() => selectServer(id, connect)),
  saveServer: ({ server }) => serial(() => saveServer(server)),
  deleteServers: ({ ids }) => serial(() => deleteServers(ids)),
  importText: ({ text }) => serial(() => importText(text)),
  serverLink: ({ id }) => toLink(data.servers.find((s) => s.id === id) || {}),
  previewConfig: ({ id }) => {
    const s = data.servers.find((x) => x.id === id) || activeServer();
    return buildConfig(s, data.settings, data.routing).config;
  },
  validateConfig: async ({ config }) => {
    await ensureHost();
    return host.request('validate', { config });
  },
  ping: ({ ids, mode }) => pingServers(ids, mode || data.settings.pingMode),
  cancelPing: async () => {
    // Tests already in flight finish (bounded by the timeout); queued ones stop.
    if (currentPingId && host.connected) await host.request('cancel', { id: currentPingId }).catch(() => {});
    return true;
  },
  addSubscription: (p) => serial(() => addSubscription(p)),
  updateSubscription: ({ id }) => updateSubscription(id),
  updateAllSubscriptions: () => updateAllSubscriptions(),
  deleteSubscription: ({ id, keepServers }) => serial(() => deleteSubscription(id, keepServers)),
  editSubscription: (p) => serial(() => editSubscription(p)),
  saveSettings: ({ patch }) => serial(() => saveSettings(patch)),
  saveRouting: ({ patch }) => serial(() => saveRouting(patch)),
  getSiteRule: ({ host: h }) => siteRuleOf(h),
  setSiteRule: ({ host: h, action }) => serial(() => setSiteRule(h, action)),
  getLogs: () => logRing,
  clearLogs: async () => {
    logRing.length = 0;
    if (host.connected) await host.request('logs_clear').catch(() => {});
    return true;
  },
  hostInfo: async () => {
    try {
      const info = await ensureHost();
      scheduleIdleClose();
      return { installed: true, info };
    } catch (e) {
      return { installed: false, missing: e.code === 'host_missing', error: e.message };
    } finally {
      emitStatus();
    }
  },
  geoInfo: () => geoInfo(),
  geoUpdate: () => geoUpdate(),
  decodeQr: ({ image }) => decodeQr(image),
  scanTabQr: ({ windowId }) => scanTabQr(windowId),
  encodeQr: ({ text }) => encodeQr(text),
  exportBackup: () => exportBackup(),
  importBackup: ({ backup }) => serial(() => importBackup(backup)),
  resetPings: async () => {
    data.pings = {};
    await save({ pings: {} });
    emitData(['pings']);
  },
  checkUpdate: () => maybeCheckUpdate({ force: true }),
  dismissUpdate: async ({ version } = {}) => {
    data.update = { ...(data.update || {}), dismissedVersion: version || data.update?.version || '' };
    await save({ update: data.update });
    emitData(['update']);
    return true;
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fn = handlers[msg?.type];
  if (!fn) return false;
  (async () => {
    await ready;
    return fn(msg.payload || {}, sender);
  })().then(
    (result) => sendResponse({ ok: true, result: result === undefined ? null : deepClone(result) }),
    (e) => sendResponse({ ok: false, error: e?.message || String(e), code: e?.code }),
  );
  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'ui') return;
  uiPorts.add(port);
  port.onDisconnect.addListener(() => uiPorts.delete(port));
  ready.then(() => {
    try {
      port.postMessage({ type: 'status', status: publicStatus() });
    } catch {
      /* closed */
    }
  });
});

// ---------------------------------------------------------------------------
// Browser integration: install, menus, commands, alarms, proxy errors

chrome.runtime.onInstalled.addListener(async (details) => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'site-proxy', title: t('menuSiteProxy'), contexts: ['page'] });
    chrome.contextMenus.create({ id: 'site-direct', title: t('menuSiteDirect'), contexts: ['page'] });
    chrome.contextMenus.create({ id: 'site-auto', title: t('menuSiteAuto'), contexts: ['page'] });
    chrome.contextMenus.create({ id: 'sep1', type: 'separator', contexts: ['page'] });
    chrome.contextMenus.create({ id: 'scan-qr', title: t('menuScanQr'), contexts: ['page', 'image'] });
    chrome.contextMenus.create({ id: 'toggle', title: t('menuToggle'), contexts: ['action'] });
    chrome.contextMenus.create({ id: 'ping-all', title: t('menuPingAll'), contexts: ['action'] });
    chrome.contextMenus.create({ id: 'update-subs', title: t('menuUpdateSubs'), contexts: ['action'] });
  });
  ensureAlarms();
  if (details.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html#welcome') });
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  await ready;
  try {
    switch (info.menuItemId) {
      case 'site-proxy':
      case 'site-direct':
      case 'site-auto': {
        const h = siteKey(info.pageUrl || tab?.url || '');
        if (!h) return;
        await serial(() => setSiteRule(h, info.menuItemId.slice(5)));
        break;
      }
      case 'scan-qr': {
        const r = await scanTabQr(tab?.windowId);
        notify('VLESS Chromium', r.added ? t('qrImported', [String(r.added)]) : t('qrNothing'));
        break;
      }
      case 'toggle':
        await handlers.toggle();
        break;
      case 'ping-all':
        await pingServers(null, data.settings.pingMode);
        break;
      case 'update-subs':
        await updateAllSubscriptions();
        break;
      default:
        break;
    }
  } catch (e) {
    notify(t('notifyErrorTitle'), e.message);
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  await ready;
  if (command === 'toggle-connection') handlers.toggle();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  await ready;
  if (alarm.name !== 'watchdog') return;
  if (data.state.desired === 'connected' && status.phase !== 'connecting' && status.phase !== 'connected' && status.error?.code !== 'host_missing') {
    serial(() => doConnect({ restoring: true }));
  } else if (data.state.desired === 'connected' && status.phase === 'connected' && host.connected) {
    const st = await host.request('status', {}, { timeoutMs: 5000 }).catch(() => null);
    if (st && !st.running) serial(() => doConnect({ restoring: true }));
  }
  updateAllSubscriptions({ onlyDue: true }).catch(() => {});
  maybeAutoUpdateGeo();
  maybeCheckUpdate().catch(() => {});
});

let proxyErrorAt = 0;
chrome.proxy.onProxyError.addListener((details) => {
  if (Date.now() - proxyErrorAt < 5000) return;
  proxyErrorAt = Date.now();
  ready.then(() => {
    addLog(`browser proxy error: ${details.error}${details.details ? ` (${details.details})` : ''}`, 'warn');
    if (data.state.desired === 'connected' && !host.connected && status.phase !== 'connecting') {
      serial(() => doConnect({ restoring: true }));
    }
  });
});

chrome.runtime.onStartup.addListener(() => {
  // init() already ran at service-worker start; nothing else to do.
});

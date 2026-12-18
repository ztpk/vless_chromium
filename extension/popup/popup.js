import {
  t, localize, call, connectUi, applyTheme, h, toast, pingClass, pingText, fillIcons, readClipboard, icon,
} from '../ui/ui.js';
import { serverTags } from '../lib/links.js';
import { formatRate, formatBytes, formatDuration, hostFromUrl } from '../lib/util.js';
import { isUpdateVisible } from '../lib/update.js';

const $ = (id) => document.getElementById(id);

let state = null; // getState() result
let status = null;
let currentHost = '';
let sortByPing = false;
let timerHandle = null;

localize();
fillIcons();

async function refresh() {
  state = await call('getState');
  status = state.status;
  applyTheme(state.settings.theme);
  render();
}

function activeServer() {
  return state?.servers.find((s) => s.id === status.activeServerId) || null;
}

function render() {
  if (!state) return;
  renderStatus();
  renderServerCard();
  renderMode();
  renderSite();
  if (!$('view-servers').hidden) renderServerList();
}

function renderStatus() {
  const phase = status.phase;
  document.body.className = phase;
  const labels = {
    disconnected: t('statusDisconnected'),
    connecting: t('statusConnecting'),
    reconnecting: t('statusReconnecting'),
    connected: t('statusConnected'),
    error: t('statusError'),
  };
  $('state-text').textContent = labels[phase] || phase;
  $('power').setAttribute('aria-label', phase === 'connected' ? t('disconnect') : t('connect'));
  renderStats(status.stats || {});
  clearInterval(timerHandle);
  if (phase === 'connected' && status.startedAt) {
    const tick = () => {
      $('timer').textContent = formatDuration((Date.now() - status.startedAt) / 1000);
    };
    tick();
    timerHandle = setInterval(tick, 1000);
  } else {
    $('timer').textContent = '';
  }
  renderBanner();
}

function renderStats(st) {
  $('down-rate').textContent = formatRate(st.downRate || 0);
  $('up-rate').textContent = formatRate(st.upRate || 0);
  $('down-total').textContent = formatBytes(st.down || 0);
  $('up-total').textContent = formatBytes(st.up || 0);
}

function renderBanner() {
  const b = $('banner');
  b.replaceChildren();
  let kind = '';
  let text = '';
  const actions = [];
  if (status.error?.code === 'host_missing' || status.hostMissing) {
    kind = 'error';
    text = t('errHostMissing');
    actions.push(h('button', { class: 'btn small primary', onclick: () => openOptions('host') }, t('installHelper')));
  } else if (status.error) {
    kind = 'error';
    text = status.error.message;
    if (status.error.code === 'no_server') {
      actions.push(h('button', { class: 'btn small primary', onclick: showServers }, t('addServer')));
    }
  } else if (status.warning) {
    kind = 'warn';
    text = status.warning.message;
  } else if (status.busy?.kind === 'geo') {
    kind = 'info';
    text = t('geoDownloading');
  } else if (isUpdateVisible(state.update, chrome.runtime.getManifest().version, status.host?.version)) {
    kind = 'info';
    text = t('updateAvailable', state.update.version);
    actions.push(
      h('button', {
        class: 'btn small primary',
        onclick: () => chrome.tabs.create({ url: state.update.downloadUrl || state.update.htmlUrl }),
      }, t('download')),
      h('button', {
        class: 'btn small ghost',
        onclick: () => call('dismissUpdate', { version: state.update.version }).then(refresh),
      }, t('dismiss')),
    );
  }
  b.hidden = !kind;
  if (!kind) return;
  b.className = `banner ${kind}`;
  b.append(h('div', { class: 'grow' }, h('div', {}, text), actions.length ? h('div', { class: 'banner-actions' }, actions) : null));
}

function renderServerCard() {
  const s = activeServer();
  const tags = $('server-tags');
  tags.replaceChildren();
  if (!s) {
    $('server-name').textContent = state.servers.length ? t('chooseServer') : t('noServersShort');
    $('server-ping').textContent = '';
    return;
  }
  $('server-name').textContent = s.name;
  serverTags(s).forEach((tag, i) => tags.append(h('span', { class: `chip ${i === 0 ? 'accent' : ''}` }, tag)));
  const p = state.pings[s.id];
  $('server-ping').className = `ping ${pingClass(p)}`;
  $('server-ping').textContent = p ? pingText(p) : '';
}

function renderMode() {
  for (const b of $('mode').querySelectorAll('button')) {
    b.classList.toggle('active', b.dataset.mode === state.routing.mode);
  }
}

async function renderSite() {
  if (!currentHost) {
    $('site-section').hidden = true;
    return;
  }
  $('site-section').hidden = false;
  $('site-host').textContent = currentHost.replace(/^www\./, '');
  const rule = await call('getSiteRule', { host: currentHost }).catch(() => 'auto');
  for (const b of $('site-rule').querySelectorAll('button')) b.classList.toggle('active', b.dataset.rule === rule);
}

// --- Server list -------------------------------------------------------------

function showServers() {
  $('view-main').hidden = true;
  $('view-servers').hidden = false;
  renderServerList();
  $('search').focus();
}

function showMain() {
  $('view-servers').hidden = true;
  $('view-main').hidden = false;
}

function renderServerList() {
  const q = $('search').value.trim().toLowerCase();
  const list = $('server-list');
  list.replaceChildren();
  const subs = new Map(state.subscriptions.map((s) => [s.id, s]));
  const groups = new Map();
  for (const s of state.servers) {
    if (q && !`${s.name} ${s.address}`.toLowerCase().includes(q)) continue;
    const key = s.subscriptionId && subs.has(s.subscriptionId) ? s.subscriptionId : '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  $('empty').hidden = state.servers.length > 0;
  const pingVal = (s) => {
    const p = state.pings[s.id];
    if (!p) return 1e9;
    return p.ms < 0 ? 1e10 : p.ms;
  };
  for (const [key, servers] of groups) {
    if (sortByPing) servers.sort((a, b) => pingVal(a) - pingVal(b));
    if (groups.size > 1 || key) {
      const title = key ? subs.get(key).name || subs.get(key).url : t('manualServers');
      list.append(h('div', { class: 'group-title' }, h('span', { class: 'ellipsis' }, title), h('span', { class: 'count' }, `· ${servers.length}`)));
    }
    for (const s of servers) {
      const p = state.pings[s.id];
      const row = h('button', {
        class: `srv ${s.id === status.activeServerId ? 'active' : ''}`,
        dataset: { id: s.id },
        onclick: () => choose(s.id),
      },
      h('span', { class: 'dot' }),
      h('div', { class: 'meta' },
        h('div', { class: 'name ellipsis' }, s.name),
        h('div', { class: 'sub ellipsis' }, serverTags(s).join(' · '))),
      h('span', { class: `ping ${pingClass(p)}`, dataset: { ping: s.id } }, pingText(p)));
      list.append(row);
    }
  }
}

async function choose(id) {
  showMain();
  status.activeServerId = id;
  renderServerCard();
  try {
    await call('selectServer', { id, connect: true });
  } catch (e) {
    toast(e.message, 'error');
  }
}

// --- Actions -------------------------------------------------------------------

function openOptions(hash = '') {
  chrome.tabs.create({ url: chrome.runtime.getURL(`options/options.html${hash ? `#${hash}` : ''}`) });
  window.close();
}

async function importFromClipboard() {
  try {
    const text = await readClipboard();
    if (!text.trim()) {
      toast(t('clipboardEmpty'), 'error');
      return;
    }
    const r = await call('importText', { text });
    if (r.added) toast(t('importedN', r.added), 'ok');
    else toast(r.errors?.[0]?.error || t('errNothingToImport'), 'error');
    await refresh();
  } catch (e) {
    toast(e.message, 'error');
  }
}

$('power').addEventListener('click', async () => {
  if (!state.servers.length) {
    showServers();
    return;
  }
  try {
    await call('toggle');
  } catch (e) {
    toast(e.message, 'error');
  }
});

$('btn-options').addEventListener('click', () => openOptions());
$('server-card').addEventListener('click', showServers);
$('btn-back').addEventListener('click', showMain);
$('search').addEventListener('input', renderServerList);
$('btn-paste').addEventListener('click', importFromClipboard);
$('btn-empty-paste').addEventListener('click', importFromClipboard);
$('btn-empty-options').addEventListener('click', () => openOptions('servers'));
$('btn-sort').addEventListener('click', () => {
  sortByPing = !sortByPing;
  $('btn-sort').classList.toggle('active', sortByPing);
  renderServerList();
});
$('btn-ping').addEventListener('click', async () => {
  const btn = $('btn-ping');
  btn.disabled = true;
  btn.replaceChildren(h('span', { class: 'spinner' }));
  try {
    await call('ping', {});
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false;
    btn.replaceChildren(icon('zap'));
  }
});
$('btn-scan').addEventListener('click', async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const r = await call('scanTabQr', { windowId: tab?.windowId });
    toast(r.added ? t('qrImported', r.added) : t('qrNothing'), r.added ? 'ok' : 'error');
    await refresh();
  } catch (e) {
    toast(e.message, 'error');
  }
});

$('mode').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-mode]');
  if (!b) return;
  state.routing.mode = b.dataset.mode;
  renderMode();
  try {
    await call('saveRouting', { patch: { mode: b.dataset.mode } });
  } catch (err) {
    toast(err.message, 'error');
  }
});

$('site-rule').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-rule]');
  if (!b || !currentHost) return;
  for (const x of $('site-rule').querySelectorAll('button')) x.classList.toggle('active', x === b);
  try {
    await call('setSiteRule', { host: currentHost, action: b.dataset.rule });
    toast(t('siteRuleSaved'), 'ok');
  } catch (err) {
    toast(err.message, 'error');
  }
});

// --- Live updates --------------------------------------------------------------

connectUi((msg) => {
  if (!state) return;
  switch (msg.type) {
    case 'status':
      status = msg.status;
      renderStatus();
      renderServerCard();
      if (!$('view-servers').hidden) renderServerList();
      break;
    case 'stats':
      status.stats = msg.stats;
      renderStats(msg.stats);
      break;
    case 'ping': {
      state.pings[msg.id] = msg.result;
      const el = document.querySelector(`[data-ping="${CSS.escape(msg.id)}"]`);
      if (el) {
        el.className = `ping ${pingClass(msg.result)}`;
        el.textContent = pingText(msg.result);
      }
      if (msg.id === status.activeServerId) renderServerCard();
      break;
    }
    case 'data':
      refresh();
      break;
    default:
      break;
  }
});

(async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    currentHost = hostFromUrl(tab?.url || '');
    if (currentHost) {
      $('site-favicon').src = tab.favIconUrl || '';
      $('site-favicon').hidden = !tab.favIconUrl;
    }
  } catch {
    currentHost = '';
  }
  await refresh();
})();

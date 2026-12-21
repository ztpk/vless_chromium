import {
  t, localize, call, connectUi, applyTheme, h, toast, pingClass, pingText, fillIcons, icon, copyText, readClipboard,
  relativeTime, fileToDataUrl, downloadJson, openModal, confirmDialog,
} from '../ui/ui.js';
import {
  emptyServer, serverTags, validateServer, toLink, NETWORKS, FINGERPRINTS, SS_METHODS, parseLinks,
} from '../lib/links.js';
import { formatBytes, splitLines, uid, debounce } from '../lib/util.js';
import { GEO_SOURCES } from '../lib/defaults.js';
import { isUpdateVisible, WINDOWS_SETUP_ASSET, WINDOWS_SETUP_URL, RELEASES_PAGE_URL } from '../lib/update.js';

const $ = (id) => document.getElementById(id);
const DEFAULT_EXTENSION_IDS = new Set([
  'dodglaofcfghdbelafjkjdgfehkeoikj', // unpacked / GitHub
  'ojoodflbgenhfhglpehnlnaonjgdbnkl', // Opera Add-ons
]);

let state = null;
let status = null;
let page = 'servers';
let showWelcome = false;
let sortByPing = false;
const selected = new Set();

localize();
fillIcons();

// ---------------------------------------------------------------------------
// Data & routing between pages

async function refresh() {
  state = await call('getState');
  status = state.status;
  applyTheme(state.settings.theme);
  renderSidebar();
  renderPage();
}

function setPage(name) {
  const pages = ['servers', 'subscriptions', 'routing', 'settings', 'logs', 'host', 'backup'];
  if (name === 'welcome') {
    showWelcome = true;
    name = 'host';
  }
  page = pages.includes(name) ? name : 'servers';
  for (const p of pages) $(`page-${p}`).hidden = p !== page;
  for (const a of document.querySelectorAll('.nav a')) a.classList.toggle('active', a.dataset.page === page);
  renderPage();
}

function renderPage() {
  if (!state) return;
  switch (page) {
    case 'servers':
      renderServers();
      break;
    case 'subscriptions':
      renderSubscriptions();
      break;
    case 'routing':
      renderRouting();
      break;
    case 'settings':
      renderSettings();
      break;
    case 'logs':
      loadLogs();
      break;
    case 'host':
      renderHost();
      break;
    default:
      break;
  }
}

window.addEventListener('hashchange', () => setPage(location.hash.slice(1)));

function renderSidebar() {
  const labels = {
    disconnected: t('statusDisconnected'),
    connecting: t('statusConnecting'),
    reconnecting: t('statusReconnecting'),
    connected: t('statusConnected'),
    error: t('statusError'),
  };
  const s = state.servers.find((x) => x.id === status.activeServerId);
  const el = $('side-status');
  el.className = `side-status ${status.phase}`;
  el.textContent = labels[status.phase] + (s && status.phase === 'connected' ? ` · ${s.name}` : '');
  document.body.classList.toggle('connected', status.phase === 'connected');
  const btn = $('side-power');
  btn.querySelector('span:not(.ico)')?.remove();
  btn.append(h('span', {}, status.desired === 'connected' ? t('disconnect') : t('connect')));
  const banner = $('global-banner');
  banner.replaceChildren();
  let kind = '';
  let text = '';
  let updateBanner = false;
  if (status.hostMissing || status.error?.code === 'host_missing') {
    kind = 'error';
    text = t('errHostMissing');
  } else if (status.error) {
    kind = 'error';
    text = status.error.message;
  } else if (status.warning) {
    kind = 'warn';
    text = status.warning.message;
  } else if (status.busy?.kind === 'geo') {
    kind = 'info';
    text = t('geoDownloading');
  } else if (isUpdateVisible(state.update, chrome.runtime.getManifest().version, status.host?.version)) {
    kind = 'info';
    text = t('updateAvailable', state.update.version);
    updateBanner = true;
  }
  banner.hidden = !kind || (page === 'host' && kind === 'error' && status.hostMissing);
  banner.className = `banner ${kind}`;
  if (kind) {
    banner.append(h('div', { class: 'grow' }, text));
    if (status.hostMissing) banner.append(h('a', { href: '#host', class: 'btn small primary' }, t('installHelper')));
    if (updateBanner) {
      banner.append(
        h('a', {
          href: state.update.downloadUrl || state.update.htmlUrl,
          target: '_blank',
          rel: 'noopener',
          class: 'btn small primary',
        }, t('download')),
        h('button', {
          class: 'btn small ghost',
          onclick: () => call('dismissUpdate', { version: state.update.version }).then(refresh),
        }, t('dismiss')),
      );
    }
  }
  $('side-foot').textContent = status.host ? `host ${status.host.version} · Xray ${status.host.xrayVersion}` : `v${chrome.runtime.getManifest().version}`;
}

$('side-power').addEventListener('click', async () => {
  try {
    await call('toggle');
  } catch (e) {
    toast(e.message, 'error');
  }
});

// ---------------------------------------------------------------------------
// Servers

function renderServers() {
  const q = $('srv-search').value.trim().toLowerCase();
  const root = $('srv-groups');
  root.replaceChildren();
  for (const b of $('ping-mode').querySelectorAll('button')) b.classList.toggle('active', b.dataset.mode === state.settings.pingMode);
  $('srv-sort').classList.toggle('primary', sortByPing);
  $('srv-empty').hidden = state.servers.length > 0;
  const subs = new Map(state.subscriptions.map((s) => [s.id, s]));
  const groups = new Map([['', []]]);
  for (const s of state.subscriptions) groups.set(s.id, []);
  for (const s of state.servers) {
    if (q && !`${s.name} ${s.address} ${serverTags(s).join(' ')}`.toLowerCase().includes(q)) continue;
    const key = s.subscriptionId && subs.has(s.subscriptionId) ? s.subscriptionId : '';
    groups.get(key).push(s);
  }
  const pingVal = (s) => {
    const p = state.pings[s.id];
    if (!p) return 1e9;
    return p.ms < 0 ? 1e10 : p.ms;
  };
  for (const [key, servers] of groups) {
    if (!servers.length) continue;
    if (sortByPing) servers.sort((a, b) => pingVal(a) - pingVal(b));
    const sub = subs.get(key);
    const allSel = servers.every((s) => selected.has(s.id));
    const selAll = h('input', { type: 'checkbox', title: t('selectAll') });
    selAll.checked = allSel;
    selAll.addEventListener('change', () => {
      for (const s of servers) {
        if (selAll.checked) selected.add(s.id);
        else selected.delete(s.id);
      }
      renderServers();
    });
    const head = h('div', { class: 'group-head' },
      selAll,
      h('span', { class: 'grow ellipsis' }, sub ? sub.name || sub.url : t('manualServers'), ' ', h('span', { class: 'count' }, `· ${servers.length}`)),
      h('button', { class: 'btn small ghost', onclick: () => runPing(servers.map((s) => s.id)) }, icon('zap'), t('ping')),
      sub ? h('button', { class: 'btn small ghost', onclick: () => updateSub(sub.id) }, icon('refresh'), t('update')) : null);
    const group = h('div', { class: 'group' }, head);
    for (const s of servers) group.append(serverRow(s));
    root.append(group);
  }
  const n = selected.size;
  $('srv-delete-selected').hidden = n === 0;
  $('srv-delete-selected').querySelector('span:not(.ico)').textContent = `${t('deleteSelected')} (${n})`;
}

function serverRow(s) {
  const p = state.pings[s.id];
  const problems = validateServer(s);
  const cb = h('input', { type: 'checkbox' });
  cb.checked = selected.has(s.id);
  cb.addEventListener('change', () => {
    if (cb.checked) selected.add(s.id);
    else selected.delete(s.id);
    renderServers();
  });
  const warn = problems.length
    ? h('span', { class: 'warn-ico', title: problems.map((x) => x.text).join('\n') }, icon('info'))
    : null;
  const act = (name, title, fn, cls = '') => h('button', { class: `btn icon small ghost ${cls}`, title, onclick: fn }, icon(name));
  return h('div', { class: `srow ${s.id === status.activeServerId ? 'active' : ''}`, dataset: { id: s.id } },
    cb,
    h('span', { class: 'dot' }),
    h('div', { class: 'grow' },
      h('div', { class: 'name ellipsis', title: t('connectTo'), onclick: () => connectTo(s.id) }, s.name, warn),
      h('div', { class: 'addr ellipsis' }, s.address ? `${s.address}:${s.port}` : '')),
    h('div', { class: 'tags' }, serverTags(s).map((x, i) => h('span', { class: `chip ${i === 0 ? 'accent' : ''}` }, x))),
    h('span', { class: `ping ${pingClass(p)}`, dataset: { ping: s.id }, title: p?.error || '' }, pingText(p)),
    h('div', { class: 'actions' },
      act('power', t('connectTo'), () => connectTo(s.id)),
      act('zap', t('ping'), () => runPing([s.id])),
      act('edit', t('edit'), () => openEditor(s)),
      s.protocol !== 'custom' ? act('share', t('share'), () => openShare(s)) : null,
      act('code', t('showConfig'), () => openConfigPreview(s)),
      act('copy', t('duplicate'), () => duplicateServer(s)),
      act('trash', t('delete'), () => deleteServers([s.id]), 'danger')));
}

async function connectTo(id) {
  try {
    await call('selectServer', { id, connect: true });
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function runPing(ids) {
  const btn = $('srv-ping');
  btn.disabled = true;
  try {
    await call('ping', { ids, mode: state.settings.pingMode });
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

async function deleteServers(ids) {
  if (!ids.length) return;
  const ok = await confirmDialog(t('confirmDeleteServers', ids.length), { okText: t('delete'), danger: true });
  if (!ok) return;
  await call('deleteServers', { ids });
  for (const id of ids) selected.delete(id);
  toast(t('deleted'), 'ok');
}

async function duplicateServer(s) {
  const copy = { ...s, id: uid(), name: `${s.name} (copy)`, subscriptionId: null, createdAt: Date.now() };
  await call('saveServer', { server: copy });
}

async function doImport(text) {
  const r = await call('importText', { text });
  if (r.subscription) toast(t('subscriptionAdded', r.subscription.count || 0), 'ok');
  else if (r.added) toast(t('importedN', r.added), 'ok');
  if (r.errors?.length) toast(`${t('importErrors', r.errors.length)}: ${r.errors[0].error}`, 'error');
  return r;
}

function openImport() {
  const ta = h('textarea', { rows: 10, spellcheck: 'false', placeholder: 'vless://…\nvmess://…\nhttps://… (subscription)' });
  const preview = h('div', { class: 'hint' });
  ta.addEventListener('input', debounce(() => {
    const r = parseLinks(ta.value);
    preview.textContent = ta.value.trim() ? t('importPreview', [r.servers.length, r.errors.length]) : '';
  }, 200));
  const m = openModal({
    title: t('import'),
    body: h('div', { class: 'stack' }, h('p', { class: 'hint' }, t('importHint')), ta, preview),
    footer: [
      h('button', { class: 'btn', onclick: () => m.close() }, t('cancel')),
      h('button', {
        class: 'btn primary',
        onclick: async () => {
          try {
            const r = await doImport(ta.value);
            if (r.added || r.subscription) m.close();
          } catch (e) {
            toast(e.message, 'error');
          }
        },
      }, t('import')),
    ],
  });
  setTimeout(() => ta.focus(), 50);
}

// --- Server editor -------------------------------------------------------------

const FLOWS = ['', 'xtls-rprx-vision', 'xtls-rprx-vision-udp443'];
const VMESS_CIPHERS = ['auto', 'aes-128-gcm', 'chacha20-poly1305', 'none', 'zero'];
const KCP_HEADERS = ['', 'srtp', 'utp', 'wechat-video', 'dtls', 'wireguard', 'dns'];
const XHTTP_MODES = ['auto', 'packet-up', 'stream-up', 'stream-one'];

function editorFields(s) {
  const f = [];
  const add = (key, type = 'text', extra = {}) => f.push({ key, type, ...extra });
  const section = (label) => f.push({ section: label });
  section(t('secGeneral'));
  add('name', 'text', { full: true, label: 'fieldName' });
  add('protocol', 'select', { options: ['vless', 'vmess', 'trojan', 'shadowsocks', 'hysteria2', 'custom'], label: 'fieldProtocol' });
  if (s.protocol !== 'custom') {
    add('address', 'text', { label: 'fieldAddress', placeholder: 'example.com' });
    add('port', 'number', { label: 'fieldPort' });
  }
  switch (s.protocol) {
    case 'vless':
      add('uuid', 'text', { label: 'fieldUuid', full: true });
      add('flow', 'select', { options: FLOWS, label: 'fieldFlow' });
      add('encryption', 'text', { label: 'fieldEncryption', placeholder: 'none' });
      break;
    case 'vmess':
      add('uuid', 'text', { label: 'fieldUuid', full: true });
      add('cipher', 'select', { options: VMESS_CIPHERS, label: 'fieldCipher' });
      add('alterId', 'number', { label: 'fieldAlterId' });
      break;
    case 'trojan':
      add('password', 'text', { label: 'fieldPassword', full: true });
      break;
    case 'shadowsocks':
      add('method', 'select', { options: SS_METHODS, label: 'fieldMethod' });
      add('password', 'text', { label: 'fieldPassword' });
      break;
    case 'hysteria2':
      add('password', 'text', { label: 'fieldAuth', full: true });
      add('obfs', 'select', { options: ['', 'salamander'], label: 'fieldObfs' });
      add('obfsPassword', 'text', { label: 'fieldObfsPassword' });
      break;
    case 'custom':
      add('customConfig', 'textarea', { label: 'fieldCustomConfig', full: true, rows: 16, hint: 'customConfigHint' });
      return f;
    default:
      break;
  }
  if (s.protocol !== 'hysteria2') {
    section(t('secTransport'));
    add('network', 'select', { options: NETWORKS, label: 'fieldNetwork' });
    switch (s.network) {
      case 'tcp':
        add('headerType', 'select', { options: ['', 'http'], label: 'fieldHeaderType' });
        if (s.headerType === 'http') {
          add('host', 'text', { label: 'fieldHost' });
          add('path', 'text', { label: 'fieldPath' });
        }
        break;
      case 'ws':
      case 'httpupgrade':
        add('host', 'text', { label: 'fieldHost' });
        add('path', 'text', { label: 'fieldPath', placeholder: '/' });
        break;
      case 'grpc':
        add('serviceName', 'text', { label: 'fieldServiceName' });
        add('mode', 'select', { options: ['gun', 'multi'], label: 'fieldGrpcMode' });
        add('authority', 'text', { label: 'fieldAuthority' });
        break;
      case 'xhttp':
        add('host', 'text', { label: 'fieldHost' });
        add('path', 'text', { label: 'fieldPath', placeholder: '/' });
        add('mode', 'select', { options: XHTTP_MODES, label: 'fieldXhttpMode' });
        add('extra', 'textarea', { label: 'fieldXhttpExtra', full: true, rows: 4, placeholder: '{"xPaddingBytes": "100-1000"}' });
        break;
      case 'kcp':
        add('headerType', 'select', { options: KCP_HEADERS, label: 'fieldHeaderType' });
        add('seed', 'text', { label: 'fieldSeed' });
        break;
      default:
        break;
    }
  }
  section(t('secSecurity'));
  if (s.protocol !== 'hysteria2') add('security', 'select', { options: ['none', 'tls', 'reality'], label: 'fieldSecurity' });
  if (s.security === 'reality' && s.protocol !== 'hysteria2') {
    add('sni', 'text', { label: 'fieldSni', placeholder: 'www.microsoft.com' });
    add('fingerprint', 'select', { options: FINGERPRINTS, label: 'fieldFingerprint' });
    add('publicKey', 'text', { label: 'fieldPublicKey', full: true });
    add('shortId', 'text', { label: 'fieldShortId' });
    add('spiderX', 'text', { label: 'fieldSpiderX', placeholder: '/' });
    add('mldsa65Verify', 'textarea', { label: 'fieldMldsa65', full: true, rows: 2 });
  } else if (s.security === 'tls' || s.protocol === 'hysteria2') {
    add('sni', 'text', { label: 'fieldSni' });
    add('fingerprint', 'select', { options: ['', ...FINGERPRINTS], label: 'fieldFingerprint' });
    add('alpn', 'text', { label: 'fieldAlpn', placeholder: 'h2,http/1.1' });
    add('pinnedPeerCertSha256', 'text', { label: 'fieldPinned', hint: 'fieldPinnedHint' });
    add('verifyPeerCertByName', 'text', { label: 'fieldVerifyName' });
    add('echConfigList', 'text', { label: 'fieldEch' });
  }
  return f;
}

function openEditor(server) {
  const isNew = !server;
  let s = server ? structuredClone(server) : emptyServer('vless');
  const form = h('form', { class: 'form-grid', onsubmit: (e) => e.preventDefault() });
  const problemsBox = h('div', { class: 'problems' });

  const readForm = () => {
    for (const el of form.querySelectorAll('[name]')) {
      const k = el.name;
      s[k] = el.type === 'number' ? Number(el.value) || 0 : el.value;
    }
  };

  const draw = () => {
    form.replaceChildren();
    for (const fd of editorFields(s)) {
      if (fd.section) {
        form.append(h('div', { class: 'form-section' }, fd.section));
        continue;
      }
      let input;
      const val = s[fd.key] ?? '';
      if (fd.type === 'select') {
        input = h('select', { name: fd.key }, fd.options.map((o) => h('option', { value: o }, o || '—')));
        if (!fd.options.includes(val) && val) input.append(h('option', { value: val }, val));
        input.value = val;
        input.addEventListener('change', () => {
          readForm();
          if (fd.key === 'protocol') {
            const fresh = emptyServer(s.protocol);
            s = { ...fresh, id: s.id, name: s.name, address: s.address, port: s.port, subscriptionId: s.subscriptionId, protocol: s.protocol };
          }
          if (fd.key === 'network' && s.network !== 'grpc' && s.network !== 'xhttp') s.mode = '';
          if (fd.key === 'network' && s.network === 'xhttp' && !s.mode) s.mode = 'auto';
          if (fd.key === 'network' && s.network === 'grpc' && !s.mode) s.mode = 'gun';
          if (['protocol', 'network', 'security', 'headerType'].includes(fd.key)) draw();
        });
      } else if (fd.type === 'textarea') {
        input = h('textarea', { name: fd.key, rows: fd.rows || 4, spellcheck: 'false', placeholder: fd.placeholder || '' });
        input.value = val;
      } else {
        input = h('input', { name: fd.key, type: fd.type, placeholder: fd.placeholder || '', spellcheck: 'false' });
        input.value = val;
      }
      form.append(h('label', { class: `field ${fd.full ? 'full' : ''}` },
        h('span', {}, t(fd.label)), input, fd.hint ? h('span', { class: 'hint' }, t(fd.hint)) : null));
    }
  };
  draw();

  const showProblems = (list) => {
    problemsBox.replaceChildren(...list.map((p) => h('div', { class: `banner ${p.level === 'error' ? 'error' : 'warn'}` }, p.text)));
  };
  showProblems(validateServer(s));

  const m = openModal({
    title: isNew ? t('addManually') : t('editServer'),
    wide: true,
    body: h('div', {}, problemsBox, form),
    footer: [
      h('button', { class: 'btn', onclick: () => m.close() }, t('cancel')),
      h('button', {
        class: 'btn primary',
        onclick: async () => {
          readForm();
          const problems = validateServer(s);
          showProblems(problems);
          if (problems.some((p) => p.level === 'error')) return;
          try {
            await call('saveServer', { server: s });
            toast(t('saved'), 'ok');
            m.close();
          } catch (e) {
            toast(e.message, 'error');
          }
        },
      }, t('save')),
    ],
  });
}

async function openShare(s) {
  const link = toLink(s);
  const img = h('img', { alt: 'QR' });
  const ta = h('textarea', { readonly: true, class: 'mono' });
  ta.value = link;
  openModal({
    title: `${t('share')}: ${s.name}`,
    body: h('div', { class: 'qr-box' }, img, ta),
    footer: [h('button', { class: 'btn primary', onclick: () => copyText(link) }, icon('copy'), t('copyLink'))],
  });
  try {
    img.src = await call('encodeQr', { text: link });
  } catch (e) {
    img.replaceWith(h('div', { class: 'banner warn' }, `${t('qrUnavailable')}: ${e.message}`));
  }
}

async function openConfigPreview(s) {
  try {
    const cfg = await call('previewConfig', { id: s.id });
    const json = JSON.stringify(cfg, null, 2);
    openModal({
      title: `${t('showConfig')}: ${s.name}`,
      wide: true,
      body: h('pre', { class: 'config' }, json),
      footer: [h('button', { class: 'btn primary', onclick: () => copyText(json) }, icon('copy'), t('copy'))],
    });
  } catch (e) {
    toast(e.message, 'error');
  }
}

$('srv-search').addEventListener('input', debounce(renderServers, 120));
$('srv-import').addEventListener('click', openImport);
$('srv-add').addEventListener('click', () => openEditor(null));
$('srv-paste').addEventListener('click', async () => {
  try {
    const text = await readClipboard();
    if (!text.trim()) return toast(t('clipboardEmpty'), 'error');
    await doImport(text);
  } catch (e) {
    toast(e.message, 'error');
  }
  return null;
});
$('srv-qr-file').addEventListener('click', () => $('qr-file').click());
$('qr-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const texts = await call('decodeQr', { image: await fileToDataUrl(file) });
    let added = 0;
    for (const text of texts) added += (await doImport(text)).added || 0;
    if (!added && !texts.length) toast(t('qrNothing'), 'error');
  } catch (err) {
    toast(err.message, 'error');
  }
});
$('srv-ping').addEventListener('click', () => runPing(null));
$('ping-mode').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-mode]');
  if (!b) return;
  await call('saveSettings', { patch: { pingMode: b.dataset.mode } });
});
$('srv-sort').addEventListener('click', () => {
  sortByPing = !sortByPing;
  renderServers();
});
$('srv-best').addEventListener('click', async () => {
  const best = state.servers
    .map((s) => ({ s, p: state.pings[s.id] }))
    .filter((x) => x.p && x.p.ms > 0)
    .sort((a, b) => a.p.ms - b.p.ms)[0];
  if (!best) return toast(t('pingFirst'), 'error');
  await call('selectServer', { id: best.s.id, connect: status.desired === 'connected' });
  toast(`${t('selected')}: ${best.s.name} (${best.p.ms} ms)`, 'ok');
  return null;
});
$('srv-delete-selected').addEventListener('click', () => deleteServers([...selected]));

// ---------------------------------------------------------------------------
// Subscriptions

async function updateSub(id) {
  try {
    toast(t('updating'));
    const sub = await call('updateSubscription', { id });
    toast(t('subscriptionUpdated', [sub.name, sub.count]), 'ok');
  } catch (e) {
    toast(e.message, 'error');
  }
}

function renderSubscriptions() {
  const root = $('sub-list');
  root.replaceChildren();
  if (!state.subscriptions.length) {
    root.append(h('div', { class: 'empty-state' }, h('p', { class: 'muted' }, t('noSubscriptions'))));
    return;
  }
  for (const sub of state.subscriptions) {
    const info = sub.meta?.userInfo;
    const used = info ? (info.upload || 0) + (info.download || 0) : 0;
    const meta = [];
    meta.push(h('span', {}, `${t('serversCount')}: ${sub.count || 0}`));
    meta.push(h('span', {}, `${t('updated')}: ${relativeTime(sub.lastUpdated)}`));
    if (info) {
      meta.push(h('span', {}, `${t('traffic')}: ${formatBytes(used)}${info.total ? ` / ${formatBytes(info.total)}` : ' / ∞'}`));
      if (info.expire) meta.push(h('span', {}, `${t('expires')}: ${new Date(info.expire).toLocaleDateString()}`));
    }
    const interval = sub.intervalHours || sub.meta?.updateIntervalHours || 12;
    meta.push(h('span', {}, `${t('autoUpdate')}: ${sub.autoUpdate ? t('everyNHours', interval) : t('off')}`));

    const card = h('div', { class: 'card sub-card' },
      h('div', { class: 'sub-head' },
        h('div', { class: 'grow' }, h('div', { class: 'sub-name' }, sub.name || sub.url), h('div', { class: 'sub-url' }, sub.url)),
        h('button', { class: 'btn small', onclick: () => updateSub(sub.id) }, icon('refresh'), t('update')),
        h('button', { class: 'btn small', onclick: () => editSubscription(sub) }, icon('edit'), t('edit')),
        h('button', {
          class: 'btn small danger',
          onclick: async () => {
            if (!(await confirmDialog(t('confirmDeleteSub', sub.name || sub.url), { danger: true, okText: t('delete') }))) return;
            await call('deleteSubscription', { id: sub.id });
          },
        }, icon('trash'))),
      info && info.total ? h('div', { class: 'usage' }, h('div', { style: `width:${Math.min(100, (used / info.total) * 100).toFixed(1)}%` })) : null,
      h('div', { class: 'sub-meta' }, meta),
      sub.lastError ? h('div', { class: 'banner error' }, `${t('lastError')}: ${sub.lastError}`) : null,
      sub.meta?.announce ? h('div', { class: 'banner info announce' }, sub.meta.announce) : null,
      sub.meta?.supportUrl || sub.meta?.webPageUrl
        ? h('div', { class: 'row' },
          sub.meta.supportUrl ? h('a', { href: sub.meta.supportUrl, target: '_blank', rel: 'noopener' }, icon('external'), ` ${t('support')}`) : null,
          sub.meta.webPageUrl ? h('a', { href: sub.meta.webPageUrl, target: '_blank', rel: 'noopener' }, icon('external'), ` ${t('website')}`) : null)
        : null);
    root.append(card);
  }
}

function editSubscription(sub) {
  const s = { ...sub };
  const name = h('input', { type: 'text', value: s.name || '' });
  const url = h('input', { type: 'url', value: s.url });
  const ua = h('input', { type: 'text', value: s.userAgent || '', placeholder: state.settings.subscriptionUserAgent, list: 'ua-presets' });
  const interval = h('input', { type: 'number', min: 0, value: s.intervalHours || 0 });
  const auto = h('input', { type: 'checkbox' });
  auto.checked = s.autoUpdate !== false;
  const presets = h('datalist', { id: 'ua-presets' },
    ['v2rayN/7.15.0', 'v2rayNG/1.10.20', 'v2raytun/android', 'Happ/2.0', 'Streisand', 'Mozilla/5.0'].map((v) => h('option', { value: v })));
  const m = openModal({
    title: t('editSubscription'),
    body: h('div', { class: 'form-grid' },
      h('label', { class: 'field full' }, h('span', {}, t('fieldName')), name),
      h('label', { class: 'field full' }, h('span', {}, 'URL'), url),
      h('label', { class: 'field' }, h('span', {}, 'User-Agent'), ua, presets, h('span', { class: 'hint' }, t('uaHint'))),
      h('label', { class: 'field' }, h('span', {}, t('intervalHours')), interval, h('span', { class: 'hint' }, t('intervalHint'))),
      h('label', { class: 'row full' }, h('span', { class: 'switch' }, auto, h('span', { class: 'slider' })), h('span', {}, t('autoUpdate')))),
    footer: [
      h('button', { class: 'btn', onclick: () => m.close() }, t('cancel')),
      h('button', {
        class: 'btn primary',
        onclick: async () => {
          try {
            await call('editSubscription', {
              id: s.id, name: name.value.trim(), url: url.value.trim(), userAgent: ua.value.trim(),
              intervalHours: Number(interval.value) || 0, autoUpdate: auto.checked,
            });
            m.close();
            toast(t('saved'), 'ok');
          } catch (e) {
            toast(e.message, 'error');
          }
        },
      }, t('save')),
    ],
  });
}

$('sub-add').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = $('sub-url').value.trim();
  const name = $('sub-name').value.trim();
  const btn = e.submitter;
  btn.disabled = true;
  try {
    const sub = await call('addSubscription', { url, name });
    $('sub-url').value = '';
    $('sub-name').value = '';
    if (sub.lastError) toast(sub.lastError, 'error');
    else toast(t('subscriptionAdded', sub.count), 'ok');
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});
$('sub-update-all').addEventListener('click', async () => {
  toast(t('updating'));
  const res = await call('updateAllSubscriptions');
  const failed = res.filter((r) => !r.ok);
  if (failed.length) toast(`${t('updateFailed')}: ${failed[0].error}`, 'error');
  else toast(t('done'), 'ok');
});

// ---------------------------------------------------------------------------
// Routing

let routingDraft = null;
let routingDirty = false;

function markRoutingDirty() {
  routingDirty = true;
  $('rt-saved').textContent = t('unsaved');
}

function renderRouting() {
  if (!routingDraft || !routingDirty) routingDraft = structuredClone(state.routing);
  const r = routingDraft;
  for (const card of document.querySelectorAll('.mode-card')) {
    card.classList.toggle('active', card.dataset.mode === r.mode);
    card.querySelector('input').checked = card.dataset.mode === r.mode;
  }
  $('rt-bypassLan').checked = r.bypassLan;
  $('rt-blockAds').checked = r.blockAds;
  $('rt-customDefault').value = r.customDefault;
  $('rt-customDefault-row').hidden = r.mode !== 'custom';
  $('rt-domainStrategy').value = r.domainStrategy || 'auto';
  for (const k of ['proxyDomains', 'bypassDomains', 'blockDomains']) {
    const el = $(`rt-${k}`);
    if (document.activeElement !== el) el.value = (r[k] || []).join('\n');
  }
  renderRules();
  loadGeoInfo();
  if (!routingDirty) $('rt-saved').textContent = '';
}

function renderRules() {
  const root = $('rules');
  root.replaceChildren();
  const rules = routingDraft.customRules;
  if (!rules.length) root.append(h('p', { class: 'faint' }, t('noRules')));
  rules.forEach((rule, i) => {
    const enabled = h('input', { type: 'checkbox' });
    enabled.checked = rule.enabled;
    enabled.addEventListener('change', () => {
      rule.enabled = enabled.checked;
      markRoutingDirty();
    });
    const name = h('input', { type: 'text', value: rule.name || '', placeholder: t('ruleName') });
    name.addEventListener('input', () => {
      rule.name = name.value;
      markRoutingDirty();
    });
    const out = h('select', {}, ['proxy', 'direct', 'block'].map((o) => h('option', { value: o }, t(`out${o[0].toUpperCase()}${o.slice(1)}`))));
    out.value = rule.outbound;
    out.addEventListener('change', () => {
      rule.outbound = out.value;
      markRoutingDirty();
    });
    const domains = h('textarea', { rows: 3, spellcheck: 'false', placeholder: 'domain:example.com\ngeosite:youtube' });
    domains.value = (rule.domain || []).join('\n');
    domains.addEventListener('input', () => {
      rule.domain = splitLines(domains.value);
      markRoutingDirty();
    });
    const ips = h('textarea', { rows: 3, spellcheck: 'false', placeholder: '1.1.1.0/24\ngeoip:telegram' });
    ips.value = (rule.ip || []).join('\n');
    ips.addEventListener('input', () => {
      rule.ip = splitLines(ips.value);
      markRoutingDirty();
    });
    const port = h('input', { type: 'text', value: rule.port || '', placeholder: '443,8000-9000' });
    port.addEventListener('input', () => {
      rule.port = port.value.trim();
      markRoutingDirty();
    });
    const net = h('select', {}, [['', t('any')], ['tcp', 'TCP'], ['udp', 'UDP'], ['tcp,udp', 'TCP+UDP']].map(([v, l]) => h('option', { value: v }, l)));
    net.value = rule.network || '';
    net.addEventListener('change', () => {
      rule.network = net.value;
      markRoutingDirty();
    });
    const move = (d) => {
      const j = i + d;
      if (j < 0 || j >= rules.length) return;
      [rules[i], rules[j]] = [rules[j], rules[i]];
      markRoutingDirty();
      renderRules();
    };
    root.append(h('div', { class: 'rule' },
      h('label', { class: 'switch' }, enabled, h('span', { class: 'slider' })),
      name,
      out,
      h('div', { class: 'rule-actions' },
        h('button', { class: 'btn icon small ghost', title: t('moveUp'), onclick: () => move(-1) }, icon('arrowUp')),
        h('button', { class: 'btn icon small ghost', title: t('moveDown'), onclick: () => move(1) }, icon('arrowDown')),
        h('button', {
          class: 'btn icon small ghost danger',
          title: t('delete'),
          onclick: () => {
            rules.splice(i, 1);
            markRoutingDirty();
            renderRules();
          },
        }, icon('trash'))),
      h('div', { class: 'rule-body' },
        h('label', { class: 'field' }, h('span', {}, t('ruleDomains')), domains),
        h('label', { class: 'field' }, h('span', {}, t('ruleIps')), ips),
        h('label', { class: 'field' }, h('span', {}, t('rulePort')), port),
        h('label', { class: 'field' }, h('span', {}, t('ruleNetwork')), net))));
  });
}

async function loadGeoInfo() {
  const el = $('geo-info');
  try {
    const info = await call('geoInfo');
    const files = info.files || [];
    const src = GEO_SOURCES[state.settings.geoSource]?.label || state.settings.geoSource;
    el.replaceChildren(
      h('div', {}, `${t('geoSource')}: ${src}`),
      files.length
        ? h('div', {}, files.map((f) => `${f.name} — ${formatBytes(f.size)}, ${new Date(f.modTime).toLocaleString()}`).join(' · '))
        : h('div', {}, t('geoNone')),
    );
  } catch (e) {
    el.textContent = e.message;
  }
}

document.getElementById('mode-cards').addEventListener('change', (e) => {
  if (e.target.name !== 'mode') return;
  routingDraft.mode = e.target.value;
  markRoutingDirty();
  renderRouting();
});
for (const k of ['bypassLan', 'blockAds']) {
  $(`rt-${k}`).addEventListener('change', (e) => {
    routingDraft[k] = e.target.checked;
    markRoutingDirty();
  });
}
for (const k of ['customDefault', 'domainStrategy']) {
  $(`rt-${k}`).addEventListener('change', (e) => {
    routingDraft[k] = e.target.value;
    markRoutingDirty();
  });
}
for (const k of ['proxyDomains', 'bypassDomains', 'blockDomains']) {
  $(`rt-${k}`).addEventListener('input', (e) => {
    routingDraft[k] = splitLines(e.target.value);
    markRoutingDirty();
  });
}
$('rule-add').addEventListener('click', () => {
  routingDraft.customRules.push({ id: uid(), name: '', enabled: true, outbound: 'proxy', domain: [], ip: [], port: '', network: '' });
  markRoutingDirty();
  renderRules();
});
$('rt-save').addEventListener('click', async () => {
  try {
    await call('saveRouting', { patch: routingDraft });
    routingDirty = false;
    $('rt-saved').textContent = t('saved');
    toast(t('saved'), 'ok');
  } catch (e) {
    toast(e.message, 'error');
  }
});
$('geo-update').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    toast(t('geoDownloading'));
    await call('geoUpdate');
    toast(t('done'), 'ok');
    loadGeoInfo();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});
window.addEventListener('beforeunload', (e) => {
  if (routingDirty) e.preventDefault();
});

// ---------------------------------------------------------------------------
// Settings

const S = (key, type, extra = {}) => ({ key, type, ...extra });
const SETTINGS_SCHEMA = [
  ['secConnection', [
    S('socksPort', 'number', { min: 1, max: 65535 }),
    S('httpPort', 'number', { min: 0, max: 65535 }),
    S('allowLan', 'switch'),
    S('udp', 'switch'),
    S('sniffing', 'switch'),
  ]],
  ['secBehavior', [
    S('autoConnect', 'switch'),
    S('autoReconnect', 'switch'),
    S('killSwitch', 'switch'),
    S('notifications', 'switch'),
    S('checkUpdates', 'switch'),
    S('badge', 'select', { options: ['status', 'speed', 'none'] }),
    S('theme', 'select', { options: ['auto', 'dark', 'light'] }),
  ]],
  ['secPrivacy', [
    S('webrtcProtection', 'switch'),
    S('disablePrediction', 'switch'),
  ]],
  ['secTesting', [
    S('pingMode', 'select', { options: ['real', 'tcp'] }),
    S('delayTestUrl', 'text'),
    S('delayTimeoutMs', 'number', { min: 1000, max: 30000 }),
  ]],
  ['secMux', [
    S('mux.enabled', 'switch'),
    S('mux.concurrency', 'number', { min: 1, max: 128 }),
  ]],
  ['secFragment', [
    S('fragment.enabled', 'switch'),
    S('fragment.packets', 'select', { options: ['tlshello', '1-1', '1-2', '1-3', '1-5'] }),
    S('fragment.length', 'text'),
    S('fragment.interval', 'text'),
  ]],
  ['secDns', [
    S('dns.remote', 'text'),
    S('dns.direct', 'text'),
    S('dns.queryStrategy', 'select', { options: ['UseIP', 'UseIPv4', 'UseIPv6'] }),
  ]],
  ['secSubscriptions', [
    S('subscriptionUserAgent', 'text'),
    S('subscriptionViaProxy', 'switch'),
  ]],
  ['secGeo', [
    S('geoSource', 'select', { options: [...Object.keys(GEO_SOURCES), 'custom'] }),
    S('geoipUrl', 'text', { showIf: (st) => st.geoSource === 'custom' }),
    S('geositeUrl', 'text', { showIf: (st) => st.geoSource === 'custom' }),
    S('geoAutoUpdateDays', 'number', { min: 0, max: 90 }),
  ]],
  ['secLogs', [
    S('logLevel', 'select', { options: ['debug', 'info', 'warning', 'error', 'none'] }),
    S('accessLog', 'switch'),
  ]],
];

const getPath = (o, p) => p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);

// Localised label for a select option, falling back to the raw value.
function optionLabel(value) {
  const key = `opt_${value.replace(/[^a-zA-Z0-9]/g, '_')}`;
  const label = t(key);
  return label === key ? value : label;
}

function settingKey(key) {
  return `set_${key.replace('.', '_')}`;
}

function renderSettings() {
  const form = $('settings-form');
  if (form.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && document.activeElement.type !== 'checkbox') return;
  form.replaceChildren();
  const st = state.settings;
  for (const [title, items] of SETTINGS_SCHEMA) {
    const card = h('div', { class: 'card pad settings-card' }, h('h2', {}, t(title)));
    for (const it of items) {
      if (it.showIf && !it.showIf(st)) continue;
      const val = getPath(st, it.key);
      let control;
      if (it.type === 'switch') {
        const cb = h('input', { type: 'checkbox' });
        cb.checked = !!val;
        cb.addEventListener('change', () => saveSetting(it.key, cb.checked));
        control = h('label', { class: 'switch' }, cb, h('span', { class: 'slider' }));
      } else if (it.type === 'select') {
        control = h('select', {}, it.options.map((o) => h('option', { value: o }, optionLabel(o))));
        control.value = val;
        control.addEventListener('change', () => saveSetting(it.key, control.value));
      } else {
        control = h('input', { type: it.type, min: it.min, max: it.max, spellcheck: 'false' });
        control.value = val ?? '';
        control.addEventListener('change', () => saveSetting(it.key, it.type === 'number' ? Number(control.value) : control.value.trim()));
      }
      const hintKey = `${settingKey(it.key)}_hint`;
      const hint = t(hintKey);
      card.append(h('div', { class: 'setting' },
        h('div', { class: 'grow' }, h('div', { class: 'label' }, t(settingKey(it.key))), hint !== hintKey ? h('div', { class: 'hint' }, hint) : null),
        control));
    }
    form.append(card);
  }
}

async function saveSetting(path, value) {
  const [top, sub] = path.split('.');
  const patch = sub ? { [top]: { ...state.settings[top], [sub]: value } } : { [top]: value };
  try {
    state.settings = await call('saveSettings', { patch });
    applyTheme(state.settings.theme);
    toast(t('saved'), 'ok');
    if (top === 'geoSource') renderSettings();
  } catch (e) {
    toast(e.message, 'error');
  }
}

// ---------------------------------------------------------------------------
// Logs

let logPaused = false;
let logLines = [];

function logClass(text) {
  if (/^\[ext\]/.test(text)) return /ERROR/.test(text) ? 'err ext' : /WARN/.test(text) ? 'warn ext' : 'ext';
  if (/\[Error\]|failed|error/i.test(text)) return 'err';
  if (/\[Warning\]/.test(text)) return 'warn';
  return '';
}

function logEl(l) {
  const ts = new Date(l.t).toLocaleTimeString();
  return h('div', { class: `log-line ${logClass(l.text)}` }, h('span', { class: 'ts' }, ts), l.text);
}

function renderLogs() {
  const view = $('log-view');
  const q = $('log-filter').value.trim().toLowerCase();
  const lines = q ? logLines.filter((l) => l.text.toLowerCase().includes(q)) : logLines;
  view.replaceChildren(...lines.slice(-1500).map(logEl));
  view.scrollTop = view.scrollHeight;
}

async function loadLogs() {
  logLines = await call('getLogs');
  renderLogs();
}

function appendLogs(lines) {
  logLines.push(...lines);
  if (logLines.length > 3000) logLines = logLines.slice(-2000);
  if (page !== 'logs' || logPaused) return;
  const view = $('log-view');
  const atBottom = view.scrollHeight - view.scrollTop - view.clientHeight < 40;
  const q = $('log-filter').value.trim().toLowerCase();
  for (const l of lines) {
    if (q && !l.text.toLowerCase().includes(q)) continue;
    view.append(logEl(l));
  }
  while (view.childElementCount > 2000) view.firstElementChild.remove();
  if (atBottom) view.scrollTop = view.scrollHeight;
}

$('log-filter').addEventListener('input', debounce(renderLogs, 150));
$('log-pause').addEventListener('click', () => {
  logPaused = !logPaused;
  const btn = $('log-pause');
  btn.replaceChildren(icon(logPaused ? 'play' : 'pause'), h('span', {}, t(logPaused ? 'resume' : 'pause')));
  if (!logPaused) renderLogs();
});
$('log-copy').addEventListener('click', () => copyText(logLines.map((l) => `${new Date(l.t).toISOString()} ${l.text}`).join('\n')));
$('log-clear').addEventListener('click', async () => {
  await call('clearLogs');
  logLines = [];
  renderLogs();
});

// ---------------------------------------------------------------------------
// Host

function detectOs() {
  const p = (navigator.userAgentData?.platform || navigator.platform || '').toLowerCase();
  if (p.includes('win')) return 'windows';
  if (p.includes('mac')) return 'darwin';
  return 'linux';
}

function cmdBox(text) {
  return h('div', { class: 'cmd' }, text, h('button', { class: 'btn icon small ghost', title: t('copy'), onclick: () => copyText(text) }, icon('copy')));
}

function renderWelcome(installed, os) {
  const el = $('welcome');
  const shouldShow = showWelcome || (installed && state.servers.length === 0);
  el.hidden = !shouldShow;
  el.replaceChildren();
  if (!shouldShow) return;

  if (!installed) {
    el.append(
      h('h2', {}, t('welcomeTitle')),
      h('p', { class: 'muted', style: 'margin:0' }, t('welcomeText')),
      os === 'windows'
        ? h('div', { class: 'welcome-actions' },
          h('a', {
            class: 'btn primary',
            href: WINDOWS_SETUP_URL,
            target: '_blank',
            rel: 'noopener',
          }, icon('download'), h('span', {}, t('downloadWindowsInstaller'))))
        : null,
    );
    return;
  }

  const presets = [
    { mode: 'bypass_ru', title: t('modeBypassRu'), desc: t('modeBypassRuShortDesc'), badge: t('recommendedRu') },
    { mode: 'global', title: t('modeGlobal'), desc: t('modeGlobalShortDesc') },
    { mode: 'blocked_ru', title: t('modeBlockedRu'), desc: t('modeBlockedRuShortDesc') },
  ];
  const cards = presets.map((p) => {
    const active = state.routing.mode === p.mode;
    return h('button', {
      type: 'button',
      class: `mode-card welcome-mode ${active ? 'active' : ''}`,
      onclick: async () => {
        try {
          state.routing = await call('saveRouting', { patch: { mode: p.mode } });
          routingDraft = structuredClone(state.routing);
          toast(t('saved'), 'ok');
          renderWelcome(installed, os);
        } catch (err) {
          toast(err.message, 'error');
        }
      },
    },
    h('div', { class: 'mode-title row' },
      h('span', {}, p.title),
      p.badge ? h('span', { class: 'chip accent' }, p.badge) : null),
    h('div', { class: 'mode-desc' }, p.desc));
  });

  el.append(
    h('h2', {}, t('welcomeReadyTitle')),
    h('p', { class: 'muted', style: 'margin:0' }, t('welcomeReadyText')),
    h('div', { class: 'welcome-step' }, t('welcomeStepRouting')),
    h('div', { class: 'welcome-modes' }, cards),
    h('div', { class: 'welcome-step' }, t('welcomeStepKey')),
    h('div', { class: 'welcome-actions' },
      h('button', {
        class: 'btn primary',
        onclick: async () => {
          try {
            const text = await readClipboard();
            if (!text.trim()) {
              toast(t('clipboardEmpty'), 'error');
              return;
            }
            const r = await call('importText', { text });
            if (r.added) {
              toast(t('importedN', r.added), 'ok');
              showWelcome = false;
              location.hash = 'servers';
              await refresh();
            } else {
              toast(r.errors?.[0]?.error || t('errNothingToImport'), 'error');
            }
          } catch (err) {
            toast(err.message, 'error');
          }
        },
      }, icon('clipboard'), h('span', {}, t('importClipboard'))),
      h('button', {
        class: 'btn',
        onclick: () => {
          showWelcome = false;
          location.hash = 'servers';
        },
      }, icon('server'), h('span', {}, t('openServers')))),
    h('p', { class: 'hint' }, t('welcomeKeyHint')),
  );
}

async function renderHost() {
  const box = $('host-status');
  box.replaceChildren(h('span', { class: 'spinner' }));
  const res = await call('hostInfo');
  const os = detectOs();
  box.replaceChildren();
  const extVer = chrome.runtime.getManifest().version;
  if (res.installed) {
    const i = res.info;
    box.append(
      h('div', { class: 'status-pill ok' }, t('hostInstalled')),
      h('div', { class: 'kv', style: 'margin-top:12px' },
        h('div', {}, t('extensionVersion')), h('div', {}, extVer),
        h('div', {}, t('hostVersion')), h('div', {}, i.version),
        h('div', {}, 'Xray-core'), h('div', {}, i.xrayVersion),
        h('div', {}, t('platform')), h('div', {}, `${i.os}/${i.arch}`),
        h('div', {}, t('dataFolder')), h('div', { class: 'mono' }, i.dataDir)),
    );
  } else {
    box.append(h('div', { class: 'status-pill err' }, t('hostNotInstalled')), h('p', { class: 'hint', style: 'margin-top:8px' }, res.error || ''));
  }
  renderWelcome(res.installed, os);
  const id = chrome.runtime.id;
  const idArg = !DEFAULT_EXTENSION_IDS.has(id) ? ` --extension-id ${id}` : '';
  const arch = os === 'darwin' ? 'arm64' : 'amd64';
  const file = `vless-chromium-host-${os}-${arch}${os === 'windows' ? '.exe' : ''}`;
  const cmd = $('host-cmd');
  cmd.replaceChildren();
  const dl = $('host-download');
  $('host-smartscreen').hidden = os !== 'windows';
  if (os === 'windows') {
    if (idArg) {
      dl.href = RELEASES_PAGE_URL;
      dl.textContent = 'GitHub Releases';
      $('host-step2').textContent = t('hostStep2WinId');
      cmd.append(cmdBox(`"%USERPROFILE%\\Downloads\\${file}" install${idArg}`));
    } else {
      dl.href = WINDOWS_SETUP_URL;
      dl.textContent = WINDOWS_SETUP_ASSET;
      $('host-step2').textContent = t('hostStep2Win', WINDOWS_SETUP_ASSET);
    }
  } else {
    dl.href = RELEASES_PAGE_URL;
    dl.textContent = 'GitHub Releases';
    $('host-step2').textContent = t('hostStep2Unix', file);
    const path = `~/Downloads/${file}`;
    const lines = [`chmod +x ${path}`];
    if (os === 'darwin') {
      lines.push(`xattr -d com.apple.quarantine ${path} 2>/dev/null; ${path} install${idArg}`);
      cmd.append(cmdBox(lines.join(' && ')), h('p', { class: 'hint' }, t('hostMacIntel')));
    } else {
      lines.push(`${path} install${idArg}`);
      cmd.append(cmdBox(lines.join(' && ')));
    }
  }
  $('host-ext-id').textContent = `${t('extensionId')}: ${id}`;
}

$('host-check').addEventListener('click', () => renderHost().then(refresh));
$('host-update').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    const r = await call('checkUpdate');
    await refresh();
    if (r?.hasUpdate) {
      toast(t('updateAvailable', r.version), 'ok');
    } else {
      toast(t('upToDate', chrome.runtime.getManifest().version), 'ok');
    }
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Backup

$('backup-export').addEventListener('click', async () => {
  const b = await call('exportBackup');
  downloadJson(`vless-chromium-backup-${new Date().toISOString().slice(0, 10)}.json`, b);
});
$('backup-import').addEventListener('click', () => $('backup-file').click());
$('backup-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const backup = JSON.parse(await file.text());
    if (!(await confirmDialog(t('confirmRestore'), { danger: true, okText: t('importBackup') }))) return;
    await call('importBackup', { backup });
    toast(t('done'), 'ok');
  } catch (err) {
    toast(err.message, 'error');
  }
});
$('links-copy').addEventListener('click', () => {
  const links = state.servers.map(toLink).filter(Boolean);
  copyText(links.join('\n'));
});

// ---------------------------------------------------------------------------
// Live updates

connectUi((msg) => {
  if (!state) return;
  switch (msg.type) {
    case 'status':
      status = msg.status;
      renderSidebar();
      if (page === 'servers') {
        for (const row of document.querySelectorAll('.srow')) row.classList.toggle('active', row.dataset.id === status.activeServerId);
      }
      break;
    case 'ping': {
      state.pings[msg.id] = msg.result;
      const el = document.querySelector(`[data-ping="${CSS.escape(msg.id)}"]`);
      if (el) {
        el.className = `ping ${pingClass(msg.result)}`;
        el.textContent = pingText(msg.result);
        el.title = msg.result.error || '';
      }
      break;
    }
    case 'log':
      appendLogs(msg.lines);
      break;
    case 'data':
      refreshData();
      break;
    default:
      break;
  }
});

const refreshData = debounce(async () => {
  state = await call('getState');
  status = state.status;
  renderSidebar();
  if (page !== 'logs') renderPage();
}, 100);

(async () => {
  await refresh();
  setPage(location.hash.slice(1) || 'servers');
})();

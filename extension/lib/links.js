// Share-link parsing and serialisation.
//
// Supported: vless://, vmess:// (v2rayN base64 JSON and URI form), trojan://,
// ss:// (SIP002 / legacy / SIP022), hysteria2:// (hy2://).
// Field names follow the share-link standard used by Xray clients
// (type, security, sni, fp, pbk, sid, spx, pqv, flow, ...).

import { uid, b64decode, b64encode, looksLikeBase64, safeDecodeURIComponent } from './util.js';

export const NETWORKS = ['tcp', 'xhttp', 'ws', 'grpc', 'httpupgrade', 'kcp'];
export const SECURITIES = ['none', 'tls', 'reality'];
export const FINGERPRINTS = [
  'chrome', 'firefox', 'safari', 'ios', 'android', 'edge', '360', 'qq', 'random', 'randomized', 'randomizednoalpn', 'unsafe',
];
export const SS_METHODS = [
  '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305',
  'aes-128-gcm', 'aes-256-gcm', 'chacha20-poly1305', 'chacha20-ietf-poly1305', 'xchacha20-poly1305',
  'xchacha20-ietf-poly1305', 'none',
];

export function emptyServer(protocol = 'vless') {
  return {
    id: uid(),
    name: '',
    protocol,
    address: '',
    port: 443,
    // credentials
    uuid: '',
    flow: '',
    encryption: 'none',
    alterId: 0,
    cipher: 'auto',
    password: '',
    method: '2022-blake3-aes-128-gcm',
    // transport
    network: protocol === 'hysteria2' ? 'hysteria' : 'tcp',
    headerType: '',
    host: '',
    path: '',
    serviceName: '',
    authority: '',
    mode: '',
    extra: '',
    seed: '',
    // security
    security: protocol === 'vless' ? 'reality' : protocol === 'shadowsocks' ? 'none' : 'tls',
    sni: '',
    fingerprint: 'chrome',
    alpn: '',
    publicKey: '',
    shortId: '',
    spiderX: '',
    mldsa65Verify: '',
    echConfigList: '',
    pinnedPeerCertSha256: '',
    verifyPeerCertByName: '',
    allowInsecure: false,
    // hysteria2
    obfs: '',
    obfsPassword: '',
    // custom Xray JSON (protocol === 'custom')
    customConfig: '',
    // bookkeeping
    subscriptionId: null,
    createdAt: Date.now(),
  };
}

function parseQuery(qs) {
  const out = {};
  for (const part of String(qs || '').replace(/^\?/, '').split('&')) {
    if (!part) continue;
    const i = part.indexOf('=');
    const k = safeDecodeURIComponent(i < 0 ? part : part.slice(0, i));
    const v = i < 0 ? '' : safeDecodeURIComponent(part.slice(i + 1));
    out[k] = v;
  }
  return out;
}

// Splits scheme://userinfo@host:port/path?query#fragment without relying on
// URL(), which mangles non-special schemes and '+' characters.
function splitUri(link) {
  const m = /^([a-z0-9+.-]+):\/\/(.*)$/is.exec(link.trim());
  if (!m) throw new Error('not a URI');
  let rest = m[2];
  let name = '';
  const hashIdx = rest.indexOf('#');
  if (hashIdx >= 0) {
    name = safeDecodeURIComponent(rest.slice(hashIdx + 1));
    rest = rest.slice(0, hashIdx);
  }
  let query = '';
  const qIdx = rest.indexOf('?');
  if (qIdx >= 0) {
    query = rest.slice(qIdx + 1);
    rest = rest.slice(0, qIdx);
  }
  const at = rest.lastIndexOf('@');
  const userinfo = at >= 0 ? rest.slice(0, at) : '';
  let hostport = at >= 0 ? rest.slice(at + 1) : rest;
  let path = '';
  const ps = hostport.indexOf('/');
  if (ps >= 0) {
    path = hostport.slice(ps);
    hostport = hostport.slice(0, ps);
  }
  let host = hostport;
  let port = '';
  if (hostport.startsWith('[')) {
    const e = hostport.indexOf(']');
    host = hostport.slice(1, e);
    port = hostport.slice(e + 2);
  } else {
    const c = hostport.lastIndexOf(':');
    if (c >= 0) {
      host = hostport.slice(0, c);
      port = hostport.slice(c + 1);
    }
  }
  return {
    scheme: m[1].toLowerCase(),
    userinfo,
    host: safeDecodeURIComponent(host),
    portRaw: port,
    port: parseInt(port, 10),
    path,
    params: parseQuery(query),
    name: name.trim(),
  };
}

export function normalizeNetwork(n) {
  const v = String(n || 'tcp').toLowerCase();
  switch (v) {
    case 'raw':
    case 'tcp':
    case '':
      return 'tcp';
    case 'splithttp':
    case 'xhttp':
      return 'xhttp';
    case 'websocket':
    case 'ws':
      return 'ws';
    case 'mkcp':
    case 'kcp':
      return 'kcp';
    case 'http':
    case 'h2':
    case 'h3':
      return 'h2';
    default:
      return v;
  }
}

function truthy(v) {
  return ['1', 'true', 'yes'].includes(String(v ?? '').toLowerCase());
}

function applyStreamParams(s, q) {
  s.network = normalizeNetwork(q.type);
  s.security = String(q.security || 'none').toLowerCase();
  if (s.security === 'xtls') s.security = 'tls';
  s.headerType = q.headerType && q.headerType !== 'none' ? q.headerType : '';
  s.host = q.host || '';
  s.path = q.path || '';
  s.serviceName = q.serviceName || '';
  s.authority = q.authority || '';
  s.mode = q.mode || '';
  s.extra = q.extra || '';
  s.seed = q.seed || '';
  s.sni = q.sni || q.peer || '';
  s.fingerprint = q.fp || (s.security === 'none' ? '' : 'chrome');
  s.alpn = q.alpn || '';
  s.publicKey = q.pbk || '';
  s.shortId = q.sid || '';
  s.spiderX = q.spx || '';
  s.mldsa65Verify = q.pqv || '';
  s.echConfigList = q.ech || '';
  s.pinnedPeerCertSha256 = q.pcs || '';
  s.verifyPeerCertByName = q.vcn || '';
  s.allowInsecure = truthy(q.allowInsecure) || truthy(q.insecure);
  if (s.network === 'grpc' && !s.serviceName && s.path) s.serviceName = s.path;
}

function finish(s) {
  if (!s.address) throw new Error('missing address');
  if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535) throw new Error('invalid port');
  if (!s.name) s.name = `${s.address}:${s.port}`;
  return s;
}

function parseVless(link) {
  const u = splitUri(link);
  const s = emptyServer('vless');
  s.uuid = safeDecodeURIComponent(u.userinfo);
  s.address = u.host;
  s.port = u.port;
  s.name = u.name;
  applyStreamParams(s, u.params);
  s.flow = u.params.flow || '';
  s.encryption = u.params.encryption || 'none';
  if (!s.uuid) throw new Error('missing UUID');
  return finish(s);
}

function parseTrojan(link) {
  const u = splitUri(link);
  const s = emptyServer('trojan');
  s.password = safeDecodeURIComponent(u.userinfo);
  s.address = u.host;
  s.port = u.port;
  s.name = u.name;
  applyStreamParams(s, { security: 'tls', ...u.params });
  if (s.security === 'none' && !u.params.security) s.security = 'tls';
  s.flow = u.params.flow || '';
  if (!s.password) throw new Error('missing password');
  return finish(s);
}

function parseVmess(link) {
  const body = link.trim().slice('vmess://'.length);
  if (body.includes('@')) {
    // URI form: vmess://uuid@host:port?...
    const u = splitUri(link);
    const s = emptyServer('vmess');
    s.uuid = safeDecodeURIComponent(u.userinfo);
    s.address = u.host;
    s.port = u.port;
    s.name = u.name;
    applyStreamParams(s, u.params);
    s.cipher = u.params.encryption || 'auto';
    return finish(s);
  }
  const hashIdx = body.indexOf('#');
  const j = JSON.parse(b64decode(hashIdx >= 0 ? body.slice(0, hashIdx) : body));
  const s = emptyServer('vmess');
  s.name = String(j.ps || '').trim();
  s.address = String(j.add || '').trim();
  s.port = parseInt(j.port, 10);
  s.uuid = String(j.id || '');
  s.alterId = parseInt(j.aid, 10) || 0;
  s.cipher = j.scy || 'auto';
  s.network = normalizeNetwork(j.net);
  const type = j.type && j.type !== 'none' ? String(j.type) : '';
  s.host = j.host || '';
  s.path = j.path || '';
  if (s.network === 'grpc') {
    s.serviceName = s.path;
    s.mode = type === 'multi' ? 'multi' : 'gun';
    s.authority = s.host;
  } else if (s.network === 'kcp') {
    s.headerType = type;
    s.seed = s.path;
  } else if (s.network === 'xhttp') {
    s.mode = type || 'auto';
  } else {
    s.headerType = type;
  }
  s.security = j.tls === 'tls' || j.tls === 'reality' ? j.tls : 'none';
  s.sni = j.sni || '';
  s.alpn = j.alpn || '';
  s.fingerprint = j.fp || (s.security === 'none' ? '' : 'chrome');
  s.publicKey = j.pbk || '';
  s.shortId = j.sid || '';
  s.spiderX = j.spx || '';
  s.allowInsecure = truthy(j.allowInsecure) || truthy(j.insecure);
  if (!s.uuid) throw new Error('missing UUID');
  return finish(s);
}

function parseShadowsocks(link) {
  let body = link.trim().slice('ss://'.length);
  let name = '';
  const hashIdx = body.indexOf('#');
  if (hashIdx >= 0) {
    name = safeDecodeURIComponent(body.slice(hashIdx + 1)).trim();
    body = body.slice(0, hashIdx);
  }
  const qIdx = body.indexOf('?');
  const params = qIdx >= 0 ? parseQuery(body.slice(qIdx + 1)) : {};
  if (qIdx >= 0) body = body.slice(0, qIdx);
  body = body.replace(/\/$/, '');
  if (!body.includes('@')) {
    // Legacy: ss://BASE64(method:password@host:port)
    body = b64decode(safeDecodeURIComponent(body));
  }
  const at = body.lastIndexOf('@');
  if (at < 0) throw new Error('invalid ss link');
  let userinfo = safeDecodeURIComponent(body.slice(0, at));
  if (!userinfo.includes(':') && looksLikeBase64(userinfo)) userinfo = b64decode(userinfo);
  const colon = userinfo.indexOf(':');
  if (colon < 0) throw new Error('invalid ss credentials');
  const u = splitUri(`ss://x@${body.slice(at + 1)}`);
  const s = emptyServer('shadowsocks');
  s.method = userinfo.slice(0, colon).toLowerCase();
  s.password = userinfo.slice(colon + 1);
  s.address = u.host;
  s.port = u.port;
  s.name = name;
  s.security = 'none';
  s.fingerprint = '';
  if (params.plugin) s.unsupported = `SIP003 plugin "${params.plugin.split(';')[0]}" is not supported by Xray`;
  if (params.type || params.security) applyStreamParams(s, params);
  return finish(s);
}

function parseHysteria2(link) {
  const u = splitUri(link.replace(/^hy2:\/\//i, 'hysteria2://'));
  const s = emptyServer('hysteria2');
  s.password = safeDecodeURIComponent(u.userinfo);
  s.address = u.host;
  // Port hopping ("443,20000-30000"): use the first port.
  s.port = parseInt(String(u.portRaw).split(/[,-]/)[0], 10) || 443;
  s.name = u.name;
  const q = u.params;
  s.network = 'hysteria';
  s.security = 'tls';
  s.sni = q.sni || q.peer || '';
  s.alpn = q.alpn || '';
  s.fingerprint = q.fp || '';
  s.obfs = q.obfs || '';
  s.obfsPassword = q['obfs-password'] || '';
  s.pinnedPeerCertSha256 = q.pinSHA256 || q.pcs || '';
  s.allowInsecure = truthy(q.insecure) || truthy(q.allowInsecure);
  return finish(s);
}

export function parseLink(link) {
  const l = String(link || '').trim();
  const scheme = (/^([a-z0-9+.-]+):\/\//i.exec(l) || [])[1]?.toLowerCase();
  let s;
  switch (scheme) {
    case 'vless':
      s = parseVless(l);
      break;
    case 'vmess':
      s = parseVmess(l);
      break;
    case 'trojan':
      s = parseTrojan(l);
      break;
    case 'ss':
      s = parseShadowsocks(l);
      break;
    case 'hysteria2':
    case 'hy2':
      s = parseHysteria2(l);
      break;
    default:
      throw new Error(`unsupported link type: ${scheme || l.slice(0, 12)}`);
  }
  return s;
}

// Extracts every supported link from arbitrary text (a subscription body,
// clipboard contents, a QR code...). Base64-wrapped lists are unwrapped.
export function parseLinks(text) {
  let t = String(text || '').replace(/^﻿/, '').trim();
  if (looksLikeBase64(t)) {
    try {
      const d = b64decode(t);
      if (/[a-z0-9]+:\/\//i.test(d)) t = d;
    } catch {
      /* not base64 */
    }
  }
  const servers = [];
  const errors = [];
  for (const raw of t.split(/\r?\n/)) {
    const line = raw.trim();
    if (!/^(vless|vmess|trojan|ss|hysteria2|hy2):\/\//i.test(line)) continue;
    try {
      servers.push(parseLink(line));
    } catch (e) {
      errors.push({ line: line.slice(0, 80), error: e.message });
    }
  }
  return { servers, errors };
}

// ---------------------------------------------------------------------------
// Serialisation

function hostForUri(h) {
  return h.includes(':') && !h.startsWith('[') ? `[${h}]` : h;
}

function buildQuery(pairs) {
  return Object.entries(pairs)
    .filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== false)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v === true ? '1' : v)}`)
    .join('&');
}

function streamParams(s) {
  const q = {
    type: s.network === 'tcp' ? 'tcp' : s.network,
    security: s.security,
    sni: s.sni,
    fp: s.security !== 'none' ? s.fingerprint : '',
    alpn: s.alpn,
    headerType: s.headerType,
    host: s.network === 'grpc' ? '' : s.host,
    path: s.network === 'grpc' ? '' : s.path,
    serviceName: s.network === 'grpc' ? s.serviceName : '',
    authority: s.network === 'grpc' ? s.authority : '',
    mode: s.mode,
    extra: s.network === 'xhttp' ? s.extra : '',
    seed: s.network === 'kcp' ? s.seed : '',
    ech: s.echConfigList,
    pcs: s.pinnedPeerCertSha256,
    vcn: s.verifyPeerCertByName,
    allowInsecure: s.allowInsecure,
  };
  if (s.security === 'reality') {
    Object.assign(q, { pbk: s.publicKey, sid: s.shortId, spx: s.spiderX, pqv: s.mldsa65Verify });
  }
  return q;
}

export function toLink(s) {
  const name = encodeURIComponent(s.name || '');
  const hp = `${hostForUri(s.address)}:${s.port}`;
  switch (s.protocol) {
    case 'vless': {
      const q = buildQuery({ encryption: s.encryption || 'none', flow: s.flow, ...streamParams(s) });
      return `vless://${encodeURIComponent(s.uuid)}@${hp}?${q}#${name}`;
    }
    case 'trojan': {
      const q = buildQuery({ flow: s.flow, ...streamParams(s) });
      return `trojan://${encodeURIComponent(s.password)}@${hp}?${q}#${name}`;
    }
    case 'vmess': {
      let type = s.headerType || 'none';
      let path = s.path;
      let host = s.host;
      if (s.network === 'grpc') {
        type = s.mode === 'multi' ? 'multi' : 'gun';
        path = s.serviceName;
        host = s.authority;
      } else if (s.network === 'kcp') {
        path = s.seed;
      } else if (s.network === 'xhttp') {
        type = s.mode || 'auto';
      }
      const j = {
        v: '2', ps: s.name, add: s.address, port: String(s.port), id: s.uuid, aid: String(s.alterId || 0),
        scy: s.cipher || 'auto', net: s.network, type, host, path,
        tls: s.security === 'none' ? '' : s.security, sni: s.sni, alpn: s.alpn, fp: s.fingerprint,
      };
      if (s.security === 'reality') Object.assign(j, { pbk: s.publicKey, sid: s.shortId, spx: s.spiderX });
      return `vmess://${b64encode(JSON.stringify(j))}`;
    }
    case 'shadowsocks': {
      const cred = `${s.method}:${s.password}`;
      const ui = s.method.startsWith('2022-') ? encodeURIComponent(cred) : b64encode(cred, true);
      const extra = s.network !== 'tcp' || s.security !== 'none' ? buildQuery(streamParams(s)) : '';
      return `ss://${ui}@${hp}${extra ? `?${extra}` : ''}#${name}`;
    }
    case 'hysteria2': {
      const q = buildQuery({
        sni: s.sni, alpn: s.alpn, obfs: s.obfs, 'obfs-password': s.obfsPassword,
        pinSHA256: s.pinnedPeerCertSha256, insecure: s.allowInsecure,
      });
      return `hysteria2://${encodeURIComponent(s.password)}@${hp}/${q ? `?${q}` : ''}#${name}`;
    }
    default:
      return '';
  }
}

// ---------------------------------------------------------------------------
// Presentation & validation

const PROTOCOL_LABELS = {
  vless: 'VLESS', vmess: 'VMess', trojan: 'Trojan', shadowsocks: 'SS', hysteria2: 'Hysteria2', custom: 'JSON',
};

export function protocolLabel(s) {
  return PROTOCOL_LABELS[s.protocol] || String(s.protocol || '').toUpperCase();
}

export function serverTags(s) {
  if (s.protocol === 'custom') return ['JSON'];
  const tags = [protocolLabel(s)];
  if (s.protocol !== 'hysteria2') tags.push(s.network === 'tcp' ? 'TCP' : s.network.toUpperCase());
  if (s.security && s.security !== 'none') tags.push(s.security.toUpperCase());
  if (s.flow) tags.push('Vision');
  return tags;
}

// Returns a list of {level: 'error'|'warn', code, text} problems.
export function validateServer(s) {
  const out = [];
  const err = (code, text) => out.push({ level: 'error', code, text });
  const warn = (code, text) => out.push({ level: 'warn', code, text });
  if (s.protocol === 'custom') {
    try {
      const j = JSON.parse(s.customConfig || '');
      if (!j || typeof j !== 'object') err('custom_json', 'Custom config must be a JSON object');
      else if (!j.outbounds && !j.protocol) err('custom_json', 'JSON must be a full Xray config or a single outbound');
    } catch (e) {
      err('custom_json', `Invalid JSON: ${e.message}`);
    }
    return out;
  }
  if (!s.address) err('address', 'Address is required');
  if (!(s.port >= 1 && s.port <= 65535)) err('port', 'Port must be 1-65535');
  if ((s.protocol === 'vless' || s.protocol === 'vmess') && !s.uuid) err('uuid', 'UUID is required');
  if (['trojan', 'shadowsocks', 'hysteria2'].includes(s.protocol) && !s.password) err('password', 'Password is required');
  if (s.network === 'h2') err('h2', 'HTTP/2 transport was removed from Xray; ask the provider for an XHTTP config');
  if (s.security === 'reality' && !s.publicKey) err('pbk', 'REALITY needs a public key (pbk)');
  if (s.security === 'reality' && !s.sni) warn('sni', 'REALITY usually needs an SNI (serverName)');
  if (s.flow && !(s.network === 'tcp' && s.security !== 'none')) {
    warn('flow', 'XTLS Vision works only with TCP + TLS/REALITY');
  }
  if (s.allowInsecure && !s.pinnedPeerCertSha256) {
    warn('insecure', '"allowInsecure" is no longer supported by Xray: the certificate will be verified');
  }
  if (s.unsupported) err('unsupported', s.unsupported);
  if (s.extra) {
    try {
      JSON.parse(s.extra);
    } catch {
      err('extra', 'XHTTP "extra" must be valid JSON');
    }
  }
  return out;
}

// Subscription body / header parsing.
//
// Supported bodies: base64 or plain lists of share links, and Xray JSON
// (a single config or an array of configs, as served by Marzban/Remnawave
// "v2ray-json" templates).

import { parseLinks, emptyServer } from './links.js';
import { b64decode } from './util.js';

function decodeMaybeBase64(v) {
  const s = String(v || '').trim();
  if (s.toLowerCase().startsWith('base64:')) {
    try {
      return b64decode(s.slice(7));
    } catch {
      return s.slice(7);
    }
  }
  return s;
}

// subscription-userinfo: upload=123; download=456; total=789; expire=1700000000
export function parseUserInfo(header) {
  if (!header) return null;
  const out = {};
  for (const part of String(header).split(/[;,]/)) {
    const [k, v] = part.split('=').map((x) => x && x.trim());
    if (!k || v === undefined) continue;
    const n = Number(v);
    if (Number.isFinite(n)) out[k.toLowerCase()] = n;
  }
  if (!Object.keys(out).length) return null;
  return {
    upload: out.upload || 0,
    download: out.download || 0,
    total: out.total || 0,
    expire: out.expire ? out.expire * 1000 : 0,
  };
}

export function parseSubscriptionHeaders(headers = {}) {
  const h = {};
  for (const [k, v] of Object.entries(headers)) h[k.toLowerCase()] = v;
  const meta = {};
  const info = parseUserInfo(h['subscription-userinfo']);
  if (info) meta.userInfo = info;
  if (h['profile-title']) meta.title = decodeMaybeBase64(h['profile-title']);
  if (h['profile-update-interval']) {
    const hours = Number(h['profile-update-interval']);
    if (hours > 0) meta.updateIntervalHours = hours;
  }
  if (h['support-url']) meta.supportUrl = h['support-url'];
  if (h['profile-web-page-url']) meta.webPageUrl = h['profile-web-page-url'];
  if (h.announce) meta.announce = decodeMaybeBase64(h.announce);
  const cd = h['content-disposition'];
  if (!meta.title && cd) {
    const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd);
    if (m) {
      try {
        meta.title = decodeURIComponent(m[1]);
      } catch {
        meta.title = m[1];
      }
    }
  }
  return meta;
}

function remarkOf(cfg, i) {
  return String(cfg.remarks || cfg.remark || cfg.ps || cfg.name || `Config ${i + 1}`).trim();
}

function firstProxyOutbound(cfg) {
  return (cfg.outbounds || []).find((o) => !['freedom', 'blackhole', 'dns', 'loopback'].includes(o.protocol));
}

function serverFromXrayConfig(cfg, i) {
  const s = emptyServer('custom');
  s.name = remarkOf(cfg, i);
  s.customConfig = JSON.stringify(cfg, null, 2);
  const ob = firstProxyOutbound(cfg);
  const vnext = ob?.settings?.vnext?.[0] || ob?.settings?.servers?.[0] || ob?.settings;
  s.address = vnext?.address || '';
  s.port = Number(vnext?.port) || 0;
  s.security = ob?.streamSettings?.security || 'none';
  s.network = ob?.streamSettings?.network || 'tcp';
  return s;
}

export function parseSubscriptionBody(body) {
  const text = String(body || '').replace(/^﻿/, '').trim();
  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const j = JSON.parse(text);
      const list = Array.isArray(j) ? j : [j];
      const configs = list.filter((c) => c && typeof c === 'object' && Array.isArray(c.outbounds));
      if (configs.length) {
        return { servers: configs.map(serverFromXrayConfig), errors: [], format: 'xray-json' };
      }
      if (list.some((c) => c && c.outbounds && !Array.isArray(c.outbounds))) {
        return { servers: [], errors: [{ line: 'JSON', error: 'unsupported JSON format' }], format: 'json' };
      }
      if (j && Array.isArray(j.outbounds) === false && j.proxies) {
        return { servers: [], errors: [{ line: 'JSON', error: 'Clash/Mihomo format is not supported' }], format: 'clash' };
      }
    } catch {
      /* fall through to link parsing */
    }
  }
  if (/^(proxies|proxy-groups|mixed-port|port):/m.test(text)) {
    return {
      servers: [],
      errors: [{ line: 'YAML', error: 'Clash/Mihomo YAML is not supported; set a v2rayN User-Agent for this subscription' }],
      format: 'clash',
    };
  }
  const r = parseLinks(text);
  return { ...r, format: 'links' };
}

// Keeps ids (and therefore ping results / the active selection) stable across
// subscription refreshes by matching on the connection identity.
export function serverIdentity(s) {
  if (s.protocol === 'custom') return `custom|${s.name}`;
  return [s.protocol, s.address, s.port, s.uuid || s.password, s.network, s.security, s.path, s.serviceName, s.sni]
    .map((x) => String(x ?? ''))
    .join('|');
}

export function mergeSubscriptionServers(existing, incoming, subscriptionId) {
  const byIdentity = new Map();
  const byName = new Map();
  for (const s of existing) {
    if (s.subscriptionId !== subscriptionId) continue;
    byIdentity.set(serverIdentity(s), s);
    byName.set(s.name, s);
  }
  const used = new Set();
  const merged = incoming.map((s) => {
    const prev = byIdentity.get(serverIdentity(s)) || byName.get(s.name);
    const next = { ...s, subscriptionId };
    if (prev && !used.has(prev.id)) {
      used.add(prev.id);
      next.id = prev.id;
      next.createdAt = prev.createdAt;
    }
    return next;
  });
  const others = existing.filter((s) => s.subscriptionId !== subscriptionId);
  return { servers: [...others, ...merged], added: merged.length - used.size, removed: byIdentity.size - used.size };
}

// Builds Xray-core JSON configs from server profiles, settings and routing.

import { PRIVATE_CIDRS, LOCAL_DOMAIN_SUFFIXES } from './defaults.js';

const csv = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);

export class ConfigError extends Error {}

function buildTlsLike(s) {
  if (s.security === 'reality') {
    const r = {
      serverName: s.sni || '',
      fingerprint: s.fingerprint || 'chrome',
      publicKey: s.publicKey,
      shortId: s.shortId || '',
      spiderX: s.spiderX || '',
    };
    if (s.mldsa65Verify) r.mldsa65Verify = s.mldsa65Verify;
    return { realitySettings: r };
  }
  if (s.security === 'tls') {
    const t = { serverName: s.sni || (s.network !== 'grpc' ? csv(s.host)[0] : s.authority) || '' };
    if (s.fingerprint) t.fingerprint = s.fingerprint;
    const alpn = csv(s.alpn);
    if (alpn.length) t.alpn = alpn;
    else if (s.protocol === 'hysteria2') t.alpn = ['h3'];
    if (s.echConfigList) t.echConfigList = s.echConfigList;
    if (s.pinnedPeerCertSha256) t.pinnedPeerCertSha256 = s.pinnedPeerCertSha256;
    if (s.verifyPeerCertByName) t.verifyPeerCertByName = s.verifyPeerCertByName;
    // "allowInsecure" was removed from Xray (2026-06); it is intentionally not emitted.
    return { tlsSettings: t };
  }
  return {};
}

export function buildStreamSettings(s) {
  const network = s.protocol === 'hysteria2' ? 'hysteria' : s.network || 'tcp';
  if (network === 'h2') throw new ConfigError('HTTP/2 transport was removed from Xray-core');
  const ss = { network, security: s.security || 'none' };
  switch (network) {
    case 'tcp':
      if (s.headerType === 'http') {
        ss.tcpSettings = {
          header: {
            type: 'http',
            request: {
              path: csv(s.path).length ? csv(s.path) : ['/'],
              headers: csv(s.host).length ? { Host: csv(s.host) } : {},
            },
          },
        };
      }
      break;
    case 'ws':
      ss.wsSettings = { path: s.path || '/' };
      if (s.host) ss.wsSettings.host = s.host;
      break;
    case 'httpupgrade':
      ss.httpupgradeSettings = { path: s.path || '/' };
      if (s.host) ss.httpupgradeSettings.host = s.host;
      break;
    case 'grpc':
      ss.grpcSettings = { serviceName: s.serviceName || '', multiMode: s.mode === 'multi' };
      if (s.authority) ss.grpcSettings.authority = s.authority;
      break;
    case 'xhttp': {
      const x = { path: s.path || '/', mode: s.mode || 'auto' };
      if (s.host) x.host = s.host;
      if (s.extra) {
        try {
          x.extra = JSON.parse(s.extra);
        } catch {
          throw new ConfigError('XHTTP "extra" is not valid JSON');
        }
      }
      ss.xhttpSettings = x;
      break;
    }
    case 'kcp':
      ss.kcpSettings = {};
      if (s.headerType) ss.kcpSettings.header = { type: s.headerType };
      if (s.seed) ss.kcpSettings.seed = s.seed;
      break;
    case 'hysteria':
      ss.security = 'tls';
      ss.hysteriaSettings = { version: 2, auth: s.password };
      if (s.obfs === 'salamander' && s.obfsPassword) {
        ss.finalmask = { udp: [{ type: 'salamander', settings: { password: s.obfsPassword } }] };
      }
      break;
    default:
      throw new ConfigError(`Unsupported transport: ${network}`);
  }
  Object.assign(ss, buildTlsLike({ ...s, security: ss.security }));
  return ss;
}

function parseCustom(s) {
  let j;
  try {
    j = JSON.parse(s.customConfig || '');
  } catch (e) {
    throw new ConfigError(`Custom config is not valid JSON: ${e.message}`);
  }
  if (j && Array.isArray(j.outbounds)) return { full: j };
  if (j && j.protocol) return { outbound: j };
  throw new ConfigError('Custom JSON must be a full Xray config or a single outbound');
}

// Returns the outbound for a server profile with the given tag.
export function buildOutbound(s, tag = 'proxy') {
  if (s.protocol === 'custom') {
    const c = parseCustom(s);
    const ob = structuredClone(c.outbound || c.full.outbounds[0]);
    ob.tag = tag;
    return ob;
  }
  const ob = { tag, protocol: s.protocol };
  switch (s.protocol) {
    case 'vless':
      ob.settings = { address: s.address, port: Number(s.port), id: s.uuid, encryption: s.encryption || 'none' };
      if (s.flow) ob.settings.flow = s.flow;
      break;
    case 'vmess':
      ob.settings = {
        vnext: [{ address: s.address, port: Number(s.port), users: [{ id: s.uuid, security: s.cipher || 'auto' }] }],
      };
      break;
    case 'trojan':
      ob.settings = { address: s.address, port: Number(s.port), password: s.password };
      if (s.flow) ob.settings.flow = s.flow;
      break;
    case 'shadowsocks':
      ob.settings = { address: s.address, port: Number(s.port), method: s.method, password: s.password, uot: true };
      break;
    case 'hysteria2':
      ob.protocol = 'hysteria';
      ob.settings = { version: 2, address: s.address, port: Number(s.port) };
      break;
    default:
      throw new ConfigError(`Unsupported protocol: ${s.protocol}`);
  }
  ob.streamSettings = buildStreamSettings(s);
  return ob;
}

// The outbound under test plus helper outbounds it depends on.
export function buildProxyOutbounds(s, settings = {}, tag = 'proxy') {
  if (s.protocol === 'custom') {
    const c = parseCustom(s);
    if (c.full) {
      const obs = structuredClone(c.full.outbounds);
      if (!obs[0].tag) obs[0].tag = tag;
      return obs;
    }
  }
  const ob = buildOutbound(s, tag);
  const out = [ob];
  const tcpBased = ob.streamSettings && !['hysteria', 'kcp'].includes(ob.streamSettings.network);
  if (settings.fragment?.enabled && tcpBased && s.protocol !== 'custom') {
    const fragTag = `${tag}-fragment`;
    ob.streamSettings.sockopt = { ...(ob.streamSettings.sockopt || {}), dialerProxy: fragTag };
    out.push({
      tag: fragTag,
      protocol: 'freedom',
      settings: {
        fragment: {
          packets: settings.fragment.packets || 'tlshello',
          length: settings.fragment.length || '100-200',
          interval: settings.fragment.interval || '10-20',
        },
      },
      streamSettings: { sockopt: { tcpNoDelay: true } },
    });
  }
  const muxAllowed = !s.flow && s.protocol !== 'hysteria2' && s.protocol !== 'custom';
  if (settings.mux?.enabled && muxAllowed) {
    ob.mux = {
      enabled: true,
      concurrency: Number(settings.mux.concurrency) || 8,
      xudpConcurrency: 16,
      xudpProxyUDP443: 'reject',
    };
  }
  return out;
}

// --- Routing ---------------------------------------------------------------

// Converts a user list entry into an Xray domain matcher.
export function toXrayDomain(entry) {
  const e = String(entry || '').trim();
  if (!e) return null;
  if (/^(domain|full|keyword|regexp|geosite|ext|dotless):/i.test(e)) return e;
  const host = e.replace(/^\*\./, '').replace(/^\./, '').toLowerCase();
  return `domain:${host}`;
}

function isIpEntry(e) {
  if (/^(geoip|ext-ip):/i.test(e)) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(e)) return true;
  return e.includes(':') && /^[0-9a-f:.]+(\/\d{1,3})?$/i.test(e);
}

export function splitDomainsAndIps(list) {
  const domains = [];
  const ips = [];
  for (const raw of list || []) {
    const e = String(raw || '').trim();
    if (!e) continue;
    if (isIpEntry(e)) ips.push(e.replace(/^ext-ip:/i, 'ext:'));
    else {
      const d = toXrayDomain(e);
      if (d) domains.push(d);
    }
  }
  return { domains, ips };
}

function rulesFor(list, outboundTag, extra = {}) {
  const { domains, ips } = splitDomainsAndIps(list);
  const rules = [];
  if (domains.length) rules.push({ type: 'field', domain: domains, outboundTag, ...extra });
  if (ips.length) rules.push({ type: 'field', ip: ips, outboundTag, ...extra });
  return rules;
}

const RU_DOMAINS = ['geosite:category-ru', 'domain:ru', 'domain:su', 'domain:xn--p1ai', 'domain:xn--d1acj3b'];

export function presetRules(mode) {
  switch (mode) {
    case 'bypass_ru':
      return {
        rules: [
          { type: 'field', domain: RU_DOMAINS, outboundTag: 'direct' },
          { type: 'field', ip: ['geoip:ru'], outboundTag: 'direct' },
        ],
        final: 'proxy',
        needsIp: true,
      };
    case 'blocked_ru':
      return {
        rules: [
          { type: 'field', domain: ['geosite:ru-blocked'], outboundTag: 'proxy' },
          { type: 'field', ip: ['geoip:ru-blocked'], outboundTag: 'proxy' },
        ],
        final: 'direct',
        needsIp: true,
      };
    default:
      return { rules: [], final: 'proxy', needsIp: false };
  }
}

export function buildRouting(routing) {
  const rules = [];
  // Our own DNS queries follow the default route (through the proxy).
  if (routing.bypassLan) {
    rules.push({ type: 'field', ip: PRIVATE_CIDRS, outboundTag: 'direct' });
    rules.push({
      type: 'field',
      domain: LOCAL_DOMAIN_SUFFIXES.map((d) => (d === 'localhost' ? 'full:localhost' : `domain:${d}`)),
      outboundTag: 'direct',
    });
  }
  rules.push(...rulesFor(routing.blockDomains, 'block'));
  rules.push(...rulesFor(routing.proxyDomains, 'proxy'));
  rules.push(...rulesFor(routing.bypassDomains, 'direct'));
  for (const r of routing.customRules || []) {
    if (!r.enabled) continue;
    const outboundTag = ['proxy', 'direct', 'block'].includes(r.outbound) ? r.outbound : 'proxy';
    const extra = {};
    if (r.port) extra.port = String(r.port);
    if (r.network) extra.network = r.network;
    const { domains, ips } = splitDomainsAndIps([...(r.domain || []), ...(r.ip || [])]);
    if (domains.length) rules.push({ type: 'field', domain: domains, outboundTag, ...extra });
    if (ips.length) rules.push({ type: 'field', ip: ips, outboundTag, ...extra });
    if (!domains.length && !ips.length && (r.port || r.network)) rules.push({ type: 'field', outboundTag, ...extra });
  }
  if (routing.blockAds) rules.push({ type: 'field', domain: ['geosite:category-ads-all'], outboundTag: 'block' });
  const preset = routing.mode === 'custom' ? { rules: [], final: routing.customDefault || 'proxy', needsIp: false } : presetRules(routing.mode);
  rules.push(...preset.rules);
  if (preset.final !== 'proxy') rules.push({ type: 'field', network: 'tcp,udp', outboundTag: preset.final });

  let domainStrategy = routing.domainStrategy;
  if (!domainStrategy || domainStrategy === 'auto') {
    const usesIpRules = rules.some((r) => r.ip && r.ip.some((x) => /^geoip:|^ext:/.test(x) && !/private/.test(x)));
    domainStrategy = usesIpRules || preset.needsIp ? 'IPIfNonMatch' : 'AsIs';
  }
  return { domainStrategy, rules };
}

export function requiredGeoFiles(config) {
  const files = new Set();
  const scan = (v) => {
    if (typeof v === 'string') {
      if (v.startsWith('geosite:')) files.add('geosite.dat');
      else if (v.startsWith('geoip:')) files.add('geoip.dat');
      else {
        const m = /^ext:([^:]+\.dat):/.exec(v);
        if (m) files.add(m[1]);
      }
    } else if (Array.isArray(v)) v.forEach(scan);
    else if (v && typeof v === 'object') Object.values(v).forEach(scan);
  };
  scan(config.routing);
  scan(config.dns);
  return [...files];
}

// --- Full config -------------------------------------------------------------

function buildInbounds(settings) {
  const listen = settings.allowLan ? '0.0.0.0' : '127.0.0.1';
  const sniffing = settings.sniffing
    ? { enabled: true, destOverride: ['http', 'tls', 'quic'], routeOnly: true }
    : { enabled: false };
  const inbounds = [
    {
      tag: 'socks-in',
      listen,
      port: Number(settings.socksPort) || 10808,
      protocol: 'socks',
      settings: { auth: 'noauth', udp: settings.udp !== false },
      sniffing,
    },
  ];
  if (Number(settings.httpPort) > 0) {
    inbounds.push({ tag: 'http-in', listen, port: Number(settings.httpPort), protocol: 'http', settings: {}, sniffing });
  }
  return inbounds;
}

function buildDns(settings, routing) {
  const dns = settings.dns || {};
  const servers = [dns.remote || 'https://1.1.1.1/dns-query'];
  if (routing.mode === 'bypass_ru' && dns.direct) {
    servers.push({ address: dns.direct, domains: RU_DOMAINS, skipFallback: true });
  }
  return { servers, queryStrategy: dns.queryStrategy || 'UseIP', tag: 'dns-internal' };
}

function buildLog(settings) {
  return {
    loglevel: settings.logLevel || 'warning',
    access: settings.accessLog ? '' : 'none',
    dnsLog: false,
  };
}

const STATS_POLICY = { system: { statsOutboundUplink: true, statsOutboundDownlink: true } };

export function buildConfig(server, settings, routing) {
  if (!server) throw new ConfigError('No server selected');
  if (server.protocol === 'custom') {
    const c = parseCustom(server);
    if (c.full) {
      const cfg = structuredClone(c.full);
      cfg.log = buildLog(settings);
      cfg.inbounds = buildInbounds(settings);
      if (!cfg.outbounds[0].tag) cfg.outbounds[0].tag = 'proxy';
      if (!cfg.outbounds.some((o) => o.tag === 'direct')) cfg.outbounds.push({ tag: 'direct', protocol: 'freedom' });
      if (!cfg.outbounds.some((o) => o.tag === 'block')) cfg.outbounds.push({ tag: 'block', protocol: 'blackhole' });
      cfg.stats = {};
      cfg.policy = { ...(cfg.policy || {}), system: { ...(cfg.policy?.system || {}), ...STATS_POLICY.system } };
      delete cfg.api;
      return { config: cfg, statTags: [cfg.outbounds[0].tag, 'direct'] };
    }
  }
  const outbounds = [
    ...buildProxyOutbounds(server, settings, 'proxy'),
    { tag: 'direct', protocol: 'freedom' },
    { tag: 'block', protocol: 'blackhole' },
  ];
  const config = {
    log: buildLog(settings),
    dns: buildDns(settings, routing),
    inbounds: buildInbounds(settings),
    outbounds,
    routing: buildRouting(routing),
    stats: {},
    policy: STATS_POLICY,
  };
  return { config, statTags: ['proxy', 'direct'] };
}

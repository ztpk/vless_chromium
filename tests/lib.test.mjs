// Unit tests for the extension libraries. Run with: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

import { parseLink, parseLinks, toLink, validateServer, serverTags, emptyServer } from '../extension/lib/links.js';
import { buildConfig, buildProxyOutbounds, buildRouting, requiredGeoFiles, splitDomainsAndIps } from '../extension/lib/xray.js';
import { buildPac } from '../extension/lib/pac.js';
import { DEFAULT_SETTINGS, DEFAULT_ROUTING, mergeDefaults } from '../extension/lib/defaults.js';
import {
  parseSubscriptionBody, parseSubscriptionHeaders, parseUserInfo, mergeSubscriptionServers,
} from '../extension/lib/subscription.js';
import { normalizeHost, b64decode, b64encode, formatBytes } from '../extension/lib/util.js';
import { compareVersions, parseRelease, isUpdateVisible, WINDOWS_SETUP_ASSET } from '../extension/lib/update.js';
import { LINKS, UUID, PBK } from './fixtures.mjs';

const settings = () => structuredClone(DEFAULT_SETTINGS);
const routing = (o = {}) => ({ ...structuredClone(DEFAULT_ROUTING), ...o });

test('vless reality vision link', () => {
  const s = parseLink(LINKS.vlessRealityVision);
  assert.equal(s.protocol, 'vless');
  assert.equal(s.uuid, UUID);
  assert.equal(s.address, '203.0.113.10');
  assert.equal(s.port, 443);
  assert.equal(s.flow, 'xtls-rprx-vision');
  assert.equal(s.security, 'reality');
  assert.equal(s.publicKey, PBK);
  assert.equal(s.shortId, '6ba85179e30d4fc2');
  assert.equal(s.spiderX, '/');
  assert.equal(s.sni, 'www.microsoft.com');
  assert.equal(s.name, '🇩🇪 Germany Reality');
  assert.deepEqual(serverTags(s), ['VLESS', 'TCP', 'REALITY', 'Vision']);
  assert.deepEqual(validateServer(s), []);

  const ob = buildProxyOutbounds(s, settings())[0];
  assert.deepEqual(ob.settings, { address: '203.0.113.10', port: 443, id: UUID, encryption: 'none', flow: 'xtls-rprx-vision' });
  assert.deepEqual(ob.streamSettings, {
    network: 'tcp',
    security: 'reality',
    realitySettings: { serverName: 'www.microsoft.com', fingerprint: 'chrome', publicKey: PBK, shortId: '6ba85179e30d4fc2', spiderX: '/' },
  });
});

test('every fixture link round-trips through toLink', () => {
  for (const [name, link] of Object.entries(LINKS)) {
    const a = parseLink(link);
    const b = parseLink(toLink(a));
    for (const k of Object.keys(a)) {
      if (k === 'id' || k === 'createdAt') continue;
      assert.deepEqual(b[k], a[k], `${name}: field ${k}`);
    }
  }
});

test('xhttp extra, ws, grpc and IPv6 parsing', () => {
  const x = parseLink(LINKS.vlessXhttpReality);
  assert.equal(x.network, 'xhttp');
  assert.equal(x.mode, 'stream-one');
  const ob = buildProxyOutbounds(x, settings())[0];
  assert.deepEqual(ob.streamSettings.xhttpSettings, { path: '/xh', mode: 'stream-one', extra: { xPaddingBytes: '100-1000' } });
  assert.equal(ob.streamSettings.realitySettings.fingerprint, 'firefox');

  const ws = parseLink(LINKS.vlessWsTls);
  assert.equal(ws.path, '/ws?ed=2048');
  const wob = buildProxyOutbounds(ws, settings())[0];
  assert.deepEqual(wob.streamSettings.tlsSettings, { serverName: 'cdn.example.com', fingerprint: 'chrome', alpn: ['h2', 'http/1.1'] });
  assert.deepEqual(wob.streamSettings.wsSettings, { path: '/ws?ed=2048', host: 'cdn.example.com' });

  const g = parseLink(LINKS.vlessGrpc);
  assert.equal(g.address, '2001:db8::1');
  assert.equal(g.port, 8443);
  assert.equal(g.name, 'grpc v6');
  assert.deepEqual(buildProxyOutbounds(g, settings())[0].streamSettings.grpcSettings, { serviceName: 'grpc-svc', multiMode: true });
  assert.ok(toLink(g).includes('@[2001:db8::1]:8443'));
});

test('vmess, trojan, shadowsocks, hysteria2', () => {
  const vm = parseLink(LINKS.vmessWs);
  assert.equal(vm.protocol, 'vmess');
  assert.equal(vm.name, 'VMess WS');
  assert.equal(vm.network, 'ws');
  assert.equal(vm.security, 'tls');

  const tr = parseLink(LINKS.trojan);
  assert.equal(tr.password, 'p@ss+word');
  assert.equal(tr.security, 'tls');

  const ss = parseLink(LINKS.ss2022);
  assert.equal(ss.method, '2022-blake3-aes-128-gcm');
  assert.equal(ss.password, 'YctPZ6U7xPPcU+gp3u+Tpg==');
  const ssl = parseLink(LINKS.ssLegacy);
  assert.equal(ssl.method, 'aes-256-gcm');
  assert.equal(ssl.password, 'secret');
  const ssw = parseLink(LINKS.ssWhole);
  assert.equal(ssw.address, '5.6.7.8');
  assert.equal(ssw.password, 'pw');

  const hy = parseLink(LINKS.hy2);
  assert.equal(hy.protocol, 'hysteria2');
  assert.equal(hy.obfs, 'salamander');
  const hob = buildProxyOutbounds(hy, settings())[0];
  assert.equal(hob.protocol, 'hysteria');
  assert.deepEqual(hob.settings, { version: 2, address: 'hy.example.com', port: 443 });
  assert.equal(hob.streamSettings.network, 'hysteria');
  assert.deepEqual(hob.streamSettings.finalmask, { udp: [{ type: 'salamander', settings: { password: 'cry' } }] });
  assert.deepEqual(hob.streamSettings.tlsSettings.alpn, ['h3']);
  const hop = parseLink(LINKS.hy2Short);
  assert.equal(hop.port, 20000);
  assert.ok(validateServer(hop).some((p) => p.code === 'insecure'));
});

test('parseLinks handles base64 lists, junk lines and errors', () => {
  const plain = [LINKS.vlessRealityVision, '', '# comment', 'garbage', LINKS.trojan, 'vless://broken'].join('\n');
  const r = parseLinks(Buffer.from(plain).toString('base64'));
  assert.equal(r.servers.length, 2);
  assert.equal(r.errors.length, 1);
  // Unencoded spaces in names are kept.
  const r2 = parseLinks(`vless://${UUID}@h.example:443?security=reality&pbk=${PBK}#My server 1`);
  assert.equal(r2.servers[0].name, 'My server 1');
});

test('validation flags removed / broken features', () => {
  const s = emptyServer('vless');
  Object.assign(s, { address: 'a.example', uuid: UUID, security: 'reality', publicKey: '', network: 'h2' });
  const codes = validateServer(s).map((p) => p.code);
  assert.ok(codes.includes('pbk'));
  assert.ok(codes.includes('h2'));
  assert.throws(() => buildConfig(s, settings(), routing()), /HTTP\/2/);
});

test('fragment and mux helpers', () => {
  const st = settings();
  st.fragment.enabled = true;
  st.mux.enabled = true;
  const vision = buildProxyOutbounds(parseLink(LINKS.vlessRealityVision), st);
  assert.equal(vision.length, 2);
  assert.equal(vision[0].streamSettings.sockopt.dialerProxy, 'proxy-fragment');
  assert.equal(vision[0].mux, undefined, 'mux must not be combined with Vision');
  const ws = buildProxyOutbounds(parseLink(LINKS.vlessWsTls), st);
  assert.equal(ws[0].mux.enabled, true);
  const hy = buildProxyOutbounds(parseLink(LINKS.hy2), st);
  assert.equal(hy.length, 1, 'no TCP fragment for QUIC');
});

test('routing presets and geo detection', () => {
  const g = buildConfig(parseLink(LINKS.vlessRealityVision), settings(), routing()).config;
  assert.equal(g.routing.domainStrategy, 'AsIs');
  assert.deepEqual(requiredGeoFiles(g), []);
  assert.equal(g.inbounds[0].port, 10808);
  assert.equal(g.inbounds[0].listen, '127.0.0.1');
  assert.deepEqual(g.outbounds.map((o) => o.tag), ['proxy', 'direct', 'block']);

  const ru = buildConfig(parseLink(LINKS.vlessRealityVision), settings(), routing({ mode: 'bypass_ru' })).config;
  assert.equal(ru.routing.domainStrategy, 'IPIfNonMatch');
  assert.deepEqual(requiredGeoFiles(ru).sort(), ['geoip.dat', 'geosite.dat']);
  assert.equal(ru.dns.servers.length, 2);

  const blocked = buildConfig(parseLink(LINKS.vlessRealityVision), settings(), routing({ mode: 'blocked_ru' })).config;
  const last = blocked.routing.rules.at(-1);
  assert.deepEqual(last, { type: 'field', network: 'tcp,udp', outboundTag: 'direct' });

  const custom = buildRouting(routing({
    mode: 'custom', customDefault: 'direct', proxyDomains: ['youtube.com', 'geosite:google'], blockDomains: ['ads.example'],
    customRules: [{ id: '1', enabled: true, outbound: 'proxy', domain: ['keyword:openai'], ip: ['1.1.1.0/24'] }],
  }));
  const tags = custom.rules.map((r) => r.outboundTag);
  assert.equal(tags.at(-1), 'direct');
  assert.ok(custom.rules.some((r) => r.domain?.includes('domain:youtube.com') && r.outboundTag === 'proxy'));
  assert.ok(custom.rules.some((r) => r.domain?.includes('geosite:google')));
  assert.ok(custom.rules.some((r) => r.ip?.includes('1.1.1.0/24')));
  assert.deepEqual(splitDomainsAndIps(['geoip:ru', '10.0.0.0/8', '::1', 'example.com', 'full:a.b', 'dead:beef::/32']), {
    domains: ['domain:example.com', 'full:a.b'], ips: ['geoip:ru', '10.0.0.0/8', '::1', 'dead:beef::/32'],
  });
});

test('custom JSON servers', () => {
  const full = emptyServer('custom');
  full.customConfig = JSON.stringify({
    remarks: 'full',
    inbounds: [{ port: 1, protocol: 'socks' }],
    outbounds: [{ protocol: 'vless', settings: { address: 'x', port: 1, id: UUID, encryption: 'none' } }, { protocol: 'freedom', tag: 'direct' }],
    routing: { rules: [] },
    api: { tag: 'api' },
  });
  const { config, statTags } = buildConfig(full, settings(), routing());
  assert.equal(config.inbounds[0].tag, 'socks-in');
  assert.equal(config.outbounds[0].tag, 'proxy');
  assert.equal(config.api, undefined);
  assert.deepEqual(statTags, ['proxy', 'direct']);
  assert.ok(config.outbounds.some((o) => o.tag === 'block'));

  const single = emptyServer('custom');
  single.customConfig = JSON.stringify({ protocol: 'trojan', settings: { address: 'y', port: 443, password: 'p' } });
  const c2 = buildConfig(single, settings(), routing()).config;
  assert.equal(c2.outbounds[0].tag, 'proxy');
  assert.equal(c2.outbounds[0].protocol, 'trojan');
});

function loadPac(src) {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return (host) => ctx.FindProxyForURL(`https://${host}/`, host);
}

test('PAC script routing', () => {
  const st = settings();
  const pac = loadPac(buildPac(st, routing({
    bypassDomains: ['sber.ru', '8.8.8.0/24', 'full:exact.example'],
    proxyDomains: ['google.com', 'keyword:tube', 'geosite:netflix'],
  })));
  const P = 'SOCKS5 127.0.0.1:10808';
  assert.equal(pac('example.com'), P);
  assert.equal(pac('online.sber.ru'), 'DIRECT');
  assert.equal(pac('sber.ru'), 'DIRECT');
  assert.equal(pac('notsber.ru'), P);
  assert.equal(pac('8.8.8.8'), 'DIRECT');
  assert.equal(pac('8.8.9.1'), P);
  assert.equal(pac('exact.example'), 'DIRECT');
  assert.equal(pac('sub.exact.example'), P);
  assert.equal(pac('192.168.1.1'), 'DIRECT');
  assert.equal(pac('10.1.2.3'), 'DIRECT');
  assert.equal(pac('localhost'), 'DIRECT');
  assert.equal(pac('printer.local'), 'DIRECT');
  assert.equal(pac('intranet'), 'DIRECT');
  assert.equal(pac('[::1]'), 'DIRECT');
  assert.equal(pac('youtube.com'), P);
  assert.equal(pac('EXAMPLE.COM.'), P);

  // Most specific entry wins.
  const pac2 = loadPac(buildPac(st, routing({ proxyDomains: ['google.com'], bypassDomains: ['mail.google.com'] })));
  assert.equal(pac2('mail.google.com'), 'DIRECT');
  assert.equal(pac2('www.google.com'), P);

  // LAN bypass off: private IPs go to the proxy, loopback stays direct.
  const pac3 = loadPac(buildPac({ ...st, socksPort: 2080 }, routing({ bypassLan: false })));
  assert.equal(pac3('192.168.1.1'), 'SOCKS5 127.0.0.1:2080');
  assert.equal(pac3('127.0.0.1'), 'DIRECT');
});

test('subscription parsing', () => {
  const body = Buffer.from([LINKS.vlessRealityVision, LINKS.hy2].join('\r\n')).toString('base64');
  const r = parseSubscriptionBody(body);
  assert.equal(r.format, 'links');
  assert.equal(r.servers.length, 2);

  const json = JSON.stringify([
    { remarks: 'NL', outbounds: [{ tag: 'proxy', protocol: 'vless', settings: { vnext: [{ address: 'nl.example', port: 443, users: [{ id: UUID }] }] } }] },
    { remarks: 'FI', outbounds: [{ protocol: 'freedom' }, { protocol: 'trojan', settings: { servers: [{ address: 'fi.example', port: 8443 }] } }] },
  ]);
  const j = parseSubscriptionBody(json);
  assert.equal(j.format, 'xray-json');
  assert.deepEqual(j.servers.map((s) => [s.name, s.address, s.port]), [['NL', 'nl.example', 443], ['FI', 'fi.example', 8443]]);

  assert.equal(parseSubscriptionBody('proxies:\n  - name: x').format, 'clash');

  const meta = parseSubscriptionHeaders({
    'Subscription-Userinfo': 'upload=100; download=200; total=1000; expire=1767225600',
    'profile-title': `base64:${Buffer.from('Мой VPN').toString('base64')}`,
    'profile-update-interval': '12',
    'support-url': 'https://t.me/support',
  });
  assert.deepEqual(meta.userInfo, { upload: 100, download: 200, total: 1000, expire: 1767225600000 });
  assert.equal(meta.title, 'Мой VPN');
  assert.equal(meta.updateIntervalHours, 12);
  assert.equal(parseUserInfo(''), null);
});

test('subscription merge keeps ids stable', () => {
  const a = parseLink(LINKS.vlessRealityVision);
  const b = parseLink(LINKS.trojan);
  const manual = parseLink(LINKS.hy2);
  const existing = [{ ...a, subscriptionId: 'sub' }, { ...b, subscriptionId: 'sub' }, manual];
  const fresh = [parseLink(LINKS.vlessRealityVision), parseLink(LINKS.vmessWs)];
  const m = mergeSubscriptionServers(existing, fresh, 'sub');
  assert.equal(m.servers.length, 3);
  assert.equal(m.servers.find((s) => s.protocol === 'vless').id, a.id);
  assert.ok(m.servers.find((s) => s.id === manual.id));
  assert.equal(m.added, 1);
  assert.equal(m.removed, 1);
});

test('utils', () => {
  assert.equal(normalizeHost('https://User@Sub.Example.com:8443/path?q'), 'sub.example.com');
  assert.equal(normalizeHost('*.example.org'), 'example.org');
  assert.equal(normalizeHost('[2001:db8::1]:443'), '2001:db8::1');
  assert.equal(b64decode(b64encode('привет 🌍', true)), 'привет 🌍');
  assert.equal(formatBytes(1536), '1.5 KB');
  const merged = mergeDefaults(DEFAULT_SETTINGS, { socksPort: 1080, mux: { enabled: true } });
  assert.equal(merged.socksPort, 1080);
  assert.equal(merged.mux.enabled, true);
  assert.equal(merged.mux.concurrency, 8);
});

test('update version comparison and release parsing', () => {
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('v1.2.0', '1.1.9'), 1);
  assert.equal(compareVersions('1.10.0', '1.2.0'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.1'), -1);
  assert.equal(compareVersions('1.0.0', '1.0.0-beta.1'), 1);

  const release = {
    tag_name: 'v1.2.0',
    html_url: 'https://github.com/ztpk/vless_chromium/releases/tag/v1.2.0',
    published_at: '2026-12-20T00:00:00Z',
    assets: [
      { name: 'vless-chromium-host-windows-amd64.exe', browser_download_url: 'https://example.test/host.exe' },
      { name: WINDOWS_SETUP_ASSET, browser_download_url: 'https://example.test/VLESS-Chromium-Setup.exe' },
    ],
  };
  const win = parseRelease(release, '1.0.0', '1.0.0', 'windows');
  assert.equal(win.version, '1.2.0');
  assert.equal(win.hasUpdate, true);
  assert.equal(win.downloadUrl, 'https://example.test/VLESS-Chromium-Setup.exe');

  const lin = parseRelease(release, '1.2.0', '1.2.0', 'linux');
  assert.equal(lin.hasUpdate, false);
  assert.equal(lin.downloadUrl, release.html_url);

  assert.equal(parseRelease({ ...release, prerelease: true }, '1.0.0'), null);
  assert.equal(isUpdateVisible({ version: '1.2.0', dismissedVersion: '' }, '1.0.0', '1.0.0'), true);
  assert.equal(isUpdateVisible({ version: '1.2.0', dismissedVersion: '1.2.0' }, '1.0.0', '1.0.0'), false);
  assert.equal(isUpdateVisible({ version: '1.2.0', dismissedVersion: '' }, '1.2.0', '1.2.0'), false);
  assert.equal(isUpdateVisible({ version: '1.2.0', dismissedVersion: '' }, '1.2.0', '1.0.0'), true);
});

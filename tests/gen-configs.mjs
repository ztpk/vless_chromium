// Writes Xray configs produced by the extension's builder into
// host/testdata/generated so the Go test suite can validate them with the
// real Xray config loader (`go test ./...` in host/).
//
// Configs whose name starts with "geo-" need geoip.dat/geosite.dat; the Go
// test runs them only when XRAY_LOCATION_ASSET points at a folder with both.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseLink, emptyServer } from '../extension/lib/links.js';
import { buildConfig } from '../extension/lib/xray.js';
import { DEFAULT_SETTINGS, DEFAULT_ROUTING } from '../extension/lib/defaults.js';
import { LINKS, UUID } from './fixtures.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outDir = path.join(root, 'host', 'testdata', 'generated');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const S = () => structuredClone(DEFAULT_SETTINGS);
const R = (o = {}) => ({ ...structuredClone(DEFAULT_ROUTING), ...o });

const cases = [];
for (const [name, link] of Object.entries(LINKS)) cases.push([name, parseLink(link), S(), R()]);

const st = S();
st.fragment.enabled = true;
st.mux.enabled = true;
st.httpPort = 10809;
st.allowLan = true;
st.accessLog = true;
st.logLevel = 'info';
cases.push(['fragment-mux-ws', parseLink(LINKS.vlessWsTls), st, R()]);
cases.push(['fragment-vision', parseLink(LINKS.vlessRealityVision), st, R()]);

cases.push(['custom-rules', parseLink(LINKS.vlessRealityVision), S(), R({
  mode: 'custom',
  customDefault: 'direct',
  proxyDomains: ['youtube.com', 'full:chat.openai.com', 'keyword:discord', 'regexp:^x\\.com$'],
  bypassDomains: ['yandex.ru', '77.88.8.8', '10.0.0.0/8'],
  blockDomains: ['ads.example.com'],
  customRules: [
    { id: 'a', enabled: true, outbound: 'proxy', domain: ['instagram.com'], ip: ['157.240.0.0/16', '2a03:2880::/32'], port: '443' },
    { id: 'b', enabled: true, outbound: 'block', network: 'udp', port: '443' },
    { id: 'c', enabled: false, outbound: 'direct', domain: ['ignored.example'] },
  ],
})]);

cases.push(['geo-bypass-ru', parseLink(LINKS.vlessRealityVision), S(), R({ mode: 'bypass_ru', blockAds: true })]);
cases.push(['geo-blocked-ru', parseLink(LINKS.vlessXhttpReality), S(), R({ mode: 'blocked_ru' })]);
cases.push(['geo-custom', parseLink(LINKS.trojan), S(), R({
  mode: 'custom',
  customRules: [{ id: 'g', enabled: true, outbound: 'direct', domain: ['geosite:category-ru'], ip: ['geoip:ru', 'geoip:private'] }],
})]);

const custom = emptyServer('custom');
custom.customConfig = JSON.stringify({
  remarks: 'custom full',
  log: { loglevel: 'debug' },
  inbounds: [{ port: 1080, protocol: 'socks' }],
  outbounds: [
    { tag: 'proxy', protocol: 'vless', settings: { vnext: [{ address: 'x.example', port: 443, users: [{ id: UUID, encryption: 'none' }] }] } },
    { tag: 'direct', protocol: 'freedom' },
  ],
  routing: { rules: [{ type: 'field', domain: ['domain:example.org'], outboundTag: 'direct' }] },
});
cases.push(['custom-full', custom, S(), R()]);

for (const [name, server, settings, routing] of cases) {
  const { config } = buildConfig(server, settings, routing);
  fs.writeFileSync(path.join(outDir, `${name}.json`), `${JSON.stringify(config, null, 2)}\n`);
}
console.log(`wrote ${cases.length} configs to ${path.relative(root, outDir)}`);

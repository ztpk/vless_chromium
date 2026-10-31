// End-to-end test in a real Chromium:
//   * builds the native host and registers it for a throw-away profile,
//   * starts a local VLESS + REALITY server (the host's `run` mode) whose
//     traffic is redirected to a local web server,
//   * loads the unpacked extension, imports a vless:// link, connects and
//     checks that a page on an unresolvable domain ("secret.test") opens
//     through the tunnel,
//   * exercises ping, per-site rules, routing presets and disconnect,
//   * saves screenshots of the popup and the manager page.
//
// Usage: node tests/e2e/run.mjs [--geo DIR] [--shots DIR]
// Requires Go and Playwright (resolved from the global node_modules).

import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const argVal = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const geoDir = argVal('--geo');
const shotsDir = argVal('--shots');

const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require('playwright');
} catch {
  const globalRoot = execFileSync('npm', ['root', '-g']).toString().trim();
  playwright = require(path.join(globalRoot, 'playwright'));
}
const { chromium } = playwright;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vless-e2e-'));
const log = (...a) => console.log('[e2e]', ...a);
const children = [];
let failures = 0;

function check(cond, msg) {
  if (cond) log(`ok   - ${msg}`);
  else {
    failures++;
    log(`FAIL - ${msg}`);
  }
}

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function x25519() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('x25519');
  const priv = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { priv: priv.toString('base64url'), pub: pub.toString('base64url') };
}

async function waitFor(fn, timeoutMs = 20000, what = 'condition') {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timeout waiting for ${what}: ${last?.message || JSON.stringify(last)}`);
}

async function main() {
  // 1. Build the host.
  const hostBin = path.join(work, 'vless-chromium-host');
  log('building host…');
  execFileSync('go', ['build', '-o', hostBin, '.'], { cwd: path.join(root, 'host'), stdio: 'inherit' });

  // 2. Local web server reachable only through the tunnel (via redirect).
  const web = http.createServer((req, res) => {
    if (req.url === '/generate_204') {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>secret</title><h1 id="msg">hello through REALITY, host=${req.headers.host}</h1>`);
  });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  const webPort = web.address().port;

  // 3. REALITY target: local TLS 1.3 server with a self-signed certificate.
  const keyPath = path.join(work, 'key.pem');
  const certPath = path.join(work, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2',
    '-subj', '/CN=www.example.test', '-keyout', keyPath, '-out', certPath], { stdio: 'ignore' });
  const target = https.createServer({ key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath), minVersion: 'TLSv1.3', ecdhCurve: 'X25519' },
    (req, res) => res.end('camouflage'));
  await new Promise((r) => target.listen(0, '127.0.0.1', r));
  const targetPort = target.address().port;

  // 4. VLESS + REALITY server.
  const keys = x25519();
  const uuid = crypto.randomUUID();
  const serverPort = await freePort();
  const serverCfg = {
    log: { loglevel: 'warning' },
    inbounds: [{
      listen: '127.0.0.1', port: serverPort, protocol: 'vless',
      settings: { clients: [{ id: uuid, flow: 'xtls-rprx-vision' }], decryption: 'none' },
      streamSettings: {
        network: 'tcp', security: 'reality',
        realitySettings: { target: `127.0.0.1:${targetPort}`, serverNames: ['www.example.test'], privateKey: keys.priv, shortIds: ['a1b2c3d4'] },
      },
    }],
    outbounds: [{ protocol: 'freedom', settings: { redirect: `127.0.0.1:${webPort}` } }],
  };
  const serverCfgPath = path.join(work, 'server.json');
  fs.writeFileSync(serverCfgPath, JSON.stringify(serverCfg));
  const srv = spawn(hostBin, ['run', serverCfgPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(srv);
  srv.stderr.on('data', (d) => process.env.E2E_VERBOSE && process.stderr.write(`[server] ${d}`));
  srv.stdout.on('data', (d) => process.env.E2E_VERBOSE && process.stdout.write(`[server] ${d}`));
  await waitFor(() => new Promise((r) => {
    const s = net.connect(serverPort, '127.0.0.1', () => {
      s.end();
      r(true);
    });
    s.on('error', () => r(false));
  }), 15000, 'reality server');
  // Warm up REALITY's target probing (it delays the very first handshake).
  await new Promise((r) => setTimeout(r, 5500));

  const link = `vless://${uuid}@127.0.0.1:${serverPort}?type=tcp&security=reality&encryption=none&flow=xtls-rprx-vision`
    + `&sni=www.example.test&fp=chrome&pbk=${keys.pub}&sid=a1b2c3d4&spx=%2F#E2E%20Reality`;

  // 5. Browser profile with the native host registered.
  const profile = path.join(work, 'profile');
  const appHome = path.join(work, 'app-home');
  fs.mkdirSync(profile, { recursive: true });
  if (geoDir) {
    fs.mkdirSync(path.join(appHome, 'assets'), { recursive: true });
    for (const f of ['geoip.dat', 'geosite.dat']) fs.copyFileSync(path.join(geoDir, f), path.join(appHome, 'assets', f));
  }
  execFileSync(hostBin, ['install', '--user-data-dir', profile], {
    env: { ...process.env, VLESS_CHROMIUM_HOME: appHome, XDG_CONFIG_HOME: path.join(work, 'xdg') },
    stdio: process.env.E2E_VERBOSE ? 'inherit' : 'ignore',
  });
  check(fs.existsSync(path.join(profile, 'NativeMessagingHosts', 'com.ztpk.vless_chromium.json')), 'installer wrote the native messaging manifest');

  const socksPort = await freePort();
  const extPath = path.join(root, 'extension');
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`, '--lang=ru'],
    env: { ...process.env, VLESS_CHROMIUM_HOME: appHome, HTTPS_PROXY: '', HTTP_PROXY: '', https_proxy: '', http_proxy: '' },
    viewport: { width: 1280, height: 860 },
    locale: 'ru-RU',
    colorScheme: process.env.E2E_COLOR_SCHEME === 'dark' ? 'dark' : 'light',
  });
  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    const extId = new URL(sw.url()).host;
    check(extId === 'dodglaofcfghdbelafjkjdgfehkeoikj', `extension id is fixed by the manifest key (${extId})`);

    const page = await context.newPage();
    await page.goto(`chrome-extension://${extId}/options/options.html#servers`);
    const api = (type, payload) => page.evaluate(([t, p]) => chrome.runtime.sendMessage({ type: t, payload: p }), [type, payload]);

    const ru = await page.evaluate(() => chrome.i18n.getMessage('importedN', ['5']));
    check(ru === 'Импортировано: 5', `i18n substitution works (${ru})`);

    const hostInfo = await api('hostInfo');
    check(hostInfo.ok && hostInfo.result.installed, `native host reachable (${JSON.stringify(hostInfo.result?.info?.xrayVersion)})`);

    // The test server redirects everything to the local web server, so the
    // latency probe must be a plain-HTTP URL served there.
    let r = await api('saveSettings', {
      patch: { socksPort, notifications: false, delayTestUrl: `http://secret.test:${webPort}/generate_204` },
    });
    check(r.ok, 'settings saved');
    r = await api('importText', { text: link });
    check(r.ok && r.result.added === 1, 'vless:// link imported');

    r = await api('ping', { mode: 'real' });
    const st0 = await api('getState');
    const p = Object.values(st0.result.pings)[0];
    check(p && p.ms > 0, `real-delay test through REALITY: ${p?.ms} ms ${p?.error || ''}`);
    r = await api('ping', { mode: 'tcp' });
    const p2 = Object.values((await api('getState')).result.pings)[0];
    check(p2 && p2.ms > 0 && p2.mode === 'tcp', `tcp ping: ${p2?.ms} ms`);

    r = await api('connect', {});
    check(r.ok && r.result.phase === 'connected', `connect → ${r.result?.phase} ${r.result?.error?.message || ''}`);

    const proxySettings = await sw.evaluate(() => chrome.proxy.settings.get({}));
    check(proxySettings.levelOfControl === 'controlled_by_this_extension' && proxySettings.value.mode === 'pac_script', 'browser proxy set to PAC');
    const webrtc = await sw.evaluate(() => chrome.privacy.network.webRTCIPHandlingPolicy.get({}));
    check(webrtc.value === 'disable_non_proxied_udp', 'WebRTC leak protection enabled');

    const tab = await context.newPage();
    const secretUrl = `http://secret.test:${webPort}/`;
    await tab.goto(secretUrl, { timeout: 20000 });
    const text = await tab.textContent('#msg');
    check(/hello through REALITY/.test(text), `page on unresolvable domain loaded through the tunnel: "${text}"`);

    const st1 = await waitFor(async () => {
      const st = (await api('getState')).result.status;
      return st.stats.down > 0 ? st : null;
    }, 5000, 'stats').catch(() => null);
    check(st1 && st1.stats.down > 0, `traffic counters: down=${st1?.stats.down} up=${st1?.stats.up}`);

    // Per-site rule: direct → secret.test cannot be resolved without the tunnel.
    r = await api('setSiteRule', { host: 'secret.test', action: 'direct' });
    check(r.ok && r.result === 'direct', 'site rule set to direct');
    let directFailed = false;
    try {
      await tab.goto(`${secretUrl}?direct`, { timeout: 10000 });
      directFailed = !/hello through REALITY/.test(await tab.content());
    } catch {
      directFailed = true;
    }
    check(directFailed, 'site rule "direct" bypasses the tunnel (PAC)');
    r = await api('setSiteRule', { host: 'secret.test', action: 'auto' });
    await tab.goto(`${secretUrl}?again`, { timeout: 20000 });
    check(/hello through REALITY/.test(await tab.textContent('#msg')), 'site rule reset to auto → proxied again');

    // Routing presets (they need geo files).
    if (geoDir) {
      for (const mode of ['bypass_ru', 'blocked_ru']) {
        r = await api('saveRouting', { patch: { mode } });
        const st = (await api('getState')).result.status;
        check(r.ok && st.phase === 'connected', `routing preset ${mode} applied (${st.phase} ${st.error?.message || ''})`);
      }
      // secret.test is not in ru-blocked → routed direct by Xray → fails; switch to global.
      r = await api('saveRouting', { patch: { mode: 'global', proxyDomains: [] } });
    }

    // Config preview + share link round-trip.
    const id = (await api('getState')).result.servers[0].id;
    const cfg = await api('previewConfig', { id });
    check(cfg.ok && cfg.result.outbounds[0].streamSettings.realitySettings.publicKey === keys.pub, 'config preview contains the REALITY key');
    const shareLink = await api('serverLink', { id });
    check(shareLink.ok && shareLink.result.startsWith(`vless://${uuid}@127.0.0.1:${serverPort}?`), 'share link generated');
    const qr = await api('encodeQr', { text: shareLink.result });
    const dec = await api('decodeQr', { image: qr.result });
    check(dec.ok && dec.result[0] === shareLink.result, 'QR encode/decode through the host');

    // Screenshots.
    if (shotsDir) {
      fs.mkdirSync(shotsDir, { recursive: true });
      const popup = await context.newPage();
      await popup.setViewportSize({ width: 360, height: 600 });
      await popup.goto(`chrome-extension://${extId}/popup/popup.html`);
      await popup.waitForSelector('body.connected', { timeout: 10000 });
      await popup.waitForTimeout(1500);
      await popup.screenshot({ path: path.join(shotsDir, 'popup-connected.png') });
      await popup.click('#server-card');
      await popup.waitForTimeout(300);
      await popup.screenshot({ path: path.join(shotsDir, 'popup-servers.png') });
      await popup.close();
      await page.reload();
      await page.waitForTimeout(800);
      await page.screenshot({ path: path.join(shotsDir, 'options-servers.png') });
      for (const pg of ['routing', 'settings', 'host', 'logs']) {
        await page.goto(`chrome-extension://${extId}/options/options.html#${pg}`);
        await page.waitForTimeout(900);
        await page.screenshot({ path: path.join(shotsDir, `options-${pg}.png`), fullPage: pg !== 'logs' });
      }
      await page.goto(`chrome-extension://${extId}/options/options.html#servers`);
      await page.waitForTimeout(500);
      await page.click('.srow .actions button[title]:nth-child(3)');
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(shotsDir, 'options-editor.png') });
    }

    // Disconnect.
    r = await api('disconnect', {});
    check(r.ok && r.result.phase === 'disconnected', 'disconnected');
    const after = await sw.evaluate(() => chrome.proxy.settings.get({}));
    check(after.levelOfControl !== 'controlled_by_this_extension', 'browser proxy cleared after disconnect');
    let failedAfter = false;
    try {
      await tab.goto(`${secretUrl}?after`, { timeout: 10000 });
      failedAfter = !/hello through REALITY/.test(await tab.content());
    } catch {
      failedAfter = true;
    }
    check(failedAfter, 'secret.test unreachable after disconnect');

    // Logs reached the extension.
    const logs = await api('getLogs');
    check(logs.ok && logs.result.some((l) => /connected: E2E Reality/.test(l.text)), 'logs collected');
  } finally {
    await context.close();
  }
}

main()
  .catch((e) => {
    failures++;
    console.error(e);
  })
  .finally(() => {
    for (const c of children) c.kill();
    if (!process.env.E2E_KEEP) fs.rmSync(work, { recursive: true, force: true });
    log(failures ? `${failures} check(s) failed` : 'all checks passed');
    process.exit(failures ? 1 : 0);
  });

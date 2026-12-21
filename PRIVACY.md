# Privacy Policy — VLESS Chromium

**Last updated:** 2026-12-21

VLESS Chromium is an open-source proxy client extension for Chromium-based browsers.

## Data Collection

**VLESS Chromium does not collect, sell, share, or transmit any personal data, browsing history, analytics, or telemetry to the developer or any third party.**

## Local Storage

All user configuration — server profiles, subscription URLs, routing rules, latency test results, and preferences — is stored **locally** in your browser (`chrome.storage.local`) and never leaves your device unless you manually export a backup.

## Network Requests

The extension only makes network requests explicitly initiated by you or required for its core proxy functionality:

- **Proxy traffic:** Sent directly from the local companion helper (`vless-chromium-host`, embedding official Xray-core) to the proxy server(s) you configure.
- **Subscriptions:** Fetched only from subscription URLs you add.
- **Geo routing databases (`geoip.dat`, `geosite.dat`):** Downloaded from the open-source repository selected in your settings (default: `runetfreedom/russia-v2ray-rules-dat` on GitHub).
- **Optional update check:** Once per 24 hours (can be disabled in Settings), the extension checks `https://api.github.com/repos/ztpk/vless_chromium/releases/latest` to notify you when a newer release is available. No user identifiers or browsing data are sent.

## Permissions

- `proxy`: Configures the browser's PAC script to route traffic through the local `127.0.0.1` SOCKS5 port.
- `nativeMessaging`: Communicates with the locally installed `vless-chromium-host` companion app that runs Xray-core.
- `storage`, `alarms`: Saves local settings and schedules subscription/geo/update checks.
- `privacy`: Optionally enables WebRTC non-proxied UDP restriction and disables DNS prefetching while connected.
- `activeTab`, `contextMenus`: Lets you toggle per-site routing rules or scan a QR code on the active tab on demand.
- `clipboardRead`, `clipboardWrite`: Lets you import proxy links from the clipboard or copy server links when you click the corresponding button.
- `notifications`: Shows connection errors and status notifications (can be disabled in Settings).

## Contact

Source code and issue tracker: https://github.com/ztpk/vless_chromium

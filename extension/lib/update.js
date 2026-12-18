// Release update check helpers (GitHub Releases API).

export const REPO = 'ztpk/vless_chromium';
export const RELEASES_API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
export const RELEASES_PAGE_URL = `https://github.com/${REPO}/releases/latest`;
export const WINDOWS_SETUP_ASSET = 'VLESS-Chromium-Setup.exe';
export const WINDOWS_SETUP_URL = `https://github.com/${REPO}/releases/latest/download/${WINDOWS_SETUP_ASSET}`;
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export function parseVersion(raw) {
  const s = String(raw || '').trim().replace(/^v/i, '');
  if (!s) return null;
  const [core, pre = ''] = s.split('-', 2);
  const parts = core.split('.').map((n) => Number.parseInt(n, 10));
  if (!parts.length || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  while (parts.length < 3) parts.push(0);
  return { parts, pre };
}

// Returns 1 if a > b, -1 if a < b, 0 if equal (or unparseable).
export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  const len = Math.max(pa.parts.length, pb.parts.length);
  for (let i = 0; i < len; i++) {
    const da = pa.parts[i] || 0;
    const db = pb.parts[i] || 0;
    if (da !== db) return da > db ? 1 : -1;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre > pb.pre ? 1 : -1;
}

export function pickDownloadUrl(release, os = '') {
  const htmlUrl = release?.html_url || RELEASES_PAGE_URL;
  if (os === 'windows' && Array.isArray(release?.assets)) {
    const setup = release.assets.find((a) => a?.name === WINDOWS_SETUP_ASSET && a.browser_download_url)
      || release.assets.find((a) => /-Setup\.exe$/i.test(a?.name || '') && a.browser_download_url);
    if (setup) return setup.browser_download_url;
  }
  return htmlUrl;
}

export function parseRelease(release, currentExtVersion, currentHostVersion = '', os = '') {
  if (!release || release.draft || release.prerelease) return null;
  const version = String(release.tag_name || '').trim().replace(/^v/i, '');
  if (!parseVersion(version)) return null;
  const extNewer = compareVersions(version, currentExtVersion) > 0;
  const hostNewer = Boolean(currentHostVersion) && compareVersions(version, currentHostVersion) > 0;
  return {
    version,
    hasUpdate: extNewer || hostNewer,
    htmlUrl: release.html_url || RELEASES_PAGE_URL,
    downloadUrl: pickDownloadUrl(release, os),
    publishedAt: release.published_at || '',
  };
}

export function isUpdateVisible(updateInfo, currentExtVersion, currentHostVersion = '') {
  if (!updateInfo?.version) return false;
  if (updateInfo.dismissedVersion && updateInfo.dismissedVersion === updateInfo.version) return false;
  const extNewer = compareVersions(updateInfo.version, currentExtVersion) > 0;
  const hostNewer = Boolean(currentHostVersion) && compareVersions(updateInfo.version, currentHostVersion) > 0;
  return extNewer || hostNewer;
}

// Small helpers shared by the service worker and the UI pages.

export function uid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

const B64_RE = /^[A-Za-z0-9+/=_\-\s]+$/;

export function looksLikeBase64(s) {
  const t = String(s || '').trim();
  return t.length >= 8 && B64_RE.test(t) && !t.includes('://');
}

// Decodes standard or URL-safe base64 (with or without padding) into UTF-8.
export function b64decode(s) {
  let t = String(s || '').replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  while (t.length % 4) t += '=';
  const bin = atob(t);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function b64encode(s, urlSafe = false) {
  const bytes = new TextEncoder().encode(String(s));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  let out = btoa(bin);
  if (urlSafe) out = out.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return out;
}

export function safeDecodeURIComponent(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function formatBytes(n, digits = 1) {
  n = Number(n) || 0;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${i === 0 ? n : n.toFixed(digits)} ${units[i]}`;
}

export function formatRate(n) {
  return `${formatBytes(n)}/s`;
}

// Compact form for the toolbar badge (max ~4 chars).
export function formatBadgeRate(n) {
  n = Number(n) || 0;
  if (n < 1024) return '0K';
  if (n < 1024 * 1000) return `${Math.round(n / 1024)}K`;
  const m = n / (1024 * 1024);
  return m < 10 ? `${m.toFixed(1)}M` : `${Math.round(m)}M`;
}

export function formatDuration(sec) {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (x) => String(x).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

export function deepClone(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

// Normalises a host/URL/domain entered by the user to a bare lowercase host.
export function normalizeHost(input) {
  let s = String(input || '').trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  s = s.replace(/[/?#].*$/, '');
  s = s.replace(/^[^@]*@/, '');
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    return end > 0 ? s.slice(1, end) : s;
  }
  s = s.replace(/:\d+$/, '');
  s = s.replace(/^\*\./, '').replace(/^\./, '').replace(/\.$/, '');
  return s;
}

// Splits a multi-line textarea value into trimmed non-empty entries,
// dropping comments.
export function splitLines(text) {
  return String(text || '')
    .split(/[\r\n,]+/)
    .map((l) => l.replace(/#.*$/, '').trim())
    .filter(Boolean);
}

export function isIPv4(s) {
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(s) && s.split('.').every((p) => Number(p) <= 255);
}

export function isIP(s) {
  return isIPv4(s) || (s.includes(':') && /^[0-9a-f:.]+$/i.test(s));
}

export function hostFromUrl(url) {
  try {
    const u = new URL(url);
    if (!/^https?:|^wss?:|^ftp:/.test(u.protocol)) return '';
    return u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return '';
  }
}

export function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

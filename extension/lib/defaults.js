// Default settings. Stored objects are merged over these on load so new
// options get sensible values after an update.

export const GEO_SOURCES = {
  runetfreedom: {
    label: 'runetfreedom/russia-v2ray-rules-dat',
    geoip: 'https://github.com/runetfreedom/russia-v2ray-rules-dat/releases/latest/download/geoip.dat',
    geosite: 'https://github.com/runetfreedom/russia-v2ray-rules-dat/releases/latest/download/geosite.dat',
  },
  loyalsoldier: {
    label: 'Loyalsoldier/v2ray-rules-dat',
    geoip: 'https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geoip.dat',
    geosite: 'https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geosite.dat',
  },
  v2fly: {
    label: 'v2fly (geoip + domain-list-community)',
    geoip: 'https://github.com/v2fly/geoip/releases/latest/download/geoip.dat',
    geosite: 'https://github.com/v2fly/domain-list-community/releases/latest/download/dlc.dat',
  },
};

export const DEFAULT_SETTINGS = {
  socksPort: 10808,
  httpPort: 0, // 0 = disabled; enable to let other apps use the tunnel
  allowLan: false,
  udp: true,
  sniffing: true,
  logLevel: 'warning',
  accessLog: false,
  mux: { enabled: false, concurrency: 8 },
  fragment: { enabled: false, packets: 'tlshello', length: '100-200', interval: '10-20' },
  dns: { remote: 'https://1.1.1.1/dns-query', direct: 'localhost', queryStrategy: 'UseIP' },
  delayTestUrl: 'https://www.gstatic.com/generate_204',
  delayTimeoutMs: 6000,
  pingMode: 'real', // 'real' | 'tcp'
  webrtcProtection: true,
  disablePrediction: true,
  killSwitch: false,
  autoConnect: true,
  autoReconnect: true,
  badge: 'status', // 'status' | 'speed' | 'none'
  notifications: true,
  checkUpdates: true,
  geoSource: 'runetfreedom',
  geoipUrl: '',
  geositeUrl: '',
  geoAutoUpdateDays: 7,
  subscriptionUserAgent: 'v2rayN/7.15.0',
  subscriptionViaProxy: false,
  theme: 'auto', // 'auto' | 'dark' | 'light'
};

export const ROUTING_MODES = ['global', 'bypass_ru', 'blocked_ru', 'custom'];

export const DEFAULT_ROUTING = {
  mode: 'global',
  bypassLan: true,
  blockAds: false,
  bypassDomains: [], // never proxied (handled by the PAC script, traffic skips Xray)
  proxyDomains: [], // always proxied, even when a preset would route them direct
  blockDomains: [],
  customRules: [], // [{id, name, enabled, outbound, domain:[], ip:[], port:'', network:''}]
  customDefault: 'proxy', // final outbound for the 'custom' mode
  domainStrategy: 'auto', // 'auto' | 'AsIs' | 'IPIfNonMatch' | 'IPOnDemand'
};

export const DEFAULT_STATE = {
  desired: 'disconnected', // what the user asked for: 'connected' | 'disconnected'
  activeServerId: null,
};

// Lower-case + RFC1918 etc. Used by both PAC and Xray rules.
export const PRIVATE_CIDRS = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
  '192.168.0.0/16', '224.0.0.0/4', '255.255.255.255/32', '::1/128', 'fc00::/7', 'fe80::/10',
];
export const LOCAL_DOMAIN_SUFFIXES = ['localhost', 'local', 'lan', 'home.arpa', 'internal', 'localdomain'];

export function mergeDefaults(defaults, stored) {
  const out = structuredClone(defaults);
  if (!stored || typeof stored !== 'object') return out;
  for (const [k, v] of Object.entries(stored)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && defaults[k] && typeof defaults[k] === 'object' && !Array.isArray(defaults[k])) {
      out[k] = { ...defaults[k], ...v };
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

export function geoUrls(settings) {
  const src = GEO_SOURCES[settings.geoSource] || GEO_SOURCES.runetfreedom;
  return {
    geoip: settings.geoSource === 'custom' && settings.geoipUrl ? settings.geoipUrl : src.geoip,
    geosite: settings.geoSource === 'custom' && settings.geositeUrl ? settings.geositeUrl : src.geosite,
  };
}

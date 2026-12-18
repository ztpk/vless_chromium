// Persistent data in chrome.storage.local.

import { DEFAULT_SETTINGS, DEFAULT_ROUTING, DEFAULT_STATE, mergeDefaults } from './defaults.js';

const KEYS = ['servers', 'subscriptions', 'settings', 'routing', 'state', 'pings', 'update'];

export async function loadAll() {
  const d = await chrome.storage.local.get(KEYS);
  return {
    servers: Array.isArray(d.servers) ? d.servers : [],
    subscriptions: Array.isArray(d.subscriptions) ? d.subscriptions : [],
    settings: mergeDefaults(DEFAULT_SETTINGS, d.settings),
    routing: mergeDefaults(DEFAULT_ROUTING, d.routing),
    state: mergeDefaults(DEFAULT_STATE, d.state),
    pings: d.pings && typeof d.pings === 'object' ? d.pings : {},
    update: d.update && typeof d.update === 'object' ? d.update : null,
  };
}

export function save(partial) {
  return chrome.storage.local.set(partial);
}

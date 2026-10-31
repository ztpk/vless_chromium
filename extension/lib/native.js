// Native messaging client with request/response correlation and reassembly
// of chunked (>1 MB) host messages.

export const HOST_NAME = 'com.ztpk.vless_chromium';

export class HostError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

export function isHostMissingError(msg) {
  return /not found|forbidden|Specified native messaging host|Access to the specified native messaging host/i.test(String(msg || ''));
}

export class NativeHost {
  constructor({ onEvent, onDisconnect } = {}) {
    this.port = null;
    this.nextId = 1;
    this.pending = new Map();
    this.chunks = new Map();
    this.onEvent = onEvent || (() => {});
    this.onDisconnect = onDisconnect || (() => {});
    this.info = null;
  }

  get connected() {
    return !!this.port;
  }

  connect() {
    if (this.port) return;
    const port = chrome.runtime.connectNative(HOST_NAME);
    this.port = port;
    port.onMessage.addListener((msg) => this.handle(msg));
    port.onDisconnect.addListener(() => {
      const err = chrome.runtime.lastError?.message || 'Native host exited';
      if (this.port === port) this.port = null;
      this.info = null;
      this.chunks.clear();
      const missing = isHostMissingError(err);
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new HostError(err, missing ? 'host_missing' : 'host_exited'));
      }
      this.pending.clear();
      this.onDisconnect(err, missing);
    });
  }

  disconnect() {
    const port = this.port;
    if (!port) return;
    this.port = null;
    this.info = null;
    try {
      port.disconnect();
    } catch {
      /* already gone */
    }
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new HostError('Disconnected', 'host_exited'));
    }
    this.pending.clear();
  }

  handle(msg) {
    if (msg && msg.chunk) {
      const { id, index, total, data } = msg.chunk;
      let entry = this.chunks.get(id);
      if (!entry) {
        entry = { parts: new Array(total), count: 0 };
        this.chunks.set(id, entry);
      }
      if (entry.parts[index] === undefined) {
        entry.parts[index] = data;
        entry.count++;
      }
      if (entry.count === total) {
        this.chunks.delete(id);
        try {
          this.handle(JSON.parse(entry.parts.join('')));
        } catch (e) {
          console.error('bad chunked message', e);
        }
      }
      return;
    }
    if (msg && msg.event) {
      this.onEvent(msg.event, msg.data);
      return;
    }
    if (msg && typeof msg.id === 'number') {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new HostError(msg.error || 'Host error', 'host_error'));
    }
  }

  // Sends a command. Returns {id, promise} when `withId` is set so callers can
  // match progress events or cancel the request.
  request(cmd, params = {}, { timeoutMs = 30000, withId = false } = {}) {
    if (!this.port) this.connect();
    const id = this.nextId++;
    const promise = new Promise((resolve, reject) => {
      const timer = timeoutMs > 0
        ? setTimeout(() => {
          this.pending.delete(id);
          reject(new HostError(`Host did not answer "${cmd}" in time`, 'timeout'));
        }, timeoutMs)
        : null;
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.port.postMessage({ id, cmd, params });
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new HostError(e.message, 'host_exited'));
      }
    });
    return withId ? { id, promise } : promise;
  }

  async hello() {
    this.info = await this.request('hello', {}, { timeoutMs: 8000 });
    return this.info;
  }
}

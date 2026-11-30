import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { config } from './config.js';
import { compilePath, matchRule } from './matcher.js';

const METHODS = ['ANY', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

export const DEFAULT_SETTINGS = {
  maxRequests: 500,
  maxBodyBytes: 1024 * 1024,
  persistRequests: true,
  ignorePaths: ['/favicon.ico'],
  autoCors: false,
  defaultAction: 'capture', // capture | proxy
  captureResponse: { status: 200, headers: { 'Content-Type': 'application/json' }, body: '{"ok":true}', delayMs: 0 },
  defaultProxy: { target: '', stripPrefix: '', insecure: false, timeoutMs: 30000, headers: {}, delayMs: 0 },
};

const int = (v, def, min = -Infinity, max = Infinity) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};
const strMap = (o) => {
  const out = {};
  if (o && typeof o === 'object' && !Array.isArray(o)) for (const [k, v] of Object.entries(o)) if (k.trim()) out[k.trim()] = String(v ?? '');
  return out;
};

function normMock(m = {}) {
  return {
    status: int(m.status, 200, 100, 599),
    headers: strMap(m.headers),
    body: String(m.body ?? ''),
    template: m.template !== false,
    delayMs: int(m.delayMs, 0, 0, 300000),
  };
}

function normProxy(p = {}) {
  return {
    target: String(p.target || '').trim(),
    stripPrefix: String(p.stripPrefix || '').trim(),
    insecure: !!p.insecure,
    timeoutMs: int(p.timeoutMs, 30000, 100, 600000),
    headers: strMap(p.headers),
    delayMs: int(p.delayMs, 0, 0, 300000),
  };
}

export function normalizeRule(r = {}) {
  const method = String(r.method || 'ANY').toUpperCase();
  const rule = {
    id: r.id || crypto.randomUUID(),
    name: String(r.name || '').trim(),
    enabled: r.enabled !== false,
    method: METHODS.includes(method) ? method : 'ANY',
    path: String(r.path || '/**').trim() || '/**',
    match: {
      headers: strMap(r.match?.headers),
      query: strMap(r.match?.query),
      bodyContains: String(r.match?.bodyContains || ''),
    },
    action: r.action === 'proxy' ? 'proxy' : 'mock',
    mock: normMock(r.mock),
    proxy: normProxy(r.proxy),
  };
  if (!rule.path.startsWith('/') && !rule.path.startsWith('^')) rule.path = '/' + rule.path;
  compilePath(rule.path); // lança erro se regex inválida
  if (rule.action === 'proxy' && rule.proxy.target) new URL(rule.proxy.target); // valida URL
  return rule;
}

export function normalizeSettings(s = {}, base = DEFAULT_SETTINGS) {
  const out = {
    maxRequests: int(s.maxRequests, base.maxRequests, 10, 100000),
    maxBodyBytes: int(s.maxBodyBytes, base.maxBodyBytes, 1024, 100 * 1024 * 1024),
    persistRequests: s.persistRequests === undefined ? base.persistRequests : !!s.persistRequests,
    ignorePaths: Array.isArray(s.ignorePaths) ? s.ignorePaths.map(String).map((x) => x.trim()).filter(Boolean) : base.ignorePaths,
    autoCors: s.autoCors === undefined ? base.autoCors : !!s.autoCors,
    defaultAction: (s.defaultAction ?? base.defaultAction) === 'proxy' ? 'proxy' : 'capture',
    captureResponse: normMock({ ...base.captureResponse, ...(s.captureResponse || {}), template: true }),
    defaultProxy: normProxy({ ...base.defaultProxy, ...(s.defaultProxy || {}) }),
  };
  if (out.defaultProxy.target) new URL(out.defaultProxy.target);
  return out;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

export function summarize(e) {
  return {
    id: e.id, ts: e.ts, method: e.method, url: e.url, path: e.path, ip: e.ip,
    status: e.response?.status ?? null, action: e.action, ruleName: e.rule?.name || null,
    durationMs: e.durationMs, size: e.body?.size || 0, contentType: e.body?.contentType || '',
    error: e.error || null, replayOf: e.replayOf || null,
  };
}

class Store extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
    fs.mkdirSync(config.dataDir, { recursive: true });
    this.files = {
      rules: path.join(config.dataDir, 'rules.json'),
      settings: path.join(config.dataDir, 'settings.json'),
      requests: path.join(config.dataDir, 'requests.jsonl'),
    };
    try { this.settings = normalizeSettings(readJson(this.files.settings, {})); } catch { this.settings = normalizeSettings({}); }
    this.rules = [];
    for (const r of readJson(this.files.rules, [])) {
      try { this.rules.push(normalizeRule(r)); } catch (err) { console.warn('Regra inválida ignorada:', r?.path, err.message); }
    }
    this.requests = [];
    this.fileLines = 0;
    this.loadRequests();
  }

  emitEvent(type, data) { this.emit('event', { type, data }); }

  // ---------- requisições ----------
  loadRequests() {
    if (!this.settings.persistRequests || !fs.existsSync(this.files.requests)) return;
    const lines = fs.readFileSync(this.files.requests, 'utf8').split('\n').filter(Boolean);
    for (const l of lines.slice(-this.settings.maxRequests)) {
      try { this.requests.push(JSON.parse(l)); } catch { /* linha corrompida */ }
    }
    this.compact();
  }

  compact() {
    if (!this.settings.persistRequests) return;
    fs.writeFileSync(this.files.requests, this.requests.map((r) => JSON.stringify(r)).join('\n') + (this.requests.length ? '\n' : ''));
    this.fileLines = this.requests.length;
  }

  addRequest(entry) {
    this.requests.push(entry);
    const over = this.requests.length - this.settings.maxRequests;
    if (over > 0) this.requests.splice(0, over);
    if (this.settings.persistRequests) {
      fs.appendFile(this.files.requests, JSON.stringify(entry) + '\n', () => {});
      if (++this.fileLines > this.settings.maxRequests * 2) this.compact();
    }
    this.emitEvent('request', summarize(entry));
  }

  getRequest(id) { return this.requests.find((r) => r.id === id); }

  listRequests() { return this.requests.map(summarize).reverse(); }

  clearRequests() {
    this.requests = [];
    if (fs.existsSync(this.files.requests)) fs.writeFileSync(this.files.requests, '');
    this.fileLines = 0;
    this.emitEvent('clear', {});
  }

  deleteRequest(id) {
    const i = this.requests.findIndex((r) => r.id === id);
    if (i < 0) return false;
    this.requests.splice(i, 1);
    this.compact();
    this.emitEvent('delete', { id });
    return true;
  }

  // ---------- regras ----------
  saveRules() {
    writeJson(this.files.rules, this.rules);
    this.emitEvent('rules', {});
  }

  findRule(info) {
    for (const rule of this.rules) {
      const params = matchRule(rule, info);
      if (params) return { rule, params };
    }
    return null;
  }

  addRule(input, { atTop = false } = {}) {
    const rule = normalizeRule({ ...input, id: undefined });
    atTop ? this.rules.unshift(rule) : this.rules.push(rule);
    this.saveRules();
    return rule;
  }

  updateRule(id, input) {
    const i = this.rules.findIndex((r) => r.id === id);
    if (i < 0) return null;
    this.rules[i] = normalizeRule({ ...input, id });
    this.saveRules();
    return this.rules[i];
  }

  deleteRule(id) {
    const before = this.rules.length;
    this.rules = this.rules.filter((r) => r.id !== id);
    if (this.rules.length === before) return false;
    this.saveRules();
    return true;
  }

  reorderRules(ids) {
    const byId = new Map(this.rules.map((r) => [r.id, r]));
    const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
    const rest = this.rules.filter((r) => !ids.includes(r.id));
    this.rules = [...ordered, ...rest];
    this.saveRules();
  }

  replaceRules(list, mode = 'replace') {
    const normalized = list.map((r) => normalizeRule({ ...r, id: mode === 'append' ? undefined : r.id }));
    this.rules = mode === 'append' ? [...this.rules, ...normalized] : normalized;
    this.saveRules();
  }

  // ---------- settings ----------
  updateSettings(input) {
    const wasPersist = this.settings.persistRequests;
    this.settings = normalizeSettings(input, this.settings);
    writeJson(this.files.settings, this.settings);
    if (this.requests.length > this.settings.maxRequests) this.requests.splice(0, this.requests.length - this.settings.maxRequests);
    if (this.settings.persistRequests) this.compact();
    else if (wasPersist && fs.existsSync(this.files.requests)) fs.unlinkSync(this.files.requests);
    this.emitEvent('settings', {});
    return this.settings;
  }
}

export const store = new Store();

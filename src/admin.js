import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { config, ROOT } from './config.js';
import { store, DEFAULT_SETTINGS } from './store.js';
import { send } from './proxy.js';
import { bodyBytes, encodeBody, objHeaderPairs, headerGet } from './util.js';

function basicAuth(req, res, next) {
  const [scheme, value] = String(req.headers.authorization || '').split(' ');
  if (scheme === 'Basic' && value) {
    const [u, ...p] = Buffer.from(value, 'base64').toString().split(':');
    const ok = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
    if (ok(u, config.adminUser) && ok(p.join(':'), config.adminPass)) return next();
  }
  res.setHeader('WWW-Authenticate', 'Basic realm="debug-server"');
  res.status(401).send('Autenticação necessária');
}

const wrap = (fn) => (req, res) => {
  try { fn(req, res); } catch (err) { res.status(400).json({ error: err.message }); }
};

const SKIP_MOCK_HEADERS = new Set(['content-length', 'content-encoding', 'transfer-encoding', 'connection', 'keep-alive', 'date']);

export function createAdminRouter() {
  const r = express.Router();
  if (config.adminUser) r.use(basicAuth);

  // garante barra final para que caminhos relativos da UI funcionem
  r.use((req, res, next) => {
    const pathOnly = req.originalUrl.split('?')[0];
    if (req.path === '/' && !pathOnly.endsWith('/')) return res.redirect(301, pathOnly + '/');
    next();
  });
  r.use(express.static(path.join(ROOT, 'public'), { index: 'index.html' }));
  r.use('/api', express.json({ limit: '50mb' }));

  r.get('/api/info', (req, res) => {
    res.json({ port: config.port, adminPort: config.adminPort, adminPrefix: config.adminPrefix, publicUrl: config.publicUrl, defaults: DEFAULT_SETTINGS });
  });

  // ---- eventos em tempo real (SSE) ----
  r.get('/api/events', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    const onEvent = ({ type, data }) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    store.on('event', onEvent);
    req.on('close', () => { clearInterval(ping); store.off('event', onEvent); });
  });

  // ---- requisições ----
  r.get('/api/requests', (req, res) => res.json(store.listRequests()));
  r.delete('/api/requests', (req, res) => { store.clearRequests(); res.json({ ok: true }); });
  r.get('/api/requests/:id', (req, res) => {
    const e = store.getRequest(req.params.id);
    e ? res.json(e) : res.status(404).json({ error: 'não encontrada' });
  });
  r.delete('/api/requests/:id', (req, res) => {
    store.deleteRequest(req.params.id) ? res.json({ ok: true }) : res.status(404).json({ error: 'não encontrada' });
  });

  // reenvia a requisição capturada para uma URL qualquer
  r.post('/api/requests/:id/replay', async (req, res) => {
    const e = store.getRequest(req.params.id);
    if (!e) return res.status(404).json({ error: 'não encontrada' });
    if (e.body?.truncated) return res.status(400).json({ error: 'Corpo armazenado está truncado; aumente maxBodyBytes' });
    const settings = store.settings;
    const t0 = performance.now();
    const entry = {
      id: crypto.randomUUID(), ts: new Date().toISOString(), method: req.body.method || e.method,
      url: e.url, path: e.path, query: e.query, httpVersion: e.httpVersion, ip: 'replay', host: e.host,
      headers: e.headers, body: e.body, action: 'replay', rule: null, replayOf: e.id,
    };
    try {
      const url = new URL(req.body.url);
      const r = await send({
        url, method: entry.method, headers: e.headers, body: bodyBytes(e.body),
        insecure: !!req.body.insecure, timeoutMs: 30000, extraHeaders: req.body.headers || {},
      });
      entry.upstream = {
        url: r.url, method: r.method, headers: r.requestHeaders, durationMs: r.durationMs,
        response: { status: r.status, headers: objHeaderPairs(r.headers), body: encodeBody(r.body, r.headers, settings.maxBodyBytes) },
      };
      entry.response = entry.upstream.response;
    } catch (err) {
      entry.error = err.cause?.message ? `${err.message} (${err.cause.message})` : err.message;
    }
    entry.durationMs = Math.round(performance.now() - t0);
    store.addRequest(entry);
    res.status(entry.error ? 502 : 200).json(entry);
  });

  // cria uma regra mock a partir da resposta registrada (ex.: resposta real vinda do proxy)
  r.post('/api/requests/:id/to-mock', wrap((req, res) => {
    const e = store.getRequest(req.params.id);
    if (!e) return res.status(404).json({ error: 'não encontrada' });
    const resp = e.upstream?.response || e.response;
    if (!resp) return res.status(400).json({ error: 'requisição sem resposta registrada' });
    if (resp.body && resp.body.text === undefined) return res.status(400).json({ error: 'resposta binária não suportada como mock' });
    const headers = {};
    for (const [k, v] of resp.headers) {
      const lk = k.toLowerCase();
      if (SKIP_MOCK_HEADERS.has(lk) || lk.startsWith('access-control-')) continue;
      // headers repetidos (ex.: Set-Cookie) ficam separados por \n e são enviados como múltiplos headers
      headers[k] = headers[k] ? `${headers[k]}\n${v}` : v;
    }
    let body = resp.body?.text ?? '';
    if (resp.body?.json !== undefined && headerGet(resp.headers, 'content-type')?.includes('json')) body = JSON.stringify(resp.body.json, null, 2);
    const rule = store.addRule({
      name: `Mock ${e.method} ${e.path}`,
      method: e.method,
      path: e.path,
      action: 'mock',
      mock: { status: resp.status, headers, body, template: false },
    }, { atTop: true });
    res.json(rule);
  }));

  // ---- regras ----
  r.get('/api/rules', (req, res) => res.json(store.rules));
  r.post('/api/rules', wrap((req, res) => res.json(store.addRule(req.body, { atTop: !!req.query.top }))));
  r.put('/api/rules/:id', wrap((req, res) => {
    const rule = store.updateRule(req.params.id, req.body);
    rule ? res.json(rule) : res.status(404).json({ error: 'não encontrada' });
  }));
  r.delete('/api/rules/:id', (req, res) => {
    store.deleteRule(req.params.id) ? res.json({ ok: true }) : res.status(404).json({ error: 'não encontrada' });
  });
  r.post('/api/rules/reorder', wrap((req, res) => { store.reorderRules(req.body.ids || []); res.json(store.rules); }));
  r.post('/api/rules/import', wrap((req, res) => {
    const list = Array.isArray(req.body) ? req.body : req.body.rules;
    if (!Array.isArray(list)) throw new Error('esperado um array de regras');
    store.replaceRules(list, req.query.mode === 'append' ? 'append' : 'replace');
    res.json(store.rules);
  }));

  // ---- configurações ----
  r.get('/api/settings', (req, res) => res.json(store.settings));
  r.put('/api/settings', wrap((req, res) => res.json(store.updateSettings(req.body))));

  r.use('/api', (req, res) => res.status(404).json({ error: 'rota de API desconhecida' }));
  return r;
}

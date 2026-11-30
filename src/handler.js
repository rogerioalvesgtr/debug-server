import crypto from 'node:crypto';
import { store } from './store.js';
import { render } from './template.js';
import { buildTargetUrl, send } from './proxy.js';
import { encodeBody, rawHeaderPairs, objHeaderPairs, queryObject, looksJson, sleep, HOP_BY_HOP } from './util.js';

function applyCors(req, res) {
  const origin = req.headers.origin;
  res.setHeader('Access-Control-Allow-Origin', origin || '*');
  if (origin) { res.setHeader('Access-Control-Allow-Credentials', 'true'); res.setHeader('Vary', 'Origin'); }
  res.setHeader('Access-Control-Expose-Headers', '*');
}

function safeSetHeader(res, k, v) {
  try { res.setHeader(k, v); } catch { /* nome/valor de header inválido */ }
}

/** Resposta mock/capture (com template opcional) */
async function respondMock(req, res, spec, ctx, entry, settings) {
  if (spec.delayMs) await sleep(spec.delayMs);
  const tpl = spec.template !== false;
  const body = tpl ? render(spec.body, ctx) : spec.body;
  const headers = {};
  for (const [k, v] of Object.entries(spec.headers || {})) headers[k] = tpl ? render(v, ctx) : v;
  if (body && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
    headers['Content-Type'] = looksJson(body) ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8';
  }
  const buf = Buffer.from(body, 'utf8');
  res.status(spec.status);
  if (settings.autoCors) applyCors(req, res);
  for (const [k, v] of Object.entries(headers)) safeSetHeader(res, k, v.includes('\n') ? v.split('\n') : v);
  res.setHeader('Content-Length', buf.length);
  res.end(req.method === 'HEAD' ? undefined : buf);
  entry.response = {
    status: spec.status,
    headers: objHeaderPairs(res.getHeaders()),
    body: encodeBody(buf, headers, settings.maxBodyBytes),
  };
}

/** Repassa para a API real e grava os dois lados */
async function respondProxy(req, res, spec, entry, settings) {
  if (req.bodyTooBig) {
    const err = new Error(`Corpo maior que BODY_LIMIT (${req.bodySize} bytes); não é possível repassar`);
    err.status = 413;
    throw err;
  }
  if (spec.delayMs) await sleep(spec.delayMs);
  const url = buildTargetUrl(spec.target, req.originalUrl, spec.stripPrefix);
  entry.upstream = { url: url.toString(), method: req.method };
  const r = await send({
    url, method: req.method, headers: rawHeaderPairs(req.rawHeaders), body: req.rawBody,
    insecure: spec.insecure, timeoutMs: spec.timeoutMs, extraHeaders: spec.headers,
  });
  entry.upstream = {
    url: r.url,
    method: r.method,
    headers: r.requestHeaders,
    durationMs: r.durationMs,
    response: { status: r.status, headers: objHeaderPairs(r.headers), body: encodeBody(r.body, r.headers, settings.maxBodyBytes) },
  };

  res.status(r.status);
  for (const [k, v] of Object.entries(r.headers)) {
    const lk = k.toLowerCase();
    if (HOP_BY_HOP.has(lk) || lk === 'content-length') continue;
    safeSetHeader(res, k, v);
  }
  if (settings.autoCors) applyCors(req, res);
  if (req.method === 'HEAD') {
    if (r.headers['content-length']) res.setHeader('Content-Length', r.headers['content-length']);
    res.end();
  } else {
    res.setHeader('Content-Length', r.body.length);
    res.end(r.body);
  }
  entry.response = { status: r.status, headers: objHeaderPairs(res.getHeaders()), body: entry.upstream.response.body };
}

export function createCatchAll() {
  return async (req, res) => {
    const t0 = performance.now();
    const settings = store.settings;
    if (settings.ignorePaths.includes(req.path)) { res.status(404).end(); return; }

    const u = new URL(req.originalUrl, 'http://placeholder');
    const body = encodeBody(req.rawBody, req.headers, settings.maxBodyBytes);
    const entry = {
      id: crypto.randomUUID(),
      ts: new Date().toISOString(),
      method: req.method,
      url: req.originalUrl,
      path: u.pathname,
      query: queryObject(u.searchParams),
      httpVersion: req.httpVersion,
      ip: req.ip,
      remotePort: req.socket.remotePort,
      protocol: req.protocol,
      host: req.headers.host || '',
      headers: rawHeaderPairs(req.rawHeaders),
      body,
      bodyTooBig: req.bodyTooBig || undefined,
      action: 'capture',
      rule: null,
    };

    const info = { method: req.method, path: u.pathname, headers: req.headers, query: entry.query, bodyText: body?.text ?? '' };
    const ctx = {
      method: req.method, path: u.pathname, url: req.originalUrl, query: entry.query, headers: req.headers,
      params: {}, body: body?.json ?? body?.form ?? body?.text ?? null, rawBody: body?.text ?? '',
    };

    try {
      const found = store.findRule(info);
      if (found) {
        entry.rule = { id: found.rule.id, name: found.rule.name || `${found.rule.method} ${found.rule.path}` };
        entry.params = found.params;
        ctx.params = found.params;
      }

      if (!found && settings.autoCors && req.method === 'OPTIONS' && req.headers['access-control-request-method']) {
        entry.action = 'cors';
        res.status(204);
        applyCors(req, res);
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || '*');
        res.setHeader('Access-Control-Max-Age', '600');
        res.end();
        entry.response = { status: 204, headers: objHeaderPairs(res.getHeaders()), body: null };
      } else if (found?.rule.action === 'mock') {
        entry.action = 'mock';
        await respondMock(req, res, found.rule.mock, ctx, entry, settings);
      } else if (found?.rule.action === 'proxy') {
        entry.action = 'proxy';
        await respondProxy(req, res, found.rule.proxy, entry, settings);
      } else if (settings.defaultAction === 'proxy' && settings.defaultProxy.target) {
        entry.action = 'proxy';
        await respondProxy(req, res, settings.defaultProxy, entry, settings);
      } else {
        entry.action = 'capture';
        await respondMock(req, res, settings.captureResponse, ctx, entry, settings);
      }
    } catch (err) {
      entry.error = err.cause?.message ? `${err.message} (${err.cause.message})` : err.message;
      const status = err.status || 502;
      if (!res.headersSent) {
        const payload = Buffer.from(JSON.stringify({ error: 'debug_server_error', action: entry.action, message: entry.error }));
        res.status(status).type('application/json').end(payload);
        entry.response = { status, headers: objHeaderPairs(res.getHeaders()), body: encodeBody(payload, { 'content-type': 'application/json' }, settings.maxBodyBytes) };
      } else if (!res.writableEnded) {
        res.end();
      }
    }

    entry.durationMs = Math.round(performance.now() - t0);
    store.addRequest(entry);
  };
}

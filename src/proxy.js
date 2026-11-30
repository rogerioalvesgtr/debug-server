import { request, Agent } from 'undici';
import { HOP_BY_HOP } from './util.js';

const insecureAgent = new Agent({ connect: { rejectUnauthorized: false } });

/** Monta a URL de destino: target + (path original - stripPrefix) + query original */
export function buildTargetUrl(target, originalUrl, stripPrefix) {
  if (!target) throw new Error('Proxy sem URL de destino (target) configurada');
  const base = new URL(target);
  const orig = new URL(originalUrl, 'http://placeholder');
  let p = orig.pathname;
  if (stripPrefix && p.startsWith(stripPrefix)) p = p.slice(stripPrefix.length);
  if (!p.startsWith('/')) p = '/' + p;
  const url = new URL(base);
  url.pathname = base.pathname.replace(/\/+$/, '') + p;
  url.search = [base.search.slice(1), orig.search.slice(1)].filter(Boolean).join('&');
  return url;
}

/**
 * Envia uma requisição crua. headers = [[k, v], ...] (caixa preservada).
 * Corpo da resposta volta em bytes crus (sem descompressão) para repassar intacto.
 */
export async function send({ url, method, headers, body, insecure = false, timeoutMs = 30000, extraHeaders = {} }) {
  const extraLower = new Set(Object.keys(extraHeaders).map((k) => k.toLowerCase()));
  const pairs = headers.filter(([k]) => {
    const lk = k.toLowerCase();
    return !HOP_BY_HOP.has(lk) && lk !== 'host' && lk !== 'content-length' && !extraLower.has(lk);
  });
  for (const [k, v] of Object.entries(extraHeaders)) if (v !== '') pairs.push([k, String(v)]);

  const hasBody = body && body.length > 0 && method !== 'GET' && method !== 'HEAD';
  const t0 = performance.now();
  const res = await request(url, {
    method,
    headers: pairs.flat(),
    body: hasBody ? body : undefined,
    dispatcher: insecure ? insecureAgent : undefined,
    headersTimeout: timeoutMs,
    bodyTimeout: timeoutMs,
  });
  const resBody = Buffer.from(await res.body.arrayBuffer());
  const sentHeaders = [['Host', new URL(url).host], ...pairs];
  if (hasBody) sentHeaders.push(['Content-Length', String(body.length)]);
  return {
    url: String(url),
    method,
    requestHeaders: sentHeaders,
    status: res.statusCode,
    headers: res.headers,
    body: resBody,
    durationMs: Math.round(performance.now() - t0),
  };
}

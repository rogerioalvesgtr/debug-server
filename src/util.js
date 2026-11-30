import zlib from 'node:zlib';

export const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection',
  'te', 'trailer', 'trailers', 'transfer-encoding', 'upgrade', 'expect',
]);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** rawHeaders [k, v, k, v] -> [[k, v], ...] preservando caixa e duplicados */
export function rawHeaderPairs(raw) {
  const out = [];
  for (let i = 0; i < raw.length; i += 2) out.push([raw[i], raw[i + 1]]);
  return out;
}

/** objeto de headers (valores string|array) -> pares */
export function objHeaderPairs(obj) {
  const out = [];
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined) continue;
    if (Array.isArray(v)) v.forEach((x) => out.push([k, String(x)]));
    else out.push([k, String(v)]);
  }
  return out;
}

export function headerGet(pairsOrObj, name) {
  const n = name.toLowerCase();
  if (Array.isArray(pairsOrObj)) {
    const f = pairsOrObj.find(([k]) => k.toLowerCase() === n);
    return f ? f[1] : undefined;
  }
  for (const [k, v] of Object.entries(pairsOrObj || {})) {
    if (k.toLowerCase() === n) return Array.isArray(v) ? v.join(', ') : v;
  }
  return undefined;
}

/** URLSearchParams -> objeto; chaves repetidas viram array */
export function queryObject(sp) {
  const out = {};
  for (const [k, v] of sp) {
    if (k in out) out[k] = [].concat(out[k], v);
    else out[k] = v;
  }
  return out;
}

export function decompress(buf, encoding) {
  const enc = String(encoding || '').toLowerCase().trim();
  if (!enc || enc === 'identity') return { buf, decoded: false };
  try {
    if (enc === 'gzip' || enc === 'x-gzip') return { buf: zlib.gunzipSync(buf), decoded: true };
    if (enc === 'br') return { buf: zlib.brotliDecompressSync(buf), decoded: true };
    if (enc === 'deflate') {
      try { return { buf: zlib.inflateSync(buf), decoded: true }; } catch { return { buf: zlib.inflateRawSync(buf), decoded: true }; }
    }
    if (enc === 'zstd' && zlib.zstdDecompressSync) return { buf: zlib.zstdDecompressSync(buf), decoded: true };
  } catch { /* corpo não decodificável: mostra cru */ }
  return { buf, decoded: false };
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

/**
 * Converte um corpo (Buffer) em algo armazenável/exibível.
 * - text: conteúdo legível (já descomprimido), se for texto
 * - base64: bytes originais (como trafegaram), quando binário/comprimido
 * - json / form: versão parseada quando aplicável
 */
export function encodeBody(buf, headers, maxBytes) {
  if (!buf || !buf.length) return null;
  const contentType = headerGet(headers, 'content-type') || '';
  const contentEncoding = headerGet(headers, 'content-encoding') || '';
  const { buf: plain, decoded } = decompress(buf, contentEncoding);
  const truncated = plain.length > maxBytes;
  const slice = truncated ? plain.subarray(0, maxBytes) : plain;

  let text = null;
  try { text = utf8.decode(slice); } catch {
    if (truncated) { try { text = utf8.decode(slice.subarray(0, Math.max(0, slice.length - 3))); } catch { /* binário */ } }
  }

  const out = { size: buf.length, contentType, contentEncoding: contentEncoding || undefined, decodedSize: decoded ? plain.length : undefined, truncated };
  if (text !== null) out.text = text;
  if (text === null || decoded) {
    out.base64 = (buf.length > maxBytes ? buf.subarray(0, maxBytes) : buf).toString('base64');
  }

  if (text !== null && !truncated) {
    const t = text.trim();
    if (/json/i.test(contentType) || ((t.startsWith('{') || t.startsWith('[')) && !/x-www-form-urlencoded/i.test(contentType))) {
      try { out.json = JSON.parse(t); } catch { /* não é JSON */ }
    } else if (/x-www-form-urlencoded/i.test(contentType)) {
      out.form = queryObject(new URLSearchParams(text));
    }
  }
  return out;
}

/** Bytes originais de um corpo armazenado (para reenvio) */
export function bodyBytes(body) {
  if (!body) return null;
  if (body.base64) return Buffer.from(body.base64, 'base64');
  if (body.text !== undefined) return Buffer.from(body.text, 'utf8');
  return null;
}

export function looksJson(s) {
  const t = String(s).trim();
  if (!(t.startsWith('{') || t.startsWith('['))) return false;
  try { JSON.parse(t); return true; } catch { return false; }
}

/** Middleware: lê o corpo cru sem interpretar/descomprimir (para repassar intacto ao proxy) */
export function rawBody(limit) {
  return (req, res, next) => {
    const chunks = [];
    let size = 0;
    req.bodyTooBig = false;
    req.on('data', (c) => {
      size += c.length;
      if (size <= limit) chunks.push(c);
      else req.bodyTooBig = true;
    });
    req.on('end', () => { req.rawBody = Buffer.concat(chunks); req.bodySize = size; next(); });
    req.on('error', next);
  };
}

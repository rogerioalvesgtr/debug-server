const cache = new Map();
const escapeRe = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

/**
 * Padrões de path suportados:
 *   /api/users/:id      -> parâmetro nomeado (um segmento)
 *   /api/*\/detalhe      -> * = qualquer coisa dentro de um segmento
 *   /api/**             -> ** = qualquer coisa, incluindo "/" (também casa /api)
 *   ^/v[0-9]+/(?<rest>.*)$ -> começando com ^ = regex (grupos nomeados viram params)
 */
export function compilePath(pattern) {
  if (cache.has(pattern)) return cache.get(pattern);
  let compiled;
  if (pattern.startsWith('^')) {
    compiled = { re: new RegExp(pattern), keys: null };
  } else {
    const keys = [];
    const segs = pattern.split('/').filter((s, i) => i === 0 || s !== '');
    let src = '';
    segs.forEach((seg, i) => {
      if (i === 0) return; // segmento vazio antes da primeira "/"
      if (seg === '**') { keys.push('wildcard'); src += '(?:/(.*))?'; return; }
      if (seg.startsWith(':')) {
        const optional = seg.endsWith('?');
        keys.push(seg.slice(1).replace(/\?$/, ''));
        src += optional ? '(?:/([^/]+))?' : '/([^/]+)';
        return;
      }
      src += '/' + seg.split('*').map(escapeRe).join('[^/]*');
    });
    compiled = { re: new RegExp('^' + (src || '/?') + '/?$'), keys };
  }
  cache.set(pattern, compiled);
  return compiled;
}

export function matchPath(pattern, path) {
  const { re, keys } = compilePath(pattern);
  const m = re.exec(path);
  if (!m) return null;
  if (!keys) return { ...(m.groups || {}) };
  const params = {};
  keys.forEach((k, i) => {
    if (m[i + 1] !== undefined) params[k] = decodeSafe(m[i + 1]);
  });
  return params;
}

function decodeSafe(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** info = { method, path, headers (lowercase), query, bodyText } */
export function matchRule(rule, info) {
  if (!rule.enabled) return null;
  if (rule.method !== 'ANY' && rule.method !== info.method) return null;
  let params;
  try { params = matchPath(rule.path, info.path); } catch { return null; }
  if (!params) return null;

  for (const [k, v] of Object.entries(rule.match.headers)) {
    const actual = info.headers[k.toLowerCase()];
    if (actual === undefined) return null;
    if (v !== '' && !String(actual).includes(v)) return null;
  }
  for (const [k, v] of Object.entries(rule.match.query)) {
    const actual = info.query[k];
    if (actual === undefined) return null;
    if (v !== '' && ![].concat(actual).includes(v)) return null;
  }
  if (rule.match.bodyContains && !info.bodyText.includes(rule.match.bodyContains)) return null;
  return params;
}

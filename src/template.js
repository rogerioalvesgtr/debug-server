import crypto from 'node:crypto';

/**
 * Template simples para respostas mock:
 *   {{params.id}} {{query.page}} {{headers.authorization}} {{body.user.name}} {{body.items[0].id}}
 *   {{method}} {{path}} {{url}}
 *   {{uuid}} {{now}} {{timestamp}} {{unix}} {{randomInt 1 100}}
 *   {{json body.user}}  -> JSON.stringify (strings saem com aspas)
 *   {{default query.page 1}} -> valor ou padrão
 * Objetos/arrays são inseridos como JSON.
 */
export function render(tpl, ctx) {
  return String(tpl).replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, expr) => {
    const v = evaluate(expr, ctx);
    if (v === undefined || v === null) return '';
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  });
}

function evaluate(expr, ctx) {
  const [name, ...args] = expr.trim().split(/\s+/);
  switch (name) {
    case 'uuid': return crypto.randomUUID();
    case 'now': return new Date().toISOString();
    case 'timestamp': return Date.now();
    case 'unix': return Math.floor(Date.now() / 1000);
    case 'randomInt': {
      const min = Number(args[0] ?? 0), max = Number(args[1] ?? 100);
      return Math.floor(Math.random() * (max - min + 1)) + min;
    }
    case 'json': return JSON.stringify(get(ctx, args[0] || '') ?? null);
    case 'default': {
      const v = get(ctx, args[0] || '');
      return v === undefined || v === '' ? args.slice(1).join(' ') : v;
    }
    default: return get(ctx, name);
  }
}

function get(obj, path) {
  if (!path) return undefined;
  const parts = path.replace(/\[(\w+)\]/g, '.$1').split('.').filter(Boolean);
  let cur = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined) return undefined;
    cur = Object.prototype.hasOwnProperty.call(cur, p) ? cur[p] : undefined;
  }
  return cur;
}

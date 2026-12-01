import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Carrega <raiz do projeto>/.env (se existir), independente do diretório de onde o processo foi iniciado.
// Variáveis já definidas no ambiente (systemd, docker, pm2...) têm prioridade sobre o arquivo.
const ENV_FILE = process.env.ENV_FILE || path.join(ROOT, '.env');
try {
  process.loadEnvFile(ENV_FILE);
} catch (err) {
  if (err.code !== 'ENOENT') console.warn(`Aviso: falha ao ler ${ENV_FILE}: ${err.message}`);
}

function int(v, def) {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : def;
}

export function parseSize(v, def) {
  if (v === undefined || v === null || v === '') return def;
  const m = String(v).trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(b|kb|k|mb|m|gb|g)?$/);
  if (!m) return def;
  const mult = { b: 1, k: 1024, kb: 1024, m: 1024 ** 2, mb: 1024 ** 2, g: 1024 ** 3, gb: 1024 ** 3 }[m[2] || 'b'];
  return Math.floor(Number(m[1]) * mult);
}

function normPrefix(p) {
  let s = String(p || '/__debug').trim();
  if (!s.startsWith('/')) s = '/' + s;
  return s.replace(/\/+$/, '') || '/__debug';
}

export const config = {
  port: int(process.env.PORT, 3000),
  host: process.env.HOST || '0.0.0.0',
  // Se definido, a interface/admin roda numa porta separada e o prefixo não é reservado na porta principal
  adminPort: process.env.ADMIN_PORT ? int(process.env.ADMIN_PORT, null) : null,
  adminPrefix: normPrefix(process.env.ADMIN_PREFIX),
  adminUser: process.env.ADMIN_USER || '',
  adminPass: process.env.ADMIN_PASS || '',
  dataDir: path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data')),
  bodyLimit: parseSize(process.env.BODY_LIMIT, 10 * 1024 * 1024),
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/+$/, ''),
};

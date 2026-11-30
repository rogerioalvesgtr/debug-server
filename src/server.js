import express from 'express';
import { config } from './config.js';
import { store } from './store.js';
import { createAdminRouter } from './admin.js';
import { createCatchAll } from './handler.js';
import { rawBody } from './util.js';

function baseApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.set('trust proxy', true);
  return app;
}

const admin = createAdminRouter();
const app = baseApp();

if (!config.adminPort) app.use(config.adminPrefix, admin);
app.use(rawBody(config.bodyLimit));
app.use(createCatchAll());

app.listen(config.port, config.host, () => {
  const base = config.publicUrl || `http://localhost:${config.port}`;
  console.log(`\n  Debug server ouvindo em ${config.host}:${config.port}`);
  console.log(`  Endpoint de captura/mock/proxy: ${base}/  (qualquer método/caminho)`);
  if (!config.adminPort) console.log(`  Interface:                       ${base}${config.adminPrefix}/`);
  console.log(`  Regras: ${store.rules.length} | Modo padrão: ${store.settings.defaultAction} | Dados: ${config.dataDir}`);
  if (!config.adminUser) console.log('  ⚠  Interface sem senha (defina ADMIN_USER/ADMIN_PASS se exposto publicamente)');
});

if (config.adminPort) {
  const adminApp = baseApp();
  adminApp.use(config.adminPrefix, admin);
  adminApp.get('/', (req, res) => res.redirect(config.adminPrefix + '/'));
  adminApp.listen(config.adminPort, config.host, () => {
    console.log(`  Interface: http://localhost:${config.adminPort}${config.adminPrefix}/\n`);
  });
}

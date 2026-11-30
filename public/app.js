'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const METHODS = ['ANY', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

const state = {
  info: null, baseUrl: '', settings: null,
  requests: [], selectedId: null, current: null, filter: '', paused: false, pending: [],
  rules: [], selectedRuleId: null, draftRule: null,
};

// ---------------------------------------------------------------- utilidades
async function api(path, { method = 'GET', body, query } = {}) {
  const res = await fetch('api/' + path + (query ? '?' + new URLSearchParams(query) : ''), {
    method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok && !(data && data.id)) throw new Error(data?.error || `${res.status} ${res.statusText}`);
  return data;
}

let toastTimer;
function toast(msg, isErr = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), isErr ? 6000 : 2500);
}

async function copy(text, label = 'Copiado') {
  try { await navigator.clipboard.writeText(text); toast(label); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove(); toast(label);
  }
}

function highlightJson(str) {
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
  let out = '', last = 0, m;
  while ((m = re.exec(str))) {
    out += esc(str.slice(last, m.index));
    if (m[1]) out += `<span class="${m[2] ? 'j-k' : 'j-s'}">${esc(m[1])}</span>${m[2] ? esc(m[2]) : ''}`;
    else if (m[3]) out += `<span class="j-b">${m[3]}</span>`;
    else out += `<span class="j-n">${m[4]}</span>`;
    last = re.lastIndex;
  }
  return out + esc(str.slice(last));
}

const fmtTime = (iso) => new Date(iso).toLocaleTimeString('pt-BR', { hour12: false }) + '.' + String(new Date(iso).getMilliseconds()).padStart(3, '0');
const fmtDate = (iso) => new Date(iso).toLocaleString('pt-BR', { hour12: false });
function fmtSize(n) {
  if (!n) return '0 B';
  if (n < 1024) return n + ' B';
  if (n < 1024 ** 2) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 ** 2).toFixed(2) + ' MB';
}
const statusClass = (s) => (s ? 's' + String(s)[0] : 'serr');

/** objeto -> linhas "Chave: valor" */
const kvToText = (obj, sep = ': ') => Object.entries(obj || {}).flatMap(([k, v]) => String(v).split('\n').map((x) => k + sep + x)).join('\n');
/** linhas "Chave: valor" -> objeto */
function textToKv(text, sep = ':') {
  const out = {};
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    const i = line.indexOf(sep);
    const k = (i < 0 ? line : line.slice(0, i)).trim();
    const v = i < 0 ? '' : line.slice(i + 1).trim();
    out[k] = k in out ? out[k] + '\n' + v : v; // chave repetida (ex.: Set-Cookie) vira múltiplos headers
  }
  return out;
}

function kvTable(pairs) {
  if (!pairs || !pairs.length) return '<div class="muted">(nenhum)</div>';
  return `<table class="kv">${pairs.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>`;
}

function queryPairs(q) {
  const out = [];
  for (const [k, v] of Object.entries(q || {})) [].concat(v).forEach((x) => out.push([k, x]));
  return out;
}

let bodySeq = 0;
const bodyStore = new Map();
function bodyView(body) {
  if (!body) return '<div class="muted">(sem corpo)</div>';
  const id = 'b' + (++bodySeq);
  bodyStore.set(id, body);
  const meta = [
    body.contentType && `<span>${esc(body.contentType)}</span>`,
    `<span>${fmtSize(body.size)}</span>`,
    body.contentEncoding && `<span>encoding: ${esc(body.contentEncoding)}${body.decodedSize ? ` → ${fmtSize(body.decodedSize)}` : ''}</span>`,
    body.truncated && '<span class="s4">truncado</span>',
  ].filter(Boolean).join('');

  let view;
  if (body.json !== undefined) view = `<pre class="code">${highlightJson(JSON.stringify(body.json, null, 2))}</pre>`;
  else if (body.form) view = kvTable(queryPairs(body.form)) + `<details class="sub"><summary>Bruto</summary><pre class="code">${esc(body.text)}</pre></details>`;
  else if (body.text !== undefined) view = `<pre class="code">${esc(body.text)}</pre>`;
  else view = `<div class="muted">Conteúdo binário (${fmtSize(body.size)}).</div>`;

  const raw = body.text !== undefined && body.json !== undefined ? `<button data-body-act="raw" data-body="${id}">Bruto</button>` : '';
  return `<div class="body-meta">${meta}<span class="right">${raw}
    <button data-body-act="copy" data-body="${id}">Copiar</button>
    <button data-body-act="download" data-body="${id}">Baixar</button></span></div><div data-body-view="${id}">${view}</div>`;
}

document.addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-body-act]');
  if (!btn) return;
  const body = bodyStore.get(btn.dataset.body);
  if (!body) return;
  const act = btn.dataset.bodyAct;
  if (act === 'copy') copy(body.json !== undefined ? JSON.stringify(body.json, null, 2) : body.text ?? body.base64 ?? '');
  if (act === 'raw') {
    const v = $(`[data-body-view="${btn.dataset.body}"]`);
    const showingRaw = btn.textContent === 'Formatado';
    v.innerHTML = showingRaw ? `<pre class="code">${highlightJson(JSON.stringify(body.json, null, 2))}</pre>` : `<pre class="code">${esc(body.text)}</pre>`;
    btn.textContent = showingRaw ? 'Bruto' : 'Formatado';
  }
  if (act === 'download') {
    const bytes = body.base64 && body.text === undefined ? Uint8Array.from(atob(body.base64), (c) => c.charCodeAt(0)) : body.text;
    const blob = new Blob([bytes], { type: body.contentType || 'application/octet-stream' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'body' + (body.json !== undefined ? '.json' : body.text !== undefined ? '.txt' : '.bin');
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
});

// ---------------------------------------------------------------- abas
function showTab(name) {
  if (!['requests', 'rules', 'settings'].includes(name)) name = 'requests';
  $$('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab').forEach((t) => t.classList.toggle('hidden', t.id !== 'tab-' + name));
  if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
  if (name === 'settings') renderSettings();
}
$$('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

// ---------------------------------------------------------------- requisições
function matchesFilter(r) {
  if (!state.filter) return true;
  const hay = `${r.method} ${r.url} ${r.status ?? ''} ${r.action} ${r.ruleName ?? ''} ${r.ip ?? ''} ${r.contentType}`.toLowerCase();
  return state.filter.toLowerCase().split(/\s+/).every((t) => hay.includes(t));
}

function renderReqList() {
  $('#reqCount').textContent = state.requests.length;
  const items = state.requests.filter(matchesFilter);
  $('#reqList').innerHTML = items.map((r) => `
    <li data-id="${esc(r.id)}" class="${r.id === state.selectedId ? 'sel' : ''}">
      <span class="m m-${esc(r.method)}">${esc(r.method)}</span>
      <span class="path" title="${esc(r.url)}">${esc(r.url)}</span>
      <span class="st ${statusClass(r.status)}">${r.status ?? 'ERR'}</span>
      <span class="sub"><span>${fmtTime(r.ts)}</span><span class="act act-${esc(r.action)}">${esc(r.action)}</span>${r.ruleName ? `<span>${esc(r.ruleName)}</span>` : ''}<span>${r.durationMs ?? '-'} ms</span>${r.size ? `<span>${fmtSize(r.size)}</span>` : ''}</span>
    </li>`).join('') || `<li class="muted" style="display:block;cursor:default">${state.requests.length ? 'Nada corresponde ao filtro.' : 'Aguardando requisições…'}</li>`;
  const pb = $('#pendingBar');
  pb.classList.toggle('hidden', !state.pending.length);
  pb.textContent = `${state.pending.length} nova(s) requisição(ões) — clique para mostrar`;
}

$('#reqList').addEventListener('click', (ev) => {
  const li = ev.target.closest('li[data-id]');
  if (li) selectRequest(li.dataset.id);
});

document.addEventListener('keydown', (ev) => {
  if ($('#tab-requests').classList.contains('hidden') || ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
  if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp' && ev.key !== 'j' && ev.key !== 'k') return;
  const items = state.requests.filter(matchesFilter);
  const i = items.findIndex((r) => r.id === state.selectedId);
  const next = items[(ev.key === 'ArrowDown' || ev.key === 'j') ? Math.min(items.length - 1, i + 1) : Math.max(0, i - 1)];
  if (next) { ev.preventDefault(); selectRequest(next.id); $(`#reqList li[data-id="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: 'nearest' }); }
});

async function selectRequest(id) {
  state.selectedId = id;
  $$('#reqList li').forEach((li) => li.classList.toggle('sel', li.dataset.id === id));
  try {
    state.current = await api('requests/' + encodeURIComponent(id));
    renderReqDetail();
  } catch (err) { toast(err.message, true); }
}

function fullUrl(e) {
  const proto = state.baseUrl.startsWith('https') ? 'https' : (e.protocol || 'http');
  return `${proto}://${e.host || location.host}${e.url}`;
}

function shq(s) { return "'" + String(s).replace(/'/g, `'\\''`) + "'"; }
function toCurl(e) {
  const parts = [`curl -X ${e.method} ${shq(fullUrl(e))}`];
  for (const [k, v] of e.headers) {
    if (['host', 'content-length', 'connection'].includes(k.toLowerCase())) continue;
    parts.push(`-H ${shq(`${k}: ${v}`)}`);
  }
  if (e.body) {
    if (e.body.text !== undefined && !e.body.contentEncoding) parts.push(`--data-binary ${shq(e.body.text)}`);
    else parts.push(`--data-binary @body.bin  # corpo binário/comprimido: baixe pelo botão "Baixar"`);
  }
  return parts.join(' \\\n  ');
}

function section(title, inner, right = '') {
  return `<div class="section"><h3>${title}${right ? `<span class="right">${right}</span>` : ''}</h3><div class="content">${inner}</div></div>`;
}

function requestBlock(headers, query, body, open = true) {
  return `
    <details class="sub" ${open ? 'open' : ''}><summary>Headers (${headers?.length || 0})</summary>${kvTable(headers)}</details>
    ${query && Object.keys(query).length ? `<details class="sub" open><summary>Query (${queryPairs(query).length})</summary>${kvTable(queryPairs(query))}</details>` : ''}
    <details class="sub" open><summary>Corpo</summary>${bodyView(body)}</details>`;
}

function responseBlock(resp) {
  if (!resp) return '<div class="muted">(sem resposta)</div>';
  return `<div class="req-head"><span class="st ${statusClass(resp.status)}" style="font-size:15px">${resp.status}</span></div>
    <details class="sub" open><summary>Headers (${resp.headers?.length || 0})</summary>${kvTable(resp.headers)}</details>
    <details class="sub" open><summary>Corpo</summary>${bodyView(resp.body)}</details>`;
}

function renderReqDetail() {
  const e = state.current;
  bodyStore.clear();
  if (!e) { renderEmptyHelp(); return; }
  const actionLabel = { capture: 'Capturado (resposta padrão)', mock: 'Mock', proxy: 'Proxy', replay: 'Reenvio', cors: 'Preflight CORS automático' }[e.action] || e.action;
  const received = section(e.action === 'replay' ? 'Requisição reenviada' : '① Requisição recebida (cliente → debug server)',
    `<div class="meta"><span>De <b>${esc(e.ip)}${e.remotePort ? ':' + e.remotePort : ''}</b></span><span>HTTP/<b>${esc(e.httpVersion)}</b></span><span>Path <b>${esc(e.path)}</b></span>
     ${e.params && Object.keys(e.params).length ? `<span>Params <b>${esc(JSON.stringify(e.params))}</b></span>` : ''}</div>` +
    requestBlock(e.headers, e.query, e.body));

  let flow;
  if (e.upstream) {
    const up = e.upstream;
    flow = received +
      section('② Requisição enviada ao destino (debug server → API)', `<div class="meta"><span><b class="m m-${esc(up.method)}">${esc(up.method)}</b> <b>${esc(up.url)}</b></span>${up.durationMs != null ? `<span>Tempo destino <b>${up.durationMs} ms</b></span>` : ''}</div>` +
        `<details class="sub"><summary>Headers enviados (${up.headers?.length || 0})</summary>${kvTable(up.headers)}</details><div class="help">Corpo repassado sem alterações.</div>`) +
      `<div class="flow">` +
      section('③ Resposta do destino (API → debug server)', responseBlock(up.response)) +
      section('④ Resposta entregue ao cliente', e.action === 'replay' ? '<div class="muted">Reenvio manual — sem cliente.</div>' : responseBlock(e.response)) +
      `</div>`;
  } else {
    flow = `<div class="flow">${received}${section('② Resposta enviada ao cliente', responseBlock(e.response))}</div>`;
  }

  const canMock = !!(e.upstream?.response || e.response);
  $('#reqDetail').innerHTML = `
    <div class="req-head">
      <span class="m m-${esc(e.method)}" style="font-size:15px">${esc(e.method)}</span>
      <span class="url">${esc(e.url)}</span>
      <span class="st ${statusClass(e.response?.status)}" style="font-size:15px">${e.response?.status ?? 'ERR'}</span>
      <span class="act act-${esc(e.action)}">${esc(actionLabel)}</span>
    </div>
    <div class="meta">
      <span><b>${fmtDate(e.ts)}</b></span><span>Duração <b>${e.durationMs ?? '-'} ms</b></span>
      ${e.rule ? `<span>Regra <b><a href="#rules" data-goto-rule="${esc(e.rule.id)}" style="color:var(--accent)">${esc(e.rule.name)}</a></b></span>` : '<span>Sem regra (ação padrão)</span>'}
      ${e.replayOf ? `<span>Reenvio de <a href="#" data-goto-req="${esc(e.replayOf)}" style="color:var(--accent)">requisição original</a></span>` : ''}
      <span class="muted">id ${esc(e.id)}</span>
    </div>
    ${e.error ? `<div class="error-box">Erro: ${esc(e.error)}</div>` : ''}
    ${e.bodyTooBig ? '<div class="error-box">Corpo excedeu BODY_LIMIT e foi cortado.</div>' : ''}
    <div class="actions">
      <button data-act="curl">Copiar cURL</button>
      <button data-act="json">Copiar JSON</button>
      <button data-act="replay">Reenviar…</button>
      ${canMock ? `<button data-act="mock" title="Cria uma regra mock (no topo) que devolve exatamente esta resposta">Criar mock com esta resposta</button>` : ''}
      <button data-act="rule">Nova regra p/ este endpoint</button>
      <button data-act="delete" class="danger">Excluir</button>
    </div>
    ${flow}`;
}

$('#reqDetail').addEventListener('click', async (ev) => {
  const gr = ev.target.closest('[data-goto-rule]');
  if (gr) { ev.preventDefault(); showTab('rules'); selectRule(gr.dataset.gotoRule); return; }
  const gq = ev.target.closest('[data-goto-req]');
  if (gq) { ev.preventDefault(); selectRequest(gq.dataset.gotoReq); return; }
  const btn = ev.target.closest('[data-act]');
  const e = state.current;
  if (!btn || !e) return;
  try {
    switch (btn.dataset.act) {
      case 'curl': copy(toCurl(e), 'cURL copiado'); break;
      case 'json': copy(JSON.stringify(e, null, 2), 'JSON copiado'); break;
      case 'replay': {
        const def = e.upstream?.url || localStorage.getItem('replayBase') && localStorage.getItem('replayBase').replace(/\/+$/, '') + e.url || fullUrl(e);
        const url = prompt('Reenviar esta requisição (mesmo método, headers e corpo) para a URL:', def);
        if (!url) return;
        try { const u = new URL(url); localStorage.setItem('replayBase', u.origin); } catch { /* inválida */ }
        const res = await api(`requests/${encodeURIComponent(e.id)}/replay`, { method: 'POST', body: { url } });
        if (res.error) toast('Reenvio falhou: ' + res.error, true); else toast(`Reenviado → ${res.response.status}`);
        selectRequest(res.id);
        break;
      }
      case 'mock': {
        const rule = await api(`requests/${encodeURIComponent(e.id)}/to-mock`, { method: 'POST' });
        toast('Regra mock criada no topo da lista');
        await loadRules();
        showTab('rules'); selectRule(rule.id);
        break;
      }
      case 'rule':
        showTab('rules');
        openRuleEditor({ name: '', enabled: true, method: e.method, path: e.path, action: 'mock', match: { headers: {}, query: {}, bodyContains: '' },
          mock: { status: 200, headers: { 'Content-Type': 'application/json' }, body: '{\n  "ok": true\n}', template: true, delayMs: 0 },
          proxy: { target: '', stripPrefix: '', insecure: false, timeoutMs: 30000, headers: {}, delayMs: 0 } }, true);
        break;
      case 'delete':
        await api('requests/' + encodeURIComponent(e.id), { method: 'DELETE' });
        break;
    }
  } catch (err) { toast(err.message, true); }
});

function renderEmptyHelp() {
  const b = state.baseUrl || location.origin;
  $('#reqDetail').innerHTML = `<div class="empty">
    <h2>Nenhuma requisição selecionada</h2>
    <p>Aponte qualquer cliente/webhook para <code>${esc(b)}/qualquer/caminho</code>. Todo método, header, query e corpo é registrado aqui em tempo real.</p>
    <pre>curl -X POST ${esc(b)}/webhook/teste?origem=cli \\
  -H 'Content-Type: application/json' \\
  -H 'X-Signature: abc123' \\
  -d '{"evento":"pedido.criado","id":42}'</pre>
    <p><b>Mock:</b> em <a href="#rules" style="color:var(--accent)">Regras</a>, crie respostas falsas por método + caminho (com <code>{{params.id}}</code>, <code>{{body.campo}}</code>, <code>{{uuid}}</code>…).<br>
    <b>Proxy:</b> crie uma regra do tipo proxy (ou defina o proxy padrão em Configurações) para repassar à API real e ver entrada e saída dos dois lados.<br>
    <b>Gravar e simular:</b> em uma requisição de proxy, clique em “Criar mock com esta resposta” para reproduzir a API real offline.</p>
  </div>`;
}

$('#filter').addEventListener('input', (ev) => { state.filter = ev.target.value.trim(); renderReqList(); });
$('#pauseBtn').addEventListener('click', () => {
  state.paused = !state.paused;
  $('#pauseBtn').textContent = state.paused ? '▶' : '⏸';
  $('#pauseBtn').title = state.paused ? 'Retomar atualização ao vivo' : 'Pausar atualização ao vivo';
  if (!state.paused) flushPending();
});
$('#pendingBar').addEventListener('click', () => flushPending());
function flushPending() {
  state.requests = [...state.pending.reverse(), ...state.requests];
  state.pending = [];
  trimRequests(); renderReqList();
}
function trimRequests() {
  const max = state.settings?.maxRequests || 500;
  if (state.requests.length > max) state.requests.length = max;
}
$('#clearBtn').addEventListener('click', async () => {
  if (!confirm('Apagar todas as requisições registradas?')) return;
  try { await api('requests', { method: 'DELETE' }); } catch (err) { toast(err.message, true); }
});

// ---------------------------------------------------------------- regras
async function loadRules() {
  state.rules = await api('rules');
  renderRuleList();
}

function renderRuleList() {
  $('#ruleCount').textContent = state.rules.length;
  $('#ruleList').innerHTML = state.rules.map((r, i) => `
    <li data-id="${esc(r.id)}" class="${r.id === state.selectedRuleId ? 'sel' : ''} ${r.enabled ? '' : 'disabled'}">
      <span class="m m-${esc(r.method)}">${esc(r.method)}</span>
      <span class="path" title="${esc(r.path)}">${esc(r.path)}</span>
      <span class="rule-tools">
        <button data-rule-act="toggle" title="${r.enabled ? 'Desativar' : 'Ativar'}">${r.enabled ? '●' : '○'}</button>
        <button data-rule-act="up" title="Subir" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button data-rule-act="down" title="Descer" ${i === state.rules.length - 1 ? 'disabled' : ''}>↓</button>
      </span>
      <span class="sub"><span class="act act-${r.action}">${r.action}</span>
        ${r.action === 'mock' ? `<span class="st ${statusClass(r.mock.status)}">${r.mock.status}</span>` : `<span>→ ${esc(r.proxy.target || '(sem destino)')}</span>`}
        ${r.name ? `<span>${esc(r.name)}</span>` : ''}</span>
    </li>`).join('') || '<li class="muted" style="display:block;cursor:default">Nenhuma regra. Tudo cai na ação padrão.</li>';
}

$('#ruleList').addEventListener('click', async (ev) => {
  const li = ev.target.closest('li[data-id]');
  if (!li) return;
  const id = li.dataset.id;
  const act = ev.target.closest('[data-rule-act]')?.dataset.ruleAct;
  if (!act) return selectRule(id);
  const i = state.rules.findIndex((r) => r.id === id);
  try {
    if (act === 'toggle') {
      const r = state.rules[i];
      await api('rules/' + encodeURIComponent(id), { method: 'PUT', body: { ...r, enabled: !r.enabled } });
    } else {
      const ids = state.rules.map((r) => r.id);
      const j = act === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= ids.length) return;
      [ids[i], ids[j]] = [ids[j], ids[i]];
      await api('rules/reorder', { method: 'POST', body: { ids } });
    }
    await loadRules();
    if (state.selectedRuleId === id && !state.draftRule) selectRule(id);
  } catch (err) { toast(err.message, true); }
});

function selectRule(id) {
  const r = state.rules.find((x) => x.id === id);
  if (!r) return;
  openRuleEditor(r, false);
}

function openRuleEditor(rule, isNew) {
  state.selectedRuleId = isNew ? null : rule.id;
  state.draftRule = isNew ? rule : null;
  renderRuleList();
  const m = rule.mock, p = rule.proxy;
  const sample = state.baseUrl + (rule.path.startsWith('^') ? '' : rule.path.replace(/\/\*\*$/, '/…'));
  $('#ruleEditor').innerHTML = `
  <form class="form" id="ruleForm" autocomplete="off">
    <h2>${isNew ? 'Nova regra' : 'Editar regra'}</h2>
    <fieldset><legend>Quando</legend>
      <div class="row"><label class="f">Nome (opcional)<input name="name" value="${esc(rule.name)}" placeholder="Ex.: Consulta de CPF"></label>
        <label class="chk"><input type="checkbox" name="enabled" ${rule.enabled ? 'checked' : ''}> Ativa</label></div>
      <div class="row path-row">
        <label class="f">Método<select name="method">${METHODS.map((x) => `<option ${x === rule.method ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
        <label class="f">Caminho<input name="path" value="${esc(rule.path)}" required placeholder="/api/users/:id"></label>
      </div>
      <div class="help"><code>:id</code> parâmetro &nbsp; <code>*</code> qualquer coisa num segmento &nbsp; <code>**</code> qualquer coisa (inclui /) &nbsp; começando com <code>^</code> = regex (grupos nomeados viram params). Ex.: <code>${esc(sample)}</code></div>
      <details class="sub" ${Object.keys(rule.match.headers).length || Object.keys(rule.match.query).length || rule.match.bodyContains ? 'open' : ''}>
        <summary>Condições extras (opcional)</summary>
        <div class="row">
          <label class="f">Headers obrigatórios (Nome: contém)<textarea name="matchHeaders" placeholder="Authorization: Bearer\nX-Tenant: acme">${esc(kvToText(rule.match.headers))}</textarea></label>
          <label class="f">Query obrigatória (chave=valor)<textarea name="matchQuery" placeholder="tipo=pf">${esc(kvToText(rule.match.query, '='))}</textarea></label>
        </div>
        <label class="f">Corpo contém<input name="bodyContains" value="${esc(rule.match.bodyContains)}" placeholder='"evento":"pagamento"'></label>
        <div class="help">Valor vazio = só exige que o header/query exista.</div>
      </details>
    </fieldset>

    <fieldset><legend>Então</legend>
      <div class="radios">
        <label class="chk"><input type="radio" name="action" value="mock" ${rule.action === 'mock' ? 'checked' : ''}> Responder com mock</label>
        <label class="chk"><input type="radio" name="action" value="proxy" ${rule.action === 'proxy' ? 'checked' : ''}> Repassar (proxy) para API real</label>
      </div>

      <div data-for="mock" class="${rule.action === 'mock' ? '' : 'hidden'}" style="display:grid;gap:10px">
        <div class="row">
          <label class="f">Status<input name="mockStatus" type="number" min="100" max="599" value="${m.status}"></label>
          <label class="f">Atraso (ms)<input name="mockDelay" type="number" min="0" value="${m.delayMs}"></label>
          <label class="chk"><input type="checkbox" name="mockTemplate" ${m.template ? 'checked' : ''}> Usar templates {{ }}</label>
        </div>
        <label class="f">Headers da resposta (Nome: valor)<textarea name="mockHeaders" rows="3">${esc(kvToText(m.headers))}</textarea></label>
        <label class="f"><span style="display:flex;gap:8px;align-items:center">Corpo da resposta <button type="button" id="fmtJson" style="padding:0 8px;font-size:12px">Formatar JSON</button></span>
          <textarea name="mockBody" rows="14" spellcheck="false">${esc(m.body)}</textarea></label>
        <div class="help">Templates: <code>{{params.id}}</code> <code>{{query.page}}</code> <code>{{headers.authorization}}</code> <code>{{body.cliente.nome}}</code> <code>{{body.itens[0].id}}</code>
          <code>{{json body.cliente}}</code> <code>{{default query.page 1}}</code> <code>{{method}}</code> <code>{{path}}</code> <code>{{uuid}}</code> <code>{{now}}</code> <code>{{timestamp}}</code> <code>{{unix}}</code> <code>{{randomInt 1 100}}</code>.
          Também valem nos headers.</div>
      </div>

      <div data-for="proxy" class="${rule.action === 'proxy' ? '' : 'hidden'}" style="display:grid;gap:10px">
        <label class="f">URL de destino (base)<input name="proxyTarget" value="${esc(p.target)}" placeholder="https://api.exemplo.com"></label>
        <div class="row">
          <label class="f">Remover prefixo do caminho<input name="proxyStrip" value="${esc(p.stripPrefix)}" placeholder="/api-x"></label>
          <label class="f">Timeout (ms)<input name="proxyTimeout" type="number" min="100" value="${p.timeoutMs}"></label>
          <label class="f">Atraso extra (ms)<input name="proxyDelay" type="number" min="0" value="${p.delayMs}"></label>
          <label class="chk"><input type="checkbox" name="proxyInsecure" ${p.insecure ? 'checked' : ''}> Ignorar erro de certificado TLS</label>
        </div>
        <label class="f">Headers adicionais/sobrescritos no destino (Nome: valor)<textarea name="proxyHeaders" rows="3" placeholder="Authorization: Bearer token-real">${esc(kvToText(p.headers))}</textarea></label>
        <div class="help">Ex.: destino <code>https://api.x.com/v2</code> + remover <code>/x</code>: <code>/x/clientes?id=1</code> → <code>https://api.x.com/v2/clientes?id=1</code>. Método, headers e corpo seguem iguais (exceto Host).</div>
      </div>
    </fieldset>

    <div class="buttons">
      <button type="submit" class="primary">${isNew ? 'Criar regra' : 'Salvar'}</button>
      ${isNew ? '' : '<button type="button" data-form-act="duplicate">Duplicar</button><button type="button" data-form-act="delete" class="danger">Excluir</button>'}
      ${isNew ? '<label class="chk" style="margin-left:8px"><input type="checkbox" name="atTop" checked> Inserir no topo</label>' : ''}
    </div>
  </form>`;

  const form = $('#ruleForm');
  form.addEventListener('change', (ev) => {
    if (ev.target.name === 'action') {
      $$('[data-for]', form).forEach((d) => d.classList.toggle('hidden', d.dataset.for !== ev.target.value));
    }
  });
  $('#fmtJson', form).addEventListener('click', () => {
    const ta = form.elements.mockBody;
    try { ta.value = JSON.stringify(JSON.parse(ta.value), null, 2); } catch (err) { toast('JSON inválido: ' + err.message, true); }
  });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const data = readRuleForm(form);
    try {
      const saved = isNew
        ? await api('rules', { method: 'POST', body: data, query: form.elements.atTop?.checked ? { top: 1 } : undefined })
        : await api('rules/' + encodeURIComponent(rule.id), { method: 'PUT', body: data });
      toast(isNew ? 'Regra criada' : 'Regra salva');
      await loadRules();
      selectRule(saved.id);
    } catch (err) { toast(err.message, true); }
  });
  form.addEventListener('click', async (ev) => {
    const act = ev.target.closest('[data-form-act]')?.dataset.formAct;
    if (!act) return;
    if (act === 'duplicate') openRuleEditor({ ...readRuleForm(form), name: (rule.name || '') + ' (cópia)' }, true);
    if (act === 'delete') {
      if (!confirm('Excluir esta regra?')) return;
      try {
        await api('rules/' + encodeURIComponent(rule.id), { method: 'DELETE' });
        state.selectedRuleId = null;
        $('#ruleEditor').innerHTML = '<div class="empty">Regra excluída.</div>';
        await loadRules();
      } catch (err) { toast(err.message, true); }
    }
  });
}

function readRuleForm(form) {
  const f = form.elements;
  return {
    name: f.name.value, enabled: f.enabled.checked, method: f.method.value, path: f.path.value,
    action: form.querySelector('input[name=action]:checked').value,
    match: { headers: textToKv(f.matchHeaders.value), query: textToKv(f.matchQuery.value, '='), bodyContains: f.bodyContains.value },
    mock: { status: Number(f.mockStatus.value), delayMs: Number(f.mockDelay.value), template: f.mockTemplate.checked, headers: textToKv(f.mockHeaders.value), body: f.mockBody.value },
    proxy: { target: f.proxyTarget.value, stripPrefix: f.proxyStrip.value, timeoutMs: Number(f.proxyTimeout.value), delayMs: Number(f.proxyDelay.value), insecure: f.proxyInsecure.checked, headers: textToKv(f.proxyHeaders.value) },
  };
}

$('#newRuleBtn').addEventListener('click', () => openRuleEditor({
  name: '', enabled: true, method: 'GET', path: '/api/exemplo/:id', action: 'mock',
  match: { headers: {}, query: {}, bodyContains: '' },
  mock: { status: 200, headers: { 'Content-Type': 'application/json' }, body: '{\n  "id": "{{params.id}}",\n  "geradoEm": "{{now}}"\n}', template: true, delayMs: 0 },
  proxy: { target: '', stripPrefix: '', insecure: false, timeoutMs: 30000, headers: {}, delayMs: 0 },
}, true));

$('#exportRulesBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(state.rules, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'debug-server-regras.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('#importRules').addEventListener('change', async (ev) => {
  const file = ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  try {
    const list = JSON.parse(await file.text());
    const append = confirm(`Importar ${Array.isArray(list) ? list.length : '?'} regra(s).\n\nOK = adicionar às existentes\nCancelar = substituir todas`);
    await api('rules/import', { method: 'POST', body: list, query: { mode: append ? 'append' : 'replace' } });
    await loadRules();
    toast('Regras importadas');
  } catch (err) { toast('Falha ao importar: ' + err.message, true); }
});

// ---------------------------------------------------------------- configurações
function renderSettings() {
  const s = state.settings;
  if (!s) return;
  const c = s.captureResponse, p = s.defaultProxy;
  $('#settingsPane').innerHTML = `
  <form class="form" id="settingsForm" autocomplete="off">
    <h2>Configurações</h2>
    <fieldset><legend>Quando nenhuma regra casar</legend>
      <div class="radios">
        <label class="chk"><input type="radio" name="defaultAction" value="capture" ${s.defaultAction === 'capture' ? 'checked' : ''}> Só capturar (responder com a resposta padrão abaixo)</label>
        <label class="chk"><input type="radio" name="defaultAction" value="proxy" ${s.defaultAction === 'proxy' ? 'checked' : ''}> Repassar para o proxy padrão</label>
      </div>
    </fieldset>
    <fieldset><legend>Resposta padrão da captura</legend>
      <div class="row">
        <label class="f">Status<input name="capStatus" type="number" min="100" max="599" value="${c.status}"></label>
        <label class="f">Atraso (ms)<input name="capDelay" type="number" min="0" value="${c.delayMs}"></label>
      </div>
      <label class="f">Headers (Nome: valor)<textarea name="capHeaders" rows="2">${esc(kvToText(c.headers))}</textarea></label>
      <label class="f">Corpo (aceita templates {{ }})<textarea name="capBody" rows="5">${esc(c.body)}</textarea></label>
    </fieldset>
    <fieldset><legend>Proxy padrão</legend>
      <label class="f">URL de destino<input name="pxTarget" value="${esc(p.target)}" placeholder="https://api.exemplo.com"></label>
      <div class="row">
        <label class="f">Remover prefixo<input name="pxStrip" value="${esc(p.stripPrefix)}"></label>
        <label class="f">Timeout (ms)<input name="pxTimeout" type="number" value="${p.timeoutMs}"></label>
        <label class="chk"><input type="checkbox" name="pxInsecure" ${p.insecure ? 'checked' : ''}> Ignorar erro TLS</label>
      </div>
      <label class="f">Headers adicionais (Nome: valor)<textarea name="pxHeaders" rows="2">${esc(kvToText(p.headers))}</textarea></label>
    </fieldset>
    <fieldset><legend>Geral</legend>
      <div class="row">
        <label class="f">Máx. requisições guardadas<input name="maxRequests" type="number" min="10" value="${s.maxRequests}"></label>
        <label class="f">Máx. corpo armazenado (KB)<input name="maxBodyKb" type="number" min="1" value="${Math.round(s.maxBodyBytes / 1024)}"></label>
      </div>
      <label class="chk"><input type="checkbox" name="persistRequests" ${s.persistRequests ? 'checked' : ''}> Salvar requisições em disco (sobrevivem a reinício)</label>
      <label class="chk"><input type="checkbox" name="autoCors" ${s.autoCors ? 'checked' : ''}> CORS automático (responde preflight OPTIONS e adiciona Access-Control-Allow-Origin) — útil para testar front-end no navegador</label>
      <label class="f">Caminhos ignorados (um por linha; respondem 404 sem registrar)<textarea name="ignorePaths" rows="2">${esc(s.ignorePaths.join('\n'))}</textarea></label>
    </fieldset>
    <div class="buttons"><button class="primary" type="submit">Salvar configurações</button></div>
  </form>`;
  $('#settingsForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target.elements;
    try {
      state.settings = await api('settings', { method: 'PUT', body: {
        defaultAction: ev.target.querySelector('input[name=defaultAction]:checked').value,
        captureResponse: { status: Number(f.capStatus.value), delayMs: Number(f.capDelay.value), headers: textToKv(f.capHeaders.value), body: f.capBody.value },
        defaultProxy: { target: f.pxTarget.value, stripPrefix: f.pxStrip.value, timeoutMs: Number(f.pxTimeout.value), insecure: f.pxInsecure.checked, headers: textToKv(f.pxHeaders.value) },
        maxRequests: Number(f.maxRequests.value), maxBodyBytes: Number(f.maxBodyKb.value) * 1024,
        persistRequests: f.persistRequests.checked, autoCors: f.autoCors.checked,
        ignorePaths: f.ignorePaths.value.split('\n').map((x) => x.trim()).filter(Boolean),
      } });
      toast('Configurações salvas');
    } catch (err) { toast(err.message, true); }
  });
}

// ---------------------------------------------------------------- tempo real
function connectEvents() {
  const es = new EventSource('api/events');
  es.onopen = () => { $('#conn').classList.add('on'); $('#conn').title = 'Conectado (tempo real)'; };
  es.onerror = () => { $('#conn').classList.remove('on'); $('#conn').title = 'Desconectado — tentando reconectar'; };
  es.addEventListener('request', (ev) => {
    const r = JSON.parse(ev.data);
    if (state.paused) { state.pending.push(r); renderReqList(); return; }
    state.requests.unshift(r);
    trimRequests();
    renderReqList();
  });
  es.addEventListener('clear', () => {
    state.requests = []; state.pending = []; state.selectedId = null; state.current = null;
    renderReqList(); renderEmptyHelp();
  });
  es.addEventListener('delete', (ev) => {
    const { id } = JSON.parse(ev.data);
    state.requests = state.requests.filter((r) => r.id !== id);
    if (state.selectedId === id) { state.selectedId = null; state.current = null; renderEmptyHelp(); }
    renderReqList();
  });
  es.addEventListener('rules', () => loadRules().catch(() => {}));
  es.addEventListener('settings', async () => { state.settings = await api('settings'); });
  // ao reconectar, recarrega a lista para não perder nada
  let first = true;
  es.addEventListener('open', async () => {
    if (first) { first = false; return; }
    state.requests = await api('requests'); renderReqList();
  });
}

// ---------------------------------------------------------------- init
(async function init() {
  try {
    const [info, settings, requests] = await Promise.all([api('info'), api('settings'), api('requests')]);
    state.info = info; state.settings = settings; state.requests = requests;
    if (info.publicUrl) state.baseUrl = info.publicUrl;
    else if (info.adminPort) state.baseUrl = `${location.protocol}//${location.hostname}:${info.port}`;
    else state.baseUrl = location.origin;
    $('#baseUrl').textContent = state.baseUrl + '/';
    $('#copyBase').addEventListener('click', () => copy(state.baseUrl + '/', 'URL copiada'));
    renderReqList();
    renderEmptyHelp();
    await loadRules();
    showTab(location.hash.slice(1));
    connectEvents();
  } catch (err) { toast('Falha ao carregar: ' + err.message, true); }
})();

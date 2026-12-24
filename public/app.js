import { $, age, api, copy, h, picker, post, store, toast } from './ui.js';
import { CRD, apiGroup, customKinds, findKind, isCustom, keyOf, nativeGroups } from './groups.js';
import { helpFor } from './help.js';
import { openCreate, openEdit, openPending } from './editor.js';
import { incidentView, resetIncidents } from './incidents.js';
import { aiReady, answers, openAgents, openAsk, setupAi } from './ai.js';
import { aimAt, analysesView, stopReading } from './analyses.js';
import { waitKubectl } from './setup.js';
import { logView } from './logview.js';
import { clusterScreen, indexUsage, usageCell, usagePane } from './usageview.js';
import { draw as drawPending, pendingFor, refreshPending, setupPending } from './pending.js';

const HAS_LOGS = new Set(['pods', 'deployments', 'statefulsets', 'daemonsets', 'replicasets', 'replicationcontrollers', 'jobs', 'cronjobs', 'services']);
const HAS_PF = new Set(['pods', 'services', 'deployments', 'statefulsets', 'replicasets', 'daemonsets']);
const BUILTIN = /^(v1|apps\/.*|batch\/.*)$/;
const HAS_USAGE = new Set([...HAS_LOGS, 'nodes']);
const EVENTS = 'events!', INCIDENTS = 'incidents!', CLUSTER = 'cluster!', ANALYSES = 'analyses!';
// Telas que não são a lista de um tipo.
const VIEWS = { [INCIDENTS]: 'Incidentes', [EVENTS]: 'Eventos', [CLUSTER]: 'Uso do cluster', [ANALYSES]: 'Análises com IA' }, VIEW_SEARCH = { [INCIDENTS]: 'incidentes problemas diagnóstico linha do tempo', [EVENTS]: 'eventos events', [CLUSTER]: 'uso do cluster consumo cpu memória nós nodes control plane metrics top', [ANALYSES]: 'análises com ia inteligência artificial agentes perguntar segurança revisão' };
const PATH = { [INCIDENTS]: 'incidents', [EVENTS]: 'events', [CLUSTER]: 'cluster' };
/** Análises só aparecem com um agente de IA ativo: ele é opcional. */
const views = () => Object.entries(VIEWS).filter(([id]) => id !== ANALYSES || aiReady());
/** Listas que ganham colunas de CPU e memória. */
const measured = (k) => !isView(k) && k?.gv === 'v1' && (k.resource === 'pods' || k.resource === 'nodes');
const isView = (k) => typeof k === 'string';
const kindId = (k) => (isView(k) ? k : k && keyOf(k));

const S = { contexts: [], ctx: null, ns: '', namespaces: [], kinds: [], kind: null, data: null, usage: null, sort: null, sel: null, tab: 'manifest' };
const short = (n) => n.replace(/^kube-user@/, '');
const envName = { prod: 'produção', pre: 'pré-produção', dev: 'dev' };
let listSeq = 0, listBusy = false, loadedAt = 0, cleanup = null, detailSeq = 0;

// ---------- estado na URL: recarregar ou compartilhar a aba mantém o lugar ----------
function saveHash() {
  const p = new URLSearchParams();
  if (S.ctx) { p.set('ctx', S.ctx.id); p.set('ns', S.ns); }
  if (S.kind) p.set('kind', kindId(S.kind));
  if (S.sel && S.sel.k === S.kind) { p.set('name', S.sel.name); p.set('ons', S.sel.ns); p.set('tab', S.tab); }
  history.replaceState(null, '', `#${p}`);
}

const showError = (msg) => { const e = $('#error'); e.hidden = !msg; e.textContent = msg || ''; };

// ---------- contextos e namespaces ----------
async function loadContexts() {
  const r = await api('contexts');
  S.contexts = r.contexts; S.invalid = r.invalid;
  $('#stale').hidden = r.stale === false; // um servidor antigo nem manda este campo
}
const envTag = (env) => env && h(`span.env.${env}`, null, envName[env]);

$('#ctxBtn').onclick = async (e) => {
  redrawNs = null;
  const redraw = picker(e.currentTarget, {
    placeholder: 'Buscar contexto…',
    items: () => S.contexts.map((c) => ({ value: c, current: c.id === S.ctx?.id, label: short(c.name), search: `${c.name} ${c.fileName}`, extra: () => envTag(c.env) })),
    onPick: (c) => selectContext(c),
  });
  await loadContexts().catch((x) => toast(x.message)); // arquivos novos aparecem ao abrir
  if (!$('#pop').hidden) redraw();
  if (S.invalid?.length) toast(`Arquivo ignorado: ${S.invalid.map((i) => i.file).join(', ')}`);
};

async function selectContext(ctx, want = {}) {
  closeDetail(); stopReading();
  resetIncidents();
  listSeq++; listBusy = false; // uma lista ainda a caminho é do cluster anterior
  const defaults = store.get('defaultNs', {});
  Object.assign(S, { ctx, ns: want.ns ?? defaults[ctx.id] ?? (ctx.namespace || 'default'), namespaces: [], kinds: [], data: null });
  store.set('lastCtx', ctx.id);
  $('#ctxBtn b').textContent = short(ctx.name); $('#ctxBtn').title = ctx.file;
  $('#nsBtn').disabled = false; drawNs();
  $('#top').dataset.env = ctx.env;
  const t = $('#envTag'); t.hidden = !ctx.env; t.className = `env ${ctx.env}`; t.textContent = envName[ctx.env] ?? '';
  drawPending();
  document.title = `${short(ctx.name)} · kubepainel`;
  $('#addBtn').hidden = true;
  $('#kinds').replaceChildren(h('div.empty', null, 'Conectando…'));
  $('#list').replaceChildren(); $('#bar').hidden = true; showError('');
  saveHash();
  api('namespaces', { ctx: ctx.id }).then((l) => { if (S.ctx === ctx) { S.namespaces = l; if (!$('#pop').hidden) redrawNs?.(); } }, () => {}); // sem permissão: dá para digitar o nome
  let kinds;
  try { kinds = await api('kinds', { ctx: ctx.id }); } catch (e) {
    if (S.ctx !== ctx) return;
    $('#kinds').replaceChildren();
    showError(e.message);
    $('#list').replaceChildren(h('div.empty', null, h('button', { onclick: () => selectContext(ctx, want) }, 'Tentar de novo')));
    return;
  }
  if (S.ctx !== ctx) return;
  // Um recurso pode existir em várias versões/grupos; "events" já tem visão própria.
  S.kinds = kinds.filter((k) => k.resource !== 'events');
  $('#kindFilter').disabled = false;
  const prev = want.kind ?? kindId(S.kind) ?? 'pods';
  selectKind(Object.hasOwn(VIEWS, prev) ? prev : S.kinds.find((k) => keyOf(k) === prev) ?? S.kinds.find((k) => keyOf(k) === 'pods') ?? S.kinds[0]);
  if (want.name && !isView(S.kind)) openDetail({ name: want.name, ns: want.ons ?? '' }, want.tab);
}

let redrawNs = null; // seletor de namespace aberto enquanto a lista ainda carrega
const drawNs = () => { $('#nsBtn b').textContent = S.ns || 'Todos os namespaces'; };
$('#nsBtn').onclick = (e) => {
  const id = S.ctx.id;
  redrawNs = picker(e.currentTarget, {
    placeholder: 'Buscar ou digitar namespace…', free: true,
    items: () => {
      const def = store.get('defaultNs', {})[id];
      const star = (v) => (draw) => h('button', {
        title: def === v ? 'Tirar como padrão deste contexto' : 'Usar como padrão neste contexto',
        onclick: (ev) => { ev.stopPropagation(); const d = store.get('defaultNs', {}); if (def === v) delete d[id]; else d[id] = v; store.set('defaultNs', d); draw(); },
      }, def === v ? '★ padrão' : '☆');
      const all = [...new Set([...(def ? [def] : []), ...S.namespaces, ...(S.ns ? [S.ns] : [])])];
      return [{ value: '', current: !S.ns, label: 'Todos os namespaces', search: 'todos all', extra: star('') }, ...all.map((n) => ({ value: n, current: n === S.ns, label: n, search: n, extra: star(n) }))];
    },
    onPick: (ns) => { S.ns = ns; drawNs(); closeDetail(); resetIncidents(); S.data = null; saveHash(); loadList(); },
  });
};

// ---------- tipos ----------
const searchText = (k, title = 'crd') => `${k.kind} ${k.resource} ${k.short} ${k.gv} ${title}`;
const crdKind = () => S.kinds.find((k) => keyOf(k) === CRD);

// Ajuda: aparece ao passar o mouse ou focar no "?"; o clique a mantém aberta.
let tipPinned = null;
function hideTip() { $('#tip').hidden = true; tipPinned = null; }
function showTip(button, k) {
  const { title, what, use } = helpFor(k), tip = $('#tip');
  tip.replaceChildren(h('b', null, title), h('p', null, what), h('p', null, h('span.dim', null, 'Para que serve: '), use));
  tip.hidden = false;
  const r = button.getBoundingClientRect();
  tip.style.left = `${Math.min(r.right + 10, innerWidth - tip.offsetWidth - 8)}px`;
  tip.style.top = `${Math.max(8, Math.min(r.top - 8, innerHeight - tip.offsetHeight - 8))}px`;
}
function helpButton(k) {
  const leave = () => { if (tipPinned !== b) { if (tipPinned) return; hideTip(); } };
  const b = h('button.help', {
    ariaLabel: `O que é ${helpFor(k).title}?`,
    onmouseenter: () => { if (!tipPinned) showTip(b, k); }, onmouseleave: leave,
    onfocus: () => { if (!tipPinned) showTip(b, k); }, onblur: () => { if (tipPinned === b) tipPinned = null; leave(); },
    onclick: () => { if (tipPinned === b) hideTip(); else { showTip(b, k); tipPinned = b; } },
  }, '?');
  b.setAttribute('aria-describedby', 'tip');
  return b;
}
$('#side').addEventListener('scroll', hideTip);
document.addEventListener('mousedown', (e) => { if (!e.target.closest('.help, #tip')) hideTip(); });

/** Grupo recolhível que lembra a escolha; sem escolha, vem fechado. */
function group(title, kids) {
  const el = h('details.group', { open: store.get('groups', {})[title] ?? false },
    h('summary', { onclick: () => store.set('groups', { ...store.get('groups', {}), [title]: !el.open }) }, title), kids);
  return el;
}
function drawKinds() {
  hideTip();
  $('#kindBtn b').textContent = VIEWS[S.kind] ?? S.kind?.kind ?? '—';
  const words = $('#kindFilter').value.toLowerCase().split(/\s+/).filter(Boolean);
  const match = (text) => words.every((w) => text.toLowerCase().includes(w));
  const btn = (k, label, hint, on = S.kind === k) => h('div.item', null,
    h(`button.kind${on ? '.on' : ''}`, { title: isView(k) ? '' : `${k.kind} · ${k.gv}${k.short ? ` · ${k.short}` : ''}`, onclick: () => { closeDetail(); selectKind(k); } }, label, hint && h('small', null, hint)),
    helpButton(k));
  const out = [];
  for (const [id, label] of views()) if (match(VIEW_SEARCH[id])) out.push(btn(id, label));
  for (const g of nativeGroups(S.kinds)) {
    const items = g.items.filter((k) => match(searchText(k, g.title)));
    if (!items.length) continue;
    const buttons = items.map((k) => btn(k, k.kind));
    out.push(words.length // buscando: tudo aberto, sem mexer na escolha salva
      ? h('details.group', { open: true }, h('summary', null, g.title), buttons)
      : group(g.title, buttons));
  }
  const crd = crdKind();
  // Os tipos criados por CRD não entram no menu; aparecem só na busca.
  if (crd && (!words.length || match(searchText(crd)))) out.push(h('div.solo', null, btn(crd, 'CustomResourceDefinition', '', S.kind === crd || (S.kind && !isView(S.kind) && isCustom(S.kind)))));
  const custom = words.length ? customKinds(S.kinds).filter((k) => match(searchText(k))) : [];
  if (custom.length) out.push(h('details.group', { open: true }, h('summary', null, 'Tipos de CRD'), custom.map((k) => btn(k, k.kind, apiGroup(k)))));
  if (!out.length) out.push(h('div.empty', null, 'Nenhum tipo encontrado'));
  $('#kinds').replaceChildren(...out);
}
$('#kindFilter').oninput = drawKinds;

// Menu lateral recolhido: o tipo passa a ser escolhido no topo.
function setSide(open) {
  store.set('side', open);
  $('#side').hidden = !open;
  $('#kindBtn').hidden = open;
  const b = $('#sideBtn');
  b.setAttribute('aria-expanded', String(open));
  b.title = `${open ? 'Recolher' : 'Mostrar'} menu (${/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+'}B)`;
}
$('#sideBtn').onclick = () => setSide($('#side').hidden);
setSide(store.get('side', true));
$('#kindBtn').onclick = (e) => { redrawNs = null; picker(e.currentTarget, {
  placeholder: 'Buscar tipo…',
  items: () => {
    if (!S.kinds.length) return [];
    const item = (k, title) => ({ value: k, current: k === S.kind, label: k.kind, search: searchText(k, title), extra: () => h('span.dim', null, title ?? apiGroup(k)) });
    const crd = crdKind();
    return [...views().map(([id, label]) => ({ value: id, current: S.kind === id, label, search: VIEW_SEARCH[id] })),
      ...nativeGroups(S.kinds).flatMap((g) => g.items.map((k) => item(k, g.title))), ...(crd ? [item(crd, 'CRD')] : []),
      ...($('#pop input').value.trim() ? customKinds(S.kinds).map((k) => item(k)) : [])];
  },
  onPick: (k) => { closeDetail(); selectKind(k); },
}); };

function selectKind(k) {
  stopReading();
  Object.assign(S, { kind: k, data: null, usage: null, sort: null });
  $('#rowFilter').value = '';
  $('#bar').hidden = false;
  $('#title').textContent = VIEWS[k] ?? k.kind;
  const add = $('#addBtn');
  add.hidden = !k.create; // eventos e tipos que o cluster não deixa criar
  add.title = add.ariaLabel = `Criar ${k.kind}`;
  $('#toCrds').hidden = isView(k) || !isCustom(k);
  $('#warnOnly').hidden = k !== EVENTS;
  $('#wide').parentElement.hidden = isView(k);
  for (const el of [$('#rowFilter'), $('#auto').parentElement, $('#reload')]) el.hidden = k === ANALYSES; // esta tela não é uma lista e não muda sozinha
  $('#nsBtn').hidden = k === ANALYSES; // nela, o namespace vai na pergunta
  $('#auto').parentElement.title = k === CLUSTER ? 'Atualizar a cada 30 segundos' : k === INCIDENTS ? 'Analisar de novo a cada 30 segundos, ou a cada minuto com todos os namespaces' : 'Atualizar a cada 5 segundos';
  drawKinds(); saveHash(); loadList();
}

// ---------- lista ----------
async function loadList(quiet) {
  if (!S.ctx || !S.kind) return;
  const seq = ++listSeq, { kind, ctx } = S;
  if (kind === ANALYSES) { listBusy = false; S.data = {}; showError(''); drawList(); return; }
  if (!quiet) { showError(''); $('#count').textContent = ''; if (!S.data) $('#list').replaceChildren(h('div.empty', null, kind === INCIDENTS ? 'Analisando…' : 'Carregando…')); }
  listBusy = true;
  if (measured(kind)) loadUsage(quiet);
  try {
    const data = isView(kind)
      ? await api(PATH[kind], { ctx: ctx.id, ns: kind === CLUSTER ? '' : S.ns })
      : await api('list', { ctx: ctx.id, gv: kind.gv, resource: kind.resource, ns: kind.namespaced ? S.ns : '' });
    if (seq !== listSeq) return;
    S.data = data; loadedAt = Date.now(); showError('');
    if (quiet && (kind === INCIDENTS || kind === CLUSTER) && (String(getSelection()) || document.activeElement?.matches('#list textarea'))) return; // não apaga o texto que está sendo copiado nem tira o foco de quem escreve
    drawList();
  } catch (e) {
    if (seq !== listSeq) return;
    showError(e.message);
    if (!S.data) $('#list').replaceChildren();
  } finally { if (seq === listSeq) listBusy = false; }
}

/** CPU e memória chegam depois da lista, para não atrasá-la. O metrics-server mede de 15 em 15 segundos, então não adianta pedir mais vezes. */
let usageAt = 0, usageSeq = 0;
async function loadUsage(quiet) {
  const { ctx, kind, ns } = S, scope = `${ctx.id} ${keyOf(kind)} ${ns}`;
  if (S.usage?.scope !== scope) S.usage = null;
  else if (quiet && Date.now() - usageAt < (ns ? 14_000 : 29_000)) return;
  const seq = ++usageSeq;
  usageAt = Date.now();
  let got;
  try { const r = await api('usage', { ctx: ctx.id, gv: kind.gv, resource: kind.resource, ns: kind.namespaced ? ns : '' }); got = { why: r.why, map: r.why ? null : indexUsage(r) }; } catch (e) { got = { why: e.message }; }
  if (seq !== usageSeq || S.ctx !== ctx || S.kind !== kind || S.ns !== ns) return;
  S.usage = { ...got, scope };
  drawList();
}

const BAD = /^(Error|Err|CrashLoop|ImagePull|ErrImage|Failed|Evicted|OOMKilled|Invalid|CreateContainer|Unknown|NotReady|Lost|Degraded|Init:(Error|Crash|Err|Image))|BackOff/;
const WARN = /^(Pending|Terminating|ContainerCreating|PodInitializing|Init:|SchedulingDisabled|OutOfSync|Progressing|Warning)/;
function cellClass(col, v) {
  if (/^(status|state|phase|health|type)/i.test(col)) return BAD.test(v) ? 'bad' : WARN.test(v) ? 'warnc' : /^(Running|Active|Bound|Ready|Healthy|Synced|Complete)/.test(v) ? 'good' : '';
  if (col === 'Ready' || col === 'Completions') { const m = /^(\d+)\/(\d+)$/.exec(v); return m && m[1] !== m[2] ? 'warnc' : ''; }
  if (col === 'Ready') return v === 'False' ? 'bad' : '';
  return '';
}
const DUR = { y: 31536000, d: 86400, h: 3600, m: 60, s: 1 };
function sortVal(v) {
  const s = String(v ?? '');
  if (/^(\d+[ydhms])+$/.test(s)) return [...s.matchAll(/(\d+)([ydhms])/g)].reduce((a, m) => a + m[1] * DUR[m[2]], 0);
  return /^\d+(\.\d+)?/.test(s) && !/^\d+\.\d+\.\d+/.test(s) ? parseFloat(s) : s.toLowerCase();
}

function drawList() {
  if (!S.data) return;
  if (S.kind === EVENTS) return drawEvents();
  if (S.kind === INCIDENTS) return drawIncidents();
  if (S.kind === CLUSTER) return drawCluster();
  if (S.kind === ANALYSES) return drawAnalyses();
  const { columns, rows, more } = S.data;
  const wide = $('#wide').checked, allNs = S.kind.namespaced && !S.ns;
  const cols = columns.map((c, i) => ({ ...c, i })).filter((c) => wide || !c.wide);
  const words = $('#rowFilter').value.toLowerCase().split(/\s+/).filter(Boolean);
  const use = S.usage?.map, KINDS = use ? [['cpu', 'CPU'], ['memory', 'Memória']] : [];
  let shown = rows.filter((r) => { const t = `${r.ns} ${r.cells.join(' ')}`.toLowerCase(); return words.every((w) => t.includes(w)); });
  if (S.sort) {
    const { i, dir } = S.sort, val = (r) => (typeof i === 'string' ? use?.get(`${r.ns}/${r.name}`)?.[i].used ?? -1 : sortVal(i < 0 ? r.ns : r.cells[i]));
    shown = [...shown].sort((a, b) => { const x = val(a), y = val(b); return dir * (typeof x === typeof y ? (x < y ? -1 : x > y ? 1 : 0) : typeof x === 'number' ? -1 : 1); });
  }
  $('#count').textContent = `${shown.length}${shown.length !== rows.length ? ` de ${rows.length}` : ''}${more ? ' (só os primeiros 1.000)' : ''}`;
  if (!shown.length) return $('#list').replaceChildren(h('div.empty', null, rows.length ? 'Nada passa no filtro.' : `Nenhum ${S.kind.kind} ${S.kind.namespaced && S.ns ? `em ${S.ns}` : 'no cluster'}.`));
  const th = (label, i) => h('th', { onclick: () => { S.sort = S.sort?.i === i ? (S.sort.dir > 0 ? { i, dir: -1 } : null) : { i, dir: 1 }; drawList(); } }, label, S.sort?.i === i ? (S.sort.dir > 0 ? ' ▲' : ' ▼') : '');
  const body = h('tbody', null, shown.map((r) => h(`tr.row${S.sel && S.sel.name === r.name && S.sel.ns === r.ns ? '.sel' : ''}`, { tabIndex: 0, onclick: () => openDetail(r), onkeydown: (e) => { if (e.key === 'Enter') openDetail(r); } },
    allNs && h('td', null, r.ns), cols.map((c) => { const v = String(r.cells[c.i] ?? ''); return h('td', { title: v, className: cellClass(c.name, v) }, v); }), KINDS.map(([k]) => usageCell(use.get(`${r.ns}/${r.name}`)?.[k], k)))));
  paint(h('table', null, h('thead', null, h('tr', null, allNs && th('Namespace', -1), cols.map((c) => th(c.name, c.i)), KINDS.map(([k, label]) => th(label, k)))), body),
    S.usage?.why && h('p.dim.foot', null, `Sem as colunas de CPU e memória: ${S.usage.why}`));
}
function paint(...els) {
  const l = $('#list'), { scrollTop, scrollLeft } = l;
  l.replaceChildren(...els.filter(Boolean)); l.scrollTop = scrollTop; l.scrollLeft = scrollLeft;
}

function eventTable(evs, showNs, linkable) {
  return h('table', null, h('thead', null, h('tr', null, ['Último', 'Tipo', 'Vezes', 'Motivo', showNs && 'Namespace', 'Objeto', 'Mensagem'].filter(Boolean).map((t) => h('th', null, t)))),
    h('tbody', null, evs.map((e) => h('tr', null,
      h('td', { title: e.last }, age(e.last)), h('td', { className: e.type === 'Warning' ? 'warnc' : '' }, e.type === 'Warning' ? 'Aviso' : 'Normal'), h('td', null, String(e.count)), h('td', null, e.reason ?? ''),
      showNs && h('td', null, e.ns), h('td', { title: `${e.kind}/${e.name}` }, linkable ? h('a', { href: '#', onclick: (x) => { x.preventDefault(); jump(e); } }, `${e.kind}/${e.name}`) : `${e.kind}/${e.name}`), h('td.wrap', null, e.message)))));
}
function drawEvents() {
  const warn = $('#warnOnly input').checked, words = $('#rowFilter').value.toLowerCase().split(/\s+/).filter(Boolean);
  const evs = S.data.filter((e) => (!warn || e.type === 'Warning') && words.every((w) => `${e.ns} ${e.kind}/${e.name} ${e.reason} ${e.message}`.toLowerCase().includes(w)));
  $('#count').textContent = String(evs.length);
  if (!evs.length) return $('#list').replaceChildren(h('div.empty', null, S.data.length ? 'Nada passa no filtro.' : 'Nenhum evento recente. O cluster costuma guardar só a última hora.'));
  paint(eventTable(evs, !S.ns, true));
}
function drawIncidents() {
  const { ctx, ns } = S;
  $('#count').textContent = String(S.data.problems.length);
  paint(incidentView({
    data: S.data, words: $('#rowFilter').value.toLowerCase().split(/\s+/).filter(Boolean), showNs: !S.ns, where: S.ns ? `em ${S.ns}` : 'no cluster', redraw: drawList,
    ai: { ready: aiReady(), ask: (p) => openAsk({ ctx, ns, now: () => ({ data: S.data, problem: p && (S.data.problems.find((x) => x.id === p.id) ?? p) }), redraw: () => { if (S.kind === INCIDENTS) drawList(); } }), answers: (p) => answers(ctx, ns, p) },
    canOpen: (r) => !!findKind(S.kinds, r),
    openRef: (r, tab = r.kind === 'Pod' ? 'events' : 'manifest', opts) => { const k = findKind(S.kinds, r); openDetail({ name: r.name, ns: k.namespaced ? r.ns : '' }, tab, k, opts); },
  }));
}
function drawCluster() {
  $('#count').textContent = S.data.nodes.length ? `${S.data.nodes.length} nó${S.data.nodes.length === 1 ? '' : 's'}` : '';
  paint(clusterScreen({
    data: S.data, words: $('#rowFilter').value.toLowerCase().split(/\s+/).filter(Boolean), redraw: drawList,
    open: (r) => { const k = findKind(S.kinds, r); if (k) openDetail({ name: r.name, ns: r.ns ?? '' }, 'usage', k); else toast(`Tipo ${r.kind} não encontrado`); },
    goPods: (ns) => { S.ns = ns; drawNs(); closeDetail(); resetIncidents(); selectKind(S.kinds.find((k) => keyOf(k) === 'pods')); },
  }));
}
function drawAnalyses() {
  $('#count').textContent = '';
  paint(analysesView({ ctx: S.ctx, ns: S.ns, redraw: () => { if (S.kind === ANALYSES) drawList(); } }));
}
function jump(e) {
  const k = findKind(S.kinds, e);
  if (!k) return toast(`Tipo ${e.kind} não encontrado`);
  selectKind(k); openDetail({ name: e.name, ns: k.namespaced ? e.ns : '' }, 'events');
}

// ---------- criar ----------
$('#addBtn').onclick = () => {
  if (S.kind.namespaced && !S.ns) { needNs(); return; }
  openCreate({ ctx: S.ctx, env: envTag(S.ctx.env), ns: S.ns, kind: S.kind, onDone: kept });
};
function needNs() {
  const box = $('#ask');
  box.replaceChildren(h('h2', null, 'Selecione um namespace primeiro'),
    h('p', null, `A tela está em "Todos os namespaces". Escolha em qual deles o ${S.kind.kind} será criado e clique no + de novo.`),
    h('div.dfoot', null, h('span.grow'), h('button', { onclick: () => box.close() }, 'Fechar'),
      h('button.primary', { onclick: () => { box.close(); $('#nsBtn').click(); } }, 'Escolher namespace')));
  box.showModal();
  $('.primary', box).focus();
}

// ---------- alterações em memória ----------
async function kept() {
  await refreshPending();
  toast('Guardado em memória. Falta aplicar no cluster.');
}
function applied(done) {
  const mine = done.filter((d) => d.item.ctx.id === S.ctx?.id);
  if (!mine.length) return;
  for (const { item } of mine) {
    if (item.op === 'create' && item.kind === 'Namespace') S.namespaces = [...new Set([...S.namespaces, item.name])].sort();
  }
  if (mine.some((d) => d.item.kind === 'CustomResourceDefinition')) { // surgiram tipos novos
    const { ctx } = S;
    api('kinds', { ctx: ctx.id, refresh: 1 }).then((l) => {
      if (S.ctx !== ctx) return;
      S.kinds = l.filter((x) => x.resource !== 'events');
      if (!isView(S.kind)) S.kind = S.kinds.find((x) => keyOf(x) === keyOf(S.kind)) ?? S.kind;
      drawKinds();
    }, () => {});
  }
  const { item } = mine[0], k = findKind(S.kinds, item);
  if (mine.length === 1 && item.op === 'create' && k) { // mostra o que acabou de nascer
    if (item.ns && S.ns && S.ns !== item.ns) { S.ns = item.ns; drawNs(); }
    selectKind(k); openDetail({ name: item.name, ns: item.ns }, 'manifest');
    return;
  }
  loadList(true);
  if (S.sel && S.tab === 'manifest' && mine.some((d) => d.item.name === S.sel.name && d.item.kind === S.sel.k.kind)) openDetail(S.sel, 'manifest', S.sel.k);
}

$('#toCrds').onclick = () => { closeDetail(); selectKind(crdKind()); };
$('#rowFilter').oninput = drawList;
$('#wide').onchange = drawList;
$('#warnOnly input').onchange = drawList;
$('#reload').onclick = () => loadList();
setInterval(() => { if ($('#auto').checked && !listBusy && !document.hidden && S.data && S.kind !== ANALYSES && (S.kind === CLUSTER ? Date.now() - loadedAt > 29_000 : S.kind !== INCIDENTS || Date.now() - loadedAt > (S.ns ? 29_000 : 59_000))) loadList(true); }, 5000);

// ---------- detalhe ----------
function closeDetail() {
  cleanup?.(); cleanup = null; detailSeq++;
  S.sel = null; $('#detail').hidden = true; $('#detail').replaceChildren(); $('#detail').classList.remove('max');
}
/** k: tipo do recurso, quando ele é aberto por uma tela que não é a lista dele. */
function openDetail(row, tab, k = S.kind, opts = {}) {
  cleanup?.(); cleanup = null;
  const base = { ctx: S.ctx.id, gv: k.gv, resource: k.resource, ns: k.namespaced ? row.ns || S.ns : '', name: row.name };
  S.sel = { name: row.name, ns: row.ns, k };
  const core = BUILTIN.test(k.gv);
  const tabs = [['manifest', 'Manifesto'], ['describe', 'Describe'], ['events', 'Eventos'],
    ...(core && HAS_USAGE.has(k.resource) ? [['usage', 'Consumo']] : []),
    ...(core && HAS_LOGS.has(k.resource) ? [['logs', 'Logs']] : []), ...(core && HAS_PF.has(k.resource) ? [['pf', 'Port-forward']] : [])];
  S.tab = tabs.some(([t]) => t === (tab ?? S.tab)) ? tab ?? S.tab : 'manifest';
  const pane = h('div.pane');
  const defined = keyOf(k) === CRD && S.kinds.find((x) => keyOf(x) === row.name); // o nome da CRD é "plural.grupo"
  const tabBar = h('div.tabs', null, tabs.map(([t, label]) => { const b = h('button', { onclick: () => show(t) }, label); b.dataset.t = t; return b; }));
  const d = $('#detail');
  d.replaceChildren(h('div.dhead', null, h('div', null, h('span.dim', null, `${k.kind}${base.ns ? ` · ${base.ns}` : ''}`), h('h2', null, row.name)), h('span.grow'),
    defined && h('button.primary', { onclick: () => { closeDetail(); selectKind(defined); } }, `Ver ${defined.kind}`),
    h('button.withai', { hidden: !aiReady(), onclick: () => { aimAt({ ctx: base.ctx, ref: { kind: k.kind, gv: base.gv, resource: base.resource, ns: base.ns, name: base.name } }); closeDetail(); selectKind(ANALYSES); } }, 'Analisar com IA'),
    h('button', { onclick: () => copy(row.name) }, 'Copiar nome'), h('button', { onclick: () => d.classList.toggle('max') }, 'Expandir'), h('button', { ariaLabel: 'Fechar', onclick: () => { closeDetail(); saveHash(); drawList(); } }, '✕')), tabBar, pane);
  d.hidden = false;
  const show = (t) => {
    cleanup?.(); cleanup = null;
    S.tab = t; saveHash();
    for (const b of tabBar.children) b.classList.toggle('on', b.dataset.t === t);
    pane.replaceChildren();
    const seq = ++detailSeq;
    if (t === 'logs') { cleanup = logView(base, pane, opts); return; }
    pane.append(h('div.empty', null, 'Carregando…'));
    PANES[t](base, pane, () => seq === detailSeq).catch((e) => { if (seq === detailSeq) pane.replaceChildren(h('div.error', null, e.message)); });
  };
  show(S.tab);
  drawList();
}

/** Texto com busca que destaca e rola até a primeira ocorrência. */
function textPane(text, yaml, tools = [], lineExtra) {
  const pre = h('pre');
  const find = h('input', { type: 'search', placeholder: 'Buscar no texto…', ariaLabel: 'Buscar no texto' });
  const n = h('span.dim');
  const draw = () => {
    const w = find.value.toLowerCase();
    let hits = 0;
    const extra = lineExtra?.();
    pre.replaceChildren(...text.split('\n').map((l) => {
      const el = h('div');
      const add = (s, cls) => {
        if (!s) return;
        const box = h(cls ? `span.${cls}` : 'span'), low = s.toLowerCase();
        let i = 0, j;
        while (w && (j = low.indexOf(w, i)) >= 0) { box.append(s.slice(i, j), h('mark', null, s.slice(j, j + w.length))); i = j + w.length; hits++; }
        box.append(s.slice(i)); el.append(box);
      };
      const m = yaml && !w && /^(\s*(?:- )*)([^\s:"][^:]*:)(?=\s|$)(.*)$/.exec(l);
      if (m) { add(m[1]); add(m[2], 'yk'); add(m[3]); } else add(l || '\u200b');
      const more = extra?.(l);
      if (more) el.append(...more);
      return el;
    }));
    n.textContent = w ? `${hits} ocorrência${hits === 1 ? '' : 's'}` : '';
    $('mark', pre)?.scrollIntoView({ block: 'center' });
  };
  let deb;
  find.oninput = () => { clearTimeout(deb); deb = setTimeout(draw, 120); };
  draw();
  return [h('div.tools', null, find, n, h('span.grow'), ...tools, h('button', { onclick: () => copy(text) }, 'Copiar')), h('div.scroll', null, pre)];
}

/** Um olho por chave do Secret: busca, decodifica e mostra só aquele valor. */
function secretEyes(ref, keys) {
  const cells = keys.map((key) => {
    const out = h('span.secret', { hidden: true });
    let shown = false;
    const paintEye = () => { eye.ariaLabel = eye.title = `${shown ? 'Ocultar' : 'Mostrar'} o valor de ${key}`; eye.setAttribute('aria-pressed', String(shown)); eye.classList.toggle('on', shown); };
    const eye = h('button.eye', { type: 'button', onclick: async () => {
      if (shown) { shown = false; out.hidden = true; out.replaceChildren(); paintEye(); return; }
      eye.disabled = true;
      try {
        const v = await api('secret', { ...ref, key });
        out.replaceChildren(...(v.binary !== undefined ? [h('span.dim', null, `Conteúdo binário, ${v.binary} bytes`)]
          : v.text === '' ? [h('span.dim', null, '(vazio)')] : [h('span', null, v.text), h('button', { type: 'button', onclick: () => copy(v.text) }, 'Copiar')]));
        shown = true; out.hidden = false;
      } catch (e) { toast(e.message); }
      eye.disabled = false; paintEye();
    } }, '👁');
    paintEye();
    return [eye, out];
  });
  // As chaves saem no YAML na mesma ordem; só o bloco data tem recuo de dois espaços.
  return () => { let n = 0; return (line) => (/^  \S.*: "\*\*\* oculto \*\*\*"$/.test(line) ? cells[n++] : null); };
}

const PANES = {
  async manifest(ref, pane, ok) {
    const { ctx, sel: { k: kind } } = S;
    const r = await api('manifest', ref);
    if (!ok()) return;
    const edit = h('button', { onclick: async () => {
      edit.disabled = true;
      try {
        await refreshPending();
        const item = pendingFor(ref), env = envTag(ctx.env);
        await (item ? openPending({ item, env, onDone: kept }) : openEdit({ ctx, env, kind, ref, onDone: kept }));
      } catch (e) { toast(e.message); }
      edit.disabled = false;
    } }, 'Editar');
    pane.replaceChildren(...textPane(r.yaml, true, kind.update ? [edit] : [], r.secretKeys && secretEyes(ref, r.secretKeys)));
  },
  async describe(ref, pane, ok) {
    const r = await api('describe', ref);
    if (ok()) pane.replaceChildren(...textPane(r.text, true));
  },
  async events(ref, pane, ok) {
    const load = async () => {
      const evs = await api('events', ref);
      if (!ok()) return;
      pane.replaceChildren(h('div.scroll', null, evs.length ? eventTable(evs, false, false) : h('div.empty', null, 'Nenhum evento recente para este recurso e seus pods.')));
    };
    await load();
    if (!ok()) return;
    const t = setInterval(() => { if (!document.hidden) load().catch(() => {}); }, 10000);
    cleanup = () => clearInterval(t);
  },
  async usage(ref, pane, ok) {
    const box = h('div.scroll'), kPod = S.kinds.find((k) => keyOf(k) === 'pods');
    const link = ref.resource !== 'pods' && kPod && ((p) => h('a', { href: '#', onclick: (e) => { e.preventDefault(); openDetail({ name: p.name, ns: p.ns }, 'usage', kPod); } }, p.name));
    const load = async () => {
      const r = await api('usage', ref);
      if (!ok() || (box.isConnected && String(getSelection()))) return;
      box.replaceChildren(usagePane(r, { single: ref.resource === 'pods', link }));
      if (!box.isConnected) pane.replaceChildren(box);
    };
    await load();
    if (!ok()) return;
    const t = setInterval(() => { if (!document.hidden) load().catch(() => {}); }, 15000);
    cleanup = () => clearInterval(t);
  },
  async pf(ref, pane, ok) {
    const { ports } = await api('manifest', ref);
    if (!ok()) return;
    const remote = h('input', { type: 'number', min: 1, max: 65535, required: true, value: ports[0]?.port ?? '' });
    const local = h('input', { type: 'number', min: 1, max: 65535, placeholder: 'automática' });
    const err = h('div.error', { hidden: true });
    const go = h('button.primary', { type: 'submit' }, 'Abrir port-forward');
    const form = h('form.form', { onsubmit: async (e) => {
      e.preventDefault(); err.hidden = true; go.disabled = true; go.textContent = 'Abrindo…';
      try {
        const f = await post('forwards', { ...ref, remotePort: Number(remote.value), localPort: Number(local.value) || 0 });
        toast(`127.0.0.1:${f.localPort} ligado em ${ref.name}:${f.remotePort}`);
        await loadForwards(); $('#pfPanel').hidden = false;
      } catch (x) { err.textContent = x.message; err.hidden = false; }
      go.disabled = false; go.textContent = 'Abrir port-forward';
    } },
    ports.length > 0 && h('div.chips', null, ports.map((p) => h('button', { type: 'button', onclick: () => { remote.value = p.port; } }, `${p.port}${p.label ? ` ${p.label}` : ''}`))),
    h('label', null, 'Porta no cluster', remote), h('label', null, 'Porta local', local), h('div', null, go));
    pane.replaceChildren(form, err);
  },
};

// ---------- port-forwards ----------
async function loadForwards() {
  const l = await api('forwards');
  $('#pfCount').textContent = l.length;
  $('#pfPanel').replaceChildren(h('b', null, 'Port-forwards'), ...(l.length ? l.map((f) => h('div.pf', null,
    h('div', null, h('div', null, f.status === 'ativo' ? h('a', { href: `http://127.0.0.1:${f.localPort}`, target: '_blank', rel: 'noreferrer' }, `127.0.0.1:${f.localPort}`) : `127.0.0.1:${f.localPort}`, ` → ${f.name}:${f.remotePort} `, h('span', { className: f.status === 'ativo' ? 'good' : f.status === 'falhou' ? 'bad' : 'warnc' }, f.status)),
      h('div.dim', null, `${short(f.ctxName)} · ${f.ns} `, envTag(f.env)), f.error && h('div.warnc', null, f.error)),
    h('button', { onclick: () => post('forwards/stop', { id: f.id }).then(loadForwards, (e) => toast(e.message)) }, 'Encerrar')))
    : [h('div.empty', null, 'Nenhum aberto. Selecione um pod, service ou deployment e use a aba Port-forward.')]));
}
$('#aiBtn').onclick = () => openAgents();
$('#pfBtn').onclick = () => { const p = $('#pfPanel'); p.hidden = !p.hidden; if (!p.hidden) loadForwards().catch((e) => toast(e.message)); };
document.addEventListener('mousedown', (e) => { if (!$('#pfPanel').contains(e.target) && !$('#pfBtn').contains(e.target)) $('#pfPanel').hidden = true; });
setInterval(() => { if (!document.hidden && (Number($('#pfCount').textContent) || !$('#pfPanel').hidden)) loadForwards().catch(() => {}); }, 5000);

document.addEventListener('keydown', (e) => {
  if ($('#dlg').open || $('#ask').open) return;
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'b') { e.preventDefault(); setSide($('#side').hidden); return; }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Escape' && !$('#tip').hidden) { hideTip(); return; }
  const typing = /INPUT|SELECT|TEXTAREA/.test(e.target.tagName);
  if (e.key === '/' && !typing) { const t = $('#detail .q') ?? $('#rowFilter'); e.preventDefault(); t.focus(); }
  else if (e.key === 'Escape' && !typing && S.sel) { closeDetail(); saveHash(); drawList(); }
});

// ---------- início ----------
try {
  const want = Object.fromEntries(new URLSearchParams(location.hash.slice(1)));
  await waitKubectl($('#list'));
  await loadContexts();
  setupPending({ current: () => S.ctx?.id, envTag, short, onApplied: applied, onKept: kept });
  loadForwards().catch(() => {});
  setupAi(() => {
    if (S.kinds.length) drawKinds();
    if (S.kind === INCIDENTS || S.kind === ANALYSES) drawList();
    for (const b of document.querySelectorAll('#detail .withai')) b.hidden = !aiReady();
  }).catch((e) => toast(e.message));
  const ctx = S.contexts.find((c) => c.id === want.ctx);
  if (ctx) await selectContext(ctx, want);
  else {
    $('#list').replaceChildren(h('div.empty', null, S.contexts.length ? 'Escolha um contexto para começar.' : 'Nenhum kubeconfig encontrado em ~/.kube.'));
    if (S.contexts.length) $('#ctxBtn').click();
  }
} catch (e) { showError(e.message); }

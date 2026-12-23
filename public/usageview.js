// Consumo na tela: as barras das listas, a aba Consumo e a tela Uso do cluster.
import { age, h, store } from './ui.js';
import { HIGH, TEXT, advice, nodeAdvice, percent, share, total } from './usage.js';

const KINDS = ['cpu', 'memory'], LABEL = { cpu: 'CPU', memory: 'Memória' };
const num = (n) => n.toLocaleString('pt-BR');
/** Barra de 0 a 100% do limite; fica vermelha a partir de 90%, sempre com o número ao lado. */
function meter(part, label, calm) {
  const fill = h('i'), el = h(`span.meter${part >= HIGH && !calm ? '.high' : ''}`, null, fill), now = Math.round(part * 100);
  fill.style.width = `${Math.min(100, now)}%`; // pelo CSSOM: a política da página não aceita style no HTML
  for (const [k, v] of [['role', 'meter'], ['aria-label', label], ['aria-valuemin', 0], ['aria-valuemax', 100], ['aria-valuenow', Math.min(100, now)], ['aria-valuetext', `${now}%`]]) el.setAttribute(k, v);
  return el;
}
const rate = (part) => h(`b.rate${part >= HIGH ? '.bad' : ''}`, null, percent(part));

// ---------- colunas das listas ----------
/** Resposta de /api/usage → Map "ns/nome" → { cpu, memory }, cada um com uso, parte do limite e texto. */
export function indexUsage(data) {
  const cell = (kind, v, part, note) => ({ used: v, part, title: v === undefined ? 'Ainda sem medição' : `${LABEL[kind]}: ${TEXT[kind](v)}${note}` });
  if (data.nodes) return new Map(data.nodes.map((n) => [`/${n.name}`, Object.fromEntries(KINDS.map((k) => [k, cell(k, n[k].used, share(n[k]), n[k].limit ? ` de ${TEXT[k](n[k].limit)} disponíveis para pods` : '')]))]));
  return new Map(data.pods.map((p) => [`${p.ns}/${p.name}`, Object.fromEntries(KINDS.map((k) => {
    const t = total(p.containers, k);
    return [k, cell(k, t.used, t.top, `${t.request ? `; pede ${TEXT[k](t.request)}` : '; sem request'}${t.top === undefined ? '; sem limite' : `; ${percent(t.top)} do limite${p.containers.length > 1 ? ' no container mais apertado' : ''}`}`)];
  }))]));
}
export function usageCell(v, kind) {
  if (!v || v.used === undefined) return h('td.use.dim', { title: v?.title ?? 'Sem medição' }, '—');
  return h('td.use', { title: v.title }, h('span.val', null, TEXT[kind](v.used)), v.part !== undefined && [meter(v.part, `${LABEL[kind]} em uso`), rate(v.part)]);
}

// ---------- partes comuns ----------
const tips = (list) => list.length > 0 && h('ul.tips', null, list.map((t) => h('li', null, h(`b.${{ bad: 'bad', warn: 'warnc', info: 'dim' }[t.level]}`, null, { bad: 'Risco', warn: 'Atenção', info: 'Dica' }[t.level]), h('span', null, t.text))));
const seconds = (w) => { const m = /^(?:(\d+)m)?(\d+(?:\.\d+)?)s$/.exec(w ?? ''); return m && Math.round(Number(m[1] ?? 0) * 60 + Number(m[2])); };
function stamp(at, window) {
  const s = seconds(window);
  return h('p.dim.foot', null, `${at ? `Medido às ${new Date(at).toLocaleTimeString('pt-BR')} pelo metrics-server${s ? `, média de ${s} s` : ''}. ` : ''}É só o momento: o cluster não guarda histórico de consumo.`);
}
/** Uso contra o limite e, embaixo, o que foi pedido. */
function gauge(kind, v) {
  const t = TEXT[kind], part = share(v);
  return h('td.use', null, v.used === undefined ? h('span.dim', null, 'sem medição')
    : [h('span.val', null, t(v.used), h('span.dim', null, v.limit ? ` de ${t(v.limit)}` : v.podLimit ? `, limite do pod ${t(v.podLimit)}` : ', sem limite')), ...(part === undefined ? [] : [meter(part, `${LABEL[kind]} em uso`), rate(part)])],
  h('div.dim', null, v.request ? `pede ${t(v.request)}` : 'sem request'));
}
const podTable = (pods, { showPod, showNs, link }) => h('table', null, h('thead', null, h('tr', null, [showNs && 'Namespace', showPod && 'Pod', 'Container', 'CPU', 'Memória'].filter(Boolean).map((t) => h('th', null, t)))),
  h('tbody', null, pods.flatMap((p) => p.containers.map((c, i) => h('tr', null, showNs && h('td', null, i ? '' : p.ns), showPod && h('td', { title: p.name }, i ? '' : link ? link(p) : p.name), h('td', { title: c.name }, c.name), gauge('cpu', c.cpu), gauge('memory', c.memory))))));

/** Barras de uso e de pedido contra o que existe, de um nó ou do cluster. */
function bars(kind, v) {
  const t = TEXT[kind], of = v.seen ?? v.limit, row = (label, n, max, calm, title) => n !== undefined && max > 0 && h('div.bar', { title }, h('span', null, label), meter(n / max, `${LABEL[kind]}: ${label}`, calm), calm ? h('b.rate', null, percent(n / max)) : rate(n / max), h('span.val', null, `${t(n)} de ${t(max)}${kind === 'cpu' ? ' núcleos' : ''}`));
  return [row('Em uso', v.used, of, false, 'O que está sendo consumido agora'), row('Reservado', v.request, v.limit, true, 'Soma dos requests dos pods. É por ela, e não pelo uso, que o Kubernetes decide se cabe mais um pod.'),
    v.used === undefined && h('p.dim', null, 'Uso sem medição.'),
    h('p.dim', null, [v.most ? `Limites somam ${t(v.most)} (${percent(v.most / v.limit)}).` : '', v.capacity ? `Total ${v.seen === undefined ? 'da máquina' : 'das máquinas'}: ${t(v.capacity)}.` : ''].filter(Boolean).join(' '))];
}
const tile = (title, ...kids) => h('section.tile', null, h('h3', null, title), ...kids);

// ---------- aba Consumo ----------
/** data: resposta de /api/usage com nome. link(pod) devolve o nome clicável. */
export function usagePane(data, { single, link }) {
  const why = data.why && h('div.note', null, `Sem medição de CPU e memória: ${data.why}`), seen = data.node?.at ? data.node : data.pods.find((p) => p.at);
  if (data.node) {
    const n = data.node, pods = [...data.pods].sort((a, b) => (total(b.containers, 'memory').used ?? 0) - (total(a.containers, 'memory').used ?? 0));
    return h('div.usage', null, why, data.note && h('div.note', null, data.note), tips(nodeAdvice([n])),
      h('div.tiles', null, KINDS.map((k) => tile(LABEL[k], ...bars(k, n[k]))),
        tile('Nó', h('p', null, state(n)), h('p.dim', null, [n.roles.join(', '), n.type, n.zone, n.version].filter(Boolean).join(' · ')), n.pods !== undefined && h('p', null, `${n.pods}${n.maxPods ? ` de ${n.maxPods}` : ''} pods`), n.swap !== undefined && h('p', null, `Swap em uso: ${TEXT.memory(n.swap)}`))),
      pods.length > 0 && [h('div.ihead', null, h('h2', null, 'Pods neste nó'), h('span.dim', null, 'do maior para o menor uso de memória')), podTable(pods, { showPod: true, showNs: true, link })], stamp(seen?.at, seen?.window));
  }
  if (!data.pods.length) return h('div.empty', null, 'Nenhum pod rodando para medir.');
  const pods = [...data.pods].sort((a, b) => a.name.localeCompare(b.name)), sums = KINDS.map((k) => [k, total(pods.flatMap((p) => p.containers), k)]);
  return h('div.usage', null, why, tips(data.why ? [] : advice(pods)),
    !single && pods.length > 1 && !data.why && h('p.foot', null, h('b', null, `${pods.length} pods juntos: `), sums.map(([k, t]) => `${LABEL[k]} ${t.used === undefined ? 'sem medição' : TEXT[k](t.used)}${t.request ? `, pedem ${TEXT[k](t.request)}` : ''}`).join(' · ')),
    podTable(pods, { showPod: !single, link }), stamp(seen?.at, seen?.window));
}

// ---------- tela Uso do cluster ----------
const state = (n) => [h(`span.${n.ready ? 'good' : 'bad'}`, null, n.ready ? 'Pronto' : 'Fora do ar'), ...n.pressure.map((p) => h('span.bad', null, `, ${p}`)), n.cordoned && h('span.warnc', { title: 'Marcado com cordon' }, ', não recebe pods')].filter(Boolean);
const sorts = new Map(); // ordem escolhida em cada tabela, para sobreviver à atualização
function table(id, cols, rows, redraw) {
  const now = sorts.get(id), col = cols.find((c) => c.label === now?.label), val = (r) => col.value(r);
  const cmp = (a, b) => { const x = val(a), y = val(b); return x === undefined ? 1 : y === undefined ? -1 : now.dir * (typeof x === 'string' ? x.localeCompare(y, undefined, { numeric: true }) : x - y); };
  const list = col ? [...rows].sort(cmp) : rows;
  // Números começam do maior, que é o que se procura; nomes, do A.
  const click = (c) => () => { const first = typeof rows.map(c.value).find((v) => v !== undefined) === 'string' ? 1 : -1; if (now?.label !== c.label) sorts.set(id, { label: c.label, dir: first }); else if (now.dir === first) now.dir = -first; else sorts.delete(id); redraw(); };
  return h('table', null, h('thead', null, h('tr', null, cols.map((c) => h('th', { title: c.title ?? '', onclick: click(c) }, c.label, col === c ? (now.dir > 0 ? ' ▲' : ' ▼') : '')))),
    h('tbody', null, list.map((r) => h('tr', null, cols.map((c) => { const v = c.cell ? c.cell(r) : c.value(r); return v?.tagName === 'TD' ? v : h('td', null, v ?? '—'); })))));
}
const amount = (kind, n) => (n === undefined ? h('span.dim', null, '—') : TEXT[kind](n));

/** open(ref, aba) abre ao lado; goPods(ns) vai para a lista de pods do namespace. */
export function clusterScreen({ data, words, redraw, open, goPods }) {
  const has = (...t) => { const s = t.join(' ').toLowerCase(); return words.every((w) => s.includes(w)); };
  const link = (text, go) => h('a', { href: '#', onclick: (e) => { e.preventDefault(); go(); } }, text);
  const podLink = (p) => link(p.name, () => open({ kind: 'Pod', gv: 'v1', ns: p.ns, name: p.name })), nodeLink = (name) => (name && data.known.nodes ? link(name, () => open({ kind: 'Node', gv: 'v1', name })) : name || '—');
  const { nodes, total: all, spaces, parts, known } = data, control = nodes.filter((n) => n.control), up = nodes.filter((n) => n.ready).length;
  const use = (k) => ({ label: LABEL[k], title: 'Em uso; embaixo, a soma dos requests dos pods do nó', value: (n) => share(n[k]) ?? n[k].used, cell: (n) => {
    const v = n[k], t = TEXT[k], td = usageCell({ used: v.used, part: share(v), title: `${v.used === undefined ? 'Sem medição' : `${t(v.used)} em uso`} de ${t(v.limit ?? 0)} disponíveis para pods${v.capacity ? `; a máquina tem ${t(v.capacity)}` : ''}${v.most ? `; limites somam ${t(v.most)}` : ''}` }, k);
    if (v.request !== undefined) td.append(h('div.dim', null, `reservado ${t(v.request)}${v.limit ? ` (${percent(v.request / v.limit)})` : ''}`));
    return td;
  } });
  const head = (title, ...kids) => h('div.ihead', null, h('h2', null, title), ...kids), none = (t) => h('div.empty', null, t);
  const pick = store.get('topKind', 'memory'), topPods = data.top[pick].filter((p) => has(p.ns, p.name, p.node)).slice(0, 10);
  const shownNodes = nodes.filter((n) => has(n.name, n.roles.join(' '), n.type, n.zone, n.version)), shownSpaces = spaces.filter((s) => has(s.ns)), shownParts = parts.filter((p) => has(p.part, p.name, p.node));
  const podCount = known.pods ? spaces.reduce((n, s) => n + s.pods, 0) : undefined, maxPods = nodes.reduce((n, x) => n + (x.maxPods ?? 0), 0);

  return h('div.inc.usage', null, data.notes.map((n) => h('div.note', null, n)), tips(nodeAdvice(nodes, all)),
    h('div.tiles', null, all && KINDS.map((k) => tile(LABEL[k], ...bars(k, all[k]))),
      known.nodes && tile('Nós', h('p.big', null, `${up} de ${nodes.length}`), h('p.dim', null, `prontos${control.length ? `; ${control.length} do control plane` : ''}`)),
      podCount !== undefined && tile('Pods', h('p.big', null, num(podCount), maxPods ? h('span.dim', null, ` de ${num(maxPods)}`) : ''), h('p.dim', null, `ativos em ${spaces.length} namespaces`))),
    head('Control plane', h('span.dim', null, 'a parte do cluster que recebe os comandos e decide onde cada pod roda')),
    parts.length ? (shownParts.length ? table('parts', [{ label: 'Componente', value: (p) => p.part, cell: (p) => link(p.part, () => open({ kind: 'Pod', gv: 'v1', ns: p.ns, name: p.name })) }, { label: 'Nó', value: (p) => p.node, cell: (p) => nodeLink(p.node) },
      { label: 'Estado', value: (p) => (p.ready ? 'Pronto' : 'Fora do ar'), cell: (p) => h('td', { className: p.ready ? 'good' : 'bad' }, p.ready ? 'Pronto' : 'Fora do ar') }, { label: 'CPU', value: (p) => p.cpu.used, cell: (p) => amount('cpu', p.cpu.used) },
      { label: 'Memória', value: (p) => p.memory.used, cell: (p) => amount('memory', p.memory.used) }, { label: 'Reinícios', value: (p) => p.restarts }], shownParts, redraw) : none('Nada passa no filtro.'))
      : h('p.dim.foot', null, control.length ? `Os nós do control plane (${control.map((n) => n.name).join(', ')}) estão na tabela abaixo. Os componentes dele não aparecem como pods${known.pods ? ': em alguns clusters, como os k3s, eles rodam direto na máquina.' : ' porque seu usuário não pode listá-los.'}`
        : known.pods && known.nodes ? 'Este cluster não mostra o control plane. Em serviços gerenciados, como AKS, EKS e GKE, ele fica com o provedor, e o metrics-server não consegue medi-lo.' : 'Seu usuário não tem permissão para ver o control plane.'),
    known.nodes && [head('Nós', h('span.dim', null, `${nodes.length}`)), shownNodes.length ? table('nodes', [{ label: 'Nó', value: (n) => n.name, cell: (n) => h('td', { title: [n.name, n.type, n.zone, n.version].filter(Boolean).join(' · ') }, nodeLink(n.name)) },
      { label: 'Papel', value: (n) => n.roles.join(', '), cell: (n) => n.roles.join(', ') || h('span.dim', null, '—') }, { label: 'Estado', value: (n) => (n.ready ? `Pronto${n.pressure.join()}${n.cordoned}` : 'Fora do ar'), cell: (n) => h('td', null, state(n)) },
      use('cpu'), use('memory'), { label: 'Pods', value: (n) => n.pods, cell: (n) => (n.pods === undefined ? '—' : `${n.pods}${n.maxPods ? ` de ${n.maxPods}` : ''}`) },
      ...(nodes.some((n) => n.swap !== undefined) ? [{ label: 'Swap', value: (n) => n.swap, cell: (n) => amount('memory', n.swap) }] : []), { label: 'Idade', value: (n) => Date.now() - Date.parse(n.created), cell: (n) => age(n.created) }], shownNodes, redraw) : none('Nada passa no filtro.')],
    data.top[pick].length > 0 && [head('Pods que mais usam', KINDS.map((k) => h(`button${k === pick ? '.on' : ''}`, { ariaPressed: String(k === pick), onclick: () => { store.set('topKind', k); redraw(); } }, LABEL[k]))),
      topPods.length ? h('table', null, h('thead', null, h('tr', null, ['Pod', 'Namespace', 'Nó', 'CPU', 'Memória'].map((t) => h('th', null, t)))), h('tbody', null, topPods.map((p) => h('tr', null, h('td', { title: p.name }, podLink(p)), h('td', null, p.ns), h('td', null, nodeLink(p.node)),
        KINDS.map((k) => h('td', { title: p[k].request ? `pede ${TEXT[k](p[k].request)}` : '' }, amount(k, p[k].used))))))) : none('Nada passa no filtro.')],
    spaces.length > 0 && [head('Por namespace'), shownSpaces.length ? table('spaces', [{ label: 'Namespace', value: (s) => s.ns, cell: (s) => link(s.ns, () => goPods(s.ns)) }, { label: 'Pods', value: (s) => s.pods },
      ...KINDS.flatMap((k) => [{ label: LABEL[k], value: (s) => s[k].used, cell: (s) => amount(k, s[k].used) }, { label: `${LABEL[k]} reservada`, title: 'Soma dos requests', value: (s) => s[k].request, cell: (s) => amount(k, s[k].request) }])], shownSpaces, redraw) : none('Nada passa no filtro.')],
    stamp(data.at, data.window), nodes.length > 0 && h('p.dim.foot', null, 'As porcentagens são sobre o que cada nó oferece aos pods (alocável), como no kubectl top node. Esse valor é menor que o total da máquina, porque uma parte fica com o sistema. O metrics-server mede só CPU e memória: disco e rede não aparecem aqui.'));
}

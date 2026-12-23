// Tela Incidentes: problemas com causa provável e a linha do tempo do que aconteceu.
import { age, h, store } from './ui.js';

const LEVEL = { fora: 'Fora do ar', degradado: 'Degradado', atencao: 'Atenção' };
const TYPE = { inicio: ['Problema', 'bad'], falha: ['Falha', 'warnc'], mudanca: ['Mudança', 'chg'], normal: ['Normal', 'dim'] };
const PERIODS = [[1, 'Última 1 h'], [6, 'Últimas 6 h'], [24, 'Últimas 24 h'], [168, 'Últimos 7 dias']];
const ROWS = 400;
const open = new Set(), closed = new Set(); // o que a pessoa abriu ou fechou, para não mudar a cada atualização
let scope = null, all = false;

export function resetIncidents() { open.clear(); closed.clear(); scope = null; all = false; }

const time = (ts, sec) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', ...(sec && { second: '2-digit' }) });
const isToday = (ts) => new Date(ts).toDateString() === new Date().toDateString();
const day = (ts) => new Date(ts).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
const when = (ts) => (isToday(ts) ? time(ts) : `${day(ts)} ${time(ts)}`);
const full = (ts) => new Date(ts).toLocaleString('pt-BR');
function before(at, since) {
  const m = Math.round((Date.parse(since) - Date.parse(at)) / 60_000);
  return m < 1 ? 'no mesmo minuto' : m < 120 ? `${m} min antes` : `${Math.round(m / 60)} h antes`;
}

/** ai: { ready, ask(problema?), answers(problema?) }, dos agentes de IA; sem agente ativo, `ready` é falso e nada muda na tela.
 *  data: resposta de /api/incidents. openRef(ref, aba, opções) abre o componente ao lado; canOpen diz se o tipo existe aqui. */
export function incidentView({ data, words, showNs, where, openRef, canOpen, redraw, ai }) {
  const has = (...parts) => { const t = parts.join(' ').toLowerCase(); return words.every((w) => t.includes(w)); };
  const label = (r) => `${r.kind} ${showNs && r.ns ? `${r.ns}/` : ''}${r.name}`;
  const link = (r) => (canOpen(r) ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); openRef(r); } }, label(r)) : label(r));
  const part = (title, ...kids) => h('section', null, h('h3', null, title), ...kids);
  const bullets = (l) => h('ul', null, l.map((t) => h('li', null, t)));

  const problems = data.problems.filter((p) => has(LEVEL[p.level], p.title, p.cause, p.target.kind, p.target.ns, p.target.name, ...p.pods));
  const card = (p, n) => {
    const x = p.excerpt, isOpen = open.has(p.id) || (n === 0 && !closed.has(p.id));
    const more = h('div.pmore', null,
      p.evidence.length > 0 && part('Evidência', bullets(p.evidence)),
      p.usage?.length > 0 && part('Consumo agora', bullets(p.usage)),
      x && part(`Fim do log de ${x.pod}${x.previous ? ', antes de cair' : ''}`, x.lines.length ? h('pre', null, x.lines.join('\n')) : h('p.dim', null, x.missing ?? 'O log está vazio.')),
      p.suspects.length > 0 ? part(p.lastOnly ? 'Mudou nas 24 h antes da última queda' : 'Mudou antes de começar', h('ul', null, p.suspects.map((s) => h('li', { title: full(s.at) }, h('b', null, before(s.at, p.since)), ` · ${s.title} · `, s.target ? link(s.target) : '', s.detail && h('div.dim', null, s.detail)))))
        : p.traced && part(p.lastOnly ? 'Mudou nas 24 h antes da última queda' : 'Mudou antes de começar', h('p.dim', null, 'Não achei deploy nem mudança de configuração deste componente nas 24 h anteriores.')),
      part('Próximo passo', bullets(p.next)),
      p.pods.length > 1 && part('Pods afetados', h('p', null, p.pods.slice(0, 12).flatMap((name, i) => [i ? ', ' : '', canOpen({ kind: 'Pod', gv: 'v1' }) ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); openRef({ kind: 'Pod', gv: 'v1', name, ns: p.target.ns }); } }, name) : name]), p.pods.length > 12 && ` e mais ${p.pods.length - 12}`)),
      ai.answers(p),
      h('div.chips', null,
        ai.ready && h('button.primary', { onclick: () => ai.ask(p) }, 'Analisar com IA'),
        canOpen(p.target) && h('button', { onclick: () => openRef(p.target) }, `Abrir ${p.target.kind}`),
        p.pod && p.target.kind !== 'Pod' && canOpen({ kind: 'Pod', gv: 'v1' }) && h('button', { onclick: () => openRef({ kind: 'Pod', gv: 'v1', name: p.pod, ns: p.target.ns }) }, 'Abrir pod'),
        p.log && h('button', { onclick: () => openRef({ kind: 'Pod', gv: 'v1', name: p.pod, ns: p.target.ns }, 'logs', { previous: x?.previous }) }, 'Ver log completo'),
        h('button', { onclick: () => { scope = { keys: p.keys, label: label(p.target) }; redraw(); document.querySelector('#line')?.scrollIntoView({ block: 'start' }); } }, 'Só isto na linha do tempo')));
    const el = h('details.prob', { open: isOpen },
      h('summary', { onclick: () => { const to = !el.open; open[to ? 'add' : 'delete'](p.id); closed[to ? 'delete' : 'add'](p.id); } },
        h(`span.lvl.${p.level}`, null, LEVEL[p.level]),
        h('div', null, h('b', null, p.title), ' ', h('span.dim', null, `${label(p.target)}${p.container && p.container !== p.target.name ? ` · container ${p.container}` : ''}`), h('p', null, h('span.dim', null, 'Causa provável: '), p.cause)),
        h('div.pside', null, p.affected && h('div', null, `${p.affected.pods} de ${p.affected.total} pod${p.affected.total === 1 ? '' : 's'}`), p.since && h('div.dim', { title: full(p.since) }, `${p.lastOnly ? 'última queda' : 'desde'} ${when(p.since)} (${age(p.since)})`))),
      more);
    return el;
  };

  const hours = store.get('incHours', 24), normal = store.get('incNormal', false), from = Date.parse(data.at) - hours * 3_600_000;
  const inPeriod = data.timeline.filter((i) => Date.parse(i.last) >= from && (!scope || scope.keys.includes(i.key)));
  const items = inPeriod.filter((i) => (normal || i.type !== 'normal') && has(TYPE[i.type][0], i.title, i.detail, i.reason, i.target?.kind, i.target?.ns, i.target?.name));
  const hidden = normal ? 0 : inPeriod.filter((i) => i.type === 'normal').length;
  let last = '';
  const rows = items.slice(0, all ? undefined : ROWS).flatMap((i) => {
    const d = new Date(i.at).toDateString(), head = d === last ? [] : [h('tr.day', null, h('td', { colSpan: 4 }, isToday(i.at) ? 'Hoje' : new Date(i.at).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' })))];
    last = d;
    const [type, cls] = TYPE[i.type], until = Date.parse(i.last) - Date.parse(i.at) > 60_000 && `até ${when(i.last)}`;
    const extra = [i.count > 1 && `${i.count} vezes`, i.objects > 1 && `em ${i.objects} ${i.target?.kind === 'Pod' ? 'pods' : 'objetos'}`, until].filter(Boolean).join(', ');
    return [...head, h(`tr${i.type === 'inicio' ? '.start' : ''}`, null, h('td', { title: full(i.at) }, time(i.at, true)), h('td', { className: cls }, type),
      h('td', { title: i.target ? label(i.target) : '' }, i.target ? link(i.target) : ''), h('td.wrap', null, h('b', null, i.title), extra && h('span.dim', null, `  ${extra}`), i.detail && h('div.dim', null, i.detail)))];
  });

  const counts = Object.keys(LEVEL).map((l) => [l, data.problems.filter((p) => p.level === l).length]).filter(([, n]) => n);
  const period = h('select', { ariaLabel: 'Período da linha do tempo', onchange: () => { store.set('incHours', Number(period.value)); redraw(); } }, PERIODS.map(([v, t]) => h('option', { value: v, selected: v === hours }, t)));
  return h('div.inc', null,
    ...data.notes.map((n) => h('div.note', null, n)),
    h('div.ihead', null, h('h2', null, 'Problemas'), h('span.dim', null, counts.map(([l, n]) => `${n} ${LEVEL[l].toLowerCase()}`).join(' · ')), h('span.grow'), h('span.dim', { title: full(data.at) }, `Analisado às ${time(data.at, true)}`), ai.ready && data.problems.length > 1 && h('button', { onclick: () => ai.ask() }, 'Analisar tudo com IA')),
    ai.answers(),
    ...(problems.length ? problems.map(card) : [h('div.empty', null, data.problems.length ? 'Nenhum problema passa no filtro.' : `Nenhum problema encontrado ${where}. Verifiquei ${data.checked.pods} pods e ${data.checked.services} Services.`)]),
    data.checked.usage && h('p.dim.foot', null, `Sem CPU e memória no diagnóstico: ${data.checked.usage}`),
    data.idle.length > 0 && h('p.dim.foot', null, `Com zero réplicas, então ninguém atende: ${data.idle.slice(0, 8).map((r) => `${showNs ? `${r.ns}/` : ''}${r.name}`).join(', ')}${data.idle.length > 8 ? ` e mais ${data.idle.length - 8} Services` : ''}. Se não foi de propósito, aumente as réplicas.`),
    h('div.ihead', { id: 'line' }, h('h2', null, 'Linha do tempo'), scope && h('button.on', { title: 'Mostrar tudo de novo', onclick: () => { scope = null; redraw(); } }, `Só ${scope.label} ✕`), h('span.grow'),
      h('label', { title: 'Criação de pods, download de imagens e outros eventos de rotina' }, h('input', { type: 'checkbox', checked: normal, onchange: (e) => { store.set('incNormal', e.target.checked); redraw(); } }), 'Eventos de rotina'), period),
    rows.length ? h('table.line', null, h('thead', null, h('tr', null, ['Hora', 'Tipo', 'Onde', 'O que aconteceu'].map((t) => h('th', null, t)))), h('tbody', null, rows))
      : h('div.empty', null, `Nenhuma mudança ou falha neste período.${hidden ? ` Há ${hidden} evento${hidden === 1 ? '' : 's'} de rotina.` : ''}`),
    rows.length > 0 && items.length > ROWS && !all && h('div.empty', null, h('button', { onclick: () => { all = true; redraw(); } }, `Mostrar os ${items.length} acontecimentos`)),
    h('p.dim.foot', null, 'O cluster costuma guardar eventos por cerca de 1 hora. Deploys, quedas e mudanças de configuração vão mais longe, mas de cada ConfigMap ou Secret só se conhece a criação e a última mudança.'));
}

// Tela Análises com IA: escolher o alvo e o tipo, perguntar e ler as respostas. O envio e as respostas ficam em ai.js.
import { api, h, picker, toast } from './ui.js';
import { aiReady, openAgents, openStudy, studiesOf } from './ai.js';
import { topicsFor } from './topics.js';

const LISTED = new Set(['deployments', 'statefulsets', 'daemonsets', 'cronjobs']);
const closed = new Set(), open = new Set(); // o que a pessoa fechou ou abriu
let aim = { ctx: '', scope: '', ref: null }, topicId = 'geral', reading = null, form = null;
const question = h('textarea', { rows: 2, maxLength: 4000 });

const same = (a) => a.ctx === aim.ctx && a.scope === aim.scope;
/** Escolhe o alvo da próxima análise. ref: { kind, gv, resource, ns, name }, ou nulo para tudo o que está selecionado no topo. */
export function aimAt(to) { stopReading(); aim = to; form = null; }
/** Quem saiu da tela não espera mais a janela de envio. */
export function stopReading() { reading?.abort(); reading = null; }
const nameOf = (ref, ns) => (ref ? `${ref.kind} ${ref.ns ? `${ref.ns}/` : ''}${ref.name}` : ns ? `Namespace ${ns}` : 'O cluster todo');

/** Deployments, StatefulSets, DaemonSets e CronJobs para escolher; os outros tipos entram pelo botão no próprio componente. */
async function workloads(ctx, ns, kinds) {
  const got = await Promise.allSettled(kinds.filter((k) => LISTED.has(k.resource) && /^(apps|batch)\//.test(k.gv)).map(async (k) => (await api('list', { ctx: ctx.id, gv: k.gv, resource: k.resource, ns })).rows.map((r) => ({ kind: k.kind, gv: k.gv, resource: k.resource, ns: r.ns, name: r.name }))));
  if (got.length && got.every((r) => r.status === 'rejected')) throw got[0].reason;
  return got.flatMap((r) => r.value ?? []).sort((a, b) => a.name.localeCompare(b.name) || a.ns.localeCompare(b.ns));
}

function newForm({ ctx, ns, kinds, redraw }) {
  const { ref } = aim, topics = topicsFor(ref), over = nameOf(ref, ns);
  if (!topics.some((t) => t.id === topicId)) topicId = topics[0].id;
  const label = h('span'), go = h('button.primary', { type: 'submit' }, 'Montar o texto'), err = h('div.error', { role: 'alert', hidden: true });
  const wording = () => { const { ask } = topics.find((t) => t.id === topicId); label.textContent = ask ? 'O que você quer saber?' : 'Quer perguntar algo? (opcional)'; question.placeholder = ask ? 'Exemplo: por que este serviço reinicia toda madrugada?' : 'Exemplo: dá para reduzir a memória? A resposta vem antes do resto da análise.'; };
  const same = (a, b) => a === b || (a && b && a.kind === b.kind && a.ns === b.ns && a.name === b.name);
  const target = h('button.pick', { type: 'button', onclick: async (e) => {
    let list = null;
    const redrawList = picker(e.currentTarget, { placeholder: 'Buscar componente…', onPick: (to) => { aimAt({ ...aim, ref: to }); redraw(); }, items: () => [
      { value: null, current: !ref, label: nameOf(null, ns), search: `${ns} tudo cluster namespace` },
      ...(ref && !list?.some((w) => same(w, ref)) ? [{ value: ref, current: true, label: ref.name, search: `${ref.kind} ${ref.ns} ${ref.name}`, extra: () => h('span.dim', null, ref.kind) }] : []),
      ...(list ?? []).map((w) => ({ value: w, current: !!same(w, ref), label: ns ? w.name : `${w.ns}/${w.name}`, search: `${w.kind} ${w.ns} ${w.name}`, extra: () => h('span.dim', null, w.kind) }))] });
    try { list = await workloads(ctx, ns, kinds); if (!document.querySelector('#pop').hidden) redrawList(); } catch (x) { toast(x.message); }
  } }, h('small', null, 'O que analisar'), h('b', null, over));
  const el = h('form.new', { onsubmit: async (e) => {
    e.preventDefault(); err.hidden = true;
    const topic = topics.find((t) => t.id === topicId);
    if (topic.ask && !question.value.trim()) { err.textContent = 'Escreva a pergunta.'; err.hidden = false; question.focus(); return; }
    const ac = reading = new AbortController();
    go.disabled = true; go.textContent = 'Lendo o cluster…';
    try { await openStudy({ ctx, ns, ref, over, topic, question: question.value.trim(), redraw, onSent: () => { question.value = ''; } }, ac.signal); } catch (x) { if (!ac.signal.aborted) { err.textContent = x.message; err.hidden = false; } }
    go.disabled = false; go.textContent = 'Montar o texto';
  } }, h('h2', null, 'Nova análise'), target, h('p.dim', null, 'Para analisar um Service, um Ingress ou outro tipo, abra-o no menu e clique em Analisar com IA.'),
  h('fieldset.topics', null, h('legend', null, 'Tipo de análise'), topics.map((t) => h('label', null, h('input', { type: 'radio', name: 'topic', checked: t.id === topicId, onchange: () => { topicId = t.id; wording(); } }), h('b', null, t.title), h('span', null, t.what)))),
  h('label.field', null, label, question), err, h('div.rowx', null, go, h('span.dim', null, 'Nada é enviado ainda: no próximo passo você confere o texto e escolhe os agentes.')));
  wording();
  return el;
}

/** kinds: os tipos do cluster. redraw(): desenha a tela de novo. */
export function analysesView({ ctx, ns, kinds, redraw }) {
  if (!aiReady()) return h('div.empty', null, h('p', null, 'As análises usam agentes de IA, e nenhum está ativo.'), h('button.primary', { onclick: () => openAgents() }, 'Abrir Agentes de IA'));
  if (!same({ ctx: ctx.id, scope: ns })) aimAt({ ctx: ctx.id, scope: ns, ref: null }); // mudou o contexto ou o namespace no topo
  form ??= newForm({ ctx, ns, kinds, redraw });
  const list = studiesOf(ctx);
  return h('div.study', null, form, list.length > 0 && h('h2', null, 'Análises pedidas'),
    list.map((x, n) => {
      const el = h('details.done', { open: open.has(x.id) || (n === 0 && !closed.has(x.id)) }, h('summary', { onclick: () => { const to = !el.open; open[to ? 'add' : 'delete'](x.id); closed[to ? 'delete' : 'add'](x.id); } },
        h('div', null, h('b', null, x.title), ' ', h('span.dim', null, x.over), x.question && h('p', null, h('span.dim', null, 'Pergunta: '), x.question)), h('span.dim', { title: new Date(x.at).toLocaleString('pt-BR') }, new Date(x.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }))), x.el);
      return el;
    }),
    h('p.dim', null, list.length ? 'As análises somem ao recarregar a página. Use Copiar para guardar uma resposta.' : 'Nenhuma análise pedida neste contexto ainda.'));
}

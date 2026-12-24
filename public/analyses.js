// Tela Análises com IA: escolher o tipo, perguntar e ler as respostas. O envio e as respostas ficam em ai.js.
import { h } from './ui.js';
import { aiReady, nameOf, openAgents, openStudy, studiesOf } from './ai.js';
import { topicsFor } from './topics.js';

const closed = new Set(), open = new Set(); // o que a pessoa fechou ou abriu
let aim = { ctx: '', ref: null }, here = '', topicId = 'geral', reading = null, form = null;
const question = h('textarea', { rows: 2, maxLength: 4000 });

/** Alvo da próxima análise. ref: { kind, gv, resource, ns, name }, ou nulo para o cluster ou os namespaces citados na pergunta. */
export function aimAt(to) { stopReading(); aim = to; form = null; }
/** Quem saiu da tela não espera mais a janela de envio. */
export function stopReading() { reading?.abort(); reading = null; }

function newForm({ ctx, redraw }) {
  const { ref } = aim, topics = topicsFor(ref);
  if (!topics.some((t) => t.id === topicId)) topicId = topics[0].id;
  const label = h('span'), go = h('button.primary', { type: 'submit' }, 'Montar o texto'), err = h('div.error', { role: 'alert', hidden: true });
  const wording = () => { const { ask } = topics.find((t) => t.id === topicId); label.textContent = ask ? 'O que você quer saber?' : 'Quer perguntar algo? (opcional)'; question.placeholder = ask ? ref ? 'Exemplo: por que ele reinicia toda madrugada?' : 'Exemplo: por que o namespace pagamentos está lento?' : `Exemplo: dá para reduzir a memória${ref ? '' : ' no namespace pagamentos'}? A resposta vem antes do resto da análise.`; };
  const target = ref ? h('div.rowx', null, h('span', null, 'Vou analisar ', h('b', null, nameOf(ref))), h('button', { type: 'button', onclick: () => { aimAt({ ctx: ctx.id, ref: null }); redraw(); } }, 'Analisar o cluster todo'))
    : h('p.dim', null, 'A análise olha o cluster todo. Para ver só um namespace, cite o nome dele na pergunta. Para um componente, abra-o no menu e clique em Analisar com IA.');
  const el = h('form.new', { onsubmit: async (e) => {
    e.preventDefault(); err.hidden = true;
    const topic = topics.find((t) => t.id === topicId);
    if (topic.ask && !question.value.trim()) { err.textContent = 'Escreva a pergunta.'; err.hidden = false; question.focus(); return; }
    const ac = reading = new AbortController();
    go.disabled = true; go.textContent = 'Lendo o cluster…';
    try { await openStudy({ ctx, here, ref, topic, question: question.value.trim(), redraw, onSent: () => { question.value = ''; } }, ac.signal); } catch (x) { if (!ac.signal.aborted) { err.textContent = x.message; err.hidden = false; } }
    go.disabled = false; go.textContent = 'Montar o texto';
  } }, h('h2', null, 'Nova análise'), target,
  h('fieldset.topics', null, h('legend', null, 'Tipo de análise'), topics.map((t) => h('label', null, h('input', { type: 'radio', name: 'topic', checked: t.id === topicId, onchange: () => { topicId = t.id; wording(); } }), h('b', null, t.title), h('span', null, t.what)))),
  h('label.field', null, label, question), err, h('div.rowx', null, go, h('span.dim', null, 'Nada é enviado ainda: no próximo passo você confere o texto e escolhe os agentes.')));
  wording();
  return el;
}

/** ns: o namespace aberto nas outras telas. redraw(): desenha a tela de novo. */
export function analysesView({ ctx, ns, redraw }) {
  if (!aiReady()) return h('div.empty', null, h('p', null, 'As análises usam agentes de IA, e nenhum está ativo.'), h('button.primary', { onclick: () => openAgents() }, 'Abrir Agentes de IA'));
  here = ns;
  if (ctx.id !== aim.ctx) aimAt({ ctx: ctx.id, ref: null });
  form ??= newForm({ ctx, redraw });
  const list = studiesOf(ctx);
  return h('div.study', null, form, list.length > 0 && h('h2', null, 'Análises pedidas'),
    list.map((x, n) => {
      const el = h('details.done', { open: open.has(x.id) || (n === 0 && !closed.has(x.id)) }, h('summary', { onclick: () => { const to = !el.open; open[to ? 'add' : 'delete'](x.id); closed[to ? 'delete' : 'add'](x.id); } },
        h('div', null, h('b', null, x.title), ' ', h('span.dim', null, x.over), x.question && h('p', null, h('span.dim', null, 'Pergunta: '), x.question)), h('span.dim', { title: new Date(x.at).toLocaleString('pt-BR') }, new Date(x.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }))), x.el);
      return el;
    }),
    h('p.dim', null, list.length ? 'As análises somem ao recarregar a página. Use Copiar para guardar uma resposta.' : 'Nenhuma análise pedida neste contexto ainda.'));
}

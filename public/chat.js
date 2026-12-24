// Chat com IA: o botão flutuante, o painel lateral, a conversa e o histórico. O cadastro dos agentes e a janela de conferência ficam em ai.js.
// Regra de envio: dado novo do cluster só sai depois de a pessoa ver o texto. Perguntas seguintes usam o mesmo texto já conferido.
import { $, api, copy, h, picker, post, store, toast } from './ui.js';
import { activeAgents, aiReady, anyAgent, choices, defaultAgent, loadModels, makeDefault, modelsOf, openAgents, openCrew, openVault, refresh, review, savedChats, send, vaultOpen } from './ai.js';
import { brief, dossier, redact } from './brief.js';
import { blocks, inline } from './markdown.js';
import { CREW, LEAST, goal, joinText, outside, planText, readPlan, sections, taskText } from './crew.js';
import { history, lastPicks, replies, resolve, same, signed } from './talk.js';
import { joinSurveys, needsLogs, spacesIn, startsOn, topicsFor, wantsAll } from './topics.js';

const LIMIT = 2_500_000, BUDGET = 190_000, OLD = 30 * 60_000; // tamanho de uma conversa guardada e de um pedido; idade em que os dados pedem releitura
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const short = (name) => name.replace(/^kube-user@/, '');
const nameOf = (ref) => `${ref.kind} ${ref.ns ? `${ref.ns}/` : ''}${ref.name}`;
const panel = $('#chat'), fab = $('#chatBtn');
const live = new Map(); // conversas abertas nesta página, inclusive as que ainda esperam resposta
let where = () => ({}), chat = null, listing = false, wasOpen = false; // listing: o histórico está na tela
const reopen = store.get('chatOpen', false); // como estava antes de recarregar a página

function when(ts) {
  const d = new Date(ts), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ts).setHours(0, 0, 0, 0)) / 86_400_000), hour = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return `${days === 0 ? 'hoje' : days === 1 ? 'ontem' : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' })} às ${hour}`;
}
/** Botão que só age no segundo clique. */
function twice(label, sure, act) {
  let on = false;
  const b = h('button', { type: 'button', onblur: () => { on = false; b.textContent = label; }, onclick: (e) => { e.stopPropagation(); if (!on) { on = true; b.textContent = sure; return; } act(); } }, label);
  return b;
}

// ---------- conversa ----------
/** ref: um componente; problem: { id, ns }, um problema da tela Incidentes (sem id, todos). Sem os dois, o cluster ou os namespaces citados.
 *  turns: [{ at, mode, ask, question, text?, over?, answers }]. `text` é o que foi conferido e enviado, só quando o cluster foi lido.
 *  to: quem responde, [{ id, model }]; nulo enquanto vale o padrão. */
const fresh = (ctx, about = {}) => ({ id: crypto.randomUUID(), ctx: ctx && { id: ctx.id, name: ctx.name, env: ctx.env }, ref: null, problem: null, spaces: [], over: '', title: '', last: Date.now(), ips: new Map(), hosts: [], turns: [], to: null, typed: '', ...about });
const dataOf = (c, turns = c.turns) => turns.findLast((t) => t.text);
const busy = (c) => c.turns.some((t) => t.answers.some((a) => a.ac));
/** Quem responde a próxima pergunta desta conversa. */
const answering = (c) => { const on = resolve(c?.to, choices()); return on.length ? on : [defaultAgent()].filter(Boolean); };
const choice = (l) => l.map(({ id, model }) => ({ id, model }));

function plain(c) {
  const turns = c.turns.map(({ at, mode, ask, question, text, over, answers }) => ({ at, mode, ask, question, text, over, answers: answers.map(({ agent, check, reply, error, lead, odd, steps }) => ({ agent, check, reply, error, lead, odd, steps: steps?.map((s) => ({ agent: s.agent, task: s.task, parts: s.parts, reply: s.reply, error: s.error })) })) }));
  let size = JSON.stringify(turns).length;
  for (const t of turns.filter((x) => x.text).slice(0, -1)) { if (size < LIMIT) break; size -= t.text.length; t.text = '(este texto não foi guardado: a conversa ficou grande demais)'; }
  const { id, ctx, ref, problem, spaces, over, title, last, hosts } = c;
  return { id, ctx, ref, problem, spaces, over, title, last, hosts, ips: [...c.ips], turns };
}
/** Guarda no cofre. Uma gravação por vez, para uma antiga não ficar por cima da nova. */
function save(c) {
  c.saving = (c.saving ?? Promise.resolve()).then(async () => {
    if (c.gone) return;
    try { await post('ai/chat/save', { chat: plain(c) }); c.unsaved = ''; } catch (e) { c.unsaved = e.status === 423 ? 'locked' : e.message; }
    if (c === chat) drawFoot();
  });
}
async function remove(c) {
  c.gone = true; c.reading?.abort(); stop(c); live.delete(c.id);
  await c.saving;
  await post('ai/chat/remove', { id: c.id }); await recount();
  if (c === chat) chat = fresh(where().ctx);
  draw();
}
/** Sem agente ativo, o botão do chat só fica enquanto houver conversa guardada. */
const recount = async () => { if (!aiReady()) await refresh(); };
const stop = (c) => { for (const t of c.turns) for (const a of t.answers) a.ac?.abort(); };

/** Dados conferidos e a conversa até aqui. */
function body(c, turn, a) {
  const before = c.turns.slice(0, c.turns.indexOf(turn)), { text } = dataOf(c, [...before, turn]);
  if (a.check) return [text, ...replies(turn).map((r) => `\n===== Análise de ${signed(r.agent)} =====\n${r.reply.text}`)].join('\n');
  return [text, ...history(before, a.agent, BUDGET - text.length)].join('\n');
}
/** Quem recebe os dados ainda está ativo e no endereço que a pessoa conferiu? */
function cleared(c, pick) {
  const agent = resolve([pick], choices())[0];
  if (!agent) throw new Error(pick.id === CREW ? `O Orquestrador está inativo: precisa de pelo menos ${LEAST} modelos de agentes ativos. Marque quem participa em Agentes de IA.` : 'Este agente foi desativado ou removido. Escolha outro modelo e pergunte de novo.');
  // Um agente que mudou de endereço não recebe dados que foram conferidos para outro.
  if (outside(agent).some((host) => !c.hosts.includes(host))) throw new Error('O endereço deste agente mudou. Faça a pergunta de novo para conferir o envio.');
  return agent;
}
/** Orquestrador: divide, manda cada tarefa ao mesmo tempo e junta. Ao tentar de novo, só refaz o que faltou. */
async function runCrew(c, turn, a, crew, signal) {
  const spent = a.spent ??= { in: 0, out: 0 }, { chief } = crew, topic = ['livre', 'continuar'].includes(turn.mode) ? undefined : turn.mode;
  const call = async (who, req) => {
    const agent = cleared(c, who), r = await send('ai/ask', { id: agent.id, model: agent.model, ...req }, signal);
    spent.in += r.in ?? 0; spent.out += r.out ?? 0;
    return r;
  };
  const stage = (s) => { a.stage = s; a.from = Date.now(); a.paint?.(); };
  const before = c.turns.slice(0, c.turns.indexOf(turn)), { text } = dataOf(c, [...before, turn]), data = sections(text), question = goal(turn), past = (room) => history(before, a.agent, room);
  const at = Date.now();
  a.lead = signed(chief);
  if (!a.steps) {
    stage('Dividindo o trabalho');
    const base = planText(crew, data, []), plan = readPlan((await call(chief, { mode: 'planejar', topic, text: [base, ...past(BUDGET - base.length)].join('\n'), question })).text, crew, data);
    a.odd = !plan;
    a.steps = (plan ?? []).map(({ who: { id, name, model }, task, parts }) => ({ agent: { id, name, model }, task, parts }));
  }
  let last;
  if (a.steps.length) {
    stage('A equipe está trabalhando');
    await Promise.all(a.steps.filter((s) => !s.reply).map(async (s) => {
      s.busy = true; s.error = undefined; a.paint?.();
      try { const { text: said, ms } = await call(s.agent, { mode: 'tarefa', topic, text: taskText(data, s.parts), question, task: s.task }); s.reply = { text: said, ms }; } catch (e) { s.error = signal.aborted ? 'Cancelado.' : e.message; }
      s.busy = false; a.paint?.();
    }));
    signal.throwIfAborted();
    if (!a.steps.some((s) => s.reply)) throw new Error('Nenhum modelo da equipe respondeu. Abra as tarefas para ver o motivo.');
    stage('Juntando as respostas');
    last = await call(chief, { mode: 'juntar', topic, text: joinText(text, a.steps, past, BUDGET), question });
  } else {
    stage(`${signed(chief)} está respondendo`);
    last = await call(chief, { mode: turn.mode, text: body(c, turn, a), question: turn.question || undefined });
  }
  return { text: last.text, model: '', ms: Date.now() - at, ...spent, cut: last.cut };
}
async function run(c, turn, a) {
  const ac = a.ac = new AbortController();
  a.reply = undefined; a.error = undefined; a.from = Date.now();
  const timer = setInterval(() => a.paint?.(), 1000);
  a.paint?.(); sync(c, turn);
  try {
    const agent = cleared(c, a.agent);
    if (agent.team) a.reply = await runCrew(c, turn, a, agent, ac.signal);
    else {
      const { text, model, ms, in: used, out, cut } = await send('ai/ask', { id: agent.id, model: agent.model, mode: a.check ? (turn.mode === 'analisar' ? 'comparar' : 'conferir') : turn.mode, text: body(c, turn, a), question: turn.question || undefined }, ac.signal);
      a.reply = { text, model, ms, in: used, out, cut };
    }
  } catch (e) { a.error = ac.signal.aborted ? 'Cancelado.' : e.message; }
  clearInterval(timer); a.ac = null; c.last = Date.now();
  if (c.gone) return;
  a.paint?.(); sync(c, turn); save(c);
  if (panel.hidden) fab.classList.add('new');
}
const sync = (c, turn) => { turn.sync?.(); if (c === chat) drawFoot(); };

function begin(c, turn, to) {
  c.typed = ''; c.again = false; c.seed = null; c.last = Date.now(); c.to = choice(to);
  c.title ||= turn.ask && !c.problem ? `${turn.ask}: ${c.over}` : turn.ask || turn.question.slice(0, 100);
  c.turns.push({ at: Date.now(), ...turn, answers: to.map(({ id, name, model }) => ({ agent: { id, name, model } })) });
  live.set(c.id, c); chat = c; listing = false;
  const t = c.turns.at(-1);
  if (panel.hidden) openChat(); else draw();
  for (const a of t.answers) run(c, t, a);
  save(c);
  t.el?.scrollIntoView({ block: 'start' });
}

// ---------- leitura do cluster ----------
/** Namespaces que a pergunta pede. Sem citar nenhum, os mesmos de antes. */
function aim(c, q) {
  if (c.ref || c.problem || wantsAll(q)) return [];
  const all = c.names?.all, found = spacesIn(q, all ?? [where().ns, ...c.spaces].filter(Boolean), !!all);
  return found.length ? found : c.spaces;
}
async function learnNames(c, signal) {
  if (c.ref || c.problem || Date.now() - (c.names?.at ?? 0) < 60_000) return;
  const all = await api('namespaces', { ctx: c.ctx.id }, signal).catch(() => null); // sem permissão, vale "namespace x"
  signal.throwIfAborted();
  c.names = { at: Date.now(), all };
}
const listed = (l) => new Intl.ListFormat('pt-BR').format(l);
/** O que há para enviar: { over, parts, notes, compose }. */
async function gather(c, spaces, signal, logs) {
  if (c.problem) {
    const { id, ns } = c.problem, data = c.seed ?? await api('incidents', { ctx: c.ctx.id, ns }, signal), problem = id && data.problems.find((p) => p.id === id);
    return { over: problem ? nameOf(problem.target) : ns ? `Namespace ${ns}` : 'O cluster todo', parts: [], notes: id && !problem ? ['O problema não aparece mais em Incidentes. O texto traz o que existe agora.'] : [], compose: () => brief(data, problem || undefined, { ns, env: c.ctx.env }) };
  }
  const read = (q) => api('survey', { ctx: c.ctx.id, ...q, ...(logs && !c.ref && { logs: 1 }) }, signal), over = c.ref ? nameOf(c.ref) : spaces.length ? `${spaces.length > 1 ? 'Namespaces' : 'Namespace'} ${listed(spaces)}` : 'O cluster todo';
  let got;
  if (c.ref) { const { gv, resource, ns, name } = c.ref; got = await read({ gv, resource, ns, name }); } else if (spaces.length < 2) got = await read({ ns: spaces[0] });
  else {
    const all = await Promise.all(spaces.map((ns) => read({ ns }).then((survey) => ({ ns, survey }), (e) => ({ ns, error: e.message }))));
    if (all.every((g) => g.error)) throw new Error(all[0].error);
    got = joinSurveys(all);
  }
  return { over, parts: got.parts, notes: got.notes, measured: got.measured, compose: (ids) => dossier(got, ids, { target: over, ns: c.ref ? c.ref.ns : spaces.join(', '), env: c.ctx.env }) };
}
const keep = (c) => (to) => { c.to = choice(to); if (c === chat) drawFoot(); };
/** Na janela, a pergunta passou a pedir outro namespace: lê de novo. */
const moved = (c, base, topic) => (text) => (String(aim(c, text)) === String(base) ? null : (signal, q) => consult(c, { q, topic, spaces: aim(c, q) }, signal, 'A pergunta mudou de namespace, então li o cluster de novo. Confira o texto antes de enviar.'));
/** Lê o cluster e abre a janela de conferência. topic: o tipo de análise, ou nada para uma pergunta. */
async function consult(c, { q, topic, spaces }, signal, notice) {
  const base = aim(c, q), { over, parts, notes, measured, compose } = await gather(c, spaces, signal, needsLogs(topic, q));
  signal.throwIfAborted();
  const first = !c.turns.some((t) => replies(t).length), need = !topic && !(c.problem && first);
  const other = (to, said) => (sig, text) => consult(c, { q: text, topic, spaces: to }, sig, said);
  review({ ctx: c.ctx, to: answering(c), keep: keep(c), title: c.problem && first ? c.title || 'Analisar com IA' : topic ? `Análise com IA: ${topic.title}` : 'Perguntar à IA', over, notice, known: c.ips, notes, compose, parts: parts.map((p) => ({ ...p, on: startsOn(topic, p.id, q) })),
    scope: c.ref || c.problem ? null : spaces.length ? { text: `Li só ${spaces.length > 1 ? 'os namespaces' : 'o namespace'} ${listed(spaces)}.`, label: 'Ler o cluster todo', run: other([], 'Li o cluster todo. Confira o texto antes de enviar.') }
      : base.length ? { text: 'Li o cluster todo.', label: `Ler só ${listed(base)}`, run: other(base, `Li só ${listed(base)}. Confira o texto antes de enviar.`) } : { text: 'Li o cluster todo. Para ver só um namespace, cite o nome dele na pergunta.' },
    moved: moved(c, base, topic),
    retry: c.problem ? null : other(spaces, 'Li o cluster de novo. Confira o texto antes de enviar.'),
    warn: topic?.id === 'nos' && spaces.length ? 'Os nós só aparecem na leitura do cluster todo. Use o botão Ler o cluster todo, nesta janela.' : topic?.id === 'desempenho' && measured === false ? 'Não consegui medir o consumo de CPU e memória, e sem ele esta análise só enxerga o que está nos manifestos.' : '',
    field: { label: need ? 'O que você quer saber?' : c.problem ? 'Quer acrescentar algo?' : 'Quer perguntar algo?', value: q, required: need, placeholder: c.problem ? 'Opcional. Exemplo: começou depois da troca do certificado, só no checkout.' : 'Opcional. A resposta vem antes do resto da análise.' },
    onSend: ({ to, text, said, ips }) => {
      Object.assign(c, { ips, spaces, over, hosts: [...new Set(to.flatMap(outside))] });
      begin(c, { mode: c.problem && first ? 'analisar' : !first ? 'continuar' : topic?.id ?? 'livre', ask: c.problem && first ? c.title : topic?.title ?? '', question: said, text, over }, to);
    } });
}
/** O texto já conferido vai para um agente novo na conversa: a pessoa confere para onde. */
function introduce(c, q) {
  const { text } = dataOf(c);
  review({ ctx: c.ctx, to: answering(c), keep: keep(c), title: 'Enviar para outro agente', over: c.over, known: c.ips, compose: () => text, moved: moved(c, aim(c, q)), notice: 'Um dos agentes ainda não recebeu os dados desta conversa. As perguntas e respostas anteriores também vão para ele.',
    field: { label: 'O que você quer saber?', value: q, required: true },
    onSend: ({ to, text: now, said, ips }) => {
      Object.assign(c, { ips, hosts: [...new Set([...c.hosts, ...to.flatMap(outside)])] });
      begin(c, { mode: 'continuar', ask: '', question: said, ...(now !== text && { text: now, over: c.over }) }, to);
    } });
}
async function ask(topic) {
  const c = chat, q = input.value.trim();
  if (!c?.ctx || c.reading || busy(c)) return;
  if (!topic && !q) { input.focus(); return; }
  if (!await anyAgent()) return;
  const to = answering(c), ac = c.reading = new AbortController();
  say(); drawFoot();
  try {
    await learnNames(c, ac.signal);
    const spaces = aim(c, q), has = dataOf(c), first = !c.turns.some((t) => replies(t).length);
    if (!has || c.again || String(spaces) !== String(c.spaces)) await consult(c, { q, topic, spaces }, ac.signal);
    else if (to.flatMap(outside).some((host) => !c.hosts.includes(host))) introduce(c, q);
    else begin(c, { mode: first ? 'livre' : 'continuar', ask: '', question: redact(q, c.ips).text }, to);
  } catch (e) { if (!ac.signal.aborted) say(e.message); }
  c.reading = null; if (c === chat) drawFoot();
}

// ---------- respostas ----------
/** Markdown vira elementos com texto puro: nada que a IA escreva é interpretado como HTML, e links não ficam clicáveis. */
function markdown(source) {
  const out = [], line = (t) => inline(t).map(([tag, s]) => (tag ? h(tag, null, s) : s));
  for (const b of blocks(source)) {
    if (b.type === 'code') out.push(h('div.code', null, h('pre', null, b.text), h('button', { type: 'button', ariaLabel: 'Copiar comando', onclick: () => copy(b.text) }, 'Copiar')));
    else if (b.type === 'li') {
      const cls = `${b.num ? 'OL' : 'UL'} d${b.depth}`, prev = out.at(-1);
      if (prev?.dataset.list === cls) prev.append(h('li', null, line(b.text)));
      else { const l = h(`${b.num ? 'ol' : 'ul'}.d${b.depth}`, b.num ? { start: b.num } : null, h('li', null, line(b.text))); l.dataset.list = cls; out.push(l); }
    } else out.push(h(b.type === 'h' ? 'h4' : 'p', null, line(b.text)));
  }
  return out;
}
function card(c, turn, a) {
  const el = h(a.check ? 'article.all' : 'article'), clock = h('span');
  const head = (info, ...buttons) => h('header', null, h('div', null, h('b', null, a.check ? `Comparação, por ${a.agent.name}` : a.agent.name), h('div.dim', null, info)), h('span.grow'), ...buttons);
  // Tarefas do orquestrador. Cada uma é desenhada uma vez, para não fechar o que a pessoa abriu.
  const tasks = h('div.steps'), drawn = new Map();
  const drawSteps = () => {
    for (const s of a.steps ?? []) {
      const now = s.busy ? 'trabalhando…' : s.reply ? `${Math.round(s.reply.ms / 1000)} s` : s.error ? 'não respondeu' : 'não foi feita', d = drawn.get(s) ?? h('details');
      if (d.dataset.now === now) continue;
      d.dataset.now = now; drawn.set(s, d);
      d.replaceChildren(h('summary', null, h('b', null, signed(s.agent)), ' ', s.task, ' ', h(`span.${s.error && !s.busy ? 'bad' : 'dim'}`, null, now)), ...(s.reply ? markdown(s.reply.text) : [h('p.dim', null, s.error ?? 'Sem resposta ainda.')]));
      if (!d.isConnected) tasks.append(d);
    }
    if (a.steps && !a.steps.length && !tasks.childNodes.length) tasks.append(h('p.dim', null, a.odd ? `Não entendi a divisão que ${a.lead} fez, então ele respondeu sozinho. Se isso se repetir, troque quem coordena.` : `${a.lead} achou que não precisava dividir e respondeu sozinho.`));
    tasks.hidden = !tasks.childNodes.length;
  };
  let shown = null; // enquanto espera, só o relógio muda
  a.paint = () => {
    drawSteps();
    if (a.ac) {
      clock.textContent = `${a.stage ?? 'Analisando'} há ${Math.round((Date.now() - a.from) / 1000)} s`;
      if (shown !== a.ac) el.replaceChildren(head(a.agent.model || (a.lead ? `coordenado por ${a.lead}` : ''), h('button', { type: 'button', onclick: () => a.ac?.abort() }, 'Cancelar')), tasks, h('p.dim', null, clock, '. Modelos que pensam mais podem levar alguns minutos.'));
      shown = a.ac; return;
    }
    shown = null;
    const r = a.reply;
    if (!r) { el.replaceChildren(head(a.agent.model || a.lead || '', h('button', { type: 'button', onclick: () => run(c, turn, a) }, 'Tentar de novo')), tasks, h('p', { className: a.error && a.error !== 'Cancelado.' ? 'bad' : 'dim' }, a.error ?? 'Sem resposta: a página foi fechada antes.')); return; }
    const used = r.in || r.out ? `${((r.in ?? 0) + (r.out ?? 0)).toLocaleString('pt-BR')} tokens` : '';
    el.replaceChildren(head([r.model || a.agent.model || (a.lead && `coordenado por ${a.lead}`), `${Math.round(r.ms / 1000)} s`, used].filter(Boolean).join(' · '), h('button', { type: 'button', onclick: () => copy(r.text) }, 'Copiar')), tasks,
      ...markdown(r.text), ...(r.cut ? [h('p.warnc', null, 'A resposta bateu no limite de tamanho e veio cortada.')] : []));
  };
  a.paint();
  return el;
}
function turnView(c, turn) {
  const grid = (l) => h('div.aians', null, l.map((a) => card(c, turn, a))), rounds = h('div', null, grid(turn.answers.filter((a) => !a.check)), turn.answers.filter((a) => a.check).map((a) => grid([a]))), foot = h('div.chips'); // a comparação ocupa a linha toda
  const sent = turn.text && h('pre', { hidden: true }, turn.text), see = sent && h('button', { type: 'button', onclick: () => { sent.hidden = !sent.hidden; see.textContent = sent.hidden ? 'Ver o que foi enviado' : 'Esconder'; } }, 'Ver o que foi enviado');
  turn.sync = () => {
    const ok = replies(turn), judge = (ok.find((r) => r.agent.id !== CREW) ?? ok[0])?.agent, name = judge && (ok.filter((r) => r.agent.name === judge.name).length > 1 ? signed(judge) : judge.name);
    foot.replaceChildren(...(ok.length > 1 && !busy(c) && !turn.answers.some((a) => a.check) ? [h('button', { type: 'button', title: `${name} recebe o mesmo texto e as respostas dos outros`, onclick: () => {
      const a = { agent: judge, check: true };
      turn.answers.push(a); rounds.append(grid([a])); run(c, turn, a); rounds.lastChild.scrollIntoView({ block: 'nearest' });
    } }, `Pedir a ${name} que compare as respostas`)] : []));
  };
  turn.sync();
  return turn.el = h('section.turn', null, h('div.mine', { title: new Date(turn.at).toLocaleString('pt-BR') }, turn.ask && h('b', null, turn.ask), turn.question && h('p', null, turn.question)),
    turn.text && h('div.read', null, h('span.dim', null, `${turn.over}, lido ${when(turn.at)}.`), see), sent, rounds, foot);
}

// ---------- painel ----------
const input = h('textarea', { rows: 2, maxLength: 4000, ariaLabel: 'Mensagem' }), go = h('button.primary', { type: 'submit' }), top = h('div.about'), talk = h('div.talk'), foot = h('div.lines'), who = h('div.chips'), msg = h('div', { role: 'status' });
const compose = h('form.compose', { onsubmit: (e) => { e.preventDefault(); ask(); } }, msg, foot, input, h('div.rowx', null, who, go));
const say = (text = '') => { msg.className = text ? 'error' : ''; msg.textContent = text; };
const small = (label, onclick, title) => h('button', { type: 'button', onclick, title }, label);
const wide = small('Expandir', () => expand(!panel.classList.contains('max')));
const expand = (on) => { panel.classList.toggle('max', on); wide.textContent = on ? 'Recolher' : 'Expandir'; };
const past = small('Histórico', () => { listing = !listing; draw(); });
panel.append(h('div.dhead', null, h('b', null, 'Chat com IA'), h('span.grow'), small('+ Nova', () => newChat(), 'Nova conversa'), past, wide, h('button', { type: 'button', ariaLabel: 'Fechar chat', onclick: () => closeChat() }, '✕')), top, talk, compose);
input.oninput = () => { if (chat) chat.typed = input.value; };
input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!go.disabled) ask(); } };
panel.onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeChat(); } };
fab.onclick = () => openChat();

/** Lista com os modelos de todos os agentes ativos. now: o que está em uso ali; onPick({ id, model }). */
function choose(anchor, now, onPick) {
  const all = activeAgents(), def = defaultAgent(), used = answering(chat);
  const redraw = picker(anchor, { placeholder: 'Buscar ou digitar o nome do modelo…', onPick: async (v) => {
    if (!v.act) { onPick(v); return; }
    await v.act(); if (anchor.isConnected && !$('#dlg').open) choose(anchor, now, onPick);
  }, items: () => {
    const typed = $('#pop input').value.trim(), note = (label, act) => ({ value: { act }, label, search: '' });
    const rows = all.map((a) => {
      const got = modelsOf(a), mine = [...new Set([...a.models, ...[def, ...used].filter((x) => x.id === a.id).map((x) => x.model)])], more = (got.models ?? []).filter((m) => !mine.includes(m));
      return { a, got, mine, more, names: [...mine, ...more] };
    });
    const crew = choices().find((a) => a.id === CREW);
    return [
      ...(crew ? [{ value: { id: CREW, model: '' }, label: `${crew.name} · ${crew.note}`, search: crew.name, current: now?.id === CREW, extra: () => def.id === CREW && h('span.dim', null, 'padrão') }] : []),
      // Primeiro os do cadastro; os outros que a chave alcança vêm depois.
      ...['mine', 'more'].flatMap((part) => rows.flatMap(({ a, [part]: names }) => names.map((model) => ({ value: { id: a.id, model }, label: `${a.name} · ${model}`, search: `${a.name} ${model}`, current: !!now && same(now, { id: a.id, model }), extra: () => same(def, { id: a.id, model }) && h('span.dim', null, 'padrão') })))),
      ...rows.flatMap(({ a, got }) => (got.busy ? [note(`Buscando os outros modelos de ${a.name}…`, () => {})] : got.typed ? [note(`${a.name}: para usar outro modelo, digite o nome acima`, () => {})] : got.locked ? [note(`${a.name}: abra o cofre para ver os outros modelos`, () => openVault().catch((e) => toast(e.message)))]
        : got.error ? [note(`${a.name}: não consegui listar os modelos. Clique para tentar de novo. ${got.error}`, () => {})] : [])),
      ...(crew ? [] : [note(`Orquestrador inativo: marque pelo menos ${LEAST} modelos`, () => openCrew())]),
      ...(typed ? rows.filter(({ names }) => !names.includes(typed)).map(({ a }) => ({ value: { id: a.id, model: typed }, label: `Usar "${typed}" em ${a.name}`, search: typed })) : []),
    ];
  } });
  for (const a of all) loadModels(a).then(redraw);
  redraw();
}
/** Quem responde: um modelo por padrão, e dá para juntar outros para comparar. Trocar vale da próxima pergunta em diante. */
function drawWho(c, on) {
  const def = defaultAgent(), set = (l) => { c.to = choice(l.filter((a, i) => l.findIndex((b) => same(a, b)) === i)); drawFoot(); };
  who.replaceChildren(...on.map((a, i) => h('span.model', null,
    h('button', { type: 'button', title: `${a.team ? `Divide a pergunta entre os modelos. ${signed(a.chief)} coordena.` : `${a.name} · ${a.model}`}\n${outside(a).join(', ') || 'neste computador'}\nClique para trocar de modelo. A conversa continua.`, ariaHasPopup: 'listbox', onclick: (e) => choose(e.currentTarget, a, (v) => set(on.with(i, v))) }, h('b', null, a.name), h(a.team ? 'span.names' : 'span', null, a.model || a.note), ' ▾'),
    on.length > 1 && h('button', { type: 'button', ariaLabel: `Tirar ${signed(a)}`, title: 'Tirar da conversa', onclick: () => set(on.toSpliced(i, 1)) }, '✕'))),
  ...(on.length ? [small('+ Comparar', (e) => choose(e.currentTarget, null, (v) => set([...on, v])), 'Perguntar também a outro modelo')] : []),
  ...(on.length === 1 && !same(on[0], def) ? [small('Tornar padrão', () => makeDefault(on[0]).catch((e) => toast(e.message)), 'As conversas novas passam a começar com este modelo')] : []));
}
function drawFoot() {
  const c = chat, all = activeAgents(), on = answering(c), wait = !!c && busy(c), data = c && dataOf(c);
  compose.hidden = listing;
  past.classList.toggle('on', listing);
  if (listing) return;
  const lines = [];
  if (!c?.ctx) lines.push(h('span.dim', null, 'Escolha um contexto no topo para conversar sobre ele.'));
  else if (!all.length) lines.push(h('span.dim', null, 'Nenhum agente de IA ativo.'), small('Abrir Agentes de IA', () => openAgents()));
  else if (c.reading) lines.push(h('span.dim', null, 'Lendo o cluster…'), small('Cancelar', () => c.reading?.abort()));
  else if (c.again) lines.push(h('span.dim', null, 'Vou ler o cluster de novo na próxima pergunta.'), small('Manter os dados', () => { c.again = false; drawFoot(); }));
  else if (data) lines.push(h(`span.${Date.now() - data.at > OLD ? 'warnc' : 'dim'}`, null, `Dados: ${data.over}, lidos ${when(data.at)}.`), small('Ler de novo', () => { c.again = true; drawFoot(); }, 'Na próxima pergunta, lê o cluster outra vez'));
  if (c?.unsaved && !wait) lines.push(h('span.warnc', null, c.unsaved === 'locked' ? 'Esta conversa não está guardada.' : `Não consegui guardar: ${c.unsaved}`), c.unsaved === 'locked' && small('Guardar no cofre', () => openVault().then(() => { for (const x of live.values()) if (x.unsaved) save(x); }, (e) => toast(e.message))));
  foot.replaceChildren(...lines.filter(Boolean));
  drawWho(c, c?.ctx ? on : []);
  input.disabled = !c?.ctx || !all.length; go.disabled = input.disabled || wait || !!c.reading;
  input.placeholder = data ? 'Perguntar mais sobre isto…' : c?.ref ? `Perguntar sobre ${nameOf(c.ref)}…` : 'Exemplo: por que o namespace loja está lento?';
  go.textContent = wait ? 'Respondendo…' : 'Enviar';
}
function drawTop() {
  const c = chat, now = where().ctx;
  top.hidden = listing || !c?.turns.length;
  if (top.hidden) return;
  top.replaceChildren(h('div', null, h('b', null, c.title), h('div.dim', null, short(c.ctx.name), c.ctx.env && h(`span.env.${c.ctx.env}`, null, { prod: 'produção', pre: 'pré-produção', dev: 'dev' }[c.ctx.env])),
    now && now.id !== c.ctx.id && h('div.warnc', null, `Esta conversa é deste cluster, e o painel está em ${short(now.name)}.`)),
  twice('Excluir', 'Confirmar: excluir', () => remove(c).catch((e) => toast(e.message))));
}
/** Conversa vazia: por onde começar. */
function welcome(c) {
  if (!c?.ctx) return h('div.empty', null, 'Escolha um contexto para começar.');
  return h('div.welcome', null, c.ref ? h('p', null, 'Sobre ', h('b', null, nameOf(c.ref)), ' ', small('Falar do cluster todo', () => newChat())) : h('p', null, 'Pergunte algo sobre o cluster, ou comece por uma análise.'),
    aiReady() && [...Map.groupBy(topicsFor(c.ref).filter((t) => !t.ask), (t) => (c.ref ? '' : t.group))].map(([group, l]) => h('div.topics', null, group && h('b.tgroup', null, group), l.map((t) => h('button.topic', { type: 'button', onclick: () => ask(t) }, h('b', null, t.title), h('span', null, t.what))))),
    h('p.dim', null, `${c.ref ? '' : 'A resposta olha o cluster todo; cite um namespace para olhar só ele. '}Os dados do cluster só saem depois de você conferir o texto. A IA erra: confira a evidência e leia cada comando antes de executar.`));
}
function draw() {
  drawTop(); drawFoot(); say();
  if (listing) { drawHistory(); return; }
  input.value = chat?.typed ?? '';
  talk.replaceChildren(...(chat?.turns.length ? chat.turns.map((t) => turnView(chat, t)) : [welcome(chat)]));
  if (chat?.turns.length) store.set('chatId', chat.id);
}

async function drawHistory() {
  let r;
  try { r = await api('ai/chats'); } catch (e) { talk.replaceChildren(h('div.error', null, e.message)); return; }
  if (!listing) return;
  const saved = new Set(r.chats.map((x) => x.id)), here = [...live.values()].filter((c) => !saved.has(c.id)).map((c) => ({ id: c.id, title: c.title, cluster: c.ctx.name, over: c.over, last: c.last, turns: c.turns.length, only: !!c.unsaved }));
  const rows = [...here, ...r.chats].sort((a, b) => b.last - a.last), total = Math.max(r.total, rows.length);
  talk.replaceChildren(h('div.history', null,
    r.locked && r.total > 0 && h('div.note', null, `${plural(r.total, 'conversa guardada', 'conversas guardadas')} no cofre, que está trancado. `, small('Abrir cofre', () => openVault().then(draw, (e) => toast(e.message)))),
    rows.map((x) => h('div.past', null, h('button', { type: 'button', className: x.id === chat?.id ? 'on' : '', onclick: () => show(x.id).catch((e) => toast(e.message)) }, h('b', null, x.title || 'Conversa'), h('span.dim', null, `${short(x.cluster)} · ${x.over} · ${when(x.last)} · ${plural(x.turns, 'pergunta', 'perguntas')}${x.only ? ' · não guardada' : ''}`)),
      twice('Excluir', 'Confirmar', () => remove(live.get(x.id) ?? { id: x.id, turns: [] }).catch((e) => toast(e.message))))),
    !total && h('div.empty', null, 'Nenhuma conversa guardada ainda.'),
    r.lost > 0 && h('p.dim', null, `${plural(r.lost, 'conversa não abre', 'conversas não abrem')} com o cofre atual. "Excluir todas" também apaga ${r.lost === 1 ? 'essa' : 'essas'}.`),
    total > 0 && h('div.chips', null, twice('Excluir todas', `Confirmar: excluir ${plural(total, 'conversa', 'conversas')}`, () => clear().catch((e) => toast(e.message))))));
}
async function clear() {
  const all = [...live.values()];
  for (const c of all) { c.gone = true; c.reading?.abort(); stop(c); }
  live.clear(); await Promise.all(all.map((c) => c.saving));
  await post('ai/chat/remove', { all: true }); await recount();
  chat = fresh(where().ctx); draw();
}
async function show(id, focus = true) {
  const c = live.get(id) ?? await api('ai/chat', { id }).then((d) => ({ ...fresh(d.ctx), ...d, to: lastPicks(d.turns), ips: new Map(d.ips) }));
  if (c !== chat) chat?.reading?.abort();
  live.set(id, c); chat = c; listing = false;
  draw(); talk.scrollTop = talk.scrollHeight; if (focus) input.focus();
}
function newChat(about) {
  if (chat && !chat.reading && !chat.turns.length && !about && !chat.ref && chat.ctx?.id === where().ctx?.id) { listing = false; chat.to = null; draw(); input.focus(); return; }
  chat?.reading?.abort();
  chat = fresh(where().ctx, about); listing = false;
  draw(); input.focus();
}

function placed() {
  fab.hidden = !panel.hidden || !(aiReady() || savedChats() > 0);
  document.body.classList.toggle('chatting', !panel.hidden); document.body.classList.toggle('hasfab', !fab.hidden);
  store.set('chatOpen', !panel.hidden);
}
export function openChat(focus = true) {
  panel.hidden = false; fab.classList.remove('new'); placed();
  chat ??= fresh(where().ctx);
  draw(); if (focus) input.focus();
}
function closeChat() { panel.hidden = true; expand(false); placed(); fab.focus(); }
/** Conversa nova sobre um componente: { kind, gv, resource, ns, name }. */
export function askAbout(ref) { if (panel.hidden) openChat(); newChat({ ref }); }
/** Conversa nova sobre um problema da tela Incidentes, ou todos. data: o que está na tela. */
export async function askIncident({ ns, data, problem }) {
  if (!await anyAgent()) return;
  const c = fresh(where().ctx, { problem: { id: problem?.id ?? '', ns }, seed: data, title: problem ? `${problem.title}: ${nameOf(problem.target)}` : `Todos os problemas: ${ns || 'cluster todo'}` });
  consult(c, { q: '', spaces: [] }, new AbortController().signal).catch((e) => toast(e.message));
}
/** Mudou o contexto do painel. Uma conversa já começada continua no cluster dela. */
export function chatContext() {
  if (!chat?.turns.length) { chat?.reading?.abort(); chat = fresh(where().ctx); }
  if (!panel.hidden) draw();
}
/** Mudaram os agentes ou o cofre. */
export function chatChanged() {
  if (wasOpen && !vaultOpen()) { // trancou: o que estava aberto sai da tela, menos o que ainda espera resposta ou só existe nesta página
    for (const c of live.values()) if (!busy(c) && !c.unsaved) live.delete(c.id);
    if (!live.has(chat?.id)) chat = fresh(where().ctx);
  }
  wasOpen = vaultOpen();
  placed();
  if (!panel.hidden) { if (listing) draw(); else { drawFoot(); if (!chat?.turns.length) talk.replaceChildren(welcome(chat)); } }
}
/** at(): { ctx, ns } do painel agora. Vale desde já; os agentes chegam depois, em resumeChat. */
export const chatAt = (at) => { where = at; };
/** Depois de recarregar a página, volta para a conversa em que a pessoa estava. */
export async function resumeChat() {
  const id = store.get('chatId', '');
  if (!reopen || !(aiReady() || savedChats() > 0)) return;
  openChat(false);
  if (id && vaultOpen() && !chat.turns.length) await show(id, false).catch(() => store.set('chatId', '')); // pode ter sido excluída
}

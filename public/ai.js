// Agentes de IA: cadastro, envio de um incidente ou de uma análise para um ou mais deles e as respostas lado a lado. Tudo opcional.
import { $, api, copy, h, post, store, toast } from './ui.js';
import { brief, dossier, redact } from './brief.js';
import { blocks, inline } from './markdown.js';
import { joinSurveys, spacesIn, startsOn } from './topics.js';

let agents = [], providers = {}, file = '', vault = {}, changed = () => {};
const runs = new Map(); // análises feitas nesta página: chave → elemento já desenhado

/** onChange(): chamado quando a lista de agentes muda. */
export async function setupAi(onChange) { changed = onChange; await refresh(); changed(); }
async function refresh() { ({ agents, providers, file, vault } = await api('ai')); }
export const aiReady = () => agents.some((a) => a.on);

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
/** Janela comum às telas daqui. back(): o que o Esc e o ✕ fazem; sem ele, fecham. */
function frame(title, over, body, foot, back) {
  const dlg = $('#dlg'), leave = back ?? (() => dlg.close());
  dlg.replaceChildren(h('div.dhead', null, h('div', null, h('span.dim', null, over), h('h2', null, title)), h('span.grow'), h('button', { type: 'button', ariaLabel: back ? 'Voltar' : 'Fechar', onclick: leave }, back ? '← Voltar' : '✕')), h('div.dbody', null, body), ...foot);
  delete dlg.dataset.list; dlg.oninput = null; dlg.oncancel = (e) => e.preventDefault();
  dlg.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); if (!e.repeat) leave(); } };
  dlg.onclose = () => { if (!dlg.open) dlg.replaceChildren(); }; // não deixa chaves na página
  if (!dlg.open) dlg.showModal();
  return dlg;
}
function status() {
  const el = h('div', { role: 'status' });
  return { el, say: (text = '', cls = 'error') => { el.className = text ? cls : ''; el.textContent = text; } };
}

// ---------- cofre das chaves ----------
/** Faz o pedido. Se ele precisar de uma chave e o cofre estiver trancado, pede a senha e tenta de novo. */
async function send(path, body, signal) {
  try { return await post(path, body, signal); } catch (e) {
    if (e.status !== 423) throw e;
    await openVault(); signal?.throwIfAborted();
    return post(path, body, signal);
  }
}
let asking = null; // vários agentes ao mesmo tempo pedem a senha uma vez só
const openVault = () => (asking ??= refresh().then(() => askPassword(vault.exists ? 'abrir' : 'criar')).finally(() => { asking = null; }));
const VAULT = {
  criar: ['Crie a senha do cofre', 'As chaves de API ficam em um arquivo criptografado que só esta senha abre. Ela não é gravada em lugar nenhum: se você esquecer, será preciso cadastrar as chaves de novo.', 'Criar cofre', 'Criando…'],
  abrir: ['Abra o cofre das chaves', 'Digite a senha mestra. O cofre fica aberto até você trancar ou fechar o painel.', 'Abrir cofre', 'Abrindo…'],
  trocar: ['Trocar a senha do cofre', 'As chaves guardadas continuam as mesmas.', 'Trocar senha', 'Trocando…'],
};
/** Janela da senha mestra. Termina quando o cofre está aberto; fechar sem abrir é um erro. */
function askPassword(action) {
  const box = $('#ask'), [title, text, label, busy] = VAULT[action], { el: msg, say } = status(), isNew = action !== 'abrir';
  const input = (placeholder, autocomplete) => h('input', { type: 'password', required: true, placeholder, ariaLabel: placeholder, autocomplete });
  const now = action !== 'criar' && input(action === 'trocar' ? 'Senha atual' : 'Senha mestra', 'current-password'), next = isNew && input('Senha nova, com 10 caracteres ou mais', 'new-password'), again = isNew && input('Repita a senha nova', 'new-password');
  return new Promise((ok, no) => {
    let done = false;
    const go = h('button.primary', { type: 'submit' }, label), cancel = h('button', { type: 'button', onclick: () => box.close() }, 'Cancelar');
    const run = async (body) => { await post('ai/vault', body); await refresh(); changed(); done = true; box.close(); };
    let sure = false;
    const forgot = action === 'abrir' && h('button', { type: 'button', onclick: async () => {
      if (!sure) { sure = true; forgot.textContent = 'Confirmar: apagar o cofre'; say('Isto apaga as chaves guardadas, e não há como desfazer. O cadastro dos agentes continua, e você digita as chaves de novo.', 'note'); return; }
      try { await post('ai/vault', { action: 'apagar' }); await refresh(); changed(); box.close(); if ($('#dlg').open && $('#dlg').dataset.list) openAgents(); } catch (e) { say(e.message); }
    } }, 'Esqueci a senha');
    const form = h('form.vault', { onsubmit: async (e) => {
      e.preventDefault(); say();
      if (isNew && next.value !== again.value) { say('As duas senhas novas são diferentes.'); again.focus(); return; }
      go.disabled = true; go.textContent = busy;
      try { await run({ action, password: (now || next).value, next: next ? next.value : undefined }); } catch (x) { say(x.message); (now || next).focus(); (now || next).select(); }
      go.disabled = false; go.textContent = label;
    } }, h('h2', null, title), h('p', null, text), now, next, again, msg, h('div.dfoot', null, forgot, h('span.grow'), cancel, go));
    box.replaceChildren(form); box.setAttribute('aria-label', title);
    box.onclose = () => { box.onclose = null; box.replaceChildren(); if (done) ok(); else no(new Error('O cofre das chaves continua trancado.')); }; // não deixa a senha na página
    box.showModal(); (now || next).focus();
  });
}
/** Linha do cofre na lista de agentes. */
function vaultRow(say) {
  const bare = agents.filter((a) => a.exposed).length;
  if (!vault.exists && !bare && !agents.some((a) => a.saved || a.lost)) return null; // ninguém usa chave guardada
  const act = (label, run) => h('button', { type: 'button', onclick: async () => { try { await run(); } catch (e) { say(e.message); return; } openAgents(); } }, label);
  const ask = (action) => async () => { await askPassword(action).catch(() => {}); };
  return h('div.agent', null, h('div', null, h('b', null, 'Cofre das chaves'), bare ? h('div.warnc', null, `${plural(bare, 'chave está', 'chaves estão')} em texto aberto no computador. ${vault.exists ? 'Abra' : 'Crie'} o cofre para criptografar.`)
    : h('div.dim', null, !vault.exists ? 'Ainda não criado' : vault.open ? 'Aberto até você trancar ou fechar o painel' : 'Trancado. A senha é pedida quando uma chave for usada')),
  ...(!vault.exists ? [act('Criar cofre', ask('criar'))] : vault.open ? [act('Trocar senha', ask('trocar')), act('Trancar', () => post('ai/vault', { action: 'trancar' }))] : [act('Abrir', ask('abrir'))]));
}

// ---------- cadastro ----------
export async function openAgents(note) {
  try { await refresh(); } catch (e) { toast(e.message); return; }
  const { el: msg, say } = status();
  const row = (a) => {
    const act = async (path, body, done) => { try { const r = await post(path, { id: a.id, ...body }); await refresh(); changed(); done?.(r); return true; } catch (e) { say(e.message); return false; } };
    const test = h('button', { type: 'button', onclick: async () => {
      test.disabled = true; test.textContent = 'Testando…'; say();
      try { say(worked(a.name, await send('ai/test', a)), 'note okc'); } catch (e) { say(`${a.name}: ${e.message}`); }
      test.disabled = false; test.textContent = 'Testar';
    } }, 'Testar');
    let sure = false;
    const drop = h('button', { type: 'button', onclick: () => { if (!sure) { sure = true; drop.textContent = 'Confirmar: remover'; return; } act('ai/remove', {}, () => openAgents()); }, onblur: () => { sure = false; drop.textContent = 'Remover'; } }, 'Remover');
    return h('div.agent', null, h('div', null, h('b', null, a.name), h('div.dim', null, [providers[a.provider].label, a.model].join(' · ')),
      h('div', { className: a.missing || a.exposed || a.lost ? 'warnc' : 'dim' }, a.missing ? `A variável ${a.env} não existe onde o kubepainel foi aberto` : a.lost ? 'Falta a chave. Clique em Editar e digite de novo'
        : `${a.local ? 'Neste computador' : a.host} · ${a.env ? `chave na variável ${a.env}` : a.exposed ? 'chave em texto aberto' : a.saved ? 'chave no cofre' : 'sem chave'}`)),
    h('label', { title: 'Só os ativos aparecem na análise' }, h('input', { type: 'checkbox', checked: a.on, onchange: async (e) => { const box = e.target, on = box.checked; if (!await act('ai/toggle', { on })) box.checked = !on; } }), 'Ativo'), test, h('button', { type: 'button', onclick: () => form(a) }, 'Editar'), drop);
  };
  const dlg = frame('Agentes de IA', 'Opcional, para incidentes e análises', [
    h('p.note', null, 'Com um agente ativo, aparecem Análises com IA, no menu, e o botão Analisar com IA nos incidentes e em cada componente. Sem nenhum, o kubepainel funciona igual.\nNada é enviado sozinho: você vê o texto, escolhe os agentes e manda.'),
    ...(agents.length ? agents.map(row) : [h('div.empty', null, 'Nenhum agente cadastrado.')]), ...[vaultRow(say)].filter(Boolean)],
  [msg, h('div.dfoot', null, h('span.dim', null, agents.length > 0 && `Cadastro em ${file}${vault.exists ? `, chaves criptografadas em ${vault.file}` : ''}`), h('span.grow'), h('button.primary', { type: 'button', onclick: () => form() }, 'Adicionar agente'))]);
  dlg.dataset.list = '1';
  if (note) say(note, 'note okc');
}
const worked = (name, r) => `${name} respondeu em ${(r.ms / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s.`;

const GROUPS = [['Mais usados', ['anthropic', 'openai', 'gemini']], ['Da empresa', ['azure', 'litellm', 'other']], ['Outros serviços', ['openrouter', 'mistral', 'groq', 'deepseek', 'xai']], ['Neste computador', ['ollama', 'lmstudio']]];
let uid = 0;
function form(a) {
  const { el: msg, say } = status(), id = `ai${++uid}`, field = (label, el, ...more) => { el.id ||= `${id}-${label}`; return h('div.f', null, h('label.field', { htmlFor: el.id }, label), el, ...more); };
  const text = (props) => h('input', { type: 'text', autocomplete: 'off', spellcheck: false, autocapitalize: 'off', ...props });
  const provider = h('select', null, GROUPS.map(([label, l]) => h('optgroup', { label }, l.map((v) => h('option', { value: v, selected: v === (a?.provider ?? 'anthropic') }, providers[v].label)))));
  const name = text({ value: a?.name ?? '', maxLength: 60 }), url = text({ value: a?.url ?? '', inputMode: 'url' }), model = text({ value: a?.model ?? '' });
  const key = h('input', { type: 'password', autocomplete: 'off', placeholder: a?.saved ? 'Salva. Deixe em branco para manter' : 'Cole a chave aqui' }), env = text({ value: a?.env ?? '' });
  const from = h('select', { ariaLabel: 'De onde vem a chave' }, h('option', { value: 'key' }, 'Colar a chave'), h('option', { value: 'env', selected: !!a?.env }, 'Ler de uma variável de ambiente'));
  const tip = h('small.dim'), link = h('a', { target: '_blank', rel: 'noreferrer' }), keyHint = h('small.dim'), found = h('div.models', { hidden: true }), listing = h('button', { type: 'button' }, 'Buscar modelos');
  let known = [];

  const draft = () => ({ id: a?.id, on: a?.on, provider: provider.value, name: name.value, url: url.value, model: model.value, ...(from.value === 'env' ? { env: env.value.trim() || providers[provider.value].env } : { key: key.value }) });
  const showKey = () => {
    const byEnv = from.value === 'env', p = providers[provider.value];
    key.hidden = byEnv; env.hidden = !byEnv; env.placeholder = p.env ?? 'MINHA_CHAVE';
    keyHint.textContent = byEnv ? 'O kubepainel lê a variável do terminal em que foi aberto. Os apps, abertos pelo ícone, em geral não enxergam essas variáveis.'
      : `${p.noKey ? 'Normalmente não precisa. ' : ''}Fica no cofre do kubepainel, criptografada com a sua senha mestra, e só vai para o endereço acima.`;
  };
  const showModels = () => {
    const words = model.value.toLowerCase().split(/\s+/).filter(Boolean), hit = known.filter((m) => words.every((w) => m.toLowerCase().includes(w))), shown = hit.length && !known.includes(model.value) ? hit : known;
    found.hidden = !known.length;
    found.replaceChildren(...shown.map((m) => h(`button${m === model.value ? '.on' : ''}`, { type: 'button', onclick: () => { model.value = m; showModels(); } }, m)));
  };
  const pick = (first) => {
    const p = providers[provider.value];
    if (!first) { url.value = p.url ?? ''; model.value = p.model ?? ''; known = []; showModels(); say(); }
    url.placeholder = p.example ?? p.url ?? ''; name.placeholder = p.short; tip.textContent = p.tip ?? ''; tip.hidden = !p.tip; listing.hidden = !!p.noList;
    link.hidden = !p.keys; link.href = p.keys ?? '#'; link.textContent = 'Criar uma chave neste provedor';
    showKey();
  };
  provider.onchange = () => pick(); from.onchange = showKey; model.oninput = showModels;
  const during = (b, label, run) => async () => {
    const was = b.textContent;
    b.disabled = true; b.textContent = label; say();
    try { await run(); } catch (e) { say(e.message); }
    b.disabled = false; b.textContent = was;
  };
  listing.onclick = during(listing, 'Buscando…', async () => {
    known = await send('ai/models', draft()); showModels();
    if (!known.length) say('O provedor não informou nenhum modelo de texto. Digite o nome do modelo.', 'note');
  });
  const test = h('button', { type: 'button' }, 'Testar'), save = h('button.primary', { type: 'submit' }, 'Salvar');
  const needModel = () => { if (!model.value.trim()) { model.focus(); throw new Error('Escolha o modelo.'); } };
  test.onclick = during(test, 'Testando…', async () => { needModel(); say(worked(name.value.trim() || providers[provider.value].short, await send('ai/test', draft())), 'note okc'); });
  const body = h('form.create', { id, onsubmit: (e) => { e.preventDefault(); keep(); } }, h('div.fields2', null,
    field('Provedor', provider, tip), field('Nome na tela', name, h('small.dim', null, 'Para reconhecer a resposta de cada um.')),
    h('div.f.wide', null, h('label.field', { htmlFor: `${id}-url` }, 'Endereço da API'), Object.assign(url, { id: `${id}-url` })),
    h('div.f.wide', null, h('label.field', { htmlFor: `${id}-key` }, 'Chave da API'), h('div.rowx', null, from, Object.assign(key, { id: `${id}-key` }), env), keyHint, link),
    h('div.f.wide', null, h('label.field', { htmlFor: `${id}-model` }, 'Modelo'), h('div.rowx', null, Object.assign(model, { id: `${id}-model` }), listing), found)));
  env.ariaLabel = 'Nome da variável de ambiente';
  const keep = during(save, 'Salvando…', async () => {
    needModel();
    const saved = await send('ai/save', draft());
    await refresh(); changed(); await openAgents(`${saved.name} salvo. Use Testar para conferir se ele responde.`);
  });
  save.setAttribute('form', id);
  frame(a ? `Editar ${a.name}` : 'Novo agente', 'Agentes de IA', body, [msg, h('div.dfoot', null, h('span.dim', null, 'Testar envia só uma palavra.'), h('span.grow'), test, save)], () => openAgents());
  pick(!!a);
  if (!a) pick();
  provider.focus();
}

// ---------- análise ----------
const keyOf = (ctx, ns, p) => `${ctx.id}|${p ? p.id : `*${ns}`}`;
/** Elemento com as respostas de um problema (ou da tela inteira, sem `p`), se já houve análise. */
export const answers = (ctx, ns, p) => runs.get(keyOf(ctx, ns, p));

/** Mostra o que vai ser enviado e para quem. Nada sai antes do clique em Enviar.
 *  compose(ids): o texto, com as partes marcadas; field: o que a pessoa pode escrever; onSend({ to, text, said, hide }).
 *  scope: { text, label, run } diz o que foi lido e como ler outra coisa; moved(pergunta) devolve como ler de novo, se ela pedir outro alvo. */
function review({ ctx, title, over, compose, parts = [], notes = [], field, scope, moved = () => null, notice, onSend }) {
  const list = agents.filter((a) => a.on), { el: msg, say } = status(), last = store.get('aiPicked', []), picked = list.filter((a) => last.includes(a.id)), start = picked.length ? picked : list;
  const boxes = list.map((a) => [a, h('input', { type: 'checkbox', checked: start.includes(a), onchange: () => draw() })]);
  const chosen = () => boxes.filter(([, b]) => b.checked).map(([a]) => a);
  const text = h('textarea.yaml', { spellcheck: false, ariaLabel: 'Texto que será enviado' }), extra = h('textarea', { rows: 2, ariaLabel: field.label, value: field.value ?? '', placeholder: field.placeholder, maxLength: 4000 });
  const sure = h('input', { type: 'checkbox' }), sureLabel = h('span'), sureBox = h('label.sure', null, sure, sureLabel), go = h('button.primary', { type: 'button' });
  const size = h('span.dim'), found = h('p.dim'), again = h('button', { type: 'button', hidden: !scope?.run, onclick: () => reread(scope.run) }, scope?.label);
  let ips, edited = false, busy = false;
  /** run(signal, pergunta) lê o cluster de novo e abre outra janela no lugar desta. */
  async function reread(run) {
    const ac = new AbortController(), stop = () => ac.abort();
    store.set('aiPicked', chosen().map((a) => a.id));
    busy = true; draw(); $('#dlg').addEventListener('close', stop, { once: true });
    try { await run(ac.signal, extra.value.trim()); } catch (e) { if (!ac.signal.aborted) say(e.message); }
    $('#dlg').removeEventListener('close', stop); busy = false; draw();
  }
  extra.onchange = () => { const run = !busy && moved(extra.value); if (run) reread(run); };
  const on = parts.map((p) => [p, h('input', { type: 'checkbox', checked: p.on, onchange: () => {
    if (edited) { sure.checked = false; say('Montei o texto de novo, e o que você tinha apagado ou mudado nele voltou. Confira antes de enviar.', 'note'); }
    fill();
  } })]);
  function fill() {
    ips = new Map(); edited = false;
    text.value = redact(compose(on.filter(([, b]) => b.checked).map(([p]) => p.id)), ips).text;
    const n = text.value.match(/\[(?:oculto|e-mail|documento|telefone|cartão|IP \d+)\]/g)?.length ?? 0;
    found.textContent = `${n ? `Escondi ${plural(n, 'trecho que parecia sensível', 'trechos que pareciam sensíveis')}, como senha, token, e-mail ou IP.` : 'Não encontrei senhas, tokens, e-mails nem IPs.'} Essa busca é automática e pode falhar: leia o texto e apague o que não puder sair. Nomes de namespaces, pods e serviços vão junto.`;
    draw();
  }
  function draw() {
    const to = chosen(), out = [...new Set(to.filter((a) => !a.local).map((a) => a.host))], risky = ctx.env === 'prod' || !ctx.env;
    sureBox.hidden = !out.length || !risky;
    sureLabel.textContent = `${ctx.env === 'prod' ? 'Este cluster é de produção.' : 'O nome deste cluster não diz se ele é de produção.'} Conferi o texto e ele pode ir para ${out.join(', ')}.`;
    for (const el of [extra, again]) el.disabled = busy;
    go.disabled = busy || !to.length; go.textContent = busy ? 'Lendo o cluster…' : to.length > 1 ? `Enviar para ${to.length} agentes` : to.length ? `Enviar para ${to[0].name}` : 'Escolha um agente';
    size.textContent = `${plural(text.value.length, 'caractere', 'caracteres').replace(/\d+/, (n) => Number(n).toLocaleString('pt-BR'))}, cerca de ${(Math.ceil(text.value.length / 3.5 / 100) / 10).toLocaleString('pt-BR')} mil tokens por agente`;
  }
  text.oninput = () => { edited = true; draw(); };
  go.onclick = () => {
    const run = moved(extra.value);
    if (busy) return;
    if (run) { reread(run); return; }
    if (field.required && !extra.value.trim()) { say('Escreva a pergunta.'); extra.focus(); return; }
    if (!sureBox.hidden && !sure.checked) { say('Marque a confirmação para enviar.'); sure.focus(); return; }
    if (!text.value.trim()) { say('Não há nada para enviar.'); return; }
    const to = chosen(), hide = (t) => redact(t.trim(), ips).text;
    store.set('aiPicked', to.map((a) => a.id));
    onSend({ to, text: text.value.trim(), said: hide(extra.value), hide });
    $('#dlg').close();
  };
  frame(title, over, h('div.ask', null,
    h('fieldset', null, h('legend', null, 'Quem vai analisar'), boxes.map(([a, b]) => h('label', null, b, h('b', null, a.name), h('span', null, `${a.model} · ${a.local ? 'neste computador' : a.host}`)))),
    h('label.field', null, field.label, extra),
    scope && h('div.rowx', null, h('span.dim', null, scope.text), again),
    on.length > 0 && h('fieldset.parts', null, h('legend', null, 'O que vai junto'), on.map(([p, b]) => h('label', null, b, h('b', null, p.title), h('span', null, `${p.text.length.toLocaleString('pt-BR')} caracteres`)))),
    notes.length > 0 && h('div.note', null, `A análise não vai considerar:\n${notes.map((n) => `• ${n}`).join('\n')}`),
    h('div', null, h('b', null, 'O que será enviado'), found), text, size),
  [msg, h('div.dfoot', null, sureBox, h('span.grow'), go)]);
  if (notice) say(notice, 'note');
  fill(); (field.required && !extra.value ? extra : go).focus();
}
/** Lista de agentes em dia; sem nenhum ativo, abre o cadastro. */
async function anyAgent() {
  try { await refresh(); } catch (e) { toast(e.message); return false; }
  if (aiReady()) return true;
  openAgents(); return false;
}

/** Um problema da tela Incidentes, ou todos. now(): { data, problem } como estão agora na tela. */
export async function openAsk({ ctx, ns, now, redraw }) {
  if (!await anyAgent()) return;
  const { data, problem } = now();
  review({ ctx, title: problem ? `Analisar com IA: ${problem.title}` : 'Analisar tudo com IA', over: problem ? `${problem.target.kind} ${problem.target.ns ? `${problem.target.ns}/` : ''}${problem.target.name}` : ns || 'Todos os namespaces',
    compose: () => brief(data, problem, { ns, env: ctx.env }), field: { label: 'Quer acrescentar algo?', placeholder: 'Opcional. Exemplo: começou depois da troca do certificado, só no checkout.' },
    onSend: ({ to, text, said, hide }) => {
      begin({ key: keyOf(ctx, ns, problem), to, text: `${text}${said ? `\n\nObservação de quem está investigando: ${said}` : ''}`, hide, again: () => openAsk({ ctx, ns, now, redraw }), redraw });
      redraw();
    } });
}

export const nameOf = (ref) => `${ref.kind} ${ref.ns ? `${ref.ns}/` : ''}${ref.name}`;
const studies = []; // análises pedidas nesta página, da mais nova para a mais antiga
/** Análises pedidas neste contexto: [{ id, title, over, question, at, el }]. */
export const studiesOf = (ctx) => studies.filter((x) => x.ctx === ctx.id);
/** Lê os namespaces citados ou, sem nenhum, o cluster todo. */
async function collect(ctx, spaces, signal) {
  const read = (ns) => api('survey', { ctx: ctx.id, ns }, signal);
  if (spaces.length < 2) return read(spaces[0]);
  const got = await Promise.all(spaces.map((ns) => read(ns).then((survey) => ({ ns, survey }), (e) => ({ ns, error: e.message }))));
  signal?.throwIfAborted();
  if (got.every((g) => g.error)) throw new Error(got[0].error);
  return joinSurveys(got);
}
/** Análise de um componente (ref), dos namespaces citados na pergunta ou do cluster. wide: o cluster todo, mesmo com namespace citado.
 *  ask: { ctx, here, ref, wide, topic, question, redraw, onSent }; here: o namespace aberto nas outras telas. */
export async function openStudy(ask, signal, notice) {
  if (!await anyAgent()) return;
  const { ctx, here, ref, wide, topic, question, redraw, onSent } = ask, all = ref ? [] : await api('namespaces', { ctx: ctx.id }, signal).catch(() => null);
  signal?.throwIfAborted();
  const named = (q) => (ref ? [] : spacesIn(q, all ?? [here].filter(Boolean), !!all)), cited = named(question), spaces = wide ? [] : cited;
  const survey = ref ? await api('survey', { ctx: ctx.id, gv: ref.gv, resource: ref.resource, ns: ref.ns, name: ref.name }, signal) : await collect(ctx, spaces, signal);
  signal?.throwIfAborted();
  const names = new Intl.ListFormat('pt-BR').format(cited), many = cited.length > 1, over = ref ? nameOf(ref) : spaces.length ? `${many ? 'Namespaces' : 'Namespace'} ${names}` : 'O cluster todo';
  const other = (more, said) => (sig, q) => openStudy({ ...ask, ...more, question: q }, sig, said);
  review({ ctx, title: `Análise com IA: ${topic.title}`, over, notice, parts: survey.parts.map((p) => ({ ...p, on: startsOn(topic, p.id) })), notes: survey.notes,
    compose: (ids) => dossier(survey, ids, { target: over, ns: ref ? ref.ns : spaces.join(', '), env: ctx.env }),
    scope: ref ? null : spaces.length ? { text: `Li só ${many ? 'os namespaces' : 'o namespace'} ${names}, que você citou.`, label: 'Ler o cluster todo', run: other({ wide: true }, 'Li o cluster todo. Confira o texto antes de enviar.') }
      : cited.length ? { text: 'Li o cluster todo.', label: `Ler só ${names}`, run: other({ wide: false }, `Li só ${names}. Confira o texto antes de enviar.`) } : { text: 'Li o cluster todo. Para ver só um namespace, cite o nome dele na pergunta.' },
    moved: (q) => (String(named(q)) === String(cited) ? null : other({ wide: false }, 'A pergunta mudou de namespace, então li o cluster de novo. Confira o texto antes de enviar.')),
    field: { label: topic.ask ? 'O que você quer saber?' : 'Quer perguntar algo?', value: question, required: topic.ask, placeholder: topic.ask ? 'Exemplo: por que os pedidos demoram mais desde ontem?' : 'Opcional. A resposta vem antes do resto da análise.' },
    onSend: ({ to, text, said, hide }) => {
      const id = crypto.randomUUID(), drop = () => { studies.splice(studies.findIndex((x) => x.id === id), 1); };
      begin({ key: id, to, text, hide, question: said, mode: topic.id, check: 'conferir', again: () => openStudy({ ...ask, question: said, onSent: () => {} }).catch((e) => toast(e.message)), drop, redraw });
      onSent();
      studies.unshift({ id, ctx: ctx.id, title: topic.title, over, question: said, at: Date.now(), el: runs.get(id) });
      redraw();
    } });
}

/** Pede a cada agente e monta o quadro das respostas. mode e check: as instruções da análise e da comparação, em lib/prompts.mjs. */
function begin({ key, to, text, question, hide, mode: first = 'analisar', check = 'comparar', again, drop, redraw }) {
  runs.get(key)?.stop();
  // Uma grade por rodada: misturadas, uma linha inteira deixaria colunas vazias ao lado das respostas.
  const rounds = h('div'), round = () => { const g = h('div.aians'); rounds.append(g); return g; }, foot = h('div.chips'), sent = h('pre', { hidden: true }, `${text}${question ? `\n\nPergunta: ${question}` : ''}`), items = [];
  const more = h('textarea', { rows: 1, maxLength: 4000, ariaLabel: 'Perguntar mais sobre esta análise', placeholder: 'Perguntar mais sobre isto…' }), who = h('select', { ariaLabel: 'Quem responde' }), go = h('button', { type: 'submit' }, 'Perguntar');
  const form = h('form.more', { hidden: true, onsubmit: (e) => { e.preventDefault(); follow(); } }, more, who, go);
  more.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!go.disabled) follow(); } };
  const el = h('section.ai', null, h('h3', null, 'Análise da IA'), rounds, form, foot, sent, h('p.dim', null, 'IA erra. Confira a evidência e leia cada comando antes de executar.'));
  el.stop = () => items.forEach((i) => i.ac?.abort());
  const answered = () => items.filter((i) => i.reply && i.mode === first);
  const footer = () => {
    const ok = answered(), judge = ok[0]?.agent, busy = items.some((i) => i.ac), compared = items.some((i) => i.mode === check), was = who.value;
    form.hidden = !ok.length; go.disabled = busy; who.hidden = ok.length < 2;
    who.replaceChildren(h('option', { value: '' }, 'Todos'), ...ok.map((i) => h('option', { value: i.agent.id }, i.agent.name)));
    who.value = ok.some((i) => i.agent.id === was) ? was : '';
    foot.replaceChildren(
      ...(ok.length > 1 && !busy && !compared ? [h('button', { type: 'button', title: `${judge.name} recebe o mesmo texto e as respostas dos outros`, onclick: () => ask(judge, check, [text, ...ok.map((i) => `\n===== Análise de ${i.agent.name} =====\n${i.reply.text}`)].join('\n'), question, round()) }, `Pedir a ${judge.name} que compare as respostas`)] : []),
      h('button', { type: 'button', onclick: () => { sent.hidden = !sent.hidden; footer(); } }, sent.hidden ? 'Ver o que foi enviado' : 'Esconder o que foi enviado'),
      h('button', { type: 'button', onclick: again }, 'Analisar de novo'),
      h('button', { type: 'button', onclick: () => { el.stop(); runs.delete(key); drop?.(); redraw(); } }, 'Descartar'));
  };
  /** Cada agente recebe o mesmo texto e só a própria conversa: a API não guarda nada entre um pedido e outro. */
  function follow() {
    const q = hide(more.value), on = answered().filter((i) => !who.value || i.agent.id === who.value);
    if (!q) { more.focus(); return; }
    more.value = '';
    rounds.append(h('p.asked', null, h('b', null, 'Você perguntou: '), q));
    const into = round();
    for (const { agent, reply } of on) {
      const before = items.filter((i) => i.agent === agent && i.mode === 'continuar' && i.reply);
      ask(agent, 'continuar', [text, ...(question ? [`\n===== Pergunta feita com a análise =====\n${question}`] : []), `\n===== A sua análise =====\n${reply.text}`, ...before.map((i) => `\n===== Pergunta anterior =====\n${i.question}\n\n===== A sua resposta =====\n${i.reply.text}`)].join('\n'), q, into);
    }
  }
  function ask(agent, mode, body, question, into) {
    const all = mode === check, box = h(all ? 'article.all' : 'article'), item = { agent, mode, question };
    const head = (info, ...buttons) => h('header', null, h('div', null, h('b', null, all ? `Comparação, por ${agent.name}` : agent.name), h('div.dim', null, info)), h('span.grow'), ...buttons);
    items.push(item); into.append(box);
    item.run = async () => {
      const at = Date.now(), ac = item.ac = new AbortController(), clock = h('span'), tick = () => { clock.textContent = `Analisando há ${Math.round((Date.now() - at) / 1000)} s`; };
      item.reply = null; tick();
      const timer = setInterval(tick, 1000);
      box.replaceChildren(head(agent.model, h('button', { type: 'button', onclick: () => ac.abort() }, 'Cancelar')), h('p.dim', null, clock, '. Modelos que pensam mais podem levar alguns minutos.'));
      footer();
      try {
        const r = item.reply = await send('ai/ask', { id: agent.id, mode, text: body, question: question || undefined }, ac.signal);
        const used = r.in || r.out ? `${((r.in ?? 0) + (r.out ?? 0)).toLocaleString('pt-BR')} tokens` : '';
        box.replaceChildren(head([r.model || agent.model, `${Math.round(r.ms / 1000)} s`, used].filter(Boolean).join(' · '), h('button', { type: 'button', onclick: () => copy(r.text) }, 'Copiar')),
          ...markdown(r.text), ...(r.cut ? [h('p.warnc', null, 'A resposta bateu no limite de tamanho e veio cortada.')] : []));
      } catch (e) {
        box.replaceChildren(head(agent.model, h('button', { type: 'button', onclick: () => item.run() }, 'Tentar de novo')), h('p', { className: ac.signal.aborted ? 'dim' : 'bad' }, ac.signal.aborted ? 'Cancelado.' : e.message));
      } finally { clearInterval(timer); item.ac = null; footer(); }
    };
    item.run();
  }
  runs.set(key, el);
  const into = round();
  for (const a of to) ask(a, first, text, question, into);
}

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

// Agentes de IA: cadastro, cofre das chaves e a janela que mostra o que vai ser enviado. A conversa fica em chat.js. Tudo opcional.
import { $, api, h, post, toast } from './ui.js';
import { redact } from './brief.js';
import { CREW, TASKS, TEAM, crewNames, crewOf, crewTeam, outside } from './crew.js';
import { same, standard } from './talk.js';

let agents = [], providers = {}, file = '', vault = {}, chats = 0, def = null, team = null, changed = () => {};
let uid = 0;
const lists = new Map(); // modelos que cada agente alcança, até o cadastro ou o cofre mudar

/** onChange(): chamado quando a lista de agentes muda. */
export async function setupAi(onChange) { changed = () => { lists.clear(); onChange(); }; await refresh(); changed(); }
export async function refresh() { ({ agents, providers, file, vault, chats = 0, standard: def, crew: team } = await api('ai')); }
export const aiReady = () => agents.some((a) => a.on);
export const activeAgents = () => agents.filter((a) => a.on);
/** O orquestrador, com os modelos marcados, ou null se faltar modelo. */
const crew = () => crewOf(activeAgents(), team);
/** Tudo que pode responder no chat: o orquestrador, que é o padrão, e os agentes ativos. */
export const choices = () => [crew(), ...activeAgents()].filter(Boolean);
/** Quem responde quando a conversa não escolheu ninguém, já com o modelo. */
export const defaultAgent = () => standard(choices(), def);
export async function makeDefault({ id, model }) { await post('ai/default', { id, model }); await refresh(); changed(); }
/** { models, busy, error, locked } do agente. typed: o provedor não tem lista, e o nome é digitado. */
export const modelsOf = (a) => (providers[a.provider].noList ? { typed: true } : lists.get(a.id) ?? {});
/** Pergunta ao provedor quais modelos a chave alcança. Não pede a senha do cofre: abrir a lista não pode travar em uma janela. */
export async function loadModels(a) {
  const got = modelsOf(a);
  if (got.typed || got.busy || got.models) return;
  const slot = { busy: true };
  lists.set(a.id, slot);
  try { slot.models = await post('ai/models', a); } catch (e) { slot.error = e.message; slot.locked = e.status === 423; }
  slot.busy = false;
}
export const vaultOpen = () => !!vault.open;
/** Quantas conversas havia no disco na última consulta. */
export const savedChats = () => chats;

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
export async function send(path, body, signal) {
  try { return await post(path, body, signal); } catch (e) {
    if (e.status !== 423) throw e;
    await openVault(); signal?.throwIfAborted();
    return post(path, body, signal);
  }
}
let asking = null; // vários agentes ao mesmo tempo pedem a senha uma vez só
export const openVault = () => (asking ??= refresh().then(() => askPassword(vault.exists ? 'abrir' : 'criar')).finally(() => { asking = null; }));
const VAULT = {
  criar: ['Crie a senha do cofre', 'As chaves de API e as conversas com a IA ficam criptografadas, e só esta senha abre. Ela não é gravada em lugar nenhum: se você esquecer, será preciso cadastrar as chaves de novo, e as conversas se perdem.', 'Criar cofre', 'Criando…'],
  abrir: ['Abra o cofre', 'Digite a senha mestra. O cofre fica aberto até você trancar ou fechar o painel.', 'Abrir cofre', 'Abrindo…'],
  trocar: ['Trocar a senha do cofre', 'As chaves e as conversas guardadas continuam as mesmas.', 'Trocar senha', 'Trocando…'],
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
      if (!sure) { sure = true; forgot.textContent = 'Confirmar: apagar o cofre'; say('Isto apaga as chaves e as conversas guardadas, e não há como desfazer. O cadastro dos agentes continua, e você digita as chaves de novo.', 'note'); return; }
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
    box.onclose = () => { box.onclose = null; box.replaceChildren(); if (done) ok(); else no(new Error('O cofre continua trancado.')); }; // não deixa a senha na página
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
  ...(!vault.exists ? [act('Criar cofre', ask('criar'))] : vault.open ? [act('Trocar senha', ask('trocar')), act('Trancar', async () => { await post('ai/vault', { action: 'trancar' }); await refresh(); changed(); })] : [act('Abrir', ask('abrir'))]));
}

// ---------- cadastro ----------
/** at: onde a lista estava e o que tinha o foco, para marcar uma caixa não levar a tela ao começo. */
export async function openAgents(note, at) {
  try { await refresh(); } catch (e) { toast(e.message); return; }
  const { el: msg, say } = status();
  const row = (a) => {
    const act = async (path, body, done) => { try { const r = await post(path, { id: a.id, ...body }); await refresh(); changed(); done?.(r); return true; } catch (e) { say(e.message); return false; } };
    const test = h('button', { type: 'button', onclick: async () => {
      test.disabled = true; test.textContent = 'Testando…'; say();
      try { say(worked(a.name, await send('ai/test', a)), 'note okc'); } catch (e) { say(`${a.name}: ${e.message}`); }
      test.disabled = false; test.textContent = 'Testar';
    } }, 'Testar');
    /** Refaz a lista no mesmo lugar: ativar ou marcar um agente muda os outros. */
    const again = (path) => async ({ target: box }) => {
      const was = team;
      if (!await act(path, { on: box.checked }, () => openAgents(drew(was), { top: $('#dlg .dbody').scrollTop, id: box.id }))) box.checked = !box.checked;
    };
    const mine = team.team.filter((t) => t.id === a.id), full = !mine.length && team.team.length >= TEAM;
    let sure = false;
    const drop = h('button', { type: 'button', onclick: () => { if (!sure) { sure = true; drop.textContent = 'Confirmar: remover'; return; } act('ai/remove', {}, () => openAgents()); }, onblur: () => { sure = false; drop.textContent = 'Remover'; } }, 'Remover');
    const first = defaultAgent()?.id === a.id, other = first && defaultAgent().model !== a.model && defaultAgent().model;
    return h('div.agent', null, h('div', null, h('b', null, a.name), first && h('span.std', null, 'Padrão'), h('div.dim', null, [providers[a.provider].label, a.model, other && `no chat, ${other}`].filter(Boolean).join(' · ')),
      h('div', { className: a.missing || a.exposed || a.lost ? 'warnc' : 'dim' }, a.missing ? `A variável ${a.env} não existe onde o kubepainel foi aberto` : a.lost ? 'Falta a chave. Clique em Editar e digite de novo'
        : `${a.local ? 'Neste computador' : a.host} · ${a.env ? `chave na variável ${a.env}` : a.exposed ? 'chave em texto aberto' : a.saved ? 'chave no cofre' : 'sem chave'}`),
      h('label.part', { title: full ? `O limite é de ${TEAM} modelos. Desmarque um para incluir este.` : 'Entra na divisão das perguntas feitas ao Orquestrador' }, h('input', { type: 'checkbox', id: `part-${a.id}`, checked: mine.length > 0, disabled: full, onchange: again('ai/member') }), 'Participa do Orquestrador', full ? ` (limite de ${TEAM} atingido)` : mine.length > 1 ? ` com ${mine.length} modelos` : '')),
    h('label', { title: 'Só os ativos aparecem na análise' }, h('input', { type: 'checkbox', id: `on-${a.id}`, checked: a.on, onchange: again('ai/toggle') }), 'Ativo'), a.on && !first && h('button', { type: 'button', title: 'As conversas novas começam com o modelo deste agente', onclick: () => act('ai/default', { model: a.model }, () => openAgents()) }, 'Tornar padrão'), test, h('button', { type: 'button', onclick: () => form(a) }, 'Editar'), drop);
  };
  const dlg = frame('Agentes de IA', 'Opcional, para incidentes e análises', [
    h('p.note', null, `Com um agente ativo, aparecem o botão do chat, no canto da tela, e Analisar com IA nos incidentes e em cada componente. Sem nenhum, o kubepainel funciona igual.\nNada é enviado sozinho: você vê os dados do cluster antes de eles saírem e escolhe quem responde.\nO Orquestrador começa as conversas novas: ele divide a pergunta entre os modelos marcados abaixo, até ${TEAM}. No chat, dá para trocar de modelo a qualquer momento.`),
    aiReady() && crewRow(say),
    ...(agents.length ? agents.map(row) : [h('div.empty', null, 'Nenhum agente cadastrado.')]), vaultRow(say)].filter(Boolean),
  [msg, h('div.dfoot', null, h('span.dim', null, agents.length > 0 && `Cadastro em ${file}${vault.exists ? `, chaves criptografadas em ${vault.file}` : ''}`), h('span.grow'), h('button.primary', { type: 'button', onclick: () => form() }, 'Adicionar agente'))]);
  dlg.dataset.list = '1';
  if (note) say(note, 'note okc');
  if (at) { $('#dlg .dbody').scrollTop = at.top; document.getElementById(at.id)?.focus(); }
}
/** Se a mudança levou a um sorteio, diz quem entrou. */
const drew = (was) => (team.drawn && JSON.stringify(team) !== JSON.stringify(was) ? `Nenhum modelo ativo estava marcado para o Orquestrador, então sorteei: ${crewNames(crewTeam(activeAgents(), team)).join(', ')}.` : '');
/** Linha do orquestrador na lista de agentes: quem participa e quantos ainda cabem. */
function crewRow(say) {
  const c = crew(), on = crewTeam(activeAgents(), team), names = crewNames(on), first = !!c && defaultAgent().id === CREW, off = team.team.length - on.length;
  return h('div.agent', null, h('div', null, h('b', null, 'Orquestrador'), first && h('span.std', null, 'Padrão'),
    h('div.dim', null, 'Divide a pergunta entre os modelos marcados e junta as respostas'),
    h('div', null, h('b', null, `${team.team.length} de ${TEAM} modelos`), names.length > 0 && `: ${names.map((n, i) => (i ? n : `${n} (coordena)`)).join(', ')}`, off > 0 && h('span.dim', null, `, mais ${off} de agente desativado`)),
    c ? team.drawn && h('div.dim', null, 'Sorteados, porque nenhum estava marcado. Mude nas caixas abaixo.') : h('div.warnc', null, on.length ? 'Falta um modelo para ele aparecer no chat.' : 'Precisa de pelo menos dois modelos ativos.')),
  c && !first && h('button', { type: 'button', title: 'As conversas novas começam com o Orquestrador', onclick: async () => { try { await makeDefault(c); openAgents(); } catch (e) { say(e.message); } } }, 'Tornar padrão'),
  h('button', { type: 'button', title: 'Quem coordena, no que cada modelo é bom e outros modelos do mesmo agente', onclick: () => openCrew(() => openAgents()) }, 'Ajustar'));
}
/** Detalhes do orquestrador: quem coordena, no que cada um é bom, e mais de um modelo do mesmo agente. back: para onde o Voltar leva; sem ele, fecha. */
export function openCrew(back) {
  const { el: msg, say } = status(), id = `crew${++uid}`, leave = back ?? (() => $('#dlg').close());
  const rows = h('div.crew'), room = h('b'), more = h('button', { type: 'button', onclick: () => add() }, 'Adicionar modelo'), save = h('button.primary', { type: 'submit' }, 'Salvar');
  const count = () => {
    const n = rows.childNodes.length;
    room.textContent = `${n} de ${TEAM} modelos`; more.disabled = n >= TEAM;
    if (n && !rows.querySelector('[type=radio]:checked')) rows.querySelector('[type=radio]').checked = true;
  };
  /** Um agente e um modelo dele. A lista de modelos vem do provedor e só sugere: dá para digitar. */
  const add = (t) => {
    const list = h('datalist', { id: `${id}-${++uid}` }), of = () => agents.find((x) => x.id === agent.value);
    const agent = h('select', { ariaLabel: 'Agente' }, agents.map((a) => h('option', { value: a.id, selected: a.id === t?.id }, `${a.name}${a.on ? '' : ' (desativado)'}`)));
    const model = h('input', { type: 'text', autocomplete: 'off', spellcheck: false, autocapitalize: 'off', ariaLabel: 'Modelo' }), good = h('input', { type: 'text', maxLength: 120, ariaLabel: 'No que é bom', placeholder: 'Opcional: ler logs, segurança…', value: t?.good ?? '' });
    model.setAttribute('list', list.id);
    const fill = async () => {
      const a = of();
      model.placeholder = a.model; await loadModels(a);
      if (agent.value === a.id) list.replaceChildren(...[...new Set([a.model, ...(modelsOf(a).models ?? [])])].map((m) => h('option', { value: m })));
    };
    model.value = t ? t.model || of().model : ''; agent.onchange = () => { model.value = ''; fill(); }; fill();
    const lead = h('input', { type: 'radio', name: `${id}-lead` });
    const row = h('div.rowx', null, agent, model, list, good, h('label', { title: 'Divide a pergunta e escreve a resposta final' }, lead, 'Coordena'), h('button', { type: 'button', ariaLabel: 'Tirar do Orquestrador', onclick: () => { row.remove(); count(); } }, '✕'));
    row.read = () => ({ id: agent.value, model: model.value.trim(), good: good.value.trim(), lead: lead.checked }); rows.append(row); count();
  };
  const keep = async (body) => {
    save.disabled = true; say();
    try { await post('ai/crew', body); await refresh(); changed(); leave(); toast(body.draw ? `Sorteados: ${crewNames(crewTeam(activeAgents(), team)).join(', ')}.` : 'Orquestrador salvo.'); } catch (e) { say(e.message); }
    save.disabled = false;
  };
  for (const t of team.team) add(t);
  if (!team.team.length) for (const { id: one } of activeAgents().slice(0, TEAM)) add({ id: one });
  save.setAttribute('form', id);
  frame('Orquestrador', 'Agentes de IA', h('form.create', { id, onsubmit: (e) => { e.preventDefault(); keep({ team: [...rows.childNodes].map((r) => r.read()).sort((a, b) => b.lead - a.lead) }); } },
    h('p.note', null, `Quem coordena divide a pergunta em até ${TASKS} tarefas, entrega cada uma a um modelo e escreve a resposta final. São vários pedidos por pergunta, então custa mais e demora mais do que um modelo só. Os dados do cluster vão para todos da lista.`),
    h('div.f', null, room, rows, h('div', null, more), h('small.dim', null, 'Para coordenar, prefira o mais capaz. Diga no que cada um é bom, e quem coordena usa isso para dividir. O mesmo agente pode entrar mais de uma vez, com modelos diferentes. Sem modelo escrito, vale o do cadastro.'))),
  [msg, h('div.dfoot', null, activeAgents().length > 1 && h('button', { type: 'button', title: `Escolhe até ${TEAM} agentes ativos ao acaso`, onclick: () => keep({ draw: true }) }, 'Sortear'), h('span.grow'), save)], back);
}
const worked = (name, r) => `${name} respondeu em ${(r.ms / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s.`;

const GROUPS = [['Mais usados', ['anthropic', 'openai', 'gemini']], ['Da empresa', ['azure', 'litellm', 'other']], ['Outros serviços', ['openrouter', 'mistral', 'groq', 'deepseek', 'xai']], ['Neste computador', ['ollama', 'lmstudio']]];
function form(a) {
  const { el: msg, say } = status(), id = `ai${++uid}`, field = (label, el, ...more) => { el.id ||= `${id}-${label}`; return h('div.f', null, h('label.field', { htmlFor: el.id }, label), el, ...more); };
  const text = (props) => h('input', { type: 'text', autocomplete: 'off', spellcheck: false, autocapitalize: 'off', ...props });
  const provider = h('select', null, GROUPS.map(([label, l]) => h('optgroup', { label }, l.map((v) => h('option', { value: v, selected: v === (a?.provider ?? 'anthropic') }, providers[v].label)))));
  const name = text({ value: a?.name ?? '', maxLength: 60 }), url = text({ value: a?.url ?? '', inputMode: 'url' }), model = text({ value: a?.model ?? '' });
  const key = h('input', { type: 'password', autocomplete: 'off', placeholder: a?.saved ? 'Salva. Deixe em branco para manter' : 'Cole a chave aqui' }), env = text({ value: a?.env ?? '' });
  const from = h('select', { ariaLabel: 'De onde vem a chave' }, h('option', { value: 'key' }, 'Colar a chave'), h('option', { value: 'env', selected: !!a?.env }, 'Ler de uma variável de ambiente'));
  const tip = h('small.dim'), link = h('a', { target: '_blank', rel: 'noreferrer' }), keyHint = h('small.dim'), found = h('div.models', { hidden: true }), listing = h('button', { type: 'button' }, 'Buscar modelos');
  const inside = !!a && team.team.some((t) => t.id === a.id), full = !inside && team.team.length >= TEAM, others = team.team.length - team.team.filter((t) => t.id === a?.id).length;
  const crewBox = h('input', { type: 'checkbox', checked: inside, disabled: full });
  let known = [];

  const draft = () => ({ id: a?.id, crew: crewBox.checked, on: a?.on, provider: provider.value, name: name.value, url: url.value, model: model.value, ...(from.value === 'env' ? { env: env.value.trim() || providers[provider.value].env } : { key: key.value }) });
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
    h('div.f.wide', null, h('label.field', { htmlFor: `${id}-model` }, 'Modelo'), h('div.rowx', null, Object.assign(model, { id: `${id}-model` }), listing), found),
    h('div.f.wide', null, h('label', null, crewBox, 'Participa do Orquestrador'), h('small.dim', null, `Ele divide cada pergunta entre os modelos marcados. O limite é de ${TEAM}. ${full ? 'Já está completo: desmarque um agente na lista para incluir este.' : others ? `${plural(others, 'outro já está marcado', 'outros já estão marcados')}.` : 'Nenhum outro está marcado.'}`))));
  env.ariaLabel = 'Nome da variável de ambiente';
  const keep = during(save, 'Salvando…', async () => {
    needModel();
    const was = team, saved = await send('ai/save', draft());
    await refresh(); changed(); await openAgents(`${saved.name} salvo. Use Testar para conferir se ele responde. ${drew(was)}`.trim());
  });
  save.setAttribute('form', id);
  frame(a ? `Editar ${a.name}` : 'Novo agente', 'Agentes de IA', body, [msg, h('div.dfoot', null, h('span.dim', null, 'Testar envia só uma palavra.'), h('span.grow'), test, save)], () => openAgents());
  pick(!!a);
  if (!a) pick();
  provider.focus();
}

// ---------- análise ----------

/** Mostra o que vai ser enviado e para quem. Nada sai antes do clique em Enviar.
 *  compose(ids): o texto, com as partes marcadas; field: o que a pessoa pode escrever; onSend({ to, text, said, ips }).
 *  to: quem vem marcado; keep(quem): avisa a escolha quando a janela vai ser trocada por outra.
 *  known: numeração de IPs já usada na conversa, para [IP 1] continuar sendo o mesmo endereço.
 *  scope: { text, label, run } diz o que foi lido e como ler outra coisa; moved(pergunta) devolve como ler de novo, se ela pedir outro alvo. */
export function review({ ctx, title, over, compose, parts = [], notes = [], field, scope, moved = () => null, notice, known, to: start, keep, onSend }) {
  const { el: msg, say } = status(), list = [...start, defaultAgent(), ...choices()].filter((a, i, all) => a && all.findIndex((b) => same(a, b)) === i);
  const boxes = list.map((a) => [a, h('input', { type: 'checkbox', checked: start.includes(a), onchange: () => draw() })]);
  const chosen = () => boxes.filter(([, b]) => b.checked).map(([a]) => a);
  const text = h('textarea.yaml', { spellcheck: false, ariaLabel: 'Texto que será enviado' }), extra = h('textarea', { rows: 2, ariaLabel: field.label, value: field.value ?? '', placeholder: field.placeholder, maxLength: 4000 });
  const sure = h('input', { type: 'checkbox' }), sureLabel = h('span'), sureBox = h('label.sure', null, sure, sureLabel), go = h('button.primary', { type: 'button' });
  const size = h('span.dim'), found = h('p.dim'), again = h('button', { type: 'button', hidden: !scope?.run, onclick: () => reread(scope.run) }, scope?.label);
  let ips, edited = false, busy = false;
  /** run(signal, pergunta) lê o cluster de novo e abre outra janela no lugar desta. */
  async function reread(run) {
    const ac = new AbortController(), stop = () => ac.abort();
    keep(chosen()); busy = true; draw(); $('#dlg').addEventListener('close', stop, { once: true });
    try { await run(ac.signal, extra.value.trim()); } catch (e) { if (!ac.signal.aborted) say(e.message); }
    $('#dlg').removeEventListener('close', stop); busy = false; draw();
  }
  extra.onchange = () => { const run = !busy && moved(extra.value); if (run) reread(run); };
  const on = parts.map((p) => [p, h('input', { type: 'checkbox', checked: p.on, onchange: () => {
    if (edited) { sure.checked = false; say('Montei o texto de novo, e o que você tinha apagado ou mudado nele voltou. Confira antes de enviar.', 'note'); }
    fill();
  } })]);
  function fill() {
    ips = new Map(known); edited = false;
    text.value = redact(compose(on.filter(([, b]) => b.checked).map(([p]) => p.id)), ips).text;
    const n = text.value.match(/\[(?:oculto|e-mail|documento|telefone|cartão|IP \d+)\]/g)?.length ?? 0;
    found.textContent = `${n ? `Escondi ${plural(n, 'trecho que parecia sensível', 'trechos que pareciam sensíveis')}, como senha, token, e-mail ou IP.` : 'Não encontrei senhas, tokens, e-mails nem IPs.'} Essa busca é automática e pode falhar: leia o texto e apague o que não puder sair. Nomes de namespaces, pods e serviços vão junto.`;
    draw();
  }
  function draw() {
    const to = chosen(), out = [...new Set(to.flatMap(outside))], risky = ctx.env === 'prod' || !ctx.env;
    sureBox.hidden = !out.length || !risky;
    sureLabel.textContent = `${ctx.env === 'prod' ? 'Este cluster é de produção.' : 'O nome deste cluster não diz se ele é de produção.'} Conferi o texto e ele pode ir para ${out.join(', ')}.`;
    for (const el of [extra, again]) el.disabled = busy;
    go.disabled = busy || !to.length; go.textContent = busy ? 'Lendo o cluster…' : to.length > 1 ? `Enviar para ${to.length} modelos` : to.length ? `Enviar para ${to[0].name}` : 'Escolha quem vai analisar';
    size.textContent = `${plural(text.value.length, 'caractere', 'caracteres').replace(/\d+/, (n) => Number(n).toLocaleString('pt-BR'))}, cerca de ${(Math.ceil(text.value.length / 3.5 / 100) / 10).toLocaleString('pt-BR')} mil tokens por modelo${to.some((x) => x.team) ? `. O Orquestrador faz até ${TASKS + 2} pedidos, cada um com parte dos dados ou com todos` : ''}`;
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
    const said = hide(extra.value); // antes de entregar ips: a pergunta também pode ter um IP novo
    onSend({ to, text: text.value.trim(), said, ips });
    $('#dlg').close();
  };
  frame(title, over, h('div.ask', null,
    h('fieldset', null, h('legend', null, 'Quem vai analisar'), boxes.map(([a, b]) => h('label', null, b, h('b', null, a.name), h('span', null, `${a.model || a.note} · ${outside(a).join(', ') || 'neste computador'}`)))),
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
export async function anyAgent() {
  try { await refresh(); } catch (e) { toast(e.message); return false; }
  if (aiReady()) return true;
  openAgents(); return false;
}

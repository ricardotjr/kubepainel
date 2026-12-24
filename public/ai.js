// Agentes de IA: cadastro, cofre das chaves e a janela que mostra o que vai ser enviado. A conversa fica em chat.js. Tudo opcional.
import { $, api, h, post, toast } from './ui.js';
import { redact } from './brief.js';
import { CREW, LEAST, MODELS, TASKS, TEAM, crewNames, crewOf, crewTeam, outside } from './crew.js';
import { same, standard, withModel } from './talk.js';

let agents = [], providers = {}, file = '', vault = {}, chats = 0, def = null, team = null, changed = () => {};
let uid = 0;
const lists = new Map(); // modelos que cada agente alcança, até o cadastro ou o cofre mudar

/** onChange(): chamado quando a lista de agentes muda. */
export async function setupAi(onChange) { changed = () => { lists.clear(); onChange(); }; await refresh(); changed(); }
export async function refresh() { ({ agents, providers, file, vault, chats = 0, standard: def, crew: team } = await api('ai')); }
export const aiReady = () => agents.some((a) => a.on);
export const activeAgents = () => agents.filter((a) => a.on);
/** O orquestrador, com os modelos marcados, ou null se estiver inativo, por ter menos de LEAST. */
const crew = () => crewOf(activeAgents(), team);
/** Tudo que pode responder no chat: o orquestrador, que é o padrão, e cada modelo dos agentes ativos. */
export const choices = () => [crew(), ...activeAgents().flatMap((a) => a.models.map((m) => withModel(a, m)))].filter(Boolean);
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
export async function openAgents(note, at, tone = 'note okc') {
  try { await refresh(); } catch (e) { toast(e.message); return; }
  const { el: msg, say } = status();
  const row = (a) => {
    const act = async (path, body, done) => { try { const r = await post(path, { id: a.id, ...body }); await refresh(); changed(); done?.(r); return true; } catch (e) { say(e.message); return false; } };
    const test = h('button', { type: 'button', onclick: async () => {
      test.disabled = true; test.textContent = 'Testando…'; say();
      try { say(await tryAll(a.name, a), 'note okc'); } catch (e) { say(`${a.name}: ${e.message}`); }
      test.disabled = false; test.textContent = 'Testar';
    } }, 'Testar');
    /** Refaz a lista no mesmo lugar: ativar um agente ou marcar um modelo muda os outros. */
    const again = (path, model) => async ({ target: box }) => {
      const [note, tone] = watchCrew();
      if (!await act(path, { model, on: box.checked }, () => openAgents(note(), { top: $('#dlg .dbody').scrollTop, id: box.id }, tone()))) box.checked = !box.checked;
    };
    const full = team.team.length >= TEAM, now = defaultAgent()?.id === a.id ? defaultAgent().model : null;
    const part = (m, i) => { const on = isIn(a.id, m); return h('label', { title: full && !on ? `O limite é de ${TEAM} modelos. Desmarque um para incluir este.` : 'Marcado, entra na divisão das perguntas feitas ao Orquestrador' }, h('input', { type: 'checkbox', id: `part-${a.id}-${i}`, checked: on, disabled: full && !on, onchange: again('ai/member', m) }), m); };
    let sure = false;
    const drop = h('button', { type: 'button', onclick: () => { if (!sure) { sure = true; drop.textContent = 'Confirmar: remover'; return; } const [note, tone] = watchCrew(); act('ai/remove', {}, () => openAgents(note(), null, tone())); }, onblur: () => { sure = false; drop.textContent = 'Remover'; } }, 'Remover');
    const first = now !== null, only = a.models.length < 2;
    return h('div.agent', null, h('div', null, h('b', null, a.name), first && h('span.std', null, 'Padrão'), h('div.dim', null, [providers[a.provider].label, !only && plural(a.models.length, 'modelo', 'modelos'), first && !(only && now === a.model) && `no chat, ${now}`].filter(Boolean).join(' · ')),
      h('div', { className: a.missing || a.exposed || a.lost ? 'warnc' : 'dim' }, a.missing ? `A variável ${a.env} não existe onde o kubepainel foi aberto` : a.lost ? 'Falta a chave. Clique em Editar e digite de novo'
        : `${a.local ? 'Neste computador' : a.host} · ${a.env ? `chave na variável ${a.env}` : a.exposed ? 'chave em texto aberto' : a.saved ? 'chave no cofre' : 'sem chave'}`),
      h('div.part', null, h('span.dim', null, 'No Orquestrador:'), a.models.map(part), full && a.models.some((m) => !isIn(a.id, m)) && h('span.dim', null, `(limite de ${TEAM} atingido)`))),
    h('label', { title: 'Só os ativos aparecem na análise' }, h('input', { type: 'checkbox', id: `on-${a.id}`, checked: a.on, onchange: again('ai/toggle') }), 'Ativo'), a.on && !first && h('button', { type: 'button', title: `As conversas novas começam com ${a.model}${only ? '' : '. Para outro modelo, use o mesmo botão no chat'}`, onclick: () => act('ai/default', { model: a.model }, () => openAgents()) }, 'Tornar padrão'), test, h('button', { type: 'button', onclick: () => form(a) }, 'Editar'), drop);
  };
  const dlg = frame('Agentes de IA', 'Opcional, para incidentes e análises', [
    h('p.note', null, `Com um agente ativo, aparecem o botão do chat, no canto da tela, e Analisar com IA nos incidentes e em cada componente. Sem nenhum, o kubepainel funciona igual.\nNada é enviado sozinho: você vê os dados do cluster antes de eles saírem e escolhe quem responde.\nO Orquestrador começa as conversas novas: ele divide a pergunta entre os modelos marcados abaixo, de ${LEAST} a ${TEAM}. Com menos de ${LEAST}, fica inativo. No chat, dá para trocar de modelo a qualquer momento.`),
    aiReady() && crewRow(say),
    ...(agents.length ? agents.map(row) : [h('div.empty', null, 'Nenhum agente cadastrado.')]), vaultRow(say)].filter(Boolean),
  [msg, h('div.dfoot', null, h('span.dim', null, agents.length > 0 && `Cadastro em ${file}${vault.exists ? `, chaves criptografadas em ${vault.file}` : ''}`), h('span.grow'), h('button.primary', { type: 'button', onclick: () => form() }, 'Adicionar agente'))]);
  dlg.dataset.list = '1';
  if (note) say(note, tone);
  if (at) { $('#dlg .dbody').scrollTop = at.top; document.getElementById(at.id)?.focus(); }
}
const isIn = (id, model) => team.team.some((t) => t.id === id && t.model === model);
/** Chamada antes de uma mudança no cadastro: devolve o que dizer do Orquestrador depois dela, e em que tom. */
const watchCrew = () => { const was = team, had = !!crew(), stopped = () => had && !crew() && aiReady(); return [() => (stopped() ? `O Orquestrador ficou inativo. ${lacks()} As conversas novas começam com ${defaultAgent().name} (${defaultAgent().model}).` : drew(was)), () => (stopped() ? 'note warnc' : 'note okc')]; };
/** O que falta para o Orquestrador ficar ativo. */
const lacks = () => {
  const n = LEAST - crewTeam(activeAgents(), team).length, able = activeAgents().flatMap((a) => a.models).length;
  return able < LEAST ? `Ele precisa de pelo menos ${LEAST} modelos de agentes ativos, e há ${able}.` : `Marque mais ${plural(n, 'modelo', 'modelos')}: o mínimo é ${LEAST}, de agentes ativos.`;
};
/** Se a mudança levou a um sorteio, diz quem entrou. */
const drew = (was) => (team.drawn && JSON.stringify(team) !== JSON.stringify(was) ? `Nenhum modelo ativo estava marcado para o Orquestrador, então sorteei: ${crewNames(crewTeam(activeAgents(), team)).join(', ')}.` : '');
/** Linha do orquestrador na lista de agentes: quem participa e quantos ainda cabem. */
function crewRow(say) {
  const c = crew(), on = crewTeam(activeAgents(), team), names = crewNames(on), first = !!c && defaultAgent().id === CREW, off = team.team.length - on.length;
  return h('div.agent', null, h('div', null, h('b', null, 'Orquestrador'), first && h('span.std', null, 'Padrão'), !c && h('span.std.idle', null, 'Inativo'),
    h('div.dim', null, `Divide a pergunta entre os modelos marcados, de ${LEAST} a ${TEAM}, e junta as respostas`),
    h('div', null, h('b', null, `${team.team.length} de ${TEAM} modelos`), names.length > 0 && `: ${names.map((n, i) => (i ? n : `${n} (coordena)`)).join(', ')}`, off > 0 && h('span.dim', null, `, mais ${off} de agente desativado`)),
    c ? team.drawn && h('div.dim', null, 'Sorteados, porque nenhum estava marcado. Mude nas caixas abaixo.') : h('div.warnc', null, `${lacks()} Até lá, ele não aparece no chat.`)),
  c && !first && h('button', { type: 'button', title: 'As conversas novas começam com o Orquestrador', onclick: async () => { try { await makeDefault(c); openAgents(); } catch (e) { say(e.message); } } }, 'Tornar padrão'),
  h('button', { type: 'button', title: 'Quem coordena e no que cada modelo é bom', onclick: () => openCrew(() => openAgents()) }, 'Ajustar'));
}
/** Detalhes do orquestrador: quem participa, quem coordena e no que cada um é bom. back: para onde o Voltar leva; sem ele, fecha. */
export function openCrew(back) {
  const { el: msg, say } = status(), id = `crew${++uid}`, leave = back ?? (() => $('#dlg').close());
  const rows = h('div.crew'), room = h('b'), more = h('button', { type: 'button', onclick: () => add() }, 'Adicionar modelo'), save = h('button.primary', { type: 'submit' }, 'Salvar');
  const count = () => {
    const n = rows.childNodes.length;
    room.textContent = `${n} de ${TEAM} modelos${n < LEAST ? `. O mínimo é ${LEAST}: adicione mais ${LEAST - n}.` : ''}`; more.disabled = n >= TEAM;
    if (n && !rows.querySelector('[type=radio]:checked')) rows.querySelector('[type=radio]').checked = true;
    for (const r of rows.childNodes) r.hint();
  };
  const add = (t) => {
    // Quem ainda não está na lista vem escolhido, para o botão não repetir um modelo.
    const free = t ?? [...agents].sort((a, b) => b.on - a.on).flatMap((a) => a.models.map((model) => ({ id: a.id, model }))).find((x) => ![...rows.childNodes].some((r) => same(r.read(), x)));
    const model = h('select', { ariaLabel: 'Modelo' }, agents.map((a) => h('optgroup', { label: `${a.name}${a.on ? '' : ' (desativado)'}` }, a.models.map((m) => h('option', { value: JSON.stringify([a.id, m]), selected: !!free && same(free, { id: a.id, model: m }) }, m)))));
    const good = h('input', { type: 'text', maxLength: 120, ariaLabel: 'No que é bom', placeholder: 'Opcional: ler logs, segurança…', value: t?.good ?? '' }), lead = h('input', { type: 'radio', name: `${id}-lead`, onchange: () => count() });
    const row = h('div.rowx', null, model, good, h('label', { title: 'Divide a pergunta e escreve a resposta final' }, lead, 'Coordena'), h('button', { type: 'button', ariaLabel: 'Tirar do Orquestrador', onclick: () => { row.remove(); count(); } }, '✕'));
    row.hint = () => { good.placeholder = lead.checked ? 'Opcional: dividir e redigir ele já faz' : 'Opcional: ler logs, segurança…'; };
    row.read = () => { const [one, m] = JSON.parse(model.value); return { id: one, model: m, good: good.value.trim(), lead: lead.checked }; }; rows.append(row); count();
  };
  const keep = async (body) => {
    save.disabled = true; say();
    try { await post('ai/crew', body); await refresh(); changed(); leave(); toast(body.draw ? `Sorteados: ${crewNames(crewTeam(activeAgents(), team)).join(', ')}.` : `Orquestrador salvo.${crew() ? '' : ` Ele está inativo. ${lacks()}`}`); } catch (e) { say(e.message); }
    save.disabled = false;
  };
  for (const t of team.team) add(t);
  for (let n = agents.flatMap((a) => a.models).length; rows.childNodes.length < Math.min(LEAST, n);) add(); // já abre com o mínimo; nada vale antes de Salvar
  save.setAttribute('form', id);
  frame('Orquestrador', 'Agentes de IA', h('form.create', { id, onsubmit: (e) => { e.preventDefault(); keep({ team: [...rows.childNodes].map((r) => r.read()).sort((a, b) => b.lead - a.lead) }); } },
    h('p.note', null, `Quem coordena divide a pergunta em até ${TASKS} tarefas, entrega cada uma a um modelo e escreve a resposta final. São vários pedidos por pergunta, então custa mais e demora mais do que um modelo só. Os dados do cluster vão para todos da lista.`),
    h('div.f', null, room, rows, h('div', null, more), h('small.dim', null, 'Para coordenar, prefira o mais capaz: ele divide as tarefas e redige a resposta final, sem você precisar pedir. Ao lado de cada modelo, diga no que ele é bom, como "contas e consumo", e quem coordena usa isso para dividir. Para usar outro modelo de um agente, inclua-o no cadastro dele.'))),
  [msg, h('div.dfoot', null, activeAgents().flatMap((a) => a.models).length > 1 && h('button', { type: 'button', title: `Escolhe até ${TEAM} modelos ativos ao acaso`, onclick: () => keep({ draw: true }) }, 'Sortear'), h('span.grow'), save)], back);
}
/** Testa todos os modelos do agente. O primeiro vai sozinho, porque pode pedir a senha do cofre. Devolve o que dizer, ou lança o que falhou. */
async function tryAll(name, a) {
  const one = async (m) => { try { return { m, ms: (await send('ai/test', { ...a, models: [m] })).ms }; } catch (e) { if (!e.status) throw e; return { m, error: e.message }; } }; // sem status, nem saiu daqui: o cofre ficou trancado ou o painel parou
  const [first, ...rest] = a.models, got = [await one(first)];
  got.push(...await Promise.all(rest.map(one)));
  const bad = got.filter((r) => r.error), time = (r) => `${(r.ms / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s`;
  if (bad.length) throw new Error(got.length === 1 ? bad[0].error : `${[...new Set(bad.map((r) => r.error))].map((e) => { const l = bad.filter((r) => r.error === e).map((r) => r.m); return `${l.join(', ')} ${l.length > 1 ? 'falharam' : 'falhou'}. ${e}${/[.!?]$/.test(e) ? '' : '.'}`; }).join(' ')}${bad.length < got.length ? ` Os outros responderam: ${got.filter((r) => !r.error).map((r) => r.m).join(', ')}.` : ''}`);
  return got.length === 1 ? `${name} respondeu em ${time(got[0])}.` : `${name}: os ${got.length} modelos responderam. ${got.map((r) => `${r.m} em ${time(r)}`).join(', ')}.`;
}

const GROUPS = [['Mais usados', ['anthropic', 'openai', 'gemini']], ['Da empresa', ['azure', 'litellm', 'other']], ['Outros serviços', ['openrouter', 'mistral', 'groq', 'deepseek', 'xai']], ['Neste computador', ['ollama', 'lmstudio']]];
function form(a) {
  const { el: msg, say } = status(), id = `ai${++uid}`, field = (label, el, ...more) => { el.id ||= `${id}-${label}`; return h('div.f', null, h('label.field', { htmlFor: el.id }, label), el, ...more); };
  const text = (props) => h('input', { type: 'text', autocomplete: 'off', spellcheck: false, autocapitalize: 'off', ...props });
  const provider = h('select', null, GROUPS.map(([label, l]) => h('optgroup', { label }, l.map((v) => h('option', { value: v, selected: v === (a?.provider ?? 'anthropic') }, providers[v].label)))));
  const name = text({ value: a?.name ?? '', maxLength: 60 }), url = text({ value: a?.url ?? '', inputMode: 'url' }), model = text({ placeholder: 'Buscar ou digitar o nome de um modelo' });
  const key = h('input', { type: 'password', autocomplete: 'off', placeholder: a?.saved ? 'Salva. Deixe em branco para manter' : 'Cole a chave aqui' }), env = text({ value: a?.env ?? '' });
  const from = h('select', { ariaLabel: 'De onde vem a chave' }, h('option', { value: 'key' }, 'Colar a chave'), h('option', { value: 'env', selected: !!a?.env }, 'Ler de uma variável de ambiente'));
  const tip = h('small.dim'), link = h('a', { target: '_blank', rel: 'noreferrer' }), keyHint = h('small.dim'), found = h('div.models', { hidden: true }), listing = h('button', { type: 'button' }, 'Buscar modelos');
  // Modelos do agente: { model, crew }, na ordem. O primeiro é o que Tornar padrão usa.
  let known = [], mine = (a?.models ?? []).map((m) => ({ model: m, crew: isIn(a.id, m) }));
  const had = mine.some((x) => x.crew), others = team.team.filter((t) => t.id !== a?.id).length, picked = h('div.picked'), room = h('small.dim'), addTyped = h('button', { type: 'button' }, 'Adicionar');
  const free = () => TEAM - others - mine.filter((x) => x.crew).length;
  /** Trocar um modelo por outro não tira o agente do Orquestrador. */
  const add = (m) => { if (m && !mine.some((x) => x.model === m)) mine.push({ model: m, crew: had && !mine.some((x) => x.crew) && free() > 0 }); };
  const typed = () => model.value.trim().replace(/^models\//, '');

  const draft = () => ({ id: a?.id, crew: mine.filter((x) => x.crew).map((x) => x.model), on: a?.on, provider: provider.value, name: name.value, url: url.value, models: mine.map((x) => x.model), ...(from.value === 'env' ? { env: env.value.trim() || providers[provider.value].env } : { key: key.value }) });
  const showKey = () => {
    const byEnv = from.value === 'env', p = providers[provider.value];
    key.hidden = byEnv; env.hidden = !byEnv; env.placeholder = p.env ?? 'MINHA_CHAVE';
    keyHint.textContent = byEnv ? 'O kubepainel lê a variável do terminal em que foi aberto. Os apps, abertos pelo ícone, em geral não enxergam essas variáveis.'
      : `${p.noKey ? 'Normalmente não precisa. ' : ''}Fica no cofre do kubepainel, criptografada com a sua senha mestra, e só vai para o endereço acima.`;
  };
  const hits = () => { const words = model.value.toLowerCase().split(/\s+/).filter(Boolean); return known.filter((m) => words.every((w) => m.toLowerCase().includes(w))); };
  const showModels = () => {
    const hit = hits(), has = (m) => mine.some((x) => x.model === m), at = found.scrollTop;
    found.hidden = !known.length; addTyped.disabled = !typed() || has(typed());
    found.replaceChildren(...(hit.length ? hit : [null]).map((m) => (m === null ? h('p.dim', null, 'Nenhum na lista com esse nome. Adicionar usa o que você digitou.') : h(`button${has(m) ? '.on' : ''}`, { type: 'button', ariaPressed: String(has(m)), onclick: (e) => {
      if (has(m)) mine = mine.filter((x) => x.model !== m); else add(m);
      const i = [...found.childNodes].indexOf(e.currentTarget); showModels(); found.childNodes[i]?.focus();
    } }, `${has(m) ? '✓ ' : ''}${m}`))));
    found.scrollTop = at;
    picked.replaceChildren(...mine.map((x) => h('div', null, h('span', null, x.model),
      h('label', { title: !x.crew && free() < 1 ? `O limite do Orquestrador é de ${TEAM} modelos. Desmarque um antes.` : '' }, h('input', { type: 'checkbox', checked: x.crew, disabled: !x.crew && free() < 1, onchange: (e) => { x.crew = e.target.checked; showModels(); } }), 'No Orquestrador'),
      h('button', { type: 'button', ariaLabel: `Tirar ${x.model}`, title: 'Tirar deste agente', onclick: () => { mine = mine.filter((y) => y !== x); showModels(); model.focus(); } }, '✕'))));
    picked.hidden = !mine.length;
    room.textContent = `Escolha um ou mais: todos usam esta chave e aparecem no chat. O Orquestrador divide as perguntas entre ${LEAST} e ${TEAM} modelos, somando todos os agentes; ${free() > 0 ? `${free() === 1 ? 'há 1 lugar livre' : `há ${free()} lugares livres`}` : 'não há lugar livre'}.`;
  };
  const pick = (first) => {
    const p = providers[provider.value];
    if (!first) { url.value = p.url ?? ''; model.value = ''; mine = []; add(p.model); known = []; say(); }
    showModels();
    url.placeholder = p.example ?? p.url ?? ''; name.placeholder = p.short; tip.textContent = p.tip ?? ''; tip.hidden = !p.tip; listing.hidden = !!p.noList;
    link.hidden = !p.keys; link.href = p.keys ?? '#'; link.textContent = 'Criar uma chave neste provedor';
    showKey();
  };
  provider.onchange = () => pick(); from.onchange = showKey; model.oninput = showModels;
  addTyped.onclick = () => { add(typed()); model.value = ''; showModels(); model.focus(); };
  // Enter escolhe o que sobrou do filtro; com vários na lista, o texto ainda é só um filtro.
  model.onkeydown = (e) => {
    if (e.key !== 'Enter' || !typed() || e.isComposing) return;
    e.preventDefault();
    const hit = hits();
    if (hit.length === 1) model.value = hit[0]; else if (hit.length && !hit.includes(typed())) return;
    showModels(); if (!addTyped.disabled) addTyped.click();
  };
  const during = (b, label, run) => async () => {
    const was = b.textContent;
    b.disabled = true; b.textContent = label; say();
    try { await run(); } catch (e) { say(e.message); }
    b.disabled = false; b.textContent = was;
  };
  listing.onclick = during(listing, 'Buscando…', async () => {
    known = await send('ai/models', draft()); showModels();
    if (!known.length) say('O provedor não informou nenhum modelo de texto. Digite o nome e clique em Adicionar.', 'note');
  });
  const test = h('button', { type: 'button' }, 'Testar'), save = h('button.primary', { type: 'submit' }, 'Salvar');
  /** Um nome digitado e não adicionado entra, a não ser que seja só o filtro da lista. */
  const needModel = () => {
    if (typed() && (!known.length || !mine.length || known.includes(typed()))) { add(typed()); model.value = ''; showModels(); }
    if (!mine.length) { model.focus(); throw new Error('Escolha ao menos um modelo.'); }
    if (mine.length > MODELS) throw new Error(`Um agente pode ter até ${MODELS} modelos.`);
  };
  test.onclick = during(test, 'Testando…', async () => { needModel(); say(await tryAll(name.value.trim() || providers[provider.value].short, draft()), 'note okc'); });
  const body = h('form.create', { id, onsubmit: (e) => { e.preventDefault(); keep(); } }, h('div.fields2', null,
    field('Provedor', provider, tip), field('Nome na tela', name, h('small.dim', null, 'Para reconhecer a resposta de cada um.')),
    h('div.f.wide', null, h('label.field', { htmlFor: `${id}-url` }, 'Endereço da API'), Object.assign(url, { id: `${id}-url` })),
    h('div.f.wide', null, h('label.field', { htmlFor: `${id}-key` }, 'Chave da API'), h('div.rowx', null, from, Object.assign(key, { id: `${id}-key` }), env), keyHint, link),
    h('div.f.wide', null, h('label.field', { htmlFor: `${id}-model` }, 'Modelos'), picked, h('div.rowx', null, Object.assign(model, { id: `${id}-model` }), addTyped, listing), found, room)));
  env.ariaLabel = 'Nome da variável de ambiente';
  const keep = during(save, 'Salvando…', async () => {
    needModel();
    const [note, tone] = watchCrew(), saved = await send('ai/save', draft());
    await refresh(); changed(); await openAgents(`${saved.name} salvo. Use Testar para conferir se responde. ${note()}`.trim(), null, tone());
  });
  save.setAttribute('form', id);
  frame(a ? `Editar ${a.name}` : 'Novo agente', 'Agentes de IA', body, [msg, h('div.dfoot', null, h('span.dim', null, 'Testar envia só uma palavra a cada modelo.'), h('span.grow'), test, save)], () => openAgents());
  pick(!!a);
  if (!a) pick();
  provider.focus();
}

// ---------- análise ----------

/** Mostra o que vai ser enviado e para quem. Nada sai antes do clique em Enviar.
 *  compose(ids): o texto, com as partes marcadas; field: o que a pessoa pode escrever; onSend({ to, text, said, ips }).
 *  to: quem vem marcado; keep(quem): avisa a escolha quando a janela vai ser trocada por outra.
 *  known: numeração de IPs já usada na conversa, para [IP 1] continuar sendo o mesmo endereço.
 *  retry(signal, pergunta) lê de novo o que falhou; warn: o que falta e compromete a análise.
 *  scope: { text, label, run } diz o que foi lido e como ler outra coisa; moved(pergunta) devolve como ler de novo, se ela pedir outro alvo. */
export function review({ ctx, title, over, compose, parts = [], notes = [], field, scope, moved = () => null, retry, warn, notice, known, to: start, keep, onSend }) {
  const { el: msg, say } = status(), list = [...start, defaultAgent(), ...choices()].filter((a, i, all) => a && all.findIndex((b) => same(a, b)) === i);
  const boxes = list.map((a) => [a, h('input', { type: 'checkbox', checked: start.includes(a), onchange: () => draw() })]);
  const chosen = () => boxes.filter(([, b]) => b.checked).map(([a]) => a);
  const text = h('textarea.yaml', { spellcheck: false, ariaLabel: 'Texto que será enviado' }), extra = h('textarea', { rows: 2, ariaLabel: field.label, value: field.value ?? '', placeholder: field.placeholder, maxLength: 4000 });
  const sure = h('input', { type: 'checkbox' }), sureLabel = h('span'), sureBox = h('label.sure', null, sure, sureLabel), go = h('button.primary', { type: 'button' });
  const size = h('span.dim'), found = h('p.dim'), again = h('button', { type: 'button', hidden: !scope?.run, onclick: () => reread(scope.run) }, scope?.label), redo = h('button', { type: 'button', hidden: !retry, onclick: () => reread(retry) }, 'Ler de novo');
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
    for (const el of [extra, again, redo]) el.disabled = busy;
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
    notes.length > 0 && h('div.note', null, `A análise não vai considerar:\n${notes.map((n) => `• ${n}`).join('\n')}`, h('div', null, redo)),
    h('div', null, h('b', null, 'O que será enviado'), found), text, size),
  [msg, h('div.dfoot', null, sureBox, h('span.grow'), go)]);
  if (warn) say(warn); else if (notice) say(notice, 'note');
  fill(); (field.required && !extra.value ? extra : go).focus();
}
/** Lista de agentes em dia; sem nenhum ativo, abre o cadastro. */
export async function anyAgent() {
  try { await refresh(); } catch (e) { toast(e.message); return false; }
  if (aiReady()) return true;
  openAgents(); return false;
}

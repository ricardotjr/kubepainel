// Agentes de IA cadastrados. O arquivo guarda só o cadastro: a chave fica no cofre (vault.mjs) e nunca volta para a tela.
import { randomInt, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { PROVIDERS, atHome, cleanUrl, stays } from './ai.mjs';
import { removeAll } from './chats.mjs';
import { DIR, fail, readJSON, writeJSON } from './config.mjs';
import { vault } from './vault.mjs';
import { CREW, TEAM } from '../public/crew.js';

export const FILE = join(DIR, 'agentes.json');

// Lido a cada uso: o app e o `npm start` podem estar abertos juntos.
const file = () => readJSON(FILE, (d) => Array.isArray(d.agentes), 'Corrija ou apague para cadastrar de novo.');
const load = () => (file()?.agentes ?? []).filter((a) => Object.hasOwn(PROVIDERS, a?.provider));
/** inicial: { id, model }, o modelo que começa as conversas; sem ele, é o Orquestrador. (Antes do Orquestrador, a escolha ficava em `padrao`, que deixou de valer.)
 *  orquestrador: { equipe: [{ id, model, bom }], sorteada }. O primeiro da equipe coordena. Sem model, vale o do cadastro. */
function chosen() {
  const d = file(), o = d?.orquestrador;
  return { inicial: d?.inicial, equipe: [o?.chefe, ...(Array.isArray(o?.equipe) ? o.equipe : [])].filter((x) => typeof x?.id === 'string'), sorteada: o?.sorteada === true };
}
/** Sem repetição, sem quem saiu do cadastro e dentro do limite. */
function tidy(equipe, agentes) {
  const seen = new Set();
  return equipe.flatMap(({ id, model, bom }) => {
    const a = agentes.find((x) => x.id === id), other = a && modelOf(model) !== a.model ? modelOf(model) : '', key = `${id}|${other}`;
    if (!a || seen.has(key)) return [];
    seen.add(key);
    return [{ id, ...(other && { model: other }), ...(bom && { bom }) }];
  }).slice(0, TEAM);
}
const working = (equipe, agentes) => equipe.some((x) => agentes.some((a) => a.on && a.id === x.id));
/** Até TEAM agentes ativos, ao acaso, ou null se não houver dois. Quem está sem chave só entra se faltar gente. */
function draw(agentes) {
  const on = agentes.filter((a) => a.on), fit = on.filter((a) => { const v = view(a); return !v.missing && !v.lost; }), l = [...(fit.length > 1 ? fit : on)];
  if (l.length < 2) return null;
  for (let i = l.length - 1; i > 0; i--) { const j = randomInt(i + 1); [l[i], l[j]] = [l[j], l[i]]; }
  return l.slice(0, TEAM).map(({ id }) => ({ id }));
}
/** Toda gravação passa por aqui, e por isso o Orquestrador nunca fica sem ninguém: se nenhum agente ativo estiver marcado, há um sorteio. */
function store(agentes, more) {
  const { inicial, equipe: had, sorteada } = { ...chosen(), ...more }, team = tidy(had, agentes), drawn = working(team, agentes) ? null : draw(agentes), equipe = drawn ?? team;
  writeJSON(FILE, { agentes, ...(agentes.some((a) => a.id === inicial?.id) && { inicial }), ...(equipe.length && { orquestrador: { equipe, ...((drawn || sorteada) && { sorteada: true }) } }) });
}
const origin = (url) => new URL(url).origin;

// Uma alteração por vez: abrir o cofre demora de propósito, e duas ao mesmo tempo se atropelariam nos arquivos.
let last = Promise.resolve();
const turn = (fn) => { const p = last.then(fn); last = p.catch(() => {}); return p; };

/** Versões antigas gravavam a chave no cadastro, em texto aberto. Passa todas para o cofre, que precisa estar aberto. */
function protect() {
  const all = load(), open = all.filter((a) => a.key);
  if (!open.length) return;
  for (const a of open) { a.vault = vault.seal(origin(a.url), a.key); delete a.key; }
  store(all);
}

// exposed: a chave ainda está em texto aberto; lost: falta a chave, porque o cofre foi apagado ou trocado.
const view = ({ id, name, provider, url, model, env, on, key, vault: ref }) => ({ id, name, provider, url, model, env, on, saved: !!key || vault.has(ref), exposed: !!key, lost: !env && !key && !vault.has(ref) && !!(ref || PROVIDERS[provider].keys), host: new URL(url).host, local: stays({ provider, url, model }), home: atHome({ provider, url }), missing: !!env && !process.env[env] });
const find = (all, id) => all.find((a) => a.id === id) ?? (() => { throw fail('Este agente não existe mais. Feche e abra a tela.', 404); })();
const KEY = /^[\x21-\x7e]+$/;
const line = (v, max) => (typeof v === 'string' ? v.trim() : '').slice(0, max);
const modelOf = (v) => line(v, 200).replace(/^models\//, '');

/** Junta o que veio da tela com o que já está salvo. A tela nunca tem a chave, só diz se ela mudou: `key` é a digitada; `vault`, a que já estava guardada. */
function merge(all, b) {
  const old = b.id ? find(all, b.id) : null, p = Object.hasOwn(PROVIDERS, b.provider ?? '') && PROVIDERS[b.provider];
  if (!p) throw fail('Escolha o provedor.');
  const url = cleanUrl(b.url || p.url, p.api), env = line(b.env, 200), typed = line(b.key, 5000), model = modelOf(b.model);
  if (env && !/^[A-Za-z_]\w*$/.test(env)) throw fail('Nome de variável inválido. Exemplo: OPENAI_API_KEY');
  if (typed && !KEY.test(typed)) throw fail('A chave tem espaço ou caractere estranho. Copie de novo.');
  const kept = !env && !typed && !b.forget && (old?.key || vault.has(old?.vault)) ? old : null;
  if (kept) {
    if (origin(old.url) !== origin(url)) throw fail('O endereço mudou. Digite a chave de novo, para a antiga não ir parar em outro serviço.');
  }
  return { id: old?.id ?? randomUUID(), name: line(b.name, 60), provider: b.provider, url, model, key: env ? '' : typed || kept?.key || '', vault: kept?.vault ?? '', env, on: b.on !== false };
}
/** Agente pronto para uso, com a chave que vem da variável de ambiente, se for o caso. */
function ready(a) {
  if (a.env && !process.env[a.env]) throw fail(`A variável ${a.env} não existe onde o kubepainel foi aberto. Se você usa o app, cole a chave no cadastro.`);
  const key = (a.env ? process.env[a.env] : a.key || (a.vault ? vault.reveal(a.vault, origin(a.url)) : '')).trim();
  if (!key && PROVIDERS[a.provider].keys) throw fail('Falta a chave da API.');
  if (key && !KEY.test(key)) throw fail(`A chave na variável ${a.env} tem espaço, quebra de linha ou caractere estranho.`);
  return { ...a, key };
}

export const list = () => load().map(view);
const exposed = (id) => load().some((a) => a.id === id && a.key);
/** Uma chave em texto aberto só volta a ser usada depois de ir para o cofre. model: outro modelo do mesmo agente, só neste pedido. */
export const use = (id, model) => turn(() => {
  const other = model === undefined ? null : modelOf(model);
  if (other === '') throw fail('Escolha o modelo.');
  if (exposed(id)) protect();
  const a = find(load(), id);
  return ready(other ? { ...a, model: other } : a);
});
/** Agente ainda na tela, para buscar modelos ou testar antes de salvar. */
export const draft = (b) => turn(() => { if (exposed(b.id)) protect(); return ready(merge(load(), b)); });

export const save = (b) => turn(() => {
  const all = load(), a = merge(all, b), old = all.find((x) => x.id === a.id), before = old?.vault, { inicial: def, equipe } = chosen();
  if (!a.model) throw fail('Escolha o modelo.');
  if (!a.key && !a.vault && !a.env && PROVIDERS[a.provider].keys) throw fail('Falta a chave da API.');
  const taken = (n) => all.some((x) => x.id !== a.id && x.name.toLowerCase() === n.toLowerCase());
  if (a.name && taken(a.name)) throw fail(`Já existe um agente chamado ${a.name}.`);
  if (!a.name) { const { short } = PROVIDERS[a.provider]; a.name = short; for (let n = 2; taken(a.name); n++) a.name = `${short} ${n}`; }
  // Quem muda o modelo ou o serviço no cadastro espera ver a mudança no chat: a troca feita por lá deixa de valer.
  const moved = !!old && (old.provider !== a.provider || old.url !== a.url), inicial = def?.id === a.id && (moved || old.model !== a.model) ? { id: a.id } : def;
  const same = tidy(equipe.map((x) => (moved && x.id === a.id ? { ...x, model: '' } : x)), all), next = typeof b.crew === 'boolean' ? mark(same, a.id, b.crew) : same;
  if (a.key) a.vault = vault.seal(origin(a.url), a.key);
  delete a.key;
  const at = all.findIndex((x) => x.id === a.id);
  if (at < 0) all.push(a); else all[at] = a;
  try { store(all, { inicial, equipe: next, ...(next !== same && { sorteada: false }) }); } catch (e) { if (a.vault !== before) vault.drop(a.vault); throw e; }
  if (before !== a.vault) vault.drop(before);
  return view(a);
});
export const toggle = (id, on) => turn(() => {
  const all = load(), a = find(all, id);
  a.on = !!on; store(all);
  return view(a);
});
/** { id, model } do modelo que começa as conversas, ou null quando é o Orquestrador. */
export function standard() {
  const def = file()?.inicial, a = def && load().find((x) => x.id === def.id);
  return a ? { id: a.id, model: modelOf(def.model) || a.model } : null;
}
export const prefer = (id, model) => turn(() => {
  const all = load();
  store(all, { inicial: id === CREW ? undefined : choice(all, { id, model }) });
  return standard();
});
/** Um modelo de um agente, como fica no arquivo: igual ao do cadastro, não é gravado, para acompanhar quando ele mudar. */
function choice(all, { id, model } = {}) {
  const a = find(all, id), other = modelOf(model);
  return { id: a.id, ...(other && other !== a.model && { model: other }) };
}
/** Quem faz parte do Orquestrador: { team: [{ id, model, good }], drawn }. O primeiro coordena; drawn: foi sorteio. */
export function crew() {
  const { equipe, sorteada } = chosen();
  return { team: tidy(equipe, load()).map((x) => ({ id: x.id, model: x.model ?? '', good: line(x.bom, 120) })), drawn: sorteada };
}
function mark(equipe, id, on) {
  const has = equipe.some((x) => x.id === id);
  if (on === has) return equipe;
  if (on && equipe.length >= TEAM) throw fail(`O Orquestrador aceita até ${TEAM} modelos. Desmarque um antes de incluir este.`);
  return on ? [...equipe, { id }] : equipe.filter((x) => x.id !== id);
}
/** Marca ou desmarca um agente no Orquestrador. */
export const enlist = (id, on) => turn(() => {
  const all = load();
  find(all, id); store(all, { equipe: mark(tidy(chosen().equipe, all), id, !!on), sorteada: false });
  return crew();
});
/** Equipe montada na tela, ou um sorteio pedido pela pessoa. */
export const assemble = (b) => turn(() => {
  const all = load();
  if (b.draw === true) {
    const equipe = draw(all);
    if (!equipe) throw fail('Para sortear, é preciso ter dois agentes ativos.');
    store(all, { equipe, sorteada: true }); return crew();
  }
  if (!Array.isArray(b.team)) throw fail('Pedido inválido');
  if (b.team.length > TEAM) throw fail(`O Orquestrador aceita até ${TEAM} modelos.`);
  const equipe = tidy(b.team.map((t) => ({ ...choice(all, t ?? {}), bom: line(String(t?.good ?? '').replace(/\s+/g, ' '), 120) })), all);
  if (equipe.length < 2) throw fail('O Orquestrador precisa de dois modelos diferentes.');
  store(all, { equipe, sorteada: false });
  return crew();
});
/** Um cadastro feito antes do Orquestrador, ou editado à mão, também passa pelo sorteio. */
export const settle = () => turn(() => { const all = load(); if (!working(chosen().equipe, all) && draw(all)) store(all); });
export const remove = (id) => turn(() => {
  const all = load(), a = find(all, id);
  store(all.filter((x) => x.id !== id)); vault.drop(a.vault);
  return { ok: true };
});

const VAULT = {
  criar: (b) => vault.create(b.password), abrir: (b) => vault.unlock(b.password), trocar: (b) => vault.change(b.password, b.next),
  trancar: () => vault.lock(), apagar: () => { vault.reset(); removeAll(); }, // sem o cofre, as conversas não abrem mais
};
export const safe = (b) => turn(async () => {
  if (!Object.hasOwn(VAULT, b.action ?? '')) throw fail('Pedido inválido');
  await VAULT[b.action](b);
  if (vault.status().open) protect();
  return vault.status();
});

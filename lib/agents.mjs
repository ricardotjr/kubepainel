// Agentes de IA cadastrados. O arquivo guarda só o cadastro: a chave fica no cofre (vault.mjs) e nunca volta para a tela.
import { randomUUID } from 'node:crypto';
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
/** padrao: { id, model }, quem responde no chat quando a pessoa não escolhe. orquestrador: { chefe, equipe }, a equipe montada por ela.
 *  Sem model, vale o do cadastro. O que cita um agente removido sai junto com ele. */
function store(agentes, more = {}) {
  const { padrao, orquestrador: o } = { padrao: file()?.padrao, orquestrador: file()?.orquestrador, ...more }, has = (x) => agentes.some((a) => a.id === x?.id);
  const equipe = (Array.isArray(o?.equipe) ? o.equipe : []).filter(has);
  writeJSON(FILE, { agentes, ...((has(padrao) || padrao?.id === CREW) && { padrao }), ...(equipe.length && { orquestrador: { ...(has(o.chefe) && { chefe: o.chefe }), equipe } }) });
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
  const all = load(), a = merge(all, b), old = all.find((x) => x.id === a.id), before = old?.vault, def = file()?.padrao;
  if (!a.model) throw fail('Escolha o modelo.');
  if (!a.key && !a.vault && !a.env && PROVIDERS[a.provider].keys) throw fail('Falta a chave da API.');
  const taken = (n) => all.some((x) => x.id !== a.id && x.name.toLowerCase() === n.toLowerCase());
  if (a.name && taken(a.name)) throw fail(`Já existe um agente chamado ${a.name}.`);
  if (!a.name) { const { short } = PROVIDERS[a.provider]; a.name = short; for (let n = 2; taken(a.name); n++) a.name = `${short} ${n}`; }
  if (a.key) a.vault = vault.seal(origin(a.url), a.key);
  delete a.key;
  const at = all.findIndex((x) => x.id === a.id);
  if (at < 0) all.push(a); else all[at] = a;
  // Quem muda o modelo ou o serviço no cadastro espera ver a mudança no chat: a troca feita por lá deixa de valer.
  const kept = def?.id === a.id && (old.model !== a.model || old.provider !== a.provider || old.url !== a.url) ? { id: a.id } : def;
  try { store(all, { padrao: kept }); } catch (e) { if (a.vault !== before) vault.drop(a.vault); throw e; }
  if (before !== a.vault) vault.drop(before);
  return view(a);
});
export const toggle = (id, on) => turn(() => {
  const all = load(), a = find(all, id);
  a.on = !!on; store(all);
  return view(a);
});
/** { id, model } de quem responde no chat por padrão, ou null se ninguém foi escolhido. */
export function standard() {
  const def = file()?.padrao, a = def && def.id !== CREW && load().find((x) => x.id === def.id);
  return a ? { id: a.id, model: modelOf(def.model) || a.model } : def?.id === CREW ? { id: CREW, model: '' } : null;
}
export const prefer = (id, model) => turn(() => {
  const all = load();
  store(all, { padrao: id === CREW ? { id } : choice(all, { id, model }) });
  return standard();
});
/** Um modelo de um agente, como fica no arquivo: igual ao do cadastro, não é gravado, para acompanhar quando ele mudar. */
function choice(all, { id, model } = {}) {
  const a = find(all, id), other = modelOf(model);
  return { id: a.id, ...(other && other !== a.model && { model: other }) };
}
/** Equipe do orquestrador: { chief, team: [{ id, model, good }] }, ou null quando vale a automática, com todos os ativos. */
export function crew() {
  const o = file()?.orquestrador, item = (x) => ({ id: x.id, model: modelOf(x.model), good: line(x.bom, 120) });
  return Array.isArray(o?.equipe) && o.equipe.length ? { chief: o.chefe ? item(o.chefe) : null, team: o.equipe.map(item) } : null;
}
export const assemble = (b) => turn(() => {
  const all = load();
  if (b.auto === true) { store(all, { orquestrador: undefined }); return crew(); }
  if (!Array.isArray(b.team) || !b.team.length) throw fail('Escolha ao menos um modelo para a equipe.');
  if (b.team.length > TEAM) throw fail(`A equipe pode ter até ${TEAM} modelos.`);
  const equipe = b.team.map((t) => { const bom = line(String(t?.good ?? '').replace(/\s+/g, ' '), 120); return { ...choice(all, t ?? {}), ...(bom && { bom }) }; }), chefe = choice(all, b.chief ?? {});
  if (new Set([chefe, ...equipe].map((x) => `${x.id}|${x.model ?? ''}`)).size < 2) throw fail('O orquestrador precisa de dois modelos diferentes, contando quem coordena.');
  store(all, { orquestrador: { chefe, equipe } });
  return crew();
});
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

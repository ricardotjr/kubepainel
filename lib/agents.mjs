// Agentes de IA cadastrados. Ficam em um arquivo que só o usuário deste computador lê; a chave nunca volta para a tela.
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PROVIDERS, cleanUrl, stays } from './ai.mjs';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const DIR = process.env.KUBEPAINEL_CONFIG || (process.platform === 'win32'
  ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Kubepainel')
  : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'kubepainel'));
export const FILE = join(DIR, 'agentes.json');

// Lido a cada uso: o app e o `npm start` podem estar abertos juntos.
function load() {
  let text;
  try { text = readFileSync(FILE, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return []; throw fail(`Não consegui ler ${FILE}: ${e.message}`, 500); }
  try {
    const { agentes } = JSON.parse(text);
    if (Array.isArray(agentes)) return agentes.filter((a) => Object.hasOwn(PROVIDERS, a?.provider));
  } catch { /* cai no aviso */ }
  throw fail(`O arquivo ${FILE} está com problema. Corrija ou apague para cadastrar de novo.`, 500);
}
function store(agentes) {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const tmp = `${FILE}.${randomUUID()}`;
  try {
    writeFileSync(tmp, `${JSON.stringify({ agentes }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    chmodSync(tmp, 0o600);
    renameSync(tmp, FILE); // troca de uma vez: uma queda no meio não deixa o arquivo pela metade
  } catch (e) { rmSync(tmp, { force: true }); throw fail(`Não consegui gravar ${FILE}: ${e.message}`, 500); }
}

const view = ({ id, name, provider, url, model, env, on, key }) => ({ id, name, provider, url, model, env, on, saved: !!key, host: new URL(url).host, local: stays({ provider, url, model }), missing: !!env && !process.env[env] });
const find = (all, id) => all.find((a) => a.id === id) ?? (() => { throw fail('Este agente não existe mais. Feche e abra a tela.', 404); })();
const line = (v, max) => (typeof v === 'string' ? v.trim() : '').slice(0, max);

/** Junta o que veio da tela com o que já está salvo. A tela nunca tem a chave, só diz se ela mudou. */
function merge(all, b) {
  const old = b.id ? find(all, b.id) : null, p = Object.hasOwn(PROVIDERS, b.provider ?? '') && PROVIDERS[b.provider];
  if (!p) throw fail('Escolha o provedor.');
  const url = cleanUrl(b.url || p.url, p.api), env = line(b.env, 200), typed = line(b.key, 5000), model = line(b.model, 200).replace(/^models\//, '');
  if (env && !/^[A-Za-z_]\w*$/.test(env)) throw fail('Nome de variável inválido. Exemplo: OPENAI_API_KEY');
  if (typed && !/^[\x21-\x7e]+$/.test(typed)) throw fail('A chave tem espaço ou caractere estranho. Copie de novo.');
  let key = env ? '' : typed;
  if (!env && !typed && old?.key && !b.forget) {
    if (new URL(old.url).origin !== new URL(url).origin) throw fail('O endereço mudou. Digite a chave de novo, para a antiga não ir parar em outro serviço.');
    key = old.key;
  }
  return { id: old?.id ?? randomUUID(), name: line(b.name, 60), provider: b.provider, url, model, key, env, on: b.on !== false };
}
/** Agente pronto para uso, com a chave que vem da variável de ambiente, se for o caso. */
function ready(a) {
  if (a.env && !process.env[a.env]) throw fail(`A variável ${a.env} não existe onde o kubepainel foi aberto. Se você usa o app, cole a chave no cadastro.`);
  const key = (a.env ? process.env[a.env] : a.key).trim();
  if (!key && PROVIDERS[a.provider].keys) throw fail('Falta a chave da API.');
  return { ...a, key };
}

export const list = () => load().map(view);
export const use = (id) => ready(find(load(), id));
/** Agente ainda na tela, para buscar modelos ou testar antes de salvar. */
export const draft = (b) => ready(merge(load(), b));

export function save(b) {
  const all = load(), a = merge(all, b);
  if (!a.model) throw fail('Escolha o modelo.');
  if (!a.key && !a.env && PROVIDERS[a.provider].keys) throw fail('Falta a chave da API.');
  const taken = (n) => all.some((x) => x.id !== a.id && x.name.toLowerCase() === n.toLowerCase());
  if (a.name && taken(a.name)) throw fail(`Já existe um agente chamado ${a.name}.`);
  if (!a.name) { const { short } = PROVIDERS[a.provider]; a.name = short; for (let n = 2; taken(a.name); n++) a.name = `${short} ${n}`; }
  const at = all.findIndex((x) => x.id === a.id);
  if (at < 0) all.push(a); else all[at] = a;
  store(all);
  return view(a);
}
export function toggle(id, on) {
  const all = load(), a = find(all, id);
  a.on = !!on; store(all);
  return view(a);
}
export function remove(id) {
  const all = load(); find(all, id);
  store(all.filter((a) => a.id !== id));
  return { ok: true };
}

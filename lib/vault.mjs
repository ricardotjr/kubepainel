// Cofre próprio do kubepainel para as chaves de API, em um arquivo criptografado que só a senha mestra abre.
// O formato é nosso; as contas são AES-256-GCM e scrypt, que vêm no Node: uma cifra inventada seria mais fácil de quebrar.
//   senha mestra --scrypt--> abre a chave do cofre (sorteada) --AES--> abre cada item
// A senha não é gravada. Sem ela, ninguém recupera os itens, nem quem copiar o arquivo.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scrypt } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { DIR, fail, readJSON, writeJSON } from './config.mjs';

export const FILE = join(DIR, 'cofre.json');
const FORMAT = 'kubepainel-cofre/1', MIN = 10;
const COST = { N: 2 ** 17, r: 8, p: 1, maxmem: 2 ** 28 }; // 128 MB por tentativa: encarece testar senhas em massa. Fixo aqui, e não no arquivo
const derive = async (password, salt) => promisify(scrypt)(password.normalize('NFKC'), Buffer.from(salt, 'base64'), 32, COST);

// `label` entra na conferência do AES-GCM: um trecho cifrado copiado para outro lugar do arquivo, ou para outro endereço, não abre.
function encrypt(key, label, data) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(`${FORMAT}|${label}`));
  return Buffer.concat([iv, c.update(data), c.final(), c.getAuthTag()]).toString('base64');
}
function decrypt(key, label, text) {
  const b = Buffer.from(text, 'base64'), d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(`${FORMAT}|${label}`)).setAuthTag(b.subarray(-16));
  return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]);
}

const load = () => readJSON(FILE, (d) => d.formato === FORMAT && typeof d.sal === 'string' && typeof d.chave === 'string' && d.itens && typeof d.itens === 'object', 'Se não houver cópia dele, apague-o e cadastre as chaves de novo.');
const locked = () => fail('O cofre está trancado.', 423);
const LABEL = 'chave do cofre', itemLabel = (ref, origin) => `item|${ref}|${origin}`;

let open = null; // { id, key }: a chave do cofre, só na memória. `id` diz de qual cofre ela é, porque outro painel pode ter criado um novo
const same = (file) => open && file?.id === open.id;
function strong(password) {
  if (typeof password !== 'string' || [...password].length < MIN) throw fail(`Use uma senha com pelo menos ${MIN} caracteres.`);
  if (password.length > 1000) throw fail('A senha é longa demais.');
}
async function wrap(password, key) {
  const sal = randomBytes(16).toString('base64');
  return { sal, chave: encrypt(await derive(password, sal), LABEL, key) };
}
async function unwrap(file, password) {
  const kek = await derive(typeof password === 'string' ? password.slice(0, 1000) : '', file.sal);
  try { return decrypt(kek, LABEL, file.chave); } catch { throw fail('Senha incorreta.', 403); }
}
const need = () => load() ?? (() => { throw fail('O cofre ainda não existe.', 404); })();

export const vault = {
  status() { const file = load(); return { exists: !!file, open: !!same(file) }; },
  async create(password) {
    strong(password);
    if (load()) throw fail('O cofre já existe. Abra com a senha dele.', 409);
    const key = randomBytes(32), file = { formato: FORMAT, id: randomUUID(), ...await wrap(password, key), itens: {} };
    writeJSON(FILE, file); open = { id: file.id, key };
  },
  async unlock(password) { const file = need(); open = { id: file.id, key: await unwrap(file, password) }; },
  lock() { open?.key.fill(0); open = null; },
  async change(password, next) {
    strong(next);
    const old = need(), key = await unwrap(old, password), wrapped = await wrap(next, key), file = need();
    if (file.id !== old.id) throw fail('O cofre mudou enquanto a senha era trocada. Tente de novo.', 409);
    writeJSON(FILE, { ...file, ...wrapped }); open = { id: file.id, key };
  },
  /** Senha esquecida: apaga o cofre com tudo o que ele guarda. */
  reset() { this.lock(); rmSync(FILE, { force: true }); },

  /** Cifra e abre o que fica fora do arquivo do cofre, com a chave dele. `label` prende o texto ao lugar a que pertence. */
  close(label, text) { if (!same(load())) throw locked(); return encrypt(open.key, `fora|${label}`, text); },
  open(label, text) {
    if (!same(load())) throw locked();
    try { return decrypt(open.key, `fora|${label}`, text).toString(); } catch { throw fail('Isto não abre com o cofre atual: foi guardado em outro cofre, ou o arquivo foi alterado.'); }
  },

  has(ref) { const file = load(); return !!ref && !!file && Object.hasOwn(file.itens, ref); },
  /** Guarda a chave presa ao endereço a que pertence e devolve a referência dela. */
  seal(origin, secret) {
    const file = load();
    if (!same(file)) throw locked();
    const ref = randomUUID();
    file.itens[ref] = encrypt(open.key, itemLabel(ref, origin), secret);
    writeJSON(FILE, file);
    return ref;
  },
  reveal(ref, origin) {
    const file = load();
    if (!file || !Object.hasOwn(file.itens, ref)) throw fail('A chave deste agente não está mais no cofre. Clique em Editar e digite de novo.');
    if (!same(file)) throw locked();
    try { return decrypt(open.key, itemLabel(ref, origin), file.itens[ref]).toString(); } catch { throw fail('A chave não abriu: ela foi guardada para outro endereço, ou o cofre foi alterado. Clique em Editar e digite de novo.'); }
  },
  drop(ref) { const file = load(); if (!file || !Object.hasOwn(file.itens, ref)) return; delete file.itens[ref]; writeJSON(FILE, file); },
};

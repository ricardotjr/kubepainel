// Conversas com a IA. Trazem dados do cluster, então ficam em disco só criptografadas com a chave do cofre (vault.mjs), um arquivo por conversa.
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DIR, fail, readJSON, writeJSON } from './config.mjs';
import { vault } from './vault.mjs';

const FOLDER = join(DIR, 'conversas'), ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const MAX = 2_800_000; // o servidor recusa pedidos de mais de 3 milhões de caracteres
const fileOf = (id) => { if (!ID.test(id ?? '')) throw fail('Conversa inválida'); return join(FOLDER, `${id}.json`); };
const ids = () => (existsSync(FOLDER) ? readdirSync(FOLDER) : []).filter((f) => f.endsWith('.json') && ID.test(f.slice(0, -5))).map((f) => f.slice(0, -5));
const load = (id) => readJSON(fileOf(id), (d) => typeof d.resumo === 'string' && typeof d.dados === 'string', 'Exclua esta conversa.');
const line = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '').slice(0, max);

export const count = () => ids().length;
/** Da mais nova para a mais antiga. Trancado, diz só quantas são. `lost`: as que não abrem mais, porque são de um cofre apagado ou o arquivo tem problema. */
export function list() {
  const all = ids();
  if (!vault.status().open) return { locked: true, total: all.length, chats: [], lost: 0 };
  const chats = all.flatMap((id) => { try { return [{ ...JSON.parse(vault.open(`conversa|${id}|resumo`, load(id).resumo)), id }]; } catch { return []; } });
  return { locked: false, total: all.length, chats: chats.sort((a, b) => b.last - a.last), lost: all.length - chats.length };
}
export function read(id) {
  const file = load(id);
  if (!file) throw fail('Esta conversa não existe mais.', 404);
  return JSON.parse(vault.open(`conversa|${id}|dados`, file.dados));
}
export function save(chat) {
  const file = fileOf(chat?.id), text = JSON.stringify(chat);
  if (!Array.isArray(chat.turns) || !Number.isFinite(chat.last)) throw fail('Conversa inválida');
  if (text.length > MAX) throw fail('A conversa ficou grande demais para guardar. Comece uma nova.', 413);
  const brief = { title: line(chat.title, 120), cluster: line(chat.ctx?.name, 200), env: line(chat.ctx?.env, 10), over: line(chat.over, 200), last: chat.last, turns: chat.turns.length };
  writeJSON(file, { resumo: vault.close(`conversa|${chat.id}|resumo`, JSON.stringify(brief)), dados: vault.close(`conversa|${chat.id}|dados`, text) });
  return { ok: true };
}
/** Excluir não pede o cofre aberto: quem esqueceu a senha também precisa poder apagar. */
export function remove(id) { rmSync(fileOf(id), { force: true }); return { ok: true }; }
export function removeAll() { for (const id of ids()) remove(id); return { ok: true }; }

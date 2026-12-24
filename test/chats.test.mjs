import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'kp-chat-'));
process.env.KUBEPAINEL_CONFIG = join(dir, 'cfg');
const chats = await import('../lib/chats.mjs');
const agents = await import('../lib/agents.mjs');
after(() => rmSync(dir, { recursive: true, force: true }));

const PASS = 'senha de teste comprida', FOLDER = join(dir, 'cfg', 'conversas'), locked = { status: 423 };
const make = (o = {}) => ({ id: randomUUID(), ctx: { id: 'c', name: 'loja-prod', env: 'prod' }, title: 'Por que pedidos caiu?', over: 'Namespace loja', last: 1000, ips: [['10.0.3.17', 1]],
  turns: [{ at: 1, mode: 'livre', ask: '', question: 'Por que pedidos caiu?', text: 'Deployment loja/pedidos', answers: [{ agent: { id: 'a', name: 'Claude' }, reply: { text: 'Credencial recusada' } }] }], ...o });

test('sem cofre aberto, nenhuma conversa é gravada', () => {
  assert.throws(() => chats.save(make()), locked);
  assert.equal(existsSync(FOLDER), false);
  assert.deepEqual(chats.list(), { locked: true, total: 0, chats: [], lost: 0 });
});
test('a conversa volta igual e o arquivo não mostra nada dela', async () => {
  await agents.safe({ action: 'criar', password: PASS });
  const a = make(), b = make({ title: 'Outra', last: 2000 });
  chats.save(a); chats.save(b);
  assert.deepEqual(chats.read(a.id), a);
  assert.deepEqual(chats.list().chats.map((c) => c.title), ['Outra', 'Por que pedidos caiu?'], 'a mais nova primeiro');
  assert.deepEqual(chats.list().chats[1], { id: a.id, title: a.title, cluster: 'loja-prod', env: 'prod', over: 'Namespace loja', last: 1000, turns: 1 });
  const raw = readFileSync(join(FOLDER, `${a.id}.json`), 'utf8');
  for (const s of ['pedidos', 'loja', '10.0.3.17', 'Credencial', 'Claude']) for (const v of [s, Buffer.from(s).toString('base64')]) assert.ok(!raw.includes(v), s);
  if (process.platform !== 'win32') { assert.equal(statSync(FOLDER).mode & 0o777, 0o700); assert.equal(statSync(join(FOLDER, `${a.id}.json`)).mode & 0o777, 0o600); }
  chats.save({ ...a, title: 'Novo nome', last: 3000 });
  assert.equal(chats.count(), 2, 'gravar de novo não duplica'); assert.equal(chats.list().chats[0].title, 'Novo nome');
});
test('trancado, não lê nem grava, mas exclui; trocar a senha mantém as conversas', async () => {
  const [{ id }] = chats.list().chats;
  await agents.safe({ action: 'trancar' });
  assert.deepEqual(chats.list(), { locked: true, total: 2, chats: [], lost: 0 });
  assert.throws(() => chats.read(id), locked); assert.throws(() => chats.save(make()), locked);
  await agents.safe({ action: 'abrir', password: PASS }); await agents.safe({ action: 'trocar', password: PASS, next: `${PASS} nova` });
  assert.equal(chats.read(id).title, 'Novo nome');
  await agents.safe({ action: 'trancar' }); chats.remove(id);
  assert.equal(chats.count(), 1); assert.throws(() => chats.read(id), { status: 404 });
  await agents.safe({ action: 'abrir', password: `${PASS} nova` });
});
test('arquivo trocado de lugar ou estragado não abre, não derruba a lista e pode ser excluído', () => {
  const a = make({ last: 10 }), b = make({ last: 20 }), at = (c) => join(FOLDER, `${c.id}.json`);
  chats.save(a); chats.save(b); const before = chats.list().chats.length;
  renameSync(at(a), at(b));
  assert.throws(() => chats.read(b.id), /não abre com o cofre atual/);
  writeFileSync(at(a), '{ estragado');
  const l = chats.list(); assert.deepEqual([l.chats.length, l.lost, l.total], [before - 2, 2, before]);
  chats.remove(a.id); chats.remove(b.id); assert.equal(chats.list().lost, 0);
});
test('identificador e conteúdo inválidos são recusados', () => {
  for (const id of ['../cofre', '', undefined, 'constructor', `${randomUUID()}/../x`, `${randomUUID()}\n`]) for (const f of [chats.read, chats.remove, (x) => chats.save(make({ id: x }))]) assert.throws(() => f(id), /inválida/);
  assert.throws(() => chats.save(undefined), /inválida/); assert.throws(() => chats.save(make({ turns: 'x' })), /inválida/); assert.throws(() => chats.save(make({ last: null })), /inválida/);
  assert.throws(() => chats.save(make({ title: 'x'.repeat(2_900_000) })), { status: 413 });
});
test('excluir todas só apaga conversas; apagar o cofre apaga as conversas', async () => {
  chats.save(make()); writeFileSync(join(FOLDER, 'anotacao.txt'), 'da pessoa');
  chats.removeAll(); assert.deepEqual(readdirSync(FOLDER), ['anotacao.txt']);
  chats.save(make()); await agents.safe({ action: 'apagar' });
  assert.equal(chats.count(), 0);
});

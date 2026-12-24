import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROVIDERS, cleanUrl, complete, models } from '../lib/ai.mjs';
import { blocks, inline } from '../public/markdown.js';

const dir = mkdtempSync(join(tmpdir(), 'kp-ia-'));
process.env.KUBEPAINEL_CONFIG = join(dir, 'cfg');
const agents = await import('../lib/agents.mjs');
const { FILE: VAULT, vault } = await import('../lib/vault.mjs');

// Provedor falso: guarda o que recebeu e responde o que o teste mandar.
let got = [], reply = () => ({}), base;
const srv = http.createServer(async (q, r) => {
  let s = '';
  for await (const c of q) s += c;
  const req = { method: q.method, url: q.url, headers: q.headers, body: s && JSON.parse(s) };
  got.push(req);
  const { status = 200, headers = {}, json, raw } = await reply(req, got.length);
  r.writeHead(status, { 'content-type': 'application/json', ...headers }); r.end(raw ?? JSON.stringify(json));
});
before(async () => { await new Promise((ok) => srv.listen(0, '127.0.0.1', ok)); base = `http://127.0.0.1:${srv.address().port}`; });
after(() => { srv.closeAllConnections(); srv.close(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { got = []; });
const KEY = 'chave-de-teste-123', agent = (provider, o = {}) => ({ provider, url: base, model: 'm1', key: KEY, ...o });
const ask = (a, signal) => complete(a, { system: 'regras', text: 'incidente' }, signal);

test('Claude: pedido e resposta', async () => {
  reply = () => ({ json: { model: 'claude-opus-5-6', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: ' causa ' }], usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 7 } } });
  const r = await ask(agent('anthropic', { model: 'claude-opus-5-6' }));
  assert.deepEqual([r.text, r.cut, r.model, r.in, r.out], ['causa', false, 'claude-opus-5-6', 15, 7]);
  const [q] = got;
  assert.deepEqual([q.method, q.url, q.headers['x-api-key'], q.headers['anthropic-version'], q.headers.authorization], ['POST', '/v1/messages', KEY, '2026-10-21', undefined]);
  assert.deepEqual(q.body, { model: 'claude-opus-5-6', max_tokens: 16000, system: 'regras', messages: [{ role: 'user', content: 'incidente' }], thinking: { type: 'adaptive' }, output_config: { effort: 'medium' } });
  await ask(agent('anthropic', { model: 'claude-haiku-4-5' }));
  assert.ok(!('thinking' in got[1].body) && !('output_config' in got[1].body), 'modelo antigo não aceita estes campos');
});
test('Claude oficial pede o modelo reserva e, se a conta não tiver o recurso, segue sem ele', async (t) => {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, o) => {
    sent.push([url, JSON.parse(o.body).fallbacks, o.headers['anthropic-beta'], o.redirect]);
    return sent.length === 1 ? Response.json({ error: { type: 'invalid_request_error', message: 'Unexpected value(s) for the `anthropic-beta` header' } }, { status: 400 }) : Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] });
  });
  assert.equal((await ask(agent('anthropic', { url: 'https://api.anthropic.com', model: 'claude-opus-5-6' }))).text, 'ok');
  assert.deepEqual(sent, [['https://api.anthropic.com/v1/messages', 'default', 'server-side-fallback-2026-07-01', 'manual'], ['https://api.anthropic.com/v1/messages', undefined, undefined, 'manual']]);
});
test('OpenAI e Azure: não deixam a conversa guardada', async () => {
  reply = () => ({ json: { status: 'completed', model: 'gpt', output: [{ type: 'reasoning', summary: [] }, { type: 'message', content: [{ type: 'output_text', text: 'causa' }] }], usage: { input_tokens: 3, output_tokens: 4 } } });
  const r = await ask(agent('openai'));
  assert.deepEqual([r.text, r.in, r.out, r.cut], ['causa', 3, 4, false]);
  assert.deepEqual([got[0].url, got[0].headers.authorization], ['/responses', `Bearer ${KEY}`]);
  assert.deepEqual(got[0].body, { model: 'm1', instructions: 'regras', input: 'incidente', max_output_tokens: 16000, store: false });
  await ask(agent('azure'));
  assert.deepEqual([got[1].headers['api-key'], got[1].headers.authorization], [KEY, undefined]);
});
test('Gemini: pedido e resposta', async () => {
  reply = () => ({ json: { status: 'completed', model: 'gemini', steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'text', text: 'cau' }, { type: 'text', text: 'sa' }] }], usage: { total_input_tokens: 7, total_output_tokens: 2, total_thought_tokens: 9 } } });
  const r = await ask(agent('gemini'));
  assert.deepEqual([r.text, r.in, r.out, r.cut], ['causa', 7, 11, false]);
  assert.deepEqual([got[0].url, got[0].headers['x-goog-api-key'], got[0].headers['api-revision']], ['/interactions', KEY, '2026-05-20']);
  assert.deepEqual(got[0].body, { model: 'm1', system_instruction: 'regras', input: 'incidente', generation_config: { max_output_tokens: 16000 }, store: false });
});
test('formato da OpenAI imitado pelos demais, com ou sem chave', async () => {
  reply = () => ({ json: { model: 'llama', choices: [{ finish_reason: 'length', message: { content: '<think>hum\n</think>\ncausa' } }], usage: { prompt_tokens: 1, completion_tokens: 2 } } });
  const r = await ask(agent('ollama', { key: '' }));
  assert.deepEqual([r.text, r.cut, got[0].url, got[0].headers.authorization], ['causa', true, '/chat/completions', undefined]);
  assert.deepEqual(got[0].body.messages, [{ role: 'system', content: 'regras' }, { role: 'user', content: 'incidente' }]);
  reply = () => ({ json: { choices: [{ finish_reason: 'stop', message: { content: [{ type: 'thinking', thinking: [] }, { type: 'text', text: 'em partes' }] } }] } });
  assert.equal((await ask(agent('mistral'))).text, 'em partes');
  assert.equal(got[1].headers.authorization, `Bearer ${KEY}`);
});
test('recusa e resposta vazia viram aviso, não texto em branco', async () => {
  for (const [p, json, msg] of [
    ['anthropic', { stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [] }, /se recusou.*cyber/], ['openai', { status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'não posso' }] }] }, /não posso/],
    ['openai', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] }, /gastou todo o limite/], ['gemini', { status: 'failed', errors: [{ message: 'filtro' }] }, /filtro/],
    ['groq', { choices: [{ finish_reason: 'content_filter', message: { content: '' } }] }, /se recusou/], ['groq', { choices: [] }, /não mandou resposta/], ['groq', { choices: [{ finish_reason: 'stop', message: { content: ' ' } }] }, /vazia/],
  ]) { reply = () => ({ json }); await assert.rejects(ask(agent(p)), msg); }
});
test('cada erro diz o que fazer e nunca mostra a chave', async () => {
  for (const [status, json, msg] of [
    [401, { error: { message: `Incorrect API key provided: ${KEY}` } }, /chave foi recusada.*\[chave\]/], [404, { error: { message: 'model not found' } }, /Não encontrei este modelo/], [400, [{ error: { message: 'API key not valid', details: [{ reason: 'API_KEY_INVALID' }] } }], /chave foi recusada/],
    [429, { error: { code: 'insufficient_quota', message: 'quota' } }, /sem saldo/], [400, { detail: 'campo x' }, /erro 400.*campo x/], [401, { code: 'x', error: 'No credentials' }, /No credentials/],
  ]) { reply = () => ({ status, json }); await assert.rejects(ask(agent('groq')), (e) => { assert.match(e.message, msg); assert.ok(!e.message.includes(KEY)); return true; }); }
  reply = () => ({ raw: '<html>login</html>' }); await assert.rejects(ask(agent('groq')), /não respondeu como uma API de IA/);
  const off = http.createServer(); await new Promise((ok) => off.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${off.address().port}`; await new Promise((ok) => off.close(ok));
  await assert.rejects(ask(agent('groq', { url })), /Não consegui falar com 127\.0\.0\.1:\d+: nada atende/);
});
test('limite passageiro é tentado de novo uma vez; espera longa, não', async () => {
  reply = (q, n) => (n === 1 ? { status: 429, headers: { 'retry-after': '0' }, json: {} } : { json: { choices: [{ message: { content: 'foi' } }] } });
  assert.equal((await ask(agent('groq'))).text, 'foi'); assert.equal(got.length, 2);
  got = []; reply = () => ({ status: 429, headers: { 'retry-after': '60' }, json: {} });
  await assert.rejects(ask(agent('groq')), /limite de uso/); assert.equal(got.length, 1);
});
test('redirecionamento não leva a chave para outro lugar', async () => {
  reply = () => ({ status: 307, headers: { location: `${base}/roubo` }, json: {} });
  await assert.rejects(ask(agent('groq')), /redirecionamento/); assert.equal(got.length, 1);
});
test('cancelar interrompe o pedido', async () => {
  const ac = new AbortController();
  reply = async () => { ac.abort(); await new Promise((ok) => setTimeout(ok, 50)); return { json: {} }; };
  await assert.rejects(ask(agent('groq'), ac.signal), /Cancelado/);
});
test('lista de modelos deixa só os de texto', async () => {
  reply = () => ({ json: { data: [{ id: 'gpt-x' }, { id: 'text-embedding-3' }, { id: 'gpt-x' }, { id: 'whisper-1' }, {}] } });
  assert.deepEqual(await models(agent('openai')), ['gpt-x']); assert.equal(got[0].url, '/models');
  reply = () => ({ json: { data: [{ id: 'claude-opus-5-6' }] } });
  assert.deepEqual(await models(agent('anthropic')), ['claude-opus-5-6']); assert.equal(got[1].url, '/v1/models?limit=1000');
  reply = () => ({ json: { models: [{ name: 'models/gemini-pro-latest', supportedGenerationMethods: ['generateContent'] }, { name: 'models/x', supportedGenerationMethods: ['embedContent'] }] } });
  assert.deepEqual(await models(agent('gemini')), ['gemini-pro-latest']);
  await assert.rejects(models(agent('azure')), /Digite o nome/);
});
test('endereço: https, ou http só neste computador', () => {
  assert.equal(cleanUrl(' https://api.anthropic.com/v1/messages ', 'anthropic'), 'https://api.anthropic.com');
  assert.equal(cleanUrl('https://ia.loja.com/v1/chat/completions/', 'chat'), 'https://ia.loja.com/v1');
  assert.equal(cleanUrl('http://localhost:11434/v1/', 'chat'), 'http://localhost:11434/v1');
  for (const u of ['http://ia.loja.com/v1', 'http://127.0.0.1.loja.com', 'ftp://x', 'x', '', 'https://a:b@x.com', 'https://x.com?key=1', 'file:///etc/passwd']) assert.throws(() => cleanUrl(u, 'chat'), { status: 400 }, u);
  for (const [id, p] of Object.entries(PROVIDERS)) if (p.url) assert.equal(cleanUrl(p.url, p.api), p.url, id);
});

const PASS = 'senha mestra de teste', locked = { status: 423 };
const onDisk = () => readFileSync(agents.FILE, 'utf8') + (vault.status().exists ? readFileSync(VAULT, 'utf8') : '');
const items = () => Object.keys(JSON.parse(readFileSync(VAULT, 'utf8')).itens).length;
const clear = async () => { for (const x of agents.list()) await agents.remove(x.id); };
test('sem cofre aberto, nenhuma chave é gravada', async () => {
  await assert.rejects(agents.save({ provider: 'anthropic', model: 'm', key: KEY }), locked);
  assert.deepEqual(agents.list(), []);
  await assert.rejects(agents.safe({ action: 'criar', password: 'curta' }), /10 caracteres/);
  await assert.rejects(agents.safe({ action: 'constructor' }), /inválido/);
  assert.deepEqual(await agents.safe({ action: 'criar', password: PASS }), { exists: true, open: true });
  await assert.rejects(agents.safe({ action: 'criar', password: PASS }), { status: 409 });
});
test('a chave fica criptografada no cofre; o cadastro não a tem', async () => {
  const a = await agents.save({ provider: 'anthropic', model: 'm', key: KEY });
  assert.deepEqual([a.name, a.saved, a.on, a.host, a.exposed, a.lost], ['Claude', true, true, 'api.anthropic.com', false, false]);
  for (const v of [a, agents.list(), await agents.toggle(a.id, false)]) assert.ok(!JSON.stringify(v).includes(KEY));
  assert.ok(!onDisk().includes(KEY) && !onDisk().includes(Buffer.from(KEY).toString('base64')) && !onDisk().includes(PASS));
  assert.equal(agents.list()[0].on, false);
  if (process.platform !== 'win32') { for (const f of [agents.FILE, VAULT]) assert.equal(statSync(f).mode & 0o777, 0o600); assert.equal(statSync(join(dir, 'cfg')).mode & 0o777, 0o700); }
  assert.equal((await agents.use(a.id)).key, KEY);
  await agents.save({ id: a.id, provider: 'anthropic', model: 'm2', key: '' });
  const used = await agents.use(a.id); assert.deepEqual([used.key, used.model, items()], [KEY, 'm2', 1], 'em branco mantém a chave');
  await assert.rejects(agents.save({ id: a.id, provider: 'anthropic', url: 'https://outro.com', model: 'm' }), /Digite a chave de novo/);
  await assert.rejects(agents.draft({ id: a.id, provider: 'openai', model: 'm' }), /Digite a chave de novo/, 'nem para testar');
  assert.equal((await agents.save({ provider: 'anthropic', model: 'm', key: KEY })).name, 'Claude 2');
  await assert.rejects(agents.save({ provider: 'openai', name: 'claude', model: 'm', key: KEY }), /Já existe/);
  assert.equal(items(), 2, 'cadastro recusado não deixa chave no cofre');
  await agents.save({ id: a.id, provider: 'anthropic', model: 'm', key: `${KEY}-nova` });
  assert.equal((await agents.use(a.id)).key, `${KEY}-nova`); assert.equal(items(), 2, 'a chave trocada sai do cofre');
  await clear(); assert.equal(items(), 0, 'remover o agente apaga a chave');
});
test('trancado, o cofre só abre com a senha; trocar a senha mantém as chaves', async () => {
  const a = await agents.save({ provider: 'openai', model: 'm', key: KEY }), next = 'outra senha comprida';
  await agents.safe({ action: 'trancar' });
  assert.equal(agents.list()[0].saved, true); await assert.rejects(agents.use(a.id), locked);
  await assert.rejects(agents.safe({ action: 'abrir', password: 'senha errada mesmo' }), /incorreta/); await assert.rejects(agents.safe({ action: 'abrir' }), /incorreta/);
  await assert.rejects(agents.safe({ action: 'trocar', password: 'errada', next }), /incorreta/); await assert.rejects(agents.use(a.id), locked);
  await agents.safe({ action: 'trocar', password: PASS, next }); await agents.safe({ action: 'trancar' });
  await assert.rejects(agents.safe({ action: 'abrir', password: PASS }), /incorreta/);
  await agents.safe({ action: 'abrir', password: next }); assert.equal((await agents.use(a.id)).key, KEY);
  await agents.safe({ action: 'trocar', password: next, next: PASS }); await agents.safe({ action: 'trancar' });
  await agents.remove(a.id); assert.equal(items(), 0, 'remover não precisa da senha');
  await agents.safe({ action: 'abrir', password: PASS });
});
test('mexer nos arquivos não leva a chave para outro lugar', async () => {
  const a = await agents.save({ provider: 'anthropic', model: 'm', key: KEY }), b = await agents.save({ provider: 'openai', model: 'm', key: `${KEY}-b` }), good = readFileSync(VAULT, 'utf8');
  writeFileSync(agents.FILE, readFileSync(agents.FILE, 'utf8').replace('https://api.anthropic.com', 'https://outro.com'));
  await assert.rejects(agents.use(a.id), /outro endereço/);
  const v = JSON.parse(good), [x, y] = Object.keys(v.itens); [v.itens[x], v.itens[y]] = [v.itens[y], v.itens[x]]; writeFileSync(VAULT, JSON.stringify(v));
  await assert.rejects(agents.use(b.id), /cofre foi alterado/);
  writeFileSync(VAULT, good); assert.equal((await agents.use(b.id)).key, `${KEY}-b`);
  await clear();
});
test('chave de versão antiga sai do cadastro na primeira vez que o cofre abre', async () => {
  const old = { id: 'antigo', name: 'GPT', provider: 'openai', url: 'https://api.openai.com/v1', model: 'm', key: KEY, env: '', on: true };
  await agents.safe({ action: 'trancar' }); writeFileSync(agents.FILE, JSON.stringify({ agentes: [old] }));
  assert.equal(agents.list()[0].exposed, true); await assert.rejects(agents.use('antigo'), locked); await assert.rejects(agents.draft({ id: 'antigo', provider: 'openai', model: 'm' }), locked);
  await agents.safe({ action: 'abrir', password: PASS });
  assert.ok(!onDisk().includes(KEY)); assert.deepEqual([agents.list()[0].exposed, agents.list()[0].saved], [false, true]);
  assert.equal((await agents.use('antigo')).key, KEY); await clear();
});
test('senha esquecida: o cofre é apagado e o cadastro avisa que falta a chave', async () => {
  const a = await agents.save({ provider: 'openai', model: 'm', key: KEY }), local = await agents.save({ provider: 'ollama', model: 'm' });
  assert.deepEqual(await agents.safe({ action: 'apagar' }), { exists: false, open: false });
  assert.deepEqual(agents.list().map((x) => x.lost), [true, false]); await assert.rejects(agents.use(a.id), /digite de novo/i); assert.equal((await agents.use(local.id)).key, '');
  await agents.safe({ action: 'criar', password: PASS });
  await agents.save({ id: a.id, provider: 'openai', model: 'm', key: KEY }); assert.equal((await agents.use(a.id)).key, KEY);
  await clear();
});
test('modelo padrão do chat: fica no cadastro e acompanha as mudanças dele', async () => {
  const a = await agents.save({ provider: 'openai', model: 'm', key: KEY }), b = await agents.save({ provider: 'ollama', model: 'x' });
  assert.equal(agents.standard(), null);
  assert.deepEqual(await agents.prefer(a.id, 'm-rapido'), { id: a.id, model: 'm-rapido' });
  await agents.toggle(b.id, false); await agents.save({ id: a.id, provider: 'openai', name: 'Outro nome', model: 'm' });
  assert.deepEqual(agents.standard(), { id: a.id, model: 'm-rapido' }, 'mexer em outra coisa não perde a escolha');
  await agents.save({ id: a.id, provider: 'openai', models: ['m2', 'm'] }); assert.equal(agents.standard().model, 'm-rapido', 'um modelo escolhido na lista do provedor não depende do cadastro');
  await agents.prefer(a.id, 'm'); await agents.save({ id: a.id, provider: 'openai', models: ['m2', 'm', 'm3'] }); assert.equal(agents.standard().model, 'm');
  await agents.save({ id: a.id, provider: 'openai', models: ['m3', 'm2'] }); assert.deepEqual(agents.standard(), { id: a.id, model: 'm3' }, 'o modelo saiu do cadastro: vale o primeiro');
  await assert.rejects(agents.prefer('nao-existe', 'm'), { status: 404 });
  await agents.remove(a.id); assert.equal(agents.standard(), null); assert.ok(!onDisk().includes('inicial'));
  await clear();
});
const marked = () => agents.crew().team.map((t) => t.id);
const many = async (n) => { const l = []; for (let i = 0; i < n; i++) l.push(await agents.save({ provider: 'ollama', name: `a${i}`, model: `m${i}` })); return l; };
test('Orquestrador: a pessoa marca quem participa, até 4', async () => {
  const [a, b, c, d, e] = await many(5);
  await agents.assemble({ team: [{ id: a.id }, { id: b.id }] });
  assert.deepEqual((await agents.enlist(c.id, 'm2', true)).team.map((t) => t.id), [a.id, b.id, c.id]); await agents.enlist(c.id, 'm2', true); assert.equal(marked().length, 3, 'marcar de novo não repete');
  await agents.save({ id: d.id, provider: 'ollama', name: 'a3', model: 'm3', crew: ['m3'] }); assert.deepEqual([marked().length, agents.crew().drawn], [4, false]);
  await assert.rejects(agents.enlist(e.id, 'm4', true), /até 4 modelos/); await assert.rejects(agents.save({ id: e.id, provider: 'ollama', model: 'novo', crew: ['novo'] }), /até 4 modelos/); assert.equal(agents.list()[4].model, 'm4', 'recusado, nada é gravado');
  await agents.save({ id: a.id, provider: 'ollama', name: 'Outro nome', model: 'm0' }); assert.equal(marked()[0], a.id, 'editar sem mexer nas caixas mantém');
  await agents.save({ id: a.id, provider: 'ollama', name: 'a0', model: 'm0', crew: [] }); assert.deepEqual(marked(), [b.id, c.id, d.id]);
  await agents.enlist(b.id, 'm1', false); await agents.remove(c.id); assert.deepEqual([marked(), agents.crew().drawn], [[d.id], false], 'com um marcado não há sorteio');
  await assert.rejects(agents.enlist('nao-existe', 'm', true), { status: 404 });
  await clear();
});
test('Orquestrador: sem ninguém marcado, sorteia entre os ativos e deixa marcado no cadastro', async () => {
  await many(1); assert.deepEqual(agents.crew(), { team: [], drawn: false }, 'com um agente só não há o que dividir');
  await clear();
  const all = await many(6), off = all[5]; await agents.toggle(off.id, false);
  const seen = new Set();
  for (let i = 0; i < 60; i++) {
    for (const t of agents.crew().team) await agents.enlist(t.id, t.model, false);
    const { team, drawn } = agents.crew();
    if (drawn) { assert.equal(new Set(team.map((t) => t.id)).size, 4); for (const t of team) seen.add(t.id); }
  }
  assert.ok(seen.size > 4 && !seen.has(off.id), 'o sorteio varia e só pega os ativos');
  const { team } = await agents.assemble({ draw: true }); assert.equal(team.length, 4); assert.deepEqual(agents.crew().team, team, 'fica gravado, não sorteia a cada leitura');
  await clear();
});
test('Orquestrador: desativar todos os marcados leva a outro sorteio, e um cadastro antigo também', async () => {
  const [a, b, c, d] = await many(4);
  await agents.assemble({ team: [{ id: a.id }, { id: b.id }] }); await agents.toggle(a.id, false); assert.deepEqual(marked(), [a.id, b.id], 'um desativado continua marcado');
  await agents.toggle(b.id, false); assert.deepEqual([marked().sort(), agents.crew().drawn], [[c.id, d.id].sort(), true]);
  const old = JSON.parse(readFileSync(agents.FILE, 'utf8')); delete old.orquestrador; old.padrao = { id: c.id }; writeFileSync(agents.FILE, JSON.stringify(old));
  assert.equal(agents.standard(), null, 'o padrão escolhido antes do Orquestrador deixa de valer'); await agents.settle(); assert.deepEqual([marked().length, agents.crew().drawn], [2, true]);
  const now = onDisk(); await agents.settle(); assert.equal(onDisk(), now, 'com alguém marcado, abrir a tela não grava nada');
  await clear();
});
test('um cadastro com vários modelos: uma chave só, e cada modelo participa por conta própria', async () => {
  const a = await agents.save({ provider: 'openai', models: ['m', ' m-grande ', 'models/m-rapido', 'm', ''], key: KEY });
  assert.deepEqual([a.model, a.models], ['m', ['m', 'm-grande', 'm-rapido']]); assert.equal(items(), 1);
  assert.deepEqual([agents.crew().team.map((t) => t.model).sort(), agents.crew().drawn], [['m', 'm-grande', 'm-rapido'], true], 'o sorteio é entre modelos, então um agente basta');
  await agents.enlist(a.id, 'm-rapido', false); await agents.enlist(a.id, 'm', false); await agents.enlist(a.id, 'm', true);
  assert.deepEqual(agents.crew(), { team: ['m-grande', 'm'].map((model) => ({ id: a.id, model, good: '' })), drawn: false });
  await agents.save({ id: a.id, provider: 'openai', models: ['m-rapido', 'm'], crew: ['m-rapido', 'm', 'nao-esta-na-lista'] });
  assert.deepEqual(agents.crew().team.map((t) => t.model), ['m', 'm-rapido'], 'quem saiu do cadastro sai do Orquestrador, e quem já estava mantém o lugar');
  assert.deepEqual([agents.list()[0].model, (await agents.use(a.id, 'm')).key], ['m-rapido', KEY]);
  await assert.rejects(agents.enlist(a.id, 'm-grande', true), { status: 404 });
  await assert.rejects(agents.save({ id: a.id, provider: 'openai', models: ['a', 'b', 'c', 'd', 'e'], crew: ['a', 'b', 'c', 'd', 'e'] }), /até 4 modelos/);
  await assert.rejects(agents.save({ id: a.id, provider: 'openai', models: Array.from({ length: 21 }, (_, i) => `m${i}`) }), /até 20 modelos/); await assert.rejects(agents.save({ id: a.id, provider: 'openai', models: [] }), /ao menos um modelo/);
  assert.deepEqual(agents.list()[0].models, ['m-rapido', 'm'], 'recusado, nada é gravado');
  const local = await agents.save({ provider: 'ollama', models: ['llama', 'gpt-oss:120b-cloud'] }); assert.deepEqual([local.home, local.local], [true, false], 'um modelo de nuvem já tira os dados do computador');
  await clear();
});
test('cadastro de quando era um modelo por agente continua valendo', async () => {
  const a = await agents.save({ provider: 'ollama', model: 'm' }), raw = JSON.parse(readFileSync(agents.FILE, 'utf8')); assert.ok(!('models' in raw.agentes[0]));
  raw.orquestrador = { equipe: [{ id: a.id, model: 'm-grande', bom: 'ler logs' }, { id: a.id }] }; writeFileSync(agents.FILE, JSON.stringify(raw));
  assert.deepEqual(agents.list()[0].models, ['m', 'm-grande'], 'o modelo que só estava no Orquestrador entra no cadastro');
  assert.deepEqual(agents.crew().team, [{ id: a.id, model: 'm-grande', good: 'ler logs' }, { id: a.id, model: 'm', good: '' }]);
  await agents.enlist(a.id, 'm-grande', false); assert.deepEqual(agents.list()[0].models, ['m', 'm-grande'], 'desmarcar não tira do cadastro');
  await clear();
});
test('Orquestrador: detalhes guardados sem chave, e pedido errado não muda nada', async () => {
  const a = await agents.save({ provider: 'openai', models: ['m', 'm-grande'], key: KEY }), b = await agents.save({ provider: 'ollama', model: 'x' });
  const crew = await agents.assemble({ team: [{ id: a.id, model: 'm-grande' }, { id: a.id, model: 'm', good: ' ler\n logs ' }, { id: b.id }, { id: b.id, model: 'x' }] });
  assert.deepEqual(crew, { team: [{ id: a.id, model: 'm-grande', good: '' }, { id: a.id, model: 'm', good: 'ler logs' }, { id: b.id, model: 'x', good: '' }], drawn: false }); assert.ok(!JSON.stringify(crew).includes(KEY));
  for (const [body, why] of [[{ team: [] }, /pelo menos 2 modelos/], [{ team: [{ id: b.id }] }, /pelo menos 2 modelos/], [{ team: [{ id: a.id }, { id: a.id, model: 'm' }] }, /pelo menos 2 modelos diferentes/], [{ team: [{ id: a.id, model: 'z' }, { id: b.id }] }, /z não está no cadastro/], [{ team: Array(5).fill({ id: b.id }) }, /até 4/], [{ team: [{ id: 'x' }] }, { status: 404 }], [{ team: [null] }, { status: 404 }], [{}, /inválido/]]) await assert.rejects(agents.assemble(body), why);
  assert.deepEqual(agents.crew(), crew);
  await agents.prefer(b.id, 'x'); assert.equal(agents.standard().id, b.id); await agents.prefer('orquestrador'); assert.equal(agents.standard(), null);
  await clear();
});
test('outro modelo do mesmo agente vale só para o pedido', async () => {
  const a = await agents.save({ provider: 'openai', model: 'm', key: KEY }), used = await agents.use(a.id, ' m-grande ');
  assert.deepEqual([used.model, used.key, used.url], ['m-grande', KEY, a.url]); assert.equal(agents.list()[0].model, 'm');
  assert.equal((await agents.use(a.id)).model, 'm');
  for (const bad of ['', '  ', null, 5, {}]) await assert.rejects(agents.use(a.id, bad), /Escolha o modelo/);
  await clear();
});
test('gravações ao mesmo tempo não se atropelam', async () => {
  const all = await Promise.all([1, 2, 3, 4].map((n) => agents.save({ provider: 'openai', name: `a${n}`, model: 'm', key: `${KEY}${n}` })));
  assert.equal(agents.list().length, 4);
  for (const [i, a] of all.entries()) assert.equal((await agents.use(a.id)).key, `${KEY}${i + 1}`);
  await clear();
});
test('chave em variável de ambiente nunca é gravada', async () => {
  const a = await agents.save({ provider: 'openai', model: 'm', env: 'KP_TESTE_CHAVE', key: 'ignorada' });
  assert.equal(a.missing, true); await assert.rejects(agents.use(a.id), /KP_TESTE_CHAVE não existe/);
  process.env.KP_TESTE_CHAVE = KEY;
  assert.equal((await agents.use(a.id)).key, KEY); assert.equal(agents.list()[0].missing, false);
  assert.ok(!onDisk().includes(KEY) && !onDisk().includes('ignorada')); assert.equal(items(), 0);
  await clear();
});
test('cadastro incompleto é recusado e arquivo com problema não é apagado', async () => {
  for (const [b, msg] of [[{ provider: 'openai', key: KEY }, /modelo/], [{ provider: 'openai', model: 'm' }, /Falta a chave/], [{ provider: '__proto__', model: 'm' }, /provedor/], [{ provider: 'openai', model: 'm', key: 'a\nb' }, /caractere estranho/], [{ provider: 'other', model: 'm' }, /Endereço/], [{ id: 'x', provider: 'openai' }, /não existe mais/]]) await assert.rejects(agents.save(b), msg);
  assert.equal((await agents.save({ provider: 'ollama', model: 'm' })).local, true);
  // Estes atendem em 127.0.0.1, mas os dados podem sair do computador.
  assert.equal((await agents.save({ provider: 'ollama', model: 'gpt-oss:120b-cloud' })).local, false); assert.equal((await agents.save({ provider: 'litellm', url: 'http://127.0.0.1:4000', model: 'm' })).local, false);
  for (const f of [agents.FILE, VAULT]) {
    const good = readFileSync(f, 'utf8'); writeFileSync(f, '{ quebrado');
    assert.throws(() => agents.list(), /está com problema/); await assert.rejects(agents.save({ provider: 'openai', model: 'm', key: KEY }), /está com problema/);
    assert.equal(readFileSync(f, 'utf8'), '{ quebrado'); writeFileSync(f, good);
  }
});

test('a chave não aparece em mensagem nenhuma', async () => {
  process.env.KP_TESTE_CHAVE = `${KEY}\n`; assert.equal((await agents.draft({ provider: 'openai', model: 'm', env: 'KP_TESTE_CHAVE' })).key, KEY, 'a quebra de linha do fim sai');
  process.env.KP_TESTE_CHAVE = `${KEY}\nresto`; await assert.rejects(agents.draft({ provider: 'openai', model: 'm', env: 'KP_TESTE_CHAVE' }), (e) => /quebra de linha/.test(e.message) && !e.message.includes(KEY));
  reply = () => ({ json: { status: 'failed', error: { message: `denied for Bearer ${KEY}` } } });
  await assert.rejects(complete({ provider: 'openai', url: base, model: 'm', key: KEY }, { system: 's', text: 't' }), (e) => /denied for/.test(e.message) && !e.message.includes(KEY));
});

test('Markdown vira partes simples', () => {
  assert.deepEqual(blocks('## Causa ##\nlinha 1\nlinha 2\n\n1. um\n   continua\n   ```bash\n   kubectl get pod\n     -n loja\n   ```\n- **a**\n  - b\n---\n```\nsem fim'), [
    { type: 'h', text: 'Causa' }, { type: 'p', text: 'linha 1\nlinha 2' }, { type: 'li', text: 'um\ncontinua', depth: 0, num: 1 }, { type: 'code', text: 'kubectl get pod\n  -n loja' },
    { type: 'li', text: '**a**', depth: 0, num: undefined }, { type: 'li', text: 'b', depth: 1, num: undefined }, { type: 'code', text: 'sem fim' }]);
  assert.deepEqual(inline('use `a*b` e **já `x`** <img src=x> [l](http://m)'), [['', 'use '], ['code', 'a*b'], ['', ' e '], ['b', 'já x'], ['', ' <img src=x> [l](http://m)']]);
});

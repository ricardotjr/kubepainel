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

test('a chave fica só no arquivo, que é do usuário', () => {
  const a = agents.save({ provider: 'anthropic', model: 'm', key: KEY });
  assert.deepEqual([a.name, a.saved, a.on, a.host], ['Claude', true, true, 'api.anthropic.com']);
  for (const v of [a, agents.list(), agents.toggle(a.id, false)]) assert.ok(!JSON.stringify(v).includes(KEY));
  assert.equal(agents.list()[0].on, false);
  if (process.platform !== 'win32') { assert.equal(statSync(agents.FILE).mode & 0o777, 0o600); assert.equal(statSync(join(dir, 'cfg')).mode & 0o777, 0o700); }
  assert.equal(agents.use(a.id).key, KEY);
  agents.save({ id: a.id, provider: 'anthropic', model: 'm2', key: '' });
  assert.deepEqual([agents.use(a.id).key, agents.use(a.id).model], [KEY, 'm2'], 'em branco mantém a chave');
  assert.throws(() => agents.save({ id: a.id, provider: 'anthropic', url: 'https://outro.com', model: 'm' }), /Digite a chave de novo/);
  assert.throws(() => agents.draft({ id: a.id, provider: 'openai', model: 'm' }), /Digite a chave de novo/, 'nem para testar');
  assert.equal(agents.save({ provider: 'anthropic', model: 'm', key: KEY }).name, 'Claude 2');
  assert.throws(() => agents.save({ provider: 'openai', name: 'claude', model: 'm', key: KEY }), /Já existe/);
  for (const x of agents.list()) agents.remove(x.id);
  assert.ok(!readFileSync(agents.FILE, 'utf8').includes(KEY));
});
test('chave em variável de ambiente nunca vai para o arquivo', () => {
  const a = agents.save({ provider: 'openai', model: 'm', env: 'KP_TESTE_CHAVE', key: 'ignorada' });
  assert.equal(a.missing, true); assert.throws(() => agents.use(a.id), /KP_TESTE_CHAVE não existe/);
  process.env.KP_TESTE_CHAVE = KEY;
  assert.equal(agents.use(a.id).key, KEY); assert.equal(agents.list()[0].missing, false);
  const text = readFileSync(agents.FILE, 'utf8'); assert.ok(!text.includes(KEY) && !text.includes('ignorada'));
  agents.remove(a.id);
});
test('cadastro incompleto é recusado e arquivo com problema não é apagado', () => {
  for (const [b, msg] of [[{ provider: 'openai', key: KEY }, /modelo/], [{ provider: 'openai', model: 'm' }, /Falta a chave/], [{ provider: '__proto__', model: 'm' }, /provedor/], [{ provider: 'openai', model: 'm', key: 'a\nb' }, /caractere estranho/], [{ provider: 'other', model: 'm' }, /Endereço/], [{ id: 'x', provider: 'openai' }, /não existe mais/]]) assert.throws(() => agents.save(b), msg);
  assert.equal(agents.save({ provider: 'ollama', model: 'm' }).local, true);
  // Estes atendem em 127.0.0.1, mas os dados podem sair do computador.
  assert.equal(agents.save({ provider: 'ollama', model: 'gpt-oss:120b-cloud' }).local, false); assert.equal(agents.save({ provider: 'litellm', url: 'http://127.0.0.1:4000', model: 'm' }).local, false);
  writeFileSync(agents.FILE, '{ quebrado');
  assert.throws(() => agents.list(), /está com problema/); assert.throws(() => agents.save({ provider: 'ollama', model: 'm' }), /está com problema/);
  assert.equal(readFileSync(agents.FILE, 'utf8'), '{ quebrado');
});

test('Markdown vira partes simples', () => {
  assert.deepEqual(blocks('## Causa ##\nlinha 1\nlinha 2\n\n1. um\n   continua\n   ```bash\n   kubectl get pod\n     -n loja\n   ```\n- **a**\n  - b\n---\n```\nsem fim'), [
    { type: 'h', text: 'Causa' }, { type: 'p', text: 'linha 1\nlinha 2' }, { type: 'li', text: 'um\ncontinua', depth: 0, num: 1 }, { type: 'code', text: 'kubectl get pod\n  -n loja' },
    { type: 'li', text: '**a**', depth: 0, num: undefined }, { type: 'li', text: 'b', depth: 1, num: undefined }, { type: 'code', text: 'sem fim' }]);
  assert.deepEqual(inline('use `a*b` e **já `x`** <img src=x> [l](http://m)'), [['', 'use '], ['code', 'a*b'], ['', ' e '], ['b', 'já x'], ['', ' <img src=x> [l](http://m)']]);
});

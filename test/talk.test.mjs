import test from 'node:test';
import assert from 'node:assert/strict';
import { history, lastPicks, resolve, standard, withModel } from '../public/talk.js';

const A = { id: 'a', name: 'Claude', model: 'opus', home: false, local: false }, B = { id: 'b', name: 'Ollama', model: 'llama', home: true, local: true };
const who = ({ id, name }, model) => ({ id, name, model });
const turn = (question, ...answers) => ({ question, answers: answers.map(([agent, text, check]) => ({ agent, check, reply: text && { text } })) });

test('padrão: o escolhido, com o modelo dele, ou o primeiro ativo', () => {
  assert.equal(standard([A, B], { id: 'b', model: 'qwen' }).model, 'qwen'); assert.equal(standard([A, B], { id: 'b' }).model, 'llama');
  assert.equal(standard([A, B], null).id, 'a'); assert.equal(standard([A], { id: 'b', model: 'qwen' }).id, 'a', 'padrão desativado'); assert.equal(standard([], { id: 'a' }), undefined);
});
test('trocar o modelo refaz a conta de se os dados ficam no computador', () => {
  assert.equal(withModel(B, 'qwen').local, true); assert.equal(withModel(B, 'gpt-oss:120b-cloud').local, false); assert.equal(withModel(A, 'haiku').local, false);
});
test('conversa reaberta continua com quem respondeu por último, se ainda estiver ativo', () => {
  const turns = [turn('1', [who(B, 'llama'), 'x']), turn('2', [who(A, 'haiku'), 'y'], [who(A, 'opus'), 'z'], [who(A, 'opus'), 'compara', true])];
  assert.deepEqual(lastPicks(turns), [{ id: 'a', model: 'haiku' }, { id: 'a', model: 'opus' }]); assert.deepEqual(lastPicks([]), []);
  assert.deepEqual(resolve(lastPicks(turns), [A, B]).map((a) => a.model), ['haiku', 'opus']); assert.deepEqual(resolve(lastPicks(turns), [B]), []); assert.deepEqual(resolve(null, [A]), []);
  assert.deepEqual(resolve([{ id: 'a', model: 'haiku' }], [A, { ...A, model: 'haiku' }]).map((x) => x.model), ['haiku'], 'um agente com vários modelos responde uma vez só');
});
test('quem entra no meio recebe a conversa toda, com o nome de quem respondeu', () => {
  const turns = [turn('por que caiu?', [who(A, 'opus'), 'credencial']), turn('e agora?', [who(A, 'haiku'), 'troque o Secret'])];
  const other = history(turns, who(B, 'llama'), 1e5).join('\n');
  assert.ok(other.indexOf('por que caiu?') < other.indexOf('e agora?'), 'na ordem em que foi dita');
  for (const s of ['Resposta de Claude (opus)', 'credencial', 'Resposta de Claude (haiku)', 'troque o Secret']) assert.ok(other.includes(s), s);
  assert.ok(!other.includes('A sua resposta'));
  const back = history(turns, who(A, 'opus'), 1e5).join('\n'); // o mesmo agente com outro modelo também é outro
  assert.match(back, /A sua resposta =====\ncredencial/); assert.match(back, /Resposta de Claude \(haiku\) =====\ntroque o Secret/);
});
test('com várias respostas, cada um relê a sua; quem é novo lê todas; erro e comparação ficam de fora', () => {
  const turns = [turn('p', [who(A, 'opus'), 'um'], [who(B, 'llama'), 'dois'], [who(A, 'haiku'), ''], [who(A, 'opus'), 'comparação', true]), turn('sem resposta', [who(A, 'opus'), ''])];
  const mine = history(turns, who(B, 'llama'), 1e5).join('\n'), fresh = history(turns, who(B, 'qwen'), 1e5).join('\n');
  assert.ok(mine.includes('dois') && !mine.includes('um\n') && !/\num$/.test(mine)); assert.ok(/\num/.test(fresh) && fresh.includes('dois'));
  for (const t of [mine, fresh]) assert.ok(!t.includes('comparação') && !t.includes('sem resposta'));
});
test('sem espaço, sai o começo da conversa, e o texto diz isso', () => {
  const turns = [turn('antiga', [who(A, 'opus'), 'x'.repeat(500)]), turn('nova', [who(A, 'opus'), 'curta'])], t = history(turns, who(A, 'opus'), 200).join('\n');
  assert.ok(t.includes('curta') && !t.includes('antiga')); assert.match(t, /^\n\(o começo da conversa não coube aqui\)/);
});

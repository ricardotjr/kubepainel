import test from 'node:test';
import assert from 'node:assert/strict';
import { CREW, TASKS, TEAM, crewOf, goal, joinText, outside, planText, readPlan, sections, taskText } from '../public/crew.js';
import { standard } from '../public/talk.js';
import { instructions } from '../lib/prompts.mjs';

const A = { id: 'a', name: 'Claude', model: 'opus', home: false, local: false, host: 'api.anthropic.com' }, B = { id: 'b', name: 'Ollama', model: 'llama', home: true, local: true, host: 'localhost:11434' };
const C = { ...A, id: 'c', name: 'GPT', model: 'gpt', host: 'api.openai.com' };
const TEXT = 'Situação em 10:00.\nAlvo da análise: Namespace loja.\n\n===== Workloads =====\npedidos: 0 de 2\n\n===== Rede =====\nnenhuma NetworkPolicy';
const plan = (tarefas) => JSON.stringify({ tarefas });

test('equipe: sem escolha, todos os ativos; precisa de dois modelos diferentes', () => {
  const c = crewOf([A, B, C], null, A);
  assert.deepEqual([c.id, c.chief.id, c.team.map((a) => a.id), c.members.length], [CREW, 'a', ['a', 'b', 'c'], 3]);
  assert.equal(crewOf([A], null, A), null); assert.equal(crewOf([], null, undefined), null);
  assert.deepEqual(crewOf([A], { chief: { id: 'a', model: 'opus' }, team: [{ id: 'a', model: 'haiku', good: 'logs' }] }, A).team.map((a) => [a.model, a.good]), [['haiku', 'logs']], 'dois modelos do mesmo agente bastam');
  assert.equal(crewOf(Array.from({ length: 9 }, (_, i) => ({ ...A, id: `x${i}` })), null, A).team.length, TEAM);
});
test('equipe escolhida: quem foi desativado sai, e sem ninguém volta a valer a automática', () => {
  const saved = { chief: { id: 'c', model: 'gpt' }, team: [{ id: 'b', model: 'qwen', good: '' }, { id: 'a', model: 'opus', good: '' }] };
  assert.deepEqual(crewOf([A, B, C], saved, A).team.map((a) => a.model), ['qwen', 'opus']);
  const less = crewOf([A, B], saved, A); assert.deepEqual([less.chief.id, less.team.length], ['a', 2], 'sem o chefe, coordena o padrão');
  assert.deepEqual(crewOf([A, C], { chief: { id: 'a' }, team: [{ id: 'b' }] }, A).team.map((a) => a.id), ['a', 'c']);
});
test('a conferência mostra todos os endereços que a equipe usa, e "neste computador" só se todos ficarem nele', () => {
  assert.deepEqual(outside(crewOf([A, B, C], null, A)), ['api.anthropic.com', 'api.openai.com']); assert.deepEqual(outside(A), ['api.anthropic.com']);
  assert.equal(crewOf([A, B], null, B).local, false); assert.equal(crewOf([B, { ...B, id: 'd', model: 'qwen' }], null, B).local, true);
  assert.deepEqual(outside(crewOf([B], { chief: { id: 'b', model: 'llama' }, team: [{ id: 'b', model: 'gpt-oss:120b-cloud' }] }, B)), ['localhost:11434'], 'modelo de nuvem do Ollama sai do computador');
});
test('o orquestrador pode ser o padrão, e sem equipe o padrão volta a ser um agente', () => {
  assert.equal(standard([A, B, crewOf([A, B], null, A)], { id: CREW, model: '' }).id, CREW); assert.equal(standard([A], { id: CREW, model: '' }).id, 'a');
});
test('dividir: quem coordena vê a equipe e o começo de cada parte, não os dados inteiros', () => {
  const team = crewOf([A, B], { chief: { id: 'a' }, team: [{ id: 'a' }, { id: 'b', good: 'ler logs' }] }, A), long = sections(`${TEXT}\n\n===== Log =====\n${'x'.repeat(50_000)}`), t = planText(team, long, ['fim']);
  for (const s of ['1. Claude (opus)', '2. Ollama (llama). Bom em: ler logs', 'Alvo da análise: Namespace loja.', '--- Parte 1: Workloads', '--- Parte 3: Log, 50000 caracteres ---', '(continua)']) assert.ok(t.includes(s), s);
  assert.ok(t.length < 3000 && t.endsWith('fim'));
});
test('ler a divisão: aceita JSON com texto em volta e ignora o que não existe', () => {
  const team = crewOf([A, B], null, A), data = sections(TEXT);
  const got = readPlan(`Aqui está:\n\`\`\`json\n${plan([{ quem: 2, tarefa: ' ver\n a rede ', partes: [2, 2, 9] }, { quem: '1', tarefa: 'ver pods' }, { quem: 7, tarefa: 'ninguém' }, { quem: 1, tarefa: ' ' }, null])}\n\`\`\``, team, data);
  assert.deepEqual(got.map((s) => [s.who.id, s.task, s.parts]), [['b', 'ver a rede', [1]], ['a', 'ver pods', [0, 1]]], 'sem partes, vão todas');
  assert.equal(readPlan(plan(Array(9).fill({ quem: 1, tarefa: 't' })), team, data).length, TASKS); assert.equal(readPlan(plan([{ quem: 1, tarefa: 'x'.repeat(5000) }]), team, data)[0].task.length, 600);
  assert.deepEqual(readPlan(plan([]), team, data), [], 'preferiu responder sozinho');
  for (const bad of ['vou dividir assim', '{"tarefas":"todas"}', '{', 'null', plan([{ quem: 9, tarefa: 'x' }])]) assert.equal(readPlan(bad, team, data), null, bad);
});
test('cada tarefa leva só as partes dela e diz quais ficaram de fora', () => {
  const data = sections(TEXT), t = taskText(data, [1]);
  assert.ok(t.startsWith('Situação em') && t.includes('nenhuma NetworkPolicy') && !t.includes('pedidos: 0 de 2')); assert.match(t, /não foram enviadas a você: Workloads\./);
  assert.ok(!taskText(data, [0, 1]).includes('não foram enviadas'));
  const incident = sections('Incidente sem títulos'); assert.deepEqual([incident.head, incident.parts], ['Incidente sem títulos', []]); assert.equal(taskText(incident, []), 'Incidente sem títulos');
});
test('juntar: leva os dados, o que cada um respondeu e o que falhou, sem passar do limite', () => {
  const steps = [{ agent: A, task: 'ver pods', reply: { text: 'credencial recusada' } }, { agent: B, task: 'ver rede', error: 'caiu' }];
  const t = joinText(TEXT, steps, () => ['conversa'], 1e5);
  for (const s of ['pedidos: 0 de 2', 'conversa', 'Tarefa 1, feita por Claude (opus)', 'credencial recusada', 'Não foi feita. caiu']) assert.ok(t.includes(s), s);
  const tight = joinText('d'.repeat(9000), steps, (room) => { assert.ok(room >= 0); return []; }, 3000);
  assert.ok(tight.length <= 3000 && tight.includes('cortados aqui') && tight.includes('credencial recusada'));
});
test('instruções: a tarefa vai separada do pedido e só existe na etapa dela', () => {
  assert.equal(goal({ mode: 'livre', question: 'por quê?' }), 'por quê?'); assert.match(goal({ mode: 'seguranca', question: 'e a rede?' }), /^Segurança: .+\n\ne a rede\?$/s); assert.match(goal({ mode: 'analisar' }), /causa/);
  const s = instructions('tarefa', 'por que caiu?', 'ver pods'); assert.ok(s.indexOf('por que caiu?') < s.indexOf('Sua tarefa, escrita pelo modelo que coordena:\nver pods'));
  assert.match(instructions('planejar', 'x'), /"tarefas"/);
  for (const args of [['tarefa', 'x'], ['tarefa', 'x', ' '], ['tarefa', 'x', 5], ['tarefa', 'x', 'y'.repeat(601)], ['livre', 'x', 'y'], ['juntar', ''], ['planejar', undefined]]) assert.throws(() => instructions(...args), { status: 400 }, String(args));
});

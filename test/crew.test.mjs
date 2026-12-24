import test from 'node:test';
import assert from 'node:assert/strict';
import { CREW, LEAST, TASKS, TEAM, crewNames, crewOf, crewTeam, goal, joinText, outside, planText, readPlan, sections, taskText } from '../public/crew.js';
import { standard } from '../public/talk.js';
import { instructions } from '../lib/prompts.mjs';

const A = { id: 'a', name: 'Claude', model: 'opus', home: false, local: false, host: 'api.anthropic.com' }, B = { id: 'b', name: 'Ollama', model: 'llama', home: true, local: true, host: 'localhost:11434' };
const C = { ...A, id: 'c', name: 'GPT', model: 'gpt', host: 'api.openai.com' };
const TEXT = 'Situação em 10:00.\nAlvo da análise: Namespace loja.\n\n===== Workloads =====\npedidos: 0 de 2\n\n===== Rede =====\nnenhuma NetworkPolicy';
const plan = (tarefas) => JSON.stringify({ tarefas });

const team = (...l) => ({ team: l.map(([a, model = '', good = '']) => ({ id: a.id, model, good })) });

test('quem participa: só os marcados e ativos, na ordem, e o primeiro coordena', () => {
  const c = crewOf([A, B, C], team([C], [B, 'qwen'], [A, '', 'logs']));
  assert.deepEqual([c.id, c.chief.id, c.team.map((a) => a.model), c.team[2].good], [CREW, 'c', ['gpt', 'qwen', 'opus'], 'logs']);
  const less = crewOf([A, B], team([C], [B], [A])); assert.deepEqual([less.chief.id, less.team.length], ['b', 2], 'sem o primeiro, o seguinte coordena');
  assert.equal(LEAST, 2); assert.equal(crewOf([A], team([A], [B])), null, 'dois marcados, mas um de agente desativado'); assert.equal(crewOf([A, B], team([A], [B])).team.length, 2);
  assert.equal(crewOf([A, B], team([A])), null, 'um só não divide nada'); assert.equal(crewOf([A, B], team([A], [A, 'opus'])), null, 'o mesmo modelo duas vezes é um só');
  assert.equal(crewOf([A], null), null); assert.equal(crewOf([], team([A], [B])), null);
  assert.deepEqual(crewOf([A], team([A], [A, 'haiku'])).team.map((a) => a.model), ['opus', 'haiku'], 'dois modelos do mesmo agente bastam');
});
test('o limite é de 4 modelos', () => {
  const l = Array.from({ length: 9 }, (_, i) => ({ ...A, id: `x${i}` }));
  assert.equal(TEAM, 4); assert.equal(crewOf(l, team(...l.map((a) => [a]))).team.length, 4);
});
test('na seleção aparece só o nome dos modelos, e o do agente quando dois têm o mesmo', () => {
  assert.equal(crewOf([A, B, C], team([A], [B], [C])).note, 'opus, llama, gpt');
  assert.deepEqual(crewNames(crewTeam([A, B, { ...A, id: 'z', name: 'Outro' }], team([A], [B], [{ id: 'z' }]))), ['Claude (opus)', 'llama', 'Outro (opus)']);
});
test('a conferência mostra todos os endereços usados, e "neste computador" só se todos ficarem nele', () => {
  assert.deepEqual(outside(crewOf([A, B, C], team([A], [B], [C]))), ['api.anthropic.com', 'api.openai.com']); assert.deepEqual(outside(A), ['api.anthropic.com']);
  assert.equal(crewOf([A, B], team([A], [B])).local, false); assert.equal(crewOf([B], team([B], [B, 'qwen'])).local, true);
  assert.deepEqual(outside(crewOf([B], team([B], [B, 'gpt-oss:120b-cloud']))), ['localhost:11434'], 'modelo de nuvem do Ollama sai do computador');
});
test('o Orquestrador é o padrão quando ninguém escolheu outro ou quando o escolhido saiu', () => {
  const all = [crewOf([A, B], team([A], [B])), A, B];
  assert.equal(standard(all, null).id, CREW); assert.equal(standard(all, { id: 'b', model: 'qwen' }).model, 'qwen'); assert.equal(standard(all, { id: 'foi-embora' }).id, CREW);
  assert.equal(standard([A, B], null).id, 'a', 'sem Orquestrador, o primeiro ativo');
});
test('dividir: quem coordena vê a equipe e o começo de cada parte, não os dados inteiros', () => {
  const crew = crewOf([A, B], team([A], [B, '', 'ler logs'])), long = sections(`${TEXT}\n\n===== Log =====\n${'x'.repeat(50_000)}`), t = planText(crew, long, ['fim']);
  for (const s of ['1. Claude (opus), que é você', '2. Ollama (llama). Bom em: ler logs', 'Alvo da análise: Namespace loja.', '--- Parte 1: Workloads', '--- Parte 3: Log, 50000 caracteres ---', '(continua)']) assert.ok(t.includes(s), s);
  assert.ok(t.length < 3000 && t.endsWith('fim'));
});
test('ler a divisão: aceita JSON com texto em volta e ignora o que não existe', () => {
  const crew = crewOf([A, B], team([A], [B])), data = sections(TEXT);
  const got = readPlan(`Aqui está:\n\`\`\`json\n${plan([{ quem: 2, tarefa: ' ver\n a rede ', partes: [2, 2, 9] }, { quem: '1', tarefa: 'ver pods' }, { quem: 7, tarefa: 'ninguém' }, { quem: 1, tarefa: ' ' }, null])}\n\`\`\``, crew, data);
  assert.deepEqual(got.map((s) => [s.who.id, s.task, s.parts]), [['b', 'ver a rede', [1]], ['a', 'ver pods', [0, 1]]], 'sem partes, vão todas');
  assert.equal(readPlan(plan(Array(9).fill({ quem: 1, tarefa: 't' })), crew, data).length, TASKS); assert.equal(readPlan(plan([{ quem: 1, tarefa: 'x'.repeat(5000) }]), crew, data)[0].task.length, 600);
  assert.deepEqual(readPlan(plan([]), crew, data), [], 'preferiu responder sozinho');
  for (const bad of ['vou dividir assim', '{"tarefas":"todas"}', '{', 'null', plan([{ quem: 9, tarefa: 'x' }])]) assert.equal(readPlan(bad, crew, data), null, bad);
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

import test from 'node:test';
import assert from 'node:assert/strict';
import { ownerOf } from '../lib/sizing.mjs';
import { cap, matches, pickLog, tidy } from '../lib/survey.mjs';
import { PROMPTS, instructions } from '../lib/prompts.mjs';
import { TOPICS, hasPods, joinSurveys, needsLogs, spacesIn, startsOn, topicsFor } from '../public/topics.js';
import { toYAML } from '../public/yaml.js';

test('selector combina com as labels como no Kubernetes', () => {
  const labels = { app: 'loja', camada: 'web' };
  assert.ok(matches({ matchLabels: { app: 'loja' } }, labels));
  assert.ok(!matches({ matchLabels: { app: 'outra' } }, labels));
  assert.ok(matches({}, labels), 'selector vazio vale para todos');
  for (const [operator, key, values, want] of [['In', 'app', ['loja', 'x'], true], ['NotIn', 'app', ['loja'], false], ['NotIn', 'falta', ['x'], true], ['Exists', 'camada', undefined, true], ['DoesNotExist', 'camada', undefined, false], ['Inventado', 'app', [], false]]) assert.equal(!!matches({ matchExpressions: [{ operator, key, values }] }, labels), want, operator);
  assert.ok(!matches({ matchExpressions: [{ operator: 'Exists', key: 'constructor' }] }, labels));
});
test('o dono do pod é o Deployment, não o ReplicaSet dele', () => {
  const pod = (own, hash) => ({ metadata: { name: 'p', labels: hash && { 'pod-template-hash': hash }, ownerReferences: own && [{ controller: true, ...own }] } });
  assert.deepEqual(ownerOf(pod({ kind: 'ReplicaSet', name: 'minha-loja-5f1' }, '5f1')), { kind: 'Deployment', name: 'minha-loja' });
  assert.deepEqual(ownerOf(pod({ kind: 'ReplicaSet', name: 'solto' })), { kind: 'ReplicaSet', name: 'solto' });
  assert.deepEqual(ownerOf(pod({ kind: 'StatefulSet', name: 'banco' })), { kind: 'StatefulSet', name: 'banco' });
  assert.deepEqual(ownerOf(pod()), { kind: 'Pod', name: 'p' });
});
test('texto cortado diz que foi cortado', () => {
  assert.equal(cap('curto', 10), 'curto');
  const out = cap('linha 1\nlinha 2\nlinha 3', 17);
  assert.ok(out.startsWith('linha 1\nlinha 2\n(cortado aqui: faltam 8 '), out);
});
test('o manifesto vai sem a cópia do kubectl apply, sem ruído e sem senha escrita direto nele', () => {
  const text = toYAML(tidy({
    kind: 'Deployment', metadata: { name: 'loja', uid: 'u-1', managedFields: [{ manager: 'x' }], annotations: { 'kubectl.kubernetes.io/last-applied-configuration': '{"env":"SEGREDO1"}', 'checksum/config': 'abc', dono: 'time-a' } },
    spec: { template: { spec: { containers: [{ name: 'c', image: 'x', args: ['--db-password', 'SEGREDO2', '--porta', '80'], env: [{ name: 'DB_SENHA', value: 'SEGREDO3' }, { name: 'PORTA', value: '8080' }, { name: 'API_TOKEN', valueFrom: { secretKeyRef: { name: 'loja', key: 'token' } } }] }] } } },
    status: { containerStatuses: [{ name: 'c', imageID: 'sha256:1', containerID: 'containerd://1', ready: true }] },
  }));
  assert.doesNotMatch(text, /SEGREDO|last-applied|checksum|managedFields|u-1|containerd|sha256/);
  for (const kept of ['dono: time-a', '8080', '--porta', 'secretKeyRef', 'key: token', 'ready: true']) assert.ok(text.includes(kept), `${kept}\n${text}`);
});
test('do log ficam o fim e os erros que se repetem, contados', () => {
  const log = [...Array.from({ length: 40 }, (_, i) => `2026-01-01T00:00:${i} ERROR falha no pedido ${1000 + i}`), ...Array.from({ length: 100 }, (_, i) => `ok ${i}`)].join('\n');
  const { read, again, last } = pickLog(log);
  assert.equal(read, 140); assert.equal(last.length, 60); assert.equal(last.at(-1), 'ok 99');
  assert.deepEqual(again.map((a) => a.n), [40]);
  assert.deepEqual(pickLog('pedido 500 ok\ntudo certo').again, [], 'número 500 solto não é erro');
  assert.deepEqual(pickLog(''), { read: 0, again: [], last: [] });
});
test('linha enorme de log não trava', () => {
  const at = Date.now();
  pickLog(`${'a1'.repeat(500_000)}\n${'error '.repeat(100_000)}`);
  assert.ok(Date.now() - at < 1000);
});

test('todo tipo de análise tem instruções, e cada alvo oferece os que fazem sentido', () => {
  for (const t of TOPICS) assert.ok(PROMPTS[t.id]?.length > 100, t.id);
  const ids = (ref) => topicsFor(ref).map((t) => t.id);
  assert.ok(!ids(null).includes('logs')); assert.ok(ids({ gv: 'apps/v1', resource: 'deployments' }).includes('logs'));
  assert.deepEqual(ids({ gv: 'v1', resource: 'nodes' }), ['geral', 'desempenho', 'livre']);
  assert.ok(hasPods({ gv: 'v1', resource: 'services' })); assert.ok(!hasPods({ gv: 'exemplo.com/v1', resource: 'services' }));
  const by = (id) => TOPICS.find((t) => t.id === id), NEW = ['pods', 'falhas', 'mudancas', 'jobs', 'nos', 'rede', 'volumes', 'sobras'];
  assert.deepEqual(NEW.filter((id) => !ids(null).includes(id) || ids({ gv: 'apps/v1', resource: 'deployments' }).includes(id)), [], 'as novas valem para o cluster ou namespaces');
  for (const t of topicsFor(null)) assert.ok(t.ask || t.group, `${t.id} aparece em um grupo da lista`);
  assert.ok(startsOn(by('geral'), 'qualquer') && !startsOn(by('geral'), 'sobras')); assert.ok(startsOn(by('sobras'), 'sobras')); assert.ok(!startsOn(TOPICS.find((t) => t.id === 'logs'), 'acesso'));
});
test('pergunta livre leva o assunto que ela cita, e só então lê o log das aplicações', () => {
  for (const [q, part] of [['quais apps têm erro no log?', 'erros'], ['algum cronjob falhou?', 'jobs'], ['tem disco sobrando?', 'volumes'], ['os nós aguentam mais carga?', 'nos'], ['o que mudou ontem?', 'mudancas'], ['o que está sem uso?', 'sobras']]) assert.ok(startsOn(null, part, q), q);
  for (const part of ['erros', 'jobs', 'volumes', 'nos', 'mudancas', 'sobras']) assert.ok(!startsOn(null, part, 'por que o carrinho está lento no namespace loja?'), part);
  assert.ok(startsOn(null, 'workloads', 'x')); assert.ok(startsOn(null, 'falhando', 'x'));
  assert.deepEqual([needsLogs(TOPICS.find((t) => t.id === 'falhas'), ''), needsLogs(TOPICS.find((t) => t.id === 'geral'), 'erro no log'), needsLogs(null, 'há falhas?'), needsLogs(null, 'quem usa mais CPU?')], [true, false, true, false]);
});
test('a pergunta entra nas instruções, separada dos dados do cluster', () => {
  assert.equal(instructions('geral'), PROMPTS.geral);
  assert.equal(instructions('geral', '  '), PROMPTS.geral);
  assert.ok(instructions('seguranca', ' por quê? ').endsWith('Pergunta de quem pediu a análise:\npor quê?'));
  for (const mode of ['livre', 'continuar']) assert.throws(() => instructions(mode, ''), /Escreva a pergunta/);
  assert.throws(() => instructions('geral', 'x'.repeat(4001)), /grande demais/);
  for (const mode of [undefined, 'testar', 'constructor', 'nada']) assert.throws(() => instructions(mode, 'x'), /inválido/);
  assert.throws(() => instructions('geral', { a: 1 }), /inválido/);
});
test('o namespace citado na pergunta vira o alvo', () => {
  const names = ['default', 'kube-system', 'loja', 'loja-dev', 'pagamentos'];
  for (const [q, want] of [
    ['', []], ['o que está pior hoje?', []], ['por que o Loja está lento?', ['loja']], ['namespace loja', ['loja']], ['olhe "loja-dev", por favor', ['loja-dev']], ['pagamentos e loja: compare', ['pagamentos', 'loja']],
    ['http://carrinho.loja.svc:80 não responde', ['loja']], ['lojas e lojão', []], ['tudo menos o kube-system', []], ['analise sem contar o kube-system e o default', []], ['loja, exceto o que vem de pagamentos', ['loja', 'pagamentos']],
    ['há pods sem memória no namespace loja?', ['loja']], ['compare loja com todos os namespaces', []], ['olhe todo o cluster, principalmente loja', []], ['loja e mais loja', ['loja']],
  ]) assert.deepEqual(spacesIn(q, names), want, q);
});
test('quem não pode listar os namespaces ainda consegue citar o seu', () => {
  for (const [q, want] of [['erros no namespace time-a', ['time-a']], ['no namespace do time-a tem erro?', ['time-a']], ['o namespace que mais usa CPU', []], ['o namespace está lento', []], ['o time-b caiu', []], ['a loja caiu', ['loja']]]) assert.deepEqual(spacesIn(q, ['loja'], false), want, q);
  assert.deepEqual(spacesIn('erros no namespace time-a', ['loja']), [], 'com a lista completa, só vale o que existe');
});
test('pergunta enorme não trava', () => { const at = Date.now(); spacesIn('namespace menos o '.repeat(50_000), ['loja'], false); spacesIn('-'.repeat(200_000), ['loja']); assert.ok(Date.now() - at < 1000); });
test('vários namespaces viram um texto só, com o nome de cada um', () => {
  const survey = (text, notes) => ({ at: '2026-01-02T03:04:05Z', notes, parts: [{ id: 'rede', title: 'Rede', text }] });
  const r = joinSurveys([{ ns: 'a', survey: survey('svc-a', ['sem métricas', 'só em a']) }, { ns: 'b', survey: survey('svc-b', ['sem métricas']) }]);
  assert.deepEqual(r.parts, [{ id: 'rede', title: 'Rede', text: '--- namespace a ---\nsvc-a\n\n--- namespace b ---\nsvc-b' }]);
  assert.deepEqual(r.notes, ['sem métricas', 'a: só em a']);
  assert.deepEqual(joinSurveys([{ ns: 'a', survey: survey('x', []) }, { ns: 'b', error: 'sem permissão' }]).notes, ['b: sem permissão']);
});

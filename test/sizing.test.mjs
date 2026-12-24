import test from 'node:test';
import assert from 'node:assert/strict';
import { instructions } from '../lib/prompts.mjs';
import { hpaLine, managedBy, rows, sizingText } from '../lib/sizing.mjs';

const pod = (ns, app, n, resources, { killed, phase = 'Running' } = {}) => ({ metadata: { namespace: ns, name: `${app}-5f1-${n}`, labels: { 'pod-template-hash': '5f1' }, ownerReferences: [{ kind: 'ReplicaSet', name: `${app}-5f1`, controller: true }] },
  spec: { containers: [{ name: 'app', resources }] }, status: { phase, containerStatuses: [{ name: 'app', ...(killed && { lastState: { terminated: { reason: 'OOMKilled', finishedAt: killed } } }) }] } });
const use = (p, cpu, memory) => ({ metadata: p.metadata, containers: [{ name: 'app', usage: { cpu, memory } }] });
const R = (cpu, memory, lc, lm) => ({ requests: { ...(cpu && { cpu }), ...(memory && { memory }) }, limits: { ...(lc && { cpu: lc }), ...(lm && { memory: lm }) } });

const full = [0, 1].map((n) => pod('loja', 'cheio', n, R('100m', '128Mi', '1', '512Mi'))), idle = [0, 1, 2].map((n) => pod('loja', 'folgado', n, R('1', '2Gi', '', '4Gi')));
const bare = pod('loja', 'solto', 0, {}), dead = pod('loja', 'morto', 0, R('100m', '64Mi', '', '256Mi'), { killed: '2026-01-02T03:04:05Z' }), sys = pod('kube-system', 'proxy', 0, {}), done = pod('loja', 'acabou', 0, {}, { phase: 'Succeeded' });
const pods = [...full, ...idle, bare, dead, sys, done], items = [use(full[0], '50m', '300Mi'), use(full[1], '950m', '500Mi'), ...idle.map((p) => use(p, '10m', '100Mi')), use(bare, '5m', '40Mi'), use(dead, '5m', '100Mi'), use(sys, '5m', '40Mi')];
const part = (text, title) => text.split('\n## ').find((p) => p.startsWith(title)) ?? '';

test('réplicas viram uma linha, com o maior uso, a soma e o que cada pod pede', () => {
  const l = rows(pods, items), r = l.find((x) => x.name === 'cheio');
  assert.equal(l.length, 5, 'pod que terminou não conta'); assert.deepEqual([r.kind, r.pods, r.seen, Math.round(r.memory.share * 100), Math.round(r.cpu.share * 100)], ['Deployment', 2, 2, 98, 95]);
  assert.deepEqual([r.memory.max, r.memory.sum, r.memory.asked], [500, 800, 256].map((n) => n * 2 ** 20));
});
test('no meio de uma troca de versão, a réplica nova não esconde a antiga', () => {
  const old = pod('loja', 'busca', 0, {}), now = pod('loja', 'busca', 1, R('', '', '250m', '')), t = sizingText({ pods: [old, now], items: [use(old, '10m', '9Mi'), use(now, '246m', '9Mi')] });
  assert.match(part(t, 'CPU acima de 80%'), /busca \| app \| 1 pod \| 98% do limite \| CPU: usa 246m, pede nada, limite 250m/);
});
test('as contas de dimensionamento saem prontas e separadas por assunto', () => {
  const t = sizingText({ pods, items, owners: new Map([['loja Deployment cheio', 'Argo CD'], ['loja Deployment solto', '']]) });
  assert.match(part(t, 'Já foram mortos por falta de memória'), /loja \| Deployment morto \| app \| 1 pod \| último em 2026-01-0/);
  assert.match(part(t, 'Memória acima de 80%'), /loja \| Deployment cheio \(Argo CD\) \| app \| 2 pods \| 98% do limite \| memória: usa até 500Mi por pod, pede 128Mi, limite 512Mi/); assert.match(part(t, 'CPU acima de 80%'), /cheio.*95%/);
  assert.match(part(t, 'Usa mais memória do que pede'), /morto/); assert.doesNotMatch(part(t, 'Usa mais memória do que pede'), /cheio/, 'já está em perto do limite');
  assert.match(part(t, 'Sem limite de memória (1)'), /solto/); assert.match(part(t, 'Sem request'), /solto.*falta CPU e memória/);
  assert.match(part(t, 'Sobra de memória'), /5,7Gi reservados sem uso agora.*\n- loja \| Deployment folgado/); assert.match(part(t, 'Sobra de CPU'), /2,97 núcleos/);
  assert.match(t, /Argo CD cuida de 1 de 2 workloads/); assert.doesNotMatch(t, /kube-system \|/, 'o que é do cluster só aparece quando há risco');
  assert.match(sizingText({ pods, items, ns: 'kube-system' }), /kube-system \| Deployment proxy/, 'a não ser que seja o alvo');
});
test('sem medição, não diz que algo está bem nem que sobra', () => {
  const t = sizingText({ pods, items: [], why: 'este cluster não tem o metrics-server.' });
  assert.match(t, /SEM MEDIÇÃO DE USO: este cluster não tem/); assert.doesNotMatch(t, /Sobra|acima de 80%/); assert.match(part(t, 'Sem limite de memória'), /solto \| app \| 1 pod \| memória: pede nada, limite nenhum/);
});
test('lista longa mostra as mais pesadas e conta o resto', () => {
  const l = Array.from({ length: 40 }, (_, n) => pod('loja', `w${n}`, 0, {})), t = sizingText({ pods: l, items: l.map((p, n) => use(p, '5m', `${n + 1}Mi`)) }), s = part(t, 'Sem limite de memória (40)');
  assert.ok(s.includes('w39') && !s.includes('Deployment w3 ')); assert.match(s, /mais 25, com menos peso/);
});
test('HPA: no mínimo é normal; no máximo ou parado chama atenção', () => {
  const hpa = (now, more = {}) => ({ metadata: { namespace: 'loja' }, spec: { scaleTargetRef: { kind: 'Deployment', name: 'site' }, maxReplicas: 4, metrics: [{ type: 'Resource', resource: { name: 'cpu', target: { averageUtilization: 80 } } }] }, status: { currentReplicas: now, currentMetrics: [{ type: 'Resource', resource: { name: 'cpu', current: { averageUtilization: 12 } } }], ...more } });
  assert.deepEqual(hpaLine(hpa(1)), { alert: false, text: 'loja | Deployment site | de 1 a 4 réplicas, agora 1 | CPU em 12% do request, alvo 80%' });
  assert.match(hpaLine(hpa(4)).text, /NO MÁXIMO$/); assert.ok(hpaLine(hpa(1, { conditions: [{ type: 'ScalingActive', status: 'False', message: 'missing request for cpu' }] })).text.endsWith('NÃO ESTÁ ESCALANDO: missing request for cpu'));
  assert.match(hpaLine({ metadata: { namespace: 'x' }, spec: { maxReplicas: 3 } }).text, /agora \? \| sem métrica/);
});
test('diz quem desfaria uma mudança feita direto no cluster', () => {
  for (const [metadata, want] of [[{ annotations: { 'argocd.argoproj.io/tracking-id': 'x' } }, 'Argo CD'], [{ labels: { 'kustomize.toolkit.fluxcd.io/name': 'x' } }, 'Flux'], [{ annotations: { 'meta.helm.sh/release-name': 'x' } }, 'Helm'], [{ labels: { 'app.kubernetes.io/managed-by': 'Helm' } }, ''], [{}, '']]) assert.equal(managedBy({ metadata }), want);
});

test('no Orquestrador, cada etapa recebe o que o tipo de análise procura e o mesmo formato de um modelo só', () => {
  const ask = (mode, topic) => instructions(mode, 'Consumo e tamanho', mode === 'tarefa' ? 'ver memória' : undefined, topic), fact = 'Passar do limite de CPU só o deixa mais lento';
  assert.match(ask('planejar', 'desempenho'), /uma tarefa por assunto: risco agora/); assert.ok(!ask('planejar', 'desempenho').includes(fact));
  assert.ok(ask('tarefa', 'desempenho').includes(fact)); assert.ok(!ask('tarefa', 'desempenho').includes('## Resumo'));
  for (const s of [fact, '## Resumo', '## O que mudar', 'nunca um marcador como <nome>']) { assert.ok(ask('juntar', 'desempenho').includes(s), s); assert.ok(instructions('desempenho').includes(s), s); }
  assert.ok(ask('juntar', 'analisar').includes('## Causa mais provável')); assert.ok(!ask('juntar').includes('## ')); assert.match(ask('juntar'), /Comece respondendo ao pedido/);
  for (const topic of ['seguranca', 'geral', 'confiabilidade', 'logs']) assert.match(ask('planejar', topic), /uma tarefa por assunto: /);
  for (const args of [['desempenho', 'x', undefined, 'geral'], ['juntar', 'x', undefined, 'constructor'], ['juntar', 'x', undefined, 5]]) assert.throws(() => instructions(...args), { status: 400 });
});

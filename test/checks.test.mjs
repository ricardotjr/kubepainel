import test from 'node:test';
import assert from 'node:assert/strict';
import { changesText, failingText, jobsText, networkFindings, nodesText, since, trouble, unusedText, volumesText } from '../lib/checks.mjs';

const NOW = Date.parse('2026-03-10T12:00:00Z'), ago = (min) => new Date(NOW - min * 60_000).toISOString(), DAY = 1440;
const part = (text, title) => text.split('\n## ').find((p) => p.startsWith(title)) ?? '';
const pod = (name, app, st = {}, { ns = 'loja', node = 'no-1', born = 600, meta = {}, spec = {} } = {}) => ({ metadata: { namespace: ns, name, creationTimestamp: ago(born), labels: { app, 'pod-template-hash': 'h1' }, ownerReferences: [{ kind: 'ReplicaSet', name: `${app}-h1`, controller: true }], ...meta }, spec: { nodeName: node, containers: [{ name: 'app', ports: [{ name: 'http', containerPort: 80 }] }], ...spec }, status: { phase: 'Running', ...st } });
const up = { conditions: [{ type: 'Ready', status: 'True' }], containerStatuses: [{ name: 'app', ready: true, restartCount: 0, state: { running: {} } }] };
const wait = (reason, message, last) => ({ containerStatuses: [{ name: 'app', ready: false, restartCount: 7, state: { waiting: { reason, message } }, ...(last && { lastState: { terminated: last } }) }] });
const obj = (name, spec = {}, more = {}, ns = 'loja') => ({ metadata: { namespace: ns, name, creationTimestamp: ago(30 * DAY) }, spec, ...more });

test('cada pod com problema cai no grupo certo', () => {
  for (const [st, want, more] of [
    [up, null], [{ phase: 'Succeeded' }, null], [wait('CrashLoopBackOff', 'back-off', { exitCode: 1, finishedAt: ago(2) }), 'cai'], [wait('ImagePullBackOff', 'não achei'), 'imagem'], [wait('InvalidImageName'), 'imagem'], [wait('CreateContainerConfigError', 'secret "x" not found'), 'config'],
    [{ phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', message: '0/3 nodes', lastTransitionTime: ago(9) }] }, 'no'], [{ phase: 'Pending', ...wait('ContainerCreating') }, 'criando'], [{ phase: 'Pending', ...wait('ContainerCreating') }, null, { born: 2 }],
    [{ phase: 'Failed', reason: 'Evicted', message: 'sem memória no nó' }, 'falhou'], [{ containerStatuses: [{ name: 'app', ready: false, state: { running: {} } }], conditions: [{ type: 'Ready', status: 'False', lastTransitionTime: ago(30) }] }, 'pronto'],
    [{ ...up, containerStatuses: [{ name: 'app', ready: true, restartCount: 1, state: { running: {} }, lastState: { terminated: { exitCode: 137, reason: 'OOMKilled', finishedAt: ago(60) } } }] }, 'voltou'], [{ ...up, containerStatuses: [{ name: 'app', ready: true, restartCount: 1, state: { running: {} }, lastState: { terminated: { exitCode: 1, finishedAt: ago(3 * DAY) } } }] }, null],
    [up, 'fim', { meta: { deletionTimestamp: ago(60), finalizers: ['x/y'] } }], [up, null, { meta: { deletionTimestamp: ago(1) } }],
  ]) assert.equal(trouble(pod('p', 'app', st, more), NOW)?.group ?? null, want, JSON.stringify(st));
});
test('réplicas com a mesma falha viram uma linha, e o nó que concentra os casos aparece', () => {
  const bad = (n, more) => pod(`site-h1-${n}`, 'site', wait('CrashLoopBackOff', '', { exitCode: 137, reason: 'OOMKilled', finishedAt: ago(n) }), more), t = failingText([bad(1), bad(2), bad(3), pod('ok', 'ok', up), pod('j', 'j', { phase: 'Failed', reason: 'Error' }, { node: 'no-2', meta: { ownerReferences: [{ kind: 'Job', name: 'copia-29012345', controller: true }] } })], NOW);
  assert.match(t, /^5 pods\. Prontos: 1\. Terminaram bem: 0\. Com problema, ou que caíram há menos de 24 h: 4\./); assert.match(t, /O nó no-1 concentra 3 dos 4/);
  assert.match(part(t, 'Caem e reiniciam sem parar (1)'), /loja \| Deployment site \| app \| 3 pods \| há 1 min \| 21 reinícios \| última queda com código 137 \(OOMKilled\) \| nó no-1 \| exemplo site-h1-1/);
  assert.match(part(t, 'Terminaram com falha'), /CronJob copia/); assert.match(failingText([pod('ok', 'ok', up)], NOW), /Nenhum pod com problema agora/);
});
test('a idade sai por extenso', () => { assert.deepEqual([0.2, 5, 90, 47 * 60, 3 * DAY].map((m) => since(ago(m), NOW)), ['há menos de 1 min', 'há 5 min', 'há 1 h', 'há 47 h', 'há 3 dias']); assert.equal(since(undefined, NOW), '?'); });

test('CronJob que falhou, atrasado, suspenso e em dia ficam separados', () => {
  const cron = (name, status, spec = {}) => obj(name, { schedule: '0 * * * *', ...spec }, { status }), run = (of, min, type, message) => ({ metadata: { namespace: 'loja', name: `${of}-${min}`, creationTimestamp: ago(min), ...(of !== 'solto' && { ownerReferences: [{ kind: 'CronJob', name: of }] }) }, spec: {}, status: type ? { conditions: [{ type, status: 'True', reason: type === 'Failed' ? 'BackoffLimitExceeded' : '', message, lastTransitionTime: ago(min) }] } : { startTime: ago(min) } });
  const crons = [cron('quebrado', { lastScheduleTime: ago(30), lastSuccessfulTime: ago(5 * DAY) }), cron('parado', { lastScheduleTime: ago(DAY), lastSuccessfulTime: ago(9 * DAY) }), cron('desligado', {}, { suspend: true }), cron('bom', { lastScheduleTime: ago(30), lastSuccessfulTime: ago(29) }), cron('novo', undefined)];
  const t = jobsText(crons, [run('quebrado', 90, 'Complete'), run('quebrado', 30, 'Failed', 'esgotou as tentativas'), run('bom', 30, 'Complete'), run('solto', 5, 'Failed', 'x'), run('solto', 700)], NOW), bad = part(t, 'CronJobs que falharam');
  assert.match(bad, /quebrado: agenda "0 \* \* \* \*", concorrência Allow \| última execução há 30 min \| último sucesso há 5 dias \| execuções guardadas, da mais nova à mais antiga: FALHOU \(BackoffLimitExceeded\), ok \| esgotou/); assert.match(bad, /parado/); assert.doesNotMatch(bad, /bom|novo|desligado/);
  assert.match(part(t, 'CronJobs suspensos'), /desligado/); assert.match(part(t, 'CronJobs sem falha'), /bom[\s\S]*novo.*nunca rodou/); assert.match(part(t, 'Jobs avulsos que falharam (1)'), /solto-5/); assert.match(part(t, 'Jobs avulsos em andamento (1)'), /solto-700/);
  assert.match(jobsText(null, [], NOW), /Não pude ler.*CronJobs/);
});
test('volumes: em uso, sem uso, soltos e à espera', () => {
  const pvc = (name, phase, gi, cls = 'rapida') => obj(name, { storageClassName: cls, accessModes: ['ReadWriteOnce'], resources: { requests: { storage: `${gi}Gi` } } }, { status: { phase, ...(phase === 'Bound' && { capacity: { storage: `${gi}Gi` } }) } });
  const cls = { metadata: { name: 'rapida' }, provisioner: 'x', reclaimPolicy: 'Delete', volumeBindingMode: 'WaitForFirstConsumer' }, pv = { metadata: { name: 'pv-1', creationTimestamp: ago(DAY) }, spec: { capacity: { storage: '50Gi' }, persistentVolumeReclaimPolicy: 'Retain', claimRef: { namespace: 'loja', name: 'antigo' } }, status: { phase: 'Released' } };
  const user = pod('banco-0', 'banco', up, { meta: { ownerReferences: [{ kind: 'StatefulSet', name: 'banco', controller: true }] }, spec: { volumes: [{ persistentVolumeClaim: { claimName: 'dados' } }] } });
  const all = { pvcs: [pvc('dados', 'Bound', 10), pvc('velho', 'Bound', 20), pvc('maior', 'Bound', 100), pvc('espera', 'Pending', 1), pvc('errado', 'Pending', 1, 'nao-ha')], pvs: [pv], classes: [cls], pods: [user] }, t = volumesText(all, NOW);
  assert.match(part(t, 'Em uso (1)'), /loja\/dados \| 10Gi.*usado por StatefulSet banco/); assert.match(part(t, 'Discos que nenhum pod usa agora, 120Gi no total (2)'), /maior[\s\S]*velho/);
  assert.match(part(t, 'Pedidos que não têm disco'), /espera.*só cria o disco quando um pod usar[\s\S]*errado.*NÃO EXISTE/); assert.match(part(t, 'Discos soltos'), /pv-1 \| 50Gi \| Released \| política Retain \| era de loja\/antigo/); assert.match(part(t, 'Classes'), /APAGADO/);
  const blind = volumesText({ ...all, pods: null, pvs: null }, NOW); assert.doesNotMatch(blind, /nenhum pod usa agora/, 'sem ver os pods, não acusa disco sem uso'); assert.match(blind, /Não pude ler.*PersistentVolumes, quem usa cada disco/);
});
test('nós: reservado, em uso, cheio, folgado e com problema', () => {
  const n = (name, req, used, more = {}) => ({ name, roles: [], control: false, ready: true, cordoned: false, pressure: [], version: 'v1.31.0', zone: 'a', type: 'm5', pods: 10, maxPods: 100, cpu: { limit: 4, request: req * 4, used: used * 4 }, memory: { limit: 16, request: req * 16, used: used * 16 }, ...more });
  const t = nodesText([n('cheio', 0.95, 0.1), n('livre', 0.1, 0.1), n('meio', 0.5, 0.5), n('caiu', 0, 0, { ready: false }), n('mestre', 0.99, 0.2, { control: true })], [{ metadata: { name: 'livre' }, spec: { taints: [{ key: 'gpu', value: 'sim', effect: 'NoSchedule' }] } }], [pod('p', 'p', { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', message: '2 Insufficient cpu', lastTransitionTime: ago(5) }] })], NOW);
  assert.match(part(t, 'Quase cheios'), /cheio \| reservado: CPU 95%, memória 95% \| em uso: CPU 10%/); assert.doesNotMatch(part(t, 'Quase cheios'), /mestre/); assert.match(part(t, 'Folgados'), /livre/); assert.match(part(t, 'Fora do ar'), /FORA DO AR \| caiu/);
  assert.match(t, /Somando os 3 que aceitam aplicações: reservado 52% da CPU/); assert.match(part(t, 'Pods esperando'), /Insufficient cpu/); assert.match(t, /gpu=sim:NoSchedule \(1\)/);
});
test('rede: o que está quebrado vem antes da lista, e zero réplicas não é defeito', () => {
  const svc = (name, app, more = {}, port = 80) => obj(name, { selector: { app }, ports: [{ port: 80, targetPort: port }], ...more }), ing = (name, host, to, port = 80, tls) => obj(name, { ...(tls && { tls: [{}] }), rules: [{ host, http: { paths: [{ path: '/', backend: { service: { name: to, port: { number: port } } } }] } }] });
  const t = networkFindings({ services: [svc('site', 'site'), svc('perdido', 'nada'), svc('dormindo', 'noite'), svc('doente', 'doente'), svc('porta', 'site', {}, 'grpc'), svc('fora', 'site', { type: 'LoadBalancer' })], policies: [], pods: [pod('s', 'site', up), pod('d', 'doente', { phase: 'Running' })],
    ingresses: [ing('bom', 'a.com', 'site', 80, true), ing('ruim', 'b.com', 'fantasma'), ing('troca', 'c.com', 'site', 81), ing('igual', 'a.com', 'site')], loads: [{ kind: 'Deployment', o: obj('noite', { replicas: 0, template: { metadata: { labels: { app: 'noite' } } } }) }] }).join('\n');
  const has = (title, yes, no) => { assert.match(part(t, title), yes, title); if (no) assert.doesNotMatch(part(t, title), no, title); };
  has('Services sem nenhum pod', /loja\/perdido \| procura app=nada/, /dormindo/); has('Services sem pod porque', /dormindo \| Deployment noite está com zero réplicas/); has('Services com pods, mas nenhum pronto', /doente/, /site/); has('Services que apontam', /porta \| porta 80 → "grpc"/, /site \|/);
  has('Ingress que leva a um Service que não existe', /ruim \| Service fantasma/, /bom/); has('Ingress que usa uma porta', /troca \| c\.com\/ → site:81/); has('Mesmo endereço', /a\.com\/ \| loja\/bom, loja\/igual/); has('LoadBalancer sem endereço', /fora/); has('Ingress sem TLS', /ruim/, /bom/);
  assert.match(t, /sem nenhuma NetworkPolicy: 1, loja/); assert.deepEqual(networkFindings({ services: null, ingresses: null, policies: null, pods: null }), []);
});
test('mudanças repetidas viram uma linha, e o que falhou depois vem primeiro', () => {
  const target = { kind: 'Deployment', ns: 'loja', name: 'site' }, scale = (min) => ({ type: 'mudanca', key: 'k', target, at: ago(min), title: 'HPA mudou a quantidade de pods', detail: `para ${min}`, count: 1 });
  const data = { timeline: [scale(10), scale(20), scale(30), { type: 'falha', at: ago(5), title: 'caiu', target }, { type: 'mudanca', key: 'k', target, at: ago(60), title: 'Deploy da revisão 9', detail: 'imagem a → b', rollback: true }, { type: 'mudanca', key: 'c', target: null, at: ago(3 * DAY), title: 'Helm: site, revisão 4', detail: '' }], problems: [{ title: 'Container reinicia sem parar', target, since: ago(55), suspects: [{ at: ago(60), title: 'Deploy da revisão 9', target }] }, { title: 'x', target, suspects: [] }] };
  const t = changesText(data, [{ kind: 'Deployment', o: obj('site', { replicas: 3 }, { status: { updatedReplicas: 1 } }) }, { kind: 'Deployment', o: obj('ok', { replicas: 2 }, { status: { updatedReplicas: 2 } }) }], NOW);
  assert.match(part(t, 'Problemas que começaram depois de uma mudança (1)'), /Container reinicia sem parar em Deployment loja\/site.*antes: .*Deploy da revisão 9/); assert.match(part(t, 'Últimas 24 h (2)'), /HPA mudou a quantidade de pods \(3 vezes, esta a última\): para 10[\s\S]*Deploy da revisão 9/);
  assert.match(part(t, 'De 1 a 7 dias atrás (1)'), /há 3 dias \| Helm: site/); assert.match(part(t, 'Trocas de versão em andamento ou paradas (1)'), /loja\/site \| 1 de 3 pods na versão nova/); assert.doesNotMatch(t, /caiu/);
});
test('sem uso: lista candidatos, e o que é do cluster não entra', () => {
  const zero = (name, ns) => ({ kind: 'Deployment', o: obj(name, { replicas: 0 }, {}, ns) }), space = (name) => ({ metadata: { name, creationTimestamp: ago(DAY * 9) } });
  const hpa = (name, to, labels) => ({ metadata: { namespace: 'loja', name, labels }, spec: { scaleTargetRef: { kind: 'Deployment', name: to } } }), none = { services: [], ingresses: [], pvcs: [], pvs: [], hpas: [], jobs: [] };
  const t = unusedText({ ...none, loads: [zero('antigo'), zero('fila'), zero('coredns', 'kube-system')], pods: [pod('p', 'x', up)], hpas: [hpa('h1', 'sumiu'), hpa('h2', 'fila', { 'scaledobject.keda.sh/name': 'fila' })], spaces: ['loja', 'vazio', 'default', 'kube-system'].map(space) }, NOW);
  assert.match(part(t, 'Aplicações com zero réplicas (2)'), /antigo[\s\S]*fila.*KEDA liga quando há demanda/); assert.match(part(t, 'HPAs de algo que não existe (1)'), /h1 \| alvo Deployment sumiu/); assert.match(part(t, 'Namespaces sem nenhum pod (1)'), /vazio/);
  assert.match(unusedText({ ...none, loads: [], pods: [], spaces: null }, NOW), /Nada parece sobrando/); assert.match(unusedText({ ...none, loads: [], pods: null, pvcs: null, spaces: null }, NOW), /Não pude ler.*pods, pedidos de volume/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { advice, against, asked, cpuText, measure, memText, nodeAdvice, percent, quantity, share, total } from '../public/usage.js';
import { clusterView, nodeView } from '../lib/usage.mjs';
import { diagnose } from '../lib/diagnose.mjs';
import { brief } from '../public/brief.js';

const Mi = 2 ** 20, Gi = 2 ** 30, near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≠ ${b}`);
const res = (cpu, memory, lc, lm) => ({ resources: { requests: { ...(cpu && { cpu }), ...(memory && { memory }) }, limits: { ...(lc && { cpu: lc }), ...(lm && { memory: lm }) } } });
const pod = (ns, name, node, r, x = {}) => ({ metadata: { namespace: ns, name, labels: x.labels, uid: name }, spec: { nodeName: node, containers: [{ name: 'app', ...r }], ...x.spec }, status: { phase: x.phase ?? 'Running', containerStatuses: [{ name: 'app', ready: true, restartCount: 1 }] } });
const use = (o, cpu, memory) => ({ metadata: { namespace: o.metadata.namespace, name: o.metadata.name }, timestamp: '2026-03-10T12:00:00Z', window: '15s', ...(o.spec?.containers ? { containers: [{ name: 'app', usage: { cpu, memory } }] } : { usage: { cpu, memory } }) });
const node = (name, x = {}) => ({ metadata: { name, labels: x.labels }, spec: { unschedulable: x.cordon }, status: { capacity: { cpu: '4', memory: '16Gi', pods: '110' }, allocatable: { cpu: '3900m', memory: '15Gi', pods: '110' }, conditions: [{ type: 'Ready', status: x.down ? 'Unknown' : 'True' }, { type: 'MemoryPressure', status: x.press ? 'True' : 'False' }] } });

test('quantidades do Kubernetes', () => {
  for (const [q, n] of [['250m', 0.25], ['2', 2], ['1.5', 1.5], ['123456789n', 0.123456789], ['512Mi', 512 * Mi], ['1Gi', Gi], ['128974848', 128974848], ['129e6', 129e6], ['1k', 1000], ['0', 0]]) near(quantity(q), n);
  for (const q of ['', 'abc', undefined, null, '1Xi', '1 Gi']) assert.equal(quantity(q), undefined, String(q));
  assert.deepEqual([cpuText(0.25), cpuText(0), cpuText(0.0001), cpuText(1.5), memText(512 * Mi), memText(1.5 * Gi), memText(0)], ['250m', '0m', '1m', '1,5', '512Mi', '1,5Gi', '0Mi']);
});
test('uso contra o limite; sem limite não inventa porcentagem', () => {
  const p = pod('a', 'x', 'n', res('100m', '128Mi', '', '256Mi')), [c] = measure(p, use(p, '50m', '240Mi'));
  assert.equal(percent(share(c.memory)), '94%'); assert.equal(share(c.cpu), undefined);
  assert.equal(against('memory', c.memory), '240Mi de 256Mi (94%)'); assert.equal(against('cpu', c.cpu), '50m, sem limite');
  assert.equal(measure(p, undefined)[0].cpu.used, undefined, 'sem medição não é zero'); assert.equal(total(measure(p, undefined), 'cpu').used, undefined);
});
test('reserva do pod segue a conta do agendador', () => {
  const c = (cpu, x) => ({ name: 'c', ...res(cpu), ...x }), spec = (o) => ({ spec: { containers: [c('100m'), c('200m')], ...o } });
  near(asked(spec({}), 'cpu'), 0.3); near(asked(spec({ initContainers: [c('1')] }), 'cpu'), 1); near(asked(spec({ initContainers: [c('200m')] }), 'cpu'), 0.3);
  near(asked(spec({ initContainers: [c('50m', { restartPolicy: 'Always' }), c('400m')] }), 'cpu'), 0.45);
  near(asked(spec({ overhead: { cpu: '10m' } }), 'cpu'), 0.31); near(asked(spec({ resources: { requests: { cpu: '2' } } }), 'cpu'), 2);
  assert.equal(asked(spec({ overhead: { cpu: '10m' } }), 'cpu', 'limits'), 0, 'sem limite continua sem limite');
});
test('avisos do pod: perto do limite, sem limite e pedido folgado', () => {
  const view = (p, cpu, mem) => ({ name: p.metadata.name, containers: measure(p, use(p, cpu, mem)) }), a = pod('a', 'x', 'n', res('100m', '128Mi', '500m', '256Mi'));
  assert.deepEqual(advice([view(a, '50m', '250Mi')]).map((t) => t.level), ['bad']);
  assert.match(advice([view(a, '495m', '100Mi')])[0].text, /freia/);
  assert.match(advice([view(pod('a', 'y', 'n', {}), '1m', '10Mi')]).map((t) => t.text).join('\n'), /não tem limite de memória[\s\S]*não tem request de CPU nem de memória/);
  assert.match(advice([view(pod('a', 'z', 'n', res('2', '1Gi', '2', '1Gi')), '20m', '900Mi')])[0].text, /pede 2 de CPU e usa 20m/);
  assert.deepEqual(advice([{ name: 'x', containers: measure(a, undefined) }]), []);
});
test('cluster: soma por nó, control plane, namespaces e maiores consumos', () => {
  const api = pod('loja', 'api', 'n2', res('1', '1Gi', '2', '2Gi')), big = pod('dados', 'big', 'n2', res('500m', '2Gi')), old = pod('loja', 'fim', 'n2', res('3', '3Gi'), { phase: 'Succeeded' }), wait = pod('loja', 'fila', undefined, res('1', '1Gi'));
  const etcd = pod('kube-system', 'etcd-m1', 'm1', res('100m'), { labels: { tier: 'control-plane', component: 'etcd' } }), fake = pod('loja', 'kube-apiserver-m1', 'n2', {});
  const v = clusterView({ nodes: [node('n10'), node('n2'), node('m1', { labels: { 'node-role.kubernetes.io/control-plane': '' } }), node('n3', { down: true })], nodeUse: [use(node('n2'), '3800m', '7Gi'), use(node('n10'), '100m', '1Gi'), use(node('m1'), '500m', '3Gi')],
    pods: [api, big, old, wait, etcd, fake], podUse: [use(api, '200m', '900Mi'), use(big, '100m', '1900Mi'), use(etcd, '40m', '100Mi')] });
  assert.deepEqual(v.nodes.map((n) => n.name), ['m1', 'n2', 'n3', 'n10']); assert.deepEqual(v.nodes.map((n) => n.control), [true, false, false, false]);
  const n2 = v.nodes[1]; assert.equal(n2.pods, 3, 'pod terminado não conta'); near(n2.cpu.request, 1.5); near(n2.cpu.most, 2); near(n2.cpu.limit, 3.9); near(n2.cpu.capacity, 4);
  near(v.total.cpu.used, 4.4); near(v.total.cpu.seen, 11.7); near(v.total.cpu.limit, 15.6); near(v.total.memory.used, 11 * Gi);
  assert.deepEqual(v.parts.map((p) => [p.part, p.node, p.restarts]), [['etcd', 'm1', 1]], 'nome parecido fora dos namespaces do sistema não é control plane');
  assert.deepEqual(v.top.memory.map((p) => p.name), ['big', 'api', 'etcd-m1']); assert.deepEqual(v.top.cpu.map((p) => p.name), ['api', 'big', 'etcd-m1']);
  const loja = v.spaces.find((s) => s.ns === 'loja'); assert.equal(loja.pods, 3); near(loja.cpu.request, 2); near(loja.cpu.used, 0.2);
  const tips = nodeAdvice(v.nodes, v.total).map((t) => t.text).join('\n'); assert.match(tips, /Nó fora do ar: n3/); assert.match(tips, /CPU acima de 90%: n2/); assert.doesNotMatch(tips, /reservaram/);
});
test('cluster sem permissão ou sem medição mostra o que dá', () => {
  const p = pod('loja', 'api', 'n1', res('3800m')), none = clusterView({ nodes: null, pods: null, podUse: [use(p, '1', '1Gi')] });
  assert.equal(none.total, null); assert.deepEqual([none.nodes, none.parts], [[], []]); assert.equal(none.spaces[0].cpu.request, undefined); assert.equal(none.top.cpu[0].name, 'api');
  const v = clusterView({ nodes: [node('n1')], pods: [p] }); assert.equal(v.total.cpu.used, undefined); near(v.total.cpu.request, 3.8); assert.equal(v.spaces[0].cpu.used, undefined);
  assert.match(nodeAdvice(v.nodes, v.total)[0].text, /já reservaram 97% da CPU/);
  const n = nodeView(node('n1', { press: true, cordon: true }), { usage: { cpu: '1', memory: '1Gi', swap: '100Mi' } }, undefined); assert.deepEqual([n.pods, n.cpu.request, n.cordoned, n.pressure, n.swap], [undefined, undefined, true, ['falta memória'], 100 * Mi]);
});
test('incidentes: consumo perto do limite vira atenção e entra no texto do problema', () => {
  const p = pod('loja', 'api', 'n1', res('100m', '128Mi', '500m', '256Mi')); p.status.conditions = [{ type: 'Ready', status: 'True' }]; p.status.containerStatuses[0].state = { running: { startedAt: '2026-03-10T10:00:00Z' } }; p.status.containerStatuses[0].restartCount = 0;
  const run = (cpu, mem) => diagnose({ pods: [p], usage: cpu && [use(p, cpu, mem)] }, Date.parse('2026-03-10T12:00:00Z')).problems;
  assert.deepEqual(run(), []); assert.deepEqual(run('50m', '100Mi'), []);
  const [m] = run('50m', '250Mi'); assert.deepEqual([m.code, m.level, m.since], ['memoria-alta', 'atencao', undefined]); assert.match(m.usage[0], /memória 250Mi de 256Mi \(98%\); CPU 50m de 500m \(10%\)/);
  assert.equal(run('490m', '100Mi')[0].code, 'cpu-alta');
  const text = brief({ at: '2026-03-10T12:00:00Z', problems: [m], timeline: [], notes: [], idle: [], checked: { pods: 1, services: 0 } }, { ...m, keys: [], suspects: [] }, { ns: 'loja', env: 'dev' });
  assert.match(typeof text === 'string' ? text : JSON.stringify(text), /Consumo no momento da análise[\s\S]*memória 250Mi de 256Mi/, 'a IA também recebe');
});

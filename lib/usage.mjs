// Consumo de CPU e memória, medido pelo metrics-server do cluster. É só o momento: ele não guarda histórico.
import { asked, measure, quantity } from '../public/usage.js';
import { apiPath, getJSON } from './cluster.mjs';
import { relatedPods } from './logs.mjs';

const WHY = {
  403: 'seu usuário não pode ler as medições (metrics.k8s.io).',
  404: 'este cluster não tem o metrics-server, que faz a medição.',
  503: 'o metrics-server deste cluster não está respondendo.',
};
const METRICS = 'metrics.k8s.io/v1beta1', MAX_PODS = 5000;
/** { items, why }: sem medição, `why` diz o motivo e nada mais falha por isso. */
async function metrics(ctx, ref) {
  try {
    const r = await getJSON(ctx, apiPath({ gv: METRICS, ...ref }), { timeout: 10_000 });
    return { items: ref.name ? [r] : r.items ?? [], why: '' };
  } catch (e) {
    if (ref.name && e.status === 404) return { ...await metrics(ctx, { ...ref, name: '' }), items: [] }; // é o nó que não tem medição, ou o cluster todo?
    return { items: [], why: WHY[e.status] ?? `não consegui ler agora. ${e.message}` };
  }
}
export const podMetrics = (ctx, ns) => metrics(ctx, { resource: 'pods', ns });

const key = (o) => `${o.metadata.namespace}/${o.metadata.name}`;
const running = (p) => !['Succeeded', 'Failed'].includes(p.status?.phase);
async function listPods(ctx, ns, query = {}) {
  const pods = [];
  let next;
  do {
    const r = await getJSON(ctx, apiPath({ gv: 'v1', resource: 'pods', ns }, { ...query, limit: 1000, continue: next }));
    pods.push(...(r.items ?? [])); next = r.metadata?.continue;
  } while (next && pods.length < MAX_PODS);
  return Object.assign(pods, { more: !!next });
}
function podViews(pods, items) {
  const byPod = new Map(items.map((m) => [key(m), m]));
  return pods.filter(running).map((p) => {
    const m = byPod.get(key(p));
    return { ns: p.metadata.namespace, name: p.metadata.name, at: m?.timestamp, window: m?.window, containers: measure(p, m) };
  });
}
/** Pods de um namespace, do cluster ou, com ref.name, só os que estão por trás de um componente. */
export async function usage(ctx, ref) {
  const wait = podMetrics(ctx, ref.ns);
  if (!ref.name && (await wait).why) return { why: (await wait).why, pods: [] }; // sem medição, a lista não precisa do resto
  const [{ items, why }, pods] = await Promise.all([wait, ref.name ? relatedPods(ctx, ref).then((r) => r.pods) : listPods(ctx, ref.ns)]);
  return { why, pods: podViews(pods, items) };
}

// ---------- nós e cluster ----------
const KINDS = ['cpu', 'memory'];
const ROLE = 'node-role.kubernetes.io/', CONTROL = /^(control-?plane|master|etcd)$/;
const PRESSURE = { MemoryPressure: 'falta memória', DiskPressure: 'falta disco', PIDPressure: 'há processos demais' };
const PART = /^(kube-apiserver|kube-controller-manager|kube-scheduler|cloud-controller-manager|etcd)(-|$)/;
/** Só nos namespaces do sistema: em outro lugar, qualquer um pode dar estes nomes a um pod. */
const partOf = (p) => (!/^(kube-system|openshift-[\w-]+)$/.test(p.metadata.namespace) || /-guard-/.test(p.metadata.name) ? ''
  : (p.metadata.labels?.tier === 'control-plane' && p.metadata.labels.component) || (PART.exec(p.metadata.name)?.[1] ?? ''));
const sum = (l, f) => l.reduce((n, x) => n + (f(x) ?? 0), 0);

/** limit é o que o nó oferece aos pods (alocável), a mesma base do `kubectl top node`; pods ausente: não deu para ler. */
export function nodeView(node, metric, pods) {
  const { metadata: { name, labels = {}, creationTimestamp }, spec = {}, status: st = {} } = node, on = pods?.filter(running);
  const cond = (type) => st.conditions?.find((c) => c.type === type)?.status;
  const roles = Object.keys(labels).filter((k) => k.startsWith(ROLE) && k.length > ROLE.length).map((k) => k.slice(ROLE.length)).sort();
  const swap = quantity(metric?.usage?.swap);
  return { name, roles, control: roles.some((r) => CONTROL.test(r)), ready: cond('Ready') === 'True', cordoned: !!spec.unschedulable, pressure: Object.keys(PRESSURE).filter((t) => cond(t) === 'True').map((t) => PRESSURE[t]),
    created: creationTimestamp, version: st.nodeInfo?.kubeletVersion ?? '', type: labels['node.kubernetes.io/instance-type'] ?? '', zone: labels['topology.kubernetes.io/zone'] ?? '',
    at: metric?.timestamp, window: metric?.window, pods: on?.length, maxPods: quantity(st.allocatable?.pods), ...(swap !== undefined && { swap }),
    ...Object.fromEntries(KINDS.map((k) => [k, { used: quantity(metric?.usage?.[k]), limit: quantity(st.allocatable?.[k]), capacity: quantity(st.capacity?.[k]), request: on && sum(on, (p) => asked(p, k)), most: on && sum(on, (p) => asked(p, k, 'limits')) }])) };
}

/** Junta o cluster inteiro. nodes ou pods nulos: seu usuário não pode listar. */
export function clusterView({ nodes, nodeUse = [], pods, podUse = [] }) {
  const use = new Map(nodeUse.map((m) => [m.metadata.name, m])), on = pods && Map.groupBy(pods.filter((p) => p.spec.nodeName), (p) => p.spec.nodeName);
  const rows = (nodes ?? []).map((n) => nodeView(n, use.get(n.metadata.name), on && (on.get(n.metadata.name) ?? []))).sort((a, b) => b.control - a.control || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const total = rows.length ? Object.fromEntries(KINDS.map((k) => {
    const seen = rows.filter((r) => r[k].used !== undefined);
    return [k, { used: seen.length ? sum(seen, (r) => r[k].used) : undefined, seen: sum(seen, (r) => r[k].limit), limit: sum(rows, (r) => r[k].limit), capacity: sum(rows, (r) => r[k].capacity), request: pods ? sum(rows, (r) => r[k].request) : undefined, most: pods ? sum(rows, (r) => r[k].most) : undefined }];
  })) : null;
  const byPod = new Map(podUse.map((m) => [key(m), m])), spec = new Map((pods ?? []).map((p) => [key(p), p]));
  const used = (m, k) => (m ? sum(m.containers ?? [], (c) => quantity(c.usage?.[k])) : undefined);
  const list = (pods ? pods.filter(running) : podUse).map((o) => {
    const id = key(o), m = byPod.get(id), p = spec.get(id);
    return { ns: o.metadata.namespace, name: o.metadata.name, node: p?.spec.nodeName ?? '', ...Object.fromEntries(KINDS.map((k) => [k, { used: used(m, k), request: p && asked(p, k) }])) };
  });
  const spaces = [...Map.groupBy(list, (p) => p.ns)].map(([ns, l]) => ({ ns, pods: l.length, ...Object.fromEntries(KINDS.map((k) => [k, { used: l.some((p) => p[k].used !== undefined) ? sum(l, (p) => p[k].used) : undefined, request: pods ? sum(l, (p) => p[k].request) : undefined }])) })).sort((a, b) => a.ns.localeCompare(b.ns));
  const top = Object.fromEntries(KINDS.map((k) => [k, list.filter((p) => p[k].used !== undefined).sort((a, b) => b[k].used - a[k].used).slice(0, 20)]));
  const parts = (pods ?? []).filter((p) => running(p) && partOf(p)).map((p) => {
    const st = p.status?.containerStatuses ?? [], m = byPod.get(key(p));
    return { part: partOf(p), ns: p.metadata.namespace, name: p.metadata.name, node: p.spec.nodeName ?? '', ready: st.length > 0 && st.every((c) => c.ready), restarts: sum(st, (c) => c.restartCount), ...Object.fromEntries(KINDS.map((k) => [k, { used: used(m, k) }])) };
  }).sort((a, b) => a.part.localeCompare(b.part) || a.node.localeCompare(b.node, undefined, { numeric: true }));
  return { nodes: rows, total, spaces, top, parts, at: nodeUse[0]?.timestamp ?? podUse[0]?.timestamp, window: nodeUse[0]?.window ?? podUse[0]?.window };
}

/** Uma lista que falha não derruba o resto: vira um aviso. */
const denied = (what) => (e) => ({ no: e.status === 403 ? `Seu usuário não pode listar ${what}.` : `Não consegui listar ${what}. ${e.message}`, e });
export async function cluster(ctx) {
  const [nodes, pods, nodeUse, podUse] = await Promise.all([
    getJSON(ctx, apiPath({ gv: 'v1', resource: 'nodes' })).then((r) => r.items ?? []).catch(denied('os nós, então a capacidade e o total do cluster não aparecem')),
    listPods(ctx, '').catch(denied('os pods de todos os namespaces, então o que eles pedem e os componentes do control plane não aparecem')),
    metrics(ctx, { resource: 'nodes' }), podMetrics(ctx, ''),
  ]);
  if (nodes.no && pods.no && nodeUse.why && podUse.why && nodes.e.status !== 403) throw nodes.e; // nada respondeu
  const why = nodeUse.why || podUse.why, notes = [nodes.no, pods.no, why && `Sem medição de CPU e memória${nodeUse.why && podUse.why ? '' : nodeUse.why ? ' dos nós' : ' dos pods'}: ${why}`,
    pods.more && 'O cluster tem mais de 5.000 pods. O que eles pedem está somado só em parte.'].filter(Boolean);
  const view = clusterView({ nodes: nodes.no ? null : nodes, nodeUse: nodeUse.items, pods: pods.no ? null : pods, podUse: podUse.items });
  const blind = view.nodes.filter((n) => n.ready && n.cpu.used === undefined).length;
  if (blind && !nodeUse.why) notes.push(`${blind === 1 ? '1 nó está' : `${blind} nós estão`} sem medição e fora da soma do uso.`);
  return { ...view, notes, known: { nodes: !nodes.no, pods: !pods.no } };
}
/** Só uso e capacidade de cada nó, para a lista de nós. */
export async function nodes(ctx) {
  const { items, why } = await metrics(ctx, { resource: 'nodes' });
  return { why, nodes: why ? [] : clusterView({ nodes: (await getJSON(ctx, apiPath({ gv: 'v1', resource: 'nodes' }))).items ?? [], nodeUse: items }).nodes };
}
export async function node(ctx, name) {
  const [n, m, use, pods] = await Promise.all([getJSON(ctx, apiPath({ gv: 'v1', resource: 'nodes', name })), metrics(ctx, { resource: 'nodes', name }), podMetrics(ctx, ''),
    listPods(ctx, '', { fieldSelector: `spec.nodeName=${name}` }).catch(denied('os pods de todos os namespaces, então o que roda neste nó não aparece'))]);
  return { why: m.why || use.why, note: pods.no, node: nodeView(n, m.items[0], pods.no ? undefined : pods), pods: pods.no ? [] : podViews(pods, use.items) };
}

// Coleta para a tela Incidentes: lê os recursos em paralelo, só com GET, e passa às regras de diagnóstico.
import { apiPath, getJSON, open } from './cluster.mjs';
import { eventView } from './events.mjs';
import { diagnose, readLog, refKey } from './diagnose.mjs';
import { changes, suspects, timeline } from './timeline.mjs';
import { podMetrics } from './usage.mjs';

// De ConfigMaps e Secrets vêm só os metadados: o cluster nem envia os valores.
const META = 'application/json;as=PartialObjectMetadataList;v=v1;g=meta.k8s.io';
const PAGE = 1000, PAGES = 5, MAX_LOGS = 10, LOG_BYTES = 512_000;
const SOURCES = [
  ['pods', 'v1', 'pods'], ['events', 'v1', 'eventos'], ['services', 'v1', 'Services'], ['persistentvolumeclaims', 'v1', 'volumes'],
  ['deployments', 'apps/v1', 'Deployments'], ['replicasets', 'apps/v1', 'versões dos Deployments'], ['statefulsets', 'apps/v1', 'StatefulSets'], ['daemonsets', 'apps/v1', 'DaemonSets'], ['controllerrevisions', 'apps/v1', 'versões de StatefulSets e DaemonSets'],
  ['jobs', 'batch/v1', 'Jobs'], ['horizontalpodautoscalers', 'autoscaling/v2', 'HPAs'], ['nodes', 'v1', 'nós', { cluster: true }], ['configmaps', 'v1', 'mudanças em ConfigMaps', { accept: META }], ['secrets', 'v1', 'mudanças em Secrets', { accept: META }],
];

async function listAll(ctx, { gv, resource, ns, accept }) {
  const items = [];
  let next;
  for (let page = 0; page < PAGES; page++) {
    const r = await getJSON(ctx, apiPath({ gv, resource, ns }, { limit: PAGE, continue: next }), { accept });
    items.push(...(r.items ?? []));
    next = r.metadata?.continue;
    if (!next) break;
  }
  return { items, more: !!next };
}

// O log de um container que já caiu não muda: guardar evita buscá-lo de novo a cada atualização.
const logCache = new Map();
async function crashLog(ctx, ns, p, status) {
  const pod = p.pod, previous = !p.running && !p.current, key = [ctx.id, ctx.server, ns, pod, p.container, status?.restartCount, previous].join('|');
  const about = { pod, container: p.container, previous };
  if (logCache.has(key)) return { ...about, ...logCache.get(key) };
  try {
    const res = await open(ctx, apiPath({ gv: 'v1', resource: 'pods', ns, name: pod, sub: 'log' }, { container: p.container, previous, tailLines: 60 }), { accept: '*/*', timeout: 8000 });
    const timer = setTimeout(() => res.destroy(new Error('demorou demais')), 8000), chunks = [];
    let size = 0;
    try { for await (const c of res) { chunks.push(c); size += c.length; if (size > LOG_BYTES) break; } } finally { clearTimeout(timer); }
    const found = readLog(Buffer.concat(chunks).toString('utf8'));
    if (!p.running) { logCache.set(key, found); if (logCache.size > 200) logCache.delete(logCache.keys().next().value); }
    return { ...about, ...found };
  } catch (e) { return { ...about, lines: [], missing: /not found/i.test(e.message) ? 'O nó já não tem o log do container que caiu.' : `Não consegui ler o log: ${e.message}` }; }
}

export async function incidents(ctx, ns) {
  const now = Date.now(), snap = {}, notes = [], metrics = podMetrics(ctx, ns);
  const got = await Promise.allSettled(SOURCES.map(([resource, gv, , o = {}]) => listAll(ctx, { gv, resource, ns: o.cluster ? '' : ns, accept: o.accept })));
  if (got[0].status === 'rejected') throw got[0].reason; // sem os pods não há diagnóstico
  const denied = [], failed = [], partial = [];
  got.forEach((r, i) => {
    const [resource, , label] = SOURCES[i];
    if (r.status === 'fulfilled') { snap[resource] = r.value.items; if (r.value.more) partial.push(label); } else (r.reason.status === 403 ? denied : failed).push(label);
  });
  if (denied.length) notes.push(`Seu usuário não pode ler: ${denied.join(', ')}. Problemas nesses itens não aparecem aqui.`);
  if (failed.length) notes.push(`Não consegui ler agora: ${failed.join(', ')}.`);
  if (partial.length) notes.push(`Há itens demais; li só os primeiros ${(PAGE * PAGES).toLocaleString('pt-BR')} de: ${partial.join(', ')}. Escolha um namespace para ver tudo.`);
  snap.events = snap.events?.map(eventView);
  if (ns && snap.nodes) { // em um namespace, só interessam os nós em que ele roda
    const used = new Set(snap.pods.map((p) => p.spec.nodeName));
    snap.nodes = snap.nodes.filter((n) => used.has(n.metadata.name));
  }

  const { items: usage, why } = await metrics;
  snap.usage = usage;
  const { problems, idle } = diagnose(snap, now), known = changes(snap), pods = new Map(snap.pods.map((p) => [`${p.metadata.namespace}/${p.metadata.name}`, p]));
  await Promise.all(problems.filter((p) => p.log).slice(0, MAX_LOGS).map(async (p) => {
    const st = pods.get(`${p.target.ns}/${p.pod}`)?.status, status = [...(st?.containerStatuses ?? []), ...(st?.initContainerStatuses ?? [])].find((s) => s.name === p.container);
    p.excerpt = await crashLog(ctx, p.target.ns, p, status);
    if (p.excerpt.hint) { p.cause += ` O log sugere que ${p.excerpt.hint}.`; p.next = [p.excerpt.next, ...p.next.filter((n) => !/^Leia o fim do log/.test(n))]; }
  }));
  for (const p of problems) {
    p.suspects = p.quiet ? [] : suspects(p, known.all);
    const d = p.target.kind === 'Deployment' && !p.lastOnly && !p.ok && p.suspects.find((s) => s.rollback);
    if (d && Date.parse(p.since) - Date.parse(d.at) < 30 * 60_000) p.next.push(`Para restaurar rápido, volte à versão anterior: kubectl rollout undo deployment/${p.target.name} -n ${p.target.ns}. Se o deploy vem do Git, como no Argo CD, reverta lá.`);
  }
  const line = timeline(snap, problems, now, known);
  if (line.cut) notes.push('Há acontecimentos demais: a linha do tempo mostra só mudanças e falhas.');
  return { at: new Date(now).toISOString(), notes, checked: { pods: snap.pods.length, services: snap.services?.length ?? 0, usage: why }, idle,
    problems: problems.map(({ refs, log, running, current, ok, quiet, pod, ...p }) => ({ ...p, log: !!log, pod, keys: [refKey(p.target), ...refs], traced: !quiet && !!p.since && ['Deployment', 'StatefulSet', 'DaemonSet'].includes(p.target.kind) && !!(p.target.kind === 'Deployment' ? snap.replicasets : snap.controllerrevisions) })),
    timeline: line.items };
}

// Coleta para as análises pedidas à IA: um componente, um namespace ou o cluster, só com GET.
// Devolve partes em texto, que a pessoa escolhe, confere e edita antes de enviar.
import { hideFields, namesSecret, overview, time } from '../public/brief.js';
import { TEXT, advice, against, measure, nodeAdvice, percent, share, total } from '../public/usage.js';
import { toYAML } from '../public/yaml.js';
import { changesText, failingText, jobsText, networkFindings, nodesText, trouble, unusedText, volumesText } from './checks.mjs';
import { apiPath, getJSON } from './cluster.mjs';
import { relatedEvents } from './events.mjs';
import { incidents, listAll } from './incidents.mjs';
import { lane } from './lanes.mjs';
import { relatedPods, tailLog } from './logs.mjs';
import { SYSTEM, hpaLine, managedBy, ownerOf, sizingText } from './sizing.mjs';
import { cluster, node, podMetrics } from './usage.mjs';
import { LAST, isSecret, mask } from './write.mjs';

const MANIFEST = 30_000, PART = 24_000, WORKLOADS = 60, LINES = 60, LOG_PODS = 3, LOG_LINES = 1500, APPS = 12, APP_LINES = 1000;
const WITH_PODS = new Set(['pods', 'deployments', 'statefulsets', 'daemonsets', 'replicasets', 'replicationcontrollers', 'jobs', 'cronjobs', 'services']);
const CORE = /^(v1|apps\/v\w+|batch\/v\w+)$/;
const many = (n, one, more) => `${n} ${n === 1 ? one : more}`;
const flat = (s, max = 400) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max)}…` : t; };
const id = (o) => `${o.metadata.namespace ? `${o.metadata.namespace}/` : ''}${o.metadata.name}`;

/** Corta em uma quebra de linha e avisa: a IA não pode tratar o que faltou como ausente. */
export function cap(text, max = PART) {
  if (text.length <= max) return text;
  const at = text.lastIndexOf('\n', max), end = at > max / 2 ? at : max;
  return `${text.slice(0, end)}\n(cortado aqui: faltam ${(text.length - end).toLocaleString('pt-BR')} caracteres)`;
}
const some = (lines, max, what) => (lines.length > max ? [...lines.slice(0, max), `(mais ${lines.length - max} ${what} não incluídos)`] : lines);

/** Só o que ajuda a analisar: sai o que o cluster anota para si e o que repete valores. */
export function tidy(obj) {
  const { managedFields, uid, resourceVersion, generation, selfLink, annotations = {}, ownerReferences, ...metadata } = obj.metadata ?? {};
  const notes = Object.entries(annotations).filter(([k]) => k !== LAST && !/checksum|hash/i.test(k));
  const status = obj.status && { ...obj.status, ...Object.fromEntries(['containerStatuses', 'initContainerStatuses'].filter((k) => obj.status[k]).map((k) => [k, obj.status[k].map(({ containerID, imageID, ...c }) => c)])) };
  return hideFields({ ...obj, metadata: { ...metadata, ...(notes.length && { annotations: Object.fromEntries(notes) }), ...(ownerReferences && { ownerReferences: ownerReferences.map(({ kind, name }) => ({ kind, name })) }) }, ...(status && { status }) });
}

// ---------- quem combina com quem ----------
export function matches(selector, labels = {}) {
  const has = (k) => Object.hasOwn(labels, k), OPS = { In: (e) => e.values.includes(labels[e.key]), NotIn: (e) => !e.values.includes(labels[e.key]), Exists: (e) => has(e.key), DoesNotExist: (e) => !has(e.key) };
  return Object.entries(selector?.matchLabels ?? {}).every(([k, v]) => labels[k] === v) && (selector?.matchExpressions ?? []).every((e) => OPS[e.operator]?.(e));
}
const chosen = (svc, labels) => { const s = Object.entries(svc.spec?.selector ?? {}); return s.length > 0 && s.every(([k, v]) => labels?.[k] === v); };
const podSpec = (o) => o.spec?.jobTemplate?.spec?.template?.spec ?? o.spec?.template?.spec ?? (o.spec?.containers ? o.spec : undefined);
const podLabels = (o) => (o.spec?.jobTemplate?.spec?.template ?? o.spec?.template)?.metadata?.labels ?? (o.spec?.containers ? o.metadata.labels : undefined);
const backends = (ing) => [ing.spec?.defaultBackend, ...(ing.spec?.rules ?? []).flatMap((r) => (r.http?.paths ?? []).map((p) => p.backend))].map((b) => b?.service?.name).filter(Boolean);
const forAccount = (b, ns, name) => (b.subjects ?? []).some((s) => (s.kind === 'ServiceAccount' ? (s.namespace ?? b.metadata.namespace) === ns && (!name || s.name === name) : s.kind === 'Group' && ['system:serviceaccounts', `system:serviceaccounts:${ns}`].includes(s.name)));

// ---------- leitura ----------
const WHY = { 403: 'seu usuário não tem permissão', 404: 'este cluster não tem' };
/** Lê uma lista e guarda em `notes` o que não deu: sem isso, "não encontrei" e "não pude ler" seriam iguais. */
function reader(ctx, notes) {
  return async (label, gv, resource, ns = '') => {
    try {
      const r = await listAll(ctx, { gv, resource, ns });
      if (r.more) notes.push(`${label}: li só os primeiros ${r.items.length.toLocaleString('pt-BR')}.`);
      return r.items;
    } catch (e) { notes.push(`${label}: ${(WHY[e.status] ?? flat(e.message, 160)).replace(/\.$/, '')}.`); return null; }
  };
}
/** Uma parte que falha não derruba as outras. */
async function gather(notes, wanted) {
  const got = await Promise.all(wanted.filter(Boolean).map(async ([key, title, make]) => {
    try { return { id: key, title, text: (await make()) ?? '' }; } catch (e) { notes.push(`${title}: ${flat(e.message, 200)}`); return { text: '' }; }
  }));
  return got.filter((p) => p.text.trim()).map((p) => ({ ...p, text: p.text.trimEnd() }));
}

// ---------- textos ----------
const block = (kind, o, body = o.spec) => `${kind} ${id(o)}:\n${toYAML(hideFields(body ?? {}))}`;
function useLine(label, containers) {
  const one = (kind, word) => { const t = total(containers, kind), limit = containers.reduce((n, c) => n + (c[kind].limit ?? 0), 0); return `${word}: usa ${t.used === undefined ? 'sem medição' : TEXT[kind](t.used)}, pede ${t.request ? TEXT[kind](t.request) : 'nada'}, limite ${limit ? TEXT[kind](limit) : 'nenhum'}${t.top === undefined ? '' : `, container mais cheio em ${percent(t.top)}`}`; };
  return `${label} · ${one('cpu', 'CPU')} · ${one('memory', 'memória')}`;
}
const NOW = 'Medição de agora, sem histórico: um pico não aparece aqui.';
const tips = (l) => (l.length ? ['', 'O que a ferramenta já notou:', ...l.map((a) => `- ${a.text}`)] : []);

function podLine(p) {
  const st = p.status?.containerStatuses ?? [], last = st.map((c) => c.lastState?.terminated).filter(Boolean).sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)))[0];
  const waiting = st.map((c) => c.state?.waiting?.reason).filter(Boolean), no = (p.status?.conditions ?? []).find((c) => c.type === 'PodScheduled' && c.status === 'False');
  return [`${p.metadata.name}: ${waiting[0] ?? p.status?.reason ?? p.status?.phase ?? '?'}`, `${st.filter((c) => c.ready).length} de ${p.spec.containers.length} prontos`, many(st.reduce((n, c) => n + (c.restartCount ?? 0), 0), 'reinício', 'reinícios'),
    last && `última queda ${last.finishedAt ? time(last.finishedAt) : ''} (${last.reason ?? 'sem motivo'}, código ${last.exitCode})`, p.spec.nodeName && `nó ${p.spec.nodeName}`, `criado ${time(p.metadata.creationTimestamp)}`, no && flat(no.message)].filter(Boolean).join(' · ');
}
function eventLines(evs) {
  const sorted = [...evs.filter((e) => e.type === 'Warning'), ...evs.filter((e) => e.type !== 'Warning')];
  return some(sorted.map((e) => `${time(e.last)} ${e.type === 'Warning' ? 'AVISO' : 'normal'} ${e.reason ?? ''} | ${e.kind}/${e.name} | ${flat(e.message)}${e.count > 1 ? ` (${e.count} vezes)` : ''}`), 40, 'eventos').join('\n');
}

const LOUD = /error|\berro\b|exception|fatal|panic|critical|\bfail|falh|warn|timed? ?out|refused|denied|unauthorized|forbidden|killed|traceback|"level":\s*"?[45]0\b|"\s5\d\d\b|\bstatus\S{0,3}[=:]\s?"?5\d\d\b/i;
/** O fim do log e, do resto, as mensagens de erro que se repetem, contadas uma vez só. */
export function pickLog(text, tail = 60, kinds = 25) {
  // Cada linha é cortada antes das buscas: uma linha enorme travaria o painel.
  // eslint-disable-next-line no-control-regex
  const lines = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n/).map((l) => l.slice(0, 2000)).filter((l) => l.trim()), seen = new Map();
  for (const l of lines) {
    if (!LOUD.test(l)) continue;
    const shape = l.replace(/[0-9a-f]{8,}|\d+/gi, '#').slice(0, 200), hit = seen.get(shape);
    if (hit) hit.n++; else seen.set(shape, { n: 1, l });
  }
  const again = [...seen.values()].filter((s) => s.n > 1 || lines.indexOf(s.l) < lines.length - tail).sort((a, b) => b.n - a.n).slice(0, kinds);
  return { read: lines.length, again: again.map(({ n, l }) => ({ n, line: flat(l) })), last: lines.slice(-tail).map((l) => (l.length > 500 ? `${l.slice(0, 500)}…` : l)) };
}
async function logText(ctx, ns, pods) {
  const rank = pods.map((p) => { const st = p.status?.containerStatuses ?? []; return { p, st, bad: !st.length || st.some((c) => !c.ready), n: st.reduce((s, c) => s + (c.restartCount ?? 0), 0) }; })
    .sort((a, b) => b.bad - a.bad || b.n - a.n || String(b.p.metadata.creationTimestamp).localeCompare(String(a.p.metadata.creationTimestamp)));
  const from = rank.slice(0, LOG_PODS).flatMap(({ p, st }) => p.spec.containers.slice(0, 3).map((c) => ({ pod: p.metadata.name, container: c.name, st: st.find((s) => s.name === c.name) }))).slice(0, 6);
  const texts = await Promise.all(from.map(async ({ pod, container, st }) => {
    const previous = !st?.state?.running && !st?.state?.terminated && !!st?.lastState?.terminated, title = `Log de ${pod}, container ${container}${previous ? ', da última queda' : ''}`;
    if (!st?.state?.running && !st?.state?.terminated && !previous) return `${title}: o container ainda não começou.`;
    try {
      const { read, again, last } = pickLog(await tailLog(ctx, { ns, pod, container, previous, lines: LOG_LINES }));
      if (!read) return `${title}: vazio.`;
      return [`${title} (li ${many(read, 'linha', 'linhas')}):`, ...(again.length ? ['Erros e avisos, com quantas vezes cada um aparece:', ...again.map((a) => `${a.n}x | ${a.line}`), 'Fim do log:'] : []), ...last.map((l) => `| ${l}`)].join('\n');
    } catch (e) { return `${title}: ${/not found/i.test(e.message) ? 'o nó já não tem o log.' : `não consegui ler. ${flat(e.message, 200)}`}`; }
  }));
  const each = Math.floor(PART / Math.max(1, texts.length));
  return [pods.length > LOG_PODS && `Estes são ${LOG_PODS} dos ${pods.length} pods, os com mais problema ou mais novos.`, ...texts.map((t) => cap(t, each))].filter(Boolean).join('\n\n');
}

// Containers que acompanham a aplicação: o log que interessa é o dela.
const SIDECAR = /^(istio-|linkerd-|envoy|vault-agent|cloud-?sql-proxy|cloudsql-proxy|fluent|filebeat|promtail|otel|datadog|dapr|oauth2?-proxy|nginx-exporter)/;
/** Log de várias aplicações, uma réplica de cada: primeiro as que têm problema, depois as que mais usam CPU. items: as medições. */
async function appLogs(ctx, ns, pods, items) {
  const now = Date.now(), use = new Map(items.map((m) => [`${m.metadata.namespace}/${m.metadata.name}`, m])), apps = new Map();
  for (const p of pods) {
    const st = p.status?.containerStatuses ?? [];
    if (p.status?.phase === 'Succeeded' || !st.length || (!ns && SYSTEM.test(p.metadata.namespace))) continue;
    const own = ownerOf(p), key = `${p.metadata.namespace} | ${own.kind} ${own.name}`, bad = trouble(p, now), cpu = total(measure(p, use.get(`${p.metadata.namespace}/${p.metadata.name}`)), 'cpu').used ?? 0, app = apps.get(key) ?? { key, cpu: 0, pod: null, bad: null };
    app.cpu += cpu;
    if (!app.pod || (bad && !app.bad) || (!!bad === !!app.bad && cpu > app.top)) Object.assign(app, { pod: p, bad, top: cpu });
    apps.set(key, app);
  }
  const all = [...apps.values()].sort((a, b) => !!b.bad - !!a.bad || b.cpu - a.cpu), quiet = [], none = [], found = [];
  await Promise.all(all.slice(0, APPS).map(async ({ key, pod, bad }, i) => {
    const st = pod.status.containerStatuses, c = st.find((x) => x.name === bad?.container) ?? st.find((x) => x.name === pod.metadata.annotations?.['kubectl.kubernetes.io/default-container']) ?? st.find((x) => !SIDECAR.test(x.name)) ?? st[0];
    const previous = !c.state?.running && !c.state?.terminated && !!c.lastState?.terminated;
    if (!c.state?.running && !c.state?.terminated && !previous) { none.push(`${key} (o container não começou)`); return; }
    try {
      const { read, again, last } = pickLog(await lane(`${ctx.id}|log`, () => tailLog(ctx, { ns: pod.metadata.namespace, pod: pod.metadata.name, container: c.name, previous, lines: APP_LINES })), bad ? 15 : 0, 8);
      if (!read) none.push(`${key} (log vazio)`); else if (!again.length && !bad) quiet.push(key);
      else found.push([i, [`## ${key} | container ${c.name} | pod ${pod.metadata.name}${previous ? ', log da última queda' : ''}`, `${many(read, 'linha lida', 'linhas lidas')}. ${again.length ? 'Erros e avisos, com quantas vezes cada um aparece:' : 'Nenhum erro antes do fim do log.'}`, ...again.map((a) => `${a.n}x | ${a.line}`), ...(bad ? ['Fim do log:', ...last.map((l) => `| ${flat(l, 300)}`)] : [])].join('\n')]);
    } catch (e) { none.push(`${key} (${/not found/i.test(e.message) ? 'o nó já não tem o log' : flat(e.message, 120)})`); }
  }));
  const each = Math.floor((2 * PART) / Math.max(8, found.length)), left = all.length - APPS;
  return [`Li o log de ${Math.min(APPS, all.length)} das ${all.length} aplicações, uma réplica de cada, até ${APP_LINES.toLocaleString('pt-BR')} linhas. Primeiro vão as que estão com problema ou caíram nas últimas 24 h, depois as que mais usam CPU.${left > 0 ? ` As outras ${left} não foram lidas: não conclua que estão sem erro.` : ''}`,
    ...found.sort((a, b) => a[0] - b[0]).map(([, t]) => `\n${cap(t, each)}`), ...(quiet.length ? ['', `Sem nenhuma linha com cara de erro no que li: ${quiet.join('; ')}.`] : []), ...(none.length ? ['', `Sem log para ler: ${none.join('; ')}.`] : [])].join('\n');
}

async function rolesText(ctx, notes, ns, account) {
  const read = reader(ctx, notes), RBAC = 'rbac.authorization.k8s.io/v1';
  const [here, wide] = await Promise.all([read('RoleBindings', RBAC, 'rolebindings', ns), read('ClusterRoleBindings', RBAC, 'clusterrolebindings')]);
  if (!here && !wide) return '';
  const mine = [...(here ?? []), ...(wide ?? [])].filter((b) => forAccount(b, ns, account)), roles = new Map(mine.map((b) => [`${b.roleRef.kind} ${b.roleRef.name}`, b.roleRef]));
  const rules = await Promise.all([...roles].slice(0, 8).map(async ([label, r]) => {
    const role = await getJSON(ctx, apiPath({ gv: RBAC, resource: r.kind === 'Role' ? 'roles' : 'clusterroles', ns: r.kind === 'Role' ? ns : '', name: r.name })).catch((e) => ({ no: WHY[e.status] ?? flat(e.message, 100) }));
    return [`${label} permite:`, ...(role.no ? [`- não consegui ler: ${role.no}`] : some((role.rules ?? []).map((x) => `- ${x.verbs.join(', ')} em ${(x.resources ?? x.nonResourceURLs ?? []).join(', ')}${x.apiGroups?.some(Boolean) ? ` (${x.apiGroups.map((g) => g || 'core').join(', ')})` : ''}${x.resourceNames ? `, só ${x.resourceNames.join(', ')}` : ''}`), 30, 'regras'))];
  }));
  return [`ServiceAccount usada: ${ns}/${account}.`, ...(mine.length ? mine.map((b) => `${b.metadata.namespace ? 'RoleBinding' : 'ClusterRoleBinding'} ${id(b)} dá a ela o ${b.roleRef.kind} ${b.roleRef.name}.`) : ['Nenhum RoleBinding nem ClusterRoleBinding dá permissão a ela.']), ...rules.flat()].join('\n');
}

// ---------- componente ----------
async function around(ctx, notes, ref, obj, pods) {
  const read = reader(ctx, notes), { ns } = ref, labels = podLabels(obj) ?? pods[0]?.metadata.labels, tops = [{ kind: obj.kind, name: ref.name }, ...pods.map(ownerOf)]; // de um Service ou ReplicaSet, quem escala é o dono dos pods
  const [services, ingresses, hpas, pdbs, policies] = await Promise.all([read('Services', 'v1', 'services', ns), read('Ingress', 'networking.k8s.io/v1', 'ingresses', ns), read('HorizontalPodAutoscalers', 'autoscaling/v2', 'horizontalpodautoscalers', ns), read('PodDisruptionBudgets', 'policy/v1', 'poddisruptionbudgets', ns), read('NetworkPolicies', 'networking.k8s.io/v1', 'networkpolicies', ns)]);
  const mine = ref.resource === 'services' ? [obj] : services?.filter((s) => chosen(s, labels)) ?? [], names = new Set(mine.map((s) => s.metadata.name));
  const show = (list, kind, keep, none) => list && ((l) => (l.length ? some(l.map((o) => block(kind, o)), 6, `do tipo ${kind}`) : [none]))(list.filter(keep));
  return [ref.resource === 'pods' && tops[1].kind !== 'Pod' && `Dono do pod: ${tops[1].kind} ${tops[1].name}.`,
    ...(ref.resource === 'services' ? [] : show(services, 'Service', (s) => chosen(s, labels), 'Nenhum Service aponta para estes pods.') ?? []),
    ...show(ingresses, 'Ingress', (i) => backends(i).some((n) => names.has(n)), 'Nenhum Ingress leva até aqui.') ?? [],
    ...show(hpas, 'HorizontalPodAutoscaler', (x) => tops.some((t) => x.spec.scaleTargetRef?.kind === t.kind && x.spec.scaleTargetRef.name === t.name), 'Nenhum HorizontalPodAutoscaler controla as réplicas.') ?? [],
    ...show(pdbs, 'PodDisruptionBudget', (x) => labels && matches(x.spec.selector, labels), 'Nenhum PodDisruptionBudget protege estes pods.') ?? [],
    ...show(policies, 'NetworkPolicy', (x) => labels && matches(x.spec.podSelector, labels), 'Nenhuma NetworkPolicy se aplica a estes pods.') ?? []].filter(Boolean).join('\n');
}
async function component(ctx, ref) {
  let measured = true;
  const notes = [], live = CORE.test(ref.gv) && WITH_PODS.has(ref.resource), isNode = ref.gv === 'v1' && ref.resource === 'nodes';
  const found = live ? await relatedPods(ctx, ref) : { obj: await getJSON(ctx, apiPath(ref)), pods: [], owners: [] }, { obj, pods } = found;
  if (isSecret(ref)) mask(obj);
  const spec = podSpec(obj) ?? (ref.resource === 'services' ? undefined : pods[0]?.spec), workload = live && !!(podLabels(obj) ?? pods[0]?.metadata.labels);
  const parts = await gather(notes, [
    ['manifesto', 'Manifesto', () => cap(toYAML(tidy(obj)), MANIFEST)],
    workload && ['ligados', 'Rede, escala e proteção em volta', () => around(ctx, notes, ref, obj, pods).then((t) => cap(t))],
    live && spec && ['acesso', 'Permissões na API do cluster', () => rolesText(ctx, notes, ref.ns, spec.serviceAccountName ?? 'default').then((t) => cap(t))],
    live && ref.resource !== 'pods' && ['pods', 'Pods', () => (pods.length ? some(pods.map(podLine), LINES, 'pods').join('\n') : 'Nenhum pod.')],
    ['eventos', 'Eventos', async () => eventLines(await relatedEvents(ctx, ref, found)) || 'Nenhum evento recente. O cluster costuma guardar só a última hora.'],
    live && pods.length > 0 && ['consumo', 'Consumo de CPU e memória', async () => {
      const { items, why } = await podMetrics(ctx, ref.ns);
      if (why) { measured = false; notes.push(`Consumo: ${why}`); return ''; }
      const by = new Map(items.map((m) => [m.metadata.name, m])), views = pods.filter((p) => !['Succeeded', 'Failed'].includes(p.status?.phase)).map((p) => ({ name: p.metadata.name, containers: measure(p, by.get(p.metadata.name)) }));
      return [NOW, ...some(views.flatMap((v) => v.containers.map((c) => `${v.name}, container ${c.name} · CPU ${against('cpu', c.cpu)}, pede ${c.cpu.request ? TEXT.cpu(c.cpu.request) : 'nada'} · memória ${against('memory', c.memory)}, pede ${c.memory.request ? TEXT.memory(c.memory.request) : 'nada'}`)), LINES, 'containers'), ...tips(advice(views))].join('\n');
    }],
    isNode && ['consumo', 'Consumo de CPU e memória', async () => { const r = await node(ctx, ref.name); if (r.why) measured = false, notes.push(`Consumo: ${r.why}`); return [NOW, nodeLine(r.node), ...some(r.pods.map((p) => useLine(`${p.ns}/${p.name}`, p.containers)), LINES, 'pods'), ...tips(nodeAdvice([r.node]))].join('\n'); }],
    live && pods.length > 0 && ['log', 'Log', () => logText(ctx, ref.ns, pods)],
  ]);
  return { at: new Date().toISOString(), notes, parts, measured };
}

// ---------- namespace ou cluster ----------
const SPECS = [['Deployment', 'deployments', 'apps/v1'], ['StatefulSet', 'statefulsets', 'apps/v1'], ['DaemonSet', 'daemonsets', 'apps/v1'], ['CronJob', 'cronjobs', 'batch/v1']];
const PROBES = [['readinessProbe', 'readiness'], ['livenessProbe', 'liveness'], ['startupProbe', 'startup']];
function containerLine(c, pod) {
  const r = c.resources ?? {}, sc = c.securityContext ?? {}, of = (w) => (r[w]?.cpu || r[w]?.memory ? `${w} CPU ${r[w].cpu ?? 'não tem'} e memória ${r[w].memory ?? 'não tem'}` : `sem ${w}`), probes = PROBES.filter(([k]) => c[k]).map(([, n]) => n);
  const bare = (c.env ?? []).filter((e) => e.value && namesSecret(e.name)).map((e) => e.name), caps = sc.capabilities ?? {};
  const guard = Object.entries({ runAsNonRoot: sc.runAsNonRoot ?? pod.securityContext?.runAsNonRoot, runAsUser: sc.runAsUser ?? pod.securityContext?.runAsUser, allowPrivilegeEscalation: sc.allowPrivilegeEscalation, readOnlyRootFilesystem: sc.readOnlyRootFilesystem }), unset = guard.filter(([, v]) => v === undefined).map(([k]) => k);
  return [`  container ${c.name}: ${c.image}`, of('requests'), of('limits'), probes.length ? `probes ${probes.join(', ')}` : 'sem probes', ...guard.filter(([, v]) => v !== undefined).map(([k, v]) => `${k} ${v}`), unset.length && `não definidos: ${unset.join(', ')}`,
    sc.privileged && 'PRIVILEGIADO', caps.add?.length && `capabilities a mais: ${caps.add.join(', ')}`, caps.drop?.length && `capabilities retiradas: ${caps.drop.join(', ')}`,
    bare.length && `credencial escrita direto no manifesto: ${bare.join(', ')}`].filter(Boolean).join(' · ');
}
/** Uma ficha por workload: bem menor que o manifesto e com o que as análises comparam. */
export function workloadText(kind, o, { hpas, pdbs } = {}) {
  const pod = podSpec(o) ?? {}, s = o.spec ?? {}, st = o.status ?? {}, labels = podLabels(o), hpa = hpas?.find((x) => x.metadata.namespace === o.metadata.namespace && x.spec.scaleTargetRef?.kind === kind && x.spec.scaleTargetRef.name === o.metadata.name), pdb = pdbs?.find((x) => x.metadata.namespace === o.metadata.namespace && labels && matches(x.spec.selector, labels));
  const spread = [pod.topologySpreadConstraints?.length && 'topologySpreadConstraints', pod.affinity?.podAntiAffinity && 'podAntiAffinity'].filter(Boolean), host = [pod.hostNetwork && 'hostNetwork', pod.hostPID && 'hostPID', pod.hostIPC && 'hostIPC', ...(pod.volumes ?? []).filter((v) => v.hostPath).map((v) => `hostPath ${v.hostPath.path}`)].filter(Boolean);
  const size = kind === 'CronJob' ? `agenda ${s.schedule}${s.suspend ? ', suspenso' : ''}, concorrência ${s.concurrencyPolicy ?? 'Allow'}` : kind === 'DaemonSet' ? `${st.numberReady ?? 0} de ${st.desiredNumberScheduled ?? 0} prontos` : `${st.readyReplicas ?? 0} de ${s.replicas ?? 1} prontos`;
  return [`${kind} ${id(o)}: ${size}`, ...(kind === 'CronJob' ? [] : [`  troca de versão ${s.strategy?.type ?? s.updateStrategy?.type ?? 'padrão'}${kind === 'DaemonSet' ? '' : ` · HPA ${!hpas ? 'não pude ler' : hpa ? `de ${hpa.spec.minReplicas ?? 1} a ${hpa.spec.maxReplicas}` : 'nenhum'} · PDB ${!pdbs ? 'não pude ler' : pdb ? pdb.metadata.name : 'nenhum'} · espalha os pods: ${spread.join(', ') || 'não'}`}`]),
    `  ServiceAccount ${pod.serviceAccountName ?? 'default'}, ${pod.automountServiceAccountToken === false ? 'sem o token dela montado' : 'com o token dela montado, a não ser que ela mesma desligue isso'}${host.length ? ` · acesso ao nó: ${host.join(', ')}` : ''}`,
    ...(pod.initContainers ?? []).map((c) => containerLine(c, pod).replace('  container', '  init container')), ...(pod.containers ?? []).map((c) => containerLine(c, pod))].join('\n');
}
const nodeLine = (n) => { const of = (k, word) => `${word} ${against(k, n[k])}${n[k].request === undefined ? '' : `, reservado ${TEXT[k](n[k].request)}`}`; return `${n.name}${n.roles.length ? ` (${n.roles.join(', ')})` : ''}: ${n.ready ? 'pronto' : 'FORA DO AR'}${n.cordoned ? ', não recebe pods novos' : ''}${n.pressure.length ? `, ${n.pressure.join(', ')}` : ''} · ${of('cpu', 'CPU')} · ${of('memory', 'memória')}${n.pods === undefined ? '' : ` · ${n.pods}${n.maxPods ? ` de ${n.maxPods}` : ''} pods`} · ${n.version}`; };

async function area(from, ns, logs) {
  const ctx = { ...from, seen: new Map() }; // as partes pedem as mesmas listas: cada uma é lida uma vez
  const notes = [], read = reader(ctx, notes), RBAC = 'rbac.authorization.k8s.io/v1', NET = 'networking.k8s.io/v1';
  // O que só algumas análises usam: se não der para ler, quem diz é a parte que precisa, e não um aviso em todas.
  const maybe = (gv, resource, space = ns) => listAll(ctx, { gv, resource, ns: space }).then((r) => r.items, () => null), extra = Promise.all([maybe('batch/v1', 'jobs'), maybe('v1', 'persistentvolumeclaims'), maybe('v1', 'persistentvolumes', ''), maybe('storage.k8s.io/v1', 'storageclasses', ''), ns ? null : maybe('v1', 'nodes', ''), ns ? null : maybe('v1', 'namespaces', '')]);
  const [pods, services, ingresses, hpas, pdbs, policies, quotas, ranges, here, wide, ...loads] = await Promise.all([read('Pods', 'v1', 'pods', ns), read('Services', 'v1', 'services', ns), read('Ingress', NET, 'ingresses', ns), read('HorizontalPodAutoscalers', 'autoscaling/v2', 'horizontalpodautoscalers', ns), read('PodDisruptionBudgets', 'policy/v1', 'poddisruptionbudgets', ns), read('NetworkPolicies', NET, 'networkpolicies', ns),
    read('ResourceQuotas', 'v1', 'resourcequotas', ns), read('LimitRanges', 'v1', 'limitranges', ns), read('RoleBindings', RBAC, 'rolebindings', ns), read('ClusterRoleBindings', RBAC, 'clusterrolebindings'), ...SPECS.map(([kind, resource, gv]) => read(`${kind}s`, gv, resource, ns))]);
  if (!pods && loads.every((l) => !l)) throw Object.assign(new Error(`Não consegui ler ${ns ? `o namespace ${ns}` : 'o cluster'}. ${notes[0]}${ns ? '' : ' Se você só tem acesso a alguns namespaces, cite um deles na pergunta, como "namespace loja".'}`), { status: 502 });
  // Primeiro o que não está pronto; os componentes do próprio Kubernetes vão por último.
  const short = (o) => (o.status?.readyReplicas ?? o.status?.numberReady ?? 0) < (o.spec?.replicas ?? o.status?.desiredNumberScheduled ?? 0), all = SPECS.flatMap(([kind], i) => (loads[i] ?? []).map((o) => ({ kind, o })))
    .sort((a, b) => short(b.o) - short(a.o) || SYSTEM.test(a.o.metadata.namespace) - SYSTEM.test(b.o.metadata.namespace) || id(a.o).localeCompare(id(b.o)));
  const [jobs, pvcs, pvs, classes, nodes, spaces] = await extra, now = Date.now(), broken = incidents(ctx, ns); broken.catch(() => {}); // quem espera por ele diz o erro
  const mineOnly = pvs && ns ? pvs.filter((v) => v.spec.claimRef?.namespace === ns) : pvs;
  const bindings = [...(here ?? []), ...(wide ?? []).filter((b) => (ns ? forAccount(b, ns) : true))].filter((b) => !/^system:/.test(b.metadata.name) && !/^system:/.test(b.roleRef.name));
  const absent = (list, kind) => (list && !list.length ? [`Nenhum objeto do tipo ${kind}.`] : []);
  const parts = await gather(notes, [
    ['workloads', 'Workloads', () => cap(all.length ? some(all.map(({ kind, o }) => workloadText(kind, o, { hpas, pdbs })), WORKLOADS, 'workloads').join('\n') : 'Nenhum Deployment, StatefulSet, DaemonSet nem CronJob.', 2 * PART)],
    ['problemas', 'Problemas e linha do tempo', async () => cap(overview(await broken))],
    pods && ['falhando', 'Pods com erro', () => cap(failingText(pods, now))],
    logs && pods?.length > 0 && ['erros', 'Erros no log das aplicações', async () => cap(await appLogs(ctx, ns, pods, (await podMetrics(ctx, ns)).items ?? []), 2 * PART)],
    ['mudancas', 'Mudanças recentes', async () => cap(changesText(await broken, all, now))],
    pods?.length > 0 && ['tamanho', 'Requests e limits contra o uso', async () => {
      const { items, why } = await podMetrics(ctx, ns), owners = new Map(all.filter(({ o }) => ns || !SYSTEM.test(o.metadata.namespace)).map(({ kind, o }) => [`${o.metadata.namespace} ${kind} ${o.metadata.name}`, managedBy(o)]));
      return cap(sizingText({ pods, items, why, owners, ns }), 2 * PART);
    }],
    ['consumo', 'Consumo de CPU e memória', async () => {
      if (!ns) { // o cluster inteiro: nós, somas e quem mais usa
        const c = await cluster(ctx), sum = (o, k) => `${o[k].used === undefined ? 'sem medição' : TEXT[k](o[k].used)}${o[k].request === undefined ? '' : `, pedido ${TEXT[k](o[k].request)}`}`;
        notes.push(...c.notes.map((n) => `Consumo: ${n}`));
        return cap([NOW, ...some(c.nodes.map(nodeLine), LINES, 'nós'), '', 'Por namespace:', ...some([...c.spaces].sort((a, b) => (b.memory.used ?? 0) - (a.memory.used ?? 0)).map((s) => `${s.ns}: ${many(s.pods, 'pod', 'pods')} · CPU ${sum(s, 'cpu')} · memória ${sum(s, 'memory')}`), 40, 'namespaces'), '',
          ...['cpu', 'memory'].map((k) => `Pods que mais usam ${k === 'cpu' ? 'CPU' : 'memória'}: ${c.top[k].slice(0, 10).map((p) => `${p.ns}/${p.name} (${sum(p, k)})`).join('; ')}`), ...tips(nodeAdvice(c.nodes, c.total))].join('\n'));
      }
      const { items, why } = await podMetrics(ctx, ns);
      if (why) { notes.push(`Consumo: ${why}`); return ''; }
      const by = new Map(items.map((m) => [m.metadata.name, m])), groups = Map.groupBy((pods ?? []).filter((p) => !['Succeeded', 'Failed'].includes(p.status?.phase)), (p) => { const o = ownerOf(p); return `${o.kind} ${o.name}`; });
      const views = [...groups].map(([label, l]) => ({ label, pods: l.map((p) => ({ name: p.metadata.name, containers: measure(p, by.get(p.metadata.name)) })) })), used = (v) => total(v.pods.flatMap((p) => p.containers), 'memory').used ?? 0;
      return cap([NOW, ...some(views.sort((a, b) => used(b) - used(a)).map((v) => useLine(`${v.label}, ${many(v.pods.length, 'pod', 'pods somados')}`, v.pods.flatMap((p) => p.containers))), LINES, 'grupos de pods')].join('\n'));
    }],
    ['rede', 'Rede', () => cap([...networkFindings({ services, ingresses, policies, pods, loads: all }), ...some((services ?? []).map((s) => { const on = pods?.filter((p) => p.metadata.namespace === s.metadata.namespace && chosen(s, p.metadata.labels)).length; return `Service ${id(s)}: ${s.spec.type ?? 'ClusterIP'}, portas ${(s.spec.ports ?? []).map((p) => `${p.port}→${p.targetPort ?? p.port}`).join(', ') || 'nenhuma'}${s.spec.selector ? `, ${on === undefined ? 'pods não lidos' : many(on, 'pod combina', 'pods combinam')}` : ', sem seletor'}${s.spec.externalIPs?.length ? ', com externalIPs' : ''}`; }), 80, 'Services'),
      ...some((ingresses ?? []).map((i) => `Ingress ${id(i)}: ${(i.spec.rules ?? []).map((r) => r.host ?? 'qualquer domínio').join(', ')} → ${[...new Set(backends(i))].join(', ')}; TLS ${i.spec.tls?.length ? 'sim' : 'não'}`), 40, 'Ingress'),
      ...some((policies ?? []).map((p) => `NetworkPolicy ${id(p)}: vale para ${JSON.stringify(p.spec.podSelector) === '{}' ? 'todos os pods' : JSON.stringify(p.spec.podSelector.matchLabels ?? p.spec.podSelector)}, ${(p.spec.policyTypes ?? ['Ingress']).join(' e ')}`), 40, 'NetworkPolicies'), ...absent(ingresses, 'Ingress'), ...absent(policies, 'NetworkPolicy')].join('\n'), 2 * PART)],
    !ns && nodes && ['nos', 'Nós, reserva e espaço livre', async () => cap(nodesText((await cluster(ctx)).nodes, nodes, pods, now))],
    ['jobs', 'Jobs e CronJobs', () => cap(jobsText(loads[3], jobs, now))],
    ['volumes', 'Volumes', () => cap(volumesText({ pvcs, pvs: mineOnly, classes, pods }, now))],
    ['sobras', 'O que parece sem uso', () => cap(unusedText({ loads: all, pods, services, ingresses, pvcs, pvs: mineOnly, hpas, jobs, spaces }, now))],
    ['regras', 'Cotas e escala automática', () => cap([...(quotas ?? []).map((q) => `ResourceQuota ${id(q)}: ${Object.entries(q.status?.hard ?? q.spec?.hard ?? {}).map(([k, v]) => `${k} ${q.status?.used?.[k] ?? '?'} de ${v}`).join(', ')}`), ...(ranges ?? []).map((r) => block('LimitRange', r)),
      ...((l) => (l.length ? ['Escala automática (HPA). Colunas: namespace | alvo | réplicas | métrica. Estar no mínimo com uso baixo é o esperado.', ...some(l.map((x) => `- ${x.text}`), 60, 'HPAs')] : absent(hpas, 'HorizontalPodAutoscaler')))((hpas ?? []).map(hpaLine).sort((a, b) => b.alert - a.alert)),
      ...some((pdbs ?? []).map((p) => `PodDisruptionBudget ${id(p)}: ${p.spec.minAvailable !== undefined ? `mínimo ${p.spec.minAvailable}` : `máximo fora ${p.spec.maxUnavailable ?? '?'}`}, pode tirar ${p.status?.disruptionsAllowed ?? '?'} agora`), 40, 'PodDisruptionBudgets'), ...absent(quotas, 'ResourceQuota'), ...absent(ranges, 'LimitRange')].join('\n'))],
    (here || wide) && ['acesso', 'Permissões na API do cluster', () => cap(bindings.length ? some(bindings.map((b) => `${b.metadata.namespace ? 'RoleBinding' : 'ClusterRoleBinding'} ${id(b)}: ${b.roleRef.kind} ${b.roleRef.name} para ${(b.subjects ?? []).map((s) => `${s.kind} ${s.namespace ? `${s.namespace}/` : ''}${s.name}`).join(', ') || 'ninguém'}`), 80, 'permissões').join('\n') : 'Nenhuma permissão além das que o Kubernetes cria.')],
  ]);
  return { at: new Date().toISOString(), notes, parts, measured: !!pods && !(await podMetrics(ctx, ns)).why };
}

/** { at, notes, parts, measured }. measured: falso se o uso de CPU e memória não foi lido.
 *  ref com nome: um componente; só com ns: o namespace; vazio: o cluster. logs: ler também o log de várias aplicações. */
export const survey = (ctx, ref, { logs } = {}) => (ref.name ? component(ctx, ref) : area(ctx, ref.ns ?? '', logs));

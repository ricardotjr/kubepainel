// Dimensionamento: cruza uso, request e limit de cada container, junta as réplicas e separa o que chama atenção.
// As contas saem prontas daqui porque um modelo pequeno erra ao cruzar listas longas.
import { time } from '../public/brief.js';
import { TEXT, measure, percent } from '../public/usage.js';

const NEAR = 0.8, SHOW = 15, KINDS = ['cpu', 'memory'], NAME = { cpu: 'CPU', memory: 'memória' };
const SPARE = { cpu: 0.2, memory: 256 * 2 ** 20 }; // sobra menor que isto não vale a mudança
export const SYSTEM = /^(kube-|openshift-|gke-|gmp-|cattle-|calico-|tigera-|aks-|azure-|gatekeeper-system$)/;

/** Dono de um pod como a pessoa o conhece: o Deployment, e não o ReplicaSet dele. */
export function ownerOf(p) {
  const own = p.metadata.ownerReferences?.find((r) => r.controller) ?? p.metadata.ownerReferences?.[0], hash = p.metadata.labels?.['pod-template-hash'];
  if (!own) return { kind: 'Pod', name: p.metadata.name };
  return own.kind === 'ReplicaSet' && hash && own.name.endsWith(`-${hash}`) ? { kind: 'Deployment', name: own.name.slice(0, -hash.length - 1) } : { kind: own.kind, name: own.name };
}
/** Quem desfaz uma mudança feita direto no cluster. */
export function managedBy({ metadata: { labels = {}, annotations = {} } }) {
  return annotations['argocd.argoproj.io/tracking-id'] || labels['argocd.argoproj.io/instance'] ? 'Argo CD' : labels['kustomize.toolkit.fluxcd.io/name'] || labels['helm.toolkit.fluxcd.io/name'] ? 'Flux' : annotations['meta.helm.sh/release-name'] ? 'Helm' : '';
}
/** "5,2" sozinho não diz que são núcleos. */
const amount = (k, n) => `${TEXT[k](n)}${k === 'cpu' && n >= 1 ? ' núcleos' : ''}`;
const many = (n, one, more) => `${n} ${n === 1 ? one : more}`;

/** Uma linha por container de cada workload, com as réplicas juntas: o maior uso entre os pods, a soma e o que cada pod pede.
 *  Réplicas com requests ou limits diferentes, como no meio de uma troca de versão, ficam em linhas separadas. */
export function rows(pods, items) {
  const by = new Map(items.map((m) => [`${m.metadata.namespace}/${m.metadata.name}`, m])), out = new Map();
  for (const p of pods) {
    if (['Succeeded', 'Failed'].includes(p.status?.phase)) continue;
    const own = ownerOf(p), ns = p.metadata.namespace, st = p.status?.containerStatuses ?? [];
    for (const c of measure(p, by.get(`${ns}/${p.metadata.name}`))) {
      const key = JSON.stringify([ns, own.kind, own.name, c.name, ...KINDS.map((k) => [c[k].request, c[k].limit ?? c[k].podLimit])]);
      if (!out.has(key)) out.set(key, { ns, kind: own.kind, name: own.name, container: c.name, pods: 0, seen: 0, killed: '', ...Object.fromEntries(KINDS.map((k) => [k, { max: undefined, sum: 0, asked: 0, request: c[k].request, limit: c[k].limit ?? c[k].podLimit, share: 0 }])) });
      const r = out.get(key), dead = st.find((s) => s.name === c.name)?.lastState?.terminated;
      r.pods++; if (c.memory.used !== undefined) r.seen++;
      if (dead?.reason === 'OOMKilled' && String(dead.finishedAt ?? '') > r.killed) r.killed = String(dead.finishedAt);
      for (const k of KINDS) { const { used, limit, podLimit } = c[k], top = limit ?? podLimit; r[k].asked += c[k].request ?? 0; if (used !== undefined) { r[k].sum += used; r[k].max = Math.max(r[k].max ?? 0, used); if (top) r[k].share = Math.max(r[k].share, used / top); } }
    }
  }
  return [...out.values()];
}

/** hpas nulo: não deu para ler. */
export function hpaLine(h) {
  const st = h.status ?? {}, bad = (st.conditions ?? []).find((c) => c.type === 'ScalingActive' && c.status === 'False'), max = h.spec.maxReplicas, now = st.currentReplicas;
  const goals = (h.spec.metrics ?? []).map((m) => {
    const src = m.resource ?? m.containerResource, cur = (st.currentMetrics ?? []).find((x) => x.type === m.type && (x.resource ?? x.containerResource)?.name === src?.name), val = (cur?.resource ?? cur?.containerResource)?.current;
    if (!src) return `métrica ${m.type}`;
    return src.target?.averageUtilization ? `${NAME[src.name] ?? src.name} em ${val?.averageUtilization === undefined ? '?' : `${val.averageUtilization}%`} do request, alvo ${src.target.averageUtilization}%` : `${NAME[src.name] ?? src.name} em ${val?.averageValue ?? '?'}, alvo ${src.target?.averageValue ?? '?'}`;
  });
  return { alert: !!bad || (now >= max && max > 1), text: `${h.metadata.namespace} | ${h.spec.scaleTargetRef?.kind} ${h.spec.scaleTargetRef?.name} | de ${h.spec.minReplicas ?? 1} a ${max} réplicas, agora ${now ?? '?'} | ${goals.join('; ') || 'sem métrica'}${bad ? ` | NÃO ESTÁ ESCALANDO: ${String(bad.message ?? bad.reason ?? '').replace(/\s+/g, ' ').slice(0, 160)}` : now >= max && max > 1 ? ' | NO MÁXIMO' : ''}` };
}

/** Texto pronto para a análise. why: por que não há medição; owners: Map de "ns/tipo/nome" para quem gerencia; ns: só um namespace. */
export function sizingText({ pods, items, why, owners = new Map(), ns }) {
  const all = rows(pods, items), mine = ns ? all : all.filter((r) => !SYSTEM.test(r.ns)), seen = all.some((r) => r.seen);
  const by = (r) => owners.get(`${r.ns} ${r.kind} ${r.name}`), where = (r) => `${r.ns} | ${r.kind} ${r.name}${by(r) ? ` (${by(r)})` : ''} | ${r.container} | ${many(r.pods, 'pod', 'pods')}`;
  const v = (k, r) => { const x = r[k], t = TEXT[k]; return `${NAME[k]}: ${x.max === undefined ? '' : `usa ${r.pods > 1 ? 'até ' : ''}${t(x.max)}${r.pods > 1 ? ' por pod' : ''}, `}pede ${x.request ? t(x.request) : 'nada'}, limite ${x.limit ? t(x.limit) : 'nenhum'}`; };
  const part = (title, list, line, none) => ['', `## ${title}${list.length ? ` (${list.length})` : ''}`, ...(list.length ? list.slice(0, SHOW).map((r) => `- ${line(r)}`) : [none]), ...(list.length > SHOW ? [`(mais ${list.length - SHOW}, com menos peso, não listados)`] : [])];
  const near = (k) => all.filter((r) => r[k].share >= NEAR).sort((a, b) => b[k].share - a[k].share), heavy = (l, k = 'memory') => l.sort((a, b) => b[k].sum - a[k].sum || a.ns.localeCompare(b.ns));
  const killed = all.filter((r) => r.killed).sort((a, b) => b.killed.localeCompare(a.killed));
  const over = heavy(mine.filter((r) => r.memory.request && r.memory.max > r.memory.request * 1.2 && r.memory.share < NEAR));
  const spare = (k) => mine.filter((r) => r.seen === r.pods && r[k].request && r[k].max < r[k].request / 2 && r[k].asked - r[k].sum >= SPARE[k]).sort((a, b) => (b[k].asked - b[k].sum) - (a[k].asked - a[k].sum));
  const sum = (l, k) => amount(k, l.reduce((n, r) => n + r[k].asked - r[k].sum, 0)), open = heavy(mine.filter((r) => !r.memory.limit)), blind = heavy(mine.filter((r) => !r.cpu.request || !r.memory.request)), free = mine.filter((r) => !r.cpu.limit).length;
  const groups = new Set(all.map((r) => JSON.stringify([r.ns, r.kind, r.name]))).size, unseen = all.reduce((n, r) => n + r.pods - r.seen, 0), care = Map.groupBy([...owners].filter(([, by]) => by), ([, by]) => by);
  return [`Contas feitas pela ferramenta com ${many(all.length, 'container', 'containers')} de ${many(groups, 'workload', 'workloads')}, já somando as réplicas. Colunas: namespace | workload (e quem cuida dele) | container | pods.`,
    seen ? `O uso é de um instante: não mostra pico.${unseen ? ` ${many(unseen, 'container estava', 'containers estavam')} sem medição.` : ''}` : `SEM MEDIÇÃO DE USO${why ? `: ${why}` : '.'} Abaixo está só o que dá para ver nos manifestos: não há como dizer se algo está perto do limite nem se sobra.`,
    ...(ns ? [] : ['Os componentes do próprio cluster (kube-system e parecidos) só aparecem quando há risco: quem os ajusta costuma ser o provedor.']),
    ...[...care].map(([by, l]) => `${by} cuida de ${l.length} de ${owners.size} workloads. Neles, a mudança se faz na origem (Git ou chart); feita direto no cluster, pode ser desfeita.`),
    ...(killed.length ? part('Já foram mortos por falta de memória (OOMKilled)', killed, (r) => `${where(r)} | último em ${time(r.killed)} | ${v('memory', r)}`) : []),
    ...(seen ? [
      ...part('Memória acima de 80% do limite: perto de ser morto', near('memory'), (r) => `${where(r)} | ${percent(r.memory.share)} do limite | ${v('memory', r)}`, 'Nenhum container.'),
      ...part('CPU acima de 80% do limite: o container é freado', near('cpu'), (r) => `${where(r)} | ${percent(r.cpu.share)} do limite | ${v('cpu', r)}`, 'Nenhum container.'),
      ...part('Usa mais memória do que pede: entre os primeiros a sair se faltar memória no nó', over, (r) => `${where(r)} | ${v('memory', r)}`, 'Nenhum container.')] : []),
    ...part('Sem limite de memória', open, (r) => `${where(r)} | ${v('memory', r)}`, 'Nenhum container.'),
    ...part('Sem request de CPU ou de memória', blind, (r) => `${where(r)} | falta ${KINDS.filter((k) => !r[k].request).map((k) => NAME[k]).join(' e ')}${r.memory.max === undefined ? '' : ` | usa até ${TEXT.cpu(r.cpu.max)} de CPU e ${TEXT.memory(r.memory.max)} de memória`}`, 'Nenhum container.'),
    ...(seen ? ['memory', 'cpu'].flatMap((k) => { const l = spare(k); return part(`Sobra de ${NAME[k]}: usa menos da metade do que pede${l.length ? `, ${sum(l, k)} reservados sem uso agora` : ''}`, l, (r) => `${where(r)} | sobram ${amount(k, r[k].asked - r[k].sum)} no total | ${v(k, r)}`, 'Nenhum caso que valha a mudança.'); }) : []),
    '', `Sem limite de CPU: ${free} de ${mine.length} containers. É uma escolha comum e não é defeito por si só.`].join('\n');
}

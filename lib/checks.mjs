// Levantamentos para as análises prontas: pods com erro, jobs, volumes, nós, rede, mudanças e o que parece sem uso.
// Recebem as listas já lidas e devolvem texto. A ferramenta cruza e separa por gravidade, porque um modelo pequeno se perde em listas longas.
// Uma lista nula não pôde ser lida, e isso fica escrito: é diferente de vazia.
import { time } from '../public/brief.js';
import { TEXT, quantity } from '../public/usage.js';
import { SYSTEM, managedBy, ownerOf } from './sizing.mjs';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, SHOW = 25, FULL = 0.85;
const many = (n, one, more) => `${n.toLocaleString('pt-BR')} ${n === 1 ? one : more}`;
const flat = (s, max = 220) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max)}…` : t; };
const at = (t) => Date.parse(t ?? '');
/** Há quanto tempo, por extenso: quem lê não precisa fazer conta com datas. */
export function since(t, now) {
  const d = now - at(t);
  return Number.isNaN(d) ? '?' : d < MIN ? 'há menos de 1 min' : d < HOUR ? `há ${Math.floor(d / MIN)} min` : d < 2 * DAY ? `há ${Math.floor(d / HOUR)} h` : `há ${Math.floor(d / DAY)} dias`;
}
const id = ({ metadata: m }) => `${m.namespace ? `${m.namespace}/` : ''}${m.name}`;
const part = (title, list, line, max = SHOW) => (list.length ? ['', `## ${title} (${list.length})`, ...list.slice(0, max).map((x) => `- ${line(x)}`), ...(list.length > max ? [`(mais ${list.length - max} não listados)`] : [])] : []);
const unread = (lists) => { const no = Object.entries(lists).filter(([, l]) => !l).map(([k]) => k); return no.length ? ['', `Não pude ler, então não dá para concluir nada sobre: ${no.join(', ')}.`] : []; };
const by = (o) => { const who = managedBy(o); return who ? ` · ${who}` : ''; };
const tally = (l, key) => [...Map.groupBy(l, key)].map(([k, v]) => [k, v.length]).sort((a, b) => b[1] - a[1]);
const done = (p) => ['Succeeded', 'Failed'].includes(p.status?.phase);
const ready = (p) => (p.status?.conditions ?? []).some((c) => c.type === 'Ready' && c.status === 'True');
export const picks = (svc, p) => { const s = Object.entries(svc.spec?.selector ?? {}); return s.length > 0 && p.metadata.namespace === svc.metadata.namespace && s.every(([k, v]) => p.metadata.labels?.[k] === v); };

// ---------- pods ----------
const GROUPS = { cai: 'Caem e reiniciam sem parar', imagem: 'A imagem não baixa', config: 'O container não consegue ser criado', no: 'Nenhum nó aceita o pod', criando: 'Parados antes de o container começar', pronto: 'Rodam, mas não ficam prontos', falhou: 'Terminaram com falha', fim: 'Presos ao encerrar', voltou: 'Estão de pé, mas caíram nas últimas 24 h' };
const STARTING = new Set(['ContainerCreating', 'PodInitializing']);
const fall = (t) => `código ${t.exitCode}${t.reason && t.reason !== 'Error' ? ` (${t.reason})` : ''}`;
/** O que há de errado com um pod: { group, container, detail, at, restarts }, ou null. */
export function trouble(p, now) {
  const st = p.status ?? {}, all = [...(st.initContainerStatuses ?? []), ...(st.containerStatuses ?? [])], cond = (type) => (st.conditions ?? []).find((c) => c.type === type), born = p.metadata.creationTimestamp;
  const last = all.map((c) => ({ c, t: c.lastState?.terminated ?? (c.state?.terminated?.exitCode ? c.state.terminated : null) })).filter((x) => x.t).sort((a, b) => (at(b.t.finishedAt) || 0) - (at(a.t.finishedAt) || 0))[0];
  const say = (group, more = {}) => ({ group, container: '', detail: '', at: born, restarts: Math.max(0, ...all.map((c) => c.restartCount ?? 0)), ...more });
  if (st.phase === 'Succeeded') return null;
  if (st.phase === 'Failed') return say('falhou', { container: last?.c.name, at: last?.t.finishedAt ?? born, detail: [st.reason, last && fall(last.t), st.message].filter(Boolean).join(', ') });
  if (p.metadata.deletionTimestamp) return now - at(p.metadata.deletionTimestamp) > 10 * MIN ? say('fim', { at: p.metadata.deletionTimestamp, detail: p.metadata.finalizers?.length ? `finalizers: ${p.metadata.finalizers.join(', ')}` : '' }) : null;
  const wait = all.find((c) => c.state?.waiting?.reason && !STARTING.has(c.state.waiting.reason));
  if (wait) {
    const { reason, message } = wait.state.waiting, t = wait.lastState?.terminated, crash = reason === 'CrashLoopBackOff';
    return say(crash ? 'cai' : /image/i.test(reason) ? 'imagem' : 'config', { container: wait.name, at: t?.finishedAt ?? born, restarts: wait.restartCount ?? 0, detail: [!crash && reason, t && `última queda com ${fall(t)}`, !crash && message].filter(Boolean).join(', ') });
  }
  const no = cond('PodScheduled');
  if (no?.status === 'False') return say('no', { at: no.lastTransitionTime ?? born, detail: no.message });
  if (all.some((c) => STARTING.has(c.state?.waiting?.reason)) || (st.phase === 'Pending' && !all.length)) return now - at(born) > 5 * MIN ? say('criando', { container: all.find((c) => c.state?.waiting)?.name }) : null;
  const off = (st.containerStatuses ?? []).find((c) => !c.ready), when = cond('Ready')?.lastTransitionTime ?? born;
  if (off && now - at(when) > 5 * MIN) return say('pronto', { container: off.name, at: when, detail: last && `última queda com ${fall(last.t)}` });
  if (last?.t.exitCode && now - at(last.t.finishedAt) < DAY) return say('voltou', { container: last.c.name, at: last.t.finishedAt, detail: fall(last.t) });
  return null;
}
/** Execuções de um CronJob contam juntas. */
const owner = (p) => { const o = ownerOf(p), cron = o.kind === 'Job' && /^(.+)-\d{7,}$/.exec(o.name); return cron ? `CronJob ${cron[1]}` : `${o.kind} ${o.name}`; };
export function failingText(pods, now) {
  const bad = pods.map((p) => ({ p, t: trouble(p, now) })).filter((x) => x.t), rows = new Map();
  for (const { p, t } of bad) {
    const key = JSON.stringify([t.group, p.metadata.namespace, owner(p), t.container, flat(t.detail).replace(/\d+/g, '#')]), r = rows.get(key);
    if (r) { r.n++; r.restarts += t.restarts; if (at(t.at) > at(r.at)) Object.assign(r, { at: t.at, pod: p.metadata.name }); r.nodes.add(p.spec.nodeName); } else rows.set(key, { ...t, n: 1, ns: p.metadata.namespace, who: owner(p), pod: p.metadata.name, nodes: new Set([p.spec.nodeName]) });
  }
  const list = [...rows.values()].sort((a, b) => SYSTEM.test(a.ns) - SYSTEM.test(b.ns) || b.n - a.n || at(b.at) - at(a.at)), live = pods.filter((p) => !done(p)), [top] = tally(bad.filter((x) => x.p.spec.nodeName), (x) => x.p.spec.nodeName);
  return [`${many(pods.length, 'pod', 'pods')}. Prontos: ${live.filter(ready).length.toLocaleString('pt-BR')}. Terminaram bem: ${pods.filter((p) => p.status?.phase === 'Succeeded').length}. Com problema, ou que caíram há menos de 24 h: ${bad.length}.`,
    ...(top && top[1] > 2 && top[1] > bad.length * 0.4 ? [`O nó ${top[0]} concentra ${top[1]} dos ${bad.length}: o problema pode ser dele.`] : []),
    ...(bad.length ? ['Colunas: namespace | dono | container | quantos pods | quando foi a última vez | detalhe. As réplicas estão somadas.'] : ['Nenhum pod com problema agora.']),
    ...Object.entries(GROUPS).flatMap(([g, title]) => part(title, list.filter((r) => r.group === g), (r) => [r.ns, r.who, r.container, many(r.n, 'pod', 'pods'), since(r.at, now), r.restarts > 0 && many(r.restarts, 'reinício', 'reinícios'), flat(r.detail), r.nodes.size === 1 && [...r.nodes][0] && `nó ${[...r.nodes][0]}`, `${r.n > 1 ? 'exemplo' : 'pod'} ${r.pod}`].filter(Boolean).join(' | ')))].join('\n');
}

// ---------- jobs ----------
const over = (j) => (j.status?.conditions ?? []).find((c) => ['Complete', 'Failed'].includes(c.type) && c.status === 'True');
const result = (j) => { const c = over(j); return !c ? 'em andamento' : c.type === 'Complete' ? 'ok' : `FALHOU (${c.reason ?? 'sem motivo'})`; };
const newest = (l) => [...l].sort((a, b) => at(b.metadata.creationTimestamp) - at(a.metadata.creationTimestamp));
const cronOf = (j) => j.metadata.ownerReferences?.find((r) => r.kind === 'CronJob')?.name;
export function jobsText(crons, jobs, now) {
  const runs = (c) => newest((jobs ?? []).filter((j) => j.metadata.namespace === c.metadata.namespace && cronOf(j) === c.metadata.name)), alone = (jobs ?? []).filter((j) => !cronOf(j));
  const all = (crons ?? []).map((c) => { const l = runs(c), s = c.status ?? {}, ended = l.find(over); return { c, l, failed: !!ended && over(ended).type === 'Failed', stale: !l.some((j) => !over(j)) && !ended && at(s.lastScheduleTime) - (at(s.lastSuccessfulTime) || 0) > HOUR && now - at(s.lastScheduleTime) > HOUR }; });
  const cron = ({ c, l }) => {
    const s = c.status ?? {}, run = l.filter((j) => !over(j)), bad = l.find((j) => over(j)?.type === 'Failed');
    return [`${id(c)}: agenda "${c.spec.schedule}"${c.spec.timeZone ? ` no fuso ${c.spec.timeZone}` : ''}, concorrência ${c.spec.concurrencyPolicy ?? 'Allow'}${by(c)}`, s.lastScheduleTime ? `última execução ${since(s.lastScheduleTime, now)}` : `nunca rodou, criado ${since(c.metadata.creationTimestamp, now)}`,
      s.lastScheduleTime && (s.lastSuccessfulTime ? `último sucesso ${since(s.lastSuccessfulTime, now)}` : 'nenhum sucesso registrado'), run.length > 0 && `${run.length} em andamento, a mais antiga começou ${since(run.at(-1).status?.startTime ?? run.at(-1).metadata.creationTimestamp, now)}`,
      l.length > 0 && `execuções guardadas, da mais nova à mais antiga: ${l.slice(0, 5).map(result).join(', ')}`, bad && over(bad).message && flat(over(bad).message)].filter(Boolean).join(' | ');
  };
  const job = (j) => `${id(j)}: ${result(j)}, criado ${since(j.metadata.creationTimestamp, now)}${by(j)}${over(j)?.type === 'Failed' ? ` | ${flat(over(j).message)}` : ''}`;
  const on = all.filter((x) => !x.c.spec.suspend), old = alone.filter((j) => over(j)?.type === 'Complete');
  return [`${many(all.length, 'CronJob', 'CronJobs')} e ${many(alone.length, 'Job avulso', 'Jobs avulsos')}. O cluster guarda só as últimas execuções de cada CronJob.`,
    ...part('CronJobs que falharam na última execução ou estão sem sucesso', on.filter((x) => x.failed || x.stale), cron), ...part('CronJobs suspensos: não rodam até alguém religar', all.filter((x) => x.c.spec.suspend), cron),
    ...part('Jobs avulsos que falharam', alone.filter((j) => over(j)?.type === 'Failed'), job), ...part('Jobs avulsos em andamento', alone.filter((j) => !over(j)), job),
    ...part('CronJobs sem falha na última execução', on.filter((x) => !x.failed && !x.stale), cron, 40), ...(old.length ? ['', `Jobs avulsos que terminaram bem e continuam guardados: ${old.length}, sendo ${old.filter((j) => j.spec?.ttlSecondsAfterFinished === undefined).length} sem prazo para sair (ttlSecondsAfterFinished).`] : []),
    ...unread({ CronJobs: crons, Jobs: jobs })].join('\n');
}

// ---------- volumes ----------
const size = (q) => (q ? TEXT.memory(quantity(q)) : '?'), claimSize = (v) => v.status?.capacity?.storage ?? v.spec?.resources?.requests?.storage;
const sum = (l, of) => TEXT.memory(l.reduce((n, x) => n + (quantity(of(x)) || 0), 0));
/** Quem monta cada pedido de volume: "ns/nome" para os donos dos pods. */
function mounts(pods) {
  const out = new Map();
  for (const p of pods ?? []) if (!done(p)) for (const v of p.spec.volumes ?? []) {
    const claim = v.persistentVolumeClaim?.claimName ?? (v.ephemeral ? `${p.metadata.name}-${v.name}` : ''), key = `${p.metadata.namespace}/${claim}`;
    if (claim) out.set(key, (out.get(key) ?? new Set()).add(owner(p)));
  }
  return out;
}
const loose = (pvcs, pods) => { const used = mounts(pods); return !pods ? [] : (pvcs ?? []).filter((v) => v.status?.phase === 'Bound' && !used.has(id(v))).sort((a, b) => quantity(claimSize(b)) - quantity(claimSize(a))); };
const claim = (v, now) => `${id(v)} | ${size(claimSize(v))} | classe ${v.spec.storageClassName || 'nenhuma'} | ${(v.spec.accessModes ?? []).join(', ')} | criado ${since(v.metadata.creationTimestamp, now)}${by(v)}`;
const freed = (pvs) => (pvs ?? []).filter((v) => v.status?.phase !== 'Bound');
const disk = (v, now) => `${v.metadata.name} | ${size(v.spec.capacity?.storage)} | ${v.status?.phase} | política ${v.spec.persistentVolumeReclaimPolicy} | era de ${v.spec.claimRef ? `${v.spec.claimRef.namespace}/${v.spec.claimRef.name}` : 'ninguém'} | criado ${since(v.metadata.creationTimestamp, now)}`;
export function volumesText({ pvcs, pvs, classes, pods }, now) {
  const used = mounts(pods), wait = (pvcs ?? []).filter((v) => v.status?.phase !== 'Bound'), spare = loose(pvcs, pods), gone = freed(pvs), known = classes && new Set(classes.map((c) => c.metadata.name));
  const lazy = new Set((classes ?? []).filter((c) => c.volumeBindingMode === 'WaitForFirstConsumer').map((c) => c.metadata.name));
  return [`${many(pvcs?.length ?? 0, 'pedido de volume (PVC)', 'pedidos de volume (PVC)')}, ${sum(pvcs ?? [], claimSize)} no total.`, 'O quanto cada disco está cheio não aparece aqui: o metrics-server não mede disco.',
    ...part('Pedidos que não têm disco', wait, (v) => `${v.status?.phase} | ${claim(v, now)}${known && v.spec.storageClassName && !known.has(v.spec.storageClassName) ? ' | a classe NÃO EXISTE' : lazy.has(v.spec.storageClassName) && !used.has(id(v)) ? ' | esta classe só cria o disco quando um pod usar, e nenhum usa' : ''}`),
    ...part(`Discos que nenhum pod usa agora, ${sum(spare, claimSize)} no total`, spare, (v) => claim(v, now)), ...part(`Discos soltos ou com falha (PersistentVolume), ${sum(gone, (v) => v.spec.capacity?.storage)} no total`, gone, (v) => disk(v, now)),
    ...part('Em uso', (pvcs ?? []).filter((v) => used.has(id(v))).sort((a, b) => quantity(claimSize(b)) - quantity(claimSize(a))), (v) => `${claim(v, now)} | usado por ${[...used.get(id(v))].join(', ')}`, 30),
    ...part('Classes de disco', classes ?? [], (c) => `${c.metadata.name}${c.metadata.annotations?.['storageclass.kubernetes.io/is-default-class'] === 'true' ? ' (padrão)' : ''} | ${c.provisioner} | ao apagar o pedido: ${c.reclaimPolicy === 'Retain' ? 'o disco fica' : 'o disco é APAGADO'} | ${c.allowVolumeExpansion ? 'pode crescer' : 'não cresce'}`),
    ...unread({ 'pedidos de volume': pvcs, 'PersistentVolumes': pvs, 'classes de disco': classes, 'quem usa cada disco': pods })].join('\n');
}

// ---------- nós ----------
/** views: os nós já somados, de usage.mjs; nodes: os objetos do cluster, com as restrições. */
export function nodesText(views, nodes, pods, now) {
  const raw = new Map((nodes ?? []).map((n) => [n.metadata.name, n])), told = (v) => v || 'não informado';
  const held = (n, k) => (n[k].limit && n[k].request !== undefined ? n[k].request / n[k].limit : 0), busy = (n, k) => (n[k].limit && n[k].used !== undefined ? n[k].used / n[k].limit : 0), pct = (x) => `${Math.round(x * 100)}%`;
  const work = views.filter((n) => !n.control), fits = work.filter((n) => n.ready && !n.cordoned), sick = views.filter((n) => !n.ready || n.cordoned || n.pressure.length), most = (n) => Math.max(...['cpu', 'memory'].flatMap((k) => [held(n, k), busy(n, k)]), n.maxPods ? n.pods / n.maxPods : 0);
  const line = (n) => `${n.name} | reservado: CPU ${pct(held(n, 'cpu'))}, memória ${pct(held(n, 'memory'))} | em uso: CPU ${n.cpu.used === undefined ? 'sem medição' : pct(busy(n, 'cpu'))}, memória ${n.memory.used === undefined ? 'sem medição' : pct(busy(n, 'memory'))}${n.pods === undefined ? '' : ` | ${n.pods}${n.maxPods ? ` de ${n.maxPods}` : ''} pods`}`;
  const count = (title, key) => { const l = tally(views, key); return `${title}: ${l.slice(0, 12).map(([k, n]) => `${k} (${n})`).join(', ')}.`; }, add = (k, what) => fits.reduce((n, x) => n + (x[k][what] ?? 0), 0);
  const taints = tally([...raw.values()].flatMap((n) => (n.spec?.taints ?? []).map((t) => `${t.key}${t.value ? `=${t.value}` : ''}:${t.effect}`)), (t) => t), stuck = (pods ?? []).filter((p) => trouble(p, now)?.group === 'no');
  return [`${many(views.length, 'nó', 'nós')}. Prontos: ${views.filter((n) => n.ready).length}. "Reservado" é a soma dos requests, e é o que decide se um pod novo cabe. "Em uso" é a medição de agora.`,
    ...(fits.length ? [`Somando os ${fits.length} que aceitam aplicações: reservado ${pct(add('cpu', 'request') / (add('cpu', 'limit') || 1))} da CPU e ${pct(add('memory', 'request') / (add('memory', 'limit') || 1))} da memória; em uso ${pct(add('cpu', 'used') / (add('cpu', 'limit') || 1))} da CPU e ${pct(add('memory', 'used') / (add('memory', 'limit') || 1))} da memória.`] : []),
    count('Versão do Kubernetes', (n) => told(n.version)), count('Zona', (n) => told(n.zone)), count('Tipo de máquina', (n) => told(n.type)),
    ...part('Fora do ar, fechados ou sob pressão', sick, (n) => `${[!n.ready && 'FORA DO AR', n.cordoned && 'fechado para pods novos', ...n.pressure].filter(Boolean).join(', ')} | ${line(n)}`),
    ...part(`Quase cheios: ${pct(FULL)} ou mais de reserva, uso ou número de pods`, fits.filter((n) => most(n) >= FULL).sort((a, b) => most(b) - most(a)), line),
    ...part('Folgados: menos de 40% reservado e menos de 40% em uso', fits.filter((n) => ['cpu', 'memory'].every((k) => held(n, k) < 0.4 && busy(n, k) < 0.4)), line),
    ...part('Pods esperando um nó', stuck, (p) => `${id(p)} | ${since(p.metadata.creationTimestamp, now)} | ${flat(trouble(p, now).detail, 300)}`),
    ...(taints.length ? ['', `Restrições (taints), com quantos nós têm cada uma: ${taints.slice(0, 15).map(([t, n]) => `${t} (${n})`).join(', ')}.`] : []), ...unread({ 'restrições (taints) dos nós': nodes })].join('\n');
}

// ---------- rede ----------
const routes = (i) => [...(i.spec?.defaultBackend ? [{ host: 'qualquer domínio', path: 'padrão', to: i.spec.defaultBackend.service }] : []), ...(i.spec?.rules ?? []).flatMap((r) => (r.http?.paths ?? []).map((p) => ({ host: r.host ?? 'qualquer domínio', path: p.path ?? '/', to: p.backend?.service })))].filter((x) => x.to?.name);
const empty = (services, pods) => (services ?? []).filter((s) => pods && Object.keys(s.spec?.selector ?? {}).length > 0 && !pods.some((p) => !done(p) && picks(s, p)));
/** Service cuja aplicação está em zero réplicas: não é seletor errado. */
const resting = (s, loads) => { const l = loads.find(({ o }) => o.spec?.replicas === 0 && picks(s, { metadata: { namespace: o.metadata.namespace, labels: o.spec.template?.metadata?.labels } })); return l ? ` | ${l.kind} ${l.o.metadata.name} está com zero réplicas` : ''; };
const lost = (ingresses, services) => { const known = new Set((services ?? []).map(id)); return !services ? [] : (ingresses ?? []).flatMap((i) => [...new Set(routes(i).map((r) => r.to.name))].filter((n) => !known.has(`${i.metadata.namespace}/${n}`)).map((n) => ({ i, n }))); };
/** Só o que está quebrado ou aberto para fora; a lista completa vem depois, na mesma parte. */
export function networkFindings({ services, ingresses, policies, pods, loads = [] }) {
  const on = (s) => (pods ?? []).filter((p) => !done(p) && picks(s, p)), by = new Map((services ?? []).map((s) => [id(s), s])), out = [];
  const add = (title, list, line, max = 15) => out.push(...part(title, list, line, max));
  const alone = empty(services, pods), off = alone.filter((s) => resting(s, loads)), wrong = alone.filter((s) => !resting(s, loads));
  add('Services sem nenhum pod, e sem aplicação em zero réplicas que explique: quem chama recebe erro', wrong, (s) => `${id(s)} | procura ${Object.entries(s.spec.selector).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  add('Services sem pod porque a aplicação está com zero réplicas', off, (s) => `${id(s)}${resting(s, loads)}`);
  add('Services com pods, mas nenhum pronto', (services ?? []).filter((s) => { const l = on(s); return l.length > 0 && !l.some(ready); }), (s) => `${id(s)} | ${many(on(s).length, 'pod', 'pods')}`);
  add('Services que apontam para uma porta que os pods não têm', (services ?? []).flatMap((s) => { const names = new Set(on(s).flatMap((p) => p.spec.containers.flatMap((c) => (c.ports ?? []).map((x) => x.name)))); return on(s).length ? (s.spec.ports ?? []).filter((x) => typeof x.targetPort === 'string' && !/^\d+$/.test(x.targetPort) && !names.has(x.targetPort)).map((x) => ({ s, x })) : []; }), ({ s, x }) => `${id(s)} | porta ${x.port} → "${x.targetPort}"`);
  add('Ingress que leva a um Service que não existe', lost(ingresses, services), ({ i, n }) => `${id(i)} | Service ${n}`);
  add('Ingress que usa uma porta que o Service não tem', (ingresses ?? []).flatMap((i) => routes(i).map((r) => ({ i, r, s: by.get(`${i.metadata.namespace}/${r.to.name}`) }))).filter(({ r, s }) => s && r.to.port && !(s.spec.ports ?? []).some((x) => (r.to.port.name ? x.name === r.to.port.name : x.port === r.to.port.number))), ({ i, r }) => `${id(i)} | ${r.host}${r.path} → ${r.to.name}:${r.to.port.name ?? r.to.port.number}`);
  add('Mesmo endereço em mais de um Ingress', [...Map.groupBy((ingresses ?? []).flatMap((i) => routes(i).map((r) => ({ i, at: `${r.host}${r.path}`, cls: i.spec.ingressClassName ?? '' }))), (x) => `${x.cls} ${x.at}`).values()].filter((l) => new Set(l.map((x) => id(x.i))).size > 1), (l) => `${l[0].at} | ${[...new Set(l.map((x) => id(x.i)))].join(', ')}`);
  add('LoadBalancer sem endereço', (services ?? []).filter((s) => s.spec.type === 'LoadBalancer' && !s.status?.loadBalancer?.ingress?.length), id);
  add('Abertos para fora do cluster', (services ?? []).filter((s) => ['LoadBalancer', 'NodePort'].includes(s.spec.type) || s.spec.externalIPs?.length), (s) => `${id(s)} | ${s.spec.type}${/internal/i.test(JSON.stringify(s.metadata.annotations ?? {})) ? ', com anotação de rede interna' : ''} | portas ${(s.spec.ports ?? []).map((x) => x.port).join(', ')}${s.spec.loadBalancerSourceRanges?.length ? ' | só para origens listadas' : ''}`, 25);
  add('Ingress sem TLS', (ingresses ?? []).filter((i) => !i.spec?.tls?.length), (i) => `${id(i)} | ${[...new Set(routes(i).map((r) => r.host))].join(', ')}`);
  if (policies && pods) { const has = new Set(policies.map((p) => p.metadata.namespace)), spaces = [...new Set(pods.map((p) => p.metadata.namespace))].filter((n) => !SYSTEM.test(n) && !has.has(n)); if (spaces.length) out.push('', `Namespaces com pods e sem nenhuma NetworkPolicy: ${spaces.length}${spaces.length > 30 ? '' : `, ${spaces.join(', ')}`}.`); }
  return out.length ? ['O que a ferramenta já cruzou:', ...out, '', '## Lista completa'] : [];
}

// ---------- mudanças ----------
const place = (t) => (t ? `${t.kind} ${t.ns ? `${t.ns}/` : ''}${t.name}` : '');
/** data: a resposta de incidents.mjs; loads: [{ kind, o }]. */
export function changesText(data, loads, now) {
  const all = data.timeline.filter((i) => i.type === 'mudanca'), rows = new Map(); // o HPA e os controladores repetem a mesma mudança muitas vezes
  for (const i of all) { const key = JSON.stringify([i.key, i.title, i.rollback === undefined ? '' : i.at]), r = rows.get(key); if (r) { r.n += i.count ?? 1; if (at(i.at) > at(r.at)) Object.assign(r, { at: i.at, detail: i.detail }); } else rows.set(key, { ...i, n: i.count ?? 1 }); }
  const list = [...rows.values()].sort((a, b) => at(b.at) - at(a.at)), line = (i) => `${time(i.at)}, ${since(i.at, now)} | ${[place(i.target), i.title].filter(Boolean).join(' | ')}${i.n > 1 ? ` (${i.n} vezes, esta a última)` : ''}${i.detail ? `: ${flat(i.detail, 300)}` : ''}`;
  const rolling = loads.flatMap(({ kind, o }) => {
    const s = o.status ?? {}, stop = (s.conditions ?? []).find((c) => c.type === 'Progressing' && c.status === 'False'), want = o.spec?.replicas ?? s.desiredNumberScheduled ?? 0, fresh = s.updatedReplicas ?? s.updatedNumberScheduled;
    return stop ? [`${kind} ${id(o)} | PARADA: ${flat(stop.message)}${by(o)}`] : kind !== 'CronJob' && fresh !== undefined && fresh < want ? [`${kind} ${id(o)} | ${fresh} de ${want} pods na versão nova${by(o)}`] : [];
  });
  const after = data.problems.filter((p) => p.suspects?.length), day = list.filter((i) => now - at(i.at) < DAY), week = list.filter((i) => now - at(i.at) >= DAY);
  return [`${many(day.length, 'mudança', 'mudanças')} nas últimas 24 h e ${week.length} nos 6 dias anteriores. Horários no fuso de quem lê. O cluster só guarda eventos por cerca de uma hora: o que é mais antigo vem dos deploys, ConfigMaps e Secrets.`,
    ...part('Problemas que começaram depois de uma mudança', after, (p) => `${p.title} em ${place(p.target)}, desde ${time(p.since)} | antes: ${p.suspects.slice(0, 3).map((s) => `${time(s.at)} ${s.title}${s.target ? ` em ${place(s.target)}` : ''}${s.detail ? ` (${flat(s.detail, 160)})` : ''}`).join('; ')}`),
    ...part('Trocas de versão em andamento ou paradas', rolling, (t) => t), ...part('Últimas 24 h', day, line, 60), ...part('De 1 a 7 dias atrás', week, line, 40)].join('\n');
}

// ---------- sem uso ----------
/** Candidatos a limpeza, e não uma ordem para apagar. spaces: todos os namespaces, só na leitura do cluster inteiro. */
export function unusedText({ loads, pods, services, ingresses, pvcs, pvs, hpas, jobs, spaces }, now) {
  const mine = (l) => (l ?? []).filter((o) => !SYSTEM.test(o.metadata.namespace ?? '')), age = (o) => `criado ${since(o.metadata.creationTimestamp, now)}${by(o)}`, exists = new Set(loads.map(({ kind, o }) => `${kind} ${id(o)}`));
  const zero = loads.filter(({ kind, o }) => ['Deployment', 'StatefulSet'].includes(kind) && o.spec?.replicas === 0 && !SYSTEM.test(o.metadata.namespace)), asleep = new Set((hpas ?? []).filter((h) => h.metadata.labels?.['scaledobject.keda.sh/name']).map((h) => `${h.spec.scaleTargetRef?.kind} ${h.metadata.namespace}/${h.spec.scaleTargetRef?.name}`));
  const spare = loose(pvcs, pods), gone = freed(pvs), old = mine(jobs).filter((j) => over(j) && !cronOf(j) && now - at(over(j).lastTransitionTime) > 7 * DAY), dead = mine(pods).filter((p) => done(p) && !p.metadata.ownerReferences?.some((r) => r.kind === 'Job'));
  const busy = new Set((pods ?? []).map((p) => p.metadata.namespace)), keep = /^(default|kube-public|kube-node-lease)$/;
  const body = [
    ...part('Aplicações com zero réplicas', zero, ({ kind, o }) => `${kind} ${id(o)} | ${age(o)}${asleep.has(`${kind} ${id(o)}`) ? ' | o KEDA liga quando há demanda: está em uso' : ''}`), ...part('CronJobs suspensos', loads.filter(({ kind, o }) => kind === 'CronJob' && o.spec.suspend), ({ o }) => `${id(o)} | ${age(o)}`),
    ...part(`Discos que nenhum pod usa agora, ${sum(spare, claimSize)} no total`, spare, (v) => claim(v, now)), ...part('Discos soltos (PersistentVolume)', gone, (v) => disk(v, now)),
    ...part('Services sem nenhum pod', empty(mine(services), pods), (s) => `${id(s)} | ${s.spec.type ?? 'ClusterIP'}${s.spec.type === 'LoadBalancer' ? ', que costuma ser cobrado' : ''}${resting(s, loads)} | ${age(s)}`), ...part('Ingress que leva a um Service que não existe', lost(mine(ingresses), services), ({ i, n }) => `${id(i)} | Service ${n} | ${age(i)}`),
    ...part('HPAs de algo que não existe', (hpas ?? []).filter((h) => ['Deployment', 'StatefulSet'].includes(h.spec.scaleTargetRef?.kind) && !exists.has(`${h.spec.scaleTargetRef.kind} ${h.metadata.namespace}/${h.spec.scaleTargetRef.name}`)), (h) => `${id(h)} | alvo ${h.spec.scaleTargetRef.kind} ${h.spec.scaleTargetRef.name}`),
    ...part('Namespaces sem nenhum pod', pods && spaces ? spaces.filter((n) => !busy.has(n.metadata.name) && !SYSTEM.test(n.metadata.name) && !keep.test(n.metadata.name)) : [], (n) => `${n.metadata.name} | ${age(n)}`, 40),
    ...part('Jobs avulsos terminados há mais de 7 dias, por namespace', tally(old, (j) => j.metadata.namespace), ([ns, n]) => `${ns} | ${n}`), ...part('Pods que já terminaram e continuam listados, por namespace', tally(dead, (p) => p.metadata.namespace), ([ns, n]) => `${ns} | ${n}`)];
  return ['São candidatos: não estar em uso agora não prova que ninguém precisa. ConfigMaps e Secrets não entram, porque uma aplicação pode lê-los pela API sem deixar rastro.', ...(body.length ? body : ['Nada parece sobrando.']),
    ...unread({ pods, Services: services, 'pedidos de volume': pvcs, PersistentVolumes: pvs, Jobs: jobs, HPAs: hpas })].join('\n');
}

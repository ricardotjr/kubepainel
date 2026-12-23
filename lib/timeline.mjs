// Linha do tempo: junta deploys, configuração, quedas e eventos em ordem, e diz o que mudou antes de cada problema.
import { indexOwners, ms, refKey } from './diagnose.mjs';
import { stringify } from './json.mjs';

const MIN = 60_000, DAY = 1440 * MIN, KEEP = 7 * DAY, MAX = 2000;
const NOISE_CM = new Set(['kube-root-ca.crt', 'openshift-service-ca.crt', 'istio-ca-root-cert', 'cluster-autoscaler-status']);
const same = (a, b) => stringify(a ?? null) === stringify(b ?? null);
const list = (names, n = 6) => (names.length > n ? `${names.slice(0, n).join(', ')} e mais ${names.length - n}` : names.join(', '));

/** O que mudou entre duas versões do pod. Variáveis e argumentos aparecem só pelo nome: o valor pode ser uma senha. */
export function templateDiff(a = {}, b = {}) {
  const out = [], x = a.spec ?? {}, y = b.spec ?? {}, ann = (t) => t.metadata?.annotations ?? {}, RESTART = 'kubectl.kubernetes.io/restartedAt';
  for (const field of ['initContainers', 'containers']) {
    const before = new Map((x[field] ?? []).map((c) => [c.name, c])), after = new Map((y[field] ?? []).map((c) => [c.name, c]));
    for (const [name] of before) if (!after.has(name)) out.push(`${name}: container removido`);
    for (const [name, c] of after) {
      const o = before.get(name), say = (t) => out.push(`${name}: ${t}`);
      if (!o) { say(`container incluído (${c.image})`); continue; }
      if (o.image !== c.image) say(`imagem ${o.image} → ${c.image}`);
      const env = (k) => new Map((k.env ?? []).map((e) => [e.name, e])), e1 = env(o), e2 = env(c);
      const added = [...e2.keys()].filter((k) => !e1.has(k)), gone = [...e1.keys()].filter((k) => !e2.has(k)), changed = [...e2.keys()].filter((k) => e1.has(k) && !same(e1.get(k), e2.get(k)));
      if (changed.length) say(`variáveis alteradas: ${list(changed)}`);
      if (added.length) say(`variáveis incluídas: ${list(added)}`);
      if (gone.length) say(`variáveis removidas: ${list(gone)}`);
      if (!same(o.envFrom, c.envFrom)) say('origem das variáveis (envFrom) alterada');
      if (!same(o.command, c.command) || !same(o.args, c.args)) say('comando ou argumentos alterados');
      for (const [k, label] of [['requests', 'pedido'], ['limits', 'limite']]) for (const [r, what] of [['cpu', 'CPU'], ['memory', 'memória']]) {
        const v1 = o.resources?.[k]?.[r], v2 = c.resources?.[k]?.[r];
        if (!same(v1, v2)) say(`${label} de ${what} ${v1 ?? 'nenhum'} → ${v2 ?? 'nenhum'}`);
      }
      for (const p of ['liveness', 'readiness', 'startup']) if (!same(o[`${p}Probe`], c[`${p}Probe`])) say(`verificação ${p} ${!o[`${p}Probe`] ? 'incluída' : !c[`${p}Probe`] ? 'removida' : 'alterada'}`);
      if (!same(o.ports, c.ports)) say('portas alteradas');
      if (!same(o.volumeMounts, c.volumeMounts)) say('volumes montados alterados');
      if (!same(o.securityContext, c.securityContext)) say('permissões do container (securityContext) alteradas');
    }
  }
  if (!same(x.volumes, y.volumes)) out.push('volumes alterados');
  if (!same(x.serviceAccountName, y.serviceAccountName)) out.push(`ServiceAccount ${x.serviceAccountName ?? 'default'} → ${y.serviceAccountName ?? 'default'}`);
  if (['nodeSelector', 'affinity', 'tolerations', 'topologySpreadConstraints', 'priorityClassName'].some((k) => !same(x[k], y[k]))) out.push('regras de agendamento alteradas');
  if (!same(x.imagePullSecrets, y.imagePullSecrets)) out.push('credencial de imagem alterada');
  if (ann(a)[RESTART] !== ann(b)[RESTART] && ann(b)[RESTART]) out.push('reinício pedido (rollout restart)');
  const notes = [...new Set([...Object.keys(ann(a)), ...Object.keys(ann(b))])].filter((k) => k !== RESTART && ann(a)[k] !== ann(b)[k]);
  if (notes.length) out.push(notes.some((k) => /checksum|hash/i.test(k)) ? 'configuração com conteúdo novo (checksum)' : `anotações alteradas: ${list(notes, 3)}`);
  return out.length ? out : ['outros campos do pod'];
}

/** Versões guardadas de cada workload: ReplicaSets no Deployment, ControllerRevisions no StatefulSet e no DaemonSet. */
function deploys(snap, own) {
  const groups = new Map(), put = (target, v) => { const k = refKey(target); if (!groups.has(k)) groups.set(k, { target, list: [] }); groups.get(k).list.push(v); };
  for (const r of snap.replicasets ?? []) {
    const target = own.ofRef({ kind: 'ReplicaSet', name: r.metadata.name, ns: r.metadata.namespace }), a = r.metadata.annotations ?? {};
    const rev = Number(a['deployment.kubernetes.io/revision'] ?? a['rollout.argoproj.io/revision']);
    if (target.kind !== 'ReplicaSet' && rev) put(target, { rev, at: r.metadata.creationTimestamp, template: r.spec.template });
  }
  for (const r of snap.controllerrevisions ?? []) {
    const o = r.metadata.ownerReferences?.find((x) => x.controller), template = r.data?.spec?.template;
    if (o && template) put({ kind: o.kind, gv: o.apiVersion, name: o.name, ns: r.metadata.namespace }, { rev: Number(r.revision), at: r.metadata.creationTimestamp, template });
  }
  const live = new Map((snap.deployments ?? []).map((d) => [`Deployment/${d.metadata.namespace}/${d.metadata.name}`, d]));
  return [...groups.values()].flatMap(({ target, list: revs }) => revs.sort((a, b) => a.rev - b.rev).map((v, i) => {
    const prev = revs[i - 1], base = { type: 'mudanca', target, key: refKey(target) };
    if (!prev) return { ...base, at: v.at, title: v.rev === 1 ? 'Primeira versão' : `Deploy da revisão ${v.rev}`, detail: v.rev === 1 ? '' : 'A revisão anterior não está mais guardada para comparar.' };
    const detail = templateDiff(prev.template, v.template).join('; ');
    // Voltar a uma versão antiga reaproveita o registro dela, com a data antiga. O fim do deploy é a hora mais próxima.
    const back = i === revs.length - 1 && ms(v.at) < ms(prev.at), when = back && live.get(refKey(target))?.status?.conditions?.find((c) => c.type === 'Progressing')?.lastUpdateTime;
    return back ? { ...base, at: when || prev.at, title: `Volta a uma versão anterior, agora revisão ${v.rev}`, detail: `${detail}. Horário aproximado` } : { ...base, at: v.at, title: `Deploy da revisão ${v.rev}`, detail, rollback: i === revs.length - 1 };
  }));
}

/** Só metadados: nem as listas de ConfigMap nem as de Secret trazem valores para cá. */
function configs(snap) {
  const out = [];
  for (const [res, kind] of [['configmaps', 'ConfigMap'], ['secrets', 'Secret']]) for (const { metadata: m } of snap[res] ?? []) {
    const l = m.labels ?? {}, a = m.annotations ?? {}, target = { kind, gv: 'v1', name: m.name, ns: m.namespace }, key = refKey(target);
    if (l.owner === 'helm' && l.name && l.version) {
      const failed = l.status === 'failed';
      out.push({ at: m.creationTimestamp, type: failed ? 'falha' : 'mudanca', title: `Helm: ${l.name}, revisão ${l.version}${failed ? ' falhou' : /^pending/.test(l.status) ? ' não terminou' : ''}`, detail: '', target: null, key: `Helm/${m.namespace}/${l.name}`, ns: m.namespace });
      continue;
    }
    if (NOISE_CM.has(m.name) || a['control-plane.alpha.kubernetes.io/leader'] || a['kubernetes.io/service-account.name']) continue;
    out.push({ at: m.creationTimestamp, type: 'mudanca', title: `${kind} criado`, detail: '', target, key });
    const edit = (m.managedFields ?? []).filter((f) => !f.subresource && f.time && f.fieldsV1 && ('f:data' in f.fieldsV1 || 'f:binaryData' in f.fieldsV1)).sort((x, y) => ms(y.time) - ms(x.time))[0];
    if (edit && ms(edit.time) - ms(m.creationTimestamp) > 5000) out.push({ at: edit.time, type: 'mudanca', title: `${kind} alterado`, detail: `Por ${edit.manager}`, target, key });
  }
  return out;
}

function crashes(snap, own) {
  const out = [];
  for (const p of snap.pods ?? []) {
    const target = { kind: 'Pod', gv: 'v1', name: p.metadata.name, ns: p.metadata.namespace }, key = refKey(own.ofPod(p));
    for (const s of [...(p.status?.initContainerStatuses ?? []), ...(p.status?.containerStatuses ?? [])]) {
      for (const t of [s.lastState?.terminated, s.state?.terminated]) {
        if (!t?.finishedAt || t.exitCode === 0) continue;
        out.push({ at: t.finishedAt, type: 'falha', title: t.reason === 'OOMKilled' ? `Container ${s.name} morto por falta de memória` : `Container ${s.name} caiu com código ${t.exitCode}`, detail: s.restartCount ? `Reinícios até agora: ${s.restartCount}` : '', target, key });
      }
    }
  }
  return out;
}

const REASONS = {
  __proto__: null, // o motivo vem do cluster: "constructor" não pode achar nada aqui
  BackOff: 'Em espera antes de tentar de novo', Unhealthy: 'Verificação de saúde falhou', FailedScheduling: 'Pod não coube em nenhum nó', Failed: 'Falha ao iniciar o container', FailedMount: 'Volume não montou', FailedAttachVolume: 'Volume não foi ligado ao nó',
  FailedCreatePodSandBox: 'Rede do pod não foi criada', FailedCreate: 'Criação de pod recusada', Evicted: 'Pod despejado do nó', Preempted: 'Pod removido para dar lugar a outro', Killing: 'Container encerrado', NodeNotReady: 'Nó deixou de responder', NodeReady: 'Nó pronto',
  ScalingReplicaSet: 'Quantidade de pods alterada', SuccessfulRescale: 'HPA mudou a quantidade de pods', TriggeredScaleUp: 'Autoscaler pediu mais nós', NodeNotSchedulable: 'Nó fechado para novos pods', NodeSchedulable: 'Nó reaberto para pods',
  Scheduled: 'Pod recebeu um nó', Pulling: 'Baixando imagem', Pulled: 'Imagem pronta no nó', Created: 'Container criado', Started: 'Container iniciado', SuccessfulCreate: 'Pod criado', SuccessfulDelete: 'Pod removido', BackoffLimitExceeded: 'Job esgotou as tentativas', DeadlineExceeded: 'Job passou do tempo máximo',
};
const FAIL = new Set(['NodeNotReady', 'Evicted', 'Preempted']), CHANGE = new Set(['ScalingReplicaSet', 'SuccessfulRescale', 'NodeNotSchedulable', 'NodeSchedulable', 'TriggeredScaleUp']);
function fromEvents(snap, own, revs) {
  const byKey = Map.groupBy(revs, (d) => d.key);
  return (snap.events ?? []).filter((e) => e.kind && e.name).map((e) => {
    const owner = own.ofRef(e), key = refKey(owner), at = e.first ?? e.last;
    const rollout = e.reason === 'ScalingReplicaSet' && byKey.get(key)?.some((d) => ms(at) - ms(d.at) > -MIN && ms(at) - ms(d.at) < 15 * MIN); // o próprio deploy já aparece
    const type = e.type === 'Warning' || FAIL.has(e.reason) ? 'falha' : CHANGE.has(e.reason) && !rollout ? 'mudanca' : 'normal';
    const alive = e.kind !== 'Pod' || own.hasPod(e.ns, e.name);
    return { at, last: e.last, type, title: REASONS[e.reason] ?? e.reason ?? 'Evento', reason: e.reason, detail: e.message.replace(/\s+/g, ' ').slice(0, 400), count: Number(e.count) || 1, key, target: alive ? { kind: e.kind, gv: e.gv, name: e.name, ns: e.ns } : owner.gone ? null : owner, who: e.name };
  });
}

function nodes(snap) {
  return (snap.nodes ?? []).flatMap((n) => {
    const r = n.status?.conditions?.find((c) => c.type === 'Ready'), target = { kind: 'Node', gv: 'v1', name: n.metadata.name, ns: '' }, key = refKey(target), born = { at: n.metadata.creationTimestamp, type: 'normal', title: 'Nó entrou no cluster', detail: '', target, key };
    if (!r) return [born];
    if (r.status !== 'True') return [born, { at: r.lastTransitionTime, type: 'falha', title: 'Nó deixou de responder', detail: r.message ?? '', target, key }];
    return ms(r.lastTransitionTime) - ms(n.metadata.creationTimestamp) > 15 * MIN ? [born, { at: r.lastTransitionTime, type: 'normal', title: 'Nó voltou a responder', detail: '', target, key }] : [born];
  });
}

/** Junta repetições do mesmo acontecimento no mesmo componente, com intervalo menor que 10 minutos. */
function merge(items) {
  const open = new Map(), out = [];
  for (const i of items.sort((a, b) => ms(a.at) - ms(b.at))) {
    const id = `${i.type}|${i.key}|${i.title}`, g = open.get(id), who = i.who ?? i.target?.name;
    if (g && i.type !== 'mudanca' && ms(i.at) - ms(g.last) < 10 * MIN) {
      g.count += i.count ?? 1; g.who.add(who);
      if (ms(i.last ?? i.at) >= ms(g.last)) { g.last = i.last ?? i.at; g.detail = i.detail || g.detail; g.target = i.target ?? g.target; }
      continue;
    }
    const n = { ...i, last: i.last ?? i.at, count: i.count ?? 1, who: new Set([who]) };
    open.set(id, n); out.push(n);
  }
  return out;
}

export function changes(snap) {
  const own = indexOwners(snap), revs = deploys(snap, own);
  return { own, revs, all: [...revs, ...configs(snap)] };
}

/** Mudanças no componente, ou na configuração que ele usa, nas 24 h antes do início do problema. A mais próxima vem primeiro. */
export function suspects(problem, all) {
  if (!problem.since) return [];
  const start = ms(problem.since), keys = new Set([refKey(problem.target), ...(problem.refs ?? [])]);
  return all.filter((c) => c.type === 'mudanca' && keys.has(c.key) && ms(c.at) <= start + 2 * MIN && ms(c.at) >= start - DAY)
    .reverse().sort((a, b) => ms(b.at) - ms(a.at)).slice(0, 3).map(({ at, title, detail, target, rollback }) => ({ at, title, detail, target, rollback }));
}

export function timeline(snap, problems, now = Date.now(), known = changes(snap)) {
  const { own, revs, all } = known;
  const starts = problems.filter((p) => p.since && !p.ok && !p.lastOnly).map((p) => ({ at: p.since, type: 'inicio', title: `Começou: ${p.title}`, detail: p.cause, target: p.target, key: refKey(p.target) }));
  const items = merge([...all, ...crashes(snap, own), ...fromEvents(snap, own, revs), ...nodes(snap)]).concat(starts.map((s) => ({ ...s, last: s.at, count: 1, who: new Set() })))
    .filter((i) => now - ms(i.last) < KEEP).sort((a, b) => ms(b.at) - ms(a.at) || (a.type === 'inicio' ? -1 : 1));
  const shown = items.length > MAX ? items.filter((i) => i.type !== 'normal').slice(0, MAX) : items;
  return { cut: shown.length < items.length, items: shown.map(({ who, reason, ...i }) => ({ ...i, reason, objects: who.size })) };
}

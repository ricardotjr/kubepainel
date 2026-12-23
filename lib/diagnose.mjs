// Regras do diagnóstico: recebem o que foi lido do cluster e devolvem os problemas, com causa provável, evidência e próximo passo.
// Não acessam a rede nem o relógio, para poderem ser testadas com exemplos.
import { HIGH, against, measure, percent, share } from '../public/usage.js';

const SEC = 1000, MIN = 60 * SEC, DAY = 1440 * MIN;
const SLOW_START = 90 * SEC; // antes disso, um pod que ainda não está pronto é só um pod subindo
export const ms = (t) => (t ? Date.parse(t) : NaN);
const earliest = (...ts) => ts.filter((t) => !Number.isNaN(ms(t))).sort((a, b) => ms(a) - ms(b))[0];
const cut = (s, n = 400) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
const plural = (n, one, more) => `${n} ${n === 1 ? one : more}`;
export const refKey = (r) => `${r.kind}/${r.ns}/${r.name}`;
const refTo = (kind, gv, o) => ({ kind, gv, name: o.metadata.name, ns: o.metadata.namespace ?? '' });
const condition = (o, type) => o.status?.conditions?.find((c) => c.type === type);
const controller = (o) => o.metadata.ownerReferences?.find((r) => r.controller) ?? o.metadata.ownerReferences?.[0];

/** Quem é dono de quê: do pod até o Deployment, inclusive de pods que já sumiram e só aparecem em eventos. */
export function indexOwners(snap) {
  const id = (o) => `${o.metadata.namespace}/${o.metadata.name}`;
  const rs = new Map((snap.replicasets ?? []).map((o) => [id(o), o])), pods = new Map((snap.pods ?? []).map((o) => [id(o), o]));
  const known = (list) => new Set((list ?? []).map(id));
  const sts = known(snap.statefulsets), ds = known(snap.daemonsets), jobs = known(snap.jobs);
  const ofReplicaSet = (ns, name) => {
    const o = rs.get(`${ns}/${name}`), own = o && controller(o);
    return own ? { kind: own.kind, gv: own.apiVersion, name: own.name, ns } : { kind: 'ReplicaSet', gv: 'apps/v1', name, ns };
  };
  const ofPod = (pod) => {
    const own = controller(pod), ns = pod.metadata.namespace;
    if (!own || own.kind === 'Node') return refTo('Pod', 'v1', pod);
    return own.kind === 'ReplicaSet' ? ofReplicaSet(ns, own.name) : { kind: own.kind, gv: own.apiVersion, name: own.name, ns };
  };
  const ofRef = ({ kind, gv, name, ns }) => {
    if (kind === 'ReplicaSet') return ofReplicaSet(ns, name);
    if (kind !== 'Pod') return { kind, gv, name, ns };
    const pod = pods.get(`${ns}/${name}`);
    if (pod) return ofPod(pod);
    const parent = name.replace(/-[^-]+$/, ''), at = `${ns}/${parent}`;
    if (rs.has(at)) return ofReplicaSet(ns, parent);
    if (sts.has(at)) return { kind: 'StatefulSet', gv: 'apps/v1', name: parent, ns };
    if (ds.has(at)) return { kind: 'DaemonSet', gv: 'apps/v1', name: parent, ns };
    if (jobs.has(at)) return { kind: 'Job', gv: 'batch/v1', name: parent, ns };
    return { kind, gv, name, ns, gone: true };
  };
  return { ofPod, ofRef, hasPod: (ns, name) => pods.has(`${ns}/${name}`) };
}

/** ConfigMaps e Secrets que o pod usa, como chaves "Kind/ns/nome". */
export function configRefs(spec = {}, ns) {
  const out = new Set(), cm = (n) => n && out.add(`ConfigMap/${ns}/${n}`), sec = (n) => n && out.add(`Secret/${ns}/${n}`);
  for (const c of [...(spec.initContainers ?? []), ...(spec.containers ?? [])]) {
    for (const e of c.envFrom ?? []) { cm(e.configMapRef?.name); sec(e.secretRef?.name); }
    for (const e of c.env ?? []) { cm(e.valueFrom?.configMapKeyRef?.name); sec(e.valueFrom?.secretKeyRef?.name); }
  }
  for (const v of spec.volumes ?? []) {
    cm(v.configMap?.name); sec(v.secret?.secretName);
    for (const s of v.projected?.sources ?? []) { cm(s.configMap?.name); sec(s.secret?.name); }
  }
  for (const s of spec.imagePullSecrets ?? []) sec(s.name);
  return [...out];
}

const probeText = (p) => {
  if (!p) return '';
  const what = p.httpGet ? `${p.httpGet.scheme === 'HTTPS' ? 'HTTPS' : 'HTTP'} na porta ${p.httpGet.port}, caminho ${p.httpGet.path ?? '/'}`
    : p.tcpSocket ? `conexão na porta ${p.tcpSocket.port}` : p.grpc ? `gRPC na porta ${p.grpc.port}` : p.exec ? 'comando no container' : 'verificação';
  return `${what}; a cada ${p.periodSeconds ?? 10} s, limite de ${p.timeoutSeconds ?? 1} s, ${plural(p.failureThreshold ?? 3, 'falha', 'falhas seguidas')}`;
};
function probeCause(message) {
  const code = /statuscode: (\d+)/i.exec(message)?.[1];
  if (code === '404') return 'o caminho configurado não existe na aplicação (404)';
  if (code === '401' || code === '403') return `a aplicação exige autenticação no caminho da verificação (${code})`;
  if (code) return `a aplicação responde com erro ${code}`;
  if (/connection refused/i.test(message)) return 'nada atende na porta configurada: a aplicação ainda não subiu, travou ou usa outra porta';
  if (/deadline exceeded|timeout|timed out/i.test(message)) return 'a aplicação demora mais que o limite para responder';
  return '';
}

function imageIssue(c, w, evs, pod) {
  const ev = evs.find((e) => e.reason === 'Failed' && e.message.includes('pull') && e.message.includes(c.image)) ?? evs.find((e) => e.reason === 'Failed' && /pull/i.test(e.message));
  const text = `${w.message ?? ''} ${ev?.message ?? ''}`, pulls = pod.spec.imagePullSecrets?.map((s) => s.name) ?? [];
  let cause = 'O nó não conseguiu baixar a imagem.', next = 'Leia a mensagem do registro, em Evidência, e confira o nome da imagem.';
  if (w.reason === 'InvalidImageName') { cause = 'O nome da imagem está escrito de forma inválida.'; next = 'Corrija o campo image do container.'; }
  else if (w.reason === 'ErrImageNeverPull') { cause = 'A imagem não está no nó, e imagePullPolicy: Never impede o download.'; next = 'Troque a política para IfNotPresent.'; }
  else if (/toomanyrequests|rate limit|\b429\b/i.test(text)) { cause = 'O registro bloqueou por excesso de downloads.'; next = 'Espere o limite renovar, use uma credencial ou um espelho da imagem.'; }
  else if (/may require|does not exist or/i.test(text)) { cause = 'O repositório não existe ou exige credencial; o registro não diz qual dos dois.'; next = 'Confira o nome do repositório e a credencial de imagem do pod.'; }
  else if (/unauthorized|denied|forbidden|authentication required|\b40[13]\b/i.test(text)) { cause = 'O registro recusou a credencial.'; next = 'Confira se a credencial de imagem do pod é válida e tem acesso ao repositório.'; }
  else if (/not found|manifest unknown|notfound/i.test(text)) { cause = 'A imagem ou a tag não existe no registro.'; next = 'Confira se a tag foi publicada e se o nome está certo.'; }
  else if (/no such host|timeout|timed out|connection refused|x509|certificate|unreachable/i.test(text)) { cause = 'O nó não conseguiu falar com o registro.'; next = 'Confira DNS, saída de rede e certificado do registro a partir dos nós.'; }
  return { code: 'imagem', title: 'Imagem não baixa', cause, next: [next], since: earliest(ev?.first, pod.metadata.creationTimestamp),
    evidence: [`Imagem: ${c.image}`, cut(ev?.message || w.message), pulls.length ? `Credencial de imagem do pod: ${pulls.join(', ')}` : 'O pod não tem credencial de imagem (imagePullSecrets)'] };
}

function configIssue(w, evs, pod) {
  const missing = /(secret|configmap) "([^"]+)" not found/i.exec(w.message), noKey = /couldn't find key (\S+) in (ConfigMap|Secret) (\S+)/i.exec(w.message);
  const cause = missing ? `O pod usa o ${/secret/i.test(missing[1]) ? 'Secret' : 'ConfigMap'} ${missing[2]}, que não existe neste namespace.`
    : noKey ? `Falta a chave ${noKey[1]} no ${noKey[2]} ${noKey[3].replace(/[,.]$/, '')}.` : 'A configuração do container não pôde ser montada.';
  return { code: 'configuracao', title: missing || noKey ? 'Configuração que não existe' : 'Configuração inválida', cause, evidence: [cut(w.message)],
    next: [missing || noKey ? 'Crie o que falta ou corrija o nome no manifesto. O pod sobe sozinho em seguida.' : 'Corrija o campo citado na mensagem.'], since: pod.metadata.creationTimestamp };
}

const EXITS = {
  __proto__: null,
  0: ['Container termina sozinho', 'O processo terminou sem erro, mas este componente precisa que ele fique rodando.', 'Confira o comando do container. Se for uma tarefa que termina, use um Job.'],
  126: ['Container não inicia', 'O comando existe, mas não pode ser executado (código 126).', 'Confira a permissão de execução do arquivo dentro da imagem.'],
  127: ['Container não inicia', 'O comando não existe na imagem (código 127).', 'Confira command e args e o conteúdo da imagem.'],
  134: ['Processo abortado', 'O processo abortou a si mesmo (código 134).', 'Veja no log a mensagem anterior ao aborto.'],
  139: ['Processo quebrou', 'Acesso inválido à memória (código 139).', 'Confira bibliotecas nativas e se a imagem é da mesma arquitetura do nó.'],
};
function crashIssue(c, s, t, evs, pod) {
  const limit = c.resources?.limits?.memory, finished = ms(t.finishedAt);
  const backoff = evs.find((e) => e.reason === 'BackOff' && /restart/i.test(e.message) && (e.message.includes(`container ${c.name} `) || pod.spec.containers.length === 1));
  const kill = evs.find((e) => e.reason === 'Killing' && e.message.includes(`ontainer ${c.name} failed`) && !(Math.abs(ms(e.last) - finished) > 5 * MIN));
  // Sem o evento da primeira queda, só se conhece a última: o problema pode ter começado bem antes.
  const base = { code: 'queda', log: true, since: earliest(backoff?.first, kill?.first, t.finishedAt), lastOnly: s.restartCount > 1 && !backoff && !kill, evidence: [] };
  const restarts = s.restartCount ? `${plural(Number(s.restartCount), 'reinício', 'reinícios')}` : '';
  const facts = [[`Código de saída ${t.exitCode}${t.reason && !/^(Error|Completed)$/.test(t.reason) ? ` (${t.reason})` : ''}`, restarts].filter(Boolean).join(', ')];
  if (t.message) facts.push(cut(t.message));
  if (t.reason === 'OOMKilled') {
    return { ...base, code: 'memoria', title: 'Faltou memória', evidence: [`Limite de memória: ${limit ?? 'nenhum'}`, ...facts],
      cause: limit ? `O container passou do limite de memória de ${limit} e foi morto (OOMKilled).` : 'O nó ficou sem memória e matou o container, que não tem limite definido (OOMKilled).',
      next: [limit ? 'Veja se o consumo cresceu com a última versão. Se o uso for legítimo, aumente o limite de memória.' : 'Defina pedido e limite de memória para o container.'] };
  }
  if (kill) {
    const kind = /failed (\w+) probe/.exec(kill.message)?.[1] ?? 'liveness', probe = c[`${kind}Probe`];
    const why = evs.find((e) => e.reason === 'Unhealthy' && new RegExp(`^${kind} probe`, 'i').test(e.message)), reason = probeCause(why?.message ?? '');
    return { ...base, code: `verificacao-${kind}`, title: `Reiniciado pela verificação ${kind}`, evidence: [why && cut(why.message), probe && `Configuração: ${probeText(probe)}`, ...facts].filter(Boolean),
      cause: `O Kubernetes reiniciou o container porque a verificação ${kind} falhou${reason ? `: ${reason}` : ''}.`,
      next: [kind === 'startup' ? 'Se a aplicação só demora para subir, aumente failureThreshold da verificação startup.' : 'Confira no log por que a aplicação parou de responder. Se ela só demora para subir, use uma verificação startup.'] };
  }
  if (/ContainerCannotRun|StartError/.test(t.reason ?? '') || t.exitCode === 128) {
    return { ...base, code: 'inicio', title: 'Container não inicia', cause: 'O container nem chegou a iniciar.', evidence: facts, next: ['Confira command, args e os volumes montados.'] };
  }
  const known = EXITS[t.exitCode];
  if (known) return { ...base, title: known[0], cause: known[1], next: [known[2]], evidence: facts };
  if (t.exitCode === 137) return { ...base, title: 'Container morto', cause: 'O processo foi encerrado à força (código 137): não parou no prazo ou faltou memória no nó.', next: ['Confira a memória do nó e se a aplicação trata o sinal de encerramento.'], evidence: facts };
  if (t.exitCode === 143) return { ...base, title: 'Container encerrado de fora', cause: 'O processo recebeu um pedido de encerramento (código 143).', next: ['Veja na linha do tempo o que aconteceu no mesmo horário.'], evidence: facts };
  return { ...base, title: 'Processo encerra com erro', cause: `A aplicação encerrou com erro (código ${t.exitCode}).`, next: ['Leia o fim do log do container que caiu.'], evidence: facts };
}

const SCHED = [
  [/insufficient cpu/i, 'falta CPU livre', 'Reduza o pedido de CPU, libere espaço ou inclua nós.'],
  [/insufficient memory/i, 'falta memória livre', 'Reduza o pedido de memória, libere espaço ou inclua nós.'],
  [/insufficient ephemeral-storage/i, 'falta disco temporário livre', 'Reduza o pedido de disco ou inclua nós.'],
  [/insufficient (?!cpu|memory|ephemeral)[\w./-]+/i, 'falta um recurso especial, como GPU', 'Confira se há nós com esse recurso livre.'],
  [/too many pods/i, 'os nós chegaram ao máximo de pods', 'Inclua nós ou aumente o máximo de pods por nó.'],
  [/persistentvolumeclaim "[^"]+" not found/i, 'o volume pedido (PVC) não existe', 'Crie o PersistentVolumeClaim ou corrija o nome.'],
  [/unbound immediate persistentvolumeclaims/i, 'o volume pedido (PVC) ainda não foi criado', 'Abra o PersistentVolumeClaim do pod e veja os eventos dele.'],
  [/volume node affinity conflict/i, 'o volume está em uma zona sem nó disponível', 'Inclua um nó na zona do volume.'],
  [/node affinity|node selector/i, 'nenhum nó tem as etiquetas exigidas', 'Compare nodeSelector e affinity do pod com as etiquetas dos nós.'],
  [/untolerated taint|had taint/i, 'há nós reservados por taint que o pod não tolera', 'Inclua a toleration certa ou use outros nós.'],
  [/anti-affinity/i, 'a regra que separa as réplicas não encontra mais nós', 'Inclua nós ou afrouxe a regra podAntiAffinity.'],
  [/topology spread/i, 'a regra de distribuição entre zonas ou nós não pode ser cumprida', 'Reveja topologySpreadConstraints.'],
  [/free ports/i, 'a porta fixa do nó (hostPort) já está em uso', 'Evite hostPort ou inclua nós.'],
  [/unschedulable/i, 'há nós fechados para novos pods (cordon)', 'Reabra os nós com kubectl uncordon, se a manutenção acabou.'],
];
function schedulingIssue(cond, evs, pod) {
  const text = cond.message ?? evs.find((e) => e.reason === 'FailedScheduling')?.message ?? '';
  if (/VolumeBinding|binding volumes/i.test(text)) {
    return { code: 'volume', title: 'Volume não ficou pronto', since: cond.lastTransitionTime ?? pod.metadata.creationTimestamp, cause: 'O volume do pod não foi criado ou ligado a tempo.', evidence: [cut(text)], next: ['Abra o PersistentVolumeClaim do pod e veja os eventos dele.', 'Confira a cota e o driver de armazenamento.'] };
  }
  // "1 node(s) had taint…, 52 node(s) didn't match…": o motivo que exclui mais nós vem primeiro.
  const parts = text.split(/preemption:/i)[0].replace(/^\d+\/\d+ nodes are available: /, '').split(', '), nodes = (re) => parts.reduce((n, p) => n + (re.test(p) ? parseInt(p, 10) || 1 : 0), 0);
  const hits = SCHED.map((x) => [...x, nodes(x[0])]).filter((x) => x[3]).sort((a, b) => b[3] - a[3]);
  const ask = (k) => pod.spec.containers.map((c) => c.resources?.requests?.[k]).filter(Boolean).join(' + ');
  const cpu = ask('cpu'), mem = ask('memory'), scaling = evs.find((e) => e.reason === 'TriggeredScaleUp'), stuck = evs.find((e) => e.reason === 'NotTriggerScaleUp');
  return { code: 'agendamento', title: 'Pod não cabe em nenhum nó', since: cond.lastTransitionTime ?? pod.metadata.creationTimestamp,
    cause: hits.length ? `Nenhum nó aceita o pod: ${hits.map(([, why]) => why).join('; ')}.` : 'O cluster não encontrou um nó para o pod.',
    evidence: [cut(text), (cpu || mem) && `O pod pede ${[cpu && `CPU ${cpu}`, mem && `memória ${mem}`].filter(Boolean).join(' e ')}`, scaling && 'O autoscaler já está criando um nó', stuck && `O autoscaler não vai ajudar: ${cut(stuck.message, 200)}`].filter(Boolean),
    next: hits.length ? hits.slice(0, 3).map(([, , n]) => n) : ['Leia a mensagem do agendador, em Evidência.'] };
}

function creatingIssue(evs, pod, now) {
  const start = condition(pod, 'PodScheduled')?.lastTransitionTime ?? pod.metadata.creationTimestamp;
  const ev = evs.find((e) => /^(FailedMount|FailedAttachVolume|FailedMapVolume|FailedCreatePodSandBox|FailedCreatePodContainer|NetworkNotReady)$/.test(e.reason));
  if (!ev && now - ms(start) < 3 * MIN) return null;
  if (!ev) return { code: 'criacao', title: 'Pod demora para ser criado', cause: 'O nó ainda está preparando o container, sem informar erro. Pode ser uma imagem grande sendo baixada.', evidence: [], next: ['Abra o Describe do pod e veja o último evento.'], since: start };
  const missing = /(secret|configmap) "([^"]+)" not found/i.exec(ev.message), net = /Sandbox|Network/.test(ev.reason), busy = /Multi-Attach|already (used|attached)|in.use|must be available/i.test(ev.message);
  return { code: net ? 'rede-do-pod' : 'volume', title: net ? 'Pod sem rede' : 'Volume não monta', since: earliest(ev.first, start), evidence: [cut(ev.message)],
    cause: missing ? `O volume usa o ${/secret/i.test(missing[1]) ? 'Secret' : 'ConfigMap'} ${missing[2]}, que não existe neste namespace.`
      : net ? 'O nó não conseguiu criar a rede do pod.' : busy ? 'O volume ainda está preso a outro nó ou pod.' : 'O nó não conseguiu montar um volume do pod.',
    next: [missing ? 'Crie o que falta ou corrija o nome no manifesto.' : net ? 'Confira o plugin de rede (CNI) e os endereços IP livres no nó.' : busy ? 'Espere ou encerre o pod antigo que usa o volume. Volumes ReadWriteOnce só servem a um nó por vez.' : 'Confira o PersistentVolumeClaim e o driver de armazenamento.'] };
}

function notReadyIssue(c, s, evs, pod, now) {
  const start = condition(pod, 'Ready')?.lastTransitionTime ?? s.state.running.startedAt;
  if (now - ms(start) < SLOW_START || now - ms(s.state.running.startedAt) < SLOW_START) return null;
  const kind = c.startupProbe && s.started === false ? 'startup' : 'readiness', probe = c[`${kind}Probe`];
  const ev = evs.find((e) => e.reason === 'Unhealthy' && new RegExp(`^${kind} probe`, 'i').test(e.message)), why = probeCause(ev?.message ?? '');
  if (!probe && !ev) return null;
  return { code: `sem-pronto-${kind}`, title: 'Rodando, mas não fica pronto', since: start, log: true, running: true,
    cause: `A verificação ${kind} falha${why ? `: ${why}` : ''}. Por isso o pod não recebe tráfego.`, evidence: [ev && cut(ev.message), probe && `Configuração: ${probeText(probe)}`].filter(Boolean),
    next: ['Confira no log se a aplicação terminou de subir e se depende de outro serviço.', probe?.httpGet && !/statuscode: 5/.test(ev?.message ?? '') && 'Compare a porta e o caminho da verificação com os da aplicação.'].filter(Boolean) };
}

/** Problemas de um pod, por container. `ok` marca o que já se recuperou. */
export function podIssues(pod, evs, now) {
  const st = pod.status ?? {}, spec = pod.spec ?? {}, out = [];
  if (pod.metadata.deletionTimestamp) {
    if (now - ms(pod.metadata.deletionTimestamp) < 5 * MIN) return [];
    const fin = pod.metadata.finalizers ?? [];
    return [{ code: 'terminando', ok: true, title: 'Pod preso em Terminating', since: pod.metadata.deletionTimestamp, evidence: [`Nó: ${spec.nodeName ?? 'nenhum'}`, fin.length && `Finalizers: ${fin.join(', ')}`].filter(Boolean),
      cause: fin.length ? 'Um finalizer ainda não liberou a remoção do pod.' : 'O nó não confirmou o encerramento do pod. Ele pode estar fora do ar.', next: [fin.length ? 'Confira o controlador responsável pelo finalizer.' : 'Confira se o nó está pronto.'] }];
  }
  if (st.reason === 'Evicted') return [{ code: 'despejo', ok: true, title: 'Pod despejado do nó', cause: 'O nó ficou sem um recurso, como memória ou disco, e removeu o pod.', evidence: [cut(st.message)], next: ['Defina pedidos de recurso realistas e confira o uso do nó.'], since: st.startTime ?? pod.metadata.creationTimestamp }];
  if (st.phase === 'Succeeded') return [];
  const sch = condition(pod, 'PodScheduled');
  if (sch?.status === 'False') return sch.reason === 'SchedulingGated' || now - ms(sch.lastTransitionTime) < 30 * SEC ? [] : [schedulingIssue(sch, evs, pod)];
  const all = [...(spec.initContainers ?? []).map((c) => ({ c, init: c.restartPolicy !== 'Always', s: st.initContainerStatuses?.find((x) => x.name === c.name) })),
    ...(spec.containers ?? []).map((c) => ({ c, s: st.containerStatuses?.find((x) => x.name === c.name) }))];
  let creating = false;
  for (const { c, init, s } of all) {
    if (!s) continue;
    const w = s.state?.waiting, t = s.state?.terminated, run = s.state?.running, last = s.lastState?.terminated, again = last && now - ms(last.finishedAt) < 10 * MIN;
    let i = null;
    if (w && /^(ImagePullBackOff|ErrImagePull|InvalidImageName|ErrImageNeverPull|ImageInspectError|RegistryUnavailable)$/.test(w.reason)) i = imageIssue(c, w, evs, pod);
    else if (w?.reason === 'CreateContainerConfigError') i = configIssue(w, evs, pod);
    else if (w && /^(CreateContainerError|RunContainerError|PreCreateHookError|PreStartHookError|PostStartHookError)$/.test(w.reason)) i = { code: 'inicio', title: 'Container não inicia', cause: 'O nó não conseguiu iniciar o container.', evidence: [cut(w.message)], next: ['Confira command, args e os volumes montados.'], since: earliest(last?.finishedAt, pod.metadata.creationTimestamp) };
    else if (w && last) i = crashIssue(c, s, last, evs, pod);
    else if (t && (t.exitCode !== 0 || (!init && (spec.restartPolicy ?? 'Always') === 'Always'))) i = { ...crashIssue(c, s, t, evs, pod), current: true };
    else if (w && /^(ContainerCreating|PodInitializing)$/.test(w.reason)) creating ||= w.reason === 'ContainerCreating' || !init;
    else if (run && last && !init && (!s.ready || s.restartCount > 4) && again) i = crashIssue(c, s, last, evs, pod);
    else if (run && !s.ready && !init) i = notReadyIssue(c, s, evs, pod, now);
    else if (run && last && now - ms(last.finishedAt) < DAY) i = { ...crashIssue(c, s, last, evs, pod), ok: true, since: last.finishedAt };
    if (i) out.push({ ...i, container: c.name, init: !!init });
  }
  const starting = (st.initContainerStatuses ?? []).some((s) => s.state?.running);
  if (!out.length && creating && !starting) { const i = creatingIssue(evs, pod, now); if (i) out.push(i); }
  return out;
}

const RANK = { fora: 0, degradado: 1, atencao: 2 };
const ready = (p) => condition(p, 'Ready')?.status === 'True' && !p.metadata.deletionTimestamp;
const done = (p) => ['Succeeded', 'Failed'].includes(p.status?.phase);

/** snap: listas da API por recurso; `events` já no formato de eventView; `usage` são os PodMetrics, se o cluster medir.
 * Devolve os problemas do mais grave ao mais leve e, em `idle`, os Services de quem está com zero réplicas. */
export function diagnose(snap, now = Date.now()) {
  const own = indexOwners(snap), byKey = new Map(), evsOf = new Map(), pods = snap.pods ?? [];
  for (const e of [...(snap.events ?? [])].sort((a, b) => ms(b.last) - ms(a.last))) {
    const k = refKey(e);
    if (evsOf.has(k)) evsOf.get(k).push(e); else evsOf.set(k, [e]);
  }
  const eventsOf = (ref) => evsOf.get(refKey(ref)) ?? [];
  const add = (p) => {
    const id = [p.code, refKey(p.target), p.container ?? ''].join('|'), old = byKey.get(id);
    if (!old) { byKey.set(id, { ...p, id, pods: p.pod ? [p.pod] : [], evidence: [...p.evidence], refs: [...(p.refs ?? [])] }); return; }
    if (p.pod && !old.pods.includes(p.pod)) old.pods.push(p.pod);
    for (const e of p.evidence) if (old.evidence.length < 4 && !old.evidence.includes(e)) old.evidence.push(e);
    if (old.lastOnly && !p.lastOnly) Object.assign(old, { since: p.since, lastOnly: false });
    else if (old.lastOnly === p.lastOnly || !p.lastOnly) old.since = earliest(old.since, p.since) ?? old.since;
    if (RANK[p.level] < RANK[old.level]) old.level = p.level;
  };

  // Um Job que terminou, ou que uma execução mais nova do CronJob já substituiu, não é um incidente.
  const jobs = snap.jobs ?? [], newest = new Map(), settled = new Set(), idle = [];
  for (const j of jobs) { const o = controller(j); if (o?.kind === 'CronJob') { const old = newest.get(o.uid); if (!old || ms(j.metadata.creationTimestamp) > ms(old.metadata.creationTimestamp)) newest.set(o.uid, j); } }
  for (const j of jobs) {
    const o = controller(j);
    if (condition(j, 'Complete')?.status === 'True' || (o?.kind === 'CronJob' && newest.get(o.uid) !== j)) settled.add(refKey(refTo('Job', 'batch/v1', j)));
  }

  const health = new Map(); // workload -> { total, ready }
  for (const p of pods) {
    if (done(p)) continue;
    const k = refKey(own.ofPod(p)), h = health.get(k) ?? { total: 0, ready: 0 };
    h.total++; if (ready(p)) h.ready++;
    health.set(k, h);
  }
  const levelOf = (target, ok) => {
    if (ok) return 'atencao';
    const h = health.get(refKey(target));
    return target.kind !== 'Job' && !h?.ready ? 'fora' : 'degradado';
  };

  for (const pod of pods) {
    const target = own.ofPod(pod);
    if (settled.has(refKey(target))) continue;
    for (const i of podIssues(pod, eventsOf(refTo('Pod', 'v1', pod)), now)) add({ ...i, target, pod: pod.metadata.name, level: levelOf(target, i.ok), refs: configRefs(pod.spec, pod.metadata.namespace) });
  }
  const troubled = new Set([...byKey.values()].filter((p) => !p.ok).map((p) => refKey(p.target)));

  // Workloads: o que impede de criar pods e deploys que não terminam.
  const replicaSets = new Map();
  for (const r of snap.replicasets ?? []) { const k = refKey(own.ofRef(refTo('ReplicaSet', 'apps/v1', r))); replicaSets.set(k, [...(replicaSets.get(k) ?? []), r]); }
  for (const [list, kind, want, have] of [
    [snap.deployments, 'Deployment', (o) => o.spec.replicas ?? 1, (o) => o.status?.readyReplicas ?? 0],
    [snap.statefulsets, 'StatefulSet', (o) => o.spec.replicas ?? 1, (o) => o.status?.readyReplicas ?? 0],
    [snap.daemonsets, 'DaemonSet', (o) => o.status?.desiredNumberScheduled ?? 0, (o) => o.status?.numberReady ?? 0],
  ]) {
    for (const o of list ?? []) {
      const target = refTo(kind, 'apps/v1', o), k = refKey(target), desired = want(o), up = have(o), level = up === 0 ? 'fora' : 'degradado';
      if (!desired) continue;
      const stuck = condition(o, 'Progressing'), late = stuck?.status === 'False' && stuck.reason === 'ProgressDeadlineExceeded';
      const mine = [...byKey.values()].filter((p) => refKey(p.target) === k && !p.ok);
      for (const p of mine) {
        if (late) p.evidence.push(`O deploy não terminou no prazo de ${o.spec.progressDeadlineSeconds ?? 600} s`);
        if (up) p.evidence.push(`${plural(up, 'pod pronto continua', 'pods prontos continuam')} atendendo`);
      }
      const creators = [target, ...(replicaSets.get(k) ?? []).map((r) => refTo('ReplicaSet', 'apps/v1', r))];
      const fail = creators.flatMap(eventsOf).filter((e) => e.reason === 'FailedCreate').sort((a, b) => ms(b.last) - ms(a.last))[0], refused = condition(o, 'ReplicaFailure');
      const text = refused?.status === 'True' ? refused.message : fail && now - ms(fail.last) < 60 * MIN ? fail.message : '';
      if (text && (o.status?.replicas ?? o.status?.currentNumberScheduled ?? 0) < desired) {
        const [cause, next] = /exceeded quota/i.test(text) ? ['A cota do namespace (ResourceQuota) acabou.', 'Aumente a cota ou libere recursos no namespace.']
          : /admission webhook|denied the request|violates PodSecurity/i.test(text) ? ['Uma política do cluster recusou o pod.', 'Ajuste o manifesto ao que a política pede na mensagem.']
          : /serviceaccount .* not found/i.test(text) ? ['A ServiceAccount do pod não existe.', 'Crie a ServiceAccount ou corrija o nome.'] : ['O cluster recusou a criação do pod.', 'Leia a mensagem em Evidência e corrija o manifesto.'];
        add({ code: 'criar-pods', target, level, title: 'Não consegue criar pods', cause, evidence: [cut(text), `${up} de ${desired} pods prontos`], next: [next], since: earliest(fail?.first, refused?.lastTransitionTime) });
      } else if (late && !troubled.has(k)) {
        add({ code: 'deploy', target, level, title: 'Deploy travado', cause: 'A versão nova não ficou pronta no prazo.', evidence: [cut(stuck.message), `${up} de ${desired} pods prontos`], next: ['Abra os eventos do Deployment e veja o estado dos pods novos.'], since: stuck.lastTransitionTime });
      }
    }
  }

  for (const j of jobs) {
    const target = refTo('Job', 'batch/v1', j), k = refKey(target), f = condition(j, 'Failed'), cron = controller(j);
    if (settled.has(k) || f?.status !== 'True') continue;
    const runs = cron?.kind === 'CronJob' ? jobs.filter((x) => controller(x)?.uid === cron.uid).sort((a, b) => ms(b.metadata.creationTimestamp) - ms(a.metadata.creationTimestamp)) : [];
    const good = runs.findIndex((x) => condition(x, 'Failed')?.status !== 'True'), streak = good < 0 ? runs.length : good, first = runs[streak - 1];
    const extra = [`${f.reason ?? 'Failed'}: ${cut(f.message)}`, streak > 1 ? `As últimas ${streak} execuções do CronJob ${cron.name} falharam${streak === runs.length ? ', todas as que ele ainda guarda' : ''}` : runs.length && `Criado pelo CronJob ${cron.name}`].filter(Boolean), mine = [...byKey.values()].filter((p) => refKey(p.target) === k);
    if (mine.length) for (const p of mine) { p.evidence.push(...extra); if (streak > 1) p.since = earliest(p.since, condition(first, 'Failed').lastTransitionTime); }
    else add({ code: 'job', target, level: !runs.length && now - ms(f.lastTransitionTime) > DAY ? 'atencao' : 'degradado', title: 'Job falhou', cause: f.reason === 'DeadlineExceeded' ? 'O Job passou do tempo máximo.' : 'O Job esgotou as tentativas, e os pods dele já não existem.', evidence: extra, next: ['Rode o Job de novo e acompanhe o log.'], since: f.lastTransitionTime });
  }

  // Services: quem deveria atender está pronto?
  const podsIn = Map.groupBy(pods, (p) => p.metadata.namespace), workloads = ['deployments', 'statefulsets', 'daemonsets'].flatMap((r) => snap[r] ?? []);
  for (const s of snap.services ?? []) {
    const sel = Object.entries(s.spec.selector ?? {}), ns = s.metadata.namespace, fits = (labels) => sel.every(([k, v]) => labels?.[k] === v);
    if (!sel.length || s.spec.type === 'ExternalName' || s.spec.publishNotReadyAddresses) continue;
    const target = refTo('Service', 'v1', s), behind = (podsIn.get(ns) ?? []).filter((p) => !done(p) && fits(p.metadata.labels)), up = behind.filter(ready), text = `Seletor: ${sel.map(([k, v]) => `${k}=${v}`).join(', ')}`;
    if (!behind.length) {
      const owner = workloads.find((w) => w.metadata.namespace === ns && fits(w.spec.template?.metadata?.labels)), zero = owner?.spec.replicas === 0;
      if (zero) { idle.push(refTo('Service', 'v1', s)); continue; } // desligado de propósito, na maioria das vezes
      add({ code: 'service-vazio', target, level: owner ? 'fora' : 'degradado', title: 'Service sem nenhum pod', evidence: [text], refs: [], quiet: true,
        cause: owner ? `${owner.metadata.name} deveria atender, mas não tem pods.` : 'Nenhum pod tem as etiquetas que o Service procura.',
        next: [owner ? 'Resolva primeiro a criação dos pods.' : 'Compare o seletor do Service com as etiquetas dos pods. Se ele não é mais usado, ignore.'] });
      continue;
    }
    if (!up.length) {
      if (behind.every((p) => now - ms(p.metadata.creationTimestamp) < SLOW_START)) continue;
      const names = [...new Set(behind.map((p) => { const w = own.ofPod(p); return `${w.kind} ${w.name}`; }))];
      add({ code: 'service-fora', target, level: 'fora', title: 'Service fora do ar', cause: behind.length === 1 ? 'O único pod por trás dele não está pronto.' : `Nenhum dos ${behind.length} pods por trás dele está pronto.`, evidence: [`Quem deveria atender: ${names.slice(0, 3).join(', ')}`, text], next: [`Resolva o problema do ${names[0]}.`],
        since: behind.map((p) => condition(p, 'Ready')?.lastTransitionTime ?? p.metadata.creationTimestamp).sort((a, b) => ms(b) - ms(a))[0], refs: behind.flatMap((p) => [refKey(own.ofPod(p))]) });
      continue;
    }
    for (const port of s.spec.ports ?? []) {
      if (typeof port.targetPort !== 'string' || up.some((p) => [...p.spec.containers, ...(p.spec.initContainers ?? [])].some((c) => c.ports?.some((x) => x.name === port.targetPort)))) continue;
      add({ code: `porta-${port.targetPort}`, target, level: 'degradado', title: 'Service aponta para porta que não existe', cause: `A porta ${port.port} aponta para "${port.targetPort}", e nenhum container tem uma porta com esse nome.`, evidence: [text], next: ['Corrija targetPort no Service ou dê o nome à porta do container.'], quiet: true });
    }
  }

  for (const v of snap.persistentvolumeclaims ?? []) {
    const target = refTo('PersistentVolumeClaim', 'v1', v), ev = eventsOf(target).find((e) => e.type === 'Warning' || e.reason === 'FailedBinding'), phase = v.status?.phase;
    if (phase === 'Lost') add({ code: 'volume-perdido', target, level: 'fora', title: 'Volume perdido', cause: 'O PersistentVolume ligado a este pedido não existe mais.', evidence: [`Volume: ${v.spec.volumeName ?? 'desconhecido'}`], next: ['Restaure o volume a partir de uma cópia antes de recriar o pedido.'] });
    else if (phase === 'Pending' && ev) add({ code: 'volume-pendente', target, level: 'degradado', title: 'Volume não é criado', cause: /no persistent volumes available|no storage class/i.test(ev.message) ? 'Não há volume livre nem classe de armazenamento que crie um.' : 'O armazenamento recusou ou não conseguiu criar o volume.', evidence: [cut(ev.message), `Classe: ${v.spec.storageClassName ?? 'nenhuma'}`], next: ['Confira a StorageClass e a cota de armazenamento.'], since: earliest(ev.first, v.metadata.creationTimestamp) });
  }

  for (const a of snap.horizontalpodautoscalers ?? []) {
    const target = refTo('HorizontalPodAutoscaler', 'autoscaling/v2', a), active = condition(a, 'ScalingActive'), limited = condition(a, 'ScalingLimited'), who = `${a.spec.scaleTargetRef.kind} ${a.spec.scaleTargetRef.name}`;
    if (active?.status === 'False' && active.reason !== 'ScalingDisabled') add({ code: 'hpa-metrica', target, level: 'atencao', title: 'Escala automática sem métricas', cause: `O HPA não consegue ler as métricas de ${who}, então não aumenta os pods sob carga.`, evidence: [cut(active.message)], next: ['Confira o metrics-server e se os containers têm pedido de CPU ou memória.'], since: active.lastTransitionTime });
    else if (limited?.status === 'True' && limited.reason === 'TooManyReplicas') add({ code: 'hpa-limite', target, level: 'atencao', title: 'Escala automática no máximo', cause: `${who} já está com o máximo de ${a.spec.maxReplicas} pods e a carga pede mais.`, evidence: [cut(limited.message)], next: ['Aumente maxReplicas ou investigue o aumento de carga.'], since: limited.lastTransitionTime });
  }

  const PRESSURE = { MemoryPressure: ['Nó com pouca memória', 'memória'], DiskPressure: ['Nó com pouco disco', 'disco'], PIDPressure: ['Nó com processos demais', 'processos'] };
  for (const n of snap.nodes ?? []) {
    const target = refTo('Node', 'v1', n), here = pods.filter((p) => p.spec.nodeName === n.metadata.name && !done(p)), r = condition(n, 'Ready');
    const refs = [...new Set(here.map((p) => refKey(own.ofPod(p))))], where = here.length ? `${plural(here.length, 'pod do que você está vendo roda', 'pods do que você está vendo rodam')} nele` : '';
    if (r && r.status !== 'True') add({ code: 'no-fora', target, level: 'fora', title: 'Nó fora do ar', cause: r.status === 'Unknown' ? 'O nó parou de responder ao cluster.' : 'O nó informa que não está pronto.', evidence: [cut(`${r.reason}: ${r.message}`), where].filter(Boolean), next: ['Confira a máquina no provedor e o serviço kubelet.'], since: r.lastTransitionTime, refs, quiet: true });
    for (const [type, [title, what]] of Object.entries(PRESSURE)) {
      const c = condition(n, type);
      if (c?.status === 'True') add({ code: `no-${type}`, target, level: 'degradado', title, cause: `Falta ${what} no nó. Ele pode despejar pods para se recuperar.`, evidence: [cut(c.message), where].filter(Boolean), next: ['Veja quais pods mais consomem o recurso neste nó.'], since: c.lastTransitionTime, refs, quiet: true });
    }
  }

  // Consumo medido agora, por workload. Não há histórico, então estes problemas não têm hora de início.
  const measured = new Map((snap.usage ?? []).map((m) => [`${m.metadata.namespace}/${m.metadata.name}`, m])), gauges = new Map();
  for (const pod of pods) {
    const m = measured.get(`${pod.metadata.namespace}/${pod.metadata.name}`);
    if (!m || done(pod) || pod.metadata.deletionTimestamp) continue;
    const target = own.ofPod(pod), k = refKey(target), list = gauges.get(k) ?? [];
    list.push(...measure(pod, m).filter((c) => c.memory.used !== undefined).map((c) => ({ ...c, pod: pod.metadata.name, target })));
    gauges.set(k, list);
  }
  const tight = (list, kind, from) => list.filter((g) => share(g[kind]) >= from).sort((a, b) => share(b[kind]) - share(a[kind]));
  for (const [k, list] of gauges) {
    const same = (g, code) => [...byKey.values()].find((p) => refKey(p.target) === k && p.container === g.name && code.test(p.code));
    for (const g of tight(list, 'memory', HIGH)) {
      if (same(g, /^memoria$/)) continue; // já caiu por falta de memória: o consumo aparece no próprio problema
      add({ code: 'memoria-alta', target: g.target, level: 'atencao', container: g.name, pod: g.pod, quiet: true, title: 'Memória perto do limite', cause: `O container usa ${percent(share(g.memory))} do limite de memória. Se passar do limite, ele é morto (OOMKilled).`, evidence: [],
        next: ['Veja se o uso continua subindo. Se for legítimo, aumente o limite de memória.', 'Se ele fica sempre neste nível, como em Java com heap fixo, pode ser normal.'] });
    }
    for (const g of tight(list, 'cpu', HIGH)) {
      const slow = same(g, /^(verificacao|sem-pronto)-/), text = 'O container está no limite de CPU, e isso atrasa as respostas dele, inclusive às verificações de saúde.';
      if (slow) { if (!slow.next.includes(text)) slow.next = [...slow.next, text]; continue; }
      add({ code: 'cpu-alta', target: g.target, level: 'atencao', container: g.name, pod: g.pod, quiet: true, title: 'CPU no limite', cause: `O container usa ${percent(share(g.cpu))} do limite de CPU. No limite, o Kubernetes o freia e ele responde mais devagar.`, evidence: [],
        next: ['Veja se a carga aumentou ou se algo ficou em laço. Se for legítimo, aumente o limite de CPU ou o número de réplicas.'] });
    }
  }
  const usageOf = (p) => {
    const list = (gauges.get(refKey(p.target)) ?? []).filter((g) => !p.container || g.name === p.container).sort((a, b) => Math.max(share(b.memory) ?? 0, share(b.cpu) ?? 0) - Math.max(share(a.memory) ?? 0, share(a.cpu) ?? 0));
    return [...list.slice(0, 6).map((g) => `${g.pod}${p.container ? '' : `, container ${g.name}`}: memória ${against('memory', g.memory)}; CPU ${against('cpu', g.cpu)}`), ...(list.length > 6 ? [`e mais ${list.length - 6}, com uso menor`] : [])];
  };

  const problems = [...byKey.values()].map((p) => ({ ...p, usage: usageOf(p), affected: p.pods.length ? { pods: p.pods.length, total: Math.max(health.get(refKey(p.target))?.total ?? 0, p.pods.length) } : undefined }))
    .sort((a, b) => RANK[a.level] - RANK[b.level] || (ms(b.since) || 0) - (ms(a.since) || 0) || a.id.localeCompare(b.id));
  return { problems, idle };
}

// ---------- trecho do log ----------
const STRONG = /\b(fatal|panic|exception|traceback|error|erro|failed|failure|falha|refused|denied|cannot|unable|unhandled)\b|Error:|Exception:/i;
const HINTS = [
  [/password authentication failed|access denied for user|invalid (username|password|credentials?)|authentication failed|login failed/i, 'uma credencial foi recusada', 'Compare usuário e senha usados pelo pod com os do serviço de destino.'],
  [/ECONNREFUSED|connection refused/i, 'uma dependência recusou a conexão', 'Confira se o serviço de destino está no ar e se o endereço e a porta estão certos.'],
  [/ENOTFOUND|EAI_AGAIN|no such host|could not resolve|name or service not known|unknownhost/i, 'um endereço não foi encontrado no DNS', 'Confira o nome do serviço de destino na configuração, incluindo o namespace.'],
  [/x509|certificate (has expired|verify failed|is not trusted)|self.signed certificate/i, 'há um problema de certificado', 'Confira a validade do certificado e se a autoridade que o emitiu está na imagem.'],
  [/ETIMEDOUT|i\/o timeout|connection timed out|context deadline exceeded|connect timeout/i, 'uma dependência não respondeu a tempo', 'Confira o serviço de destino e se uma NetworkPolicy ou firewall bloqueia o caminho.'],
  [/OutOfMemoryError|heap out of memory|bad_alloc|MemoryError/i, 'a aplicação ficou sem memória', 'Compare a memória configurada na aplicação, como o heap, com o limite do container.'],
  [/EADDRINUSE|address already in use/i, 'a porta já estava em uso', 'Confira se dois processos ou containers do pod usam a mesma porta.'],
  [/EACCES|EROFS|permission denied|read-only file system|operation not permitted/i, 'faltou permissão em um arquivo ou porta', 'Confira o usuário do container (securityContext) e as permissões do volume.'],
  [/relation .{0,200} does not exist|no such table|unknown column|migrations? .{0,200}(fail|error)/i, 'o banco de dados não tem a estrutura esperada', 'Confira se as migrações do banco rodaram para esta versão.'],
  [/ModuleNotFoundError|Cannot find module|ClassNotFoundException|NoClassDefFoundError/i, 'falta um módulo na imagem', 'Confira o build da imagem desta versão.'],
  [/(missing|required|undefined|not set|must be set)\b.{0,50}\b(env|variable|config|setting)|\b(env|variable|config|setting)\w*\b.{0,60}\b(missing|required|not set|not defined|must be set)/i, 'falta uma configuração obrigatória', 'Confira as variáveis do container e o ConfigMap ou Secret de onde elas vêm.'],
  [/no such file or directory|ENOENT|FileNotFound/i, 'um arquivo não foi encontrado', 'Confira os volumes montados e o conteúdo da imagem.'],
];
/** Do fim do log, as linhas em volta do último erro, e o que elas sugerem. */
export function readLog(text) {
  // eslint-disable-next-line no-control-regex
  // Cada linha é cortada antes das buscas: uma linha enorme, de um pod com defeito ou mal-intencionado, travaria o painel.
  const lines = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n/).map((l) => l.slice(0, 2000)).filter((l) => l.trim());
  const at = lines.findLastIndex((l) => STRONG.test(l)), from = at < 0 ? Math.max(0, lines.length - 8) : Math.max(0, at - 5);
  const shown = lines.slice(from, from + 12), clue = (l) => HINTS.find(([re]) => re.test(l)), found = at < 0 ? undefined : clue(lines[at]) ?? shown.map(clue).findLast(Boolean);
  return { lines: shown.map((l) => (l.length > 400 ? `${l.slice(0, 400)}…` : l)), hint: found?.[1] ?? '', next: found?.[2] ?? '' };
}

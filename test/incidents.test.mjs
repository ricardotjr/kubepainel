import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnose, readLog } from '../lib/diagnose.mjs';
import { changes, suspects, templateDiff, timeline } from '../lib/timeline.mjs';

const NOW = Date.parse('2026-03-10T12:00:00Z'), ago = (min) => new Date(NOW - min * 60_000).toISOString().replace('.000', '');
const meta = (name, min = 60, extra = {}) => ({ name, namespace: 'loja', uid: name, creationTimestamp: ago(min), ...extra });
const by = (kind, name, gv = 'apps/v1') => ({ ownerReferences: [{ kind, name, uid: name, apiVersion: gv, controller: true }] });
const cond = (type, status, min, extra = {}) => ({ type, status, lastTransitionTime: ago(min), ...extra });
const box = (o = {}) => ({ name: 'api', image: 'reg/api:2', ...o });
/** Pod do Deployment "api" com um container no estado dado. */
const pod = (name, status, { c = {}, min = 30, ready = false, spec = {}, conds, m = {} } = {}) => ({
  metadata: meta(name, min, { labels: { app: 'api' }, ...by('ReplicaSet', 'api-abc'), ...m }), spec: { nodeName: 'no1', restartPolicy: 'Always', containers: [box(c)], ...spec },
  status: { phase: 'Running', conditions: conds ?? [cond('PodScheduled', 'True', min), cond('Ready', ready ? 'True' : 'False', min)], containerStatuses: status && [{ name: 'api', ready, restartCount: 0, state: {}, ...status }] },
});
const ok = (name, o) => pod(name, { state: { running: { startedAt: ago(30) } }, ready: true }, { ready: true, ...o });
const crash = (t, o) => pod('api-abc-1', { restartCount: 7, state: { waiting: { reason: 'CrashLoopBackOff' } }, lastState: { terminated: { exitCode: 1, reason: 'Error', finishedAt: ago(5), ...t } } }, o);
const ev = (reason, message, o = {}) => ({ type: 'Warning', reason, message, count: 3, first: ago(20), last: ago(4), kind: 'Pod', gv: 'v1', name: 'api-abc-1', ns: 'loja', ...o });
const rs = (name, rev, min, template = {}) => ({ metadata: meta(name, min, { ...by('Deployment', 'api'), annotations: { 'deployment.kubernetes.io/revision': String(rev) } }), spec: { template } });
const deploy = (o = {}, status = {}) => ({ metadata: meta('api', 9000), spec: { replicas: 2, template: { metadata: { labels: { app: 'api' } } }, ...o }, status });
const all = (snap) => diagnose({ replicasets: [rs('api-abc', 2, 30)], ...snap }, NOW), run = (snap) => all(snap).problems;
const only = (snap) => { const l = run(snap); assert.equal(l.length, 1, JSON.stringify(l.map((p) => p.title))); return l[0]; };

test('falta de memória mostra o limite e agrupa as réplicas no Deployment', () => {
  const t = { reason: 'OOMKilled', exitCode: 137 }, c = { resources: { limits: { memory: '512Mi' } } }, a = crash(t, { c }), b = structuredClone(a);
  b.metadata.name = 'api-abc-2';
  const p = only({ pods: [a, b, ok('api-abc-3')] });
  assert.deepEqual([p.code, p.level, p.target.kind, p.target.name], ['memoria', 'degradado', 'Deployment', 'api']);
  assert.match(p.cause, /512Mi/); assert.deepEqual(p.affected, { pods: 2, total: 3 });
  assert.equal(only({ pods: [a] }).level, 'fora');
  assert.match(only({ pods: [crash(t)] }).cause, /não tem limite/);
});
test('sem o evento da primeira queda, o horário é só o da última', () => {
  assert.equal(only({ pods: [crash({})] }).lastOnly, true);
  const p = only({ pods: [crash({})], events: [ev('BackOff', 'Back-off restarting failed container api in pod x')] }); assert.equal(p.lastOnly, false); assert.equal(p.since, ago(20));
});
test('cada código de saída tem a sua causa', () => {
  const title = (exitCode, reason = 'Error') => only({ pods: [crash({ exitCode, reason })] }).title;
  assert.equal(title(1), 'Processo encerra com erro'); assert.equal(title(127), 'Container não inicia'); assert.equal(title(139), 'Processo quebrou');
  assert.equal(title(0, 'Completed'), 'Container termina sozinho'); assert.equal(title(137), 'Container morto'); assert.equal(title(128, 'StartError'), 'Container não inicia');
});
test('reinício causado por verificação de saúde aponta a verificação, não o código', () => {
  const c = { livenessProbe: { httpGet: { port: 8080, path: '/vivo' }, periodSeconds: 5 } };
  const p = only({ pods: [crash({ exitCode: 137 }, { c })], events: [ev('Killing', 'Container api failed liveness probe, will be restarted', { type: 'Normal' }), ev('Unhealthy', 'Liveness probe failed: HTTP probe failed with statuscode: 500')] });
  assert.equal(p.title, 'Reiniciado pela verificação liveness'); assert.match(p.cause, /responde com erro 500/); assert.ok(p.evidence.some((e) => /porta 8080, caminho \/vivo; a cada 5 s/.test(e)));
});
test('imagem: tag inexistente, credencial e resposta ambígua do registro', () => {
  const p = (m, o) => only({ pods: [pod('api-abc-1', { state: { waiting: { reason: 'ImagePullBackOff', message: 'Back-off pulling image' } } }, o)], events: [ev('Failed', `Failed to pull image "reg/api:2": ${m}`)] });
  assert.match(p('manifest unknown').cause, /tag não existe/); assert.match(p('401 Unauthorized').cause, /recusou a credencial/);
  assert.match(p('pull access denied, repository does not exist or may require authorization').cause, /não existe ou exige/); assert.match(p('dial tcp: lookup reg: no such host').cause, /falar com o registro/);
  assert.ok(p('x', { spec: { imagePullSecrets: [{ name: 'reg-cred' }] } }).evidence.some((e) => /reg-cred/.test(e)));
});
test('Secret ou chave que não existe é citado pelo nome', () => {
  const p = (message) => only({ pods: [pod('api-abc-1', { state: { waiting: { reason: 'CreateContainerConfigError', message } } })] }).cause;
  assert.match(p('secret "banco" not found'), /Secret banco, que não existe/); assert.match(p("couldn't find key SENHA in Secret loja/banco"), /chave SENHA no Secret loja\/banco/);
});
test('pod sem nó traduz a mensagem do agendador, sem a parte de preempção', () => {
  const message = '0/3 nodes are available: 1 node(s) had untolerated taint {x: y}, 2 Insufficient cpu. preemption: 0/3 nodes are available: 3 Insufficient memory.';
  const p = only({ pods: [pod('api-abc-1', null, { conds: [cond('PodScheduled', 'False', 10, { reason: 'Unschedulable', message })], c: { resources: { requests: { cpu: '4' } } } })] });
  assert.match(p.cause, /falta CPU livre; há nós reservados/); assert.match(p.next[0], /pedido de CPU/); assert.doesNotMatch(p.cause, /memória/); assert.ok(p.evidence.includes('O pod pede CPU 4'));
});
test('rodando sem ficar pronto: só depois do tempo normal de subida', () => {
  const st = (min) => ({ state: { running: { startedAt: ago(min) } } }), c = { readinessProbe: { tcpSocket: { port: 80 } } };
  assert.deepEqual(run({ pods: [pod('api-abc-1', st(1), { c, min: 1 })] }), []);
  const p = only({ pods: [pod('api-abc-1', st(20), { c })], events: [ev('Unhealthy', 'Readiness probe failed: dial tcp 10.0.0.1:80: connect: connection refused')] });
  assert.match(p.cause, /nada atende na porta/);
});
test('o que está saudável ou já terminou não vira problema', () => {
  const job = (name, min, type) => ({ metadata: meta(name, min, by('CronJob', 'noite', 'batch/v1')), status: { conditions: [cond(type, 'True', min)] } });
  const failed = pod('noite-1-x', { state: { terminated: { exitCode: 1, finishedAt: ago(300) } } }, { m: by('Job', 'noite-1', 'batch/v1'), spec: { restartPolicy: 'Never' } }); failed.status.phase = 'Failed';
  assert.deepEqual(run({ pods: [ok('api-abc-1'), failed], jobs: [job('noite-1', 300, 'Failed'), job('noite-2', 60, 'Complete')], deployments: [deploy({}, { readyReplicas: 2 })], services: [{ metadata: meta('api'), spec: { selector: { app: 'api' }, ports: [{ port: 80, targetPort: 8080 }] } }] }), []);
  assert.equal(only({ pods: [failed], jobs: [job('noite-1', 300, 'Failed')] }).target.kind, 'Job');
});
test('reinício recente de quem já voltou é só atenção', () => {
  const p = only({ pods: [pod('api-abc-1', { restartCount: 1, ready: true, state: { running: { startedAt: ago(90) } }, lastState: { terminated: { exitCode: 1, finishedAt: ago(90) } } }, { ready: true, min: 500 })] });
  assert.equal(p.level, 'atencao');
});
test('Service: sem pods, com pods fora e com zero réplicas', () => {
  const svc = (selector, ports = []) => ({ metadata: meta('web'), spec: { selector, ports } }), find = (snap) => run(snap).find((p) => p.target.kind === 'Service');
  assert.match(find({ pods: [ok('api-abc-1')], services: [svc({ app: 'outro' })] }).cause, /Nenhum pod tem as etiquetas/);
  const out = find({ pods: [crash({})], services: [svc({ app: 'api' })] }); assert.equal(out.level, 'fora'); assert.match(out.next[0], /Deployment api/); assert.match(out.cause, /único pod/);
  const zero = all({ pods: [], services: [svc({ app: 'api' })], deployments: [deploy({ replicas: 0 })] }); assert.deepEqual(zero.problems, []); assert.deepEqual(zero.idle.map((s) => s.name), ['web']);
  assert.match(find({ pods: [ok('api-abc-1')], services: [svc({ app: 'api' }, [{ port: 80, targetPort: 'http' }])] }).cause, /"http"/);
});
test('CronJob que falha sempre conta a sequência; Job avulso antigo é só atenção', () => {
  const job = (name, min, type, m = by('CronJob', 'noite', 'batch/v1')) => ({ metadata: meta(name, min, m), status: { conditions: [cond(type, 'True', min, { reason: 'BackoffLimitExceeded' })] } });
  const p = only({ pods: [], jobs: [job('n1', 240, 'Complete'), job('n2', 180, 'Failed'), job('n3', 120, 'Failed'), job('n4', 60, 'Failed')] });
  assert.equal(p.target.name, 'n4'); assert.ok(p.evidence.includes('As últimas 3 execuções do CronJob noite falharam'));
  assert.ok(only({ pods: [], jobs: [job('n3', 120, 'Failed'), job('n4', 60, 'Failed')] }).evidence.some((e) => /últimas 2 .* todas as que ele ainda guarda/.test(e)));
  assert.deepEqual([only({ pods: [], jobs: [job('x', 60, 'Failed', {})] }).level, only({ pods: [], jobs: [job('x', 9000, 'Failed', {})] }).level], ['degradado', 'atencao']);
});
test('volume que não liga a tempo ou está preso a outro nó', () => {
  const late = only({ pods: [pod('api-abc-1', null, { conds: [cond('PodScheduled', 'False', 10, { message: 'running PreBind plugin "VolumeBinding": binding volumes: context deadline exceeded' })] })] });
  assert.equal(late.title, 'Volume não ficou pronto');
  const busy = only({ pods: [pod('api-abc-1', { state: { waiting: { reason: 'ContainerCreating' } } })], events: [ev('FailedAttachVolume', 'AttachVolume.Attach failed: {"state":"in-use"} Volume must be available to attach')] });
  assert.match(busy.cause, /preso a outro nó/);
});
test('cota esgotada, deploy travado e nó fora do ar', () => {
  const quota = only({ pods: [], deployments: [deploy({}, { replicas: 0 })], events: [ev('FailedCreate', 'pods "x" is forbidden: exceeded quota: q', { kind: 'ReplicaSet', gv: 'apps/v1', name: 'api-abc' })] });
  assert.match(quota.cause, /cota do namespace/);
  const late = deploy({}, { readyReplicas: 1, replicas: 2, conditions: [cond('Progressing', 'False', 5, { reason: 'ProgressDeadlineExceeded', message: 'x' })] });
  assert.equal(only({ pods: [ok('api-abc-1')], deployments: [late] }).title, 'Deploy travado');
  assert.ok(only({ pods: [crash({}), ok('api-abc-9')], deployments: [late] }).evidence.some((e) => /não terminou no prazo/.test(e)));
  const node = only({ pods: [ok('api-abc-1')], nodes: [{ metadata: { name: 'no1', creationTimestamp: ago(9999) }, status: { conditions: [cond('Ready', 'Unknown', 3, { reason: 'NodeStatusUnknown', message: 'm' })] } }] });
  assert.match(node.evidence[1], /1 pod do que você está vendo roda nele/);
});
test('diferença entre versões não mostra valor de variável nem argumento', () => {
  const t = (c) => ({ spec: { containers: [box(c)] } });
  const d = templateDiff(t({ image: 'reg/api:1', env: [{ name: 'SENHA', value: 'antiga' }, { name: 'X' }], args: ['--token=abc'] }), t({ env: [{ name: 'SENHA', value: 'nova' }, { name: 'Y' }], args: ['--token=def'], resources: { limits: { memory: '1Gi' } } })).join('\n');
  assert.match(d, /imagem reg\/api:1 → reg\/api:2/); assert.match(d, /alteradas: SENHA\n.*incluídas: Y\n.*removidas: X/); assert.match(d, /limite de memória nenhum → 1Gi/);
  assert.doesNotMatch(d, /antiga|nova|token|abc|def/);
});
test('o que mudou antes do problema: o deploy e o Secret usados por ele, e nada além', () => {
  const secret = (name, min) => ({ metadata: { ...meta(name, 9000), managedFields: [{ manager: 'kubectl-edit', time: ago(min), fieldsV1: { 'f:data': {} } }, { manager: 'outro', time: ago(1), fieldsV1: { 'f:metadata': {} } }] } });
  const pods = [crash({}, { c: { envFrom: [{ secretRef: { name: 'banco' } }] } })], T = (image) => ({ spec: { containers: [box({ image })] } });
  const snap = { pods, replicasets: [rs('api-old', 1, 5000, T('reg/api:1')), rs('api-abc', 2, 25, T('reg/api:2'))], secrets: [secret('banco', 22), secret('alheio', 22)], events: [ev('BackOff', 'Back-off restarting failed container api in pod')] };
  const problem = diagnose(snap, NOW).problems[0], known = changes(snap), why = suspects(problem, known.all);
  assert.deepEqual(why.map((s) => [s.title, s.detail]), [['Secret alterado', 'Por kubectl-edit'], ['Deploy da revisão 2', 'api: imagem reg/api:1 → reg/api:2']]);
  const line = timeline(snap, [problem], NOW).items, at = (re) => line.findIndex((i) => re.test(i.title));
  assert.ok(at(/^Começou/) < at(/Secret alterado/) && at(/Secret alterado/) < at(/Deploy da revisão 2/));
});
test('volta de versão usa a hora do deploy, não a data antiga do registro', () => {
  const snap = { replicasets: [rs('api-a', 3, 5000), rs('api-b', 2, 100)], deployments: [deploy({}, { conditions: [{ type: 'Progressing', lastUpdateTime: ago(7) }] })] };
  const back = changes(snap).revs.at(-1); assert.match(back.title, /Volta a uma versão anterior, agora revisão 3/); assert.equal(back.at, ago(7));
});
test('linha do tempo junta repetições e reconhece o dono de um pod que já sumiu', () => {
  const e = (name, first) => ev('Unhealthy', `Readiness probe failed ${name}`, { name, first: ago(first), last: ago(first - 1) });
  const l = timeline({ replicasets: [rs('api-abc', 1, 9000)], events: [e('api-abc-1', 20), e('api-abc-2', 15), e('api-abc-3', 2)] }, [], NOW).items.filter((i) => i.type === 'falha');
  assert.deepEqual(l.map((i) => [i.objects, i.count, i.target.kind]), [[1, 3, 'Deployment'], [2, 6, 'Deployment']]);
});
test('linha enorme no log não trava a leitura', () => {
  const at = Date.now();
  for (const w of ['relation ', 'migration ', 'missing env ', 'error ']) readLog(`error ${w.repeat(60_000)}`);
  assert.ok(Date.now() - at < 1000, `${Date.now() - at} ms`);
});
test('trecho do log acha o último erro e sugere a causa', () => {
  const r = readLog([...Array.from({ length: 30 }, (_, i) => `info ${i}`), '\x1b[31mError: connect ECONNREFUSED 10.0.0.5:5432\x1b[0m', '    at Socket.x', 'saindo'].join('\n'));
  assert.equal(r.hint, 'uma dependência recusou a conexão'); assert.ok(r.lines.includes('Error: connect ECONNREFUSED 10.0.0.5:5432')); assert.equal(r.lines.at(-1), 'saindo');
  assert.match(r.next, /serviço de destino/); assert.deepEqual(readLog(''), { lines: [], hint: '', next: '' }); assert.equal(readLog('pronto\ntudo certo').hint, '');
});

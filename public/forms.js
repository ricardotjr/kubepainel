// Formulários de criação: campos e como eles viram um manifesto. Tipos sem formulário aqui usam o esquema do cluster.
// Campo: { k, label, type, def, req, ph, hint, options, suggest, cols, when, group, sub: [título, explicação] }
const on = (v) => (v === '' || v === null || v === undefined ? undefined : v);
const num = (v) => (on(v) === undefined ? undefined : Number(v));
const intOr = (v) => (/^\d+$/.test(v ?? '') ? Number(v) : on(v));
/** Tira campos sem valor; `opt` também some com o objeto vazio. */
const obj = (x) => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined));
const opt = (x) => { const r = obj(x); return Object.keys(r).length ? r : undefined; };
const some = (l) => (l.length ? l : undefined);
const lines = (t) => (t ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
const commas = (t) => (t ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const pairs = (rows) => opt(Object.fromEntries((rows ?? []).filter((r) => r.k.trim()).map((r) => [r.k.trim(), r.v])));
const base64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

const KV = [{ k: 'k', ph: 'nome', req: true }, { k: 'v', ph: 'valor' }];
/** Valem para qualquer tipo, com ou sem formulário próprio. */
export const META = [
  { k: 'labels', label: 'Labels', type: 'rows', cols: KV, hint: 'Identificam e agrupam. Podem ser usadas em buscas e seletores.' },
  { k: 'annotations', label: 'Annotations', type: 'rows', cols: [{ ...KV[0], ph: 'exemplo.com/nome' }, { ...KV[1], type: 'area' }], hint: 'Informações e ajustes lidos por ferramentas, como o controlador de Ingress.' },
];
const selector = (hint) => ({ k: 'selector', label: 'Labels dos pods', type: 'rows', cols: KV, start: 1, hint });
const TARGETS = ['Deployment', 'StatefulSet'];

const group = (title, fields) => fields.map((f) => ({ ...f, group: title }));
// Verificações de saúde: [campo no manifesto, prefixo dos valores, título, o que acontece quando falha]
const PROBES = [
  ['livenessProbe', 'live', 'Liveness', 'A aplicação travou? Se falhar, o container é reiniciado.'],
  ['readinessProbe', 'ready', 'Readiness', 'Está pronta para receber tráfego? Se falhar, o pod sai do Service até voltar.'],
  ['startupProbe', 'start', 'Startup', 'Já terminou de subir? Segura as outras duas até passar; se esgotar as falhas, o container é reiniciado.'],
];
const probeFields = ([, p, title, about]) => {
  const type = `${p}Type`, active = (v) => !!v[type], n = (k, label, def, min = 1) => ({ k: `${p}${k}`, label, type: 'number', min, ph: `padrão: ${def}`, when: active });
  return [
    { k: type, label: 'Verificar por', type: 'select', options: [['', 'Não verificar'], ['http', 'HTTP'], ['https', 'HTTPS'], ['tcp', 'Porta TCP aberta'], ['grpc', 'gRPC'], ['exec', 'Comando no container']] },
    { k: `${p}Path`, label: 'Caminho', ph: '/health', req: true, when: (v) => /^http/.test(v[type]) },
    { k: `${p}Port`, label: 'Porta', type: 'number', min: 1, max: 65535, hint: 'Vazio usa a porta do container.', when: (v) => active(v) && v[type] !== 'exec' },
    { k: `${p}Cmd`, label: 'Comando', type: 'area', ph: 'cat\n/tmp/pronto', req: true, hint: 'Um item por linha. Passa se terminar com código 0.', when: (v) => v[type] === 'exec' },
    n('Delay', 'Esperar antes da primeira (s)', 0, 0), n('Period', 'Repetir a cada (s)', 10), n('Timeout', 'Tempo máximo de resposta (s)', 1), n('Fail', 'Falhas seguidas para reprovar', 3),
    ...(p === 'ready' ? [n('Ok', 'Sucessos seguidos para aprovar', 1)] : []),
  ].map((f) => ({ ...f, sub: [title, about] }));
};
function probe([, p, title], v) {
  const type = v[`${p}Type`], get = (k) => num(v[`${p}${k}`]);
  if (!type) return undefined;
  const port = get('Port') ?? num(v.port);
  if (type !== 'exec' && !port) throw new Error(`${title}: informe a porta da verificação ou a porta do container.`);
  const how = { http: { httpGet: { path: v[`${p}Path`], port } }, https: { httpGet: { path: v[`${p}Path`], port, scheme: 'HTTPS' } }, tcp: { tcpSocket: { port } }, grpc: { grpc: { port } }, exec: { exec: { command: lines(v[`${p}Cmd`]) } } }[type];
  return obj({ ...how, initialDelaySeconds: get('Delay'), periodSeconds: get('Period'), timeoutSeconds: get('Timeout'), failureThreshold: get('Fail'), successThreshold: get('Ok') });
}
const CONTAINER = [
  { k: 'image', label: 'Imagem', req: true, ph: 'registro/app:1.0' },
  ...group('Comando e argumentos', [
    { k: 'command', label: 'Comando', type: 'area', ph: 'python', hint: 'Um item por linha. Troca o ENTRYPOINT da imagem; vazio mantém.' },
    { k: 'args', label: 'Argumentos', type: 'area', ph: 'app.py\n--porta=8080', hint: 'Um por linha, sem aspas. Troca o CMD da imagem; vazio mantém.' },
  ]),
  ...group('Rede e saúde', [
    { k: 'port', label: 'Porta do container', type: 'number', min: 1, max: 65535, ph: '8080' },
    ...PROBES.flatMap(probeFields),
  ]),
  ...group('Variáveis de ambiente', [
    { k: 'env', label: 'Uma a uma', type: 'rows', cols: KV },
    { k: 'envConfig', label: 'Todas de um ConfigMap', suggest: 'configmaps' },
    { k: 'envSecret', label: 'Todas de um Secret', suggest: 'secrets' },
  ]),
  ...group('CPU e memória', [
    { k: 'cpuReq', label: 'CPU reservada', ph: '100m' }, { k: 'cpuLim', label: 'Limite de CPU', ph: '500m' },
    { k: 'memReq', label: 'Memória reservada', ph: '128Mi' }, { k: 'memLim', label: 'Limite de memória', ph: '256Mi' },
  ]),
  ...group('Acesso', [
    { k: 'account', label: 'ServiceAccount', suggest: 'serviceaccounts', hint: 'Permissões da aplicação no cluster.' },
    { k: 'pull', label: 'Secret para baixar a imagem', suggest: 'secrets', hint: 'Só para registros privados.' },
  ]),
];
function podSpec(name, v, extra = {}) {
  const { mounts, ...rest } = extra;
  return obj({
    serviceAccountName: on(v.account), imagePullSecrets: on(v.pull) && [{ name: v.pull }], ...rest,
    containers: [obj({
      name: name.replaceAll('.', '-').slice(0, 63).replace(/-+$/, ''), image: v.image, command: some(lines(v.command)), args: some(lines(v.args)),
      ports: num(v.port) && [{ containerPort: num(v.port) }],
      env: some((v.env ?? []).filter((e) => e.k.trim()).map((e) => ({ name: e.k.trim(), value: e.v }))),
      envFrom: some([on(v.envConfig) && { configMapRef: { name: v.envConfig } }, on(v.envSecret) && { secretRef: { name: v.envSecret } }].filter(Boolean)),
      resources: opt({ requests: opt({ cpu: on(v.cpuReq), memory: on(v.memReq) }), limits: opt({ cpu: on(v.cpuLim), memory: on(v.memLim) }) }),
      ...Object.fromEntries(PROBES.map((p) => [p[0], probe(p, v)])), volumeMounts: mounts,
    })],
  });
}
const template = (name, v, extra) => ({ metadata: { labels: { ...pairs(v.labels), app: name } }, spec: podSpec(name, v, extra) });
const byApp = (name) => ({ matchLabels: { app: name } });
const REPLICAS = { k: 'replicas', label: 'Réplicas', type: 'number', min: 0, def: 1, req: true };
const JOB = group('Execução', [
  { k: 'restart', label: 'Se o container falhar', type: 'select', options: [['Never', 'Criar outro pod'], ['OnFailure', 'Reiniciar no mesmo pod']] },
  { k: 'backoff', label: 'Tentativas', type: 'number', min: 0, ph: '6' },
  { k: 'ttl', label: 'Apagar depois de terminar (segundos)', type: 'number', min: 0 },
]);
const jobSpec = (name, v) => obj({ backoffLimit: num(v.backoff), ttlSecondsAfterFinished: num(v.ttl), template: template(name, v, { restartPolicy: v.restart || 'Never' }) });
const RULES = { k: 'rules', label: 'Permissões', type: 'rows', start: 1, req: true, hint: 'Separe por vírgula. Grupo vazio é o principal (pods, services, secrets…).',
  cols: [{ k: 'groups', ph: 'grupos: apps' }, { k: 'resources', ph: 'recursos: pods, pods/log', req: true }, { k: 'verbs', req: true, ph: 'ações: get, list, watch' }] };
const rules = (v) => ({ rules: (v.rules ?? []).filter((r) => r.resources.trim()).map((r) => ({ apiGroups: r.groups.trim() ? commas(r.groups).map((g) => (g === '""' ? '' : g)) : [''], resources: commas(r.resources), verbs: commas(r.verbs) })) });
const SUBJECTS = { k: 'subjects', label: 'Quem recebe', type: 'rows', start: 1, req: true, hint: 'O namespace só vale para ServiceAccount.',
  cols: [{ k: 'kind', options: ['ServiceAccount', 'User', 'Group'] }, { k: 'name', ph: 'nome', req: true }, { k: 'ns', ph: 'namespace' }] };
const binding = (v, kind, ns) => ({
  roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind, name: v.role },
  subjects: (v.subjects ?? []).filter((s) => s.name.trim()).map((s) => (s.kind === 'ServiceAccount'
    ? { kind: s.kind, name: s.name.trim(), namespace: s.ns.trim() || ns || 'default' } : { apiGroup: 'rbac.authorization.k8s.io', kind: s.kind, name: s.name.trim() })),
});
const RBAC = 'rbac.authorization.k8s.io/v1';

const FORMS = {
  Pod: { gv: 'v1', fields: CONTAINER, build: (n, v) => ({ spec: podSpec(n, v) }), appLabel: true },
  Deployment: { gv: 'apps/v1', fields: [REPLICAS, ...CONTAINER], build: (n, v) => ({ spec: { replicas: num(v.replicas), selector: byApp(n), template: template(n, v) } }) },
  ReplicaSet: { gv: 'apps/v1', fields: [REPLICAS, ...CONTAINER], build: (n, v) => ({ spec: { replicas: num(v.replicas), selector: byApp(n), template: template(n, v) } }) },
  DaemonSet: { gv: 'apps/v1', fields: CONTAINER, build: (n, v) => ({ spec: { selector: byApp(n), template: template(n, v) } }) },
  StatefulSet: {
    gv: 'apps/v1',
    fields: [REPLICAS, { k: 'service', label: 'Service (headless)', suggest: 'services', hint: 'Dá um endereço fixo a cada pod. Vazio usa o nome do StatefulSet.' }, ...CONTAINER,
      ...group('Disco', [{ k: 'size', label: 'Disco por pod', ph: '10Gi' }, { k: 'mount', label: 'Pasta do disco', def: '/data' },
      { k: 'class', label: 'StorageClass', suggest: 'storageclasses', hint: 'Vazio usa a padrão do cluster.' }])],
    build: (n, v) => ({ spec: obj({
      serviceName: on(v.service) ?? n, replicas: num(v.replicas), selector: byApp(n),
      template: template(n, v, on(v.size) && { mounts: [{ name: 'data', mountPath: v.mount || '/data' }] }),
      volumeClaimTemplates: on(v.size) && [{ metadata: { name: 'data' }, spec: obj({ accessModes: ['ReadWriteOnce'], storageClassName: on(v.class), resources: { requests: { storage: v.size } } }) }],
    }) }),
  },
  Job: { gv: 'batch/v1', fields: [...CONTAINER, ...JOB], build: (n, v) => ({ spec: jobSpec(n, v) }) },
  CronJob: {
    gv: 'batch/v1',
    fields: [...group('Agendamento', [{ k: 'schedule', label: 'Horário (cron)', req: true, ph: '0 3 * * *', hint: 'minuto hora dia mês dia-da-semana' }, { k: 'tz', label: 'Fuso horário', def: 'America/Sao_Paulo', hint: 'Vazio usa o do cluster, em geral UTC.' },
      { k: 'policy', label: 'Se a execução anterior ainda roda', type: 'select', options: [['Forbid', 'Pular a nova'], ['Allow', 'Rodar as duas'], ['Replace', 'Trocar pela nova']] }]), ...CONTAINER, ...JOB],
    build: (n, v) => ({ spec: obj({ schedule: v.schedule, timeZone: on(v.tz), concurrencyPolicy: v.policy, jobTemplate: { spec: jobSpec(n, v) } }) }),
  },
  HorizontalPodAutoscaler: {
    gv: 'autoscaling/v2',
    fields: [{ k: 'kind', label: 'Tipo do alvo', type: 'select', options: TARGETS }, { k: 'target', label: 'Nome do alvo', req: true, suggest: 'deployments' },
      { k: 'min', label: 'Mínimo de pods', type: 'number', min: 1, def: 1, req: true }, { k: 'max', label: 'Máximo de pods', type: 'number', min: 1, def: 3, req: true },
      { k: 'cpu', label: 'Meta de CPU (%)', type: 'number', min: 1, def: 80, hint: 'Sobre a CPU reservada pelo pod.' }, { k: 'mem', label: 'Meta de memória (%)', type: 'number', min: 1 }],
    build: (n, v) => ({ spec: obj({ scaleTargetRef: { apiVersion: 'apps/v1', kind: v.kind, name: v.target }, minReplicas: num(v.min), maxReplicas: num(v.max),
      metrics: some([['cpu', num(v.cpu)], ['memory', num(v.mem)]].filter(([, x]) => x).map(([name, x]) => ({ type: 'Resource', resource: { name, target: { type: 'Utilization', averageUtilization: x } } }))) }) }),
  },
  PodDisruptionBudget: {
    gv: 'policy/v1',
    fields: [{ ...selector('Escolhem os pods protegidos.'), req: true }, { k: 'mode', label: 'Regra', type: 'select', options: [['minAvailable', 'Mínimo de pods no ar'], ['maxUnavailable', 'Máximo de pods fora do ar']] }, { k: 'value', label: 'Quantidade ou %', req: true, def: '1', ph: '1 ou 50%' }],
    build: (n, v) => ({ spec: { [v.mode]: intOr(v.value), selector: { matchLabels: pairs(v.selector) ?? {} } } }),
  },
  Service: {
    gv: 'v1',
    fields: [{ k: 'type', label: 'Acesso', type: 'select', options: [['ClusterIP', 'Só dentro do cluster (ClusterIP)'], ['NodePort', 'Porta em cada nó (NodePort)'], ['LoadBalancer', 'Balanceador externo (LoadBalancer)'], ['Headless', 'Direto nos pods, sem IP próprio (headless)']] },
      { ...selector('O Service envia tráfego aos pods com estas labels, por exemplo app = minha-api.'), req: true },
      { k: 'ports', label: 'Portas', type: 'rows', start: 1, req: true, hint: 'Destino vazio usa a mesma porta.', cols: [{ k: 'port', ph: 'porta: 80', type: 'number', req: true }, { k: 'target', ph: 'destino no pod: 8080' }, { k: 'proto', options: ['TCP', 'UDP'] }] }],
    build: (n, v) => {
      const ports = (v.ports ?? []).filter((p) => p.port);
      return { spec: obj({ type: v.type === 'Headless' ? 'ClusterIP' : v.type, clusterIP: v.type === 'Headless' ? 'None' : undefined, selector: pairs(v.selector),
        ports: ports.map((p) => obj({ name: ports.length > 1 ? `${p.proto.toLowerCase()}-${p.port}` : undefined, port: Number(p.port), targetPort: intOr(p.target), protocol: p.proto })) }) };
    },
  },
  Ingress: {
    gv: 'networking.k8s.io/v1',
    fields: [{ k: 'class', label: 'IngressClass', suggest: 'ingressclasses', hint: 'Vazio usa a padrão do cluster.' },
      { k: 'rules', label: 'Rotas', type: 'rows', start: 1, req: true, cols: [{ k: 'host', ph: 'app.exemplo.com' }, { k: 'path', ph: 'caminho: /' }, { k: 'service', ph: 'service', suggest: 'services', req: true }, { k: 'port', ph: 'porta: 80' }] },
      { k: 'tls', label: 'Secret do certificado (TLS)', suggest: 'secrets' }],
    build: (n, v) => {
      const hosts = new Map();
      for (const r of (v.rules ?? []).filter((x) => x.service.trim())) {
        const host = r.host.trim(), port = intOr(r.port) ?? 80;
        if (!hosts.has(host)) hosts.set(host, []);
        hosts.get(host).push({ path: r.path.trim() || '/', pathType: 'Prefix', backend: { service: { name: r.service.trim(), port: typeof port === 'number' ? { number: port } : { name: port } } } });
      }
      return { spec: obj({ ingressClassName: on(v.class), tls: on(v.tls) && [obj({ hosts: some([...hosts.keys()].filter(Boolean)), secretName: v.tls })],
        rules: [...hosts].map(([host, paths]) => obj({ host: on(host), http: { paths } })) }) };
    },
  },
  NetworkPolicy: {
    gv: 'networking.k8s.io/v1',
    fields: [{ ...selector('Pods protegidos pela regra. Vazio vale para todos do namespace.') },
      { k: 'mode', label: 'Entrada permitida', type: 'select', options: [['deny', 'Nenhuma'], ['ns', 'De pods do mesmo namespace'], ['pods', 'De pods com certas labels']] },
      { k: 'from', label: 'Labels de quem pode entrar', type: 'rows', cols: KV, start: 1, req: true, when: (v) => v.mode === 'pods' },
      { k: 'port', label: 'Só nesta porta TCP', type: 'number', min: 1, max: 65535, when: (v) => v.mode !== 'deny', hint: 'Vazio libera todas.' }],
    build: (n, v) => ({ spec: obj({ podSelector: obj({ matchLabels: pairs(v.selector) }), policyTypes: ['Ingress'],
      ingress: v.mode === 'deny' ? undefined : [obj({ from: [{ podSelector: v.mode === 'pods' ? { matchLabels: pairs(v.from) ?? {} } : {} }], ports: num(v.port) && [{ protocol: 'TCP', port: num(v.port) }] })] }) }),
  },
  ConfigMap: { gv: 'v1', fields: [{ k: 'data', label: 'Dados', type: 'rows', start: 1, cols: [KV[0], { ...KV[1], type: 'area' }] }], build: (n, v) => obj({ data: pairs(v.data) }) },
  Secret: {
    gv: 'v1',
    fields: [{ k: 'type', label: 'Conteúdo', type: 'select', options: [['Opaque', 'Chaves e valores'], ['kubernetes.io/dockerconfigjson', 'Acesso a registro de imagens'], ['kubernetes.io/tls', 'Certificado TLS']] },
      { k: 'data', label: 'Dados', type: 'rows', start: 1, cols: [KV[0], { ...KV[1], type: 'area' }], hint: 'Digite o valor normal. O cluster converte para base64.', when: (v) => v.type === 'Opaque' },
      { k: 'server', label: 'Registro', req: true, ph: 'registro.exemplo.com', when: (v) => /docker/.test(v.type) }, { k: 'user', label: 'Usuário', req: true, when: (v) => /docker/.test(v.type) },
      { k: 'pass', label: 'Senha ou token', type: 'password', req: true, when: (v) => /docker/.test(v.type) },
      { k: 'crt', label: 'Certificado (PEM)', type: 'area', req: true, when: (v) => /tls/.test(v.type) }, { k: 'key', label: 'Chave privada (PEM)', type: 'area', req: true, when: (v) => /tls/.test(v.type) }],
    build: (n, v) => obj({ type: v.type, stringData: /docker/.test(v.type)
      ? { '.dockerconfigjson': JSON.stringify({ auths: { [v.server]: { username: v.user, password: v.pass, auth: base64(`${v.user}:${v.pass}`) } } }) }
      : /tls/.test(v.type) ? { 'tls.crt': v.crt, 'tls.key': v.key } : pairs(v.data) }),
  },
  ResourceQuota: {
    gv: 'v1',
    fields: [{ k: 'cpuReq', label: 'CPU reservada, total', ph: '4' }, { k: 'cpuLim', label: 'Limite de CPU, total', ph: '8' }, { k: 'memReq', label: 'Memória reservada, total', ph: '8Gi' }, { k: 'memLim', label: 'Limite de memória, total', ph: '16Gi' }, { k: 'pods', label: 'Máximo de pods', type: 'number', min: 0 }],
    build: (n, v) => ({ spec: { hard: obj({ 'requests.cpu': on(v.cpuReq), 'limits.cpu': on(v.cpuLim), 'requests.memory': on(v.memReq), 'limits.memory': on(v.memLim), pods: on(v.pods) }) } }),
  },
  LimitRange: {
    gv: 'v1',
    fields: [{ k: 'cpuReq', label: 'CPU reservada padrão', ph: '100m' }, { k: 'cpuLim', label: 'Limite de CPU padrão', ph: '500m' }, { k: 'memReq', label: 'Memória reservada padrão', ph: '128Mi' }, { k: 'memLim', label: 'Limite de memória padrão', ph: '256Mi' }],
    build: (n, v) => ({ spec: { limits: [obj({ type: 'Container', defaultRequest: opt({ cpu: on(v.cpuReq), memory: on(v.memReq) }), default: opt({ cpu: on(v.cpuLim), memory: on(v.memLim) }) })] } }),
  },
  PersistentVolumeClaim: {
    gv: 'v1',
    fields: [{ k: 'size', label: 'Tamanho', req: true, ph: '10Gi' }, { k: 'class', label: 'StorageClass', suggest: 'storageclasses', hint: 'Vazio usa a padrão do cluster.' },
      { k: 'mode', label: 'Acesso', type: 'select', options: [['ReadWriteOnce', 'Escrita por um nó'], ['ReadWriteMany', 'Escrita por vários nós'], ['ReadOnlyMany', 'Só leitura por vários nós'], ['ReadWriteOncePod', 'Escrita por um único pod']] }],
    build: (n, v) => ({ spec: obj({ accessModes: [v.mode], storageClassName: on(v.class), resources: { requests: { storage: v.size } } }) }),
  },
  Namespace: { gv: 'v1', fields: [], build: () => ({}) },
  ServiceAccount: { gv: 'v1', fields: [{ k: 'pull', label: 'Secret para baixar imagens', suggest: 'secrets' }], build: (n, v) => obj({ imagePullSecrets: on(v.pull) && [{ name: v.pull }] }) },
  Role: { gv: RBAC, fields: [RULES], build: (n, v) => rules(v) },
  ClusterRole: { gv: RBAC, fields: [RULES], build: (n, v) => rules(v) },
  RoleBinding: { gv: RBAC, fields: [{ k: 'kind', label: 'Tipo do papel', type: 'select', options: ['Role', 'ClusterRole'] }, { k: 'role', label: 'Papel', req: true, suggest: 'roles' }, SUBJECTS], build: (n, v, ns) => binding(v, v.kind, ns) },
  ClusterRoleBinding: { gv: RBAC, fields: [{ k: 'role', label: 'ClusterRole', req: true, suggest: 'clusterroles' }, SUBJECTS], build: (n, v, ns) => binding(v, 'ClusterRole', ns) },
};

/** Formulário próprio do tipo, ou null para usar o esquema do cluster. */
export const formFor = (k) => { const f = FORMS[k.kind]; return f?.gv === k.gv ? f : null; };

/** Manifesto completo a partir do nome, namespace e valores do formulário. */
export function manifest(k, { name, ns, values = {}, body }) {
  const f = body ? null : formFor(k);
  return {
    apiVersion: k.gv, kind: k.kind,
    metadata: obj({ name, namespace: k.namespaced ? on(ns) : undefined, labels: opt({ ...pairs(values.labels), ...(f?.appLabel && !pairs(values.labels)?.app && name ? { app: name } : {}) }), annotations: pairs(values.annotations) }),
    ...(body ?? f?.build(name, values, ns) ?? {}),
  };
}

/** Segue as referências do OpenAPI até a definição do campo. */
export function resolve(s, defs) {
  let out = s;
  for (let i = 0; i < 10; i++) {
    const ref = out.$ref ?? (out.allOf?.length === 1 ? out.allOf[0].$ref : undefined);
    if (!ref) return out;
    const { $ref, allOf, ...own } = out;
    out = { ...defs[ref.split('/').pop()], ...own };
  }
  return out;
}
/** Que controle representa um campo do esquema. */
export function shape(s) {
  if (s['x-kubernetes-int-or-string'] || s.format === 'int-or-string') return 'intOr';
  if (s.enum) return 'enum';
  if (['boolean', 'integer', 'number'].includes(s.type)) return s.type;
  if (s.type === 'string') return 'string';
  if (s.type === 'array') return 'array';
  if (s.properties) return 'object';
  if (s.additionalProperties?.type === 'string') return 'map';
  return s.oneOf?.some((x) => x.type === 'string') ? 'intOr' : 'json';
}

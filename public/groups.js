// Em que grupo do menu cada tipo aparece. Nenhum tipo fica sem grupo próprio.
export const apiGroup = (k) => (k.gv.includes('/') ? k.gv.split('/')[0] : '');
export const keyOf = (k) => (apiGroup(k) ? `${k.resource}.${apiGroup(k)}` : k.resource);

// [título, aberto por padrão, tipos em destaque na ordem, demais grupos de API que entram inteiros]
const KUBERNETES = [
  ['Workloads', true, ['pods', 'deployments.apps', 'statefulsets.apps', 'daemonsets.apps', 'replicasets.apps', 'jobs.batch', 'cronjobs.batch', 'horizontalpodautoscalers.autoscaling', 'poddisruptionbudgets.policy', 'replicationcontrollers', 'podtemplates'], ['apps', 'batch', 'autoscaling', 'autoscaling.k8s.io', 'policy']],
  ['Rede', true, ['services', 'ingresses.networking.k8s.io', 'ingressclasses.networking.k8s.io', 'networkpolicies.networking.k8s.io', 'endpointslices.discovery.k8s.io', 'endpoints'], ['networking.k8s.io', 'discovery.k8s.io', 'policy.networking.k8s.io']],
  ['Configuração', true, ['configmaps', 'secrets', 'resourcequotas', 'limitranges'], []],
  ['Armazenamento', true, ['persistentvolumeclaims', 'persistentvolumes', 'storageclasses.storage.k8s.io'], ['storage.k8s.io', 'snapshot.storage.k8s.io']],
  ['Cluster', true, ['nodes', 'namespaces'], []],
  ['Permissões (RBAC)', true, ['serviceaccounts', 'roles.rbac.authorization.k8s.io', 'rolebindings.rbac.authorization.k8s.io', 'clusterroles.rbac.authorization.k8s.io', 'clusterrolebindings.rbac.authorization.k8s.io'], ['rbac.authorization.k8s.io']],
  ['Sistema', false, ['customresourcedefinitions.apiextensions.k8s.io', 'apiservices.apiregistration.k8s.io'], []],
];

// Produtos conhecidos, pelo final do grupo de API. Os demais usam o próprio grupo de API como título.
const PRODUCTS = [
  ['gateway.networking.k8s.io', 'Gateway API'], ['gateway.networking.x-k8s.io', 'Gateway API'], ['cluster.x-k8s.io', 'Cluster API'],
  ['actions.github.com', 'GitHub Actions'], ['altinity.com', 'ClickHouse'], ['argoproj.io', 'Argo'], ['cert-manager.io', 'cert-manager'],
  ['cilium.io', 'Cilium'], ['cnpg.io', 'CloudNativePG'], ['external-secrets.io', 'External Secrets'], ['fluxcd.io', 'Flux'],
  ['gateway.envoyproxy.io', 'Envoy Gateway'], ['istio.io', 'Istio'], ['karpenter.sh', 'Karpenter'], ['keda.sh', 'KEDA'], ['konghq.com', 'Kong'],
  ['longhorn.io', 'Longhorn'], ['monitoring.coreos.com', 'Prometheus'], ['projectcalico.org', 'Calico'], ['rabbitmq.com', 'RabbitMQ'],
  ['strimzi.io', 'Strimzi'], ['tigera.io', 'Calico'], ['traefik.io', 'Traefik'], ['velero.io', 'Velero'], ['victoriametrics.com', 'VictoriaMetrics'],
];

const pinned = new Map(KUBERNETES.flatMap(([title, , keys]) => keys.map((k, i) => [k, { title, rank: i }])));

function place(k) {
  const g = apiGroup(k), pin = pinned.get(keyOf(k));
  if (pin) return pin;
  const native = KUBERNETES.find(([, , , groups]) => groups.includes(g));
  if (native) return { title: native[0], rank: 1000 };
  const product = PRODUCTS.find(([s]) => g === s || g.endsWith(`.${s}`));
  if (product) return { title: product[1], rank: 1000 };
  return { title: !g || g.endsWith('.k8s.io') ? 'Sistema' : g, rank: 1000 };
}

/** [{ title, open, items: [{ kind, label, hint }] }]: grupos do Kubernetes primeiro, depois produtos em ordem alfabética. */
export function groupKinds(kinds) {
  const by = new Map(KUBERNETES.map(([title, open]) => [title, { title, open, items: [] }]));
  const products = new Map();
  for (const kind of kinds) {
    const { title, rank } = place(kind);
    const map = by.has(title) ? by : products;
    if (!map.has(title)) map.set(title, { title, open: false, items: [] });
    map.get(title).items.push({ kind, rank, label: kind.kind, hint: '' });
  }
  const all = [...by.values(), ...[...products.values()].sort((a, b) => a.title.localeCompare(b.title))].filter((g) => g.items.length);
  for (const g of all) {
    g.items.sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label) || keyOf(a.kind).localeCompare(keyOf(b.kind)));
    // Mesmo nome duas vezes no grupo: o grupo de API diz qual é qual.
    for (const i of g.items) if (g.items.some((o) => o !== i && o.label === i.label)) i.hint = apiGroup(i.kind) || 'v1';
  }
  return all;
}

/** Tipo exato de uma referência de evento; a versão pode diferir da preferida pelo cluster. */
export function findKind(kinds, { kind, gv }) {
  const same = kinds.filter((k) => k.kind === kind);
  if (gv === undefined) return same.find((k) => !apiGroup(k) || apiGroup(k) === 'apps') ?? same[0];
  return same.find((k) => apiGroup(k) === apiGroup({ gv }));
}

// Grupos do menu: só tipos nativos do Kubernetes. O que vem de CRD fica reunido em CustomResourceDefinition.
export const apiGroup = (k) => (k.gv.includes('/') ? k.gv.split('/')[0] : '');
export const keyOf = (k) => (apiGroup(k) ? `${k.resource}.${apiGroup(k)}` : k.resource);
export const CRD = 'customresourcedefinitions.apiextensions.k8s.io';

// [título, tipos em destaque na ordem, grupos de API que entram inteiros]
const GROUPS = [
  ['Workloads', ['pods', 'deployments.apps', 'statefulsets.apps', 'daemonsets.apps', 'replicasets.apps', 'jobs.batch', 'cronjobs.batch', 'horizontalpodautoscalers.autoscaling', 'poddisruptionbudgets.policy', 'replicationcontrollers', 'podtemplates'], ['apps', 'batch', 'autoscaling', 'policy']],
  ['Rede', ['services', 'ingresses.networking.k8s.io', 'ingressclasses.networking.k8s.io', 'networkpolicies.networking.k8s.io', 'endpointslices.discovery.k8s.io', 'endpoints'], ['networking.k8s.io', 'discovery.k8s.io']],
  ['Configuração', ['configmaps', 'secrets', 'resourcequotas', 'limitranges'], []],
  ['Armazenamento', ['persistentvolumeclaims', 'persistentvolumes', 'storageclasses.storage.k8s.io'], ['storage.k8s.io']],
  ['Cluster', ['nodes', 'namespaces'], []],
  ['Permissões (RBAC)', ['serviceaccounts', 'roles.rbac.authorization.k8s.io', 'rolebindings.rbac.authorization.k8s.io', 'clusterroles.rbac.authorization.k8s.io', 'clusterrolebindings.rbac.authorization.k8s.io'], ['rbac.authorization.k8s.io']],
  ['Sistema', [], ['', 'admissionregistration.k8s.io', 'apiextensions.k8s.io', 'apiregistration.k8s.io', 'authentication.k8s.io', 'authorization.k8s.io', 'certificates.k8s.io', 'coordination.k8s.io', 'events.k8s.io', 'flowcontrol.apiserver.k8s.io', 'internal.apiserver.k8s.io', 'metrics.k8s.io', 'node.k8s.io', 'resource.k8s.io', 'scheduling.k8s.io', 'storagemigration.k8s.io']],
];
// Terminar em .k8s.io não basta: Gateway API e VolumeSnapshot, por exemplo, são CRDs.
const pinned = new Map(GROUPS.flatMap(([title, keys]) => keys.map((key, rank) => [key, { title, rank }])));
const native = new Map(GROUPS.flatMap(([title, , groups]) => groups.map((g) => [g, { title, rank: 1000 }])));
const place = (k) => pinned.get(keyOf(k)) ?? native.get(apiGroup(k));

export const isCustom = (k) => !place(k);

/** [{ title, items }] com os tipos nativos; a própria CustomResourceDefinition tem entrada à parte no menu. */
export function nativeGroups(kinds) {
  const out = GROUPS.map(([title]) => ({ title, items: [] }));
  for (const k of kinds) {
    const p = place(k);
    if (p && keyOf(k) !== CRD) out.find((g) => g.title === p.title).items.push({ k, rank: p.rank });
  }
  return out.filter((g) => g.items.length).map(({ title, items }) => ({
    title, items: items.sort((a, b) => a.rank - b.rank || a.k.kind.localeCompare(b.k.kind)).map((i) => i.k),
  }));
}

export const customKinds = (kinds) => kinds.filter(isCustom).sort((a, b) => a.kind.localeCompare(b.kind) || apiGroup(a).localeCompare(apiGroup(b)));

/** Tipo exato de uma referência de evento; a versão pode diferir da preferida pelo cluster. */
export function findKind(kinds, { kind, gv }) {
  const same = kinds.filter((k) => k.kind === kind);
  if (gv === undefined) return same.find((k) => !isCustom(k)) ?? same[0];
  return same.find((k) => apiGroup(k) === apiGroup({ gv }));
}

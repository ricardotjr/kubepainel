import test from 'node:test';
import assert from 'node:assert/strict';
import { CRD, customKinds, findKind, keyOf, nativeGroups } from '../public/groups.js';
import { hasHelp, helpFor } from '../public/help.js';

const k = (resource, kind, gv) => ({ resource, kind, gv, short: '', namespaced: true });
const kinds = [
  k('networkpolicies', 'NetworkPolicy', 'networking.k8s.io/v1'), k('networkpolicies', 'NetworkPolicy', 'projectcalico.org/v3'), k('networkpolicies', 'NetworkPolicy', 'crd.projectcalico.org/v1'),
  k('installations', 'Installation', 'operator.tigera.io/v1'), k('pods', 'Pod', 'v1'), k('deployments', 'Deployment', 'apps/v1'), k('controllerrevisions', 'ControllerRevision', 'apps/v1'),
  k('kongplugins', 'KongPlugin', 'configuration.konghq.com/v1'), k('sandboxes', 'Sandbox', 'sandbox.fast.io/v1'), k('leases', 'Lease', 'coordination.k8s.io/v1'),
  k('customresourcedefinitions', 'CustomResourceDefinition', 'apiextensions.k8s.io/v1'), k('volumesnapshots', 'VolumeSnapshot', 'snapshot.storage.k8s.io/v1'), k('poolers', 'Pool', 'policy.exemplo.io/v1'),
  k('componentstatuses', 'ComponentStatus', 'v1'), k('challenges', 'Challenge', 'acme.cert-manager.io/v1'), k('httproutes', 'HTTPRoute', 'gateway.networking.k8s.io/v1'), k('serviceaccounts', 'ServiceAccount', 'v1'),
];
const groups = nativeGroups(kinds);

test('menu só tem tipos nativos, no grupo certo', () => {
  assert.deepEqual(groups.map((g) => [g.title, g.items.map((x) => x.kind)]), [
    ['Workloads', ['Pod', 'Deployment', 'ControllerRevision']], ['Rede', ['NetworkPolicy']],
    ['Permissões (RBAC)', ['ServiceAccount']], ['Sistema', ['ComponentStatus', 'Lease']],
  ]);
  assert.equal(groups[1].items[0].gv, 'networking.k8s.io/v1');
});
test('todo tipo está no menu, em CRD ou é a própria CRD', () => {
  const custom = customKinds(kinds);
  assert.deepEqual(custom.map((x) => x.kind), ['Challenge', 'HTTPRoute', 'Installation', 'KongPlugin', 'NetworkPolicy', 'NetworkPolicy', 'Pool', 'Sandbox', 'VolumeSnapshot']);
  assert.equal(groups.flatMap((g) => g.items).length + custom.length + kinds.filter((x) => keyOf(x) === CRD).length, kinds.length);
});
test('evento aponta para o tipo da API certa', () => {
  assert.equal(findKind(kinds, { kind: 'NetworkPolicy', gv: 'projectcalico.org/v3' }).gv, 'projectcalico.org/v3');
  assert.equal(findKind(kinds, { kind: 'Deployment', gv: 'apps/v1beta1' }).gv, 'apps/v1');
  assert.equal(findKind(kinds, { kind: 'Pod', gv: 'v1' }).gv, 'v1');
  assert.equal(findKind(kinds, { kind: 'Pod', gv: 'x.io/v1' }), undefined);
});
test('todo tipo nativo do menu tem ajuda própria', () => {
  const all = [...groups.flatMap((g) => g.items), kinds.find((x) => keyOf(x) === CRD)];
  assert.deepEqual(all.filter((x) => !hasHelp(x)).map((x) => x.kind), []);
  assert.match(helpFor(kinds.find((x) => x.kind === 'KongPlugin')).what, /configuration\.konghq\.com/);
  assert.equal(helpFor(null).title, 'Eventos'); assert.equal(helpFor('events!').title, 'Eventos'); assert.equal(helpFor('incidents!').title, 'Incidentes'); assert.equal(helpFor('cluster!').title, 'Uso do cluster');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { findKind, groupKinds } from '../public/groups.js';

const k = (resource, kind, gv) => ({ resource, kind, gv, short: '', namespaced: true });
const kinds = [
  k('networkpolicies', 'NetworkPolicy', 'networking.k8s.io/v1'), k('networkpolicies', 'NetworkPolicy', 'projectcalico.org/v3'), k('networkpolicies', 'NetworkPolicy', 'crd.projectcalico.org/v1'),
  k('installations', 'Installation', 'operator.tigera.io/v1'), k('pods', 'Pod', 'v1'), k('deployments', 'Deployment', 'apps/v1'), k('controllerrevisions', 'ControllerRevision', 'apps/v1'),
  k('kongplugins', 'KongPlugin', 'configuration.konghq.com/v1'), k('sandboxes', 'Sandbox', 'sandbox.fast.io/v1'), k('leases', 'Lease', 'coordination.k8s.io/v1'),
  k('componentstatuses', 'ComponentStatus', 'v1'), k('challenges', 'Challenge', 'acme.cert-manager.io/v1'), k('httproutes', 'HTTPRoute', 'gateway.networking.k8s.io/v1'), k('serviceaccounts', 'ServiceAccount', 'v1'),
];
const groups = groupKinds(kinds);
const of = (kind, gv) => groups.find((g) => g.items.some((i) => i.kind.kind === kind && (!gv || i.kind.gv === gv))).title;

test('cada tipo tem grupo próprio, sem "Outros"', () => {
  assert.equal(groups.reduce((n, g) => n + g.items.length, 0), kinds.length);
  assert.ok(!groups.some((g) => g.title === 'Outros'));
  assert.deepEqual(['Pod', 'ControllerRevision', 'KongPlugin', 'Sandbox', 'Lease', 'ComponentStatus', 'Challenge', 'HTTPRoute', 'ServiceAccount', 'Installation'].map((x) => of(x)),
    ['Workloads', 'Workloads', 'Kong', 'sandbox.fast.io', 'Sistema', 'Sistema', 'cert-manager', 'Gateway API', 'Permissões (RBAC)', 'Calico']);
});
test('nomes repetidos são separados', () => {
  assert.equal(of('NetworkPolicy', 'networking.k8s.io/v1'), 'Rede');
  const calico = groups.find((g) => g.title === 'Calico').items.filter((i) => i.label === 'NetworkPolicy');
  assert.deepEqual(calico.map((i) => i.hint), ['crd.projectcalico.org', 'projectcalico.org']);
  assert.equal(groups.find((g) => g.title === 'Rede').items[0].hint, '');
});
test('evento aponta para o tipo da API certa', () => {
  assert.equal(findKind(kinds, { kind: 'NetworkPolicy', gv: 'projectcalico.org/v3' }).gv, 'projectcalico.org/v3');
  assert.equal(findKind(kinds, { kind: 'Deployment', gv: 'apps/v1beta1' }).gv, 'apps/v1');
  assert.equal(findKind(kinds, { kind: 'Pod', gv: 'v1' }).gv, 'v1');
  assert.equal(findKind(kinds, { kind: 'Pod', gv: 'x.io/v1' }), undefined);
});

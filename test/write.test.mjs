import test from 'node:test';
import assert from 'node:assert/strict';
import { LAST, MASK, decode, mask, unmask } from '../lib/write.mjs';
import { formFor, manifest } from '../public/forms.js';

const live = () => ({ metadata: { annotations: { [LAST]: 'orig' } }, data: { a: 'YQ==', b: 'Yg==' } });
test('Secret: o que ficou oculto volta ao valor real', () => {
  const o = live();
  assert.deepEqual(mask(o), ['a', 'b']);
  assert.deepEqual(o, { metadata: { annotations: { [LAST]: MASK } }, data: { a: MASK, b: MASK } });
  delete o.data.b; o.stringData = { c: 'novo' };
  assert.deepEqual(unmask(o, live()), { metadata: { annotations: { [LAST]: 'orig' } }, data: { a: 'YQ==' }, stringData: { c: 'novo' } });
});
test('Secret: nunca grava o texto de oculto', () => {
  assert.throws(() => unmask({ metadata: {}, data: { nova: MASK } }, live()), /nova/);
  assert.throws(() => unmask({ metadata: {}, data: {}, stringData: { a: MASK } }, live()), /stringData/);
});
test('Secret: texto e binário', () => {
  assert.deepEqual(decode(Buffer.from('ação\n').toString('base64')), { text: 'ação\n' });
  assert.deepEqual(decode(Buffer.from([0xff, 0xfe, 0]).toString('base64')), { binary: 3 });
});
test('formulários geram o manifesto', () => {
  const dep = manifest({ kind: 'Deployment', gv: 'apps/v1', namespaced: true }, { name: 'api', ns: 'x', values: { replicas: '2', image: 'nginx:1', port: '80', command: 'sh\n-c', args: ' echo oi \n\n', env: [{ k: 'A', v: '1' }, { k: '', v: '' }], labels: [] } });
  assert.deepEqual(dep, { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'api', namespace: 'x' }, spec: { replicas: 2, selector: { matchLabels: { app: 'api' } },
    template: { metadata: { labels: { app: 'api' } }, spec: { containers: [{ name: 'api', image: 'nginx:1', command: ['sh', '-c'], args: ['echo oi'], ports: [{ containerPort: 80 }], env: [{ name: 'A', value: '1' }] }] } } } });
  const svc = manifest({ kind: 'Service', gv: 'v1', namespaced: true }, { name: 's', ns: 'x', values: { type: 'Headless', selector: [{ k: 'app', v: 'api' }], ports: [{ port: '80', target: 'http', proto: 'TCP' }] } });
  assert.deepEqual(svc.spec, { type: 'ClusterIP', clusterIP: 'None', selector: { app: 'api' }, ports: [{ port: 80, targetPort: 'http', protocol: 'TCP' }] });
  const role = manifest({ kind: 'KongPlugin', gv: 'configuration.konghq.com/v1', namespaced: true }, { name: 'p', ns: 'x', body: { plugin: 'cors' }, values: { labels: [{ k: 'a', v: 'b' }], annotations: [{ k: 'x.io/y', v: 'true' }, { k: ' ', v: '' }] } });
  assert.deepEqual(role, { apiVersion: 'configuration.konghq.com/v1', kind: 'KongPlugin', metadata: { name: 'p', namespace: 'x', labels: { a: 'b' }, annotations: { 'x.io/y': 'true' } }, plugin: 'cors' });
  assert.equal(formFor({ kind: 'Service', gv: 'serving.knative.dev/v1' }), null);
});

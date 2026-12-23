import test from 'node:test';
import assert from 'node:assert/strict';
import { LAST, MASK, decode, describeSecret, mask, maskPair, toObject, unmask } from '../lib/write.mjs';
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
test('verificações de saúde', () => {
  const pod = (values) => manifest({ kind: 'Pod', gv: 'v1', namespaced: true }, { name: 'p', ns: 'x', values: { image: 'a', ...values } }).spec.containers[0];
  const c = pod({ port: '80', liveType: 'http', livePath: '/vivo', liveDelay: '0', readyType: 'tcp', readyPort: '81', readyOk: '2', startType: 'exec', startCmd: 'cat\n/x', startFail: '30' });
  assert.deepEqual(c.livenessProbe, { httpGet: { path: '/vivo', port: 80 }, initialDelaySeconds: 0 });
  assert.deepEqual(c.readinessProbe, { tcpSocket: { port: 81 }, successThreshold: 2 });
  assert.deepEqual(c.startupProbe, { exec: { command: ['cat', '/x'] }, failureThreshold: 30 });
  assert.deepEqual(pod({ liveType: '' }), { name: 'p', image: 'a' });
  assert.throws(() => pod({ readyType: 'grpc' }), /Readiness: informe a porta/);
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
test('YAML vira objeto sem cluster nem kubeconfig', async () => {
  assert.deepEqual(await toObject('apiVersion: x.io/v1\nkind: Foo\nmetadata: {name: a}\nspec: {b: 1}\n'), { apiVersion: 'x.io/v1', kind: 'Foo', metadata: { name: 'a' }, spec: { b: 1 } });
  await assert.rejects(toObject('a: ['), /YAML inválido/);
});
test('anotação que repete o valor de um Secret também sai', () => {
  const b64 = Buffer.from('segredo-longo').toString('base64'), notes = { 'kapp.k14s.io/original': `{"data":{"a":"${b64}"}}`, texto: `era ${b64}`, aberta: 'usa segredo-longo', dono: 'time-a', [LAST]: 'x' };
  const make = (o = {}) => ({ metadata: { name: 's', annotations: { ...notes, ...o } }, data: { a: b64 } }), o = make();
  mask(o); assert.deepEqual(o.metadata.annotations, { 'kapp.k14s.io/original': MASK, texto: MASK, aberta: MASK, dono: 'time-a', [LAST]: MASK });
  assert.deepEqual(unmask(o, make()), make(), 'salvar sem mexer mantém tudo');
  const before = make(), after = make({ aberta: 'agora segredo-longo', dono: 'time-b' }); maskPair(before, after);
  assert.ok(!JSON.stringify([before, after]).includes(b64) && !JSON.stringify([before, after]).includes('segredo-longo'));
  assert.equal(after.metadata.annotations.dono, 'time-b'); assert.notEqual(after.metadata.annotations.aberta, before.metadata.annotations.aberta, 'a mudança aparece');
  const text = `Name:         s\nLabels:       <none>\nAnnotations:  dono: time-a\n              kapp.k14s.io/original:\n                {"data":{"a":"${b64}"}}\n\nType:  Opaque\n\nData\n====\na:  13 bytes\n`, out = describeSecret(text, make());
  assert.ok(!out.includes(b64) && out.includes('dono: time-a') && out.includes('Type:  Opaque') && out.includes('Labels:'), out);
});
test('describe de Secret mostra só chave e tamanho', () => {
  const text = 'Name: s\nType: kubernetes.io/service-account-token\n\nData\n====\ntoken:  valor-aberto\nca.crt: 3 bytes\n';
  const out = describeSecret(text, { data: { token: Buffer.from('valor-aberto').toString('base64') } });
  assert.match(out, /^Name: s\n/); assert.match(out, /token: {2}12 bytes/); assert.doesNotMatch(out, /valor-aberto/);
  assert.doesNotMatch(describeSecret('formato novo\ntoken: valor-aberto', { data: {} }), /valor-aberto/);
});

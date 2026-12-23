import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { toYAML } from '../public/yaml.js';
import { envOf } from '../lib/contexts.mjs';

test('YAML preserva os valores (conferido pelo parser do kubectl)', () => {
  const data = {
    a: 'true', b: '123', c: 'a: b', d: 'x #y', e: '', f: 'linha1\n  linha2\n\nfim\n', g: 'sem fim\nnl', h: ' espaço', i: 'dois\n\n',
    j: 'null', k: 'http://x:80/a?b=c', l: 'img:1.2', m: '- x', n: 'tab\there', o: '2026-01-01', p: 'ação', q: '{"a":1}', r: '*x', s: 'fim:', t: '\n  ini', u: 'a\r\nb', v: '1e3', w: '.5', x: '0x1f', y: 'No', z: '=',
    aa: 'a:\tb', bb: 'x\n \ny',
  };
  const obj = { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'x', labels: { 'a.b/c': 'y', '1': '2' }, ownerReferences: [{ apiVersion: 'v1', kind: 'Pod', name: 'n', uid: 'u' }], finalizers: ['a', 'b'] }, data };
  const back = JSON.parse(execFileSync('kubectl', ['patch', '--local', '-f', '-', '--type=merge', '-p', '{}', '-o', 'json'], { input: toYAML(obj) }));
  assert.deepEqual(back.data, data);
  assert.deepEqual(back.metadata.labels, obj.metadata.labels);
  assert.deepEqual(back.metadata.ownerReferences, obj.metadata.ownerReferences);
  assert.deepEqual(back.metadata.finalizers, obj.metadata.finalizers);
});
test('YAML aninhado', () => {
  assert.equal(toYAML({ a: [[1, 2], { b: [{ c: 1, d: {} }], e: [] }], f: null }), 'a:\n- - 1\n  - 2\n- b:\n  - c: 1\n    d: {}\n  e: []\nf: null\n');
});
test('ambiente pelo nome', () => {
  assert.equal(envOf('loja-cluster-pre-prod-kubeconfig.yaml'), 'pre');
  assert.equal(envOf('vendas-preprod-br'), 'pre');
  assert.equal(envOf('aks-br-sul-prod'), 'prod');
  assert.equal(envOf('estoque-sul-dev'), 'dev');
  assert.equal(envOf('produto-x'), '');
});

test('caracteres invisíveis só entram escapados', () => {
  for (const s of ['x\u2028  outra: valor\nz', 'abc\u0085def', 'a\u0001b', 'a\u007fb', 'ab\ufffec', 'a\u2029b']) {
    const line = toYAML({ k: s });
    assert.match(line, /^k: "[\x20-\x7e]*"\n$/);
    assert.equal(JSON.parse(line.slice(3)), s);
  }
});

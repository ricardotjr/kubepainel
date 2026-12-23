import test from 'node:test';
import assert from 'node:assert/strict';
import { changes, diffLines } from '../public/diff.js';
import { MASK, maskPair } from '../lib/write.mjs';

test('diferença reconstrói os dois lados', () => {
  const pick = (d, s) => d.filter(([x]) => x === ' ' || x === s).map(([, l]) => l).join('\n');
  for (const [a, b] of [['a\nb\nc', 'a\nx\nc\nd'], ['', 'a\nb'], ['a\na\nb', 'a\nb\nb'], ['1\n2\n3\n4', '4\n3\n2\n1'], ['a', 'a']]) {
    const d = diffLines(a, b);
    assert.equal(pick(d, '-'), a); assert.equal(pick(d, '+'), b);
  }
});
test('mostra só o trecho que mudou', () => {
  const a = Array.from({ length: 20 }, (_, i) => `l${i}`), b = a.with(10, 'novo');
  assert.deepEqual(changes(a.join('\n'), b.join('\n'), 1), [['…', 9], [' ', 'l9'], ['-', 'l10'], ['+', 'novo'], [' ', 'l11'], ['…', 8]]);
});
test('comparação de Secret não mostra valores', () => {
  const before = { metadata: {}, data: { a: 'YQ==', b: 'Yg==', c: 'Yw==' } };
  const after = { metadata: {}, data: { a: MASK, b: MASK }, stringData: { b: 'segredo', n: 'x' } };
  maskPair(before, after);
  assert.deepEqual(before.data, { a: MASK, b: MASK, c: MASK });
  assert.deepEqual(after, { metadata: {}, data: { a: MASK, b: '*** valor novo ***', n: '*** valor novo ***' } });
});

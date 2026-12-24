import test from 'node:test';
import assert from 'node:assert/strict';
import { lane } from '../lib/lanes.mjs';

test('poucas leituras ao mesmo tempo, na ordem, e uma que falha não prende as outras', async () => {
  let now = 0, most = 0; const seen = [];
  const got = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => lane('a', async () => { seen.push(i); most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 2)); now--; if (i % 3 === 0) throw new Error('x'); return i; }, { max: 4 })));
  assert.equal(most, 4); assert.deepEqual(seen, [...seen].sort((a, b) => a - b)); assert.deepEqual([got.filter((g) => g.status === 'fulfilled').length, now], [8, 0]);
  assert.equal(await lane('a', async () => 'livre', { max: 1 }), 'livre');
});
test('cluster mudo: quem está na fila falha junto; se ele respondeu há pouco, só a leitura lenta falha', async () => {
  const slow = () => new Promise((_, no) => setTimeout(() => no(Object.assign(new Error('mudo'), { status: 504 })), 5)); let ran = 0;
  const all = await Promise.allSettled([lane('b', slow, { max: 1 }), ...Array.from({ length: 3 }, () => lane('b', async () => { ran++; }, { max: 1 }))]);
  assert.deepEqual([all.map((x) => x.status), ran], [Array(4).fill('rejected'), 0]);
  const mixed = await Promise.allSettled([lane('c', async () => 1, { max: 1 }), lane('c', slow, { max: 1 }), lane('c', async () => 2, { max: 1 })]);
  assert.deepEqual(mixed.map((x) => x.status), ['fulfilled', 'rejected', 'fulfilled']);
});
